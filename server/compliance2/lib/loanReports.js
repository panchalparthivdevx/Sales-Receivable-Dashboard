/**
 * Loans → Reports (30 Dec 2026): the three reports of the user's "Loan Report Format.xlsx" (folder "Loan Module"), worked from what the
 * Loans tab already keeps — the Loan Master (lib/loans.js), each loan's ACTIVE repayment schedule (loanDetails.js), the fixed deposits
 * (lib/loanFd.js) and the rate revisions. Nothing here changes a loan, a schedule or an FD.
 *
 *   Report 1  Monthly EMI Report      per loan and month: Principal | Interest | EMI | Closing Balance, grouped by Type of Category —
 *                                      Bank (A), NBFC (B), NCD (C), ICD (D), [categories the users added], Sub Total = their sum,
 *                                      Sale & Lease Back, Grand Total = Sub Total + Sale & Lease Back (the format's order and letters).
 *   Report 2  Loan Details Report     one line per loan as on the end of a month / quarter / financial year.
 *   Report 3  EMI & TDS Report        one line per instalment due in the period: TDS by category, Net Interest, Net Payable, and the
 *                                      EMI Paid Date / EMI Paid Amount the users enter (the only thing these reports keep).
 *
 * Amounts in paise. Instalments and balances are the SCHEDULED ones (the loan's active repayment schedule) — actual repayments are not
 * worked into the balance; a loan with no saved schedule shows its line with "No repayment schedule saved" instead of figures.
 * Loans in a report: Active, Closed and Foreclosed (instalments after the closing date are left out and the balance is nil from then);
 * drafts and cancelled loans never.
 *
 * TDS (Report 3, the user's remarks in the format): Section by category — NBFC, ICD → 194A; NCD → 193; Sale & Lease Back → 194I; Bank →
 * none (no TDS is worked for a bank). TDS % = 10 % for every category except Bank. A category the users added is treated like NBFC / ICD
 * (194A, 10 %) and marked "assumed". TDS Amount = Interest × TDS % only when the loan says TDS Applicable = Yes with TDS Mode = Direct
 * Debit; TDS Reimbursement = Interest × TDS % only with TDS Mode = Reimbursement. Worked to the paisa (the format's =E7*G7).
 * Net Interest = Interest − TDS Amount; Net Payable = Principal + Net Interest. A loan whose TDS Applicable is not answered yet (loans
 * saved before 30 Dec 2026) gets no TDS figures — its lines are marked so the answer can be filled in (Edit Loan); a bank loan needs none.
 *
 * Store <sp>_loan_emi_paid = { loans: { <loan id>: { <due date>: { paid_date, amount_paise, remarks, rev, by, by_id, at, log: [...] } } } }
 * — keyed by the instalment's due date, so a schedule saved again keeps the payments of the dates it still has (a payment whose date is
 * no longer in the schedule is still listed, marked). Nothing is deleted: clearing a payment keeps its log.
 */

'use strict';

const U = require('./util');
const LN = require('./loans');
const LT = require('./loanTerms');
const LS = require('./loanSchedule');
const LF = require('./loanFd');

const PAID_KEY = sp => `${sp}_loan_emi_paid`;
const EMPTY_PAID = () => ({ loans: {} });
const SHOWN = ['Active', 'Closed', 'Foreclosed'];
const MAX_MONTHS = 120;
const MAX_LOG = 50;
const PERIOD_KINDS = { month: 'Month', quarter: 'Quarter', year: 'Financial Year' };
const BORROWING_ORDER = ['bank', 'nbfc', 'ncd', 'icd'];      // then the categories users added, then Sale & Lease Back
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// ── TDS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const TDS_PCT = 10;
const SECTION = { nbfc: '194A', icd: '194A', ncd: '193', slb: '194I' };
/** Section and rate of a category (the user's remarks); a category the users added → 194A at 10 %, marked assumed */
function tdsRule(categoryId) {
  if (categoryId === 'bank') return { section: '', pct: null, bank: true, assumed: false };
  if (SECTION[categoryId]) return { section: SECTION[categoryId], pct: TDS_PCT, bank: false, assumed: false };
  return { section: '194A', pct: TDS_PCT, bank: false, assumed: true };
}
/**
 * One instalment's TDS figures → { section, pct, state, tds, reimb, net_interest, net_payable } (paise). state: 'bank' (no TDS), 'no'
 * (TDS Applicable = No), 'dd' (Direct Debit), 'reimb' (Reimbursement), 'unfilled' (not answered: no TDS figures — null)
 */
function tdsLine(loan, principal, interest) {
  const r = tdsRule(loan.category_id);
  const ans = loan.tds_applicable || '';
  const mode = ans === 'Yes' ? loan.tds_mode || '' : '';
  const p = principal || 0, i = interest || 0;
  const at = Math.round(i * TDS_PCT / 100);
  let state, tds = 0, reimb = 0;
  if (r.bank) state = 'bank';
  else if (ans === 'No') state = 'no';
  else if (ans === 'Yes' && mode === 'Direct Debit') { state = 'dd'; tds = at; }
  else if (ans === 'Yes' && mode === 'Reimbursement') { state = 'reimb'; reimb = at; }
  else state = 'unfilled';
  if (state === 'unfilled') return { section: r.section, pct: r.pct, assumed: r.assumed, state, tds: null, reimb: null, net_interest: null, net_payable: null };
  return { section: r.section, pct: r.pct, assumed: r.assumed, state, tds, reimb, net_interest: i - tds, net_payable: p + i - tds };
}

// ── Periods ───────────────────────────────────────────────────────────────────────────────────────────────────────
const isMonth = s => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const monthEnd = ym => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7); return U.ymd(y, m, U.daysInMonth(y, m)); };
const addMonth = (ym, n) => { const [y, m] = U.addMonths(+ym.slice(0, 4), +ym.slice(5, 7), n); return `${y}-${String(m).padStart(2, '0')}`; };
const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
const fyStartMonth = ym => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7); return `${m >= 4 ? y : y - 1}-04`; };
const fyText = ym => U.fyOf(`${ym}-01`);
/**
 * The month / FY quarter / financial year holding `ym` → { kind, month, from, to, as_on, label }. Quarters are the financial year's:
 * Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar.
 */
function periodOf(kind, ym) {
  const k = PERIOD_KINDS[kind] ? kind : 'month';
  let start;
  if (k === 'month') start = ym;
  else if (k === 'year') start = fyStartMonth(ym);
  else start = addMonth(fyStartMonth(ym), Math.floor(monthsBetween(fyStartMonth(ym), ym) / 3) * 3);
  const last = addMonth(start, k === 'month' ? 0 : k === 'quarter' ? 2 : 11);
  const to = monthEnd(last), fy = fyText(start);
  const q = Math.floor(monthsBetween(fyStartMonth(start), start) / 3) + 1;
  const label = k === 'month' ? `Month ended ${LN.dmy(to)}` : k === 'quarter' ? `Quarter ended ${LN.dmy(to)} (Q${q} FY ${fy})` : `Year ended ${LN.dmy(to)} (FY ${fy})`;
  return { kind: k, month: ym, from: `${start}-01`, to, as_on: to, label, fy };
}

// ── A loan's schedule in a report ─────────────────────────────────────────────────────────────────────────────────
/** The active version's rows (paise, date order), without the instalments after a Closed / Foreclosed loan's closing date */
function rowsOf(loan, sched) {
  const act = sched && sched.active ? (sched.versions || []).find(v => v.v === sched.active) : null;
  if (!act) return null;
  const ended = loan.status !== 'Active' && loan.closed_on ? loan.closed_on : '';
  return [...act.rows].filter(r => r && U.isDate(r.date) && (!ended || r.date <= ended)).sort((a, b) => a.date.localeCompare(b.date));
}
const openingOf = (rows, loan) => {
  const first = rows && rows[0];
  if (first && first.closing !== null && first.closing !== undefined) return first.closing + (first.principal || 0);
  return loan.disbursed_paise ?? null;
};
/**
 * The scheduled balance at the end of a date: the closing balance of the last instalment by then; before the first instalment the
 * amount taken (once the loan has started); nil once a Closed / Foreclosed loan was closed; null when not known (no schedule / not started)
 */
function balanceOn(rows, loan, on) {
  if (loan.status !== 'Active' && loan.closed_on && loan.closed_on <= on) return 0;
  if (!rows) return null;
  let last = null;
  for (const r of rows) { if (r.date <= on) last = r; else break; }
  if (last) return last.closing === null || last.closing === undefined ? null : last.closing;
  const begins = loan.start_date || (rows[0] && rows[0].date) || '';
  if (!begins || begins > on) return null;
  return openingOf(rows, loan);
}
/** The rate in force on a date: the latest revision effective by then, else the Loan Master's rate (as on the details page) */
function rateOn(loan, revisions, on) {
  const past = (revisions || []).filter(r => r.effective_date <= on).sort((a, b) => a.effective_date.localeCompare(b.effective_date) || String(a.at).localeCompare(String(b.at)));
  const r = past[past.length - 1];
  return r ? { rate: r.rate, revised: true, from: r.effective_date } : { rate: loan.rate_pct ?? null, revised: false, from: '' };
}
/** "Monthly – 10th"; with different principal and interest dates "Interest: Quarterly – Last Day · Principal: Monthly – 10th" */
function frequencyText(loan) {
  const T = LT.repaymentOf(loan);
  if (!T) return '';
  if (T.same === 'Yes') return LT.legText(T.interest, 'both');
  return `Interest: ${LT.legText(T.interest, 'interest')} · Principal: ${LT.legText(T.principal, 'principal')}`;
}

// ── Which loans ───────────────────────────────────────────────────────────────────────────────────────────────────
/** filters: { entity, category, type, lender } (ids / values; '' = all) */
function pick(loans, f) {
  return loans.filter(l => SHOWN.includes(l.status) && (!f.entity || l.entity_id === f.entity) && (!f.category || l.category_id === f.category)
    && (!f.type || l.loan_type === f.type) && (!f.lender || l.lender_id === f.lender));
}
/** names: { entity: id → { legal_name, short_code }, lender: id → name, category: id → name } (as loans.js namesOf) */
const who = (l, names) => {
  const e = names.entity[l.entity_id] || {};
  return { loan_id: l.id, loan_no: l.loan_no, status: l.status, entity_id: l.entity_id, company: e.legal_name || '', company_code: e.short_code || '', lender: names.lender[l.lender_id] || '', category_id: l.category_id, category: names.category[l.category_id] || '' };
};
const byName = (a, b) => a.company_code.localeCompare(b.company_code) || a.lender.localeCompare(b.lender) || a.loan_no.localeCompare(b.loan_no);
/** Display order of categories: Bank, NBFC, NCD, ICD, the ones the users added (by name), Sale & Lease Back */
function categoryOrder(categories) {
  const added = categories.filter(c => !c.builtin).sort((a, b) => a.name.localeCompare(b.name));
  const byId = id => categories.find(c => c.id === id);
  return [...BORROWING_ORDER.map(byId).filter(Boolean), ...added, byId('slb')].filter(Boolean);
}

// ── Report 1: Monthly EMI Report ──────────────────────────────────────────────────────────────────────────────────
const addCell = (a, b) => (b === null || b === undefined ? a : (a ?? 0) + b);
function sumCells(lines, n) {
  const out = Array.from({ length: n }, () => [null, null, null, null]);
  for (const cells of lines) cells.forEach((c, i) => { for (let k = 0; k < 4; k++) out[i][k] = addCell(out[i][k], c[k]); });
  return out;
}
/** The months to show: a financial year ('2026-27'), 'all' (first to last instalment of the loans shown), or from / to months */
function monthsOf(q, today, spans) {
  const cur = fyStartMonth(today.slice(0, 7));
  let from, to, fy = '';
  if (q.fy === 'all') {
    from = spans.first || cur; to = spans.last || addMonth(cur, 11);
    fy = 'all';
  } else if (isMonth(q.from) && isMonth(q.to) && q.from <= q.to) { from = q.from; to = q.to; }
  else {
    const s = /^\d{4}-\d{2}$/.test(String(q.fy || '')) && U.validFy(q.fy) ? `${U.fyStartYear(q.fy)}-04` : cur;
    from = s; to = addMonth(s, 11); fy = fyText(s);
  }
  let capped = false;
  if (monthsBetween(from, to) + 1 > MAX_MONTHS) { to = addMonth(from, MAX_MONTHS - 1); capped = true; }
  const months = [];
  for (let m = from; m <= to; m = addMonth(m, 1)) months.push(m);
  return { months, from, to, fy, capped };
}
/**
 * loans: the Loan Master's loans the user may see; scheds: { <loan id>: schedule document }; categories: LN.categoriesOf(...);
 * q: { fy | from, to, entity, category, type, lender } → { months, period, fys, blocks, counts }
 * blocks, in order: { kind: 'group', id, name, letter, rows: [{ …who, no_schedule, cells: [[principal, interest, emi, closing] per month] }],
 * total }, { kind: 'subtotal', label, cells }, { kind: 'grand', label, cells }
 */
function monthlyEmi(loans, scheds, { names, categories, today, q }) {
  const chosen = pick(loans, q);
  const rowsBy = Object.fromEntries(chosen.map(l => [l.id, rowsOf(l, scheds[l.id])]));
  const dates = chosen.flatMap(l => (rowsBy[l.id] || []).map(r => r.date)).sort();
  const spans = { first: dates.length ? fyStartMonth(dates[0].slice(0, 7)) : '', last: dates.length ? addMonth(fyStartMonth(dates[dates.length - 1].slice(0, 7)), 11) : '' };
  const per = monthsOf(q, today, spans);
  // the financial years offered: from the first instalment's (or this one) to the last instalment's (or this one)
  const cur = fyStartMonth(today.slice(0, 7));
  const lo = spans.first && spans.first < cur ? spans.first : cur, hi = spans.last && spans.last > addMonth(cur, 11) ? spans.last : addMonth(cur, 11);
  const fys = [];
  for (let m = lo; m <= hi; m = addMonth(m, 12)) fys.push(fyText(m));

  const lineOf = l => {
    const rows = rowsBy[l.id];
    const base = { ...who(l, names), no_schedule: !rows };
    if (!rows) return { ...base, cells: per.months.map(() => [null, null, null, null]) };
    const byMonth = new Map();
    for (const r of rows) {
      const k = r.date.slice(0, 7);
      const c = byMonth.get(k) || [0, 0, 0];
      c[0] += r.principal || 0; c[1] += r.interest || 0; c[2] += r.emi || 0;
      byMonth.set(k, c);
    }
    return { ...base, cells: per.months.map(m => { const c = byMonth.get(m); return [c ? c[0] : null, c ? c[1] : null, c ? c[2] : null, balanceOn(rows, l, monthEnd(m))]; }) };
  };
  const order = categoryOrder(categories).filter(c => (q.category ? c.id === q.category : c.builtin || chosen.some(l => l.category_id === c.id)));
  const n = per.months.length;
  const groups = order.map(c => {
    const rows = chosen.filter(l => l.category_id === c.id).map(lineOf).sort(byName);
    return { kind: 'group', id: c.id, name: c.name, rows, total: sumCells(rows.map(r => r.cells), n) };
  });
  const borrow = groups.filter(g => g.id !== 'slb'), slb = groups.find(g => g.id === 'slb');
  const blocks = [];
  let li = 0;
  for (const g of borrow) { g.letter = LETTERS[li++] || '?'; blocks.push(g); }
  let subLetter = '';
  if (borrow.length) {
    subLetter = LETTERS[li++] || '?';
    blocks.push({ kind: 'subtotal', letter: subLetter, label: `Sub Total (${subLetter}) = ${borrow.map(g => `(${g.letter})`).join(' + ')}`, cells: sumCells(borrow.map(g => g.total), n) });
  }
  if (slb) { slb.letter = LETTERS[li++] || '?'; blocks.push(slb); }
  const parts = [subLetter, slb && slb.letter].filter(Boolean);
  blocks.push({ kind: 'grand', label: parts.length > 1 ? `Grand Total (${parts[0]}) + (${parts[1]})` : 'Grand Total', cells: sumCells(groups.map(g => g.total), n) });
  return {
    months: per.months, period: { fy: per.fy, from: per.from, to: per.to, capped: per.capped, label: per.fy === 'all' ? `All years (${monthLabel(per.from)} to ${monthLabel(per.to)})` : per.fy ? `FY ${per.fy}` : `${monthLabel(per.from)} to ${monthLabel(per.to)}` },
    fys, blocks, counts: { loans: chosen.length, no_schedule: chosen.filter(l => !rowsBy[l.id]).length },
  };
}
const monthLabel = ym => `${U.MONTHS[+ym.slice(5, 7) - 1]}-${ym.slice(2, 4)}`;

// ── Report 2: Loan Details Report ─────────────────────────────────────────────────────────────────────────────────
/** Loans running on the date: started by then (or no Start Date yet) and not closed before it */
function runningOn(l, on) {
  if (l.start_date && l.start_date > on) return false;
  if (l.status !== 'Active' && l.closed_on && l.closed_on < on) return false;
  return true;
}
/**
 * extra: { fds: <sp>_loan_fds document, rates: <sp>_loan_rates document }; q: { period, month, entity, category, type, lender }
 * → { period, rows, totals, counts }
 */
function loanDetails(loans, scheds, { names, categories, today, q, fds, rates }) {
  const per = periodOf(q.period, isMonth(q.month) ? q.month : today.slice(0, 7));
  const on = per.as_on;
  const rank = new Map(categoryOrder(categories).map((c, i) => [c.id, i]));
  const chosen = pick(loans, q).filter(l => runningOn(l, on));
  const rows = chosen.map(l => {
    const rows0 = rowsOf(l, scheds[l.id]);
    const fe = (fds || {})[l.id] || null;
    const fs = fe && (fe.fds || []).length ? LF.summary(fe.fds, l, today, on) : null;
    const reg = rows0 ? LS.regularEmi(rows0) : null;
    const rt = rateOn(l, (rates || {})[l.id], on);
    // Fixed Deposit %: the "FD % on Loan" typed on the FDs held (added up) when every one of them has it; else FDs held ÷ Disbursed Amount
    const entered = !!(fs && fs.active_count && fs.loan_pct !== null && !fs.loan_pct_missing);
    return {
      ...who(l, names), loan_type: l.loan_type || '', sanction: l.sanction_paise ?? null, disbursed: l.disbursed_paise ?? null,
      rate: rt.rate, rate_revised: rt.revised ? `Revised from ${l.rate_pct}% with effect from ${LN.dmy(rt.from)}` : '', rate_type: l.rate_type || '',
      tenure_text: LN.tenureText(l.tenure_value, l.tenure_unit, l.tenure_months), escrow: l.escrow || '', start_date: l.start_date || '', end_date: l.end_date || '',
      fd_state: fe && fe.applicable === 'No' ? 'na' : fs ? 'ok' : 'none',
      fd_pct: fs && fe.applicable !== 'No' ? (entered ? fs.loan_pct : fs.coverage_pct) : null, fd_pct_source: entered ? 'entered' : 'worked_out',
      fd_pct_worked: fs ? fs.coverage_pct : null, fd_pct_missing: fs ? fs.loan_pct_missing : 0, fd_amount: fs && fe.applicable !== 'No' ? Math.round(Number(fs.total_amount || 0) * 100) : null,
      frequency: frequencyText(l), emi: reg && reg.emi !== null ? reg.emi : null, emi_equal: reg ? reg.equal : true,
      closing: balanceOn(rows0, l, on), no_schedule: !rows0,
    };
  }).sort((a, b) => a.company_code.localeCompare(b.company_code) || (rank.get(a.category_id) ?? 99) - (rank.get(b.category_id) ?? 99) || a.lender.localeCompare(b.lender) || a.loan_no.localeCompare(b.loan_no));
  const sum = k => rows.reduce((a, r) => addCell(a, r[k]), null);
  return { period: per, rows, totals: { sanction: sum('sanction'), disbursed: sum('disbursed'), fd_amount: sum('fd_amount'), emi: sum('emi'), closing: sum('closing') }, counts: { loans: rows.length, no_schedule: rows.filter(r => r.no_schedule).length } };
}

// ── Report 3: EMI & TDS Report ────────────────────────────────────────────────────────────────────────────────────
const paidView = e => (e && (e.paid_date || e.amount_paise) ? { date: e.paid_date, amount: e.amount_paise, remarks: e.remarks || '', by: e.by, at: e.at, rev: e.rev } : null);
/**
 * paid: <sp>_loan_emi_paid document; q: { period, month, entity, category, type, lender } → { period, rows, totals, counts, unfilled }
 * One row per instalment due in the period (principal or interest or EMI not nil), plus payments recorded for dates the schedule no
 * longer has (marked orphan).
 */
function emiTds(loans, scheds, { names, categories, today, q, paid }) {
  const per = periodOf(q.period, isMonth(q.month) ? q.month : today.slice(0, 7));
  const rank = new Map(categoryOrder(categories).map((c, i) => [c.id, i]));
  const chosen = pick(loans, q);
  const out = [];
  for (const l of chosen) {
    const rows = rowsOf(l, scheds[l.id]) || [];
    const pays = ((paid && paid.loans) || {})[l.id] || {};
    const dates = new Set();
    for (const r of rows) {
      if (r.date < per.from || r.date > per.to || !((r.emi || 0) || (r.principal || 0) || (r.interest || 0))) continue;
      dates.add(r.date);
      const t = tdsLine(l, r.principal, r.interest);
      out.push({ ...who(l, names), key: `${l.id}|${r.date}`, due_date: r.date, principal: r.principal || 0, interest: r.interest || 0, emi: r.emi || 0, ...t, paid: paidView(pays[r.date]), paid_rev: pays[r.date] ? pays[r.date].rev : 0, orphan: false, no_schedule: false });
    }
    for (const [d, e] of Object.entries(pays)) {
      if (dates.has(d) || d < per.from || d > per.to || !paidView(e)) continue;
      if (rows.some(r => r.date === d)) continue;
      out.push({ ...who(l, names), key: `${l.id}|${d}`, due_date: d, principal: null, interest: null, emi: null, ...tdsRule(l.category_id), state: 'orphan', tds: null, reimb: null, net_interest: null, net_payable: null, paid: paidView(e), paid_rev: e.rev, orphan: true, no_schedule: !rows.length });
    }
  }
  out.sort((a, b) => a.due_date.localeCompare(b.due_date) || (rank.get(a.category_id) ?? 99) - (rank.get(b.category_id) ?? 99) || byName(a, b));
  const sum = k => out.reduce((a, r) => addCell(a, r[k]), null);
  const paidSum = out.reduce((a, r) => addCell(a, r.paid ? r.paid.amount : null), null);
  const unfilled = [...new Map(out.filter(r => r.state === 'unfilled').map(r => [r.loan_id, { loan_id: r.loan_id, loan_no: r.loan_no, lender: r.lender }])).values()];
  const noSched = chosen.filter(l => !rowsOf(l, scheds[l.id])).map(l => ({ loan_id: l.id, loan_no: l.loan_no, lender: names.lender[l.lender_id] || '' }));
  return {
    period: per, rows: out,
    totals: { principal: sum('principal'), interest: sum('interest'), emi: sum('emi'), tds: sum('tds'), net_interest: sum('net_interest'), net_payable: sum('net_payable'), paid: paidSum, reimb: sum('reimb') },
    counts: { rows: out.length, paid: out.filter(r => r.paid).length, unfilled_rows: out.filter(r => r.state === 'unfilled').length },
    unfilled, no_schedule: noSched,
  };
}

// ── EMI Paid Date / EMI Paid Amount (entered by the users) ───────────────────────────────────────────────────────
/**
 * body: { due_date, paid_date, amount, remarks } → { clear } or { paid_date, amount_paise, remarks }; throws 400 with { errors } per field.
 * Both blank = clear the payment. The paid date may be before the due date (paid early) but not in the future or before the Start Date.
 */
function cleanPaid(body, { loan, today }) {
  const errors = {};
  const d = LN.toDate(body && body.paid_date);
  const a = LN.toPaise(body && body.amount);
  const remarks = LN.tidy(body && body.remarks).slice(0, 300);
  if (d === '' && a === null) return { clear: true, remarks };
  if (d === undefined) errors.paid_date = 'EMI Paid Date must be a date (DD/MM/YYYY)';
  else if (d === '') errors.paid_date = 'Enter the EMI Paid Date';
  else if (d > today) errors.paid_date = 'EMI Paid Date cannot be in the future';
  else if (loan.start_date && d < loan.start_date) errors.paid_date = `EMI Paid Date is before the loan's Start Date (${LN.dmy(loan.start_date)})`;
  if (a === undefined) errors.amount = 'EMI Paid Amount must be an amount in rupees (up to two decimals)';
  else if (a === null) errors.amount = 'Enter the EMI Paid Amount';
  else if (a <= 0) errors.amount = 'EMI Paid Amount must be more than ₹0';
  if (Object.keys(errors).length) throw U.httpError(400, `Check: ${Object.values(errors).join('; ')}`, { errors });
  return { clear: false, paid_date: d, amount_paise: a, remarks };
}
/** Applies a clean payment to the store → { entry, changes } (changes: what moved, for the loan's history); null changes = nothing changed */
function applyPaid(doc, loanId, due, c, actor) {
  doc.loans = doc.loans || {};
  const mine = doc.loans[loanId] || (doc.loans[loanId] = {});
  const old = mine[due] || null;
  const before = { paid_date: old ? old.paid_date || '' : '', amount_paise: old ? old.amount_paise ?? null : null, remarks: old ? old.remarks || '' : '' };
  const after = c.clear ? { paid_date: '', amount_paise: null, remarks: c.remarks } : { paid_date: c.paid_date, amount_paise: c.amount_paise, remarks: c.remarks };
  const changes = [];
  const line = (f, label, a, b) => { if (a !== b) changes.push({ section: 'emi', field: `emi.${due}.${f}`, label: `EMI due ${LN.dmy(due)} · ${label}`, kind: 'financial', from: a, to: b }); };
  line('paid_date', 'EMI Paid Date', before.paid_date ? LN.dmy(before.paid_date) : '', after.paid_date ? LN.dmy(after.paid_date) : '');
  line('amount', 'EMI Paid Amount', before.amount_paise === null ? '' : LN.inr(before.amount_paise), after.amount_paise === null ? '' : LN.inr(after.amount_paise));
  line('remarks', 'Remarks', before.remarks, after.remarks);
  if (!changes.length) return { entry: old, changes: null };
  const now = U.nowIso();
  const entry = { ...after, rev: (old ? old.rev || 0 : 0) + 1, by: actor.name, by_id: actor.id, at: now, log: [...((old && old.log) || []), { at: now, by: actor.name, from: before, to: after }].slice(-MAX_LOG) };
  mine[due] = entry;
  return { entry, changes };
}

module.exports = {
  PAID_KEY, EMPTY_PAID, SHOWN, MAX_MONTHS, PERIOD_KINDS, TDS_PCT, SECTION,
  tdsRule, tdsLine, isMonth, monthEnd, addMonth, periodOf, rowsOf, balanceOn, rateOn, frequencyText, categoryOrder, runningOn, monthsOf, monthLabel,
  monthlyEmi, loanDetails, emiTds, cleanPaid, applyPaid, paidView,
};
