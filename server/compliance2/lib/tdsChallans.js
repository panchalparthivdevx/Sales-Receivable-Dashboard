/**
 * TDS → Returns and Challans: a challan paid against transactions of the TDS working (lib/tdsWorking.js).
 *
 * The team selects transactions of the working — whole sections ("pay in full") or single transactions ("pay partly") — and records the
 * challan that paid them: Challan Amount, Date of Deposit, BSR Code, Challan No. and the challan copy (all compulsory). The selection is
 * checked against the working as the server computes it at that moment (the amounts are the server's, never the browser's), and a
 * transaction's TDS can be on one active challan only. The challan keeps a copy of each paid row (date, section, document, vendor, TDS),
 * so a later change in Zoho is shown as a difference instead of silently rewriting what was paid. A wrong challan is cancelled with a
 * reason (kept, never deleted); its transactions become payable again.
 *
 * Interest for late payment (section 201(1A)): TDS deducted in a month is due by the 7th of the next month (deducted in March: by
 * 30 April). Paid after that, interest is 1.5% per month or part of a month from the month of deduction to the month of payment, both
 * counted in full — deducted in April and paid on 8 June = April, May, June = 3 months = 4.5%. The date of deduction is the working's
 * date (the date Zoho booked the document, which its TDS ledger follows). Unpaid TDS counts interest up to today.
 *   The team pays TDS and interest on SEPARATE challans (input.kind): a 'tds' challan pays only the TDS — the interest of its late
 *   transactions stays due — and an 'interest' challan pays only the interest of transactions whose TDS is already paid. Without a kind
 *   (older clients) one challan may carry both, as below.
 *   On a challan, each section's interest is entered as the Income Tax portal shows it (the calculated figure is the default; the portal
 *   is sometimes lower) and it is spread over that section's transactions in proportion to their calculated interest. Or the interest is
 *   left "to be paid later": the transactions stay "interest due" and a later challan can pay just their interest (interest-only rows,
 *   tds 0). A transaction's interest is settled by one active challan only.
 *
 * Challan amount vs selected TDS + interest: the challan may be more (late fee, other — shown as the difference) and may be less only
 * by rounding: up to ₹1 per selected section for TDS and ₹1 per section for interest (paid in whole rupees).
 *
 * Store: <sp>_tdsw_challans_<entity> = { challans: [...] }.
 */

'use strict';

const U = require('./util');

const KEY = (sp, entityId) => `${sp}_tdsw_challans_${entityId}`;
const EMPTY = () => ({ challans: [] });
const MAX_ROWS = 5000;
const RATE = 1.5;                                    // % per month or part of a month
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

// ── Interest ──────────────────────────────────────────────────────────────────
/** The last day to deposit TDS deducted on this date: the 7th of the next month; for March, 30 April */
function dueDate(date) {
  const y = +String(date).slice(0, 4), m = +String(date).slice(5, 7);
  if (m === 3) return `${y}-04-30`;
  const [ny, nm] = U.addMonths(y, m, 1);
  return U.ymd(ny, nm, 7);
}
/**
 * Interest on TDS deducted on `date` and paid (or counted) on `upto`: { due, months, rate, amount }. Late = paid after the due date; the
 * months then run from the month of deduction to the month of payment, both in full.
 */
function interest(date, tds, upto) {
  const due = dueDate(date);
  if (!U.isDate(String(date)) || !U.isDate(String(upto)) || upto <= due) return { due, months: 0, rate: 0, amount: 0 };
  const months = (+upto.slice(0, 4) - +date.slice(0, 4)) * 12 + (+upto.slice(5, 7) - +date.slice(5, 7)) + 1;
  const rate = r2(months * RATE);
  return { due, months, rate, amount: r2((Number(tds) || 0) * rate / 100) };
}

// ── Indexes over the active challans ─────────────────────────────────────────
/** The rows a challan paid: those submitted with it and those adjusted later against its excess (active adjustments only) */
const paidRows = c => [...c.rows, ...(c.adjustments || []).filter(a => a.status === 'active').flatMap(a => a.rows)];
/** row key → { challan, paid } — the challan that paid the transaction's TDS */
function index(doc) {
  const m = new Map();
  for (const c of (doc && doc.challans) || []) if (c.status === 'active') for (const r of paidRows(c)) if (!r.interest_only) m.set(r.key, { challan: c, paid: r });
  return m;
}
/** row key → { challan, paid } — the challan that settled the transaction's interest (with its TDS, or interest only) */
function interestIndex(doc) {
  const m = new Map();
  for (const c of (doc && doc.challans) || []) if (c.status === 'active') for (const r of paidRows(c)) if (r.interest_paid) m.set(r.key, { challan: c, paid: r });
  return m;
}

// ── Excess on a TDS challan, adjusted against later transactions ─────────────
// A TDS challan paid for more than its transactions' TDS (Challan Amount − TDS − interest) has an excess. Transactions not paid yet can
// be adjusted against it instead of a new challan: they become paid by that challan (its Date of Deposit, BSR Code, Challan No.), so
// interest — if any — is worked out to its Date of Deposit and paid on an interest challan. Only within the challan's financial year;
// an interest challan's excess never pays TDS. Each adjustment is kept (who, when, which transactions); undoing one needs a reason.
const isTdsChallan = c => c.kind !== 'interest' && !c.interest_only;
const activeAdj = c => (c.adjustments || []).filter(a => a.status === 'active');
function excessOf(c) {
  if (!c || c.status !== 'active' || !isTdsChallan(c)) return 0;
  return r2(c.amount - (c.selected_total || 0) - (c.interest_total || 0) - activeAdj(c).reduce((s, a) => s + a.tds, 0));
}

/** Adjust transactions (input.keys, from the working's rows now) against the excess of challan `id`. Throws 400 / 404 / 409. */
function adjust(doc, id, input, { rows, actor }) {
  const c = doc.challans.find(x => x.id === id);
  if (!c) throw U.httpError(404, 'Challan not found');
  if (c.status !== 'active') throw U.httpError(400, `Challan ${c.challan_no} is cancelled — its excess cannot be used`);
  if (!isTdsChallan(c)) throw U.httpError(400, `Challan ${c.challan_no} is an interest challan — its excess cannot pay TDS`);
  if (input.fy && c.fy && String(input.fy) !== c.fy) throw U.httpError(400, `Challan ${c.challan_no} is of FY ${c.fy} — its excess can pay only that year's TDS`);
  const keys = Array.isArray(input.keys) ? [...new Set(input.keys.map(String))] : [];
  if (!keys.length) throw U.httpError(400, 'Select at least one transaction to adjust');
  if (keys.length > MAX_ROWS) throw U.httpError(400, `At most ${MAX_ROWS} transactions at once`);
  const byKey = new Map(rows.map(r => [r.key, r]));
  const missing = keys.filter(k => !byKey.has(k));
  if (missing.length) throw U.httpError(400, `${missing.length} selected transaction(s) are no longer in the working for this period — reload the page and select again`);
  const paid = index(doc);
  const taken = keys.filter(k => paid.has(k));
  if (taken.length) { const p = paid.get(taken[0]).challan; throw U.httpError(409, `${taken.length} selected transaction(s) are already paid by challan ${p.challan_no} (${p.deposit_date}) — they cannot be paid twice`); }
  const sel = keys.map(k => byKey.get(k));
  const total = r2(sel.reduce((s, r) => s + r.tds, 0));
  if (total <= 0) throw U.httpError(400, 'The selected transactions add up to no TDS (vendor credits cancel the bills) — select the bills to adjust');
  const excess = excessOf(c);
  if (excess <= 0) throw U.httpError(400, `Challan ${c.challan_no} has no excess left`);
  if (r2(total - excess) > 1) throw U.httpError(400, `The selected TDS ${inr(total)} is more than the excess ${inr(excess)} left on challan ${c.challan_no} — adjust fewer transactions and put the rest on a new challan`);
  const a = {
    id: U.uid('TA-'), status: 'active', tds: total, excess_before: excess,
    sections: [...U.groupBy(sel, r => r.section || '—')].map(([section, list]) => ({ section, count: list.length, tds: r2(list.reduce((s, r) => s + r.tds, 0)) })).sort((x, y) => x.section.localeCompare(y.section)),
    by: actor.name, by_id: actor.id, at: U.nowIso(), rows: [],
  };
  a.rows = sel.map(r => {
    const i = interest(r.date, r.tds, c.deposit_date);
    return { key: r.key, date: r.date, section: r.section, type: r.type, number: r.number, vendor_name: r.vendor_name, pan: r.pan, tds: r.tds, adjustment_id: a.id,
      interest_calc: i.amount, interest_months: i.months, interest_rate: i.rate, interest: 0, interest_paid: !i.months };
  });
  c.adjustments = c.adjustments || [];
  c.adjustments.push(a);
  return { challan: c, adjustment: a };
}

function cancelAdjustment(doc, id, adjId, reason, actor) {
  const c = doc.challans.find(x => x.id === id);
  if (!c) throw U.httpError(404, 'Challan not found');
  if (c.status !== 'active') throw U.httpError(400, `Challan ${c.challan_no} is cancelled — its adjustments no longer count`);
  const a = (c.adjustments || []).find(x => x.id === adjId);
  if (!a) throw U.httpError(404, 'Adjustment not found');
  if (a.status !== 'active') throw U.httpError(400, 'This adjustment is already undone');
  const why = String(reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
  if (why.length < 5) throw U.httpError(400, 'Say why the adjustment is undone (at least 5 characters)');
  const mine = new Set(a.rows.map(r => r.key));
  const dep = doc.challans.find(x => x.status === 'active' && x.rows.some(r => r.interest_only && mine.has(r.key)));
  if (dep) throw U.httpError(409, `Challan ${dep.challan_no} (${dep.deposit_date}) paid the interest of transactions in this adjustment — cancel that one first`);
  Object.assign(a, { status: 'cancelled', cancelled_by: actor.name, cancelled_by_id: actor.id, cancelled_at: U.nowIso(), cancel_reason: why });
  return { challan: c, adjustment: a };
}

/** The challan list's figures: TDS paid (with adjustments), excess left, adjustments (without their rows), transactions, months */
function summary(c) {
  const all = paidRows(c);
  const adjusted = r2(activeAdj(c).reduce((s, a) => s + a.tds, 0));
  return {
    tds_paid: r2((c.selected_total || 0) + adjusted), adjusted_total: adjusted, excess: excessOf(c), excess_usable: isTdsChallan(c),
    adjustments: (c.adjustments || []).map(a => ({ id: a.id, status: a.status, tds: a.tds, count: a.rows.length, sections: a.sections, excess_before: a.excess_before, by: a.by, at: a.at,
      months: [...new Set(a.rows.map(r => String(r.date).slice(0, 7)))].sort(), cancelled_by: a.cancelled_by, cancelled_at: a.cancelled_at, cancel_reason: a.cancel_reason })),
    transactions: (c.status === 'active' ? all : c.rows).length, months: [...new Set((c.status === 'active' ? all : c.rows).map(r => String(r.date).slice(0, 7)))].sort(),
  };
}
const view = c => ({ id: c.id, amount: c.amount, deposit_date: c.deposit_date, bsr_code: c.bsr_code, challan_no: c.challan_no });

/** The interest of a transaction whose TDS a challan paid — as calculated when the challan was recorded (older challans: now) */
function paidCalc(p) {
  const r = p.paid;
  if (r.interest_calc !== undefined) return { due: dueDate(r.date), months: r.interest_months || 0, rate: r.interest_rate || 0, amount: r.interest_calc };
  return interest(r.date, r.tds, p.challan.deposit_date);
}

/**
 * A working row's interest, for the Returns and Challans tab:
 *   { base, from, due, upto, basis: 'deposit' | 'today', months, rate, amount, status, paid, paid_on }
 * status: 'not_due' (unpaid, still in time) · 'accruing' (unpaid and late — counted till today) · 'none' (TDS paid in time) ·
 *         'due' (TDS paid late, interest not paid yet) · 'paid' (interest paid on a challan; `paid` = as per the Income Tax portal).
 */
function rowInterest(row, tdsIdx, intIdx, today) {
  const p = tdsIdx.get(row.key);
  if (!p) {
    const i = interest(row.date, row.tds, today);
    return { base: row.tds, from: row.date, due: i.due, upto: today, basis: 'today', months: i.months, rate: i.rate, amount: i.amount, status: i.months ? 'accruing' : 'not_due', paid: null, paid_on: null };
  }
  const i = paidCalc(p);
  const out = { base: p.paid.tds, from: p.paid.date, due: i.due, upto: p.challan.deposit_date, basis: 'deposit', months: i.months, rate: i.rate, amount: i.amount, status: 'none', paid: null, paid_on: null };
  if (!i.months) return out;
  const s = p.paid.interest_paid ? p : intIdx.get(row.key);
  if (s) return { ...out, status: 'paid', paid: r2(s.paid.interest), paid_on: view(s.challan) };
  return { ...out, status: 'due' };
}

/** Spread `total` over items in proportion to their weights (signed), to the paisa, so the parts add up to `total` exactly */
function spread(total, weights) {
  const sumW = weights.reduce((s, w) => s + w, 0);
  if (!weights.length || !sumW) return weights.map(() => 0);
  const paise = Math.round(total * 100);
  const raw = weights.map(w => (paise * w) / sumW);
  const out = raw.map(Math.floor);
  let left = paise - out.reduce((s, x) => s + x, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]] += 1;
  return out.map(x => x / 100);
}

/**
 * Record a challan. input: { keys, amount, deposit_date, bsr_code, challan_no, file_id, fy, period:{kind,from,to},
 *   interest: { <section>: { mode: 'now' | 'later', amount } } } — amount = the interest as per the Income Tax portal (default: calculated).
 * rows = the working's rows now (for this company and period). Throws 400 / 409 with a plain message.
 */
function create(doc, input, { rows, entityId, actor, today }) {
  const errors = [];
  const kind = input.kind === 'tds' || input.kind === 'interest' ? input.kind : '';   // '' = older clients: TDS and interest together
  const keys = Array.isArray(input.keys) ? [...new Set(input.keys.map(String))] : [];
  if (!keys.length) throw U.httpError(400, 'Select at least one section or transaction to pay');
  if (keys.length > MAX_ROWS) throw U.httpError(400, `At most ${MAX_ROWS} transactions on one challan`);
  const byKey = new Map(rows.map(r => [r.key, r]));
  const missing = keys.filter(k => !byKey.has(k));
  if (missing.length) throw U.httpError(400, `${missing.length} selected transaction(s) are no longer in the working for this period — reload the page and select again`);
  const paid = index(doc), settled = interestIndex(doc);
  const tdsRows = [], intRows = [], taken = [];
  for (const k of keys) {
    const p = paid.get(k);
    if (!p) tdsRows.push(byKey.get(k));
    else if (paidCalc(p).months && !p.paid.interest_paid && !settled.has(k)) intRows.push({ row: byKey.get(k), p });
    else taken.push(k);
  }
  if (taken.length) {
    const c = paid.get(taken[0]).challan;
    throw U.httpError(409, `${taken.length} selected transaction(s) are already paid by challan ${c.challan_no} (BSR ${c.bsr_code}, ${c.deposit_date})${taken.length === keys.length && !tdsRows.length ? ' with their interest' : ''} — they cannot be paid twice`);
  }
  if (kind === 'tds' && intRows.length) throw U.httpError(400, `The TDS of ${intRows.length} selected transaction(s) is already paid — pay their interest with "Submit Interest challan"`);
  if (kind === 'interest' && tdsRows.length) throw U.httpError(400, `The TDS of ${tdsRows.length} selected transaction(s) is not paid yet — submit their TDS challan first (their interest is worked out from its Date of Deposit)`);
  const tdsTotal = r2(tdsRows.reduce((s, r) => s + r.tds, 0));
  if (tdsRows.length && tdsTotal <= 0) throw U.httpError(400, 'The selected transactions add up to no TDS (vendor credits cancel the bills) — select the bills to pay');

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
  const early = intRows.find(x => deposit < x.p.challan.deposit_date);
  if (early) throw U.httpError(400, `The interest of ${early.row.type} ${early.row.number} is for its TDS paid on ${early.p.challan.deposit_date} (challan ${early.p.challan.challan_no}) — the interest challan cannot be dated before that`);

  // each transaction with its interest: TDS paid now → counted to this Date of Deposit; interest only → as fixed by its TDS challan
  const lines = [
    ...tdsRows.map(r => ({ r, tds: r.tds, only: false, i: interest(r.date, r.tds, deposit) })),
    ...intRows.map(({ row, p }) => ({ r: row, tds: 0, only: true, i: paidCalc(p) })),
  ];
  const given = input.interest && typeof input.interest === 'object' ? input.interest : {};
  const sections = [];
  for (const [section, list] of [...U.groupBy(lines, x => x.r.section || '—')].sort((a, b) => a[0].localeCompare(b[0]))) {
    const calc = r2(list.reduce((s, x) => s + x.i.amount, 0));
    const g = given[section] && typeof given[section] === 'object' ? given[section] : {};
    let mode = kind === 'tds' ? 'later' : kind === 'interest' ? 'now' : g.mode === 'later' ? 'later' : 'now';
    let paidInt = 0;
    if (calc <= 0) mode = 'now';                                     // nothing to pay (in time, or credits cancel it)
    else if (mode === 'later') {
      if (list.some(x => x.only)) throw U.httpError(400, `${section}: this challan pays the interest of transactions whose TDS is already paid — choose "on this challan" for ${section}`);
    } else {
      const raw = g.amount;
      paidInt = raw === undefined || raw === null || raw === '' ? calc : Number(raw);
      if (!Number.isFinite(paidInt) || paidInt < 0) throw U.httpError(400, `${section}: the interest must be an amount of ₹0 or more`);
      if (Math.abs(paidInt * 100 - Math.round(paidInt * 100)) > 1e-6) throw U.httpError(400, `${section}: the interest can have at most 2 decimals`);
      paidInt = r2(paidInt);
    }
    const parts = mode === 'now' && calc > 0 ? spread(paidInt, list.map(x => x.i.amount)) : list.map(() => 0);
    list.forEach((x, n) => { x.interest = parts[n]; x.settles = mode === 'now' || !x.i.months; });
    const tdsList = list.filter(x => !x.only);
    sections.push({ section, count: tdsList.length, tds: r2(tdsList.reduce((s, x) => s + x.tds, 0)), interest_only_count: list.length - tdsList.length, interest_calc: calc, interest: paidInt, interest_mode: mode });
  }
  const interestTotal = r2(sections.reduce((s, x) => s + x.interest, 0));
  if (!tdsRows.length && interestTotal <= 0) throw U.httpError(400, 'The selected transactions\' TDS is already paid and no interest is entered to pay — enter the interest as per the Income Tax portal');
  const due = r2(tdsTotal + interestTotal);
  const shortfall = r2(due - amount);
  const tolerance = sections.filter(s => s.count).length + sections.filter(s => s.interest > 0).length;
  if (shortfall > tolerance) {
    throw U.httpError(400, `The Challan Amount ${inr(amount)} is less than the TDS selected ${inr(tdsTotal)}${interestTotal ? ` + interest ${inr(interestTotal)} = ${inr(due)}` : ''} — select fewer transactions (pay partly) or check the amount`);
  }
  const dupe = doc.challans.find(c => c.status === 'active' && c.bsr_code === bsr && c.challan_no === no && c.deposit_date === deposit);
  if (dupe) throw U.httpError(409, `Challan ${no} (BSR ${bsr}, ${deposit}) is already recorded`);

  const now = U.nowIso();
  const c = {
    id: U.uid('TC-'), entity_id: entityId, fy: String(input.fy || ''), period: { kind: String(input.period?.kind || ''), from: String(input.period?.from || ''), to: String(input.period?.to || '') },
    amount: r2(amount), deposit_date: deposit, bsr_code: bsr, challan_no: no, file_id: fileId,
    selected_total: tdsTotal, interest_total: interestTotal, interest_calc_total: r2(sections.reduce((s, x) => s + x.interest_calc, 0)),
    difference: r2(amount - due), sections, interest_only: !tdsRows.length,
    kind: kind || (!tdsRows.length ? 'interest' : interestTotal ? 'tds_and_interest' : 'tds'),
    rows: lines.map(x => ({ key: x.r.key, date: x.r.date, section: x.r.section, type: x.r.type, number: x.r.number, vendor_name: x.r.vendor_name, pan: x.r.pan,
      tds: x.only ? 0 : x.tds, ...(x.only ? { interest_only: true, tds_challan_id: paid.get(x.r.key).challan.id } : {}),
      interest_calc: x.i.amount, interest_months: x.i.months, interest_rate: x.i.rate, interest: x.interest, interest_paid: x.settles })),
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
  const mine = new Set(paidRows(c).filter(r => !r.interest_only).map(r => r.key));
  const dep = doc.challans.find(x => x.status === 'active' && x.id !== c.id && x.rows.some(r => r.interest_only && mine.has(r.key)));
  if (dep) throw U.httpError(409, `Challan ${dep.challan_no} (${dep.deposit_date}) paid the interest of transactions on this challan — cancel that one first`);
  Object.assign(c, { status: 'cancelled', cancelled_by: actor.name, cancelled_by_id: actor.id, cancelled_at: U.nowIso(), cancel_reason: why });
  return c;
}

/** Does an active challan with its copy pay the TDS of a transaction dated in this month (YYYY-MM)? — for closing the monthly TDS deposit task */
const coversMonth = (doc, month) => ((doc && doc.challans) || []).some(c => c.status === 'active' && c.file_id && paidRows(c).some(r => !r.interest_only && String(r.date).startsWith(month)));

const inr = n => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

module.exports = { KEY, EMPTY, RATE, index, interestIndex, paidRows, view, dueDate, interest, rowInterest, spread, create, cancel, coversMonth, excessOf, adjust, cancelAdjustment, summary };
