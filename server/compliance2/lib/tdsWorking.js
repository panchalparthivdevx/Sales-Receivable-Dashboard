/**
 * TDS → Workings: "TDS Transaction Wise Detailed Working" read from Zoho Books (READ-ONLY — the reader used has GET only,
 * server/gstr2b/lib/zohoRead.js; nothing here can change Zoho).
 *
 * Which transactions: BILLS, VENDOR CREDITS and MANUAL JOURNALS whose TDS posts to an account in the company's TDS account mapping.
 *   bills / vendor credits  every TDS rate on the document (tds_summary[], line_items[].line_item_tds[]) is a Zoho TDS tax, and the
 *                           tax's detail names the account it posts to: GET /settings/taxes/{id} → tds_payable_account_id (verified
 *                           live on 3 Dec 2026, DevX: "194C [1%]" → account "TDS 194C"). Basic amount = the item totals of the lines
 *                           that carry that rate; without line detail, the document sub-total (one rate only).
 *   journals                the lines on a mapped account: credit = TDS deducted (+), debit = TDS reversed (−). Basic amount = the
 *                           journal's expense / cost / fixed-asset lines (debit − credit), only when the journal has one TDS line.
 *                           A journal whose TDS lines are debits and whose other lines are all bank / cash is a TDS deposit
 *                           (challan), not a deduction: it is left out and counted.
 * TDS rates: the FULL list (GET /settings/taxes?is_tds_request=true&filter_by=Taxes.All — 51 rates on DevX, 3 Dec 2026, against 9 without
 * the filter): inactive and expired rates still sit on this year's documents and still name their payable account (e.g. an inactive
 * "194I [10%]" → TDS 194I). Only rates not seen before, or changed (last_modified_time), are read in detail again.
 * Why not the account-transactions report (GET /chartofaccounts/transactions, used by the 26AS module): on 3 Dec 2026 it answered
 * every request with an empty body (HTTP 200, content-length 0) — so the documents are read through the ordinary list / detail APIs.
 *
 * Reading (a "fetch"), in steps so that it also runs online (each request ≤ ~2 minutes; the page asks for the next step):
 *   1. setup    the organisation's TDS taxes (+ each tax's detail), its chart of accounts (types — journals need them) and its vendors'
 *               PAN (the central sync's vendor list when the organisation has one, else GET /contacts?contact_type=vendor)
 *   2. lists    month by month: GET /bills, /vendorcredits, /journals with date_start / date_end. A list longer than one page is
 *               checked against Zoho's own count (response_option=2) and read again in the other order while documents are missing
 *               (Zoho can lose a document at a page boundary — seen live by the GSTR-2B module on 13 Nov 2026). A row dated outside
 *               the month stops the fetch (the date filter was not applied). A complete list replaces what was kept for that month,
 *               so a deleted or re-dated document drops out.
 *   3. details  GET /bills/{id} (only bills whose list row shows TDS), /vendorcredits/{id}, /journals/{id} — only new or changed
 *               documents (last_modified_time), every document again on a "full" fetch; TDS taxes not seen before are read too.
 * Calls are paced (80 a minute, 3 at a time; Zoho allows 150 a minute per organisation, shared with the rest of the dashboard) and
 * counted against a daily allowance per company. Zoho's "wait N minutes" block is remembered, so nothing asks again before then.
 *
 * Store (compliance store, space-prefixed): <sp>_tdsw_map (mapping per company), <sp>_tdsw_zoho_<entity> (taxes, account types,
 * vendors' PAN), <sp>_tdsw_<entity>_<YYYY_MM> (documents of a month), <sp>_tdsw_sync_<entity> (fetch state), <sp>_tdsw_notes_<entity>
 * (the "Remarks (if any)" typed per row — kept across fetches).
 */

'use strict';

const U = require('./util');

const RATE_PER_MIN = 80;
const CONCURRENCY = 3;
const DAILY_BUDGET = 20000;
const TAX_TTL_MS = 12 * 3600e3;
const COA_TTL_MS = 24 * 3600e3;
const VENDOR_TTL_MS = 24 * 3600e3;
const FLUSH_EVERY = 30;                                   // details written to the store in batches of this size

const KINDS = ['bill', 'vendor_credit', 'journal'];
// Zoho books a bill on its POSTING date (txn_value_date), which is later than the bill date when the bill is entered after its month
// was closed (seen live on 4 Dec 2026: rent bills dated 1 Oct posted 1–2 Nov; bills dated Sep posted in Oct). The TDS ledger follows
// the posting date, so the working does too. Lists are by bill date, so a fetch also lists bills (and vendor credits) dated up to
// LOOKBACK months before the period and keeps those posted inside it.
const LOOKBACK = 6;
const postOf = d => String(d.post_date || d.date || '');
const TYPE_LABEL = { bill: 'Bill', vendor_credit: 'Vendor credit', journal: 'Journal' };
const FIELD = { bill: 'bills', vendor_credit: 'vendor_credits', journal: 'journals' };
const LISTS = {
  bill: { path: '/bills', key: 'bills', id: 'bill_id', date: 'date', sort: 'created_time' },
  vendor_credit: { path: '/vendorcredits', key: 'vendor_credits', id: 'vendor_credit_id', date: 'date', sort: 'created_time' },
  journal: { path: '/journals', key: 'journals', id: 'journal_id', date: 'journal_date', sort: 'journal_date' },   // Zoho refuses sort_column=created_time here (3 Dec 2026)
};
const DETAIL = { bill: ['/bills/', 'bill'], vendor_credit: ['/vendorcredits/', 'vendor_credit'], journal: ['/journals/', 'journal'] };
const SKIP = { bill: new Set(['draft', 'void', 'pending_approval', 'rejected']), vendor_credit: new Set(['draft', 'void']), journal: new Set(['draft']) };
const BASIC_TYPES = new Set(['expense', 'cost_of_goods_sold', 'other_expense', 'fixed_asset']);
const MONEY_TYPES = new Set(['bank', 'cash']);
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v, max = 200) => String(v === undefined || v === null ? '' : v).slice(0, max);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const K = {
  map: sp => `${sp}_tdsw_map`,
  zoho: (sp, e) => `${sp}_tdsw_zoho_${e}`,
  month: (sp, e, ym) => `${sp}_tdsw_${e}_${ym.replace('-', '_')}`,
  sync: (sp, e) => `${sp}_tdsw_sync_${e}`,
  notes: (sp, e) => `${sp}_tdsw_notes_${e}`,
  pans: (sp, e) => `${sp}_tdsw_pan_${e}`,
};
const EMPTY_MONTH = () => ({ bills: {}, vendor_credits: {}, journals: {}, listed_at: null, complete: true, counts: {} });
const EMPTY_ZOHO = () => ({ taxes: {}, taxes_at: null, coa: null, vendors: null });

// ── Periods ───────────────────────────────────────────────────────────────────
const QUARTERS = { Q1: [0, 2], Q2: [3, 5], Q3: [6, 8], Q4: [9, 11] };
const HALVES = { H1: [0, 5], H2: [6, 11] };
function fyMonths(fy) {
  const s = U.fyStartYear(fy);
  return Array.from({ length: 12 }, (_, i) => { const [y, m] = U.addMonths(s, 4, i); return `${y}-${String(m).padStart(2, '0')}`; });
}
const monthEnd = ym => { const [y, m] = ym.split('-').map(Number); return U.ymd(y, m, U.daysInMonth(y, m)); };
/** The months of a period inside one financial year: kind month (from/to 'YYYY-MM'), quarter ('Q1'…'Q4') or half (H1 / H2) */
/** The LOOKBACK months before a period's first month (bills dated then may be posted inside the period) */
function lookbackOf(months) {
  if (!months || !months.length) return [];
  const [y, m] = months[0].split('-').map(Number);
  return Array.from({ length: LOOKBACK }, (_, i) => { const [yy, mm] = U.addMonths(y, m, i - LOOKBACK); return `${yy}-${String(mm).padStart(2, '0')}`; });
}
function periodMonths(fy, kind, from, to) {
  if (!U.validFy(fy)) throw U.httpError(400, 'Select the financial year (compulsory)');
  const all = fyMonths(fy);
  let a, b;
  if (kind === 'month') { a = all.indexOf(from); b = all.indexOf(to); }
  else if (kind === 'quarter') { a = QUARTERS[from]?.[0]; b = QUARTERS[to]?.[1]; }
  else if (kind === 'half') { a = HALVES[from]?.[0]; b = HALVES[to]?.[1]; }
  else throw U.httpError(400, 'Select the period — month, quarter or half year (compulsory)');
  if (a === undefined || b === undefined || a < 0 || b < 0) throw U.httpError(400, `Select the period's "From" and "To" inside FY ${fy}`);
  if (a > b) throw U.httpError(400, '"From" is after "To"');
  return all.slice(a, b + 1);
}

// ── Mapping ───────────────────────────────────────────────────────────────────
/** Section code from an account or tax name: "TDS 194C" → 194C, "194J technical services" → 194J, "TDS Payable" → '' */
function sectionFromName(name) {
  const m = /(?:^|[^0-9A-Za-z])(19[2-6][A-Za-z]{0,3}|206[A-Za-z]{1,3})(?![0-9A-Za-z])/.exec(String(name || ''));
  return m ? m[1].toUpperCase() : '';
}
/** Zoho's tax_specific_type → section, for a rate whose name does not carry one ("Professional Fees") */
const SPECIFIC_SECTION = { contract_payments_individual_or_huf: '194C', contract_payments_other_individual_or_huf: '194C', commission_or_brokerage: '194H', rent_land_furniture: '194I',
  rent_plant_machinery: '194I', professional_fees: '194J', technical_services: '194J', purchase_of_goods: '194Q', income_other_interest_on_securities_specified_person: '194A' };
const taxSection = t => sectionFromName(t.name) || sectionFromName(t.specific_type) || SPECIFIC_SECTION[t.specific_type] || '';
const looksLikeTds = a => /tds|tax deducted|withh/i.test(`${a.name} ${a.parent}`) || !!sectionFromName(a.name);
const LIABILITY = /liabilit|payable/i;

/** Clean a mapping save against the accounts known for the organisation: [{ account_id, section }] → [{ account_id, name, parent, type, section }] */
function cleanMapping(input, coa) {
  if (!Array.isArray(input)) throw U.httpError(400, 'Send the list of accounts');
  if (input.length > 200) throw U.httpError(400, 'At most 200 accounts can be mapped');
  const known = new Map(((coa && coa.liab) || []).map(a => [a.account_id, a]));
  const out = [], seen = new Set();
  for (const x of input) {
    const id = str(x && x.account_id, 40);
    if (!id || seen.has(id)) continue;
    const a = known.get(id);
    if (!a) throw U.httpError(400, `Account ${id} is not a liability account of this organisation in Zoho Books — load the accounts again`);
    seen.add(id);
    const section = str(x.section, 40).replace(/[^0-9A-Za-z()./ -]/g, '').trim();
    out.push({ account_id: id, name: a.name, parent: a.parent, type: a.type, section: section || sectionFromName(a.name) });
  }
  return out;
}

// ── Documents ─────────────────────────────────────────────────────────────────
/** TDS per tax on a bill / vendor credit: [{ tax_id, name, pct, tds, base }] — base null when it cannot be told per rate */
function tdsGroups(d) {
  const g = new Map();
  const get = id => { const k = String(id); if (!g.has(k)) g.set(k, { tax_id: k, name: '', pct: null, tds: null, line_tds: 0, base: 0, lines: 0 }); return g.get(k); };
  for (const l of Array.isArray(d.line_items) ? d.line_items : []) {
    const parts = Array.isArray(l.line_item_tds) && l.line_item_tds.length
      ? l.line_item_tds.map(t => ({ id: t.tds_tax_id, name: t.tds_name, amount: num(t.tds_amount) }))
      : (l.tds_tax_id ? [{ id: l.tds_tax_id, name: l.tds_tax_name, amount: num(l.tds_tax_amount), pct: l.tds_tax_percentage }] : []);
    for (const p of parts) {
      if (!p.id) continue;
      const x = get(p.id);
      x.base += num(l.item_total); x.line_tds += p.amount; x.lines++;
      if (!x.name && p.name) x.name = str(p.name, 80);
      if (x.pct === null && p.pct !== undefined && p.pct !== '') x.pct = num(p.pct);
    }
  }
  const summary = Array.isArray(d.tds_summary) ? d.tds_summary : [];
  for (const s of summary) {
    if (!s || !s.tds_tax_id) continue;
    const x = get(s.tds_tax_id);
    x.tds = num(s.tds_amount);
    if (s.tds_name) x.name = str(s.tds_name, 80);
    if (s.tds_percentage !== undefined && s.tds_percentage !== '') x.pct = num(s.tds_percentage);
  }
  if (!summary.length && d.tds_tax_id && num(d.tds_amount)) {
    const x = get(d.tds_tax_id);
    x.tds = num(d.tds_amount);
    if (!x.name) x.name = str(d.tds_tax_name, 80);
    if (x.pct === null && d.tds_percent !== undefined && d.tds_percent !== '') x.pct = num(d.tds_percent);
  }
  const list = [...g.values()];
  return list.map(x => ({
    tax_id: x.tax_id, name: x.name, pct: x.pct,
    tds: r2(x.tds === null ? x.line_tds : x.tds),
    base: x.lines ? r2(x.base) : (list.length === 1 && d.sub_total !== undefined && d.sub_total !== '' ? r2(d.sub_total) : null),
  })).filter(x => x.tds !== 0);
}

/** The document's total as Zoho shows it (a bill's total is after its TDS is deducted) — for TDS Reports → Comparison */
const totalOf = d => (d.total === undefined || d.total === null || d.total === '' || !Number.isFinite(Number(d.total)) ? null : r2(d.total));
/** The bill's own "Vendor Category" (custom field cf_vendor_category; lists carry it as cf_…, details also in custom_field_hash / custom_fields) */
const vcatOf = d => {
  const h = d.custom_field_hash || {};
  const f = (Array.isArray(d.custom_fields) ? d.custom_fields : []).find(x => x && x.api_name === 'cf_vendor_category');
  return str(d.cf_vendor_category_unformatted || d.cf_vendor_category || h.cf_vendor_category_unformatted || h.cf_vendor_category || (f && (f.value_formatted || f.value)) || '', 80).trim();
};
const trimDoc = (kind, d) => ({
  id: str(kind === 'bill' ? d.bill_id : d.vendor_credit_id, 40), no: str(kind === 'bill' ? d.bill_number : d.vendor_credit_number, 80), ref: str(d.reference_number, 80),
  date: str(d.date, 10), post_date: str(d.txn_value_date || d.date, 10), status: str(d.status, 30), vendor_id: str(d.vendor_id, 40), vendor_name: str(d.vendor_name, 200), gst_no: str(d.gst_no, 20).toUpperCase(),
  sub_total: d.sub_total === undefined || d.sub_total === '' ? null : r2(d.sub_total), total: totalOf(d), vcat: vcatOf(d), groups: tdsGroups(d), lmt: str(d.last_modified_time, 40), detail: true, read_at: U.nowIso(),
});
const trimJournal = j => ({
  id: str(j.journal_id, 40), no: str(j.entry_number, 80), ref: str(j.reference_number, 120), date: str(j.journal_date, 10), post_date: str(j.journal_date, 10), status: str(j.status, 30), notes: str(j.notes, 300),
  lines: (Array.isArray(j.line_items) ? j.line_items : []).map(l => ({ acc: str(l.account_id, 40), acc_name: str(l.account_name, 150), dc: l.debit_or_credit === 'credit' ? 'credit' : 'debit',
    amount: r2(num(l.bcy_amount) || num(l.amount)), cust: str(l.customer_id, 40), cust_name: str(l.customer_name, 200) })),
  lmt: str(j.last_modified_time, 40), detail: true, read_at: U.nowIso(),
});
const stubOf = (kind, r) => {
  const L = LISTS[kind];
  return { id: str(r[L.id], 40), no: str(kind === 'bill' ? r.bill_number : kind === 'vendor_credit' ? r.vendor_credit_number : r.entry_number, 80), date: str(r[L.date], 10), post_date: str(r.txn_value_date || r[L.date], 10), status: str(r.status, 30),
    vendor_id: str(r.vendor_id, 40), vendor_name: str(r.vendor_name, 200), lmt: str(r.last_modified_time, 40), detail: false,
    ...(kind === 'journal' ? {} : { total: totalOf(r), vcat: vcatOf(r) }) };
};
/** A document already read and unchanged since: kept, with what the list gives — the posting date (documents read before 4 Dec 2026
 *  lack it), the total and the bill's own vendor category (documents read before 10 Dec 2026 lack these) */
const keepRead = (have, s) => ({ ...have, post_date: s.post_date || have.post_date || have.date,
  ...(s.total !== undefined && s.total !== null ? { total: s.total } : {}), ...(s.vcat ? { vcat: s.vcat } : {}) });
/** Is a list row kept? Bills only when the list shows TDS on them (tds_total); drafts and void documents never */
const keepRow = (kind, r) => !SKIP[kind].has(String(r.status || '').toLowerCase()) && (kind !== 'bill' || num(r.tds_total) > 0);

// ── The working ───────────────────────────────────────────────────────────────
/**
 * Rows of the working for some months. monthDocs: [{ ym, doc }]; mapping: [{ account_id, section, name }]; taxes: { id → { account_id } };
 * types: { account id → Zoho account type }; vendors: { contact id → [pan, gstin] }; notes: { row key → { text } }.
 */
function buildWorking({ monthDocs, mapping, taxes = {}, types = null, vendors = {}, notes = {}, pans = {}, months = null }) {
  const inPeriod = d => !months || months.has(postOf(d).slice(0, 7));
  const mapped = new Map((mapping || []).map(m => [m.account_id, m]));
  const rows = [];
  const ex = { unmapped: new Map(), unknown_tax: { count: 0, tds: 0, names: new Set() }, deposits: { count: 0, tds: 0, numbers: [] }, pending: { bill: 0, vendor_credit: 0, journal: 0 }, pending_months: {}, journals: { read: 0, on_mapped: 0 } };
  const pend = (ym, kind) => { ex.pending[kind]++; const p = ex.pending_months[ym] || (ex.pending_months[ym] = { bill: 0, vendor_credit: 0, journal: 0 }); p[kind]++; };
  // PAN: the vendor's PAN in Zoho; else the one a person typed for this party (kept for its later transactions too); else from the GSTIN
  const panOf = (vendorId, gst, partyKey) => {
    const v = vendors[vendorId];
    const p = v && String(v[0] || '').toUpperCase().trim();
    if (p && PAN_RE.test(p)) return { pan: p, pan_source: 'zoho' };
    const manual = partyKey && pans[partyKey];
    if (manual && PAN_RE.test(manual.pan || '')) return { pan: manual.pan, pan_source: 'manual' };
    const g = String(gst || (v && v[1]) || '').toUpperCase();
    if (g.length >= 12 && PAN_RE.test(g.slice(2, 12))) return { pan: g.slice(2, 12), pan_source: 'gstin' };
    return { pan: '', pan_source: '' };
  };
  // Vendor Category as the dashboard's Vendor Category report has it: the bill's own field, else the vendor master's
  const catOf = (vendorId, own) => String(own || (vendors[vendorId] && vendors[vendorId][2]) || '');
  /** The party of a journal TDS line that names no contact: its expense / cost line (the same account month after month, e.g.
   *  "Interest_Unsecured Loan_<lender>"), else its largest other line that is not bank / cash */
  const journalParty = (others) => {
    const notMoney = others.filter(l => !(types ? MONEY_TYPES.has(types[l.acc]) : /\b(bank|cash)\b/i.test(l.acc_name || '')));
    const pool = types && notMoney.some(l => BASIC_TYPES.has(types[l.acc])) ? notMoney.filter(l => BASIC_TYPES.has(types[l.acc])) : notMoney;
    const top = pool.slice().sort((a, b) => b.amount - a.amount)[0];
    return top ? { key: `A:${top.acc}`, label: top.acc_name || '' } : null;
  };
  for (const { ym, doc } of monthDocs) {
    for (const kind of ['bill', 'vendor_credit']) {
      const sign = kind === 'vendor_credit' ? -1 : 1;
      for (const d of Object.values(doc[FIELD[kind]] || {})) {
        if (!inPeriod(d)) continue;                                   // posted in another month (Zoho's ledger has it there)
        if (!d.detail) { pend(ym, kind); continue; }
        for (const g of d.groups || []) {
          const tax = taxes[g.tax_id];
          if (!tax || !tax.account_id) { ex.unknown_tax.count++; ex.unknown_tax.tds = r2(ex.unknown_tax.tds + sign * g.tds); if (g.name) ex.unknown_tax.names.add(g.name); continue; }
          const m = mapped.get(tax.account_id);
          if (!m) {
            const u = ex.unmapped.get(tax.account_id) || { account_id: tax.account_id, account: tax.account_name || '', count: 0, tds: 0 };
            u.count++; u.tds = r2(u.tds + sign * g.tds); ex.unmapped.set(tax.account_id, u); continue;
          }
          const key = `${kind}:${d.id}:${g.tax_id}`;
          const party = d.vendor_id ? `V:${d.vendor_id}` : '';
          rows.push({ key, date: postOf(d), bill_date: postOf(d) !== d.date ? d.date : '', section: m.section || tax.section || sectionFromName(g.name), rate: g.pct, vendor_id: d.vendor_id, vendor_name: d.vendor_name, ...panOf(d.vendor_id, d.gst_no, party),
            party_key: party, party_label: d.vendor_name || '', vendor_category: catOf(d.vendor_id, d.vcat),
            type: TYPE_LABEL[kind], kind, number: d.no, ref: d.ref, basic: g.base === null ? null : r2(sign * g.base), tds: r2(sign * g.tds), account: m.name, doc_id: d.id, remark: notes[key]?.text || '',
            bill_total: d.total === undefined || d.total === null ? null : r2(sign * d.total) });
        }
      }
    }
    for (const j of Object.values(doc.journals || {})) {
      if (!inPeriod(j)) continue;
      if (!j.detail) { pend(ym, 'journal'); continue; }
      ex.journals.read++;
      const tdsLines = j.lines.filter(l => mapped.has(l.acc));
      if (!tdsLines.length) continue;
      ex.journals.on_mapped++;
      const others = j.lines.filter(l => !mapped.has(l.acc));
      const signed = l => (l.dc === 'credit' ? l.amount : -l.amount);
      if (types && tdsLines.every(l => l.dc === 'debit') && others.length && others.every(l => MONEY_TYPES.has(types[l.acc]))) {
        ex.deposits.count++; ex.deposits.tds = r2(ex.deposits.tds + tdsLines.reduce((s, l) => s + signed(l), 0)); if (ex.deposits.numbers.length < 20) ex.deposits.numbers.push(j.no);
        continue;
      }
      let basic = null;
      if (tdsLines.length === 1 && types) {
        const b = others.filter(l => BASIC_TYPES.has(types[l.acc]));
        if (b.length) basic = r2(b.reduce((s, l) => s + (l.dc === 'debit' ? l.amount : -l.amount), 0));
      }
      const contacts = [...new Map(j.lines.filter(l => l.cust).map(l => [l.cust, l.cust_name])).entries()];
      const acctParty = tdsLines.length === 1 ? journalParty(others) : null;   // several TDS lines: which account belongs to which is not told
      tdsLines.forEach((l, i) => {
        const m = mapped.get(l.acc);
        const [vid, vname] = l.cust ? [l.cust, l.cust_name] : (contacts.length === 1 ? contacts[0] : ['', '']);
        const key = `journal:${j.id}:${l.acc}:${i}`;
        const party = vid ? { key: `V:${vid}`, label: vname } : acctParty;
        rows.push({ key, date: j.date, section: m.section, rate: null, vendor_id: vid, vendor_name: vname, ...panOf(vid, '', party?.key), party_key: party?.key || '', party_label: party?.label || '', vendor_category: catOf(vid, ''), bill_total: null,
          type: TYPE_LABEL.journal, kind: 'journal', number: j.no, ref: j.ref, note: str(j.notes, 120),
          basic: tdsLines.length === 1 ? basic : null, tds: r2(signed(l)), account: m.name, doc_id: j.id, remark: notes[key]?.text || '', several_tds_lines: tdsLines.length > 1 });
      });
    }
  }
  const order = { bill: 0, vendor_credit: 1, journal: 2 };
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : order[a.kind] - order[b.kind] || String(a.number).localeCompare(String(b.number), 'en', { numeric: true })));
  const bySection = new Map();
  for (const r of rows) {
    const s = bySection.get(r.section) || { section: r.section, count: 0, basic: 0, tds: 0 };
    s.count++; s.tds = r2(s.tds + r.tds); if (r.basic !== null) s.basic = r2(s.basic + r.basic); bySection.set(r.section, s);
  }
  return {
    rows,
    totals: { count: rows.length, tds: r2(rows.reduce((s, r) => s + r.tds, 0)), basic: r2(rows.reduce((s, r) => s + (r.basic || 0), 0)), basic_missing: rows.filter(r => r.basic === null).length,
      by_section: [...bySection.values()].sort((a, b) => String(a.section).localeCompare(String(b.section))) },
    excluded: { unmapped: [...ex.unmapped.values()].sort((a, b) => b.count - a.count), unknown_tax: { ...ex.unknown_tax, names: [...ex.unknown_tax.names] }, deposits: ex.deposits, pending: ex.pending, pending_months: ex.pending_months, journals: ex.journals },
  };
}

// ── Reading from Zoho ─────────────────────────────────────────────────────────
function create({ zr, readSynced = async () => null, store, log = console, ratePerMin = RATE_PER_MIN, concurrency = CONCURRENCY }) {
  const running = new Map();                                      // entity id → { cancel }
  let lastCall = 0;
  const gap = Math.ceil(60000 / Math.max(1, ratePerMin));
  const update = (key, def, fn) => store.transaction(async t => { const d = await t.get(key, def); const r = await fn(d); t.set(key, d); return r; });
  const reader = () => { if (!zr) throw U.httpError(503, 'The Zoho Books reader is not available on this server'); return typeof zr === 'function' ? zr() : zr; };

  async function centralVendors(orgId) {
    try { const v = await readSynced(orgId, 'vendors_all'); return v && Array.isArray(v.data) && v.data.length ? v.data : null; } catch (_) { return null; }
  }

  /** The organisation's chart of accounts: liability accounts for the mapping, and every account's type (journals) */
  async function loadCoa(get) {
    const all = [];
    for (let page = 1; page <= 60; page++) {
      const d = await get('/chartofaccounts', { filter_by: 'AccountType.All', sort_column: 'account_name', per_page: 200, page });
      all.push(...((d && d.chartofaccounts) || []));
      if (!(d && d.page_context && d.page_context.has_more_page)) break;
      if (page === 60) throw new Error('The chart of accounts returned more than 60 pages — stopped instead of reading a partial list');
    }
    const types = {}, liab = [];
    for (const a of all) {
      const id = str(a.account_id, 40), type = str(a.account_type, 40);
      if (!id) continue;
      types[id] = type;
      if (LIABILITY.test(type)) liab.push({ account_id: id, name: str(a.account_name, 150), parent: str(a.parent_account_name, 150), type, active: a.is_active !== false });
    }
    return { at: U.nowIso(), types, liab, scanned: all.length };
  }

  /** TDS rates → { id: { name, pct, section, account_id (payable), … } }. Without ids: every rate of the organisation, active or not
   *  (details only for rates not known yet or changed since); with ids: those rates' details. */
  async function loadTaxes(get, ids, known = {}) {
    const out = {};
    const listLmt = {};                                        // the rate's last change — only the LIST carries it, the detail does not (3 Dec 2026)
    let list = ids;
    if (!list) {
      let d;
      try { d = await get('/settings/taxes', { is_tds_request: true, filter_by: 'Taxes.All' }); }
      catch (e) { if (e.stopped || e.limit || (e && e.name === 'ZohoLimit')) throw e; d = await get('/settings/taxes', { is_tds_request: true }); }
      const rows = ((d && d.taxes) || []).filter(t => String(t.tax_type || '').includes('tds'));
      list = [];
      for (const t of rows) {
        const id = String(t.tax_id), have = known[id];
        listLmt[id] = str(t.last_modified_time, 40);
        if (have && have.account_id && have.lmt && have.lmt === listLmt[id]) out[id] = have;
        else list.push(id);
      }
    }
    for (const id of list) {
      try {
        const t = (await get(`/settings/taxes/${id}`, {})).tax || {};
        const x = { name: str(t.tax_name_formatted || t.tax_name, 80), pct: t.tax_percentage === undefined ? null : num(t.tax_percentage), specific: str(t.tax_specific_type_desc || t.tax_specific_type, 120),
          specific_type: str(t.tax_specific_type, 80), account_id: str(t.tds_payable_account_id, 40), receivable_account_id: str(t.tax_account_id, 40), status: str(t.status, 20), lmt: listLmt[id] || str(t.last_modified_time, 40) };
        x.section = taxSection(x);
        out[id] = x;
      } catch (e) { if (e.stopped || e.limit || (e && e.name === 'ZohoLimit')) throw e; out[id] = { name: '', account_id: '', error: reader().errText ? reader().errText(e) : e.message }; }
    }
    return out;
  }

  async function loadVendors(get) {
    const pan = {};
    for (let page = 1; page <= 80; page++) {
      const d = await get('/contacts', { contact_type: 'vendor', per_page: 200, page });
      for (const c of (d && d.contacts) || []) pan[str(c.contact_id, 40)] = [str(c.pan_no, 12).toUpperCase(), str(c.gst_no, 20).toUpperCase(), vcatOf(c)];
      if (!(d && d.page_context && d.page_context.has_more_page)) break;
    }
    return { at: U.nowIso(), pan };
  }

  /** Vendors' [PAN, GSTIN, vendor category] for an organisation: the central sync's vendor list when there is one, else what this module read */
  async function vendorsOf(sp, entity) {
    const central = await centralVendors(entity.zoho_org_id);
    if (central) return Object.fromEntries(central.map(c => [String(c.contact_id), [String(c.pan_no || '').toUpperCase(), String(c.gst_no || '').toUpperCase(), vcatOf(c)]]));
    const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
    return (z.vendors && z.vendors.pan) || {};
  }

  async function status(sp, entityId) {
    const st = await store.read(K.sync(sp, entityId), {});
    const r = st.run;
    return {
      running: running.has(entityId) || !!(r && r.lock_until && Date.parse(r.lock_until) > U.clock.now()),
      run: r ? { phase: r.phase, from: r.from, to: r.to, mode: r.mode, by: r.by, started_at: r.started_at, months_left: r.months_todo.length, months_done: r.months_done.length, details_left: r.queue ? r.queue.length : null, calls: r.calls } : null,
      last_ok_at: st.last_ok_at || null, last_period: st.last_period || null, last_error: st.last_error || null, blocked_until: st.blocked_until && Date.parse(st.blocked_until) > U.clock.now() ? st.blocked_until : null,
      warnings: st.warnings || [], history: (st.history || []).slice(0, 10),
    };
  }

  /** The mapping-editor list: liability accounts (TDS-looking ones suggested) with the TDS rates that post to each */
  async function accounts(sp, entity, { refresh = false, by = 'unknown' } = {}) {
    const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
    const zrr = reader();
    const get = (path, params) => zrr.get(entity.zoho_org_id, path, params, { paceMs: 700 });
    let coa = z.coa, taxes = z.taxes, taxesAt = z.taxes_at;
    if (refresh || !coa || U.clock.now() - Date.parse(coa.at) > COA_TTL_MS) coa = await loadCoa(get);
    if (refresh || !taxesAt || U.clock.now() - Date.parse(taxesAt) > TAX_TTL_MS || !z.taxes_all) { taxes = { ...taxes, ...(await loadTaxes(get, null, refresh ? {} : taxes)) }; taxesAt = U.nowIso(); }
    await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.coa = coa; d.taxes = taxes; d.taxes_at = taxesAt; d.taxes_all = true; d.coa_by = by; });
    const rates = new Map();
    for (const t of Object.values(taxes)) if (t.account_id) (rates.get(t.account_id) || rates.set(t.account_id, []).get(t.account_id)).push(t.name);
    const list = coa.liab.map(a => ({ ...a, rates: rates.get(a.account_id) || [], section: sectionFromName(a.name), suggested: a.active && (rates.has(a.account_id) || (looksLikeTds(a) && /payable|other_current_liability/i.test(`${a.name} ${a.parent} ${a.type}`) && !/receivable/i.test(`${a.name} ${a.parent}`))) }));
    return { accounts: list.sort((a, b) => Number(b.suggested) - Number(a.suggested) || `${a.parent} ${a.name}`.localeCompare(`${b.parent} ${b.name}`)), scanned: coa.scanned, coa_at: coa.at, taxes: Object.keys(taxes).length };
  }

  /**
   * One step of a fetch. The first call (months given) starts a run; later calls continue it until `more` is false.
   * mode 'changes' = details only for new / changed documents; 'full' = every document's detail again (and taxes, accounts, vendors).
   */
  async function step({ sp, entity, months, mode = 'changes', by = 'unknown', maxMs = 120000, mapping = [] }) {
    const t0 = Date.now();
    if (running.has(entity.id)) return { busy: true, message: 'A fetch for this company is already running' };
    let st = await store.read(K.sync(sp, entity.id), {});
    if (st.run && st.run.lock_until && Date.parse(st.run.lock_until) > U.clock.now()) {
      return { busy: true, message: `A fetch for this company is already running (started by ${st.run.by || 'someone'}) — wait until ${U.istText(st.run.lock_until).slice(11)} (India time) and try again` };
    }
    if (st.blocked_until && Date.parse(st.blocked_until) > U.clock.now()) {
      return { more: false, error: `Zoho has paused this login's requests until ${U.istText(st.blocked_until).slice(11)} (India time) — try again after that; nothing was lost`, blocked_until: st.blocked_until };
    }
    const ctl = { cancel: false };
    running.set(entity.id, ctl);
    const calls = { n: 0 };
    const day = U.todayIST();
    const save = () => store.transaction(async t => { t.set(K.sync(sp, entity.id), st); });
    try {
      if (months && months.length) {
        if (!mapping.length) throw U.httpError(400, 'Map the TDS accounts first (Account mapping)');
        const back = lookbackOf(months);
        st.run = { id: U.uid('r'), by, mode: mode === 'full' ? 'full' : 'changes', from: months[0], to: months[months.length - 1], months: months.slice(), lookback: back, months_todo: [...back, ...months], months_done: [], phase: 'setup',
          queue: null, new_taxes: [], calls: 0, errors: [], warnings: [], started_at: U.nowIso() };
      }
      if (!st.run) return { more: false, message: 'No fetch is in progress — choose a period and start one' };
      const run = st.run;
      run.lock_until = new Date(U.clock.now() + maxMs + 60000).toISOString();
      if (!st.calls_day || st.calls_day.day !== day) st.calls_day = { day, n: 0 };
      await save();
      const zrr = reader();
      const pace = async () => {
        if (ctl.cancel) throw Object.assign(new Error('Stopped'), { stopped: true });
        if (st.calls_day.n >= DAILY_BUDGET) throw Object.assign(new Error(`Today's allowance of ${DAILY_BUDGET} Zoho calls for this company is used up — continue tomorrow (India time)`), { limit: true });
        const target = Math.max(Date.now(), lastCall + gap);
        lastCall = target;
        while (Date.now() < target) await sleep(target - Date.now());
        st.calls_day.n++; calls.n++; run.calls++;
      };
      const get = (path, params) => zrr.get(entity.zoho_org_id, path, params, { before: pace });
      const timeLeft = () => maxMs - (Date.now() - t0);
      const full = run.mode === 'full';

      // 1. taxes, account types, vendors
      if (run.phase === 'setup') {
        const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
        const stale = (at, ttl) => full || !at || U.clock.now() - Date.parse(at) > ttl;
        if (stale(z.taxes_at, TAX_TTL_MS) || !z.taxes_all) { const t = await loadTaxes(get, null, full ? {} : (z.taxes || {})); await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.taxes = { ...d.taxes, ...t }; d.taxes_at = U.nowIso(); d.taxes_all = true; }); }
        if (stale(z.coa && z.coa.at, COA_TTL_MS)) { const c = await loadCoa(get); await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.coa = c; }); }
        if (!(await centralVendors(entity.zoho_org_id)) && stale(z.vendors && z.vendors.at, VENDOR_TTL_MS)) { const v = await loadVendors(get); await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.vendors = v; }); }
        run.phase = 'lists';
        await save();
      }

      // 2. the month lists
      while (run.phase === 'lists' && run.months_todo.length) {
        if (timeLeft() < 25000) { await save(); return result(true); }
        const ym = run.months_todo[0];
        const back = (run.lookback || []).includes(ym);
        const kinds = back ? ['bill', 'vendor_credit'] : KINDS;            // journals are booked on their own date
        const got = {};
        for (const kind of kinds) got[kind] = await listMonth(get, kind, ym);
        await update(K.month(sp, entity.id, ym), EMPTY_MONTH(), d => {
          for (const kind of kinds) {
            const f = FIELD[kind], old = d[f] || {}, next = {};
            const { rows, complete, count } = got[kind];
            for (const r of rows) {
              if (!keepRow(kind, r)) continue;
              const s = stubOf(kind, r), have = old[s.id];
              // unchanged and already read: kept — with the posting date, total and vendor category the list gives
              next[s.id] = have && have.detail && !full && have.lmt === s.lmt ? keepRead(have, s) : { ...s, ...(have && have.detail ? { was: { lmt: have.lmt } } : {}) };
            }
            if (!complete) for (const [id, x] of Object.entries(old)) if (!next[id]) next[id] = x;      // an incomplete list proves nothing about what is gone
            d[f] = next;
            d.counts[kind] = { listed: rows.length, kept: Object.keys(next).length, zoho_count: count };
            if (!complete) run.warnings.push(`${TYPE_LABEL[kind]}s of ${ym}: Zoho counts ${count} but its list returned only ${rows.length} different ones in three readings — fetch again later`);
          }
          if (back) { d.lookback_listed_at = U.nowIso(); return; }        // a look-back month is not marked as fetched for its own view
          d.listed_at = U.nowIso();
          d.complete = KINDS.every(k => got[k].complete);
        });
        run.months_todo.shift(); run.months_done.push(ym);
        await save();
      }

      // 3. details of new / changed documents
      if (run.phase === 'lists') {
        const queue = [];
        const want = new Set(run.months || run.months_done);
        for (const ym of run.months_done) {
          const d = await store.read(K.month(sp, entity.id, ym), EMPTY_MONTH());
          const back = (run.lookback || []).includes(ym);
          // a look-back month: only the documents posted inside the period are read in detail
          for (const kind of KINDS) for (const x of Object.values(d[FIELD[kind]] || {})) if (!x.detail && (!back || want.has(postOf(x).slice(0, 7)))) queue.push([kind, ym, x.id]);
        }
        run.queue = queue; run.phase = 'details';
        await save();
      }
      if (run.phase === 'details') {
        const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
        const knownTax = new Set(Object.entries(z.taxes || {}).filter(([, t]) => t && t.account_id).map(([id]) => id));
        const readNewTaxes = async () => {
          const ids = run.new_taxes.splice(0, 50);
          const t = await loadTaxes(get, ids);
          await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.taxes = { ...d.taxes, ...t }; });
          for (const id of ids) knownTax.add(id);                          // asked once per fetch, whatever Zoho answered
          await save();
        };
        let pending = [];
        const flush = async () => {
          if (!pending.length) return;
          const byMonth = U.groupBy(pending, p => p.ym);
          for (const [ym, list] of byMonth) {
            await update(K.month(sp, entity.id, ym), EMPTY_MONTH(), d => {
              for (const p of list) {
                const f = FIELD[p.kind];
                if (p.gone) { delete d[f][p.id]; continue; }
                if (!p.doc) continue;
                // re-dated into another month: the next fetch of that month picks it up; here it would be counted in the wrong month
                if (p.doc.date && p.doc.date.slice(0, 7) !== ym) { delete d[f][p.id]; run.warnings.push(`${TYPE_LABEL[p.kind]} ${p.doc.no} is now dated ${p.doc.date} — fetch ${p.doc.date.slice(0, 7)} to include it there`); continue; }
                if (SKIP[p.kind].has(String(p.doc.status || '').toLowerCase())) { delete d[f][p.id]; continue; }
                const stub = d[f][p.id];                                     // what the list said, when the detail does not say it
                if (stub && p.kind !== 'journal') {
                  if ((p.doc.total === null || p.doc.total === undefined) && stub.total !== undefined && stub.total !== null) p.doc.total = stub.total;
                  if (!p.doc.vcat && stub.vcat) p.doc.vcat = stub.vcat;
                }
                d[f][p.id] = p.doc;
              }
            });
          }
          pending = [];
          await save();
        };
        while (run.queue.length) {
          if (timeLeft() < 10000) { await flush(); return result(true); }
          const batch = run.queue.slice(0, Math.max(1, concurrency));
          const got = await Promise.all(batch.map(async ([kind, ym, id]) => {
            const [path, key] = DETAIL[kind];
            try {
              const d = await get(`${path}${id}`, {});
              const raw = d && d[key];
              if (!raw) return { kind, ym, id, doc: null };
              const doc = kind === 'journal' ? trimJournal(raw) : trimDoc(kind, raw);
              if (kind !== 'journal') for (const g of doc.groups) if (!knownTax.has(g.tax_id) && !run.new_taxes.includes(g.tax_id)) run.new_taxes.push(g.tax_id);
              return { kind, ym, id, doc };
            } catch (e) {
              if (e.stopped || e.limit || (e && e.name === 'ZohoLimit')) throw e;
              if (zrr.isGone && zrr.isGone(e)) return { kind, ym, id, gone: true };
              run.errors.push(`${TYPE_LABEL[kind]} ${id}: ${zrr.errText ? zrr.errText(e) : e.message}`.slice(0, 300));
              return { kind, ym, id, doc: null };
            }
          }));
          run.queue.splice(0, batch.length);
          pending.push(...got);
          if (pending.length >= FLUSH_EVERY) await flush();
          if (run.new_taxes.length) await readNewTaxes();               // at once, so that a half-finished fetch already shows these rows
        }
        await flush();
        // TDS rates on documents read by earlier (perhaps unfinished) fetches whose account is still unknown
        for (const ym of run.months_done) {
          const d = await store.read(K.month(sp, entity.id, ym), EMPTY_MONTH());
          for (const kind of ['bill', 'vendor_credit']) for (const x of Object.values(d[FIELD[kind]] || {})) for (const g of x.groups || []) if (!knownTax.has(g.tax_id) && !run.new_taxes.includes(g.tax_id)) run.new_taxes.push(g.tax_id);
        }
        if (run.new_taxes.length) await readNewTaxes();
      }

      st.last_ok_at = U.nowIso();
      st.last_period = { from: run.from, to: run.to, mode: run.mode };
      st.warnings = run.warnings.slice(0, 30);
      st.history = [{ id: run.id, by: run.by, mode: run.mode, from: run.from, to: run.to, started_at: run.started_at, ended_at: st.last_ok_at, calls: run.calls, months: run.months_done.length, errors: run.errors.length }, ...(st.history || [])].slice(0, 20);
      st.last_error = run.errors.length ? `${run.errors.length} document(s) could not be read: ${run.errors.slice(0, 3).join('; ')}` : null;
      st.run = null;
      await save();
      return result(false);
    } catch (e) {
      const msg = e.stopped ? 'Stopped by a user' : e.limit ? e.message : e.status ? e.message : (zr && reader().errText ? reader().errText(e) : e.message);
      st.last_error = msg;
      const mins = e && e.name === 'ZohoLimit' && /wait (\d+) minute/i.exec(e.message);
      if (mins) st.blocked_until = new Date(U.clock.now() + Number(mins[1]) * 60000 + 60000).toISOString();
      if (st.run) { st.run.lock_until = null; if (e.stopped || e.status) st.run = null; }
      await save().catch(() => {});
      if (!e.stopped && !e.limit && !e.status) log.error(`[compliance2 tds working] fetch for ${entity.id}: ${msg}`);
      return { more: false, error: msg, calls: calls.n, stopped: !!e.stopped, limit: !!e.limit };
    } finally {
      running.delete(entity.id);
      if (st.run && st.run.lock_until) { st.run.lock_until = null; await save().catch(() => {}); }
    }

    function result(more) {
      const r = st.run;
      return { more, calls: calls.n, phase: r ? r.phase : 'done', months_left: r ? r.months_todo.length : 0, months_done: r ? r.months_done.length : 0, details_left: r && r.queue ? r.queue.length : null,
        last_ok_at: st.last_ok_at || null, error: st.last_error || null, warnings: r ? r.warnings.slice(0, 10) : (st.warnings || []).slice(0, 10) };
    }
  }

  /** One month of one kind, complete (see the header): → { rows, complete, count } */
  async function listMonth(get, kind, ym) {
    const L = LISTS[kind];
    const from = `${ym}-01`, to = monthEnd(ym);
    const params = { date_start: from, date_end: to };
    const seen = new Map();
    let pages = 0, count = null;
    for (let reading = 0; reading < 3; reading++) {
      const order = reading % 2 ? 'D' : 'A';
      for (let page = 1; page <= 60; page++) {
        const d = await get(L.path, { ...params, sort_column: L.sort, sort_order: order, page, per_page: 200 });
        const rows = (d && d[L.key]) || [];
        pages++;
        for (const r of rows) {
          const dt = String(r[L.date] || '').slice(0, 10);
          if (dt < from || dt > to) throw new Error(`Zoho returned ${L.key.replace('_', ' ')} dated outside ${from} … ${to} (the date filter was not applied) — the fetch stopped instead of reading everything`);
          seen.set(String(r[L.id]), r);
        }
        if (!(d && d.page_context && d.page_context.has_more_page) || !rows.length) break;
        if (page === 60) throw new Error(`${L.path} for ${ym} returned more than 60 pages — stopped instead of reading a partial list`);
      }
      if (pages <= 1) break;                                      // one page has no boundary to lose a document at
      const c = await get(L.path, { ...params, response_option: 2 });
      const n = Number(c && c.page_context && c.page_context.total);
      count = Number.isFinite(n) ? n : null;
      if (count === null || seen.size >= count) break;
    }
    // Still short (seen live on 4 Dec 2026: July 2026 journals, Zoho counts 503, three readings gave 462 — many journals share one
    // date, so pages sorted by date overlap): read the month again DAY BY DAY. A day's list is short, so there is no boundary to lose
    // a document at; a day with more than one page is read in both orders.
    if (count !== null && seen.size < count) {
      const [y, m] = ym.split('-').map(Number);
      for (let day = 1; day <= U.daysInMonth(y, m); day++) {
        const date = U.ymd(y, m, day);
        for (const order of ['A', 'D']) {
          let more = false;
          for (let page = 1; page <= 30; page++) {
            const d = await get(L.path, { date_start: date, date_end: date, sort_column: L.sort, sort_order: order, page, per_page: 200 });
            const rows = (d && d[L.key]) || [];
            for (const r of rows) {
              const dt = String(r[L.date] || '').slice(0, 10);
              if (dt !== date) throw new Error(`Zoho returned ${L.key.replace('_', ' ')} dated outside ${date} (the date filter was not applied) — the fetch stopped instead of reading everything`);
              seen.set(String(r[L.id]), r);
            }
            more = page > 1 || !!(d && d.page_context && d.page_context.has_more_page);
            if (!(d && d.page_context && d.page_context.has_more_page) || !rows.length) break;
          }
          if (!more) break;                                         // one page that day: nothing to read again
        }
      }
    }
    return { rows: [...seen.values()], complete: count === null || seen.size >= count, count };
  }

  async function cancel(sp, entityId) {
    const c = running.get(entityId);
    if (c) c.cancel = true;
    await update(K.sync(sp, entityId), {}, st => { st.run = null; st.last_error = 'Stopped by a user'; });
    return { stopped: true };
  }

  /** The working for some months (+ which months were fetched, and when) */
  async function working(sp, entity, months, mapping) {
    const monthDocs = [];
    const coverage = [];
    for (const ym of lookbackOf(months)) { const doc = await store.read(K.month(sp, entity.id, ym), null); if (doc) monthDocs.push({ ym, doc }); }
    for (const ym of months) {
      const doc = await store.read(K.month(sp, entity.id, ym), null);
      coverage.push({ month: ym, fetched_at: doc ? doc.listed_at : null, complete: doc ? doc.complete !== false : null });
      if (doc) monthDocs.push({ ym, doc });
    }
    const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
    const notes = await store.read(K.notes(sp, entity.id), {});
    const pans = await store.read(K.pans(sp, entity.id), {});
    const vendors = await vendorsOf(sp, entity);
    const taxes = Object.fromEntries(Object.entries(z.taxes || {}).map(([id, t]) => [id, { ...t, account_name: ((z.coa && z.coa.liab) || []).find(a => a.account_id === t.account_id)?.name || '' }]));
    const w = buildWorking({ monthDocs, mapping, taxes, types: z.coa ? z.coa.types : null, vendors, notes, pans, months: new Set(months) });
    return { ...w, coverage, missing: coverage.filter(c => !c.fetched_at).map(c => c.month), types_known: !!z.coa };
  }

  return { step, status, cancel, accounts, working, listMonth };
}

/**
 * A PAN typed for a party whose PAN Zoho does not have (vendor without PAN, or a journal whose only party is an account, e.g. a
 * lender's interest account). Kept per party, so every transaction of that party — later months included — gets it. Corrected, not
 * removed; the last 5 values are kept.
 */
async function savePan(store, sp, entityId, partyKey, pan, label, actor) {
  const k = str(partyKey, 80);
  if (!/^(V|A):[0-9A-Za-z_.-]+$/.test(k)) throw U.httpError(400, 'Unknown party');
  const p = String(pan || '').toUpperCase().replace(/\s+/g, '');
  if (!PAN_RE.test(p)) throw U.httpError(400, 'A PAN is 10 characters: 5 letters, 4 digits, 1 letter (e.g. AAACT1234C)');
  return store.transaction(async tx => {
    const d = await tx.get(K.pans(sp, entityId), {});
    const old = d[k];
    if (old?.pan === p) return old;
    d[k] = { pan: p, label: str(label, 200) || old?.label || '', by: actor.name, by_id: actor.id, at: U.nowIso(), history: [...(old?.history || []), ...(old ? [{ pan: old.pan, by: old.by, at: old.at }] : [])].slice(-5) };
    tx.set(K.pans(sp, entityId), d);
    return d[k];
  });
}

/** Save the "Remarks (if any)" of one row (blank removes it); the last 5 versions are kept */
async function saveRemark(store, sp, entityId, key, text, actor) {
  const k = str(key, 200);
  if (!/^(bill|vendor_credit|journal):[0-9A-Za-z_.:-]+$/.test(k)) throw U.httpError(400, 'Unknown row');
  const t = String(text === undefined || text === null ? '' : text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 500);
  return store.transaction(async tx => {
    const d = await tx.get(K.notes(sp, entityId), {});
    const old = d[k];
    if ((old?.text || '') === t) return old || { text: '' };
    const history = [...(old?.history || []), ...(old ? [{ text: old.text, by: old.by, at: old.at }] : [])].slice(-5);
    if (!t) { d[k] = { text: '', by: actor.name, at: U.nowIso(), history }; }
    else d[k] = { text: t, by: actor.name, at: U.nowIso(), history };
    tx.set(K.notes(sp, entityId), d);
    return d[k];
  });
}

module.exports = { create, lookbackOf, buildWorking, taxSection, savePan, PAN_RE, tdsGroups, trimDoc, trimJournal, stubOf, keepRow, periodMonths, fyMonths, sectionFromName, cleanMapping, saveRemark, K, KINDS, TYPE_LABEL, RATE_PER_MIN, DAILY_BUDGET };
