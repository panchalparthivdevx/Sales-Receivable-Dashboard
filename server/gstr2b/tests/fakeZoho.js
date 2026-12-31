/**
 * A fake Zoho Books organisation for tests. Rows and details have the SHAPE verified against the live DevX / Neddle
 * organisations (list rows without amounts; details with taxes[], line_item_taxes[], custom_field_hash …).
 * All names, numbers and amounts are synthetic.
 */

'use strict';

const { gstin } = require('./helpers');

const ORG = '60099999999';
const REC_A = gstin('24', 'AAFCD1234E');           // Gujarat registration
const REC_B = gstin('27', 'AAFCD1234E', '2');      // Maharashtra registration (same PAN)
const SUP_GJ = gstin('24', 'AAACS1111A');
const SUP_MH = gstin('27', 'AAACR5055K');

const BRANCHES = [
  { id: 'br_a', name: 'Ahmedabad Office', gstin: REC_A, state_code: 'GJ', state: 'Gujarat', active: true, primary: true, registration_id: 'r1' },
  { id: 'br_b', name: 'Mumbai Office', gstin: REC_B, state_code: 'MH', state: 'Maharashtra', active: true, primary: false, registration_id: 'r2' },
  { id: 'br_x', name: 'Unmapped Branch', gstin: '', state_code: '', state: '', active: true, primary: false, registration_id: '' },
];

const tax = (kind, rate, taxable) => {
  const t = Math.round(taxable * rate) / 100;
  return kind === 'igst' ? [{ tax_name: `IGST${rate} (${rate}%)`, tax_amount: t }]
    : [{ tax_name: `SGST${rate / 2} (${rate / 2}%)`, tax_amount: t / 2 }, { tax_name: `CGST${rate / 2} (${rate / 2}%)`, tax_amount: t / 2 }];
};

/** A bill → { row (list shape), detail (detail shape) } */
function bill(o) {
  const taxable = o.taxable ?? 1000, rate = o.rate ?? 18, kind = o.tax || 'intra';
  const taxes = o.rcm || o.noTax ? [] : tax(kind === 'inter' ? 'igst' : 'intra', rate, taxable);
  const taxTotal = taxes.reduce((s, t) => s + t.tax_amount, 0);
  const tds = o.tds ?? 0;
  const total = o.totalOverride ?? (taxable + taxTotal - tds);
  const lmt = o.lmt || '2026-10-15T10:00:00+0530';
  const g = 'gst' in o ? o.gst : SUP_GJ;
  const row = {
    bill_id: o.id, vendor_id: o.vendor || 'v1', vendor_name: o.name || 'Synthetic Vendor', gst_no: g || '', gst_treatment: o.treatment || (g ? 'business_gst' : 'business_none'),
    status: o.status || 'open', bill_number: o.no, reference_number: '', date: o.date || '2026-10-12', currency_code: o.cur || 'INR', total, tds_total: tds, balance: total,
    last_modified_time: lmt, created_time: lmt, is_opening_balance: o.opening ? 'true' : 'false', branch_id: o.branch || 'br_a', branch_name: 'x', location_id: o.branch || 'br_a',
  };
  if (o.inv !== null) { row.cf_vendor_bill_date_unformatted = o.inv || o.date || '2026-10-12'; }
  const lines = [{ line_item_id: 'l1', account_id: 'acc1', account_name: 'Expense', item_total: taxable, tax_percentage: rate, tax_name: kind === 'inter' ? `IGST${rate}` : `GST${rate}`, hsn_or_sac: '', itc_eligibility: 'eligible',
    line_item_taxes: taxes.map(t => ({ ...t, tax_id: 't' })), reverse_charge_tax_amount: o.rcm ? Math.round(taxable * rate) / 100 : undefined, project_id: o.project || '', project_name: o.project ? 'Project X' : '' }];
  const detail = {
    bill_id: o.id, bill_number: o.no, vendor_id: row.vendor_id, vendor_name: row.vendor_name, gst_no: row.gst_no, gst_treatment: row.gst_treatment, status: row.status, date: row.date,
    branch_id: row.branch_id, branch_name: 'x', source_of_supply: kind === 'inter' ? 'MH' : 'GJ', destination_of_supply: o.dest || 'GJ',
    is_reverse_charge_applied: !!o.rcm, is_inclusive_tax: false, sub_total: taxable, tax_total: taxTotal, total, adjustment: o.adjustment ?? 0, discount_total: o.discount ?? 0,
    tds_amount: tds, taxes, line_items: lines, payments: o.payments || [], vendor_credits_applied: 0, balance: total, currency_code: row.currency_code,
    last_modified_time: lmt, created_time: lmt, gst_return_details: { return_period: '', status: '' }, custom_fields: o.inv === null ? [] : [{ api_name: 'cf_vendor_bill_date', value: o.inv || o.date || '2026-10-12' }],
    custom_field_hash: o.inv === null ? {} : { cf_vendor_bill_date_unformatted: o.inv || o.date || '2026-10-12' },
  };
  return { row, detail };
}

function credit(o) {
  const taxable = o.taxable ?? 500, taxes = tax(o.tax === 'inter' ? 'igst' : 'intra', 18, taxable);
  const taxTotal = taxes.reduce((s, t) => s + t.tax_amount, 0);
  const lmt = o.lmt || '2026-10-20T10:00:00+0530';
  const row = { vendor_credit_id: o.id, vendor_credit_number: o.no, reference_number: o.ref || '', status: o.status || 'open', date: o.date || '2026-10-18', vendor_id: 'v1', vendor_name: 'Synthetic Vendor', currency_code: 'INR', total: taxable + taxTotal, last_modified_time: lmt, branch_id: o.branch || 'br_a' };
  const detail = { vendor_credit_id: o.id, vendor_credit_number: o.no, reference_number: row.reference_number, status: row.status, date: row.date, vendor_id: 'v1', vendor_name: row.vendor_name, gst_no: 'gst' in o ? o.gst : SUP_GJ, gst_treatment: 'business_gst',
    branch_id: row.branch_id, source_of_supply: 'GJ', destination_of_supply: 'GJ', sub_total: taxable, total: row.total, taxes, line_items: [{ item_total: taxable, line_item_taxes: taxes }], bill_id: o.bill || 'b1', bill_number: o.billNo || 'INV/1',
    bills_credited: [{ bill_id: o.bill || 'b1', bill_number: o.billNo || 'INV/1' }], last_modified_time: lmt, reason_for_debit_note: 'others', custom_field_hash: o.cfDate ? { cf_bill_date_unformatted: o.cfDate } : {}, custom_fields: [] };
  return { row, detail };
}

function expense(o) {
  const taxable = o.taxable ?? 200, taxes = o.noTax ? [] : tax('intra', 18, taxable);
  const taxAmt = taxes.reduce((s, t) => s + t.tax_amount, 0);
  const lmt = o.lmt || '2026-10-22T10:00:00+0530';
  const row = { expense_id: o.id, date: o.date || '2026-10-21', total: taxable + taxAmt, total_without_tax: taxable, vendor_id: '', vendor_name: 'Cafe', status: 'recorded', currency_code: 'INR', reference_number: o.ref || '', branch_id: o.branch || 'br_a', last_modified_time: lmt };
  const detail = { expense_id: o.id, date: row.date, gst_no: 'gst' in o ? o.gst : SUP_GJ, gst_treatment: 'business_gst', vendor_name: 'Cafe', sub_total: taxable, total: row.total, tax_amount: taxAmt, taxes, reference_number: row.reference_number, branch_id: row.branch_id,
    source_of_supply: 'GJ', destination_of_supply: 'GJ', line_items: [{ item_total: taxable, line_item_taxes: taxes }], status: 'recorded', last_modified_time: lmt, itc_eligibility: 'eligible' };
  return { row, detail };
}

// What live Zoho accepts as sort_column on each list. Checked against the real organisation on 12 Nov 2026: bills and vendor credits accept
// last_modified_time, EXPENSES REFUSE IT (HTTP 400, code 2 "Invalid value passed for sort_column"). The first version of this fake accepted any
// column, so the module's change feed (sorted by last_modified_time) passed every test and then failed on the real expenses list.
const SORT_COLUMNS = {
  '/bills': ['date', 'created_time', 'last_modified_time', 'due_date', 'total', 'balance', 'bill_number', 'vendor_name'],
  '/vendorcredits': ['date', 'created_time', 'last_modified_time', 'total', 'balance', 'vendor_name', 'vendor_credit_number'],
  '/expenses': ['date', 'created_time', 'account_name', 'total', 'bcy_total', 'reference_number', 'customer_name'],
};
const zohoError = (status, code, message) => Object.assign(new Error(`Zoho: ${message}`), { response: { status, data: { code, message } } });
const lmtOf = s => Date.parse(String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));

/** Fake read-only Zoho client with the same interface as lib/zohoRead.js */
function makeFake({ pageSize = 3 } = {}) {
  const store = { bills: new Map(), credits: new Map(), expenses: new Map() };
  const log = [];
  const state = { branches: BRANCHES, failDetail: new Set() };
  const gone = id => Object.assign(new Error('The bill does not exist.'), { gone: true, response: { status: 404, data: { code: 1002 } } });
  const COLL = { '/bills': 'bills', '/vendorcredits': 'credits', '/expenses': 'expenses' };
  const rowId = r => r.bill_id || r.vendor_credit_id || r.expense_id;
  /** The rows a list filter selects (date range, "modified since") */
  const filtered = (path, params) => {
    let rows = [...store[COLL[path]].values()].map(e => e.row);
    if (params.date_start) rows = rows.filter(r => r.date >= params.date_start);
    if (params.date_end) rows = rows.filter(r => r.date <= params.date_end);
    if (params.last_modified_time) { const since = lmtOf(params.last_modified_time); rows = rows.filter(r => lmtOf(r.last_modified_time) >= since); }       // only documents modified since
    return rows;
  };
  const zr = {
    calls: { total: 0 }, log, store, state, queries: [], counts: [], inFlight: 0, maxInFlight: 0,
    identity: () => 'fake credentials', errText: e => e.message, isGone: e => !!(e && e.gone), dedicated: () => false,
    usage: () => state.usage || null,                                      // what Zoho's allowance headers said last (tests set state.usage)
    async listBranches() { zr.calls.total++; log.push('GET /branches'); return state.branches; },
    async get(org, path, params = {}, opts = {}) {
      if (opts.before) await opts.before();
      zr.calls.total++; log.push(`GET ${path}`);
      if (COLL[path]) {
        // a list asked for its count alone (response_option=2) — answered as live Zoho answers it (13 Nov 2026): { page_context: { total } }
        if (Number(params.response_option) !== 2) throw new Error(`fake: GET ${path} without response_option=2 — rows are read with list()`);
        zr.counts.push({ path, params: { ...params } });
        return state.noCount ? { code: 0, message: 'success' } : { code: 0, message: 'success', page_context: { total: filtered(path, params).length } };
      }
      const m = path.match(/^\/(bills|vendorcredits|expenses)\/(.+)$/);
      if (!m) throw new Error(`fake: unsupported GET ${path}`);
      if (state.detailMs) { zr.inFlight++; zr.maxInFlight = Math.max(zr.maxInFlight, zr.inFlight); await new Promise(r => setTimeout(r, state.detailMs)); zr.inFlight--; }   // an answer that takes a moment
      if (state.throttleOnce && opts.onThrottle) { const secs = state.throttleOnce; state.throttleOnce = 0; opts.onThrottle(secs); }                             // Zoho said "too many requests" once (the real client waits and retries)
      const coll = store[{ bills: 'bills', vendorcredits: 'credits', expenses: 'expenses' }[m[1]]];
      const e = coll.get(m[2]);
      if (!e) throw gone(m[2]);
      if (state.failDetail.has(m[2])) throw Object.assign(new Error('Zoho: internal error'), { response: { status: 500, data: { message: 'internal error' } } });
      return { [{ bills: 'bill', vendorcredits: 'vendor_credit', expenses: 'expense' }[m[1]]]: e.detail };
    },
    async list(org, path, key, params = {}, opts = {}) {
      // refuse what live Zoho refuses (see SORT_COLUMNS); the "modified since" filter needs ISO 8601 with an offset, never "YYYY-MM-DD HH:MM:SS"
      if (params.sort_column && !(SORT_COLUMNS[path] || []).includes(params.sort_column)) throw zohoError(400, 2, 'Invalid value passed for sort_column');
      if (params.last_modified_time !== undefined && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}$/.test(String(params.last_modified_time))) throw zohoError(400, 2, 'Invalid value passed for last_modified_time');
      let rows = filtered(path, params);
      const sortCol = params.sort_column || 'date';
      rows.sort((a, b) => (String(a[sortCol]) < String(b[sortCol]) ? -1 : 1) * (params.sort_order === 'D' ? -1 : 1));
      // The paging defect seen live (13 Nov 2026: 522 vendor-credit rows, 519 different documents): for the next `readings` readings of
      // this list the documents in `ids` are not returned and others come back twice in their place. Zoho's count stays right.
      const defect = state.pagingDefect && state.pagingDefect[path];
      if (defect && defect.readings > 0 && rows.length) {
        defect.readings--;
        const shown = rows.filter(r => !defect.ids.includes(rowId(r)));
        rows = [...shown, ...shown.slice(0, rows.length - shown.length)];
      }
      const all = [];
      for (let p = 0; p * pageSize < Math.max(rows.length, 1); p++) {
        if (opts.before) await opts.before();
        if (p === 0) zr.queries.push({ path, params: { ...params } });               // a list that was stopped before its first call asked Zoho nothing
        zr.calls.total++; log.push(`LIST ${path} page ${p + 1}`);
        const page = rows.slice(p * pageSize, (p + 1) * pageSize);
        const more = (p + 1) * pageSize < rows.length;
        if (opts.onPage) { const go = await opts.onPage(page, p + 1, {}); if (go === false) return { rows: all, complete: false }; } else all.push(...page);
        if (!more) break;
      }
      return { rows: all, complete: true };
    },
    // test helpers
    put(kind, e) { store[kind].set(e.row.bill_id || e.row.vendor_credit_id || e.row.expense_id, e); },
    remove(kind, id) { store[kind].delete(id); },
  };
  return zr;
}

/**
 * The two writes lib/zohoWrite.js makes, answered on the fake organisation's bills (same `http.request` shape as axios):
 * PUT /bills/{id} (only the fields sent change, as Zoho answers) and POST /bills/{id}/comments. Everything else is refused, so a test
 * can never send another kind of change. `w.fail` = { code, message } makes the PUT fail like Zoho does; `w.sideEffect(entry)` lets a
 * test make Zoho change something else on save (the update must then report it).
 */
function writeHttp(zr) {
  const w = { puts: [], comments: [], calls: [], fail: null, sideEffect: null };
  w.request = async ({ method, url, params = {}, data }) => {
    w.calls.push(`${String(method).toUpperCase()} ${String(url).replace(/^.*\/books\/v3/, '')}`);
    const m = String(url).match(/\/books\/v3\/bills\/([^/?]+)(\/comments)?$/);
    if (!m) throw new Error(`fake: unsupported write ${method} ${url}`);
    const body = JSON.parse(data || '{}');
    const e = zr.store.bills.get(m[1]);
    if (!e) throw Object.assign(new Error('The bill does not exist.'), { response: { status: 404, data: { code: 1002, message: 'The bill does not exist.' } } });
    if (m[2]) {
      if (method !== 'post') throw new Error(`fake: ${method} on comments`);
      w.comments.push({ id: m[1], org: params.organization_id, ...body });
      return { status: 201, data: { code: 0, message: 'Comments added.' } };
    }
    if (method !== 'put') throw new Error(`fake: ${method} on a bill`);
    if (w.fail) throw zohoError(400, w.fail.code, w.fail.message);
    w.puts.push({ id: m[1], org: params.organization_id, body });
    for (const [k, v] of Object.entries(body)) { e.detail[k] = v; if (k in e.row) e.row[k] = v; }
    e.detail.last_modified_time = e.row.last_modified_time = '2026-12-31T12:00:00+0530';
    if (w.sideEffect) w.sideEffect(e);
    return { status: 200, data: { code: 0, message: 'Bill has been updated.', bill: e.detail } };
  };
  return w;
}

module.exports = { ORG, REC_A, REC_B, SUP_GJ, SUP_MH, BRANCHES, bill, credit, expense, makeFake, writeHttp };
