'use strict';
/**
 * POCM → Reports tab (Needle And Thread Designs LLP, Zoho org 60007894213).
 *
 * Every amount is tied to a Zoho project the way the books tie it — never by vendor or
 * client name:
 *   • Bill             → its line projects (the bill's header project when a line has none);
 *                        when every line is untagged, the project of the bill's purchase order.
 *   • Vendor payment   → the part applied to bills follows those bills' projects, split in
 *                        proportion to the bill's line amounts; the part not applied to any
 *                        bill (advance) follows its PO Number's project, else "Project Name-".
 *                        Same rule as "Utilised by Project" in the Project-wise P&L.
 *   • Purchase order   → its "Project Name-".
 *   • Invoice          → its project; an untagged invoice goes to the client's project only
 *                        when the client has exactly one Zoho project.
 *   • Customer payment → the projects of the invoices it settles; the unapplied part goes to
 *                        the client's only project, if it has just one.
 * What cannot be tied to a project is "Not tagged" and never appears under a specific project.
 *
 * Lists come live from Zoho on every run. What the lists do not carry (bill lines, how a
 * payment was split over bills, the PO Number on a payment, the bills raised against a PO)
 * comes from the nightly POCM sync; records newer than the sync are fetched here, a limited
 * number per run, and kept in OVERLAY_KEY so each is fetched only once.
 */

const OVERLAY_KEY = 'pocm-rpt-details-v1';
const UNTAGGED = '__untagged__';      // project filter value: rows (or parts) with no project

const num  = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const trim = (s) => (s == null ? '' : String(s)).trim();
const low  = (s) => trim(s).toLowerCase();
const r2   = (n) => Math.round(n * 100) / 100;
const sum  = (obj) => Object.values(obj).reduce((s, v) => s + v, 0);

function emptyOverlay() { return { payments: {}, bills: {}, pos: {}, custpayments: {} }; }

// Signatures — must match pocm-sync.js, so a synced record is reused only while Zoho is unchanged
function vendorPaymentSig(p) {
  const amount  = parseFloat(p.bcy_amount ?? p.amount) || 0;
  const balance = parseFloat(p.bcy_balance ?? p.balance) || 0;
  return `${p.last_modified_time}|${amount}|${balance}|${p.bill_numbers || ''}`;
}
function customerPaymentSig(p) {
  const refunded = parseFloat(p.bcy_refunded_amount) || 0;
  return `${p.last_modified_time}|${p.amount}|${p.unused_amount}|${refunded}|${p.invoice_numbers || ''}`;
}

const splitList = (s) => (s || '').split(',').map(trim).filter(Boolean);

function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return 0;
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);
}

function newNeeds() { return { payments: new Set(), bills: new Set(), pos: new Set(), custpayments: new Set() }; }
const needCount = (n) => n.payments.size + n.bills.size + n.pos.size + n.custpayments.size;

/**
 * Lookups over already-synced data. Never calls Zoho.
 *  vpStore      pocm-vendorpayments-v1 (payments, pos, bills, bill_details, projects)
 *  cpStore      pocm-custpayments-v1   (payments, projects with customers)
 *  billCaches   entries of every pocm-bills-v8-<FY> cache (COGS / overhead bill lines)
 *  invoiceCaches entries of every pocm-invoices-v5-<FY> cache
 *  liveProjects Zoho /projects list (optional — newest names and clients)
 *  livePOs      Zoho /purchaseorders list rows (optional)
 *  liveInvoices Zoho /invoices list rows (optional)
 */
function createContext({ vpStore, cpStore, billCaches = [], invoiceCaches = [], overlay, liveProjects, livePOs, liveInvoices }) {
  const ov = overlay || emptyOverlay();

  // ── Zoho projects ──
  const projects = {};   // project_id → { name, customer_id, customer_name }
  for (const z of [...(vpStore?.projects || []), ...(cpStore?.projects || []), ...(liveProjects || [])]) {
    if (!z?.project_id) continue;
    const prev = projects[z.project_id] || {};
    projects[z.project_id] = {
      name:          trim(z.project_name) || prev.name || '',
      customer_id:   z.customer_id   || prev.customer_id   || '',
      customer_name: z.customer_name || prev.customer_name || '',
    };
  }
  const byCustId = {}, byCustName = {};
  for (const p of Object.values(projects)) {
    if (!p.name) continue;
    if (p.customer_id)   (byCustId[p.customer_id] = byCustId[p.customer_id] || new Set()).add(p.name);
    if (p.customer_name) (byCustName[low(p.customer_name)] = byCustName[low(p.customer_name)] || new Set()).add(p.name);
  }
  const soleProject = (custId, custName) => {
    const s = (custId && byCustId[custId]) || byCustName[low(custName)];
    return s && s.size === 1 ? [...s][0] : '';
  };
  const projectName = (id, name) => (id && projects[id]?.name) || trim(name);

  // ── Purchase orders ──
  const livePoById = {};
  for (const po of livePOs || []) livePoById[po.purchaseorder_id] = po;
  function poInfo(poId) {
    const l = livePoById[poId];
    if (l) return { known: true, project: projectName(l.cf_project_name_1_unformatted, l.cf_project_name_1), po_number: l.purchaseorder_number || '' };
    const o = ov.pos[poId] || vpStore?.pos?.[poId];
    if (o && !o.error) return { known: true, project: projectName(o.project_id, o.project_name), po_number: o.po_number || '' };
    if (o?.error) return { known: true, project: '', po_number: '' };
    return { known: false, project: '', po_number: '' };
  }

  // ── Bills: project shares ──
  const cacheBills = {};   // bill_id → { shares, lmt }
  for (const e of billCaches) {
    const b = cacheBills[e.bill_id] = cacheBills[e.bill_id] || { shares: {}, lmt: e._last_modified || '' };
    for (const li of e.line_items || []) {
      const n = trim(li.project_name || e.bill_project);
      b.shares[n] = (b.shares[n] || 0) + num(li.item_total);
    }
  }
  const linesToShares = (lines) => {
    const m = {};
    for (const l of lines || []) { const n = trim(l.project_name); m[n] = (m[n] || 0) + num(l.amount); }
    return m;
  };
  const tagged = (shares) => Object.entries(shares).some(([n, v]) => n && v > 0);

  /** → { shares: {project: weight}, via } or { unknown: true } (needs a bill detail). */
  function billProjects(billId, liveLmt) {
    const o = ov.bills[billId];
    if (o?.error) return { shares: { '': 1 }, via: 'Bill not found in Zoho' };
    const sources = [];
    if (o) sources.push({ shares: linesToShares(o.lines), lmt: o.lmt, po_ids: o.po_ids });
    if (cacheBills[billId]) sources.push({ shares: cacheBills[billId].shares, lmt: cacheBills[billId].lmt, po_ids: undefined });
    const d = vpStore?.bill_details?.[billId];
    if (d?.lines) sources.push({ shares: linesToShares(d.lines), lmt: d.lmt, po_ids: d.po_ids });
    if (d?.error) return { shares: { '': 1 }, via: 'Bill not found in Zoho' };

    const withTag = sources.find(s => tagged(s.shares) && sum(s.shares) > 0);
    if (withTag) return { shares: withTag.shares, via: 'Bill' };
    if (!sources.length) return { unknown: true };
    // Lines known but untagged → the bill's purchase order decides
    const poKnown = sources.find(s => Array.isArray(s.po_ids));
    if (poKnown) {
      for (const poId of poKnown.po_ids) {
        const pi = poInfo(poId);
        if (!pi.known) return { unknown: true, po: poId };
        if (pi.project) return { shares: { [pi.project]: 1 }, via: `PO ${pi.po_number}`.trim() };
      }
      // Re-check an untagged bill only if it changed since it was read
      if (liveLmt && !sources.some(s => s.lmt === liveLmt)) return { unknown: true };
      return { shares: { '': 1 }, via: 'Bill' };
    }
    return { unknown: true };   // PO link not read yet
  }

  // ── Vendor payments ──
  const vpById = {};
  for (const p of vpStore?.payments || []) vpById[p.payment_id] = p;
  const billIndex = {};   // vendor_id|bill_number → [bill_id]
  for (const [id, b] of Object.entries(vpStore?.bills || {})) {
    const k = `${b.vendor_id}|${trim(b.bill_number)}`;
    (billIndex[k] = billIndex[k] || []).push(id);
  }

  /** Bill allocations / refunds / PO of a live payment row, or null when a detail call is needed. */
  function vendorPaymentDetail(p) {
    const sig = vendorPaymentSig(p);
    const o = ov.payments[p.payment_id];
    if (o && o.sig === sig) return o;
    const s = vpById[p.payment_id];
    if (s && s._sig === sig && s.allocations) return s;
    const amount  = num(p.bcy_amount ?? p.amount);
    const balance = num(p.bcy_balance ?? p.balance);
    const billNumbers = splitList(p.bill_numbers);
    // One bill, fully applied → that bill, found in the synced bill list
    if (billNumbers.length === 1 && balance <= 0.005) {
      const ids = billIndex[`${p.vendor_id}|${billNumbers[0]}`] || [];
      if (ids.length === 1) {
        return { allocations: [{ bill_id: ids[0], bill_number: billNumbers[0], applied: amount }], refunds: [],
          po_id: s?.po_id || o?.po_id || '', po_number: s?.po_number || o?.po_number || '' };
      }
    }
    // Nothing applied yet → only the PO Number matters, which does not change with the balance
    if (billNumbers.length === 0 && Math.abs(balance - amount) <= 0.005) {
      const known = (o && 'po_id' in o) ? o : (s && s.detail ? s : null);
      if (known) return { allocations: [], refunds: [], po_id: known.po_id || '', po_number: known.po_number || '' };
    }
    return null;
  }

  /** Where a vendor payment's money went: [{ project, amount, via }] + pending (not resolvable yet). */
  function splitVendorPayment(p, needs) {
    const amount = num(p.bcy_amount ?? p.amount);
    const d = vendorPaymentDetail(p);
    const cfProject = projectName(p.cf_project_name_1_unformatted, p.cf_project_name_1);
    if (!d) { needs.payments.add(p.payment_id); return { splits: [], pending: amount, refunded: 0, po_number: '', cfProject }; }
    const acc = {};
    const add = (project, via, amt) => { const k = `${project}\u0000${via}`; acc[k] = (acc[k] || 0) + amt; };
    let applied = 0, pending = 0;
    for (const a of d.allocations || []) {
      applied += num(a.applied);
      const bp = billProjects(a.bill_id);
      if (bp.unknown) { pending += num(a.applied); needs.bills.add(a.bill_id); if (bp.po) needs.pos.add(bp.po); continue; }
      const tot = sum(bp.shares);
      for (const [n, v] of Object.entries(bp.shares)) add(n, bp.via, tot > 0 ? num(a.applied) * v / tot : 0);
    }
    const refunded = (d.refunds || []).reduce((s, r) => s + num(r.amount), 0);
    const advance  = amount - applied - refunded;
    let po_number = d.po_number || '';
    if (advance > 0.5) {
      let project = '', via = 'Advance';
      if (d.po_id) {
        const pi = poInfo(d.po_id);
        if (!pi.known) needs.pos.add(d.po_id);
        po_number = pi.po_number || po_number;
        if (pi.project) { project = pi.project; via = `Advance · PO ${po_number}`.trim(); }
      }
      if (!project && cfProject) { project = cfProject; via = 'Advance · Project Name-'; }
      add(project, via, advance);
    }
    const splits = Object.entries(acc).filter(([, v]) => Math.abs(v) >= 0.005)
      .map(([k, v]) => { const [project, via] = k.split('\u0000'); return { project, via, amount: r2(v) }; });
    return { splits, pending: r2(pending), refunded: r2(refunded), po_number, po_id: d.po_id || '', cfProject };
  }

  // ── Invoices ──
  const invTagById = {}, invTagByNum = {};
  for (const inv of invoiceCaches) {
    invTagById[inv.invoice_id] = trim(inv.inv_project);
    invTagByNum[inv.invoice_number] = trim(inv.inv_project);
  }
  for (const inv of liveInvoices || []) {
    invTagById[inv.invoice_id] = trim(inv.project_name);
    invTagByNum[inv.invoice_number] = trim(inv.project_name);
  }
  /** Invoice → { project, via } ; unknown invoice → { unknown: true }. */
  function invoiceProject(invId, invNum, custId, custName) {
    const tag = invId && invTagById[invId] !== undefined ? invTagById[invId]
      : invTagByNum[invNum] !== undefined ? invTagByNum[invNum] : undefined;
    if (tag === undefined) return { unknown: true };
    if (tag) return { project: tag, via: 'Invoice' };
    const sole = soleProject(custId, custName);
    return sole ? { project: sole, via: "Client's only project" } : { project: '', via: 'Invoice not tagged' };
  }

  // ── Customer payments ──
  const cpById = {};
  for (const p of cpStore?.payments || []) cpById[p.payment_id] = p;
  function customerPaymentAllocations(p) {
    const invs = splitList(p.invoice_numbers);
    const amount = num(p.bcy_amount ?? p.amount), unused = num(p.bcy_unused_amount ?? p.unused_amount);
    const refunded = num(p.bcy_refunded_amount);
    if (invs.length === 0) return { allocations: [], refunded };
    if (invs.length === 1 && refunded <= 0) {
      return { allocations: [{ invoice_id: '', invoice_number: invs[0], applied: amount - unused, tds: num(p.tax_amount_withheld) }], refunded };
    }
    const sig = customerPaymentSig(p);
    const o = ov.custpayments[p.payment_id];
    if (o && o.sig === sig) return { allocations: o.allocations, refunded: (o.refunds || []).reduce((s, r) => s + num(r.amount), 0) || refunded };
    const s = cpById[p.payment_id];
    if (s && s._sig === sig && s.allocations) return { allocations: s.allocations, refunded };
    return null;
  }
  function splitCustomerPayment(p, needs) {
    const amount = num(p.bcy_amount ?? p.amount);
    const d = customerPaymentAllocations(p);
    if (!d) { needs.custpayments.add(p.payment_id); return { splits: [], pending: amount, refunded: 0 }; }
    const acc = {};
    const add = (project, via, amt) => { const k = `${project}\u0000${via}`; acc[k] = (acc[k] || 0) + amt; };
    let applied = 0, pending = 0;
    for (const a of d.allocations) {
      applied += num(a.applied);
      const ip = invoiceProject(a.invoice_id, a.invoice_number, p.customer_id, p.customer_name);
      if (ip.unknown) { pending += num(a.applied); continue; }
      add(ip.project, ip.via, num(a.applied));
    }
    const pool = amount - applied - d.refunded;
    if (pool > 0.5) {
      const sole = soleProject(p.customer_id, p.customer_name);
      add(sole, sole ? "Advance · client's only project" : 'Advance · client has several projects', pool);
    }
    const splits = Object.entries(acc).filter(([, v]) => Math.abs(v) >= 0.005)
      .map(([k, v]) => { const [project, via] = k.split('\u0000'); return { project, via, amount: r2(v) }; });
    return { splits, pending: r2(pending), refunded: r2(d.refunded) };
  }

  function poBilled(po) {
    const st = low(po.billed_status);
    const total = num(po.total);
    if (st === 'billed') return { billed: total, known: true };
    if (st === 'to_be_billed' || !st) return { billed: 0, known: true };
    const o = ov.pos[po.purchaseorder_id];
    if (o && o.lmt === po.last_modified_time && o.billed != null) return { billed: o.billed, known: true };
    const s = vpStore?.po_billed?.[po.purchaseorder_id];
    if (s && s.lmt === po.last_modified_time && s.billed != null) return { billed: s.billed, known: true };
    return { billed: null, known: false };
  }

  return {
    projectName, soleProject, poInfo, billProjects, splitVendorPayment, splitCustomerPayment,
    invoiceProject, poBilled, overlay: ov,
  };
}

// ── Report builders: (ctx, live lists) → { rows, needs } ─────────────────────
// Each row carries `splits: [{ project, via, amount }]` ('' project = not tagged) and
// `pending` (the part whose project could not be read yet).

function vendorPaymentRows(ctx, payments, { advancesOnly = false } = {}) {
  const needs = newNeeds();
  const rows = [];
  for (const p of payments) {
    const rate     = num(p.exchange_rate) || 1;
    const amount   = num(p.bcy_amount ?? p.amount);
    const unused   = num(p.bcy_balance ?? (num(p.balance) * rate));
    if (advancesOnly && unused <= 0.5) continue;
    const sp = ctx.splitVendorPayment(p, needs);
    let splits = sp.splits, pending = sp.pending;
    if (advancesOnly) {
      // Only the unadjusted balance, tied the way an advance is (PO Number, else Project Name-)
      const adv = sp.splits.filter(s => s.via.startsWith('Advance'));
      const advTot = adv.reduce((s, x) => s + x.amount, 0);
      if (advTot > 0) {
        splits = adv.map(s => ({ ...s, amount: r2(unused * s.amount / advTot) }));
        pending = 0;
      } else if (needs.payments.has(p.payment_id)) {
        splits = []; pending = unused;                     // payment detail not read yet
      } else {
        splits = [{ project: sp.cfProject, via: sp.cfProject ? 'Advance · Project Name-' : 'Advance', amount: unused }];
        pending = 0;
      }
    }
    rows.push({
      id: p.payment_id, date: p.date || '', number: p.payment_number || '', vendor: p.vendor_name || '',
      mode: p.payment_mode || '', paid_through: p.paid_through_account_name || '', reference: p.reference_number || '',
      currency: p.currency_code || 'INR', bills: p.bill_numbers || '', po_number: sp.po_number || '',
      cf_project: sp.cfProject, amount: r2(amount), unused: r2(unused),
      refunded: advancesOnly ? 0 : sp.refunded,          // returned by the vendor — spent on no project
      applied: r2(amount - unused - (advancesOnly ? 0 : sp.refunded)),
      splits, pending,
    });
  }
  return { rows, needs };
}

function outstandingBillRows(ctx, bills, { today }) {
  const needs = newNeeds();
  const rows = [];
  for (const b of bills) {
    const rate = num(b.exchange_rate) || 1;
    const total = r2(num(b.total) * rate), balance = r2(num(b.balance) * rate);
    if (balance <= 0.005) continue;
    const bp = ctx.billProjects(b.bill_id, b.last_modified_time);
    let splits = [], pending = 0;
    if (bp.unknown) { needs.bills.add(b.bill_id); if (bp.po) needs.pos.add(bp.po); pending = balance; }
    else {
      const tot = sum(bp.shares);
      splits = Object.entries(bp.shares).filter(([, v]) => v > 0)
        .map(([project, v]) => ({ project, via: bp.via, amount: r2(tot > 0 ? balance * v / tot : 0), share: tot > 0 ? v / tot : 0 }));
      if (!splits.length) splits = [{ project: '', via: bp.via, amount: balance, share: 1 }];
    }
    const overdue = b.due_date && b.due_date < today ? daysBetween(b.due_date, today) : 0;
    rows.push({
      id: b.bill_id, date: b.date || '', due_date: b.due_date || '', number: b.bill_number || '', vendor: b.vendor_name || '',
      reference: b.reference_number || '', status: b.status || '', currency: b.currency_code || 'INR',
      total, paid: r2(total - balance), balance, days_overdue: overdue, splits, pending,
    });
  }
  return { rows, needs };
}

const PO_DRAFT    = new Set(['draft', 'pending_approval', 'approval_overdue', 'rejected']);
const PO_APPROVED = new Set(['open', 'approved', 'issued', 'received', 'to_be_received', 'to_be_billed', 'partially_billed', 'billed', 'billed_not_received', 'closed']);

function purchaseOrderRows(ctx, pos, { group, today }) {
  const needs = newNeeds();
  const rows = [];
  for (const po of pos) {
    const st = low(po.status);
    if (group === 'draft' && !PO_DRAFT.has(st)) continue;
    if (group === 'approved' && !PO_APPROVED.has(st)) continue;
    const project = ctx.projectName(po.cf_project_name_1_unformatted, po.cf_project_name_1);
    const total = num(po.total);
    const b = group === 'approved' ? ctx.poBilled(po) : { billed: null, known: true };
    if (!b.known) needs.pos.add(po.purchaseorder_id);
    rows.push({
      id: po.purchaseorder_id, date: po.date || '', number: po.purchaseorder_number || '', vendor: po.vendor_name || '',
      reference: po.reference_number || '', status: po.status || '', billed_status: po.billed_status || '',
      category: po.cf_project_category || '', sub_category: po.cf_project_sub_category || '',
      currency: po.currency_code || 'INR', total: r2(total),
      billed: b.billed == null ? null : r2(b.billed), to_bill: b.billed == null ? null : r2(Math.max(0, total - b.billed)),
      days: po.date ? daysBetween(po.date, today) : 0,
      splits: [{ project, via: project ? 'PO' : 'PO not tagged', amount: r2(total) }], pending: 0,
    });
  }
  return { rows, needs };
}

function invoiceRows(ctx, invoices, { today, drafts = false } = {}) {
  const needs = newNeeds();
  const rows = [];
  for (const inv of invoices) {
    const st = low(inv.status);
    if (st === 'void') continue;
    if (drafts ? st !== 'draft' : st === 'draft') continue;
    const rate = num(inv.exchange_rate) || 1;
    const total = r2(num(inv.total) * rate), balance = r2(num(inv.balance) * rate);
    const subTotal = r2(num(inv.sub_total) * rate);
    const ip = ctx.invoiceProject(inv.invoice_id, inv.invoice_number, inv.customer_id, inv.customer_name);
    const project = ip.unknown ? '' : ip.project;
    rows.push({
      id: inv.invoice_id, date: inv.date || '', due_date: inv.due_date || '', number: inv.invoice_number || '',
      customer: inv.customer_name || '', status: inv.status || '', reference: inv.reference_number || '',
      currency: inv.currency_code || 'INR', sub_total: subTotal, total, received: r2(total - balance), balance,
      days: inv.date ? daysBetween(inv.date, today) : 0,
      splits: [{ project, via: ip.via || 'Invoice', amount: total }], pending: 0,
    });
  }
  return { rows, needs };
}

function customerPaymentRows(ctx, payments) {
  const needs = newNeeds();
  const rows = [];
  for (const p of payments) {
    const amount = num(p.bcy_amount ?? p.amount);
    const unused = num(p.bcy_unused_amount ?? p.unused_amount);
    const sp = ctx.splitCustomerPayment(p, needs);
    rows.push({
      id: p.payment_id, date: p.date || '', number: p.payment_number || '', customer: p.customer_name || '',
      mode: p.payment_mode || '', reference: p.reference_number || '', invoices: p.invoice_numbers || '',
      amount: r2(amount), tds: r2(num(p.tax_amount_withheld)), unused: r2(unused),
      refunded: sp.refunded, applied: r2(amount - unused - sp.refunded),
      splits: sp.splits, pending: sp.pending,
    });
  }
  return { rows, needs };
}

/**
 * Keep the rows that touch `project` (a Zoho project name, UNTAGGED, or '' for all) and
 * add `projectAmount` — the part of the row that belongs to it.
 */
function filterRows(rows, project) {
  if (!project) return rows.map(r => ({ ...r, projectAmount: null }));
  const want = project === UNTAGGED ? null : low(project);
  const out = [];
  for (const r of rows) {
    let amt = 0, hit = false;
    for (const s of r.splits) {
      const isHit = want === null ? !s.project : low(s.project) === want;
      if (isHit) { amt += s.amount; hit = true; }
    }
    if (want === null && r.pending > 0) { hit = true; }
    if (hit) out.push({ ...r, projectAmount: r2(amt) });
  }
  return out;
}

// ── Top-up: fetch what the sync does not hold yet ─────────────────────────────
/**
 * Fetches up to `cap` detail records named in `needs` and stores what matters in the
 * overlay. Returns the number of Zoho calls made.
 */
async function topUp(overlay, needs, { zohoGet, orgId, cap = 60, gapMs = 450, livePaymentsById = {}, liveCustPaymentsById = {}, livePOById = {} }) {
  let calls = 0;
  const now = new Date().toISOString();
  const gap = async () => { if (calls > 0) await new Promise(r => setTimeout(r, gapMs)); };
  const fail = (e) => { if (String(e?.message || '').startsWith('ZOHO_DAILY_LIMIT')) throw e; };

  for (const id of needs.payments) {
    if (calls >= cap) break;
    await gap(); calls++;
    try {
      const vp = (await zohoGet(`/vendorpayments/${id}`, { organization_id: orgId })).vendorpayment || {};
      const cf = vp.custom_field_hash || {};
      const rate = num(vp.exchange_rate) || 1;
      const live = livePaymentsById[id];
      overlay.payments[id] = {
        sig: live ? vendorPaymentSig(live) : '',
        po_id: cf.cf_po_number_1_unformatted || '', po_number: cf.cf_po_number_1 || '',
        project_id: cf.cf_project_name_1_unformatted || '', project_name: trim(cf.cf_project_name_1),
        allocations: (vp.bills || []).map(b => ({
          bill_id: b.bill_id, bill_number: b.bill_number || '', bill_date: b.date || '',
          applied: r2(num(b.amount_applied) * rate), apply_date: b.apply_date || '',
        })),
        refunds: (vp.vendorpayment_refunds || []).map(r => ({ date: r.date || '', amount: num(r.amount_bcy) })),
        at: now,
      };
    } catch (e) { fail(e); }
  }
  for (const id of needs.custpayments) {
    if (calls >= cap) break;
    await gap(); calls++;
    try {
      const pm = (await zohoGet(`/customerpayments/${id}`, { organization_id: orgId })).payment || {};
      const rate = num(pm.exchange_rate) || 1;
      const live = liveCustPaymentsById[id];
      overlay.custpayments[id] = {
        sig: live ? customerPaymentSig(live) : '',
        allocations: (pm.invoices || []).map(i => ({
          invoice_id: i.invoice_id, invoice_number: i.invoice_number,
          applied: r2(num(i.amount_applied) * rate), tds: num(i.tax_amount_withheld),
        })),
        refunds: (pm.payment_refunds || []).map(r => ({ date: r.date || '', amount: num(r.amount_bcy) })),
        at: now,
      };
    } catch (e) { fail(e); }
  }
  for (const id of needs.bills) {
    if (calls >= cap) break;
    await gap(); calls++;
    try {
      const bill = (await zohoGet(`/bills/${id}`, { organization_id: orgId })).bill || {};
      const header = trim(bill.project_name || bill.custom_field_hash?.cf_project_formatted || bill.custom_field_hash?.cf_project);
      overlay.bills[id] = {
        lmt: bill.last_modified_time || '',
        lines: (bill.line_items || []).map(li => ({ project_name: trim(li.project_name || header), amount: num(li.item_total) })),
        po_ids: (bill.purchaseorder_ids || []).map(String),
        at: now,
      };
      for (const poId of overlay.bills[id].po_ids) if (!livePOById[poId]) needs.pos.add(poId);
    } catch (e) {
      fail(e);
      if (e?.response?.status === 404) overlay.bills[id] = { error: 'not_found', at: now };
    }
  }
  for (const id of needs.pos) {
    if (calls >= cap) break;
    await gap(); calls++;
    try {
      const po = (await zohoGet(`/purchaseorders/${id}`, { organization_id: orgId })).purchaseorder || {};
      const cf = po.custom_field_hash || {};
      overlay.pos[id] = {
        lmt: po.last_modified_time || '', po_number: po.purchaseorder_number || '',
        project_id: cf.cf_project_name_1_unformatted || '', project_name: trim(cf.cf_project_name_1),
        billed: r2((po.bills || []).reduce((s, b) => s + num(b.total), 0)), bill_count: (po.bills || []).length,
        at: now,
      };
    } catch (e) {
      fail(e);
      if (e?.response?.status === 404) overlay.pos[id] = { error: 'not_found', at: now };
    }
  }
  return calls;
}

/** Drop overlay entries the nightly sync now covers, and anything older than 120 days. */
function pruneOverlay(overlay, vpStore, cpStore) {
  const cutoff = new Date(Date.now() - 120 * 86400000).toISOString();
  const old = (e) => !e?.at || e.at < cutoff;
  const vpSig = {};
  for (const p of vpStore?.payments || []) vpSig[p.payment_id] = p._sig;
  for (const [id, e] of Object.entries(overlay.payments)) if (old(e) || (vpSig[id] && vpSig[id] === e.sig)) delete overlay.payments[id];
  const cpSig = {};
  for (const p of cpStore?.payments || []) if (p.allocations) cpSig[p.payment_id] = p._sig;
  for (const [id, e] of Object.entries(overlay.custpayments)) if (old(e) || (cpSig[id] && cpSig[id] === e.sig)) delete overlay.custpayments[id];
  for (const [id, e] of Object.entries(overlay.bills)) {
    const d = vpStore?.bill_details?.[id];
    if (old(e) || (d && d.lmt === e.lmt && Array.isArray(d.po_ids))) delete overlay.bills[id];
  }
  for (const [id, e] of Object.entries(overlay.pos)) if (old(e)) delete overlay.pos[id];
  return overlay;
}

module.exports = {
  OVERLAY_KEY, UNTAGGED,
  emptyOverlay, createContext, newNeeds, needCount,
  vendorPaymentRows, outstandingBillRows, purchaseOrderRows, invoiceRows, customerPaymentRows,
  filterRows, topUp, pruneOverlay,
  vendorPaymentSig, customerPaymentSig,
};
