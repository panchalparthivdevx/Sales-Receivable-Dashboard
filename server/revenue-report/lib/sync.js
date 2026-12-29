/**
 * Revenue Report — reading Zoho Books (GET only, through the shared paced reader server/gstr2b/lib/zohoRead.js) for each company.
 *
 *   window          the current financial year (April–March, India time), less the part the user uploads as an Excel (config.js
 *                   UPLOADED_PERIODS — FY 2026-27: Zoho from 1 October 2026). A new year starts the copy afresh; when the window starts
 *                   later, what Zoho gave for the days before leaves the copy at once (no Zoho call); when it starts earlier, the whole year
 *                   is listed again.
 *   lists           GET /invoices and /creditnotes (Status.All). The whole year is listed about once a day, newest created first
 *                   (created_time: paging by date loses documents that share a date); in between only documents changed since the
 *                   last reading (last_modified_time). Documents gone from a complete list are confirmed one by one before they leave.
 *   details         GET /invoices/{id}, /creditnotes/{id} — line items (account, item, quantity, item total, No of Seat, Line Item Month,
 *                   TDS, credit-note → invoice line links). Read again only when the list shows a change. Void documents need no detail.
 *   journals        once a day: GET /chartofaccounts/transactions?account_id=<each revenue account (Zoho type income)>&date_start&date_end&transaction_type=journal
 *                   (checked live 25 Dec 2026: the filter returns only journal lines), paced at 15 a minute (this report has its own low
 *                   limit), then GET /journals/{id} for new or changed journals. Resumable across steps.
 *   organisation    once a day: custom fields of invoices and items (/settings/fields), income accounts (/chartofaccounts?filter_by=AccountType.Income), the item master's
 *                   Managed Space Seat (Billed) / Sqft (/items), branches (/branches).
 *
 * Kept per company: idx_<co> (list rows, signatures), inv_<co>_<YYYY-MM> (invoice details of the month), cn_<co>, jr_<co>, meta_<co>,
 * status_<co>. One step at a time per company (a lease in status_<co>); a step stops before `until` and the next one carries on.
 */

'use strict';

const store = require('./store');
const C = require('./config');
const K = require('./compact');

const LEASE_MS = 6 * 60e3;
// raise when what readMeta keeps changes (v2, 25 Dec 2026: income accounts through AccountType.Income, with their type)
const META_V = 2;
const HOUR = 3600e3;
const lmtMs = s => { if (!s) return 0; const t = Date.parse(String(s).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')); return Number.isFinite(t) ? t : 0; };
const ageMs = iso => (iso ? Date.now() - Date.parse(iso) : Infinity);
const monthOf = d => String(d || '').slice(0, 7);

const KINDS = {
  inv: { path: '/invoices', key: 'invoices', id: 'invoice_id', row: K.invRow, detailKey: 'invoice', compact: K.compactInvoice, label: 'Invoice' },
  cn:  { path: '/creditnotes', key: 'creditnotes', id: 'creditnote_id', row: K.cnRow, detailKey: 'creditnote', compact: K.compactCreditNote, label: 'Credit note' },
};
const idxDef = () => ({ fy: '', compact_v: K.COMPACT_V, cn_compact_v: K.CN_COMPACT_V, inv: {}, inv_sig: {}, inv_month: {}, months: [], inv_full_at: '', inv_hwm: 0, cn: {}, cn_sig: {}, cn_full_at: '', cn_hwm: 0 });
const jrDef = () => ({ at: '', fy: '', cycle_at: '', todo: null, seen: {}, sig: {}, journals: {}, blocked_until: '' });

function create({ zr, log = console, now = () => new Date(), settings = {} } = {}) {
  const S = { ...C.DEFAULTS, ...settings };
  const fyNow = () => C.fyOf(C.todayIST(now()));
  const windowNow = () => C.zohoWindowOf(fyNow());
  const errText = e => (zr.errText ? zr.errText(e) : e.message);
  const isGone = e => !!(zr.isGone && zr.isGone(e));

  async function lease(company, by) {
    return store.update(`status_${company}`, {}, st => {
      if (st.running_until && Date.parse(st.running_until) > Date.now()) return { out: false, doc: st };
      st.running_until = new Date(Date.now() + LEASE_MS).toISOString();
      st.running_by = by;
      return { out: true, doc: st };
    });
  }

  // ── Stored documents ───────────────────────────────────────────────────────
  async function yearDocs(company, idx) {
    const invoices = {};
    for (const m of idx.months || []) { const d = await store.read(`inv_${company}_${m}`, null); Object.assign(invoices, (d && d.invoices) || {}); }
    const cn = (await store.read(`cn_${company}`, null)) || { creditnotes: {} };
    return { invoices, creditnotes: cn.creditnotes || {} };
  }

  async function loadCompany(company) {
    const idx = (await store.read(`idx_${company}`, null)) || idxDef();
    const { invoices, creditnotes } = await yearDocs(company, idx);
    const jr = (await store.read(`jr_${company}`, null)) || jrDef();
    const meta = (await store.read(`meta_${company}`, null)) || {};
    const status = (await store.read(`status_${company}`, null)) || {};
    // zoho_from: rows.js shows nothing Zoho dated earlier (the uploaded Excel has those days), even before the next step prunes the copy
    return { idx, invoices, creditnotes, journals: jr.journals || {}, jr, meta, status, zoho_from: windowNow().from };
  }

  /**
   * The Zoho window starts on another day than the copy was read for (idx.from). Later: what Zoho gave for the days before leaves the
   * copy now (no Zoho call). Earlier: the lists are read in full again (the next step) and the details of what they add.
   */
  async function moveWindow(company, idx, win) {
    const was = idx.from || win.fy_from;
    if (win.from > was) {
      const early = d => String(d || '') < win.from;
      const fromMonth = win.from.slice(0, 7);
      for (const m of [...(idx.months || [])]) {
        if (m < fromMonth) { await store.remove(`inv_${company}_${m}`); idx.months = idx.months.filter(x => x !== m); }
        else if (m === fromMonth) await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { for (const [id, d] of Object.entries(x.invoices || {})) if (early(d.date)) delete x.invoices[id]; });
      }
      for (const [id, r] of Object.entries(idx.inv)) if (early(r.date)) { delete idx.inv[id]; delete idx.inv_sig[id]; delete idx.inv_month[id]; }
      for (const [id, m] of Object.entries(idx.inv_month)) if (m < fromMonth) delete idx.inv_month[id];
      await store.update(`cn_${company}`, { creditnotes: {} }, x => { for (const [id, d] of Object.entries(x.creditnotes || {})) if (early(d.date)) delete x.creditnotes[id]; });
      for (const [id, r] of Object.entries(idx.cn)) if (early(r.date)) { delete idx.cn[id]; delete idx.cn_sig[id]; }
      await store.update(`jr_${company}`, jrDef(), j => {
        for (const [id, d] of Object.entries(j.journals || {})) if (early(d.date)) { delete j.journals[id]; if (j.sig) delete j.sig[id]; }
      });
    } else {
      idx.inv_full_at = ''; idx.cn_full_at = '';
    }
    idx.from = win.from;
  }

  async function clearCompany(company, idx) {
    for (const m of (idx && idx.months) || []) await store.remove(`inv_${company}_${m}`);
    await store.remove(`cn_${company}`);
    await store.remove(`jr_${company}`);
  }

  /** Put one invoice detail into its month (moving it when its date changed) and keep the index in step */
  async function putInvoice(company, idx, inv) {
    const m = monthOf(inv.date);
    const old = idx.inv_month[inv.id];
    if (old && old !== m) await store.update(`inv_${company}_${old}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[inv.id]; });
    await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { x.invoices = x.invoices || {}; x.invoices[inv.id] = inv; });
    idx.inv_month[inv.id] = m;
    if (!idx.months.includes(m)) { idx.months.push(m); idx.months.sort(); }
  }
  async function dropInvoice(company, idx, id) {
    const m = idx.inv_month[id];
    if (m) await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[id]; });
    delete idx.inv_month[id]; delete idx.inv_sig[id]; delete idx.inv[id];
  }
  async function dropCreditNote(company, idx, id) {
    await store.update(`cn_${company}`, { creditnotes: {} }, x => { if (x.creditnotes) delete x.creditnotes[id]; });
    delete idx.cn_sig[id]; delete idx.cn[id];
  }

  // ── Organisation facts ─────────────────────────────────────────────────────
  async function readMeta(co, paceMs) {
    const org = co.org_id;
    const fi = await zr.get(org, '/settings/fields', { entity: 'invoice' }, { paceMs });
    const fieldsInvoice = K.fieldsOf(fi.fields || fi.customfields || []);
    let fieldsItem = [];
    try { const f = await zr.get(org, '/settings/fields', { entity: 'item' }, { paceMs }); fieldsItem = K.fieldsOf(f.fields || f.customfields || []); } catch (_) { fieldsItem = []; }
    // AccountType.Income (income + other income): the plain list leaves revenue accounts out on Neddle (seen live 25 Dec 2026: 182 accounts, none of them income)
    const coa = await zr.list(org, '/chartofaccounts', 'chartofaccounts', { filter_by: 'AccountType.Income' }, { paceMs, maxPages: 20 });
    const hasMaster = fieldsItem.some(f => Object.values(C.ITEM_MASTER_LABELS).some(ls => ls.includes(C.norm(f.label))));
    let items = [];
    if (hasMaster) items = (await zr.list(org, '/items', 'items', { filter_by: 'Status.All' }, { paceMs, maxPages: 40 })).rows;
    let branches = {};
    try { for (const b of await zr.listBranches(org)) branches[b.id] = { name: b.name, state: b.state, state_code: b.state_code }; } catch (_) { branches = {}; }
    return {
      v: META_V, at: new Date().toISOString(), fields_invoice: fieldsInvoice, fields_item: fieldsItem, cf_cols: K.cfColumns(fieldsInvoice),
      item_master: K.itemMaster(items, fieldsItem), accounts: K.incomeAccounts(coa.rows), branches,
    };
  }

  // ── Lists ──────────────────────────────────────────────────────────────────
  async function listKind(co, idx, kind, fy, { force, paceMs, room }) {
    const D = KINDS[kind];
    const full = force || !idx[`${kind}_full_at`] || ageMs(idx[`${kind}_full_at`]) > S.full_list_hours * HOUR;
    const listed = new Map();
    let reachedEnd = false;
    let maxLmt = Number(idx[`${kind}_hwm`]) || 0;
    const inWin = r => r.date >= fy.from && r.date <= fy.to;
    const yearFrom = fy.fy_from || fy.from;          // the listing goes on through the whole year (the Excel part too) before it stops
    if (full) {
      let quiet = 0;
      const r = await zr.list(co.org_id, D.path, D.key, { filter_by: 'Status.All', sort_column: 'created_time', sort_order: 'D' }, { paceMs, maxPages: 300, onPage: rows => {
        let any = false;
        for (const x of rows) { maxLmt = Math.max(maxLmt, lmtMs(x.last_modified_time)); if (inWin(x)) { listed.set(String(x[D.id]), x); any = true; } else if (x.date >= yearFrom) any = true; }
        quiet = any ? 0 : quiet + 1;
        if (quiet >= 2) { reachedEnd = true; return false; }     // two pages created before the year began: the year is behind us
        return room(1);
      } });
      if (r.complete) reachedEnd = true;
    } else {
      const stop = (Number(idx[`${kind}_hwm`]) || 0) - 15 * 60e3;
      const r = await zr.list(co.org_id, D.path, D.key, { filter_by: 'Status.All', sort_column: 'last_modified_time', sort_order: 'D' }, { paceMs, maxPages: 60, onPage: rows => {
        for (const x of rows) { maxLmt = Math.max(maxLmt, lmtMs(x.last_modified_time)); listed.set(String(x[D.id]), x); }
        if (rows.some(x => lmtMs(x.last_modified_time) < stop)) { reachedEnd = true; return false; }
        return room(1);
      } });
      if (r.complete) reachedEnd = true;
    }
    const gone = [];
    for (const [id, x] of listed) {
      if (inWin(x)) idx[kind][id] = D.row(x);
      else if (idx[kind][id]) gone.push(id);                    // re-dated out of the year
    }
    const verify = full && reachedEnd ? Object.keys(idx[kind]).filter(id => !listed.has(id)) : [];
    if (reachedEnd) { idx[`${kind}_hwm`] = maxLmt; if (full) idx[`${kind}_full_at`] = new Date().toISOString(); }
    return { full, listed: listed.size, reachedEnd, verify, gone };
  }

  // ── Revenue journals ───────────────────────────────────────────────────────
  async function journalsStep(co, meta, fy, { force, room, errors }) {
    const key = `jr_${co.id}`;
    let jr = (await store.read(key, null)) || jrDef();
    if (jr.fy !== fy.label) jr = { ...jrDef(), fy: fy.label };
    if (jr.blocked_until && Date.parse(jr.blocked_until) > Date.now()) return { skipped: 'blocked' };
    // every income and other-income account, less those the user left out (compact.js revenueAccountIds, config.js EXCLUDED_ACCOUNTS)
    const accounts = [...K.revenueAccountIds(meta.accounts, C.excludedOf(co.id))].sort();
    const accKey = `v3|${fy.from}|${accounts.join(',')}`;       // fy = the Zoho window: a new first day reads the ledgers again
    const due = force || !jr.at || ageMs(jr.at) > S.journals_hours * HOUR || jr.acc_key !== accKey;   // an account added or left out: read again now
    if (!jr.todo && !due) return { skipped: 'fresh' };
    if (!jr.todo) {
      jr.todo = [...accounts]; jr.accounts = accounts;   // two arrays: todo is used up as the ledgers are read
      jr.acc_key = accKey; jr.seen = {}; jr.cycle_at = new Date().toISOString();
    }
    const pace = S.ledger_pace_ms;
    let calls = 0;
    try {
      while (jr.todo.length && room(2, pace)) {
        const acc = jr.todo[0];
        await zr.list(co.org_id, '/chartofaccounts/transactions', 'transactions', { account_id: acc, date_start: fy.from, date_end: fy.to, transaction_type: 'journal' }, { paceMs: pace, maxPages: 30, onPage: rows => {
          calls++;
          for (const t of rows) {
            if (String(t.transaction_type) !== 'journal' || !t.transaction_id) continue;
            const id = String(t.transaction_id);
            const amt = K.num(t.credit_amount) - K.num(t.debit_amount);
            const prev = jr.seen[id] || '';
            jr.seen[id] = `${prev}${acc}:${K.r2(amt)}:${t.transaction_date};`;
          }
          return true;
        } });
        jr.todo.shift();
      }
      if (!jr.todo.length) {
        // details of new or changed journals
        const ids = Object.keys(jr.seen).filter(id => jr.sig[id] !== jr.seen[id] || !jr.journals[id]);
        for (const id of ids) {
          if (!room(1, S.pace_ms)) break;
          try {
            const d = (await zr.get(co.org_id, `/journals/${id}`, {}, { paceMs: S.pace_ms })).journal;
            if (!d) throw new Error('Zoho returned no journal');
            jr.journals[id] = K.compactJournal(d);
            jr.sig[id] = jr.seen[id];
          } catch (e) {
            if (e.name === 'ZohoLimit') throw e;
            if (isGone(e)) { delete jr.journals[id]; delete jr.sig[id]; continue; }
            errors.push(`Journal ${id}: ${errText(e)}`);
          }
        }
        const pending = pendingJournals(jr);
        if (!pending.length) {
          for (const id of Object.keys(jr.journals)) if (!jr.seen[id]) { delete jr.journals[id]; delete jr.sig[id]; }
          jr.todo = null; jr.seen = {}; jr.at = new Date().toISOString();
        }
      }
    } catch (e) {
      if (e.name === 'ZohoLimit' && e.code === 429) jr.blocked_until = new Date(Date.now() + 65 * 60e3).toISOString();
      errors.push(`Revenue journals: ${errText(e)}`);
    }
    await store.write(key, jr);
    return { calls };
  }

  /** Where the revenue journals stand (for the status line): done only when every account is listed and every journal read */
  const pendingJournals = jr => Object.keys(jr.seen || {}).filter(id => (jr.sig || {})[id] !== jr.seen[id] || !(jr.journals || {})[id]);
  const journalInfo = (jr, calls = 0) => ({
    journals: Object.keys(jr.journals || {}).length, accounts: (jr.accounts || []).length,
    accounts_left: jr.todo ? jr.todo.length : 0, pending: jr.todo ? pendingJournals(jr).length : 0,
    done: !!(jr.at && !jr.todo), at: jr.at || null, blocked_until: jr.blocked_until || null, calls,
  });

  // ── One step for a company ─────────────────────────────────────────────────
  async function step(company, { until = Date.now() + 200000, by = 'scheduler', force = false } = {}) {
    const co = C.companyById(company);
    if (!co) throw Object.assign(new Error('Unknown company'), { status: 400 });
    if (!(await lease(company, by))) return { ...(await store.read(`status_${company}`, {})), busy: true };
    const paceMs = S.pace_ms;
    const errors = [];
    const room = (calls, pace = paceMs) => Date.now() < until - calls * pace - 1500;
    let fetched = 0, queued = 0, idx = null, lists = {}, jstat = null;
    try {
      const fy = windowNow();                   // the financial year less the part the user uploads (fy.from = Zoho's first day)
      idx = await store.read(`idx_${company}`, idxDef());
      if (idx.fy !== fy.label) { await clearCompany(company, idx); idx = { ...idxDef(), fy: fy.label }; }
      if ((idx.from || fy.fy_from) !== fy.from) await moveWindow(company, idx, fy);
      // what is kept from a document changed (compact.js COMPACT_V): read every document again
      if (idx.compact_v !== K.COMPACT_V) {
        idx.inv_sig = {}; idx.cn_sig = {}; idx.compact_v = K.COMPACT_V;
        await store.update(`jr_${company}`, jrDef(), j => { j.sig = {}; j.at = ''; });
      }
      if (idx.cn_compact_v !== K.CN_COMPACT_V) { idx.cn_sig = {}; idx.cn_compact_v = K.CN_COMPACT_V; }   // credit notes only
      // 1. organisation facts
      let meta = await store.read(`meta_${company}`, null);
      if (force || !meta || meta.v !== META_V || ageMs(meta.at) > S.meta_hours * HOUR) {
        try { meta = await readMeta(co, paceMs); await store.write(`meta_${company}`, meta); }
        catch (e) { if (e.name === 'ZohoLimit') throw e; errors.push(`Custom fields / accounts / items: ${errText(e)}`); meta = meta || {}; }
      }
      // 2. lists
      for (const kind of ['inv', 'cn']) {
        if (!room(3)) break;
        try {
          const L = await listKind(co, idx, kind, fy, { force, paceMs, room });
          lists[kind] = L;
          for (const id of L.gone) { if (kind === 'inv') await dropInvoice(company, idx, id); else await dropCreditNote(company, idx, id); }
          for (const id of L.verify.slice(0, 80)) {
            if (!room(1)) break;
            try { await zr.get(co.org_id, `${KINDS[kind].path}/${id}`, {}, { paceMs }); idx[`${kind}_sig`][id] = 'recheck'; }
            catch (e) {
              if (isGone(e)) { if (kind === 'inv') await dropInvoice(company, idx, id); else await dropCreditNote(company, idx, id); }
              else if (e.name === 'ZohoLimit') throw e; else errors.push(`${KINDS[kind].label} ${(idx[kind][id] || {}).number || id}: ${errText(e)}`);
            }
          }
        } catch (e) { if (e.name === 'ZohoLimit') throw e; errors.push(`${KINDS[kind].label} list: ${errText(e)}`); }
      }
      await store.write(`idx_${company}`, idx);
      // 3. details (newest first, invoices and credit notes together)
      const cnDoc = await store.read(`cn_${company}`, { creditnotes: {} });
      const storedInv = new Set(Object.keys(idx.inv_month));
      const queue = [];
      for (const [id, r] of Object.entries(idx.inv)) {
        if (r.status === 'void') { if (storedInv.has(id)) { const m = idx.inv_month[id]; await store.update(`inv_${company}_${m}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[id]; }); delete idx.inv_month[id]; } idx.inv_sig[id] = K.sigOf(r); continue; }
        if (idx.inv_sig[id] !== K.sigOf(r) || !storedInv.has(id)) queue.push({ kind: 'inv', r });
      }
      for (const [id, r] of Object.entries(idx.cn)) {
        if (r.status === 'void') { if (cnDoc.creditnotes[id]) await store.update(`cn_${company}`, { creditnotes: {} }, x => { delete x.creditnotes[id]; }); idx.cn_sig[id] = K.sigOf(r); continue; }
        if (idx.cn_sig[id] !== K.sigOf(r) || !cnDoc.creditnotes[id]) queue.push({ kind: 'cn', r });
      }
      queue.sort((a, b) => String(b.r.date).localeCompare(String(a.r.date)));
      queued = queue.length;
      const invBuckets = new Map(); const cnBucket = {};
      const flush = async () => {
        for (const [m, invs] of invBuckets) {
          await store.update(`inv_${company}_${m}`, { invoices: {} }, d => { d.invoices = d.invoices || {}; Object.assign(d.invoices, invs); });
          if (!idx.months.includes(m)) idx.months.push(m);
        }
        invBuckets.clear();
        idx.months.sort();
        if (Object.keys(cnBucket).length) {
          await store.update(`cn_${company}`, { creditnotes: {} }, d => { d.creditnotes = d.creditnotes || {}; Object.assign(d.creditnotes, cnBucket); });
          for (const k of Object.keys(cnBucket)) delete cnBucket[k];
        }
        await store.write(`idx_${company}`, idx);
        // the counts too: during the very first reading the screen would otherwise say "24 of 0 invoices read"
        await store.update(`status_${company}`, {}, st => {
          st.progress_at = new Date().toISOString(); st.invoices_read = Object.keys(idx.inv_month).length; st.remaining = Math.max(0, queued - fetched);
          st.invoices = Object.keys(idx.inv).length; st.creditnotes = Object.keys(idx.cn).length;
        });
      };
      for (const { kind, r } of queue) {
        if (!room(2)) break;
        const D = KINDS[kind];
        try {
          const d = (await zr.get(co.org_id, `${D.path}/${r.id}`, {}, { paceMs }))[D.detailKey];
          if (!d) throw new Error(`Zoho returned no ${D.label.toLowerCase()}`);
          const doc = D.compact(d);
          if (kind === 'inv') {
            if (doc.date < fy.from || doc.date > fy.to) { await dropInvoice(company, idx, r.id); continue; }
            const m = monthOf(doc.date), old = idx.inv_month[r.id];
            if (old && old !== m) await store.update(`inv_${company}_${old}`, { invoices: {} }, x => { if (x.invoices) delete x.invoices[r.id]; });
            if (!invBuckets.has(m)) invBuckets.set(m, {});
            invBuckets.get(m)[r.id] = doc;
            idx.inv_month[r.id] = m;
            idx.inv_sig[r.id] = K.sigOf(r);
          } else {
            if (doc.date < fy.from || doc.date > fy.to) { await dropCreditNote(company, idx, r.id); continue; }
            cnBucket[r.id] = doc;
            idx.cn_sig[r.id] = K.sigOf(r);
          }
          fetched++;
          if (fetched % 25 === 0) await flush();
        } catch (e) {
          if (e.name === 'ZohoLimit') { errors.push(e.message); break; }
          if (isGone(e)) { if (kind === 'inv') await dropInvoice(company, idx, r.id); else await dropCreditNote(company, idx, r.id); continue; }
          errors.push(`${D.label} ${r.number || r.id}: ${errText(e)}`);
          if (errors.length >= 8) break;
        }
      }
      await flush();
      // 4. revenue journals (once a day, resumable)
      if (meta && meta.accounts && fetched >= queued && room(3, S.ledger_pace_ms)) jstat = await journalsStep(co, meta, fy, { force, room, errors });
    } catch (e) {
      errors.push(errText(e));
    } finally {
      const remaining = Math.max(0, queued - fetched);
      const jrNow = idx ? await store.read(`jr_${company}`, null).catch(() => null) : null;
      const jinfo = jrNow ? journalInfo(jrNow, jstat ? jstat.calls || 0 : 0) : null;
      await store.update(`status_${company}`, {}, st => {
        st.running_until = null;
        st.last_step_at = new Date().toISOString(); st.last_step_by = by;
        st.fy = idx ? idx.fy : st.fy;
        st.zoho_from = idx ? idx.from || '' : st.zoho_from || '';
        st.fetched_last = fetched; st.remaining = remaining;
        st.invoices = idx ? Object.keys(idx.inv).length : st.invoices || 0;
        st.invoices_read = idx ? Object.keys(idx.inv_month).length : st.invoices_read || 0;
        st.creditnotes = idx ? Object.keys(idx.cn).length : st.creditnotes || 0;
        st.lists_full_at = idx ? (idx.inv_full_at && idx.cn_full_at ? (idx.inv_full_at < idx.cn_full_at ? idx.inv_full_at : idx.cn_full_at) : '') : st.lists_full_at;
        if (lists.inv) st.inv_list_complete = lists.inv.reachedEnd;
        if (jinfo) st.journals = jinfo;
        if (!remaining && !errors.length && jinfo && jinfo.done && lists.inv && lists.inv.reachedEnd && lists.cn && lists.cn.reachedEnd) st.last_complete_at = st.last_step_at;
        st.errors = errors.slice(0, 8);
      });
    }
    return store.read(`status_${company}`, {});
  }

  /** Read one invoice / credit note again right away (after a change written to Zoho) */
  async function refreshDoc(company, kind, id) {
    const co = C.companyById(company);
    const D = KINDS[kind];
    const d = (await zr.get(co.org_id, `${D.path}/${id}`, {}, { paceMs: 300 }))[D.detailKey];
    const doc = D.compact(d);
    await store.update(`idx_${company}`, idxDef(), async idx => {
      // the list row's own figures are in the document's currency: keep them so, or the next list would look like a change
      const rate = doc.rate || 1;
      const row = { id: doc.id, number: doc.number, date: doc.date, status: doc.status, customer: doc.customer, branch: doc.branch, total: kind === 'inv' ? doc.fcy_total : K.r2(doc.total / rate),
        inr_total: doc.total, balance: K.r2((doc.balance || 0) / rate), lmt: doc.lmt };
      idx[kind][id] = row;
      idx[`${kind}_sig`][id] = K.sigOf(row);
      if (kind === 'inv') await putInvoice(company, idx, doc);
      else await store.update(`cn_${company}`, { creditnotes: {} }, x => { x.creditnotes = x.creditnotes || {}; x.creditnotes[id] = doc; });
    });
    return doc;
  }

  return { step, loadCompany, refreshDoc, fyNow, windowNow };
}

module.exports = { create, lmtMs, idxDef };
