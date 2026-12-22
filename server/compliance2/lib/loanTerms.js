/**
 * Loans → Repayment Terms & Frequency (22 Dec 2026): when principal and interest fall due — the same dates (one set of terms) or
 * different dates / frequencies (an Interest leg and a Principal leg, each on its own). Replaces the single "Monthly Instalment Date".
 *
 * Stored on the loan record as `repayment`:
 *   { same: 'Yes' | 'No', interest: leg, principal: leg }            (with same = 'Yes' both legs are the same terms)
 *   leg = { freq: 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | 'bullet' | 'custom', day: 1…31 | 'last' | null,
 *           first: ISO, last: ISO, last_auto: true | false, cycle: '' | 'fy' | 'every' | 'months', months: [1…12], month: 1…12 | null,
 *           dates: [ISO] (custom), final: ISO (bullet / on maturity) }
 * Due dates of a leg:
 *   Monthly                        every month on the day
 *   Quarterly / Half-Yearly        cycle 'fy' (Jun, Sep, Dec, Mar / Sep, Mar), 'every' (3 / 6 months from the First EMI Date) or 'months'
 *   Yearly                         the chosen month every year
 *   Bullet / On Maturity           one date (Final Repayment Date);  Custom: the dates entered
 * The First EMI Date is always the first due date (a quarterly loan need not start on a quarter end); after it the cycle follows. A day
 * a month does not have (31st in June, 29th–31st in February) becomes that month's last day; the next month goes back to the chosen
 * day. The Last EMI Date is calculated (the last due date up to the later of the End Date and Start Date + Tenure) unless typed in.
 *
 * Loans saved before (only `instalment_day`) are read as: same dates, Monthly, on that day ("carried over") — the record itself is not
 * changed until someone saves it in Edit Loan; a saved schedule whose dates do not follow those terms marks the loan for review.
 */

'use strict';

const U = require('./util');

const FREQS = ['monthly', 'quarterly', 'half_yearly', 'yearly', 'bullet', 'custom'];
const REGULAR = ['monthly', 'quarterly', 'half_yearly', 'yearly'];
const MONTHS_PER = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const FREQ_LABEL = { monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half-Yearly', yearly: 'Yearly', bullet: 'Bullet', custom: 'Custom' };
const BULLET_LABEL = { both: 'Bullet', interest: 'On Maturity', principal: 'Bullet Repayment' };
const DUE_LABEL = { monthly: 'Monthly EMI Date', quarterly: 'Quarterly EMI Date', half_yearly: 'Half-Yearly EMI Date', yearly: 'Yearly EMI Date', bullet: 'Final Repayment Date', custom: 'Custom Repayment Dates' };
const CYCLES = {
  quarterly: [['fy', 'Financial Year Quarter End (Jun, Sep, Dec, Mar)'], ['every', 'Every three months from the First EMI Date'], ['months', 'Custom months']],
  half_yearly: [['fy', 'September and March'], ['every', 'Every six months from the First EMI Date'], ['months', 'Custom months']],
};
const FY_MONTHS = { quarterly: [3, 6, 9, 12], half_yearly: [3, 9] };
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MAX_DATES = 720;
const LEG_NAME = { common: 'Repayment', interest: 'Interest', principal: 'Principal' };

const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
const dmy = iso => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
const blank = v => v === undefined || v === null || String(v).trim() === '';
function toDate(v) {
  if (blank(v)) return '';
  const s = String(v).trim();
  if (U.isDate(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return undefined;
  const iso = U.ymd(+m[3], +m[2], +m[1]);
  return U.isDate(iso) ? iso : undefined;
}
const parts = iso => [+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10)];
/** The due date of a month on a day rule (a day the month does not have → its last day) */
const onDay = (y, m, day) => U.ymd(y, m, day === 'last' ? U.daysInMonth(y, m) : Math.min(Number(day), U.daysInMonth(y, m)));
const dayText = day => (day === 'last' ? 'Last Day' : day ? ordinal(Number(day)) : '—');
/** Start Date + tenure, on the same day (a shorter month's last day) */
function anniversary(start, months) {
  if (!U.isDate(start) || !Number.isInteger(months) || months < 1) return '';
  const [y, m, d] = parts(start);
  const [ny, nm] = U.addMonths(y, m, months);
  return U.ymd(ny, nm, Math.min(d, U.daysInMonth(ny, nm)));
}
/** The last date a leg's instalments may fall on when its Last EMI Date is not typed: the later of the End Date and Start + Tenure */
function boundOf(loan) {
  const a = anniversary(loan.start_date, loan.tenure_months);
  const e = U.isDate(loan.end_date) ? loan.end_date : '';
  return a && e ? (a > e ? a : e) : a || e;
}
const emptyLeg = () => ({ freq: '', day: null, first: '', last: '', last_auto: true, cycle: '', months: [], month: null, dates: [], final: '' });

// ── Due dates ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Is month m (1–12) a due month of the leg (first: the First EMI Date) */
function inCycle(leg, m, first) {
  const fm = +first.slice(5, 7);
  if (leg.freq === 'monthly') return true;
  if (leg.freq === 'yearly') return m === (leg.month || fm);
  const per = MONTHS_PER[leg.freq];
  if (leg.cycle === 'fy') return FY_MONTHS[leg.freq].includes(m);
  if (leg.cycle === 'months') return (leg.months || []).includes(m);
  return ((m - fm) % per + per) % per === 0;                         // every 3 / 6 months from the first date
}
/** Pattern dates of a regular leg from `first` up to `last` (first always included) */
function pattern(leg, first, last) {
  const out = [first];
  if (!last || last < first) return out;
  let [y, m] = parts(first);
  const [ly, lm] = parts(last);
  for (let guard = 0; (y < ly || (y === ly && m <= lm)) && guard < 1200; guard++) {
    if (inCycle(leg, m, first)) { const d = onDay(y, m, leg.day || +first.slice(8, 10)); if (d > first && d <= last) out.push(d); }
    [y, m] = U.addMonths(y, m, 1);
    if (out.length > MAX_DATES) break;
  }
  return out;
}
/** The calculated Last EMI Date of a regular leg */
function autoLast(leg, loan, first) {
  const f = first || leg.first;
  const b = boundOf(loan);
  if (!f || !b || !REGULAR.includes(leg.freq)) return '';
  const p = pattern(leg, f, b);
  return p[p.length - 1];
}
/** Due dates of one leg (ISO, ascending). opts.first: a first date to use when the leg has none (a carried-over loan) */
function legDates(leg, loan, opts = {}) {
  if (!leg) return [];
  if (leg.freq === 'bullet') return leg.final ? [leg.final] : [];
  if (leg.freq === 'custom') return [...new Set(leg.dates || [])].sort();
  if (!REGULAR.includes(leg.freq)) return [];
  const first = leg.first || opts.first || '';
  if (!first) return [];
  const last = leg.last_auto === false && leg.last ? leg.last : autoLast(leg, loan, first);
  return pattern(leg, first, last || first).slice(0, MAX_DATES);
}

// ── The form → stored terms ───────────────────────────────────────────────────────────────────────────────────────
/**
 * One leg from the form. ctx: { prefix ('repayment.common' …), kind ('both' | 'interest' | 'principal'), final, loan, err, warn }
 */
function cleanLeg(raw, ctx) {
  const R = raw || {};
  const { prefix, final, loan, err, warn } = ctx;
  const name = LEG_NAME[prefix.split('.')[1]] || 'Repayment';
  const need = (k, missing, text) => { if (final && missing) err(`${prefix}.${k}`, text); };
  const leg = emptyLeg();
  const f = String(R.freq ?? '').trim();
  if (f && !FREQS.includes(f)) err(`${prefix}.freq`, `Choose the ${name} Repayment Frequency`); else leg.freq = f;
  need('freq', !leg.freq, `${name} Repayment Frequency is required`);
  const after = (k, d, label) => { if (d && loan.start_date && d <= loan.start_date) err(`${prefix}.${k}`, `${label} must be after the loan's Start Date (${dmy(loan.start_date)})`); };
  if (REGULAR.includes(leg.freq)) {
    const day = String(R.day ?? '').trim();
    if (day) { if (day === 'last') leg.day = 'last'; else if (/^\d{1,2}$/.test(day) && +day >= 1 && +day <= 31) leg.day = +day; else err(`${prefix}.day`, 'Choose a date from 1st to 31st, or the Last Day of the Month'); }
    need('day', !leg.day, `${DUE_LABEL[leg.freq]} is required`);
    const first = toDate(R.first);
    if (first === undefined) err(`${prefix}.first`, `First ${prefix.endsWith('common') ? '' : `${name} `}EMI Date must be a date (DD/MM/YYYY)`);
    leg.first = first || '';
    need('first', !leg.first, `First ${prefix.endsWith('common') ? '' : `${name} `}EMI Date is required`);
    after('first', leg.first, 'The First EMI Date');
    if (leg.freq === 'quarterly' || leg.freq === 'half_yearly') {
      const c = String(R.cycle ?? '').trim();
      if (c && !CYCLES[leg.freq].some(([v]) => v === c)) err(`${prefix}.cycle`, 'Choose the repayment cycle'); else leg.cycle = c;
      need('cycle', !leg.cycle, 'Choose the repayment cycle');
      if (leg.cycle === 'months') {
        const ms = (Array.isArray(R.months) ? R.months : String(R.months ?? '').split(',')).map(x => Number(String(x).trim())).filter(x => Number.isInteger(x) && x >= 1 && x <= 12);
        leg.months = [...new Set(ms)].sort((a, b) => a - b);
        need('months', !leg.months.length, 'Choose the repayment months');
      }
    }
    if (leg.freq === 'yearly') {
      const mo = Number(R.month);
      if (!blank(R.month) && !(Number.isInteger(mo) && mo >= 1 && mo <= 12)) err(`${prefix}.month`, 'Choose the repayment month');
      leg.month = Number.isInteger(mo) && mo >= 1 && mo <= 12 ? mo : leg.first ? +leg.first.slice(5, 7) : null;
      need('month', !leg.month, 'Choose the repayment month');
    }
    leg.last_auto = !(R.last_auto === false || R.last_auto === 'false');
    if (!leg.last_auto) {
      const last = toDate(R.last);
      if (last === undefined) err(`${prefix}.last`, 'Last EMI Date must be a date (DD/MM/YYYY)');
      leg.last = last || '';
      if (!leg.last) leg.last_auto = true;
      else if (leg.first && leg.last < leg.first) err(`${prefix}.last`, 'The Last EMI Date cannot be before the First EMI Date');
    }
    if (leg.last_auto) leg.last = leg.first ? autoLast(leg, loan) : '';
    // informational: the first date off the chosen day / cycle stays the first instalment; the cycle follows after it
    if (leg.first && leg.day) {
      const [y, m] = parts(leg.first);
      if (onDay(y, m, leg.day) !== leg.first) warn(`${prefix}.first`, `The First EMI Date (${dmy(leg.first)}) is not on the ${leg.day === 'last' ? 'last day of the month' : ordinal(leg.day)} — it is kept as the first instalment; the next ones fall on the ${dayText(leg.day).toLowerCase()}`);
      else if (leg.freq === 'yearly' && leg.month && m !== leg.month) warn(`${prefix}.first`, `The First EMI Date is in ${MONTH_NAMES[m - 1]}; the yearly month chosen is ${MONTH_NAMES[leg.month - 1]} — the first date is kept, the next ones fall in ${MONTH_NAMES[leg.month - 1]}`);
      else if ((leg.freq === 'quarterly' || leg.freq === 'half_yearly') && leg.cycle && leg.cycle !== 'every' && !inCycle(leg, m, leg.first)) warn(`${prefix}.first`, `The First EMI Date (${dmy(leg.first)}) is not in the chosen months — it is kept as the first instalment; the cycle follows after it`);
    }
    if (leg.last && !leg.last_auto && boundOf(loan) && leg.last > boundOf(loan)) warn(`${prefix}.last`, `The Last EMI Date (${dmy(leg.last)}) is after the loan's End Date (${dmy(loan.end_date)})`);
  } else if (leg.freq === 'bullet') {
    const d = toDate(R.final);
    if (d === undefined) err(`${prefix}.final`, 'Final Repayment Date must be a date (DD/MM/YYYY)');
    leg.final = d || '';
    need('final', !leg.final, `${ctx.kind === 'interest' ? 'The maturity date (interest paid on maturity)' : 'Final Repayment Date'} is required`);
    after('final', leg.final, 'The Final Repayment Date');
    leg.first = leg.final; leg.last = leg.final; leg.last_auto = false;
  } else if (leg.freq === 'custom') {
    const list = Array.isArray(R.dates) ? R.dates : String(R.dates ?? '').split(/[\s,;]+/);
    const bad = [];
    const ok = [];
    for (const x of list.slice(0, MAX_DATES + 1)) { if (blank(x)) continue; const d = toDate(x); if (!d) bad.push(String(x).slice(0, 20)); else ok.push(d); }
    if (bad.length) err(`${prefix}.dates`, `Not a date: ${bad.slice(0, 3).join(', ')} (DD/MM/YYYY)`);
    if (list.length > MAX_DATES) err(`${prefix}.dates`, `At most ${MAX_DATES} dates`);
    const uniq = [...new Set(ok)].sort();
    if (uniq.length < ok.length) warn(`${prefix}.dates`, 'A date entered twice is kept once');
    leg.dates = uniq;
    need('dates', !leg.dates.length, 'Enter the repayment dates');
    if (leg.dates.length && loan.start_date && leg.dates[0] <= loan.start_date) err(`${prefix}.dates`, `The repayment dates must be after the loan's Start Date (${dmy(loan.start_date)})`);
    leg.first = leg.dates[0] || ''; leg.last = leg.dates[leg.dates.length - 1] || ''; leg.last_auto = false;
  }
  return leg;
}

/**
 * The "Repayment Terms & Frequency" section → { repayment, warnings }. ctx: { final, loan (start_date, end_date, tenure_months), err }
 */
function clean(raw, { final, loan, err }) {
  const R = raw || {};
  const warnings = [];
  const warn = (field, message) => warnings.push({ code: 'repayment_terms', field, message });
  const same = String(R.same ?? '').trim();
  const out = { same: '', interest: emptyLeg(), principal: emptyLeg() };
  if (same && !['Yes', 'No'].includes(same)) err('repayment.same', 'Choose Yes or No');
  else out.same = same;
  if (final && !out.same) err('repayment.same', 'Are Principal and Interest EMI Dates the Same? — choose Yes or No');
  if (out.same === 'Yes') {
    const leg = cleanLeg(R.common || R.interest, { prefix: 'repayment.common', kind: 'both', final, loan, err, warn });
    out.interest = leg; out.principal = { ...leg };
  } else if (out.same === 'No') {
    out.interest = cleanLeg(R.interest, { prefix: 'repayment.interest', kind: 'interest', final, loan, err, warn });
    out.principal = cleanLeg(R.principal, { prefix: 'repayment.principal', kind: 'principal', final, loan, err, warn });
    const i = legDates(out.interest, loan), p = legDates(out.principal, loan);
    if (i.length && p.length && i[i.length - 1] < p[p.length - 1]) warn('repayment.interest.last', `Interest stops on ${dmy(i[i.length - 1])} but principal runs until ${dmy(p[p.length - 1])} — the interest for the days after is taken with the last principal instalment in a calculated schedule`);
  }
  return { repayment: out, warnings };
}

// ── Reading the terms of a loan (saved, or carried over from the Monthly Instalment Date) ───────────────────────────
/** → { same, interest, principal, migrated } or null when the loan has no repayment dates at all */
function repaymentOf(loan) {
  if (loan && loan.repayment && ['Yes', 'No'].includes(loan.repayment.same)) return { ...loan.repayment, migrated: false };
  if (loan && loan.instalment_day) {
    const leg = { ...emptyLeg(), freq: 'monthly', day: loan.instalment_day === 'last' ? 'last' : Number(loan.instalment_day) };
    return { same: 'Yes', interest: leg, principal: { ...leg }, migrated: true };
  }
  return null;
}
/** Due dates of both legs → { interest, principal, all: [{ date, interest, principal }] } */
function termDates(T, loan, opts = {}) {
  if (!T) return { interest: [], principal: [], all: [] };
  const i = legDates(T.interest, loan, opts), p = T.same === 'Yes' ? i : legDates(T.principal, loan, opts);
  const map = new Map();
  for (const d of i) map.set(d, { date: d, interest: true, principal: false });
  for (const d of p) { const x = map.get(d) || { date: d, interest: false, principal: false }; x.principal = true; map.set(d, x); }
  return { interest: i, principal: p, all: [...map.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}
/** "Monthly – 10th", "Quarterly – Last Day", "Bullet – 14/12/2029", "On Maturity – 14/12/2029", "Custom – 6 dates" */
function legText(leg, kind = 'both') {
  if (!leg || !leg.freq) return '';
  if (leg.freq === 'bullet') return `${kind === 'interest' ? 'On Maturity' : 'Bullet'} – ${dmy(leg.final)}`;
  if (leg.freq === 'custom') return `Custom – ${leg.dates.length} date${leg.dates.length === 1 ? '' : 's'}`;
  return `${FREQ_LABEL[leg.freq]} – ${dayText(leg.day)}`;
}
/** The cycle in words: "Jun, Sep, Dec, Mar", "every 3 months from 10/04/2026", "every March" */
function cycleText(leg) {
  if (!leg) return '';
  const short = m => MONTH_NAMES[m - 1].slice(0, 3);
  if (leg.freq === 'yearly') return leg.month ? `every ${MONTH_NAMES[leg.month - 1]}` : '';
  if (leg.freq !== 'quarterly' && leg.freq !== 'half_yearly') return '';
  if (leg.cycle === 'fy') return leg.freq === 'quarterly' ? 'FY quarter end: Jun, Sep, Dec, Mar' : 'Sep and Mar';
  if (leg.cycle === 'months') return `months: ${(leg.months || []).map(short).join(', ')}`;
  if (leg.cycle === 'every') return `every ${MONTHS_PER[leg.freq]} months from the first date`;
  return '';
}

/**
 * A saved schedule against the terms of a carried-over loan → reasons for review ([] = the schedule follows Monthly on that day).
 * rows: the active schedule's rows (paise).
 */
function conflictsOf(rows, T) {
  if (!T || !rows || !rows.length) return [];
  const out = [];
  const pay = rows.filter(x => (x.emi || 0) > 0 && x.date);
  if (pay.length < 2) return out;
  const gaps = pay.slice(1).map((x, i) => { const [a, b] = [parts(pay[i].date), parts(x.date)]; return (b[0] - a[0]) * 12 + (b[1] - a[1]); }).sort((a, b) => a - b);
  const g = gaps[Math.floor(gaps.length / 2)];
  const leg = T.interest;
  if (leg.freq === 'monthly' && g !== 1) out.push(`The saved schedule's instalments are about every ${g} months, not monthly`);
  if (leg.day) {
    const off = pay.slice(1, -1).filter(x => { const [y, m] = parts(x.date); return onDay(y, m, leg.day) !== x.date; }).length;
    if (off) out.push(`${off} instalment date(s) of the saved schedule are not on the ${leg.day === 'last' ? 'last day of the month' : ordinal(leg.day)}`);
  }
  const firstP = pay.findIndex(x => (x.principal || 0) > 0);
  let lastP = -1; pay.forEach((x, i) => { if ((x.principal || 0) > 0) lastP = i; });
  const between = firstP >= 0 ? pay.slice(firstP, lastP + 1).filter(x => (x.principal || 0) === 0 && (x.interest || 0) > 0).length : 0;
  if (between) out.push(`The saved schedule has ${between} interest-only instalment(s) between principal instalments — principal and interest may fall due on different dates or frequencies`);
  return out;
}

/** The terms for the screen */
function view(T, loan, opts = {}) {
  if (!T) return { same: '', migrated: false, interest: null, principal: null, interest_text: '', principal_text: '', review: opts.review || [] };
  const td = termDates(T, loan, { first: opts.first });
  const legView = (leg, kind, dates) => ({
    ...leg, text: legText(leg, kind), cycle_text: cycleText(leg), due_label: DUE_LABEL[leg.freq] || '', freq_label: leg.freq === 'bullet' ? BULLET_LABEL[kind] : FREQ_LABEL[leg.freq] || '',
    first_eff: dates[0] || '', last_eff: dates[dates.length - 1] || '', count: dates.length, first_assumed: !leg.first && !!opts.first && opts.assumed !== false,
  });
  const interest = legView(T.interest, T.same === 'Yes' ? 'both' : 'interest', td.interest);
  const principal = legView(T.principal, T.same === 'Yes' ? 'both' : 'principal', td.principal);
  return { same: T.same, migrated: !!T.migrated, interest, principal, interest_text: interest.text, principal_text: principal.text, review: opts.review || [] };
}
/** For the change history: the terms in one line per leg */
function snapText(T) {
  if (!T || T.migrated) return { same: '', interest: '', principal: '' };
  const one = (leg, kind) => (leg && leg.freq ? `${legText(leg, kind)}${cycleText(leg) ? ` (${cycleText(leg)})` : ''}${REGULAR.includes(leg.freq) ? ` · first ${dmy(leg.first)} · last ${dmy(leg.last)}${leg.last_auto ? ' (auto)' : ''}` : leg.freq === 'custom' ? `: ${leg.dates.map(dmy).join(', ').slice(0, 300)}` : ''}` : '');
  return { same: T.same, interest: one(T.interest, T.same === 'Yes' ? 'both' : 'interest'), principal: T.same === 'Yes' ? '(same as interest)' : one(T.principal, 'principal') };
}
/** A fingerprint of the terms (a calculated schedule remembers the terms it was made on) */
const signature = (T, loan) => { const td = termDates(T, loan); return td.all.length ? U.sha256(JSON.stringify([T.same, td.interest, td.principal])).slice(0, 16) : ''; };

module.exports = {
  FREQS, REGULAR, MONTHS_PER, FREQ_LABEL, BULLET_LABEL, DUE_LABEL, CYCLES, FY_MONTHS, MONTH_NAMES, MAX_DATES,
  ordinal, onDay, dayText, anniversary, boundOf, emptyLeg, inCycle, pattern, autoLast, legDates, cleanLeg, clean, repaymentOf, termDates, legText, cycleText,
  conflictsOf, view, snapText, signature,
};
