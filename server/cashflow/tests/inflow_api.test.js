'use strict';

// Inflow: reading Zoho (window list, details with payments / credits only when needed, changes only, deletions confirmed, bank balance
// once per date), the API (rights, clients, edits kept across refreshes, other inflows, bank mapping, months past March 2027) and the
// Excel import (dry run, no duplicates on a second import, edits made in the app never overwritten, unmatched clients kept).

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const IC = require('../lib/inflowConfig');

const TODAY = new Date('2026-11-30T06:30:00Z');   // 12:00 IST

function zInv({ id, date, cust, cname, bid, bname, sub, tax, tds = 0, paid = 0, wh = 0, cn = 0, status, lmt, cat = 'Co-working Space' }) {
  const total = sub + tax - tds;
  const balance = total - paid - wh - cn;
  return { invoice_id: id, invoice_number: `IN/${id}`, date, due_date: date, status: status || (balance > 0 ? 'overdue' : 'paid'), customer_id: cust, customer_name: cname, branch_id: bid, branch_name: bname,
    sub_total: sub, tax_total: tax, tds_amount: tds, adjustment: 0, total, balance, payment_made: paid, tax_amount_withheld: wh, credits_applied: cn, write_off_amount: 0,
    last_modified_time: lmt || `${date}T10:00:00+0530`, last_payment_date: '', cf_invoice_category: cat };
}

function world() {
  const invoices = [
    zInv({ id: '101', date: '2026-11-05', cust: '1', cname: 'ACME LTD', bid: '11', bname: 'Amd_The First', sub: 100000, tax: 18000, tds: 2000, paid: 70000, lmt: '2026-11-20T10:00:00+0530', cat: 'Managed Space ' }),
    zInv({ id: '102', date: '2026-11-10', cust: '2', cname: 'NEDDLE AND THREAD DESIGNS LLP', bid: '11', bname: 'Amd_The First', sub: 20000, tax: 3600 }),
    // before the financial year of the opening month (22 Dec 2026: invoices are read from April of that year — tests/prior.test.js)
    zInv({ id: '103', date: '2026-03-15', cust: '1', cname: 'ACME LTD', bid: '11', bname: 'Amd_The First', sub: 25000, tax: 0 }),
    zInv({ id: '104', date: '2026-11-12', cust: '3', cname: 'WIDGETS PVT LTD', bid: '12', bname: 'Pun_Solitaire', sub: 5000, tax: 900, status: 'void' }),
    zInv({ id: '105', date: '2026-11-15', cust: '3', cname: 'WIDGETS PVT LTD', bid: '12', bname: 'Pun_Solitaire', sub: 10000, tax: 1800, paid: 10000, cn: 1800, lmt: '2026-11-26T10:00:00+0530' }),
  ];
  const payments = { 101: [{ payment_id: '501', payment_number: 'CP/1', date: '2026-11-20', amount: 70000, tax_amount_withheld: 0 }], 105: [{ payment_id: '502', date: '2026-11-25', amount: 10000 }] };
  const credits = { 105: [{ creditnote_id: '601', creditnotes_number: 'CN/1', credited_date: '2026-11-26', amount_applied: 1800 }] };
  const bankAccounts = IC.DEVX_BANK.map((r, i) => ({ account_id: `9${i}`, account_name: r.label, account_number: '', account_type: 'bank', is_active: true }));
  // made-up balances (one of them negative, one a real zero)
  const bal = { icici_4485: 5000000.25, icici_5672: 1250000.5, zaveri: 300000, tata: 0, poonawalla: 120000.75, mizuho: 45000, aditya: 210000, banquity: 45000, jio: -80000, catalyst: 990000 };
  const bs = { balance_sheet: [{ name: 'Assets', account_transactions: [{ name: 'Current Assets', account_transactions: [{ name: 'Bank',
    account_transactions: IC.DEVX_BANK.map((r, i) => ({ name: r.label, account_id: `9${i}`, total: bal[r.id] })) }] }] }], page_context: { report_basis: 'Accrual' } };
  const customers = [{ contact_id: '1', contact_name: 'ACME LTD' }, { contact_id: '2', contact_name: 'NEDDLE AND THREAD DESIGNS LLP' }, { contact_id: '3', contact_name: 'WIDGETS PVT LTD' }];
  const branches = [{ id: '11', name: 'Amd_The First', active: true }, { id: '12', name: 'Pun_Solitaire', active: true }];
  // invoice lines (Zoho items) — ACME: Managed office Space + Facility Management Services on one invoice
  const ITEMS = [{ item_id: '700', name: 'Managed office Space' }, { item_id: '701', name: 'Facility Management Services' }, { item_id: '702', name: 'Parking Charges' }];
  const lines = { 101: [['700', 90000], ['701', 10000]], 102: [['700', 20000]], 103: [['700', 25000]], 104: [['702', 5000]], 105: [['702', 10000]] };
  for (const i of invoices) i.line_items = (lines[i.invoice_id] || []).map(([id, a]) => ({ item_id: id, name: ITEMS.find(x => x.item_id === id).name, item_total: a }));
  return { invoices, payments, credits, bankAccounts, bs, bal, customers, branches, items: ITEMS };
}

const LIST_FIELDS = ['invoice_id', 'invoice_number', 'date', 'due_date', 'status', 'customer_id', 'customer_name', 'branch_id', 'branch_name', 'total', 'balance', 'write_off_amount', 'last_modified_time', 'cf_invoice_category'];
function fakeZr(w) {
  const calls = [];
  const gone = () => Object.assign(new Error('not found'), { response: { status: 404 } });
  return {
    calls,
    errText: e => `Zoho: ${e.message}`,
    isGone: e => !!(e && e.response && e.response.status === 404),
    async get(org, p, params = {}) {
      let m;
      if ((m = /^\/invoices\/(\w+)$/.exec(p))) { calls.push(p); const d = w.invoices.find(i => i.invoice_id === m[1]); if (!d) throw gone(); return { invoice: { ...d } }; }
      if ((m = /^\/invoices\/(\w+)\/payments$/.exec(p))) { calls.push(p); return { payments: w.payments[m[1]] || [] }; }
      if ((m = /^\/invoices\/(\w+)\/creditsapplied$/.exec(p))) { calls.push(p); return { credits: w.credits[m[1]] || [] }; }
      if (p === '/reports/balancesheet') { calls.push(`balancesheet ${params.to_date} ${params.show_rows}`); return w.bs; }
      throw new Error(`unexpected GET ${p}`);
    },
    async list(org, p, key, params = {}, { onPage } = {}) {
      calls.push(`${p}?${params.filter_by || ''}${params.sort_column ? `&${params.sort_column}` : ''}`);
      let rows;
      if (p === '/invoices') {
        rows = w.invoices.filter(i => (params.filter_by === 'Status.Unpaid' ? i.balance > 0 && !['void', 'draft', 'paid'].includes(i.status) : true))
          .map(i => Object.fromEntries(LIST_FIELDS.map(f => [f, i[f]])));
        if (params.sort_column === 'date') rows.sort((a, b) => b.date.localeCompare(a.date));
        if (params.sort_column === 'last_modified_time') rows.sort((a, b) => b.last_modified_time.localeCompare(a.last_modified_time));
      } else if (p === '/bankaccounts') rows = w.bankAccounts;
      else if (p === '/contacts') rows = w.customers;
      else if (p === '/items') rows = w.items;
      else throw new Error(`unexpected list ${p}`);
      if (!onPage) return { rows, pages: 1, complete: true };
      for (let i = 0, pg = 1; ; i += 2, pg++) {             // pages of two rows
        const go = await onPage(rows.slice(i, i + 2), pg, {});
        if (go === false) return { rows: [], pages: pg, complete: false };
        if (i + 2 >= rows.length) return { rows: [], pages: pg, complete: true };
      }
    },
    async listBranches() { calls.push('/branches'); return w.branches; },
  };
}

test('reading Zoho: window list, details (payments / credits only when the invoice has them), changes only, deletions confirmed, bank once', async () => {
  H.tempDirs();
  const w = world(), zr = fakeZr(w);
  const CFG = require('../lib/config');
  const ISY = require('../lib/inflowSync');
  const sync = ISY.create({ zr, cfgNow: async () => CFG.merge(null), log: { error() {} } });
  let st = await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(st.errors, []); assert.equal(st.remaining, 0); assert.equal(st.full_list, true);
  assert.deepEqual(zr.calls.filter(c => c.startsWith('/invoices/')).sort(), ['/invoices/101', '/invoices/101/payments', '/invoices/102', '/invoices/105', '/invoices/105/creditsapplied', '/invoices/105/payments']);
  assert.ok(zr.calls.includes('balancesheet 2026-10-31 all'), 'balance sheet at the day before the opening month, zero rows included');
  const invs = await sync.loadInvoices('devx');
  assert.deepEqual(invs.map(i => i.id).sort(), ['101', '102', '105'], 'void and pre-window invoices are not read in detail');
  assert.equal((await sync.loadIndex('devx')).pre.rows.map(r => r.invoice_number).join(), 'IN/103', 'older unpaid invoice kept for the notice');
  assert.deepEqual(invs.map(i => `${i.id}:${i.cat}`).sort(), ['101:Managed Space', '102:Co-working Space', '105:Co-working Space'], 'Invoice Category kept, trimmed');
  // nothing changed → only the changes list, no detail, no bank call
  zr.calls.length = 0;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(zr.calls, ['/invoices?Status.All&last_modified_time']);
  // invoices read before the category was kept (1 Dec 2026): the whole window is listed once more — no detail call — and the
  // category comes from the list row
  for (const m of ['2026-11']) await H.store.update(`inv_devx_${m}`, {}, d => { for (const x of Object.values(d.invoices || {})) delete x.cat; });
  await H.store.update('invi_devx', {}, d => { delete d.rows_v; for (const r of Object.values(d.rows)) delete r.cat; });
  zr.calls.length = 0;
  st = await sync.step('devx', { until: Date.now() + 60000 });
  assert.equal(st.full_list, true, 'one whole-window list');
  assert.deepEqual(zr.calls.filter(c => c.startsWith('/invoices/')), [], 'no invoice read again');
  const idx = await sync.loadIndex('devx');
  assert.equal(idx.rows['101'].cat, 'Managed Space');
  assert.equal((await sync.loadInvoices('devx')).find(i => i.id === '101').cat, undefined, 'stored invoice untouched');
  zr.calls.length = 0;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(zr.calls, ['/invoices?Status.All&last_modified_time'], 'back to changes only');
  // a payment arrives for 102 in Zoho → only 102 is read again
  Object.assign(w.invoices[1], { balance: 0, payment_made: 23600, status: 'paid', last_modified_time: '2026-11-29T18:00:00+0530' });
  w.payments[102] = [{ payment_id: '503', date: '2026-11-29', amount: 23600 }];
  zr.calls.length = 0;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(zr.calls.filter(c => c.startsWith('/invoices/')), ['/invoices/102', '/invoices/102/payments']);
  assert.equal((await sync.loadInvoices('devx')).find(i => i.id === '102').bal, 0);
  // 105 deleted in Zoho: gone from the whole list → confirmed (404) → gone here
  w.invoices.splice(w.invoices.findIndex(i => i.invoice_id === '105'), 1);
  st = await sync.step('devx', { until: Date.now() + 60000, force: true });
  assert.deepEqual((await sync.loadInvoices('devx')).map(i => i.id).sort(), ['101', '102']);
  // invoices read before line items were kept (10 Dec 2026): the detail only — no payments / credits calls — and payments kept
  await H.store.update('inv_devx_2026-11', {}, d => { for (const x of Object.values(d.invoices || {})) delete x.lines; });
  zr.calls.length = 0;
  st = await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(zr.calls.filter(c => c.startsWith('/invoices/')).sort(), ['/invoices/101', '/invoices/102'], 'one detail call each');
  const i101 = (await sync.loadInvoices('devx')).find(i => i.id === '101');
  assert.deepEqual(i101.lines.map(l => [l.id, l.name, l.amt]), [['700', 'Managed office Space', 90000], ['701', 'Facility Management Services', 10000]]);
  assert.deepEqual([i101.pays.length, i101.pays[0].amt, i101.cat], [1, 70000, 'Managed Space'], 'payments and category kept');
  assert.equal(st.remaining, 0);
  zr.calls.length = 0;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(zr.calls.filter(c => c.startsWith('/invoices/')), [], 'read once');
  // two refreshes never run together
  await H.store.update('istatus_devx', {}, s => { s.running_until = new Date(Date.now() + 60000).toISOString(); });
  assert.equal((await sync.step('devx', { until: Date.now() + 60000 })).busy, true);
});

async function app() {
  H.tempDirs();
  const w = world();
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'mgmt', name: 'Mgmt View', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: {} } } },
    { id: '3', username: 'plan', name: 'Planner P', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: { cf_plan: true } } } },
  ];
  const zr = fakeZr(w);
  const ctx = router.init({ zr, readSynced: async () => null, loadUsers: async () => USERS, now: () => TODAY, log: { error() {} } });
  await ctx.inflow.step('devx', { until: Date.now() + 60000 });
  const a = express(); a.use(express.json());
  a.use('/api/cashflow', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cashflow`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { w, zr, ctx, call, base, close: () => server.close() };
}
const view = async (call, q = '') => (await call('2', 'GET', `/inflow/view?company=devx${q}`)).body;
const grp = (v, k) => v.groups.find(g => g.key === k);
const rowOf = (v, client) => v.groups.flatMap(g => g.clients).find(c => c.client === client || c.zoho_cname === client);
const summary = (v, key) => v.summary.rows.find(r => r.key === key);

test('API: the Cashflow Summary — bank subtotals at 31 Oct, three groups equal to their detail, history vs today, April 2027 after March', async () => {
  const { w, call, close } = await app();
  try {
    // Management Cash Flow reads Zoho organisation 60027116474 (Dev Accelerator Ltd) only — even if a stored setting lists another
    await H.store.write('config', { companies: [{ id: 'neddle', name: 'Needle And Thread Designs LLP', org_id: '60007894213' }] });
    assert.deepEqual((await call('2', 'GET', '/meta')).body.companies.map(c => c.org_id), ['60027116474']);
    assert.deepEqual(Object.keys((await call('2', 'GET', '/inflow/view?company=all')).body.statuses), ['devx']);
    assert.equal((await call('2', 'GET', '/inflow/view?company=neddle')).status, 400);
    const v = await view(call);
    assert.equal(v.from, '2026-11'); assert.equal(v.bank_as_of, '2026-10-31');
    assert.equal(v.months[v.months.indexOf('2027-03') + 1], '2027-04');
    assert.equal(v.bank.current.total, 6250000.75); assert.equal(v.bank.current.incomplete, false);
    assert.equal(v.bank.escrow.total, Math.round((300000 + 0 + 120000.75 + 45000 + 210000 + 45000 - 80000 + 990000) * 100) / 100);
    assert.equal(v.bank.companies[0].rows.find(r => r.id === 'tata').balance, 0);
    assert.deepEqual(summary(v, 'bank_current').cells, { '2026-11': 6250000.75 });
    assert.equal(summary(v, 'group_regular').cells['2026-11'], 46000, 'ACME: 1,16,000 receivable − 70,000 received');
    assert.equal(summary(v, 'group_intercompany').cells['2026-11'], 23600, 'NEDDLE AND THREAD starts in Inter Company');
    assert.equal(summary(v, 'group_other').cells['2026-11'], 0);
    for (const g of v.groups) for (const m of v.months) assert.equal(summary(v, `group_${g.key}`).cells[m], g.totals[m].out);
    assert.equal(rowOf(v, 'WIDGETS PVT LTD').cells['2026-11'].credits, 1800, 'credit note applied');
    assert.equal(v.notices.earlier.out, 25000, 'March invoice (before the financial year) still unpaid: a notice, not in the format');
    assert.equal(v.summary.total.cells['2026-11'], v.bank.total + 46000 + 23600);
    assert.equal(v.invoices['devx:101'].at.tds, 2000);
    assert.equal(v.invoices['devx:101'].cat, 'Managed Space', 'Invoice Category in the drill-down');
    // historical: before the payment of 20 Nov the whole receivable was outstanding
    const h = await view(call, '&as_of=2026-11-19');
    assert.equal(summary(h, 'group_regular').cells['2026-11'], 116000 + 11800, 'ACME in full, and WIDGETS (paid 25 Nov, credit note 26 Nov)');
    assert.equal(h.invoices['devx:101'].at.out, 116000);
    assert.equal(h.as_of, '2026-11-19');
    // a chosen range
    assert.deepEqual((await view(call, '&from=2026-11&to=2027-03')).months, ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
    // an unmapped account flags the subtotal and names the account
    w.bankAccounts.splice(3, 1);       // TATA no longer in Zoho's bank list
    await H.store.remove('bacc_devx');
    const u = await view(call);
    assert.equal(u.bank.escrow.incomplete, true); assert.deepEqual(u.bank.escrow.attention, ['ICICI Bank_TATA ESCROW #5661']);
    assert.equal(summary(u, 'bank_escrow').incomplete, true);
  } finally { close(); }
});

test('API: clients — add, duplicates refused, edits and corrected names kept across a Zoho refresh, remove only unlinked; rights', async () => {
  const { ctx, call, close } = await app();
  try {
    const add = { company: 'devx', group: 'other', cust: '3', bid: '12', cust_name: 'WIDGETS PVT LTD', branch_name: 'Pun_Solitaire', monthly_amount: 11800, security_deposit: 35400 };
    assert.equal((await call('2', 'POST', '/inflow/clients', add)).status, 403, 'viewer cannot add');
    assert.equal((await call('3', 'POST', '/inflow/clients', add)).status, 200);
    assert.equal((await call('3', 'POST', '/inflow/clients', add)).status, 409, 'same customer and branch twice');
    const r = await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_amount: 118000, agreement_start: '2026-04-01', agreement_end: '2029-03-31', escalation_pct: 5, client_label: 'Acme (corrected)', zoho_cname: 'ACME LTD' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.client.changed.sort(), ['(item not chosen) · Agreement End Date', '(item not chosen) · Agreement Start Date', '(item not chosen) · Escalation %', '(item not chosen) · Monthly Billing/ Contract Amount/ Budgeted Amount', 'client_label'], 'first entries: no effective date needed');
    const noDate = await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_amount: 120000 });
    assert.equal(noDate.status, 400, 'changing a value needs its effective date (or "correction")'); assert.match(noDate.body.error, /takes effect from/);
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', agreement_start: '2030-01-01', correction: true })).status, 400, 'end before start refused');
    // Monthly Billing for one month (December escalated), and back to the every-month amount
    const mb = await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_by_month: { '2026-12': '1,23,900', '2027-01': 0 } });
    assert.equal(mb.status, 200); assert.deepEqual(mb.body.client.changed, ['(item not chosen) · Monthly Billing Dec-26', '(item not chosen) · Monthly Billing Jan-27']);
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_by_month: { '2027-02': -5 } })).status, 400);
    assert.equal((await call('2', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_by_month: { '2027-02': 5 } })).status, 403);
    assert.equal((await call('3', 'POST', '/inflow/clients', { company: 'devx', group: 'regular', client_label: 'Future Client', branch_label: 'Ahm_New', monthly_amount: 50000 })).status, 200);
    assert.equal((await call('3', 'POST', '/inflow/clients', { company: 'devx', group: 'regular', client_label: 'future client', branch_label: 'AHM_NEW' })).status, 409);
    // a Zoho refresh (whole list + bank again) keeps everything entered here
    await ctx.inflow.step('devx', { until: Date.now() + 60000, force: true });
    const v = await view(call);
    const acme = rowOf(v, 'Acme (corrected)');
    assert.equal(acme.zoho_cname, 'ACME LTD', 'still linked to the Zoho customer');
    assert.deepEqual([acme.manual.monthly_amount, acme.manual.agreement_start, acme.manual.escalation_pct], [118000, '2026-04-01', 5]);
    assert.deepEqual(['2026-11', '2026-12', '2027-01', '2027-02'].map(m => acme.budget[m].amount), [118000, 123900, 0, 118000], 'Monthly Billing per month kept across the refresh');
    assert.equal(grp(v, 'regular').totals['2026-12'].budget, 123900 + 50000, 'section total: ACME December + Future Client every month');
    assert.equal(acme.cells['2026-11'].out, 46000, 'its invoices still come from Zoho');
    const widgets = rowOf(v, 'WIDGETS PVT LTD');
    assert.equal(widgets.group, 'other'); assert.equal(widgets.manual.security_deposit, 35400);
    assert.equal(grp(v, 'other').totals['2026-11'].out, 0);
    assert.equal(rowOf(v, 'Future Client').source, 'manual');
    // remove: only clients not linked to Zoho
    const fut = rowOf(v, 'Future Client');
    assert.equal((await call('3', 'DELETE', `/inflow/clients/${fut.id}?company=devx`)).status, 200);
    assert.equal((await call('3', 'DELETE', `/inflow/clients/${encodeURIComponent('z:1:11')}?company=devx`)).status, 400);
    // a manual client linked to a Zoho customer + branch takes that pair; another row cannot take it too
    const m = (await call('3', 'POST', '/inflow/clients', { company: 'devx', group: 'regular', client_label: 'Neddle (group co.)' })).body.client;
    assert.equal((await call('3', 'PUT', `/inflow/clients/${m.id}`, { company: 'devx', links: [{ cust: '2', bid: '11', cname: 'NEDDLE AND THREAD DESIGNS LLP', bname: 'Amd_The First' }] })).status, 200);
    const v2 = await view(call);
    assert.equal(rowOf(v2, 'Neddle (group co.)').cells['2026-11'].out, 23600);
    assert.equal(grp(v2, 'intercompany').clients.length, 0);
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', links: [{ cust: '1', bid: '11' }, { cust: '2', bid: '11' }] })).status, 409);
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', links: [] })).status, 400, 'a Zoho-made client keeps its own customer and branch');
  } finally { close(); }
});

test('API: other inflows — Expected Deposit Refund ₹5,00,000 in February, moved to March; bank mapping needs Configure', async () => {
  const { call, close } = await app();
  try {
    const before = await view(call);
    const o = (await call('3', 'POST', '/inflow/others', { company: 'devx', name: 'Expected Deposit Refund', amounts: { '2027-02': '5,00,000' } })).body.other;
    let v = await view(call);
    assert.equal(v.summary.total.cells['2027-02'] - before.summary.total.cells['2027-02'], 500000);
    assert.deepEqual(v.summary.others.map(x => [x.label, x.cells['2027-02']]), [['Expected Deposit Refund', 500000]]);
    assert.equal((await call('3', 'PUT', `/inflow/others/${o.id}`, { company: 'devx', amounts: { '2027-02': null, '2027-03': 500000 } })).status, 200);
    v = await view(call);
    assert.deepEqual([v.summary.total.cells['2027-02'], v.summary.total.cells['2027-03'] - before.summary.total.cells['2027-03']], [before.summary.total.cells['2027-02'], 500000]);
    assert.equal(v.others[0].history.length, 2);
    assert.equal((await call('2', 'POST', '/inflow/others', { company: 'devx', name: 'x' })).status, 403);
    assert.equal((await call('3', 'POST', '/inflow/others', { company: 'devx', name: '' })).status, 400);
    // bank mapping
    assert.equal((await call('3', 'PUT', '/inflow/bank/mizuho', { company: 'devx', zoho_account_id: '90' })).status, 403);
    assert.equal((await call('1', 'PUT', '/inflow/bank/mizuho', { company: 'devx', zoho_account_id: 'nope' })).status, 400);
    assert.equal((await call('1', 'PUT', '/inflow/bank/mizuho', { company: 'devx', zoho_account_id: '95' })).status, 200);
    v = await view(call);
    assert.equal(v.bank.companies[0].rows.find(r => r.id === 'mizuho').mapped_by, 'team');
    assert.equal((await call('1', 'PUT', '/inflow/config', { start_month: '2027-01' })).status, 400, 'not after the current month');
  } finally { close(); }
});

function workbook(rows) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Inflow Details']]), 'Cashflow Summery');
  XLSX.utils.book_append_sheet(wb, ws, 'Client Receivables');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const HEAD = ['', 'Branch Name', 'Client Name', 'Monthly Billing/Contract Amount/Budgeted Amount', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date', 'Escalation Date', 'Escalation %', 'Client Sec. Deposit', new Date(Date.UTC(2026, 10, 1))];
const fileRows = (neddleAmount = 20000) => [
  ['Claude Remarks-1', 'to be Fetch from Zoho Books'], ['Claude Remarks-2', 'Currently i have the data in the excel sheet … Add new client option'],
  ['Client Receivables'], HEAD, ['', '', '', '', '', '', '', '', '', '', 'Basic Amount', 'Invoice Amt.'],
  ['', 'Amd_The First', 'ACME LTD', 120000, '01-04-2026', '31/03/2029', '31-Mar-28', '01-Apr-27', 5, 354000],
  ['', 'Pun_Solitaire', 'Widgets Pvt. Ltd.', 11800, '', '', '', '', '', 35400],
  ['', 'Amd_The First', 'ACME LTD', 999999, '', '', '', '', '', ''],          // the same client and branch again: skipped
  ['Client Receivables (Inter Company)'], HEAD,
  ['', 'Amd_The First', 'NEDDLE AND THREAD DESIGNS LLP', neddleAmount, '', '', '', '', 0.05, ''],
  ['Client Receivables (Others)'], HEAD,
  ['', 'Ahm_New Branch', 'Unknown Future Client', 50000, '', '', '', '', '', ''],
];
async function upload(call, buf, dry) {
  const f = new FormData();
  f.append('company', 'devx'); if (dry) f.append('dry_run', '1');
  f.append('file', new Blob([buf]), 'Client Receivables.xlsx');
  return call('3', 'POST', '/inflow/import', f);
}

test('import: dry run changes nothing; edits made in the app are never overwritten; a second import makes no duplicates', async () => {
  const { call, close } = await app();
  try {
    // the team already typed ACME's monthly amount in the app
    await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_amount: 118000 });
    const dry = await upload(call, workbook(fileRows()), true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.dry_run, true); assert.equal(dry.body.rows, 5);
    assert.deepEqual(dry.body.counts, { created: 3, updated: 1, unchanged: 0, duplicate: 1, unlinked: 1, kept_app_edits: 1 });
    assert.equal(rowOf(await view(call), 'Unknown Future Client'), undefined, 'dry run saved nothing');
    const r = await upload(call, workbook(fileRows()));
    assert.equal(r.status, 200);
    const acmeA = r.body.actions.find(a => a.client === 'ACME LTD');
    assert.deepEqual(acmeA.kept, ['monthly_amount']); assert.ok(acmeA.changes.includes('agreement_start'));
    assert.equal(r.body.actions.find(a => a.client === 'Widgets Pvt. Ltd.').match.customer, 'WIDGETS PVT LTD', 'similar name matched');
    let v = await view(call);
    const acme = rowOf(v, 'ACME LTD');
    assert.deepEqual([acme.manual.monthly_amount, acme.manual.agreement_start, acme.manual.agreement_end, acme.manual.lockin_end, acme.manual.escalation_date, acme.manual.escalation_pct, acme.manual.security_deposit],
      [118000, '2026-04-01', '2029-03-31', '2028-03-31', '2027-04-01', 5, 354000]);
    assert.equal(rowOf(v, 'NEDDLE AND THREAD DESIGNS LLP').manual.escalation_pct, 5, '0.05 read as 5 %');
    assert.equal(rowOf(v, 'Unknown Future Client').group, 'other');
    assert.equal(rowOf(v, 'Unknown Future Client').links.length, 0);
    const count = vv => vv.groups.reduce((s, g) => s + g.clients.length, 0);
    const n = count(v);
    // the same file again: nothing new, nothing changed
    const again = await upload(call, workbook(fileRows()));
    assert.deepEqual([again.body.counts.created, again.body.counts.updated, again.body.counts.unchanged], [0, 0, 4]);
    assert.equal(count(await view(call)), n, 'no duplicate clients');
    // a value that came from the import follows the file; a value edited in the app stays
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', agreement_end: '2030-03-31', correction: true })).status, 200);
    const third = await upload(call, workbook(fileRows(25000)));
    assert.equal(third.body.counts.updated, 1);
    v = await view(call);
    assert.equal(rowOf(v, 'NEDDLE AND THREAD DESIGNS LLP').manual.monthly_amount, 25000);
    assert.equal(rowOf(v, 'ACME LTD').manual.agreement_end, '2030-03-31');
    assert.equal(count(v), n);
    // a file without the headings is refused
    const bad = await upload(call, workbook([['nothing here']]));
    assert.equal(bad.status, 400);
  } finally { close(); }
});

test('import: the screen\'s layout — Monthly Billing inside each month block, before Basic Amount — fills each month', async () => {
  const { call, close } = await app();
  try {
    const SUBS = ['Monthly Billing/ Contract Amount/ Budgeted Amount', 'Basic Amount', 'Invoice Amt.', 'TDS', 'Receivable Amount', 'Payment Received Date', 'Payment Received Amount', 'Outstanding Amount'];
    const months = [new Date(Date.UTC(2026, 10, 1)), new Date(Date.UTC(2026, 11, 1)), 'Jan-27'];      // Excel dates and a typed heading
    const head = ['', 'Branch Name', 'Client Name', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date', 'Escalation Date', 'Escalation %', 'Client Sec. Deposit',
      ...months.flatMap(m => [m, '', '', '', '', '', '', ''])];
    const sub = ['', '', '', '', '', '', '', '', '', ...months.flatMap(() => SUBS)];
    const data = ['', 'Amd_The First', 'ACME LTD', '01-04-2026', '', '', '', '', '', 118000, '', '', '', '', '', '', '', 123900, '', '', '', '', '', '', '', 123900];
    const r = await upload(call, workbook([['Client Receivables'], head, sub, data]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.actions[0].changes.sort(), ['agreement_start', 'monthly:2026-11', 'monthly:2026-12', 'monthly:2027-01'], 'the section = the group the client already has → no group change');
    const acme = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual(['2026-11', '2026-12', '2027-01', '2027-02'].map(m => acme.budget[m] ? acme.budget[m].amount : null), [118000, 123900, 123900, null]);
    // a month changed in the app is kept on the next import
    await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}`, { company: 'devx', monthly_by_month: { '2026-12': 130000 } });
    const again = await upload(call, workbook([['Client Receivables'], head, sub, data]));
    assert.deepEqual(again.body.actions[0].kept, ['monthly:2026-12']);
    assert.equal(rowOf(await view(call), 'ACME LTD').budget['2026-12'].amount, 130000);
  } finally { close(); }
});

test('Download client list → fill in → import (10 Dec 2026): one row per client × item, Effective From, Client ID + Item ID; a second import changes nothing', async () => {
  const { call, base, close } = await app();
  const download = async (who = '2') => {
    const r = await fetch(`${base}/inflow/client-list?company=devx`, { headers: { 'x-user': who } });
    return { status: r.status, type: r.headers.get('content-type'), name: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()) };
  };
  const sheetRows = buf => { const ws = XLSX.read(buf, { type: 'buffer' }).Sheets['Client Receivables']; return { ws, rows: XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }) }; };
  const serial = iso => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400e3;
  const rebuild = ws => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Client Receivables'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
  try {
    assert.equal((await download('nobody')).status, 403, 'not a user of the module');
    const d = await download();
    assert.equal(d.status, 200);
    assert.match(d.type, /spreadsheetml/); assert.match(d.name, /Client list - Dev Accelerator Ltd - 2026-11-30\.xlsx/);
    const { ws, rows } = sheetRows(d.buf);
    const head = rows.find(r => r[0] === 'Branch Name');
    assert.deepEqual(head, ['Branch Name', 'Client Name', 'Monthly Billing/ Contract Amount/ Budgeted Amount', 'Item Name', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date',
      'Escalation Date', 'Escalation %', 'Client Sec. Deposit', 'Effective From (blank = from the beginning)', 'Last invoiced for this item (from Zoho)', 'Client ID (do not change)', 'Item ID (do not change)'],
      'Item Name between Monthly Billing and Agreement Start Date');
    const at = (cid, iid) => rows.findIndex(r => r[12] === cid && r[13] === iid);
    assert.deepEqual([rows[at('z:1:11', '700')][3], rows[at('z:1:11', '700')][11]], ['Managed office Space', 'Nov-26: ₹90,000'], 'ACME: one row per item on its invoices');
    assert.deepEqual([rows[at('z:1:11', '701')][3], rows[at('z:1:11', '701')][11]], ['Facility Management Services', 'Nov-26: ₹10,000']);
    assert.ok(at('z:2:11', '700') > rows.findIndex(r => r[0] === 'Client Receivables (Inter Company)'), 'NEDDLE in the Inter Company section');
    // fill: ACME Managed office Space (contract, escalation), ACME Facility (amount only); WIDGETS left empty
    const put = (R, C, cell) => { ws[XLSX.utils.encode_cell({ r: R, c: C })] = cell; };
    const ra = at('z:1:11', '700'), rf = at('z:1:11', '701');
    put(ra, 2, { t: 'n', v: 90000 }); put(ra, 4, { t: 'n', v: serial('2026-11-15'), z: 'dd-mmm-yyyy' }); put(ra, 5, { t: 's', v: '31-Mar-2029' });
    put(ra, 7, { t: 'n', v: serial('2027-04-01'), z: 'dd-mmm-yyyy' }); put(ra, 8, { t: 'n', v: 0.05, z: '0.00%' }); put(ra, 9, { t: 'n', v: 300000 });
    put(rf, 2, { t: 'n', v: 10000 });
    const filled = rebuild(ws);
    const r = await upload(call, filled);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.counts.created, 2, 'two item lines for ACME');
    assert.equal(r.body.counts.updated, 0);
    assert.ok(r.body.actions.every(a => !a.changes.includes('group')), 'no group changes');
    let v = await view(call);
    let acme = rowOf(v, 'ACME LTD');
    assert.deepEqual(acme.contracts.map(c => [c.item_id, c.item_name, c.now.monthly_amount]), [['700', 'Managed office Space', 90000], ['701', 'Facility Management Services', 10000]]);
    const mos = acme.contracts[0];
    assert.deepEqual([mos.now.agreement_start, mos.now.agreement_end, mos.now.escalation_date, mos.now.escalation_pct, mos.now.security_deposit], ['2026-11-15', '2029-03-31', '2027-04-01', 5, 300000]);
    assert.deepEqual(['2026-11', '2026-12', '2027-04'].map(m => mos.budget[m].amount), [48000, 90000, 94500], 'Nov 16/30; +5 % from April 2027');
    assert.deepEqual(['2026-11', '2026-12'].map(m => acme.budget[m].amount), [58000, 100000], 'the client = its items added up');
    assert.deepEqual([mos.cells['2026-11'].amt, acme.contracts[1].cells['2026-11'].amt, acme.cells['2026-11'].citem], [90000, 10000, 100000], 'like for like per item');
    assert.equal(rowOf(v, 'WIDGETS PVT LTD').saved, false, 'nothing filled → not stored');
    // the list downloaded again carries the values and imports back without a change
    const again = await download();
    const back = sheetRows(again.buf);
    const rb = back.rows.findIndex(x => x[12] === 'z:1:11' && x[13] === '700');
    const cellAt = C => back.ws[XLSX.utils.encode_cell({ r: rb, c: C })];
    assert.deepEqual([cellAt(4).w, cellAt(8).w, cellAt(2).v, back.rows[rb][10]], ['15-Nov-2026', '5.00%', 90000, ''], 'Effective From blank = the first terms');
    const second = await upload(call, again.buf);
    assert.deepEqual([second.body.counts.created, second.body.counts.updated], [0, 0], 'stable round trip');
    // a change from a date: ₹1,00,000 from 01-Jan-27 (Effective From) — November and December keep ₹90,000
    put(ra, 2, { t: 'n', v: 100000 }); put(ra, 10, { t: 'n', v: serial('2027-01-01'), z: 'dd-mmm-yyyy' });
    const dated = await upload(call, rebuild(ws));
    const act = dated.body.actions.find(a => a.id === 'z:1:11' && a.item === 'Managed office Space');
    assert.deepEqual([act.action, act.changes, act.effective], ['update', ['monthly_amount'], '2027-01-01']);
    v = await view(call); acme = rowOf(v, 'ACME LTD');
    assert.deepEqual(['2026-12', '2027-01', '2027-04'].map(m => acme.contracts[0].budget[m].amount), [90000, 100000, 105000], 'from January the new amount, escalated in April');
    assert.deepEqual(acme.contracts[0].versions.map(x => x.from), ['', '2027-01-01']);
    // downloaded now: the row shows the terms in force today (30 Nov 2026 → the first terms), the dated change is kept on import
    const third = await upload(call, (await download()).buf);
    assert.deepEqual([third.body.counts.created, third.body.counts.updated], [0, 0]);
    assert.deepEqual(rowOf(await view(call), 'ACME LTD').contracts[0].versions.map(x => x.from), ['', '2027-01-01']);
    // an amount changed in the app is kept when an older list is imported (blank Effective From = the first terms)
    assert.equal((await call('3', 'PUT', `/inflow/clients/${encodeURIComponent('z:1:11')}/contracts/${mos.id}`, { company: 'devx', fields: { monthly_amount: 95000 }, correction: true })).status, 200);
    const fourth = await upload(call, filled);
    assert.deepEqual(fourth.body.actions.find(a => a.id === 'z:1:11' && a.item === 'Managed office Space').kept, ['monthly_amount']);
    assert.equal(rowOf(await view(call), 'ACME LTD').contracts[0].budget['2026-12'].amount, 95000);
  } finally { close(); }
});

test('API: item lines — Zoho items for the picker, add a line, a change from a date (date required), take it back, remove; rights', async () => {
  const { call, close } = await app();
  const Z = encodeURIComponent('z:1:11');
  try {
    const items = (await call('2', 'GET', `/inflow/items?company=devx&client=${Z}`)).body.items;
    assert.deepEqual(items.slice(0, 2).map(i => [i.name, i.used]), [['Managed office Space', true], ['Facility Management Services', true]], 'the client\'s own items first');
    assert.ok(items.some(i => i.name === 'Parking Charges' && !i.used), 'then the other Zoho items');
    const body = { company: 'devx', zoho_cname: 'ACME LTD', zoho_bname: 'Amd_The First', item_id: '700', item_name: 'Managed office Space', fields: { monthly_amount: 90000, agreement_start: '2026-11-01' } };
    assert.equal((await call('2', 'POST', `/inflow/clients/${Z}/contracts`, body)).status, 403, 'viewer cannot');
    const add = await call('3', 'POST', `/inflow/clients/${Z}/contracts`, body);
    assert.equal(add.status, 200, JSON.stringify(add.body));
    const cid = add.body.contract.id;
    assert.equal((await call('3', 'POST', `/inflow/clients/${Z}/contracts`, body)).status, 409, 'one line per item');
    const u = `/inflow/clients/${Z}/contracts/${cid}`;
    const noDate = await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 99000 } });
    assert.equal(noDate.status, 400); assert.match(noDate.body.error, /takes effect from/);
    assert.equal((await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 99000 }, from: '2026-12-16' })).status, 200);
    let c = rowOf(await view(call), 'ACME LTD').contracts[0];
    assert.deepEqual(['2026-11', '2026-12', '2027-01'].map(m => c.budget[m].amount), [90000, IN_r2(90000 * 15 / 31 + 99000 * 16 / 31), 99000], 'December split by days at the change');
    assert.deepEqual([c.now.monthly_amount, c.upcoming && c.upcoming.from], [90000, '2026-12-16'], 'today\'s terms and the coming change');
    assert.equal((await call('3', 'PUT', u, { company: 'devx', fields: { lockin_end: '2027-10-31' } })).status, 200, 'a first entry needs no date');
    assert.equal((await call('3', 'PUT', u, { company: 'devx', item_id: '701', item_name: 'Facility Management Services' })).status, 200, 'item changed');
    assert.equal((await call('3', 'DELETE', `${u}/versions/2026-12-16?company=devx`)).status, 200, 'the dated change taken back');
    c = rowOf(await view(call), 'ACME LTD').contracts[0];
    assert.deepEqual([c.item_name, c.budget['2027-01'].amount, c.now.lockin_end], ['Facility Management Services', 90000, '2027-10-31']);
    assert.ok(rowOf(await view(call), 'ACME LTD').history.some(h => /Monthly Billing/.test(h.field) && h.effective === '2026-12-16'), 'history keeps the effective date');
    assert.equal((await call('3', 'DELETE', `${u}?company=devx`)).status, 200);
    assert.equal(rowOf(await view(call), 'ACME LTD').contracts.length, 0, 'line removed');
  } finally { close(); }
});
const IN_r2 = x => Math.round(x * 100) / 100;

test('API: removing an item line added by mistake (10 Dec 2026) — the duplicate goes, the amount line then takes the item; a line kept before items can go too', async () => {
  const { call, close } = await app();
  const Z = encodeURIComponent('z:1:11');
  const def = { clients: {}, others: [], bank: {}, imports: [] };
  try {
    // ₹62,060 entered before item lines existed (kept on the row itself), then "+ item" Managed office Space by mistake
    await H.store.update('inflow_devx', def, d => { d.clients = d.clients || {}; d.clients['z:1:11'] = { id: 'z:1:11', source: 'zoho', zoho_cname: 'ACME LTD', zoho_bname: 'Amd_The First', monthly_amount: 62060, src: { monthly_amount: 'manual' }, history: [] }; });
    const add = await call('3', 'POST', `/inflow/clients/${Z}/contracts`, { company: 'devx', item_id: '700', item_name: 'Managed office Space' });
    assert.equal(add.status, 200);
    let c = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual(c.contracts.map(k => [k.id, k.item_name, k.now.monthly_amount]), [['c0', '', 62060], [add.body.contract.id, 'Managed office Space', '']], 'two lines, as on the screen');
    // giving the amount line the same item is refused, saying what to do
    const dup = await call('3', 'PUT', `/inflow/clients/${Z}/contracts/c0`, { company: 'devx', item_id: '700', item_name: 'Managed office Space' });
    assert.equal(dup.status, 409); assert.match(dup.body.error, /remove the line you do not need first/);
    assert.equal((await call('2', 'DELETE', `/inflow/clients/${Z}/contracts/${add.body.contract.id}?company=devx`)).status, 403, 'a viewer cannot remove');
    assert.equal((await call('3', 'DELETE', `/inflow/clients/${Z}/contracts/${add.body.contract.id}?company=devx`)).status, 200);
    assert.equal((await call('3', 'PUT', `/inflow/clients/${Z}/contracts/c0`, { company: 'devx', item_id: '700', item_name: 'Managed office Space' })).status, 200, 'now the amount line takes the item');
    c = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual(c.contracts.map(k => [k.item_name, k.now.monthly_amount]), [['Managed office Space', 62060]]);
    assert.deepEqual([c.budget['2026-11'].amount, c.cells['2026-11'].citem], [62060, 90000], 'one line again, compared with its item');
    assert.ok(c.history.some(h => /Item line removed: Managed office Space/.test(h.field)), 'kept in the history');
    // the line kept before item lines existed (no item) can be removed as well
    await H.store.update('inflow_devx', def, d => { d.clients['z:3:12'] = { id: 'z:3:12', source: 'zoho', zoho_cname: 'WIDGETS PVT LTD', zoho_bname: 'Pun_Solitaire', monthly_amount: 5000, history: [] }; });
    assert.equal((await call('3', 'DELETE', `/inflow/clients/${encodeURIComponent('z:3:12')}/contracts/c0?company=devx`)).status, 200);
    assert.equal(rowOf(await view(call), 'WIDGETS PVT LTD').contracts.length, 0);
    assert.equal((await call('3', 'DELETE', `/inflow/clients/${Z}/contracts/nope?company=devx`)).status, 404);
  } finally { close(); }
});

test('API: comments on a month\'s Difference (19 Dec 2026) — client row and item row, replace (earlier kept), remove, limits, rights; kept across a refresh and an import', async () => {
  const { w, ctx, call, base: api, close } = await app();
  const Z = encodeURIComponent('z:1:11');
  const u = `/inflow/clients/${Z}/diff-notes`;
  const base = { company: 'devx', zoho_cname: 'ACME LTD', zoho_bname: 'Amd_The First' };
  try {
    // a client that has no saved row yet (only Zoho invoices): the comment starts it
    assert.equal((await call('2', 'PUT', u, { ...base, month: '2026-11', text: 'Billed for extra seats' })).status, 403, 'a viewer reads, cannot write');
    const first = await call('3', 'PUT', u, { ...base, month: '2026-11', text: '  Billed for 2 extra seats (Nov only)\r\nagreed by mail  ' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.body.note.text, first.body.note.by], ['Billed for 2 extra seats (Nov only)\nagreed by mail', 'Planner P'], 'trimmed, one kind of line break');
    let c = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual(Object.keys(c.diff_notes), ['2026-11']);
    assert.equal(c.diff_notes['2026-11'].text, 'Billed for 2 extra seats (Nov only)\nagreed by mail');
    assert.ok(c.history.some(h => h.field === 'Difference comment Nov-26' && h.from === null), 'in the client\'s history');
    // the same text again changes nothing; a new text keeps the one it replaces under "earlier"
    const same = await call('3', 'PUT', u, { ...base, month: '2026-11', text: 'Billed for 2 extra seats (Nov only)\nagreed by mail' });
    assert.deepEqual(same.body.changed, []);
    await call('1', 'PUT', u, { ...base, month: '2026-11', text: 'Extra seats — credit note to follow' });
    c = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual([c.diff_notes['2026-11'].text, c.diff_notes['2026-11'].by, c.diff_notes['2026-11'].earlier.map(e => e.by)], ['Extra seats — credit note to follow', 'Admin A', ['Planner P']]);
    // an item line's own row
    const add = await call('3', 'POST', `/inflow/clients/${Z}/contracts`, { company: 'devx', item_id: '701', item_name: 'Facility Management Services', fields: { monthly_amount: 12000 } });
    const cid = add.body.contract.id;
    assert.equal((await call('3', 'PUT', u, { ...base, month: '2026-12', contract: cid, text: 'FMS billed quarterly' })).status, 200);
    assert.equal((await call('3', 'PUT', u, { ...base, month: '2026-12', contract: 'nope', text: 'x' })).status, 404, 'unknown item line');
    c = rowOf(await view(call), 'ACME LTD');
    assert.equal(c.contracts.find(k => k.id === cid).diff_notes['2026-12'].text, 'FMS billed quarterly');
    assert.equal(c.diff_notes['2026-12'], undefined, 'the item row\'s comment is not the client row\'s');
    assert.ok(c.history.some(h => h.field === 'Difference comment Dec-26 · Facility Management Services'));
    // limits
    assert.equal((await call('3', 'PUT', u, { ...base, month: 'Nov-26', text: 'x' })).status, 400, 'a month is YYYY-MM');
    const long = await call('3', 'PUT', u, { ...base, month: '2026-11', text: 'x'.repeat(501) });
    assert.equal(long.status, 400); assert.match(long.body.error, /up to 500 characters/);
    assert.equal((await call('3', 'PUT', u, { ...base, month: '2026-11', text: { a: 1 } })).status, 400);
    assert.equal((await call('3', 'PUT', '/inflow/clients/bad%20id/diff-notes', { ...base, month: '2026-11', text: 'x' })).status, 400);
    // kept when Zoho is read again (a changed invoice) and when the client list is imported back
    w.invoices[0].last_modified_time = '2026-12-01T10:00:00+0530'; w.invoices[0].balance = 0;
    await ctx.inflow.step('devx', { until: Date.now() + 60000 });
    c = rowOf(await view(call), 'ACME LTD');
    assert.equal(c.diff_notes['2026-11'].text, 'Extra seats — credit note to follow', 'kept across a refresh');
    const list = Buffer.from(await (await fetch(`${api}/inflow/client-list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer());
    const imp = await upload(call, list);
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    c = rowOf(await view(call), 'ACME LTD');
    assert.deepEqual([c.diff_notes['2026-11'].text, c.contracts.find(k => k.id === cid).diff_notes['2026-12'].text], ['Extra seats — credit note to follow', 'FMS billed quarterly'], 'kept across an import of the client list');
    // removing it
    const rm = await call('3', 'PUT', u, { ...base, month: '2026-11', text: '' });
    assert.equal(rm.body.note, null);
    c = rowOf(await view(call), 'ACME LTD');
    assert.equal(c.diff_notes['2026-11'], undefined);
    assert.ok(c.history.some(h => h.field === 'Difference comment Nov-26' && h.to === '(removed)'));
    assert.equal(c.contracts.find(k => k.id === cid).diff_notes['2026-12'].text, 'FMS billed quarterly', 'the other comment stays');
  } finally { close(); }
});
