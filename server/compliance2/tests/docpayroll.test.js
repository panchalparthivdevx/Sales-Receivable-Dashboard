/**
 * Documents Management → 4. Payroll (lib/docPayroll.js on the shared engine lib/docSet.js, docmgmt.js): months, salary sheet, the
 * compliance section (PF, ESIC, Professional Tax, Labour Welfare Fund), OneDrive folders, withdrawal, download bundles.
 * Against a SIMULATED OneDrive; ALL data is SYNTHETIC.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const PY = require('../lib/docPayroll');
const FO = require('../lib/folders');
const ORG = require('../lib/org');
const GS = require('../lib/graphSim');

const actor = { id: 'u', name: 'Tester' };
const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];

test('options: the twelve months of the year (April first); each has the salary sheet and Compliance with PF (4 fields), ESIC, PT and LWF (3 each)', () => {
  assert.deepEqual(PY.TREE.map(m => m.label), MONTHS);
  assert.deepEqual(PY.TREE.map(m => m.folder), MONTHS.map((m, i) => `${String(i + 1).padStart(2, '0')}_${m}`), 'folders sort in the order of the financial year');
  assert.equal(PY.pick, 'month', 'the screen asks for the month first');
  for (const m of PY.TREE) {
    assert.deepEqual(m.children.map(n => n.label), ['Salary Sheet', 'Compliance']);
    const comp = m.children[1];
    assert.deepEqual(comp.children.map(n => n.label), ['Provident Fund', 'ESIC', 'Professional Tax', 'Labour Welfare Fund']);
    assert.deepEqual(comp.children[0].children.map(n => n.label), ['ECR Copy', 'Challan Copy', 'Payment Receipt Copy', 'Other Supporting Documents']);
    for (const s of comp.children.slice(1)) assert.deepEqual(s.children.map(n => n.label), ['Challan Copy', 'Payment Receipt Copy', 'Other Supporting Documents']);
  }
  assert.equal(PY.SLOTS.length, 12 * (1 + 4 + 3 + 3 + 3));
  assert.ok(PY.isSlot('apr.salary') && PY.isSlot('mar.compliance.lwf.other') && PY.isSlot('jan.compliance.pf.ecr'));
  assert.ok(!PY.isSlot('apr') && !PY.isSlot('apr.compliance') && !PY.isSlot('apr.compliance.pf') && !PY.isSlot('apr.compliance.esic.ecr'));
  assert.ok(!PY.SLOTS.some(PY.titled), 'plain uploads, no typed file name');
  assert.equal(PY.labelOf('jan.compliance.pf.ecr'), 'January › Compliance › Provident Fund › ECR Copy');
  assert.equal(PY.tokenOf('jan.compliance.pf.ecr'), 'Jan-PF-ECR');
  assert.equal(PY.tokenOf('apr.salary'), 'Apr-SalarySheet');
  assert.deepEqual([PY.kindOf('apr.salary'), PY.kindOf('apr.compliance.pf.ecr'), PY.kindOf('apr.compliance.esic.other'), PY.kindOf('apr.compliance.pt.challan'), PY.kindOf('apr.compliance.lwf.receipt')],
    ['pay_salary', 'pay_pf', 'pay_esic', 'pay_pt', 'pay_lwf']);
  assert.throws(() => PY.checkSlot('apr.compliance.pf'), /upload option of Payroll/);
});

test('uploads: counted per month and section; the bundle has the month folders, a field\'s files named after the field; withdrawn left out', () => {
  const doc = PY.EMPTY();
  const file = (id, sha, name) => ({ id, sha256: sha.repeat(64).slice(0, 64), original_name: name, size: 10, mime: 'text/plain', scan: { status: 'clean' } });
  PY.add(doc, { fy: '2026-27', slot: 'apr.salary', file: file('F-1', '1', 'Salary April 2026.xlsx'), actor });
  PY.add(doc, { fy: '2026-27', slot: 'apr.compliance.pf.ecr', file: file('F-2', '2', 'ecr.txt'), actor });
  PY.add(doc, { fy: '2026-27', slot: 'apr.compliance.pf.challan', file: file('F-3', '3', 'challan.pdf'), actor });
  const r = PY.add(doc, { fy: '2026-27', slot: 'apr.compliance.esic.receipt', file: file('F-4', '4', 'receipt.pdf'), actor });
  PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.lwf.other', file: file('F-5', '5', 'note.pdf'), actor });
  assert.throws(() => PY.add(doc, { fy: '2026-27', slot: 'apr.compliance.pf.ecr', file: file('F-6', '2', 'ecr again.txt'), actor }), /already uploaded here/);
  const c = PY.counts(doc, '2026-27');
  assert.deepEqual([c.all, c.apr, c['apr.salary'], c['apr.compliance'], c['apr.compliance.pf'], c['apr.compliance.esic'], c.jan, c.may], [5, 4, 1, 3, 2, 1, 1, undefined]);
  assert.deepEqual(PY.bundle(doc, '2026-27', 'apr').map(x => x.path), [
    '01_April/01_Salary_Sheet/Salary April 2026.xlsx', '01_April/02_Compliance/01_Provident_Fund/ECR Copy - ecr.txt',
    '01_April/02_Compliance/01_Provident_Fund/Challan Copy - challan.pdf', '01_April/02_Compliance/02_ESIC/Payment Receipt Copy - receipt.pdf']);
  assert.equal(PY.bundle(doc, '2026-27', 'all').length, 5);
  assert.deepEqual(PY.bundle(doc, '2026-27', 'apr.compliance.pf').map(x => x.path.split('/').pop()), ['ECR Copy - ecr.txt', 'Challan Copy - challan.pdf']);
  PY.withdraw(doc, r.id, 'Receipt of another month', actor);
  assert.equal(PY.counts(doc, '2026-27')['apr.compliance.esic'], undefined);
  assert.equal(PY.bundle(doc, '2026-27', 'apr').length, 3);
});

test('OneDrive: FY / 15_Labour_and_Payroll / <month> / 01_Salary_Sheet | 02_Compliance / <section>; every folder made up front with the key an upload uses', () => {
  const org = ORG.EMPTY();
  const e = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Payroll Limited', short_code: 'SYNPY', type: 'PUBLIC', pan: 'ZZZPY7801K', listed: false }, { actor }).record;
  const route = (slot, name = 'ecr jan.txt') => FO.routeFile({ file: { id: 'F-00000000000abc123', original_name: name }, link: { module: 'pay_doc', id: 'PYU-1' }, record: { id: 'PYU-1', fy: '2026-27', slot }, entity: e, org });
  const path = r => r.path.map(n => n.name).join(' / ');
  assert.equal(path(route('apr.salary')), 'FY 2026-27 / 15_Labour_and_Payroll / 01_April / 01_Salary_Sheet');
  const ecr = route('jan.compliance.pf.ecr');
  assert.equal(path(ecr), 'FY 2026-27 / 15_Labour_and_Payroll / 10_January / 02_Compliance / 01_Provident_Fund', 'the field has no folder of its own');
  assert.equal(ecr.file_name, 'SYNPY_FY2026-27_Jan-PF-ECR_ecr-jan_abc123.txt', 'the field is in the file name');
  assert.equal(ecr.category, 'Payroll');
  assert.equal(path(route('mar.compliance.lwf.other', 'x.pdf')), 'FY 2026-27 / 15_Labour_and_Payroll / 12_March / 02_Compliance / 04_Labour_Welfare_Fund');
  assert.match(route('apr.compliance').unrouted, /no financial year or upload option/);
  const plan = FO.plan(org, { fys: ['2026-27'] });
  const planned = new Map(plan.nodes.map(n => [n.key, n]));
  for (const slot of PY.SLOTS) for (const n of route(slot).path) assert.equal(planned.get(n.key)?.name, n.name, `${slot}: ${n.key}`);
  assert.equal(plan.nodes.filter(n => n.key.includes('|C:labour|DM:')).length, 12 * (1 + 1 + 1 + 4), 'Payroll: 84 folders per company and year');
});

test('Provident Fund per PF code: the code goes in the label, the file name and a folder of its own; counted and bundled per code', () => {
  const DS = require('../lib/docSet');
  assert.deepEqual(PY.SPLIT_TYPES, ['PF']);
  assert.equal(PY.splitOf('jan.compliance.pf.ecr').id, 'jan.compliance.pf');
  assert.equal(PY.splitOf('jan.compliance.esic.challan'), null, 'ESIC is not kept per code');
  assert.equal(PY.publicTree()[9].children[1].children[0].split_by, 'PF');
  const amd = DS.regInfo({ id: 'R-a', number: 'GJAHD0075001000', city: 'Ahmedabad' });
  const vad = DS.regInfo({ id: 'R-v', number: 'GJVAD0075002000', city: 'Vadodara' });
  assert.deepEqual([amd.label, amd.folder, amd.token], ['Ahmedabad (GJAHD0075001000)', 'Ahmedabad_GJAHD0075001000', 'Ahmedabad']);
  assert.equal(DS.regInfo({ id: 'R-x', number: 'GJAHD0075009000' }).folder, 'GJAHD0075009000', 'no city recorded: the code alone');
  assert.equal(PY.labelOf('jan.compliance.pf.ecr', amd), 'January › Compliance › Provident Fund › Ahmedabad (GJAHD0075001000) › ECR Copy');
  assert.equal(PY.tokenOf('jan.compliance.pf.ecr', vad), 'Jan-PF-Vadodara-ECR');
  const doc = PY.EMPTY();
  const file = (id, sha, name) => ({ id, sha256: sha.repeat(64).slice(0, 64), original_name: name, size: 10, mime: 'text/plain', scan: { status: 'clean' } });
  PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.pf.ecr', file: file('F-1', '1', 'ecr amd.txt'), actor, reg: amd });
  PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.pf.ecr', file: file('F-2', '1', 'ecr amd.txt'), actor, reg: vad });   // same file, other code: allowed
  assert.throws(() => PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.pf.ecr', file: file('F-3', '1', 'again.txt'), actor, reg: amd }), /already uploaded here/);
  PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.pf.challan', file: file('F-4', '4', 'challan vad.pdf'), actor, reg: vad });
  PY.add(doc, { fy: '2026-27', slot: 'jan.compliance.pf.other', file: file('F-5', '5', 'old.pdf'), actor });                  // before codes were recorded
  const c = PY.counts(doc, '2026-27');
  assert.deepEqual([c['jan.compliance.pf'], c['jan.compliance.pf@R-a'], c['jan.compliance.pf@R-v'], c['jan.compliance.pf.ecr@R-v'], c['jan.compliance@R-a']], [4, 1, 2, 1, undefined]);
  assert.equal(doc.uploads[0].reg_label, 'Ahmedabad (GJAHD0075001000)', 'the code is kept with the upload');
  assert.deepEqual(PY.bundle(doc, '2026-27', 'jan.compliance.pf').map(x => x.path), [
    '10_January/02_Compliance/01_Provident_Fund/Ahmedabad_GJAHD0075001000/ECR Copy - ecr amd.txt', '10_January/02_Compliance/01_Provident_Fund/Vadodara_GJVAD0075002000/ECR Copy - ecr amd.txt',
    '10_January/02_Compliance/01_Provident_Fund/Vadodara_GJVAD0075002000/Challan Copy - challan vad.pdf', '10_January/02_Compliance/01_Provident_Fund/Other Supporting Documents - old.pdf']);
  assert.deepEqual(PY.bundle(doc, '2026-27', 'jan.compliance.pf@R-v').map(x => x.path.split('/').slice(-2).join('/')), ['Vadodara_GJVAD0075002000/ECR Copy - ecr amd.txt', 'Vadodara_GJVAD0075002000/Challan Copy - challan vad.pdf']);
  assert.equal(PY.bundle(doc, '2026-27', 'jan.compliance.pf.ecr@R-a').length, 1);
  assert.equal(PY.checkScope('jan.compliance.pf@R-a'), 'jan.compliance.pf@R-a');
  assert.throws(() => PY.checkScope('jan.compliance.esic@R-a'), /Unknown download choice/, 'ESIC is not per code');
  assert.throws(() => PY.checkScope('jan.compliance.pf@R-a@x'), /Unknown download choice/);
  assert.throws(() => PY.checkScope('jan.compliance.pf@<x>'), /Unknown download choice/);
  // a city corrected later: the bundle uses the code as recorded today
  const now = u => (u.reg_id === 'R-a' ? DS.regInfo({ id: 'R-a', number: 'GJAHD0075001000', city: 'Ahmedabad City' }) : null);
  assert.equal(PY.bundle(doc, '2026-27', 'jan.compliance.pf@R-a', now)[0].path.split('/')[3], 'Ahmedabad_City_GJAHD0075001000');
});

test('Provident Fund per PF code in OneDrive: each month\'s 01_Provident_Fund holds a folder per code (made up front); a file goes into its code\'s', () => {
  const org = ORG.EMPTY();
  const e = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Payroll Limited', short_code: 'SYNPY', type: 'PUBLIC', pan: 'ZZZPY7801K', listed: false }, { actor }).record;
  const a = ORG.upsert(org, 'registration', { entity_id: e.id, type: 'PF', number: 'GJAHD0075001000', state: 'GJ', city: 'Ahmedabad' }, { actor }).record;
  const v = ORG.upsert(org, 'registration', { entity_id: e.id, type: 'PF', number: 'GJVAD0075002000', state: 'GJ', city: 'Vadodara' }, { actor }).record;
  const DS = require('../lib/docSet');
  const route = (slot, reg) => FO.routeFile({ file: { id: 'F-00000000000abc123', original_name: 'ecr.txt' }, link: { module: 'pay_doc', id: 'PYU-1' },
    record: { id: 'PYU-1', fy: '2026-27', slot, ...(reg ? { reg_id: reg.id, reg_number: reg.number, reg_label: 'old label', reg_folder: 'Old_Folder', reg_token: 'Old' } : {}) }, entity: e, org });
  const r = route('jan.compliance.pf.ecr', a);
  assert.equal(r.path.map(n => n.name).join(' / '), 'FY 2026-27 / 15_Labour_and_Payroll / 10_January / 02_Compliance / 01_Provident_Fund / Ahmedabad_GJAHD0075001000', 'named as recorded today');
  assert.equal(r.file_name, 'SYNPY_FY2026-27_Jan-PF-Ahmedabad-ECR_ecr_abc123.txt');
  assert.equal(route('jan.compliance.pf.ecr').path.slice(-1)[0].name, '01_Provident_Fund', 'no code: the Provident Fund folder itself');
  const plan = FO.plan(org, { fys: ['2026-27'] });
  const planned = new Map(plan.nodes.map(n => [n.key, n]));
  for (const reg of [a, v]) for (const n of route('mar.compliance.pf.other', reg).path) assert.equal(planned.get(n.key)?.name, n.name, n.key);
  const pfKey = r.path.slice(-2)[0].key;
  assert.deepEqual(plan.nodes.filter(n => n.parent === pfKey).map(n => n.name), ['Ahmedabad_GJAHD0075001000', 'Vadodara_GJVAD0075002000']);
  assert.equal(plan.nodes.filter(n => n.key.includes('|C:labour|DM:')).length, 84 + 12 * 2, 'two codes: two more folders in each month');
  void DS;
});

// ── Through the routes ────────────────────────────────────────────────────────
test.describe('routes', () => {
  const sim = GS.create();
  test.before(async () => { require('..').init({ graph: sim }); await H.start(); });
  test.after(() => H.stop());
  const { call } = H;
  const ok = (r, m) => { assert.ok(r.status < 300, `${m || ''} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('timeout'); };
  const up = (user, fields, buf, name) => call(user, 'POST', '/docmgmt/payroll/upload', undefined, { form: H.fileForm(buf, name, fields) });

  test('Payroll: month → salary sheet and compliance uploads, copied to OneDrive, listed under All documents, bundled by month; rights and audit', async () => {
    const E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Payroll Limited', short_code: 'SYNPY', type: 'PUBLIC', pan: 'ZZZPY7801K', cin: 'U74999GJ2020PLC780001', listed: false })).record;
    ok(await call('1', 'POST', '/onedrive/base', { url: 'https://devxwork-my.sharepoint.com/my?id=%2Fpersonal%2Fsynthetic%2FDocuments%2FGroup' }));
    ok(await call('1', 'POST', '/folders/provision', {}));
    const folders = Object.values(sim.state().items).filter(i => i.folder).map(i => i.name);
    for (const x of ['01_April', '12_March', '01_Salary_Sheet', '02_Compliance', '01_Provident_Fund', '04_Labour_Welfare_Fund']) assert.ok(folders.includes(x), `${x} made up front`);

    const meta = ok(await call('c', 'GET', '/docmgmt/payroll/meta'));
    assert.deepEqual(meta.set, { id: 'payroll', name: 'Payroll', pick: 'month' });
    assert.deepEqual(meta.tree.map(m => m.label), MONTHS);
    assert.equal(meta.can_upload, false);
    assert.equal(ok(await call('ini', 'GET', '/docmgmt/payroll/meta')).can_upload, true);
    assert.equal((await call('1', 'GET', '/docmgmt/banking/meta')).status, 404, 'only the categories built so far');

    const base = { entity_id: E.id, fy: '2026-27' };
    assert.equal((await up('c', { ...base, slot: 'jan.salary' }, Buffer.from('%PDF-1.4 x'), 's.pdf')).status, 403);
    assert.equal((await up('aud', { ...base, slot: 'jan.salary' }, Buffer.from('%PDF-1.4 x'), 's.pdf')).status, 403);
    assert.match((await up('ini', { ...base, slot: 'jan.compliance.pf' }, Buffer.from('%PDF-1.4 x'), 's.pdf')).body.error, /upload option of Payroll/);
    assert.match((await up('ini', { ...base, slot: 'financials.q1.standalone' }, Buffer.from('%PDF-1.4 x'), 's.pdf')).body.error, /upload option of Payroll/, 'a Financial Statements option is not a Payroll one');
    const sal = ok(await up('ini', { ...base, slot: 'jan.salary' }, Buffer.from('Emp,Net\nA,100\n'), 'Salary Jan 2027.csv')).upload;
    assert.equal(sal.slot_label, 'January › Salary Sheet');
    const ecr = ok(await up('ini', { ...base, slot: 'jan.compliance.pf.ecr' }, Buffer.from('#~#ECR synthetic'), 'ecr.txt')).upload;
    ok(await up('m', { ...base, slot: 'jan.compliance.pf.challan' }, Buffer.from('%PDF-1.4 pf challan'), 'pf challan.pdf'));
    const esic = ok(await up('ini', { ...base, slot: 'jan.compliance.esic.receipt' }, Buffer.from('%PDF-1.4 esic receipt'), 'esic receipt.pdf')).upload;
    ok(await up('ini', { ...base, slot: 'apr.compliance.pt.challan' }, Buffer.from('%PDF-1.4 pt challan'), 'pt.pdf'));

    let v = ok(await call('c', 'GET', `/docmgmt/payroll?entity_id=${E.id}&fy=2026-27`));
    assert.deepEqual([v.counts.all, v.counts.jan, v.counts['jan.compliance'], v.counts['jan.compliance.pf'], v.counts.apr], [5, 4, 3, 2, 1]);
    assert.equal(ok(await call('c', 'GET', `/docmgmt/fs?entity_id=${E.id}&fy=2026-27`)).uploads.length, 0, 'Financial Statements has its own store');

    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/payroll?entity_id=${E.id}&fy=2026-27`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    assert.match(v.uploads.find(u => u.id === ecr.id).onedrive.path, /FY 2026-27 \/ 15_Labour_and_Payroll \/ 10_January \/ 02_Compliance \/ 01_Provident_Fund \/ SYNPY_FY2026-27_Jan-PF-ECR_ecr_[0-9a-f]{6}\.txt$/);
    assert.match(v.uploads.find(u => u.id === sal.id).onedrive.path, /10_January \/ 01_Salary_Sheet \/ SYNPY_FY2026-27_Jan-SalarySheet_Salary-Jan-2027_[0-9a-f]{6}\.csv$/);
    const row = ok(await call('c', 'GET', '/documents-index')).rows.find(r => r.name === 'ecr.txt');
    assert.equal(row.category, 'Payroll');
    assert.equal(row.linked, 'Payroll · January › Compliance › Provident Fund › ECR Copy');
    assert.equal(row.type, 'Provident Fund document');

    // withdrawn, then the bundles: a month, a section, everything
    assert.equal((await call('c', 'POST', `/docmgmt/payroll/${esic.id}/withdraw`, { entity_id: E.id, reason: 'Wrong month' })).status, 403);
    ok(await call('ini', 'POST', `/docmgmt/payroll/${esic.id}/withdraw`, { entity_id: E.id, reason: 'Receipt of December' }));
    const R = 'SYNPY_FY2026-27_Payroll';
    const jan = await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${E.id}&fy=2026-27&scope=jan`);
    assert.match(jan.headers.get('content-disposition'), /SYNPY_FY2026-27_Payroll_Jan\.zip/);
    const entries = H.unzip(jan.raw);
    assert.deepEqual(entries.map(x => x.name), [`${R}/10_January/01_Salary_Sheet/Salary Jan 2027.csv`, `${R}/10_January/02_Compliance/01_Provident_Fund/ECR Copy - ecr.txt`,
      `${R}/10_January/02_Compliance/01_Provident_Fund/Challan Copy - pf challan.pdf`, `${R}/00_Index.csv`]);
    assert.equal(entries[1].data.toString(), '#~#ECR synthetic');
    assert.match(entries[3].data.toString(), /Category,Payroll/);
    assert.match((await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${E.id}&fy=2026-27&scope=jan.compliance.esic`)).body.error, /Nothing is uploaded under January › Compliance › ESIC/);
    assert.equal(H.unzip((await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${E.id}&fy=2026-27&scope=all`)).raw).length, 5, 'four files + index');
    assert.equal((await call('1', 'DELETE', `/docmgmt/payroll/${ecr.id}`)).status, 403);
    const audit = ok(await call('1', 'GET', '/audit?limit=200')).entries.map(x => x.action);
    for (const a of ['docmgmt_payroll_uploaded', 'docmgmt_payroll_withdrawn', 'docmgmt_payroll_bundle']) assert.ok(audit.includes(a), a);
  });
  test('Provident Fund per PF code: the company\'s codes listed; an upload needs its code once codes are recorded; files before that stay; bundles per code', async () => {
    const G = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Two Codes Limited', short_code: 'SYNTC', type: 'PUBLIC', pan: 'ZZZTC7802K', cin: 'U74999GJ2020PLC780002', listed: false })).record;
    const base = { entity_id: G.id, fy: '2026-27' };
    // no PF code recorded yet: Provident Fund takes files without a code, as before
    const early = ok(await up('ini', { ...base, slot: 'feb.compliance.pf.other' }, Buffer.from('%PDF-1.4 before codes'), 'before codes.pdf')).upload;
    assert.equal(early.reg_id, undefined);
    const A = ok(await call('1', 'POST', '/org/registration', { entity_id: G.id, type: 'PF', number: 'GJAHD0078001000', state: 'GJ', city: 'Ahmedabad' })).record;
    const V = ok(await call('1', 'POST', '/org/registration', { entity_id: G.id, type: 'PF', number: 'GJVAD0078002000', state: 'GJ', city: 'Vadodara' })).record;
    let v = ok(await call('c', 'GET', `/docmgmt/payroll?entity_id=${G.id}&fy=2026-27`));
    assert.deepEqual(v.regs.PF.map(r => r.label), ['Ahmedabad (GJAHD0078001000)', 'Vadodara (GJVAD0078002000)']);
    // now a code is required for Provident Fund, and only there
    assert.match((await up('ini', { ...base, slot: 'feb.compliance.pf.ecr' }, Buffer.from('#~#ECR a'), 'ecr.txt')).body.error, /Choose the Provident Fund code: Ahmedabad \(GJAHD0078001000\), Vadodara \(GJVAD0078002000\)/);
    const otherCo = ok(await call('1', 'POST', '/org/registration', { entity_id: (await call('1', 'GET', '/org')).body.entities.find(x => x.id !== G.id).id, type: 'PF', number: 'GJAHD0078009000', state: 'GJ', city: 'Surat' })).record;
    assert.match((await up('ini', { ...base, slot: 'feb.compliance.pf.ecr', reg: otherCo.id }, Buffer.from('#~#ECR a'), 'ecr.txt')).body.error, /Choose one of the company's Provident Fund codes/, 'another company\'s code');
    assert.match((await up('ini', { ...base, slot: 'feb.compliance.esic.challan', reg: A.id }, Buffer.from('%PDF-1.4 esic'), 'esic.pdf')).body.error, /not kept per registration/);
    const ea = ok(await up('ini', { ...base, slot: 'feb.compliance.pf.ecr', reg: A.id }, Buffer.from('#~#ECR ahmedabad'), 'ecr.txt')).upload;
    assert.equal(ea.slot_label, 'February › Compliance › Provident Fund › Ahmedabad (GJAHD0078001000) › ECR Copy');
    ok(await up('ini', { ...base, slot: 'feb.compliance.pf.ecr', reg: V.id }, Buffer.from('#~#ECR ahmedabad'), 'ecr.txt'));      // same file for the other code: allowed
    assert.equal((await up('ini', { ...base, slot: 'feb.compliance.pf.ecr', reg: A.id }, Buffer.from('#~#ECR ahmedabad'), 'ecr again.txt')).status, 409);
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/payroll?entity_id=${G.id}&fy=2026-27`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    assert.deepEqual([v.counts['feb.compliance.pf'], v.counts[`feb.compliance.pf@${A.id}`], v.counts[`feb.compliance.pf@${V.id}`]], [3, 1, 1]);
    assert.ok(v.uploads.some(u => u.id === early.id && !u.reg_id), 'the file from before the codes is still listed');
    assert.match(v.uploads.find(u => u.id === ea.id).onedrive.path, /15_Labour_and_Payroll \/ 11_February \/ 02_Compliance \/ 01_Provident_Fund \/ Ahmedabad_GJAHD0078001000 \/ SYNTC_FY2026-27_Feb-PF-Ahmedabad-ECR_ecr_[0-9a-f]{6}\.txt$/);
    assert.match(v.uploads.find(u => u.id === early.id).onedrive.path, /02_Compliance \/ 01_Provident_Fund \/ SYNTC_FY2026-27_Feb-PF-Supporting_before-codes_[0-9a-f]{6}\.pdf$/);
    assert.match(ok(await call('c', 'GET', '/documents-index')).rows.find(r => r.id === ea.file_id).linked, /Provident Fund › Ahmedabad \(GJAHD0078001000\) › ECR Copy$/);
    // bundles: one code, or the whole of Provident Fund
    const one = await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${G.id}&fy=2026-27&scope=${encodeURIComponent(`feb.compliance.pf@${A.id}`)}`);
    assert.match(one.headers.get('content-disposition'), /SYNTC_FY2026-27_Payroll_Feb-PF-Ahmedabad\.zip/);
    assert.deepEqual(H.unzip(one.raw).map(x => x.name), ['SYNTC_FY2026-27_Payroll/11_February/02_Compliance/01_Provident_Fund/Ahmedabad_GJAHD0078001000/ECR Copy - ecr.txt', 'SYNTC_FY2026-27_Payroll/00_Index.csv']);
    assert.equal(H.unzip((await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${G.id}&fy=2026-27&scope=feb.compliance.pf`)).raw).length, 4, 'both codes + the earlier file + index');
    assert.equal((await call('c', 'GET', `/docmgmt/payroll/bundle?entity_id=${G.id}&fy=2026-27&scope=${encodeURIComponent(`feb.compliance.esic@${A.id}`)}`)).status, 400);
    // a code marked inactive later still shows while it has files this year
    const vNow = ok(await call('1', 'GET', '/org')).registrations.find(r => r.id === V.id);
    ok(await call('1', 'PUT', `/org/registration/${V.id}`, { ...vNow, status: 'inactive', active_to: '2027-03-31' }));
    v = ok(await call('c', 'GET', `/docmgmt/payroll?entity_id=${G.id}&fy=2026-27`));
    assert.deepEqual(v.regs.PF.map(r => [r.label, !!r.inactive]), [['Ahmedabad (GJAHD0078001000)', false], ['Vadodara (GJVAD0078002000)', true]]);
    assert.match((await up('ini', { ...base, slot: 'mar.compliance.pf.ecr', reg: V.id }, Buffer.from('#~#ECR new'), 'ecr.txt')).body.error, /Choose one of the company's Provident Fund codes/, 'no new files for an inactive code');
  });
});
