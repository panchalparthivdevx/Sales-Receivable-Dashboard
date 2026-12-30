/**
 * MSME Interest Report — Interest Report Type (server/msme-interest-views.js).
 * Interest on every amount must be the report's existing formula, so the tests run the REAL
 * computeQuarterBills / buildMsmeIRSummary taken from server/index.js (no Zoho, no files written).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const V = require('../msme-interest-views');

// ── The production formula, extracted from index.js ──────────────────────────
const lines = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').split(/\r?\n/);
const grab = name => {
  const i = lines.findIndex(l => l.startsWith(`function ${name}(`));
  assert.ok(i >= 0, `${name} not found in index.js`);
  let j = i; while (lines[j] !== '}') j++;
  return lines.slice(i, j + 1).join('\n');
};
const P = vm.runInNewContext(
  ['computeQuarterBills', 'msmeIntApplicable', 'msmeNormAct', 'buildMsmeIRSummary'].map(grab).join('\n') +
  '\n;({ computeQuarterBills, buildMsmeIRSummary })', { Math, Date, Set, Object, String, Number });

const SETTINGS = { bank_rate: 0.055, multiplier: 3, credit_period_agreement: 45, credit_period_no_agreement: 15 };
const SIMPLE = 0.165, EFFECTIVE = Math.pow(1 + 0.165 / 12, 12) - 1;
const MAP = {
  V1: { msme_type: 'Small', vendor_name: 'Vendor One', major_activity_zoho: 'Services' },
  V2: { msme_type: 'Micro', vendor_name: 'Trader Two', major_activity_zoho: 'Trading' },
  V3: { msme_type: 'Medium', vendor_name: 'Medium Three', major_activity_zoho: 'Services' },
};
const portion = (b, amount, upTo) => P.computeQuarterBills([{ ...b, balance: amount }], MAP, {}, {}, upTo, SETTINGS)[0] || null;
const days = (a, b) => Math.floor((new Date(b) - new Date(a)) / 86400000);
const expInt = (amt, from, to) => { const d = Math.max(0, days(from, to) - 45); return amt * (d > 365 ? EFFECTIVE : SIMPLE) * Math.min(d, 365) / 365; };

const Q1 = { qStart: '2026-04-01', rd: '2026-06-30' };
const Q2 = { qStart: '2026-07-01', rd: '2026-09-30' };
let n = 0;
const bill = (o = {}) => ({ bill_id: o.id || `B${++n}`, bill_number: o.bn || `BN-${n}`, vendor_id: o.vid || 'V1', vendor_name: o.vn || 'Vendor One',
  date: o.date || '2026-04-01', due_date: o.due || '', total: o.total ?? 100000, balance: o.balance ?? 0, status: o.status || 'paid' });
const pay = (date, amount, kind = 'payment', ref = 'VP') => ({ date, amount, kind, ref });
const views = (cands, q) => V.buildViews(cands, { ...q, portion, summarize: P.buildMsmeIRSummary });
const only = (cands, q) => { const v = views(cands, q); return { all: v.all_delayed.bills[0] || null, out: v.outstanding_overdue.bills[0] || null, v }; };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);

test('fully paid after 45 days in the quarter: All Delayed only, interest up to the payment date', () => {
  const b = bill({ date: '2026-04-01' });
  const { all, out } = only([{ bill: b, settlements: [pay('2026-06-10', 100000)] }], Q1); // 70 days → 25 interest days
  assert.equal(out, null);
  assert.equal(all.delay_status, 'paid_late');
  assert.equal(all.balance_due, 0);
  assert.equal(all.amount_paid, 100000);
  assert.equal(all.interest_days, 25);
  close(all.interest_amount, expInt(100000, '2026-04-01', '2026-06-10'));
  assert.equal(all.itr_disallowed, 0);           // existing ITR rule: interest > 0 ? balance due : 0
  assert.equal(all.payment_date, '2026-06-10');
  assert.equal(all.status, 'paid');
});

test('paid within 45 days, or not yet past 45 days: left out of both types', () => {
  const paidIn = { bill: bill({ date: '2026-05-01' }), settlements: [pay('2026-06-14', 100000)] }; // 44 days
  const notDue = { bill: bill({ date: '2026-06-01', balance: 100000 }), settlements: [] };          // 29 days at 30-Jun
  const v = views([paidIn, notDue], Q1);
  assert.equal(v.all_delayed.bills.length, 0);
  assert.equal(v.outstanding_overdue.bills.length, 0);
});

test('outstanding beyond 45 days: both types, interest up to the report date (existing formula, exactly)', () => {
  const b = bill({ date: '2026-04-01', balance: 100000 });
  const { all, out } = only([{ bill: b, settlements: [] }], Q1);
  const old = P.computeQuarterBills([{ ...b, balance: 100000 }], MAP, {}, {}, '2026-06-30', SETTINGS)[0];
  for (const row of [all, out]) {
    assert.equal(row.delay_status, 'outstanding_overdue');
    assert.equal(row.balance_due, 100000);
    assert.equal(row.interest_amount, old.interest_amount);
    assert.equal(row.interest_days, old.interest_days);
    assert.equal(row.applicable_rate, old.applicable_rate);
    assert.equal(row.itr_disallowed, old.itr_disallowed);
  }
});

test('partly paid late in the quarter, balance overdue: All = paid part + balance, Outstanding = balance only', () => {
  const b = bill({ date: '2026-04-01' });
  const { all, out } = only([{ bill: b, settlements: [pay('2026-06-05', 60000)] }], Q1);
  const iPaid = expInt(60000, '2026-04-01', '2026-06-05'), iBal = expInt(40000, '2026-04-01', '2026-06-30');
  close(all.interest_on_paid, iPaid);
  close(all.interest_on_balance, iBal);
  close(all.interest_amount, iPaid + iBal);
  close(out.interest_amount, iBal);
  assert.equal(out.interest_on_paid, 0);
  assert.equal(all.balance_due, 40000);
  assert.equal(all.itr_disallowed, 40000);
  assert.equal(out.itr_disallowed, 40000);
  assert.equal(all.partially_paid, true);
  assert.equal(all.status, 'partially_paid');
  assert.deepEqual(all.breakup.map(p => [p.part, p.amount, p.counted]), [['paid', 60000, true], ['balance', 40000, true]]);
});

test('no duplication: a late payment counts only in the quarter it was paid', () => {
  // Paid late in Q1 → not in Q2 at all
  const paidQ1 = { bill: bill({ id: 'P1', date: '2026-04-01' }), settlements: [pay('2026-06-10', 100000)] };
  assert.equal(views([paidQ1], Q2).all_delayed.bills.length, 0);
  // Part paid late in Q1, balance still unpaid in Q2 → Q2 counts the balance only
  const part = { bill: bill({ id: 'P2', date: '2026-04-01' }), settlements: [pay('2026-06-05', 60000)] };
  const { all } = only([part], Q2);
  close(all.interest_amount, expInt(40000, '2026-04-01', '2026-09-30'));
  const p = all.breakup.find(x => x.part === 'paid');
  assert.equal(p.counted, false);
  assert.equal(p.reported_in, 'Q1 FY 2026-27');
  // …and the rest paid late in Q2 → Q2 counts that payment, not the Q1 one again
  const done = { bill: bill({ id: 'P3', date: '2026-04-01' }), settlements: [pay('2026-06-05', 60000), pay('2026-08-01', 40000)] };
  const r = only([done], Q2).all;
  close(r.interest_amount, expInt(40000, '2026-04-01', '2026-08-01'));
  assert.equal(r.delay_status, 'paid_late');
});

test('payment status as on the quarter end: a bill paid after the quarter shows as outstanding in it', () => {
  const b = bill({ date: '2026-04-01' });
  const { all, out } = only([{ bill: b, settlements: [pay('2026-08-15', 100000)] }], Q1);
  assert.equal(out.balance_due, 100000);
  assert.equal(all.delay_status, 'outstanding_overdue');
  close(out.interest_amount, expInt(100000, '2026-04-01', '2026-06-30'));
});

test('debit notes / journals reduce the bill without interest; unapplied advances are not netted', () => {
  const b = bill({ date: '2026-04-01' });
  const s = [pay('2026-04-20', 10000, 'credit', 'DN-1'), pay('2026-06-10', 90000), pay('2026-05-01', 5000, 'unapplied_payment', 'ADV')];
  const { all, out } = only([{ bill: b, settlements: s }], Q1);
  assert.equal(out, null);
  assert.equal(all.balance_due, 0);
  close(all.interest_amount, expInt(90000, '2026-04-01', '2026-06-10'));
  assert.ok(!all.breakup.some(p => p.ref === 'DN-1' || p.ref === 'ADV'));
  // A debit note alone, applied after 45 days, makes no bill "paid late"
  const dn = { bill: bill({ date: '2026-04-01' }), settlements: [pay('2026-05-01', 100000), pay('2026-06-20', 0.01, 'credit')] };
  assert.equal(views([dn], Q1).all_delayed.bills.length, 0);
});

test('an advance paid before the bill settles it on the bill date (no interest)', () => {
  const b = bill({ date: '2026-05-01' });
  const s = [pay('2026-04-10', 100000)]; // paid before the bill
  assert.equal(views([{ bill: b, settlements: s }], Q1).all_delayed.bills.length, 0);
});

test('over 365 interest days: the existing compound rate and 365-day cap', () => {
  const b = bill({ date: '2025-01-01', total: 50000 });
  const { all } = only([{ bill: b, settlements: [pay('2026-05-15', 50000)] }], Q1);
  assert.equal(all.applicable_rate, EFFECTIVE);
  assert.equal(all.max_days, 365);
  close(all.interest_amount, 50000 * EFFECTIVE);
});

test('Trading and Medium: Trading is listed with nil interest (as today), Medium is excluded', () => {
  const tr = { bill: bill({ vid: 'V2', vn: 'Trader Two', date: '2026-04-01' }), settlements: [pay('2026-06-10', 100000)] };
  const md = { bill: bill({ vid: 'V3', vn: 'Medium Three', date: '2026-04-01', balance: 5 }), settlements: [] };
  const v = views([tr, md], Q1);
  assert.equal(v.all_delayed.bills.length, 1);
  assert.equal(v.all_delayed.bills[0].interest_amount, 0);
  assert.equal(v.all_delayed.bills[0].msme_applicable, false);
  assert.equal(v.all_delayed.summary.overdue_bills, 0);
  assert.equal(v.all_delayed.summary.applicable_vendors, 0);
});

test('no history (settlements null): today\'s balance, outstanding overdue in both types', () => {
  const b = bill({ date: '2026-04-01', balance: 25000, status: 'overdue' });
  const { all, out } = only([{ bill: b, settlements: null }], Q1);
  assert.equal(all.balance_due, 25000);
  assert.equal(all.status, 'overdue');
  assert.equal(all.history, false);
  assert.deepEqual(all.interest_amount, out.interest_amount);
});

test('the 100-bill example: 50 paid after 45 days + 30 outstanding beyond 45 + 20 paid within 45 → 80 / 30', () => {
  const c = [];
  for (let i = 0; i < 50; i++) c.push({ bill: bill({ date: '2026-04-01', total: 1000 }), settlements: [pay('2026-06-01', 1000)] });
  for (let i = 0; i < 30; i++) c.push({ bill: bill({ date: '2026-04-01', total: 1000 }), settlements: [] });
  for (let i = 0; i < 20; i++) c.push({ bill: bill({ date: '2026-04-01', total: 1000 }), settlements: [pay('2026-05-01', 1000)] });
  const v = views(c, Q1);
  assert.equal(v.all_delayed.summary.total_msme_bills, 80);
  assert.equal(v.outstanding_overdue.summary.total_msme_bills, 30);
  // Paid bills add interest, never outstanding principal
  assert.equal(v.all_delayed.summary.total_outstanding, 30000);
  assert.equal(v.outstanding_overdue.summary.total_outstanding, 30000);
  const iPaid = 50 * expInt(1000, '2026-04-01', '2026-06-01'), iOut = 30 * expInt(1000, '2026-04-01', '2026-06-30');
  close(v.all_delayed.summary.total_interest, iPaid + iOut);
  close(v.outstanding_overdue.summary.total_interest, iOut);
  // ITR unchanged: only the outstanding bills carry a disallowance
  assert.equal(v.all_delayed.summary.total_itr_disallowed, 30000);
  assert.equal(v.outstanding_overdue.summary.total_itr_disallowed, 30000);
  // "Overdue only" (interest days > 0) keeps every delayed paid bill
  assert.ok(v.all_delayed.bills.every(b => b.interest_days > 0));
});

test('a bill appears once even if offered twice', () => {
  const b = bill({ id: 'DUP', date: '2026-04-01', balance: 100 });
  assert.equal(views([{ bill: b, settlements: [] }, { bill: b, settlements: [] }], Q1).outstanding_overdue.bills.length, 1);
});

test('helpers: report date, quarter label, status', () => {
  assert.equal(V.reportDate('2026-12-31', '2026-12-30'), '2026-12-30');
  assert.equal(V.reportDate('2026-09-30', '2026-12-30'), '2026-09-30');
  assert.equal(V.quarterLabel('2026-06-05'), 'Q1 FY 2026-27');
  assert.equal(V.quarterLabel('2027-02-01'), 'Q4 FY 2026-27');
  assert.equal(V.quarterLabel('2026-11-30'), 'Q3 FY 2026-27');
  assert.equal(V.asAtStatus(100, 0, '', '2026-06-30'), 'paid');
  assert.equal(V.asAtStatus(100, 40, '', '2026-06-30'), 'partially_paid');
  assert.equal(V.asAtStatus(100, 100, '2026-05-01', '2026-06-30'), 'overdue');
  assert.equal(V.asAtStatus(100, 100, '2026-07-15', '2026-06-30'), 'open');
  assert.match(V.istToday(Date.UTC(2026, 11, 30, 20, 0)), /^2026-12-31$/); // 1:30 am IST next day
});
