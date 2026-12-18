/**
 * Document folders, extended 4 Dec 2026 (company documents, more categories, evidence files, the user's own company folders) and the
 * Documents index. Against a SIMULATED OneDrive; ALL data is SYNTHETIC.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const ORG = require('../lib/org');
const FO = require('../lib/folders');
const PV = require('../lib/provision');
const GS = require('../lib/graphSim');

const actor = { id: 'u', name: 'Tester' };
const PAN = 'ZZZCD7501K';
function makeOrg() {
  const org = ORG.EMPTY();
  const e = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Dev Accelerator Limited', short_code: 'SYNDEV', type: 'PUBLIC', pan: PAN, listed: false }, { actor }).record;
  const e2 = ORG.upsert(org, 'entity', { legal_name: 'Synthetic Phisyn Designs LLP', short_code: 'PHISYN', type: 'LLP', pan: 'ZZZFD7502L' }, { actor }).record;
  const reg = x => ORG.upsert(org, 'registration', { entity_id: e.id, ...x }, { actor }).record;
  const g = reg({ type: 'GST_REGULAR', number: H.gstin('24', PAN), state: 'GJ', filing_frequency: 'monthly' });
  const tan = reg({ type: 'TAN', number: 'AHMS75011A' });
  const pf = reg({ type: 'PF', number: 'GJAHD0075001000', state: 'GJ' });
  for (const x of [e, e2, g, tan, pf]) x.data_status = 'approved';
  return { org, e, e2, g, tan, pf };
}
const kidsOf = (nodes, parent) => nodes.filter(n => n.parent === parent).map(n => n.name);

// ── The structure ─────────────────────────────────────────────────────────────
test('structure: 00_Company_Documents with a folder per registration; categories 10–16 in every year; a company waits while found folders are undecided', () => {
  const { org, e, g, tan, pf } = makeOrg();
  const p = FO.plan(org, { fys: ['2026-27'], entityIds: [e.id] });
  const E = `E:${e.id}`;
  assert.deepEqual(kidsOf(p.nodes, E), ['00_Company_Documents', 'FY 2026-27']);
  assert.deepEqual(kidsOf(p.nodes, `${E}|DOCS`), ['01_Registrations', '02_Incorporation_and_Constitution', '03_Licences_and_Approvals', '04_Company_Master_Documents']);
  assert.deepEqual(kidsOf(p.nodes, `${E}|DOCS|REGS`), [`GST_Gujarat_${g.number}`, `TAN_${tan.number}`, `PF_${pf.number}`]);
  const cats = kidsOf(p.nodes, `${E}|FY:2026-27`);
  for (const c of ['01_Financials', '09_Notices_and_Correspondence', '10_Income_Tax', '11_ROC_and_LLP', '12_SEBI_and_Exchange', '13_FEMA_and_RBI', '14_State_Laws_and_Licences', '15_Labour_and_Payroll', '16_Internal_Controls']) assert.ok(cats.includes(c), c);
  const held = FO.plan(org, { fys: ['2026-27'], hold: new Set([e.id]) });
  assert.ok(!held.nodes.some(n => n.entity_id === e.id), 'nothing planned for a company whose folder is not decided');
  assert.ok(held.pending.some(x => x.entity_id === e.id && /link its company folder/.test(x.text)));
});

test('evidence files: certificate, TDS challan, payments, reconciliation, payroll import, tax audit — each in its folder with a clear name', () => {
  const { org, e, g, tan, pf } = makeOrg();
  const path = r => r.path.map(n => n.name).join(' / ');
  const cert = { id: 'F-0000000000000001', original_name: 'gst certificate.pdf' };
  g.documents = { gst_certificate: cert.id };
  const r1 = FO.routeFile({ file: cert, link: { module: 'registration', id: g.id }, record: g, entity: e, org });
  assert.equal(path(r1), `00_Company_Documents / 01_Registrations / GST_Gujarat_${g.number}`);
  assert.equal(r1.file_name, `SYNDEV_GST_REGULAR_${g.number}_GSTCertificate.pdf`);
  // the TDS challan of Returns and Challans: its latest transaction month decides the year and month (March paid in April stays in March)
  const ch = { id: 'TC-1', challan_no: '40001', bsr_code: '0510308', deposit_date: '2027-04-07', rows: [{ date: '2027-02-10' }, { date: '2027-03-15' }] };
  const r2 = FO.routeFile({ file: { id: 'F-2', original_name: 'challan.PDF' }, link: { module: 'tdsw_challan', id: 'TC-1' }, record: ch, entity: e, org });
  assert.equal(path(r2), `FY 2026-27 / 03_TDS / ${tan.number} / 01_Monthly_Payments / 2027-03_March / 2027-04-07_Challan-40001`);
  assert.equal(r2.file_name, `SYNDEV_${tan.number}_TDSChallan_2027-03_40001_Paid.pdf`);
  // a company with two TANs: the challan does not say which → a clearly named folder, never a guess
  const org2 = JSON.parse(JSON.stringify(org)); org2.registrations.push({ ...tan, id: 'R-other', number: 'AHMS75022B' });
  assert.match(path(FO.routeFile({ file: { id: 'F-3', original_name: 'c.pdf' }, link: { module: 'tdsw_challan', id: 'TC-1' }, record: ch, entity: e, org: org2 })), /03_TDS \/ 00_TDS_Challans_TAN_not_chosen \//);
  const pay = (section, registration_id) => FO.routeFile({ file: { id: 'F-4', original_name: 'p.pdf' }, link: { module: 'payment', id: 'PY-1' }, record: { id: 'PY-1', section, registration_id, liability_month: '2026-05', paid_date: '2026-06-18', reference: 'CPIN123' }, entity: e, org });
  assert.equal(path(pay('GST', g.id)), `FY 2026-27 / 02_GST / Gujarat_${g.number} / 2026-05_May / 05_GST_Payments / 2026-06-18_CPIN123`);
  assert.equal(path(pay('Provident Fund', pf.id)), `FY 2026-27 / 04_Provident_Fund / ${pf.number} / 2026-05_May`);
  assert.equal(path(pay('Income Tax', null)), 'FY 2026-27 / 10_Income_Tax / 01_Payments / 2026-05_May');
  assert.equal(path(pay('Other statutory', null)), 'FY 2026-27 / 07_Other_Payment_Advice / 2026-05_May / 05_Other_Payments');
  const reco = FO.routeFile({ file: { id: 'F-5', original_name: 'r.xlsx' }, link: { module: 'recon', id: 'RC-1' }, record: { type: 'TDS', registration_id: tan.id, month: '2026-06' }, entity: e, org });
  assert.equal(path(reco), `FY 2026-27 / 03_TDS / ${tan.number} / 04_Reconciliations / 2026-06_June`);
  const imp = FO.routeFile({ file: { id: 'F-6', original_name: 'ecr.txt' }, link: { module: 'import_batch', id: 'IB-1' }, record: { fund: 'PF', registration_id: pf.id, month: '2026-07', kind: 'regular' }, entity: e, org });
  assert.equal(path(imp), `FY 2026-27 / 04_Provident_Fund / ${pf.number} / 2026-07_July`);
  assert.equal(imp.file_name, `SYNDEV_${pf.number}_PFSourceFile_2026-07.txt`);
  const ta = FO.routeFile({ file: { id: 'F-7', original_name: 't.pdf' }, link: { module: 'taxaudit_payment', id: 'TP-1' }, record: { fy: '2026-27', paid_date: '2027-05-30', reference: 'CIN9' }, entity: e, org });
  assert.equal(path(ta), 'FY 2026-27 / 10_Income_Tax / 01_Tax_Audit / Payments_Clause_20b_26');
  assert.match(FO.routeFile({ file: { id: 'F-8', original_name: 'x.pdf' }, link: null, record: null, entity: e, org }).unrouted, /Not attached/);
  assert.match(FO.routeFile({ file: { id: 'F-9', original_name: 'x.pdf' }, link: { module: 'payment', id: 'gone' }, record: null, entity: e, org }).unrouted, /record was not found/);
});

test('your own folders: the chosen folder is the top; a folder named by the short code is linked, a near name only suggested; the company waits; a linked folder keeps its name', async () => {
  const { org, e, e2 } = makeOrg();
  const sim = GS.create();
  const mine = sim.addFolderByHand('sim-base', 'SynDev');
  const near = sim.addFolderByHand('sim-base', 'Phisyn Designs');
  const mapping = { ...PV.EMPTY(), base: { drive_id: 'sim-drive', item_id: 'sim-base', path: 'Group Documents' }, settings: { ...PV.EMPTY().settings, root_mode: 'base' } };
  await PV.apply({ graph: sim, mapping, planned: FO.plan(org, { fys: ['2026-27'], entityIds: [] }) });
  assert.equal(mapping.root.item_id, 'sim-base', 'the chosen folder itself is the top folder');
  assert.ok(!Object.values(sim.state().items).some(i => i.name === 'Finance & Compliance'));
  const s = await PV.scan({ graph: sim, mapping, org });
  assert.deepEqual(s.linked, [e.id], '"SynDev" = short code SYNDEV');
  assert.equal(mapping.nodes[`E:${e.id}`].item_id, mine.id);
  const f = mapping.found.find(x => x.item_id === near.id);
  assert.equal(f.suggest_entity_id, e2.id, 'a near name is only a suggestion');
  assert.equal(f.status, 'open');
  // while "Phisyn Designs" is undecided, PHISYN waits (no second folder next to it); SYNDEV gets its structure inside "SynDev"
  const hold = new Set(org.entities.filter(x => !mapping.nodes[`E:${x.id}`]?.item_id).map(x => x.id));
  await PV.apply({ graph: sim, mapping, planned: FO.plan(org, { fys: ['2026-27'], hold }) });
  assert.ok(!Object.values(sim.state().items).some(i => i.name === 'Synthetic Phisyn Designs LLP'));
  assert.ok(Object.values(sim.state().items).some(i => i.parent === mine.id && i.name === '00_Company_Documents'));
  // a legal-name change does not rename the folder the user made
  e.legal_name = 'Synthetic Dev Accelerator Renamed Limited';
  await PV.apply({ graph: sim, mapping, planned: FO.plan(org, { fys: ['2026-27'], hold }) });
  assert.equal(sim.state().items[mine.id].name, 'SynDev');
  // a company added later whose short code is the folder's name is linked without anyone clicking
  e2.short_code = 'PHISYNDESIGNS';
  assert.deepEqual(PV.autoLinkFound(mapping, org), [e2.id]);
  assert.equal(mapping.nodes[`E:${e2.id}`].item_id, near.id);
});

// ── Through the routes ────────────────────────────────────────────────────────
test.describe('routes', () => {
  const sim = GS.create();
  test.before(async () => { require('..').init({ graph: sim }); await H.start(); });
  test.after(() => H.stop());
  const { call } = H;
  const ok = (r, m) => { assert.ok(r.status < 300, `${m || ''} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('timeout'); };
  const idx = async (user = '1') => ok(await call(user, 'GET', '/documents-index'));

  test('Documents: every document in one index with its folder; copied on attach; the index copies what is waiting', async () => {
    const own = sim.addFolderByHand('sim-base', 'SYNIX');                           // the user's own company folder
    const E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Index Co Pvt Ltd', short_code: 'SYNIX', type: 'PRIVATE', pan: 'ZZZCI7601K', cin: 'U74999GJ2020PTC760001', listed: false })).record;
    let x = await idx();
    assert.equal(x.ready, false);
    const based = ok(await call('1', 'POST', '/onedrive/base', { url: 'https://devxwork-my.sharepoint.com/my?id=%2Fpersonal%2Fsynthetic%2FDocuments%2FGroup' }));
    assert.deepEqual(based.scan.linked, [E.id], 'the company folder the user made is linked to its company');
    ok(await call('1', 'POST', '/folders/provision', {}));
    assert.ok(Object.values(sim.state().items).some(i => i.parent === own.id && i.name === '00_Company_Documents'), 'the structure is made inside the user\'s folder');
    // another folder of the user's is still undecided: a new company without a folder waits (no second folder next to theirs)
    sim.addFolderByHand('sim-base', 'Other Group Papers');
    ok(await call('1', 'POST', '/folders/scan', {}));
    const W = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Waiting Co Pvt Ltd', short_code: 'SYNW', type: 'PRIVATE', pan: 'ZZZCW7602K', cin: 'U74999GJ2020PTC760002', listed: false })).record;
    ok(await call('1', 'POST', '/folders/provision', {}));
    assert.ok(!Object.values(sim.state().items).some(i => i.name === 'Synthetic Waiting Co Pvt Ltd'), 'held while a found folder is undecided');
    const fo = ok(await call('1', 'GET', `/folders?entity_id=${W.id}`));
    assert.ok(fo.pending.some(p => p.entity_id === W.id && /link its company folder/.test(p.text)));
    const other = fo.found.find(x => x.name === 'Other Group Papers');
    ok(await call('1', 'POST', `/folders/found/${other.item_id}/ignore`, {}));
    ok(await call('1', 'POST', '/folders/provision', {}));
    assert.ok(Object.values(sim.state().items).some(i => i.name === 'Synthetic Waiting Co Pvt Ltd' && i.parent === 'sim-base'), 'made once nothing is left undecided');
    // a registration with its certificate → copied into 00_Company_Documents / 01_Registrations / GST_…
    const cert = ok(await call('m', 'POST', '/org/registration-file', undefined, { form: H.fileForm(Buffer.from('%PDF-1.4 synthetic gst certificate'), 'gst-cert.pdf', { entity_id: E.id }) })).file;
    const G = ok(await call('m', 'POST', '/org/registration', { entity_id: E.id, type: 'GST_REGULAR', number: H.gstin('24', 'ZZZCI7601K'), state: 'GJ', filing_frequency: 'monthly', documents: { gst_certificate: cert.id } })).record;
    x = await waitFor(async () => { const v = await idx(); const r = v.rows.find(y => y.id === cert.id); return r?.onedrive.status === 'in_onedrive' ? v : null; });
    const certRow = x.rows.find(y => y.id === cert.id);
    assert.equal(certRow.folder, `New folder / SYNIX / 00_Company_Documents / 01_Registrations / GST_Gujarat_${G.number}`);
    assert.equal(certRow.category, 'Company documents');
    assert.match(certRow.linked, new RegExp(G.number));
    // payment evidence while copying is switched off → waiting; the index copies it
    ok(await call('1', 'PUT', '/folders/settings', { copy_documents: false }));
    const ev = ok(await call('m', 'POST', '/files', undefined, { form: H.fileForm(Buffer.from('%PDF-1.4 synthetic gst challan'), 'gst-challan.pdf', { entity_id: E.id, kind: 'challan' }) })).file;
    ok(await call('m', 'POST', '/payments', { entity_id: E.id, registration_id: G.id, section: 'GST', liability_month: '2026-05', paid_date: '2026-06-18', reference: 'CPIN555', principal: 1000, evidence: [ev.id] }));
    const loose = ok(await call('m', 'POST', '/files', undefined, { form: H.fileForm(Buffer.from('%PDF-1.4 loose'), 'loose.pdf', { entity_id: E.id, kind: 'other' }) })).file;
    x = await idx();
    const evRow = x.rows.find(y => y.id === ev.id);
    assert.equal(evRow.onedrive.status, 'waiting');
    assert.equal(evRow.folder, `New folder / SYNIX / FY 2026-27 / 02_GST / Gujarat_${G.number} / 2026-05_May / 05_GST_Payments / 2026-06-18_CPIN555`);
    assert.equal(x.rows.find(y => y.id === loose.id).onedrive.status, 'unrouted', 'a file attached to nothing has no folder');
    assert.equal((await call('c', 'POST', '/documents-index/copy', {})).status, 403, 'copying needs Master data or Administer');
    const c = ok(await call('m', 'POST', '/documents-index/copy', {}));
    assert.equal(c.copied, 1);
    x = await idx();
    assert.equal(x.rows.find(y => y.id === ev.id).onedrive.status, 'in_onedrive');
    const up = Object.values(sim.state().items).find(i => i.name === `SYNIX_${G.number}_Challan_2026-05_CPIN555_Paid.pdf`);
    assert.ok(up && sim.isInside(up.id, own.id), 'the file is in the company\'s own folder');
    // auditors see the index of their scope only; a user without the module sees nothing
    assert.equal((await call('n', 'GET', '/documents-index')).status, 403);
    const audit = ok(await call('1', 'GET', '/audit?limit=100')).entries.map(y => y.action);
    assert.ok(audit.includes('documents_copied_to_onedrive'));
  });
});

// ── OneDrive problems never sign the person out of the dashboard (4 Dec 2026) ─
const MS = require('../lib/msauth');
const GR = require('../lib/graph');

test('a stored Microsoft sign-in that cannot be read (key changed) is marked "connect again", not a silent failure', async () => {
  const envA = { C2_MS_TENANT_ID: 't', C2_MS_CLIENT_ID: 'c', C2_MS_CLIENT_SECRET: 's', JWT_SECRET: 'old-secret' };
  const sealed = MS.create({ env: envA }).seal('synthetic-refresh-token');
  const saved = [];
  const later = MS.create({ env: { ...envA, C2_FILE_KEY: 'ab'.repeat(32) } });        // the key added after the sign-in
  const get = later.tokenGetter({ read: async () => ({ status: 'connected', sealed }), save: async p => { saved.push(p); } });
  await assert.rejects(get(), e => e.revoked === true && e.graph === true && /Connect OneDrive again/.test(e.message));
  assert.equal(saved[0].status, 'revoked');
});

test('a sharing link Microsoft will not open for the app gets a plain instruction (the folder address works)', async () => {
  const calls = [];
  const http = async req => {
    calls.push(req.url);
    if (req.url.includes('/shares/')) throw { response: { status: 403, data: { error: { code: 'accessDenied', message: 'Access denied' } } } };
    if (req.url.includes('/me/drive/root:/')) return { data: { id: 'ITEM1', name: 'DevSyn Group Documents', folder: {}, parentReference: { driveId: 'D1' } } };
    return { data: {} };
  };
  const g = GR.create({ getToken: async () => 'token', http, wait: async () => {} });
  const me = { userPrincipalName: 'synthetic.user@example.invalid' };
  await assert.rejects(g.resolveBase('https://example-my.sharepoint.com/:f:/g/personal/synthetic_user_example_invalid/IgBsyntheticToken?e=abc', me), e => e.status === 400 && /copy the address from the address bar/.test(e.message));
  const ok = await g.resolveBase('https://example-my.sharepoint.com/my?id=%2Fpersonal%2Fsynthetic_user_example_invalid%2FDocuments%2FDevSyn%20Group%20Documents', me);
  assert.equal(ok.item.id, 'ITEM1');
  assert.ok(calls.some(u => u.includes('/me/drive/root:/DevSyn%20Group%20Documents')));
});

test.describe('routes: Microsoft refusals', () => {
  const sim = GS.create();
  test.before(async () => { await H.start(); });
  test.after(() => H.stop());
  test('Microsoft saying 401 while choosing the folder answers 502 with a message — never 401 (that would sign the person out)', async () => {
    const refusing = { ...sim, me: async () => ({ id: 'x', userPrincipalName: 'synthetic@example.invalid' }), resolveBase: async () => { throw Object.assign(new Error('InvalidAuthenticationToken'), { status: 401, revoked: true, graph: true }); } };
    require('..').init({ graph: refusing });
    const r = await H.call('1', 'POST', '/onedrive/base', { url: 'https://example-my.sharepoint.com/:f:/g/personal/synthetic/IgBtoken' });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /click Connect OneDrive again/);
    require('..').init({ graph: sim });
  });
});
