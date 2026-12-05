'use strict';

// Inflow calculations: the brief's worked example (₹1,18,000 invoice, ₹2,000 TDS, ₹70,000 in November, ₹46,000 in December), TDS on a
// payment, advances, credit notes and write-offs, the three receivable groups and their summary rows, bank balances (mapping, real
// zero, incomplete), other inflows (add / move), months generated past March 2027, and Total Inflow counting every amount once.

const test = require('node:test');
const assert = require('node:assert/strict');
const IN = require('../lib/inflow');
const IC = require('../lib/inflowConfig');

/** A stored invoice as compactInvoice makes it */
function inv({ id, no, date, cust = 'c1', cname = 'ACME LTD', bid = 'b1', bname = 'Amd_The First', sub, gst, tdsInv = 0, pays = [], cns = [], wo = 0, lpd = '', status, bal }) {
  const total = IN.r2(sub + gst - tdsInv);
  const paid = pays.reduce((s, p) => s + p.amt, 0), wh = pays.reduce((s, p) => s + (p.wh || 0), 0), cn = cns.reduce((s, c) => s + c.amt, 0);
  const balance = bal !== undefined ? bal : IN.r2(total - paid - wh - cn - wo);
  return IN.compactInvoice(
    { invoice_id: id, invoice_number: no || `IN/${id}`, date, status: status || (balance > 0 ? 'overdue' : 'paid'), customer_id: cust, customer_name: cname, branch_id: bid, branch_name: bname,
      sub_total: sub, tax_total: gst, total, tds_amount: tdsInv, balance, payment_made: paid, tax_amount_withheld: wh, credits_applied: cn, write_off_amount: wo, adjustment: 0, last_payment_date: lpd },
    pays.map(p => ({ payment_id: p.id || 'p', payment_number: p.no || '', date: p.date, amount: p.amt, tax_amount_withheld: p.wh || 0 })),
    cns.map(c => ({ creditnote_id: c.id || 'cn', creditnotes_number: c.no || '', credited_date: c.date, amount_applied: c.amt })));
}

const MONTHS = IN.monthsBetween('2026-11', '2027-03');
const part = (invoices, extra = {}) => ({ co: { id: 'devx', name: 'Dev Accelerator Ltd' }, doc: {}, invoices, bank: IN.bankView({ rows: [], asOf: '2026-10-31' }), pre: [], status: {}, ...extra });
const build = (parts, asOf = IN.FAR, months = MONTHS) => IN.buildInflow({ parts, months, from: months[0], asOf, icNames: IC.DEFAULTS.intercompany_names, windowStart: '2026-11-01' });

test('the brief\'s example: ₹1,18,000 invoice, ₹2,000 TDS, ₹70,000 paid in November, ₹46,000 settled in December', () => {
  const x = inv({ id: '1', date: '2026-11-05', sub: 100000, gst: 18000, tdsInv: 2000, pays: [{ id: 'p1', date: '2026-11-20', amt: 70000 }, { id: 'p2', date: '2026-12-10', amt: 46000 }] });
  assert.equal(x.total, 116000, 'Zoho\'s total is net of the invoice TDS');
  const nov30 = IN.invoiceAt(x, '2026-11-30');
  assert.deepEqual([nov30.basic, nov30.inv, nov30.tds, nov30.rec, nov30.received, nov30.out], [100000, 118000, 2000, 116000, 70000, 46000]);
  assert.deepEqual(nov30.pays.map(p => p.eff), ['2026-11-20']);
  const dec10 = IN.invoiceAt(x, '2026-12-10');
  assert.equal(dec10.out, 0, 'zero outstanding as of the December settlement date');
  assert.deepEqual(dec10.pays.map(p => p.eff), ['2026-11-20', '2026-12-10'], 'payment history shows both dates');
  assert.equal(IN.invoiceAt(x, '2026-12-09').out, 46000);
  assert.equal(IN.zohoDiff(x), 0, 'agrees with Zoho\'s balance');

  // in the report: the invoice stays in November's block and is counted once
  const hist = build([part([x])], '2026-11-30');
  const reg = hist.groups.find(g => g.key === 'regular');
  assert.equal(reg.totals['2026-11'].out, 46000);
  assert.equal(reg.totals['2026-12'].out, 0);
  assert.equal(hist.summary.rows.find(r => r.key === 'group_regular').cells['2026-11'], 46000, 'summary = the group\'s November outstanding');
  assert.equal(hist.summary.total.total, 46000, 'counted once');
  const cur = build([part([x])]);
  assert.equal(cur.groups[0].totals['2026-11'].out, 0);
  assert.deepEqual(cur.groups[0].clients[0].cells['2026-11'].dates, ['2026-11-20', '2026-12-10']);
  assert.equal(cur.groups[0].totals['2026-12'].n, 0, 'nothing appears under December');
});

test('TDS withheld on a payment, TDS on both, an advance, a credit note and a write-off — each deduction once, equal to Zoho', () => {
  // TDS booked on the customer payment instead of the invoice
  const a = inv({ id: '2', date: '2026-11-05', sub: 100000, gst: 18000, pays: [{ date: '2026-11-20', amt: 70000, wh: 2000 }] });
  const at = IN.invoiceAt(a, '2026-11-30');
  assert.deepEqual([at.inv, at.tds, at.tds_pay, at.rec, at.received, at.out], [118000, 2000, 2000, 116000, 70000, 46000]);
  assert.equal(IN.invoiceAt(a, '2026-11-19').tds, 0, 'before the payment the withheld TDS is not known yet');
  assert.equal(IN.zohoDiff(a), 0);
  // TDS on the invoice and again on a later TDS-only payment (Zoho 0-amount payment): both counted, as Zoho does
  const b = inv({ id: '3', date: '2026-11-01', sub: 15408, gst: 0, tdsInv: 309, pays: [{ date: '2026-11-07', amt: 14481 }, { date: '2026-11-18', amt: 0, wh: 618 }] });
  assert.deepEqual([IN.invoiceAt(b, '2026-11-10').out, IN.invoiceAt(b).out, IN.invoiceAt(b).tds], [618, 0, 927]);
  // an advance (payment dated before the invoice) applies on the invoice date
  const c = inv({ id: '4', date: '2026-11-10', sub: 50000, gst: 9000, pays: [{ date: '2026-10-25', amt: 20000 }] });
  assert.equal(IN.invoiceAt(c, '2026-11-09'), null, 'the invoice did not exist yet');
  assert.equal(IN.invoiceAt(c, '2026-11-10').out, 39000);
  assert.deepEqual(IN.invoiceAt(c).pays.map(p => p.eff), ['2026-11-10']);
  // credit note in December, write-off on the last payment date
  const d = inv({ id: '5', date: '2026-11-03', sub: 10000, gst: 1800, cns: [{ date: '2026-12-15', amt: 1800 }], pays: [{ date: '2026-12-01', amt: 9999.6 }], wo: 0.4, lpd: '2026-12-01' });
  assert.deepEqual([IN.invoiceAt(d, '2026-11-30').out, IN.invoiceAt(d, '2026-12-01').out, IN.invoiceAt(d).out], [11800, 1800, 0]);
  assert.equal(IN.zohoDiff(d), 0);
  // our figure differs from Zoho's balance → flagged
  const e = inv({ id: '6', date: '2026-11-03', sub: 1000, gst: 180, bal: 500 });
  const v = build([part([a, b, c, d, e])]);
  assert.deepEqual(v.notices.mismatches.map(m => m.no), ['IN/6']);
});

test('void and draft invoices stay out; invoices before the opening month are a notice, not in the format', () => {
  const ok = inv({ id: '7', date: '2026-11-02', sub: 1000, gst: 180 });
  const voided = inv({ id: '8', date: '2026-11-02', sub: 5000, gst: 900, status: 'void' });
  const draft = inv({ id: '9', date: '2026-11-02', sub: 5000, gst: 900, status: 'draft' });
  const v = build([part([ok, voided, draft], { pre: [{ invoice_number: 'IN/OLD', date: '2026-08-01', customer_name: 'OLD CO', balance: 25000, status: 'overdue' }, { invoice_number: 'IN/OLD2', date: '2026-08-01', balance: 0, status: 'paid' }] })]);
  assert.equal(v.summary.total.cells['2026-11'], 1180);
  assert.deepEqual([v.notices.earlier.count, v.notices.earlier.out], [1, 25000]);
});

test('three groups: Inter Company found by name, a team move, a manual row claiming a Zoho customer, a client at two branches; summary rows = group totals', () => {
  const invs = [
    inv({ id: '11', date: '2026-11-01', cust: 'c1', cname: 'ACME LTD', bid: 'b1', bname: 'Amd_The First', sub: 100000, gst: 18000 }),
    inv({ id: '12', date: '2026-11-01', cust: 'c1', cname: 'ACME LTD', bid: 'b2', bname: 'Pun_Solitaire', sub: 50000, gst: 9000 }),
    inv({ id: '13', date: '2026-12-01', cust: 'c2', cname: 'NEDDLE AND THREAD DESIGNS LLP', bid: 'b1', bname: 'Amd_The First', sub: 20000, gst: 3600 }),
    inv({ id: '14', date: '2026-12-01', cust: 'c3', cname: 'WIDGETS PVT LTD', bid: 'b1', bname: 'Amd_The First', sub: 10000, gst: 1800 }),
    inv({ id: '15', date: '2027-01-01', cust: 'c4', cname: 'MISC INCOME CO', bid: 'b1', bname: 'Amd_The First', sub: 4000, gst: 720 }),
  ];
  const doc = { clients: {
    'z:c3:b1': { id: 'z:c3:b1', group: 'other', src: { group: 'manual' }, monthly_amount: 11800 },          // the team moved it to Others
    clX: { id: 'clX', source: 'import', client_label: 'Misc Income (our name)', links: [{ cust: 'c4', bid: 'b1' }], group: 'other' },   // claims c4@b1
    clY: { id: 'clY', source: 'manual', client_label: 'Future Client', branch_label: 'Amd_The First', links: [], group: 'regular', monthly_amount: 50000 },
  } };
  const v = build([part(invs, { doc })]);
  const g = k => v.groups.find(x => x.key === k);
  assert.deepEqual(g('regular').clients.map(c => `${c.client}@${c.branch}`), ['ACME LTD@Amd_The First', 'Future Client@Amd_The First', 'ACME LTD@Pun_Solitaire']);
  assert.deepEqual(g('intercompany').clients.map(c => c.client), ['NEDDLE AND THREAD DESIGNS LLP']);
  assert.equal(g('intercompany').clients[0].group_set_by, 'auto');
  assert.deepEqual(g('other').clients.map(c => c.client).sort(), ['Misc Income (our name)', 'WIDGETS PVT LTD']);
  assert.equal(g('other').clients.find(c => c.id === 'clX').cells['2027-01'].out, 4720, 'the manual row carries the claimed customer\'s invoices');
  assert.equal(g('regular').clients.find(c => c.id === 'clY').manual.monthly_amount, 50000, 'a client without invoices keeps its contract amount, its months stay empty');
  assert.equal(g('regular').contract, 50000);
  for (const grp of v.groups) for (const m of MONTHS) {
    const detail = grp.clients.reduce((s, c) => s + ((c.cells[m] && c.cells[m].out) || 0), 0);
    assert.equal(v.summary.rows.find(r => r.key === `group_${grp.key}`).cells[m], IN.r2(detail), `${grp.key} ${m}: summary = detail subtotal`);
  }
  assert.equal(v.summary.total.total, 118000 + 59000 + 23600 + 11800 + 4720);
});

test('Invoice Category (Zoho cf_invoice_category): from the list row, the kept row or the detail, trimmed; invoices read before it was kept get it from the list row', () => {
  assert.equal(IN.categoryOf({}, { cf_invoice_category: 'Managed Space ' }), 'Managed Space', 'Zoho\'s trailing space trimmed');
  assert.equal(IN.categoryOf({}, { cat: 'Internet Charges' }), 'Internet Charges', 'the row as kept in the index');
  assert.equal(IN.categoryOf({ custom_fields: [{ api_name: 'cf_sector', value: 'IT' }, { api_name: 'cf_invoice_category', value: 'Co-working Space' }] }, {}), 'Co-working Space', 'detail custom_fields');
  assert.equal(IN.categoryOf({ custom_field_hash: { cf_invoice_category: 'Flexi Desk' } }, null), 'Flexi Desk', 'detail custom_field_hash');
  assert.equal(IN.categoryOf({ custom_fields: [] }, {}), '', 'not set');
  const a = IN.compactInvoice({ invoice_id: '51', date: '2026-11-02', status: 'sent', customer_id: 'c1', branch_id: 'b1', sub_total: 1000, tax_total: 180, total: 1180, balance: 1180 }, [], [], { invoice_id: '51', cf_invoice_category: 'Managed Space ' });
  assert.equal(a.cat, 'Managed Space');
  const old = inv({ id: '52', date: '2026-11-04', sub: 2000, gst: 360 });           // read before the category was kept
  assert.equal(old.cat, '');
  const v = build([part([a, old], { rows: { 52: { invoice_id: '52', cat: 'Internet Charges' } } })]);
  assert.equal(v.invoices['devx:51'].cat, 'Managed Space');
  assert.equal(v.invoices['devx:52'].cat, 'Internet Charges', 'from the latest list row');
  assert.equal(build([part([old])]).invoices['devx:52'].cat, '', 'no list row → not set');
});

test('contract amount per month (5 Dec 2026 rules): pro-rata by days inside the agreement, escalation yearly and compounding, split inside a month', () => {
  const a = { monthly_amount: 100000, agreement_start: '2026-11-15', agreement_end: '2029-03-10', escalation_date: '2027-04-01', escalation_pct: 5 };
  const amt = (man, m) => { const r = IN.contractMonth(man, m); return r ? r.amount : null; };
  assert.equal(amt(a, '2026-10'), null, 'before the agreement');
  assert.equal(amt(a, '2026-11'), 53333.33, 'starts 15-Nov → 16/30 of ₹1,00,000');
  assert.equal(amt(a, '2027-03'), 100000, 'before the Escalation Date');
  assert.equal(amt(a, '2027-04'), 105000, '+5 % from the Escalation Date');
  assert.equal(amt(a, '2028-03'), 105000);
  assert.equal(amt(a, '2028-04'), 110250, 'again after 12 months, on the escalated amount');
  assert.equal(amt(a, '2029-03'), 35564.52, 'ends 10-Mar-29 → 10/31 of ₹1,10,250');
  assert.equal(amt(a, '2029-04'), null, 'after the agreement');
  const mid = IN.contractMonth({ monthly_amount: 100000, escalation_date: '2027-01-10', escalation_pct: 5 }, '2027-01');
  assert.equal(mid.amount, 103548.39, '9 days at ₹1,00,000 + 22 days at ₹1,05,000, of 31');
  assert.deepEqual(mid.parts.map(p => [p.from, p.to, p.days, p.rate]), [['2027-01-01', '2027-01-09', 9, 100000], ['2027-01-10', '2027-01-31', 22, 105000]]);
  assert.deepEqual([IN.escalationsOn('2027-02-27', '2024-02-29'), IN.escalationsOn('2027-02-28', '2024-02-29'), IN.escalationsOn('2024-02-28', '2024-02-29')], [3, 4, 0], '29-Feb anniversaries fall on 28-Feb');
  assert.equal(amt({ monthly_amount: 5000 }, '2031-07'), 5000, 'no dates → every month, no escalation');
  const noDate = IN.contractMonth({ monthly_amount: 5000, escalation_pct: 5 }, '2027-07');
  assert.deepEqual([noDate.amount, !!noDate.note], [5000, true], 'Escalation % without a date is not applied, and said so');
  assert.equal(amt({ monthly_amount: 5000, escalation_date: '2027-01-01' }, '2027-07'), 5000, 'a date without % changes nothing');
  assert.equal(amt({ agreement_start: '2026-11-01', escalation_date: '2027-04-01', escalation_pct: 5 }, '2026-11'), null, 'dates only (Internet / Parking / Electricity clients) → no amount');
  assert.equal(amt({ monthly_amount: 0 }, '2026-11'), 0, '0 is an amount');
});

test('like for like: each month\'s Basic Amount of Managed Space / Co-working Space / Flexi Desk invoices, next to Monthly Billing; totals add it', () => {
  const mk = (id, cat, sub) => { const x = inv({ id, date: '2026-11-03', cust: 'c1', sub, gst: IN.r2(sub * 0.18) }); x.cat = cat; return x; };
  const v = build([part([mk('61', 'Managed Space ', 100000), mk('62', 'Internet Charges', 4000), mk('63', 'flexi desk', 20000), mk('64', 'Parking Charges', 1500)])]);
  const c = v.groups[0].clients[0], x = c.cells['2026-11'];
  assert.equal(x.basic, 125500, 'Basic Amount: every category');
  assert.equal(x.space, 120000, 'space categories only (trimmed, any case)');
  assert.deepEqual([x.space_n, x.space_invoices.sort()], [2, ['devx:61', 'devx:63']]);
  assert.equal(v.groups[0].totals['2026-11'].space, 120000);
  assert.deepEqual(v.groups[0].totals['2026-11'].space_invoices.sort(), ['devx:61', 'devx:63']);
  assert.equal(v.summary.total.cells['2026-11'], IN.r2(125500 * 1.18), 'Total Inflow unchanged (outstanding of every invoice)');
});

test('Monthly Billing in every month block: a month\'s own amount wins (0 too); else the every-month amount inside the agreement period', () => {
  const doc = { clients: {
    'z:c1:b1': { id: 'z:c1:b1', monthly_amount: 100000, agreement_start: '2026-12-15', agreement_end: '2027-02-28', monthly_by_month: { '2027-01': 110000, '2027-02': 0 } },
    'z:c2:b1': { id: 'z:c2:b1', monthly_amount: 5000 },                    // no agreement dates → every month
  } };
  const x = inv({ id: '41', date: '2026-11-03', cust: 'c1', sub: 1000, gst: 180 });
  const v = build([part([x], { doc })]);
  const c1 = v.groups[0].clients.find(c => c.id === 'z:c1:b1'), c2 = v.groups[0].clients.find(c => c.id === 'z:c2:b1');
  assert.deepEqual(MONTHS.map(m => c1.budget[m] ? `${c1.budget[m].amount}/${c1.budget[m].src}` : '-'), ['-', '54838.71/default', '110000/month', '0/month', '-'], 'agreement from 15-Dec → 17/31 of December');
  assert.deepEqual(MONTHS.map(m => c2.budget[m] && c2.budget[m].amount), [5000, 5000, 5000, 5000, 5000]);
  assert.deepEqual(MONTHS.map(m => v.groups[0].totals[m].budget), [5000, 59838.71, 115000, 5000, 5000], 'section total per month');
  assert.equal(v.summary.total.cells['2026-11'], 1180, 'the budget is shown, not added to Total Inflow');
});

test('bank balances: exact-name mapping, a real ₹0, an unmapped account and a missing line flag the subtotal; opening month only', () => {
  const accounts = { at: 'x', rows: IC.DEVX_BANK.filter(r => r.id !== 'mizuho').map((r, i) => ({ id: `a${i}`, name: r.label, type: 'bank' })) };
  const ids = Object.fromEntries(accounts.rows.map(a => [a.name, a.id]));
  const rows = {};
  for (const r of IC.DEVX_BANK) if (ids[r.label]) rows[ids[r.label]] = { name: r.label, total: r.id === 'tata' ? 0 : 1000 };
  let b = IN.bankView({ rows: IC.DEVX_BANK, accounts, bs: { at: 'x', rows }, asOf: '2026-10-31' });
  assert.deepEqual(b.rows.map(r => r.label), IC.DEVX_BANK.map(r => r.label), 'workbook names and order');
  assert.equal(b.rows.find(r => r.id === 'tata').status, 'ok'); assert.equal(b.rows.find(r => r.id === 'tata').balance, 0, 'a genuine zero is ₹0');
  assert.equal(b.rows.find(r => r.id === 'mizuho').status, 'unmapped');
  assert.deepEqual([b.current.total, b.current.incomplete], [2000, false]);
  assert.deepEqual([b.escrow.total, b.escrow.incomplete, b.escrow.attention], [6000, true, ['ICICI Bank_Mizuho ESCROW #777705888107']]);
  // the team maps Mizuho to a Zoho account whose line is missing from the balance sheet → still incomplete, named
  accounts.rows.push({ id: 'aM', name: 'Mizuho escrow (renamed)', type: 'bank' });
  b = IN.bankView({ rows: IC.DEVX_BANK, overrides: { mizuho: { zoho_account_id: 'aM' } }, accounts, bs: { at: 'x', rows }, asOf: '2026-10-31' });
  assert.equal(b.rows.find(r => r.id === 'mizuho').status, 'missing'); assert.equal(b.rows.find(r => r.id === 'mizuho').mapped_by, 'team');
  rows.aM = { name: 'x', total: 500 };
  b = IN.bankView({ rows: IC.DEVX_BANK, overrides: { mizuho: { zoho_account_id: 'aM' } }, accounts, bs: { at: 'x', rows }, asOf: '2026-10-31' });
  assert.deepEqual([b.escrow.total, b.escrow.incomplete, b.total], [6500, false, 8500]);
  // the balance sheet could not be read → everything flagged, nothing invented
  const e = IN.bankView({ rows: IC.DEVX_BANK, accounts, bs: { error: 'Zoho down' }, asOf: '2026-10-31' });
  assert.deepEqual([e.current.total, e.current.incomplete, e.escrow.incomplete], [0, true, true]);
  // in the summary: both subtotals in the opening month only; the Total column repeats them once
  const v = build([part([inv({ id: '21', date: '2026-12-01', sub: 1000, gst: 180 })], { bank: b })]);
  const cur = v.summary.rows.find(r => r.key === 'bank_current'), esc = v.summary.rows.find(r => r.key === 'bank_escrow');
  assert.deepEqual([cur.cells, cur.total, esc.cells, esc.total], [{ '2026-11': 2000 }, 2000, { '2026-11': 6500 }, 6500]);
  assert.equal(v.summary.total.cells['2026-11'], 8500); assert.equal(v.summary.total.cells['2026-12'], 1180);
  assert.equal(v.summary.total.total, 9680);
});

test('other inflows: ₹5,00,000 in February adds exactly that to February; moved to March both months change; the heading is not counted', () => {
  const x = inv({ id: '31', date: '2027-02-01', sub: 1000, gst: 180 });
  const doc = { others: [{ id: 'o1', name: 'Expected Deposit Refund', amounts: { '2027-02': 500000 } }, { id: 'o2', name: 'Gone', amounts: { '2027-02': 7 }, deleted: true }] };
  let v = build([part([x], { doc })]);
  assert.deepEqual(v.summary.others.map(o => o.label), ['Expected Deposit Refund']);
  assert.equal(v.summary.total.cells['2027-02'], 500000 + 1180);
  assert.equal(v.summary.others_total.cells['2027-02'], 500000);
  doc.others[0].amounts = { '2027-03': 500000 };
  v = build([part([x], { doc })]);
  assert.deepEqual([v.summary.total.cells['2027-02'], v.summary.total.cells['2027-03']], [1180, 500000]);
  assert.equal(v.summary.total.total, 501180, 'each amount once');
});

test('months: from November 2026 the report runs on past March 2027 by itself; a chosen range; never before the reading window', () => {
  let r = IN.rangeOf({ start: '2026-11', today: '2026-11-30' });
  assert.equal(r.from, '2026-11'); assert.equal(r.months.length, 12); assert.ok(r.months.includes('2027-03') && r.months.includes('2027-04'));
  assert.equal(r.months[r.months.indexOf('2027-03') + 1], '2027-04', 'April 2027 follows March 2027');
  assert.equal(r.bank_as_of, '2026-10-31', 'opening balance = closing of the day before');
  assert.deepEqual(IN.rangeOf({ start: '2026-11', from: '2026-11', to: '2027-03', today: '2026-11-30' }).months, MONTHS);
  r = IN.rangeOf({ start: '2026-11', today: '2027-09-15' });
  assert.equal(r.to, '2027-12', 'the range keeps reaching three months past today');
  assert.equal(IN.rangeOf({ start: '2026-11', from: '2026-06', today: '2026-11-30' }).from, '2026-11');
  assert.equal(IN.rangeOf({ start: '2026-11', from: '2026-11', to: '2031-01', today: '2026-11-30' }).months.length, 36);
});
