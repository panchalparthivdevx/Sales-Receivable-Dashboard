/**
 * Documents Management → 1. Financial Statements (lib/docFinancials.js, docmgmt.js): upload options, OneDrive folders, withdrawal,
 * download bundles. Against a SIMULATED OneDrive; ALL data is SYNTHETIC.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const DF = require('../lib/docFinancials');
const FO = require('../lib/folders');
const ORG = require('../lib/org');
const GS = require('../lib/graphSim');

const actor = { id: 'u', name: 'Tester' };

// ── The options ───────────────────────────────────────────────────────────────
test('options: five sections in the user\'s order; Financials and both supporting sub-categories have Q-1 … Q-4 & H-2, each standalone and consolidated', () => {
  assert.deepEqual(DF.TREE.map(s => [s.no, s.label]), [[1, 'Financials'], [2, 'Tax Audit Report'], [3, 'ITR Acknowledgement and STI'], [4, '3CA & 3CD'], [5, 'Other Supporting Documents']]);
  const fin = DF.TREE[0];
  assert.deepEqual(fin.children.map(n => n.label), ['Q-1 Financials', 'Q-2 & H-1 Financials', 'Q-3 Financials', 'Q-4 & H-2 Financials']);
  for (const p of fin.children) assert.deepEqual(p.children.map(n => n.label), ['Standalone Financials', 'Consolidated Financials']);
  const other = DF.TREE[4];
  assert.deepEqual(other.children.map(n => n.label), ['Documents Submitted to Auditor', 'Misc. Documents']);
  for (const sub of other.children) {
    assert.deepEqual(sub.children.map(n => n.label), fin.children.map(n => n.label), 'the four periods of point 1');
    for (const p of sub.children) assert.equal(p.children.length, 2);
  }
  assert.equal(DF.SLOTS.length, 8 + 3 + 16);
  assert.ok(DF.isSlot('tax_audit') && DF.isSlot('financials.q2h1.consolidated') && DF.isSlot('other.misc.q4h2.standalone'));
  assert.ok(!DF.isSlot('financials') && !DF.isSlot('financials.q1') && !DF.isSlot('other.auditor') && !DF.isSlot('nope'));
  assert.equal(DF.labelOf('other.auditor.q2h1.standalone'), 'Other Supporting Documents › Documents Submitted to Auditor › Q-2 & H-1 Financials › Standalone Financials');
  assert.equal(DF.tokenOf('financials.q4h2.consolidated'), 'Financials-Q4-H2-Consolidated');
  assert.equal(DF.tokenOf('other.misc.q1.standalone'), 'MiscDocs-Q1-Standalone');
  assert.equal(DF.tokenOf('other'), 'Supporting');
  assert.equal(DF.kindOf('itr'), 'fs_itr');
  assert.equal(DF.kindOf('other.auditor.q3.standalone'), 'fs_support');
  // years: the current one (14 Nov 2026 → FY 2026-27) back to FY 2015-16
  const fys = DF.fyList('2026-11-14');
  assert.equal(fys[0], '2026-27'); assert.equal(fys[fys.length - 1], '2015-16'); assert.equal(fys.length, 12);
  assert.throws(() => DF.checkFy('2027-28', '2026-11-14'), /outside the years/);
  assert.throws(() => DF.checkFy('2026-28', '2026-11-14'), /Choose the financial year/);
  assert.throws(() => DF.checkSlot('financials.q1'), /Choose where the file goes/);
  assert.throws(() => DF.checkScope('financials.q9'), /Unknown download choice/);
  assert.equal(DF.checkScope(''), 'all');
});

test('uploads: same file twice in one option refused; withdrawal needs a reason and is kept; counts and bundles leave it out; names unique per folder', () => {
  const doc = DF.EMPTY();
  const file = (id, sha, name) => ({ id, sha256: sha.repeat(64).slice(0, 64), original_name: name, size: 10, mime: 'application/pdf', scan: { status: 'clean' } });
  const a = DF.add(doc, { fy: '2026-27', slot: 'financials.q1.standalone', file: file('F-a', 'a', 'FS Q1.pdf'), actor });
  assert.throws(() => DF.add(doc, { fy: '2026-27', slot: 'financials.q1.standalone', file: file('F-a', 'a', 'again.pdf'), actor }), /already uploaded here/);
  DF.add(doc, { fy: '2026-27', slot: 'financials.q1.consolidated', file: file('F-a', 'a', 'FS Q1.pdf'), actor });   // same file, another option: allowed
  DF.add(doc, { fy: '2026-27', slot: 'financials.q1.standalone', file: file('F-b', 'b', 'FS Q1.pdf'), actor });     // same name, new content
  DF.add(doc, { fy: '2026-27', slot: 'tax_audit', file: file('F-c', 'c', 'TAR.pdf'), actor });
  DF.add(doc, { fy: '2025-26', slot: 'tax_audit', file: file('F-d', 'd', 'TAR old.pdf'), actor });
  assert.deepEqual(DF.counts(doc, '2026-27'), { all: 4, financials: 3, 'financials.q1': 3, 'financials.q1.standalone': 2, 'financials.q1.consolidated': 1, tax_audit: 1 });
  const all = DF.bundle(doc, '2026-27', 'all').map(x => x.path);
  assert.deepEqual(all, [
    '03_Quarterly_Financials/01_Q-1/01_Standalone/FS Q1.pdf', '03_Quarterly_Financials/01_Q-1/01_Standalone/FS Q1 (2).pdf',
    '03_Quarterly_Financials/01_Q-1/02_Consolidated/FS Q1.pdf', '04_Tax_Audit_Report/TAR.pdf']);
  assert.deepEqual(DF.bundle(doc, '2026-27', 'financials.q1.consolidated').map(x => x.path), ['03_Quarterly_Financials/01_Q-1/02_Consolidated/FS Q1.pdf']);
  assert.deepEqual(DF.bundle(doc, '2026-27', 'tax_audit').length, 1);
  assert.deepEqual(DF.bundle(doc, '2026-27', 'other').length, 0);
  assert.throws(() => DF.withdraw(doc, a.id, ' no ', actor), /reason/);
  DF.withdraw(doc, a.id, 'Draft uploaded by mistake', actor);
  assert.throws(() => DF.withdraw(doc, a.id, 'Draft uploaded by mistake', actor), /Already withdrawn/);
  assert.equal(doc.uploads.length, 5, 'nothing removed');
  assert.equal(DF.counts(doc, '2026-27').all, 3);
  assert.deepEqual(DF.bundle(doc, '2026-27', 'financials.q1.standalone').map(x => x.path), ['03_Quarterly_Financials/01_Q-1/01_Standalone/FS Q1.pdf'], 'the withdrawn one is left out');
  // after withdrawal the same file may be uploaded to that option again
  DF.add(doc, { fy: '2026-27', slot: 'financials.q1.standalone', file: file('F-a', 'a', 'FS Q1.pdf'), actor });
});

test('OneDrive: FY / 01_Financials / 03 … 07 after the planned 01_Standalone and 02_Consolidated, with a clear unique file name', () => {
  const org = ORG.EMPTY();
  const e = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Statements Limited', short_code: 'SYNFS', type: 'PUBLIC', pan: 'ZZZFS7701K', listed: false }, { actor }).record;
  const route = (slot, name = 'Q2 FS signed.pdf', fy = '2026-27') => FO.routeFile({ file: { id: 'F-00000000000abc123', original_name: name }, link: { module: 'fs_doc', id: 'FSU-1' }, record: { id: 'FSU-1', fy, slot }, entity: e, org });
  const path = r => r.path.map(n => n.name).join(' / ');
  const r1 = route('financials.q2h1.standalone');
  assert.equal(path(r1), 'FY 2026-27 / 01_Financials / 03_Quarterly_Financials / 02_Q-2_and_H-1 / 01_Standalone');
  assert.equal(r1.file_name, 'SYNFS_FY2026-27_Financials-Q2-H1-Standalone_Q2-FS-signed_abc123.pdf');
  assert.equal(r1.category, 'Financial Statements'); assert.equal(r1.fy, '2026-27');
  assert.equal(path(route('tax_audit', 'TAR.pdf', '2025-26')), 'FY 2025-26 / 01_Financials / 04_Tax_Audit_Report');
  assert.equal(path(route('itr')), 'FY 2026-27 / 01_Financials / 05_ITR_Acknowledgement_and_STI');
  assert.equal(path(route('form_3ca_3cd')), 'FY 2026-27 / 01_Financials / 06_Form_3CA_and_3CD');
  assert.equal(path(route('other.auditor.q4h2.consolidated')), 'FY 2026-27 / 01_Financials / 07_Other_Supporting_Documents / 01_Documents_Submitted_to_Auditor / 04_Q-4_and_H-2 / 02_Consolidated');
  assert.equal(path(route('other.misc.q3.standalone')), 'FY 2026-27 / 01_Financials / 07_Other_Supporting_Documents / 02_Misc_Documents / 03_Q-3 / 01_Standalone');
  // keys never clash with the planned folders
  const planned = new Set(FO.plan(org, { fys: ['2026-27'] }).nodes.map(n => n.key));
  for (const n of route('financials.q1.standalone').path.slice(2)) assert.ok(!planned.has(n.key), n.key);
  assert.match(route('financials.q1').unrouted, /no financial year or upload option/);
});

// ── Through the routes ────────────────────────────────────────────────────────
test.describe('routes', () => {
  const sim = GS.create();
  test.before(async () => { require('..').init({ graph: sim }); await H.start(); });
  test.after(() => H.stop());
  const { call } = H;
  const ok = (r, m) => { assert.ok(r.status < 300, `${m || ''} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('timeout'); };
  const up = (user, fields, buf, name = 'fs.pdf', opts = {}) => call(user, 'POST', '/docmgmt/fs/upload', undefined, { form: H.fileForm(buf, name, fields), ...opts });
  const pdf = s => Buffer.from(`%PDF-1.4 synthetic ${s}`);

  test('Financial Statements: upload into each option, copied to OneDrive, withdrawn with a reason, downloaded as a bundle; rights and audit', async () => {
    const E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Statements Limited', short_code: 'SYNFS', type: 'PUBLIC', pan: 'ZZZFS7701K', cin: 'U74999GJ2020PLC770001', listed: false })).record;
    const F = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Other Pvt Ltd', short_code: 'SYNOT', type: 'PRIVATE', pan: 'ZZZFO7702K', cin: 'U74999GJ2020PTC770002', listed: false })).record;
    ok(await call('1', 'POST', '/onedrive/base', { url: 'https://devxwork-my.sharepoint.com/my?id=%2Fpersonal%2Fsynthetic%2FDocuments%2FGroup' }));
    ok(await call('1', 'POST', '/folders/provision', {}));

    const meta = ok(await call('c', 'GET', '/docmgmt/fs/meta'));
    assert.deepEqual(meta.companies.map(c => c.short_code), ['SYNFS', 'SYNOT']);
    assert.equal(meta.fys[0], '2026-27');
    assert.equal(meta.tree.length, 5);
    assert.equal(meta.can_upload, false, 'a reviewer views and downloads only');
    assert.equal(ok(await call('ini', 'GET', '/docmgmt/fs/meta')).can_upload, true);
    assert.equal(ok(await call('aud', 'GET', '/docmgmt/fs/meta')).can_upload, false);
    assert.equal((await call('n', 'GET', '/docmgmt/fs/meta')).status, 403);

    const base = { entity_id: E.id, fy: '2026-27' };
    // refused: wrong rights, no company / year / option, unknown option
    assert.equal((await up('c', { ...base, slot: 'tax_audit' }, pdf('x'))).status, 403);
    assert.equal((await up('aud', { ...base, slot: 'tax_audit' }, pdf('x'))).status, 403, 'auditors read only');
    assert.match((await up('ini', { fy: '2026-27', slot: 'tax_audit' }, pdf('x'))).body.error, /Choose the company/);
    assert.match((await up('ini', { entity_id: E.id, slot: 'tax_audit' }, pdf('x'))).body.error, /Choose the financial year/);
    assert.match((await up('ini', { ...base, slot: 'financials.q1' }, pdf('x'))).body.error, /Choose where the file goes/);
    assert.match((await up('ini', { ...base, slot: 'tax_audit' }, Buffer.from('MZ not a document'), 'x.exe')).body.error, /not accepted/);
    assert.equal((await up('ini', { ...base, slot: 'tax_audit' }, Buffer.from('%PDF-1.4 X5O!P%@AP-TEST-SIGNATURE'))).status, 422, 'the malware scan refuses');

    const q1s = ok(await up('ini', { ...base, slot: 'financials.q1.standalone' }, pdf('q1 standalone'), 'Q1 Standalone FS.pdf')).upload;
    assert.equal(q1s.slot_label, 'Financials › Q-1 Financials › Standalone Financials');
    assert.equal((await up('ini', { ...base, slot: 'financials.q1.standalone' }, pdf('q1 standalone'), 'copy.pdf')).status, 409, 'the same file twice in one option');
    const q1c = ok(await up('m', { ...base, slot: 'financials.q1.consolidated' }, pdf('q1 standalone'), 'Q1 Consolidated FS.pdf')).upload;   // same content, another option
    assert.notEqual(q1c.file_id, q1s.file_id, 'a record of its own, so it is copied into its own folder');
    assert.equal(require('fs').readdirSync(require('path').join(H.filesDir, 'live')).filter(n => n.startsWith(q1s.sha256)).length, 1, 'the bytes are stored once');
    ok(await up('1', { ...base, slot: 'tax_audit' }, pdf('tax audit report'), 'Tax Audit Report.pdf'));
    ok(await up('ini', { ...base, slot: 'itr' }, pdf('itr ack'), 'ITR-V.pdf'));
    ok(await up('ini', { ...base, slot: 'itr' }, Buffer.from('Head,Amount\nIncome from business,100\n'), 'STI computation.csv'));
    const misc = ok(await up('ini', { ...base, slot: 'other.misc.q3.standalone' }, pdf('misc'), 'Confirmation.pdf')).upload;
    ok(await up('ini', { entity_id: E.id, fy: '2025-26', slot: 'form_3ca_3cd' }, pdf('3cd last year'), '3CD.pdf'));
    ok(await up('ini', { entity_id: F.id, fy: '2026-27', slot: 'tax_audit' }, pdf('other company'), 'Other TAR.pdf'));

    let v = ok(await call('c', 'GET', `/docmgmt/fs?entity_id=${E.id}&fy=2026-27`));
    assert.equal(v.uploads.length, 6, 'this company and year only');
    assert.deepEqual([v.counts.all, v.counts.financials, v.counts.itr, v.counts.other, v.counts['other.misc'], v.counts.form_3ca_3cd], [6, 2, 2, 1, 1, undefined]);
    assert.equal(v.onedrive.ready, true);

    // copied into the company's folder, in its option's folder
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/fs?entity_id=${E.id}&fy=2026-27`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    const got = v.uploads.find(u => u.id === q1s.id);
    assert.match(got.onedrive.path, /^New folder \/ Synthetic Statements Limited \/ FY 2026-27 \/ 01_Financials \/ 03_Quarterly_Financials \/ 01_Q-1 \/ 01_Standalone \/ SYNFS_FY2026-27_Financials-Q1-Standalone_Q1-Standalone-FS_[0-9a-f]{6}\.pdf$/);
    assert.match(v.uploads.find(u => u.id === q1c.id).onedrive.path, /01_Q-1 \/ 02_Consolidated \/ SYNFS_FY2026-27_Financials-Q1-Consolidated_Q1-Consolidated-FS_[0-9a-f]{6}\.pdf$/, 'the same content in its own option\'s folder too');
    const items = Object.values(sim.state().items);
    assert.ok(items.some(i => i.name === '04_Tax_Audit_Report'), 'tax audit folder made');
    assert.ok(items.some(i => /^SYNFS_FY2026-27_MiscDocs-Q3-Standalone_Confirmation_/.test(i.name)), 'supporting document copied');
    // listed under All documents too, with its folder
    const idx = ok(await call('c', 'GET', '/documents-index'));
    const row = idx.rows.find(r => r.name === 'Confirmation.pdf');
    assert.equal(row.category, 'Financial Statements');
    assert.equal(row.linked, 'Financial Statements · Other Supporting Documents › Misc. Documents › Q-3 Financials › Standalone Financials');
    assert.equal(row.type, 'Supporting document (financial statements)');

    // withdrawn: reason needed, uploaders only, kept and greyed, out of the bundle
    assert.equal((await call('c', 'POST', `/docmgmt/fs/${misc.id}/withdraw`, { entity_id: E.id, reason: 'Wrong file' })).status, 403);
    assert.equal((await call('ini', 'POST', `/docmgmt/fs/${misc.id}/withdraw`, { entity_id: E.id, reason: 'no' })).status, 400);
    const w = ok(await call('ini', 'POST', `/docmgmt/fs/${misc.id}/withdraw`, { entity_id: E.id, reason: 'Wrong confirmation uploaded' }));
    assert.equal(w.upload.status, 'withdrawn'); assert.equal(w.counts.other, undefined);
    v = ok(await call('c', 'GET', `/docmgmt/fs?entity_id=${E.id}&fy=2026-27`));
    assert.equal(v.uploads.length, 6, 'still listed');
    assert.equal(v.uploads.find(u => u.id === misc.id).withdrawn.reason, 'Wrong confirmation uploaded');
    assert.match(ok(await call('c', 'GET', '/documents-index')).rows.find(r => r.name === 'Confirmation.pdf').linked, /\(withdrawn\)$/);

    // bundles: everything, one section, one option; refused when empty or unknown
    const zipAll = await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27&scope=all`);
    assert.equal(zipAll.status, 200);
    assert.match(zipAll.headers.get('content-disposition'), /SYNFS_FY2026-27_Financial_Statements\.zip/);
    const entries = H.unzip(zipAll.raw);
    const names = entries.map(x => x.name);
    const R = 'SYNFS_FY2026-27_Financial_Statements';
    assert.deepEqual(names, [`${R}/03_Quarterly_Financials/01_Q-1/01_Standalone/Q1 Standalone FS.pdf`, `${R}/03_Quarterly_Financials/01_Q-1/02_Consolidated/Q1 Consolidated FS.pdf`,
      `${R}/04_Tax_Audit_Report/Tax Audit Report.pdf`, `${R}/05_ITR_Acknowledgement_and_STI/ITR-V.pdf`, `${R}/05_ITR_Acknowledgement_and_STI/STI computation.csv`, `${R}/00_Index.csv`]);
    assert.equal(entries[2].data.toString(), '%PDF-1.4 synthetic tax audit report', 'the original bytes');
    const index = entries[5].data.toString('utf8');
    assert.match(index, /SYNFS — Synthetic Statements Limited/); assert.match(index, /Files,5/); assert.ok(!/Confirmation/.test(index), 'withdrawn file not in the bundle');
    const fin = H.unzip((await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27&scope=financials`)).raw).map(x => x.name);
    assert.equal(fin.length, 3);
    const one = await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27&scope=financials.q1.consolidated`);
    assert.match(one.headers.get('content-disposition'), /Financial_Statements_Financials-Q1-Consolidated\.zip/);
    assert.deepEqual(H.unzip(one.raw).map(x => x.name), [`${R}/03_Quarterly_Financials/01_Q-1/02_Consolidated/Q1 Consolidated FS.pdf`, `${R}/00_Index.csv`]);
    assert.match((await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27&scope=other`)).body.error, /Nothing is uploaded under Other Supporting Documents/);
    assert.equal((await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27&scope=bogus`)).status, 400);
    assert.equal(H.unzip((await call('c', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2025-26`)).raw).length, 2, 'last year: 3CD + index');

    // a user limited to the other company sees nothing of this one; the demo space is apart; nothing is deleted; audited
    ok(await call('1', 'PUT', '/settings/access', { user_id: 's', entities: [F.id] }));
    assert.match((await call('s', 'GET', `/docmgmt/fs?entity_id=${E.id}&fy=2026-27`)).body.error, /Choose the company/);
    assert.match((await call('s', 'GET', `/docmgmt/fs/bundle?entity_id=${E.id}&fy=2026-27`)).body.error, /Choose the company/);
    assert.deepEqual(ok(await call('s', 'GET', '/docmgmt/fs/meta')).companies.map(c => c.short_code), ['SYNOT']);
    assert.ok(!ok(await call('c', 'GET', '/docmgmt/fs/meta', undefined, { space: 'demo' })).companies.some(c => c.id === E.id));
    assert.equal((await call('1', 'DELETE', `/docmgmt/fs/${q1s.id}`)).status, 403);
    const audit = ok(await call('1', 'GET', '/audit?limit=200')).entries.map(x => x.action);
    for (const a of ['docmgmt_fs_uploaded', 'docmgmt_fs_withdrawn', 'docmgmt_fs_bundle']) assert.ok(audit.includes(a), a);
  });
});
