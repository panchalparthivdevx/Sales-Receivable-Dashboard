'use strict';

// Cashflow Summary in the user's "Cashflow Summery.xlsx" format (21 Dec 2026): every month Budget (A) | Actual (B) | Paid (C) | (A) − (C) |
// (B) − (C). The user's choices: (B) = amount less TDS, so (B) − (C) = each tab's Outstanding; Budget for the whole company only (a branch
// chosen → blank); rows without a tab yet carry the Budget only; bank balances: (B) = the month's opening balance, (C) = 0, both balance
// columns = the bank balance (the format's own notes). Typed amounts keep the earlier ones with date and name.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const H = require('./helpers');
const IC = require('../lib/inflowConfig');
const IN = require('../lib/inflow');
const SU = require('../lib/summary');

// ── The pure parts ──────────────────────────────────────────────────────────

test('typed amounts: who types what; a change keeps the earlier amount with date and name (newest first, ten kept); cleared stays in history', () => {
  assert.deepEqual(SU.typedOf('rent'), ['a']);
  assert.deepEqual(SU.typedOf('bank_current'), ['a']);
  assert.deepEqual(SU.typedOf('other:oi123'), ['a', 'c']);
  assert.deepEqual(SU.typedOf('custom:co123'), ['a', 'b', 'c']);
  assert.deepEqual(SU.typedOf('nonsense'), []);
  assert.deepEqual(SU.typedOf('other:../x'), [], 'ids are checked');
  const e1 = SU.setTyped(null, 100000, 'Planner P', '2026-12-01T10:00:00Z');
  assert.deepEqual(e1, { amount: 100000, by: 'Planner P', at: '2026-12-01T10:00:00Z', earlier: [] });
  assert.equal(SU.setTyped(e1, 100000, 'X', 'later'), null, 'the same amount is no change');
  const e2 = SU.setTyped(e1, 120000, 'Admin A', '2026-12-05T10:00:00Z');
  assert.deepEqual(e2.earlier, [{ amount: 100000, by: 'Planner P', at: '2026-12-01T10:00:00Z' }]);
  const e3 = SU.setTyped(e2, null, 'Admin A', '2026-12-06T10:00:00Z');
  assert.equal(e3.amount, null);
  assert.deepEqual(e3.earlier.map(x => x.amount), [120000, 100000]);
  const e4 = SU.setTyped(e3, 90000, 'Admin A', '2026-12-07T10:00:00Z');
  assert.deepEqual(e4.earlier.map(x => x.amount), [null, 120000, 100000], 'the clearing is part of the history');
  let e = e4;
  for (let i = 1; i <= 15; i++) e = SU.setTyped(e, 1000 * i, 'A', `t${i}`);
  assert.equal(e.earlier.length, 10);
  assert.equal(e.earlier[0].amount, 14000);
});

const bankAt = (cur, esc) => ({ current: { total: cur, count: 2, attention: [], incomplete: false }, escrow: { total: esc, count: 1, attention: [], incomplete: false } });
function inputs() {
  return {
    months: ['2026-11', '2026-12', '2027-01'],
    bank: { '2026-11': bankAt(100, 50), '2026-12': bankAt(120, -10) },
    groups: [
      { key: 'regular', clients: [
        { branch: 'A', cells: { '2026-11': { rec: 1000, credits: 100, wo: 0, received: 400, n: 1 } } },
        { branch: 'B', cells: { '2026-11': { rec: 500, credits: 0, wo: 50, received: 0, n: 2 } } },
      ] },
      { key: 'intercompany', clients: [{ branch: 'A', cells: { '2026-12': { rec: 0, credits: 0, wo: 0, received: 0, n: 1 } } }] },
      { key: 'other', clients: [] },
    ],
    registers: {
      rent: [{ rows: [{ branch: 'A', cells: { '2026-11': { rec: 2000, credits: 0, received: 2000, n: 1 } } }] },
        { rows: [{ branch: 'B', cells: { '2026-12': { rec: 300, credits: 20, received: 0, n: 1 } } }] }],     // the CAM table
      brokerage: [{ rows: [{ branch: 'B', cells: { '2026-11': { rec: 900, credits: 0, received: 0, n: 1 } } }] }],
    },
    others: [{ id: 'oi1', name: 'Expected Deposit Refund', amounts: { '2027-01': 5000 } }],
    doc: {
      cells: {
        rent: { '2026-11': { a: { amount: 2500, by: 'P', at: 't2', earlier: [{ amount: 2400, by: 'P', at: 't1' }] } } },
        bank_current: { '2026-11': { a: { amount: 90, by: 'P', at: 't' } }, '2027-01': { a: { amount: 150, by: 'P', at: 't' } } },
        gst: { '2026-12': { a: { amount: 400, by: 'P', at: 't' } } },
        'other:oi1': { '2027-01': { c: { amount: 1000, by: 'P', at: 't' } } },
        'custom:co1': { '2026-12': { a: { amount: 700, by: 'P', at: 't' }, b: { amount: 600, by: 'P', at: 't' }, c: { amount: 100, by: 'P', at: 't' } } },
        'custom:co2': { '2026-12': { a: { amount: 5, by: 'P', at: 't' } } },
      },
      rows: { co1: { id: 'co1', side: 'out', name: 'Office Furniture Payables', created_at: '2026-12-02' }, co2: { id: 'co2', side: 'out', name: 'Removed', created_at: '2026-12-01', deleted: true } },
    },
  };
}
const cellOf = (v, row, m) => v.rows.find(r => r.key === row).cells[m];
const pick = c => ({ a: c.a, b: c.b, c: c.c, ab: c.ab, bc: c.bc });

test('the summary: rows in the format\'s order; bank, receivables, registers (Rent with CAM), no-tab rows, other inflows, added lines; totals and net', () => {
  const v = SU.buildSummary(inputs());
  assert.deepEqual(v.rows.filter(r => r.side === 'in').map(r => r.label), ['Bank Balance in Current Accounts', 'Bank Balance in ESCROW Accounts', 'Client Receivables',
    'Client Receivables (Inter Company)', 'Client Receivables (Other)', 'Expected Deposit Refund']);
  assert.deepEqual(v.rows.filter(r => r.side === 'out').map(r => r.label), ['Rent Payables', 'Electricity Payables', 'Salary & Wages Payables', 'Property Tax Payables',
    'Brokerage Charges Payables', 'General Consultancy Charges Payables', 'Recurring Expenses Payables', 'Recurring AMC Payables', 'Repairs & Maintenance Payables',
    'Loan EMI Payables', 'GST Payables', 'TDS Payables', 'PF, ESIC & PT Payables', 'Employees Reimbursement Payables', 'Ronak Payables', 'Petty Cash Payables',
    'Other Deposits Refunds', 'Marketing Expense Payables', 'Payables to Inter Company', 'Security Deposit Payable to Developer', 'Office Furniture Payables'], 'a removed line is not shown');
  // bank: (B) the opening balance, (C) 0, both balance columns = the bank balance; a month not begun: no bank figure
  assert.deepEqual(pick(cellOf(v, 'bank_current', '2026-11')), { a: 90, b: 100, c: 0, ab: 100, bc: 100 });
  assert.deepEqual(pick(cellOf(v, 'bank_escrow', '2026-12')), { a: null, b: -10, c: 0, ab: -10, bc: -10 }, 'a negative balance is a balance');
  assert.deepEqual(pick(cellOf(v, 'bank_current', '2027-01')), { a: 150, b: null, c: null, ab: null, bc: null });
  // receivables: (B) = after TDS less credit notes and write-offs; (B) − (C) = outstanding
  assert.deepEqual(pick(cellOf(v, 'rec_regular', '2026-11')), { a: null, b: 1350, c: 400, ab: null, bc: 950 });
  assert.deepEqual(pick(cellOf(v, 'rec_intercompany', '2026-12')), { a: null, b: 0, c: 0, ab: null, bc: 0 }, 'a month with invoices, all settled: ₹0, not blank');
  assert.equal(cellOf(v, 'rec_other', '2026-11').b, null);
  // registers: Rent includes the CAM table; vendor credits come off (B)
  assert.deepEqual(pick(cellOf(v, 'rent', '2026-11')), { a: 2500, b: 2000, c: 2000, ab: 500, bc: 0 });
  assert.deepEqual(cellOf(v, 'rent', '2026-11').set.a.earlier, [{ amount: 2400, by: 'P', at: 't1' }], 'the earlier amount for reference');
  assert.deepEqual(pick(cellOf(v, 'rent', '2026-12')), { a: null, b: 280, c: 0, ab: null, bc: 280 });
  assert.equal(cellOf(v, 'brokerage', '2026-11').b, 900);
  assert.equal(cellOf(v, 'electricity', '2026-11').b, null, 'no bills → blank');
  // no tab yet: the Budget only; (A) − (C) = the Budget
  assert.deepEqual(pick(cellOf(v, 'gst', '2026-12')), { a: 400, b: null, c: null, ab: 400, bc: null });
  assert.deepEqual(v.rows.find(r => r.key === 'property_tax').pending, 'Property Tax');
  // an Other Inflows line: (B) its amount, (C) typed
  assert.deepEqual(pick(cellOf(v, 'other:oi1', '2027-01')), { a: null, b: 5000, c: 1000, ab: null, bc: 4000 });
  // an added outflow line: all three typed
  assert.deepEqual(pick(cellOf(v, 'custom:co1', '2026-12')), { a: 700, b: 600, c: 100, ab: 600, bc: 500 });
  // totals
  assert.deepEqual(v.totals.in['2026-11'], { a: 90, b: 100 + 50 + 1350, c: 400, ab: 100 + 50, bc: 100 + 50 + 950 });
  assert.deepEqual(v.totals.out['2026-11'], { a: 2500, b: 2000 + 900, c: 2000, ab: 500, bc: 900 });
  assert.deepEqual(v.totals.net['2026-11'], { a: 90 - 2500, b: 1500 - 2900, c: 400 - 2000, ab: 150 - 500, bc: 1100 - 900 });
  assert.deepEqual(v.totals.out['2027-01'], { a: null, b: null, c: null, ab: null, bc: null }, 'nothing at all → blank, not ₹0');
  assert.equal(v.totals.net['2027-01'].b, 5000);
  assert.deepEqual(v.branches, ['A', 'B']);
});

test('the summary for one branch: no Budget (whole company), no bank, no typed lines; receivables and registers of that branch only', () => {
  const v = SU.buildSummary({ ...inputs(), branch: 'A' });
  assert.deepEqual(pick(cellOf(v, 'bank_current', '2026-11')), { a: null, b: null, c: null, ab: null, bc: null });
  assert.deepEqual(pick(cellOf(v, 'rec_regular', '2026-11')), { a: null, b: 900, c: 400, ab: null, bc: 500 });
  assert.deepEqual(pick(cellOf(v, 'rent', '2026-11')), { a: null, b: 2000, c: 2000, ab: null, bc: 0 });
  assert.equal(cellOf(v, 'rent', '2026-12').b, null, 'the CAM bill is at branch B');
  assert.equal(cellOf(v, 'brokerage', '2026-11').b, null);
  assert.deepEqual(cellOf(v, 'rent', '2026-11').set, {}, 'no typed amounts or history shown for a branch');
  assert.equal(cellOf(v, 'other:oi1', '2027-01').b, null);
  assert.equal(cellOf(v, 'custom:co1', '2026-12').b, null);
  assert.equal(v.totals.in['2026-11'].a, null);
});

test('a bank month whose accounts could not be read: blank and flagged, never a false ₹0', () => {
  const i = inputs();
  i.bank['2026-12'] = { current: { total: 0, count: 2, attention: ['ICICI 4485', 'ICICI 5672'], incomplete: true }, escrow: { total: 5, count: 2, attention: ['Jio'], incomplete: true } };
  const v = SU.buildSummary(i);
  const c = cellOf(v, 'bank_current', '2026-12');
  assert.deepEqual([c.b, c.incomplete, c.attention], [null, true, ['ICICI 4485', 'ICICI 5672']]);
  const e = cellOf(v, 'bank_escrow', '2026-12');
  assert.deepEqual([e.b, e.incomplete], [5, true], 'one of two read: the balance, flagged');
});

// ── The API, on a small Zoho and a small bill store ──────────────────────────

const TODAY = new Date('2026-12-21T06:30:00Z');
function zInv({ id, date, cust, cname, bid, bname, sub, tax, tds = 0, paid = 0, cn = 0 }) {
  const total = sub + tax - tds, balance = total - paid - cn;
  return { invoice_id: id, invoice_number: `IN/${id}`, date, due_date: date, status: balance > 0 ? 'overdue' : 'paid', customer_id: cust, customer_name: cname, branch_id: bid, branch_name: bname,
    sub_total: sub, tax_total: tax, tds_amount: tds, adjustment: 0, total, balance, payment_made: paid, tax_amount_withheld: 0, credits_applied: cn, write_off_amount: 0,
    last_modified_time: `${date}T10:00:00+0530`, last_payment_date: '', cf_invoice_category: 'Co-working Space', line_items: [] };
}
function zoho() {
  const invoices = [
    zInv({ id: '101', date: '2026-11-05', cust: '1', cname: 'ACME LTD', bid: '11', bname: 'Amd_The First', sub: 100000, tax: 18000, tds: 2000, paid: 70000 }),
    zInv({ id: '102', date: '2026-11-10', cust: '2', cname: 'NEDDLE AND THREAD DESIGNS LLP', bid: '11', bname: 'Amd_The First', sub: 20000, tax: 3600 }),
    zInv({ id: '105', date: '2026-12-15', cust: '3', cname: 'WIDGETS PVT LTD', bid: '12', bname: 'Pun_Solitaire', sub: 10000, tax: 1800, paid: 5000, cn: 1800 }),
  ];
  const payments = { 101: [{ payment_id: '501', date: '2026-11-20', amount: 70000 }], 105: [{ payment_id: '502', date: '2026-12-16', amount: 5000 }] };
  const credits = { 105: [{ creditnote_id: '601', creditnotes_number: 'CN/1', credited_date: '2026-12-17', amount_applied: 1800 }] };
  const bankAccounts = IC.DEVX_BANK.map((r, i) => ({ account_id: `9${i}`, account_name: r.label, account_number: '', account_type: 'bank', is_active: true }));
  // a different balance at each month end: 31 Oct ×1, 30 Nov ×2
  const bs = d => ({ balance_sheet: [{ name: 'Assets', account_transactions: [{ name: 'Current Assets', account_transactions: [{ name: 'Bank',
    account_transactions: IC.DEVX_BANK.map((r, i) => ({ name: r.label, account_id: `9${i}`, total: (i + 1) * 1000 * (d === '2026-11-30' ? 2 : 1) })) }] }] }], page_context: { report_basis: 'Accrual' } });
  const calls = [];
  const LIST = ['invoice_id', 'invoice_number', 'date', 'due_date', 'status', 'customer_id', 'customer_name', 'branch_id', 'branch_name', 'total', 'balance', 'write_off_amount', 'last_modified_time', 'cf_invoice_category'];
  return {
    calls,
    errText: e => `Zoho: ${e.message}`,
    isGone: e => !!(e && e.response && e.response.status === 404),
    async get(org, p, params = {}) {
      let m;
      if ((m = /^\/invoices\/(\w+)$/.exec(p))) return { invoice: { ...invoices.find(i => i.invoice_id === m[1]) } };
      if ((m = /^\/invoices\/(\w+)\/payments$/.exec(p))) return { payments: payments[m[1]] || [] };
      if ((m = /^\/invoices\/(\w+)\/creditsapplied$/.exec(p))) return { credits: credits[m[1]] || [] };
      if (p === '/reports/balancesheet') { calls.push(`balancesheet ${params.to_date}`); return bs(params.to_date); }
      throw new Error(`unexpected GET ${p}`);
    },
    async list(org, p, key, params = {}, { onPage } = {}) {
      let rows;
      if (p === '/invoices') rows = invoices.filter(i => (params.filter_by === 'Status.Unpaid' ? i.balance > 0 : true)).map(i => Object.fromEntries(LIST.map(f => [f, i[f]])));
      else if (p === '/bankaccounts') rows = bankAccounts;
      else rows = [];
      if (!onPage) return { rows, pages: 1, complete: true };
      await onPage(rows, 1, {});
      return { rows: [], pages: 1, complete: true };
    },
    async listBranches() { return [{ id: '11', name: 'Amd_The First', active: true }, { id: '12', name: 'Pun_Solitaire', active: true }]; },
  };
}
const line = (acc, amt, tax = 0) => ({ acc, an: H.COA.find(a => a.account_id === acc).account_name, d: '', amt, tax, tn: tax ? 'GST18' : '', tds: 0 });
function bill({ id, date, vid, vn, br, lines, tds = 0, pays = [], creds = [] }) {
  const sub = lines.reduce((s, l) => s + l.amt, 0), tax = lines.reduce((s, l) => s + l.tax, 0), total = sub + tax - tds;
  const settled = pays.reduce((s, p) => s + p.amt, 0) + creds.reduce((s, c) => s + c.amt, 0);
  return { id, no: `B-${id}`, date, due: date, status: 'open', vid, vn, br, ref: '', sub, tax, tds, total, bal: IN.r2(total - settled), adj: 0, lines,
    pays: pays.map((p, i) => ({ pid: `p${id}${i}`, no: `PAY-${id}`, date: p.date, apply: p.date, amt: p.amt, ref: '', mode: '' })), creds: creds.map(c => ({ no: `VC-${id}`, date: c.date, amt: c.amt })) };
}
const BILLS = [
  bill({ id: '21', date: '2026-11-01', vid: '801', vn: 'Landlord One', br: 'Amd_The First', lines: [line('a_rent_binori', 100000, 18000)], tds: 10000, pays: [{ date: '2026-11-07', amt: 60000 }] }),
  bill({ id: '22', date: '2026-12-01', vid: '802', vn: 'Society CAM', br: 'Pun_Solitaire', lines: [line('a_pm', 20000, 3600)], tds: 400, creds: [{ date: '2026-12-05', amt: 3200 }] }),
  bill({ id: '23', date: '2026-11-12', vid: '803', vn: 'Torrent Power', br: 'Amd_The First', lines: [line('a_el_first', 50000)], pays: [{ date: '2026-11-15', amt: 50000 }] }),
  bill({ id: '24', date: '2026-11-18', vid: '804', vn: 'Prime Brokers', br: 'Pun_Solitaire', lines: [line('a_brk_amd1', 40000, 7200)], tds: 2000 }),
  bill({ id: '25', date: '2026-11-25', vid: '805', vn: 'Updater Services', br: 'Amd_The First', lines: [line('a_hk_binori', 30000, 5400)], tds: 600, pays: [{ date: '2026-12-10', amt: 20000 }] }),
  bill({ id: '26', date: '2026-12-03', vid: '806', vn: 'Daikin', br: 'Pun_Solitaire', lines: [line('a_amc', 15000, 2700)], tds: 300 }),
  bill({ id: '27', date: '2026-11-20', vid: '807', vn: 'Shree Stationers', br: 'Amd_The First', lines: [line('a_stat', 9000, 1620)] }),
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
  ];
  const zr = zoho();
  const ctx = router.init({ zr, readSynced: async () => null, loadUsers: async () => USERS, now: () => TODAY, log: { error() {} } });
  await ctx.inflow.step('devx', { until: Date.now() + 60000 });
  const a = express(); a.use(express.json());
  a.use('/api/cashflow', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cashflow`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { zr, call, close: () => server.close() };
}
const sview = async (call, q = '') => (await call('2', 'GET', `/summary/view?company=devx${q}`)).body;
const rowOf = (v, key) => v.rows.find(r => r.key === key);
const tabOut = (v, m) => IN.r2(v.tables.reduce((s, t) => s + ((t.totals[m] || {}).out || 0), 0));

test('API: the summary agrees with every tab — (B) − (C) = the tab\'s Outstanding; bank at each month\'s opening; the format\'s 25 rows', async () => {
  const { zr, call, close } = await app();
  try {
    const v = await sview(call);
    assert.equal(v.from, '2026-11');
    // months begun only; the combined months Apr-26 to Oct-26 (22 Dec 2026): the opening of their first month
    assert.deepEqual(v.bank_as_of, { '2026-04..2026-10': '2026-03-31', '2026-11': '2026-10-31', '2026-12': '2026-11-30' }, 'months begun only');
    assert.ok(zr.calls.includes('balancesheet 2026-03-31'), 'the opening of April read from Zoho');
    assert.ok(zr.calls.includes('balancesheet 2026-11-30'), 'December\'s opening read from Zoho');
    assert.equal(v.rows.length, 25);
    // bank: (B) = Zoho's closing of the day before; the 30 Nov figures are twice the 31 Oct ones in this Zoho
    const nov = rowOf(v, 'bank_current').cells['2026-11'], dec = rowOf(v, 'bank_current').cells['2026-12'];
    assert.ok(nov.b > 0); assert.equal(dec.b, nov.b * 2);
    assert.deepEqual([nov.c, nov.ab, nov.bc], [0, nov.b, nov.b]);
    assert.equal(rowOf(v, 'bank_current').cells['2027-01'].b, null);
    // receivables: equal to Client Receivables' Outstanding per group and month
    const iv = (await call('2', 'GET', '/inflow/view?company=devx&no_fetch=1')).body;
    for (const g of iv.groups) for (const m of v.months) {
      const c = rowOf(v, `rec_${g.key}`).cells[m];
      assert.equal(c.bc === null ? 0 : c.bc, g.totals[m].out, `${g.key} ${m}`);
    }
    assert.deepEqual([rowOf(v, 'rec_regular').cells['2026-11'].b, rowOf(v, 'rec_regular').cells['2026-11'].c], [116000, 70000], 'ACME: 1,18,000 less TDS 2,000; 70,000 received');
    assert.deepEqual([rowOf(v, 'rec_regular').cells['2026-12'].b, rowOf(v, 'rec_regular').cells['2026-12'].c], [10000, 5000], 'WIDGETS: 11,800 less the credit note 1,800');
    // registers: equal to each tab's Outstanding (Rent with its CAM table)
    for (const [row, path] of [['rent', 'rent'], ['electricity', 'elec'], ['recurring', 'recur'], ['amc', 'amc']]) {
      const t = (await call('2', 'GET', `/${path}/view?company=devx`)).body;
      for (const m of v.months) { const c = rowOf(v, row).cells[m]; assert.equal(c.bc === null ? 0 : c.bc, tabOut(t, m), `${row} ${m}`); }
    }
    assert.deepEqual([rowOf(v, 'rent').cells['2026-11'].b, rowOf(v, 'rent').cells['2026-11'].c], [108000, 60000], 'rent 1,18,000 less TDS 10,000');
    assert.deepEqual([rowOf(v, 'rent').cells['2026-12'].b, rowOf(v, 'rent').cells['2026-12'].c], [20000, 0], 'CAM 23,600 less TDS 400 less the vendor credit 3,200');
    assert.deepEqual([rowOf(v, 'brokerage').cells['2026-11'].b, rowOf(v, 'brokerage').cells['2026-11'].c], [45200, 0], 'brokerage by bill date');
    assert.deepEqual([rowOf(v, 'recurring').cells['2026-11'].b, rowOf(v, 'recurring').cells['2026-11'].c], [34800, 20000], 'paid in December, on the November bill');
    assert.equal(rowOf(v, 'amc').cells['2026-12'].b, 17400);
    // stationery is in no row; a row with no tab is blank
    assert.equal(rowOf(v, 'repairs').cells['2026-11'].b, null);
    const outB = IN.r2(108000 + 50000 + 45200 + 34800);
    assert.equal(v.totals.out['2026-11'].b, outB);
    assert.equal(v.totals.net['2026-11'].b, IN.r2(v.totals.in['2026-11'].b - outB));
    // as of a date: the November rent payment of 7 Nov not yet made on 5 Nov
    const h = await sview(call, '&as_of=2026-11-05');
    assert.deepEqual([rowOf(h, 'rent').cells['2026-11'].c, rowOf(h, 'rent').cells['2026-11'].bc], [0, 108000]);
    // one branch: its own figures, no bank, no Budget
    const b = await sview(call, '&branch=Pun_Solitaire');
    assert.equal(rowOf(b, 'bank_current').cells['2026-11'].b, null);
    assert.equal(rowOf(b, 'rent').cells['2026-11'].b, null);
    assert.equal(rowOf(b, 'rent').cells['2026-12'].b, 20000);
    assert.equal(rowOf(b, 'rec_regular').cells['2026-11'].b, null);
    assert.deepEqual(v.branches, ['Amd_The First', 'Pun_Solitaire']);
  } finally { close(); }
});

test('API: Budget (A) typed with its history; only the typed columns; rights; added outflow lines; Other Inflows lines', async () => {
  const { call, close } = await app();
  try {
    const put = (who, body) => call(who, 'PUT', '/summary/cells', { company: 'devx', ...body });
    assert.equal((await put('2', { row: 'rent', month: '2026-11', field: 'a', amount: 100000 })).status, 403, 'a viewer cannot type');
    assert.equal((await put('3', { row: 'rent', month: '2026-11', field: 'a', amount: 100000 })).status, 200);
    assert.equal((await put('3', { row: 'rent', month: '2026-11', field: 'a', amount: '1,20,000' })).status, 200, 'Indian grouping accepted');
    const same = await put('3', { row: 'rent', month: '2026-11', field: 'a', amount: 120000 });
    assert.equal(same.body.changed, false);
    let v = await sview(call);
    let c = rowOf(v, 'rent').cells['2026-11'];
    assert.deepEqual([c.a, c.ab], [120000, 120000 - c.c]);
    assert.deepEqual(c.set.a.earlier.map(e => [e.amount, e.by]), [[100000, 'Planner P']]);
    assert.equal(c.set.a.by, 'Planner P');
    const bad = await put('3', { row: 'rent', month: '2026-11', field: 'b', amount: 5 });
    assert.equal(bad.status, 400); assert.match(bad.body.error, /Rent Expense/);
    assert.equal((await put('3', { row: 'bank_current', month: '2026-11', field: 'c', amount: 5 })).status, 400);
    assert.equal((await put('3', { row: 'no_such_row', month: '2026-11', field: 'a', amount: 5 })).status, 400);
    assert.equal((await put('3', { row: 'rent', month: '2026-13', field: 'a', amount: 5 })).status, 400);
    assert.equal((await put('3', { row: 'rent', month: '2026-11', field: 'a', amount: -5 })).status, 400);
    assert.equal((await put('3', { row: 'tds', month: '2027-03', field: 'a', amount: 250000 })).status, 200, 'a row with no tab: the Budget');
    // cleared: blank, the earlier amounts kept
    assert.equal((await put('3', { row: 'rent', month: '2026-11', field: 'a', amount: '' })).status, 200);
    v = await sview(call);
    c = rowOf(v, 'rent').cells['2026-11'];
    assert.equal(c.a, null);
    assert.deepEqual(c.set.a.earlier.map(e => e.amount), [120000, 100000]);
    assert.equal(rowOf(v, 'tds').cells['2027-03'].a, 250000);
    assert.equal(rowOf(await sview(call, '&branch=Amd_The First'), 'tds').cells['2027-03'].a, null, 'the Budget is for the whole company');
    // an added outflow line: (A), (B), (C) typed; names unique (also against the format's rows); rename; remove
    assert.equal((await call('2', 'POST', '/summary/rows', { company: 'devx', name: 'Office Furniture Payables' })).status, 403);
    const add = await call('3', 'POST', '/summary/rows', { company: 'devx', name: '  Office   Furniture Payables ' });
    assert.equal(add.status, 200); assert.equal(add.body.row.name, 'Office Furniture Payables');
    assert.equal((await call('3', 'POST', '/summary/rows', { company: 'devx', name: 'office furniture payables' })).status, 400);
    assert.equal((await call('3', 'POST', '/summary/rows', { company: 'devx', name: 'GST Payables' })).status, 400);
    assert.equal((await call('3', 'POST', '/summary/rows', { company: 'devx', name: ' ' })).status, 400);
    const key = `custom:${add.body.row.id}`;
    for (const [f, amt] of [['a', 80000], ['b', 75000], ['c', 25000]]) assert.equal((await put('3', { row: key, month: '2026-12', field: f, amount: amt })).status, 200);
    v = await sview(call);
    const r = rowOf(v, key);
    assert.equal(v.rows.filter(x => x.side === 'out').pop().key, key, 'after the format\'s rows');
    assert.deepEqual([r.cells['2026-12'].a, r.cells['2026-12'].b, r.cells['2026-12'].c, r.cells['2026-12'].ab, r.cells['2026-12'].bc], [80000, 75000, 25000, 55000, 50000]);
    assert.deepEqual(r.typed, ['a', 'b', 'c']);
    assert.equal((await call('3', 'PUT', `/summary/rows/${add.body.row.id}`, { company: 'devx', name: 'Furniture Payables' })).status, 200);
    assert.equal(rowOf(await sview(call), key).label, 'Furniture Payables');
    assert.equal((await call('3', 'DELETE', `/summary/rows/${add.body.row.id}`, { company: 'devx' })).status, 200);
    assert.equal(rowOf(await sview(call), key), undefined);
    assert.equal((await put('3', { row: key, month: '2026-12', field: 'a', amount: 1 })).status, 404, 'a removed line takes no amounts');
    // an Other Inflows line (added on that tab): (B) its amount, (C) typed here, (B) not
    const oi = await call('3', 'POST', '/inflow/others', { company: 'devx', name: 'Expected Deposit Refund', amounts: { '2027-02': 500000 } });
    const okey = `other:${oi.body.other.id}`;
    assert.equal((await put('3', { row: okey, month: '2027-02', field: 'c', amount: 200000 })).status, 200);
    assert.equal((await put('3', { row: okey, month: '2027-02', field: 'b', amount: 1 })).status, 400);
    assert.equal((await put('3', { row: 'other:oi_missing', month: '2027-02', field: 'a', amount: 1 })).status, 404);
    const o = rowOf(await sview(call), okey);
    assert.equal(o.side, 'in');
    assert.deepEqual([o.cells['2027-02'].b, o.cells['2027-02'].c, o.cells['2027-02'].bc], [500000, 200000, 300000]);
    // kept in its own store; every change in the activity log
    const doc = await H.store.read('csum_devx', null);
    assert.equal(doc.cells.tds['2027-03'].a.amount, 250000);
    const log = (await call('1', 'GET', '/audit?month=2026-12')).body.entries;
    assert.ok(log.some(e => e.action === 'summary_amount_changed' && /Rent Payables · Nov-26 · Budget Amt\. \(A\): 100000 → 120000/.test(e.detail)), 'the change is logged');
    assert.ok(log.some(e => e.action === 'summary_line_added') && log.some(e => e.action === 'summary_line_removed'));
  } finally { close(); }
});
