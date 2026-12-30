/**
 * Loans → Reports (30 Dec 2026): the three reports of the user's "Loan Report Format.xlsx" — Monthly EMI Report, Loan Details Report,
 * EMI & TDS Report — and the EMI Paid Date / Amount the users enter. Expected figures are worked out here by hand or from the saved
 * schedules, never taken from the report code. ALL data is SYNTHETIC.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const LR = require('../lib/loanReports');
const LN = require('../lib/loans');

const { call } = H;
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body).slice(0, 600)}`); return r.body; };
const USERS_JSON = path.join(__dirname, '..', '..', 'users.json');
const md5 = f => (fs.existsSync(f) ? crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex') : 'absent');
const USERS_MD5 = md5(USERS_JSON);

// ── The user's TDS remarks ────────────────────────────────────────────────────────────────────────────────────────
test('TDS: section by category, 10% except Bank; TDS Amount only with Direct Debit, Reimbursement only with Reimbursement', () => {
  const L = (category_id, tds_applicable, tds_mode = '') => ({ category_id, tds_applicable, tds_mode });
  const P = 1000000, I = 123457;                                       // ₹10,000 principal, ₹1,234.57 interest
  const cases = [
    // category, answer, mode → section, %, state, TDS, reimbursement, net interest, net payable
    ['bank', 'Yes', 'Direct Debit', '', null, 'bank', 0, 0, 123457, 1123457],      // Bank: never calculated, whatever the answer
    ['bank', '', '', '', null, 'bank', 0, 0, 123457, 1123457],                    // …even not answered yet
    ['nbfc', 'Yes', 'Direct Debit', '194A', 10, 'dd', 12346, 0, 111111, 1111111], // 10% of ₹1,234.57 = ₹123.457 → ₹123.46
    ['icd', 'Yes', 'Direct Debit', '194A', 10, 'dd', 12346, 0, 111111, 1111111],
    ['ncd', 'Yes', 'Reimbursement', '193', 10, 'reimb', 0, 12346, 123457, 1123457],
    ['slb', 'Yes', 'Reimbursement', '194I', 10, 'reimb', 0, 12346, 123457, 1123457],
    ['slb', 'No', '', '194I', 10, 'no', 0, 0, 123457, 1123457],
    ['nbfc', 'No', 'Direct Debit', '194A', 10, 'no', 0, 0, 123457, 1123457],      // a mode left over with No counts for nothing
  ];
  for (const [cat, ans, mode, sec, pct, state, tds, reimb, ni, np] of cases) {
    const t = LR.tdsLine(L(cat, ans, mode), P, I);
    assert.deepEqual([t.section, t.pct, t.state, t.tds, t.reimb, t.net_interest, t.net_payable], [sec, pct, state, tds, reimb, ni, np], `${cat} ${ans} ${mode}`);
  }
  const un = LR.tdsLine(L('icd', ''), P, I);
  assert.deepEqual([un.section, un.pct, un.state, un.tds, un.reimb, un.net_interest, un.net_payable], ['194A', 10, 'unfilled', null, null, null, null]);
  const added = LR.tdsLine(L('LC_custom', 'Yes', 'Direct Debit'), P, I);
  assert.deepEqual([added.section, added.pct, added.assumed, added.tds], ['194A', 10, true, 12346]);
});

test('periods: month end, financial-year quarter end, year end', () => {
  const p = (k, m) => { const x = LR.periodOf(k, m); return [x.from, x.to, x.label]; };
  assert.deepEqual(p('month', '2026-12'), ['2026-12-01', '2026-12-31', 'Month ended 31/12/2026']);
  assert.deepEqual(p('month', '2028-02'), ['2028-02-01', '2028-02-29', 'Month ended 29/02/2028']);                    // leap year
  assert.deepEqual(p('quarter', '2026-05'), ['2026-04-01', '2026-06-30', 'Quarter ended 30/06/2026 (Q1 FY 2026-27)']);
  assert.deepEqual(p('quarter', '2026-12'), ['2026-10-01', '2026-12-31', 'Quarter ended 31/12/2026 (Q3 FY 2026-27)']);
  assert.deepEqual(p('quarter', '2027-02'), ['2027-01-01', '2027-03-31', 'Quarter ended 31/03/2027 (Q4 FY 2026-27)']);
  assert.deepEqual(p('year', '2027-03'), ['2026-04-01', '2027-03-31', 'Year ended 31/03/2027 (FY 2026-27)']);
  assert.deepEqual(p('year', '2026-04'), ['2026-04-01', '2027-03-31', 'Year ended 31/03/2027 (FY 2026-27)']);
  assert.equal(LR.periodOf('nonsense', '2026-12').kind, 'month');
});

// ── Hand-made loans and schedules ─────────────────────────────────────────────────────────────────────────────────
const sched = rows => ({ active: 1, versions: [{ v: 1, rows: rows.map(([date, principal, interest, closing]) => ({ date, principal, interest, emi: principal + interest, closing })) }] });
const NAMES = { entity: { E1: { legal_name: 'Synthetic One Ltd', short_code: 'SY1' }, E2: { legal_name: 'Synthetic Two Ltd', short_code: 'SY2' } },
  lender: { L1: 'Lender Bank', L2: 'Lender Finance', L3: 'Lender Lease', L4: 'Lender Director' }, category: {} };
const CATS = LN.categoriesOf({ categories: [{ id: 'LC1', name: 'Director Loan' }] });
for (const c of CATS) NAMES.category[c.id] = c.name;
const base = (id, over) => ({ id, loan_no: `SY1/LN/2026-27/${id}`, entity_id: 'E1', status: 'Active', closed_on: '', loan_type: 'Secured', sanction_paise: 2000000, disbursed_paise: 1000000, rate_pct: 12, tds_applicable: 'Yes', tds_mode: 'Direct Debit', ...over });
const LOANS = [
  base('B1', { lender_id: 'L1', category_id: 'bank', start_date: '2026-04-01' }),
  base('N1', { lender_id: 'L2', category_id: 'nbfc', start_date: '2026-07-15', entity_id: 'E2', loan_no: 'SY2/LN/2026-27/001' }),
  base('S1', { lender_id: 'L3', category_id: 'slb', start_date: '2026-04-01', status: 'Closed', closed_on: '2026-09-30' }),
  base('D1', { lender_id: 'L4', category_id: 'LC1', start_date: '2026-04-01', loan_type: 'Unsecured' }),            // no schedule saved
  base('X1', { lender_id: 'L1', category_id: 'bank', start_date: '2026-04-01', status: 'Draft' }),
  base('X2', { lender_id: 'L1', category_id: 'bank', start_date: '2026-04-01', status: 'Cancelled' }),
];
const SCHEDS = {
  B1: sched([['2026-05-10', 100000, 10000, 900000], ['2026-06-10', 100000, 9000, 800000], ['2027-03-10', 800000, 8000, 0]]),
  // principal and interest on different dates of the same month: both count in August
  N1: sched([['2026-08-05', 0, 6000, 1000000], ['2026-08-20', 400000, 0, 600000], ['2026-09-20', 600000, 3000, 0]]),
  S1: sched([['2026-05-31', 50000, 10000, 950000], ['2026-09-30', 50000, 9500, 900000], ['2026-10-31', 50000, 9000, 850000], ['2027-01-31', 50000, 8500, 800000]]),
  X1: sched([['2026-05-10', 1, 1, 0]]), X2: sched([['2026-05-10', 1, 1, 0]]),
};
const ctx = q => ({ names: NAMES, categories: CATS, today: '2026-11-14', q: { entity: '', category: '', type: '', lender: '', ...q } });

test('Report 1: months of the FY, per loan per month, closing balance at the month end, the format\'s groups and letters', () => {
  const r = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2026-27' }));
  assert.equal(r.months.length, 12);
  assert.deepEqual([r.months[0], r.months[11]], ['2026-04', '2027-03']);
  assert.equal(r.period.label, 'FY 2026-27');
  assert.deepEqual(r.counts, { loans: 4, no_schedule: 1 });                // drafts and cancelled loans left out
  // Bank (A), NBFC (B), NCD (C), ICD (D), the added category (E), Sub Total (F), Sale & Lease Back (G), Grand Total (F) + (G)
  assert.deepEqual(r.blocks.map(b => [b.kind, b.name || '', b.letter || '']), [['group', 'Bank', 'A'], ['group', 'NBFC', 'B'], ['group', 'NCD', 'C'], ['group', 'ICD', 'D'], ['group', 'Director Loan', 'E'],
    ['subtotal', '', 'F'], ['group', 'Sale & Lease Back', 'G'], ['grand', '', '']]);
  assert.equal(r.blocks[5].label, 'Sub Total (F) = (A) + (B) + (C) + (D) + (E)');
  assert.equal(r.blocks[7].label, 'Grand Total (F) + (G)');
  const row = id => r.blocks.flatMap(b => b.rows || []).find(x => x.loan_id === id);
  const at = (id, ym) => row(id).cells[r.months.indexOf(ym)];
  // Bank: taken 01/04/2026 — April has no instalment, the balance is the amount taken (₹10,000)
  assert.deepEqual(at('B1', '2026-04'), [null, null, null, 1000000]);
  assert.deepEqual(at('B1', '2026-05'), [100000, 10000, 110000, 900000]);
  assert.deepEqual(at('B1', '2026-07'), [null, null, null, 800000]);
  assert.deepEqual(at('B1', '2027-03'), [800000, 8000, 808000, 0]);
  // NBFC: not started before 15/07/2026 (blank), then the amount taken; August = both rows of the month
  assert.deepEqual(at('N1', '2026-06'), [null, null, null, null]);
  assert.deepEqual(at('N1', '2026-07'), [null, null, null, 1000000]);
  assert.deepEqual(at('N1', '2026-08'), [400000, 6000, 406000, 600000]);
  // Sale & Lease Back: closed 30/09/2026 — instalments after it are left out, the balance is nil from then
  assert.deepEqual(at('S1', '2026-09'), [50000, 9500, 59500, 0]);
  assert.deepEqual(at('S1', '2026-10'), [null, null, null, 0]);
  assert.deepEqual(at('S1', '2027-01'), [null, null, null, 0]);
  assert.equal(row('D1').no_schedule, true);
  assert.ok(row('D1').cells.every(c => c.every(v => v === null)));
  // totals worked by hand: May = Bank 1,00,000 + 10,000 | SLB 50,000 + 10,000; closing Bank 9,00,000 + SLB 9,50,000
  const grand = r.blocks[7].cells, sub = r.blocks[5].cells, ym = m => r.months.indexOf(m);
  assert.deepEqual(sub[ym('2026-05')], [100000, 10000, 110000, 900000]);
  assert.deepEqual(r.blocks[6].total[ym('2026-05')], [50000, 10000, 60000, 950000]);
  assert.deepEqual(grand[ym('2026-05')], [150000, 20000, 170000, 1850000]);
  assert.deepEqual(grand[ym('2026-08')], [400000, 6000, 406000, 800000 + 600000 + 950000]);      // SLB still 9,50,000 on 31/08 (next instalment 30/09)
  assert.deepEqual(r.blocks[2].total[0], [null, null, null, null]);          // NCD: no loans
  // every month: grand total = sub total + sale & lease back
  r.months.forEach((m, i) => { for (let k = 0; k < 4; k++) assert.equal(grand[i][k], (sub[i][k] === null && r.blocks[6].total[i][k] === null) ? null : (sub[i][k] || 0) + (r.blocks[6].total[i][k] || 0), `${m} ${k}`); });
  // the FYs offered run from the first to the last instalment (and include this one)
  assert.deepEqual(r.fys, ['2026-27']);
});

test('Report 1: filters, a category filter, all years, a custom range capped at 120 months', () => {
  const nb = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2026-27', category: 'nbfc' }));
  assert.deepEqual(nb.blocks.map(b => [b.kind, b.letter || '']), [['group', 'A'], ['subtotal', 'B'], ['grand', '']]);
  assert.equal(nb.blocks[2].label, 'Grand Total');
  const e2 = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2026-27', entity: 'E2' }));
  assert.deepEqual(e2.blocks.flatMap(b => b.rows || []).map(x => x.loan_id), ['N1']);
  const uns = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2026-27', type: 'Unsecured' }));
  assert.deepEqual(uns.blocks.flatMap(b => b.rows || []).map(x => x.loan_id), ['D1']);
  const lend = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2026-27', lender: 'L3' }));
  assert.deepEqual(lend.blocks.flatMap(b => b.rows || []).map(x => x.loan_id), ['S1']);
  const all = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: 'all' }));
  assert.deepEqual([all.months[0], all.months[all.months.length - 1]], ['2026-04', '2027-03']);
  const range = LR.monthlyEmi(LOANS, SCHEDS, ctx({ from: '2020-01', to: '2040-12' }));
  assert.equal(range.months.length, 120);
  assert.equal(range.period.capped, true);
  const next = LR.monthlyEmi(LOANS, SCHEDS, ctx({ fy: '2027-28' }));
  assert.equal(next.months[0], '2027-04');
  assert.deepEqual(next.blocks[0].rows[0].cells[0], [null, null, null, 0]);      // Bank repaid in March 2027
});

test('Report 2: as on the period end — closing balance, regular EMI, fixed deposit %, rate revisions, frequency', () => {
  const fds = { B1: { applicable: 'Yes', fds: [{ id: 'f1', fd_no: 'FD1', amount_paise: 250000, date: '2026-04-01', rate_pct: 7, maturity_date: '2027-04-01', status: 'Active', lien: 'Yes', status_log: [], withdrawals: [] }] }, N1: { applicable: 'No', fds: [] } };
  const rates = { B1: [{ rate: 11.5, effective_date: '2026-10-01', at: '2026-10-01T00:00:00Z' }] };
  const loans = LOANS.map(l => (l.id === 'B1' ? { ...l, repayment: { same: 'Yes', interest: { freq: 'monthly', day: 10 }, principal: { freq: 'monthly', day: 10 } } } : l));
  const r = LR.loanDetails(loans, SCHEDS, { ...ctx({ period: 'quarter', month: '2026-08' }), fds, rates });
  assert.equal(r.period.as_on, '2026-09-30');
  // S1 closed on 30/09/2026 = the as-on date: still listed, balance nil
  assert.deepEqual(r.rows.map(x => x.loan_id).sort(), ['B1', 'D1', 'N1', 'S1']);
  const g = id => r.rows.find(x => x.loan_id === id);
  assert.equal(g('B1').closing, 800000);
  assert.equal(g('N1').closing, 0);
  assert.equal(g('S1').closing, 0);
  assert.equal(g('D1').closing, null);
  assert.equal(g('D1').no_schedule, true);
  assert.equal(g('B1').fd_amount, 250000);
  assert.equal(g('B1').fd_pct, 25);                                         // ₹2,500 of ₹10,000 disbursed
  assert.equal(g('N1').fd_state, 'na');
  assert.equal(g('S1').fd_state, 'none');
  assert.equal(g('B1').rate, 12);                                           // the revision takes effect only from 01/10/2026
  assert.equal(g('B1').frequency, 'Monthly – 10th');
  assert.equal(g('B1').emi, 110000);
  const y = LR.loanDetails(loans, SCHEDS, { ...ctx({ period: 'year', month: '2026-11' }), fds, rates });
  assert.equal(y.period.as_on, '2027-03-31');
  assert.equal(y.rows.find(x => x.loan_id === 'B1').rate, 11.5);
  assert.match(y.rows.find(x => x.loan_id === 'B1').rate_revised, /Revised from 12% with effect from 01\/10\/2026/);
  assert.ok(!y.rows.some(x => x.loan_id === 'S1'));                          // closed before the date
  assert.equal(y.totals.sanction, 6000000);                                  // B1 + N1 + D1
  assert.equal(y.totals.closing, 0 + 0);                                     // B1 repaid, N1 repaid, D1 unknown (not counted)
  const before = LR.loanDetails(loans, SCHEDS, { ...ctx({ period: 'month', month: '2026-06' }), fds, rates });
  assert.ok(!before.rows.some(x => x.loan_id === 'N1'));                     // not started by 30/06/2026
});

test('Report 3: instalments due in the period with TDS; payments entered are shown; a payment for a date no longer due is listed', () => {
  const paid = { loans: { N1: { '2026-08-05': { paid_date: '2026-08-05', amount_paise: 5400, remarks: 'UTR1', rev: 1, by: 'Maker', at: '2026-08-05T10:00:00Z' } }, B1: { '2026-08-11': { paid_date: '2026-08-11', amount_paise: 999, rev: 1, by: 'Maker', at: 'x' } } } };
  const r = LR.emiTds(LOANS, SCHEDS, { ...ctx({ period: 'month', month: '2026-08' }), paid });
  assert.deepEqual(r.rows.map(x => [x.loan_id, x.due_date, x.orphan]), [['N1', '2026-08-05', false], ['B1', '2026-08-11', true], ['N1', '2026-08-20', false]]);
  const a = r.rows[0];
  assert.deepEqual([a.principal, a.interest, a.section, a.pct, a.tds, a.net_interest, a.net_payable, a.reimb], [0, 6000, '194A', 10, 600, 5400, 5400, 0]);
  assert.deepEqual(a.paid, { date: '2026-08-05', amount: 5400, remarks: 'UTR1', by: 'Maker', at: '2026-08-05T10:00:00Z', rev: 1 });
  assert.equal(r.rows[2].tds, 0);                                            // principal only
  assert.deepEqual([r.totals.principal, r.totals.interest, r.totals.tds, r.totals.net_payable, r.totals.paid], [400000, 6000, 600, 405400, 5400 + 999]);
  assert.deepEqual(r.counts, { rows: 3, paid: 2, unfilled_rows: 0 });
  assert.deepEqual(r.no_schedule.map(x => x.loan_id), ['D1']);
  // a quarter: S1 stops at its closing date (30/09/2026)
  const q = LR.emiTds(LOANS, SCHEDS, { ...ctx({ period: 'quarter', month: '2026-11' }), paid: LR.EMPTY_PAID() });
  assert.deepEqual(q.rows.map(x => x.loan_id), []);
  const q2 = LR.emiTds(LOANS, SCHEDS, { ...ctx({ period: 'quarter', month: '2026-09' }), paid: LR.EMPTY_PAID() });
  assert.deepEqual(q2.rows.map(x => [x.loan_id, x.due_date]), [['N1', '2026-08-05'], ['N1', '2026-08-20'], ['N1', '2026-09-20'], ['S1', '2026-09-30']]);
  // an answer not given yet: no TDS figures, the loan is listed to be filled in
  const un = LR.emiTds(LOANS.map(l => (l.id === 'N1' ? { ...l, tds_applicable: '' } : l)), SCHEDS, { ...ctx({ period: 'month', month: '2026-08' }), paid: LR.EMPTY_PAID() });
  assert.deepEqual(un.unfilled.map(x => x.loan_no), ['SY2/LN/2026-27/001']);
  assert.equal(un.totals.net_payable, null);
  assert.equal(un.counts.unfilled_rows, 2);
});

test('EMI paid: both or neither, not in the future, not before the Start Date; every change kept in a log; nothing changed = no change', () => {
  const loan = { start_date: '2026-04-01' };
  const bad = (b, field) => { try { LR.cleanPaid(b, { loan, today: '2026-11-14' }); assert.fail('accepted'); } catch (e) { assert.equal(e.status, 400); assert.ok(e.errors[field], JSON.stringify(e.errors)); } };
  bad({ paid_date: '15/11/2026', amount: '100' }, 'paid_date');
  bad({ paid_date: '31/03/2026', amount: '100' }, 'paid_date');
  bad({ paid_date: '31/02/2026', amount: '100' }, 'paid_date');
  bad({ paid_date: '10/11/2026', amount: '' }, 'amount');
  bad({ paid_date: '', amount: '100' }, 'paid_date');
  bad({ paid_date: '10/11/2026', amount: '0' }, 'amount');
  bad({ paid_date: '10/11/2026', amount: '12.345' }, 'amount');
  assert.deepEqual(LR.cleanPaid({ paid_date: '', amount: '' }, { loan, today: '2026-11-14' }), { clear: true, remarks: '' });
  const c = LR.cleanPaid({ paid_date: '10/11/2026', amount: '1,05,000.50', remarks: '  UTR  9 ' }, { loan, today: '2026-11-14' });
  assert.deepEqual(c, { clear: false, paid_date: '2026-11-10', amount_paise: 10500050, remarks: 'UTR 9' });
  const doc = LR.EMPTY_PAID();
  const actor = { name: 'Maker', id: 'm' };
  const a = LR.applyPaid(doc, 'L', '2026-11-10', c, actor);
  assert.deepEqual(a.changes.map(x => [x.label, x.from, x.to]), [['EMI due 10/11/2026 · EMI Paid Date', '', '10/11/2026'], ['EMI due 10/11/2026 · EMI Paid Amount', '', '₹1,05,000.50'], ['EMI due 10/11/2026 · Remarks', '', 'UTR 9']]);
  assert.equal(a.entry.rev, 1);
  assert.equal(LR.applyPaid(doc, 'L', '2026-11-10', c, actor).changes, null);
  const cl = LR.applyPaid(doc, 'L', '2026-11-10', { clear: true, remarks: 'UTR 9' }, actor);
  assert.deepEqual(cl.changes.map(x => x.to), ['', '']);
  assert.equal(cl.entry.rev, 2);
  assert.equal(cl.entry.log.length, 2);                                       // kept, never removed
  assert.equal(LR.paidView(cl.entry), null);
});

// ── Through the routes ────────────────────────────────────────────────────────────────────────────────────────────
const S = {};
const loanBody = over => ({
  mode: 'final',
  loan: { entity_id: S.E.id, lender_id: S.bank.id, category_id: 'bank', loan_type: 'Secured', sanction: '10,00,000', disbursed: '10,00,000', rate: '12', rate_type: 'Floating', interest_method: 'Reducing',
    tenure_value: '12', tenure_unit: 'Months', start_date: '10/03/2026', end_date: '09/03/2027', instalment_day: '10', escrow: 'No', tds_applicable: 'No', ...(over && over.loan) },
});
async function withSchedule(body) {
  const loan = ok(await call('m', 'POST', '/loans', body)).loan;
  const s0 = ok(await call('m', 'GET', `/loans/${loan.id}/schedule`));
  ok(await call('m', 'POST', `/loans/${loan.id}/schedule`, { source: 'auto', settings: s0.defaults, rev: s0.rev }));
  const rows = ok(await call('m', 'GET', `/loans/${loan.id}/schedule`)).active.rows;
  return { loan, rows };
}

test('routes: the three reports from saved loans and schedules; EMI paid entered, checked, recorded; rights, scope, live / demo', { timeout: 120000 }, async t => {
  await H.start();
  t.after(H.stop);
  S.E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Reports Limited', short_code: 'SYNRP', type: 'PUBLIC', pan: 'ZZZCL7931K', cin: 'U74999GJ2020PLC790031', listed: false })).record;
  S.F = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Second Limited', short_code: 'SYNSC', type: 'PUBLIC', pan: 'ZZZCL7932K', cin: 'U74999GJ2020PLC790032', listed: false })).record;
  S.bank = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Bank Ltd.' })).lender;
  S.nbfc = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Finance Ltd.' })).lender;
  S.ncd = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Debenture Trust' })).lender;
  S.icd = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Group Company' })).lender;
  S.A = await withSchedule(loanBody({ loan: { tds_applicable: 'Yes', tds_mode: 'Direct Debit' } }));                      // bank: never TDS
  S.B = await withSchedule(loanBody({ loan: { lender_id: S.nbfc.id, category_id: 'nbfc', tds_applicable: 'Yes', tds_mode: 'Direct Debit', sanction: '20,00,000', disbursed: '20,00,000' } }));
  S.C = await withSchedule(loanBody({ loan: { entity_id: S.F.id, lender_id: S.ncd.id, category_id: 'ncd', tds_applicable: 'Yes', tds_mode: 'Reimbursement', loan_type: 'Unsecured' } }));
  const old = loanBody({ loan: { lender_id: S.icd.id, category_id: 'icd' } }); delete old.loan.tds_applicable;           // as saved before 30 Dec 2026
  S.D = await withSchedule(old);
  S.draft = ok(await call('m', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id, lender_id: S.bank.id, category_id: 'slb' } })).loan;
  const monthRow = (rows, ym) => rows.filter(r => r.date.slice(0, 7) === ym);

  await t.test('Report 1: each cell equals the saved schedule; the draft is left out; totals add up', async () => {
    const r = ok(await call('c', 'GET', '/loan-reports/emi-monthly'));
    assert.equal(r.period.fy, '2026-27');                                     // the clock: 14/11/2026
    assert.equal(r.months.length, 12);
    assert.equal(r.counts.loans, 4);
    const lines = r.blocks.flatMap(b => b.rows || []);
    assert.ok(!lines.some(x => x.loan_id === S.draft.id));
    for (const L of [S.A, S.B, S.C, S.D]) {
      const line = lines.find(x => x.loan_id === L.loan.id);
      r.months.forEach((m, i) => {
        const mr = monthRow(L.rows, m);
        const want = mr.length ? [mr.reduce((a, x) => a + x.principal, 0), mr.reduce((a, x) => a + x.interest, 0), mr.reduce((a, x) => a + x.emi, 0), mr[mr.length - 1].closing] : null;
        if (want) assert.deepEqual(line.cells[i], want, `${L.loan.loan_no} ${m}`);
        else assert.deepEqual(line.cells[i].slice(0, 3), [null, null, null]);
      });
    }
    const grand = r.blocks.find(b => b.kind === 'grand').cells;
    r.months.forEach((m, i) => assert.equal(grand[i][2], [S.A, S.B, S.C, S.D].reduce((a, L) => a + monthRow(L.rows, m).reduce((s, x) => s + x.emi, 0), 0), m));
    // company filter: the other company's loan only; a reviewer of one company sees only that company
    const f = ok(await call('c', 'GET', `/loan-reports/emi-monthly?entity=${S.F.id}`));
    assert.deepEqual(f.blocks.flatMap(b => b.rows || []).map(x => x.loan_id), [S.C.loan.id]);
    assert.equal((await call('n', 'GET', '/loan-reports/emi-monthly')).status, 403);
  });

  await t.test('Report 2: as on this quarter end — closing balance and EMI from the schedule, FD %, not applicable', async () => {
    const f0 = ok(await call('m', 'GET', `/loans/${S.B.loan.id}/fds`));
    ok(await call('m', 'POST', `/loans/${S.B.loan.id}/fds/applicable`, { applicable: 'Yes', rev: f0.rev }));
    ok(await call('m', 'POST', `/loans/${S.B.loan.id}/fds`, { amount: '2,50,000', date: '01/04/2026', rate: '7.25', fd_no: 'fd/r1', tenure_value: '12', tenure_unit: 'Months', maturity_date: '01/04/2027', maturity: '', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No', bank: { bank: 'HDFC Bank' } }));
    const fc = ok(await call('m', 'GET', `/loans/${S.C.loan.id}/fds`));
    ok(await call('m', 'POST', `/loans/${S.C.loan.id}/fds/applicable`, { applicable: 'No', rev: fc.rev }));
    const r = ok(await call('c', 'GET', '/loan-reports/details?period=quarter&month=2026-11'));
    assert.equal(r.period.as_on, '2026-12-31');
    assert.equal(r.rows.length, 4);
    const g = L => r.rows.find(x => x.loan_id === L.loan.id);
    for (const L of [S.A, S.B, S.C, S.D]) {
      const upto = L.rows.filter(x => x.date <= '2026-12-31');
      assert.equal(g(L).closing, upto[upto.length - 1].closing, L.loan.loan_no);
      assert.equal(g(L).emi, L.rows[0].emi);                                  // the equal EMI
    }
    assert.deepEqual([g(S.B).fd_amount, g(S.B).fd_pct, g(S.B).fd_state], [25000000, 12.5, 'ok']);   // ₹2,50,000 of ₹20,00,000
    assert.equal(g(S.C).fd_state, 'na');
    assert.equal(g(S.A).fd_state, 'none');
    assert.deepEqual([g(S.A).company, g(S.A).lender, g(S.A).category, g(S.A).loan_type, g(S.A).rate, g(S.A).escrow, g(S.A).start_date, g(S.A).end_date], ['Synthetic Reports Limited', 'Synthetic Bank Ltd.', 'Bank', 'Secured', 12, 'No', '2026-03-10', '2027-03-09']);
    assert.equal(g(S.A).frequency, 'Monthly – 10th');
    assert.equal(r.totals.sanction, 100000000 + 200000000 + 100000000 + 100000000);
    const typ = ok(await call('c', 'GET', '/loan-reports/details?period=year&month=2026-11&type=Unsecured'));
    assert.deepEqual(typ.rows.map(x => x.loan_id), [S.C.loan.id]);
  });

  await t.test('Fixed Deposit % on Loan typed on the FD: Report 2 shows it in place of the worked-out %; kept, cleared, in the change history', async () => {
    const id = S.B.loan.id;
    const fdOf = async () => ok(await call('m', 'GET', `/loans/${id}/fds`)).fds.find(x => x.fd_no === 'FD/R1');
    const body = { amount: '2,50,000', date: '01/04/2026', rate: '7.25', fd_no: 'fd/r1', tenure_value: '12', tenure_unit: 'Months', maturity_date: '01/04/2027', maturity: '', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No', bank: { bank: 'HDFC Bank' } };
    const pctOf = async () => { const r = ok(await call('c', 'GET', '/loan-reports/details?period=quarter&month=2026-11')).rows.find(x => x.loan_id === id); return [r.fd_pct, r.fd_pct_source, r.fd_pct_worked]; };
    assert.deepEqual(await pctOf(), [12.5, 'worked_out', 12.5]);             // not entered yet: FDs held ÷ disbursed
    let f = await fdOf();
    assert.equal(f.loan_pct, null);
    const bad = await call('m', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, loan_pct: '120', rev: f.rev });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.errors.loan_pct);
    assert.equal((await call('c', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, loan_pct: '10', rev: f.rev })).status, 403);   // a reviewer cannot
    const saved = ok(await call('m', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, loan_pct: '10', rev: f.rev }));
    assert.equal(saved.fd.loan_pct, 10);
    assert.deepEqual([saved.summary.loan_pct, saved.summary.loan_pct_missing], [10, 0]);
    assert.deepEqual(await pctOf(), [10, 'entered', 12.5]);                  // the typed % — the lender's, not ₹2,50,000 ÷ ₹20,00,000
    const h = ok(await call('m', 'GET', `/loans/${id}/history`)).entries[0];
    assert.ok(h.changes.some(c => c.label === 'FD No. FD/R1 · FD % on Loan' && c.from === '' && c.to === '10%' && c.kind === 'financial'), JSON.stringify(h.changes));
    // an older screen that does not send the field keeps it
    f = await fdOf();
    ok(await call('m', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, remarks: 'Lien letter', rev: f.rev }));
    assert.equal((await fdOf()).loan_pct, 10);
    // the loan's overview card names it
    assert.match(ok(await call('m', 'GET', `/loans/${id}/details`)).cards.fd_note, /FD % on Loan 10%/);
    // sent blank: cleared, the report works it out again
    f = await fdOf();
    ok(await call('m', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, loan_pct: '', rev: f.rev }));
    assert.equal((await fdOf()).loan_pct, null);
    assert.deepEqual(await pctOf(), [12.5, 'worked_out', 12.5]);
    f = await fdOf();
    ok(await call('m', 'PUT', `/loans/${id}/fds/${f.id}`, { ...body, loan_pct: '10', rev: f.rev }));
  });

  await t.test('Report 3: the November instalments with TDS by the loan\'s answer; the unanswered loan is listed', async () => {
    const r = ok(await call('c', 'GET', '/loan-reports/emi-tds?period=month&month=2026-11'));
    assert.equal(r.can_edit, false);                                          // a reviewer only looks
    assert.equal(r.rows.length, 4);
    const g = L => r.rows.find(x => x.loan_id === L.loan.id);
    const nov = L => monthRow(L.rows, '2026-11')[0];
    assert.equal(g(S.A).due_date, '2026-11-10');
    assert.deepEqual([g(S.A).section, g(S.A).tds, g(S.A).reimb, g(S.A).net_payable], ['', 0, 0, nov(S.A).emi]);          // bank, though it says Yes / Direct Debit
    const tdsB = Math.round(nov(S.B).interest / 10);
    assert.deepEqual([g(S.B).section, g(S.B).pct, g(S.B).tds, g(S.B).net_interest, g(S.B).net_payable, g(S.B).reimb], ['194A', 10, tdsB, nov(S.B).interest - tdsB, nov(S.B).principal + nov(S.B).interest - tdsB, 0]);
    assert.deepEqual([g(S.C).section, g(S.C).tds, g(S.C).reimb, g(S.C).net_payable], ['193', 0, Math.round(nov(S.C).interest / 10), nov(S.C).emi]);
    assert.deepEqual([g(S.D).section, g(S.D).state, g(S.D).net_payable], ['194A', 'unfilled', null]);
    assert.deepEqual(r.unfilled.map(x => x.loan_id), [S.D.loan.id]);
    S.tdsB = g(S.B);
  });

  await t.test('EMI paid: only users who may change loans; checked; stale edits refused; history and audit; cleared, never removed', async () => {
    const due = '2026-11-10';
    const body = { loan_id: S.B.loan.id, due_date: due, paid_date: '10/11/2026', amount: String(S.tdsB.net_payable / 100), remarks: 'UTR SYN123', rev: 0 };
    assert.equal((await call('c', 'PUT', '/loan-reports/emi-paid', body)).status, 403);
    assert.equal((await call('aud', 'PUT', '/loan-reports/emi-paid', body)).status, 403);                                 // read-only auditor
    assert.equal((await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, due_date: '2026-11-11' })).status, 400);     // not an instalment date
    const fut = await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, paid_date: '15/11/2026' });
    assert.equal(fut.status, 400); assert.ok(fut.body.errors.paid_date);
    const noAmt = await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, amount: '' });
    assert.equal(noAmt.status, 400); assert.ok(noAmt.body.errors.amount);
    assert.equal((await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, loan_id: S.draft.id })).status, 400);       // a draft has no instalments
    const a = ok(await call('m', 'PUT', '/loan-reports/emi-paid', body));
    assert.equal(a.rev, 1);
    assert.deepEqual([a.paid.date, a.paid.amount, a.paid.remarks], ['2026-11-10', S.tdsB.net_payable, 'UTR SYN123']);
    assert.equal((await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, amount: '1' })).status, 409);                // opened before the first save
    assert.equal(ok(await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, rev: 1 })).message, 'Nothing changed');
    const b = ok(await call('m', 'PUT', '/loan-reports/emi-paid', { ...body, amount: '1,00,000', rev: 1 }));
    assert.equal(b.rev, 2);
    const r = ok(await call('c', 'GET', '/loan-reports/emi-tds?period=month&month=2026-11'));
    const line = r.rows.find(x => x.loan_id === S.B.loan.id);
    assert.deepEqual([line.paid.date, line.paid.amount, line.paid_rev, r.counts.paid, r.totals.paid], ['2026-11-10', 10000000, 2, 1, 10000000]);
    const h = ok(await call('c', 'GET', `/loans/${S.B.loan.id}/history`)).entries;
    assert.equal(h[0].action, 'emi_paid');
    assert.deepEqual(h[0].changes.map(x => [x.label, x.to]), [['EMI due 10/11/2026 · EMI Paid Amount', '₹1,00,000']]);
    assert.equal(h[1].action, 'emi_paid');
    assert.equal(h[1].changes.length, 3);
    const audit = ok(await call('1', 'GET', '/audit'));
    assert.ok((audit.entries || audit).some(e => e.action === 'loan_emi_paid' && /EMI due 10\/11\/2026/.test(e.summary)));
    // cleared: the line shows no payment; the log keeps both earlier values
    const c = ok(await call('m', 'PUT', '/loan-reports/emi-paid', { loan_id: S.B.loan.id, due_date: due, paid_date: '', amount: '', rev: 2 }));
    assert.equal(c.paid, null);
    assert.equal((await call('m', 'PUT', '/loan-reports/emi-paid', { loan_id: S.B.loan.id, due_date: due, paid_date: '', amount: '', rev: 3 })).status, 400);
    const kept = JSON.parse(fs.readFileSync(path.join(H.dataDir, 'live_loan_emi_paid.json'), 'utf8')).loans[S.B.loan.id][due];
    assert.equal(kept.log.length, 3);
    // the loan itself is untouched by a payment
    assert.equal(ok(await call('m', 'GET', `/loans/${S.B.loan.id}`)).loan.rev, S.B.loan.rev);
  });

  await t.test('a closed loan stops at its closing date in every report; a cancelled loan accepts no payment', async () => {
    const cur = ok(await call('m', 'GET', `/loans/${S.A.loan.id}`)).loan;
    ok(await call('m', 'POST', `/loans/${S.A.loan.id}/status`, { status: 'Closed', reason: 'Repaid early from sale proceeds', date: '12/11/2026', rev: cur.rev }));
    const r1 = ok(await call('c', 'GET', '/loan-reports/emi-monthly'));
    const line = r1.blocks.flatMap(b => b.rows || []).find(x => x.loan_id === S.A.loan.id);
    const i = m => r1.months.indexOf(m);
    assert.equal(line.cells[i('2026-11')][2], monthRow(S.A.rows, '2026-11')[0].emi);      // due 10/11, before the closing
    assert.deepEqual(line.cells[i('2026-12')], [null, null, null, 0]);
    const r2 = ok(await call('c', 'GET', '/loan-reports/details?period=month&month=2026-12'));
    assert.ok(!r2.rows.some(x => x.loan_id === S.A.loan.id));
    const r3 = ok(await call('c', 'GET', '/loan-reports/emi-tds?period=month&month=2026-12'));
    assert.ok(!r3.rows.some(x => x.loan_id === S.A.loan.id));
    const cd = ok(await call('m', 'GET', `/loans/${S.D.loan.id}`)).loan;
    ok(await call('m', 'POST', `/loans/${S.D.loan.id}/status`, { status: 'Cancelled', reason: 'Registered twice by mistake', rev: cd.rev }));
    assert.equal((await call('m', 'PUT', '/loan-reports/emi-paid', { loan_id: S.D.loan.id, due_date: '2026-11-10', paid_date: '10/11/2026', amount: '100', rev: 0 })).status, 400);
    assert.ok(!ok(await call('c', 'GET', '/loan-reports/emi-monthly')).blocks.flatMap(b => b.rows || []).some(x => x.loan_id === S.D.loan.id));
  });

  await t.test('scope and spaces: a user of one company sees only its loans; the demo never shows live loans', async () => {
    ok(await call('1', 'PUT', '/settings/access', { user_id: 's', entities: [S.F.id] }));
    const r = ok(await call('s', 'GET', '/loan-reports/emi-tds?period=month&month=2026-11'));
    assert.deepEqual([...new Set(r.rows.map(x => x.loan_id))], [S.C.loan.id]);
    assert.equal((await call('s', 'PUT', '/loan-reports/emi-paid', { loan_id: S.B.loan.id, due_date: '2026-11-10', paid_date: '10/11/2026', amount: '100', rev: 0 })).status, 404);
    const demo = ok(await call('m', 'GET', '/loan-reports/details?period=year&month=2026-11', undefined, { space: 'demo' }));
    const live = new Set([S.A, S.B, S.C, S.D].map(L => L.loan.id));
    assert.ok(!demo.rows.some(x => live.has(x.loan_id)));
  });

  assert.equal(md5(USERS_JSON), USERS_MD5, 'server/users.json must not be touched by the tests');
});
