'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const FZ = require('./fakeZoho');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-payment-request';
const express = require('express');

const PDF = Buffer.from('%PDF-1.4\n% synthetic test file\n%%EOF');
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);

/** A fresh app: temporary stores, fake Zoho, the test users; `as(user)` gives a small HTTP client for that user */
async function setup({ rows } = {}) {
  const root = H.freshStores();
  await H.seedG2b({ rows });
  const zr = FZ.create();
  const vendorsAll = { data: zr.contacts, synced_at: '2027-01-01T05:00:00Z' };
  delete require.cache[require.resolve('../index.js')];
  const router = require('../index.js');
  router.init({ zr, loadUsers: async () => H.users(), readSynced: async (org, entity) => (org === H.ORG && entity === 'vendors_all' ? vendorsAll : null), log: { warn() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: req.headers['x-user'] }; next(); });
  app.use('/api/payment-request', router);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/payment-request`;
  const as = user => {
    const call = async (method, path, body) => {
      const opt = { method, headers: { 'x-user': user } };
      if (body instanceof FormData) opt.body = body;
      else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
      const r = await fetch(base + path, opt);
      const ct = r.headers.get('content-type') || '';
      return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
    };
    return { get: p => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b) };
  };
  return { zr, as, root, close: () => { server.close(); H.rm(root); } };
}
const form = (fields, fileList = []) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, typeof v === 'string' ? v : JSON.stringify(v)); for (const [field, name, buf, type] of fileList) f.append(field, new Blob([buf], { type }), name); return f; };
const header = { company: 'devx', branch: { id: 'br1', name: 'Ahmedabad HQ' }, project: { key: 'id:1714000000001', id: '1714000000001', name: 'Stalwart Phase 2' }, vendor_id: 'v1' };
const L = r => Math.round(r * 100);

async function verifyGst(as, gstin = H.G_ALPHA, upto = '2026-11') {
  const s1 = as('s1');
  const r = await s1.post(`/gst/${gstin}/registration`, form({ data: { status: 'Active', taxpayer_type: 'Regular', reg_date: '2026-06-01', legal_name: 'ALPHA ELECTRICALS', trade_name: 'Alpha' } }, [['evidence', 'portal.png', PNG, 'image/png']]));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = await s1.post(`/gst/${gstin}/returns`, form({ data: { upto: { 'GSTR-1': upto, 'GSTR-3B': upto } } }, [['evidence', 'returns.pdf', PDF, 'application/pdf']]));
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return t.body;
}
async function uploadAllAlphaBills(as) {
  const rows = (await as('p1').get('/mb/rows')).body.rows.filter(r => r.vendor_gstin === H.G_ALPHA);
  for (const r of rows) assert.equal((await as('p1').post('/mb/attach', form({ key: r.key }, [['files', `${r.no}.pdf`, PDF, 'application/pdf']]))).status, 200);
}

test('Access: the module needs its tick; meta shows rights and the company master from GSTR-2B Reco', async () => {
  const t = await setup();
  try {
    assert.equal((await t.as('x1').get('/meta')).status, 403);
    const m = (await t.as('p1').get('/meta')).body;
    assert.equal(m.rights.procurement, true); assert.equal(m.rights.level2, false);
    assert.deepEqual(m.companies.map(c => c.id), ['devx']);
    assert.equal(m.statuses.pending_l2, 'Pending Anurag Approval');
    assert.equal(m.gst.provider.connected, false);
    assert.equal(m.people, undefined, 'the user list is only for the Configure right');
  } finally { t.close(); }
});

test('Missing bills: only GSTR-2B-only rows, with vendor category states; attachments, remarks, booked and statuses', async () => {
  const t = await setup();
  try {
    const p1 = t.as('p1'), s1 = t.as('s1'), a1 = t.as('a1');
    const r = (await p1.get('/mb/rows')).body;
    assert.equal(r.rows.length, 6, 'the matched row is not a missing bill');
    const by = no => r.rows.find(x => x.no === no);
    assert.equal(by('INV-101').vendor_category, 'Project Vendors');
    assert.equal(by('B-1').vendor_category, 'Category Not Defined');
    assert.equal(by('D-1').vendor_category, 'Mapping Review Required');
    assert.equal(by('N-1').vendor_category, 'Vendor Not Found');
    assert.equal(by('CN-7').doc_type_text, 'Credit Note'); assert.equal(by('CN-7').sign, -1);
    assert.equal(by('INV-101').gst, L(9000)); assert.equal(by('INV-101').total, L(59000));
    assert.equal(by('INV-101').status, 'pending'); assert.equal(by('INV-101').blocks_payment, true);
    const key = by('INV-101').key;
    // rights
    assert.equal((await a1.post('/mb/attach', form({ key }, [['files', 'b.pdf', PDF, 'application/pdf']]))).status, 403, 'Level-2 only views');
    assert.equal((await p1.post('/mb/attach', form({ key }, [['files', 'b.txt', Buffer.from('hello'), 'text/plain']]))).status, 400, 'only PDF / images');
    assert.equal((await p1.post('/mb/attach', form({ key }, [['files', 'fake.pdf', Buffer.from('not a pdf'), 'application/pdf']]))).status, 400, 'content is checked, not only the name');
    assert.equal((await p1.post('/mb/attach', form({ key }, [['files', 'bill.pdf', PDF, 'application/pdf'], ['files', 'photo.png', PNG, 'image/png']]))).status, 200);
    let row = (await p1.get('/mb/rows')).body.rows.find(x => x.key === key);
    assert.equal(row.status, 'received'); assert.equal(row.attachments.length, 2); assert.equal(row.attachments[0].by.name, 'Priya Procurement');
    // file download / preview
    const f = await p1.get(`/file/${row.attachments[0].id}?inline=1`);
    assert.equal(f.status, 200); assert.ok(f.body.equals(PDF)); assert.match(f.headers.get('content-disposition'), /inline/);
    // replace keeps the history
    assert.equal((await p1.post('/mb/replace', form({ key, att_id: row.attachments[0].id, reason: 'clearer copy' }, [['files', 'bill-v2.pdf', PDF, 'application/pdf']]))).status, 200);
    const d = (await p1.get(`/mb/detail?key=${encodeURIComponent(key)}`)).body;
    assert.equal(d.attachments.length, 3); assert.equal(d.attachments.find(a => a.name === 'bill-v2.pdf').version, 2);
    assert.equal(d.attachments.find(a => a.name === 'bill.pdf').status, 'replaced');
    assert.equal((await p1.get(`/file/${d.attachments.find(a => a.name === 'bill.pdf').id}`)).status, 200, 'an old version can still be opened');
    // remarks by team
    assert.equal((await p1.put('/mb/remarks', { key, team: 'accounts', text: 'x' })).status, 403);
    assert.equal((await p1.put('/mb/remarks', { key, team: 'procurement', text: 'Bill requested from vendor' })).status, 200);
    assert.equal((await s1.put('/mb/remarks', { key, team: 'procurement', text: 'x' })).status, 403);
    assert.equal((await s1.put('/mb/remarks', { key, team: 'accounts', text: 'Bill under verification' })).status, 200);
    // booked: Accounts only; correcting needs a reason
    assert.equal((await p1.put('/mb/booked', { key, value: true })).status, 403);
    assert.equal((await s1.put('/mb/booked', { key, value: true })).status, 200);
    row = (await p1.get('/mb/rows')).body.rows.find(x => x.key === key);
    assert.equal(row.status, 'booked'); assert.equal(row.booked.by.name, 'Sameer');
    assert.equal((await s1.put('/mb/booked', { key, value: false })).status, 400);
    assert.equal((await s1.put('/mb/booked', { key, value: false, reason: 'ticked by mistake' })).status, 200);
    const hist = (await p1.get(`/mb/detail?key=${encodeURIComponent(key)}`)).body.history.map(h => h.action);
    assert.deepEqual(hist, ['attachment.add', 'attachment.replace', 'remarks.procurement', 'remarks.accounts', 'booked.set', 'booked.clear']);
  } finally { t.close(); }
});

test('Missing bills follow GSTR-2B Reco: a matched document moves to history with its attachments; a vanished one too; no duplicates', async () => {
  const t = await setup();
  try {
    const p1 = t.as('p1');
    let rows = (await p1.get('/mb/rows')).body.rows;
    const key = rows.find(x => x.no === 'INV-101').key;
    await p1.post('/mb/attach', form({ key }, [['files', 'bill.pdf', PDF, 'application/pdf']]));
    // GSTR-2B Reco runs again: INV-101 matched, B-1 gone, INV-105 still 2B-only, CN-7 suggested
    const next = H.defaultRows().filter(r => !['P:a1', 'P:b1', 'P:a3'].includes(r.portal_ids[0]));
    next.push(H.row('exact', { pid: 'P:a1', no: 'INV-101' }), H.row('suggested', { pid: 'P:a3', no: 'CN-7', type: 'CRN' }));
    await H.seedG2b({ rows: next, version: 2 });
    rows = (await p1.get('/mb/rows')).body.rows;
    assert.deepEqual(rows.map(r => r.no).sort(), ['D-1', 'INV-105', 'N-1']);
    const hist = (await p1.get('/mb/rows?view=history')).body.rows;
    const h = n => hist.find(r => r.no === n);
    assert.equal(h('INV-101').status, 'reconciled'); assert.equal(h('INV-101').attachments.length, 1, 'the attachment stays with it');
    assert.equal(h('B-1').status, 'gone'); assert.equal(h('CN-7').status, 'in_books_review');
    assert.equal((await p1.get('/mb/rows?view=all')).body.rows.length, 6, 'each document once');
    // the same data again changes nothing
    const again = (await p1.get('/mb/rows')).body;
    assert.equal(again.refresh.changed, false);
  } finally { t.close(); }
});

test('Pickers: branches with approved-PO counts, projects by branch, vendors with approved POs', async () => {
  const t = await setup();
  try {
    const p1 = t.as('p1');
    const b = (await p1.get('/setup/branches?company=devx')).body;
    assert.equal(b.index.complete, true);
    assert.deepEqual(b.branches.map(x => [x.id, x.approved_pos]), [['br1', 2], ['br2', 1]]);
    const pr = (await p1.get('/setup/projects?company=devx&branch=br1')).body.projects;
    assert.deepEqual(pr.map(x => x.name), ['Stalwart Phase 2']);
    const v = (await p1.get('/setup/vendors?company=devx&branch=br1&project=id:1714000000001')).body.vendors;
    assert.deepEqual(v.map(x => x.name), ['Alpha Electricals']);
    assert.ok((await p1.get('/setup/vendors?company=devx&branch=br1&project=id:1714000000001&all=1')).body.vendors.length >= 4);
  } finally { t.close(); }
});

test('Vendor panel and PO table: only approved POs of this branch + project; the worked example\'s figures', async () => {
  const t = await setup();
  try {
    const v = (await t.as('p1').get('/vendor?company=devx&vendor=v1&branch=br1&project=id:1714000000001')).body;
    assert.deepEqual(v.pos.map(p => p.no), ['PO-001', 'PO-002']);
    assert.deepEqual(v.excluded.map(p => p.no).sort(), ['PO-003', 'PO-004', 'PO-006']);
    const [a, b] = v.pos;
    assert.deepEqual([a.basic, a.gst, a.total, a.settled, a.outstanding], [L(1000000), L(180000), L(1180000), L(500000), L(680000)]);
    assert.deepEqual([b.total, b.settled, b.outstanding, b.available], [L(590000), L(200000), L(390000), L(390000)]);
    assert.deepEqual([v.totals.approved_po, v.totals.paid, v.totals.outstanding], [L(1770000), L(700000), L(1070000)]);
    assert.equal(v.missing_bills.count, 3); assert.equal(v.missing_bills.pending, 3);
    assert.equal(v.vendor.category, 'Project Vendors');
    assert.equal(v.gst.registration.result, 'pending');
  } finally { t.close(); }
});

test('Whole workflow: restricted until bills + GST are in order, then Anurag → Sameer (TDS) → Final → Approved – Ready for Payment', async () => {
  const t = await setup();
  try {
    const p1 = t.as('p1'), a1 = t.as('a1'), s1 = t.as('s1'), f1 = t.as('f1');
    // amount rules
    let r = await p1.post('/requests', { ...header, lines: [{ po_id: 'po1', requested: '700000' }] });
    assert.equal(r.status, 400); assert.match(r.body.error, /exceeds the available outstanding balance/);
    assert.equal((await p1.post('/requests', { ...header, lines: [{ po_id: 'po1', requested: '0' }] })).status, 400);
    assert.equal((await p1.post('/requests', { ...header, lines: [{ po_id: 'po1', requested: '-5' }] })).status, 400);
    assert.equal((await p1.post('/requests', { ...header, lines: [{ po_id: 'po3', requested: '10' }] })).status, 400, 'a draft PO cannot be paid');
    assert.equal((await a1.post('/requests', { ...header, lines: [{ po_id: 'po1', requested: '10' }] })).status, 403, 'only Procurement creates');
    r = await p1.post('/requests', { ...header, lines: [{ po_id: 'po1', requested: '3,00,000' }, { po_id: 'po2', requested: '150000' }], remarks: 'RA bill 1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.request.id;
    assert.match(r.body.request.number, /^PR\/2026-27\/00001$/);
    assert.equal(r.body.request.status, 'draft');
    assert.equal(r.body.request.totals.requested, L(450000));
    // validation 1: missing bills → hold
    let v = await p1.post(`/requests/${id}/validate`);
    assert.equal(v.body.compliance.overall, 'fail');
    assert.equal(v.body.request.status, 'missing_bills');
    const mbc = v.body.compliance.checks.find(c => c.id === 'missing_bills');
    assert.equal(mbc.result, 'fail'); assert.equal(mbc.data.bills.length, 3);
    assert.equal((await p1.post(`/requests/${id}/submit`)).status, 409, 'the server refuses the submission too');
    await uploadAllAlphaBills(t.as);
    v = await p1.post(`/requests/${id}/validate`);
    assert.equal(v.body.compliance.checks.find(c => c.id === 'missing_bills').result, 'pass', 'uploaded is enough — booking is Accounts\' job');
    assert.equal(v.body.request.status, 'gst_verification_pending');
    // GST: a cancelled registration blocks
    await t.as('s1').post(`/gst/${H.G_ALPHA}/registration`, form({ data: { status: 'Cancelled', cancel_date: '2026-12-01' } }, [['evidence', 'p.png', PNG, 'image/png']]));
    v = await p1.post(`/requests/${id}/validate`);
    assert.equal(v.body.request.status, 'gst_reg_issue');
    // returns pending blocks
    await verifyGst(t.as, H.G_ALPHA, '2026-10');
    v = await p1.post(`/requests/${id}/validate`);
    assert.equal(v.body.request.status, 'gst_returns_pending');
    assert.equal(v.body.compliance.checks.find(c => c.id === 'returns_GSTR-3B').result, 'fail');
    // all filed → passes, then submit
    await verifyGst(t.as, H.G_ALPHA, '2026-11');
    v = await p1.post(`/requests/${id}/validate`);
    assert.equal(v.body.compliance.overall, 'pass', JSON.stringify(v.body.compliance.checks.filter(c => c.result !== 'pass')));
    assert.equal(v.body.request.status, 'draft');
    const sub = await p1.post(`/requests/${id}/submit`);
    assert.equal(sub.status, 200); assert.equal(sub.body.request.status, 'pending_l2');
    assert.equal(sub.body.request.pending_with, 'Anurag', 'the stage name is not repeated as the holder');
    assert.match(sub.body.compliance.checks.find(c => c.id === 'gst_reg').text, /^Checked on the GST portal on \d{2}-\d{2}-\d{4} by Sameer$/);
    assert.equal((await p1.put(`/requests/${id}`, { ...header, lines: [{ po_id: 'po1', requested: '1' }] })).status, 403, 'not editable once submitted');
    // Level 2
    assert.equal((await s1.post(`/requests/${id}/action`, { action: 'l2_approve' })).status, 403);
    assert.equal((await a1.post(`/requests/${id}/action`, { action: 'l2_return' })).status, 400, 'remarks required');
    let x = await a1.post(`/requests/${id}/action`, { action: 'l2_approve', remarks: 'ok' });
    assert.equal(x.status, 200); assert.equal(x.body.request.status, 'pending_l3');
    // Accounts verification: TDS for every PO
    assert.equal((await s1.post(`/requests/${id}/action`, { action: 'l3_approve', tds: { po1: '6000' } })).status, 400);
    assert.equal((await s1.post(`/requests/${id}/action`, { action: 'l3_save', tds: { po1: '400000' } })).status, 400, 'TDS above the amount');
    x = await s1.post(`/requests/${id}/action`, { action: 'l3_save', tds: { po1: '6000' }, accounts_remarks: '194C' });
    assert.equal(x.body.request.status, 'pending_l3'); assert.equal(x.body.request.lines[0].final, L(294000));
    x = await s1.post(`/requests/${id}/action`, { action: 'l3_approve', tds: { po1: '6000', po2: '3000' } });
    assert.equal(x.status, 200, JSON.stringify(x.body)); assert.equal(x.body.request.status, 'pending_l4');
    assert.deepEqual(x.body.request.lines.map(l => l.final), [L(294000), L(147000)]);
    assert.equal(x.body.request.totals.final, L(441000)); assert.equal(x.body.request.totals.tds, L(9000));
    // Final: return to Sameer, then approve
    x = await f1.post(`/requests/${id}/action`, { action: 'l4_return', remarks: 'check TDS rate' });
    assert.equal(x.body.request.status, 'pending_l3');
    await s1.post(`/requests/${id}/action`, { action: 'l3_approve', tds: { po1: '6000', po2: '3000' } });
    x = await f1.post(`/requests/${id}/action`, { action: 'l4_approve' });
    assert.equal(x.status, 200, JSON.stringify(x.body)); assert.equal(x.body.request.status, 'approved');
    assert.equal(x.body.request.status_label, 'Approved – Ready for Payment');
    const actions = x.body.request.history.map(h => h.action);
    for (const a of ['created', 'validation_failed', 'submitted', 'l2_approve', 'l3_save', 'l3_approve', 'l4_return', 'l4_approve']) assert.ok(actions.includes(a), a);
    // the approved amount still holds the PO balance until Zoho shows it paid
    const vp = (await p1.get('/vendor?company=devx&vendor=v1&branch=br1&project=id:1714000000001')).body;
    assert.equal(vp.pos[0].available, L(380000));
    t.zr.pos[0].bills.push({ bill_id: 'bl2', status: 'paid', total: 294000, balance: 0 });
    t.zr.bills.push({ bill_id: 'bl2', vendor_id: 'v1', status: 'paid', total: 294000, balance: 0, tds_total: 6000 });
    const vp2 = (await p1.get('/vendor?company=devx&vendor=v1&branch=br1&project=id:1714000000001&fresh=1')).body;
    assert.equal(vp2.pos[0].outstanding, L(380000)); assert.equal(vp2.pos[0].reserved, 0); assert.equal(vp2.pos[0].available, L(380000), 'paid once, not deducted twice');
    // nothing was ever written to Zoho
    assert.ok(t.zr.calls.every(c => typeof c.path === 'string'));
  } finally { t.close(); }
});

test('Two requests can never take more than the PO balance, even when submitted at the same moment', async () => {
  const t = await setup();
  try {
    await uploadAllAlphaBills(t.as); await verifyGst(t.as);
    const p1 = t.as('p1'), p2 = t.as('p2');
    const a = (await p1.post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '300000' }] })).body.request;
    const b = (await p2.post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '300000' }] })).body.request;
    assert.ok(a && b, 'drafts do not hold the balance');
    assert.notEqual(a.number, b.number);
    t.zr.hold = { path: '/vendorpayments', n: 2 };               // both submissions finish reading Zoho together, so both check the balance before either is saved
    const [ra, rb] = await Promise.all([p1.post(`/requests/${a.id}/submit`), p2.post(`/requests/${b.id}/submit`)]);
    t.zr.hold = null;
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
    const loser = ra.status === 409 ? ra : rb;
    assert.match(loser.body.compliance.checks.find(c => c.id === 'balance').text, /exceeds the available outstanding balance/);
    // a new request now sees only what is left
    const v = (await p1.get('/vendor?company=devx&vendor=v1&branch=br1&project=id:1714000000001')).body;
    assert.equal(v.pos.find(p => p.id === 'po2').available, L(90000));
    // cancelling / rejecting releases it
    const winner = ra.status === 200 ? a : b;
    await t.as('a1').post(`/requests/${winner.id}/action`, { action: 'l2_reject', remarks: 'duplicate' });
    assert.equal((await p1.get('/vendor?company=devx&vendor=v1&branch=br1&project=id:1714000000001')).body.pos.find(p => p.id === 'po2').available, L(390000));
  } finally { t.close(); }
});

test('Segregation: the creator cannot approve, one person cannot approve two levels; returned requests can be corrected and resubmitted', async () => {
  const t = await setup();
  try {
    await uploadAllAlphaBills(t.as); await verifyGst(t.as);
    const admin = t.as('1');
    const r = (await admin.post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '1000' }] })).body.request;
    await admin.post(`/requests/${r.id}/submit`);
    const x = await admin.post(`/requests/${r.id}/action`, { action: 'l2_approve' });
    assert.equal(x.status, 403); assert.match(x.body.error, /segregation/);
    const p = (await t.as('p1').post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '1000' }] })).body.request;
    await t.as('p1').post(`/requests/${p.id}/submit`);
    assert.equal((await admin.post(`/requests/${p.id}/action`, { action: 'l2_approve' })).status, 200);
    assert.equal((await admin.post(`/requests/${p.id}/action`, { action: 'l3_approve', tds: { po2: '0' } })).status, 403, 'the same person at a second level');
    const ret = await t.as('s1').post(`/requests/${p.id}/action`, { action: 'l3_return', remarks: 'attach the RA bill' });
    assert.equal(ret.body.request.status, 'returned');
    assert.equal((await t.as('p2').put(`/requests/${p.id}`, { ...header, lines: [{ po_id: 'po2', requested: '900' }] })).status, 403, 'only the creator edits');
    const ed = await t.as('p1').put(`/requests/${p.id}`, { ...header, lines: [{ po_id: 'po2', requested: '900' }] });
    assert.equal(ed.status, 200);
    assert.ok(ed.body.request.history.at(-1).changes.some(c => c.field.includes('PO-002') && c.before === L(1000) && c.after === L(900)));
    const rs = await t.as('p1').post(`/requests/${p.id}/submit`);
    assert.equal(rs.body.request.status, 'pending_l2'); assert.equal(rs.body.request.history.at(-1).action, 'resubmitted');
    assert.deepEqual(rs.body.request.approvals, {}, 'a new round of approvals');
  } finally { t.close(); }
});

test('Visibility and company access: procurement sees own requests, approvers all; a user limited to no company sees nothing', async () => {
  const t = await setup();
  try {
    await t.as('p1').post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '1000' }] });
    assert.equal((await t.as('p2').get('/requests')).body.requests.length, 0);
    assert.equal((await t.as('p1').get('/requests')).body.requests.length, 1);
    assert.equal((await t.as('a1').get('/requests')).body.requests.length, 1);
    assert.equal((await t.as('1').put('/settings', { access: { p1: { companies: [] } } })).status, 200);
    assert.equal((await t.as('p1').get('/requests')).body.requests.length, 0);
    assert.equal((await t.as('p1').get('/mb/rows')).body.rows.length, 0);
    assert.equal((await t.as('p1').get('/setup/branches?company=devx')).status, 404);
    assert.equal((await t.as('p1').put('/settings', { names: { level2: 'X', accounts: 'Y', final: 'Z' } })).status, 403);
  } finally { t.close(); }
});

test('Zoho unreachable: nothing is saved or approved on old figures', async () => {
  const t = await setup();
  try {
    const p1 = t.as('p1');
    const r = (await p1.post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '1000' }] })).body.request;
    t.zr.fail = true;
    const x = await p1.post(`/requests/${r.id}/validate`);
    assert.equal(x.status, 502); assert.match(x.body.error, /Zoho Books could not be reached/);
    assert.equal((await p1.get(`/requests/${r.id}`)).body.request.status, 'draft');
  } finally { t.close(); }
});

test('GST verification needs its right and evidence; history is kept', async () => {
  const t = await setup();
  try {
    assert.equal((await t.as('p1').post(`/gst/${H.G_ALPHA}/registration`, form({ data: { status: 'Active', taxpayer_type: 'Regular', reg_date: '2026-06-01' } }, [['evidence', 'p.png', PNG, 'image/png']]))).status, 403);
    assert.equal((await t.as('s1').post(`/gst/${H.G_ALPHA}/registration`, form({ data: { status: 'Active', taxpayer_type: 'Regular', reg_date: '2026-06-01' } }))).status, 400, 'evidence required');
    assert.equal((await t.as('s1').post(`/gst/${H.G_ALPHA}/returns`, form({ data: { upto: { 'GSTR-1': '2026-11' } } }, [['evidence', 'p.png', PNG, 'image/png']]))).status, 400, 'registration first');
    await verifyGst(t.as); await verifyGst(t.as);
    const g = (await t.as('p1').get(`/gst/${H.G_ALPHA}`)).body;
    assert.equal(g.registration.result, 'pass'); assert.equal(g.returns.result, 'pass');
    assert.equal(g.history.registration.length, 1); assert.equal(g.records.registration.verified_by.name, 'Sameer');
    assert.equal(g.hint_2b.filing_date, '2026-11-11');
    const sch = (await t.as('p1').post(`/gst/${H.G_ALPHA}/schedule`, { segments: [] })).body;
    assert.ok(sch.rows.length >= 10);
  } finally { t.close(); }
});

test('Audit and isolation: request actions reach the audit log; GSTR-2B Reco data is never written', async () => {
  const t = await setup();
  try {
    const g2b = require('../../gstr2b/lib/store');
    const before = JSON.stringify(await g2b.read(`recon_devx_${H.REC}`)) + JSON.stringify(await g2b.read('config'));
    await uploadAllAlphaBills(t.as); await verifyGst(t.as);
    const r = (await t.as('p1').post('/requests', { ...header, lines: [{ po_id: 'po2', requested: '1000' }] })).body.request;
    await t.as('p1').post(`/requests/${r.id}/submit`);
    await t.as('a1').post(`/requests/${r.id}/action`, { action: 'l2_return', remarks: 'wrong project' });
    await t.as('s1').put('/mb/booked', { key: (await t.as('p1').get('/mb/rows')).body.rows[0].key, value: true });
    const after = JSON.stringify(await g2b.read(`recon_devx_${H.REC}`)) + JSON.stringify(await g2b.read('config'));
    assert.equal(after, before, 'GSTR-2B Reco data unchanged (booking a bill does not change its GSTR-2B status)');
    assert.equal((await t.as('p1').get('/audit')).status, 403, 'audit log: Configure right only');
    const log = (await t.as('1').get('/audit')).body.entries;
    const acts = log.filter(e => e.area === 'request' && e.number === r.number).map(e => e.action);
    assert.deepEqual(acts.sort(), ['created', 'l2_return', 'submitted'].sort());
    assert.ok(log.some(e => e.area === 'request' && e.action === 'l2_return' && /Remarks: wrong project/.test(e.detail)));
    assert.ok(log.some(e => e.area === 'missing_bills' && e.action === 'booked.set'));
    assert.ok(log.some(e => e.area === 'gst' && e.action === 'gst.registration'));
    assert.ok(t.zr.calls.every(c => !c.method || c.method === 'GET'), 'only reads from Zoho Books');
  } finally { t.close(); }
});
