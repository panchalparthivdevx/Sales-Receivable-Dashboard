'use strict';

// Electricity Charges in the Client Receivables layout (18 Dec 2026, the user's format): one table, Branch → Vendor (a line per vendor
// per branch, never per office), meter / consumer numbers read from the bill lines, the monthly amount the only hand-kept column (A),
// and per month Basic Amount (B), GST, Bill Amount, payments and Outstanding from the Zoho bills; the API (rights, only the monthly
// amount, its own store apart from Rent) and the vendor list download → fill → import.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const R = require('../lib/rent');
const IN = require('../lib/inflow');

const ACC = new Map([['a_el', 'electricity'], ['a_rent', 'rent']]);
const line = (acc, amt, d = '', tax = 0, tds = 0) => ({ acc, an: acc, d, amt, tax, tn: tax ? 'GST18' : '', tds });
function bill({ id, date, vid, vn, br = 'Amd_Gift City_Gandhinagar', lines, tds = 0, pays = [], creds = [], status = 'open' }) {
  const sub = lines.reduce((s, l) => s + l.amt, 0), tax = lines.reduce((s, l) => s + l.tax, 0), total = sub + tax - tds;
  const paid = pays.reduce((s, p) => s + p.amt, 0) + creds.reduce((s, c) => s + c.amt, 0);
  return { id, no: `E-${id}`, date, due: date, status, vid, vn, br, ref: '', sub, tax, tds, total, bal: IN.r2(total - paid), adj: 0, lines,
    pays: pays.map((p, i) => ({ pid: p.pid || `p${id}${i}`, no: `PAY-${id}-${i}`, date: p.date, apply: p.apply || p.date, amt: p.amt, ref: '', mode: '' })), creds };
}

test('meter / consumer numbers: "CONSUMER NO.-4000857", a bare 9–12 digit number; never amounts, dates or unit counts', () => {
  const M = texts => R.metersOf('GIFT Power Company Limited-Electricity', texts);
  assert.deepEqual(M(['Gift City  electricity   CONSUMER NO.-4000857', 'Gift City  electricity   CONSUMER NO.-4000856 ']), ['4000856', '4000857']);
  assert.deepEqual(M(['Block F 2Nd Floor ', '15127003589']), ['15127003589']);
  assert.deepEqual(M(['Torrent Power A-1101 + B-1101', 'Customer ID : 100674234']), ['100674234']);
  assert.deepEqual(M(['Electricity Reading 309387 Units dt aug', 'Electricity Units Charges 1,52,802.00', 'bill month - 01-07-2026 To Date 31-07-2026', 'Amount 123456789.50']), []);
});

test('electricity parts: never split per office; the meters of the part; rent lines on the same bill stay out', () => {
  const b = bill({ id: '1', date: '2026-11-05', vid: '901', vn: 'PASCHIM GUJARAT VIJ COMPANY LIMITED', br: 'Raj_Rajkot',
    lines: [line('a_el', 6000, 'Amount paid for Electricity Rajkot\noffice 402'), line('a_el', 4000, 'Amount paid for Electricity Rajkot\noffice 301 15127003589'), line('a_rent', 50000, 'Office No. 402 rent')] });
  const ps = R.partsOf([b], new Map([['a_el', 'electricity']]), { offices: false });
  assert.deepEqual(ps.map(p => [p.kind, p.office, p.basic, p.meters]), [['electricity', '', 10000, ['15127003589']]]);
  assert.deepEqual(R.partsOf([b], new Map([['a_el', 'electricity']])).map(p => p.office).sort(), ['301', '402'], 'the rent layout would split it per office');
});

const MONTHS = IN.monthsBetween('2026-11', '2027-02');
function world() {
  return [
    // one vendor, two meters at one branch: one line; GST 18%; paid in full
    bill({ id: '11', date: '2026-11-04', vid: '901', vn: 'GIFT Power Company Limited-Electricity', lines: [line('a_el', 50000, 'Gift City electricity CONSUMER NO.-4000857', 9000)], pays: [{ date: '2026-11-20', amt: 59000 }] }),
    bill({ id: '12', date: '2026-11-04', vid: '901', vn: 'GIFT Power Company Limited-Electricity', lines: [line('a_el', 20000, 'Gift City electricity CONSUMER NO.-4000856', 3600)] }),
    bill({ id: '13', date: '2026-12-03', vid: '901', vn: 'GIFT Power Company Limited-Electricity', lines: [line('a_el', 52000, 'Gift City electricity CONSUMER NO.-4000857', 9360)] }),
    // the same vendor at another branch: another line
    bill({ id: '14', date: '2026-11-06', vid: '901', vn: 'GIFT Power Company Limited-Electricity', br: 'Amd_Gift City_Tower 2', lines: [line('a_el', 8000, 'CONSUMER NO.-4000999', 1440)] }),
    // a landlord's recharge with TDS on a rent bill: only the electricity line, its share of TDS and payments
    bill({ id: '21', date: '2026-11-01', vid: '902', vn: 'Savitri Leasing and Finance Limited-Electricity', br: 'Amd_Savitri_Vad',
      lines: [line('a_el', 10000, 'ELECTRICITY EXPENSE', 1800), line('a_rent', 90000, 'Office rent', 16200)], tds: 10000, pays: [{ date: '2026-11-25', amt: 50000 }] }),
    // older, unpaid → a notice; void → left out
    bill({ id: '31', date: '2026-09-02', vid: '903', vn: 'Torrent Power C-03', br: 'Amd_Binori B Square_3', lines: [line('a_el', 7000, 'Electricity Expense', 1260)] }),
    bill({ id: '32', date: '2026-11-02', vid: '903', vn: 'Torrent Power C-03', br: 'Amd_Binori B Square_3', lines: [line('a_el', 99999, 'Electricity Expense')], status: 'void' }),
  ];
}

test('the view: one table, a line per vendor per branch, meters, GST and Bill Amount, outstanding after TDS, monthly amount, notices', () => {
  const doc = { rows: {} };
  const id = R.rowId('electricity', '901', 'Amd_Gift City_Gandhinagar', '');
  doc.rows[id] = { id, kind: 'electricity', vid: '901', owner: 'GIFT Power Company Limited-Electricity', branch: 'Amd_Gift City_Gandhinagar', office_auto: '',
    contract: { versions: [{ from: '', fields: { monthly_amount: 75000 } }, { from: '2027-01-01', fields: { monthly_amount: 80000 } }], by_month: { '2026-12': 70000 } }, history: [] };
  // a rent line kept in the same doc by mistake never shows here
  doc.rows.rx = { id: 'rx', kind: 'rent', vid: '902', owner: 'x', branch: 'y', office_auto: '', contract: { versions: [], by_month: {} } };
  const v = R.buildRent({ bills: world(), accKind: ACC, doc, months: MONTHS, from: '2026-11', today: '2026-12-18', register: 'electricity' });
  assert.deepEqual(v.tables.map(t => [t.kind, t.label]), [['electricity', 'Electricity Charges']]);
  const rows = v.tables[0].rows;
  assert.deepEqual(rows.map(r => `${r.branch} | ${r.owner} | ${r.office}`), [
    'Amd_Gift City_Gandhinagar | GIFT Power Company Limited-Electricity | ',
    'Amd_Gift City_Tower 2 | GIFT Power Company Limited-Electricity | ',
    'Amd_Savitri_Vad | Savitri Leasing and Finance Limited-Electricity | ',
  ], 'branch order; the void bill and the September-only line are not shown');
  const g = rows[0];
  assert.deepEqual(g.meters, ['4000856', '4000857'], 'two meters on one line');
  const n = g.cells['2026-11'];
  assert.deepEqual([n.basic, n.gst, n.inv, n.received, n.out, n.n], [70000, 12600, 82600, 59000, 23600, 2]);
  assert.deepEqual(n.dates, ['2026-11-20']);
  assert.deepEqual(['2026-11', '2026-12', '2027-01', '2027-02'].map(m => g.budget[m].amount), [75000, 70000, 80000, 80000], 'monthly amount: terms, a month\'s own, a dated change');
  // the landlord's recharge: its share of the bill (11,800 of 1,18,000 = 10%) carries 10% of the TDS and of the payment
  const s = rows[2].cells['2026-11'];
  assert.deepEqual([s.basic, s.gst, s.inv, s.tds, s.rec, s.received, s.out], [10000, 1800, 11800, 1000, 10800, 5000, 5800]);
  assert.equal(v.notices.earlier.electricity.count, 1);
  assert.equal(v.notices.earlier.electricity.out, 8260);
  assert.equal(v.notices.not_stated, 0, 'no office numbers in this register');
  assert.deepEqual(v.tables[0].totals['2026-11'].budget, 75000);
  assert.equal(v.tables[0].totals['2026-11'].gst, 12600 + 1440 + 1800);
  // as of 19 Nov the GIFT payment of 20 Nov is not made yet
  const early = R.buildRent({ bills: world(), accKind: ACC, doc, months: MONTHS, from: '2026-11', asOf: '2026-11-19', today: '2026-12-18', register: 'electricity' });
  assert.equal(early.tables[0].rows[0].cells['2026-11'].out, 82600);
  // the rent layout over the same bills is unchanged by the electricity lines
  const rent = R.buildRent({ bills: world(), accKind: ACC, doc: {}, months: MONTHS, from: '2026-11', today: '2026-12-18' });
  assert.deepEqual(rent.tables.map(t => `${t.kind}:${t.rows.length}`), ['rent:1', 'cam:0']);
});

// ── API ──────────────────────────────────────────────────────────────────────

async function app() {
  H.tempDirs();
  const ws = world();
  await H.store.write('coa_devx', { at: new Date().toISOString(), rows: [{ id: 'a_rent', name: 'Office Rent', parent: '', active: true }, { id: 'a_el', name: 'Electricity Expense', parent: '', active: true }] });
  const byM = {};
  for (const b of ws) { const m = b.date.slice(0, 7); (byM[m] = byM[m] || {})[b.id] = b; }
  for (const [m, bills] of Object.entries(byM)) await H.store.write(`bd_devx_${m}`, { bills });
  await H.store.write('bdi_devx', { months: Object.keys(byM).sort() });
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'mgmt', name: 'Mgmt View', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: {} } } },
    { id: '3', username: 'plan', name: 'Planner P', role: 'user', active: true, permissions: { cashflow: { enabled: true, sections: { cf_plan: true } } } },
  ];
  router.init({ zr: { get: async () => { throw new Error('no Zoho in this test'); }, list: async () => ({ rows: [] }) }, readSynced: async () => null, loadUsers: async () => USERS, now: () => new Date('2026-12-18T06:30:00Z'), log: { error() {} } });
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
const elecView = async call => (await call('2', 'GET', '/elec/view?company=devx&from=2026-11')).body;
const lineOf = (v, vendor, branch) => v.tables.flatMap(t => t.rows).find(r => r.owner === vendor && (branch === undefined || r.branch === branch));
const send = l => ({ kind: l.kind, vid: l.vid, owner: l.owner, branch: l.branch_auto, office_auto: l.office_auto });

test('API: the view, the monthly amount (first entry, change from a date, a month\'s own), only that field; rights; apart from Rent', async () => {
  const { call, close } = await app();
  try {
    let v = await elecView(call);
    // the September-only line shows too: its bill is in the combined months Apr-26 to Oct-26 before Nov-26 (22 Dec 2026)
    assert.deepEqual(v.tables.map(t => `${t.label}:${t.rows.length}`), ['Electricity Charges:4']);
    assert.equal(v.prior.key, '2026-04..2026-10');
    const sep = lineOf(v, 'Torrent Power C-03');
    assert.deepEqual([sep.cells['2026-04..2026-10'].basic, sep.cells['2026-04..2026-10'].out, sep.cells['2026-09']], [7000, 8260, undefined], 'in the block, not as a month of its own');
    assert.equal(v.notices.earlier.electricity.count, 0, 'no longer "before the months shown"');
    assert.deepEqual(v.roots, { electricity: ['Electricity Expense'] });
    const g = lineOf(v, 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar');
    const u = `/elec/rows/${g.id}`;
    assert.equal((await call('2', 'PUT', u, { company: 'devx', line: send(g), fields: { monthly_amount: 75000 } })).status, 403, 'a viewer cannot');
    assert.equal((await call('3', 'PUT', u, { company: 'devx', line: send(g), fields: { monthly_amount: 75000 } })).status, 200);
    const other = await call('3', 'PUT', u, { company: 'devx', fields: { escalation_pct: 5 } });
    assert.equal(other.status, 400); assert.match(other.body.error, /keeps only/);
    assert.equal((await call('3', 'PUT', u, { company: 'devx', office_label: '1001' })).status, 400, 'no office numbers here');
    assert.equal((await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 80000 } })).status, 400, 'a change needs a date or "correction"');
    assert.equal((await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 80000 }, from: '2027-01-01' })).status, 200);
    assert.equal((await call('3', 'PUT', u, { company: 'devx', by_month: { '2026-12': 70000 } })).status, 200);
    v = await elecView(call);
    const x = lineOf(v, 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar');
    assert.deepEqual(['2026-11', '2026-12', '2027-01'].map(m => x.budget[m].amount), [75000, 70000, 80000]);
    assert.deepEqual(x.meters, ['4000856', '4000857']);
    // the branch of a line billed under the wrong branch
    const s = lineOf(v, 'Savitri Leasing and Finance Limited-Electricity');
    assert.equal((await call('3', 'PUT', `/elec/rows/${s.id}`, { company: 'devx', line: send(s), branch_label: 'Amd_Gift City_Tower 2' })).status, 200);
    assert.equal(lineOf(await elecView(call), 'Savitri Leasing and Finance Limited-Electricity').branch, 'Amd_Gift City_Tower 2');
    // a forged line is refused; a rent line id is unknown here
    assert.equal((await call('3', 'PUT', u.replace(/.$/, u.endsWith('0') ? '1' : '0'), { company: 'devx', line: send(g), fields: { monthly_amount: 1 } })).status, 400);
    // kept apart: elec_devx, not rent_devx
    assert.ok(Object.keys((await H.store.read('elec_devx', {})).rows).includes(g.id));
    assert.equal(await H.store.read('rent_devx', null), null, 'nothing written to the Rent Expense store');
    const rent = (await call('2', 'GET', '/rent/view?company=devx&from=2026-11')).body;
    assert.deepEqual(rent.tables.map(t => `${t.kind}:${t.rows.length}`), ['rent:1', 'cam:0']);
    // take the dated change back
    assert.equal((await call('3', 'DELETE', `${u}/versions/2027-01-01?company=devx`)).status, 200);
    assert.equal(lineOf(await elecView(call), 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar').budget['2027-01'].amount, 75000);
  } finally { close(); }
});

test('API: vendor list download → fill → import (Row ID, Effective From); only the monthly amount is taken; a second import changes nothing', async () => {
  const { call, base, close } = await app();
  const download = async () => Buffer.from(await (await fetch(`${base}/elec/list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer());
  const upload = async (buf, dry) => { const f = new FormData(); f.append('company', 'devx'); if (dry) f.append('dry_run', '1'); f.append('file', new Blob([buf]), 'Electricity vendor list.xlsx'); return call('3', 'POST', '/elec/import', f); };
  const serial = iso => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400e3;
  const rebuild = ws => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Electricity Charges'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
  try {
    const book = XLSX.read(await download(), { type: 'buffer' });
    assert.deepEqual(book.SheetNames, ['Electricity Charges']);
    const ws = book.Sheets['Electricity Charges'];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    assert.deepEqual(rows.find(r => r[0] === 'Branch Name').slice(0, 4), ['Branch Name', 'Vendor Name', 'Meter / Consumer No. (from the Zoho bills)', 'Monthly Billing / Contract Amount / Budgeted Amount']);
    const at = (vendor, branch) => rows.findIndex(r => r[1] === vendor && r[0] === branch);
    const put = (R0, C, c) => { ws[XLSX.utils.encode_cell({ r: R0, c: C })] = c; };
    const r1 = at('GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar'), r2 = at('Savitri Leasing and Finance Limited-Electricity', 'Amd_Savitri_Vad');
    assert.equal(rows[r1][2], '4000856, 4000857');
    put(r1, 3, { t: 'n', v: 75000 }); put(r2, 3, { t: 'n', v: 12000 });
    const filled = rebuild(ws);
    const dry = await upload(filled, true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.deepEqual([dry.body.counts.updated, dry.body.counts.not_found], [2, 0]);
    assert.equal(lineOf(await elecView(call), 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar').contract.now.monthly_amount, '', 'a check saves nothing');
    assert.equal((await upload(filled)).body.counts.updated, 2);
    let v = await elecView(call);
    assert.deepEqual(['2026-11', '2027-02'].map(m => lineOf(v, 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar').budget[m].amount), [75000, 75000]);
    assert.equal(lineOf(v, 'Savitri Leasing and Finance Limited-Electricity').budget['2026-11'].amount, 12000);
    // downloaded again and imported back unchanged
    const again = await upload(await download());
    assert.deepEqual([again.body.counts.updated, again.body.counts.not_found], [0, 0]);
    // a new amount from a date
    put(r1, 3, { t: 'n', v: 82000 }); put(r1, 4, { t: 'n', v: serial('2027-01-01'), z: 'dd-mmm-yyyy' });
    const dated = await upload(rebuild(ws));
    assert.deepEqual(dated.body.actions.find(a => a.owner === 'GIFT Power Company Limited-Electricity' && a.branch === 'Amd_Gift City_Gandhinagar').changes, ['monthly_amount']);
    v = await elecView(call);
    assert.deepEqual(['2026-12', '2027-01'].map(m => lineOf(v, 'GIFT Power Company Limited-Electricity', 'Amd_Gift City_Gandhinagar').budget[m].amount), [75000, 82000]);
    // a rent owner list is not taken as an electricity list
    const rentList = Buffer.from(await (await fetch(`${base}/rent/list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer());
    const wrong = await upload(rentList, true);
    assert.equal(wrong.body.counts.updated, 0);
    assert.match(wrong.body.warnings.join(' '), /Vendor Name/);
  } finally { close(); }
});
