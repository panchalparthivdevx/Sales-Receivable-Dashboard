/**
 * TDS → Returns and Challans: a challan paid against transactions of the TDS working (lib/tdsWorking.js).
 *
 * The team selects transactions of the working — whole sections ("pay in full") or single transactions ("pay partly") — and records the
 * challan that paid them: Challan Amount, Date of Deposit, BSR Code, Challan No. and the challan copy (all compulsory). The selection is
 * checked against the working as the server computes it at that moment (the amounts are the server's, never the browser's), and a
 * transaction can be on one active challan only. The challan keeps a copy of each paid row (date, section, document, vendor, TDS), so a
 * later change in Zoho is shown as a difference instead of silently rewriting what was paid. A wrong challan is cancelled with a reason
 * (kept, never deleted); its transactions become payable again.
 *
 * Challan amount vs selected TDS: the challan may be more (interest, late fee, other — shown as the difference) and may be less only by
 * rounding: up to ₹1 per selected section (TDS is paid in whole rupees per section).
 *
 * Store: <sp>_tdsw_challans_<entity> = { challans: [...] }.
 */

'use strict';

const U = require('./util');

const KEY = (sp, entityId) => `${sp}_tdsw_challans_${entityId}`;
const EMPTY = () => ({ challans: [] });
const MAX_ROWS = 5000;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

/** row key → { challan, paid } for the active challans */
function index(doc) {
  const m = new Map();
  for (const c of (doc && doc.challans) || []) if (c.status === 'active') for (const r of c.rows) m.set(r.key, { challan: c, paid: r });
  return m;
}
const view = c => ({ id: c.id, amount: c.amount, deposit_date: c.deposit_date, bsr_code: c.bsr_code, challan_no: c.challan_no });

/**
 * Record a challan. input: { keys, amount, deposit_date, bsr_code, challan_no, file_id, fy, period:{kind,from,to} };
 * rows = the working's rows now (for this company and period). Throws 400 / 409 with a plain message.
 */
function create(doc, input, { rows, entityId, actor, today }) {
  const errors = [];
  const keys = Array.isArray(input.keys) ? [...new Set(input.keys.map(String))] : [];
  if (!keys.length) throw U.httpError(400, 'Select at least one section or transaction to pay');
  if (keys.length > MAX_ROWS) throw U.httpError(400, `At most ${MAX_ROWS} transactions on one challan`);
  const byKey = new Map(rows.map(r => [r.key, r]));
  const missing = keys.filter(k => !byKey.has(k));
  if (missing.length) throw U.httpError(400, `${missing.length} selected transaction(s) are no longer in the working for this period — reload the page and select again`);
  const paid = index(doc);
  const taken = keys.filter(k => paid.has(k));
  if (taken.length) {
    const c = paid.get(taken[0]).challan;
    throw U.httpError(409, `${taken.length} selected transaction(s) are already paid by challan ${c.challan_no} (BSR ${c.bsr_code}, ${c.deposit_date}) — they cannot be paid twice`);
  }
  const sel = keys.map(k => byKey.get(k));
  const selected = r2(sel.reduce((s, r) => s + r.tds, 0));
  if (selected <= 0) throw U.httpError(400, 'The selected transactions add up to no TDS (vendor credits cancel the bills) — select the bills to pay');
  const sections = [...U.groupBy(sel, r => r.section || '—')].map(([section, list]) => ({ section, count: list.length, tds: r2(list.reduce((s, r) => s + r.tds, 0)) })).sort((a, b) => a.section.localeCompare(b.section));

  const amount = Number(input.amount);
  const deposit = String(input.deposit_date || '').trim();
  const bsr = String(input.bsr_code || '').trim();
  const no = String(input.challan_no || '').trim();
  const fileId = String(input.file_id || '').trim();
  if (!Number.isFinite(amount) || amount <= 0) errors.push('Challan Amount is compulsory');
  else if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) errors.push('Challan Amount can have at most 2 decimals');
  if (!deposit) errors.push('Date of Deposit is compulsory');
  else if (!U.isDate(deposit)) errors.push('Date of Deposit is not a valid date');
  else if (deposit > today) errors.push('Date of Deposit cannot be in the future');
  else if (U.validFy(input.fy) && deposit < U.fyBounds(input.fy).start) errors.push(`Date of Deposit is before FY ${input.fy} starts`);
  if (!bsr) errors.push('BSR Code is compulsory'); else if (!/^\d{7}$/.test(bsr)) errors.push('BSR Code must be 7 digits');
  if (!no) errors.push('Challan No. is compulsory'); else if (!/^\d{1,5}$/.test(no)) errors.push('Challan No. (challan serial number) must be up to 5 digits');
  if (!fileId) errors.push('Attach the challan (compulsory)');
  if (errors.length) throw Object.assign(U.httpError(400, errors.join('. ')), { errors });
  const shortfall = r2(selected - amount);
  if (shortfall > sections.length) {
    throw U.httpError(400, `The Challan Amount ${inr(amount)} is less than the TDS selected ${inr(selected)} — select fewer transactions (pay partly) or check the amount`);
  }
  const dupe = doc.challans.find(c => c.status === 'active' && c.bsr_code === bsr && c.challan_no === no && c.deposit_date === deposit);
  if (dupe) throw U.httpError(409, `Challan ${no} (BSR ${bsr}, ${deposit}) is already recorded`);

  const now = U.nowIso();
  const c = {
    id: U.uid('TC-'), entity_id: entityId, fy: String(input.fy || ''), period: { kind: String(input.period?.kind || ''), from: String(input.period?.from || ''), to: String(input.period?.to || '') },
    amount: r2(amount), deposit_date: deposit, bsr_code: bsr, challan_no: no, file_id: fileId,
    selected_total: selected, difference: r2(amount - selected), sections,
    rows: sel.map(r => ({ key: r.key, date: r.date, section: r.section, type: r.type, number: r.number, vendor_name: r.vendor_name, pan: r.pan, tds: r.tds })),
    status: 'active', created_by: actor.name, created_by_id: actor.id, created_at: now,
  };
  doc.challans.push(c);
  return c;
}

function cancel(doc, id, reason, actor) {
  const c = doc.challans.find(x => x.id === id);
  if (!c) throw U.httpError(404, 'Challan not found');
  if (c.status !== 'active') throw U.httpError(400, 'This challan is already cancelled');
  const why = String(reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
  if (why.length < 5) throw U.httpError(400, 'Say why the challan is cancelled (at least 5 characters)');
  Object.assign(c, { status: 'cancelled', cancelled_by: actor.name, cancelled_by_id: actor.id, cancelled_at: U.nowIso(), cancel_reason: why });
  return c;
}

/** Does an active challan with its copy pay a transaction dated in this month (YYYY-MM)? — for closing the monthly TDS deposit task */
const coversMonth = (doc, month) => ((doc && doc.challans) || []).some(c => c.status === 'active' && c.file_id && c.rows.some(r => String(r.date).startsWith(month)));

const inr = n => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

module.exports = { KEY, EMPTY, index, view, create, cancel, coversMonth };
