/**
 * Documents Management → 1. Company Master Documents (lib/docMaster.js, docmgmt.js): the thirteen items in the user's order, GST
 * certificates read from Companies & GSTINs, items kept per registration (PF codes …), versions — "Replace Current Document" (the
 * current file deleted: record, vault copy, OneDrive copy) or "Add Updated Document" (Version 2.0 …) — "+ Add Document", withdrawal,
 * OneDrive folders, download bundles. Against a SIMULATED OneDrive; ALL data is SYNTHETIC.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const DM = require('../lib/docMaster');
const DC = require('../lib/docCategories');
const FO = require('../lib/folders');
const ORG = require('../lib/org');
const GS = require('../lib/graphSim');
const U = require('../lib/util');

const actor = { id: 'u', name: 'Tester' };
const LABELS = ['Certificate of Incorporation (COI)', 'Permanent Account No. (PAN)', 'MOA & AOA', 'GST Certificate', 'TAN', 'IEC Code', 'LEI', 'LUT', 'Provident Fund', 'ESIC',
  'Professional Tax', 'Shop & Establishment', 'MSME'];
const file = (id, sha, name) => ({ id, sha256: sha.repeat(64).slice(0, 64), original_name: name, size: 10, mime: 'application/pdf', scan: { status: 'clean' } });

test('category: Company Master Documents is the first category, the others follow it', () => {
  const list = DC.list(DC.EMPTY());
  assert.deepEqual(list.slice(0, 3).map(c => [c.no, c.name]), [[1, 'Company Master Documents'], [2, 'Financial Statements'], [3, 'GST']]);
  assert.deepEqual(list.slice(-1).map(c => [c.no, c.name]), [[11, 'Audit']]);
  assert.equal(FO.dmFolderName('company_master', DC.EMPTY()), '00_Company_Documents / 04_Company_Master_Documents');
});

test('items: the thirteen in the user\'s order; GST read from Companies & GSTINs (no folder, no upload); kept per registration where one is recorded', () => {
  assert.deepEqual(DM.ITEMS.map(x => [x.no, x.label]), LABELS.map((l, i) => [i + 1, l]));
  assert.deepEqual(DM.ITEMS.map(x => x.folder), ['01_Certificate_of_Incorporation', '02_PAN', '03_MOA_and_AOA', null, '05_TAN', '06_IEC_Code', '07_LEI', '08_LUT', '09_Provident_Fund', '10_ESIC',
    '11_Professional_Tax', '12_Shop_and_Establishment', '13_MSME']);
  assert.equal(DM.itemOf(DM.EMPTY(), 'gst').fetched, true);
  assert.deepEqual(DM.ITEMS.filter(x => x.splitBy).map(x => [x.id, x.splitBy]), [['tan', ['TAN']], ['iec', ['IEC']], ['pf', ['PF']], ['esic', ['ESIC']], ['pt', ['PT_PTRC', 'PT_PTEC']], ['shops', ['SHOPS_EST']]]);
  const pf = DM.regInfo({ id: 'R-a', type: 'PF', number: 'GJAHD0078001000', city: 'Ahmedabad' });
  assert.deepEqual([pf.label, pf.folder, pf.token], ['Ahmedabad (GJAHD0078001000)', 'Ahmedabad_GJAHD0078001000', 'Ahmedabad']);
  const pt = DM.regInfo({ id: 'R-p', type: 'PT_PTRC', number: '27123456789P', state: 'MH' });
  assert.deepEqual([pt.label, pt.folder], ['Maharashtra · PTRC (27123456789P)', 'Maharashtra_PTRC_27123456789P']);
  assert.equal(DM.labelOf(DM.itemOf(DM.EMPTY(), 'pf'), pf), 'Provident Fund › Ahmedabad (GJAHD0078001000)');
  assert.equal(DM.tokenOf(DM.itemOf(DM.EMPTY(), 'pf'), pf), 'PF-Ahmedabad');
});

test('versions: a second upload asks; "Add Updated Document" = Version 2.0; "Replace Current Document" takes the current one out and keeps its number', () => {
  const doc = DM.EMPTY();
  const coi = DM.itemOf(doc, 'coi');
  const v1 = DM.add(doc, { item: coi, file: file('F-1', '1', 'coi.pdf'), actor });
  assert.deepEqual([v1.upload.version, v1.removed], [1, null]);
  const ask = (() => { try { DM.add(doc, { item: coi, file: file('F-2', '2', 'coi new.pdf'), actor }); } catch (e) { return e; } return null; })();
  assert.equal(ask.status, 409);
  assert.equal(ask.ask, true, 'the screen gets the question');
  assert.match(ask.message, /choose "Replace Current Document" or "Add Updated Document"/);
  assert.equal(ask.current.version, 1);
  assert.throws(() => DM.add(doc, { item: coi, file: file('F-3', '1', 'same.pdf'), actor, mode: 'version' }), /exact file is already the current document/);
  const v2 = DM.add(doc, { item: coi, file: file('F-2', '2', 'coi new.pdf'), actor, mode: 'version' });
  assert.equal(v2.upload.version, 2);
  assert.equal(DM.currentOf(doc, 'coi').id, v2.upload.id);
  assert.deepEqual(DM.versionsOf(doc, 'coi').map(u => u.version), [2, 1], 'Version 1.0 stays (older version)');
  const r = DM.add(doc, { item: coi, file: file('F-4', '4', 'coi corrected.pdf'), actor, mode: 'replace' });
  assert.equal(r.removed.id, v2.upload.id, 'the replaced one is handed back (its file is deleted by the route)');
  assert.equal(r.upload.version, 2, 'the new file takes its version number');
  assert.deepEqual(r.upload.replaced, { name: 'coi new.pdf', by: 'Tester', at: v2.upload.at });
  assert.deepEqual(DM.versionsOf(doc, 'coi').map(u => [u.version, u.original_name]), [[2, 'coi corrected.pdf'], [1, 'coi.pdf']]);
  assert.ok(!doc.uploads.some(u => u.id === v2.upload.id), 'no longer in the store');
  // withdrawn: the version before is current again; the next version number is never reused
  DM.withdraw(doc, r.upload.id, 'Wrong company', actor);
  assert.equal(DM.currentOf(doc, 'coi').version, 1);
  assert.equal(DM.add(doc, { item: coi, file: file('F-5', '5', 'coi v3.pdf'), actor, mode: 'version' }).upload.version, 3);
  // nothing there yet: no question
  assert.equal(DM.add(doc, { item: DM.itemOf(doc, 'lei'), file: file('F-6', '6', 'lei.pdf'), actor, mode: 'replace' }).upload.version, 1);
});

test('per registration: each PF code has its own document and versions; counts and the bundle take the current version of each', () => {
  const doc = DM.EMPTY();
  const pf = DM.itemOf(doc, 'pf');
  const a = DM.regInfo({ id: 'R-a', type: 'PF', number: 'GJAHD0078001000', city: 'Ahmedabad' });
  const v = DM.regInfo({ id: 'R-v', type: 'PF', number: 'GJVAD0078002000', city: 'Vadodara' });
  DM.add(doc, { item: pf, reg: a, file: file('F-1', '1', 'pf amd.pdf'), actor });
  DM.add(doc, { item: pf, reg: v, file: file('F-2', '2', 'pf vad.pdf'), actor });                    // another code: no question
  DM.add(doc, { item: pf, reg: v, file: file('F-3', '3', 'pf vad 2.pdf'), actor, mode: 'version' });
  DM.add(doc, { item: DM.itemOf(doc, 'pan'), file: file('F-4', '4', 'pan.pdf'), actor });
  assert.deepEqual(DM.counts(doc), { all: 3, pf: 2, 'pf@R-a': 1, 'pf@R-v': 1, pan: 1 });
  assert.deepEqual(DM.bundle(doc, 'all').map(x => x.path), ['02_PAN/Permanent Account No. (PAN) - Version 1.0.pdf', '09_Provident_Fund/Ahmedabad_GJAHD0078001000/Provident Fund - Ahmedabad (GJAHD0078001000) - Version 1.0.pdf',
    '09_Provident_Fund/Vadodara_GJVAD0078002000/Provident Fund - Vadodara (GJVAD0078002000) - Version 2.0.pdf']);
  assert.deepEqual(DM.bundle(doc, 'pf@R-v').map(x => x.upload.original_name), ['pf vad 2.pdf'], 'current version only');
  assert.equal(DM.checkScope(doc, 'pf@R-a'), 'pf@R-a');
  assert.throws(() => DM.checkScope(doc, 'pan@R-a'), /Unknown download choice/, 'PAN is not per registration');
  assert.throws(() => DM.checkScope(doc, 'nothing'), /Unknown download choice/);
});

test('"+ Add Document": items 14, 15 … for the company, with their folder; a name already there is refused', () => {
  const doc = DM.EMPTY();
  const a = DM.addItem(doc, '  Trade   Licence ', actor);
  assert.deepEqual([a.no, a.label, a.folder, a.kind, a.added], [14, 'Trade Licence', '14_Trade_Licence', 'cm_other', true]);
  assert.equal(DM.addItem(doc, 'Board Resolution (Bank)', actor).no, 15);
  assert.throws(() => DM.addItem(doc, 'trade licence', actor), /already item 14/);
  assert.throws(() => DM.addItem(doc, 'msme', actor), /already item 13/);
  assert.throws(() => DM.addItem(doc, 'x', actor), /at least 2 characters/);
  assert.throws(() => DM.addItem(doc, 'a/b', actor), /letters, numbers/);
  assert.equal(DM.add(doc, { item: a, file: file('F-1', '1', 'licence.pdf'), actor }).upload.version, 1);
});

test('OneDrive: 00_Company_Documents / 04_Company_Master_Documents / <item> [/ <registration>] made up front; the file name carries the version', () => {
  const org = ORG.EMPTY();
  const e = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Master Limited', short_code: 'SYNCM', type: 'PUBLIC', pan: 'ZZZCM7801K', listed: false }, { actor }).record;
  const a = ORG.upsert(org, 'registration', { entity_id: e.id, type: 'PF', number: 'GJAHD0078001000', state: 'GJ', city: 'Ahmedabad' }, { actor }).record;
  const plan = FO.plan(org, { fys: ['2026-27'] });
  const planned = new Map(plan.nodes.map(n => [n.key, n]));
  const MD = `E:${e.id}|DOCS|MASTER`;
  assert.equal(planned.get(MD).name, '04_Company_Master_Documents');
  assert.deepEqual(plan.nodes.filter(n => n.parent === MD).map(n => n.name), DM.ITEMS.filter(x => x.folder).map(x => x.folder), 'twelve item folders (GST stays in 01_Registrations)');
  assert.deepEqual(plan.nodes.filter(n => n.parent === `${MD}|DM:pf`).map(n => n.name), ['Ahmedabad_GJAHD0078001000']);
  const route = (u, it) => FO.routeFile({ file: { id: 'F-00000000000abc123', original_name: 'pf letter.pdf' }, link: { module: 'cm_doc', id: u.id }, record: { ...u, item_def: it }, entity: e, org });
  const r = route({ id: 'CMU-1', item: 'pf', version: 2, reg_id: a.id, reg_label: 'old', reg_folder: 'Old' }, DM.itemOf(DM.EMPTY(), 'pf'));
  assert.equal(r.path.map(n => n.name).join(' / '), '00_Company_Documents / 04_Company_Master_Documents / 09_Provident_Fund / Ahmedabad_GJAHD0078001000', 'named as recorded today');
  assert.equal(r.file_name, 'SYNCM_PF-Ahmedabad_Version-2.0_pf-letter_abc123.pdf');
  assert.deepEqual([r.fy, r.category], [null, 'Company documents']);
  for (const n of r.path) assert.equal(planned.get(n.key)?.name, n.name, n.key);
  const doc = DM.EMPTY();
  const x = DM.addItem(doc, 'Trade Licence', actor);
  assert.equal(route({ id: 'CMU-2', item: x.id, version: 1 }, x).path.slice(-1)[0].name, '14_Trade_Licence', 'an added document: its folder when it is added');
  assert.match(route({ id: 'CMU-3', item: 'gone', version: 1 }, null).unrouted, /no document item/);
});

// ── Through the routes ────────────────────────────────────────────────────────
test.describe('routes', () => {
  const sim = GS.create();
  test.before(async () => { require('..').init({ graph: sim }); await H.start(); });
  test.after(() => H.stop());
  const { call } = H;
  const ok = (r, m) => { assert.ok(r.status < 300, `${m || ''} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('timeout'); };
  const up = (user, fields, buf, name) => call(user, 'POST', '/docmgmt/master/upload', undefined, { form: H.fileForm(buf, name, fields) });
  const blobOf = (sp, buf) => path.join(H.filesDir, sp, `${U.sha256(buf)}.c2e`);
  const auditOf = async () => ok(await call('1', 'GET', '/audit?limit=300')).entries;

  test('Company Master Documents: upload, the question, Add Updated Document, Replace Current Document (deleted everywhere), GST from Companies & GSTINs, per PF code, + Add Document, bundles', async () => {
    const E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Master Limited', short_code: 'SYNCM', type: 'PUBLIC', pan: 'ZZZCM7801K', cin: 'U74999GJ2020PLC780011', listed: false })).record;
    const cert = ok(await call('m', 'POST', '/org/registration-file', undefined, { form: H.fileForm(Buffer.from('%PDF-1.4 synthetic gst certificate cm'), 'gst-cert.pdf', { entity_id: E.id }) })).file;
    const G = ok(await call('m', 'POST', '/org/registration', { entity_id: E.id, type: 'GST_REGULAR', number: H.gstin('24', 'ZZZCM7801K'), state: 'GJ', filing_frequency: 'monthly', documents: { gst_certificate: cert.id } })).record;
    const G2 = ok(await call('m', 'POST', '/org/registration', { entity_id: E.id, type: 'GST_REGULAR', number: H.gstin('27', 'ZZZCM7801K'), state: 'MH', filing_frequency: 'monthly' })).record;
    const letter = ok(await call('m', 'POST', '/org/registration-file', undefined, { form: H.fileForm(Buffer.from('%PDF-1.4 synthetic tan letter cm'), 'tan-letter.pdf', { entity_id: E.id }) })).file;
    const T = ok(await call('m', 'POST', '/org/registration', { entity_id: E.id, type: 'TAN', number: 'AHMZ12345Z', documents: { tan_letter: letter.id } })).record;
    const A = ok(await call('1', 'POST', '/org/registration', { entity_id: E.id, type: 'PF', number: 'GJAHD0078011000', state: 'GJ', city: 'Ahmedabad' })).record;
    const Vd = ok(await call('1', 'POST', '/org/registration', { entity_id: E.id, type: 'PF', number: 'GJVAD0078012000', state: 'GJ', city: 'Vadodara' })).record;
    ok(await call('1', 'POST', '/onedrive/base', { url: 'https://devxwork-my.sharepoint.com/my?id=%2Fpersonal%2Fsynthetic%2FDocuments%2FGroup' }));
    ok(await call('1', 'POST', '/folders/provision', {}));
    const folders = Object.values(sim.state().items).filter(i => i.folder).map(i => i.name);
    for (const x of ['04_Company_Master_Documents', '01_Certificate_of_Incorporation', '09_Provident_Fund', 'Ahmedabad_GJAHD0078011000', 'Vadodara_GJVAD0078012000', '13_MSME', 'AHMZ12345Z']) assert.ok(folders.includes(x), `${x} made up front`);

    // what the screen reads
    const meta = ok(await call('c', 'GET', '/docmgmt/master/meta'));
    assert.deepEqual(meta.items.map(x => x.label), LABELS);
    assert.equal(meta.can_upload, false);
    assert.equal(ok(await call('ini', 'GET', '/docmgmt/master/meta')).can_upload, true);
    let v = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${E.id}`));
    assert.deepEqual(v.gst.map(g => [g.number, g.state_name, g.certificate ? g.certificate.name : null]), [[G.number, 'Gujarat', 'gst-cert.pdf'], [G2.number, 'Maharashtra', null]], 'GST certificates straight from Companies & GSTINs');
    assert.deepEqual(v.regs.pf.map(r => r.label), ['Ahmedabad (GJAHD0078011000)', 'Vadodara (GJVAD0078012000)']);
    assert.deepEqual([v.regs.tan[0].number, v.regs.tan[0].letter.label, v.regs.tan[0].letter.name], [T.number, 'TAN letter', 'tan-letter.pdf'], 'the TAN letter of Companies & GSTINs is shown');
    assert.deepEqual([v.counts.all, v.counts.gst], [1, 1]);

    // rights
    const base = { entity_id: E.id };
    assert.equal((await up('c', { ...base, item: 'coi' }, Buffer.from('%PDF-1.4 coi'), 'coi.pdf')).status, 403);
    assert.equal((await up('aud', { ...base, item: 'coi' }, Buffer.from('%PDF-1.4 coi'), 'coi.pdf')).status, 403, 'auditors read only');
    assert.match((await up('ini', { ...base, item: 'gst' }, Buffer.from('%PDF-1.4 gst'), 'gst.pdf')).body.error, /read from Companies & GSTINs/);
    assert.match((await up('ini', { ...base, item: 'nothing' }, Buffer.from('%PDF-1.4 x'), 'x.pdf')).body.error, /Choose the document/);

    // 1. COI: Version 1.0 → the question → Add Updated Document (Version 2.0)
    const coi1 = Buffer.from('%PDF-1.4 synthetic coi version one');
    const c1 = ok(await up('ini', { ...base, item: 'coi' }, coi1, 'coi.pdf')).upload;
    assert.equal(c1.version, 1);
    const q = await up('ini', { ...base, item: 'coi' }, Buffer.from('%PDF-1.4 synthetic coi version two'), 'coi updated.pdf');
    assert.equal(q.status, 409);
    assert.deepEqual([q.body.ask, q.body.current.version, q.body.current.original_name], [true, 1, 'coi.pdf'], 'the question, with the current document');
    assert.ok(!fs.existsSync(blobOf('live', Buffer.from('%PDF-1.4 synthetic coi version two'))), 'asked before the file is stored: nothing left in the vault');
    const coi2 = Buffer.from('%PDF-1.4 synthetic coi version two');
    const c2 = ok(await up('ini', { ...base, item: 'coi', mode: 'version' }, coi2, 'coi updated.pdf')).upload;
    assert.equal(c2.version, 2);
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${E.id}`)); return x.uploads.length === 2 && x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    const p1 = v.uploads.find(u => u.id === c1.id).onedrive.path;
    assert.match(p1, /Synthetic Master Limited \/ 00_Company_Documents \/ 04_Company_Master_Documents \/ 01_Certificate_of_Incorporation \/ SYNCM_COI_Version-1\.0_coi_[0-9a-f]{6}\.pdf$/);
    assert.match(v.uploads.find(u => u.id === c2.id).onedrive.path, /01_Certificate_of_Incorporation \/ SYNCM_COI_Version-2\.0_coi-updated_[0-9a-f]{6}\.pdf$/);
    const row = ok(await call('c', 'GET', '/documents-index')).rows.find(r => r.id === c2.file_id);
    assert.deepEqual([row.category, row.linked, row.version, row.type], ['Company documents', 'Company Master Documents · 1. Certificate of Incorporation (COI) · Version 2.0', 2, 'Certificate of Incorporation']);

    // Replace Current Document: Version 2.0's file is deleted — record, OneDrive copy (recycle bin), vault copy; the new file is Version 2.0
    assert.ok(fs.existsSync(blobOf('live', coi2)), 'in the vault before');
    const oldItem = Object.values(sim.state().items).find(i => i.name === v.uploads.find(u => u.id === c2.id).onedrive.path.split(' / ').pop());
    assert.ok(oldItem, 'its OneDrive copy is there before');
    const coi2b = Buffer.from('%PDF-1.4 synthetic coi version two corrected');
    const rr = ok(await up('ini', { ...base, item: 'coi', mode: 'replace' }, coi2b, 'coi corrected.pdf'));
    assert.deepEqual([rr.replaced, rr.upload.version, rr.upload.replaced.name], [true, 2, 'coi updated.pdf']);
    await waitFor(async () => (await auditOf()).some(x => x.action === 'docmgmt_master_purged'));
    assert.ok(!fs.existsSync(blobOf('live', coi2)), 'vault copy deleted');
    assert.ok(fs.existsSync(blobOf('live', coi1)), 'Version 1.0 stays');
    assert.ok(!sim.state().items[oldItem.id], 'OneDrive copy removed');
    assert.ok((sim.state().recycle || []).some(i => i.id === oldItem.id), '… into the OneDrive recycle bin');
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${E.id}`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    assert.deepEqual(v.uploads.map(u => [u.version, u.original_name]), [[2, 'coi corrected.pdf'], [1, 'coi.pdf']]);
    const idx = ok(await call('c', 'GET', '/documents-index')).rows;
    assert.ok(!idx.some(r => r.id === c2.file_id), 'gone from All documents');
    const au = await auditOf();
    const rep = au.find(x => x.action === 'docmgmt_master_replaced');
    assert.match(rep.summary, /Version 2\.0 REPLACED — "coi updated\.pdf" .* deleted, "coi corrected\.pdf" in its place/);
    assert.match(au.find(x => x.action === 'docmgmt_master_purged').summary, /moved to the OneDrive recycle bin; its vault copy was deleted/);

    // the same content kept elsewhere (a Financial Statements upload): replacing here keeps the vault copy
    const shared = Buffer.from('%PDF-1.4 synthetic pan shared with financial statements');
    ok(await up('ini', { ...base, item: 'pan' }, shared, 'pan.pdf'));
    ok(await call('ini', 'POST', '/docmgmt/fs/upload', undefined, { form: H.fileForm(shared, 'pan copy.pdf', { entity_id: E.id, fy: '2026-27', slot: 'tax_audit' }) }));
    ok(await up('ini', { ...base, item: 'pan', mode: 'replace' }, Buffer.from('%PDF-1.4 synthetic pan new'), 'pan new.pdf'));
    await waitFor(async () => (await auditOf()).filter(x => x.action === 'docmgmt_master_purged').length === 2);
    assert.ok(fs.existsSync(blobOf('live', shared)), 'still used by Financial Statements');
    assert.match((await auditOf()).find(x => x.action === 'docmgmt_master_purged' && /pan\.pdf/.test(x.summary)).summary, /still used by another record, so its vault copy stays/);

    // 9. Provident Fund per PF code
    assert.match((await up('ini', { ...base, item: 'pf' }, Buffer.from('%PDF-1.4 pf'), 'pf.pdf')).body.error, /Choose the Provident Fund registration: Ahmedabad \(GJAHD0078011000\), Vadodara \(GJVAD0078012000\)/);
    assert.match((await up('ini', { ...base, item: 'pf', reg: T.id }, Buffer.from('%PDF-1.4 pf'), 'pf.pdf')).body.error, /Choose one of the company's Provident Fund registrations/, 'a TAN is not a PF code');
    assert.match((await up('ini', { ...base, item: 'lei', reg: A.id }, Buffer.from('%PDF-1.4 lei'), 'lei.pdf')).body.error, /not kept per registration/);
    const pa = ok(await up('ini', { ...base, item: 'pf', reg: A.id }, Buffer.from('%PDF-1.4 pf ahmedabad'), 'pf letter.pdf')).upload;
    ok(await up('ini', { ...base, item: 'pf', reg: Vd.id }, Buffer.from('%PDF-1.4 pf vadodara'), 'pf letter.pdf'));             // the other code: no question
    assert.equal((await up('ini', { ...base, item: 'pf', reg: A.id }, Buffer.from('%PDF-1.4 pf ahmedabad 2'), 'pf letter 2.pdf')).status, 409, 'the same code: the question');
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${E.id}`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    assert.match(v.uploads.find(u => u.id === pa.id).onedrive.path, /04_Company_Master_Documents \/ 09_Provident_Fund \/ Ahmedabad_GJAHD0078011000 \/ SYNCM_PF-Ahmedabad_Version-1\.0_pf-letter_[0-9a-f]{6}\.pdf$/);
    assert.deepEqual([v.counts.pf, v.counts[`pf@${A.id}`], v.counts[`pf@${Vd.id}`]], [2, 1, 1]);

    // + Add Document → 14; then it asks like the others
    const add = (user, fields, buf, name) => call(user, 'POST', '/docmgmt/master/add', undefined, { form: H.fileForm(buf, name, fields) });
    assert.equal((await add('c', { ...base, name: 'Trade Licence' }, Buffer.from('%PDF-1.4 tl'), 'tl.pdf')).status, 403);
    const tl = ok(await add('ini', { ...base, name: 'Trade Licence' }, Buffer.from('%PDF-1.4 trade licence'), 'trade licence.pdf'));
    assert.deepEqual([tl.item.no, tl.item.label, tl.item.folder, tl.upload.version], [14, 'Trade Licence', '14_Trade_Licence', 1]);
    assert.equal((await add('ini', { ...base, name: 'trade licence' }, Buffer.from('%PDF-1.4 tl 2'), 'tl.pdf')).status, 409);
    assert.match((await add('ini', { ...base, name: 'MOA & AOA' }, Buffer.from('%PDF-1.4 tl 2'), 'tl.pdf')).body.error, /already item 3/);
    assert.equal((await up('ini', { ...base, item: tl.item.id }, Buffer.from('%PDF-1.4 trade licence 2027'), 'tl 2027.pdf')).status, 409);
    assert.equal(ok(await up('ini', { ...base, item: tl.item.id, mode: 'version' }, Buffer.from('%PDF-1.4 trade licence 2027'), 'tl 2027.pdf')).upload.version, 2);
    v = await waitFor(async () => { const x = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${E.id}`)); return x.uploads.every(u => u.onedrive.status === 'in_onedrive') ? x : null; });
    assert.equal(v.items[13].label, 'Trade Licence');
    assert.match(v.uploads.find(u => u.item === tl.item.id && u.version === 2).onedrive.path, /04_Company_Master_Documents \/ 14_Trade_Licence \/ SYNCM_TradeLicence_Version-2\.0_tl-2027_[0-9a-f]{6}\.pdf$/);

    // the COI Version 2.0 withdrawn: Version 1.0 is current again (the bundle below takes it; PAN was replaced, so it is still Version 1.0)
    const cur = v.uploads.find(u => u.item === 'coi' && u.version === 2);
    assert.equal((await call('c', 'POST', `/docmgmt/master/${cur.id}/withdraw`, { entity_id: E.id, reason: 'Wrong file' })).status, 403);
    ok(await call('ini', 'POST', `/docmgmt/master/${cur.id}/withdraw`, { entity_id: E.id, reason: 'Wrong company stamp' }));

    // bundles: everything (current versions + the GST certificate), one PF code
    const all = await call('c', 'GET', `/docmgmt/master/bundle?entity_id=${E.id}`);
    assert.match(all.headers.get('content-disposition'), /SYNCM_Company_Master_Documents\.zip/);
    const R = 'SYNCM_Company_Master_Documents';
    const names = H.unzip(all.raw).map(x => x.name);
    assert.deepEqual(names, [`${R}/01_Certificate_of_Incorporation/Certificate of Incorporation (COI) - Version 1.0.pdf`, `${R}/02_PAN/Permanent Account No. (PAN) - Version 1.0.pdf`,
      `${R}/09_Provident_Fund/Ahmedabad_GJAHD0078011000/Provident Fund - Ahmedabad (GJAHD0078011000) - Version 1.0.pdf`, `${R}/09_Provident_Fund/Vadodara_GJVAD0078012000/Provident Fund - Vadodara (GJVAD0078012000) - Version 1.0.pdf`,
      `${R}/14_Trade_Licence/Trade Licence - Version 2.0.pdf`, `${R}/04_GST_Certificate/GST Certificate - Gujarat (${G.number}).pdf`, `${R}/00_Index.csv`]);
    const entries = H.unzip(all.raw);
    assert.equal(entries[0].data.toString(), coi1.toString(), 'the withdrawn Version 2.0 is left out: Version 1.0 is current');
    assert.match(entries[6].data.toString(), /Current version of each document only/);
    assert.match(entries[6].data.toString(), /Companies & GSTINs/);
    const one = await call('c', 'GET', `/docmgmt/master/bundle?entity_id=${E.id}&scope=${encodeURIComponent(`pf@${A.id}`)}`);
    assert.match(one.headers.get('content-disposition'), /SYNCM_Company_Master_Documents_PF-Ahmedabad\.zip/);
    assert.equal(H.unzip(one.raw).length, 2);
    assert.equal(H.unzip((await call('c', 'GET', `/docmgmt/master/bundle?entity_id=${E.id}&scope=gst`)).raw).length, 2, 'the GST certificate + index');
    assert.match((await call('c', 'GET', `/docmgmt/master/bundle?entity_id=${E.id}&scope=msme`)).body.error, /Nothing is uploaded under MSME/);
    assert.equal((await call('c', 'GET', `/docmgmt/master/bundle?entity_id=${E.id}&scope=pan@${A.id}`)).status, 400);

    // DELETE stays refused everywhere; audit
    assert.equal((await call('1', 'DELETE', `/docmgmt/master/${c1.id}`)).status, 403);
    const acts = (await auditOf()).map(x => x.action);
    for (const a of ['docmgmt_master_uploaded', 'docmgmt_master_replaced', 'docmgmt_master_purged', 'docmgmt_master_added', 'docmgmt_master_withdrawn', 'docmgmt_master_bundle']) assert.ok(acts.includes(a), a);
  });

  test('Replace while OneDrive copying is off: nothing in OneDrive to remove; the new file waits; another company cannot be reached', async () => {
    const F = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Master Two Limited', short_code: 'SYNC2', type: 'PUBLIC', pan: 'ZZZCN7802K', cin: 'U74999GJ2020PLC780012', listed: false })).record;
    ok(await call('1', 'PUT', '/folders/settings', { copy_documents: false }));
    const b1 = Buffer.from('%PDF-1.4 synthetic moa one');
    ok(await up('ini', { entity_id: F.id, item: 'moa_aoa' }, b1, 'moa.pdf'));
    ok(await up('ini', { entity_id: F.id, item: 'moa_aoa', mode: 'replace' }, Buffer.from('%PDF-1.4 synthetic moa two'), 'moa 2.pdf'));
    await waitFor(async () => (await auditOf()).some(x => x.action === 'docmgmt_master_purged' && /moa\.pdf/.test(x.summary)));
    assert.match((await auditOf()).find(x => x.action === 'docmgmt_master_purged' && /moa\.pdf/.test(x.summary)).summary, /it had not been copied to OneDrive; its vault copy was deleted/);
    assert.ok(!fs.existsSync(blobOf('live', b1)));
    const v = ok(await call('c', 'GET', `/docmgmt/master?entity_id=${F.id}`));
    assert.deepEqual(v.uploads.map(u => [u.version, u.original_name, u.onedrive.status]), [[1, 'moa 2.pdf', 'waiting']]);
    ok(await call('1', 'PUT', '/folders/settings', { copy_documents: true }));
    // the demo space is apart
    assert.equal((await call('c', 'GET', `/docmgmt/master?entity_id=${F.id}`, undefined, { space: 'demo' })).status, 400);
  });
});
