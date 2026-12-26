/**
 * Revenue Report — the parts of Zoho's documents the report keeps (a few hundred bytes per line instead of Zoho's ~5 KB),
 * and the organisation facts it needs (custom field options, revenue accounts, item master seats / sqft, branches).
 *
 * Seen live on 25 Dec 2026 (DevX, Neddle, Saasjoy):
 *   - invoice custom fields come as custom_fields[] {customfield_id, api_name, label, value}; DevX has Invoice Category, Sector, Model wise
 *     Revenue, Tier wise Revenue, City Wise Revenue, Broker/Non Broker (dropdowns); Neddle and Saasjoy have none of them; no organisation
 *     has a State Wise Revenue field
 *   - "No of Seat" is an item custom field shown on transaction lines (line.item_custom_fields[], api cf_no_of_seat); its customfield_id on an
 *     invoice line differs from the one on a credit note line and on the item master, so the ids are taken from the lines themselves
 *   - "Managed Space Seat (Billed)" and "Managed Space Sqft" are on the item master only (GET /items list rows carry cf_… keys when set)
 *   - "Line Item Month" is a reporting tag on each line: line.tags[] {tag_id, tag_name, tag_option_id, tag_option_name}
 *   - credit note lines carry invoice_id + invoice_item_id: the exact invoice line they reduce
 *   - TDS: Saasjoy books it on the line (tds_tax_amount); DevX records it with the payment (invoice tax_amount_withheld)
 *   - foreign-currency documents (Saasjoy's exports, e.g. a 1,650 line in a foreign currency = ₹156,368.46 in its ledger): every amount on the
 *     document is in its own currency; the report shows rupees = amount × the document's exchange_rate (Zoho's bcy_* totals where it gives them)
 *
 * COMPACT_V: raise it when what is kept changes — the sync then reads every document again (v2, 25 Dec 2026: rupees for foreign currency).
 */

const COMPACT_V = 2;
// CN_COMPACT_V: the same for credit notes only (v2, 26 Dec 2026: lines before the note's entity-level discount) — only they are read again
const CN_COMPACT_V = 2;

'use strict';

const C = require('./config');

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const str = v => (v === null || v === undefined ? '' : String(v));
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

const seatOf = line => {
  const f = (line.item_custom_fields || []).find(c => C.LINE_SEAT_LABELS.includes(C.norm(c.label)) || c.api_name === 'cf_no_of_seat');
  return f ? { value: numOrNull(f.value), id: str(f.customfield_id || f.field_id), api: str(f.api_name) } : null;
};
const tagsOf = line => (line.tags || []).map(t => ({ tag_id: str(t.tag_id), tag: str(t.tag_name), option_id: str(t.tag_option_id), option: str(t.tag_option_name) }));
const cfOf = doc => {
  const out = {};
  for (const c of doc.custom_fields || []) if (c.api_name) out[c.api_name] = { id: str(c.customfield_id || c.field_id), label: str(c.label), value: str(c.value) };
  return out;
};

/** A line's item-level discount in the document's currency: rate × quantity − line total */
const lineDiscount = l => {
  const gross = num(l.rate) * num(l.quantity);
  const d = r2(gross - num(l.item_total));
  return (l.discount && Number(String(l.discount).replace('%', '')) !== 0) && d > 0 ? d : 0;
};
const rateOf = d => num(d.exchange_rate) || 1;
const inr = (v, rate) => r2(num(v) * rate);
const bcy = (d, k, rate) => (d[`bcy_${k}`] !== undefined && d[`bcy_${k}`] !== '' && d[`bcy_${k}`] !== null ? num(d[`bcy_${k}`]) : inr(d[k], rate));

function compactInvoice(d) {
  const rate = rateOf(d);
  return {
    id: str(d.invoice_id), number: str(d.invoice_number), date: str(d.date), status: str(d.status), customer_id: str(d.customer_id), customer: str(d.customer_name),
    branch_id: str(d.branch_id || d.location_id), branch: str(d.branch_name || d.location_name), pos: str(d.place_of_supply),
    currency: str(d.currency_code || 'INR'), rate, fcy_total: num(d.total),
    sub_total: bcy(d, 'sub_total', rate), tax_total: bcy(d, 'tax_total', rate), total: bcy(d, 'total', rate), balance: inr(d.balance, rate),
    discount_type: str(d.discount_type), discount_total: d.bcy_discount_total !== undefined ? num(d.bcy_discount_total) : inr(d.discount_total || d.discount_amount, rate),
    tds_withheld: inr(d.tax_amount_withheld, rate),
    einvoice: str(d.einvoice_details && d.einvoice_details.status), lmt: str(d.last_modified_time), read_at: new Date().toISOString(),
    cf: cfOf(d),
    lines: (d.line_items || []).map(l => {
      const s = seatOf(l);
      return { id: str(l.line_item_id), item_id: str(l.item_id), name: str(l.name), account_id: str(l.account_id), account: str(l.account_name), qty: num(l.quantity),
        item_total: inr(l.item_total, rate), fcy_item_total: num(l.item_total), discount: inr(lineDiscount(l), rate), tds: inr(l.tds_tax_amount, rate),
        seats: s ? s.value : null, seat_cf: s ? s.id : '', tags: tagsOf(l) };
    }),
  };
}

function compactCreditNote(d) {
  const credited = (d.invoices || d.invoices_credited || []).map(x => str(x.invoice_id)).filter(Boolean);
  const rate = rateOf(d);
  // Zoho gives a credit note line's item_total AFTER the note's entity-level discount (an invoice line comes before it). Zoho's ledger
  // and the printed note have the line before the discount, the discount going to the Discount account: keep the line before it and
  // its share of the discount aside (Zoho's own split: rate × quantity − item_total).
  const entity = str(d.discount_type) === 'entity_level' && num(d.discount_amount || d.discount) > 0;
  const shareOf = l => { if (!entity || lineDiscount(l)) return 0; const s = r2(num(l.rate) * num(l.quantity) - num(l.item_total)); return s > 0 ? s : 0; };
  return {
    id: str(d.creditnote_id), number: str(d.creditnote_number), date: str(d.date), status: str(d.status), customer_id: str(d.customer_id), customer: str(d.customer_name),
    branch: str(d.branch_name || d.location_name), invoice_id: str(d.invoice_id), invoice_number: str(d.invoice_number), invoices: credited,
    currency: str(d.currency_code || 'INR'), rate, sub_total: bcy(d, 'sub_total', rate), total: bcy(d, 'total', rate),
    discount_type: str(d.discount_type), discount_total: inr(d.discount_amount || d.discount, rate),
    lmt: str(d.last_modified_time), read_at: new Date().toISOString(), cf: cfOf(d),
    lines: (d.line_items || []).map(l => {
      const s = seatOf(l);
      const share = shareOf(l), before = r2(num(l.item_total) + share);
      return { id: str(l.line_item_id), item_id: str(l.item_id), name: str(l.name), account_id: str(l.account_id), account: str(l.account_name),
        invoice_id: str(l.invoice_id), invoice_item_id: str(l.invoice_item_id), qty: num(l.quantity), item_total: inr(before, rate), fcy_item_total: before,
        discount: inr(share || lineDiscount(l), rate),
        seats: s ? s.value : null, seat_cf: s ? s.id : '', tags: tagsOf(l) };
    }),
  };
}

function compactJournal(d) {
  const rate = rateOf(d);
  return {
    id: str(d.journal_id), number: str(d.entry_number), date: str(d.journal_date || d.date), status: str(d.status), branch: str(d.branch_name || d.location_name),
    reference: str(d.reference_number), notes: str(d.notes), read_at: new Date().toISOString(),
    lines: (d.line_items || []).map(l => ({ id: str(l.line_id || l.line_item_id), account_id: str(l.account_id), account: str(l.account_name), customer_id: str(l.customer_id),
      customer: str(l.customer_name), dc: str(l.debit_or_credit),
      amount: l.bcy_amount !== undefined && l.bcy_amount !== '' && l.bcy_amount !== null ? num(l.bcy_amount) : inr(l.amount, rate), description: str(l.description), tags: tagsOf(l) })),
  };
}

/** The list row as kept in the index: enough to show the document before its detail is read, and to see that it changed */
const invRow = r => ({ id: str(r.invoice_id), number: str(r.invoice_number), date: str(r.date), status: str(r.status), customer: str(r.customer_name),
  branch: str(r.branch_name), total: num(r.total), inr_total: inr(r.total, rateOf(r)), balance: num(r.balance), lmt: str(r.last_modified_time) });
const cnRow = r => ({ id: str(r.creditnote_id), number: str(r.creditnote_number), date: str(r.date), status: str(r.status), customer: str(r.customer_name),
  branch: str(r.branch_name), total: num(r.total), balance: num(r.balance), lmt: str(r.last_modified_time) });
const sigOf = r => [r.lmt, r.status, r.total, r.balance].join('|');

/** Organisation facts from Zoho's field settings (GET /settings/fields?entity=…) */
function fieldsOf(list) {
  return (list || []).filter(f => f.is_custom_field !== false && f.is_active !== false).map(f => ({
    id: str(f.field_id || f.customfield_id), api: str(f.api_name || f.field_name), label: str(f.field_name_formatted || f.label), type: str(f.data_type),
    mandatory: !!f.is_mandatory, options: (f.values || []).filter(v => v.is_active !== false).map(v => str(v.name)),
  }));
}
/** Report column → the organisation's invoice custom field (by label), or null when it has none */
function cfColumns(invoiceFields) {
  const out = {};
  for (const [col, labels] of Object.entries(C.CF_LABELS)) {
    const f = (invoiceFields || []).find(x => labels.includes(C.norm(x.label)));
    out[col] = f ? { id: f.id, api: f.api, type: f.type, options: f.options } : null;
  }
  return out;
}
/** Item master → { item_id: { seat_billed, sqft } } (only items that carry either) */
function itemMaster(items, itemFields) {
  const apiFor = k => ((itemFields || []).find(f => C.ITEM_MASTER_LABELS[k].includes(C.norm(f.label))) || {}).api || (k === 'seat_billed' ? 'cf_managed_space_seat_billed' : 'cf_managed_space_sqft');
  const aSeat = apiFor('seat_billed'), aSqft = apiFor('sqft');
  const out = {};
  for (const it of items || []) {
    const cf = cfOf(it);
    const seat = numOrNull(it[aSeat] !== undefined ? it[aSeat] : cf[aSeat] && cf[aSeat].value);
    const sqft = numOrNull(it[aSqft] !== undefined ? it[aSqft] : cf[aSqft] && cf[aSqft].value);
    if (seat !== null || sqft !== null) out[str(it.item_id)] = { seat_billed: seat, sqft };
  }
  return out;
}
/** Revenue accounts of the chart of accounts (Zoho types income / other_income) */
const incomeAccounts = coa => (coa || []).filter(a => ['income', 'other_income'].includes(str(a.account_type))).map(a => ({
  id: str(a.account_id), name: str(a.account_name), type: str(a.account_type), active: a.is_active !== false }));

/**
 * The accounts whose journal lines count: every Zoho "income" and "other income" account (the user, 26 Dec 2026: all income,
 * other income included, for now), less those the user asked to leave out (config.js EXCLUDED_ACCOUNTS). An asset or liability
 * account never counts.
 */
function revenueAccountIds(accounts, excluded) {
  const ex = excluded || new Set();
  return new Set((accounts || []).filter(a => (!a.type || a.type === 'income' || a.type === 'other_income') && !ex.has(a.id)).map(a => a.id));
}

module.exports = { COMPACT_V, CN_COMPACT_V, revenueAccountIds, num, r2, str, compactInvoice, compactCreditNote, compactJournal, invRow, cnRow, sigOf, fieldsOf, cfColumns, itemMaster, incomeAccounts, seatOf, tagsOf };
