/**
 * GST workspace → GSTR-1 (sales invoices and credit notes from Zoho Books; Format A, Format B, Net Sales Summary). Logic first
 * (lib/gstr1.js), then the routes against a stand-in Zoho reader. ALL data is SYNTHETIC — no real Zoho organisation, customer or document.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const G = require('../lib/gstr1');

const { call } = H;
const ok = r => { assert.ok(r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };

const PAN = 'ZZZCG8310K';
const GJ = H.gstin('24', PAN, '1'), MH = H.gstin('27', PAN, '1'), KA = H.gstin('29', PAN, '1');

// ── Synthetic Zoho documents (the shapes Zoho returns, verified live on 11 Dec 2026) ──
const tax = (type, pct, amount) => ({ tax_name: `${type.toUpperCase()}${pct} (${pct}%)`, tax_specific_type: type, tax_percentage: pct, tax_amount: amount });
const line = (name, account, total, taxes, extra = {}) => ({ name, account_name: account, item_total: total, tax_name: taxes.length === 1 ? `IGST${taxes[0].tax_percentage}` : `GST${taxes.reduce((s, t) => s + t.tax_percentage, 0)}`,
  tax_percentage: taxes.reduce((s, t) => s + t.tax_percentage, 0), hsn_or_sac: '998599', line_item_taxes: taxes, ...extra });
const docTaxes = lines => { const m = new Map(); for (const l of lines) for (const t of l.line_item_taxes) { const n = t.tax_name.split(' ')[0]; m.set(n, (m.get(n) || 0) + t.tax_amount); } return [...m].map(([tax_name, tax_amount]) => ({ tax_name, tax_amount })); };
function invoice(id, no, date, branch, lines, extra = {}) {
  const sub = lines.reduce((s, l) => s + l.item_total, 0);
  const t = lines.reduce((s, l) => s + l.line_item_taxes.reduce((x, y) => x + y.tax_amount, 0), 0);
  const disc = extra.discount_total || 0;
  return { invoice_id: id, invoice_number: no, date, status: 'sent', customer_id: `C-${id}`, customer_name: `Synthetic Client ${id}`, gst_no: '24AAACZ0001Q1Z5', gst_treatment: 'business_gst', place_of_supply: 'GJ',
    branch_id: branch, currency_code: 'INR', exchange_rate: 1, sub_total: sub, discount_total: disc, is_discount_before_tax: true, tax_total: t, total: Math.round((sub - disc + t) * 100) / 100,
    taxes: docTaxes(lines), line_items: lines, last_modified_time: 't1', created_time: `c-${id}`, einvoice_details: { status: 'pushed', status_formatted: 'Pushed' },
    custom_fields: [{ api_name: 'cf_invoice_category', label: 'Invoice Category', value: 'Managed Space ' }], ...extra };
}
function creditnote(id, no, date, branch, lines, extra = {}) {
  const inv = invoice(id, no, date, branch, lines, extra);
  const { invoice_id, invoice_number, ...rest } = inv;
  return { ...rest, creditnote_id: id, creditnote_number: no, status: 'closed', ...extra };
}

// ── Pure logic ────────────────────────────────────────────────────────────────
test('reporting period: a month or a date range inside the FY; compulsory and ordered', () => {
  assert.deepEqual(G.periodRange('2026-27', '2026-11-01', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30', months: ['2026-11'] });
  assert.deepEqual(G.periodRange('2026-27', '2026-12-15', '2027-02-10').months, ['2026-12', '2027-01', '2027-02']);
  assert.throws(() => G.periodRange('', '2026-11-01', '2026-11-30'), /financial year/);
  assert.throws(() => G.periodRange('2026-27', '', '2026-11-30'), /reporting period/);
  assert.throws(() => G.periodRange('2026-27', '2026-03-31', '2026-04-30'), /inside FY 2026-27/);
  assert.throws(() => G.periodRange('2026-27', '2026-12-01', '2026-11-01'), /after/);
});

test('documents: left out when void, draft, cancelled or e-invoice cancelled; amounts, taxes, lines and linked invoices', () => {
  assert.equal(G.exclusionOf({ status: 'void' }), 'void');
  assert.equal(G.exclusionOf({ status: 'Draft' }), 'draft');
  assert.equal(G.exclusionOf({ status: 'cancelled' }), 'cancelled');
  assert.equal(G.exclusionOf({ status: 'paid', einvoice_details: { status: 'cancelled' } }), 'irn_cancelled');
  assert.equal(G.exclusionOf({ status: 'overdue', einvoice_details: { status: 'pushed' } }), '');
  assert.equal(G.taxHead('', 'CGST9'), 'cgst'); assert.equal(G.taxHead('', 'IGST18 (18%)'), 'igst'); assert.equal(G.taxHead('utgst', 'x'), 'sgst'); assert.equal(G.taxHead('', 'Compensation Cess'), 'cess');

  // two lines, different rates and income accounts, ₹1,000 discount before tax, the customer's TDS deducted (Zoho's total is after it)
  const raw = invoice('I1', 'IN/1', '2026-04-05', 'BGJ', [
    line('Managed office', 'Revenue from Managed Office', 9000, [tax('cgst', 9, 720), tax('sgst', 9, 720)]),
    line('Parking', 'Revenue from Parking', 1000, [tax('cgst', 2.5, 22.5), tax('sgst', 2.5, 22.5)]),
  ], { discount_total: 1000, tds_amount: 900 });
  raw.total = 9000 + 1485 - 900;                                    // 9,585 = 10,000 − 1,000 + 1,485 tax − 900 TDS
  const d = G.trimDoc('invoice', raw);
  assert.equal(G.basicOf(d), 9000, 'Basic = sub-total less the discount given before tax');
  assert.deepEqual([d.taxes.cgst, d.taxes.sgst, d.taxes.igst], [742.5, 742.5, 0]);
  assert.equal(d.tds, 900);
  assert.equal(d.cf.cf_invoice_category, 'Managed Space', 'category value trimmed');
  assert.deepEqual(d.cf_labels, { cf_invoice_category: 'Invoice Category' });

  // a credit note naming its invoice, applied to it and to a second one, its lines naming the first again: each invoice once
  const cn = G.trimDoc('creditnote', { ...creditnote('N1', 'CN/1', '2026-05-02', 'BGJ', [line('Managed office', 'Revenue', 100, [tax('cgst', 9, 9), tax('sgst', 9, 9)], { invoice_id: 'I1' })]),
    invoice_id: 'I1', invoice_number: 'IN/1', invoices_credited: [{ invoice_id: 'I1', invoice_number: 'IN/1', date: '2026-05-02' }, { invoice_id: 'I0', invoice_number: 'IN/0', date: '2026-05-02' }] });
  assert.deepEqual(cn.assoc, [{ id: 'I1', no: 'IN/1' }, { id: 'I0', no: 'IN/0' }]);

  // supply type from the GST treatment and the tax charged
  const z = { igst: 0, cgst: 0, sgst: 0 };
  assert.equal(G.supplyType('invoice', { treatment: 'business_gst' }, { ...z, cgst: 9, sgst: 9 }, 118), 'B2B');
  assert.equal(G.supplyType('invoice', { treatment: 'consumer' }, { ...z, igst: 18000 }, 118000), 'B2CL');
  assert.equal(G.supplyType('invoice', { treatment: 'consumer' }, { ...z, igst: 18 }, 118), 'B2CS');
  assert.equal(G.supplyType('invoice', { treatment: 'business_none' }, { ...z, cgst: 9000, sgst: 9000 }, 118000), 'B2CS', 'within the state: B2CS whatever the value');
  assert.equal(G.supplyType('invoice', { treatment: 'overseas' }, z, 5000), 'Export without payment (EXPWOP)');
  assert.equal(G.supplyType('invoice', { treatment: 'business_sez' }, z, 5000), 'SEZ without payment (SEZWOP)');
  assert.equal(G.supplyType('creditnote', { treatment: 'business_gst' }, { ...z, igst: 18 }, 118), 'CDNR — B2B');
  assert.equal(G.supplyType('creditnote', { treatment: 'overseas' }, z, 100), 'CDNUR — Export without payment (EXPWOP)');
});

/** Month documents as the engine keeps them */
function months() {
  const t = (kind, raw) => { const d = G.trimDoc(kind, raw); delete d.cf_labels; return d; };
  const apr = { invoices: {}, creditnotes: {}, listed_at: 'x', complete: true };
  const may = { invoices: {}, creditnotes: {}, listed_at: 'x', complete: true };
  const put = (m, kind, d) => { m[kind === 'invoice' ? 'invoices' : 'creditnotes'][d.id] = d; };
  // April: two invoices on the Gujarat GSTIN (one with two lines of different rates), one in Maharashtra, one void, one draft
  put(apr, 'invoice', t('invoice', invoice('I1', 'IN/GJ/1', '2026-04-05', 'BGJ', [line('Office', 'Revenue from Managed Office', 10000, [tax('cgst', 9, 900), tax('sgst', 9, 900)]), line('Parking', 'Revenue from Parking', 1000, [tax('cgst', 2.5, 25), tax('sgst', 2.5, 25)])])));
  put(apr, 'invoice', t('invoice', invoice('I2', 'IN/GJ/2', '2026-04-20', 'BGJ', [line('Office', 'Revenue from Managed Office', 5000, [tax('cgst', 9, 450), tax('sgst', 9, 450)])])));
  put(apr, 'invoice', t('invoice', invoice('I3', 'IN/MH/1', '2026-04-11', 'BMH', [line('Desk', 'Revenue from Co-working', 2000, [tax('igst', 18, 360)])], { place_of_supply: 'KA' })));
  put(apr, 'invoice', G.stubOf('invoice', { invoice_id: 'I4', invoice_number: 'IN/GJ/3', date: '2026-04-21', status: 'void', branch_id: 'BGJ', total: 999 }));
  put(apr, 'invoice', G.stubOf('invoice', { invoice_id: 'I5', invoice_number: 'IN/GJ/4', date: '2026-04-22', status: 'draft', branch_id: 'BGJ', total: 50 }));
  // May: a credit note against April's I2 (an earlier period), applied to two invoices — counted once; a credit note on the Karnataka
  // GSTIN, which has no invoice; a USD invoice; a document listed but not read yet
  put(may, 'creditnote', t('creditnote', { ...creditnote('N1', 'CN/GJ/1', '2026-05-03', 'BGJ', [line('Office', 'Revenue from Managed Office', 1000, [tax('cgst', 9, 90), tax('sgst', 9, 90)])]),
    invoice_id: 'I2', invoice_number: 'IN/GJ/2', invoices_credited: [{ invoice_id: 'I2', invoice_number: 'IN/GJ/2' }, { invoice_id: 'I1', invoice_number: 'IN/GJ/1' }] }));
  put(may, 'creditnote', t('creditnote', creditnote('N2', 'CN/KA/1', '2026-05-09', 'BKA', [line('Desk', 'Revenue from Co-working', 3000, [tax('cgst', 9, 270), tax('sgst', 9, 270)])])));
  put(may, 'invoice', t('invoice', invoice('I6', 'EXP/1', '2026-05-15', 'BGJ', [line('Consulting', 'Revenue from Services', 100, [tax('igst', 0, 0)])], { currency_code: 'USD', exchange_rate: 83.5, gst_treatment: 'overseas', custom_fields: [] })));
  put(may, 'invoice', G.stubOf('invoice', { invoice_id: 'I7', invoice_number: 'IN/GJ/9', date: '2026-05-20', status: 'sent', branch_id: 'BGJ', total: 1 }));
  return [{ ym: '2026-04', doc: apr }, { ym: '2026-05', doc: may }];
}
const branches = { branches: [{ id: 'BGJ', gstin: GJ, primary: true }, { id: 'BMH', gstin: MH }, { id: 'BKA', gstin: KA }], branches_at: 'x' };

test('report: Format A, Format B and Net by GSTIN; credit notes subtracted once, counted once; left out and unread documents counted apart', () => {
  const gstinOf = G.create({ store: null }).gstinResolver(branches, [GJ, MH]);
  const r = G.buildReport({ monthDocs: months(), from: '2026-04-01', to: '2026-05-31', gstinOf, companyGstins: [GJ, MH], assoc: {} });
  const row = (list, g) => list.find(s => s.gstin === g);
  // Format A: GJ = I1 (11,000) + I2 (5,000) + I6 (100 USD × 83.5 = 8,350); MH = I3
  assert.deepEqual(row(r.invoices.summary, GJ), { gstin: GJ, basic: 24350, igst: 0, cgst: 1375, sgst: 1375, count: 3 });
  assert.deepEqual(row(r.invoices.summary, MH), { gstin: MH, basic: 2000, igst: 360, cgst: 0, sgst: 0, count: 1 });
  // Format B: positive amounts, as Zoho stores them
  assert.deepEqual(row(r.credit_notes.summary, GJ), { gstin: GJ, basic: 1000, igst: 0, cgst: 90, sgst: 90, count: 1 }, 'a credit note applied to two invoices counts once');
  assert.deepEqual(row(r.credit_notes.summary, KA), { gstin: KA, basic: 3000, igst: 0, cgst: 270, sgst: 270, count: 1 });
  // Net: A − B, count A + B; a GSTIN with only a credit note: negative amounts, Net Count 1
  assert.deepEqual(row(r.net.summary, GJ), { gstin: GJ, basic: 23350, igst: 0, cgst: 1285, sgst: 1285, count: 4, invoices: 3, credit_notes: 1 });
  assert.deepEqual(row(r.net.summary, KA), { gstin: KA, basic: -3000, igst: 0, cgst: -270, sgst: -270, count: 1, invoices: 0, credit_notes: 1 });
  assert.deepEqual(row(r.net.summary, MH), { gstin: MH, basic: 2000, igst: 360, cgst: 0, sgst: 0, count: 1, invoices: 1, credit_notes: 0 });
  assert.deepEqual(r.net.total, { basic: 22350, igst: 360, cgst: 1015, sgst: 1015, count: 6 });
  assert.equal(r.check.ok, true); assert.equal(r.check.items.length, 3);
  // left out / not read yet: never in the figures, always counted
  assert.deepEqual(r.excluded.invoice, { void: 1, draft: 1 });
  assert.deepEqual(r.excluded.pending, { invoice: 1, creditnote: 0 });
  assert.deepEqual(r.excluded.pending_months, { '2026-05': { invoice: 1, creditnote: 0 } });
  assert.deepEqual(r.gstins.not_recorded, [KA], 'a GSTIN in Zoho but not in Companies & GSTINs is named');
  // detail rows: lines shown only where rates / heads differ; base currency with the original kept; linked invoices with their dates
  const i1 = r.invoices.docs.find(d => d.id === 'I1');
  assert.equal(i1.item_tax, 'Several: GST18, GST5'); assert.equal(i1.head, 'Several: Revenue from Managed Office, Revenue from Parking');
  assert.equal(i1.lines.length, 2); assert.equal(i1.category, 'Managed Space'); assert.equal(i1.einv, 'Pushed'); assert.equal(i1.supply, 'B2B'); assert.equal(i1.pos_name, 'Gujarat');
  assert.equal(r.invoices.docs.find(d => d.id === 'I2').lines, null, 'a one-rate, one-head document has no line breakdown');
  const usd = r.invoices.docs.find(d => d.id === 'I6');
  assert.deepEqual([usd.cur, usd.rate, usd.amount_doc, usd.amount, usd.basic, usd.supply, usd.category], ['USD', 83.5, 100, 8350, 8350, 'Export without payment (EXPWOP)', '']);
  const n1 = r.credit_notes.docs.find(d => d.id === 'N1');
  assert.deepEqual(n1.assoc, [{ no: 'IN/GJ/2', date: '2026-04-20' }, { no: 'IN/GJ/1', date: '2026-04-05' }], 'the earlier-period invoices with their own dates');
  assert.equal(n1.supply, 'CDNR — B2B');
  assert.equal(r.fields.find(f => f.column === 'Invoice Category').missing, 1, 'the USD invoice has no category — flagged');

  // the Registration filter: only that GSTIN, everywhere (left-out counts too)
  const only = G.buildReport({ monthDocs: months(), from: '2026-04-01', to: '2026-05-31', gstinOf, filter: new Set([MH]), companyGstins: [GJ, MH] });
  assert.deepEqual(only.invoices.summary.map(s => s.gstin), [MH]); assert.deepEqual(only.credit_notes.summary, []); assert.deepEqual(only.net.summary.map(s => s.count), [1]);
  assert.deepEqual(only.excluded.invoice, {}, 'the void and draft invoices are on another GSTIN');
  // a date range inside a month: only the documents dated inside it
  const part = G.buildReport({ monthDocs: months(), from: '2026-04-01', to: '2026-04-15', gstinOf, companyGstins: [GJ, MH] });
  assert.deepEqual(part.invoices.summary.map(s => [s.gstin, s.count]), [[GJ, 1], [MH, 1]]);
  assert.deepEqual(part.excluded.invoice, {}, 'the void / draft invoices are dated after the 15th');
});

test('report: a document kept in two months (re-dated between fetches) counts once; the acceptance check catches a wrong summary', () => {
  const m = months();
  const moved = { ...m[0].doc.invoices.I2, date: '2026-05-02' };
  m[1].doc.invoices.I2 = moved;                                       // May now has it; April's copy (older fetch) still there
  m[0].doc.invoices.I2 = { ...m[0].doc.invoices.I2, date: '2026-04-20' };
  const gstinOf = G.create({ store: null }).gstinResolver(branches, [GJ, MH]);
  const r = G.buildReport({ monthDocs: m, from: '2026-04-01', to: '2026-05-31', gstinOf });
  assert.equal(r.invoices.docs.filter(d => d.id === 'I2').length, 1);
  assert.equal(r.invoices.docs.find(d => d.id === 'I2').date, '2026-05-02', 'the copy in the month it is now dated in wins');
  assert.ok(r.excluded.duplicates.length >= 1);
  // tampered summary
  const A = r.invoices.summary.map(s => (s.gstin === GJ ? { ...s, cgst: s.cgst + 1 } : s));
  const bad = G.acceptance(A, r.credit_notes.summary, r.net.summary, { invoice: r.invoices.docs, creditnote: r.credit_notes.docs });
  assert.equal(bad.ok, false);
  assert.match(bad.items.find(i => i.gstin === GJ).problems.join(' '), /Format A cgst/);
  const net = r.net.summary.map(s => (s.gstin === KA ? { ...s, count: 2 } : s));
  assert.match(G.acceptance(r.invoices.summary, r.credit_notes.summary, net, { invoice: r.invoices.docs, creditnote: r.credit_notes.docs }).items.find(i => i.gstin === KA).problems.join(' '), /Net Count 2/);
});

test('lines without any GST (seen live: electricity charges) stay in the Basic Amount, are named, and are not a taxable-amount mismatch', () => {
  const raw = invoice('E1', 'IN/GJ/E1', '2026-04-08', 'BGJ', [{ name: 'Electricity Charges', account_name: 'Revenue from Electricity', item_total: 5240.56, tax_name: '', tax_percentage: 0, line_item_taxes: [] },
    { name: 'Electricity Charges', account_name: 'Revenue from Electricity', item_total: 5540.54, tax_name: '', tax_percentage: 0, line_item_taxes: [] }], { total_taxable_amount: 0, adjustment: 0.9 });
  raw.total = 10782; raw.taxes = [];
  const d = G.trimDoc('invoice', raw); delete d.cf_labels;
  const gstinOf = G.create({ store: null }).gstinResolver(branches, [GJ]);
  const r = G.buildReport({ monthDocs: [{ ym: '2026-04', doc: { invoices: { E1: d }, creditnotes: {} } }], from: '2026-04-01', to: '2026-04-30', gstinOf });
  assert.equal(r.invoices.docs[0].basic, 10781.1);
  assert.equal(r.invoices.docs[0].item_tax, 'No GST charged');
  assert.equal(r.invoices.docs[0].amount, 10782, 'with the round-off');
  assert.deepEqual(r.flags.no_gst, { docs: ['Invoice IN/GJ/E1'], count: 1, amount: 10781.1 });
  assert.equal(r.flags.taxable_vs_zoho_count, 0, 'Zoho\'s taxable amount 0 = basic less the lines without GST');
  assert.equal(r.flags.total_mismatch_count, 0);
});

test('company GSTIN of a document: its branch; no branch → the primary branch; no branches at all → the only GST registration', () => {
  const R = G.create({ store: null });
  assert.deepEqual(R.gstinResolver(branches, [])({ branch_id: 'BMH' }), { gstin: MH, source: 'branch' });
  assert.deepEqual(R.gstinResolver(branches, [])({ branch_id: '' }), { gstin: GJ, source: 'primary_branch' });
  assert.deepEqual(R.gstinResolver({ branches: [{ id: 'X', gstin: '' }] }, [])({ branch_id: 'X' }), { gstin: '', source: 'branch_without_gstin' });
  assert.deepEqual(R.gstinResolver({ branches: [] }, [GJ])({ branch_id: '' }), { gstin: GJ, source: 'only_registration' });
  assert.deepEqual(R.gstinResolver({ branches: [] }, [GJ, MH])({ branch_id: '' }), { gstin: '', source: 'no_branch' }, 'two registrations and no branches: not guessed');
});

// ── Routes against a stand-in Zoho ────────────────────────────────────────────
function fakeZoho() {
  const calls = [];
  const state = {
    branches: [{ branch_id: 'BGJ', branch_name: 'Ahmedabad', tax_reg_no: GJ, is_primary_branch: true }, { branch_id: 'BMH', branch_name: 'Pune', tax_reg_no: MH }, { branch_id: 'BKA', branch_name: 'Bengaluru', tax_reg_no: KA }],
    invoices: [
      invoice('I1', 'IN/GJ/1', '2026-04-05', 'BGJ', [line('Office', 'Revenue from Managed Office', 10000, [tax('cgst', 9, 900), tax('sgst', 9, 900)])]),
      invoice('I2', 'IN/GJ/2', '2026-04-20', 'BGJ', [line('Office', 'Revenue from Managed Office', 5000, [tax('cgst', 9, 450), tax('sgst', 9, 450)])]),
      invoice('I3', 'IN/MH/1', '2026-04-11', 'BMH', [line('Desk', 'Revenue from Co-working', 2000, [tax('igst', 18, 360)])]),
      { ...invoice('I4', 'IN/GJ/3', '2026-04-21', 'BGJ', [line('Office', 'Revenue', 10, [tax('cgst', 9, 0.9), tax('sgst', 9, 0.9)])]), status: 'void', einvoice_details: { status: 'cancelled', status_formatted: 'Cancelled' } },
      invoice('I0', 'IN/GJ/0', '2026-03-28', 'BGJ', [line('Office', 'Revenue', 700, [tax('cgst', 9, 63), tax('sgst', 9, 63)])]),     // last FY — named by a credit note
    ],
    creditnotes: [{ ...creditnote('N1', 'CN/GJ/1', '2026-04-25', 'BGJ', [line('Office', 'Revenue from Managed Office', 700, [tax('cgst', 9, 63), tax('sgst', 9, 63)])]), invoice_id: 'I0', invoice_number: 'IN/GJ/0',
      invoices_credited: [{ invoice_id: 'I0', invoice_number: 'IN/GJ/0' }] }],
  };
  const list = (rows, key, p) => {
    const inRange = rows.filter(r => r.date >= p.date_start && r.date <= p.date_end);
    if (p.response_option === 2) return { page_context: { total: inRange.length } };
    return { [key]: inRange.map(({ line_items, taxes, ...row }) => row), page_context: { has_more_page: false } };     // lists carry no tax split
  };
  const zr = {
    errText: e => e.message, isGone: e => !!(e && e.response && e.response.status === 404),
    async get(org, path, params = {}, opts = {}) {
      if (opts.before) await opts.before();
      calls.push({ org, path, params });
      if (path === `/organizations/${org}`) return { organization: { name: 'Synthetic Sales Pvt Ltd', currency_code: 'INR' } };
      if (path === '/branches') return { branches: state.branches };
      if (path === '/invoices') return list(state.invoices, 'invoices', params);
      if (path === '/creditnotes') return list(state.creditnotes, 'creditnotes', params);
      const m = /^\/(invoices|creditnotes)\/(.+)$/.exec(path);
      if (m) {
        const d = state[m[1]].find(x => (m[1] === 'invoices' ? x.invoice_id : x.creditnote_id) === m[2]);
        if (!d) throw Object.assign(new Error('Not found'), { response: { status: 404, data: { code: 1002 } } });
        return { [m[1] === 'invoices' ? 'invoice' : 'creditnote']: d };
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  return { zr, calls, state };
}
async function fetchAll(user, body) {
  let r = ok(await call(user, 'POST', '/gstr1/sync', body));
  for (let i = 0; r.more && i < 50; i++) r = ok(await call(user, 'POST', '/gstr1/sync', { entity_id: body.entity_id }));
  return r;
}

test.before(() => H.start());
test.after(() => H.stop());

test('routes: fetch a period from Zoho, the three summaries, the documents behind a GST No., registration filter, rights, demo, field mapping, re-fetch of changes only', async () => {
  const Z = fakeZoho();
  require('..').init({ zr: Z.zr, gstr1: { ratePerMin: 600000, concurrency: 3 } });
  const ent = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Sales Pvt Ltd', short_code: 'SYNG', type: 'PRIVATE', pan: PAN, cin: 'U74999GJ2019PTC831001', zoho_org_id: '90000000031' })).record;
  const reg = async x => ok(await call('1', 'POST', '/org/registration', { entity_id: ent.id, ...x })).record;
  const rGJ = await reg({ type: 'GST_REGULAR', number: GJ, state: 'GJ', filing_frequency: 'monthly', regime: 'regular' });
  const rMH = await reg({ type: 'GST_REGULAR', number: MH, state: 'MH', filing_frequency: 'monthly', regime: 'regular' });
  const rTan = await reg({ type: 'TAN', number: 'AHMZ12345E' });
  const q = `entity_id=${ent.id}&fy=2026-27&from=2026-04-01&to=2026-04-30`;
  const body = { entity_id: ent.id, fy: '2026-27', from: '2026-04-01', to: '2026-04-30' };

  // nothing fetched yet: the month is "missing"
  assert.deepEqual(ok(await call('c', 'GET', `/gstr1/report?${q}`)).missing, ['2026-04']);
  // rights: a reviewer and an auditor see but cannot fetch
  assert.equal((await call('c', 'POST', '/gstr1/sync', body)).status, 403);
  assert.equal((await call('aud', 'POST', '/gstr1/sync', body)).status, 403);
  assert.match((await call('m', 'POST', '/gstr1/sync', { ...body, from: '2026-03-01' })).body.error, /inside FY 2026-27/);
  const done = await fetchAll('m', body);
  assert.equal(done.more, false); assert.equal(done.error, null);
  assert.ok(Z.calls.every(c => c.org === '90000000031'), 'every call is for the company\'s own organisation');
  const details = Z.calls.filter(c => /^\/(invoices|creditnotes)\/./.test(c.path)).map(c => c.path).sort();
  assert.deepEqual(details, ['/creditnotes/N1', '/invoices/I0', '/invoices/I1', '/invoices/I2', '/invoices/I3'], 'the void invoice is never read in detail; the last-year invoice a credit note names is looked up');

  const r = ok(await call('c', 'GET', `/gstr1/report?${q}`));
  assert.deepEqual(r.invoices.summary.map(s => [s.gstin, s.basic, s.igst, s.cgst, s.sgst, s.count]), [[GJ, 15000, 0, 1350, 1350, 2], [MH, 2000, 360, 0, 0, 1]]);
  assert.deepEqual(r.credit_notes.summary.map(s => [s.gstin, s.basic, s.cgst, s.sgst, s.count]), [[GJ, 700, 63, 63, 1]]);
  assert.deepEqual(r.net.summary.map(s => [s.gstin, s.basic, s.igst, s.cgst, s.sgst, s.count]), [[GJ, 14300, 0, 1287, 1287, 3], [MH, 2000, 360, 0, 0, 1]]);
  assert.equal(r.check.ok, true);
  assert.deepEqual(r.excluded.invoice, { void: 1 });
  assert.equal(r.invoices.docs, undefined, 'the summary call carries no document rows');
  assert.equal(r.invoices.doc_count, 3);
  assert.deepEqual(r.gstins.without_documents, [], 'both recorded GSTINs have documents');

  // the documents behind a GST No.
  const dv = ok(await call('c', 'GET', `/gstr1/docs?${q}&kind=invoice&gstin=${GJ}`));
  assert.deepEqual(dv.docs.map(d => d.no), ['IN/GJ/1', 'IN/GJ/2']);
  assert.equal(dv.summary.count, 2);
  const cv = ok(await call('c', 'GET', `/gstr1/docs?${q}&kind=creditnote&gstin=${GJ}`));
  assert.deepEqual(cv.docs[0].assoc, [{ no: 'IN/GJ/0', date: '2026-03-28' }], 'the earlier-period invoice and its date');

  // Registration filter: one GSTIN; a TAN chosen = not a GST registration
  const only = ok(await call('c', 'GET', `/gstr1/report?${q}&registration_ids=${rMH.id}`));
  assert.deepEqual(only.net.summary.map(s => s.gstin), [MH]);
  const notGst = ok(await call('c', 'GET', `/gstr1/report?${q}&registration_ids=${rTan.id}`));
  assert.equal(notGst.not_gst, true);
  // 18 Dec 2026: the answer has the whole report shape — the screen reads flags / excluded / gstins (a missing `flags` took the dashboard down)
  assert.deepEqual([notGst.flags.tax_mismatch_count, notGst.flags.total_mismatch_count, notGst.flags.no_gst.count, notGst.excluded.duplicates.length, notGst.gstins.not_recorded.length], [0, 0, 0, 0, 0]);
  assert.deepEqual(ok(await call('c', 'GET', `/gstr1/report?${q}&registration_ids=${rGJ.id},${rMH.id}`)).net.summary.length, 2);
  // demo space: no Zoho
  assert.match((await call('m', 'POST', '/gstr1/sync', body, { space: 'demo' })).body.error, /Live space only/);

  // field mapping: master only; only custom fields seen on the documents
  const meta = ok(await call('c', 'GET', `/gstr1/meta?entity_id=${ent.id}`));
  assert.deepEqual(meta.custom_fields.invoice, { cf_invoice_category: 'Invoice Category' });
  assert.equal(meta.can.fetch, false); assert.equal(meta.can.fields, false);
  assert.equal((await call('c', 'PUT', '/gstr1/fields', { entity_id: ent.id, invoice_category: 'cf_invoice_category' })).status, 403);
  assert.match((await call('m', 'PUT', '/gstr1/fields', { entity_id: ent.id, invoice_category: 'cf_nope' })).body.error, /no custom field cf_nope/);
  assert.equal(ok(await call('m', 'PUT', '/gstr1/fields', { entity_id: ent.id, invoice_category: 'cf_invoice_category', creditnote_category: '' })).fields.creditnote_category, '');
  const r2 = ok(await call('c', 'GET', `/gstr1/report?${q}`));
  assert.equal(r2.fields.find(f => f.column === 'Credit Note Category').status, 'missing', 'an unmapped category is flagged for configuration');

  // re-fetch: unchanged documents are not read again; a changed one is; a document voided since drops out
  const n0 = Z.calls.length;
  Z.state.invoices[1] = { ...Z.state.invoices[1], status: 'void', last_modified_time: 't2' };
  Z.state.invoices[2] = { ...Z.state.invoices[2], last_modified_time: 't2', line_items: [line('Desk', 'Revenue from Co-working', 2500, [tax('igst', 18, 450)])], sub_total: 2500, tax_total: 450, taxes: [{ tax_name: 'IGST18', tax_amount: 450 }], total: 2950 };
  await fetchAll('m', body);
  const again = Z.calls.slice(n0).filter(c => /^\/(invoices|creditnotes)\/./.test(c.path)).map(c => c.path);
  assert.deepEqual(again, ['/invoices/I3'], 'only the changed invoice is read again (the voided one is left out without a read; I0 is known)');
  const r3 = ok(await call('c', 'GET', `/gstr1/report?${q}`));
  assert.deepEqual(r3.invoices.summary.map(s => [s.gstin, s.basic, s.count]), [[GJ, 10000, 1], [MH, 2500, 1]]);
  assert.deepEqual(r3.excluded.invoice, { void: 2 });
});
