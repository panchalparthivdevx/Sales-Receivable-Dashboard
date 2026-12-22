/**
 * Management Cash Flow — Inflow calculations (pure functions, no Zoho, no storage).
 *
 * The user's workbook "Cashflow Format.xlsx":
 *   Cashflow Summery  months across (from November 2026), a Total column, and these rows:
 *                       Bank Balance in Current Accounts   ='Bank Balances'!B5   (opening month only)
 *                       Bank Balance in ESCROW Accounts    ='Bank Balances'!B16  (opening month only)
 *                       Client Receivables (3 groups)      ='Client Receivables'!Q6 / X6 / AE6 … — the Outstanding Amount, the last of the
 *                                                          seven columns of each month — made here the total of every client of the group
 *                       Other Inflows                      lines the team adds, amounts per month
 *                       Total Inflow                       =SUM(B2:B12): each amount once (the "Other Inflows" heading row is empty)
 *   Client Receivables per client: Branch, Client, contract fields, then per month the seven columns
 *                       Basic Amount · Invoice Amt. · TDS · Receivable Amount · Payment Received Date · Payment Received Amount · Outstanding Amount
 *
 * An invoice belongs to the month of its invoice date, for good: a November invoice paid in December stays in November's block
 * (its outstanding falls to zero on the December payment date) and is counted once.
 *
 * Figures of one invoice as at a date A (A = "current" means everything Zoho holds now):
 *   Invoice Amt.        Zoho total + TDS booked on the invoice  (= Basic + GST; Zoho's total is already net of invoice TDS)
 *   Basic Amount        Invoice Amt. − GST
 *   TDS                 TDS on the invoice + TDS withheld on the customer payments applied to it up to A — each deduction once
 *   Receivable Amount   Invoice Amt. − TDS
 *   Payment Received    cash applied to the invoice by payments dated up to A (a payment dated before the invoice — an advance —
 *                       counts from the invoice date, when Zoho applied it)
 *   Outstanding         Receivable − Payment Received − credit notes applied up to A − write-off
 * With A = today the outstanding equals Zoho's own balance of the invoice; any difference is flagged.
 */

'use strict';

const M = require('./months');
const IC = require('./inflowConfig');
const K = require('./contracts');
const PD = require('./period');

const r2 = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return v === 0 ? 0 : v; };   // never −0
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const FAR = '9999-12-31';
const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9%]+/g, ' ').trim();

// ── Zoho → stored invoice ─────────────────────────────────────────────────────

/** The list row's signature: an invoice is read again when one of these changes in Zoho */
const listSig = r => [r.last_modified_time || '', r.status || '', num(r.total), num(r.balance), num(r.write_off_amount)].join('|');

/**
 * GET /invoices/{id} (+ /payments, + /creditsapplied) → what is kept.
 * Zoho's detail of this organisation answers empty payments/credits arrays, so they come from the two sub-lists.
 */
/**
 * The invoice's "Invoice Category" (Zoho custom field cf_invoice_category: Managed Space, Co-working Space, Internet Charges …).
 * The list rows carry it as cf_invoice_category; the detail as custom_fields[] (api_name) or custom_field_hash. Zoho keeps some
 * options with a trailing space ("Managed Space "), so it is trimmed.
 */
function categoryOf(d, listRow) {
  const pick = x => (x === undefined || x === null ? '' : String(x).trim());
  if (listRow && pick(listRow.cat)) return pick(listRow.cat);   // the list row as kept in the index
  for (const r of [listRow, d]) {
    if (!r) continue;
    const v = pick(r.cf_invoice_category_unformatted) || pick(r.cf_invoice_category);
    if (v) return v;
  }
  if (d) {
    const f = (Array.isArray(d.custom_fields) ? d.custom_fields : []).find(x => x && (x.api_name === 'cf_invoice_category' || x.placeholder === 'cf_invoice_category'));
    if (f && pick(f.value)) return pick(f.value);
    if (d.custom_field_hash && pick(d.custom_field_hash.cf_invoice_category)) return pick(d.custom_field_hash.cf_invoice_category);
  }
  return '';
}

/** The invoice's lines as kept: Zoho item id, item name, line amount before tax (item_total) — for the contracts per item */
const linesOf = d => (Array.isArray(d && d.line_items) ? d.line_items : []).map(l => ({ id: String(l.item_id || ''), name: String(l.name || '').trim().slice(0, 120), amt: num(l.item_total) }));

function compactInvoice(d, pays = [], cns = [], listRow = {}) {
  const total = num(d.total), tds = num(d.tds_amount), tax = num(d.tax_total);
  return {
    id: String(d.invoice_id), no: d.invoice_number || '', date: d.date || '', due: d.due_date || '', status: d.status || '', cat: categoryOf(d, listRow), lines: linesOf(d),
    cust: String(d.customer_id || listRow.customer_id || ''), cname: d.customer_name || listRow.customer_name || '',
    bid: String(d.branch_id || listRow.branch_id || ''), bname: d.branch_name || listRow.branch_name || '',
    sub: num(d.sub_total), tax, adj: num(d.adjustment), total, tds, gross: r2(total + tds), bal: num(d.balance),
    paid: num(d.payment_made), wh: num(d.tax_amount_withheld), cn: num(d.credits_applied), wo: num(d.write_off_amount),
    lpd: d.last_payment_date || '', ref: String(d.reference_number || '').slice(0, 120),
    pays: (pays || []).map(p => ({ id: String(p.payment_id || ''), no: p.payment_number || '', date: p.date || '', amt: num(p.amount), wh: num(p.tax_amount_withheld),
      ref: String(p.reference_number || '').slice(0, 120), mode: p.payment_mode || '' })),
    cns: (cns || []).map(c => ({ id: String(c.creditnote_id || ''), no: c.creditnotes_number || c.creditnote_number || '', date: c.credited_date || c.date || '', amt: num(c.amount_applied ?? c.amount) })),
    sig: listSig(listRow.invoice_id ? listRow : d), read_at: new Date().toISOString(),
  };
}

const counts = inv => inv && inv.status !== 'void' && inv.status !== 'draft';

/** One invoice's seven columns as at date A (FAR = everything Zoho holds now). null when the invoice did not exist at A. */
function invoiceAt(inv, asOf = FAR) {
  if (!inv || !inv.date || inv.date > asOf) return null;
  const eff = d => (!d || d < inv.date ? inv.date : d);
  const P = (inv.pays || []).filter(p => eff(p.date) <= asOf);
  const N = (inv.cns || []).filter(c => eff(c.date) <= asOf);
  const woOn = eff(inv.lpd || inv.date);
  const wo = inv.wo > 0 && woOn <= asOf ? inv.wo : 0;
  const tdsPay = r2(sum(P, p => p.wh));
  const tds = r2(inv.tds + tdsPay);
  const rec = r2(inv.gross - tds);
  const received = r2(sum(P, p => p.amt));
  const credits = r2(sum(N, c => c.amt));
  return {
    basic: r2(inv.gross - inv.tax), inv: inv.gross, gst: inv.tax, tds, tds_inv: inv.tds, tds_pay: tdsPay, rec, received, credits, wo, wo_on: wo ? woOn : '',
    out: r2(rec - received - credits - wo),
    pays: P.map(p => ({ ...p, eff: eff(p.date) })), cns: N.map(c => ({ ...c, eff: eff(c.date) })),
  };
}

/** Our full-time outstanding against Zoho's balance (₹) — 0 when they agree */
const zohoDiff = inv => { const a = invoiceAt(inv, FAR); return a ? r2(a.out - inv.bal) : 0; };

// ── Months ────────────────────────────────────────────────────────────────────

function monthsBetween(from, to) {
  const out = [];
  for (let m = from; m <= to && out.length < 120; m = M.addMonths(m, 1)) out.push(m);
  return out;
}

/** The report's months: from the opening month (never before the reading window) for a rolling 12 months, or to the chosen month */
function rangeOf({ from, to, start, today, ahead = IC.DEFAULTS.months_ahead, max = IC.DEFAULTS.max_months }) {
  const f = IC.isMonth(from) && from >= start ? from : start;
  const cur = String(today).slice(0, 7);
  const defTo = [M.addMonths(f, ahead), M.addMonths(cur, 3)].sort().pop();
  let t = IC.isMonth(to) && to >= f ? to : defTo;
  if (M.monthDiff(f, t) >= max) t = M.addMonths(f, max - 1);
  // prior: the months of the financial year before the opening month, shown as one combined block (22 Dec 2026)
  return { from: f, to: t, months: monthsBetween(f, t), bank_as_of: M.monthEnd(M.addMonths(f, -1)), prior: M.priorOf(f) };
}

// ── Bank balances ─────────────────────────────────────────────────────────────

/** Zoho balance sheet → { account_id: { name, total } } (every node that is an account, at any depth) */
function balanceSheetRows(bs) {
  const out = {};
  const walk = n => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.account_id) out[String(n.account_id)] = { name: n.name || n.account_name || '', total: num(n.total) };
    for (const v of Object.values(n)) if (Array.isArray(v) && v.length && typeof v[0] === 'object') walk(v);
  };
  walk(bs && (bs.balance_sheet || bs.balancesheet || bs));
  return out;
}

/** The Zoho bank account of a workbook row: the same name, else the only bank account carrying the row's identifier */
function autoMatch(row, accounts) {
  const bank = (accounts || []).filter(a => a.type === 'bank' || a.type === 'cash' || !a.type);
  const n = norm(row.label);
  const exact = bank.filter(a => norm(a.name) === n);
  if (exact.length === 1) return exact[0];
  const id = String(row.ident || '').toLowerCase();
  if (id.length < 4) return null;
  const hits = bank.filter(a => String(a.name || '').toLowerCase().includes(id) || (id.length >= 6 && String(a.number || '').toLowerCase().includes(id)));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The workbook's account rows with their Zoho account, balance and status.
 *   status ok         balance read (₹0 is a real balance)
 *          unmapped   no Zoho bank account found for the row → the team chooses one
 *          missing    mapped, but Zoho's balance sheet for the date has no line for the account
 *          error      the balance sheet could not be read
 *          not_read   not read from Zoho yet
 */
function bankView({ rows = [], overrides = {}, accounts = null, bs = null, asOf }) {
  const accList = (accounts && accounts.rows) || [];
  const byId = new Map(accList.map(a => [String(a.id), a]));
  const out = rows.map((r, i) => {
    const o = overrides[r.id];
    let acc = null, mappedBy = '';
    if (o && o.zoho_account_id) { acc = byId.get(String(o.zoho_account_id)) || { id: String(o.zoho_account_id), name: o.zoho_name || 'Zoho account' }; mappedBy = 'team'; }
    else if (accounts) { acc = autoMatch(r, accList); mappedBy = acc ? 'auto' : ''; }
    let status, balance = null, message = '';
    if (!acc) { status = accounts ? 'unmapped' : 'not_read'; message = accounts ? 'No Zoho bank account matches this name or identifier — choose the Zoho account' : 'Zoho\'s bank accounts have not been read yet'; }
    else if (bs && bs.error) { status = 'error'; message = `Zoho's balance sheet at ${asOf} could not be read: ${bs.error}`; }
    else if (!bs || !bs.rows) { status = 'not_read'; message = `The balance at ${asOf} has not been read from Zoho yet`; }
    else if (!bs.rows[acc.id]) { status = 'missing'; message = `Zoho's balance sheet at ${asOf} has no line for "${acc.name}" — check the account in Zoho (inactive or deleted?)`; }
    else { status = 'ok'; balance = r2(bs.rows[acc.id].total); }
    return { id: r.id, group: r.group, label: r.label, ident: r.ident || '', order: i + 1, zoho_account_id: acc ? acc.id : '', zoho_name: acc ? acc.name : '',
      zoho_number: acc ? acc.number || '' : '', zoho_active: acc ? acc.active !== false : null, mapped_by: mappedBy, status, balance, message };
  });
  const sub = {};
  for (const g of IC.BANK_GROUPS) {
    const R = out.filter(r => r.group === g.key);
    const attention = R.filter(r => r.status !== 'ok');
    sub[g.key] = { label: g.total, total: r2(sum(R.filter(r => r.status === 'ok'), r => r.balance)), count: R.length, incomplete: attention.length > 0, attention: attention.map(r => r.label) };
  }
  return { as_of: asOf, rows: out, current: sub.current, escrow: sub.escrow, total: r2(sub.current.total + sub.escrow.total), incomplete: sub.current.incomplete || sub.escrow.incomplete,
    read_at: bs && bs.at ? bs.at : null, accounts_at: accounts && accounts.at ? accounts.at : null };
}

// ── Clients ───────────────────────────────────────────────────────────────────

const linkKey = (cust, bid) => `${cust}|${bid || ''}`;
const autoId = (cust, bid) => `z:${cust}:${bid || '0'}`;
/** The Zoho customer + branch pairs of a client row (a row made from Zoho has its own pair unless the team changed it) */
function linksOf(row) {
  if (Array.isArray(row.links)) return row.links.map(l => ({ cust: String(l.cust), bid: String(l.bid || '') }));
  const m = /^z:([^:]+):(.+)$/.exec(String(row.id || ''));
  return m ? [{ cust: m[1], bid: m[2] === '0' ? '' : m[2] }] : [];
}
const autoGroup = (cname, icNames) => ((icNames || []).some(h => h && norm(cname).includes(norm(h))) ? 'intercompany' : 'regular');

/** Persisted rows (not removed) and which row each Zoho customer + branch pair belongs to */
function claims(doc) {
  const rows = new Map(), claim = new Map();
  for (const r of Object.values((doc && doc.clients) || {})) {
    if (!r || r.deleted) continue;
    rows.set(r.id, r);
    for (const l of linksOf(r)) { const k = linkKey(l.cust, l.bid); if (!claim.has(k)) claim.set(k, r.id); }
  }
  return { rows, claim };
}

// citem = Basic Amount of the invoice lines of the client's contracted items. Since 16 Dec 2026 the screen shows Monthly Billing less
// the Basic Amount instead (client rows: less `basic`; item rows: less the item's own cells[m].amt), so citem is no longer shown.
const blankCell = () => ({ basic: 0, inv: 0, tds: 0, rec: 0, received: 0, credits: 0, wo: 0, out: 0, citem: 0, n: 0, citem_n: 0, dates: [], invoices: [], citem_invoices: [] });
const CELL_NUM = ['basic', 'inv', 'tds', 'rec', 'received', 'credits', 'wo', 'out', 'citem'];
function addTo(cell, at, key) {
  for (const k of CELL_NUM) if (k !== 'citem') cell[k] = r2(cell[k] + at[k]);
  cell.n += 1;
  for (const p of at.pays) if (p.amt > 0 || p.wh > 0) cell.dates.push(p.eff);
  cell.invoices.push(key);
}
const finishCell = c => ({ ...c, dates: [...new Set(c.dates)].sort() });

// ── Contracts per item (lib/contracts.js) ────────────────────────────────────

/** A contract's item matches an invoice line: same Zoho item id, else (no id kept) the same name */
const lineMatches = (c, l) => (c.item_id ? String(l.id) === String(c.item_id) : !!c.item_name && norm(l.name) === norm(c.item_name));
/** "Monthly Billing" of a contract for a month (a contract, or plain terms read as its first terms) */
const contractMonth = K.contractMonth;
/** The client's Monthly Billing for a month: one contract → its own figure; several → their total ({ src: 'items' }) */
function budgetOf(v, m) {
  const list = v.contracts.map(c => c.budget[m]).filter(Boolean);
  if (!list.length) return null;
  if (v.contracts.length === 1) return list[0];
  return { amount: r2(sum(list, b => b.amount)), src: 'items', n: list.length };
}

// ── The whole inflow view ─────────────────────────────────────────────────────

/** One invoice as the drill-downs show it (its seven columns as at asOf in `at`) */
function invoiceEntry(coId, inv, at, rowKey, cat, asOf = FAR) {
  return { key: `${coId}:${inv.id}`, company: coId, id: inv.id, no: inv.no, date: inv.date, due: inv.due, status: inv.status, cat, cname: inv.cname, bname: inv.bname, row: rowKey,
    lines: inv.lines || null, zoho_total: inv.total, zoho_balance: inv.bal, write_off: inv.wo, ref: inv.ref, diff: asOf === FAR ? zohoDiff(inv) : null, at };
}

/**
 * Invoices asked for by id (the drill-downs of the combined months, whose invoices the view leaves out to stay small — 22 Dec 2026):
 * co, doc (inflow_<co>), invoices (stored), rows (index list rows, for the category), ids → { key → entry }
 */
function invoiceEntries({ co, doc, invoices, rows = {}, ids, asOf = FAR }) {
  const { claim } = claims(doc || {});
  const want = new Set((ids || []).map(String));
  const out = {};
  for (const inv of invoices || []) {
    if (!want.has(String(inv.id)) || !counts(inv)) continue;
    const at = invoiceAt(inv, asOf);
    if (!at) continue;
    const id = claim.get(linkKey(inv.cust, inv.bid)) || autoId(inv.cust, inv.bid);
    const cat = inv.cat || (rows[inv.id] && rows[inv.id].cat) || '';
    const e = invoiceEntry(co.id, inv, at, `${co.id}:${id}`, cat, asOf);
    out[e.key] = e;
  }
  return out;
}

/**
 * parts: one per company { co: {id,name}, doc (inflow_<co>), invoices: [stored], bank: bankView(…), pre: [list rows before the window], status,
 *        rows: {invoice id → latest list row} (optional; supplies the category of invoices read before it was kept) }
 * → summary (the Cashflow Summery sheet), groups (the Client Receivables sheet), bank, others, invoices (for the drill-downs), notices
 */
function buildInflow({ parts, months, from, asOf = FAR, icNames = IC.DEFAULTS.intercompany_names, windowStart, today = M.todayIST(), prior = null }) {
  // prior: the combined months before the opening month (22 Dec 2026) — worked out month by month with the others, then added into one
  // cell under its key; its invoices stay out of `invoices` (the screen asks for them when a figure is clicked)
  const span = PD.spanOf(months, prior), keys = PD.keysOf(months, prior);
  const inRange = new Set(span);
  const priorSet = new Set(prior ? prior.months : []);
  const first = prior ? prior.from : from;
  const multi = parts.length > 1;
  const viewRows = [];
  const invoices = {};
  const notices = { earlier: { count: 0, out: 0, rows: [] }, mismatches: [], pending: 0, lines_pending: 0 };
  /** A contract as the screens get it: terms in force today, the next dated change, its versions, Monthly Billing and item amounts */
  const contractView = c => ({
    id: c.id, item_id: c.item_id || '', item_name: c.item_name || '', legacy: !!c.legacy,
    now: K.termsAt(c, today), upcoming: K.nextChange(c, today),
    versions: [...(c.versions || [])].sort((a, b) => (a.from || '').localeCompare(b.from || '')).map(v => ({ from: v.from || '', fields: { ...v.fields }, at: v.at || '', by: v.by || '', via: v.via || '' })),
    by_month: { ...(c.by_month || {}) }, budget: {}, cells: {}, versions_raw: c.versions || [],
    diff_notes: { ...(c.diff_notes || {}) },          // the item row's comments on its Difference, per month (19 Dec 2026)
  });

  for (const p of parts) {
    const { co } = p;
    const doc = p.doc || {};
    const { rows: saved, claim } = claims(doc);
    const byId = new Map();
    const view = (id, cname, bname) => {
      if (byId.has(id)) return byId.get(id);
      const s = saved.get(id) || null;
      const links = s ? linksOf(s) : linksOf({ id });
      const v = {
        key: `${co.id}:${id}`, company: co.id, company_name: co.name, id, source: s ? (s.source || (id.startsWith('z:') ? 'zoho' : 'manual')) : 'zoho', saved: !!s,
        group: (s && IC.GROUP_KEYS.includes(s.group) && s.group) || autoGroup(cname || (s && s.zoho_cname), icNames),
        group_set_by: s && s.group ? (s.src && s.src.group) || 'manual' : 'auto',
        zoho_cname: cname || (s && s.zoho_cname) || '', zoho_bname: bname || (s && s.zoho_bname) || '', latest: '',
        client_label: (s && s.client_label) || '', branch_label: (s && s.branch_label) || '',
        links, manual: {}, src: (s && s.src) || {}, notes: (s && s.notes) || '', history: ((s && s.history) || []).slice(-30),
        updated_by: (s && s.updated_by) || '', updated_at: (s && s.updated_at) || '', created_by: (s && s.created_by) || '', cells: {},
        contracts: K.contractsOf(s).map(contractView), budget: {},
        diff_notes: { ...((s && s.diff_notes) || {}) },  // comments on the client row's Difference, per month: { text, by, at, earlier }
      };
      // the terms in force today of a client with one contract (for a client with several, each item line has its own)
      const one = v.contracts.length === 1 ? v.contracts[0].now : null;
      for (const f of IC.MANUAL_FIELDS) v.manual[f] = one && one[f] !== undefined && one[f] !== null ? one[f] : '';
      byId.set(id, v);
      return v;
    };
    for (const s of saved.values()) view(s.id);

    for (const inv of p.invoices || []) {
      if (!counts(inv)) continue;
      const m = inv.date.slice(0, 7);
      const key = `${co.id}:${inv.id}`;
      const at = invoiceAt(inv, asOf);
      if (asOf === FAR && Math.abs(zohoDiff(inv)) > 1) notices.mismatches.push({ key, no: inv.no, cname: inv.cname, ours: invoiceAt(inv, FAR).out, zoho: inv.bal });
      if (!at) continue;
      if (m < first) {
        if (at.out > 0.5) { notices.earlier.count++; notices.earlier.out = r2(notices.earlier.out + at.out); notices.earlier.rows.push({ company: co.id, no: inv.no, date: inv.date, cname: inv.cname, bname: inv.bname, out: at.out, source: 'read' }); }
        continue;
      }
      if (!inRange.has(m)) continue;
      const id = claim.get(linkKey(inv.cust, inv.bid)) || autoId(inv.cust, inv.bid);
      const v = view(id, inv.cname, inv.bname);
      if (inv.date >= v.latest) { v.latest = inv.date; v.zoho_cname = inv.cname || v.zoho_cname; v.zoho_bname = inv.bname || v.zoho_bname; }
      // category: from the invoice as read, else from the latest list row (invoices read before the category was kept)
      const cat = inv.cat || (p.rows && p.rows[inv.id] && p.rows[inv.id].cat) || '';
      const cell = v.cells[m] || (v.cells[m] = blankCell());
      addTo(cell, at, key);
      // like for like: the lines of the client's contracted items (one contract per item)
      if (!Array.isArray(inv.lines)) notices.lines_pending++;
      for (const c of v.contracts) {
        const ls = (inv.lines || []).filter(l => lineMatches(c, l));
        if (!ls.length) continue;
        const a = r2(sum(ls, l => l.amt));
        const cc = c.cells[m] || (c.cells[m] = { amt: 0, n: 0, invoices: [] });
        cc.amt = r2(cc.amt + a); cc.n++; cc.invoices.push(key);
        cell.citem = r2(cell.citem + a);
        if (!cell.citem_invoices.includes(key)) { cell.citem_invoices.push(key); cell.citem_n++; }
      }
      if (!priorSet.has(m)) invoices[key] = invoiceEntry(co.id, inv, at, v.key, cat, asOf);
    }
    // invoices dated before the reading window, still unpaid today (Zoho's list): not part of the format, shown as a notice
    for (const r of p.pre || []) {
      if (!(num(r.balance) > 0.5) || !r.date || r.date >= (windowStart || first) || r.status === 'void' || r.status === 'draft') continue;
      notices.earlier.count++; notices.earlier.out = r2(notices.earlier.out + num(r.balance));
      notices.earlier.rows.push({ company: co.id, no: r.invoice_number, date: r.date, cname: r.customer_name, bname: r.branch_name || '', out: num(r.balance), source: 'zoho_list' });
    }
    notices.pending += (p.status && p.status.remaining) || 0;
    for (const v of byId.values()) {
      v.client = v.client_label || v.zoho_cname || '(no client name)';
      v.branch = v.branch_label || v.zoho_bname || '';
      v.name_corrected = !!(v.client_label || v.branch_label);
      for (const m of Object.keys(v.cells)) v.cells[m] = finishCell(v.cells[m]);
      for (const c of v.contracts) {
        for (const m of span) { const b = K.contractMonth({ versions: c.versions_raw, by_month: c.by_month }, m); if (b) c.budget[m] = b; }
        delete c.versions_raw;
        if (prior) { PD.foldBudgetInto(c.budget, prior); PD.foldInto(c.cells, prior); }
      }
      if (prior) PD.foldInto(v.cells, prior);
      for (const m of keys) { const b = budgetOf(v, m); if (b) v.budget[m] = b; }
      // a row made from Zoho is shown while it has invoices in the months shown or the team has kept details for it
      if (v.saved || Object.keys(v.cells).length) viewRows.push(v);
    }
  }

  const groups = IC.GROUPS.map(g => {
    const clients = viewRows.filter(v => v.group === g.key)
      .sort((a, b) => a.branch.localeCompare(b.branch) || a.client.localeCompare(b.client) || a.company.localeCompare(b.company));
    const totals = {};
    for (const m of keys) {
      const t = blankCell();
      for (const c of clients) { const x = c.cells[m]; if (!x) continue; for (const k of CELL_NUM) t[k] = r2(t[k] + x[k]); t.n += x.n; t.citem_n += x.citem_n; t.invoices.push(...x.invoices); t.citem_invoices.push(...x.citem_invoices); }
      totals[m] = { ...t, dates: [], budget: r2(sum(clients, c => (c.budget[m] ? c.budget[m].amount : 0))) };
    }
    const contract = r2(sum(clients, c => sum(c.contracts, k => k.now.monthly_amount)));
    const deposits = r2(sum(clients, c => sum(c.contracts, k => k.now.security_deposit)));
    return { key: g.key, label: g.label, summary_label: g.summary, clients, totals, contract, deposits };
  });

  // other inflows: the lines the team added, amounts per month
  const others = [];
  for (const p of parts) for (const o of (p.doc && p.doc.others) || []) {
    if (!o || o.deleted) continue;
    const cells = {};
    for (const m of months) if (num(o.amounts && o.amounts[m])) cells[m] = r2(o.amounts[m]);
    const outside = Object.entries(o.amounts || {}).filter(([m, a]) => !inRange.has(m) && num(a)).map(([m, a]) => ({ month: m, amount: r2(a) }));
    others.push({ key: `${p.co.id}:${o.id}`, company: p.co.id, company_name: p.co.name, id: o.id, name: o.name, label: multi ? `${o.name} (${p.co.name})` : o.name,
      amounts: o.amounts || {}, notes: o.notes || '', cells, total: r2(sum(Object.values(cells), x => x)), outside,
      created_by: o.created_by || '', created_at: o.created_at || '', updated_by: o.updated_by || '', updated_at: o.updated_at || '', history: (o.history || []).slice(-30) });
  }
  others.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  // bank balances: the opening month only (='Bank Balances'!B5 and B16 sit in the first month's column)
  const bankParts = parts.map(p => ({ company: p.co.id, company_name: p.co.name, ...(p.bank || bankView({ rows: [], asOf: '' })) }));
  const bankSum = k => ({ total: r2(sum(bankParts, b => b[k].total)), incomplete: bankParts.some(b => b[k].incomplete), attention: bankParts.flatMap(b => b[k].attention), count: sum(bankParts, b => b[k].count) });
  const bank = { as_of: bankParts[0] ? bankParts[0].as_of : '', companies: bankParts, current: bankSum('current'), escrow: bankSum('escrow') };
  bank.total = r2(bank.current.total + bank.escrow.total);

  const row = (key, label, cells, extra = {}) => ({ key, label, cells, total: r2(sum(Object.values(cells), x => x)), ...extra });
  const opening = v => ({ [from]: v });
  const rows = [
    row('bank_current', IC.BANK_GROUPS[0].summary, bank.current.count ? opening(bank.current.total) : {}, { kind: 'bank', bank: 'current', incomplete: bank.current.incomplete, attention: bank.current.attention }),
    row('bank_escrow', IC.BANK_GROUPS[1].summary, bank.escrow.count ? opening(bank.escrow.total) : {}, { kind: 'bank', bank: 'escrow', incomplete: bank.escrow.incomplete, attention: bank.escrow.attention }),
    ...groups.map(g => row(`group_${g.key}`, g.summary_label, Object.fromEntries(months.map(m => [m, g.totals[m].out])), { kind: 'group', group: g.key })),
  ];
  const otherRows = others.map(o => row(`other_${o.key}`, o.label, o.cells, { kind: 'other', other: o.key }));
  const totalCells = {};
  for (const m of months) totalCells[m] = r2(sum([...rows, ...otherRows], r => r.cells[m] || 0));
  const othersTotal = Object.fromEntries(months.map(m => [m, r2(sum(otherRows, r => r.cells[m] || 0))]));
  const summary = {
    rows, others: otherRows, others_total: { cells: othersTotal, total: r2(sum(Object.values(othersTotal), x => x)) },
    total: { label: 'Total Inflow', cells: totalCells, total: r2(sum(Object.values(totalCells), x => x)) },
  };
  notices.earlier.rows.sort((a, b) => b.out - a.out);
  return { groups, others, bank, summary, invoices, notices, prior: PD.viewOf(prior) };
}

module.exports = {
  r2, num, norm, FAR, listSig, categoryOf, compactInvoice, counts, invoiceAt, zohoDiff, monthsBetween, rangeOf,
  balanceSheetRows, autoMatch, bankView, linkKey, autoId, linksOf, autoGroup, claims, budgetOf, contractMonth, escalationsOn: K.escalationsOn, linesOf, lineMatches, buildInflow,
  invoiceEntry, invoiceEntries,
};
