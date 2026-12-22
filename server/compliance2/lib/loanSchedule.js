/**
 * Loans → Repayment Schedule (21 Dec 2026): the calculation engine and the checks shared by the three ways a schedule is prepared —
 * Auto Prepare (generate), Import from the lender's file (lib/loanImport.js → checkRows) and Enter Manually (checkRows).
 *
 * Every schedule has the same six columns: Sr. No. | Date of EMI | Principal Amount | Interest Amount | EMI Amount | Closing Balance.
 * Amounts are kept in paise (whole numbers); the arithmetic runs at full precision and each figure is rounded once, to paise (Exact)
 * or to the rupee (Nearest Rupee), so the table always adds up as shown: EMI = Principal + Interest and Closing = previous Closing −
 * Principal. The balance carried forward is the rounded one, as in a lender's schedule.
 *
 * Interest:
 *   Reducing   on the outstanding principal. Equal EMI = P·r·(1+r)^n / ((1+r)^n − 1), r = annual rate ÷ periods a year ÷ 100.
 *   Fixed      flat, on the original principal: Total Interest = P × rate × tenure in years ÷ 100; instalment = (P + interest) ÷ n.
 *   Basis      Monthly (each period = rate ÷ periods a year) or Actual Days (balance × rate × days ÷ day count: Actual/365,
 *              Actual/360, Actual/Actual — leap years counted).
 *   Broken period  interest for the days between the disbursement and the start of the first instalment's cycle (first EMI date −
 *              one period): added to the first instalment (EMI unchanged) or taken within it (its principal adjusted).
 *   Moratorium the first periods: interest paid every period, or added to the principal (capitalised — shown as a negative principal,
 *              so the columns still add up). EMIs start on the First EMI Date, after the moratorium.
 * The final instalment clears the balance only when the difference from the regular instalment is genuine — rounding, actual-day
 * interest, a broken period taken within the first instalment, a balloon or a rate revision — and every such adjustment is listed. An
 * EMI typed in (the lender's) that does not repay the loan in the instalments set is NOT hidden in the last instalment: the closing
 * balance left (or the earlier end) is shown and flagged.
 *
 * Repayment terms (22 Dec 2026, lib/loanTerms.js): a loan whose principal and interest fall due on the same regular dates (monthly /
 * quarterly / half-yearly / yearly, every period on the day) is calculated as above with the dates of its terms. Different principal and
 * interest dates or frequencies, custom dates, or a cycle that is not evenly spaced (generateSplit): the due dates of both legs are put
 * together in one table in date order — a principal date carries principal, an interest date the interest accrued since the previous
 * interest date (both on a date due for both), and the balance changes only when principal is repaid. Interest of each period is worked
 * on the balance outstanding in each part of it (split where principal is repaid inside the period):
 *   Monthly basis   rate ÷ 12 for each whole month (counted back from the due date on its day), the part-month by days, weighted by the
 *                   balance of each part — so a whole month on an unchanged balance is exactly rate ÷ 12;
 *   Actual Days     balance × rate × days ÷ day count, part by part.
 * Flat (Fixed) interest is worked on the original principal. Principal: equal instalments (the last one takes the rounding remainder),
 * or the lender's amounts entered for each principal date — a total that differs from the Disbursed Amount is flagged, never absorbed.
 * The standard EMI formula is not used for such loans.
 */

'use strict';

const U = require('./util');
const LN = require('./loans');
const LT = require('./loanTerms');

const FREQ = { Monthly: 1, Quarterly: 3, 'Half-Yearly': 6, Yearly: 12 };
const TYPES = ['Equal EMI', 'Equal Principal', 'Interest Only', 'Bullet Repayment'];
const BASES = ['Monthly', 'Actual Days'];
const DAY_COUNTS = ['Actual/365', 'Actual/360', 'Actual/Actual'];
const ROUNDINGS = ['Exact', 'Nearest Rupee'];
const MORATORIUM = { pay: 'Interest paid every period during the moratorium', capitalise: 'Interest added to the principal (capitalised)' };
const BROKEN = { add: 'Added to the first instalment (EMI unchanged)', within: 'Within the first instalment (its principal adjusted)' };
const SOURCES = { auto: 'Auto Generated', import: 'Imported from Lender', manual: 'Manually Entered' };
const TOL = 100;                                     // paise: up to ₹1 is a rounding difference
const MAX_ROWS = 720;
const LABEL = {
  disbursement_date: 'Disbursement Date', first_emi_date: 'First EMI Date', emi_mode: 'Monthly EMI Amount', emi_amount: 'EMI Amount', frequency: 'Repayment Frequency',
  repayment_type: 'Repayment Type', moratorium_months: 'Moratorium Period', moratorium_treatment: 'Moratorium interest', interest_basis: 'Interest Calculation Basis',
  day_count: 'Day Count Convention', rounding: 'EMI Rounding', balloon: 'Balloon Payment', instalments: 'Number of instalments', broken_period: 'Broken-period interest',
};

// ── Dates ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const parts = iso => [+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10)];
const onDay = (y, m, rule) => { const dim = U.daysInMonth(y, m); return U.ymd(y, m, rule === 'last' ? dim : Math.min(rule, dim)); };
/** The date `months` later (or earlier) on the day rule: a day number (clamped to a short month's last day) or 'last' */
function shiftMonths(iso, months, rule) { const [y, m, d] = parts(iso); const [ny, nm] = U.addMonths(y, m, months); return onDay(ny, nm, rule === undefined ? d : rule); }
/** The day the instalments keep: the loan's Monthly Instalment Date when the first date agrees with it, else the first date's own day */
function dayRule(first, instalmentDay) {
  const [y, m, d] = parts(first);
  const dim = U.daysInMonth(y, m);
  if (instalmentDay === 'last') return d === dim ? 'last' : d;
  const n = Number(instalmentDay);
  if (Number.isInteger(n) && n >= 1 && n <= 31 && Math.min(n, dim) === d) return n;
  return d;
}
/** The day the loan's instalments keep: the day of its repayment terms (same dates), else the Monthly Instalment Date */
function dayOf(loan) {
  const T = LT.repaymentOf(loan);
  if (T && !T.migrated && T.same === 'Yes' && LT.REGULAR.includes(T.interest.freq)) return T.interest.day;
  return loan.instalment_day;
}
/**
 * How a loan's schedule is calculated from its terms → { kind: 'legacy' (no saved terms: the settings decide, as before) | 'regular' |
 * 'bullet' | 'split', T, … }
 */
function structureOf(loan) {
  const T = LT.repaymentOf(loan);
  if (!T || T.migrated) return { kind: 'legacy', T };
  if (T.same === 'Yes') {
    const leg = T.interest;
    if (leg.freq === 'bullet') return { kind: 'bullet', T, date: leg.final };
    if (LT.REGULAR.includes(leg.freq)) {
      const dates = LT.legDates(leg, loan);
      const mpp = LT.MONTHS_PER[leg.freq];
      if (dates.length && dates.every((d, k) => d === shiftMonths(dates[0], k * mpp, leg.day))) return { kind: 'regular', T, frequency: LT.FREQ_LABEL[leg.freq], first: dates[0], count: dates.length, day: leg.day };
    }
  }
  return { kind: 'split', T };
}
/** The instalment date `months` after a date, on the loan's Monthly Instalment Date */
const firstDue = (from, instalmentDay, months) => shiftMonths(from, months, instalmentDay === 'last' ? 'last' : (Number(instalmentDay) || +from.slice(8, 10)));
/** Fraction of a year between two dates (a ≤ b) under a day-count convention; Actual/Actual splits the days at each 1 January */
function yearFrac(a, b, dc) {
  if (!(a < b)) return 0;
  if (dc === 'Actual/360') return U.daysBetween(a, b) / 360;
  if (dc === 'Actual/Actual') {
    let f = 0, cur = a;
    while (cur < b) { const y = +cur.slice(0, 4); const ny = `${y + 1}-01-01`; const seg = ny < b ? ny : b; f += U.daysBetween(cur, seg) / (U.isLeap(y) ? 366 : 365); cur = seg; }
    return f;
  }
  return U.daysBetween(a, b) / 365;
}
const signedFrac = (a, b, dc) => (a === b ? 0 : a < b ? yearFrac(a, b, dc) : -yearFrac(b, a, dc));

// ── Money ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const roundP = (v, rule) => (rule === 'Nearest Rupee' ? Math.round(v / 100) * 100 : Math.round(v));
/** Instalment that repays `bal` over n periods at r a period, leaving `balloon` for the last one (paise, unrounded) */
function annuity(bal, r, n, balloon = 0) {
  if (n <= 0) return bal;
  if (!r) return (bal - balloon) / n;
  return (bal - balloon / (1 + r) ** n) * r / (1 - (1 + r) ** -n);
}
const rupeeText = p => LN.inr(p);

// ── Settings ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a loan must have before a schedule can be prepared from it (Loan Master) → [messages] */
function loanGaps(loan) {
  const out = [];
  if (!loan.disbursed_paise) out.push('the Disbursed Amount');
  if (loan.rate_pct === null || loan.rate_pct === undefined) out.push('the Rate of Interest');
  if (!loan.tenure_months) out.push('the Tenure');
  if (!loan.start_date) out.push('the Start Date');
  if (!loan.interest_method) out.push('the Method of Calculating Interest');
  return out;
}

/** The settings first shown for a loan (taken from the Loan Master: nothing the master already holds is asked again) */
function defaults(loan) {
  const start = loan.start_date || '';
  const d = {
    disbursement_date: start, first_emi_date: start ? firstDue(start, loan.instalment_day, 1) : '', emi_mode: 'auto', emi_amount: '', frequency: 'Monthly', repayment_type: 'Equal EMI',
    moratorium_months: '0', moratorium_treatment: 'pay', interest_basis: 'Monthly', day_count: 'Actual/365', rounding: 'Exact', balloon: '', instalments: loan.tenure_months ? String(loan.tenure_months) : '',
    broken_period: 'add',
  };
  const st = structureOf(loan);
  if (st.kind === 'regular') Object.assign(d, { frequency: st.frequency, first_emi_date: st.first, instalments: String(st.count) });
  else if (st.kind === 'bullet') Object.assign(d, { repayment_type: 'Bullet Repayment', first_emi_date: st.date, instalments: '1' });
  else if (st.kind === 'split') Object.assign(d, { structure: 'split', principal_method: 'equal', principal_amounts: '' });
  return d;
}

/** raw settings (from the form) → { s, errors } — s with dates as ISO, amounts in paise, counts as numbers */
function cleanSettings(raw, loan) {
  const R = raw || {};
  const d0 = defaults(loan);
  const errors = {};
  const get = k => (R[k] === undefined || R[k] === null ? d0[k] : R[k]);
  const pick = (k, list) => { const v = String(get(k)); if (!list.includes(v)) { errors[k] = `Choose the ${LABEL[k]}`; return list[0]; } return v; };
  const s = {};
  s.frequency = pick('frequency', Object.keys(FREQ));
  s.repayment_type = pick('repayment_type', TYPES);
  s.interest_basis = pick('interest_basis', BASES);
  s.day_count = pick('day_count', DAY_COUNTS);
  s.rounding = pick('rounding', ROUNDINGS);
  s.moratorium_treatment = pick('moratorium_treatment', Object.keys(MORATORIUM));
  s.broken_period = pick('broken_period', Object.keys(BROKEN));
  s.emi_mode = pick('emi_mode', ['auto', 'manual']);
  const mpp = FREQ[s.frequency] || 1;
  for (const k of ['disbursement_date', 'first_emi_date']) {
    const d = LN.toDate(get(k));
    if (!d) errors[k] = `${LABEL[k]} must be a date (DD/MM/YYYY)`;
    s[k] = d || '';
  }
  if (s.disbursement_date && s.first_emi_date && s.first_emi_date <= s.disbursement_date) errors.first_emi_date = 'The First EMI Date must be after the Disbursement Date';
  if (s.disbursement_date && loan.start_date && s.disbursement_date < loan.start_date) errors.disbursement_date = `The Disbursement Date cannot be before the loan's Start Date (${LN.dmy(loan.start_date)})`;
  const mor = String(get('moratorium_months')).trim() || '0';
  s.moratorium_months = /^\d{1,3}$/.test(mor) ? Number(mor) : NaN;
  if (!Number.isInteger(s.moratorium_months) || s.moratorium_months > 120) { errors.moratorium_months = 'Moratorium must be a whole number of months from 0 to 120'; s.moratorium_months = 0; }
  else if (s.moratorium_months % mpp) errors.moratorium_months = `With ${s.frequency.toLowerCase()} repayments the moratorium must be a multiple of ${mpp} months`;
  if (s.repayment_type === 'Bullet Repayment') {
    s.instalments = 1;
    if (s.moratorium_months) errors.moratorium_months = 'A bullet repayment has no moratorium — the whole loan is repaid on the repayment date';
  } else {
    const n = String(get('instalments')).trim();
    s.instalments = /^\d{1,3}$/.test(n) ? Number(n) : NaN;
    if (!Number.isInteger(s.instalments) || s.instalments < 1 || s.instalments > 600) { errors.instalments = 'Number of instalments must be a whole number from 1 to 600'; s.instalments = 1; }
  }
  s.emi_paise = null;
  if (s.emi_mode === 'manual') {
    if (s.repayment_type !== 'Equal EMI') errors.emi_amount = 'An EMI amount applies to Equal EMI repayments only';
    const p = LN.toPaise(get('emi_amount'));
    if (!p) errors.emi_amount = 'Enter the EMI amount mentioned in the lender\'s repayment schedule (rupees, up to two decimals)';
    else s.emi_paise = p;
  }
  const b = LN.toPaise(get('balloon'));
  if (b === undefined) errors.balloon = 'Balloon Payment must be an amount in rupees';
  s.balloon_paise = b || 0;
  if (s.balloon_paise && !['Equal EMI', 'Equal Principal'].includes(s.repayment_type)) errors.balloon = 'A balloon payment applies to Equal EMI and Equal Principal repayments';
  if (s.balloon_paise && loan.disbursed_paise && s.balloon_paise >= loan.disbursed_paise) errors.balloon = 'The balloon payment must be less than the Disbursed Amount';
  return { s, errors };
}

// ── Generate (Auto Prepare Repayment Schedule) ────────────────────────────────────────────────────────────────────
/**
 * loan: the Loan Master record (paise); raw: the settings; opts.rate: the rate to use (the current floating rate) — default the loan's.
 * → { rows, totals, emi, adjustments, warnings, settings, rate } or { errors }
 */
function generate(loan, raw, opts = {}) {
  const gaps = loanGaps(loan);
  if (gaps.length) return { errors: { loan: `Complete ${gaps.join(', ')} in the Loan Master first (Edit Loan)` } };
  const st = structureOf(loan);
  if (st.kind === 'split') return generateSplit(loan, raw, opts, st);
  const { s, errors } = cleanSettings(raw, loan);
  if (Object.keys(errors).length) return { errors, settings: s };
  const annual = opts.rate === undefined || opts.rate === null ? loan.rate_pct : opts.rate;
  const P = loan.disbursed_paise;
  const mpp = FREQ[s.frequency], ppy = 12 / mpp, r = annual / 100 / ppy;
  const flat = loan.interest_method === 'Fixed';
  const R = v => roundP(v, s.rounding);
  const rule = dayRule(s.first_emi_date, dayOf(loan));
  const M = s.moratorium_months / mpp;
  const n = s.instalments;
  const dates = [];
  for (let k = -M; k < n; k++) dates.push(shiftMonths(s.first_emi_date, k * mpp, rule));
  if (dates[0] <= s.disbursement_date) return { errors: { first_emi_date: `With a moratorium of ${s.moratorium_months} months the first payment would fall on ${LN.dmy(dates[0])}, not after the disbursement (${LN.dmy(s.disbursement_date)}) — move the First EMI Date later` }, settings: s };
  if (dates.length > MAX_ROWS) return { errors: { instalments: `At most ${MAX_ROWS} instalments` }, settings: s };

  const warnings = [], adjustments = [];
  const disb = s.disbursement_date;
  const ofTerm = (b, from, to) => (s.interest_basis === 'Actual Days' ? b * annual / 100 * yearFrac(from, to, s.day_count) : b * r);
  // broken period: from the disbursement to the start of the first payment's cycle (first payment date − one period)
  const cycleStart = shiftMonths(dates[0], -mpp, rule);
  const bpiFrac = s.repayment_type === 'Bullet Repayment' ? 0 : signedFrac(disb, cycleStart, s.day_count);
  const bpiDays = s.repayment_type === 'Bullet Repayment' ? 0 : U.daysBetween(disb, cycleStart);
  const rows = [];
  let bal = P;
  const push = (o, idx) => rows.push({ no: rows.length + 1, date: dates[idx], kind: 'regular', rate: annual, ...o });
  let bpiTotal = 0;

  // moratorium
  let morInterest = 0;
  for (let k = 0; k < M; k++) {
    const from = k === 0 ? disb : dates[k - 1];
    let i = R(flat ? P * r : (k === 0 && s.interest_basis === 'Actual Days' ? ofTerm(bal, cycleStart, dates[0]) : ofTerm(bal, from, dates[k])));
    if (k === 0) { bpiTotal = R((flat ? P : bal) * annual / 100 * bpiFrac); i += bpiTotal; }
    morInterest += i;
    if (s.moratorium_treatment === 'pay') push({ kind: 'moratorium', principal: 0, interest: i, emi: i, closing: bal }, k);
    else { bal += i; push({ kind: 'capitalised', principal: -i, interest: i, emi: 0, closing: bal }, k); }
  }

  const P1 = bal;
  const B = s.balloon_paise;
  const manual = s.emi_mode === 'manual';
  let emi = null;
  const TI = flat ? P * annual / 100 * loan.tenure_months / 12 : 0;         // flat: on the original principal for the tenure
  const IR = flat ? Math.max(0, TI - morInterest) : 0;
  if (flat && TI - morInterest < -0.5) warnings.push({ code: 'flat_moratorium', level: 'warn', message: 'The moratorium interest is more than the flat interest for the tenure — check the tenure and moratorium' });
  const exactEmi = s.repayment_type === 'Equal EMI' ? (flat ? (P1 + IR) / n : annuity(P1, r, n, B)) : null;
  if (s.repayment_type === 'Equal EMI') emi = manual ? s.emi_paise : R(exactEmi);
  // a typed EMI that is the calculated one rounded to the rupee (a lender's usual EMI): its small difference, carried over the
  // instalments with interest, is settled in the final instalment and shown there; a larger difference is flagged, never absorbed
  const rupeeRounded = manual && exactEmi !== null && Math.abs(emi - exactEmi) <= 100 ? Math.abs(emi - exactEmi) * (r && !flat ? ((1 + r) ** n - 1) / r : n) : 0;
  const tol = n * (s.rounding === 'Nearest Rupee' ? 100 : 1) + TOL + Math.ceil(rupeeRounded);
  let flatIntSoFar = 0;
  let ended = false;

  for (let j = 0; j < n && !ended; j++) {
    const idx = M + j;
    const from = idx === 0 ? disb : dates[idx - 1];
    const last = j === n - 1;
    let iReg;
    if (s.repayment_type === 'Bullet Repayment') iReg = R(flat ? IR : (s.interest_basis === 'Actual Days' ? ofTerm(bal, disb, dates[idx]) : bulletMonthly(bal, annual, disb, dates[idx], s.day_count)));
    else if (flat) iReg = last ? R(IR) - flatIntSoFar : R(IR / n);                 // flat: the last instalment takes the rounding remainder
    else iReg = R(idx === 0 && s.interest_basis === 'Actual Days' ? ofTerm(bal, cycleStart, dates[0]) : ofTerm(bal, from, dates[idx]));
    let bpi = 0;
    if (idx === 0 && s.repayment_type !== 'Bullet Repayment') { bpi = R((flat ? P : bal) * annual / 100 * bpiFrac); bpiTotal = bpi; }
    flatIntSoFar += iReg;
    const iTot = iReg + bpi;
    let principal, pay;
    const interest = iTot;
    const kind = last ? 'final' : 'regular';
    if (s.repayment_type === 'Equal EMI') {
      principal = s.broken_period === 'add' && bpi ? emi - iReg : emi - iTot;
      if (principal < 0) return { errors: { emi_amount: `The EMI of ${rupeeText(emi)} is less than the interest of ${rupeeText(iTot)} in instalment ${rows.length + 1} — the loan would never be repaid` }, settings: s };
    } else if (s.repayment_type === 'Equal Principal') principal = R((P1 - B) / n);
    else principal = 0;                                          // Interest Only, Bullet: the principal comes with the last instalment
    if (last) {
      const needed = bal;
      const diff = needed - principal;                           // + : the final instalment is higher than the regular one
      const genuine = !manual || Math.abs(diff) <= tol || (s.interest_basis === 'Actual Days' && Math.abs(diff) <= tol + Math.abs(emi || 0) * 0.02);
      if (s.repayment_type === 'Equal EMI' && !genuine) {
        pay = principal + interest;
        bal -= principal;
        push({ kind, principal, interest, emi: pay, closing: bal, flags: [bal > 0 ? 'not_repaid' : 'over_repaid'] }, idx);
        warnings.push({ code: bal > 0 ? 'not_repaid' : 'over_repaid', level: 'error',
          message: bal > 0 ? `With an EMI of ${rupeeText(emi)} a balance of ${rupeeText(bal)} is still outstanding after instalment ${rows.length} — check the EMI amount or the number of instalments (it was not moved into the last instalment)`
            : `With an EMI of ${rupeeText(emi)} the principal is over-repaid by ${rupeeText(-bal)} — check the EMI amount or the number of instalments` });
        break;
      }
      principal = needed;
      pay = principal + interest;
      if (diff !== 0 && s.repayment_type === 'Equal EMI') {
        const reasons = [];
        if (B) reasons.push('balloon payment');
        if (s.broken_period === 'within' && bpiTotal) reasons.push('broken-period interest taken within instalment 1');
        if (s.interest_basis === 'Actual Days') reasons.push('interest on actual days');
        if (Math.abs(diff - B) <= tol) reasons.push('rounding');
        adjustments.push({ no: rows.length + 1, amount: diff, reason: reasons.join(', ') || 'rounding', text: `Final instalment ${diff > 0 ? 'higher' : 'lower'} than the regular EMI by ${rupeeText(Math.abs(diff))} (${reasons.join(', ') || 'rounding'})` });
      }
    } else if (principal > bal) {                                // a typed EMI larger than needed: the loan ends early
      principal = bal;
      ended = true;
      warnings.push({ code: 'repaid_early', level: 'warn', message: `With an EMI of ${rupeeText(emi)} the loan is repaid in ${rows.length + 1} instalment(s), not ${M + n} — check the EMI amount` });
    }
    pay = principal + interest;
    bal -= principal;
    push({ kind: ended ? 'final' : kind, principal, interest, emi: pay, closing: bal }, idx);
  }
  if (bpiTotal) {
    warnings.push({ code: 'broken_period', level: 'info', message: `Broken-period interest of ${rupeeText(Math.abs(bpiTotal))}${bpiTotal < 0 ? ' less' : ''} for ${Math.abs(bpiDays)} day(s) (${LN.dmy(bpiDays > 0 ? disb : cycleStart)} → ${LN.dmy(bpiDays > 0 ? cycleStart : disb)}) — ${s.repayment_type === 'Equal EMI' ? BROKEN[s.broken_period].charAt(0).toLowerCase() + BROKEN[s.broken_period].slice(1) : 'in instalment 1'}` });
  }
  const last = rows[rows.length - 1];
  if (loan.end_date && last && last.date > loan.end_date) warnings.push({ code: 'after_end', level: 'info', message: `The last instalment falls on ${LN.dmy(last.date)}, after the loan's End Date (${LN.dmy(loan.end_date)})` });
  const months = s.moratorium_months + n * mpp;
  if (s.repayment_type !== 'Bullet Repayment' && loan.tenure_months && months !== loan.tenure_months) warnings.push({ code: 'tenure', level: 'info', message: `${s.moratorium_months ? `${s.moratorium_months} months of moratorium + ` : ''}${n} ${s.frequency.toLowerCase()} instalment(s) = ${months} months; the loan's tenure is ${loan.tenure_months} months` });
  if (st.kind !== 'legacy') s.terms_sig = LT.signature(st.T, loan);
  return { rows, totals: totalsOf(rows), emi, adjustments, warnings, settings: s, rate: annual, method: loan.interest_method };
}

// ── Different principal and interest dates (generateSplit) ────────────────────────────────────────────────────────
/**
 * Whole months and the part-month from a to b (a < b), counted back from b on the day rule: 31/03 → 30/04 = 1, 30/06 → 30/09 = 3,
 * 15/03 → 10/04 = 26/31. The rule is the leg's day when b is on it, else b's own day (its month's last day → 'last').
 */
function monthsBack(a, b, rule) {
  if (!(a < b)) return 0;
  const [y, m, d] = parts(b);
  const r = rule && LT.onDay(y, m, rule) === b ? rule : d === U.daysInMonth(y, m) ? 'last' : d;
  let k = 0;
  while (k < 1200 && shiftMonths(b, -(k + 1), r) >= a) k += 1;
  const anchor = k === 0 ? b : shiftMonths(b, -k, r);
  const rem = U.daysBetween(a, anchor);
  return k + (rem > 0 ? rem / U.daysBetween(shiftMonths(b, -(k + 1), r), anchor) : 0);
}
/**
 * Interest of one period (from, to] made of parts [{ from, to, bal, rate }] (the balance and rate of each part) — Monthly basis: rate ÷ 12
 * for the period's months (monthsBack), weighted by the parts' days; Actual Days: part by part on the day count.
 */
function periodInterest(segs, from, to, s, rule) {
  if (!(from < to)) return 0;
  if (s.interest_basis === 'Actual Days') return segs.reduce((a, g) => a + g.bal * g.rate / 100 * yearFrac(g.from, g.to, s.day_count), 0);
  const days = U.daysBetween(from, to);
  const w = segs.reduce((a, g) => a + g.bal * g.rate * U.daysBetween(g.from, g.to), 0) / days;
  return w / 100 / 12 * monthsBack(from, to, rule);
}
const SPLIT_METHODS = { equal: 'Equal principal instalments', amounts: 'Principal amounts as per the lender (one per principal date)' };

/** Settings of a split schedule → { s, errors } */
function cleanSplit(raw, loan, PD) {
  const R = raw || {};
  const errors = {};
  const get = (k, d) => (R[k] === undefined || R[k] === null || String(R[k]).trim() === '' ? d : String(R[k]).trim());
  const s = { structure: 'split' };
  const pick = (k, list, d) => { const v = get(k, d); if (!list.includes(v)) { errors[k] = `Choose the ${LABEL[k] || k}`; return d; } return v; };
  s.interest_basis = pick('interest_basis', BASES, 'Monthly');
  s.day_count = pick('day_count', DAY_COUNTS, 'Actual/365');
  s.rounding = pick('rounding', ROUNDINGS, 'Exact');
  s.principal_method = pick('principal_method', Object.keys(SPLIT_METHODS), 'equal');
  const dd = LN.toDate(get('disbursement_date', loan.start_date || ''));
  if (!dd) errors.disbursement_date = 'Disbursement Date must be a date (DD/MM/YYYY)';
  s.disbursement_date = dd || '';
  if (s.disbursement_date && loan.start_date && s.disbursement_date < loan.start_date) errors.disbursement_date = `The Disbursement Date cannot be before the loan's Start Date (${LN.dmy(loan.start_date)})`;
  s.amounts_paise = null;
  if (s.principal_method === 'amounts') {
    const list = Array.isArray(R.principal_amounts) ? R.principal_amounts : String(R.principal_amounts ?? '').split(/[\n;\t]+|,(?=\s)|\s{2,}/).map(x => x.trim()).filter(Boolean);
    const bad = [];
    const got = list.map(x => { const p = LN.toPaise(String(x).replace(/\/-$/, '')); if (p === undefined || p === null) bad.push(String(x).slice(0, 20)); return p; });
    if (bad.length) errors.principal_amounts = `Not an amount: ${bad.slice(0, 3).join(', ')}`;
    else if (got.length !== PD.length) errors.principal_amounts = `Enter one principal amount for each of the ${PD.length} principal date(s) — ${got.length} entered`;
    else s.amounts_paise = got;
  }
  return { s, errors };
}

function generateSplit(loan, raw, opts, st) {
  const td = LT.termDates(st.T, loan);
  const ID = td.interest, PD = td.principal;
  if (!ID.length || !PD.length) return { errors: { loan: `The repayment terms give no ${!ID.length ? 'interest' : 'principal'} due dates — complete the Repayment Terms & Frequency in Edit Loan` } };
  const { s, errors } = cleanSplit(raw, loan, PD);
  if (!errors.disbursement_date && (ID[0] <= s.disbursement_date || PD[0] <= s.disbursement_date)) errors.disbursement_date = `The first ${ID[0] <= PD[0] ? 'interest' : 'principal'} date (${LN.dmy(ID[0] <= PD[0] ? ID[0] : PD[0])}) must be after the Disbursement Date`;
  if (Object.keys(errors).length) return { errors, settings: s };
  const annual = opts.rate === undefined || opts.rate === null ? loan.rate_pct : opts.rate;
  const P = loan.disbursed_paise;
  const flat = loan.interest_method === 'Fixed';
  const R = v => roundP(v, s.rounding);
  const n = PD.length;
  let amounts = s.amounts_paise;
  if (!amounts) { const each = R(P / n); amounts = PD.map((_, k) => (k < n - 1 ? each : P - each * (n - 1))); }
  const pAt = new Map(PD.map((d, k) => [d, amounts[k]]));
  const lastP = PD[n - 1];
  const iSet = new Set(ID);
  const dates = [...new Set([...ID.filter(d => d <= lastP), ...PD])].sort();
  if (dates.length > MAX_ROWS) return { errors: { loan: `At most ${MAX_ROWS} rows` }, settings: s };
  const rule = LT.REGULAR.includes(st.T.interest.freq) ? st.T.interest.day : null;
  const warnings = [], adjustments = [];
  const rows = [];
  let bal = P, prevI = s.disbursement_date, segFrom = prevI, segs = [];
  for (const d of dates) {
    segs.push({ from: segFrom, to: d, bal: flat ? P : bal, rate: annual });
    segFrom = d;
    let interest = 0;
    const due = iSet.has(d);
    if (due || d === lastP) {
      interest = R(periodInterest(segs.filter(g => g.from < g.to), prevI, d, s, rule));
      if (!due && interest) adjustments.push({ no: rows.length + 1, amount: interest, reason: 'interest after the last interest date', text: `Interest from ${LN.dmy(prevI)} to ${LN.dmy(d)} (${rupeeText(interest)}) is taken with the final principal instalment — no interest date falls on or after it` });
      prevI = d; segs = [];
    }
    const principal = pAt.get(d) || 0;
    bal -= principal;
    rows.push({ no: rows.length + 1, date: d, kind: principal && interest ? 'regular' : principal ? 'principal' : 'interest', rate: annual, principal, interest, emi: principal + interest, closing: bal });
  }
  if (rows.length) rows[rows.length - 1].kind = 'final';
  const total = amounts.reduce((a, x) => a + x, 0);
  if (total !== P) {
    rows[rows.length - 1].flags = [bal > 0 ? 'not_repaid' : 'over_repaid'];
    warnings.push({ code: bal > 0 ? 'not_repaid' : 'over_repaid', level: 'error', message: `The principal amounts total ${rupeeText(total)}; the Disbursed Amount is ${rupeeText(P)} — ${bal > 0 ? `${rupeeText(bal)} is still outstanding after the last instalment` : `over-repaid by ${rupeeText(-bal)}`} (it was not moved into the last instalment)` });
  }
  const after = ID.filter(d => d > lastP).length;
  if (after) warnings.push({ code: 'interest_dates_after', level: 'info', message: `${after} interest date(s) after the last principal instalment (${LN.dmy(lastP)}) are left out — nothing is outstanding then` });
  const firstF = s.interest_basis === 'Monthly' ? monthsBack(s.disbursement_date, ID[0], rule) : null;
  if (firstF !== null && Math.abs(firstF - Math.round(firstF)) > 1e-9) warnings.push({ code: 'broken_period', level: 'info', message: `First interest period ${LN.dmy(s.disbursement_date)} → ${LN.dmy(ID[0])} is not a whole number of months (broken period: ${U.daysBetween(s.disbursement_date, ID[0])} days) — its interest is worked on the days` });
  if (loan.end_date && lastP > LT.boundOf(loan)) warnings.push({ code: 'after_end', level: 'info', message: `The last instalment falls on ${LN.dmy(lastP)}, after the loan's End Date (${LN.dmy(loan.end_date)})` });
  s.terms_sig = LT.signature(st.T, loan);
  s.interest_dates = ID.length; s.principal_dates = n;
  delete s.amounts_paise;
  if (s.principal_method === 'amounts') s.principal_amounts = amounts.map(p => (p / 100).toFixed(2)).join('\n');
  return { rows, totals: totalsOf(rows), emi: null, adjustments, warnings, settings: s, rate: annual, method: loan.interest_method };
}

/** Simple interest for a bullet loan on the Monthly basis: whole months at rate ÷ 12, the remaining days on actual days */
function bulletMonthly(bal, annual, from, to, dc) {
  const [y, m, d] = parts(from);
  let months = 0;
  while (shiftMonths(U.ymd(y, m, Math.min(d, 28)), months + 1, d) <= to) months += 1;
  const anchor = shiftMonths(from, months, d);
  return bal * annual / 100 * (months / 12) + bal * annual / 100 * yearFrac(anchor, to, dc);
}

function totalsOf(rows) {
  const t = { principal: 0, interest: 0, emi: 0, instalments: 0, rows: rows.length };
  for (const x of rows) { t.principal += x.principal || 0; t.interest += x.interest || 0; t.emi += x.emi || 0; if ((x.emi || 0) > 0) t.instalments += 1; }
  return t;
}

// ── Floating rate: Revise Interest Rate ───────────────────────────────────────────────────────────────────────────
/** Settings of a schedule that was imported or typed in, read from its rows (for a rate revision) */
function inferSettings(rows, loan) {
  const gaps = [];
  for (let i = 1; i < rows.length; i++) { const [a, b] = [parts(rows[i - 1].date), parts(rows[i].date)]; gaps.push((b[0] - a[0]) * 12 + (b[1] - a[1])); }
  gaps.sort((a, b) => a - b);
  const g = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
  const frequency = Object.keys(FREQ).find(k => FREQ[k] === g) || 'Monthly';
  const rupeesOnly = rows.every(x => [x.principal, x.interest, x.emi, x.closing].every(v => v === null || v === undefined || v % 100 === 0));
  const rep = rows.filter(x => x.kind !== 'moratorium' && x.kind !== 'capitalised');
  const body = rep.slice(0, -1);
  const same = (k, tolP) => body.length > 0 && body.every(x => Math.abs(x[k] - body[0][k]) <= tolP);
  let type = 'Equal EMI';
  if (body.length && body.every(x => x.principal === 0)) type = 'Interest Only';
  else if (!same('emi', TOL) && same('principal', TOL)) type = 'Equal Principal';
  return { frequency, repayment_type: type, interest_basis: 'Monthly', day_count: 'Actual/365', rounding: rupeesOnly ? 'Nearest Rupee' : 'Exact', disbursement_date: loan.start_date || '', balloon_paise: 0, inferred: true };
}
/** The EMI most instalments carry (the regular one) */
function regularEmi(rows) {
  const rep = rows.filter(x => x.kind !== 'moratorium' && x.kind !== 'capitalised' && (x.emi || 0) > 0);
  const body = rep.length > 1 ? rep.slice(0, -1) : rep;
  const count = new Map();
  for (const x of body) count.set(x.emi, (count.get(x.emi) || 0) + 1);
  let best = null, n = 0;
  for (const [v, c] of count) if (c > n || (c === n && v > best)) { best = v; n = c; }
  return { emi: best, equal: count.size === 1 || n >= body.length * 0.8 };
}

/**
 * version: { rows, settings } (settings null for an imported / typed schedule); input: { rate, effective_date, mode: 'keep_emi' |
 * 'keep_tenure' }; ctx: { oldRate } → { rows, kept, changed, emi, adjustments, warnings } or { errors }. Instalments due on or before the
 * effective date are kept exactly as they were; the instalment whose period holds the date pays the old rate for the days before it.
 */
function revise(version, loan, input, ctx = {}) {
  const errors = {};
  const rate = String(input.rate ?? '').replace(/[%\s]/g, '');
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(rate) || Number(rate) > 100) errors.rate = 'The revised rate must be a percentage per annum between 0 and 100 (up to four decimals)';
  const E = LN.toDate(input.effective_date);
  if (!E) errors.effective_date = 'Give the effective date (DD/MM/YYYY)';
  const split = (version.settings && version.settings.structure === 'split') || structureOf(loan).kind === 'split';
  const mode = split ? 'keep_principal' : ['keep_emi', 'keep_tenure'].includes(input.mode) ? input.mode : '';
  if (!mode) errors.mode = 'Choose how to recalculate: keep the EMI (revise the tenure) or keep the tenure (revise the EMI)';
  if (loan.interest_method === 'Fixed') errors.rate = 'This loan uses flat interest; a revised flat schedule is taken from the lender — import it (Import Revised Schedule)';
  if (Object.keys(errors).length) return { errors };
  const rows = version.rows || [];
  if (!rows.length) return { errors: { effective_date: 'The schedule has no instalments' } };
  const k = rows.findIndex(x => x.date > E);
  if (k < 0) return { errors: { effective_date: `No instalment falls after ${LN.dmy(E)} — the last one is on ${LN.dmy(rows[rows.length - 1].date)}` } };
  if (split) return reviseSplit(rows, k, E, Number(rate), loan, version.settings, ctx);
  const st = version.settings && !version.settings.inferred ? version.settings : inferSettings(rows, loan);
  const newA = Number(rate);
  const mpp = FREQ[st.frequency] || 1, ppy = 12 / mpp;
  const R = v => roundP(v, st.rounding);
  const kept = rows.slice(0, k).map(x => ({ ...x }));
  const rest = rows.slice(k);
  const oldA = rest[0].rate ?? ctx.oldRate ?? loan.rate_pct;
  const first = rows[0];
  const opening = (first.closing ?? 0) + (first.principal ?? 0);
  let bal = k ? rows[k - 1].closing : opening;
  if (bal === null || bal === undefined) return { errors: { effective_date: 'The closing balance before that date is missing in the schedule' } };
  const startDate = k ? rows[k - 1].date : (st.disbursement_date || loan.start_date);
  const dc = st.day_count || 'Actual/365';
  const actual = st.interest_basis === 'Actual Days';
  const int = (b, from, to, a) => (actual ? b * a / 100 * yearFrac(from, to, dc) : b * a / 100 / ppy);
  const blended = (b, from, to) => {
    if (E <= from) return int(b, from, to, newA);
    const D = U.daysBetween(from, to) || 1, d1 = Math.min(D, U.daysBetween(from, E));
    if (actual) return b / 100 * (oldA * yearFrac(from, E, dc) + newA * yearFrac(E, to, dc));
    return b / 100 / ppy * (oldA * d1 / D + newA * (D - d1) / D);
  };
  const day = dayRuleOfRows(rows);
  const out = [];
  const adjustments = [], warnings = [];
  let prev = startDate;
  const push = (o, date) => { out.push({ no: kept.length + out.length + 1, date, rate: newA, kind: 'regular', ...o }); prev = date; };
  const mor = rest.filter(x => x.kind === 'moratorium' || x.kind === 'capitalised');
  const rep = rest.filter(x => !(x.kind === 'moratorium' || x.kind === 'capitalised'));
  for (const x of mor) {
    const i = R(out.length === 0 ? blended(bal, prev, x.date) : int(bal, prev, x.date, newA));
    if (x.kind === 'capitalised') { bal += i; push({ kind: 'capitalised', principal: -i, interest: i, emi: 0, closing: bal }, x.date); }
    else push({ kind: 'moratorium', principal: 0, interest: i, emi: i, closing: bal }, x.date);
  }
  const type = st.repayment_type;
  const balloon = st.balloon_paise || 0;
  if (mode === 'keep_emi' && type !== 'Equal EMI') return { errors: { mode: `Keeping the EMI applies to Equal EMI schedules; this one is ${type} — keep the tenure` } };
  let emi = null;
  const r = newA / 100 / ppy;
  if (mode === 'keep_tenure') {
    if (type === 'Equal EMI') emi = R(annuity(bal, r, rep.length, balloon));
    rep.forEach((x, j) => {
      const lastRow = j === rep.length - 1;
      const interest = R(out.length === 0 ? blended(bal, prev, x.date) : int(bal, prev, x.date, newA));
      let principal = type === 'Equal EMI' ? emi - interest : x.principal;
      if (principal < 0 && type === 'Equal EMI') principal = 0;
      if (lastRow) {
        const diff = bal - principal;
        if (diff !== 0 && type === 'Equal EMI') adjustments.push({ no: kept.length + out.length + 1, amount: diff, reason: 'rate revision', text: `Final instalment ${diff > 0 ? 'higher' : 'lower'} than the revised EMI by ${rupeeText(Math.abs(diff))} (rounding / the blended first period${balloon ? ' / balloon' : ''})` });
        principal = bal;
      } else if (principal > bal) principal = bal;
      bal -= principal;
      push({ kind: lastRow ? 'final' : 'regular', principal, interest, emi: principal + interest, closing: bal }, x.date);
    });
  } else {
    emi = regularEmi(rows.slice(k)).emi || regularEmi(rows).emi;
    let date = rep.length ? rep[0].date : shiftMonths(prev, mpp, day);
    let j = 0;
    while (bal > 0) {
      if (out.length + kept.length >= MAX_ROWS) return { errors: { mode: `At ${newA}% the EMI of ${rupeeText(emi)} would need more than ${MAX_ROWS} instalments — keep the tenure instead` } };
      const interest = R(out.length === 0 ? blended(bal, prev, date) : int(bal, prev, date, newA));
      let principal = emi - interest;
      if (principal <= 0) return { errors: { mode: `At ${newA}% the EMI of ${rupeeText(emi)} no longer covers the interest (${rupeeText(interest)}) — keep the tenure (revise the EMI) instead` } };
      const lastRow = principal >= bal;
      if (lastRow) principal = bal;
      bal -= principal;
      push({ kind: lastRow ? 'final' : 'regular', principal, interest, emi: principal + interest, closing: bal }, date);
      j += 1;
      date = j < rep.length ? rep[j].date : shiftMonths(date, mpp, day);
    }
    const before = rep.length, after = out.length - mor.length;
    if (after !== before) warnings.push({ code: 'tenure_changed', level: 'info', message: `At ${newA}% the same EMI of ${rupeeText(emi)} repays the loan in ${after} instalment(s) instead of ${before} — the last one on ${LN.dmy(out[out.length - 1].date)}` });
  }
  if (out.length && E > (k ? rows[k - 1].date : startDate)) out[0].rate_note = `${oldA}% up to ${LN.dmy(U.addDays(E, -1))}, ${newA}% from ${LN.dmy(E)}`;
  return { rows: [...kept, ...out], kept: kept.length, changed: out.length, emi, adjustments, warnings, settings: st, old_rate: oldA, rate: newA, effective_date: E, mode };
}
/**
 * A rate revision of a schedule with its own principal plan (different principal and interest dates): the principal stays as it is; the
 * interest of each interest date after the effective date is worked again — the old rate up to the day before it, the new rate from it.
 */
function reviseSplit(rows, k, E, newA, loan, settings, ctx) {
  const st = settings || {};
  const s = { interest_basis: st.interest_basis || 'Monthly', day_count: st.day_count || 'Actual/365' };
  const rnd = st.rounding || (rows.every(x => [x.principal, x.interest].every(v => v === null || v === undefined || v % 100 === 0)) ? 'Nearest Rupee' : 'Exact');
  const R = v => roundP(v, rnd);
  const flat = loan.interest_method === 'Fixed';
  const first = rows[0];
  const opening = (first.closing ?? 0) + (first.principal ?? 0);
  const oldA = rows[k].rate ?? ctx.oldRate ?? loan.rate_pct;
  const T = LT.repaymentOf(loan);
  const rule = T && !T.migrated && LT.REGULAR.includes(T.interest.freq) ? T.interest.day : null;
  const isI = x => (x.interest || 0) !== 0 || x.kind === 'final';
  let pIdx = -1;                                                   // the last interest row before the first changed one
  for (let j = k - 1; j >= 0; j--) if (isI(rows[j])) { pIdx = j; break; }
  const out = rows.map(x => ({ ...x }));
  const balAfter = j => (j < 0 ? opening : out[j].closing ?? 0);   // the balance from row j's date to the next row
  for (let j = k; j < out.length; j++) {
    if (!isI(rows[j])) continue;
    const prevI = pIdx < 0 ? (st.disbursement_date || loan.start_date) : out[pIdx].date;
    const segs = [];
    for (let q = pIdx + 1; q <= j; q++) {
      const from = q === pIdx + 1 ? prevI : out[q - 1].date, to = out[q].date;
      const bal = flat ? opening : balAfter(q - 1);
      if (from < E && E < to) segs.push({ from, to: E, bal, rate: oldA }, { from: E, to, bal, rate: newA });
      else segs.push({ from, to, bal, rate: from >= E ? newA : oldA });
    }
    const interest = R(periodInterest(segs.filter(g => g.from < g.to), prevI, out[j].date, s, rule));
    out[j] = { ...out[j], interest, emi: (out[j].principal || 0) + interest, rate: newA };
    if (prevI < E && E < out[j].date) out[j].rate_note = `${oldA}% up to ${LN.dmy(U.addDays(E, -1))}, ${newA}% from ${LN.dmy(E)}`;
    pIdx = j;
  }
  for (let j = k; j < out.length; j++) { out[j].no = j + 1; if (!isI(rows[j])) out[j].rate = newA; }
  return { rows: out, kept: k, changed: out.length - k, emi: null, adjustments: [], warnings: [{ code: 'principal_kept', level: 'info', message: 'Principal instalments are unchanged; the interest after the effective date is recalculated at the revised rate' }], settings: st, old_rate: oldA, rate: newA, effective_date: E, mode: 'keep_principal' };
}
function dayRuleOfRows(rows) {
  const days = rows.map(x => x.date).filter(Boolean);
  if (days.length && days.every(d => { const [y, m, dd] = parts(d); return dd === U.daysInMonth(y, m); }) && days.some(d => +d.slice(8, 10) < 31)) return 'last';
  const count = new Map();
  for (const d of days) count.set(+d.slice(8, 10), (count.get(+d.slice(8, 10)) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] || 1;
}

// ── Rows typed in or imported: parsing, calculation assistance, checks ───────────────────────────────────────────
/** "1,00,000.50", "100,000.50", "1.00.000,50", "(2,500)", "₹ 3,50,000", "Rs. 97,500/-", "-" → rupees (number); null blank; NaN unreadable */
function parseAmount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let s = String(v ?? '').replace(/ /g, ' ').trim();
  if (!s) return null;
  if (/^[-–—]+$/.test(s)) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/\s*(\/-|\/=)$/, '').trim();
  if (/^[-–]/.test(s)) { neg = !neg; s = s.replace(/^[-–]\s*/, ''); }
  s = s.replace(/(\d)\s+(?=\d)/g, '$1');
  if (!/^[\d.,]+$/.test(s)) return NaN;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastComma > lastDot && (s.match(/\./g) || []).length !== 1 && /,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');        // 1.00.000,50
  else if (lastComma > lastDot && lastDot >= 0) s = s.replace(/\./g, '').replace(',', '.');                                                // 100.000,50
  else if (lastDot === -1 && (s.match(/,/g) || []).length === 1 && /,\d{1,2}$/.test(s)) s = s.replace(',', '.');                          // 2500,50
  else s = s.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const n = Number(s);
  return neg ? -n : n;
}
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
/**
 * A date as written in a schedule → { iso, month_only } or null. order 'dmy' (Indian, the default) or 'mdy' (for a column written the
 * US way). Excel serial numbers are read too.
 */
function parseDate(v, order = 'dmy') {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000); return { iso: d.toISOString().slice(0, 10) }; }
  const s = String(v).replace(/ /g, ' ').trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/\s+/g, ' ');
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return real(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(s);
  if (m) { const y = yy(m[3]); return order === 'mdy' ? real(y, +m[1], +m[2]) : real(y, +m[2], +m[1]); }
  m = /^(\d{1,2})[-/. ,]*([A-Za-z]{3,9})\.?[-/. ,]*(\d{2}|\d{4})$/.exec(s);
  if (m && MON[m[2].slice(0, 4).toLowerCase()] !== undefined) return real(yy(m[3]), MON[m[2].slice(0, 4).toLowerCase()], +m[1]);
  if (m && MON[m[2].slice(0, 3).toLowerCase()]) return real(yy(m[3]), MON[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = /^([A-Za-z]{3,9})\.?[-/. ]*(\d{1,2})[, ]+(\d{4})$/.exec(s);
  if (m && MON[m[1].slice(0, 3).toLowerCase()]) return real(+m[3], MON[m[1].slice(0, 3).toLowerCase()], +m[2]);
  m = /^([A-Za-z]{3,9})\.?[-/ ']*(\d{2}|\d{4})$/.exec(s);                                                // "Apr-2026", "April 26": month only
  if (m && MON[m[1].slice(0, 3).toLowerCase()]) return { iso: U.ymd(yy(m[2]), MON[m[1].slice(0, 3).toLowerCase()], 1), month_only: true };
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);                                                                    // "04/2026"
  if (m && +m[1] >= 1 && +m[1] <= 12) return { iso: U.ymd(+m[2], +m[1], 1), month_only: true };
  return null;
}
const yy = t => (t.length === 2 ? 2000 + Number(t) : Number(t));
function real(y, m, d) { const iso = U.ymd(y, m, d); return y >= 1990 && y <= 2100 && U.isDate(iso) ? { iso } : null; }
/** Which way a date column is written: 'dmy' unless the values only make sense (or only run in order) month-first */
function dateOrder(values) {
  const pairs = values.map(v => /^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}$/.exec(String(v ?? '').trim())).filter(Boolean);
  if (!pairs.length) return 'dmy';
  if (pairs.some(p => +p[1] > 12)) return 'dmy';
  if (pairs.some(p => +p[2] > 12)) return 'mdy';
  const inOrder = order => { const d = values.map(v => parseDate(v, order)?.iso).filter(Boolean); return d.every((x, i) => i === 0 || x > d[i - 1]); };
  return !inOrder('dmy') && inOrder('mdy') ? 'mdy' : 'dmy';
}

const FIELDS = ['no', 'date', 'principal', 'interest', 'emi', 'closing'];
const AMOUNTS = ['principal', 'interest', 'emi', 'closing'];
const FIELD_LABEL = { no: 'Sr. No.', date: 'Date of EMI', principal: 'Principal Amount', interest: 'Interest Amount', emi: 'EMI Amount', closing: 'Closing Balance' };

/**
 * Rows of a schedule typed in or extracted → checked rows. input rows: { no, date, principal, interest, emi, closing } as typed / read
 * (rupees, any format), optional src { field: 'lender' | 'ocr' | 'user' }, conf { field: OCR confidence 0–100 }, opening (a row's own
 * opening balance, when the lender's file has that column). opts: { opening (paise: the disbursed amount, for instalment 1), instalmentDay }.
 * A value missing where the others give it uniquely is calculated and marked 'calc'; nothing else is filled in. Figures that do not agree
 * are flagged, never changed. → { rows, issues, can_save, counts }
 */
function checkRows(input, opts = {}) {
  const rows = [];
  const issues = [];
  const list = Array.isArray(input) ? input.slice(0, MAX_ROWS) : [];
  if (Array.isArray(input) && input.length > MAX_ROWS) issues.push({ level: 'error', code: 'too_many', text: `At most ${MAX_ROWS} instalments` });
  const order = dateOrder(list.map(r => r && r.date));
  let prevClosing = opts.opening ?? null;
  const seenNo = new Map(), seenDate = new Map();
  list.forEach((r0, i) => {
    const r = r0 || {};
    const src = { ...(r.src || {}) };
    const conf = r.conf || {};
    const flags = [];
    const flag = (field, code, level, text) => flags.push({ field, code, level, text });
    const out = { no: null, date: '', principal: null, interest: null, emi: null, closing: null, src, raw: {} };
    // Sr. No.
    const noText = String(r.no ?? '').trim();
    if (noText) { const n = Number(noText.replace(/[.)]$/, '')); if (Number.isInteger(n) && n >= 0) out.no = n; else { out.raw.no = noText; flag('no', 'unreadable', 'error', `"${noText}" is not a serial number`); } }
    if (out.no === null && !out.raw.no) { out.no = i + 1; src.no = 'calc'; }
    // date
    const dText = r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date;
    if (dText === null || dText === undefined || String(dText).trim() === '') flag('date', 'missing', 'error', 'Date of EMI is missing');
    else {
      const d = parseDate(dText, order);
      if (!d) { out.raw.date = String(dText); flag('date', 'unreadable', 'error', `"${String(dText).slice(0, 40)}" is not a date`); }
      else if (d.month_only && opts.instalmentDay) {
        const [y, m] = parts(d.iso);
        out.date = onDay(y, m, opts.instalmentDay === 'last' ? 'last' : Number(opts.instalmentDay));
        src.date = 'calc';
        flag('date', 'month_only', 'warn', `Only the month was given (${String(dText).slice(0, 20)}) — the day is the loan's Monthly Instalment Date; check it`);
      } else if (d.month_only) { out.date = d.iso; flag('date', 'month_only', 'warn', 'Only the month was given — check the day'); }
      else out.date = d.iso;
    }
    // amounts
    for (const k of AMOUNTS) {
      const v = r[k];
      const a = parseAmount(v);
      if (a === null) continue;
      if (Number.isNaN(a)) { out.raw[k] = String(v).slice(0, 40); flag(k, 'unreadable', 'error', `"${String(v).slice(0, 40)}" is not an amount`); continue; }
      const p = Math.round(a * 100);
      if (Math.abs(a * 100 - p) > 1e-6) flag(k, 'precision', 'info', `${a} has more than two decimals — kept as ${(p / 100).toFixed(2)}`);
      out[k] = p;
      if (!src[k]) src[k] = 'user';
    }
    for (const k of FIELDS) if (conf[k] !== undefined && conf[k] < 60 && out.raw[k] === undefined) flag(k, 'ocr_verify', 'warn', (r.repaired || []).includes(k) ? 'Read from a scan with its punctuation corrected (a comma read as a full stop, or a missing decimal point) — check it against the lender\'s file' : `Read from a scan with low confidence (${Math.round(conf[k])}%) — check it against the lender's file`);
    // calculation assistance: only what the other figures give exactly
    const has = k => out[k] !== null && out.raw[k] === undefined;
    const fill = (k, v) => { out[k] = v; src[k] = 'calc'; };
    if (!has('emi') && has('principal') && has('interest') && out.raw.emi === undefined) fill('emi', out.principal + out.interest);
    else if (!has('principal') && has('emi') && has('interest') && out.raw.principal === undefined) fill('principal', out.emi - out.interest);
    else if (!has('interest') && has('emi') && has('principal') && out.raw.interest === undefined) fill('interest', out.emi - out.principal);
    const open = r.opening !== undefined && r.opening !== null && r.opening !== '' ? Math.round((parseAmount(r.opening) || 0) * 100) : null;
    const before = open !== null && !Number.isNaN(open) ? open : prevClosing;
    if (!has('closing') && out.raw.closing === undefined && before !== null && has('principal')) fill('closing', before - out.principal);
    // checks: differences are shown, never corrected
    const cls = d => (Math.abs(d) <= TOL ? ['rounding', 'warn'] : ['mismatch', 'error']);
    if (has('emi') && has('principal') && has('interest') && src.emi !== 'calc' && src.principal !== 'calc' && src.interest !== 'calc') {
      const d = out.emi - (out.principal + out.interest);
      if (d) { const [c, l] = cls(d); flag('emi', `emi_${c}`, l, `EMI ${rupeeText(out.emi)} ≠ Principal + Interest (${rupeeText(out.principal + out.interest)}) — difference ${rupeeText(d)}`); }
    }
    if (has('closing') && src.closing !== 'calc' && before !== null && has('principal')) {
      const d = out.closing - (before - out.principal);
      if (d) { const [c, l] = cls(d); flag('closing', `closing_${c}`, l, `Closing Balance ${rupeeText(out.closing)} ≠ ${i === 0 && open === null ? 'Disbursed Amount' : 'previous Closing Balance'} − Principal (${rupeeText(before - out.principal)}) — difference ${rupeeText(d)}`); }
    }
    for (const k of AMOUNTS) if (!has(k) && out.raw[k] === undefined) flag(k, 'missing', 'error', `${FIELD_LABEL[k]} is missing`);
    if (has('interest') && out.interest < 0) flag('interest', 'negative', 'warn', 'Interest is negative — check it');
    if (has('principal') && out.principal < 0) flag('principal', 'negative', 'info', 'Negative principal: interest added to the principal (capitalised)');
    // order and duplicates
    if (out.no !== null && src.no !== 'calc') { if (seenNo.has(out.no)) flag('no', 'duplicate_no', 'error', `Sr. No. ${out.no} appears again (row ${seenNo.get(out.no) + 1})`); else seenNo.set(out.no, i); }
    if (out.date) {
      if (seenDate.has(out.date)) flag('date', 'duplicate_date', 'error', `${LN.dmy(out.date)} appears again (row ${seenDate.get(out.date) + 1}) — a duplicate instalment?`);
      else seenDate.set(out.date, i);
      const prev = rows.length ? rows[rows.length - 1].date : '';
      if (prev && out.date < prev) flag('date', 'date_order', 'error', `Earlier than the previous instalment (${LN.dmy(prev)})`);
      if (opts.termDates && src.date !== 'calc') {
        if (!opts.termDates.has(out.date)) flag('date', 'other_day', 'info', 'Not a due date of the loan\'s repayment terms (Edit Loan → Repayment Terms & Frequency)');
      } else if (opts.instalmentDay && src.date !== 'calc') {
        const [y, m, d] = parts(out.date);
        const want = opts.instalmentDay === 'last' ? U.daysInMonth(y, m) : Math.min(Number(opts.instalmentDay), U.daysInMonth(y, m));
        if (d !== want) flag('date', 'other_day', 'info', `Not on the Monthly Instalment Date (${opts.instalmentDay === 'last' ? 'last day' : LN.ordinal(Number(opts.instalmentDay))})`);
      }
    }
    if (has('closing')) prevClosing = out.closing;
    else if (prevClosing !== null && has('principal')) prevClosing -= out.principal;
    else prevClosing = null;
    out.kind = has('principal') && out.principal < 0 && (out.emi || 0) === 0 ? 'capitalised' : 'regular';
    out.flags = flags;
    rows.push(out);
  });
  const all = rows.flatMap((x, i) => x.flags.map(f => ({ ...f, row: i })));
  const counts = {
    missing: all.filter(f => f.code === 'missing').length, unreadable: all.filter(f => f.code === 'unreadable').length, mismatch: all.filter(f => /_mismatch$/.test(f.code)).length,
    rounding: all.filter(f => /_rounding$/.test(f.code)).length, duplicates: all.filter(f => /^duplicate_/.test(f.code)).length, order: all.filter(f => f.code === 'date_order').length,
    verify: all.filter(f => f.code === 'ocr_verify' || f.code === 'month_only').length, calc: rows.reduce((a, x) => a + Object.values(x.src).filter(v => v === 'calc').length, 0),
  };
  if (!rows.length) issues.push({ level: 'error', code: 'empty', text: 'No instalments' });
  if (rows.length) {
    const last = rows[rows.length - 1];
    if (last.closing !== null && last.closing !== 0) issues.push({ level: Math.abs(last.closing) <= TOL ? 'warn' : 'error', code: 'final_balance', text: `The Closing Balance after the last instalment is ${rupeeText(last.closing)}, not ₹0` });
  }
  // a final save needs every figure and date readable, in order and without duplicates; differences need the user's confirmation
  const blocking = counts.missing + counts.unreadable + counts.duplicates + counts.order + (issues.some(x => x.code === 'empty' || x.code === 'too_many') ? 1 : 0);
  return { rows, issues, counts, can_save: blocking === 0, needs_confirm: counts.mismatch > 0 || issues.some(x => x.code === 'final_balance'), order };
}

/** Rows ready to store (paise; the source of each figure kept) */
const storeRows = checked => checked.rows.map(x => ({ no: x.no, date: x.date, principal: x.principal, interest: x.interest, emi: x.emi, closing: x.closing, kind: x.kind || 'regular', rate: x.rate ?? null, src: x.src || {}, flags: (x.flags || []).filter(f => f.level !== 'info').map(f => f.code) }));

// ── Summary (the KPI cards) ───────────────────────────────────────────────────────────────────────────────────────
/** rows (paise, in date order) → the cards: totals, first / last / next EMI, the scheduled outstanding on `asOf`, remaining instalments */
function kpis(rows, { today, asOf, opening }) {
  const t = totalsOf(rows);
  const paid = rows.filter(x => (x.emi || 0) > 0);
  const next = paid.find(x => x.date >= today) || null;
  const on = asOf || today;
  const done = rows.filter(x => x.date <= on);
  const open0 = opening ?? (rows.length ? (rows[0].closing ?? 0) + (rows[0].principal ?? 0) : null);
  const reg = regularEmi(rows);
  return {
    total_principal: t.principal, total_interest: t.interest, total_repayment: t.emi, instalments: t.instalments, rows: t.rows,
    first_date: paid[0]?.date || '', last_date: rows[rows.length - 1]?.date || '',
    next_date: next ? next.date : '', next_emi: next ? next.emi : null,
    as_of: on, scheduled_outstanding: done.length ? done[done.length - 1].closing : open0,
    remaining: paid.filter(x => x.date >= today).length, past: paid.filter(x => x.date < today).length,
    regular_emi: reg.emi, emi_equal: reg.equal,
    ...legKpis(rows, today),
  };
}
/** Next and remaining interest / principal instalments (counted separately: one row may carry both) */
function legKpis(rows, today) {
  const leg = k => { const all = rows.filter(x => (x[k] || 0) > 0); const nx = all.find(x => x.date >= today) || null; return [nx, all.filter(x => x.date >= today).length, all.length]; };
  const [ni, ri, ti] = leg('interest'), [np, rp, tp] = leg('principal');
  return { next_interest_date: ni ? ni.date : '', next_interest: ni ? ni.interest : null, remaining_interest: ri, interest_instalments: ti,
    next_principal_date: np ? np.date : '', next_principal: np ? np.principal : null, remaining_principal: rp, principal_instalments: tp };
}

// ── Reconciliation with the Loan Master (import preview) ──────────────────────────────────────────────────────────
/**
 * loan (paise), rows (checked, paise), opts: { system: generated schedule on the master's terms (or null), verify: count of values to check }
 * → [{ key, label, master, imported, diff, status: 'matched' | 'rounding' | 'mismatch' | 'missing' | 'verify', note }] — only what is
 * available and comparable.
 */
function reconcile(loan, rows, opts = {}) {
  const out = [];
  const n = rows.length;
  const money = (key, label, a, b, note) => {
    if (a === null || a === undefined) return;
    if (b === null || b === undefined) { out.push({ key, label, master: a, imported: null, diff: null, status: 'missing', note: note || 'Not available in the schedule', kind: 'money' }); return; }
    const d = b - a;
    out.push({ key, label, master: a, imported: b, diff: d, status: d === 0 ? 'matched' : Math.abs(d) <= Math.max(TOL, n * 100) ? 'rounding' : 'mismatch', note: note || '', kind: 'money' });
  };
  const have = k => rows.length > 0 && rows.every(x => x[k] !== null && x[k] !== undefined);
  const sum = k => rows.reduce((a, x) => a + (x[k] || 0), 0);
  money('principal', 'Disbursed Amount / Total Principal', loan.disbursed_paise, have('principal') ? sum('principal') : null);
  const dates = rows.map(x => x.date).filter(Boolean);
  const T = LT.repaymentOf(loan);
  if (T && !T.migrated) {
    const td = LT.termDates(T, loan);
    const date = (key, label, master, got) => { if (!master) return; out.push({ key, label, master, imported: got || null, diff: null, status: !got ? 'missing' : got === master ? 'matched' : got.slice(0, 7) === master.slice(0, 7) ? 'verify' : 'mismatch', note: got && got !== master ? 'As per the Repayment Terms & Frequency of the Loan Master' : '', kind: 'date' }); };
    const count = (key, label, master, got) => out.push({ key, label, master, imported: got, diff: got - master, status: got === master ? 'matched' : 'mismatch', note: '', kind: 'count' });
    const iRows = rows.filter(x => (x.interest || 0) > 0), pRows = rows.filter(x => (x.principal || 0) > 0);
    if (T.same === 'Yes') { count('tenure', 'Instalments (as per the repayment terms)', td.all.length, rows.length); date('first', 'First EMI Date', td.all[0] && td.all[0].date, dates[0]); }
    else {
      count('interest_count', 'Interest instalments', td.interest.length, iRows.length); count('principal_count', 'Principal instalments', td.principal.length, pRows.length);
      date('first_interest', 'First Interest Date', td.interest[0], iRows[0] && iRows[0].date); date('first_principal', 'First Principal Date', td.principal[0], pRows[0] && pRows[0].date);
    }
    const due = new Set(td.all.map(x => x.date));
    const off = dates.filter(d => !due.has(d)).length;
    if (off) out.push({ key: 'off_dates', label: 'Dates not due under the repayment terms', master: null, imported: off, diff: null, status: 'verify', note: 'Marked in the table', kind: 'count' });
  } else if (loan.tenure_months) {
    const gaps = dates.slice(1).map((d, i) => { const [a, b] = [parts(dates[i]), parts(d)]; return (b[0] - a[0]) * 12 + (b[1] - a[1]); }).sort((a, b) => a - b);
    const mpp = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
    const expect = FREQ_BY_GAP[mpp] ? Math.ceil(loan.tenure_months / mpp) : null;
    if (expect === null) out.push({ key: 'tenure', label: 'Tenure / Instalments', master: loan.tenure_months, imported: n, diff: null, status: 'verify', note: 'The instalments are not monthly, quarterly, half-yearly or yearly — check the count', kind: 'count' });
    else out.push({ key: 'tenure', label: 'Tenure / Instalments', master: expect, imported: n, diff: n - expect, status: n === expect ? 'matched' : 'mismatch', note: `${loan.tenure_months} months${mpp > 1 ? `, ${FREQ_BY_GAP[mpp].toLowerCase()}` : ''}`, kind: 'count' });
  }
  if (loan.start_date && dates.length && !(T && !T.migrated)) {
    const exp = firstDue(loan.start_date, loan.instalment_day, 1);
    out.push({ key: 'first', label: 'First EMI Date', master: exp, imported: dates[0], diff: null, status: exp === dates[0] ? 'matched' : 'verify', note: exp === dates[0] ? '' : 'Expected from the Start Date and the Monthly Instalment Date (the master has no first EMI date) — check against the sanction letter', kind: 'date' });
  }
  if (loan.end_date && dates.length) {
    const last = dates[dates.length - 1];
    out.push({ key: 'last', label: 'Last EMI Date / End Date', master: loan.end_date, imported: last, diff: null, status: last === loan.end_date ? 'matched' : last.slice(0, 7) === loan.end_date.slice(0, 7) ? 'verify' : 'mismatch', note: last === loan.end_date ? '' : last.slice(0, 7) === loan.end_date.slice(0, 7) ? 'Same month, another day' : '', kind: 'date' });
  }
  money('closing', 'Final Closing Balance', 0, rows.length ? rows[rows.length - 1].closing : null);
  if (opts.system && !opts.system.errors && have('interest')) {
    const d = sum('interest') - opts.system.totals.interest;
    out.push({ key: 'interest', label: 'Total Interest (system calculation on the master\'s terms)', master: opts.system.totals.interest, imported: sum('interest'), diff: d,
      status: d === 0 ? 'matched' : Math.abs(d) <= Math.max(TOL, n * 100) ? 'rounding' : 'verify', note: d && Math.abs(d) > Math.max(TOL, n * 100) ? 'The lender\'s figures are kept; the difference usually comes from the lender\'s method (broken period, actual days, rounding)' : '', kind: 'money' });
  }
  if (opts.verify) out.push({ key: 'verify', label: 'Values to check (scan / month-only dates)', master: null, imported: opts.verify, diff: null, status: 'verify', note: 'Marked in the table', kind: 'count' });
  if (opts.missing) out.push({ key: 'missing', label: 'Missing or unreadable values', master: null, imported: opts.missing, diff: null, status: 'missing', note: 'Marked in the table — enter them before confirming', kind: 'count' });
  return out;
}
const FREQ_BY_GAP = { 1: 'Monthly', 3: 'Quarterly', 6: 'Half-Yearly', 12: 'Yearly' };

/** A stable fingerprint of a schedule's figures (the same schedule twice is not a new version) */
const rowsHash = rows => U.sha256(JSON.stringify(rows.map(x => [x.date, x.principal, x.interest, x.emi, x.closing])));

module.exports = {
  FREQ, TYPES, BASES, DAY_COUNTS, ROUNDINGS, MORATORIUM, BROKEN, SOURCES, TOL, MAX_ROWS, LABEL, FIELDS, AMOUNTS, FIELD_LABEL,
  shiftMonths, dayRule, firstDue, yearFrac, roundP, annuity, loanGaps, defaults, cleanSettings, generate, totalsOf, inferSettings, regularEmi, revise,
  dayOf, structureOf, monthsBack, periodInterest, generateSplit, reviseSplit, legKpis, SPLIT_METHODS,
  parseAmount, parseDate, dateOrder, checkRows, storeRows, kpis, reconcile, rowsHash,
};
