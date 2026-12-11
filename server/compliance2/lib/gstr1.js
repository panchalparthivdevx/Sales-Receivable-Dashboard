/**
 * GST workspace → GSTR-1: sales invoices and credit notes read from Zoho Books (READ-ONLY — the reader has GET only,
 * server/gstr2b/lib/zohoRead.js; nothing here can change Zoho), and the three summaries worked out from them:
 *   Format A  Sales Invoice Summary   one row per company GSTIN: Basic, IGST, CGST, SGST, No. of Invoices
 *   Format B  Credit Note Summary     the same for credit notes (by the credit note's own date, whatever the invoice's period)
 *   Net       Net Sales Summary       A − B for the four amounts; Net Count = invoices + credit notes (each document counts 1)
 *
 * What Zoho gives (verified live on 11 Dec 2026, DevX, read-only):
 *   - GET /invoices and /creditnotes DO apply date_start / date_end (Nov 2026: 441 invoices against 20,015 without the filter).
 *   - The list rows have the status, branch_id, e-invoice details (einvoice_details.status "pushed" / "cancelled") and, for invoices,
 *     the custom fields (cf_invoice_category) — but no tax split. The DETAIL has sub_total, discount_total, total_taxable_amount,
 *     tax_total, taxes[] (CGST9 / SGST9 / IGST18 …), gst_treatment, place_of_supply, line_items[] (item_total, account_name =
 *     the income ledger, tax_name "GST18", line_item_taxes[] with tax_specific_type cgst / sgst / igst).
 *   - Zoho's total is AFTER the TDS the customer deducts (CN/26-27/GJ/0155: sub-total 2,70,903.22, no tax, total 2,43,813.68), so the
 *     Basic Amount is never worked back from the total.
 *   - Credit notes are stored with POSITIVE amounts; Format B shows them as stored and the Net summary subtracts them once.
 *   - A credit note names its invoice (invoice_id / invoice_number) and the invoices it was applied to (invoices_credited[]); its
 *     lines may carry invoice_id too. The invoice DATE is not on the credit note: it is looked up (the invoices read for the period,
 *     else GET /invoices/{id}) and kept.
 *   - Company GSTIN of a document = its branch's tax_reg_no (GET /branches — DevX 47 branches, 9 GSTINs). A document without a branch
 *     belongs to the primary branch (Eezily's invoices carry none); an organisation without branches (Saasjoy) uses the company's only
 *     GST registration in Companies & GSTINs.
 *
 * Reading (a "fetch") runs in steps like TDS → Workings (each request ≤ ~2 minutes; the page asks for the next step):
 *   1. setup    the organisation (base currency) and its branches (kept 12 hours)
 *   2. lists    month by month, both lists, checked against Zoho's own count (lib/tdsWorking.js listMonthWith). A complete list replaces
 *               what was kept for that month, so a deleted or re-dated document drops out. Void, draft and cancelled documents are kept
 *               as list rows only (counted as left out, never read in detail).
 *   3. details  GET /invoices/{id}, /creditnotes/{id} — only new or changed documents (last_modified_time); all again on a "full" fetch
 *   4. links    the date of every invoice a credit note names, when it is not known yet
 * Calls are paced (80 a minute in this module's per-organisation queue, lib/zohoPace.js, shared with TDS → Workings; 3 at a time) and
 * counted against a daily allowance per company.
 *
 * Store (compliance store, space-prefixed): <sp>_gstr1_<entity>_<YYYY_MM> (documents of a month), <sp>_gstr1_sync_<entity> (fetch
 * state), <sp>_gstr1_zoho_<entity> (organisation, branches, custom fields seen, linked invoices' dates), <sp>_gstr1_fields (which
 * Zoho custom field is the Invoice Category / Credit Note Category, per company).
 */

'use strict';

const U = require('./util');
const ZP = require('./zohoPace');
const TW = require('./tdsWorking');
const N = require('../../gstr2b/lib/normalize');

const RATE_PER_MIN = 80;
const CONCURRENCY = 3;
const DAILY_BUDGET = 20000;
const SETUP_TTL_MS = 12 * 3600e3;
const FLUSH_EVERY = 30;
const B2CL_LIMIT = 100000;       // B2C invoice to another state above ₹1 lakh = B2CL (rule 59(6), from 1 Aug 2024; ₹2.5 lakh before)

const KINDS = ['invoice', 'creditnote'];
const LISTS = {
  invoice: { path: '/invoices', key: 'invoices', id: 'invoice_id', date: 'date', sort: 'created_time' },
  creditnote: { path: '/creditnotes', key: 'creditnotes', id: 'creditnote_id', date: 'date', sort: 'created_time' },
};
const DETAIL = { invoice: ['/invoices/', 'invoice'], creditnote: ['/creditnotes/', 'creditnote'] };
const FIELD = { invoice: 'invoices', creditnote: 'creditnotes' };
const LABEL = { invoice: 'Invoice', creditnote: 'Credit note' };
const EXCLUDED_LABEL = { draft: 'Draft', void: 'Void', cancelled: 'Cancelled', irn_cancelled: 'E-invoice (IRN) cancelled' };
const DEFAULT_FIELDS = { invoice_category: 'cf_invoice_category', creditnote_category: 'cf_invoice_category' };

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v, max = 200) => String(v === undefined || v === null ? '' : v).slice(0, max);

const K = {
  month: (sp, e, ym) => `${sp}_gstr1_${e}_${ym.replace('-', '_')}`,
  sync: (sp, e) => `${sp}_gstr1_sync_${e}`,
  zoho: (sp, e) => `${sp}_gstr1_zoho_${e}`,
  fields: sp => `${sp}_gstr1_fields`,
};
const EMPTY_MONTH = () => ({ invoices: {}, creditnotes: {}, listed_at: null, complete: true, counts: {} });
const EMPTY_ZOHO = () => ({ org: null, branches: null, branches_at: null, branches_error: null, assoc: {}, cfs: { invoice: {}, creditnote: {} } });

// ── Period ────────────────────────────────────────────────────────────────────
/** The months (YYYY-MM) from one date to another */
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const end = to.slice(0, 7);
  for (let i = 0; i < 24; i++) { const ym = `${y}-${String(m).padStart(2, '0')}`; out.push(ym); if (ym >= end) break; [y, m] = U.addMonths(y, m, 1); }
  return out;
}
/** The reporting period: a month, or a date range — inside the financial year */
function periodRange(fy, from, to) {
  if (!U.validFy(fy)) throw U.httpError(400, 'Select the financial year (compulsory)');
  const { start, end } = U.fyBounds(fy);
  if (!U.isDate(from) || !U.isDate(to)) throw U.httpError(400, 'Choose the reporting period — a month, or a From and To date (compulsory)');
  if (from < start || to > end) throw U.httpError(400, `The reporting period must be inside FY ${fy} (${start} to ${end})`);
  if (from > to) throw U.httpError(400, '"From" is after "To"');
  return { from, to, months: monthsBetween(from, to) };
}

// ── Documents ─────────────────────────────────────────────────────────────────
/** Why a document is left out: '' = it counts; 'draft' / 'void' / 'cancelled' (its status) / 'irn_cancelled' (e-invoice cancelled) */
function exclusionOf(r) {
  const s = String((r && r.status) || '').toLowerCase().trim();
  if (s === 'draft' || s === 'void' || s === 'cancelled') return s;
  const e = r && r.einvoice_details && String(r.einvoice_details.status || '').toLowerCase();
  return e === 'cancelled' ? 'irn_cancelled' : '';
}
const einvOf = e => (e && typeof e === 'object' && (e.status || e.status_formatted) ? { status: str(e.status, 30), label: str(e.status_formatted || e.formatted_status || e.status, 40) } : null);
/** Custom fields of a document: { values: { api_name: value }, labels: { api_name: label } } (details carry custom_fields[]; invoice
 *  lists also cf_… keys; values like "Managed Space " are trimmed) */
function cfOf(d) {
  const values = {}, labels = {};
  for (const f of Array.isArray(d.custom_fields) ? d.custom_fields : []) {
    const k = str(f && f.api_name, 60);
    if (!/^cf_[A-Za-z0-9_]+$/.test(k) || Object.keys(values).length >= 30) continue;
    values[k] = str(f.value_formatted ?? f.value, 120).trim();
    if (f.label) labels[k] = str(f.label, 80);
  }
  for (const [k, v] of Object.entries(d)) {
    if (!/^cf_[A-Za-z0-9_]+$/.test(k) || /_(un)?formatted$/.test(k) || k in values || Object.keys(values).length >= 30) continue;
    if (typeof v === 'string' || typeof v === 'number') values[k] = str(d[`${k}_unformatted`] ?? v, 120).trim();
  }
  return { values, labels };
}
/** Which tax column a Zoho tax belongs to: by its specific type (line taxes), else by its name ("CGST9", "IGST18 (18%)") */
function taxHead(type, name) {
  const t = String(type || '').toLowerCase();
  if (t === 'igst' || t === 'cgst' || t === 'cess') return t;
  if (t === 'sgst' || t === 'utgst') return 'sgst';
  const n = String(name || '').trim().toUpperCase();
  if (/^IGST/.test(n)) return 'igst';
  if (/^CGST/.test(n)) return 'cgst';
  if (/^(SGST|UTGST)/.test(n)) return 'sgst';
  if (/CESS/.test(n)) return 'cess';
  return 'other';
}
const zeroTax = () => ({ igst: 0, cgst: 0, sgst: 0, cess: 0, other: 0 });
const roundTax = t => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r2(v)]));

function linesOf(kind, d) {
  return (Array.isArray(d.line_items) ? d.line_items : []).slice(0, 200).map(l => {
    const t = zeroTax();
    for (const x of Array.isArray(l.line_item_taxes) ? l.line_item_taxes : []) t[taxHead(x.tax_specific_type, x.tax_name)] += num(x.tax_amount);
    return {
      name: str(l.name || l.description, 120), account: str(l.account_name, 150), tax: str(l.tax_name, 60), pct: numOrNull(l.tax_percentage),
      exemption: str(l.tax_exemption_code, 40), hsn: str(l.hsn_or_sac, 12), total: r2(l.item_total), ...Object.fromEntries(Object.entries(roundTax(t)).filter(([, v]) => v)),
      ...(kind === 'creditnote' && l.invoice_id ? { inv_id: str(l.invoice_id, 40) } : {}),
    };
  });
}
/** The invoices a credit note names: its invoice (reference), the invoices it was applied to, and invoices on its lines — one each */
function assocOf(d) {
  const m = new Map();
  const add = (id, no) => {
    const i = str(id, 40), n = str(no, 80);
    if (!i && !n) return;
    const k = i || `no:${n}`;
    if (!m.has(k)) m.set(k, { id: i, no: n });
    else if (!m.get(k).no && n) m.get(k).no = n;
  };
  add(d.invoice_id, d.invoice_number);
  if (d.reference_invoice && d.reference_invoice.reference_invoice_id) add(d.reference_invoice.reference_invoice_id, d.reference_invoice.reference_invoice_number);
  for (const x of Array.isArray(d.invoices_credited) ? d.invoices_credited : []) add(x.invoice_id, x.invoice_number);
  for (const l of Array.isArray(d.line_items) ? d.line_items : []) if (l.invoice_id) add(l.invoice_id, '');
  return [...m.values()].slice(0, 50);
}
const tdsOf = d => {
  const own = numOrNull(d.tds_amount);
  if (own !== null) return r2(own);
  return r2((Array.isArray(d.tds_summary) ? d.tds_summary : []).reduce((s, x) => s + num(x && x.tds_amount), 0));
};
/** A document as read in detail, trimmed to what the report needs (amounts in the document's own currency) */
function trimDoc(kind, d) {
  const taxes = zeroTax();
  for (const x of Array.isArray(d.taxes) ? d.taxes : []) taxes[taxHead('', x.tax_name)] += num(x.tax_amount);
  const cf = cfOf(d);
  return {
    id: str(kind === 'invoice' ? d.invoice_id : d.creditnote_id, 40), no: str(kind === 'invoice' ? d.invoice_number : d.creditnote_number, 80), date: str(d.date, 10),
    status: str(d.status, 30), excl: exclusionOf(d), cust_id: str(d.customer_id, 40), cust: str(d.customer_name, 200), cust_gstin: str(d.gst_no, 20).toUpperCase(),
    treatment: str(d.gst_treatment || d.tax_treatment, 40), pos: str(d.place_of_supply, 10), branch_id: str(d.branch_id, 40), branch: str(d.branch_name, 120),
    cur: str(d.currency_code, 8) || 'INR', rate: num(d.exchange_rate) || 1, einv: einvOf(d.einvoice_details), cf: cf.values, cf_labels: cf.labels,
    sub_total: r2(d.sub_total), discount: r2(d.discount_total ?? d.discount_amount), dbt: d.is_discount_before_tax !== false,
    shipping: r2(d.shipping_charge_exclusive_of_tax ?? d.shipping_charge), adjustment: r2(d.adjustment), roundoff: r2(d.roundoff_value),
    tax_total: r2(d.tax_total), taxable_zoho: numOrNull(d.total_taxable_amount), inclusive: !!d.is_inclusive_tax, rc: !!d.is_reverse_charge_applied,
    total: r2(d.total), tds: tdsOf(d), taxes: roundTax(taxes), lines: linesOf(kind, d), ...(kind === 'creditnote' ? { assoc: assocOf(d) } : {}),
    ret: str(d.gst_return_details && d.gst_return_details.return_period, 10), lmt: str(d.last_modified_time, 40), detail: true, read_at: U.nowIso(),
  };
}
/** A list row: enough to count it, to know whether it changed, and — when left out — why */
const stubOf = (kind, r) => ({
  id: str(r[LISTS[kind].id], 40), no: str(kind === 'invoice' ? r.invoice_number : r.creditnote_number, 80), date: str(r.date, 10), status: str(r.status, 30), excl: exclusionOf(r),
  cust: str(r.customer_name, 200), branch_id: str(r.branch_id, 40), cur: str(r.currency_code, 8), total: r2(r.total), einv: einvOf(r.einvoice_details),
  cf_labels: cfOf(r).labels, lmt: str(r.last_modified_time, 40), detail: false,
});

// ── Amounts of one document (company's base currency) ─────────────────────────
/** Basic Amount = after discounts given before tax, before GST (shipping charge included); never from the total (net of TDS) */
function basicOf(d) {
  if (d.inclusive) return d.taxable_zoho !== null && d.taxable_zoho !== undefined ? r2(d.taxable_zoho) : r2(d.sub_total - d.tax_total);
  return r2(d.sub_total - (d.dbt ? d.discount : 0) + d.shipping);
}
/** Tax per column: the document's own tax lines (what Zoho files), else the sum of its item taxes */
function taxesOf(d) {
  const t = d.taxes || zeroTax();
  const fromDoc = r2(t.igst + t.cgst + t.sgst + t.cess + t.other);
  if (fromDoc !== 0 || !(d.lines || []).length) return { ...t };
  const s = zeroTax();
  for (const l of d.lines) for (const k of Object.keys(s)) s[k] += num(l[k]);
  return roundTax(s);
}
/** "GST18" as Zoho names it; an exemption code; a line with neither carries no GST at all (seen live: "Electricity Charges") */
const NO_GST = 'No GST charged';
const taxLabel = l => (l.tax ? `${l.tax}${l.pct !== null && l.pct !== undefined && !/%/.test(l.tax) && !/\d/.test(l.tax) ? ` (${l.pct}%)` : ''}` : l.exemption ? `Exempt (${l.exemption})` : NO_GST);

/** Supply type as GSTR-1 tables group it — worked out from the customer's GST treatment in Zoho and the tax charged (Zoho has no such field) */
function supplyType(kind, d, tax, amount) {
  const t = String(d.treatment || '').toLowerCase();
  const charged = r2(tax.igst + tax.cgst + tax.sgst) > 0;
  let base;
  if (t === 'overseas') base = charged ? 'Export with payment (EXPWP)' : 'Export without payment (EXPWOP)';
  else if (t === 'business_sez') base = charged ? 'SEZ with payment (SEZWP)' : 'SEZ without payment (SEZWOP)';
  else if (t === 'deemed_export') base = 'Deemed export (DE)';
  else if (['business_gst', 'business_registered_composition', 'business_registered_regular', 'tax_deductor', 'tax_collector', 'isd'].includes(t)) base = d.rc ? 'B2B (reverse charge)' : 'B2B';
  else if (t === 'consumer' || t === 'business_none' || t === 'overseas_individual' || !t) base = tax.igst > 0 && amount > B2CL_LIMIT ? 'B2CL' : 'B2CS';
  else base = `Other (${t})`;
  if (kind !== 'creditnote') return base;
  if (base.startsWith('B2B') || base.startsWith('SEZ') || base.startsWith('Deemed')) return `CDNR — ${base}`;
  if (base === 'B2CS') return 'B2CS (netted in table 7)';
  return `CDNUR — ${base}`;
}

/**
 * The GSTR-1 report for one company and period.
 *   monthDocs  [{ ym, doc }]            from        'YYYY-MM-DD'   to  'YYYY-MM-DD'
 *   gstinOf    doc → { gstin, source }  filter      Set of GSTINs (a registration chosen) or null (All)
 *   fields     { invoice_category, creditnote_category } — custom field api names
 *   assoc      { invoice id → { no, date } }   companyGstins  GSTINs recorded in Companies & GSTINs for the company
 */
function buildReport({ monthDocs, from, to, gstinOf, filter = null, fields = DEFAULT_FIELDS, assoc = {}, companyGstins = [], cfs = { invoice: {}, creditnote: {} } }) {
  const seen = new Map();                                            // document id → its month doc entry (a document counts once)
  const dupes = [];
  const excluded = { invoice: {}, creditnote: {} };
  const pending = { invoice: 0, creditnote: 0 };
  const pendingMonths = {};
  let outside = 0;
  const invIndex = new Map();                                        // invoice id → [no, date] from the months loaded
  for (const { doc } of monthDocs) for (const x of Object.values(doc.invoices || {})) invIndex.set(x.id, [x.no, x.date]);
  for (const { ym, doc } of monthDocs) {
    for (const kind of KINDS) {
      for (const d of Object.values(doc[FIELD[kind]] || {})) {
        if (!d || !d.date || d.date < from || d.date > to) continue;
        const k = `${kind}:${d.id}`;
        if (seen.has(k)) {
          const other = seen.get(k);
          // re-dated between two fetches: the copy kept in the month it is now dated in wins
          if (d.date.slice(0, 7) === ym && other.ym !== d.date.slice(0, 7)) seen.set(k, { ym, kind, d });
          dupes.push(`${LABEL[kind]} ${d.no}`);
          continue;
        }
        seen.set(k, { ym, kind, d });
      }
    }
  }
  const docs = { invoice: [], creditnote: [] };
  const flags = { no_gstin: { invoice: 0, creditnote: 0 }, tax_mismatch: [], total_mismatch: [], taxable_vs_zoho: [], other_tax: [], cess: { count: 0, amount: 0 }, lines_vs_doc: [], no_gst: { docs: [], amount: 0 } };
  const coverage = { item_tax: 0, lines: 0, head: 0, pos: 0, treatment: 0, category: { invoice: 0, creditnote: 0 }, einv: 0 };
  for (const { ym, kind, d } of seen.values()) {
    const g = gstinOf(d);
    if (filter && !filter.has(g.gstin)) { if (!d.excl) outside++; continue; }
    if (d.excl) { excluded[kind][d.excl] = (excluded[kind][d.excl] || 0) + 1; continue; }
    if (!d.detail) { pending[kind]++; const p = pendingMonths[ym] || (pendingMonths[ym] = { invoice: 0, creditnote: 0 }); p[kind]++; continue; }
    if (!g.gstin) flags.no_gstin[kind]++;
    const k = d.rate || 1;
    const conv = v => r2(num(v) * k);
    const tax = taxesOf(d);
    const basicDoc = basicOf(d);
    const amountDoc = r2(d.total + d.tds);
    const lines = (d.lines || []).map(l => {
      const share = !d.inclusive && d.dbt && d.discount && d.sub_total ? d.discount * l.total / d.sub_total : 0;
      const taxable = d.inclusive ? l.total - num(l.igst) - num(l.cgst) - num(l.sgst) - num(l.cess) - num(l.other) : l.total - share;
      return { name: l.name, account: l.account, item_tax: taxLabel(l), hsn: l.hsn, basic: conv(taxable), igst: conv(l.igst), cgst: conv(l.cgst), sgst: conv(l.sgst), cess: conv(l.cess) };
    });
    const taxKinds = [...new Set(lines.map(l => l.item_tax))];
    const heads = [...new Set(lines.map(l => l.account).filter(Boolean))];
    coverage.lines += lines.length;
    coverage.item_tax += lines.filter(l => !l.item_tax).length;
    coverage.head += lines.filter(l => !l.account).length;
    if (!d.pos) coverage.pos++;
    if (!d.treatment) coverage.treatment++;
    if (!d.einv) coverage.einv++;
    const catField = kind === 'invoice' ? fields.invoice_category : fields.creditnote_category;
    const category = (catField && d.cf && d.cf[catField]) || '';
    if (!category) coverage.category[kind]++;
    // checks against Zoho's own figures on the document
    const taxSum = r2(tax.igst + tax.cgst + tax.sgst + tax.cess + tax.other);
    if (Math.abs(taxSum - d.tax_total) > 0.5) flags.tax_mismatch.push(`${LABEL[kind]} ${d.no}`);
    const expected = r2(basicDoc + taxSum + d.adjustment + d.roundoff - (d.dbt ? 0 : d.discount));
    if (!d.inclusive && Math.abs(expected - amountDoc) > 1) flags.total_mismatch.push(`${LABEL[kind]} ${d.no}`);
    // lines without any GST are in the Basic Amount but not in Zoho's taxable amount (GSTR-1: nil-rated / exempt / non-GST supplies)
    const untaxed = r2((d.lines || []).filter(l => !l.tax && !l.exemption).reduce((t, l) => t + l.total, 0));
    if (untaxed) { flags.no_gst.docs.push(`${LABEL[kind]} ${d.no}`); flags.no_gst.amount = r2(flags.no_gst.amount + (kind === 'creditnote' ? -1 : 1) * conv(untaxed)); }
    if (d.taxable_zoho !== null && d.taxable_zoho !== undefined && Math.abs(d.taxable_zoho - (basicDoc - untaxed)) > 1) flags.taxable_vs_zoho.push(`${LABEL[kind]} ${d.no}`);
    if (tax.other) flags.other_tax.push(`${LABEL[kind]} ${d.no}`);
    if (tax.cess) { flags.cess.count++; flags.cess.amount = r2(flags.cess.amount + conv(tax.cess)); }
    const lineBasic = r2(lines.reduce((s, l) => s + l.basic, 0));
    if (lines.length && !d.inclusive && !d.shipping && Math.abs(lineBasic - conv(basicDoc)) > 1) flags.lines_vs_doc.push(`${LABEL[kind]} ${d.no}`);
    const row = {
      id: d.id, kind, gstin: g.gstin, gstin_source: g.source, client: d.cust, client_gstin: d.cust_gstin, date: d.date, no: d.no,
      basic: conv(basicDoc), item_tax: taxKinds.length === 1 ? taxKinds[0] : taxKinds.length ? `Several: ${taxKinds.filter(Boolean).join(', ')}` : '',
      igst: conv(tax.igst), cgst: conv(tax.cgst), sgst: conv(tax.sgst), cess: conv(tax.cess), amount: conv(amountDoc),
      cur: d.cur || 'INR', rate: k, amount_doc: amountDoc, tds: conv(d.tds), zoho_total: d.total,
      pos: d.pos, pos_name: (N.stateInfo(d.pos) || {}).name || '', einv: d.einv ? d.einv.label : 'Not generated', supply: supplyType(kind, d, tax, conv(amountDoc)),
      head: heads.length === 1 ? heads[0] : heads.length ? `Several: ${heads.join(', ')}` : '', category, branch: d.branch || '',
      lines: taxKinds.length > 1 || heads.length > 1 ? lines : null,
      ...(kind === 'creditnote' ? { assoc: (d.assoc || []).map(a => { const known = (a.id && (assoc[a.id] || (invIndex.has(a.id) ? { no: invIndex.get(a.id)[0], date: invIndex.get(a.id)[1] } : null))) || null; return { no: a.no || (known && known.no) || '', date: (known && known.date) || '' }; }) } : {}),
    };
    docs[kind].push(row);
  }
  const order = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.no).localeCompare(String(b.no), 'en', { numeric: true }));
  docs.invoice.sort(order); docs.creditnote.sort(order);

  const summarize = list => {
    const m = new Map();
    for (const r of list) {
      const s = m.get(r.gstin) || { gstin: r.gstin, basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0, ids: new Set() };
      if (s.ids.has(r.id)) continue;                               // a document counts once (unique Zoho id)
      s.ids.add(r.id); s.count++;
      for (const c of ['basic', 'igst', 'cgst', 'sgst']) s[c] = r2(s[c] + r[c]);
      m.set(r.gstin, s);
    }
    return [...m.values()].map(({ ids, ...s }) => s);
  };
  const byGstin = (a, b) => (!a.gstin ? 1 : !b.gstin ? -1 : a.gstin.localeCompare(b.gstin));
  const A = summarize(docs.invoice).sort(byGstin);
  const B = summarize(docs.creditnote).sort(byGstin);
  const net = [...new Set([...A, ...B].map(s => s.gstin))].map(gstin => {
    const a = A.find(s => s.gstin === gstin) || { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 };
    const b = B.find(s => s.gstin === gstin) || { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 };
    return { gstin, basic: r2(a.basic - b.basic), igst: r2(a.igst - b.igst), cgst: r2(a.cgst - b.cgst), sgst: r2(a.sgst - b.sgst), count: a.count + b.count, invoices: a.count, credit_notes: b.count };
  }).sort(byGstin);
  const total = rows => rows.reduce((t, s) => ({ basic: r2(t.basic + s.basic), igst: r2(t.igst + s.igst), cgst: r2(t.cgst + s.cgst), sgst: r2(t.sgst + s.sgst), count: t.count + s.count }), { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 });

  const fieldName = (kind, api) => (cfs[kind] && cfs[kind][api]) || '';
  const fieldList = [
    { column: 'Item Tax', source: 'Zoho: each line\'s tax (e.g. "GST18") or exemption', status: coverage.item_tax ? 'gaps' : 'ok', missing: coverage.item_tax, of: coverage.lines, unit: 'line' },
    { column: 'E-Invoice Status', source: 'Zoho: the document\'s e-invoice details (Pushed / Cancelled / …); none = "Not generated"', status: 'ok', missing: coverage.einv, of: docs.invoice.length + docs.creditnote.length, unit: 'document', info: true },
    { column: 'Supply Type', source: 'Worked out — Zoho has no Supply Type field: the customer\'s GST treatment (business_gst = B2B, consumer / unregistered = B2CS or B2CL, overseas = export, business_sez = SEZ) and whether tax was charged', status: coverage.treatment ? 'gaps' : 'derived', missing: coverage.treatment, of: docs.invoice.length + docs.creditnote.length, unit: 'document' },
    { column: 'P&L Head Name', source: 'Zoho: each line\'s income account (e.g. "Revenue from Co-working office Spaces")', status: coverage.head ? 'gaps' : 'ok', missing: coverage.head, of: coverage.lines, unit: 'line' },
    { column: 'Invoice Category', source: fields.invoice_category ? `Zoho custom field ${fields.invoice_category}${fieldName('invoice', fields.invoice_category) ? ` ("${fieldName('invoice', fields.invoice_category)}")` : ''}` : 'Not mapped', status: !fields.invoice_category ? 'missing' : docs.invoice.length && coverage.category.invoice === docs.invoice.length ? 'missing' : coverage.category.invoice ? 'gaps' : 'ok', missing: coverage.category.invoice, of: docs.invoice.length, unit: 'invoice', key: 'invoice_category' },
    { column: 'Credit Note Category', source: fields.creditnote_category ? `Zoho custom field ${fields.creditnote_category}${fieldName('creditnote', fields.creditnote_category) ? ` ("${fieldName('creditnote', fields.creditnote_category)}")` : ''}` : 'Not mapped', status: !fields.creditnote_category ? 'missing' : docs.creditnote.length && coverage.category.creditnote === docs.creditnote.length ? 'missing' : coverage.category.creditnote ? 'gaps' : 'ok', missing: coverage.category.creditnote, of: docs.creditnote.length, unit: 'credit note', key: 'creditnote_category' },
  ];

  const found = new Set([...A, ...B].map(s => s.gstin).filter(Boolean));
  return {
    invoices: { summary: A, total: total(A), docs: docs.invoice },
    credit_notes: { summary: B, total: total(B), docs: docs.creditnote },
    net: { summary: net, total: total(net) },
    check: acceptance(A, B, net, docs),
    excluded: { invoice: excluded.invoice, creditnote: excluded.creditnote, pending, pending_months: pendingMonths, no_gstin: flags.no_gstin, outside_filter: outside, duplicates: dupes.slice(0, 20) },
    flags: { tax_mismatch: flags.tax_mismatch.slice(0, 30), tax_mismatch_count: flags.tax_mismatch.length, total_mismatch: flags.total_mismatch.slice(0, 30), total_mismatch_count: flags.total_mismatch.length,
      taxable_vs_zoho: flags.taxable_vs_zoho.slice(0, 30), taxable_vs_zoho_count: flags.taxable_vs_zoho.length, other_tax: flags.other_tax.slice(0, 30), cess: flags.cess, lines_vs_doc: flags.lines_vs_doc.slice(0, 30),
      no_gst: { docs: flags.no_gst.docs.slice(0, 30), count: flags.no_gst.docs.length, amount: flags.no_gst.amount } },
    fields: fieldList,
    gstins: { recorded: companyGstins, without_documents: companyGstins.filter(g => !found.has(g) && (!filter || filter.has(g))), not_recorded: [...found].filter(g => !companyGstins.includes(g)) },
  };
}

/**
 * The acceptance check, worked out again from the detail rows (not from the summary code): for each GSTIN, Format A and Format B equal
 * the totals of their detail views (amounts, and the count of different Zoho documents); Net = A − B for the four amounts and A + B for
 * the count.
 */
function acceptance(A, B, net, docs) {
  const cols = ['basic', 'igst', 'cgst', 'sgst'];
  const items = [];
  const close = (x, y) => Math.abs(r2(x) - r2(y)) < 0.005;
  const sumOf = (list, gstin) => {
    const rows = list.filter(r => r.gstin === gstin);
    const o = { count: new Set(rows.map(r => r.id)).size };
    for (const c of cols) o[c] = r2(rows.reduce((s, r) => s + r[c], 0));
    return o;
  };
  const gstins = [...new Set([...A, ...B, ...net].map(s => s.gstin))];
  for (const g of gstins) {
    const a = A.find(s => s.gstin === g) || { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 };
    const b = B.find(s => s.gstin === g) || { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 };
    const n = net.find(s => s.gstin === g);
    const da = sumOf(docs.invoice, g), db = sumOf(docs.creditnote, g);
    const bad = [];
    for (const c of cols) { if (!close(a[c], da[c])) bad.push(`Format A ${c} ${a[c]} ≠ detail ${da[c]}`); if (!close(b[c], db[c])) bad.push(`Format B ${c} ${b[c]} ≠ detail ${db[c]}`); }
    if (a.count !== da.count) bad.push(`Format A count ${a.count} ≠ ${da.count} invoices in the detail`);
    if (b.count !== db.count) bad.push(`Format B count ${b.count} ≠ ${db.count} credit notes in the detail`);
    if (!n) bad.push('missing from the Net Sales Summary');
    else {
      for (const c of cols) if (!close(n[c], da[c] - db[c])) bad.push(`Net ${c} ${n[c]} ≠ A − B ${r2(da[c] - db[c])}`);
      if (n.count !== da.count + db.count) bad.push(`Net Count ${n.count} ≠ A + B ${da.count + db.count}`);
    }
    items.push({ gstin: g, ok: !bad.length, problems: bad, invoices: da.count, credit_notes: db.count });
  }
  return { ok: items.every(i => i.ok), items };
}

// ── Reading from Zoho ─────────────────────────────────────────────────────────
function create({ zr, store, log = console, ratePerMin = RATE_PER_MIN, concurrency = CONCURRENCY }) {
  const running = new Map();
  const gap = Math.ceil(60000 / Math.max(1, ratePerMin));
  const update = (key, def, fn) => store.transaction(async t => { const d = await t.get(key, def); const r = await fn(d); t.set(key, d); return r; });
  const reader = () => { if (!zr) throw U.httpError(503, 'The Zoho Books reader is not available on this server'); return typeof zr === 'function' ? zr() : zr; };
  const isLimit = e => !!(e && (e.stopped || e.limit || e.name === 'ZohoLimit'));

  async function status(sp, entityId) {
    const st = await store.read(K.sync(sp, entityId), {});
    const r = st.run;
    return {
      running: running.has(entityId) || !!(r && r.lock_until && Date.parse(r.lock_until) > U.clock.now()),
      run: r ? { phase: r.phase, from: r.from, to: r.to, mode: r.mode, by: r.by, started_at: r.started_at, months_left: r.months_todo.length, months_done: r.months_done.length, details_left: r.queue ? r.queue.length : null, links_left: r.links ? r.links.length : null, calls: r.calls } : null,
      last_ok_at: st.last_ok_at || null, last_period: st.last_period || null, last_error: st.last_error || null, blocked_until: st.blocked_until && Date.parse(st.blocked_until) > U.clock.now() ? st.blocked_until : null,
      warnings: st.warnings || [], history: (st.history || []).slice(0, 10),
    };
  }

  /** One step of a fetch (see the header). months given = start one; mode 'changes' (new / changed only) or 'full' (every document again) */
  async function step({ sp, entity, months, from, to, mode = 'changes', by = 'unknown', maxMs = 120000 }) {
    const t0 = Date.now();
    if (running.has(entity.id)) return { busy: true, message: 'A fetch for this company is already running' };
    const st = await store.read(K.sync(sp, entity.id), {});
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
        st.run = { id: U.uid('g'), by, mode: mode === 'full' ? 'full' : 'changes', from: from || `${months[0]}-01`, to: to || '', months: months.slice(), months_todo: months.slice(), months_done: [],
          phase: 'setup', queue: null, links: null, calls: 0, errors: [], warnings: [], started_at: U.nowIso() };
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
        await ZP.turn(entity.zoho_org_id, gap);
        st.calls_day.n++; calls.n++; run.calls++;
      };
      const get = (path, params) => zrr.get(entity.zoho_org_id, path, params, { before: pace });
      const timeLeft = () => maxMs - (Date.now() - t0);
      const full = run.mode === 'full';
      const errText = e => (zrr.errText ? zrr.errText(e) : e.message);

      // 1. organisation + branches
      if (run.phase === 'setup') {
        const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
        if (full || !z.branches_at || U.clock.now() - Date.parse(z.branches_at) > SETUP_TTL_MS || !z.org) {
          const o = (await get(`/organizations/${entity.zoho_org_id}`, {})).organization || {};
          let branches = [], berr = null;
          try {
            const d = await get('/branches', {});
            branches = ((d && d.branches) || []).map(b => ({ id: str(b.branch_id, 40), name: str(b.branch_name, 120), gstin: str(b.tax_reg_no, 20).toUpperCase().trim(), primary: !!b.is_primary_branch, active: b.is_branch_active !== false }));
          } catch (e) { if (isLimit(e)) throw e; berr = errText(e); }
          await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), d => { d.org = { name: str(o.name, 200), currency: str(o.currency_code, 8) || 'INR' }; d.branches = branches; d.branches_at = U.nowIso(); d.branches_error = berr; });
        }
        run.phase = 'lists';
        await save();
      }

      // 2. the month lists
      while (run.phase === 'lists' && run.months_todo.length) {
        if (timeLeft() < 25000) { await save(); return result(true); }
        const ym = run.months_todo[0];
        const got = {};
        for (const kind of KINDS) got[kind] = await TW.listMonthWith(get, LISTS[kind], ym);
        const cfsSeen = {};
        await update(K.month(sp, entity.id, ym), EMPTY_MONTH(), d => {
          for (const kind of KINDS) {
            const f = FIELD[kind], old = d[f] || {}, next = {};
            const { rows, complete, count } = got[kind];
            for (const r of rows) {
              const s = stubOf(kind, r), have = old[s.id];
              for (const [api, label] of Object.entries(s.cf_labels || {})) (cfsSeen[kind] || (cfsSeen[kind] = {}))[api] = label;
              delete s.cf_labels;
              if (s.excl) { next[s.id] = s; continue; }                       // left out: never read in detail
              // unchanged and already read: kept (the e-invoice status from the list, in case it changed without a new modified time)
              next[s.id] = have && have.detail && !have.excl && !full && have.lmt === s.lmt ? { ...have, einv: s.einv || have.einv } : s;
            }
            if (!complete) for (const [id, x] of Object.entries(old)) if (!next[id]) next[id] = x;      // an incomplete list proves nothing about what is gone
            d[f] = next;
            d.counts[kind] = { listed: rows.length, zoho_count: count };
            if (!complete) run.warnings.push(`${LABEL[kind]}s of ${ym}: Zoho counts ${count} but its list returned only ${rows.length} different ones in three readings — fetch again later`);
          }
          d.listed_at = U.nowIso();
          d.complete = KINDS.every(k => got[k].complete);
        });
        if (Object.keys(cfsSeen).length) await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), z => { z.cfs = z.cfs || { invoice: {}, creditnote: {} }; for (const [kind, m] of Object.entries(cfsSeen)) z.cfs[kind] = { ...(z.cfs[kind] || {}), ...m }; });
        run.months_todo.shift(); run.months_done.push(ym);
        await save();
      }

      // 3. details of new / changed documents
      if (run.phase === 'lists') {
        const queue = [];
        for (const ym of run.months_done) {
          const d = await store.read(K.month(sp, entity.id, ym), EMPTY_MONTH());
          for (const kind of KINDS) for (const x of Object.values(d[FIELD[kind]] || {})) if (!x.detail && !x.excl) queue.push([kind, ym, x.id]);
        }
        run.queue = queue; run.phase = 'details';
        await save();
      }
      if (run.phase === 'details') {
        let pending = [];
        const flush = async () => {
          if (!pending.length) return;
          const cfsSeen = {};
          for (const [ym, list] of U.groupBy(pending, p => p.ym)) {
            await update(K.month(sp, entity.id, ym), EMPTY_MONTH(), d => {
              for (const p of list) {
                const f = FIELD[p.kind];
                if (p.gone) { delete d[f][p.id]; continue; }
                if (!p.doc) continue;
                if (p.doc.date && p.doc.date.slice(0, 7) !== ym) { delete d[f][p.id]; run.warnings.push(`${LABEL[p.kind]} ${p.doc.no} is now dated ${p.doc.date} — fetch ${p.doc.date.slice(0, 7)} to include it there`); continue; }
                for (const [api, label] of Object.entries(p.doc.cf_labels || {})) (cfsSeen[p.kind] || (cfsSeen[p.kind] = {}))[api] = label;
                delete p.doc.cf_labels;
                if (p.doc.excl) { const s = { ...p.doc, detail: false }; delete s.lines; delete s.taxes; d[f][p.id] = s; continue; }
                d[f][p.id] = p.doc;
              }
            });
          }
          if (Object.keys(cfsSeen).length) await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), z => { z.cfs = z.cfs || { invoice: {}, creditnote: {} }; for (const [kind, m] of Object.entries(cfsSeen)) z.cfs[kind] = { ...(z.cfs[kind] || {}), ...m }; });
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
              return { kind, ym, id, doc: raw ? trimDoc(kind, raw) : null };
            } catch (e) {
              if (isLimit(e)) throw e;
              if (zrr.isGone && zrr.isGone(e)) return { kind, ym, id, gone: true };
              run.errors.push(`${LABEL[kind]} ${id}: ${errText(e)}`.slice(0, 300));
              return { kind, ym, id, doc: null };
            }
          }));
          run.queue.splice(0, batch.length);
          pending.push(...got);
          if (pending.length >= FLUSH_EVERY) await flush();
        }
        await flush();
        run.phase = 'links';
        await save();
      }

      // 4. the dates of the invoices the credit notes name
      if (run.phase === 'links') {
        if (!run.links) {
          const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
          const known = new Map();
          for (const ym of run.months_done) { const d = await store.read(K.month(sp, entity.id, ym), EMPTY_MONTH()); for (const x of Object.values(d.invoices || {})) known.set(x.id, { no: x.no, date: x.date }); }
          const add = {}, want = new Set();
          for (const ym of run.months_done) {
            const d = await store.read(K.month(sp, entity.id, ym), EMPTY_MONTH());
            for (const c of Object.values(d.creditnotes || {})) for (const a of c.assoc || []) {
              if (!a.id || (z.assoc[a.id] && (z.assoc[a.id].date || z.assoc[a.id].gone) && !full)) continue;
              if (known.has(a.id)) add[a.id] = known.get(a.id); else want.add(a.id);
            }
          }
          if (Object.keys(add).length) await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), z2 => { z2.assoc = { ...(z2.assoc || {}), ...add }; });
          run.links = [...want];
          await save();
        }
        while (run.links.length) {
          if (timeLeft() < 10000) { await save(); return result(true); }
          const ids = run.links.slice(0, Math.max(1, concurrency));
          const got = await Promise.all(ids.map(async id => {
            try { const inv = (await get(`/invoices/${id}`, {})).invoice || {}; return [id, { no: str(inv.invoice_number, 80), date: str(inv.date, 10) }]; }
            catch (e) { if (isLimit(e)) throw e; if (zrr.isGone && zrr.isGone(e)) return [id, { no: '', date: '', gone: true }]; run.errors.push(`Invoice ${id} (named on a credit note): ${errText(e)}`.slice(0, 300)); return null; }
          }));
          run.links.splice(0, ids.length);
          const add = Object.fromEntries(got.filter(Boolean));
          if (Object.keys(add).length) await update(K.zoho(sp, entity.id), EMPTY_ZOHO(), z => { z.assoc = { ...(z.assoc || {}), ...add }; });
          await save();
        }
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
      if (!e.stopped && !e.limit && !e.status) log.error(`[compliance2 gstr1] fetch for ${entity.id}: ${msg}`);
      return { more: false, error: msg, calls: calls.n, stopped: !!e.stopped, limit: !!e.limit };
    } finally {
      running.delete(entity.id);
      if (st.run && st.run.lock_until) { st.run.lock_until = null; await save().catch(() => {}); }
    }

    function result(more) {
      const r = st.run;
      return { more, calls: calls.n, phase: r ? r.phase : 'done', months_left: r ? r.months_todo.length : 0, months_done: r ? r.months_done.length : 0, details_left: r && r.queue ? r.queue.length : null,
        links_left: r && r.links ? r.links.length : null, last_ok_at: st.last_ok_at || null, error: st.last_error || null, warnings: r ? r.warnings.slice(0, 10) : (st.warnings || []).slice(0, 10) };
    }
  }

  async function cancel(sp, entityId) {
    const c = running.get(entityId);
    if (c) c.cancel = true;
    await update(K.sync(sp, entityId), {}, st => { st.run = null; st.last_error = 'Stopped by a user'; });
    return { stopped: true };
  }

  /** Which company GSTIN a document was recorded under (see the header) */
  function gstinResolver(z, companyGstins) {
    const branches = new Map((z.branches || []).map(b => [b.id, b]));
    const primary = (z.branches || []).find(b => b.primary && b.gstin);
    const only = companyGstins.length === 1 ? companyGstins[0] : '';
    return d => {
      const b = d.branch_id && branches.get(d.branch_id);
      if (b && b.gstin) return { gstin: b.gstin, source: 'branch' };
      if (b) return { gstin: '', source: 'branch_without_gstin' };
      if (!d.branch_id && primary) return { gstin: primary.gstin, source: 'primary_branch' };
      if (!(z.branches || []).length && only) return { gstin: only, source: 'only_registration' };
      return { gstin: '', source: d.branch_id ? 'unknown_branch' : 'no_branch' };
    };
  }

  /** The report for a period (+ which months were fetched, and when) */
  async function report(sp, entity, range, { filter = null, companyGstins = [] } = {}) {
    const monthDocs = [], coverage = [];
    for (const ym of range.months) {
      const doc = await store.read(K.month(sp, entity.id, ym), null);
      coverage.push({ month: ym, fetched_at: doc ? doc.listed_at : null, complete: doc ? doc.complete !== false : null });
      if (doc) monthDocs.push({ ym, doc });
    }
    const z = await store.read(K.zoho(sp, entity.id), EMPTY_ZOHO());
    const fields = await fieldsOf(store, sp, entity.id);
    const rep = buildReport({ monthDocs, from: range.from, to: range.to, gstinOf: gstinResolver(z, companyGstins), filter, fields, assoc: z.assoc || {}, companyGstins, cfs: z.cfs || {} });
    return { ...rep, coverage, missing: coverage.filter(c => !c.fetched_at).map(c => c.month), currency: (z.org && z.org.currency) || 'INR', branches_known: !!z.branches_at, branches_error: z.branches_error || null };
  }

  return { step, status, cancel, report, gstinResolver };
}

// ── Field mapping (which custom field is the category) ────────────────────────
async function fieldsOf(store, sp, entityId) {
  const d = await store.read(K.fields(sp), { entities: {} });
  return { ...DEFAULT_FIELDS, ...((d.entities || {})[entityId] || {}) };
}
function cleanFields(input, cfs) {
  const out = {};
  for (const [key, kind] of [['invoice_category', 'invoice'], ['creditnote_category', 'creditnote']]) {
    const v = str(input && input[key], 60).trim();
    if (!v) { out[key] = ''; continue; }
    if (!/^cf_[A-Za-z0-9_]+$/.test(v)) throw U.httpError(400, `"${v}" is not a Zoho custom field name (cf_…)`);
    if (!(cfs && cfs[kind] && cfs[kind][v])) throw U.httpError(400, `The ${kind === 'invoice' ? 'invoices' : 'credit notes'} read so far have no custom field ${v} — fetch a period first, then choose from the list`);
    out[key] = v;
  }
  return out;
}

module.exports = { create, buildReport, acceptance, trimDoc, stubOf, exclusionOf, taxHead, supplyType, basicOf, assocOf, cfOf, periodRange, monthsBetween, fieldsOf, cleanFields,
  K, KINDS, LISTS, DEFAULT_FIELDS, EXCLUDED_LABEL, RATE_PER_MIN, DAILY_BUDGET, B2CL_LIMIT };
