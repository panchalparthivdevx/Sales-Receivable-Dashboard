'use strict';

// Inflow calculations: the brief's worked example (₹1,18,000 invoice, ₹2,000 TDS, ₹70,000 in November, ₹46,000 in December), TDS on a
// payment, advances, credit notes and write-offs, the three receivable groups and their summary rows, bank balances (mapping, real
// zero, incomplete), other inflows (add / move), months generated past March 2027, and Total Inflow counting every amount once.

const test = require('node:test');
const assert = require('node:assert/strict');
const IN = require('../lib/inflow');
const IC = require('../lib/inflowConfig');
const K = require('../lib/contracts');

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

test('like for like per item (10 Dec 2026): each month the invoice lines of the client\'s contracted items, per item line and for the client', () => {
  const mk = (id, lines) => { const sub = lines.reduce((s, l) => s + l.amt, 0); const x = inv({ id, date: '2026-11-03', cust: 'c1', sub, gst: IN.r2(sub * 0.18) }); x.lines = lines; return x; };
  const MOS = { id: '9001', name: 'Managed office Space' }, FMS = { id: '9002', name: 'Facility Management Services' }, NET = { id: '9003', name: 'Internet Connectivity Charges' };
  const invs = [mk('61', [{ ...MOS, amt: 828000 }, { ...FMS, amt: 120000 }]), mk('62', [{ ...NET, amt: 7000 }]), mk('63', [{ ...MOS, amt: 46000 }])];
  const doc = { clients: { 'z:c1:b1': { id: 'z:c1:b1', contracts: [
    { id: 'ct1', item_id: '9001', item_name: 'Managed office Space', versions: [{ from: '', fields: { monthly_amount: 870000, agreement_start: '2026-11-01' } }] },
    { id: 'ct2', item_id: '', item_name: 'facility management services', versions: [{ from: '', fields: { monthly_amount: 120000 } }] },   // kept by name only
    { id: 'ct3', item_id: '9003', item_name: 'Internet Connectivity Charges', deleted: true, versions: [{ from: '', fields: { monthly_amount: 9999 } }] },
  ] } } };
  const v = build([part(invs, { doc })]);
  const c = v.groups[0].clients[0], x = c.cells['2026-11'];
  assert.equal(c.contracts.length, 2, 'a removed item line is left out');
  assert.equal(x.basic, 1001000, 'Basic Amount: every line');
  assert.equal(x.citem, 994000, 'contracted items only (Managed office Space 8,28,000 + 46,000; Facility 1,20,000) — not the Internet line');
  assert.deepEqual([x.citem_n, x.citem_invoices.sort()], [2, ['devx:61', 'devx:63']]);
  const [mos, fms] = c.contracts;
  assert.deepEqual([mos.cells['2026-11'].amt, mos.cells['2026-11'].n, fms.cells['2026-11'].amt], [874000, 2, 120000], 'per item line; a name-only item matches by name');
  assert.deepEqual([mos.budget['2026-11'].amount, fms.budget['2026-11'].amount], [870000, 120000]);
  assert.deepEqual(c.budget['2026-11'], { amount: 990000, src: 'items', n: 2 }, 'the client\'s Monthly Billing = its items added up');
  assert.equal(v.groups[0].totals['2026-11'].citem, 994000);
  assert.equal(v.groups[0].totals['2026-11'].budget, 990000);
  assert.equal(c.manual.monthly_amount, '', 'several items: no single client-level terms');
  assert.equal(v.summary.total.cells['2026-11'], IN.r2(1001000 * 1.18), 'Total Inflow unchanged (outstanding of every invoice)');
  // invoices read before their lines were kept are counted, so the screen can say they are still to be read
  const old = inv({ id: '64', date: '2026-11-05', cust: 'c1', sub: 100, gst: 18 });
  delete old.lines;
  assert.equal(build([part([...invs, old], { doc })]).notices.lines_pending, 1);
});

test('dated changes (10 Dec 2026): a change applies from its date, earlier days keep the old terms; the amount in force then escalates; corrections; dates required', () => {
  const c = { versions: [] };
  K.applyTerms(c, { monthly_amount: 100000, agreement_start: '2026-11-15', agreement_end: '2029-03-10', escalation_date: '2027-04-01', escalation_pct: 5 });
  const amt = m => { const r = K.contractMonth(c, m); return r ? r.amount : null; };
  assert.deepEqual(['2026-11', '2027-04', '2028-04'].map(amt), [53333.33, 105000, 110250], 'first entry: as on 5 Dec');
  assert.throws(() => K.applyTerms(c, { monthly_amount: 120000 }), e => e.status === 400 && /takes effect from/.test(e.message), 'a changed value needs its date');
  // ₹1,20,000 from 01-Jan-28 = the amount in force from then; the next escalation (01-Apr-28) applies to it
  K.applyTerms(c, { monthly_amount: 120000 }, { from: '2028-01-01' });
  assert.deepEqual(['2027-12', '2028-01', '2028-04'].map(amt), [105000, 120000, 126000]);
  // a change inside a month splits it by days: ₹1,30,000 from 16-Feb-28 (29 days in February 2028)
  K.applyTerms(c, { monthly_amount: 130000 }, { from: '2028-02-16' });
  assert.equal(amt('2028-02'), IN.r2(120000 * 15 / 29 + 130000 * 14 / 29));
  assert.equal(amt('2028-04'), 136500, 'the latest amount escalates');
  // Escalation % changed from 15-Jun-28 only: the amount carries on; the next anniversary uses 10 %
  K.applyTerms(c, { escalation_pct: 10, agreement_end: '2032-03-31' }, { from: '2028-06-15' });
  assert.deepEqual(['2028-07', '2029-04'].map(amt), [136500, 150150]);
  assert.equal(K.termsAt(c, '2028-07-01').escalation_pct, 10); assert.equal(K.termsAt(c, '2028-06-14').escalation_pct, 5);
  // a correction replaces the first terms; dated changes stay
  K.applyTerms(c, { monthly_amount: 90000 }, { correction: true });
  assert.deepEqual(['2027-03', '2027-04', '2028-01'].map(amt), [90000, 94500, 120000]);
  // an amount typed on an escalation day is the amount in force that day (not escalated again)
  const d = { versions: [] };
  K.applyTerms(d, { monthly_amount: 100000, escalation_date: '2027-04-01', escalation_pct: 5 });
  K.applyTerms(d, { monthly_amount: 106000 }, { from: '2027-04-01' });
  assert.deepEqual(['2027-03', '2027-04', '2028-04'].map(m => K.contractMonth(d, m).amount), [100000, 106000, 111300]);
  // agreement end before start refused, the contract left as it was
  const before = JSON.stringify(d.versions);
  assert.throws(() => K.applyTerms(d, { agreement_start: '2027-01-01', agreement_end: '2026-12-31' }, { from: '2027-05-01' }), e => e.status === 400);
  assert.equal(JSON.stringify(d.versions), before);
  // nextChange: the upcoming dated change after a day
  assert.deepEqual(K.nextChange(c, '2027-12-31'), { from: '2028-01-01', fields: { monthly_amount: 120000 } });
  // a row kept before items: its terms read as one line without an item
  const legacy = K.contractsOf({ monthly_amount: 5000, agreement_start: '2026-11-01', monthly_by_month: { '2026-12': 6000 } });
  assert.deepEqual([legacy.length, legacy[0].id, legacy[0].item_name, K.contractMonth(legacy[0], '2026-12').amount], [1, 'c0', '', 6000]);
  const row = { id: 'z:1:2', monthly_amount: 5000, src: { monthly_amount: 'manual' } };
  K.migrateRow(row);
  assert.deepEqual([row.monthly_amount, row.contracts.length, row.contracts[0].versions[0].fields.monthly_amount], [undefined, 1, 5000]);
});

test('an Agreement Start / End Date entered "from" a date is the agreement\'s date all the same (23 Dec 2026: EDME, Kashvi Soni, LINKMD)', () => {
  const amt = (c, m) => { const r = K.contractMonth(c, m); return r ? r.amount : null; };
  const months = ['2026-04', '2026-10', '2026-11', '2026-12', '2027-01'];
  // EDME: Monthly Billing first, then Agreement Start 01-Dec-26 "from 01-Dec-26" → nothing before December (was ₹57,000 in every month)
  const edme = { versions: [] };
  K.applyTerms(edme, { monthly_amount: 57000 });
  K.applyTerms(edme, { agreement_start: '2026-12-01' }, { from: '2026-12-01' });
  assert.deepEqual(months.map(m => amt(edme, m)), [null, null, null, 57000, 57000]);
  // Kashvi Soni: start 04-Dec-26 from 04-Dec-26 → December pro-rata from the 4th (28 of 31 days), nothing in November
  const kashvi = { versions: [] };
  K.applyTerms(kashvi, { monthly_amount: 8500 });
  K.applyTerms(kashvi, { agreement_start: '2026-12-04' }, { from: '2026-12-04' });
  assert.deepEqual(months.map(m => amt(kashvi, m)), [null, null, null, IN.r2(8500 * 28 / 31), 8500]);
  // LINKMD: ₹1,01,500 from the beginning, then ₹1,05,000 and start 02-Nov-26 both from 02-Nov-26 → November = 29 of 30 days of
  // ₹1,05,000 (was ₹1,04,883.33: 1 November at ₹1,01,500 added), nothing before (was ₹1,01,500 a month)
  const linkmd = { versions: [] };
  K.applyTerms(linkmd, { monthly_amount: 101500 });
  K.applyTerms(linkmd, { monthly_amount: 105000, agreement_start: '2026-11-02' }, { from: '2026-11-02' });
  assert.deepEqual(months.map(m => amt(linkmd, m)), [null, null, 101500, 105000, 105000]);
  // the same as entering the start from the beginning
  const plain = { versions: [] };
  K.applyTerms(plain, { monthly_amount: 8500, agreement_start: '2026-12-04' });
  assert.deepEqual(months.map(m => amt(plain, m)), months.map(m => amt(kashvi, m)));
  // a start entered "from" a later date than itself counts from the start: 02-Nov-26 entered from 10-Nov-26
  const late = { versions: [] };
  K.applyTerms(late, { monthly_amount: 30000 });
  K.applyTerms(late, { agreement_start: '2026-11-02' }, { from: '2026-11-10' });
  assert.deepEqual(['2026-10', '2026-11'].map(m => amt(late, m)), [null, 29000]);
  // a start in force is kept: an earlier agreement from 01-Apr-24, a new start from 01-Apr-27 → both periods billed
  const renewed = { versions: [] };
  K.applyTerms(renewed, { monthly_amount: 50000, agreement_start: '2024-04-01' });
  K.applyTerms(renewed, { monthly_amount: 60000, agreement_start: '2027-04-01' }, { from: '2027-04-01' });
  assert.deepEqual(['2026-11', '2027-03', '2027-04'].map(m => amt(renewed, m)), [50000, 50000, 60000]);
  // Agreement End entered after the day it names (30-Nov-26 from 15-Dec-26): nothing after 30-Nov-26
  const ended = { versions: [] };
  K.applyTerms(ended, { monthly_amount: 76500, agreement_start: '2026-09-26' });
  K.applyTerms(ended, { agreement_end: '2026-11-30' }, { from: '2026-12-15' });
  assert.deepEqual(['2026-11', '2026-12', '2027-01'].map(m => amt(ended, m)), [76500, null, null]);
  // ended from 01-Dec-26 (the way told on 22 Dec for a client moving to other items): November full, nothing after
  const moved = { versions: [] };
  K.applyTerms(moved, { monthly_amount: 76500, agreement_start: '2026-09-26', agreement_end: '2027-09-25' });
  K.applyTerms(moved, { agreement_end: '2026-11-30' }, { from: '2026-12-01' });
  assert.deepEqual(['2026-11', '2026-12'].map(m => amt(moved, m)), [76500, null]);
  // an end later cleared (open-ended again from 01-Apr-27): billed again from then on
  const reopened = { versions: [] };
  K.applyTerms(reopened, { monthly_amount: 10000, agreement_end: '2027-03-31' });
  K.applyTerms(reopened, { agreement_end: '' }, { from: '2027-04-01' });
  assert.deepEqual(['2027-03', '2027-04', '2027-05'].map(m => amt(reopened, m)), [10000, 10000, 10000]);
  // a month's own amount still wins
  edme.by_month = { '2026-11': 1000 };
  assert.equal(amt(edme, '2026-11'), 1000);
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
