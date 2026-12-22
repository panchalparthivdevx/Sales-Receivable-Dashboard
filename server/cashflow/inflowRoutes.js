/**
 * Management Cash Flow — Inflow routes (/api/cashflow/inflow/*): Cashflow Summary, Bank Balances, Client Receivables, Other Inflows.
 * Mounted by index.js, which hands over its gate / audit / company helpers. Rights:
 *   module ticked   everything visible (summary, tabs, drill-downs)
 *   cf_plan         clients (add, edit, link to Zoho, import, comments on a month's Difference) and other inflows
 *   cf_config       bank account mapping, the opening month, refresh from Zoho
 * Zoho Books is only read. Manual entries live in inflow_<company> and are never touched by a refresh.
 */

'use strict';

const store = require('./lib/store');
const M = require('./lib/months');
const IN = require('./lib/inflow');
const IC = require('./lib/inflowConfig');
const IMP = require('./lib/inflowImport');
const TPL = require('./lib/inflowTemplate');
const K = require('./lib/contracts');

/** The contract terms among cleaned fields, and the rest (group, names, notes) */
const splitTerms = f => { const t = {}, rest = {}; for (const [k, v] of Object.entries(f)) (K.TERMS.includes(k) ? t : rest)[k] = v; return { terms: t, rest }; };
function cleanItem(body) {
  const id = String(body.item_id || '').trim(), name = String(body.item_name || '').trim().slice(0, 120);
  if (id && !/^\d{1,25}$/.test(id)) throw fail(400, 'Unknown Zoho item');
  return { item_id: id, item_name: name };
}
const sameItem = (c, it) => (it.item_id && c.item_id ? c.item_id === it.item_id : IN.norm(c.item_name) === IN.norm(it.item_name));
const itemLabel = c => c.item_name || '(item not chosen)';
/** Applies a per-month patch to a contract → history entries */
function contractByMonth(c, patch, by, at, via = 'manual') {
  const changes = [];
  if (!patch) return changes;
  c.by_month = { ...(c.by_month || {}) };
  c.src_by_month = { ...(c.src_by_month || {}) };
  for (const [m, v] of Object.entries(patch)) {
    const cur = c.by_month[m] === undefined ? null : c.by_month[m];
    if (cur === v) continue;
    changes.push({ at, by, field: `${itemLabel(c)} · Monthly Billing ${M.label(m)}`, from: cur, to: v === null ? '(worked out from the contract)' : v });
    if (v === null) delete c.by_month[m]; else c.by_month[m] = v;
    c.src_by_month[m] = via;
  }
  return changes;
}
const termHistory = (c, changes, by, at) => changes.map(x => ({ at, by, field: `${itemLabel(c)} · ${K.LABEL[x.field] || x.field}`, from: x.from_value, to: x.to, effective: x.effective || 'from the beginning' }));

const docDef = () => ({ clients: {}, others: [], bank: {}, imports: [] });
const NOTE_MAX = 500;    // characters in a comment on a Difference
const fail = (status, message, extra) => Object.assign(new Error(message), { status, extra });

function cleanFields(body) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  for (const f of ['monthly_amount', 'security_deposit']) if (has(f)) {
    if (body[f] === '' || body[f] === null) out[f] = '';
    else { const n = Number(String(body[f]).replace(/[₹,\s]/g, '')); if (!Number.isFinite(n) || n < 0) throw fail(400, `${IC.FIELD_LABEL[f]} must be an amount (0 or more)`); out[f] = Math.round(n * 100) / 100; }
  }
  for (const f of ['agreement_start', 'agreement_end', 'lockin_end', 'escalation_date']) if (has(f)) {
    if (body[f] === '' || body[f] === null) out[f] = '';
    else { if (!M.isDate(body[f])) throw fail(400, `${IC.FIELD_LABEL[f]} must be a date`); out[f] = body[f]; }
  }
  if (has('escalation_pct')) {
    if (body.escalation_pct === '' || body.escalation_pct === null) out.escalation_pct = '';
    else { const n = Number(body.escalation_pct); if (!Number.isFinite(n) || n < 0 || n > 100) throw fail(400, 'Escalation % must be between 0 and 100'); out.escalation_pct = Math.round(n * 100) / 100; }
  }
  if (has('notes')) out.notes = String(body.notes || '').slice(0, 1000);
  for (const f of ['client_label', 'branch_label']) if (has(f)) out[f] = String(body[f] || '').trim().slice(0, 200);
  if (has('group')) { if (!IC.GROUP_KEYS.includes(body.group)) throw fail(400, 'Choose the receivable group'); out.group = body.group; }
  if (out.agreement_start && out.agreement_end && out.agreement_end < out.agreement_start) throw fail(400, 'The agreement end date is before its start date');
  return out;
}
/** Monthly Billing set per month: { "YYYY-MM": amount | "" / null (back to the amount worked out from the contract) } */
function cleanByMonth(obj) {
  if (obj === undefined) return undefined;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw fail(400, 'Monthly Billing must be given per month');
  const out = {};
  for (const [m, v] of Object.entries(obj).slice(0, 120)) {
    if (!IC.isMonth(m)) throw fail(400, `"${m}" is not a month`);
    if (v === '' || v === null) { out[m] = null; continue; }
    const n = Number(String(v).replace(/[₹,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) throw fail(400, `The Monthly Billing for ${M.label(m)} must be an amount (0 or more)`);
    out[m] = Math.round(n * 100) / 100;
  }
  return out;
}
function cleanLinks(list) {
  if (!Array.isArray(list)) throw fail(400, 'Links must be a list');
  const out = [], seen = new Set();
  for (const l of list.slice(0, 20)) {
    const cust = String((l && l.cust) || '').trim(), bid = String((l && l.bid) || '').trim();
    if (!/^\d{1,25}$/.test(cust) || (bid && !/^\d{1,25}$/.test(bid))) throw fail(400, 'Unknown Zoho customer or branch');
    const k = IN.linkKey(cust, bid);
    if (!seen.has(k)) { seen.add(k); out.push({ cust, bid, cname: String(l.cname || '').slice(0, 200), bname: String(l.bname || '').slice(0, 200) }); }
  }
  return out;
}
function cleanAmounts(obj, months) {
  const out = {};
  if (obj === undefined) return out;
  if (!obj || typeof obj !== 'object') throw fail(400, 'Amounts must be given per month');
  for (const [m, v] of Object.entries(obj)) {
    if (!IC.isMonth(m)) throw fail(400, `"${m}" is not a month`);
    if (months && !months.includes(m)) continue;
    if (v === '' || v === null || v === 0 || v === '0') { out[m] = null; continue; }
    const n = Number(String(v).replace(/[₹,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) throw fail(400, `The amount for ${M.label(m)} must be an amount (0 or more)`);
    out[m] = Math.round(n * 100) / 100;
  }
  return out;
}

function mount(router, h) {
  const { gate, wrap, bad, byName, newId, audit, companyOf, companiesOf, need, today } = h;
  const inflow = () => need().inflow;
  const now = () => new Date().toISOString();
  const groupLabel = g => (IC.GROUPS.find(x => x.key === g) || {}).label || g;

  // ── The view: everything the four inflow tabs show ─────────────────────────
  async function viewOf(req, q, { fetchBank = true } = {}) {
    const icfg = await inflow().inflowCfg();
    const t = today();
    const rg = IN.rangeOf({ from: q.from, to: q.to, start: icfg.start_month, today: t });
    const asOf = M.isDate(q.as_of) ? q.as_of : IN.FAR;
    const parts = [], statuses = {};
    for (const co of companiesOf(req, q.company)) {
      const [doc, invoices, idx, status] = await Promise.all([store.read(`inflow_${co.id}`, docDef()), inflow().loadInvoices(co.id), inflow().loadIndex(co.id), store.read(`istatus_${co.id}`, {})]);
      let bank;
      try { bank = await inflow().bankFor(co.id, rg.bank_as_of, { fetch: fetchBank && q.no_fetch !== '1' }); }
      catch (e) { bank = IN.bankView({ rows: icfg.bank_accounts[co.id] || [], asOf: rg.bank_as_of, accounts: { rows: [] }, bs: { error: e.message } }); }
      statuses[co.id] = { ...status, read: !!idx, full_at: idx ? idx.full_at : null, pre_at: idx && idx.pre ? idx.pre.at : null };
      parts.push({ co, doc, invoices, bank, pre: (idx && idx.pre && idx.pre.rows) || [], rows: (idx && idx.rows) || {}, status });
    }
    // invoices are read from April of the opening month's year: the months before the opening month show as one block (22 Dec 2026)
    const readFrom = IC.readFrom(icfg.start_month);
    const v = IN.buildInflow({ parts, months: rg.months, from: rg.from, asOf, icNames: icfg.intercompany_names, windowStart: M.monthStart(readFrom), today: t, prior: rg.prior });
    return { ...v, months: rg.months, from: rg.from, to: rg.to, as_of: asOf === IN.FAR ? '' : asOf, today: t, window_start: readFrom, bank_as_of: rg.bank_as_of,
      first_month: v.prior ? v.prior.from : rg.from, statuses, groups_meta: IC.GROUPS, bank_groups: IC.BANK_GROUPS, fields: IC.FIELD_LABEL };
  }
  router.get('/inflow/view', gate(), wrap(async (req, res) => { res.json(await viewOf(req, req.query)); }));

  // The invoices behind a figure of the combined months (22 Dec 2026): the view leaves them out (several thousand would make it too
  // large to send), so the screen asks for them when a figure is clicked. keys: "<company>:<invoice id>"; as_of as on the view.
  router.post('/inflow/invoices', gate(), wrap(async (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.keys)) throw fail(400, 'Which invoices?');
    if (body.keys.length > 6000) throw fail(400, 'Too many invoices at once');
    const asOf = M.isDate(body.as_of) ? body.as_of : IN.FAR;
    const byCo = new Map();
    for (const k of body.keys) {
      const m = /^([A-Za-z0-9_-]{1,30}):(\d{1,25})$/.exec(String(k));
      if (!m) throw fail(400, 'Unknown invoice');
      if (!byCo.has(m[1])) byCo.set(m[1], []);
      byCo.get(m[1]).push(m[2]);
    }
    const out = {};
    for (const [id, ids] of byCo) {
      const co = companyOf(req, id);
      const [doc, invoices, idx] = await Promise.all([store.read(`inflow_${co.id}`, docDef()), inflow().loadInvoices(co.id), inflow().loadIndex(co.id)]);
      Object.assign(out, IN.invoiceEntries({ co, doc, invoices, rows: (idx && idx.rows) || {}, ids, asOf }));
    }
    res.json({ invoices: out });
  }));

  // ── Download client list: every client as an Excel sheet to fill in and import back ──
  router.get('/inflow/client-list', gate(), wrap(async (req, res) => {
    const co = companyOf(req);
    const v = await viewOf(req, { company: co.id }, { fetchBank: false });
    const t = today();
    const buf = TPL.clientListWorkbook({ view: v, company: co, today: t });
    const name = `Client list - ${co.name} - ${t}.xlsx`.replace(/[^\w .()-]/g, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(buf);
  }));

  // ── Zoho customers and branches (Add New Client, linking) ───────────────────
  router.get('/inflow/customers', gate(), wrap(async (req, res) => {
    const co = companyOf(req);
    const q = IN.norm(req.query.q || '');
    let rows;
    try { rows = await inflow().customers(co.id); } catch (e) { return bad(res, 502, `Zoho customers could not be read: ${e.message}`); }
    res.json({ customers: rows.filter(c => !q || IN.norm(c.name).includes(q)).slice(0, 60) });
  }));
  router.get('/inflow/branches', gate(), wrap(async (req, res) => {
    const co = companyOf(req);
    const rows = await inflow().branches(co.id);
    // branches the customer has invoices at come first
    const cust = String(req.query.cust || '');
    const used = new Set();
    if (cust) { const idx = await inflow().loadIndex(co.id); for (const r of Object.values((idx && idx.rows) || {})) if (r.customer_id === cust) used.add(r.branch_id); }
    res.json({ branches: rows.map(b => ({ ...b, used: used.has(b.id) })).sort((a, b) => (b.used - a.used) || a.name.localeCompare(b.name)), has_branches: rows.length > 0 });
  }));

  // ── Clients ─────────────────────────────────────────────────────────────────
  /** Throws 409 when a Zoho customer + branch already belongs to another client row */
  function checkClaims(doc, links, selfId) {
    const { claim, rows } = IN.claims(doc);
    for (const l of links) {
      const owner = claim.get(IN.linkKey(l.cust, l.bid));
      if (owner && owner !== selfId) { const o = rows.get(owner); throw fail(409, `${l.cname || 'This Zoho customer'}${l.bname ? ` at ${l.bname}` : ''} already belongs to the client "${o.client_label || o.zoho_cname || owner}" (${groupLabel(o.group || 'regular')})`); }
      const own = IN.autoId(l.cust, l.bid);
      if (own !== selfId && doc.clients[own] && !doc.clients[own].deleted && !Array.isArray(doc.clients[own].links)) throw fail(409, 'That Zoho customer and branch has its own row with entries — edit that row instead');
    }
  }

  router.post('/inflow/clients', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const { terms, rest: f } = splitTerms(cleanFields(body));
    const item = cleanItem(body);
    const byMonth = cleanByMonth(body.monthly_by_month);
    if (!f.group) throw fail(400, 'Choose the receivable group');
    const link = body.cust ? cleanLinks([{ cust: body.cust, bid: body.bid || '', cname: body.cust_name, bname: body.branch_name }])[0] : null;
    if (!link && !f.client_label) throw fail(400, 'Choose the Zoho customer, or type the client name');
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      doc.clients = doc.clients || {};
      let id;
      if (link) {
        checkClaims(doc, [link], null);
        id = IN.autoId(link.cust, link.bid);
        if (doc.clients[id] && !doc.clients[id].deleted) throw fail(409, 'This client and branch already exist');
      } else {
        const k = `${IN.norm(f.client_label)}|${IN.norm(f.branch_label)}`;
        const dup = Object.values(doc.clients).find(r => !r.deleted && !IN.linksOf(r).length && `${IN.norm(r.client_label)}|${IN.norm(r.branch_label)}` === k);
        if (dup) throw fail(409, `"${f.client_label}"${f.branch_label ? ` at ${f.branch_label}` : ''} already exists`);
        id = newId('cl');
      }
      const row = { id, source: link ? 'zoho' : 'manual', ...(link ? { zoho_cname: link.cname, zoho_bname: link.bname } : { links: [] }), created_by: byName(req), created_at: now(), src: {}, history: [], contracts: [] };
      for (const [k, v] of Object.entries(f)) { row[k] = v; row.src[k] = 'manual'; }
      // the first item line, when the form has an item or any contract field
      if (item.item_id || item.item_name || Object.keys(terms).length || (byMonth && Object.keys(byMonth).length)) {
        const c = { id: newId('ct'), ...item, versions: [], by_month: {}, src_by_month: {}, created_by: byName(req), created_at: now() };
        K.applyTerms(c, terms, { from: M.isDate(body.from) ? body.from : '', by: byName(req), at: now() });
        contractByMonth(c, byMonth, byName(req), now());
        row.contracts.push(c);
      }
      doc.clients[id] = row;
      return { out: row, doc };
    });
    await audit(byName(req), 'inflow_client_added', `${co.name} · ${groupLabel(out.group)} · ${out.client_label || out.zoho_cname}${out.branch_label || out.zoho_bname ? ` @ ${out.branch_label || out.zoho_bname}` : ''}`, co.id);
    res.json({ client: out });
  }));

  router.put('/inflow/clients/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const id = String(req.params.id);
    if (!/^(z:\d{1,25}:(\d{1,25}|0)|cl[\w]{4,40})$/.test(id)) return bad(res, 400, 'Unknown client');
    const body = req.body || {};
    const { terms, rest: f } = splitTerms(cleanFields(body));
    const item = body.item_id !== undefined || body.item_name !== undefined ? cleanItem(body) : null;
    const byMonth = cleanByMonth(body.monthly_by_month);
    const links = body.links !== undefined ? cleanLinks(body.links) : undefined;
    if (links && id.startsWith('z:') && !links.some(l => IN.autoId(l.cust, l.bid) === id)) return bad(res, 400, 'A client made from a Zoho customer keeps that customer and branch — other links can be added or removed');
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      doc.clients = doc.clients || {};
      const row = rowFor(doc, id, body, req);
      if (links !== undefined) checkClaims(doc, links, id);
      const changes = [];
      for (const [k, v] of Object.entries(f)) {
        const cur = row[k] === undefined ? '' : row[k];
        if (String(cur) === String(v)) continue;
        changes.push({ at: now(), by: byName(req), field: k, from: cur === '' ? null : cur, to: v });
        row[k] = v; row.src = { ...(row.src || {}), [k]: 'manual' };
      }
      // contract fields sent for the client itself: its only item line (made when it has none)
      if (Object.keys(terms).length || byMonth || item) {
        const live = row.contracts.filter(c => !c.deleted);
        if (live.length > 1) throw fail(400, 'This client has several items — change the item\'s own line');
        let c = live[0];
        if (!c) { c = { id: newId('ct'), item_id: '', item_name: '', versions: [], by_month: {}, src_by_month: {}, created_by: byName(req), created_at: now() }; row.contracts.push(c); }
        if (item) changes.push(...setItem(row, c, item, req));
        changes.push(...termHistory(c, K.applyTerms(c, terms, { from: M.isDate(body.from) ? body.from : '', correction: !!body.correction, by: byName(req), at: now() }).changes, byName(req), now()));
        changes.push(...contractByMonth(c, byMonth, byName(req), now()));
      }
      if (links !== undefined && JSON.stringify(IN.linksOf(row).map(l => IN.linkKey(l.cust, l.bid))) !== JSON.stringify(links.map(l => IN.linkKey(l.cust, l.bid)))) {
        changes.push({ at: now(), by: byName(req), field: 'links', from: IN.linksOf(row).map(l => `${l.cname || l.cust}${l.bname ? ` @ ${l.bname}` : ''}`).join('; ') || null, to: links.map(l => `${l.cname || l.cust}${l.bname ? ` @ ${l.bname}` : ''}`).join('; ') || '(none)' });
        row.links = links;
      }
      if (!changes.length) return { out: { ...row, changed: [] }, doc };
      row.history = [...(row.history || []), ...changes].slice(-60);
      row.updated_by = byName(req); row.updated_at = now();
      doc.clients[id] = row;
      return { out: { ...row, changed: changes.map(c => c.field) }, doc };
    });
    if (out.changed.length) await audit(byName(req), 'inflow_client_changed', `${co.name} · ${out.client_label || out.zoho_cname || id}: ${out.changed.join(', ')}`, co.id);
    res.json({ client: out });
  }));

  // ── Item lines (contracts) of a client: Item Name, Monthly Billing, dates, escalation, deposit — changes take effect from a date ──
  const CLIENT_ID = /^(z:\d{1,25}:(\d{1,25}|0)|cl[\w]{4,40})$/;
  /** The stored row of a client (a Zoho customer + branch not kept yet starts here; attached by the caller), moved onto contracts */
  function rowFor(doc, id, body, req) {
    let row = doc.clients[id];
    if (!row || row.deleted) {
      if (!id.startsWith('z:')) throw fail(404, 'Client not found');
      row = { id, source: 'zoho', zoho_cname: String(body.zoho_cname || '').slice(0, 200), zoho_bname: String(body.zoho_bname || '').slice(0, 200), created_by: byName(req), created_at: now(), src: {}, history: [] };
    }
    return K.migrateRow(row);
  }
  function setItem(row, c, item, req) {
    if (sameItem(c, item) && c.item_id === item.item_id && c.item_name === item.item_name) return [];
    if ((item.item_id || item.item_name) && row.contracts.some(x => !x.deleted && x !== c && sameItem(x, item))) throw fail(409, `This client already has a line for "${item.item_name || item.item_id}" — remove the line you do not need first (Remove, next to the item), or pick another item`);
    const ch = { at: now(), by: byName(req), field: 'Item Name', from: c.item_name || null, to: item.item_name || '(none)' };
    c.item_id = item.item_id; c.item_name = item.item_name;
    return [ch];
  }
  const findContract = (row, cid) => { const c = (row.contracts || []).find(x => x.id === cid && !x.deleted); if (!c) throw fail(404, 'Item line not found'); return c; };
  async function saveRow(req, co, id, fn) {
    if (!CLIENT_ID.test(id)) throw fail(400, 'Unknown client');
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      doc.clients = doc.clients || {};
      const row = rowFor(doc, id, req.body || {}, req);
      const changes = fn(row) || [];
      if (!changes.length) return { out: { row, changed: [] }, doc };
      row.history = [...(row.history || []), ...changes].slice(-60);
      row.updated_by = byName(req); row.updated_at = now();
      doc.clients[id] = row;
      return { out: { row, changed: changes.map(c => c.field) }, doc };
    });
    if (out.changed.length) await audit(byName(req), 'inflow_client_changed', `${co.name} · ${out.row.client_label || out.row.zoho_cname || id}: ${out.changed.join(', ')}`, co.id);
    return out;
  }

  // Zoho items for the Item Name: the ones on this client's invoices first
  router.get('/inflow/items', gate(), wrap(async (req, res) => {
    const co = companyOf(req);
    let all;
    try { all = await inflow().items(co.id); } catch (e) { return bad(res, 502, `Zoho items could not be read: ${e.message}`); }
    const used = new Map();
    const cid = String(req.query.client || '');
    if (cid) {
      const doc = await store.read(`inflow_${co.id}`, docDef());
      const row = (doc.clients || {})[cid];
      const pairs = new Set((row && !row.deleted ? IN.linksOf(row) : IN.linksOf({ id: cid })).map(l => IN.linkKey(l.cust, l.bid)));
      for (const inv of await inflow().loadInvoices(co.id)) {
        if (!pairs.has(IN.linkKey(inv.cust, inv.bid))) continue;
        for (const l of inv.lines || []) { const k = l.id || l.name; const u = used.get(k) || { id: l.id, name: l.name, amt: 0, last: '' }; u.amt = IN.r2(u.amt + l.amt); if (inv.date > u.last) u.last = inv.date; used.set(k, u); }
      }
    }
    const q = IN.norm(req.query.q || '');
    const out = [...used.values()].map(u => ({ id: u.id, name: u.name, used: true, last: u.last }));
    for (const i of all) if (!used.has(i.id) && !used.has(i.name) && (!q || IN.norm(i.name).includes(q))) out.push({ id: i.id, name: i.name, used: false, inactive: i.status === 'inactive' });
    res.json({ items: out.slice(0, 300) });
  }));

  router.post('/inflow/clients/:id/contracts', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const item = cleanItem(body);
    const { terms } = splitTerms(cleanFields(body.fields || {}));
    const byMonth = cleanByMonth(body.by_month);
    let made = null;
    const out = await saveRow(req, co, String(req.params.id), row => {
      if ((item.item_id || item.item_name) && row.contracts.some(x => !x.deleted && sameItem(x, item))) throw fail(409, `This client already has a line for "${item.item_name || item.item_id}" — remove the line you do not need first (Remove, next to the item), or pick another item`);
      const c = { id: newId('ct'), ...item, versions: [], by_month: {}, src_by_month: {}, created_by: byName(req), created_at: now() };
      const ch = K.applyTerms(c, terms, { from: M.isDate(body.from) ? body.from : '', by: byName(req), at: now() }).changes;
      row.contracts.push(c);
      made = c;
      return [{ at: now(), by: byName(req), field: `Item line added: ${itemLabel(c)}`, from: null, to: itemLabel(c) }, ...termHistory(c, ch, byName(req), now()), ...contractByMonth(c, byMonth, byName(req), now())];
    });
    res.json({ client: out.row, contract: made, changed: out.changed });
  }));

  router.put('/inflow/clients/:id/contracts/:cid', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const item = body.item_id !== undefined || body.item_name !== undefined ? cleanItem(body) : null;
    const { terms } = splitTerms(cleanFields(body.fields || {}));
    const byMonth = cleanByMonth(body.by_month);
    const from = M.isDate(body.from) ? body.from : '';
    if (body.from && !from) throw fail(400, 'The effective date is not a date');
    const out = await saveRow(req, co, String(req.params.id), row => {
      const c = findContract(row, String(req.params.cid));
      const ch = [];
      if (item) ch.push(...setItem(row, c, item, req));
      ch.push(...termHistory(c, K.applyTerms(c, terms, { from, correction: !!body.correction, by: byName(req), at: now() }).changes, byName(req), now()));
      ch.push(...contractByMonth(c, byMonth, byName(req), now()));
      return ch;
    });
    res.json({ client: out.row, changed: out.changed });
  }));

  router.delete('/inflow/clients/:id/contracts/:cid', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const out = await saveRow(req, co, String(req.params.id), row => {
      const c = findContract(row, String(req.params.cid));
      Object.assign(c, { deleted: true, deleted_by: byName(req), deleted_at: now() });
      return [{ at: now(), by: byName(req), field: `Item line removed: ${itemLabel(c)}`, from: itemLabel(c), to: null }];
    });
    res.json({ ok: true, changed: out.changed });
  }));

  // a dated change taken back (the terms before it apply again)
  router.delete('/inflow/clients/:id/contracts/:cid/versions/:from', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const from = String(req.params.from);
    if (!M.isDate(from)) throw fail(400, 'Only a dated change can be taken back');
    const out = await saveRow(req, co, String(req.params.id), row => {
      const c = findContract(row, String(req.params.cid));
      const v = (c.versions || []).find(x => x.from === from);
      if (!v) throw fail(404, 'No change from that date');
      c.versions = c.versions.filter(x => x !== v);
      K.check(c);
      return [{ at: now(), by: byName(req), field: `${itemLabel(c)} · change from ${from} taken back`, from: Object.entries(v.fields).map(([k, x]) => `${K.LABEL[k] || k} ${x}`).join(', '), to: null }];
    });
    res.json({ ok: true, changed: out.changed });
  }));

  // ── A comment on a month's Difference (19 Dec 2026): why Monthly Billing and Basic Amount differ. On the client row, or on an item
  // line's own row (contract). Empty text removes it; the comment it replaces is kept under "earlier" (last 5) and in the history.
  // Everyone who sees the module reads it; cf_plan writes it.
  router.put('/inflow/clients/:id/diff-notes', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const month = String(body.month || '');
    if (!IC.isMonth(month) && !M.isPeriod(month)) throw fail(400, 'Choose the month');   // a month, or the combined months (22 Dec 2026)
    if (body.text !== undefined && body.text !== null && typeof body.text !== 'string') throw fail(400, 'The comment must be text');
    const text = String(body.text || '').replace(/\r\n?/g, '\n').trim();
    if (text.length > NOTE_MAX) throw fail(400, `A comment can be up to ${NOTE_MAX} characters (this one has ${text.length})`);
    const cid = body.contract ? String(body.contract) : '';
    let note = null;
    const out = await saveRow(req, co, String(req.params.id), row => {
      const target = cid ? findContract(row, cid) : row;
      const notes = { ...(target.diff_notes || {}) };
      const cur = notes[month] || null;
      if ((cur ? cur.text : '') === text) { note = cur; return []; }
      const at = now(), by = byName(req);
      if (text) {
        const earlier = cur ? [{ text: cur.text, by: cur.by, at: cur.at }, ...(cur.earlier || [])].slice(0, 5) : [];
        notes[month] = note = { text, by, at, ...(earlier.length ? { earlier } : {}) };
      } else delete notes[month];
      target.diff_notes = notes;
      return [{ at, by, field: `Difference comment ${M.label(month)}${cid ? ` · ${itemLabel(target)}` : ''}`, from: cur ? cur.text : null, to: text || '(removed)' }];
    });
    res.json({ note, changed: out.changed });
  }));

  router.delete('/inflow/clients/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      const row = (doc.clients || {})[req.params.id];
      if (!row || row.deleted) throw fail(404, 'Client not found');
      if (IN.linksOf(row).length) throw fail(400, 'This client is linked to Zoho, so its invoices keep it in the list — move it to another group or correct its names instead (or remove its Zoho links first)');
      Object.assign(row, { deleted: true, deleted_by: byName(req), deleted_at: now() });
      return { out: row, doc };
    });
    await audit(byName(req), 'inflow_client_removed', `${co.name} · ${out.client_label || out.id}`, co.id);
    res.json({ ok: true });
  }));

  // ── Import the populated Client Receivables sheet ───────────────────────────
  router.post('/inflow/import', gate('plan'), h.upload.single('file'), wrap(async (req, res) => {
    const co = companyOf(req);
    if (!req.file) return bad(res, 400, 'Choose the Excel file');
    if (!/\.(xlsx|xlsm|xls)$/i.test(req.file.originalname || '')) return bad(res, 400, 'An Excel workbook (.xlsx) is needed');
    const dry = String(req.body.dry_run || req.query.dry_run || '') === '1';
    const parsed = IMP.parseWorkbook(req.file.buffer);
    let customers, branches;
    try { [customers, branches] = await Promise.all([inflow().customers(co.id), inflow().branches(co.id)]); }
    catch (e) { return bad(res, 502, `Zoho customers could not be read to match the clients: ${e.message}`); }
    const pairs = new Map();
    const idx = await inflow().loadIndex(co.id);
    for (const r of [...Object.values((idx && idx.rows) || {}), ...((idx && idx.pre && idx.pre.rows) || [])]) {
      if (!pairs.has(r.customer_id)) pairs.set(r.customer_id, new Set());
      if (r.branch_id) pairs.get(r.customer_id).add(r.branch_id);
    }
    const file = Buffer.from(req.file.originalname || 'file', 'latin1').toString('utf8').slice(0, 120);
    let report;
    const icNames = (await inflow().inflowCfg()).intercompany_names;
    let items = [];
    try { items = await inflow().items(co.id); } catch (e) { /* matched by name only; the report says so per row */ }
    await store.update(`inflow_${co.id}`, docDef(), doc => {
      report = IMP.applyImport(doc, parsed, { customers, branches, items, pairs, by: byName(req), at: now(), newId, file, icNames });
      if (dry) return store.update.SKIP;
      doc.imports = [...(doc.imports || []), { at: now(), by: byName(req), file, counts: report.counts }].slice(-20);
      return doc;
    });
    if (!dry) await audit(byName(req), 'inflow_import', `${co.name} · ${file}: ${Object.entries(report.counts).map(([k, v]) => `${k} ${v}`).join(', ')}`, co.id);
    res.json({ dry_run: dry, sheet: parsed.sheet, rows: parsed.rows, warnings: parsed.warnings, ...report });
  }));

  // ── Other inflows ───────────────────────────────────────────────────────────
  router.post('/inflow/others', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const name = String(body.name || '').trim().slice(0, 120);
    if (!name) return bad(res, 400, 'Give the inflow a name (e.g. Expected Deposit Refund)');
    const amounts = Object.fromEntries(Object.entries(cleanAmounts(body.amounts)).filter(([, v]) => v !== null));
    const o = { id: newId('oi'), name, amounts, notes: String(body.notes || '').slice(0, 1000), created_by: byName(req), created_at: now(), history: [] };
    await store.update(`inflow_${co.id}`, docDef(), doc => { doc.others = [...(doc.others || []), o]; });
    await audit(byName(req), 'inflow_other_added', `${co.name} · ${name}: ${Object.entries(amounts).map(([m, a]) => `${M.label(m)} ₹${a}`).join(', ') || 'no amounts yet'}`, co.id);
    res.json({ other: o });
  }));
  router.put('/inflow/others/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const patch = cleanAmounts(body.amounts);
    const name = body.name !== undefined ? String(body.name || '').trim().slice(0, 120) : undefined;
    if (name === '') return bad(res, 400, 'The inflow needs a name');
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      const o = (doc.others || []).find(x => x.id === req.params.id && !x.deleted);
      if (!o) throw fail(404, 'Inflow line not found');
      const changes = [];
      if (name !== undefined && name !== o.name) { changes.push({ at: now(), by: byName(req), field: 'name', from: o.name, to: name }); o.name = name; }
      if (body.notes !== undefined && String(body.notes || '') !== (o.notes || '')) { changes.push({ at: now(), by: byName(req), field: 'notes', from: o.notes || null, to: String(body.notes || '').slice(0, 1000) }); o.notes = String(body.notes || '').slice(0, 1000); }
      const amounts = { ...(o.amounts || {}) };
      if (body.replace_amounts) for (const m of Object.keys(amounts)) if (!(m in patch)) patch[m] = null;
      for (const [m, v] of Object.entries(patch)) {
        const cur = amounts[m] === undefined ? null : amounts[m];
        if (cur === v) continue;
        changes.push({ at: now(), by: byName(req), field: M.label(m), from: cur, to: v });
        if (v === null) delete amounts[m]; else amounts[m] = v;
      }
      o.amounts = amounts;
      if (!changes.length) return { out: { ...o, changed: [] }, doc };
      o.history = [...(o.history || []), ...changes].slice(-60);
      o.updated_by = byName(req); o.updated_at = now();
      return { out: { ...o, changed: changes }, doc };
    });
    if (out.changed.length) await audit(byName(req), 'inflow_other_changed', `${co.name} · ${out.name}: ${out.changed.map(c => `${c.field} ${c.from ?? '—'} → ${c.to ?? '—'}`).join(', ')}`, co.id);
    res.json({ other: { ...out, changed: out.changed.map(c => c.field) } });
  }));
  router.delete('/inflow/others/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const out = await store.update(`inflow_${co.id}`, docDef(), doc => {
      const o = (doc.others || []).find(x => x.id === req.params.id && !x.deleted);
      if (!o) throw fail(404, 'Inflow line not found');
      Object.assign(o, { deleted: true, deleted_by: byName(req), deleted_at: now() });
      return { out: o, doc };
    });
    await audit(byName(req), 'inflow_other_removed', `${co.name} · ${out.name}`, co.id);
    res.json({ ok: true });
  }));

  // ── Bank account mapping, opening month, refresh ────────────────────────────
  /** Zoho's bank accounts of a company (to choose the account of a workbook row) */
  router.get('/inflow/bank-accounts', gate(), wrap(async (req, res) => {
    const co = companyOf(req);
    let list = await store.read(`bacc_${co.id}`, null);
    if (!list) { try { list = await inflow().bankAccounts(co); } catch (e) { return bad(res, 502, `Zoho bank accounts could not be read: ${e.message}`); } }
    res.json({ at: list.at, accounts: list.rows.filter(a => a.type !== 'credit_card' && a.type !== 'payment_clearing').sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name)) });
  }));

  router.put('/inflow/bank/:rowId', gate('config'), wrap(async (req, res) => {
    const co = companyOf(req);
    const icfg = await inflow().inflowCfg();
    const row = (icfg.bank_accounts[co.id] || []).find(r => r.id === req.params.rowId);
    if (!row) return bad(res, 404, 'Unknown bank account row');
    const acc = String((req.body && req.body.zoho_account_id) || '');
    let name = '';
    if (acc) {
      const list = await store.read(`bacc_${co.id}`, null);
      const a = list && list.rows.find(x => x.id === acc);
      if (!a) return bad(res, 400, 'That Zoho bank account is not in the list read from Zoho — press Refresh from Zoho first');
      name = a.name;
    }
    await store.update(`inflow_${co.id}`, docDef(), doc => {
      doc.bank = doc.bank || {};
      if (acc) doc.bank[row.id] = { zoho_account_id: acc, zoho_name: name, by: byName(req), at: now() }; else delete doc.bank[row.id];
    });
    await audit(byName(req), 'inflow_bank_mapped', `${co.name} · ${row.label} → ${acc ? name : 'automatic'}`, co.id);
    res.json({ ok: true });
  }));

  router.put('/inflow/config', gate('config'), wrap(async (req, res) => {
    const sm = req.body && req.body.start_month;
    if (!IC.isMonth(sm)) return bad(res, 400, 'Choose the opening month');
    if (sm > today().slice(0, 7)) return bad(res, 400, 'The opening month cannot be after the current month');
    await store.update('config', {}, c => { c.inflow = { ...(c.inflow || {}), start_month: sm }; return c; });
    await audit(byName(req), 'inflow_config', `Opening month (report and Zoho reading start) → ${M.label(sm)}`);
    res.json({ start_month: sm });
  }));

  router.post('/inflow/refresh', gate('config'), wrap(async (req, res) => {
    const cos = companiesOf(req, req.body && req.body.company);
    const seconds = Number(await h.stepSeconds()) || 230;
    const until = Date.now() + seconds * 1000;
    const by = byName(req), force = !!(req.body && req.body.force);
    h.background((async () => { for (const c of cos) { if (Date.now() > until - 20000) break; try { await inflow().step(c.id, { until, by, force }); } catch (e) { console.error('[cashflow] inflow refresh', c.id, e.message); } } })());
    await audit(by, 'inflow_refresh', `Inflow refresh from Zoho started (${cos.map(c => c.name).join(', ')})${force ? ' — bank balances and the whole invoice list read again' : ''}`);
    res.json({ started: true, seconds });
  }));

  // the Cashflow Summary (summaryRoutes.js, 21 Dec 2026) takes its receivables and other inflows from this view
  return { viewOf };
}

module.exports = { mount, cleanFields, cleanAmounts, cleanLinks, cleanByMonth };
