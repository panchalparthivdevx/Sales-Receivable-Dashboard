'use strict';

// Reading Zoho (lists, details once until they change, deletions, void, the year window, revenue journals, resuming) and the rows
// built from it (credit note links, elimination, discount / TDS shares, state, journals, dashboard edits, filters and totals).

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const SY = require('../lib/sync');
const R = require('../lib/rows');
const C = require('../lib/config');

// These tests read the whole year from Zoho, as every year but FY 2026-27 does; upload.test.js covers FY 2026-27's uploaded Excel part
for (const k of Object.keys(C.UPLOADED_PERIODS)) delete C.UPLOADED_PERIODS[k];

const TODAY = () => new Date('2026-12-25T06:30:00Z');
const FAST = { pace_ms: 0, ledger_pace_ms: 0 };

async function loaded() {
  H.tempStore();
  const w = H.world();
  const zr = H.fakeZr(w);
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  for (const co of C.COMPANIES) await sync.step(co.id, { until: Date.now() + 60000 });
  const rowsOf = async (co, ov = {}) => R.buildCompanyRows(co, await sync.loadCompany(co), ov);
  return { w, zr, sync, rowsOf };
}
const byKey = (rows, k) => rows.find(r => r.key === k);
const details = (zr, from = 0) => zr.calls.slice(from).filter(c => !c.list && /^\/(invoices|creditnotes|journals)\//.test(c.path)).map(c => c.path);

test('first reading: lists, details of every non-void document of the year, organisation facts, revenue journals', async () => {
  const { zr, sync } = await loaded();
  const st = await (async () => (await sync.loadCompany('devx')).status)();
  assert.equal(st.invoices, 5, 'I1..I5 are in FY 2026-27; OLD (March 2026) is not');
  assert.equal(st.invoices_read, 4, 'void I4 needs no detail');
  assert.equal(st.creditnotes, 4);
  assert.equal(st.remaining, 0);
  assert.ok(st.last_complete_at);
  const d = details(zr).filter(p => p.startsWith('/invoices/'));
  assert.ok(!d.includes('/invoices/I4'), 'void invoice detail not read');
  assert.ok(!d.includes('/invoices/OLD'), 'last year\'s invoice not read');
  const journalCalls = zr.calls.filter(c => c.path === '/chartofaccounts/transactions' && c.org === H.DEVX);
  assert.equal(journalCalls.length, 3, 'one ledger reading per income and other-income account — not receivables');
  assert.ok(journalCalls.every(c => c.params.transaction_type === 'journal' && c.params.date_start === '2026-04-01' && c.params.date_end === '2027-03-31'));
  const data = await sync.loadCompany('devx');
  assert.deepEqual(Object.keys(data.journals).sort(), ['J1', 'J2']);
  assert.equal(data.meta.cf_cols.invoice_category.api, 'cf_invoice_category');
  assert.equal(data.meta.cf_cols.state, null, 'no State Wise Revenue field in Zoho');
  assert.deepEqual(data.meta.item_master.it_ms, { seat_billed: 122, sqft: 9000.5 });
  const nd = await sync.loadCompany('neddle');
  assert.equal(nd.meta.cf_cols.invoice_category, null);
  assert.deepEqual(nd.meta.branches, {}, 'an organisation without branches');
});

test('the next step reads nothing again; a changed invoice is read once; a deleted one leaves; a void one drops its lines', async () => {
  const { w, zr, sync, rowsOf } = await loaded();
  let from = zr.calls.length;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(details(zr, from), [], 'unchanged: no detail calls');
  // I1 changes (new lmt), I5 is deleted, I2 is voided
  const o = w.orgs[H.DEVX];
  o.invoices.I1.last_modified_time = '2026-12-25T11:00:00+0530'; o.invoices.I1.line_items[0].account_name = 'Revenue from Managed office Spaces (new)';
  delete o.invoices.I5;
  o.invoices.I2.status = 'void'; o.invoices.I2.last_modified_time = '2026-12-25T11:05:00+0530';
  from = zr.calls.length;
  await sync.step('devx', { until: Date.now() + 60000, force: true });
  const d = details(zr, from);
  assert.ok(d.includes('/invoices/I1'));
  assert.ok(d.includes('/invoices/I5'), 'gone from the list: confirmed one by one');
  assert.ok(!d.includes('/invoices/I3'), 'unchanged draft not read again');
  const rows = await rowsOf('devx');
  assert.equal(byKey(rows, 'inv:I1:L1').account, 'Revenue from Managed office Spaces (new)');
  assert.ok(!rows.some(r => r.doc_id === 'I5'), 'deleted invoice left the report');
  const v = rows.filter(r => r.doc_id === 'I2');
  assert.equal(v.length, 1); assert.equal(v[0].kind, 'inv_void'); assert.equal(v[0]._ro, true);
});

test('a step stops before its time is up and the next one carries on', async () => {
  H.tempStore();
  const w = H.world();
  const zr = H.fakeZr(w);
  let t = 0;
  const realNow = Date.now;
  const sync = SY.create({ zr, now: TODAY, settings: { pace_ms: 1000, ledger_pace_ms: 0 } });
  // the "room" check uses Date.now(): every Zoho call takes a (pretend) second
  const get = zr.get;
  zr.get = (...a) => { t += 1000; return get(...a); };
  Date.now = () => realNow() + t;
  try {
    const st1 = await sync.step('devx', { until: realNow() + 9000 });
    assert.ok(st1.remaining > 0, `remaining ${st1.remaining}`);
    const st2 = await sync.step('devx', { until: realNow() + t + 600000 });
    assert.equal(st2.remaining, 0);
    assert.equal(st2.invoices_read, 4);
  } finally { Date.now = realNow; }
});

test('rows: credit note lines reduce the exact invoice line; others stand alone; void and draft credit notes do not count', async () => {
  const { rowsOf } = await loaded();
  const rows = await rowsOf('devx');
  const l1 = byKey(rows, 'inv:I1:L1');
  assert.equal(l1.item_total_c, 100000); assert.equal(l1.cn_total_d, 20000); assert.equal(l1.net_total, 80000);
  assert.equal(l1.seats_a, 100); assert.equal(l1.cn_seats_b, 20); assert.equal(l1.final_seats, 80);
  assert.equal(l1.cn_numbers, 'CN/26-27/GJ/0001', 'the void CN3 on the same line is not counted');
  const l2 = byKey(rows, 'inv:I1:L2');
  assert.equal(l2.cn_total_d, 0); assert.equal(l2.cn_seats_b, null); assert.equal(l2.final_seats, 0);
  // CN4 names no invoice line: the only line of I2 with the same item
  const l3 = byKey(rows, 'inv:I2:L3');
  assert.equal(l3.cn_total_d, 5000); assert.equal(l3.cn_seats_b, 5); assert.equal(l3.final_seats, 45);
  // CN2 is against last year's invoice: a row of its own
  const c2 = byKey(rows, 'cn:CN2:CL2');
  assert.equal(c2.kind, 'cn'); assert.equal(c2.number, 'IN/25-26/GJ/0999'); assert.equal(c2.cn_numbers, 'CN/26-27/GJ/0002');
  assert.equal(c2.item_total_c, 0); assert.equal(c2.cn_total_d, 7000); assert.equal(c2.net_total, -7000); assert.equal(c2.final_seats, -7);
  assert.ok(!rows.some(r => r.doc_id === 'CN3'));
});

test('rows: columns from Zoho, elimination, item master, Line Item Month, discount and TDS shares, state', async () => {
  const { rowsOf } = await loaded();
  const rows = await rowsOf('devx');
  const l1 = byKey(rows, 'inv:I1:L1'), l2 = byKey(rows, 'inv:I1:L2');
  assert.equal(l1.company, 'Dev Accelerator Limited');
  assert.equal(l1.status, 'Paid'); assert.equal(l1.date, '2026-11-05'); assert.equal(l1.number, 'IN/26-27/GJ/0001');
  assert.equal(l1.invoice_category, 'Managed Space '); assert.equal(l1.sector, 'Consulting services'); assert.equal(l1.city, 'Ahmedabad'); assert.equal(l1.broker, 'Direct Sale');
  assert.equal(l1.elimination, 'NO');
  assert.equal(byKey(rows, 'inv:I2:L3').elimination, 'YES', 'invoice to DEV ACCELERATOR LIMITED');
  assert.equal(l1.seat_billed, 122); assert.equal(l1.sqft, 9000.5); assert.equal(l2.seat_billed, null);
  assert.equal(l1.line_month, 'November');
  assert.equal(l1.sub_total, 120000); assert.equal(l2.sub_total, 120000, 'invoice level, on every line');
  // TDS withheld at payment (12,000) shared 100,000 : 20,000
  assert.equal(l1.tds, 10000); assert.equal(l2.tds, 2000);
  // entity-level discount 5,000 over two equal lines
  assert.equal(byKey(rows, 'inv:I2:L3').discount, 2500); assert.equal(byKey(rows, 'inv:I2:L4').discount, 2500);
  // no State Wise Revenue field: the branch's state, marked as derived
  assert.equal(l1.state, 'Gujarat'); assert.deepEqual(l1._derived, ['state']);
  assert.equal(l1.category, '', 'Category stays blank for manual entry');
  const n = (await rowsOf('neddle'))[0];
  assert.equal(n.company, 'Neddle And Thread Designs LLP'); assert.equal(n.elimination, 'YES', 'customer Saasjoy');
  assert.equal(n.state, 'Maharashtra', 'no branches: the place of supply'); assert.equal(n.invoice_category, '');
  assert.deepEqual(n._zoho, ['account'], 'Neddle has none of the custom fields, no seats, no month tag');
  const s = await rowsOf('saasjoy');
  assert.deepEqual(s.map(r => r.tds), [1000, 500], 'TDS on the lines');
  assert.equal(s[0].elimination, 'NO');
  assert.ok(byKey(rows, 'inv:I1:L1')._zoho.includes('invoice_category'));
  assert.ok(byKey(rows, 'inv:I1:L1')._zoho.includes('cn_seats_b'), 'one credit note line linked');
  assert.ok(!byKey(rows, 'inv:I1:L2')._zoho.includes('cn_seats_b'), 'no credit note line linked');
});

test('rows: revenue journals — credit less debit, only lines on revenue accounts', async () => {
  const { rowsOf } = await loaded();
  const rows = await rowsOf('devx');
  const j = rows.filter(r => r.kind === 'jr');
  assert.deepEqual(j.map(r => [r.number, r.account, r.item_total_c, r.net_total]).sort(), [
    ['JR/26-27/GJ/0100', 'Revenue from Managed office Spaces', 30000, 30000],
    ['JR/26-27/GJ/0101', 'Revenue from Co-working office Spaces', -5000, -5000]]);
  assert.equal(j[0].status, 'Journal – Published');
  assert.equal(j[0].customer, 'ZETA PRIVATE LIMITED');
});

test('journals: every income and other-income account counts, an asset never; an account the user left out shows nothing', async () => {
  H.tempStore();
  const w = H.world();
  const o = w.orgs[H.DEVX];
  o.coa.push({ account_id: 'a_mc', account_name: 'Revenue from Management consultancy services', account_type: 'other_income', is_active: true },
    { account_id: 'a_ff', account_name: 'Furniture & Fixtures', account_type: 'fixed_asset', is_active: true });
  o.invoices.I6 = H.invoice('I6', 'IN/26-27/GJ/0006', '2026-12-05', 'paid', 'KAPPA LLP', [
    H.line('L8', 'it_mc', 'Consultancy', 40000, { acc: 'a_mc', accName: 'Revenue from Management consultancy services' }),
    H.line('L9', 'it_ff', 'Old chairs', 900, { acc: 'a_ff', accName: 'Furniture & Fixtures' })], { cf: H.devxCf() });
  o.journals.J3 = { journal_id: 'J3', entry_number: 'JR/26-27/GJ/0102', journal_date: '2026-12-06', status: 'published', branch_name: 'Amd_Capital One', notes: 'Consultancy provision', line_items: [
    { line_id: 'JL5', account_id: 'a_mc', account_name: 'Revenue from Management consultancy services', debit_or_credit: 'credit', amount: 8000 },
    { line_id: 'JL6', account_id: 'a_oth', account_name: 'Other Income', debit_or_credit: 'credit', amount: 300 },
    { line_id: 'JL7', account_id: 'a_ff', account_name: 'Furniture & Fixtures', debit_or_credit: 'credit', amount: 900 },
    { line_id: 'JL8', account_id: 'a_ar', account_name: 'Accounts Receivable', debit_or_credit: 'debit', amount: 9200 }] };
  const zr = H.fakeZr(w);
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  await sync.step('devx', { until: Date.now() + 60000 });
  const ledgersOf = (from = 0) => [...new Set(zr.calls.slice(from).filter(c => c.path === '/chartofaccounts/transactions' && c.org === H.DEVX).map(c => c.params.account_id))].sort();
  assert.deepEqual(ledgersOf(), ['a_cw', 'a_mc', 'a_mgd', 'a_oth'], 'income + other income (the user, 26 Dec 2026: all income for now); not the asset');
  let rows = R.buildCompanyRows('devx', await sync.loadCompany('devx'));
  assert.deepEqual(rows.filter(r => r.doc_id === 'J3').map(r => [r.account, r.item_total_c]).sort(),
    [['Other Income', 300], ['Revenue from Management consultancy services', 8000]]);
  assert.ok(rows.some(r => r.key === 'inv:I6:L9'), 'an invoice line stays in the report whatever its account');
  // the user leaves Management consultancy out: its ledger is not read, and nothing booked to it shows
  const keep = C.EXCLUDED_ACCOUNTS.devx;
  C.EXCLUDED_ACCOUNTS.devx = { a_mc: 'Revenue from Management consultancy services' };
  try {
    const from = zr.calls.length;
    await sync.step('devx', { until: Date.now() + 60000 });
    assert.deepEqual(ledgersOf(from), ['a_cw', 'a_mgd', 'a_oth'], 'the list changed: the ledgers are read again at once, without it');
    rows = R.buildCompanyRows('devx', await sync.loadCompany('devx'));
    assert.deepEqual(rows.filter(r => r.doc_id === 'J3').map(r => r.account), ['Other Income']);
    assert.ok(!rows.some(r => r.key === 'inv:I6:L8'), 'its invoice line is out too');
    assert.ok(rows.some(r => r.key === 'inv:I6:L9'), 'the rest of that invoice stays');
  } finally { C.EXCLUDED_ACCOUNTS.devx = keep; }
});

test('the accounts left out at the user\'s request: Neddle\'s Interest Income (26 Dec 2026)', () => {
  assert.deepEqual(C.EXCLUDED_ACCOUNTS, { devx: {}, neddle: { '493266000000000492': 'Interest Income' }, saasjoy: {} });
  const K = require('../lib/compact');
  const accounts = [{ id: '493266000000000486', type: 'income' }, { id: '493266000000000492', type: 'income' }, { id: '493266000021583076', type: 'other_income' }, { id: 'x', type: 'fixed_asset' }];
  assert.deepEqual([...K.revenueAccountIds(accounts, C.excludedOf('neddle'))].sort(), ['493266000000000486', '493266000021583076']);
});

test('"up to date" only once every revenue journal is read; the status says how many are left', async () => {
  H.tempStore();
  const w = H.world();
  const zr = H.fakeZr(w);
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  // every journal detail takes a (pretend) 10 minutes: the first step runs out of time after one of them
  let t = 0;
  const realNow = Date.now, get = zr.get;
  zr.get = (org, p, ...a) => { if (/^\/journals\//.test(p)) t += 600000; return get(org, p, ...a); };
  Date.now = () => realNow() + t;
  try {
    const st1 = await sync.step('devx', { until: realNow() + 300000 });
    assert.equal(st1.remaining, 0, 'every invoice and credit note read');
    assert.ok(!st1.last_complete_at, 'not "up to date" while a journal is still to be read');
    assert.equal(st1.journals.done, false);
    assert.equal(st1.journals.pending, 1);
    const st2 = await sync.step('devx', { until: realNow() + t + 3600000 });
    assert.ok(st2.last_complete_at);
    assert.deepEqual([st2.journals.done, st2.journals.pending, st2.journals.journals, st2.journals.accounts], [true, 0, 2, 3]);
  } finally { Date.now = realNow; }
});

test('rows: dashboard edits — invoice-level fields on every line, line fields on one line, Final Seats recomputed unless edited', async () => {
  const { rowsOf } = await loaded();
  const ov = { 'inv:I1': { sector: { value: 'Information Technology (IT)', by: 'x' } }, 'inv:I1:L1': { seats_a: { value: 90 }, category: { value: 'Enterprise' } }, 'inv:I1:L2': { final_seats: { value: 3 } } };
  const rows = await rowsOf('devx', ov);
  const l1 = byKey(rows, 'inv:I1:L1'), l2 = byKey(rows, 'inv:I1:L2');
  assert.equal(l1.sector, 'Information Technology (IT)'); assert.equal(l2.sector, 'Information Technology (IT)');
  assert.equal(l1.seats_a, 90); assert.equal(l1.final_seats, 70, '90 − 20');
  assert.equal(l1.category, 'Enterprise');
  assert.equal(l2.final_seats, 3);
  assert.deepEqual(l1._ov.sort(), ['category', 'seats_a', 'sector']);
});

test('query: draft and void hidden by default, filters, search, sort, paging, totals (invoice totals once per invoice)', async () => {
  const { rowsOf } = await loaded();
  const all = [...await rowsOf('devx'), ...await rowsOf('neddle'), ...await rowsOf('saasjoy')];
  const q = R.query(all, { from: '2026-04-01', to: '2027-03-31', size: 10 });
  assert.ok(!q.all.some(r => ['draft', 'void'].includes(r.status_code)));
  assert.equal(q.status_counts.draft, 1); assert.equal(q.status_counts.void, 1);
  // invoice lines I1 (2) I2 (2) I5 (1) + N1 + S1 (2) + CN2 + 2 journal lines
  assert.equal(q.total, 11);
  assert.equal(q.totals.sub_total, 120000 + 100000 + 10000 + 80000 + 15000, 'each invoice once');
  assert.equal(q.totals.net_total, 100000 - 20000 + 20000 + 50000 - 5000 + 50000 + 10000 + 80000 + 15000 - 7000 + 30000 - 5000);
  assert.equal(R.query(all, { status: 'draft' }).total, 1);
  assert.equal(R.query(all, { types: 'jr' }).total, 2);
  assert.equal(R.query(all, { elim: 'YES' }).total, 3, 'I2 lines + N1');
  assert.equal(R.query(all, { q: 'mizuho' }).total, 2);
  assert.equal(R.query(all, { from: '2026-12-01', to: '2026-12-31' }).total, 4, 'I2 (2) + S1 (2)');
  const s = R.query(all, { sort: 'net_total', dir: 'desc', size: 10 });
  assert.equal(s.rows[0].net_total, 80000);
  assert.equal(s.pages, 2); assert.equal(R.query(all, { size: 10, page: 2 }).rows.length, 1);
});

test('a new financial year starts the copy afresh', async () => {
  H.tempStore();
  const w = H.world();
  const zr = H.fakeZr(w);
  let now = new Date('2026-12-25T06:30:00Z');
  const sync = SY.create({ zr, now: () => now, settings: FAST });
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.equal((await sync.loadCompany('devx')).status.invoices, 5);
  now = new Date('2027-04-02T06:30:00Z');
  await sync.step('devx', { until: Date.now() + 60000 });
  const d = await sync.loadCompany('devx');
  assert.equal(d.idx.fy, 'FY 2027-28');
  assert.equal(Object.keys(d.invoices).length, 0);
  assert.equal(Object.keys(d.journals).length, 0);
});

test('allocate: shares add up to the total exactly', () => {
  const s = R.allocate(100, [1, 1, 1]);
  assert.equal(Math.round(s.reduce((a, b) => a + b, 0) * 100), 10000);
  assert.deepEqual(R.allocate(0, [1, 2]), [0, 0]);
});

test('elimination rule matches the three group companies only', () => {
  for (const n of ['DEV ACCELERATOR LIMITED', 'Dev Accelerator Limited (formerly …)', 'NEDDLE AND THREAD DESIGNS LLP', 'Needle & Thread Designs LLP', 'Saasjoy Solutions Private Limited']) assert.ok(C.isGroupCustomer(n), n);
  for (const n of ['EEZILY NETWORK PRIVATE LIMITED', 'MIZUHO CAPSAVE FINANCE PRIVATE LIMITED', '']) assert.ok(!C.isGroupCustomer(n), n);
});

test('foreign currency: every amount in rupees at the document\'s exchange rate (Zoho\'s bcy totals where given)', () => {
  const K = require('../lib/compact');
  const d = H.invoice('F1', 'SJ/26-27/000040', '2026-08-01', 'paid', 'SENTECH PTY LTD', [H.line('FL1', 's_it', 'Sale of services', 1650, { tds: 165 }), H.line('FL2', 's_it', 'Sale of services', 350)], { withheld: 0 });
  Object.assign(d, { currency_code: 'AUD', exchange_rate: 94.77, bcy_sub_total: 189540, bcy_total: 189540 });
  const c = K.compactInvoice(d);
  assert.equal(c.currency, 'AUD');
  assert.deepEqual(c.lines.map(l => l.item_total), [156370.5, 33169.5]);
  assert.deepEqual(c.lines.map(l => l.fcy_item_total), [1650, 350]);
  assert.equal(c.lines[0].tds, 15637.05);
  assert.equal(c.sub_total, 189540); assert.equal(c.total, 189540);
  const n = H.creditnote('FC1', 'CN/26-27/00001', '2026-09-08', 'closed', 'SENTECH PTY LTD', [H.line('FCL1', 's_it', 'Sale of services', 5321)]);
  n.exchange_rate = 68.4369;
  assert.equal(K.compactCreditNote(n).lines[0].item_total, 364152.74);
  const j = K.compactJournal({ journal_id: 'FJ', entry_number: 'JR/1', journal_date: '2026-09-30', status: 'published', exchange_rate: 2, line_items: [{ line_id: 'a', account_id: 's_sales', debit_or_credit: 'credit', amount: 10 }, { line_id: 'b', account_id: 's_sales', debit_or_credit: 'credit', amount: 10, bcy_amount: 25 }] });
  assert.deepEqual(j.lines.map(l => l.amount), [20, 25]);
  const inr = K.compactInvoice(H.invoice('R1', 'X', '2026-08-01', 'paid', 'A', [H.line('RL', 'i', 'n', 1000)]));
  assert.equal(inr.lines[0].item_total, 1000); assert.equal(inr.currency, 'INR');
});

test('credit note with a discount on the whole note: its line before the discount (as printed and in Zoho\'s ledger), the discount given back in Discount', () => {
  const K = require('../lib/compact');
  // Zoho's own figures from a real note (26 Dec 2026): rate 7,51,632, item_total 4,76,632, discount 2,75,000 to the Discount account
  const cn = K.compactCreditNote({ creditnote_id: 'DC', creditnote_number: 'CN/26-27/GJ/0900', date: '2026-10-01', status: 'closed', discount_type: 'entity_level', discount_amount: 275000,
    sub_total: 751632, total: 514763, line_items: [{ line_item_id: 'dl', item_id: 'it_ms', name: 'Managed office Space', account_id: 'a_mgd', rate: 751632, quantity: 1, discount: 0,
      item_total: 476632, invoice_id: 'DI', invoice_item_id: 'il' }] });
  assert.deepEqual([cn.lines[0].item_total, cn.lines[0].discount, cn.discount_total], [751632, 275000, 275000]);
  const inv = K.compactInvoice({ invoice_id: 'DI', invoice_number: 'IN/26-27/GJ/0900', date: '2026-09-01', status: 'paid', customer_name: 'OMEGA LLP', discount_type: 'entity_level',
    discount_total: 275000, sub_total: 751632, total: 559675, line_items: [{ line_item_id: 'il', item_id: 'it_ms', name: 'Managed office Space', account_id: 'a_mgd', rate: 751632, quantity: 1, discount: 0, item_total: 751632 }] });
  const rows = R.buildCompanyRows('devx', { meta: {}, idx: { inv: { DI: { id: 'DI', status: 'paid' } } }, invoices: { DI: inv }, creditnotes: { DC: cn } });
  const r = rows.find(x => x.key === 'inv:DI:il');
  assert.deepEqual([r.item_total_c, r.cn_total_d, r.net_total, r.discount], [751632, 751632, 0, 0], 'fully credited: nothing left, the discount given back');
  // the same note against last year's invoice stands alone: − the line, − its discount
  const alone = R.buildCompanyRows('devx', { meta: {}, idx: { inv: {} }, invoices: {}, creditnotes: { DC: cn } }).find(x => x.kind === 'cn');
  assert.deepEqual([alone.cn_total_d, alone.net_total, alone.discount], [751632, -751632, -275000]);
  // a note without a discount is as Zoho gives it
  const plain = K.compactCreditNote({ creditnote_id: 'P', status: 'open', line_items: [{ line_item_id: 'p', rate: 100, quantity: 2, discount: 0, item_total: 200 }] });
  assert.deepEqual([plain.lines[0].item_total, plain.lines[0].discount], [200, 0]);
});
