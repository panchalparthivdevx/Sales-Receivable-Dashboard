/**
 * Payment Request — what this module reads from Zoho Books. READ-ONLY: it uses the GSTR-2B module's existing Zoho reader
 * (GET requests only, the dashboard's shared Zoho login) and never creates or changes anything in Zoho.
 *
 *   branches        GET /branches                                  (cached 10 minutes)
 *   vendor master   the company's central sync data (vendors_all) when it has one; otherwise its own copy of
 *                   GET /contacts?contact_type=vendor, refreshed every 6 hours
 *   PO index        GET /purchaseorders (every page once, then only POs changed since — Zoho's last_modified_time filter,
 *                   verified live 1 Jan 2027); rebuilt in full once a week. Used for the Branch → Project → Vendor pickers.
 *   vendor POs      live, when a vendor is chosen and again before every submission and approval:
 *                   GET /purchaseorders?vendor_id, GET /purchaseorders/{id} (amounts, linked bills, branch, project),
 *                   GET /bills?vendor_id (TDS per bill), GET /vendorpayments?vendor_id (advances against a PO),
 *                   GET /bills/{id} only for a bill linked to more than one PO
 */

'use strict';

const store = require('./store');
const PC = require('./poCalc');
const { nowIso } = require('./util');

const PACE_MS = 350;
const FULL_EVERY_MS = 7 * 86400000, INCR_AFTER_MS = 2 * 60000, MARGIN_MS = 15 * 60000;
const VENDOR_COPY_MS = 6 * 3600000;
const lmtMs = v => { if (!v) return 0; const t = Date.parse(String(v).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')); return Number.isNaN(t) ? 0 : t; };
const lmtParam = ms => `${new Date(ms).toISOString().slice(0, 19)}+0000`;

function create({ zr, readSynced = async () => null, log = console, now = () => Date.now() } = {}) {
  const get = (org, path, params) => zr.get(org, path, params, { paceMs: PACE_MS });
  const list = (org, path, key, params, o = {}) => zr.list(org, path, key, params, { paceMs: PACE_MS, maxPages: o.maxPages || 60, onPage: o.onPage });
  const errText = e => (zr.errText ? zr.errText(e) : (e && e.message) || 'Zoho could not be reached');

  // ── branches ──
  const branchCache = new Map();
  async function branches(co) {
    const hit = branchCache.get(co.org_id);
    if (hit && now() - hit.at < 600000) return hit.list;
    const list = (await zr.listBranches(co.org_id)).map(b => ({ id: String(b.id), name: b.name, active: b.active !== false, gstin: b.gstin || '' }));
    branchCache.set(co.org_id, { at: now(), list });
    return list;
  }

  // ── vendor master ──
  const vendorNorm = x => {
    const cf = (x.custom_fields || []).find(f => f.api_name === 'cf_vendor_category');
    const cat = String(x.cf_vendor_category || (x.custom_field_hash || {}).cf_vendor_category || (cf && (cf.value_formatted || cf.value)) || '').trim();
    return { id: String(x.contact_id), name: x.contact_name || x.vendor_name || x.company_name || '', gstin: String(x.gst_no || '').toUpperCase().replace(/\s/g, ''), category: cat, status: x.status || 'active', pan: x.pan_no || '' };
  };
  async function vendors(co) {
    let data = null;
    try { const v = await readSynced(co.org_id, 'vendors_all'); if (v && Array.isArray(v.data)) data = { rows: v.data, at: v.synced_at || null, source: 'central sync' }; }
    catch (e) { log.warn && log.warn('[payment-request] vendors_all:', e.message); }
    if (!data) {
      const key = `vendors_${co.id}`;
      let copy = await store.read(key, null);
      if (!copy || copy.org !== co.org_id || now() - Date.parse(copy.at || 0) > VENDOR_COPY_MS) {
        const r = await list(co.org_id, '/contacts', 'contacts', { contact_type: 'vendor' }, { maxPages: 120 });
        copy = { org: co.org_id, at: nowIso(), rows: r.rows.map(x => ({ contact_id: x.contact_id, contact_name: x.contact_name, gst_no: x.gst_no, cf_vendor_category: x.cf_vendor_category, custom_fields: x.custom_fields, status: x.status, pan_no: x.pan_no })) };
        await store.transaction(async tx => { tx.set(key, copy); });
      }
      data = { rows: copy.rows, at: copy.at, source: 'own copy from Zoho' };
    }
    return { list: data.rows.map(vendorNorm), at: data.at, source: data.source };
  }

  // ── PO index ──
  /**
   * The company's slim PO list, brought up to date. Work is capped at `budgetMs`: a first build that does not finish is saved
   * where it stopped and continued by the next call (complete: false).
   */
  async function poIndex(co, { full = false, budgetMs = 200000 } = {}) {
    const key = `po_index_${co.id}`;
    let doc = await store.read(key, null);
    const t0 = now();
    if (!doc || doc.org !== co.org_id) doc = { org: co.org_id, items: {}, built_at: null, full_at: null, hwm: null, building: null };
    const needFull = full || !doc.full_at || now() - Date.parse(doc.full_at) > FULL_EVERY_MS || doc.building;
    let changed = false;
    if (needFull) {
      const b = doc.building || { page: 1, items: {}, started: nowIso() };
      let done = false;
      for (let page = b.page; page <= 400; page++) {
        const d = await get(co.org_id, '/purchaseorders', { page, per_page: 200, sort_column: 'created_time', sort_order: 'A' });
        for (const r of d.purchaseorders || []) { const x = PC.slim(r); b.items[x.id] = x; }
        b.page = page + 1;
        changed = true;
        if (!(d.page_context && d.page_context.has_more_page) || !(d.purchaseorders || []).length) { done = true; break; }
        if (now() - t0 > budgetMs) break;
      }
      if (done) {
        const maxL = Object.values(b.items).reduce((m, x) => Math.max(m, lmtMs(x.lmt)), 0);
        doc = { org: co.org_id, items: b.items, built_at: nowIso(), full_at: b.started, hwm: maxL ? new Date(maxL).toISOString() : b.started, building: null };
      } else doc.building = b;
    } else if (!doc.built_at || now() - Date.parse(doc.built_at) > INCR_AFTER_MS) {
      const since = lmtMs(doc.hwm) - MARGIN_MS;
      const r = await list(co.org_id, '/purchaseorders', 'purchaseorders', { last_modified_time: lmtParam(since) }, { maxPages: 40 });
      let maxL = lmtMs(doc.hwm);
      for (const row of r.rows) { const x = PC.slim(row); doc.items[x.id] = x; maxL = Math.max(maxL, lmtMs(x.lmt)); }
      doc.hwm = new Date(maxL || now()).toISOString();
      doc.built_at = nowIso();
      changed = true;
    }
    if (changed) await store.transaction(async tx => { tx.set(key, doc); });
    return { items: Object.values(doc.building ? doc.building.items : doc.items), complete: !doc.building, built_at: doc.built_at, full_at: doc.full_at, pages_read: doc.building ? doc.building.page - 1 : null };
  }

  /** Keep the index entries of one vendor as Zoho shows them now (called after a live vendor read) */
  async function refreshIndexFor(co, vendorId, rows) {
    const key = `po_index_${co.id}`;
    await store.transaction(async tx => {
      const doc = await tx.get(key, null);
      if (!doc || doc.org !== co.org_id || doc.building) return;
      for (const id of Object.keys(doc.items)) if (doc.items[id].vendor_id === String(vendorId)) delete doc.items[id];
      for (const r of rows) { const x = PC.slim(r); doc.items[x.id] = x; }
      tx.set(key, doc);
    });
  }

  // ── one vendor's purchase orders, live ──
  const vendorCache = new Map();
  /**
   * The vendor's POs under a branch and project with everything the PO table needs. `fresh` skips the 3-minute cache
   * (submission and approvals always read Zoho again).
   */
  async function vendorPos(co, vendorId, { branchId = '', projectKey = '', fresh = false, poIds = null } = {}) {
    const ck = `${co.id}|${vendorId}`;
    let base = vendorCache.get(ck);
    if (fresh || !base || now() - base.at > 180000) {
      const poRows = (await list(co.org_id, '/purchaseorders', 'purchaseorders', { vendor_id: vendorId }, { maxPages: 30 })).rows;
      base = { at: now(), poRows, details: new Map(), bills: null, payments: null, billDetails: new Map() };
      vendorCache.set(ck, base);
      refreshIndexFor(co, vendorId, poRows).catch(e => log.warn && log.warn('[payment-request] index refresh:', e.message));
    }
    // poIds: the POs of an existing request, wherever Zoho now shows them (a PO moved to another branch or cancelled must still be found)
    const want = poIds ? new Set(poIds.map(String)) : null;
    const inScope = base.poRows.map(r => ({ r, s: PC.slim(r) }))
      .filter(({ s }) => (want ? want.has(s.id) : (!branchId || s.branch_id === String(branchId)) && (!projectKey || s.project_key === projectKey)));
    const excluded = inScope.filter(({ s }) => !PC.isEligible(s.status)).map(({ s }) => ({ id: s.id, no: s.no, date: s.date, status: s.status, reason: PC.NOT_ELIGIBLE_TEXT[s.status] || `Status "${s.status}" is not an approved PO` }));
    const eligible = inScope.filter(({ s }) => PC.isEligible(s.status));
    for (const { s } of eligible) if (!base.details.has(s.id)) base.details.set(s.id, (await get(co.org_id, `/purchaseorders/${s.id}`, {})).purchaseorder);
    if (eligible.length && !base.bills) base.bills = (await list(co.org_id, '/bills', 'bills', { vendor_id: vendorId }, { maxPages: 30 })).rows;
    if (eligible.length && !base.payments) base.payments = (await list(co.org_id, '/vendorpayments', 'vendorpayments', { vendor_id: vendorId }, { maxPages: 30 })).rows;
    const billsById = new Map((base.bills || []).map(b => [String(b.bill_id), b]));

    // bills that belong to more than one PO: seen under two of these POs, or named after another PO of this vendor
    const details = eligible.map(({ s }) => base.details.get(s.id)).filter(Boolean);
    const seen = new Map();
    for (const d of details) for (const b of d.bills || []) seen.set(String(b.bill_id), (seen.get(String(b.bill_id)) || 0) + 1);
    const vendorPoNos = new Map(base.poRows.map(r => [String(r.purchaseorder_number || '').trim().toUpperCase(), String(r.purchaseorder_id)]));
    const shared = new Set();
    for (const d of details) for (const b of d.bills || []) {
      const id = String(b.bill_id);
      const ref = String((billsById.get(id) || {}).reference_number || '').trim().toUpperCase();
      const other = ref && vendorPoNos.get(ref);
      if (seen.get(id) > 1 || (other && other !== String(d.purchaseorder_id))) shared.add(id);
    }
    const owner = new Map();
    for (const d of details) for (const l of d.line_items || []) owner.set(String(l.line_item_id), String(d.purchaseorder_id));
    const shares = {};
    for (const id of shared) {
      if (!base.billDetails.has(id)) { try { base.billDetails.set(id, (await get(co.org_id, `/bills/${id}`, {})).bill); } catch (e) { base.billDetails.set(id, null); } }
      const bd = base.billDetails.get(id);
      shares[id] = bd ? PC.allocate(bd, owner) : null;
    }
    const pos = details.map(d => PC.computePo(d, { billsById, payments: base.payments || [], shares, sharedBills: shared }))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no)));
    return { pos, excluded, read_at: new Date(base.at).toISOString() };
  }

  return { branches, vendors, poIndex, vendorPos, errText, _caches: { branchCache, vendorCache } };
}

module.exports = { create, lmtParam, lmtMs };
