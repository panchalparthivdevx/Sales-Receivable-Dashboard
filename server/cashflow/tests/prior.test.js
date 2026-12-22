'use strict';

// The combined months (22 Dec 2026) — the user: "add one whole tab for April 26 to Oct 26 (Combined Months)" in the Cashflow Summary,
// and "April 26 to Oct 26 before Nov 26 (Combined Months)" with the same columns as Nov-26 in Client Receivables, Rent Expense,
// Recurring Expense, Electricity Charges and Recurring AMC Expense. The block = the months of the opening month's financial year before
// it; its figures = its months added up; invoices are now read from April of that year; the "earlier" notices start before the block.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const IC = require('../lib/inflowConfig');
const IN = require('../lib/inflow');
const M = require('../lib/months');
const PD = require('../lib/period');
const SU = require('../lib/summary');

const TODAY = new Date('2026-12-21T06:30:00Z');   // 12:00 IST
const P = '2026-04..2026-10';

// ── Months and the adding up ────────────────────────────────────────────────

test('the block: the opening month\'s financial year before it; its key, label and months; adding cells and Monthly Billing up', () => {
  assert.deepEqual(M.priorOf('2026-11'), { key: P, from: '2026-04', to: '2026-10', months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'] });
  assert.equal(M.priorOf('2026-12').key, '2026-04..2026-11');
  assert.equal(M.priorOf('2027-02').key, '2026-04..2027-01', 'January and February are in the year that began in April');
  assert.equal(M.priorOf('2027-04'), null, 'April opens a year: nothing before it');
  assert.equal(M.priorOf('2026-05').key, '2026-04..2026-04');
  assert.equal(M.label(P), 'Apr-26 to Oct-26');
  assert.equal(M.longLabel(P), 'April 2026 to October 2026');
  assert.equal(M.label('2026-11'), 'Nov-26', 'months as before');
  for (const bad of ['2026-10..2026-04', '2026-01..2026-05', '2026-04-2026-10', '2026-04..2026-13', '', null]) assert.equal(M.isPeriod(bad), false, String(bad));
  assert.equal(IC.readFrom('2026-11'), '2026-04');
  assert.equal(IC.readFrom('2027-02'), '2026-04');
  assert.equal(IC.readFrom('2027-04'), '2027-04');
  // cells: numbers and counts added, lists joined, payment dates once each in order; a block with no month → nothing
  const cells = { '2026-05': { basic: 100.1, out: 0, n: 1, dates: ['2026-05-25'], invoices: ['a'] }, '2026-09': { basic: 200.2, out: 50, n: 2, dates: ['2026-10-05', '2026-05-25'], invoices: ['b', 'c'] }, '2026-11': { basic: 9, n: 1 } };
  PD.foldInto(cells, M.priorOf('2026-11'));
  assert.deepEqual(cells[P], { basic: 300.3, out: 50, n: 3, dates: ['2026-05-25', '2026-10-05'], invoices: ['a', 'b', 'c'] });
  assert.deepEqual(Object.keys(cells).sort(), ['2026-04..2026-10', '2026-11'], 'the single months of the block leave');
  const none = { '2026-11': { n: 1 } };
  PD.foldInto(none, M.priorOf('2026-11'));
  assert.deepEqual(Object.keys(none), ['2026-11']);
  // Monthly Billing: the months' own amounts added up, each month listed with how it was found
  const b = { '2026-04': { amount: 1000, src: 'default' }, '2026-06': { amount: 500.5, src: 'month' } };
  PD.foldBudgetInto(b, M.priorOf('2026-11'));
  assert.deepEqual(b[P], { amount: 1500.5, src: 'period', months: [{ month: '2026-04', amount: 1000, src: 'default' }, { month: '2026-06', amount: 500.5, src: 'month' }] });
});

test('the summary\'s typed columns over a block: its own amount plus those typed for a month or a block inside it (the opening month moved)', () => {
  const doc = { cells: { rent: {
    [P]: { a: { amount: 650000, by: 'P', at: 't' } },
    '2026-11': { a: { amount: 100000, by: 'P', at: 't' } },
    '2026-12': { a: { amount: 1, by: 'P', at: 't' } },
    '2026-03': { a: { amount: 7, by: 'P', at: 't' } },
  }, 'other:oi1': { [P]: { c: { amount: 300, by: 'P', at: 't' } } } } };
  const others = [{ id: 'oi1', name: 'Deposit refund', amounts: { '2026-06': 1000, '2026-11': 400 } }];
  let v = SU.buildSummary({ months: [P, '2026-11'], doc, others });
  const cell = (row, m) => v.rows.find(r => r.key === row).cells[m];
  assert.equal(cell('rent', P).a, 650000);
  assert.equal(cell('rent', P).within, undefined, 'only its own amount');
  assert.equal(cell('rent', P).set.a.amount, 650000, 'its own entry, with its history');
  assert.deepEqual([cell('other:oi1', P).b, cell('other:oi1', P).c, cell('other:oi1', P).bc], [1000, 300, 700], 'an Other Inflows line: its months\' amounts added up');
  // the opening month moved to Dec-26: the block is Apr-26 to Nov-26 and November's Budget is part of it
  const P2 = '2026-04..2026-11';
  v = SU.buildSummary({ months: [P2, '2026-12'], doc, others });
  assert.equal(cell('rent', P2).a, 750000);
  assert.deepEqual(cell('rent', P2).within, { a: [{ key: P, amount: 650000 }, { key: '2026-11', amount: 100000 }] });
  assert.equal(cell('rent', P2).set.a, undefined, 'nothing typed for this block itself yet');
  assert.equal(cell('rent', '2026-12').a, 1);
  assert.equal(cell('other:oi1', P2).b, 1400);
  // one branch: typed amounts are for the whole company
  assert.equal(SU.buildSummary({ months: [P], doc, branch: 'A' }).rows.find(r => r.key === 'rent').cells[P].a, null);
});

// ── A Zoho with invoices and bills from April ───────────────────────────────

function zInv({ id, date, cust, cname, bid, bname, sub, tax, tds = 0, paid = 0, cn = 0 }) {
  const total = sub + tax - tds, balance = total - paid - cn;
  return { invoice_id: id, invoice_number: `IN/${id}`, date, due_date: date, status: balance > 0 ? 'overdue' : 'paid', customer_id: cust, customer_name: cname, branch_id: bid, branch_name: bname,
    sub_total: sub, tax_total: tax, tds_amount: tds, adjustment: 0, total, balance, payment_made: paid, tax_amount_withheld: 0, credits_applied: cn, write_off_amount: 0,
    last_modified_time: `${date}T10:00:00+0530`, last_payment_date: '', cf_invoice_category: 'Managed Space', line_items: [{ item_id: '700', name: 'Managed office Space', item_total: sub }] };
}
function zoho() {
  const A = { cust: '1', cname: 'ACME LTD', bid: '11', bname: 'Amd_The First' }, W = { cust: '3', cname: 'WIDGETS PVT LTD', bid: '12', bname: 'Pun_Solitaire' };
  const invoices = [
    zInv({ id: '201', date: '2026-05-10', ...A, sub: 50000, tax: 9000, tds: 1000, paid: 58000 }),
    zInv({ id: '202', date: '2026-09-12', ...A, sub: 40000, tax: 7200, tds: 800, paid: 20000 }),
    zInv({ id: '203', date: '2026-10-20', ...W, sub: 10000, tax: 1800, cn: 1800 }),
    zInv({ id: '204', date: '2026-11-05', ...A, sub: 100000, tax: 18000, tds: 2000, paid: 70000 }),
    zInv({ id: '205', date: '2026-03-20', ...A, sub: 30000, tax: 0 }),                 // the year before: a notice only
  ];
  const payments = { 201: [{ payment_id: '501', date: '2026-05-25', amount: 58000 }], 202: [{ payment_id: '502', date: '2026-10-05', amount: 20000 }], 204: [{ payment_id: '503', date: '2026-11-20', amount: 70000 }] };
  const credits = { 203: [{ creditnote_id: '601', creditnotes_number: 'CN/1', credited_date: '2026-10-25', amount_applied: 1800 }] };
  const bankAccounts = IC.DEVX_BANK.map((r, i) => ({ account_id: `9${i}`, account_name: r.label, account_number: '', account_type: 'bank', is_active: true }));
  const factor = d => ({ '2026-03-31': 3, '2026-10-31': 1, '2026-11-30': 2 }[d] || 1);
  const bs = d => ({ balance_sheet: [{ name: 'Assets', account_transactions: [{ name: 'Current Assets', account_transactions: [{ name: 'Bank',
    account_transactions: IC.DEVX_BANK.map((r, i) => ({ name: r.label, account_id: `9${i}`, total: (i + 1) * 1000 * factor(d) })) }] }] }], page_context: { report_basis: 'Accrual' } });
  const calls = [];
  const LIST = ['invoice_id', 'invoice_number', 'date', 'due_date', 'status', 'customer_id', 'customer_name', 'branch_id', 'branch_name', 'total', 'balance', 'write_off_amount', 'last_modified_time', 'cf_invoice_category'];
  return {
    calls,
    errText: e => `Zoho: ${e.message}`,
    isGone: e => !!(e && e.response && e.response.status === 404),
    async get(org, p, params = {}) {
      let m;
      if ((m = /^\/invoices\/(\w+)$/.exec(p))) { calls.push(p); return { invoice: { ...invoices.find(i => i.invoice_id === m[1]) } }; }
      if ((m = /^\/invoices\/(\w+)\/payments$/.exec(p))) return { payments: payments[m[1]] || [] };
      if ((m = /^\/invoices\/(\w+)\/creditsapplied$/.exec(p))) return { credits: credits[m[1]] || [] };
      if (p === '/reports/balancesheet') { calls.push(`balancesheet ${params.to_date}`); return bs(params.to_date); }
      throw new Error(`unexpected GET ${p}`);
    },
    async list(org, p, key, params = {}, { onPage } = {}) {
      let rows;
      if (p === '/invoices') {
        rows = invoices.filter(i => (params.filter_by === 'Status.Unpaid' ? i.balance > 0 : true)).map(i => Object.fromEntries(LIST.map(f => [f, i[f]])));
        rows.sort((a, b) => b.date.localeCompare(a.date));
      } else if (p === '/bankaccounts') rows = bankAccounts;
      else rows = [];
      if (!onPage) return { rows, pages: 1, complete: true };
      for (let i = 0, pg = 1; ; i += 2, pg++) {                // pages of two rows, newest first
        if ((await onPage(rows.slice(i, i + 2), pg, {})) === false) return { rows: [], pages: pg, complete: false };
        if (i + 2 >= rows.length) return { rows: [], pages: pg, complete: true };
      }
    },
    async listBranches() { return [{ id: '11', name: 'Amd_The First', active: true }, { id: '12', name: 'Pun_Solitaire', active: true }]; },
  };
}
const line = (acc, amt, tax = 0) => ({ acc, an: H.COA.find(a => a.account_id === acc).account_name, d: '', amt, tax, tn: tax ? 'GST18' : '', tds: 0 });
function bill({ id, date, vid, vn, br, lines, tds = 0, pays = [] }) {
  const sub = lines.reduce((s, l) => s + l.amt, 0), tax = lines.reduce((s, l) => s + l.tax, 0), total = sub + tax - tds;
  const settled = pays.reduce((s, p) => s + p.amt, 0);
  return { id, no: `B-${id}`, date, due: date, status: 'open', vid, vn, br, ref: '', sub, tax, tds, total, bal: IN.r2(total - settled), adj: 0, lines,
    pays: pays.map((p, i) => ({ pid: `p${id}${i}`, no: `PAY-${id}`, date: p.date, apply: p.date, amt: p.amt, ref: '', mode: '' })), creds: [] };
}
const RENT = { vid: '801', vn: 'Landlord One', br: 'Amd_The First' };
const BILLS = [
  bill({ id: '30', date: '2026-02-01', ...RENT, lines: [line('a_rent_binori', 100000, 18000)], tds: 10000 }),                                     // last year, unpaid
  bill({ id: '31', date: '2026-06-01', ...RENT, lines: [line('a_rent_binori', 100000, 18000)], tds: 10000, pays: [{ date: '2026-06-07', amt: 108000 }] }),
  bill({ id: '32', date: '2026-10-01', ...RENT, lines: [line('a_rent_binori', 100000, 18000)], tds: 10000, pays: [{ date: '2026-11-03', amt: 50000 }] }),
  bill({ id: '33', date: '2026-11-01', ...RENT, lines: [line('a_rent_binori', 100000, 18000)], tds: 10000 }),
  bill({ id: '34', date: '2026-08-12', vid: '803', vn: 'Torrent Power', br: 'Amd_The First', lines: [line('a_el_first', 50000)] }),
];

async function app() {
  H.tempDirs();
  const COA = H.COA.map(a => ({ id: a.account_id, name: a.account_name, parent: a.parent_account_name, active: true }));
  await H.store.write('coa_devx', { at: new Date().toISOString(), rows: COA });
  const byM = {};
  for (const b of BILLS) (byM[b.date.slice(0, 7)] = byM[b.date.slice(0, 7)] || {})[b.id] = b;
  for (const [m, bills] of Object.entries(byM)) await H.store.write(`bd_devx_${m}`, { bills });
  await H.store.write('bdi_devx', { months: Object.keys(byM).sort(), vc: {}, vm: {} });
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'mgmt', name: 'Mgmt View', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: {} } } },
    { id: '3', username: 'plan', name: 'Planner P', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: { cf_plan: true } } } },
    { id: '4', username: 'none', name: 'No Access', role: 'user', active: true, permissions: {} },
  ];
  const zr = zoho();
  const ctx = router.init({ zr, readSynced: async () => null, loadUsers: async () => USERS, now: () => TODAY, log: { error() {} } });
  const st = await ctx.inflow.step('devx', { until: Date.now() + 60000 });
  const a = express(); a.use(express.json());
  a.use('/api/cashflow', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cashflow`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { zr, ctx, st, call, base, close: () => server.close() };
}
const client = (v, name) => v.groups.flatMap(g => g.clients).find(c => c.zoho_cname === name);
const reg = (v, owner) => v.tables.flatMap(t => t.rows).find(r => r.owner === owner);
const srow = (v, key) => v.rows.find(r => r.key === key);

test('API: invoices read from April; Client Receivables\' block = its months added up (Monthly Billing, Difference, the seven columns); notices before April', async () => {
  const { zr, ctx, st, call, close } = await app();
  try {
    assert.equal(st.window, '2026-04-01', 'the reading starts in April of the opening month\'s year');
    assert.deepEqual(st.errors, []);
    assert.deepEqual((await ctx.inflow.loadInvoices('devx')).map(i => i.id).sort(), ['201', '202', '203', '204'], 'the March invoice is not read in detail');
    assert.ok(!zr.calls.includes('/invoices/205'));
    assert.equal((await ctx.inflow.loadIndex('devx')).pre.rows.map(r => r.invoice_number).join(), 'IN/205');
    assert.ok(zr.calls.includes('balancesheet 2026-10-31'), 'the bank balance is still the opening of the opening month');
    assert.equal((await call('2', 'GET', '/meta')).body.inflow.read_from, '2026-04');
    // a Monthly Billing from April (the user's terms) → every month of the block has it
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_amount: 50000, agreement_start: '2026-04-01', item_id: '700', item_name: 'Managed office Space', zoho_cname: 'ACME LTD' })).status, 200);
    const v = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1')).body;
    assert.deepEqual(v.prior, { key: P, from: '2026-04', to: '2026-10', months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'] });
    assert.equal(v.months[0], '2026-11', 'the months shown are as before');
    assert.equal(v.first_month, '2026-04');
    assert.equal(v.window_start, '2026-04');
    const acme = client(v, 'ACME LTD');
    const x = acme.cells[P];
    // 201: gross 59,000 (basic 50,000), TDS 1,000, paid 58,000; 202: gross 47,200 (basic 40,000), TDS 800, paid 20,000 on 5 Oct
    assert.deepEqual([x.basic, x.inv, x.tds, x.rec, x.received, x.out, x.n], [90000, 106200, 1800, 104400, 78000, 26400, 2]);
    assert.deepEqual(x.dates, ['2026-05-25', '2026-10-05']);
    assert.deepEqual(x.invoices.sort(), ['devx:201', 'devx:202']);
    assert.equal(acme.cells['2026-05'], undefined, 'no single months of the block in the view');
    assert.deepEqual([acme.budget[P].amount, acme.budget[P].src, acme.budget[P].months.length], [350000, 'period', 7], 'Monthly Billing: 7 months × 50,000');
    assert.equal(acme.contracts[0].budget[P].amount, 350000);
    assert.equal(acme.contracts[0].cells[P].amt, 90000, 'the item\'s own invoice lines, added up');
    assert.equal(acme.budget['2026-11'].amount, 50000);
    assert.equal(acme.cells['2026-11'].out, 46000, 'November as before');
    const wid = client(v, 'WIDGETS PVT LTD');
    assert.deepEqual([wid.cells[P].rec, wid.cells[P].credits, wid.cells[P].out], [11800, 1800, 10000]);
    const g = v.groups.find(z => z.key === 'regular');
    assert.deepEqual([g.totals[P].out, g.totals[P].basic, g.totals[P].budget], [36400, 100000, 350000], 'the section total of the block');
    // the block's invoices are not in the view (kept small); November's are
    assert.equal(v.invoices['devx:201'], undefined);
    assert.ok(v.invoices['devx:204']);
    // only the March invoice is "before the months shown" now
    assert.deepEqual([v.notices.earlier.count, v.notices.earlier.out], [1, 30000]);
    // as of 30 Sep: the 5 Oct payment not made yet, the credit note of 25 Oct not given, the October invoice not issued
    const h = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1&as_of=2026-09-30')).body;
    assert.deepEqual([client(h, 'ACME LTD').cells[P].received, client(h, 'ACME LTD').cells[P].out], [58000, 46400]);
    assert.equal(client(h, 'WIDGETS PVT LTD'), undefined, 'its only invoice not issued yet: the client is not listed');
    // opening month Dec-26: the block is Apr-26 to Nov-26
    const d = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1&from=2026-12')).body;
    assert.equal(d.prior.key, '2026-04..2026-11');
    assert.equal(client(d, 'ACME LTD').cells['2026-04..2026-11'].out, 26400 + 46000);
  } finally { close(); }
});

test('API: the invoices behind a block figure, asked for when clicked; rights and checks; a Difference comment on the block', async () => {
  const { call, close } = await app();
  try {
    const v = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1')).body;
    const keys = client(v, 'ACME LTD').cells[P].invoices;
    const r = await call('2', 'POST', '/inflow/invoices', { keys });
    assert.equal(r.status, 200, 'everyone who sees the module');
    assert.deepEqual(Object.keys(r.body.invoices).sort(), ['devx:201', 'devx:202']);
    const e = r.body.invoices['devx:202'];
    assert.deepEqual([e.no, e.date, e.cname, e.cat, e.row, e.at.basic, e.at.rec, e.at.received, e.at.out, e.diff], ['IN/202', '2026-09-12', 'ACME LTD', 'Managed Space', 'devx:z:1:11', 40000, 46400, 20000, 26400, 0]);
    assert.deepEqual(e.lines, [{ id: '700', name: 'Managed office Space', amt: 40000 }]);
    // as of a date, as on the view
    const h = await call('2', 'POST', '/inflow/invoices', { keys, as_of: '2026-09-30' });
    assert.deepEqual([h.body.invoices['devx:202'].at.received, h.body.invoices['devx:202'].diff], [0, null]);
    assert.equal((await call('4', 'POST', '/inflow/invoices', { keys })).status, 403, 'no access to the module');
    assert.equal((await call('2', 'POST', '/inflow/invoices', { keys: 'devx:201' })).status, 400);
    assert.equal((await call('2', 'POST', '/inflow/invoices', { keys: ['devx:../x'] })).status, 400);
    assert.equal((await call('2', 'POST', '/inflow/invoices', { keys: ['neddle:201'] })).status, 400, 'a company the module does not read');
    assert.deepEqual((await call('2', 'POST', '/inflow/invoices', { keys: ['devx:999'] })).body.invoices, {}, 'unknown invoices: nothing');
    // a comment on the block's Difference (client row), kept under the block's key
    const put = body => call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}/diff-notes`, { company: 'devx', zoho_cname: 'ACME LTD', ...body });
    assert.equal((await put({ month: P, text: 'April–October billed below contract' })).status, 200);
    assert.equal((await put({ month: '2026-10..2026-04', text: 'x' })).status, 400);
    const c = client((await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1')).body, 'ACME LTD');
    assert.equal(c.diff_notes[P].text, 'April–October billed below contract');
    assert.ok(c.history.some(x => x.field === 'Difference comment Apr-26 to Oct-26'), 'in the client\'s history with the block\'s name');
  } finally { close(); }
});

test('API: the registers\' block (Rent, Electricity) and the Cashflow Summary\'s — equal to the tabs; bank at 1 April; Budget (A) typed for the block', async () => {
  const { zr, call, base, close } = await app();
  try {
    // Rent: a monthly amount from the beginning → 7 × 1,00,000 in the block
    const r0 = (await call('2', 'GET', '/rent/view?company=devx')).body;
    const l0 = reg(r0, 'Landlord One');
    assert.equal((await call('3', 'PUT', `/rent/rows/${l0.id}`, { company: 'devx', line: { kind: l0.kind, vid: l0.vid, owner: l0.owner, branch: l0.branch_auto, office_auto: l0.office_auto }, fields: { monthly_amount: 100000 } })).status, 200);
    const rent = (await call('2', 'GET', '/rent/view?company=devx')).body;
    assert.equal(rent.prior.key, P);
    assert.equal(rent.first_month, '2026-04');
    const l = reg(rent, 'Landlord One');
    const x = l.cells[P];
    // June: paid in full; October: 50,000 paid on 3 Nov (counts today) — each 1,18,000 less TDS 10,000
    assert.deepEqual([x.basic, x.inv, x.tds, x.rec, x.received, x.out, x.n], [200000, 236000, 20000, 216000, 158000, 58000, 2]);
    assert.deepEqual(x.dates, ['2026-06-07', '2026-11-03']);
    assert.deepEqual([l.budget[P].amount, l.budget[P].src], [700000, 'period']);
    assert.equal(l.cells['2026-11'].out, 108000, 'November as before');
    assert.equal(rent.tables[0].totals[P].out, 58000);
    assert.equal(rent.tables[0].totals[P].budget, 700000);
    assert.deepEqual([rent.notices.earlier.rent.count, rent.notices.earlier.rent.out], [1, 108000], 'only the February bill is "before the months shown"');
    assert.ok(rent.bills['devx:31:rent:'], 'the block\'s bills are in the drill-downs');
    const asof = (await call('2', 'GET', '/rent/view?company=devx&as_of=2026-10-31')).body;
    assert.deepEqual([reg(asof, 'Landlord One').cells[P].received, reg(asof, 'Landlord One').cells[P].out], [108000, 108000], 'the 3 Nov payment not yet made');
    // Electricity: a line with bills only in the block shows
    const el = (await call('2', 'GET', '/elec/view?company=devx')).body;
    assert.deepEqual([reg(el, 'Torrent Power').cells[P].basic, reg(el, 'Torrent Power').cells[P].out], [50000, 50000]);
    // its vendor list names the block as the line's latest bills
    const book = XLSX.read(Buffer.from(await (await fetch(`${base}/elec/list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer()), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: true, defval: '' });
    assert.ok(rows.find(rw => rw.includes('Torrent Power')).some(c => /^Apr-26 to Oct-26: /.test(String(c))), 'Apr-26 to Oct-26 in the list');

    // the summary: the block first, its figures equal to each tab's block
    const v = (await call('2', 'GET', '/summary/view?company=devx')).body;
    assert.deepEqual([v.prior.key, v.first_month, v.months[0]], [P, '2026-04', '2026-11']);
    assert.equal(v.bank_as_of[P], '2026-03-31');
    assert.ok(zr.calls.includes('balancesheet 2026-03-31'));
    const nov = srow(v, 'bank_current').cells['2026-11'].b;
    assert.equal(srow(v, 'bank_current').cells[P].b, nov * 3, 'the opening of April (Zoho\'s 31 March closing)');
    assert.deepEqual([srow(v, 'rec_regular').cells[P].b, srow(v, 'rec_regular').cells[P].c, srow(v, 'rec_regular').cells[P].bc], [114400, 78000, 36400]);
    const iv = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1')).body;
    for (const g of iv.groups) assert.equal(srow(v, `rec_${g.key}`).cells[P].bc ?? 0, g.totals[P].out, g.key);
    assert.deepEqual([srow(v, 'rent').cells[P].b, srow(v, 'rent').cells[P].c, srow(v, 'rent').cells[P].bc], [216000, 158000, 58000]);
    assert.equal(srow(v, 'electricity').cells[P].bc, 50000);
    assert.equal(v.totals.out[P].b, 216000 + 50000);
    assert.equal(v.totals.net[P].bc, IN.r2(v.totals.in[P].bc - v.totals.out[P].bc));
    assert.deepEqual(v.notices.earlier.map(e => [e.row, e.count, e.out]), [['rec_regular', 1, 30000], ['rent', 1, 108000]], 'notices: before April only');

    // Budget (A) typed for the block as a whole, with its history; a block that is not one is refused
    const put = body => call('3', 'PUT', '/summary/cells', { company: 'devx', row: 'rent', field: 'a', ...body });
    assert.equal((await call('2', 'PUT', '/summary/cells', { company: 'devx', row: 'rent', field: 'a', month: P, amount: 1 })).status, 403);
    assert.equal((await put({ month: P, amount: 600000 })).status, 200);
    assert.equal((await put({ month: P, amount: '6,50,000' })).status, 200);
    assert.equal((await put({ month: '2026-11', amount: 100000 })).status, 200);
    for (const bad of ['2026-10..2026-04', '2026-01..2026-05', 'Apr-Oct']) assert.equal((await put({ month: bad, amount: 1 })).status, 400, bad);
    let s = (await call('2', 'GET', '/summary/view?company=devx')).body;
    let c = srow(s, 'rent').cells[P];
    assert.deepEqual([c.a, c.ab, c.set.a.earlier.map(e => e.amount)], [650000, 650000 - 158000, [600000]]);
    assert.equal(srow(s, 'rent').cells['2026-11'].a, 100000);
    const log = (await call('1', 'GET', '/audit?month=2026-12')).body.entries;
    assert.ok(log.some(e => e.action === 'summary_amount_changed' && /Rent Payables · Apr-26 to Oct-26 · Budget Amt\. \(A\): 600000 → 650000/.test(e.detail)));
    // opening month Dec-26: the block Apr-26 to Nov-26 carries both, and says so
    s = (await call('2', 'GET', '/summary/view?company=devx&from=2026-12')).body;
    c = srow(s, 'rent').cells['2026-04..2026-11'];
    assert.equal(c.a, 750000);
    assert.deepEqual(c.within.a.map(w => w.key), [P, '2026-11']);
    assert.equal(c.b, 216000 + 108000);
  } finally { close(); }
});
