/**
 * Payment Request — API routes, mounted at /api/payment-request (see server/index.js). Every route needs the app's login.
 *
 * Rights (User Settings → Payment Request; the module is seen only when ticked; each right is ticked one by one):
 *   pr_procurement  create / edit / submit / cancel own requests, upload missing bills, Procurement Remarks
 *   pr_level2       Level-2 approval (Anurag): approve, return, reject
 *   pr_accounts     Accounts verification (Sameer): TDS, approve & forward, return, reject; Accounts Remarks, Bill Booked
 *   pr_final        Final Accounts approval: final approve, return to Accounts verification, reject; Accounts Remarks, Bill Booked
 *   pr_gst_verify   record vendor GST registration / return-filing checks with evidence
 *   pr_view_all     see every payment request (others see their own; approvers see all)
 *   pr_config       module settings: stage names, company access, due-date extensions, vendor mapping
 * Admins have every right. A user may be limited to some companies (Settings → Access).
 *
 * The module READS Zoho Books (through the GSTR-2B module's read-only reader) and GSTR-2B Reco's saved results; it writes
 * nothing to Zoho Books, to GSTR-2B Reco or to the GST portal. Its own data: lib/store.js; files: lib/files.js.
 */

'use strict';

const express = require('express');
const multer = require('multer');

const { loadUsers } = require('../auth');
const store = require('./lib/store');
const files = require('./lib/files');
const SET = require('./lib/settings');
const src = require('./lib/g2bSource');
const ZD = require('./lib/zohoData');
const MB = require('./lib/missingBills');
const GR = require('./lib/gstRecords');
const G = require('./lib/gstCheck');
const RQ = require('./lib/requests');
const PC = require('./lib/poCalc');
const GP = require('./lib/gstProvider');
const { nowIso, httpError, s } = require('./lib/util');

const router = express.Router();
const IS_VERCEL = !!process.env.VERCEL;
const MAX_MB = IS_VERCEL ? 4 : 20;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: 10 } });

// ── wiring ──
let ctx = null;
let usersOf = loadUsers;
const settingsNow = async () => SET.merge(await store.read('settings', null));

async function audit(entry) {
  const month = nowIso().slice(0, 7).replace('-', '_');
  try {
    await store.transaction(async tx => {
      const doc = await tx.get(`audit_${month}`, { entries: [] });
      doc.entries.push({ at: nowIso(), ...entry });
      if (doc.entries.length > 20000) doc.entries = doc.entries.slice(-20000);
      tx.set(`audit_${month}`, doc);
    });
  } catch (e) { console.warn('[payment-request] audit:', e.message); }
}

router.init = (deps = {}) => {
  if (deps.loadUsers) usersOf = deps.loadUsers;
  let zr = deps.zr;
  if (!zr) zr = require('../gstr2b/lib/zohoRead').create({ zoho: deps.zoho });
  const zd = ZD.create({ zr, readSynced: deps.readSynced || (async () => null), log: deps.log || console });
  const mb = MB.create({ vendorsOf: co => zd.vendors(co), audit, log: deps.log || console });
  const gstr = GR.create({ audit });
  const rq = RQ.create({ zd, mb, gstr, companies: src.companies, settingsNow, log: deps.log || console });
  ctx = { zd, mb, gstr, rq };
  return ctx;
};
const need = () => ctx || router.init();

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
  if (e && e.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `A file is larger than ${MAX_MB} MB` });
  const st = e.status || (e.response && e.response.status >= 400 && e.response.status < 500 ? 502 : 500);
  if (st >= 500) console.error('[payment-request]', e.stack || e.message);
  res.status(st).json({ error: e.message || 'Something went wrong', ...(e.problems ? { problems: e.problems } : {}), ...(e.compliance ? { compliance: e.compliance } : {}) });
});
const uploads = field => (req, res, next) => upload.array(field, 10)(req, res, err => {
  if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `A file is larger than ${MAX_MB} MB${IS_VERCEL ? ' (the online limit)' : ''}` : err.message });
  next();
});

// ── rights ──
async function rightsOf(req) {
  const users = await usersOf();
  const u = users.find(x => String(x.id) === String(req.user && req.user.id));
  if (!u || u.active === false) return { view: false };
  const admin = u.role === 'admin';
  const p = u.permissions && u.permissions.payment_request;
  const view = admin || (p && p.enabled === true);
  const sec = k => admin || (!!view && p && p.sections && p.sections[k] === true);
  const settings = await settingsNow();
  const acc = settings.access[String(u.id)];
  const companies = !admin && acc && Array.isArray(acc.companies) ? new Set(acc.companies) : null;
  return {
    user: u, users, admin, view: !!view, settings, companies,
    procurement: sec('pr_procurement'), level2: sec('pr_level2'), accounts: sec('pr_accounts'), final: sec('pr_final'),
    gst_verify: sec('pr_gst_verify'), view_all: sec('pr_view_all'), config: sec('pr_config'),
  };
}
const WHY = {
  procurement: 'This needs the Procurement Team right (User Settings → Payment Request).', accounts_or_final: 'This needs the Accounts verification or Final Accounts approval right.',
  gst_verify: 'This needs the "Record vendor GST verification" right.', config: 'This needs the Configure right (User Settings → Payment Request).',
};
function gate(check) {
  return wrap(async (req, res, next) => {
    const r = await rightsOf(req);
    req.pr = r;
    if (!r.view) return res.status(403).json({ error: 'You do not have access to Payment Request' });
    if (check === 'accounts_or_final' && !(r.accounts || r.final)) return res.status(403).json({ error: WHY.accounts_or_final });
    if (check && check !== 'accounts_or_final' && !r[check]) return res.status(403).json({ error: WHY[check] || 'Not permitted' });
    next();
  });
}
const myCompanies = async r => (await src.companies()).filter(c => !r.companies || r.companies.has(c.id));
async function companyFor(r, id) {
  const co = (await myCompanies(r)).find(c => c.id === id);
  if (!co) throw httpError(404, 'Company not found or not open to you');
  return co;
}
const companyOfKey = key => String(key || '').split('|')[0];
const people = users => users.filter(u => u.active !== false).map(u => ({ id: String(u.id), name: u.name || u.username, role: u.role,
  rights: u.role === 'admin' ? Object.keys(SET.SECTIONS) : Object.keys(SET.SECTIONS).filter(k => u.permissions?.payment_request?.enabled === true && u.permissions.payment_request.sections?.[k] === true),
  module: u.role === 'admin' || u.permissions?.payment_request?.enabled === true }));

// ── meta ──
router.get('/meta', gate(), wrap(async (req, res) => {
  const r = req.pr;
  const cos = await myCompanies(r);
  res.json({
    me: { id: String(r.user.id), name: r.user.name || r.user.username },
    rights: { admin: r.admin, procurement: r.procurement, level2: r.level2, accounts: r.accounts, final: r.final, gst_verify: r.gst_verify, view_all: r.view_all, config: r.config },
    companies: cos.map(c => ({ id: c.id, name: c.name, short: c.short, active: c.active, registrations: c.registrations })),
    settings: { names: r.settings.names, gst_registration_valid_days: r.settings.gst_registration_valid_days, returns_check_from: r.settings.returns_check_from,
      due_date_extensions: r.settings.due_date_extensions, blocking_doc_types: r.settings.blocking_doc_types, segregation: r.settings.segregation,
      ...(r.config ? { access: r.settings.access, vendor_map: r.settings.vendor_map } : {}) },
    statuses: RQ.statusLabels(r.settings.names), status_colors: RQ.COLOR, mb_statuses: MB.STATUS,
    gst: { reg_statuses: G.REG_STATUSES, taxpayer_types: G.TAXPAYER_TYPES, provider: GP.describe() },
    sections: SET.SECTIONS, people: r.config ? people(r.users) : undefined,
    limits: { max_upload_mb: MAX_MB, online: IS_VERCEL },
  });
}));

// ══ Tab 1 — GSTR-2B Missing Bills ═════════════════════════════════════════════
router.get('/mb/rows', gate(), wrap(async (req, res) => {
  const cos = await myCompanies(req.pr);
  let refresh = null;
  try { refresh = await need().mb.refresh(await src.companies()); } catch (e) { refresh = { error: e.message }; }
  const view = ['active', 'history', 'all'].includes(req.query.view) ? req.query.view : 'active';
  const out = await need().mb.rows(cos, req.pr.settings, { view });
  res.json({ ...out, view, refresh, companies: cos.map(c => ({ id: c.id, name: c.name })) });
}));

router.get('/mb/detail', gate(), wrap(async (req, res) => {
  const key = s(req.query.key);
  await companyFor(req.pr, companyOfKey(key));
  res.json(await need().mb.detail(key));
}));

router.post('/mb/attach', gate('procurement'), uploads('files'), wrap(async (req, res) => {
  const key = s(req.body.key);
  await companyFor(req.pr, companyOfKey(key));
  await need().mb.attach(key, req.files || [], req.pr.user);
  res.json({ ok: true });
}));
router.post('/mb/replace', gate('procurement'), uploads('files'), wrap(async (req, res) => {
  const key = s(req.body.key);
  await companyFor(req.pr, companyOfKey(key));
  await need().mb.replace(key, s(req.body.att_id), (req.files || [])[0], req.pr.user, s(req.body.reason));
  res.json({ ok: true });
}));
router.post('/mb/remove', gate('procurement'), wrap(async (req, res) => {
  const key = s(req.body.key);
  await companyFor(req.pr, companyOfKey(key));
  await need().mb.removeAttachment(key, s(req.body.att_id), req.pr.user, s(req.body.reason));
  res.json({ ok: true });
}));
router.put('/mb/remarks', gate(), wrap(async (req, res) => {
  const key = s(req.body.key), team = s(req.body.team);
  if (team === 'procurement' && !req.pr.procurement) throw httpError(403, 'Only the Procurement Team can edit Procurement Remarks');
  if (team === 'accounts' && !(req.pr.accounts || req.pr.final)) throw httpError(403, 'Only the Accounts Team can edit Accounts Remarks');
  await companyFor(req.pr, companyOfKey(key));
  await need().mb.setRemarks(key, team, req.body.text, req.pr.user);
  res.json({ ok: true });
}));
router.put('/mb/booked', gate('accounts_or_final'), wrap(async (req, res) => {
  const key = s(req.body.key);
  await companyFor(req.pr, companyOfKey(key));
  await need().mb.setBooked(key, req.body.value === true, req.pr.user, s(req.body.reason));
  res.json({ ok: true });
}));
/** Several vendors share one GSTIN: the Configure right chooses which Zoho vendor it is ("Mapping Review Required") */
router.put('/mb/vendor-map', gate('config'), wrap(async (req, res) => {
  const co = await companyFor(req.pr, s(req.body.company));
  const gstin = src.normGstin(req.body.gstin), vendorId = s(req.body.vendor_id);
  if (!gstin) throw httpError(400, 'GSTIN missing');
  if (vendorId) {
    const v = (await need().zd.vendors(co)).list.find(x => x.id === vendorId);
    if (!v || v.gstin !== gstin) throw httpError(400, 'That vendor does not have this GSTIN in Zoho Books');
  }
  await store.transaction(async tx => {
    const cur = SET.merge(await tx.get('settings', null));
    const map = { ...cur.vendor_map };
    if (vendorId) map[`${co.id}|${gstin}`] = vendorId; else delete map[`${co.id}|${gstin}`];
    tx.set('settings', { ...cur, vendor_map: map });
  });
  await audit({ by: { id: String(req.pr.user.id), name: req.pr.user.name }, area: 'settings', key: `${co.id}|${gstin}`, action: 'vendor_map', detail: vendorId ? `GSTIN ${gstin} mapped to Zoho vendor ${vendorId}` : `Mapping of ${gstin} cleared` });
  res.json({ ok: true });
}));

// ══ Files (bill attachments, supporting documents, GST evidence) ══════════════
router.get('/file/:id', gate(), wrap(async (req, res) => {
  const id = s(req.params.id);
  let meta = null;
  const m = await need().mb.fileOwner(id);
  if (m) { await companyFor(req.pr, companyOfKey(m.key)); meta = m.att; }
  if (!meta) {
    const rq = (await need().rq.loadAll()).find(r => (r.docs || []).some(d => d.id === id));
    if (rq) { if (!need().rq.visible(rq, req.pr)) throw httpError(403, 'Not permitted'); meta = rq.docs.find(d => d.id === id); }
  }
  if (!meta) { const g = await need().gstr.fileOwner(id); if (g) meta = g.file; }
  if (!meta) throw httpError(404, 'File not found');
  const buf = await files.read(id);
  if (!buf) throw httpError(404, 'The file is missing from storage');
  res.setHeader('Content-Type', meta.type || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${String(meta.name || 'file').replace(/[^\w.\- ()]/g, '_')}"`);
  res.send(buf);
}));

// ══ GST verification ═════════════════════════════════════════════════════════
router.get('/gst/:gstin', gate(), wrap(async (req, res) => {
  const gstin = src.normGstin(req.params.gstin);
  const ev = await need().gstr.evaluate(gstin, req.pr.settings);
  let hint = null;
  try { hint = G.hintsFrom2b(await src.reconDocs(await myCompanies(req.pr)), gstin); } catch (_) { /* optional */ }
  res.json({ ...ev, hint_2b: hint, provider: GP.describe() });
}));
router.post('/gst/:gstin/registration', gate('gst_verify'), uploads('evidence'), wrap(async (req, res) => {
  const body = typeof req.body.data === 'string' ? JSON.parse(req.body.data) : req.body;
  await need().gstr.saveRegistration(req.params.gstin, body, req.files || [], req.pr.user);
  res.json(await need().gstr.evaluate(req.params.gstin, req.pr.settings));
}));
router.post('/gst/:gstin/returns', gate('gst_verify'), uploads('evidence'), wrap(async (req, res) => {
  const body = typeof req.body.data === 'string' ? JSON.parse(req.body.data) : req.body;
  await need().gstr.saveReturns(req.params.gstin, body, req.files || [], req.pr.user);
  res.json(await need().gstr.evaluate(req.params.gstin, req.pr.settings));
}));
/** The due returns the return-filing form lists (before anything is recorded) */
router.post('/gst/:gstin/schedule', gate(), wrap(async (req, res) => {
  const gstin = src.normGstin(req.params.gstin);
  const ev = await need().gstr.evaluate(gstin, req.pr.settings);
  const reg = ev.records.registration;
  if (!reg || !reg.reg_date || !reg.taxpayer_type) return res.json({ rows: [], note: 'Record the registration check first.' });
  const regMonth = reg.reg_date.slice(0, 7), set = req.pr.settings;
  const start = set.returns_check_from && set.returns_check_from > regMonth ? set.returns_check_from : regMonth;
  const segments = Array.isArray(req.body.segments) ? req.body.segments.filter(x => /^\d{4}-\d{2}$/.test(s(x.from))).map(x => ({ from: x.from, freq: x.freq === 'quarterly' ? 'quarterly' : 'monthly' })) : [];
  res.json({ rows: G.schedule({ type: reg.taxpayer_type, segments, stateCode: gstin.slice(0, 2), start, extensions: set.due_date_extensions }), start, taxpayer_type: reg.taxpayer_type });
}));

// ══ Tab 2 — Payment Request: pickers ══════════════════════════════════════════
router.get('/setup/branches', gate(), wrap(async (req, res) => {
  const co = await companyFor(req.pr, s(req.query.company));
  let list;
  try { list = await need().zd.branches(co); } catch (e) { throw httpError(502, `Zoho Books could not be reached for the branch list (${need().zd.errText(e)})`); }
  let idx = null;
  try { idx = await need().zd.poIndex(co, { budgetMs: IS_VERCEL ? 150000 : 200000 }); } catch (e) { idx = { error: need().zd.errText(e), items: [] }; }
  const count = new Map();
  for (const p of idx.items || []) if (PC.isEligible(p.status)) count.set(p.branch_id, (count.get(p.branch_id) || 0) + 1);
  res.json({ branches: list.map(b => ({ ...b, approved_pos: count.get(b.id) || 0 })).sort((a, b) => (b.approved_pos > 0) - (a.approved_pos > 0) || a.name.localeCompare(b.name)),
    index: { complete: idx.complete !== false && !idx.error, built_at: idx.built_at || null, error: idx.error || null, pages_read: idx.pages_read || null } });
}));

router.get('/setup/projects', gate(), wrap(async (req, res) => {
  const co = await companyFor(req.pr, s(req.query.company));
  const branch = s(req.query.branch);
  const idx = await need().zd.poIndex(co, { budgetMs: IS_VERCEL ? 150000 : 200000 });
  const m = new Map();
  for (const p of idx.items) {
    if (branch && p.branch_id !== branch) continue;
    if (!PC.isEligible(p.status)) continue;
    const e = m.get(p.project_key) || { key: p.project_key, id: p.project_id, name: p.project, approved_pos: 0, vendors: new Set() };
    e.approved_pos++; e.vendors.add(p.vendor_id); m.set(p.project_key, e);
  }
  res.json({ projects: [...m.values()].map(e => ({ key: e.key, id: e.id, name: e.name, approved_pos: e.approved_pos, vendors: e.vendors.size })).sort((a, b) => (a.key === '__none__') - (b.key === '__none__') || a.name.localeCompare(b.name)), index: { complete: idx.complete, built_at: idx.built_at } });
}));

router.get('/setup/vendors', gate(), wrap(async (req, res) => {
  const co = await companyFor(req.pr, s(req.query.company));
  const branch = s(req.query.branch), project = s(req.query.project);
  const [idx, vend] = [await need().zd.poIndex(co, { budgetMs: IS_VERCEL ? 150000 : 200000 }), await need().zd.vendors(co)];
  const withPos = new Map();
  for (const p of idx.items) if ((!branch || p.branch_id === branch) && (!project || p.project_key === project) && PC.isEligible(p.status)) withPos.set(p.vendor_id, (withPos.get(p.vendor_id) || 0) + 1);
  const all = req.query.all === '1';
  const list = vend.list.filter(v => all ? v.status !== 'inactive' || withPos.has(v.id) : withPos.has(v.id))
    .map(v => ({ id: v.id, name: v.name, gstin: v.gstin, category: v.category, status: v.status, approved_pos: withPos.get(v.id) || 0 }))
    .sort((a, b) => b.approved_pos - a.approved_pos || a.name.localeCompare(b.name));
  res.json({ vendors: list, vendors_at: vend.at, source: vend.source });
}));

/** The vendor panel and the PO table for Create / Edit */
router.get('/vendor', gate(), wrap(async (req, res) => {
  const co = await companyFor(req.pr, s(req.query.company));
  const vendorId = s(req.query.vendor);
  const v = (await need().zd.vendors(co)).list.find(x => x.id === vendorId);
  if (!v) throw httpError(404, 'Vendor not found in the Zoho Books vendor master');
  let live;
  try { live = await need().zd.vendorPos(co, vendorId, { branchId: s(req.query.branch), projectKey: s(req.query.project), fresh: req.query.fresh === '1' }); }
  catch (e) { throw httpError(502, `Zoho Books could not be reached for the vendor's purchase orders (${need().zd.errText(e)})`); }
  const all = await need().rq.loadAll();
  const exclude = s(req.query.exclude) || null;
  const pos = live.pos.map(p => { const r = PC.reservations(p.id, all, p.settled, exclude); return { ...p, reserved: r.reserved, reserved_by: r.items, available: p.outstanding - r.reserved }; });
  const settings = req.pr.settings;
  await need().mb.refresh(await src.companies());
  const mbr = v.gstin ? await need().mb.blockingFor(co, v.gstin, settings) : { all: [], blocking: [] };
  const gst = await need().gstr.evaluate(v.gstin, settings);
  const sum = (arr, f) => arr.reduce((a, x) => a + (f(x) || 0), 0);
  res.json({
    vendor: { id: v.id, name: v.name, gstin: v.gstin, category: v.category || 'Category Not Defined', status: v.status },
    gst: { registration: gst.registration, returns: { result: gst.returns.result, code: gst.returns.code, text: gst.returns.text, by_type: gst.returns.by_type } },
    missing_bills: { count: mbr.all.length, amount: sum(mbr.all, b => b.sign * b.total), pending: mbr.blocking.length, pending_amount: sum(mbr.blocking, b => b.sign * b.total) },
    totals: { approved_po: sum(pos, p => p.total), paid: sum(pos, p => p.settled), outstanding: sum(pos, p => p.outstanding) },
    pos, excluded: live.excluded, read_at: live.read_at,
  });
}));

// ══ Tab 2 — Payment Request: requests ═════════════════════════════════════════
/** The request's latest history entry, copied to the module audit log */
const auditReq = (req, r) => { const h = (r.history || []).at(-1) || {}; return audit({ by: { id: String(req.pr.user.id), name: req.pr.user.name || req.pr.user.username }, area: 'request', key: r.id, number: r.number, action: h.action || 'request', detail: [h.text, h.remarks ? `Remarks: ${h.remarks}` : '', (h.changes || []).map(c => c.field).join(', ')].filter(Boolean).join(' · ') }); };

router.get('/requests', gate(), wrap(async (req, res) => {
  const all = await need().rq.loadAll();
  const mine = all.filter(r => need().rq.visible(r, req.pr)).map(r => need().rq.view(r, req.pr.settings, req.pr.users));
  mine.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.json({ requests: mine });
}));
router.get('/requests/:id', gate(), wrap(async (req, res) => {
  const r = await need().rq.getOne(req.params.id);
  if (!need().rq.visible(r, req.pr)) throw httpError(403, 'Not permitted');
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users), can_edit: need().rq.canEdit(r, req.pr) });
}));
router.post('/requests', gate('procurement'), wrap(async (req, res) => {
  const r = await need().rq.save(req.body, req.pr);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
router.put('/requests/:id', gate('procurement'), wrap(async (req, res) => {
  const r = await need().rq.save(req.body, req.pr, req.params.id);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
router.post('/requests/:id/validate', gate('procurement'), wrap(async (req, res) => {
  const out = await need().rq.submit(req.params.id, req.pr, 'validate');
  await auditReq(req, out.request);
  res.json({ ...out, request: need().rq.view(out.request, req.pr.settings, req.pr.users) });
}));
router.post('/requests/:id/submit', gate('procurement'), wrap(async (req, res) => {
  const out = await need().rq.submit(req.params.id, req.pr, 'submit');
  await auditReq(req, out.request);
  res.status(out.submitted ? 200 : 409).json({ ...out, request: need().rq.view(out.request, req.pr.settings, req.pr.users), ...(out.submitted ? {} : { error: 'Payment Request Restricted — not every mandatory validation passed' }) });
}));
router.post('/requests/:id/cancel', gate('procurement'), wrap(async (req, res) => {
  const r = await need().rq.cancel(req.params.id, req.pr, req.body.remarks);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
router.post('/requests/:id/action', gate(), wrap(async (req, res) => {
  const r = await need().rq.act(req.params.id, s(req.body.action), req.body, req.pr);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
router.post('/requests/:id/docs', gate('procurement'), uploads('files'), wrap(async (req, res) => {
  const r = await need().rq.addDocs(req.params.id, req.files || [], req.pr);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
router.post('/requests/:id/docs/remove', gate('procurement'), wrap(async (req, res) => {
  const r = await need().rq.removeDoc(req.params.id, s(req.body.file_id), req.body.reason, req.pr);
  await auditReq(req, r);
  res.json({ request: need().rq.view(r, req.pr.settings, req.pr.users) });
}));
/** Re-read a request's compliance now (for the approval screens); changes nothing */
router.get('/requests/:id/compliance', gate(), wrap(async (req, res) => {
  const r = await need().rq.getOne(req.params.id);
  if (!need().rq.visible(r, req.pr)) throw httpError(403, 'Not permitted');
  const co = (await src.companies()).find(c => c.id === r.company);
  const v = (await need().zd.vendors(co)).list.find(x => x.id === r.vendor.id) || r.vendor;
  res.json(await need().rq.complianceOf(co, v, r.lines, [], req.pr.settings));
}));

// ══ Settings and audit ═══════════════════════════════════════════════════════
router.put('/settings', gate('config'), wrap(async (req, res) => {
  let next;
  await store.transaction(async tx => {
    const cur = SET.merge(await tx.get('settings', null));
    next = SET.validate(req.body || {}, cur);
    if (req.body && req.body.access !== undefined) {
      if (typeof req.body.access !== 'object' || Array.isArray(req.body.access)) throw httpError(400, 'Invalid access list');
      const ids = new Set((await src.companies()).map(c => c.id)), users = new Set(req.pr.users.map(u => String(u.id)));
      const acc = {};
      for (const [uid, a] of Object.entries(req.body.access)) {
        if (!users.has(String(uid))) continue;
        if (a && Array.isArray(a.companies)) acc[uid] = { companies: a.companies.filter(c => ids.has(c)) };
      }
      next.access = acc;
    }
    tx.set('settings', next);
  });
  await audit({ by: { id: String(req.pr.user.id), name: req.pr.user.name }, area: 'settings', action: 'settings.save', detail: Object.keys(req.body || {}).join(', ') });
  res.json({ ok: true, settings: next });
}));
router.get('/audit', gate('config'), wrap(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(s(req.query.month)) ? req.query.month : nowIso().slice(0, 7);
  const doc = await store.read(`audit_${month.replace('-', '_')}`, { entries: [] });
  res.json({ month, entries: doc.entries.slice(-2000).reverse() });
}));

module.exports = router;
