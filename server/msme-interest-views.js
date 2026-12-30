/**
 * MSME Interest Report — "Interest Report Type" (reporting layer only).
 *
 *   all_delayed          All Delayed Bills (Paid + Outstanding) — the default, for audit
 *   outstanding_overdue  Outstanding Overdue Bills Only
 *
 * Nothing here reads Zoho or changes how interest is worked out. The interest on every amount
 * comes from the report's existing quarter formula, passed in as `portion(bill, amount, upTo)`
 * (computeQuarterBills in index.js):
 *   Amount × Rate × MIN(Days, 365) / 365,  Days = (up-to date − bill date) − credit days,
 *   compound rate once Days > 365.
 * The settlement history of each bill (payment / debit note / journal, with its date) comes from
 * the Form-1 settlement rebuild that the sync already keeps (msmeF1VendorSettle in index.js).
 *
 * Quarter rules (report date = quarter end, or today for the current quarter, whichever is earlier):
 *   • A balance still unpaid on the report date and past the credit period is "outstanding
 *     overdue": interest on it runs up to the report date. It is carried into every later quarter
 *     while it stays unpaid, as the report has always done.
 *   • An amount paid after the credit period counts once, in the quarter it was paid: interest on
 *     it runs up to its payment date. Later quarters do not count it again.
 *   • Paid within the credit period, or not yet past it: no interest, left out of both types.
 */
'use strict';

const VIEWS = {
  all_delayed:         'All Delayed Bills (Paid + Outstanding)',
  outstanding_overdue: 'Outstanding Overdue Bills Only',
};
const DEFAULT_VIEW = 'all_delayed';
const VIEW_VERSION = 1;
const EPS = 0.005;
// Unapplied advances / open credits the Form-1 rebuild knocks off FIFO. Zoho has not applied
// them to the bill, so they do not reduce its balance here: the report keeps using Zoho's bill balance.
const POOL_KINDS = new Set(['unapplied_payment', 'unapplied_credit', 'unapplied_journal']);
// Debit notes and AP journal adjustments reduce the bill; they are not payments (Form-1 rule,
// user decision 2026-10-27). No interest runs on them and they never set a payment date.
const REDUCTION_KINDS = new Set(['credit', 'journal']);

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

function istToday(now = Date.now()) {
  return new Date(now + 5.5 * 3600000).toISOString().slice(0, 10);
}

// Interest on outstanding bills runs up to the quarter end, or today if that is earlier
function reportDate(quarterEnd, today) {
  return today < quarterEnd ? today : quarterEnd;
}

// 'Q1 FY 2026-27' for a date (Indian FY: Q1 Apr–Jun … Q4 Jan–Mar)
function quarterLabel(dateStr) {
  const y = parseInt(String(dateStr).slice(0, 4), 10), m = parseInt(String(dateStr).slice(5, 7), 10);
  if (!y || !m) return '';
  const fyStart = m >= 4 ? y : y - 1;
  const q = m >= 4 && m <= 6 ? 1 : m >= 7 && m <= 9 ? 2 : m >= 10 ? 3 : 4;
  return `Q${q} FY ${fyStart}-${String(fyStart + 1).slice(2)}`;
}

// Bill status as on the report date (Zoho's own wording)
function asAtStatus(total, out, dueDate, rd) {
  if (out <= 0) return 'paid';
  if (out < total - EPS) return 'partially_paid';
  return dueDate && dueDate < rd ? 'overdue' : 'open';
}

const portionFields = r => ({
  ageing_days: r.ageing_days, interest_days: r.interest_days, max_days: r.max_days, rate: r.applicable_rate,
});

/**
 * One bill in one quarter. `c` = { bill, settlements } where settlements is the bill's history
 * [{ date, amount, kind, ref }] or null when no history is available (current Zoho balance used).
 * Returns { all, out } rows (either may be null).
 */
function buildBill(c, { qStart, rd, portion }) {
  const b = c.bill;
  const total = Number(b.total) || 0;
  // Classification only (MSME vendor in this report, type, activity, credit days, exceptions)
  const cls = portion(b, total > 0 ? total : 1, rd);
  if (!cls) return { all: null, out: null };

  const history = Array.isArray(c.settlements);
  let out, pays = [], overSettled = false;
  if (history) {
    const on = s => (s.date && s.date > b.date ? s.date : b.date);
    const ss = c.settlements
      .filter(s => !POOL_KINDS.has(s.kind) && (Number(s.amount) || 0) > EPS)
      .map(s => ({ ...s, amount: Number(s.amount), on: on(s) }))
      .filter(s => s.on <= rd);
    out = total - ss.reduce((t, s) => t + s.amount, 0);
    overSettled = out < -0.5;
    pays = ss.filter(s => !REDUCTION_KINDS.has(s.kind))
      .sort((x, y) => x.on.localeCompare(y.on) || String(x.ref || '').localeCompare(String(y.ref || '')));
  } else {
    out = Number(b.balance) || 0;
  }
  out = out > EPS ? r2(out) : 0;

  // Balance due on the report date
  const outRow = out > 0 ? portion(b, out, rd) : null;
  const outOverdue = !!outRow && outRow.interest_days > 0;
  const intOut = outOverdue ? outRow.interest_amount : 0;

  // Amounts paid: each one's interest up to its own payment date
  const paid = pays.map(p => {
    const r = portion(b, p.amount, p.on);
    const inQuarter = p.on >= qStart;
    return {
      part: 'paid', kind: p.kind, ref: p.ref || '', date: p.on, amount: r2(p.amount),
      ...portionFields(r), interest: r.interest_amount,
      late: r.interest_days > 0, in_quarter: inQuarter, reported_in: inQuarter ? null : quarterLabel(p.on),
    };
  });
  const lateInQ = paid.filter(p => p.late && p.in_quarter);
  const intPaid = lateInQ.reduce((t, p) => t + p.interest, 0);
  if (!outOverdue && !lateInQ.length) return { all: null, out: null };

  const lastPaid = lateInQ[lateInQ.length - 1] || null;
  const prim = outOverdue ? outRow : { ageing_days: lastPaid.ageing_days, interest_days: lastPaid.interest_days, max_days: lastPaid.max_days, applicable_rate: lastPaid.rate };
  const balancePart = out > 0
    ? [{ part: 'balance', kind: 'balance', ref: 'Balance due', date: rd, amount: out, ...portionFields(outRow), interest: intOut, late: outOverdue, in_quarter: true, reported_in: null }]
    : [];
  const breakup = [...paid, ...balancePart];

  const base = {
    bill_id: b.bill_id, bill_number: cls.bill_number, date: cls.date, posting_date: cls.posting_date,
    vendor_id: cls.vendor_id, vendor_name: cls.vendor_name,
    enterprise_type: cls.enterprise_type, major_activity: cls.major_activity, major_activity_source: cls.major_activity_source,
    status: history ? asAtStatus(total, out, b.due_date, rd) : cls.status,
    bill_amount: total, balance_due: out, amount_paid: r2(total - out),
    ageing_days: prim.ageing_days, interest_days: prim.interest_days, max_days: prim.max_days, applicable_rate: prim.applicable_rate,
    msme_applicable: cls.msme_applicable, credit_days_used: cls.credit_days_used, exceptions: cls.exceptions,
    delay_status: outOverdue ? 'outstanding_overdue' : 'paid_late',
    partially_paid: out > 0 && out < total - EPS,
    payment_date: lastPaid?.date || '',
    interest_upto: outOverdue ? rd : lastPaid.date,
    report_date: rd,
    history,
    ...(overSettled ? { data_note: 'settled_more_than_bill' } : {}),
  };
  const intAll = intOut + intPaid;
  const all = {
    ...base,
    interest_on_balance: intOut, interest_on_paid: intPaid,
    interest_amount: intAll, itr_disallowed: intAll > 0 ? out : 0,
    breakup: breakup.map(p => ({ ...p, counted: p.part === 'balance' ? outOverdue : p.late && p.in_quarter })),
  };
  const outV = outOverdue ? {
    ...base,
    interest_on_balance: intOut, interest_on_paid: 0,
    interest_amount: intOut, itr_disallowed: intOut > 0 ? out : 0,
    breakup: breakup.map(p => ({ ...p, counted: p.part === 'balance' })),
  } : null;
  return { all, out: outV };
}

const byVendorThenDate = (a, b) =>
  String(a.vendor_name).localeCompare(String(b.vendor_name)) ||
  String(a.date).localeCompare(String(b.date)) ||
  String(a.bill_number).localeCompare(String(b.bill_number), undefined, { numeric: true });

/**
 * Both report types for one quarter.
 * @param candidates [{ bill, settlements|null }]
 * @param opts { qStart, rd, portion, summarize }
 */
function buildViews(candidates, { qStart, rd, portion, summarize }) {
  const all = [], out = [];
  const seen = new Set();
  for (const c of candidates) {
    if (!c?.bill?.bill_id || seen.has(c.bill.bill_id)) continue;
    seen.add(c.bill.bill_id);
    const r = buildBill(c, { qStart, rd, portion });
    if (r.all) all.push(r.all);
    if (r.out) out.push(r.out);
  }
  all.sort(byVendorThenDate);
  out.sort(byVendorThenDate);
  return {
    all_delayed:         { label: VIEWS.all_delayed,         bills: all, summary: summarize(all) },
    outstanding_overdue: { label: VIEWS.outstanding_overdue, bills: out, summary: summarize(out) },
    stats: {
      bills_considered: seen.size,
      paid_late: all.filter(b => b.delay_status === 'paid_late').length,
      outstanding_overdue: out.length,
      partially_paid: all.filter(b => b.partially_paid).length,
    },
  };
}

module.exports = {
  VIEWS, DEFAULT_VIEW, VIEW_VERSION, POOL_KINDS, REDUCTION_KINDS,
  istToday, reportDate, quarterLabel, asAtStatus, buildBill, buildViews,
};
