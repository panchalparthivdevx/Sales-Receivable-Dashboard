/**
 * Payment Request — purchase-order arithmetic. Pure functions (no Zoho, no store): the same inputs always give the same answer.
 *
 * Amount already settled against a PO (all in paise, verified against live Zoho data on 1 Jan 2027):
 *   + for every bill linked to the PO (the PO's own "bills" list; void and draft bills left out):
 *         (bill total − bill balance) + TDS deducted on the bill
 *     Zoho's bill total is NET of TDS (bill list field tds_total holds the TDS), so a fully paid bill counts at its gross value
 *     and the TDS already deducted counts as settled even while the rest is unpaid. Payments, vendor credits and advances
 *     applied to the bill all show in its balance, so each of them is counted once, here.
 *     A bill linked to several POs counts only the part belonging to this PO (share from the bill's line items, see allocate()).
 *   + advances paid against the PO that are NOT yet applied to any bill (applied parts are already inside the bills above):
 *         Zoho's own PO advance (fcy_total_advance_unused) and vendor payments whose "Purchase Order No." field points at
 *         this PO (their unused balance). A payment counted as Zoho's own PO advance is not counted again.
 *   Outstanding = PO total − settled  (never below zero; more settled than the PO total is flagged)
 *
 * Reserved by other payment requests (never counted twice):
 *   requests waiting for approval (or returned for correction) reserve their full amount;
 *   approved requests reserve their amount until Zoho shows it paid: the rise in the PO's settled amount since the earliest of
 *   their final approvals is set against them in approval order, so a payment recorded in Zoho lowers the reservation by the
 *   same amount it lowers the outstanding.
 */

'use strict';

const { p0, toP } = require('./util');

// Approved purchase orders, in whatever state of billing / receiving Zoho shows them. Everything else is not payable here.
const ELIGIBLE = new Set(['approved', 'open', 'issued', 'partially_billed', 'billed', 'closed', 'accepted', 'signed', 'received', 'partially_received',
  'received_not_billed', 'billed_not_received', 'to_be_received', 'to_be_billed', 'in_transit', 'manually_received', 'drop_shipped']);
const NOT_ELIGIBLE_TEXT = { draft: 'Draft', pending_approval: 'Pending approval', approval_overdue: 'Approval overdue', rejected: 'Rejected', cancelled: 'Cancelled', void: 'Void',
  pending_signature: 'Pending signature', cancelled_by_vendor: 'Cancelled by vendor', cancelled_by_user: 'Cancelled' };
const isEligible = status => ELIGIBLE.has(String(status || '').toLowerCase());

/** The project a PO is tagged with: Zoho lookup "Project_Details" (cf_project_test) first, else the "Project Name/Location" dropdown */
function projectOf(po) {
  const get = k => {
    if (po[k] !== undefined && po[k] !== null && po[k] !== '') return po[k];
    const h = po.custom_field_hash || {};
    if (h[k] !== undefined && h[k] !== '') return h[k];
    const cf = (po.custom_fields || []).find(f => f.api_name === k.replace(/_unformatted$/, ''));
    if (!cf) return '';
    return /_unformatted$/.test(k) ? (cf.value ?? '') : (cf.value_formatted ?? cf.value ?? '');
  };
  const id = String(get('cf_project_test_unformatted') || '').trim();
  const name = String(get('cf_project_test') || get('cf_project') || '').trim();
  if (id && /^\d+$/.test(id)) return { key: `id:${id}`, id, name: name || id };
  if (name) return { key: `name:${name.toLowerCase()}`, id: '', name };
  return { key: '__none__', id: '', name: 'Not tagged to a project' };
}

/** A PO list row → what the pickers need */
function slim(po) {
  const pr = projectOf(po);
  return {
    id: String(po.purchaseorder_id), no: po.purchaseorder_number || '', date: po.date || '', vendor_id: String(po.vendor_id || ''), vendor_name: po.vendor_name || '',
    status: String(po.status || '').toLowerCase(), branch_id: String(po.branch_id || po.location_id || ''), branch_name: po.branch_name || po.location_name || '',
    project_key: pr.key, project_id: pr.id, project: pr.name, total: p0(po.total), lmt: po.last_modified_time || '',
  };
}

/**
 * Shares of bills that belong to more than one PO: billId → { poId: share 0..1 } from the bill's line items (each line's
 * purchaseorder_item_id names the PO line it was billed from). Returns null for a bill whose lines say nothing about POs.
 */
function allocate(billDetail, poLineOwner) {
  const lines = billDetail.line_items || [];
  const byPo = {};
  let all = 0, mapped = 0;
  for (const l of lines) {
    const v = p0(l.item_total) + (l.line_item_taxes || []).reduce((a, t) => a + p0(t.tax_amount), 0);
    all += v;
    const owner = l.purchaseorder_item_id && poLineOwner.get(String(l.purchaseorder_item_id));
    if (owner) { byPo[owner] = (byPo[owner] || 0) + v; mapped += v; }
  }
  if (!all || !mapped) return null;
  const out = {};
  for (const [po, v] of Object.entries(byPo)) out[po] = v / all;
  return out;
}

/**
 * One PO's figures. detail = Zoho PO detail; billsById = bill id → bill list row (total, balance, tds_total, status);
 * payments = vendor payments (list rows); shares = billId → { poId: share } | null (unknown split); sharedBills = Set of bill ids
 * that belong to more than one PO.
 */
function computePo(detail, { billsById = new Map(), payments = [], shares = {}, sharedBills = new Set() } = {}) {
  const flags = [];
  const id = String(detail.purchaseorder_id);
  const total = p0(detail.total), gst = p0(detail.tax_total);
  // TDS on the PO itself: Zoho then shows the PO total net of it, while bills are settled at their gross value
  const poTds = (detail.line_items || []).reduce((a, l) => a + p0(l.tds_tax_amount), 0) + p0(detail.tds_amount);
  if (poTds) flags.push({ code: 'po_tds', text: `TDS of ₹${(poTds / 100).toFixed(2)} is applied on the PO in Zoho; the PO value is taken before TDS.` });
  const gross = total + poTds;
  const bills = [];
  let settledBills = 0;
  for (const b of detail.bills || []) {
    const st = String(b.status || '').toLowerCase();
    if (st === 'void' || st === 'draft') continue;
    const bl = billsById.get(String(b.bill_id));
    const btotal = p0(bl ? bl.total : b.total), bal = p0(bl ? bl.balance : b.balance);
    let tds = bl ? p0(bl.tds_total) : 0;
    if (!bl) flags.push({ code: 'tds_unknown', text: `Bill ${b.bill_number || b.bill_id}: not found in the vendor's bill list, so its TDS is not known (counted as nil).` });
    let share = 1;
    if (sharedBills.has(String(b.bill_id))) {
      const sh = shares[String(b.bill_id)];
      if (sh && sh[id] !== undefined) share = sh[id];
      else flags.push({ code: 'shared_bill', text: `Bill ${b.bill_number || b.bill_id} is linked to more than one PO and Zoho does not show how much belongs to each; its full settled amount is counted against this PO (the safe side) — Accounts to confirm.` });
    }
    const settled = Math.round(((btotal - bal) + tds) * share);
    settledBills += settled;
    bills.push({ id: String(b.bill_id), no: b.bill_number || '', date: b.date || '', status: st, total: btotal, balance: bal, tds, gross: btotal + tds, share, settled });
  }
  // Advances not yet applied to a bill
  const nativeUnused = p0(detail.fcy_total_advance_unused);
  const cf = payments.filter(p => String(p.cf_purchase_order_no_unformatted || '') === id && (!p.purchaseorder_number || p.purchaseorder_number !== detail.purchaseorder_number) && String(p.status || '').toLowerCase() !== 'void');
  const cfUnused = cf.reduce((a, p) => a + Math.max(0, p0(p.balance)), 0);
  const advances = cf.filter(p => p0(p.balance) > 0).map(p => ({ id: String(p.payment_id), no: p.payment_number || '', date: p.date || '', amount: p0(p.amount), unused: p0(p.balance) }));
  const settled = settledBills + nativeUnused + cfUnused;
  if (settled > gross) flags.push({ code: 'over_settled', text: `More has been settled (₹${(settled / 100).toFixed(2)}) than the PO value (₹${(gross / 100).toFixed(2)}).` });
  const billed = bills.reduce((a, b) => a + Math.round(b.gross * b.share), 0);
  const st = String(detail.status || '').toLowerCase();
  if ((st === 'billed' || st === 'closed') && billed < gross && Math.max(0, gross - settled) > 0) flags.push({ code: 'fully_billed', text: `Zoho shows this PO as fully billed / closed, but its bills (₹${(billed / 100).toFixed(2)}) are less than the PO value — check before paying the remainder.` });
  const pr = projectOf(detail);
  return {
    id, no: detail.purchaseorder_number || '', date: detail.date || '', status: st, eligible: isEligible(st), branch_id: String(detail.branch_id || ''), branch_name: detail.branch_name || '',
    project_key: pr.key, project: pr.name, vendor_id: String(detail.vendor_id || ''),
    basic: gross - gst, gst, total: gross, zoho_total: total, po_tds: poTds, bills, billed, advances, advance_unused: nativeUnused + cfUnused,
    settled, outstanding: Math.max(0, gross - settled), flags,
  };
}

const PENDING = new Set(['pending_l2', 'pending_l3', 'pending_l4', 'returned']);

/**
 * What other payment requests hold on one PO. requests = all requests; settledNow = the PO's settled amount now (paise);
 * excludeId = the request being checked. → { reserved, items: [{ id, number, status, amount, covered }] }
 */
function reservations(poId, requests, settledNow, excludeId = null) {
  const items = [];
  let reserved = 0;
  const approved = [];
  for (const r of requests) {
    if (r.id === excludeId) continue;
    for (const l of r.lines || []) {
      if (String(l.po_id) !== String(poId)) continue;
      if (PENDING.has(r.status)) { reserved += l.requested; items.push({ id: r.id, number: r.number, status: r.status, amount: l.requested, covered: 0 }); }
      else if (r.status === 'approved') approved.push({ r, l });
    }
  }
  if (approved.length) {
    approved.sort((a, b) => String(a.r.approvals?.l4?.at || '').localeCompare(String(b.r.approvals?.l4?.at || '')));
    const base = Math.min(...approved.map(x => (Number.isFinite(x.l.settled_at_approval) ? x.l.settled_at_approval : settledNow)));
    let rise = Math.max(0, settledNow - base);
    for (const { r, l } of approved) {
      const covered = Math.min(l.requested, rise);
      rise -= covered;
      reserved += l.requested - covered;
      items.push({ id: r.id, number: r.number, status: r.status, amount: l.requested - covered, covered });
    }
  }
  return { reserved, items };
}

/** Typed amount in RUPEES (text or number, "1,23,456.78") → paise, or an error text */
function parseAmount(v, label = 'Amount') {
  if (v === '' || v === null || v === undefined) return { error: `${label} is required` };
  if (typeof v === 'string' && /\.\d{3,}\s*$/.test(v.replace(/,/g, ''))) return { error: `${label} can have at most two decimals (paise)` };
  const p = toP(v);
  if (p === null || !Number.isFinite(p)) return { error: `${label} is not a valid amount` };
  if (p < 0) return { error: `${label} cannot be negative` };
  return { p };
}

module.exports = { ELIGIBLE, NOT_ELIGIBLE_TEXT, isEligible, projectOf, slim, allocate, computePo, reservations, parseAmount, PENDING };
