/**
 * Loans → flexible EMI dates and partial FD withdrawals (22 Dec 2026). The 16 scenarios of the request: principal and interest on the same
 * or different dates and frequencies (monthly, quarterly, half-yearly, yearly, bullet, custom), month ends and leap years, principal repaid
 * inside an interest period, loans saved before the terms existed (kept as they are, carried over, flagged for review), and partial
 * withdrawals of a fixed deposit (several, full, too much, different bank accounts, as on a past date, correction and reversal).
 * Every figure is checked against a calculation written here; every amount is SYNTHETIC.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const LT = require('../lib/loanTerms');
const LS = require('../lib/loanSchedule');
const LF = require('../lib/loanFd');

const { call, fileForm } = H;
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body).slice(0, 600)}`); return r.body; };
const USERS_JSON = path.join(__dirname, '..', '..', 'users.json');
const md5 = f => (fs.existsSync(f) ? crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex') : 'absent');
const USERS_MD5 = md5(USERS_JSON);

/** A loan with repayment terms as the form sends them (₹10 lakh, 12 %, 12 months from 10/03/2026 unless changed) */
function loanWith(rep, extra = {}) {
  const loan = { disbursed_paise: 100000000, rate_pct: 12, tenure_months: 12, start_date: '2026-03-10', end_date: '2027-03-09', interest_method: 'Reducing', rate_type: 'Fixed', ...extra };
  const errs = {};
  const t = LT.clean(rep, { final: true, loan, err: (k, m) => { errs[k] = m; } });
  loan.repayment = t.repayment;
  return { loan, errs, warnings: t.warnings };
}
const terms = loan => LT.view(LT.repaymentOf(loan), loan);
const row = r => [r.date, r.principal, r.interest, r.emi, r.closing];
const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
/** Rows of a schedule: in date order, one row per date, EMI = P + I, closing moves only with principal, ends at zero */
function shape(rows, P) {
  let bal = P;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (i) assert.ok(r.date > rows[i - 1].date, `dates in order, one row per date (${rows[i - 1].date} → ${r.date})`);
    assert.equal(r.emi, r.principal + r.interest, `EMI = P + I on ${r.date}`);
    bal -= r.principal;
    assert.equal(r.closing, bal, `closing on ${r.date} changes only by the principal`);
  }
  assert.equal(bal, 0, 'repaid in full');
  assert.equal(rows.reduce((a, r) => a + r.principal, 0), P);
}

// ── 1 · Monthly, the same dates ─────────────────────────────────────────────────────────────────────────────────
test('1 · monthly, same dates: exactly the schedule of a loan saved with the Monthly Instalment Date (the EMI formula)', () => {
  const legacy = { disbursed_paise: 100000000, rate_pct: 12, tenure_months: 12, start_date: '2026-03-10', end_date: '2027-03-09', instalment_day: 10, interest_method: 'Reducing' };
  const { loan, errs } = loanWith({ same: 'Yes', common: { freq: 'monthly', day: '10', first: '10/04/2026' } });
  assert.deepEqual(errs, {});
  assert.equal(LS.structureOf(loan).kind, 'regular');
  const a = LS.generate(legacy, LS.defaults(legacy)), b = LS.generate(loan, LS.defaults(loan));
  assert.ok(!b.errors, JSON.stringify(b.errors));
  assert.deepEqual(b.rows.map(row), a.rows.map(row));
  assert.equal(b.emi, 8884879);                                               // ₹88,848.79 = P·r(1+r)^n / ((1+r)^n − 1), r = 1 %
  assert.equal(terms(loan).interest_text, 'Monthly – 10th');
  assert.equal(terms(loan).principal_text, 'Monthly – 10th');
  assert.ok(b.settings.terms_sig, 'the terms the schedule was made on are kept with it');
});

// ── 2 · Monthly interest on the 5th, monthly principal on the 20th (example 7.2) ───────────────────────────────
test('2 · monthly, different dates: interest on the 5th, principal on the 20th — combined in date order, ₹0 on the side not due', () => {
  const P = 1000000000;                                                       // ₹1 crore
  const { loan, errs } = loanWith({ same: 'No', interest: { freq: 'monthly', day: '5', first: '05/04/2026' }, principal: { freq: 'monthly', day: '20', first: '20/04/2026' } },
    { disbursed_paise: P, start_date: '2026-03-05', tenure_months: 20, end_date: '2027-11-04' });
  assert.deepEqual(errs, {});
  assert.equal(LS.structureOf(loan).kind, 'split');
  const g = LS.generate(loan, { disbursement_date: '05/03/2026' });
  assert.ok(!g.errors, JSON.stringify(g.errors));
  shape(g.rows, P);
  const iRows = g.rows.filter(r => r.date.endsWith('-05')), pRows = g.rows.filter(r => r.date.endsWith('-20'));
  assert.equal(pRows.length, 19);
  assert.ok(iRows.every(r => r.principal === 0 && r.interest > 0), 'interest dates carry no principal');
  assert.ok(pRows.slice(0, -1).every(r => r.interest === 0 && r.principal > 0), 'principal dates carry no interest');
  const p = Math.round(P / 19);
  assert.ok(pRows.slice(0, -1).every(r => r.principal === p));
  // independent: 05/04 — one month on ₹1 crore; 05/05 — 15 days on ₹1 crore and 15 days after the 20/04 principal (rate ÷ 12 × day-weighted balance)
  assert.equal(g.rows[0].interest, 10000000);                                 // ₹1,00,000
  assert.equal(g.rows[2].date, '2026-05-05');
  assert.equal(g.rows[2].interest, Math.round(0.01 * (P * 15 + (P - p) * 15) / 30));   // ₹97,368.42 (the request shows ₹95,000 as an illustration)
  assert.equal(g.rows[4].interest, Math.round(0.01 * ((P - p) * 15 + (P - 2 * p) * 16) / 31));
  // the interest of 05/10/2027 → 20/10/2027 is taken with the last principal instalment; 05/11/2027 is after the loan is repaid
  assert.ok(g.adjustments.some(a => /taken with the final principal/.test(a.text)));
  assert.ok(g.warnings.some(w => w.code === 'interest_dates_after'));
});

// ── 3 · Monthly interest + quarterly principal (example 7.1) ──────────────────────────────────────────────────
test('3 · monthly interest (last day) + ₹10 lakh principal every FY quarter end: rows 1–9 of example 7.1 exactly', () => {
  const { loan, errs } = loanWith({ same: 'No', interest: { freq: 'monthly', day: 'last', first: '30/04/2026' }, principal: { freq: 'quarterly', cycle: 'fy', day: 'last', first: '30/06/2026' } },
    { disbursed_paise: 1000000000, tenure_months: 30, start_date: '2026-03-31', end_date: '2028-09-29' });
  assert.deepEqual(errs, {});
  assert.equal(terms(loan).interest_text, 'Monthly – Last Day');
  assert.match(terms(loan).principal_text, /^Quarterly – Last Day/);
  const g = LS.generate(loan, { disbursement_date: '31/03/2026' });
  assert.ok(!g.errors, JSON.stringify(g.errors));
  shape(g.rows, 1000000000);
  const L = 100000, T = 1000000;                                              // ₹1 lakh, ₹10 lakh in paise ÷ 100
  const want = [['2026-04-30', 0, 1 * L], ['2026-05-31', 0, 1 * L], ['2026-06-30', T, 1 * L], ['2026-07-31', 0, 0.9 * L], ['2026-08-31', 0, 0.9 * L], ['2026-09-30', T, 0.9 * L],
    ['2026-10-31', 0, 0.8 * L], ['2026-11-30', 0, 0.8 * L], ['2026-12-31', T, 0.8 * L]];
  assert.deepEqual(g.rows.slice(0, 9).map(r => [r.date, r.principal / 100, r.interest / 100]), want);
  const nine = g.rows.slice(0, 9);
  assert.equal(nine.reduce((a, r) => a + r.principal, 0) / 100, 3000000);    // ₹30,00,000
  assert.equal(nine.reduce((a, r) => a + r.interest, 0) / 100, 810000);      // ₹8,10,000
  assert.equal(g.rows.length, 30);
});

// ── 4 · Quarterly + quarterly ─────────────────────────────────────────────────────────────────────────────────
test('4 · quarterly + quarterly: same dates use the EMI at a quarterly rate; different days split the interest where principal is repaid', () => {
  const { loan } = loanWith({ same: 'Yes', common: { freq: 'quarterly', cycle: 'every', day: '10', first: '10/06/2026' } });
  const d = LS.defaults(loan);
  assert.deepEqual([d.frequency, d.first_emi_date, d.instalments], ['Quarterly', '2026-06-10', '4']);
  const g = LS.generate(loan, d);
  assert.deepEqual(g.rows.map(r => r.date), ['2026-06-10', '2026-09-10', '2026-12-10', '2027-03-10']);
  const r = 0.03, emi = 100000000 * r * (1 + r) ** 4 / ((1 + r) ** 4 - 1);
  assert.equal(g.emi, Math.round(emi));
  // interest every FY quarter end, principal every 3 months on the 15th from 15/07 — not assumed to be quarter ends
  const s = loanWith({ same: 'No', interest: { freq: 'quarterly', cycle: 'fy', day: 'last', first: '30/06/2026' }, principal: { freq: 'quarterly', cycle: 'every', day: '15', first: '15/07/2026' } }).loan;
  const td = LT.termDates(LT.repaymentOf(s), s);
  assert.deepEqual(td.interest, ['2026-06-30', '2026-09-30', '2026-12-31']);
  assert.deepEqual(td.principal, ['2026-07-15', '2026-10-15', '2027-01-15']);
  const h = LS.generate(s, { disbursement_date: '10/03/2026' });
  shape(h.rows, 100000000);
  const p = 33333333;
  // 30/06 → 30/09: three months; ₹10 lakh for 15 days, then ₹6.67 lakh for 77 days
  assert.equal(h.rows[2].date, '2026-09-30');
  assert.equal(h.rows[2].interest, Math.round(0.03 * (100000000 * 15 + (100000000 - p) * 77) / 92));
  // the first period has a broken part: 10/03 → 31/03 (21 of 31 days) and three whole months
  assert.equal(h.rows[0].interest, Math.round(100000000 * 0.01 * (3 + 21 / 31)));
});

// ── 5 · Monthly + half-yearly ─────────────────────────────────────────────────────────────────────────────────
test('5 · monthly interest + half-yearly principal (September and March): one row when both fall on the same day', () => {
  const { loan, errs } = loanWith({ same: 'No', interest: { freq: 'monthly', day: '10', first: '10/04/2026' }, principal: { freq: 'half_yearly', cycle: 'fy', day: '10', first: '10/09/2026' } },
    { tenure_months: 24, end_date: '2028-03-09' });
  assert.deepEqual(errs, {});
  assert.match(terms(loan).principal_text, /^Half-Yearly – 10th/);
  const g = LS.generate(loan, { disbursement_date: '10/03/2026' });
  shape(g.rows, 100000000);
  assert.equal(g.rows.length, 24);
  const pr = g.rows.filter(r => r.principal > 0);
  assert.deepEqual(pr.map(r => r.date), ['2026-09-10', '2027-03-10', '2027-09-10', '2028-03-10']);
  assert.ok(pr.every(r => r.principal === 25000000 && r.interest > 0));
  assert.equal(g.rows[0].interest, 1000000);                                  // ₹10,000 = 1 % of ₹10 lakh
  assert.equal(g.rows.find(r => r.date === '2026-10-10').interest, 750000);   // after ₹2.5 lakh repaid
});

// ── 6 · Monthly + bullet ──────────────────────────────────────────────────────────────────────────────────────
test('6 · monthly interest + bullet principal: interest on the full amount every month, the principal at the end', () => {
  const { loan } = loanWith({ same: 'No', interest: { freq: 'monthly', day: '10', first: '10/04/2026' }, principal: { freq: 'bullet', final: '10/03/2027' } });
  assert.equal(terms(loan).principal_text, 'Bullet – 10/03/2027');
  const g = LS.generate(loan, { disbursement_date: '10/03/2026' });
  shape(g.rows, 100000000);
  assert.equal(g.rows.length, 12);
  assert.ok(g.rows.every(r => r.interest === 1000000));
  assert.ok(g.rows.slice(0, -1).every(r => r.principal === 0 && r.closing === 100000000));
  assert.deepEqual(row(g.rows[11]), ['2027-03-10', 100000000, 1000000, 101000000, 0]);
  // both on maturity (same dates, bullet): one repayment
  const b = loanWith({ same: 'Yes', common: { freq: 'bullet', final: '10/03/2027' } }).loan;
  assert.equal(LS.structureOf(b).kind, 'bullet');
  assert.equal(LS.defaults(b).repayment_type, 'Bullet Repayment');
});

// ── 7 · Different frequencies on the same day ────────────────────────────────────────────────────────────────
test('7 · different frequencies on the same day: monthly interest and quarterly principal both on the 10th', () => {
  const { loan } = loanWith({ same: 'No', interest: { freq: 'monthly', day: '10', first: '10/04/2026' }, principal: { freq: 'quarterly', cycle: 'every', day: '10', first: '10/06/2026' } });
  const g = LS.generate(loan, { disbursement_date: '10/03/2026' });
  shape(g.rows, 100000000);
  assert.equal(g.rows.length, 12);                                            // never two rows for one date
  const both = g.rows.filter(r => r.principal > 0);
  assert.deepEqual(both.map(r => r.date), ['2026-06-10', '2026-09-10', '2026-12-10', '2027-03-10']);
  assert.ok(both.every(r => r.interest > 0), 'principal and interest in one row');
  assert.equal(g.rows.find(r => r.date === '2026-07-10').interest, 750000);   // 1 % of ₹7.5 lakh
});

// ── 8 · Month ends, February, leap years ─────────────────────────────────────────────────────────────────────
test('8 · dates: a missing day becomes the month end, February in leap years, the chosen day kept, the first date respected', () => {
  const datesOf = (common, extra) => { const { loan, errs } = loanWith({ same: 'Yes', common }, { tenure_months: 60, end_date: '2031-03-09', ...extra }); assert.deepEqual(errs, {}); return LT.legDates(loan.repayment.interest, loan); };
  assert.deepEqual(datesOf({ freq: 'monthly', day: 'last', first: '31/01/2028' }).slice(0, 4), ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  assert.deepEqual(datesOf({ freq: 'monthly', day: '31', first: '31/01/2027' }).slice(0, 4), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(datesOf({ freq: 'monthly', day: '30', first: '30/01/2028' }).slice(0, 3), ['2028-01-30', '2028-02-29', '2028-03-30']);
  assert.deepEqual(datesOf({ freq: 'monthly', day: '29', first: '29/01/2027' }).slice(0, 3), ['2027-01-29', '2027-02-28', '2027-03-29']);
  // quarterly from the first EMI date — not assumed to start at a quarter end
  assert.deepEqual(datesOf({ freq: 'quarterly', cycle: 'every', day: '15', first: '15/05/2026' }).slice(0, 4), ['2026-05-15', '2026-08-15', '2026-11-15', '2027-02-15']);
  assert.deepEqual(datesOf({ freq: 'quarterly', cycle: 'months', months: [1, 4, 7, 10], day: 'last', first: '31/01/2027' }).slice(0, 4), ['2027-01-31', '2027-04-30', '2027-07-31', '2027-10-31']);
  assert.deepEqual(datesOf({ freq: 'half_yearly', cycle: 'fy', day: '31', first: '30/09/2026' }).slice(0, 3), ['2026-09-30', '2027-03-31', '2027-09-30']);
  assert.deepEqual(datesOf({ freq: 'yearly', month: '2', day: '29', first: '29/02/2028' }).slice(0, 3), ['2028-02-29', '2029-02-28', '2030-02-28']);
  // a first date off the cycle is kept, then the cycle months follow
  assert.deepEqual(datesOf({ freq: 'quarterly', cycle: 'fy', day: '15', first: '15/05/2026' }).slice(0, 3), ['2026-05-15', '2026-06-15', '2026-09-15']);
  // the last date: from the tenure, or as entered
  const { loan } = loanWith({ same: 'Yes', common: { freq: 'monthly', day: '10', first: '10/04/2026', last: '10/12/2026', last_auto: false } });
  assert.equal(LT.legDates(loan.repayment.interest, loan).slice(-1)[0], '2026-12-10');
  // checks of the form
  assert.ok(loanWith({ same: '' }).errs['repayment.same']);
  assert.ok(loanWith({ same: 'Yes', common: { freq: 'monthly', day: '10', first: '01/03/2026' } }).errs['repayment.common.first'], 'before the Start Date');
  assert.ok(loanWith({ same: 'No', interest: { freq: 'monthly', day: '10', first: '10/04/2026' }, principal: { freq: 'bullet' } }).errs['repayment.principal.final']);
  assert.ok(loanWith({ same: 'Yes', common: { freq: 'monthly', first: '10/04/2026' } }).errs['repayment.common.day']);
  const c = loanWith({ same: 'No', interest: { freq: 'custom', dates: ['2026-06-30', '2026-12-31', '2027-03-09'] }, principal: { freq: 'custom', dates: ['2027-03-09'] } }).loan;
  assert.deepEqual(LT.termDates(LT.repaymentOf(c), c).all.map(x => [x.date, x.interest, x.principal]), [['2026-06-30', true, false], ['2026-12-31', true, false], ['2027-03-09', true, true]]);
});

// ── 16 · Principal changing inside an interest period ────────────────────────────────────────────────────────
test('16 · principal repaid inside an interest period: interest split by days (monthly basis and actual days), flat on the original, rate revision', () => {
  const rep = { same: 'No', interest: { freq: 'monthly', day: 'last', first: '30/04/2026' }, principal: { freq: 'monthly', day: '15', first: '15/04/2026' } };
  const { loan } = loanWith(rep, { start_date: '2026-03-31', end_date: '2027-03-30' });
  const g = LS.generate(loan, { disbursement_date: '31/03/2026' });
  shape(g.rows, 100000000);
  const p = 8333333;
  // 31/03 → 30/04: ₹10 lakh for 15 days, then (10 lakh − p) for 15 days
  assert.equal(g.rows[1].interest, Math.round(0.01 * (100000000 * 15 + (100000000 - p) * 15) / 30));
  // actual days: Σ balance × 12 % × days / 365
  const a = LS.generate(loan, { disbursement_date: '31/03/2026', interest_basis: 'Actual Days', day_count: 'Actual/365' });
  assert.equal(a.rows[1].interest, Math.round((100000000 * 15 + (100000000 - p) * 15) * 0.12 / 365));
  // flat: interest on the original principal whatever is repaid
  const f = LS.generate({ ...loan, interest_method: 'Fixed' }, { disbursement_date: '31/03/2026' });
  assert.ok(f.rows.filter(r => r.interest > 0 && r.kind === 'interest').every(r => r.interest === 1000000));
  // lender-defined principal amounts; a total that does not repay the loan is shown, never absorbed
  const PD = LT.termDates(LT.repaymentOf(loan), loan).principal;
  const each = Math.floor(80000000 / (PD.length - 1));                      // the rest in paise, the last one takes the remainder
  const amounts = PD.map((_, i) => (i === 0 ? '2,00,000' : ((i === PD.length - 1 ? 80000000 - each * (PD.length - 2) : each) / 100).toFixed(2)));
  const l = LS.generate(loan, { disbursement_date: '31/03/2026', principal_method: 'amounts', principal_amounts: amounts });
  assert.ok(!l.errors, JSON.stringify(l.errors));
  assert.equal(l.rows.find(r => r.principal > 0).principal, 20000000);
  shape(l.rows, 100000000);
  const short = LS.generate(loan, { disbursement_date: '31/03/2026', principal_method: 'amounts', principal_amounts: PD.map(() => '50,000') });
  assert.ok(short.warnings.some(w => w.code === 'not_repaid' && w.level === 'error'));
  assert.ok(LS.generate(loan, { disbursement_date: '31/03/2026', principal_method: 'amounts', principal_amounts: ['1,00,000'] }).errors.principal_amounts);
  // a rate revision on 20/07: principal stays; the July interest is 12 % to 20/07 and 15 % after it, on the balance of each part
  const rv = LS.revise({ rows: g.rows, settings: g.settings }, loan, { rate: '15', effective_date: '20/07/2026' }, { oldRate: 12 });
  assert.equal(rv.mode, 'keep_principal');
  assert.deepEqual(rv.rows.map(r => r.principal), g.rows.map(r => r.principal));
  assert.deepEqual(rv.rows.filter(r => r.date <= '2026-07-20').map(row), g.rows.filter(r => r.date <= '2026-07-20').map(row));
  const b1 = 100000000 - 3 * p, b2 = b1 - p;                                  // before and after the 15/07 principal
  assert.equal(rv.rows.find(r => r.date === '2026-07-31').interest, Math.round((0.12 * (b1 * 15 + b2 * 5) + 0.15 * b2 * 11) / 12 / 31));
});

// ── FD withdrawals: the ledger (no server) ───────────────────────────────────────────────────────────────────
test('FD ledger: balances in date order, Full when nothing is left, a negative balance at any point refused, reversed not counted', () => {
  const fd = { fd_no: 'X', amount_paise: 100000000, date: '2026-04-01', status: 'Active', withdrawals: [
    { id: 'b', date: '2026-08-01', amount_paise: 30000000, created_at: '2' }, { id: 'a', date: '2026-06-01', amount_paise: 20000000, created_at: '1' }, { id: 'r', date: '2026-07-01', amount_paise: 90000000, status: 'reversed', created_at: '3' }] };
  const L = LF.settle(fd);
  assert.deepEqual(L.problems, []);
  assert.deepEqual(LF.validWd(fd).map(w => [w.id, w.opening_paise, w.closing_paise, w.type]), [['a', 100000000, 80000000, 'Partial'], ['b', 80000000, 50000000, 'Partial']]);
  assert.deepEqual([fd.withdrawn_paise, fd.outstanding_paise, fd.withdrawal_status], [50000000, 50000000, 'Partially Withdrawn']);
  fd.withdrawals.push({ id: 'c', date: '2026-07-15', amount_paise: 70000000, created_at: '4' });      // fine on 15/07, but 01/08 then goes below zero
  assert.equal(LF.settle(fd).problems.length, 1);
  fd.withdrawals.pop();
  fd.withdrawals.push({ id: 'd', date: '2026-10-01', amount_paise: 50000000, created_at: '5' });
  LF.settle(fd);
  assert.deepEqual([fd.outstanding_paise, fd.withdrawal_status, fd.withdrawals.find(w => w.id === 'd').type], [0, 'Fully Withdrawn', 'Full']);
  assert.equal(LF.fdView(fd, {}, '2026-07-01').outstanding, 800000);          // as on 01/07/2026
});

// ── Routes: 9–15 ─────────────────────────────────────────────────────────────────────────────────────────────
const S = {};
const loanBody = over => ({
  mode: 'final',
  loan: { entity_id: S.E.id, lender_id: S.lender.id, category_id: 'bank', loan_type: 'Secured', sanction: '10,00,000', disbursed: '10,00,000', rate: '12', rate_type: 'Fixed', interest_method: 'Reducing',
    tenure_value: '12', tenure_unit: 'Months', start_date: '10/03/2026', end_date: '09/03/2027', instalment_day: '10', escrow: 'No', ...(over && over.loan) },
  ...Object.fromEntries(Object.entries(over || {}).filter(([k]) => k !== 'loan')),
});
const storeText = () => fs.readdirSync(H.dataDir).map(f => fs.readFileSync(path.join(H.dataDir, f), 'utf8')).join('\n');
const ref = () => crypto.randomBytes(10).toString('hex');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('routes: terms saved and shown, loans saved before kept and flagged, FD withdrawals', { timeout: 300000 }, async t => {
  await H.start();
  t.after(H.stop);
  S.E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Borrower Limited', short_code: 'SYNBR', type: 'PUBLIC', pan: 'ZZZCL7911K', cin: 'U74999GJ2020PLC790021', listed: false })).record;
  S.lender = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Bank Ltd.' })).lender;

  await t.test('15 · a loan saved with only the Monthly Instalment Date: unchanged, carried over as Monthly, its schedule kept; review when it does not fit', async () => {
    const old = ok(await call('m', 'POST', '/loans', loanBody())).loan;                 // the form as it was: no repayment terms
    assert.equal(old.repayment_terms.migrated, true);
    assert.equal(old.repayment_terms.interest_text, 'Monthly – 10th');
    const s0 = ok(await call('m', 'GET', `/loans/${old.id}/schedule`));
    assert.equal(s0.structure, 'legacy');
    ok(await call('m', 'POST', `/loans/${old.id}/schedule`, { source: 'auto', settings: s0.defaults, rev: s0.rev }));
    const s1 = ok(await call('m', 'GET', `/loans/${old.id}/schedule`));
    assert.deepEqual(s1.terms_changed, []);
    const list = ok(await call('c', 'GET', '/loans')).loans;
    const r = list.find(x => x.id === old.id);
    assert.deepEqual(r.repayment.review, []);
    assert.equal(r.repayment.interest_text, 'Monthly – 10th');
    const again = ok(await call('m', 'GET', `/loans/${old.id}`)).loan;
    assert.equal(again.rev, old.rev, 'reading never writes the loan');
    assert.equal(again.repayment_terms.interest.first_eff, '2026-04-10');           // the schedule's first instalment
    assert.equal(again.repayment_terms.interest.first_assumed, false);
    // a lender's quarterly schedule saved on a "monthly" loan → marked for review in the register
    S.q = ok(await call('m', 'POST', '/loans', loanBody())).loan;
    const qs = ok(await call('m', 'GET', `/loans/${S.q.id}/schedule`));
    const qrows = [['1', '10/06/2026', '2,50,000', '30,000', '2,80,000', '7,50,000'], ['2', '10/09/2026', '2,50,000', '22,500', '2,72,500', '5,00,000'], ['3', '10/12/2026', '2,50,000', '15,000', '2,65,000', '2,50,000'], ['4', '10/03/2027', '2,50,000', '7,500', '2,57,500', '0']];
    ok(await call('m', 'POST', `/loans/${S.q.id}/schedule`, { source: 'manual', rows: qrows, rev: qs.rev, confirm: true, confirm_note: 'Lender schedule' }));
    const flagged = ok(await call('c', 'GET', '/loans')).loans.find(x => x.id === S.q.id);
    assert.ok(flagged.repayment.review.some(x => /every 3 months, not monthly/.test(x)), JSON.stringify(flagged.repayment.review));
    // the user records the real terms: the saved schedule stays exactly as it was; the screens say it was made on other terms
    const before = ok(await call('m', 'GET', `/loans/${S.q.id}/schedule`)).active;
    const L = ok(await call('m', 'GET', `/loans/${S.q.id}`)).loan;
    const upd = ok(await call('m', 'PUT', `/loans/${S.q.id}`, loanBody({ rev: L.rev, loan: { repayment: { same: 'Yes', common: { freq: 'quarterly', cycle: 'every', day: '10', first: '10/06/2026' } } } })));
    assert.equal(upd.loan.repayment_terms.migrated, false);
    assert.equal(upd.loan.repayment_terms.interest_text, 'Quarterly – 10th');
    const after = ok(await call('m', 'GET', `/loans/${S.q.id}/schedule`));
    assert.deepEqual(after.active.rows, before.rows);
    assert.equal(after.active.v, before.v);
    assert.deepEqual(after.terms_changed, []);                                        // its dates are the quarterly dates
    assert.deepEqual(ok(await call('c', 'GET', '/loans')).loans.find(x => x.id === S.q.id).repayment.review, []);
    const hist = ok(await call('m', 'GET', `/loans/${S.q.id}/history`)).entries;
    assert.ok(hist[0].changes.some(c => /Interest Repayment|Repayment/.test(c.label)), JSON.stringify(hist[0].changes.map(c => c.label)));
  });

  await t.test('terms saved from the form; the register, Overview and schedule use them; regenerate only after a preview', async () => {
    const body = loanBody({ loan: { sanction: '1,00,00,000', disbursed: '1,00,00,000', tenure_value: '30', start_date: '31/03/2026', end_date: '29/09/2028', instalment_day: '',
      repayment: { same: 'No', interest: { freq: 'monthly', day: 'last', first: '30/04/2026' }, principal: { freq: 'quarterly', cycle: 'fy', day: 'last', first: '30/06/2026' } } } });
    const miss = await call('m', 'POST', '/loans', loanBody({ loan: { repayment: { same: '' } } }));
    assert.equal(miss.status, 400);
    assert.ok(miss.body.errors['repayment.same']);
    const l = ok(await call('m', 'POST', '/loans', body)).loan;
    S.split = l;
    assert.equal(l.repayment_terms.interest_text, 'Monthly – Last Day');
    assert.match(l.repayment_terms.principal_text, /^Quarterly – Last Day/);
    const reg = ok(await call('c', 'GET', '/loans')).loans.find(x => x.id === l.id);
    assert.equal(reg.repayment.interest_text, 'Monthly – Last Day');
    const s = ok(await call('m', 'GET', `/loans/${l.id}/schedule`));
    assert.equal(s.structure, 'split');
    assert.equal(s.term_dates.filter(x => x.principal).length, 10);
    const calc = ok(await call('m', 'POST', `/loans/${l.id}/schedule/calculate`, { settings: s.defaults }));
    assert.equal(calc.rows.slice(0, 9).reduce((a, r) => a + r.interest, 0), 81000000);
    assert.equal(ok(await call('m', 'GET', `/loans/${l.id}/schedule`)).active, null, 'a preview saves nothing');
    ok(await call('m', 'POST', `/loans/${l.id}/schedule`, { source: 'auto', settings: s.defaults, rev: s.rev }));
    const d = ok(await call('m', 'GET', `/loans/${l.id}/details`));
    assert.deepEqual([d.legs.interest.next_date, d.legs.interest.next_amount, d.legs.interest.source], ['2026-11-30', 80000, 'schedule']);   // today 14/11/2026
    assert.deepEqual([d.legs.principal.next_date, d.legs.principal.next_amount, d.legs.principal.remaining], ['2026-12-31', 1000000, 8]);
    assert.deepEqual(d.terms_changed, []);
    // the terms change: the saved schedule is kept and marked; a new version only after it is calculated again and saved
    const L = ok(await call('m', 'GET', `/loans/${l.id}`)).loan;
    ok(await call('m', 'PUT', `/loans/${l.id}`, { ...body, rev: L.rev, loan: { ...body.loan, repayment: { ...body.loan.repayment, interest: { freq: 'monthly', day: '5', first: '05/04/2026' } } } }));
    const s2 = ok(await call('m', 'GET', `/loans/${l.id}/schedule`));
    assert.ok(s2.terms_changed.some(x => /changed after this schedule was calculated/.test(x)));
    assert.equal(s2.active.v, 1);
  });

  await t.test('9–14 · FD withdrawals: several, too much, different accounts, as on a date, correction, reversal, full; documents and audit', async () => {
    const loan = S.split;
    const f0 = ok(await call('m', 'GET', `/loans/${loan.id}/fds`));
    ok(await call('m', 'POST', `/loans/${loan.id}/fds/applicable`, { applicable: 'Yes', rev: f0.rev }));
    const fdBody = { amount: '10,00,000', date: '01/04/2026', rate: '7', fd_no: 'fd/wd/1', tenure_value: '24', tenure_unit: 'Months', maturity_date: '01/04/2028', maturity: '11,48,881', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No',
      bank: { bank: 'HDFC Bank', holder: 'Synthetic Borrower Ltd', account: '000123456789', ifsc: 'hdfc0001234', branch: 'Navrangpura' } };
    const fd = ok(await call('m', 'POST', `/loans/${loan.id}/fds`, fdBody)).fd;
    const url = `/loans/${loan.id}/fds/${fd.id}/withdrawals`;
    const hdfc = { holder: 'Synthetic Borrower Ltd', bank: 'HDFC Bank', account: '000111222333', ifsc: 'hdfc0001234', branch: 'Navrangpura' };
    const wd = over => ({ date: '01/06/2026', amount: '2,00,000', type: 'Partial', interest: '5,000', tds: '500', charges: '1,000', utr: 'utr0001', remarks: 'Part payment of the loan', bank: hdfc, client_ref: ref(), ...over });

    // 9 · several partial withdrawals
    assert.equal((await call('c', 'POST', url, wd())).status, 403);
    const w1 = ok(await call('m', 'POST', url, wd()));
    assert.match(w1.message, /₹8,00,000 left/);
    assert.deepEqual([w1.withdrawal.opening, w1.withdrawal.closing, w1.withdrawal.net, w1.withdrawal.type], [1000000, 800000, 203500, 'Partial']);   // net = 2,00,000 + 5,000 − 500 − 1,000
    assert.equal(w1.withdrawal.bank.account_masked, '••••••••2333');
    assert.equal(w1.withdrawal.bank.ifsc, 'HDFC0001234');
    assert.equal(w1.fd.amount, 1000000, 'the original FD amount never changes');
    // 12 · a different bank account for the next one
    const w2 = ok(await call('m', 'POST', url, wd({ date: '01/08/2026', amount: '3,00,000', interest: '', tds: '', charges: '', utr: '', bank: { holder: 'Synthetic Borrower Ltd', bank: 'ICICI Bank', account: '000999888777', ifsc: 'icic0000999', branch: '' } })));
    assert.deepEqual([w2.withdrawal.closing, w2.fd.outstanding, w2.fd.withdrawal_status], [500000, 500000, 'Partially Withdrawn']);
    assert.ok(!storeText().includes('000111222333') && !storeText().includes('000999888777'), 'account numbers are never stored in clear');
    assert.equal(ok(await call('m', 'POST', `${url}/${w1.withdrawal.id}/reveal`, {})).account_no, '000111222333');   // leading zeros kept
    assert.equal((await call('c', 'POST', `${url}/${w1.withdrawal.id}/reveal`, {})).status, 403);
    // ... and one credited to an account already recorded (the first withdrawal's), fetched from the list — the number is not typed again
    const choices = ok(await call('m', 'GET', `/loans/${loan.id}/fds`)).bank_choices;
    const fromW1 = choices.find(c => c.ref.startsWith('wd:') && c.ref.endsWith(w1.withdrawal.id));
    assert.ok(fromW1, JSON.stringify(choices.map(c => c.ref)));
    const cr = ref();
    const w3 = ok(await call('m', 'POST', url, wd({ date: '01/09/2026', amount: '1,00,000', interest: '', tds: '', charges: '', client_ref: cr, bank: { copy_ref: fromW1.ref, holder: fromW1.holder, bank: fromW1.bank, ifsc: fromW1.ifsc, branch: fromW1.branch } })));
    assert.equal(w3.withdrawal.bank.account_masked, '••••••••2333');
    assert.equal(ok(await call('m', 'POST', `${url}/${w3.withdrawal.id}/reveal`, {})).account_no, '000111222333');
    // the same form sent twice is recorded once
    const twice = await call('m', 'POST', url, wd({ date: '01/09/2026', amount: '1,00,000', client_ref: cr }));
    assert.equal(twice.status, 409);
    let F = ok(await call('m', 'GET', `/loans/${loan.id}/fds`));
    assert.equal(F.fds[0].withdrawals.length, 3);
    assert.equal(F.fds[0].outstanding, 400000);

    // 11 · more than available, or a back-dated one that leaves a later balance below zero, a Full that is not the whole balance, other checks
    const many = await call('m', 'POST', url, wd({ date: '01/10/2026', amount: '5,00,000' }));
    assert.equal(many.status, 400);
    assert.match(many.body.error, /Only ₹4,00,000 .* available on 01\/10\/2026/);
    const back = await call('m', 'POST', url, wd({ date: '01/07/2026', amount: '6,00,000' }));
    assert.equal(back.status, 400);
    assert.match(back.body.error, /below zero/);
    assert.equal((await call('m', 'POST', url, wd({ date: '01/10/2026', amount: '1,00,000', type: 'Full' }))).status, 400);
    assert.ok((await call('m', 'POST', url, wd({ amount: '0' }))).body.errors.amount);
    assert.ok((await call('m', 'POST', url, wd({ date: '01/03/2026' }))).body.errors.date, 'before the FD date');
    assert.ok((await call('m', 'POST', url, wd({ date: '01/12/2026' }))).body.errors.date, 'in the future');
    assert.ok((await call('m', 'POST', url, wd({ interest: '100', tds: '500' }))).body.errors.tds);
    assert.ok((await call('m', 'POST', url, wd({ bank: { ...hdfc, account: '' } }))).body.errors['bank.account']);
    assert.ok((await call('m', 'POST', url, wd({ bank: { ...hdfc, ifsc: 'HDFC1234' } }))).body.errors['bank.ifsc']);
    assert.equal(ok(await call('m', 'GET', `/loans/${loan.id}/fds`)).fds[0].withdrawals.length, 3, 'nothing saved by the refused ones');

    // 13 · as on a past date
    const jul = ok(await call('m', 'GET', `/loans/${loan.id}/fds?as_on=2026-07-01`));
    assert.deepEqual([jul.as_on, jul.fds[0].withdrawn, jul.fds[0].outstanding, jul.summary.withdrawn_amount, jul.summary.total_amount, jul.summary.interest_received], ['2026-07-01', 200000, 800000, 200000, 800000, 5000]);
    const may = ok(await call('m', 'GET', `/loans/${loan.id}/fds?as_on=2026-05-01`));
    assert.deepEqual([may.fds[0].outstanding, may.fds[0].withdrawal_status, may.summary.withdrawals_count], [1000000, '', 0]);
    F = ok(await call('m', 'GET', `/loans/${loan.id}/fds`));
    const Sm = F.summary;
    assert.deepEqual([Sm.original_amount, Sm.withdrawn_amount, Sm.outstanding_amount, Sm.interest_received, Sm.tds_deducted, Sm.charges, Sm.net_received, Sm.partially_count, Sm.lien_amount],
      [1000000, 600000, 400000, 5000, 500, 1000, 603500, 1, 400000]);
    assert.equal(Sm.coverage_pct, 4);                                                  // ₹4 lakh outstanding of ₹1 crore
    assert.ok(Sm.warnings.some(w => w.code === 'revised_maturity_missing'));

    // 14 · correction (a reason; later balances worked again) and reversal (kept, not counted)
    const w1now = F.fds[0].withdrawals.find(w => w.id === w1.withdrawal.id);
    const cBody = { ...wd({ amount: '2,50,000' }), rev: w1now.rev };
    assert.equal((await call('m', 'PUT', `${url}/${w1now.id}`, cBody)).status, 400, 'a reason is needed');
    assert.equal((await call('m', 'PUT', `${url}/${w1now.id}`, { ...cBody, reason: 'Bank advice shows 2.5 lakh', rev: w1now.rev - 1 })).status, 409);
    assert.equal((await call('m', 'PUT', `${url}/${w1now.id}`, { ...cBody, amount: '9,00,000', reason: 'Too much on purpose' })).status, 400, 'later balances would go below zero');
    const c1 = ok(await call('m', 'PUT', `${url}/${w1now.id}`, { ...cBody, reason: 'Bank advice shows 2.5 lakh' }));
    assert.equal(c1.withdrawal.closing, 750000);
    F = ok(await call('m', 'GET', `/loans/${loan.id}/fds`));
    assert.deepEqual(F.fds[0].withdrawals.map(w => w.closing), [750000, 450000, 350000]);
    assert.deepEqual(F.fds[0].withdrawals[0].history.map(h => h.action), ['recorded', 'corrected']);
    const h1 = ok(await call('m', 'GET', `/loans/${loan.id}/history`)).entries[0];
    assert.equal(h1.action, 'fd_withdrawal');
    assert.equal(h1.reason, 'Bank advice shows 2.5 lakh');
    assert.ok(h1.changes.some(c => /worked again/.test(c.label)));
    const w3now = F.fds[0].withdrawals.find(w => w.id === w3.withdrawal.id);
    assert.equal((await call('m', 'POST', `${url}/${w3now.id}/reverse`, { rev: w3now.rev })).status, 400, 'a reason is needed');
    const rv = ok(await call('m', 'POST', `${url}/${w3now.id}/reverse`, { reason: 'Entered twice by mistake', rev: w3now.rev }));
    assert.equal(rv.withdrawal.status, 'reversed');
    assert.equal(rv.fd.outstanding, 450000);
    assert.equal((await call('m', 'POST', `${url}/${w3now.id}/reverse`, { reason: 'Again please', rev: rv.withdrawal.rev })).status, 409);
    assert.equal((await call('m', 'PUT', `${url}/${w3now.id}`, { ...wd(), reason: 'Change a reversed one', rev: rv.withdrawal.rev })).status, 400);
    F = ok(await call('m', 'GET', `/loans/${loan.id}/fds`));
    assert.equal(F.fds[0].withdrawals.length, 3, 'nothing is deleted');

    // 10 · the full withdrawal: nothing left, no more withdrawals, counted as Fully Withdrawn
    const full = ok(await call('m', 'POST', url, wd({ date: '01/10/2026', amount: '4,50,000', type: 'Full', interest: '20,000', tds: '2,000', charges: '4,500' })));
    assert.deepEqual([full.withdrawal.type, full.withdrawal.closing, full.fd.outstanding, full.fd.withdrawal_status, full.fd.can_withdraw], ['Full', 0, 0, 'Fully Withdrawn', false]);
    assert.match(full.message, /fully withdrawn/);
    assert.equal(full.summary.fully_count, 1);
    assert.equal(full.summary.active_count, 0);
    assert.equal(full.summary.total_amount, 0);
    assert.equal((await call('m', 'POST', url, wd({ date: '02/10/2026', amount: '1' }))).status, 400);
    // the FD itself: the amount cannot go below what was withdrawn, the date not after the first withdrawal
    const fdNow = F.fds[0];
    assert.equal((await call('m', 'PUT', `/loans/${loan.id}/fds/${fd.id}`, { ...fdBody, amount: '9,00,000', rev: full.fd.rev, bank: { ...fdBody.bank, account: '', account_keep: true } })).status, 400);
    assert.equal((await call('m', 'PUT', `/loans/${loan.id}/fds/${fd.id}`, { ...fdBody, date: '15/06/2026', rev: full.fd.rev, bank: { ...fdBody.bank, account: '', account_keep: true } })).status, 400);
    const kept = ok(await call('m', 'PUT', `/loans/${loan.id}/fds/${fd.id}`, { ...fdBody, remarks: 'Withdrawn in parts', rev: full.fd.rev, bank: { ...fdBody.bank, account: '', account_keep: true } }));
    assert.equal(kept.fd.outstanding, 0);
    assert.equal(kept.fd.withdrawals.length, 4);
    assert.ok(fdNow);

    // supporting documents: linked to the withdrawal and kept under Loan Documents
    const up = ok(await call('m', 'POST', `/loans/${loan.id}/documents`, undefined, { form: fileForm(PNG, 'advice.png', { name: 'FD withdrawal advice', date: '01/10/2026', link_fd: fd.id, link_wd: full.withdrawal.id, type_name: 'FD Withdrawal Advice' }) }));
    assert.deepEqual([up.document.type, up.document.link.kind, up.document.link.fd_no, up.document.link.withdrawal_id], ['FD Withdrawal Advice', 'fd_withdrawal', 'FD/WD/1', full.withdrawal.id]);
    assert.equal((await call('m', 'POST', `/loans/${loan.id}/documents`, undefined, { form: fileForm(Buffer.from('a,b\n1,2\n'), 'x.csv', { name: 'Other', link_fd: fd.id, link_wd: full.withdrawal.id, type_name: 'Something else' }) })).status, 400);
    const after = ok(await call('m', 'GET', `/loans/${loan.id}/fds`)).fds[0].withdrawals.find(w => w.id === full.withdrawal.id);
    assert.deepEqual(after.docs, [up.document.id]);
    assert.ok(ok(await call('m', 'GET', `/loans/${loan.id}/documents`)).documents.some(x => x.id === up.document.id));
  });

  await t.test('nothing outside the test store was written', () => {
    assert.equal(md5(USERS_JSON), USERS_MD5);
  });
});
