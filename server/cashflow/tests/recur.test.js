'use strict';

// Recurring Expense and Recurring AMC Expense (21 Dec 2026, the user's format = the Electricity Charges layout with "Vendor Category"
// in front). The user's choices: Recurring = lines booked to the recurring heads (housekeeping, security, internet, tea / coffee,
// vending, parking); AMC = lines booked to the AMC accounts, plus every line of a bill tagged "AMC (Annual Main. Contract)" in Zoho
// that is booked outside every tab. A line on another tab's account (rent, CAM, electricity, recurring) stays in that tab.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const CL = require('../lib/classify');
const CFG = require('../lib/config');
const R = require('../lib/rent');
const IN = require('../lib/inflow');
const SY = require('../lib/sync');

const CATS = CFG.DEFAULTS.categories;
const COA = H.COA.map(a => ({ id: a.account_id, name: a.account_name, parent: a.parent_account_name }));
const line = (acc, amt, d = '', tax = 0, tds = 0) => ({ acc, an: H.COA.find(a => a.account_id === acc)?.account_name || acc, d, amt, tax, tn: tax ? 'GST18' : '', tds });
function bill({ id, date, vid, vn, br = 'Amd_Binori B Square_3', lines, tds = 0, pays = [], status = 'open', vc = '', vm = '' }) {
  const sub = lines.reduce((s, l) => s + l.amt, 0), tax = lines.reduce((s, l) => s + l.tax, 0), total = sub + tax - tds;
  const paid = pays.reduce((s, p) => s + p.amt, 0);
  return { id, no: `B-${id}`, date, due: date, status, vid, vn, br, ref: '', sub, tax, tds, total, bal: IN.r2(total - paid), adj: 0, lines, vc, vm,
    pays: pays.map((p, i) => ({ pid: `p${id}${i}`, no: `PAY-${id}-${i}`, date: p.date, apply: p.date, amt: p.amt, ref: '', mode: '' })), creds: [] };
}

test('the categories: Recurring Expense between Rent and Electricity, Recurring AMC Expense after Electricity; the AMC tag', () => {
  assert.deepEqual(CFG.CATEGORY_ORDER, ['brokerage', 'rent', 'recurring', 'electricity', 'amc']);
  assert.equal(CATS.recurring.label, 'Recurring Expense'); assert.equal(CATS.amc.label, 'Recurring AMC Expense');
  assert.equal(CL.claimOf('AMC (Annual Main. Contract)', CATS), 'amc');
  assert.equal(CL.claimOf(' amc ', CATS), 'amc');
  assert.equal(CL.claimOf('Maintanance Vendor', CATS), '', 'only the AMC tag brings a bill in; "Maintanance Vendor" bills are read, then go by account');
  assert.equal(CL.claimOf('Recurring', CATS), '');
  assert.equal(CL.claimOf('', CATS), '');
  // the tag is saved by Settings like the other lists
  assert.deepEqual(CFG.cleanCategoryPatch({ amc: { claim_bill_vendor_categories: 'AMC, Annual Maintenance ' } }).amc.claim_bill_vendor_categories, ['amc', 'annual maintenance']);
});

test('a tagged AMC bill: its lines booked outside every tab are AMC; lines on rent, CAM, electricity or recurring accounts stay there', () => {
  const accCat = CL.accountCategories(COA, CATS);
  const taken = CL.takenAccounts(COA, CATS, CFG.CAM_ROOTS);
  const b = bill({ id: '1', date: '2026-11-03', vid: 'v1', vn: 'Daikin Airconditioning India Private Limited', vc: 'AMC (Annual Main. Contract)',
    lines: [line('a_rm', 40000, 'AC AMC Q3', 7200), line('a_hk', 10000, 'Housekeeping', 1800), line('a_pm', 5000, 'CAM', 900), line('a_el', 3000, 'Electricity', 540)] });
  const parts = CL.partsOf(b, accCat, { claim: CL.claimOf(b.vc, CATS), taken });
  assert.deepEqual(parts.map(p => [p.category, p.basic]).sort(), [['amc', 40000], ['electricity', 3000], ['recurring', 10000]], 'CAM is no category and is not taken by the tag');
  assert.deepEqual(CL.partsOf(b, accCat).map(p => p.category).sort(), ['electricity', 'recurring'], 'without the tag the Repairs line is in no tab');
  assert.deepEqual(CL.partsOf({ ...b, vc: 'Maintanance Vendor' }, accCat, { claim: CL.claimOf('Maintanance Vendor', CATS), taken }).map(p => p.category).sort(), ['electricity', 'recurring']);
});

const MONTHS = IN.monthsBetween('2026-11', '2027-01');
function world() {
  return [
    // housekeeping at Binori: two bills in November (two heads under one vendor line), a sub-account of the head; partly paid
    bill({ id: '11', date: '2026-11-05', vid: '701', vn: 'Updater Services Ltd (UDS)', vc: 'Recurring', vm: 'Recurring Vendors',
      lines: [line('a_hk_binori', 60000, 'Housekeeping Nov-26', 10800)], tds: 1200, pays: [{ date: '2026-11-28', amt: 50000 }] }),
    bill({ id: '12', date: '2026-11-20', vid: '701', vn: 'Updater Services Ltd (UDS)', vc: 'Recurring', vm: 'Recurring Vendors',
      lines: [line('a_sec', 40000, 'Security Nov-26', 7200)] }),
    // the same vendor at another branch: another line
    bill({ id: '13', date: '2026-11-07', vid: '701', vn: 'Updater Services Ltd (UDS)', br: 'Amd_The First', vc: 'Recurring', vm: 'Recurring Vendors', lines: [line('a_hk', 25000, '', 4500)] }),
    // a vendor without a master category: the latest bill's own category is shown
    bill({ id: '14', date: '2026-11-02', vid: '702', vn: 'ODS PROTECTIVE SERVICES PRIVATE LIMITED', vc: 'Others', lines: [line('a_sec', 30000, '', 5400)] }),
    bill({ id: '15', date: '2026-12-02', vid: '702', vn: 'ODS PROTECTIVE SERVICES PRIVATE LIMITED', vc: 'Recurring', lines: [line('a_sec', 30000, '', 5400)] }),
    // electricity on a "Recurring" vendor's bill: the Electricity tab's, never here
    bill({ id: '16', date: '2026-11-04', vid: '703', vn: 'Binori Torrent power -301', vc: 'Recurring', vm: 'Recurring Vendors', lines: [line('a_el', 90000, 'CONSUMER NO.-4000857')] }),
    // AMC: booked to the AMC account (no tag) …
    bill({ id: '21', date: '2026-11-10', vid: '704', vn: 'JS SYSTEMS AIR CONDITIONING', lines: [line('a_amc', 20000, 'AC AMC Nov', 3600)] }),
    // … tagged AMC, booked to the general Repairs account (with a housekeeping line that stays in Recurring)
    bill({ id: '22', date: '2026-11-12', vid: '705', vn: 'Daikin Airconditioning India Private Limited', vc: 'AMC (Annual Main. Contract)', vm: 'Repairs & Maint. Vendors',
      lines: [line('a_rm', 50000, 'VRV AMC 01-Nov-2026 To 31-Jan-2027', 9000), line('a_hk', 5000, 'Cleaning', 900)] }),
    // … a one-off repair on the general Repairs account, not tagged: no tab
    bill({ id: '23', date: '2026-11-14', vid: '706', vn: 'Alok Plumber', vc: 'Maintanance Vendor', lines: [line('a_rm', 9000)] }),
    // older and unpaid → the notice
    bill({ id: '31', date: '2026-10-05', vid: '701', vn: 'Updater Services Ltd (UDS)', vc: 'Recurring', vm: 'Recurring Vendors', lines: [line('a_hk_binori', 55000, '', 9900)] }),
  ];
}
const recurOpts = () => {
  const roots = CATS.recurring.account_roots;
  return { accKind: CL.accountCategories(COA, { recurring: { account_roots: roots } }), heads: CL.accountCategories(COA, Object.fromEntries(roots.map(r => [r, { account_roots: [r] }]))) };
};
const amcOpts = () => ({
  accKind: CL.accountCategories(COA, { amc: { account_roots: CATS.amc.account_roots } }),
  heads: CL.accountCategories(COA, Object.fromEntries(CATS.amc.account_roots.map(r => [r, { account_roots: [r] }]))),
  claim: { kind: 'amc', test: b => CL.claimOf(b.vc, CATS) === 'amc', taken: CL.takenAccounts(COA, CATS, CFG.CAM_ROOTS) },
});

test('Recurring Expense view: a line per vendor per branch, Vendor Category (master, else the latest bill\'s), expense heads, no meters', () => {
  const doc = { rows: {} };
  const id = R.rowId('recurring', '701', 'Amd_Binori B Square_3', '');
  doc.rows[id] = { id, kind: 'recurring', vid: '701', owner: 'Updater Services Ltd (UDS)', branch: 'Amd_Binori B Square_3', office_auto: '',
    contract: { versions: [{ from: '', fields: { monthly_amount: 95000 } }], by_month: { '2026-12': 99000 } }, history: [] };
  const v = R.buildRent({ bills: world(), ...recurOpts(), doc, months: MONTHS, from: '2026-11', today: '2026-12-21', register: 'recurring' });
  assert.deepEqual(v.tables.map(t => [t.kind, t.label]), [['recurring', 'Recurring Expense']]);
  const rows = v.tables[0].rows;
  assert.deepEqual(rows.map(r => `${r.category} | ${r.branch} | ${r.owner}`), [
    'Repairs & Maint. Vendors | Amd_Binori B Square_3 | Daikin Airconditioning India Private Limited',
    'Recurring | Amd_Binori B Square_3 | ODS PROTECTIVE SERVICES PRIVATE LIMITED',
    'Recurring Vendors | Amd_Binori B Square_3 | Updater Services Ltd (UDS)',
    'Recurring Vendors | Amd_The First | Updater Services Ltd (UDS)',
  ], 'branch order; the electricity bill and the untagged repair are not here; Daikin\'s housekeeping line is');
  const u = rows.find(r => r.owner.startsWith('Updater') && r.branch === 'Amd_Binori B Square_3');
  assert.deepEqual(u.heads, ['Housekeeping Service', 'Security Services'], 'the head an account is under, not the branch sub-account');
  assert.deepEqual(u.meters, []);
  const n = u.cells['2026-11'];
  assert.deepEqual([n.basic, n.gst, n.inv, n.tds, n.received, n.out, n.n], [100000, 18000, 118000, 1200, 50000, 66800, 2]);
  assert.deepEqual(['2026-11', '2026-12', '2027-01'].map(m => u.budget[m].amount), [95000, 99000, 95000]);
  assert.equal(rows.find(r => r.owner.startsWith('ODS')).category, 'Recurring', 'no master category: the latest bill\'s (Dec "Recurring", not Nov "Others")');
  assert.equal(v.notices.earlier.recurring.count, 1);
  assert.equal(v.notices.earlier.recurring.out, 64900);
  assert.equal(v.tables[0].totals['2026-11'].basic, 100000 + 25000 + 30000 + 5000);
  assert.deepEqual(v.owners['701'].map(o => [o.branch, o.heads.join('+'), o.category]), [['Amd_Binori B Square_3', 'Housekeeping Service+Security Services', 'Recurring Vendors'], ['Amd_The First', 'Housekeeping Service', 'Recurring Vendors']]);
  const bk = Object.values(v.bills).find(x => x.id === '12');
  assert.deepEqual([bk.category, bk.heads, bk.tagged], ['Recurring', ['Security Services'], false]);
});

test('Recurring AMC Expense view: the AMC account, and the tagged bill\'s Repairs line (marked); its housekeeping line and untagged repairs stay out', () => {
  const v = R.buildRent({ bills: world(), ...amcOpts(), doc: {}, months: MONTHS, from: '2026-11', today: '2026-12-21', register: 'amc' });
  const rows = v.tables[0].rows;
  assert.equal(v.tables[0].label, 'Recurring AMC Expense');
  assert.deepEqual(rows.map(r => [r.owner, r.cells['2026-11'].basic, r.tagged, r.heads.join(', '), r.category]), [
    ['Daikin Airconditioning India Private Limited', 50000, true, 'Repairs and Maintenance Expense', 'Repairs & Maint. Vendors'],
    ['JS SYSTEMS AIR CONDITIONING', 20000, false, 'Repairs and Maintenance Expense (AMC)', ''],
  ]);
  // the tagged bill is split: 59,000 of its 64,900 is AMC
  const d = Object.values(v.bills).find(x => x.id === '22');
  assert.equal(d.share, IN.r2(59000 / 64900 * 10000) / 10000);
  assert.equal(d.tagged, true);
  // without the claim the tagged bill's Repairs line is in no register
  const plain = R.buildRent({ bills: world(), ...amcOpts(), claim: null, doc: {}, months: MONTHS, from: '2026-11', today: '2026-12-21', register: 'amc' });
  assert.deepEqual(plain.tables[0].rows.map(r => r.owner), ['JS SYSTEMS AIR CONDITIONING']);
  // electricity keeps its meters; the rent layout is untouched by the new registers
  const el = R.buildRent({ bills: world(), accKind: CL.accountCategories(COA, { electricity: { account_roots: ['Electricity Expense'] } }), doc: {}, months: MONTHS, from: '2026-11', register: 'electricity' });
  assert.deepEqual(el.tables[0].rows.map(r => [r.owner, r.meters, r.category, r.heads]), [['Binori Torrent power -301', ['4000857'], '', []]]);
});

// ── The sync keeps the bills' tags; the Overview counts the tagged AMC bill ──────────────────────────────────────────────────

test('sync: the bills\' Vendor Category and the vendors\' master category kept in the index (no Zoho call); a tagged AMC bill teaches its vendor', async () => {
  H.tempDirs();
  const details = {
    '9101': H.rawBill({ id: '9101', date: '2026-11-05', vid: '701', vn: 'Updater Services Ltd (UDS)', lines: [{ acc: 'a_hk_binori', amt: 60000, tax: 10800 }] }),
    '9102': H.rawBill({ id: '9102', date: '2026-11-12', vid: '705', vn: 'Daikin Airconditioning India Private Limited', lines: [{ acc: 'a_rm', amt: 50000, tax: 9000 }] }),
    '9103': H.rawBill({ id: '9103', date: '2026-11-14', vid: '706', vn: 'Alok Plumber', lines: [{ acc: 'a_rm', amt: 9000 }] }),
  };
  const synced = { devx: {
    bills_fy: { window_from: '2026-04-01', synced_at: '2026-12-20T02:00:00Z', data: [
      H.listRow(details['9101'], { cf_vendor_category: 'Recurring ' }), H.listRow(details['9102'], { cf_vendor_category_formatted: 'AMC (Annual Main. Contract)' }),
      H.listRow(details['9103'], { cf_vendor_category: 'Maintanance Vendor ' })] },
    bills_open: { data: [] }, bills_overdue: { data: [] }, vendor_payments_fy: { data: [] },
    vendors_all: { data: [{ contact_id: '701', contact_name: 'Updater Services Ltd (UDS)', cf_vendor_category_formatted: 'Recurring Vendors' }, { contact_id: '705', contact_name: 'Daikin', cf_vendor_category_formatted: '' }] },
  } };
  const zr = H.fakeZr(details);
  const sync = SY.create({ zr, readSynced: async (co, e) => synced[co]?.[e] || null, cfgNow: async () => CFG.merge(null), log: { error() {} } });
  const st = await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual([st.candidates, st.fetched_last, st.errors.length], [3, 3, 0]);
  const idx = await H.store.read('bdi_devx', {});
  assert.deepEqual(idx.vc, { 9101: 'Recurring', 9102: 'AMC (Annual Main. Contract)', 9103: 'Maintanance Vendor' }, 'trimmed; the formatted value first');
  assert.deepEqual(idx.vm, { 701: 'Recurring Vendors' }, 'a blank master category is not kept');
  assert.deepEqual(idx.cats, { 9101: ['recurring'], 9102: ['amc'] }, 'the tagged bill is AMC; the untagged repair is in no tab');
  assert.deepEqual(Object.keys(idx.vendors).sort(), ['701', '705']);
  const loaded = await sync.loadBills('devx');
  assert.deepEqual(loaded.map(b => [b.id, b.vc, b.vm]).sort(), [['9101', 'Recurring', 'Recurring Vendors'], ['9102', 'AMC (Annual Main. Contract)', ''], ['9103', 'Maintanance Vendor', '']]);
  // the tag removed in Zoho: the next reading takes the list's value (the bill changed, so it is read again)
  synced.devx.bills_fy.data[1] = H.listRow({ ...details['9102'], last_modified_time: '2026-12-20T10:00:00+0530' }, { cf_vendor_category: '' });
  details['9102'].last_modified_time = '2026-12-20T10:00:00+0530';
  await sync.step('devx', { until: Date.now() + 60000 });
  const idx2 = await H.store.read('bdi_devx', {});
  assert.equal(idx2.vc['9102'], undefined);
  assert.equal(idx2.cats['9102'], undefined, 'no longer AMC');
  assert.ok(!(await H.store.read('bd_devx_2026-11', {})).bills['9102'].vc, 'the tag lives in the index, not in the stored bill');
});

// ── API ──────────────────────────────────────────────────────────────────────

async function app() {
  H.tempDirs();
  const ws = world();
  await H.store.write('coa_devx', { at: new Date().toISOString(), rows: COA.map(a => ({ ...a, active: true })) });
  const byM = {};
  for (const b of ws) { const m = b.date.slice(0, 7); const { vc, vm, ...kept } = b; (byM[m] = byM[m] || {})[b.id] = kept; } // eslint-disable-line no-unused-vars
  for (const [m, bills] of Object.entries(byM)) await H.store.write(`bd_devx_${m}`, { bills });
  await H.store.write('bdi_devx', { months: Object.keys(byM).sort(), vc: Object.fromEntries(ws.filter(b => b.vc).map(b => [b.id, b.vc])), vm: Object.fromEntries(ws.filter(b => b.vm).map(b => [b.vid, b.vm])) });
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'mgmt', name: 'Mgmt View', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: {} } } },
    { id: '3', username: 'plan', name: 'Planner P', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: { cf_plan: true } } } },
  ];
  const lists = { vendors_all: { data: [] }, bills_fy: { data: [] }, vendor_payments_fy: { data: [] } };
  router.init({ zr: { get: async () => { throw new Error('no Zoho in this test'); }, list: async () => ({ rows: [] }) }, readSynced: async (co, e) => lists[e] || null, loadUsers: async () => USERS, now: () => new Date('2026-12-21T06:30:00Z'), log: { error() {} } });
  const a = express(); a.use(express.json());
  a.use('/api/cashflow', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cashflow`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { call, base, close: () => server.close() };
}
const viewOf = async (call, path) => (await call('2', 'GET', `/${path}/view?company=devx&from=2026-11`)).body;
const lineOf = (v, vendor, branch) => v.tables.flatMap(t => t.rows).find(r => r.owner === vendor && (branch === undefined || r.branch === branch));
const send = l => ({ kind: l.kind, vid: l.vid, owner: l.owner, branch: l.branch_auto, office_auto: l.office_auto });

test('API: both views; the monthly amount only (rights, dated change, a month\'s own); each tab its own store; the Overview counts the tagged AMC bill', async () => {
  const { call, close } = await app();
  try {
    const rv = await viewOf(call, 'recur');
    assert.deepEqual(rv.tables.map(t => `${t.label}:${t.rows.length}`), ['Recurring Expense:4']);
    assert.deepEqual(rv.roots.recurring.slice(0, 3), ['Housekeeping Service', 'Housekeeping Material Expense', 'Security Services']);
    const av = await viewOf(call, 'amc');
    assert.deepEqual(av.tables[0].rows.map(r => [r.owner, r.tagged]), [['Daikin Airconditioning India Private Limited', true], ['JS SYSTEMS AIR CONDITIONING', false]]);
    const u = lineOf(rv, 'Updater Services Ltd (UDS)', 'Amd_Binori B Square_3');
    assert.deepEqual([u.category, u.heads], ['Recurring Vendors', ['Housekeeping Service', 'Security Services']]);
    const url = `/recur/rows/${u.id}`;
    assert.equal((await call('2', 'PUT', url, { company: 'devx', line: send(u), fields: { monthly_amount: 95000 } })).status, 403, 'a viewer cannot');
    assert.equal((await call('3', 'PUT', url, { company: 'devx', line: send(u), fields: { monthly_amount: 95000 } })).status, 200);
    const other = await call('3', 'PUT', url, { company: 'devx', fields: { security_deposit: 5 } });
    assert.equal(other.status, 400); assert.match(other.body.error, /Recurring Expense keeps only/);
    assert.equal((await call('3', 'PUT', url, { company: 'devx', fields: { monthly_amount: 99000 }, from: '2027-01-01' })).status, 200);
    assert.equal((await call('3', 'PUT', url, { company: 'devx', by_month: { '2026-12': 97000 } })).status, 200);
    const x = lineOf(await viewOf(call, 'recur'), 'Updater Services Ltd (UDS)', 'Amd_Binori B Square_3');
    assert.deepEqual(['2026-11', '2026-12', '2027-01'].map(m => x.budget[m].amount), [95000, 97000, 99000]);
    // an AMC line, its own store; a Recurring line id is unknown on the AMC routes
    const d = lineOf(av, 'Daikin Airconditioning India Private Limited');
    assert.equal((await call('3', 'PUT', `/amc/rows/${d.id}`, { company: 'devx', line: send(d), fields: { monthly_amount: 19667 } })).status, 200);
    assert.equal((await call('3', 'PUT', `/amc/rows/${u.id}`, { company: 'devx', line: send(u), fields: { monthly_amount: 1 } })).status, 400);
    assert.deepEqual(Object.keys((await H.store.read('recur_devx', {})).rows), [u.id]);
    assert.deepEqual(Object.keys((await H.store.read('amc_devx', {})).rows), [d.id]);
    assert.equal(await H.store.read('elec_devx', null), null);
    assert.equal(lineOf(await viewOf(call, 'amc'), 'Daikin Airconditioning India Private Limited').budget['2026-11'].amount, 19667);
    // the Overview (month view) has the same split: the tagged bill's Repairs line is AMC, its housekeeping line Recurring
    const ov = (await call('2', 'GET', '/view?company=devx&month=2026-11')).body;
    const parts = ov.rows.parts.filter(p => p.bill_id === '22').map(p => [p.category, p.basic]).sort();
    assert.deepEqual(parts, [['amc', 50000], ['recurring', 5000]]);
    assert.ok(!ov.rows.parts.some(p => p.bill_id === '23'), 'the untagged repair is in no tab');
    // the categories in Settings (config right) carry the AMC tag rule
    const meta = (await call('1', 'GET', '/meta')).body;
    assert.deepEqual(meta.category_config.amc.claim_bill_vendor_categories, ['amc']);
  } finally { close(); }
});

test('API: vendor list download (Vendor Category first) → fill → import; another tab\'s list is refused', async () => {
  const { call, base, close } = await app();
  const download = async path => Buffer.from(await (await fetch(`${base}/${path}/list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer());
  const upload = async (path, buf, dry) => { const f = new FormData(); f.append('company', 'devx'); if (dry) f.append('dry_run', '1'); f.append('file', new Blob([buf]), 'list.xlsx'); return call('3', 'POST', `/${path}/import`, f); };
  try {
    const book = XLSX.read(await download('recur'), { type: 'buffer' });
    assert.deepEqual(book.SheetNames, ['Recurring Expense']);
    const ws = book.Sheets['Recurring Expense'];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    assert.deepEqual(rows.find(r => r[0] === 'Vendor Category').slice(0, 5), ['Vendor Category', 'Branch Name', 'Vendor Name', 'Expense heads (from the Zoho bills)', 'Monthly Billing / Contract Amount / Budgeted Amount']);
    const r1 = rows.findIndex(r => r[2] === 'Updater Services Ltd (UDS)' && r[1] === 'Amd_Binori B Square_3');
    assert.deepEqual(rows[r1].slice(0, 4), ['Recurring Vendors', 'Amd_Binori B Square_3', 'Updater Services Ltd (UDS)', 'Housekeeping Service, Security Services']);
    ws[XLSX.utils.encode_cell({ r: r1, c: 4 })] = { t: 'n', v: 95000 };
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Recurring Expense');
    const filled = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const dry = await upload('recur', filled, true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.deepEqual([dry.body.counts.updated, dry.body.counts.not_found], [1, 0], 'the Vendor Category column is not read as the vendor');
    assert.equal((await upload('recur', filled)).body.counts.updated, 1);
    assert.equal(lineOf(await viewOf(call, 'recur'), 'Updater Services Ltd (UDS)', 'Amd_Binori B Square_3').budget['2026-11'].amount, 95000);
    assert.equal((await upload('recur', await download('recur'))).body.counts.updated, 0, 'imported back unchanged');
    // the AMC list: its own sheet; refused on the Recurring tab and the reverse; the Electricity list too
    const amcList = await download('amc');
    assert.deepEqual(XLSX.read(amcList, { type: 'buffer' }).SheetNames, ['Recurring AMC Expense']);
    const wrong = await upload('recur', amcList, true);
    assert.equal(wrong.status, 400); assert.match(wrong.body.error, /Recurring AMC Expense vendor list/);
    assert.equal((await upload('amc', filled, true)).status, 400);
    assert.match((await upload('amc', await download('elec'), true)).body.error, /Electricity Charges/);
    assert.equal((await upload('amc', amcList, true)).status, 200);
    // a row whose Vendor Category is blank in Zoho, its Row ID cleared: found by vendor and branch (the category column is never the vendor)
    const aws = XLSX.read(amcList, { type: 'buffer' }).Sheets['Recurring AMC Expense'];
    const arows = XLSX.utils.sheet_to_json(aws, { header: 1, raw: true, defval: '' });
    const js = arows.findIndex(r => r[2] === 'JS SYSTEMS AIR CONDITIONING');
    assert.equal(arows[js][0], '', 'no Vendor Category in Zoho');
    aws[XLSX.utils.encode_cell({ r: js, c: 4 })] = { t: 'n', v: 20000 };
    delete aws[XLSX.utils.encode_cell({ r: js, c: 7 })];
    const awb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(awb, aws, 'Recurring AMC Expense');
    const ar = await upload('amc', XLSX.write(awb, { type: 'buffer', bookType: 'xlsx' }));
    assert.deepEqual([ar.body.counts.updated, ar.body.counts.not_found], [1, 0], JSON.stringify(ar.body.actions));
    assert.equal(lineOf(await viewOf(call, 'amc'), 'JS SYSTEMS AIR CONDITIONING').budget['2026-11'].amount, 20000);
  } finally { close(); }
});
