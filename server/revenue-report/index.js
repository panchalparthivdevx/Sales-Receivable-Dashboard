/**
 * Revenue Report (Sales & Receivables page, above "Branch wise Outstanding as on Date") — API routes, mounted at /api/revenue-report.
 * Format: the user's "Revenue Report__.xlsx" (25 Dec 2026): invoices, credit notes and revenue journals of Dev Accelerator Limited,
 * Neddle And Thread Designs LLP and Saasjoy Solutions Private Limited, one row per invoice line, the current financial year.
 *
 * Rights (User Settings → Sales & Receivables):
 *   view   "Revenue Report"                          open unless switched off (the page's usual rule)
 *   edit   "Revenue Report – edit cells …" (rr_edit)  ticked one by one; admins always
 * Edits (the user's decisions, 25 Dec 2026): labels are written to Zoho — Account, No of Seat (A), the credit note's No of Seat (B),
 * Invoice Category, Sector, Model, Tier, State, City, Broker, Line Item Month — where the company has that field in Zoho; everything else
 * (Category, Final Number of Seat, Discount, TDS, and fields a company does not have) is kept in the dashboard. Every edit is logged.
 *
 * Reading Zoho: lib/sync.js (GET only). Writing Zoho: lib/zohoWrite.js. Rows: lib/rows.js.
 * The user's own Excel for the first part of the year (29 Dec 2026: April–September 2026; Zoho from 1 October): lib/upload.js —
 * POST /upload (dry_run = check only), DELETE /upload/:id; edit right. The uploaded rows are shown as they are, not edited here.
 */

'use strict';

const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');

const { loadUsers } = require('../auth');
const { background } = require('../background');
const store = require('./lib/store');
const C = require('./lib/config');
const R = require('./lib/rows');
const SY = require('./lib/sync');
const ZW = require('./lib/zohoWrite');
const UP = require('./lib/upload');
const ZR = require('../gstr2b/lib/zohoRead');

const router = express.Router();
const IS_VERCEL = !!process.env.VERCEL;
// online a request may carry 4.5 MB at most; the page sends only the sheet's values (a few hundred KB for half a year)
const UPLOAD_MAX_MB = IS_VERCEL ? 4 : 25;
const uploadParser = multer({ storage: multer.memoryStorage(), limits: { fileSize: UPLOAD_MAX_MB * 1024 * 1024, files: 1 } }).single('file');

// ── Wiring ────────────────────────────────────────────────────────────────────
let ctx = null;
let usersOf = loadUsers;
router.init = (deps = {}) => {
  if (deps.loadUsers) usersOf = deps.loadUsers;
  // the app's own Zoho login (not the GSTR-2B module's dedicated read-only token)
  const env = new Proxy(process.env, { get: (t, k) => (k === 'GSTR2B_ZOHO_REFRESH_TOKEN' ? '' : t[k]) });
  const zr = deps.zr || ZR.create({ zoho: deps.zoho, env });
  const zw = deps.zw || ZW.create({ zoho: deps.zoho });
  const now = deps.now || (() => new Date());
  const sync = SY.create({ zr, log: deps.log || console, now, settings: deps.settings });
  ctx = { zr, zw, sync, now };
  return ctx;
};
const need = () => ctx || router.init();

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const byName = req => req.rr?.user?.name || req.rr?.user?.username || 'unknown';

// ── Rights ────────────────────────────────────────────────────────────────────
async function rights(req) {
  const users = await usersOf();
  const u = users.find(x => String(x.id) === String(req.user?.id));
  if (!u || u.active === false) return { view: false, edit: false };
  const admin = u.role === 'admin';
  const p = u.permissions?.sales;
  // the page's rule (AuthContext.hasPerm): a module not configured yet is open, a section is open unless switched off
  const salesOn = p === undefined || p === null || p.enabled === true;
  const secs = (p && p.sections) || {};
  const view = admin || (salesOn && (!Object.keys(secs).length || secs.section_revenue_report !== false));
  const edit = admin || (!!p && p.enabled === true && secs.rr_edit === true);
  return { user: u, admin, view, edit };
}
function gate(right) {
  return wrap(async (req, res, next) => {
    const r = await rights(req);
    req.rr = r;
    if (!r.view) return bad(res, 403, 'You do not have access to the Revenue Report');
    if (right === 'edit' && !r.edit) return bad(res, 403, 'Editing the Revenue Report needs "Revenue Report – edit cells" in User Settings.');
    next();
  });
}

// ── Rows (kept in memory until the data or the edits change) ─────────────────
let version = 0;
const memo = new Map();
const uploadedPeriod = () => C.uploadedPeriodOf(need().sync.fyNow());
async function companyRows(company) {
  const st = (await store.read(`status_${company}`, null)) || {};
  const ov = (await store.read(`ov_${company}`, null)) || { v: 0, rows: {} };
  const period = uploadedPeriod();
  const stamp = `${st.last_step_at || ''}|${st.progress_at || ''}|${ov.v || 0}|${await UP.stamp(company)}|${period ? period.to : ''}|${version}`;
  const m = memo.get(company);
  if (m && m.stamp === stamp) return m;
  const data = await need().sync.loadCompany(company);
  const upRows = await UP.loadRows(company, period);
  // Zoho's rows (from the day after the uploaded period) and the Excel's; a Zoho credit note the Excel already counts is left out
  const { rows, cn_in_file } = UP.combine(R.buildCompanyRows(company, data, ov.rows || {}), upRows);
  const out = { stamp, data, rows, obs: R.observed(data), uploaded: upRows.length, cn_in_file };
  memo.set(company, out);
  return out;
}
const companiesOf = id => (!id || id === 'all' ? C.COMPANIES : C.COMPANIES.filter(c => c.id === id));
async function allRows(companyParam) {
  const out = [];
  for (const co of companiesOf(companyParam)) out.push(...(await companyRows(co.id)).rows);
  return out;
}
const periodOf = q => {
  const fy = need().sync.fyNow();
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  return { from: ok(q.from) ? q.from : fy.from, to: ok(q.to) ? q.to : fy.to };
};
const clientRow = r => { const o = { ...r }; delete o._cn_links; return o; };

// ── Routes ────────────────────────────────────────────────────────────────────
router.get('/meta', gate(), wrap(async (req, res) => {
  const fy = need().sync.fyNow();
  const period = uploadedPeriod();
  const companies = [];
  for (const co of C.COMPANIES) {
    const st = (await store.read(`status_${co.id}`, null)) || {};
    const { data, obs, uploaded, cn_in_file } = await companyRows(co.id);
    const meta = data.meta || {};
    const cf = {};
    for (const col of R.CF_COLS) { const f = (meta.cf_cols || {})[col]; cf[col] = f ? { type: f.type, options: f.options || [] } : null; }
    const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
    const months = obs.month_tag ? Object.keys(obs.month_tag.options).sort((a, b) => MONTHS.indexOf(a) - MONTHS.indexOf(b) || a.localeCompare(b)) : null;
    companies.push({
      id: co.id, name: co.name, excluded_accounts: Object.values(C.EXCLUDED_ACCOUNTS[co.id] || {}),
      status: { running: !!(st.running_until && Date.parse(st.running_until) > Date.now()), invoices: st.invoices || 0, invoices_read: st.invoices_read || 0,
        creditnotes: st.creditnotes || 0, remaining: st.remaining || 0, last_step_at: st.last_step_at || null, last_complete_at: st.last_complete_at || null,
        journals: st.journals || null, errors: st.errors || [], meta_at: meta.at || null },
      options: { cf, accounts: (meta.accounts || []).filter(a => a.active).map(a => ({ id: a.id, name: a.name })), months, seat: !!obs.seat_cf.inv },
      uploaded: { rows: uploaded, cn_in_file },
    });
  }
  res.json({ fy, zoho_from: C.zohoWindowOf(fy).from, upload: period ? await UP.overview(period) : null, upload_max_mb: UPLOAD_MAX_MB,
    companies, columns: C.COLUMNS, can_edit: !!req.rr.edit, admin: !!req.rr.admin });
}));

router.get('/rows', gate(), wrap(async (req, res) => {
  const p = { ...req.query, ...periodOf(req.query) };
  const r = R.query(await allRows(req.query.company), p);
  res.json({ ...r, all: undefined, rows: r.rows.map(clientRow), from: p.from, to: p.to });
}));

router.get('/export', gate(), wrap(async (req, res) => {
  const p = { ...req.query, ...periodOf(req.query) };
  const r = R.query(await allRows(req.query.company), { ...p, page: 1, size: 500 });
  const head = C.COLUMNS.map(c => c.label);
  const aoa = [head];
  for (const row of r.all) {
    aoa.push(C.COLUMNS.map(c => {
      const v = row[c.key];
      if (v === null || v === undefined) return '';
      if (c.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
      return v;
    }));
  }
  const tot = C.COLUMNS.map((c, i) => (i === 0 ? 'TOTAL' : (c.key in r.totals ? r.totals[c.key] : '')));
  aoa.push(tot);
  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd-mmm-yyyy' });
  ws['!cols'] = C.COLUMNS.map(c => ({ wch: Math.min(40, Math.max(12, c.label.length > 40 ? 28 : c.label.length + 2)) }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 2, c: head.length - 1 } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Revenue Report');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Revenue Report ${p.from} to ${p.to}.xlsx"`);
  res.send(buf);
}));

async function audit(entry) {
  const key = `audit_${C.todayIST(need().now()).slice(0, 7)}`;
  await store.update(key, [], list => { list.push({ at: new Date().toISOString(), ...entry }); return list.slice(-5000); });
}

const NUM_COLS = new Set(C.COLUMNS.filter(c => c.type === 'num' || c.type === 'amt').map(c => c.key));
function cleanValue(col, value) {
  if (value === null || value === undefined || value === '') return NUM_COLS.has(col) ? null : '';
  if (NUM_COLS.has(col)) {
    const n = Number(String(value).replace(/,/g, ''));
    if (!Number.isFinite(n)) throw Object.assign(new Error('Enter a number'), { status: 400 });
    return n;
  }
  return String(value).trim().slice(0, 300);
}

/** Write one edit to Zoho. Returns { method, problems, ok, message } or throws (status 400 / 422). */
async function writeZoho(co, row, col, value, data, obs) {
  const { zw, sync } = need();
  const meta = data.meta || {};
  // the change is in Zoho already: a failed read-back only waits for the next sync
  const reread = (c, kind, id) => sync.refreshDoc(c, kind, id).catch(e => console.error('[revenue-report] read back', kind, id, e.message));
  const fail = (m, status = 400) => { throw Object.assign(new Error(m), { status }); };
  let result;
  if (R.CF_COLS.includes(col)) {
    const field = (meta.cf_cols || {})[col];
    if (!field) fail(`${co.name} has no such field in Zoho`);
    const f = (meta.fields_invoice || []).find(x => x.id === field.id) || {};
    if (value === '' && f.mandatory) fail(`"${C.COLUMN[col].label}" is a required field in Zoho — choose a value`);
    if (field.type === 'dropdown' && value !== '' && !(field.options || []).includes(value)) fail(`Choose one of Zoho's values for "${C.COLUMN[col].label}"`);
    result = await zw.setInvoiceCustomField(co.org_id, row.doc_id, field, value);
    await reread(co.id, 'inv', row.doc_id);
  } else if (col === 'account') {
    const acc = (meta.accounts || []).find(a => a.id === String(value) && a.active);
    if (!acc) fail('Choose one of the revenue accounts');
    result = await zw.setInvoiceLine(co.org_id, row.doc_id, row.line_id, { account_id: acc.id });
    await reread(co.id, 'inv', row.doc_id);
  } else if (col === 'seats_a') {
    if (value === null || value < 0) fail('Enter the number of seats (0 or more)');
    const inv = data.invoices[row.doc_id];
    const line = inv && inv.lines.find(l => l.id === row.line_id);
    const cfId = (line && line.seat_cf) || obs.seat_cf.inv;
    if (!cfId) fail('Zoho has no "No of Seat" field on this line');
    result = await zw.setInvoiceLine(co.org_id, row.doc_id, row.line_id, { seat: { cf_id: cfId, value } });
    await reread(co.id, 'inv', row.doc_id);
  } else if (col === 'line_month') {
    const tag = obs.month_tag;
    const opt = tag && tag.options[value];
    if (!opt) fail('Choose one of the Line Item Month values used in Zoho');
    result = await zw.setInvoiceLine(co.org_id, row.doc_id, row.line_id, { tag: { tag_id: tag.tag_id, option_id: opt } });
    await reread(co.id, 'inv', row.doc_id);
  } else if (col === 'cn_seats_b') {
    const links = row._cn_links || [];
    if (links.length !== 1) fail(`This line has ${links.length} credit note lines — change the seats on the credit note in Zoho`);
    if (value === null || value < 0) fail('Enter the number of seats (0 or more)');
    const cn = data.creditnotes[links[0].cn_id];
    const line = cn && cn.lines.find(l => l.id === links[0].line_id);
    const cfId = (line && line.seat_cf) || obs.seat_cf.cn;
    if (!cfId) fail('Zoho has no "No of Seat" field on the credit note line');
    result = await zw.setCreditNoteLine(co.org_id, links[0].cn_id, links[0].line_id, { seat: { cf_id: cfId, value } });
    await reread(co.id, 'cn', links[0].cn_id);
  } else fail('This column is not written to Zoho');
  return result;
}

router.post('/edit', gate('edit'), wrap(async (req, res) => {
  const { company, key, col, clear } = req.body || {};
  const co = C.companyById(String(company || ''));
  if (!co) return bad(res, 400, 'Choose a company');
  if (!R.EDIT_COLS.includes(col)) return bad(res, 400, 'This column cannot be edited');
  const { rows, data, obs } = await companyRows(co.id);
  const row = rows.find(r => r.key === key);
  if (!row) return bad(res, 404, 'That row is no longer in the report — refresh and try again');
  if (row.kind === 'up') return bad(res, 400, 'This row comes from your uploaded Excel — correct the file and upload it again.');
  if (row._ro) return bad(res, 400, 'This row has no lines (void, or its details are still being read from Zoho)');
  const value = clear ? null : cleanValue(col, req.body.value);
  const from = row[col];
  const toZoho = !clear && row._zoho.includes(col);
  const docKey = row.key.split(':').slice(0, 2).join(':');
  const ovKey = R.CF_COLS.includes(col) && row.kind !== 'jr' ? docKey : row.key;
  let result = null;
  if (toZoho) {
    try { result = await writeZoho(co, row, col, value, data, obs); }
    catch (e) {
      if (e.name === 'WriteError' || e.response) {
        // without the "Zoho: " prefix: the log already says "Zoho refused:"
        const msg = (e.name === 'WriteError' ? e.message : need().zw.errText(e)).replace(/^Zoho: /, '');
        await audit({ by: byName(req), company: co.id, key, number: row.number, col, from, to: value, saved_to: 'zoho', refused: msg });
        return bad(res, 422, `Zoho refused the change: ${msg}`);
      }
      throw e;
    }
    // a dashboard value on this column would hide Zoho's: drop it
    await store.update(`ov_${co.id}`, { v: 0, rows: {} }, d => {
      d.rows = d.rows || {};
      for (const k of [row.key, docKey]) if (d.rows[k]) { delete d.rows[k][col]; if (!Object.keys(d.rows[k]).length) delete d.rows[k]; }
      d.v = (Number(d.v) || 0) + 1;
    });
  } else {
    await store.update(`ov_${co.id}`, { v: 0, rows: {} }, d => {
      d.rows = d.rows || {};
      if (clear) { if (d.rows[ovKey]) { delete d.rows[ovKey][col]; if (!Object.keys(d.rows[ovKey]).length) delete d.rows[ovKey]; } }
      else { d.rows[ovKey] = d.rows[ovKey] || {}; d.rows[ovKey][col] = { value, by: byName(req), at: new Date().toISOString() }; }
      d.v = (Number(d.v) || 0) + 1;
    });
  }
  version++;
  const warning = result && result.problems && result.problems.length
    ? `Zoho saved it, but the invoice's amounts moved: ${result.problems.join('; ')}. Please check ${row.number} in Zoho.`
    : (result && !result.ok ? (result.message || 'Zoho accepted the change, but reading the document back shows a different value — please check it in Zoho.') : '');
  await audit({ by: byName(req), company: co.id, key, number: row.number, col, from, to: value, saved_to: toZoho ? 'zoho' : (clear ? 'cleared' : 'dashboard'),
    method: result ? result.method : '', warning });
  const fresh = (await companyRows(co.id)).rows.find(r => r.key === key);
  res.json({ ok: true, saved_to: toZoho ? 'zoho' : (clear ? 'cleared' : 'dashboard'), warning, row: fresh ? clientRow(fresh) : null });
}));

router.get('/audit', gate('edit'), wrap(async (req, res) => {
  const keys = (await store.list('audit_')).sort().reverse().slice(0, 3);
  let list = [];
  for (const k of keys) list = list.concat(await store.read(k, []));
  if (req.query.company) list = list.filter(x => x.company === req.query.company);
  list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  res.json({ entries: list.slice(0, 500) });
}));

// ── The user's Excel for the first part of the year (lib/upload.js) ─────────────
const MON = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monLabel = m => `${MON[Number(m.slice(5, 7))]}-${m.slice(2, 4)}`;
router.post('/upload', gate('edit'), (req, res, next) => uploadParser(req, res, e => {
  if (!e) return next();
  if (e.code === 'LIMIT_FILE_SIZE') return bad(res, 413, `The file is larger than ${UPLOAD_MAX_MB} MB.`);
  return bad(res, 400, e.message);
}), wrap(async (req, res) => {
  const fy = need().sync.fyNow();
  const period = uploadedPeriod();
  if (!period) return bad(res, 400, `${fy.label} comes wholly from Zoho Books — there is no part of the year to upload.`);
  if (!req.file || !req.file.buffer || !req.file.buffer.length) return bad(res, 400, 'Choose the Excel file');
  if (!/\.(xlsx|xlsm|xlsb|xls)$/i.test(req.file.originalname || '')) return bad(res, 400, 'Upload an Excel file (.xlsx)');
  const parsed = UP.parseWorkbook(req.file.buffer, period);
  const summary = UP.summarise(parsed.rows);
  const before = await UP.overview(period);
  const replaces = [];
  for (const [co, s] of Object.entries(summary)) {
    for (const m of Object.keys(s.months).sort()) {
      const held = before.companies[co].months[m];
      if (held) replaces.push({ co, month: m, file: (before.files.find(f => f.id === held.file_id) || {}).name || '', rows: held.rows || 0 });
    }
  }
  const name = String(req.file.originalname || 'upload.xlsx').slice(0, 200);
  const preview = { file: { name, size: req.file.size }, period, sheet: parsed.sheet || '', header_row: parsed.header_row || null, rows: parsed.rows.length, summary,
    skipped: parsed.skipped || {}, errors: parsed.errors, error_count: parsed.error_count, warnings: parsed.warnings, replaces, missing: parsed.missing || [] };
  const dry = String((req.body && req.body.dry_run) || '') === '1';
  if (dry) return res.json({ ...preview, saved: false });
  if (parsed.error_count) return res.status(400).json({ ...preview, saved: false, error: `Nothing was saved: ${parsed.errors[0]}${parsed.error_count > 1 ? ` (and ${parsed.error_count - 1} more)` : ''}` });
  const r = await UP.save(parsed, { name, size: req.file.size, by: byName(req) });
  version++;
  const cos = Object.keys(summary);
  const months = [...new Set(Object.values(summary).flatMap(s => Object.keys(s.months)))].sort();
  await audit({ by: byName(req), company: cos.length === 1 ? cos[0] : 'all', key: `upload:${r.file_id}`, number: name, col: 'upload', from: null,
    to: `${parsed.rows.length} rows, ${monLabel(months[0])} to ${monLabel(months[months.length - 1])}`, saved_to: 'upload' });
  res.json({ ...preview, saved: true, file_id: r.file_id });
}));

router.delete('/upload/:id', gate('edit'), wrap(async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^f[a-z0-9]{4,40}$/.test(id)) return bad(res, 400, 'Unknown upload');
  const period = uploadedPeriod();
  const f = period ? (await UP.overview(period)).files.find(x => x.id === id) : null;
  const r = await UP.remove(id);
  if (!r.found) return bad(res, 404, 'That upload is no longer there — refresh the page');
  version++;
  await audit({ by: byName(req), company: f && Object.keys(f.companies).length === 1 ? Object.keys(f.companies)[0] : 'all', key: `upload:${id}`, number: (f && f.name) || id,
    col: 'upload', from: `${r.removed} rows`, to: null, saved_to: 'upload_removed' });
  res.json({ ok: true, removed: r.removed });
}));

// Read Zoho now (edit right): one step per company in the background
router.post('/refresh', gate('edit'), wrap(async (req, res) => {
  const list = companiesOf(req.body && req.body.company);
  const maxMs = IS_VERCEL ? 240000 : 9 * 60000;
  const force = !!(req.body && req.body.full);
  background((async () => {
    const until = Date.now() + maxMs;
    for (const co of list) {
      if (Date.now() > until - 20000) break;
      try { await need().sync.step(co.id, { until, by: `${byName(req)} (Refresh)`, force }); }
      catch (e) { console.error('[revenue-report] refresh', co.id, e.message); }
    }
    version++;
  })());
  res.json({ ok: true, message: `Reading Zoho for ${list.map(c => c.name).join(', ')} — the report updates as invoices come in.` });
}));

// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  const status = err.status && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error('[revenue-report]', err.stack || err.message);
  bad(res, status, err.message || 'Something went wrong');
});

// ── Scheduler: online by Vercel Cron (/api/cron/revenue-report), on the office PC every 10 minutes ─────────────
let ticking = false;
router.cronTick = async ({ maxMs = 230000, source = 'a scheduler call' } = {}) => {
  if (ticking) return { busy: true };
  ticking = true;
  const out = {};
  try {
    const until = Date.now() + maxMs;
    // the company that waited longest first: Dev Accelerator's long first reading must not hold the other two up for hours
    const last = {};
    for (const co of C.COMPANIES) last[co.id] = ((await store.read(`status_${co.id}`, null)) || {}).last_step_at || '';
    const order = [...C.COMPANIES].sort((a, b) => (last[a.id] < last[b.id] ? -1 : last[a.id] > last[b.id] ? 1 : 0));
    for (const co of order) {
      if (Date.now() > until - 20000) break;
      try { const st = await need().sync.step(co.id, { until, by: source }); out[co.id] = { fetched: st.fetched_last, remaining: st.remaining, busy: !!st.busy, errors: st.errors }; }
      catch (e) { out[co.id] = { error: e.message }; }
    }
    version++;
  } finally { ticking = false; }
  return out;
};
router.cron = async (req, res) => {
  try { res.json(await router.cronTick({ source: 'Vercel Cron' })); } catch (e) { res.status(500).json({ error: e.message }); }
};
let timer = null;
router.startScheduler = () => {
  if (timer || IS_VERCEL) return;
  const tick = () => router.cronTick({ maxMs: 9.5 * 60000, source: 'office PC scheduler' }).catch(e => console.error('[revenue-report] scheduler', e.message));
  tick();
  timer = setInterval(tick, 10 * 60000);
  if (timer.unref) timer.unref();
};

module.exports = router;
