'use strict';

// Rent Expense in the Client Receivables layout (14 Dec 2026): office numbers from the bill text and the owner's name, a bill split
// per kind (Rent / CAM) and office, Rent and CAM never mixed, an office with several owners, an owner with several offices kept apart,
// outstanding as of a date (TDS, part payments, advances), the lines' terms (dated changes) and the API: rights, office numbers,
// the owner list download → fill → import.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const R = require('../lib/rent');
const IN = require('../lib/inflow');
const K = require('../lib/contracts');

test('office numbers: from the bill text, else the owner\'s name; never floors, years or 5-digit numbers', () => {
  assert.deepEqual(R.descOffices('BINORI B SQUARE III Office No. 1001\nMonthly Lease Rent Dt. NOV-2026'), ['1001']);
  assert.deepEqual(R.descOffices('Office Nos. 206 & 207 rent for Nov'), ['206', '207']);
  assert.deepEqual(R.descOffices('Office No. 107, 1st Floor'), ['107']);
  assert.deepEqual(R.descOffices('Office No. 1101, 11th Floor, Tower B'), ['1101'], 'a floor is not an office');
  assert.deepEqual(R.descOffices('Office no:A -203 rent'), ['A-203']);
  assert.deepEqual(R.descOffices('Rent for the month of nov 2026'), []);
  assert.deepEqual(R.descOffices('Unit No. 12345'), [], 'not a 5-digit number');
  const N = s => R.nameOffices(s);
  assert.deepEqual([N('Chudasama Viraj Ruturaj (1001)'), N('Ekta Kinnal Parikh 206 & 207'), N('Bhavya Kavish Jain (SURAT 301 & 302)'), N('Anju Sharma (1012 New)'),
    N('ARVINDBHAI JASUBHAI PATEL (HUF) 206 & 207'), N('Bhavna Upendra Parikh (305-B)'), N('Palak Shah (A-1002)')],
  [['1001'], ['206', '207'], ['301', '302'], ['1012'], ['206', '207'], ['305-B'], ['A-1002']]);
  assert.deepEqual([N('11 Floor Synthesis Corporation'), N('Women Wonder World 1.2.3'), N('PRESTIGE BETA PROJECTS PRIVATE LIMITED _ Rent')], [[], [], []]);
});

const ACC = new Map([['a_rent', 'rent'], ['a_rent_binori', 'rent'], ['a_cam', 'cam']]);
const line = (acc, amt, d = '', tax = 0) => ({ acc, an: acc, d, amt, tax, tn: tax ? 'GST18' : '', tds: 0 });
function bill({ id, date, vid, vn, br = 'Amd_Binori B Square_3', lines, tds = 0, pays = [], creds = [], status = 'open' }) {
  const sub = lines.reduce((s, l) => s + l.amt, 0), tax = lines.reduce((s, l) => s + l.tax, 0), total = sub + tax - tds;
  const paid = pays.reduce((s, p) => s + p.amt, 0) + creds.reduce((s, c) => s + c.amt, 0);
  return { id, no: `B-${id}`, date, due: date, status, vid, vn, br, ref: '', sub, tax, tds, total, bal: IN.r2(total - paid), adj: 0, lines,
    pays: pays.map((p, i) => ({ pid: p.pid || `p${id}${i}`, no: `PAY-${id}-${i}`, date: p.date, apply: p.apply || p.date, amt: p.amt, ref: '', mode: '' })), creds };
}

test('a bill split per kind and office: each part its lines + GST over all lines, the TDS, payments and balance shared the same way', () => {
  const b = bill({ id: '1', date: '2026-11-01', vid: '501', vn: 'Priyal Vikramkumar Shah', tds: 10000,
    lines: [line('a_rent', 60000, 'Office No. 1003 rent Nov-26'), line('a_rent', 40000, 'Office No. 1004 rent Nov-26'), line('a_cam', 10000, 'Maintenance Nov-26', 1800), line('a_el', 5000, 'electricity')],
    pays: [{ date: '2026-11-20', amt: 50000 }] });
  const ps = R.partsOf([b], ACC);
  assert.deepEqual(ps.map(p => `${p.kind}|${p.office}`).sort(), ['cam|', 'rent|1003', 'rent|1004'], 'electricity stays out; rent per office; CAM apart');
  const p1003 = ps.find(p => p.office === '1003'), cam = ps.find(p => p.kind === 'cam');
  assert.equal(p1003.basic, 60000); assert.equal(cam.gross, 11800);
  assert.equal(p1003.tds, IN.r2(10000 * 60000 / 115000), 'bill TDS shared by Basic');
  assert.equal(IN.r2(ps.reduce((s, p) => s + p.net, 0) + b.total * 5000 / 116800), IN.r2(b.total), 'the shares (+ the electricity line) add up to the bill');
  assert.equal(p1003.pays[0].amt, IN.r2(50000 * 60000 / 116800));
});

test('an owner billing "405" on some lines and nothing on others is office 405 (even when the name says "404 & 405")', () => {
  const bs = [bill({ id: '1', date: '2026-11-01', vid: '502', vn: 'KUNAL KIRANBHAI SHETH (404 & 405)', lines: [line('a_rent', 30000, 'Office No. 405 rent')] }),
    bill({ id: '2', date: '2026-12-01', vid: '502', vn: 'KUNAL KIRANBHAI SHETH (404 & 405)', lines: [line('a_rent', 30000, 'Monthly rent Dec-26')] }),
    bill({ id: '3', date: '2026-11-01', vid: '503', vn: 'Ekta Kinnal Parikh 206 & 207', lines: [line('a_rent', 20000, 'Monthly rent')] })];
  assert.deepEqual(R.partsOf(bs, ACC).map(p => p.office), ['405', '405', '206 & 207']);
});

const MONTHS = IN.monthsBetween('2026-11', '2027-02');
function world() {
  return [
    // office 1019 & 1020: three owners (one office, an office total)
    bill({ id: '11', date: '2026-11-01', vid: '601', vn: 'Vasantkumar Revabhai Patel (1019 & 1020)', lines: [line('a_rent', 30000, 'Office No. 1019 & 1020')], tds: 3000, pays: [{ date: '2026-11-25', amt: 27000 }] }),
    bill({ id: '12', date: '2026-11-01', vid: '602', vn: 'Revabhai Ramabhai Patel (1019 & 1020)', lines: [line('a_rent', 30000, 'Office No. 1019 & 1020')], tds: 3000 }),
    bill({ id: '13', date: '2026-11-01', vid: '603', vn: 'Patel Industries (1019 & 1020)', lines: [line('a_rent', 40000, 'Office No. 1019 & 1020')] }),
    // one owner, two offices (two lines, never combined); the brief's example: ₹1,00,000, TDS ₹10,000, ₹50,000 paid in Nov, rest 5 Dec
    bill({ id: '21', date: '2026-11-01', vid: '501', vn: 'Priyal Vikramkumar Shah', lines: [line('a_rent', 100000, 'Office No. 1003')], tds: 10000, pays: [{ date: '2026-11-20', amt: 50000 }, { date: '2026-12-05', amt: 40000 }] }),
    bill({ id: '22', date: '2026-11-01', vid: '501', vn: 'Priyal Vikramkumar Shah', lines: [line('a_rent', 80000, 'Office No. 1004'), line('a_cam', 5000, 'CAM Office No. 1004', 900)] }),
    // an advance: paid 25 Oct, applied to the bill on 2 Nov
    bill({ id: '31', date: '2026-11-01', vid: '701', vn: 'MAHRATTA CHAMBER OF COMMERCE', br: 'Pun_Mccia_6Th Floor', lines: [line('a_rent', 200000, 'Rent on premises Nov 2026')], pays: [{ date: '2026-10-25', apply: '2026-11-02', amt: 200000 }] }),
    // older, unpaid → a notice, not in the months; void → left out
    bill({ id: '41', date: '2026-09-01', vid: '701', vn: 'MAHRATTA CHAMBER OF COMMERCE', br: 'Pun_Mccia_6Th Floor', lines: [line('a_rent', 150000, 'Rent Sep 2026')] }),
    bill({ id: '42', date: '2026-11-03', vid: '601', vn: 'Vasantkumar Revabhai Patel (1019 & 1020)', lines: [line('a_rent', 999999, 'Office No. 1019 & 1020')], status: 'void' }),
    // billed under the wrong branch in Zoho (office 317 is at Binori — the user, 14 Dec 2026)
    bill({ id: '51', date: '2026-11-01', vid: '801', vn: 'Mandar Tushar Soni (317)', br: 'Support Branch', lines: [line('a_rent', 50600, 'Office No. 317 rent Nov-26')], tds: 5060 }),
  ];
}

test('the view: Rent and CAM tables, an office with three owners, an owner with two offices apart, totals, as of a date, advances, notices', () => {
  const build = (asOf, doc) => R.buildRent({ bills: world(), accKind: ACC, doc, months: MONTHS, from: '2026-11', asOf, today: '2026-12-14' });
  const v = build(IN.FAR);
  const [rent, cam] = v.tables;
  assert.deepEqual([rent.label, cam.label], ['Rent', 'Maintenance (CAM)']);
  const off = o => rent.rows.filter(r => r.office === o).map(r => r.owner);
  assert.deepEqual(off('1019 & 1020'), ['Patel Industries (1019 & 1020)', 'Revabhai Ramabhai Patel (1019 & 1020)', 'Vasantkumar Revabhai Patel (1019 & 1020)'], 'three owners in one office');
  assert.deepEqual(rent.rows.filter(r => r.owner === 'Priyal Vikramkumar Shah').map(r => r.office), ['1003', '1004'], 'two offices, two lines');
  assert.deepEqual(cam.rows.map(r => `${r.owner}|${r.office}|${r.cells['2026-11'].inv}`), ['Priyal Vikramkumar Shah|1004|5900'], 'CAM apart');
  const p1003 = rent.rows.find(r => r.office === '1003');
  assert.deepEqual(['basic', 'inv', 'tds', 'rec', 'received', 'out'].map(k => p1003.cells['2026-11'][k]), [100000, 100000, 10000, 90000, 90000, 0]);
  assert.deepEqual(p1003.cells['2026-11'].dates, ['2026-11-20', '2026-12-05']);
  assert.equal(rent.totals['2026-11'].basic, 30000 + 30000 + 40000 + 100000 + 80000 + 200000 + 50600, 'void left out');
  // as of 30 Nov: the December payment not yet; the advance applied on 2 Nov counts
  const v30 = build('2026-11-30');
  const r30 = v30.tables[0].rows.find(r => r.office === '1003');
  assert.equal(r30.cells['2026-11'].out, 40000, '₹1,00,000 − ₹10,000 TDS − ₹50,000 = ₹40,000 at 30 Nov');
  assert.equal(v30.tables[0].rows.find(r => r.branch === 'Pun_Mccia_6Th Floor').cells['2026-11'].out, 0, 'the advance applied on 2 Nov');
  assert.equal(build('2026-11-01').tables[0].rows.find(r => r.branch === 'Pun_Mccia_6Th Floor').cells['2026-11'].out, 200000, 'not applied yet on 1 Nov');
  // notices and the owner's offices
  assert.deepEqual([v.notices.earlier.rent.count, v.notices.earlier.rent.out], [1, 150000]);
  assert.equal(v.notices.not_stated, 1, 'MCCIA: office not stated');
  const pr = v.owners['501'];
  assert.deepEqual(pr.map(x => `${x.kind}|${x.office}|${x.out}`), ['rent|1003|0', 'rent|1004|80000', 'cam|1004|5900'], 'the owner\'s offices with their outstanding');
  // the team's office number and terms
  const id = rent.rows.find(r => r.branch === 'Pun_Mccia_6Th Floor').id;
  const c = { versions: [], by_month: {} };
  K.applyTerms(c, { monthly_amount: 200000, escalation_date: '2027-01-01', escalation_pct: 5 });
  const vd = build(IN.FAR, { rows: { [id]: { id, kind: 'rent', vid: '701', owner: 'MAHRATTA CHAMBER OF COMMERCE', branch: 'Pun_Mccia_6Th Floor', office_auto: '', office_label: '6th Floor (whole)', contract: c } } });
  const mc = vd.tables[0].rows.find(r => r.id === id);
  assert.equal(mc.office, '6th Floor (whole)');
  assert.deepEqual(['2026-12', '2027-01'].map(m => mc.budget[m].amount), [200000, 210000], 'Monthly Rent from the terms, escalated');
  assert.equal(vd.tables[0].totals['2027-01'].budget, 210000);
  assert.equal(vd.notices.not_stated, 0);
  // a line billed under the wrong branch, moved by the team: grouped under the right branch, its id (and terms) unchanged
  const m317 = rent.rows.find(r => r.office === '317');
  assert.equal(m317.branch, 'Support Branch');
  const vm = build(IN.FAR, { rows: { [m317.id]: { id: m317.id, kind: 'rent', vid: '801', owner: m317.owner, branch: 'Support Branch', office_auto: '317', branch_label: 'Amd_Binori B Square_3', contract: { versions: [] } } } });
  const moved = vm.tables[0].rows.find(r => r.office === '317');
  assert.deepEqual([moved.id, moved.branch, moved.branch_auto], [m317.id, 'Amd_Binori B Square_3', 'Support Branch']);
  assert.ok(!vm.tables[0].rows.some(r => r.branch === 'Support Branch'), 'nothing left under Support Branch');
  assert.equal(vm.owners['801'][0].branch, 'Amd_Binori B Square_3', 'the owner pop-up follows');
});

// ── API ──────────────────────────────────────────────────────────────────────

async function app() {
  H.tempDirs();
  const ws = world();
  await H.store.write('coa_devx', { at: new Date().toISOString(), rows: [{ id: 'a_rent', name: 'Office Rent', parent: '', active: true }, { id: 'a_cam', name: 'Property Maintenance', parent: '', active: true }, { id: 'a_el', name: 'Electricity Expense', parent: '', active: true }] });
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
  router.init({ zr: { get: async () => { throw new Error('no Zoho in this test'); }, list: async () => ({ rows: [] }) }, readSynced: async () => null, loadUsers: async () => USERS, now: () => new Date('2026-12-14T06:30:00Z'), log: { error() {} } });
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
const rentView = async call => (await call('2', 'GET', '/rent/view?company=devx&from=2026-11')).body;
const lineOf = (v, owner, office) => v.tables.flatMap(t => t.rows).find(r => r.owner === owner && (office === undefined || r.office === office));
const send = l => ({ kind: l.kind, vid: l.vid, owner: l.owner, branch: l.branch, office_auto: l.office_auto });

test('API: the view, a line\'s terms (first entry, change from a date, correction), office number, month amount, take back; rights', async () => {
  const { call, close } = await app();
  try {
    let v = await rentView(call);
    assert.deepEqual(v.tables.map(t => `${t.label}:${t.rows.length}`), ['Rent:7', 'Maintenance (CAM):1']);
    assert.deepEqual(v.branches, ['Amd_Binori B Square_3', 'Pun_Mccia_6Th Floor', 'Support Branch'], 'the branches a line can move to');
    // a line billed under the wrong branch moves to the right one; Zoho's own branch takes the correction away; unknown branches refused
    const s317 = lineOf(v, 'Mandar Tushar Soni (317)');
    const u317 = `/rent/rows/${s317.id}`;
    assert.equal((await call('2', 'PUT', u317, { company: 'devx', line: send(s317), branch_label: 'Amd_Binori B Square_3' })).status, 403);
    assert.equal((await call('3', 'PUT', u317, { company: 'devx', line: send(s317), branch_label: 'Amd_Binori B Sqaure' })).status, 400, 'not a branch');
    assert.equal((await call('3', 'PUT', u317, { company: 'devx', line: send(s317), branch_label: 'Amd_Binori B Square_3' })).status, 200);
    let m = lineOf(await rentView(call), 'Mandar Tushar Soni (317)');
    assert.deepEqual([m.id, m.branch, m.branch_auto, m.history[m.history.length - 1].field], [s317.id, 'Amd_Binori B Square_3', 'Support Branch', 'Branch']);
    assert.equal((await call('3', 'PUT', u317, { company: 'devx', branch_label: 'Support Branch' })).status, 200);
    m = lineOf(await rentView(call), 'Mandar Tushar Soni (317)');
    assert.deepEqual([m.branch, m.branch_label], ['Support Branch', ''], 'back to the branch in Zoho');
    const l = lineOf(v, 'Priyal Vikramkumar Shah', '1004');
    const u = `/rent/rows/${l.id}`;
    const body = { company: 'devx', line: send(l), fields: { monthly_amount: 80000, agreement_start: '2026-04-01', escalation_date: '2027-04-01', escalation_pct: 5 } };
    assert.equal((await call('2', 'PUT', u, body)).status, 403, 'viewer cannot');
    assert.equal((await call('3', 'PUT', u, body)).status, 200);
    const noDate = await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 90000 } });
    assert.equal(noDate.status, 400); assert.match(noDate.body.error, /takes effect from/);
    assert.equal((await call('3', 'PUT', u, { company: 'devx', fields: { monthly_amount: 90000 }, from: '2027-01-01' })).status, 200);
    assert.equal((await call('3', 'PUT', u, { company: 'devx', by_month: { '2026-12': 85000 } })).status, 200);
    v = await rentView(call);
    let x = lineOf(v, 'Priyal Vikramkumar Shah', '1004');
    assert.deepEqual(['2026-11', '2026-12', '2027-01', '2027-02'].map(m => x.budget[m].amount), [80000, 85000, 90000, 90000]);
    assert.deepEqual([x.contract.now.monthly_amount, x.contract.upcoming.from], [80000, '2027-01-01']);
    // the office number of a line without one
    const mc = lineOf(v, 'MAHRATTA CHAMBER OF COMMERCE');
    assert.equal(mc.office, '');
    assert.equal((await call('3', 'PUT', `/rent/rows/${mc.id}`, { company: 'devx', line: send(mc), office_label: '6th Floor (whole)' })).status, 200);
    assert.equal(lineOf(await rentView(call), 'MAHRATTA CHAMBER OF COMMERCE').office, '6th Floor (whole)');
    // a forged line is refused
    assert.equal((await call('3', 'PUT', `/rent/rows/${mc.id}`.replace(/.$/, '0'), { company: 'devx', line: send(mc), office_label: 'x' })).status, 400);
    // take the dated change back
    assert.equal((await call('3', 'DELETE', `${u}/versions/2027-01-01?company=devx`)).status, 200);
    x = lineOf(await rentView(call), 'Priyal Vikramkumar Shah', '1004');
    assert.equal(x.budget['2027-01'].amount, 80000);
    assert.ok(x.history.some(h => h.effective === '2027-01-01'), 'history keeps the effective date');
  } finally { close(); }
});

test('API: owner list download → fill → import (Row ID, Office No., Effective From); a second import changes nothing; app edits kept', async () => {
  const { call, base, close } = await app();
  const download = async () => Buffer.from(await (await fetch(`${base}/rent/list?company=devx`, { headers: { 'x-user': '2' } })).arrayBuffer());
  const upload = async (buf, dry) => { const f = new FormData(); f.append('company', 'devx'); if (dry) f.append('dry_run', '1'); f.append('file', new Blob([buf]), 'Rent owner list.xlsx'); return call('3', 'POST', '/rent/import', f); };
  const serial = iso => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400e3;
  const rebuild = ws => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Rent Expense'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
  try {
    const ws = XLSX.read(await download(), { type: 'buffer' }).Sheets['Rent Expense'];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    assert.deepEqual(rows.find(r => r[0] === 'Branch Name').slice(0, 4), ['Branch Name', 'Office No.', 'Owner', 'Monthly Amount / Contract Amount / Budgeted Amount']);
    assert.deepEqual(rows.filter(r => r[1] === '' && r[2] === '' && /^(Rent|Maintenance \(CAM\))$/.test(r[0])).map(r => r[0]), ['Rent', 'Maintenance (CAM)'], 'Rent first, CAM below');
    const at = (owner, office) => rows.findIndex(r => r[2] === owner && r[1] === office);
    const put = (R0, C, c) => { ws[XLSX.utils.encode_cell({ r: R0, c: C })] = c; };
    const r1 = at('Priyal Vikramkumar Shah', '1003'), r2 = at('MAHRATTA CHAMBER OF COMMERCE', '');
    put(r1, 3, { t: 'n', v: 100000 }); put(r1, 4, { t: 'n', v: serial('2026-04-01'), z: 'dd-mmm-yyyy' }); put(r1, 7, { t: 'n', v: serial('2027-04-01'), z: 'dd-mmm-yyyy' }); put(r1, 8, { t: 'n', v: 0.05, z: '0.00%' });
    put(r2, 1, { t: 's', v: '6th Floor (whole)' }); put(r2, 3, { t: 'n', v: 200000 });
    const r3 = at('Mandar Tushar Soni (317)', '317');
    put(r3, 0, { t: 's', v: 'Amd_Binori B Square_3' });                     // moved to the right branch in the file
    const filled = rebuild(ws);
    const dry = await upload(filled, true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.deepEqual([dry.body.counts.updated, dry.body.counts.not_found], [3, 0]);
    assert.deepEqual(dry.body.actions.find(a => a.owner === 'Mandar Tushar Soni (317)').changes, ['branch']);
    assert.equal(lineOf(await rentView(call), 'MAHRATTA CHAMBER OF COMMERCE').office, '', 'a check saves nothing');
    const r = await upload(filled);
    assert.equal(r.body.counts.updated, 3);
    assert.equal(lineOf(await rentView(call), 'Mandar Tushar Soni (317)').branch, 'Amd_Binori B Square_3', 'moved by the import');
    let v = await rentView(call);
    assert.deepEqual(['2027-03', '2027-04'].map(m => lineOf(v, 'Priyal Vikramkumar Shah', '1003').budget[m].amount), [100000, 105000]);
    assert.deepEqual([lineOf(v, 'MAHRATTA CHAMBER OF COMMERCE').office, lineOf(v, 'MAHRATTA CHAMBER OF COMMERCE').contract.now.monthly_amount], ['6th Floor (whole)', 200000]);
    // downloaded again and imported back unchanged
    const again = await upload(await download());
    assert.deepEqual([again.body.counts.updated, again.body.counts.not_found], [0, 0]);
    // a change from a date (Effective From) — and an amount changed in the app kept against an older list
    put(r1, 3, { t: 'n', v: 110000 }); put(r1, 10, { t: 'n', v: serial('2027-01-01'), z: 'dd-mmm-yyyy' });
    const dated = await upload(rebuild(ws));
    assert.deepEqual(dated.body.actions.find(a => a.owner === 'Priyal Vikramkumar Shah' && a.office === '1003').changes, ['monthly_amount']);
    v = await rentView(call);
    assert.deepEqual(['2026-12', '2027-01'].map(m => lineOf(v, 'Priyal Vikramkumar Shah', '1003').budget[m].amount), [100000, 110000]);
    const mc = lineOf(v, 'MAHRATTA CHAMBER OF COMMERCE');
    assert.equal((await call('3', 'PUT', `/rent/rows/${mc.id}`, { company: 'devx', fields: { monthly_amount: 210000 }, correction: true })).status, 200);
    const older = await upload(filled);
    assert.deepEqual(older.body.actions.find(a => a.owner === 'MAHRATTA CHAMBER OF COMMERCE').kept, ['monthly_amount']);
  } finally { close(); }
});
