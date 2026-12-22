/**
 * Management Cash Flow — reading Zoho Books for the Inflow side (read-only: GET calls only, through the module's own paced reader).
 *
 *   invoices        GET /invoices (Status.All). Zoho ignores date_start/date_end on this list (checked live, 30 Nov 2026: it returned
 *                   every invoice since 2020), so it is read newest first and the reading stops below the window's first day.
 *                   The whole window is listed again once a day (deleted invoices leave); in between only invoices changed since the
 *                   last reading (sorted by last modified time).
 *   detail          GET /invoices/{id} (Basic, GST, TDS on the invoice, adjustment, write-off, Zoho's balance) — read again only when the
 *                   list shows a change (last modified time, status, total, balance, write-off), or once a day while money is still due.
 *   payments        GET /invoices/{id}/payments — each payment's date, cash applied and TDS withheld (only when the invoice has any)
 *   credit notes    GET /invoices/{id}/creditsapplied — date and amount (only when the invoice has credits applied)
 *   older unpaid    GET /invoices?filter_by=Status.Unpaid — invoices dated before the window still unpaid (a notice, not in the format)
 *   window          from April of the opening month's financial year (IC.readFrom, 22 Dec 2026 — the months before the opening month
 *                   show as one combined block); it was the opening month itself before
 *   bank            GET /bankaccounts (daily) and GET /reports/balancesheet?to_date=<as-of>&show_rows=all (all accounts, zero ones
 *                   included, in one call) — kept for a few hours per date
 *
 * Kept per company: inv_<co>_<YYYY-MM> (invoices of the month, with their line items), invi_<co> (index and list rows), istatus_<co>, bacc_<co>, bal_<co>, items_<co> (Zoho items),
 * cust_<co>, br_<co>. A refresh step resumes where the previous one stopped.
 */

'use strict';

const store = require('./store');
const M = require('./months');
const IN = require('./inflow');
const IC = require('./inflowConfig');

const LEASE_MS = 6 * 60e3;
const DAY_MS = 24 * 3600e3;
const lmtMs = s => { if (!s) return 0; const t = Date.parse(String(s).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')); return Number.isFinite(t) ? t : 0; };
const ageMs = iso => (iso ? Date.now() - Date.parse(iso) : Infinity);
const num = IN.num;

/** The list row as kept in the index (enough to sign, queue and show it) */
const rowOf = r => ({ invoice_id: String(r.invoice_id), invoice_number: r.invoice_number || '', date: r.date || '', status: r.status || '', customer_id: String(r.customer_id || ''),
  customer_name: r.customer_name || '', branch_id: String(r.branch_id || ''), branch_name: r.branch_name || '', total: num(r.total), balance: num(r.balance),
  write_off_amount: num(r.write_off_amount), last_modified_time: r.last_modified_time || '', cat: IN.categoryOf(null, r) });
// Version of what a kept list row holds. Raising it lists the whole window once more (a few pages, no detail calls), e.g. v2 = the
// invoice category added on 1 Dec 2026, so invoices read before then get theirs without being read again.
const ROWS_V = 2;

function create({ zr, cfgNow, log = console }) {
  const inflowCfg = async () => IC.merge(((await store.read('config', null)) || {}).inflow);
  const companyOf = async company => {
    const cfg = await cfgNow();
    const co = cfg.companies.find(c => c.id === company);
    if (!co) throw Object.assign(new Error('Unknown company'), { status: 400 });
    return { co, cfg };
  };
  const paceOf = cfg => Number(cfg.settings && (cfg.settings.inflow_pace_ms || cfg.settings.pace_ms)) || 1200;

  // ── Bank accounts and balances ──────────────────────────────────────────────
  async function bankAccounts(co, { force = false, paceMs = 1200 } = {}) {
    const key = `bacc_${co.id}`;
    const hit = await store.read(key, null);
    if (hit && !force && ageMs(hit.at) < DAY_MS) return hit;
    try {
      const r = await zr.list(co.org_id, '/bankaccounts', 'bankaccounts', { filter_by: 'Status.All' }, { paceMs, maxPages: 10 });
      const rows = r.rows.map(b => ({ id: String(b.account_id), name: b.account_name || '', number: b.account_number || '', type: b.account_type || '', active: b.is_active !== false }));
      const doc = { at: new Date().toISOString(), rows };
      await store.write(key, doc);
      return doc;
    } catch (e) { if (hit) return hit; throw e; }
  }

  /** Zoho's balance sheet at a date → { at, rows: {account_id: {name,total}} } or { error } */
  async function balanceSheet(co, asOf, { force = false, paceMs = 1200, ttlHours = IC.DEFAULTS.bank_ttl_hours } = {}) {
    const key = `bal_${co.id}`;
    const doc = (await store.read(key, null)) || {};
    const hit = doc[asOf];
    if (hit && !hit.error && !force && ageMs(hit.at) < ttlHours * 3600e3) return hit;
    let out;
    try {
      const d = await zr.get(co.org_id, '/reports/balancesheet', { from_date: M.monthStart(asOf.slice(0, 7)), to_date: asOf, show_rows: 'all' }, { paceMs });
      const rows = IN.balanceSheetRows(d);
      if (!Object.keys(rows).length) throw new Error('Zoho returned a balance sheet without accounts');
      out = { at: new Date().toISOString(), as_of: asOf, rows, basis: (d.page_context && d.page_context.report_basis) || '' };
    } catch (e) {
      if (hit && !hit.error) return { ...hit, stale: true, stale_error: zr.errText ? zr.errText(e) : e.message };
      out = { at: new Date().toISOString(), as_of: asOf, error: zr.errText ? zr.errText(e) : e.message };
    }
    await store.update(key, {}, x => {
      x[asOf] = out;
      const dates = Object.keys(x).sort((a, b) => String(x[b].at).localeCompare(String(x[a].at)));
      for (const k of dates.slice(8)) delete x[k];
    });
    return out;
  }

  /** The bank part of the view for a company and an as-of date. Reads Zoho only when nothing fresh is kept (and `fetch` allows it). */
  async function bankFor(company, asOf, { fetch = true, force = false } = {}) {
    const { co, cfg } = await companyOf(company);
    const icfg = await inflowCfg();
    const rows = icfg.bank_accounts[co.id] || [];
    const doc = await store.read(`inflow_${co.id}`, {});
    if (!rows.length) return IN.bankView({ rows, asOf });
    const paceMs = Math.min(paceOf(cfg), 1200);
    let accounts = await store.read(`bacc_${co.id}`, null);
    let bs = ((await store.read(`bal_${co.id}`, null)) || {})[asOf] || null;
    if (fetch) {
      try { if (force || !accounts || ageMs(accounts.at) > DAY_MS) accounts = await bankAccounts(co, { force, paceMs }); } catch (e) { log.error && log.error(`[cashflow] bank accounts ${co.id}: ${e.message}`); }
      if (force || !bs || bs.error || ageMs(bs.at) > IC.DEFAULTS.bank_ttl_hours * 3600e3) bs = await balanceSheet(co, asOf, { force, paceMs });
    }
    return IN.bankView({ rows, overrides: doc.bank || {}, accounts, bs, asOf });
  }

  // ── Customers and branches (Add New Client, the import) ────────────────────
  async function customers(company, { force = false } = {}) {
    const { co, cfg } = await companyOf(company);
    const key = `cust_${co.id}`;
    const hit = await store.read(key, null);
    if (hit && !force && ageMs(hit.at) < DAY_MS) return hit.rows;
    try {
      const r = await zr.list(co.org_id, '/contacts', 'contacts', { contact_type: 'customer', filter_by: 'Status.All' }, { paceMs: Math.min(paceOf(cfg), 1000), maxPages: 60 });
      const rows = r.rows.map(c => ({ id: String(c.contact_id), name: c.contact_name || c.company_name || '', status: c.status || 'active' }));
      await store.write(key, { at: new Date().toISOString(), rows });
      return rows;
    } catch (e) { if (hit) return hit.rows; throw e; }
  }
  /** Zoho items (the Item Name of a contract), kept a day */
  async function items(company, { force = false } = {}) {
    const { co, cfg } = await companyOf(company);
    const key = `items_${co.id}`;
    const hit = await store.read(key, null);
    if (hit && !force && ageMs(hit.at) < DAY_MS) return hit.rows;
    try {
      const r = await zr.list(co.org_id, '/items', 'items', { filter_by: 'Status.All' }, { paceMs: Math.min(paceOf(cfg), 1000), maxPages: 30 });
      const rows = r.rows.map(i => ({ id: String(i.item_id), name: String(i.name || i.item_name || '').trim(), status: i.status || 'active' })).filter(i => i.name);
      await store.write(key, { at: new Date().toISOString(), rows });
      return rows;
    } catch (e) { if (hit) return hit.rows; throw e; }
  }
  async function branches(company, { force = false } = {}) {
    const { co } = await companyOf(company);
    const key = `br_${co.id}`;
    const hit = await store.read(key, null);
    if (hit && !force && ageMs(hit.at) < DAY_MS) return hit.rows;
    let rows = [];
    try { rows = (await zr.listBranches(co.org_id)).map(b => ({ id: b.id, name: b.name, active: b.active })); }
    catch (e) { if (hit) return hit.rows; rows = []; }        // an organisation without branches
    await store.write(key, { at: new Date().toISOString(), rows });
    return rows;
  }

  // ── Invoices ────────────────────────────────────────────────────────────────
  const idxDef = () => ({ sig: {}, month: {}, months: [], rows: {}, hwm: 0, full_at: '', window: '', pre: null });

  async function loadInvoices(company) {
    const idx = await store.read(`invi_${company}`, null);
    if (!idx) return [];
    const out = [];
    for (const m of idx.months || []) {
      const d = await store.read(`inv_${company}_${m}`, null);
      for (const inv of Object.values((d && d.invoices) || {})) out.push(inv);
    }
    return out;
  }
  const loadIndex = company => store.read(`invi_${company}`, null);

  async function lease(company, by) {
    return store.update(`istatus_${company}`, {}, st => {
      if (st.running_until && Date.parse(st.running_until) > Date.now()) return { out: false, doc: st };
      st.running_until = new Date(Date.now() + LEASE_MS).toISOString();
      st.running_by = by;
      return { out: true, doc: st };
    });
  }

  /**
   * One refresh step for a company: bank balance at the opening date, the invoice list of the window (whole once a day, else
   * the changes), invoices dated before the window still unpaid, then invoice details until `until`.
   */
  async function step(company, { until = Date.now() + 200000, by = 'scheduler', force = false } = {}) {
    const { co, cfg } = await companyOf(company);
    if (!(await lease(company, by))) return { ...(await store.read(`istatus_${company}`, {})), busy: true };
    const icfg = await inflowCfg();
    const paceMs = paceOf(cfg);
    // invoices from April of the opening month's financial year: the months before the opening month show as one combined block
    // (22 Dec 2026); the bank balance stays at the day before the opening month
    const win = M.monthStart(IC.readFrom(icfg.start_month));
    const errors = [];
    let fetched = 0, queued = 0, listedCount = 0, full = false, idx = null;
    const room = calls => Date.now() < until - calls * paceMs - 1500;
    try {
      idx = await store.read(`invi_${company}`, idxDef());
      idx.rows = idx.rows || {};
      // 1. bank balances at the day before the opening month
      if ((icfg.bank_accounts[co.id] || []).length && room(2)) {
        try { await bankFor(company, M.monthEnd(M.addMonths(icfg.start_month, -1)), { fetch: true, force }); }
        catch (e) { errors.push(`Bank balances: ${zr.errText ? zr.errText(e) : e.message}`); }
      }
      // 2. the invoice list of the window
      full = force || !idx.full_at || ageMs(idx.full_at) > IC.DEFAULTS.full_list_hours * 3600e3 || idx.window !== win || idx.rows_v !== ROWS_V;
      const listed = new Map();
      let reachedEnd = false;
      let maxLmt = num(idx.hwm);
      if (full) {
        await zr.list(co.org_id, '/invoices', 'invoices', { filter_by: 'Status.All', sort_column: 'date', sort_order: 'D' }, { paceMs, maxPages: 250, onPage: rows => {
          for (const r of rows) { if (r.date >= win) listed.set(String(r.invoice_id), r); maxLmt = Math.max(maxLmt, lmtMs(r.last_modified_time)); }
          if (!rows.some(r => r.date >= win)) { reachedEnd = true; return false; }
          return true;
        } }).then(r => { if (r.complete) reachedEnd = true; });
      } else {
        const stop = num(idx.hwm) - 15 * 60e3;
        await zr.list(co.org_id, '/invoices', 'invoices', { filter_by: 'Status.All', sort_column: 'last_modified_time', sort_order: 'D' }, { paceMs, maxPages: 60, onPage: rows => {
          for (const r of rows) { maxLmt = Math.max(maxLmt, lmtMs(r.last_modified_time)); if (r.date >= win) listed.set(String(r.invoice_id), r); }
          if (rows.some(r => lmtMs(r.last_modified_time) < stop)) { reachedEnd = true; return false; }
          return true;
        } }).then(r => { if (r.complete) reachedEnd = true; });
      }
      listedCount = listed.size;
      for (const [id, r] of listed) idx.rows[id] = rowOf(r);
      // invoices gone from a complete whole-window list: confirmed one by one before they leave (a paging shift must not drop one)
      const verify = full && reachedEnd ? Object.keys(idx.rows).filter(id => !listed.has(id)) : [];
      // 3. invoices before the window still unpaid (hourly)
      if (room(3) && (full || ageMs(idx.pre && idx.pre.at) > 55 * 60e3)) {
        try {
          const r = await zr.list(co.org_id, '/invoices', 'invoices', { filter_by: 'Status.Unpaid' }, { paceMs, maxPages: 40 });
          idx.pre = { at: new Date().toISOString(), rows: r.rows.filter(x => x.date < win).map(rowOf) };
        } catch (e) { errors.push(`Older unpaid invoices: ${zr.errText ? zr.errText(e) : e.message}`); }
      }
      // 4. the details
      const drop = async id => {
        const m = idx.month[id];
        if (m) await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[id]; });
        delete idx.month[id]; delete idx.sig[id]; delete idx.rows[id];
      };
      for (const id of verify.slice(0, 60)) {
        if (!room(1)) break;
        try { await zr.get(co.org_id, `/invoices/${id}`, {}, { paceMs }); idx.sig[id] = 'recheck'; }   // still there: read again below
        catch (e) { if (zr.isGone && zr.isGone(e)) await drop(id); else errors.push(`Invoice ${idx.rows[id] ? idx.rows[id].invoice_number : id}: ${zr.errText ? zr.errText(e) : e.message}`); }
      }
      const stored = {};
      for (const m of idx.months) { const d = await store.read(`inv_${company}_${m}`, null); for (const [id, inv] of Object.entries((d && d.invoices) || {})) stored[id] = inv; }
      const queue = [], linesQ = [];
      for (const [id, r] of Object.entries(idx.rows)) {
        if (r.date < win) { await drop(id); continue; }
        if (!IN.counts(r)) { if (idx.month[id]) { const m = idx.month[id]; await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[id]; }); delete idx.month[id]; } idx.sig[id] = IN.listSig(r); continue; }
        const s = stored[id];
        if (idx.sig[id] !== IN.listSig(r) || !s) queue.push(r);
        else if (s.bal > 0.5 && ageMs(s.read_at) > IC.DEFAULTS.open_recheck_hours * 3600e3) queue.push(r);
        else if (!Array.isArray(s.lines)) linesQ.push(r);     // read before line items were kept (10 Dec 2026): the detail only
      }
      queue.sort((a, b) => (b.balance > 0.5) - (a.balance > 0.5) || String(b.date).localeCompare(String(a.date)));
      linesQ.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      queued = queue.length + linesQ.length;
      let stopped = false;
      const buckets = new Map();
      const flush = async () => {
        for (const [m, invs] of buckets) {
          await store.update(`inv_${company}_${m}`, { invoices: {} }, d => { d.invoices = d.invoices || {}; Object.assign(d.invoices, invs); });
          if (!idx.months.includes(m)) idx.months.push(m);
        }
        buckets.clear();
        idx.months.sort();
        await store.write(`invi_${company}`, idx);
      };
      for (const r of queue) {
        if (!room(3)) { stopped = true; break; }
        const id = r.invoice_id;
        try {
          const d = (await zr.get(co.org_id, `/invoices/${id}`, {}, { paceMs })).invoice;
          if (!d) throw new Error('Zoho returned no invoice');
          let pays = [], cns = [];
          if (num(d.payment_made) > 0 || num(d.tax_amount_withheld) > 0) pays = (await zr.get(co.org_id, `/invoices/${id}/payments`, {}, { paceMs })).payments || [];
          if (num(d.credits_applied) > 0) cns = (await zr.get(co.org_id, `/invoices/${id}/creditsapplied`, {}, { paceMs })).credits || [];
          const inv = IN.compactInvoice(d, pays, cns, r);
          if (!inv.date || inv.date < win || !IN.counts(inv)) { await drop(id); continue; }   // re-dated before the window, voided or back to draft
          const m = M.monthOf(inv.date);
          const old = idx.month[id];
          if (old && old !== m) await store.update(`inv_${company}_${old}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[id]; });
          if (!buckets.has(m)) buckets.set(m, {});
          buckets.get(m)[id] = inv;
          idx.month[id] = m;
          idx.sig[id] = IN.listSig(r);
          fetched++;
          if (fetched % 25 === 0) await flush();
        } catch (e) {
          if (e.name === 'ZohoLimit') { errors.push(e.message); stopped = true; break; }
          if (zr.isGone && zr.isGone(e)) { await drop(id); continue; }
          errors.push(`Invoice ${r.invoice_number || id}: ${zr.errText ? zr.errText(e) : e.message}`);
          if (errors.length >= 8) { stopped = true; break; }
        }
      }
      // invoices unchanged since they were read, kept before their line items were: one detail call each, payments kept as they are
      for (const r of stopped ? [] : linesQ) {
        if (!room(1)) break;
        const id = r.invoice_id;
        try {
          const d = (await zr.get(co.org_id, `/invoices/${id}`, {}, { paceMs })).invoice;
          if (!d) throw new Error('Zoho returned no invoice');
          const s = stored[id], m = idx.month[id];
          if (!s || !m) continue;
          if (!buckets.has(m)) buckets.set(m, {});
          buckets.get(m)[id] = { ...s, lines: IN.linesOf(d), cat: IN.categoryOf(d, r) || s.cat || '' };
          fetched++;
          if (fetched % 25 === 0) await flush();
        } catch (e) {
          if (e.name === 'ZohoLimit') { errors.push(e.message); break; }
          if (zr.isGone && zr.isGone(e)) { await drop(id); continue; }
          errors.push(`Invoice ${r.invoice_number || id}: ${zr.errText ? zr.errText(e) : e.message}`);
          if (errors.length >= 8) break;
        }
      }
      if (reachedEnd) { idx.hwm = maxLmt; if (full) { idx.full_at = new Date().toISOString(); idx.window = win; idx.rows_v = ROWS_V; } }
      await flush();
    } catch (e) {
      errors.push(zr.errText ? zr.errText(e) : e.message);
    } finally {
      const remaining = Math.max(0, queued - fetched);
      await store.update(`istatus_${company}`, {}, st => {
        st.running_until = null;
        st.last_step_at = new Date().toISOString(); st.last_step_by = by;
        st.listed = listedCount; st.full_list = full; st.fetched_last = fetched; st.remaining = remaining; st.window = win;
        st.invoices = idx ? Object.keys(idx.month || {}).length : st.invoices || 0;
        st.full_at = (idx && idx.full_at) || st.full_at || null;
        if (!remaining && !errors.length) st.last_complete_at = st.last_step_at;
        st.errors = errors.slice(0, 8);
      });
    }
    return store.read(`istatus_${company}`, {});
  }

  return { step, loadInvoices, loadIndex, bankFor, bankAccounts, balanceSheet, customers, items, branches, inflowCfg };
}

module.exports = { create, lmtMs };
