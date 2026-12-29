'use strict';

// Writing label edits to Zoho (what is sent, the fall-backs, the read-back checks) and the API: rights, rows, export in the
// user's format, edits to Zoho / to the dashboard, refusals, the edit log.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const ZW = require('../lib/zohoWrite');
const C = require('../lib/config');

// These tests read the whole year from Zoho, as every year but FY 2026-27 does; upload.test.js covers FY 2026-27's uploaded Excel part
for (const k of Object.keys(C.UPLOADED_PERIODS)) delete C.UPLOADED_PERIODS[k];

const TODAY = () => new Date('2026-12-25T06:30:00Z');

/** Zoho stand-in for writes over the same world as the reader: GET / PUT, every call recorded */
function fakeHttp(w, opts = {}) {
  const calls = [];
  const fail = (status, code, message) => Object.assign(new Error(message), { response: { status, data: { code, message } } });
  async function request({ method, url, params, data }) {
    const p = url.replace(/^.*\/books\/v3/, '');
    const body = data === undefined ? undefined : JSON.parse(data);
    calls.push({ method, path: p, params, body });
    const o = w.orgs[params.organization_id];
    let m;
    if (method === 'get' && (m = p.match(/^\/invoices\/(\w+)$/))) return { data: { invoice: JSON.parse(JSON.stringify(o.invoices[m[1]])) } };
    if (method === 'get' && (m = p.match(/^\/creditnotes\/(\w+)$/))) return { data: { creditnote: JSON.parse(JSON.stringify(o.creditnotes[m[1]])) } };
    // as Zoho answered live (26 Dec 2026): /invoices/… is "method not allowed"; /invoice/… reads an object, a bare array is "not well formed"
    if (method === 'put' && (m = p.match(/^\/(invoices|invoice)\/(\w+)\/customfields$/))) {
      if (m[1] === 'invoices') throw fail(405, 37, 'The HTTP method PUT is not allowed for the requested resource');
      if (opts.cf === 'unread' || Array.isArray(body)) throw fail(400, 1038, 'JSON is not well formed');
      if (opts.refuse) throw fail(400, 4000, opts.refuse);
      if (opts.cf === 'ignored') return { data: { code: 0 } };
      const inv = o.invoices[m[2]];
      for (const c of body.custom_fields) { const f = inv.custom_fields.find(x => x.customfield_id === c.customfield_id); if (f) f.value = c.value; else inv.custom_fields.push({ customfield_id: c.customfield_id, value: c.value }); }
      return { data: { code: 0 } };
    }
    if (method === 'put' && (m = p.match(/^\/(invoices|creditnotes)\/(\w+)$/))) {
      if (opts.refuse) throw fail(400, 4000, opts.refuse);
      const doc = m[1] === 'invoices' ? o.invoices[m[2]] : o.creditnotes[m[2]];
      for (const bl of body.line_items) {
        const l = doc.line_items.find(x => x.line_item_id === bl.line_item_id);
        l.account_id = bl.account_id;
        l.item_custom_fields = bl.item_custom_fields.map(c => ({ ...(l.item_custom_fields.find(x => x.customfield_id === c.customfield_id) || { api_name: 'cf_no_of_seat', label: 'No of Seat' }), ...c }));
        l.tags = bl.tags.map(t => ({ ...t, tag_name: 'Line Item Month', tag_option_name: String(t.tag_option_id).replace('opt_', '') }));
      }
      for (const c of body.custom_fields || []) { const f = doc.custom_fields.find(x => x.customfield_id === c.customfield_id); if (f) f.value = c.value; }
      if (opts.moneyBug) doc.total += 1;
      doc.last_modified_time = '2026-12-25T12:00:00+0530';
      return { data: { code: 0 } };
    }
    throw new Error(`unexpected ${method} ${p}`);
  }
  return { request, calls };
}
const zohoStub = { getAccessToken: async () => 'tok' };
const ENV = { ZOHO_API_DOMAIN: 'https://zoho.test' };

test('custom field: Zoho\'s custom-field update; the whole invoice when Zoho does not read it or does not change the field; read back and checked', async () => {
  for (const [cf, expect] of [[null, '/invoice/{id}/customfields'], ['unread', 'PUT /invoices/{id}'], ['ignored', 'PUT /invoices/{id}']]) {
    const w = H.world();
    const http = fakeHttp(w, { cf });
    const zw = ZW.create({ http, env: ENV, zoho: zohoStub });
    const r = await zw.setInvoiceCustomField(H.DEVX, 'I1', { id: 'f_sec', api: 'cf_sector' }, 'Information Technology (IT)');
    assert.equal(r.ok, true); assert.equal(r.method, expect); assert.deepEqual(r.problems, []);
    assert.equal(w.orgs[H.DEVX].invoices.I1.custom_fields.find(c => c.api_name === 'cf_sector').value, 'Information Technology (IT)');
    assert.ok(!http.calls.some(c => c.path === '/invoices/I1/customfields'), 'the address Zoho refuses is not asked');
    if (expect === 'PUT /invoices/{id}') {
      const put = http.calls.find(c => c.method === 'put' && c.path === '/invoices/I1');
      assert.deepEqual(put.body.line_items.map(l => l.line_item_id), ['L1', 'L2'], 'every line sent back with its id');
    }
  }
});

test('line edit: every line copied, only the one field changed; tags and seat fields as Zoho takes them', async () => {
  const w = H.world();
  Object.assign(w.orgs[H.DEVX].invoices.I1, { gst_treatment: 'business_gst', tax_treatment: 'business_gst', gst_no: '24AACCM1001E1ZF', place_of_supply: 'GJ' });   // as Zoho reads it back
  const http = fakeHttp(w);
  const zw = ZW.create({ http, env: ENV, zoho: zohoStub });
  let r = await zw.setInvoiceLine(H.DEVX, 'I1', 'L2', { account_id: 'a_mgd' });
  assert.equal(r.ok, true); assert.deepEqual(r.problems, []);
  const put = http.calls.find(c => c.method === 'put');
  const [b1, b2] = put.body.line_items;
  assert.equal(b1.account_id, 'a_mgd'); assert.equal(b2.account_id, 'a_mgd');
  assert.equal(b1.rate, 100000); assert.equal(b1.quantity, 1); assert.equal(b1.tax_id, 'tax_gst18'); assert.equal(b1.item_id, 'it_ms');
  assert.deepEqual(b1.item_custom_fields, [{ customfield_id: H.SEAT_INV, value: '100' }]);
  assert.deepEqual(b1.tags, [{ tag_id: 'tag_month', tag_option_id: 'opt_November' }]);
  assert.equal(put.body.customer_id, w.orgs[H.DEVX].invoices.I1.customer_id);
  assert.ok(put.body.custom_fields.length >= 6, 'custom fields sent back as they are');
  assert.deepEqual([put.body.gst_treatment, put.body.gst_no, put.body.place_of_supply], ['business_gst', '24AACCM1001E1ZF', 'GJ']);
  assert.equal(put.body.tax_treatment, undefined, 'Zoho refuses tax_treatment on an Indian organisation\'s update (live, 26 Dec 2026)');
  r = await zw.setInvoiceLine(H.DEVX, 'I1', 'L1', { seat: { cf_id: H.SEAT_INV, value: 95 } });
  assert.equal(r.ok, true);
  r = await zw.setInvoiceLine(H.DEVX, 'I1', 'L1', { tag: { tag_id: 'tag_month', option_id: 'opt_October' } });
  assert.equal(r.ok, true);
  const l1 = w.orgs[H.DEVX].invoices.I1.line_items[0];
  assert.equal(l1.item_custom_fields[0].value, 95); assert.equal(l1.tags[0].tag_option_id, 'opt_October');
});

test('credit note line: own number and date sent, link to the invoice line kept', async () => {
  const w = H.world();
  const http = fakeHttp(w);
  const zw = ZW.create({ http, env: ENV, zoho: zohoStub });
  const r = await zw.setCreditNoteLine(H.DEVX, 'CN1', 'CL1', { seat: { cf_id: H.SEAT_CN, value: 18 } });
  assert.equal(r.ok, true);
  const put = http.calls.find(c => c.method === 'put');
  assert.equal(put.path, '/creditnotes/CN1'); assert.equal(put.params.ignore_auto_number_generation, true);
  assert.equal(put.body.creditnote_number, 'CN/26-27/GJ/0001'); assert.equal(put.body.date, '2026-12-01');
  assert.equal(put.body.line_items[0].invoice_item_id, 'L1');
});

test('a change in money after a write is reported; a refusal throws Zoho\'s message', async () => {
  const w = H.world();
  let zw = ZW.create({ http: fakeHttp(w, { moneyBug: true }), env: ENV, zoho: zohoStub });
  const r = await zw.setInvoiceLine(H.DEVX, 'I1', 'L2', { account_id: 'a_mgd' });
  assert.equal(r.problems.length, 1); assert.match(r.problems[0], /total/);
  zw = ZW.create({ http: fakeHttp(w, { refuse: 'Invoices pushed to the IRP cannot be edited.' }), env: ENV, zoho: zohoStub });
  await assert.rejects(() => zw.setInvoiceLine(H.DEVX, 'I1', 'L2', { account_id: 'a_cw' }), e => e.name === 'WriteError' && /IRP/.test(e.message));
  await assert.rejects(() => zw.setInvoiceCustomField(H.DEVX, 'I1', { id: 'f_sec' }, 'x'), e => e.name === 'WriteError');
  await assert.rejects(() => zw.setInvoiceLine(H.DEVX, 'I1', 'NOPE', { account_id: 'a_cw' }), /no longer on the document/);
});

// ── API ───────────────────────────────────────────────────────────────────────
async function app(opts = {}) {
  H.tempStore();
  const w = H.world();
  if (opts.mutate) opts.mutate(w);
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'view', name: 'Viewer V', role: 'user', active: true, permissions: { sales: { enabled: true, sections: { section_revenue_report: true } } } },
    { id: '3', username: 'edit', name: 'Editor E', role: 'user', active: true, permissions: { sales: { enabled: true, sections: { section_revenue_report: true, rr_edit: true } } } },
    { id: '4', username: 'off', name: 'Off O', role: 'user', active: true, permissions: { sales: { enabled: true, sections: { section_revenue_report: false, rr_edit: true } } } },
    { id: '5', username: 'old', name: 'Old Saved User', role: 'user', active: true, permissions: {} },
  ];
  const zr = H.fakeZr(w);
  const http = fakeHttp(w, opts.http || {});
  const zw = ZW.create({ http, env: ENV, zoho: zohoStub });
  const ctx = router.init({ zr, zw, loadUsers: async () => USERS, now: TODAY, log: { error() {} }, settings: { pace_ms: 0, ledger_pace_ms: 0 } });
  for (const co of C.COMPANIES) await ctx.sync.step(co.id, { until: Date.now() + 60000 });
  const a = express(); a.use(express.json());
  a.use('/api/revenue-report', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/revenue-report`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  return { w, call, http, zr, ctx, close: () => server.close() };
}

test('rights: open unless switched off; editing only when ticked (admins always)', async () => {
  const A = await app();
  try {
    assert.equal((await A.call('2', 'GET', '/meta')).body.can_edit, false);
    assert.equal((await A.call('3', 'GET', '/meta')).body.can_edit, true);
    assert.equal((await A.call('1', 'GET', '/meta')).body.can_edit, true);
    assert.equal((await A.call('5', 'GET', '/meta')).status, 200, 'a user saved before the report existed sees it (the page\'s rule)');
    assert.equal((await A.call('5', 'GET', '/meta')).body.can_edit, false);
    assert.equal((await A.call('4', 'GET', '/rows')).status, 403);
    assert.equal((await A.call('9', 'GET', '/rows')).status, 403, 'unknown user');
    const e = await A.call('2', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'category', value: 'X' });
    assert.equal(e.status, 403);
  } finally { A.close(); }
});

test('meta and rows: three companies, options for the editors, paging and totals', async () => {
  const A = await app();
  try {
    const m = (await A.call('2', 'GET', '/meta')).body;
    assert.deepEqual(m.companies.map(c => c.id), ['devx', 'neddle', 'saasjoy']);
    assert.equal(m.fy.label, 'FY 2026-27');
    const dx = m.companies[0].options;
    assert.deepEqual(dx.cf.invoice_category.options, ['Co-working Space', 'Managed Space ', 'Event Room ']);
    assert.equal(dx.cf.state, null);
    assert.deepEqual(dx.months, ['April', 'November', 'December'], 'Line Item Month values seen in Zoho, in year order');
    assert.ok(dx.accounts.some(a => a.id === 'a_mgd'));
    assert.equal(m.companies[1].options.cf.sector, null);
    const r = (await A.call('2', 'GET', '/rows?company=all&size=10')).body;
    assert.equal(r.total, 11); assert.equal(r.rows.length, 10); assert.equal(r.pages, 2);
    assert.equal(r.from, '2026-04-01'); assert.equal(r.to, '2027-03-31');
    assert.ok(!('_cn_links' in r.rows[0]));
    const d = (await A.call('2', 'GET', '/rows?company=devx&status=draft')).body;
    assert.equal(d.total, 1);
  } finally { A.close(); }
});

test('export: the user\'s format — same columns in the same order, one row per line, a total row', async () => {
  const A = await app();
  try {
    const r = await A.call('2', 'GET', '/export?company=all');
    assert.equal(r.status, 200);
    const wb = XLSX.read(r.body, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    const fmt = path.join(__dirname, '..', '..', '..', 'Revenue Report__.xlsx');
    let head;
    try { const f = XLSX.readFile(fmt); head = XLSX.utils.sheet_to_json(f.Sheets[f.SheetNames[0]], { header: 1 })[0]; } catch (_) { head = null; }
    if (head) assert.deepEqual(rows[0].map(s => String(s).trim()), head.map(s => String(s).trim()), 'headers = the format file');
    assert.equal(rows[0].length, 32);
    assert.equal(rows.length, 1 + 11 + 1);
    assert.equal(rows[rows.length - 1][0], 'TOTAL');
  } finally { A.close(); }
});

test('edits: labels go to Zoho, the rest to the dashboard; Neddle has no such Zoho field; every edit logged', async () => {
  const A = await app();
  try {
    // invoice custom field → Zoho
    let r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L2', col: 'sector', value: 'Information Technology (IT)' });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.saved_to, 'zoho'); assert.equal(r.body.warning, '');
    assert.equal(r.body.row.sector, 'Information Technology (IT)');
    assert.equal(A.w.orgs[H.DEVX].invoices.I1.custom_fields.find(c => c.api_name === 'cf_sector').value, 'Information Technology (IT)');
    let rows = (await A.call('3', 'GET', '/rows?company=devx&q=mizuho')).body.rows;
    assert.ok(rows.every(x => x.sector === 'Information Technology (IT)'), 'both lines of the invoice');
    // a value Zoho's dropdown does not have
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'sector', value: 'Space Travel' });
    assert.equal(r.status, 400); assert.match(r.body.error, /Zoho's values/);
    // a required field cannot be emptied
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'invoice_category', value: '' });
    assert.equal(r.status, 400); assert.match(r.body.error, /required/);
    // account, seats, month → Zoho
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L2', col: 'account', value: 'a_mgd' });
    assert.equal(r.body.saved_to, 'zoho'); assert.equal(r.body.row.account_id, 'a_mgd');
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'seats_a', value: '95' });
    assert.equal(r.body.saved_to, 'zoho'); assert.equal(r.body.row.seats_a, 95); assert.equal(r.body.row.final_seats, 75);
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'line_month', value: 'December' });
    assert.equal(r.body.saved_to, 'zoho'); assert.equal(r.body.row.line_month, 'December');
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'line_month', value: 'Smarch' });
    assert.equal(r.status, 400);
    // credit note seats (one linked line) → Zoho
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'cn_seats_b', value: 18 });
    assert.equal(r.body.saved_to, 'zoho'); assert.equal(r.body.row.cn_seats_b, 18); assert.equal(r.body.row.final_seats, 77);
    // dashboard-only columns
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'discount', value: '1,234.50' });
    assert.equal(r.body.saved_to, 'dashboard'); assert.equal(r.body.row.discount, 1234.5); assert.deepEqual(r.body.row._ov, ['discount']);
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'state', value: 'Maharashtra' });
    assert.equal(r.body.saved_to, 'dashboard', 'no State Wise Revenue field in Zoho');
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'category', value: 'Enterprise' });
    assert.equal(r.body.saved_to, 'dashboard');
    r = await A.call('3', 'POST', '/edit', { company: 'neddle', key: 'inv:N1:NL1', col: 'invoice_category', value: 'Furniture' });
    assert.equal(r.body.saved_to, 'dashboard', 'Neddle has no Invoice Category field');
    // clearing a dashboard value brings back the figure from Zoho
    r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'discount', clear: true });
    assert.equal(r.body.saved_to, 'cleared'); assert.equal(r.body.row.discount, 0);
    // rows without lines and unknown columns
    assert.equal((await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I4', col: 'category', value: 'x' })).status, 400);
    assert.equal((await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'total', value: 1 })).status, 400);
    assert.equal((await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'seats_a', value: 'abc' })).status, 400);
    // the log
    const log = (await A.call('3', 'GET', '/audit?company=devx')).body.entries;
    assert.ok(log.length >= 9);
    assert.ok(log.some(e => e.col === 'sector' && e.saved_to === 'zoho' && e.by === 'Editor E' && e.number === 'IN/26-27/GJ/0001'));
    assert.equal((await A.call('2', 'GET', '/audit')).status, 403);
    // nothing touched an amount in Zoho
    const puts = A.http.calls.filter(c => c.method === 'put');
    assert.ok(puts.length >= 5);
    assert.equal(A.w.orgs[H.DEVX].invoices.I1.total, Math.round(120000 * 1.18));
  } finally { A.close(); }
});

test('edits: Zoho\'s refusal is shown and nothing is kept in the dashboard; a line with two credit note lines is refused', async () => {
  const A = await app({ http: { refuse: 'This invoice is locked.' } });
  try {
    const r = await A.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L2', col: 'account', value: 'a_mgd' });
    assert.equal(r.status, 422); assert.match(r.body.error, /Zoho refused the change: This invoice is locked/);
    const row = (await A.call('3', 'GET', '/rows?company=devx&q=mizuho')).body.rows.find(x => x.key === 'inv:I1:L2');
    assert.equal(row.account_id, 'a_cw'); assert.deepEqual(row._ov, []);
    const log = (await A.call('3', 'GET', '/audit')).body.entries;
    assert.ok(log.some(e => e.refused));
  } finally { A.close(); }
  const B = await app({ mutate: w => { w.orgs[H.DEVX].creditnotes.CN5 = H.creditnote('CN5', 'CN/26-27/GJ/0005', '2026-12-05', 'closed', 'MIZUHO CAPSAVE FINANCE PRIVATE LIMITED',
    [H.line('CL5', 'it_ms', 'Managed office Space', 1000, { seats: 1, seatId: H.SEAT_CN, extra: { invoice_id: 'I1', invoice_item_id: 'L1' } })], { invoice_id: 'I1' }); } });
  try {
    const row = (await B.call('3', 'GET', '/rows?company=devx&q=mizuho')).body.rows.find(x => x.key === 'inv:I1:L1');
    assert.equal(row.cn_seats_b, 21); assert.equal(row.cn_total_d, 21000); assert.equal(row.cn_numbers, 'CN/26-27/GJ/0001, CN/26-27/GJ/0005');
    assert.ok(!row._zoho.includes('cn_seats_b'));
    const r = await B.call('3', 'POST', '/edit', { company: 'devx', key: 'inv:I1:L1', col: 'cn_seats_b', value: 5 });
    assert.equal(r.status, 200); assert.equal(r.body.saved_to, 'dashboard', 'two credit note lines: kept in the dashboard, Zoho untouched');
    assert.equal(B.http.calls.filter(c => c.method === 'put').length, 0);
  } finally { B.close(); }
});

test('scheduled run: the company that waited longest goes first (Dev Accelerator\'s long first reading holds no one up)', async () => {
  const A = await app();
  try {
    const router = require('..');
    const store = require('../lib/store');
    const seen = [];
    const step = A.ctx.sync.step;
    A.ctx.sync.step = (co, o) => { seen.push(co); return step(co, o); };
    await store.update('status_saasjoy', {}, st => { st.last_step_at = '2026-12-01T00:00:00.000Z'; });
    await router.cronTick({ maxMs: 60000 });
    assert.deepEqual(seen, ['saasjoy', 'devx', 'neddle']);
  } finally { A.close(); }
});
