/**
 * TDS → TDS Reports (client TdsReports.js): the five reports of the user's "TDS Reports for Claude.xlsx" (10 Dec 2026), worked out from
 * the TDS working (lib/tdsWorking.js — the transactions read from Zoho Books) and the challans recorded against its transactions
 * (lib/tdsChallans.js). Nothing here reads Zoho.
 *
 *   1. TDS Liability & Payment Report                 ─┐ month × section figures of a financial year (summarize): the page adds
 *   2. TDS Section wise Liability & Payment Report    ─┘ them up into quarters, half years and the year, and compares periods
 *   3. TDS Tracker                                       one line per month (summarize → tracker)
 *   4. TDS Comparison Report                             the same figures; its drill-down lists transactions (reportRow)
 *   5. Challans Report                                   the challan list (GET /tdsw/challans)
 *
 * Liability of a month = the TDS of the transactions Zoho booked in that month (the working's date = the TDS ledger date).
 * Paid of a month      = the TDS of THOSE transactions paid by an active challan, whenever it was deposited (as recorded on the challan).
 * Within the due date  = deposited on or before the 7th of the next month (30 April for March); after it = later.
 */

'use strict';

const U = require('./util');
const TC = require('./tdsChallans');

// The order of the sections in the user's format; any other section found is listed after these
const SECTION_ORDER = ['194I', '194C', '194J', '194H', '192B', '194Q', '193', '194A'];
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Sections in the reports' order: the user's eight first, then the others found (alphabetically), "—" (no section) last */
function orderSections(found) {
  const set = new Set(found);
  const rest = [...set].filter(s => !SECTION_ORDER.includes(s) && s !== '—').sort();
  return [...SECTION_ORDER, ...rest, ...(set.has('—') ? ['—'] : [])];
}

/** "2026-04,2026-05" → sorted unique months (1 to 24), else 400 */
function cleanMonths(input) {
  const list = [...new Set(String(input || '').split(',').map(s => s.trim()).filter(Boolean))].sort();
  if (!list.length) throw U.httpError(400, 'Choose the months');
  if (list.length > 24) throw U.httpError(400, 'At most 24 months at once');
  if (!list.every(m => MONTH_RE.test(m))) throw U.httpError(400, 'Months are written YYYY-MM');
  return list;
}

/**
 * Month-wise figures of the working's rows (rows carry `challan` and `paid_tds` when an active challan paid them).
 *   cells:   { YYYY-MM: { <section>: { liability, paid, on_time, late, count, paid_count } } }
 *   tracker: [{ month, due, liability, on_time, late, paid, balance, count, challans: [{ id, challan_no, bsr_code, deposit_date, tds, count, on_time }], fetched, pending, statuses }]
 * opts: { today 'YYYY-MM-DD', coverage [{ month, fetched_at }], pending { YYYY-MM: { bill, vendor_credit, journal } } }
 */
function summarize(rows, months, { today = U.todayIST(), coverage = [], pending = {} } = {}) {
  const want = new Set(months);
  const cells = {}, paidBy = {};
  const found = new Set();
  for (const r of rows || []) {
    const ym = String(r.date || '').slice(0, 7);
    if (!want.has(ym)) continue;
    const sec = r.section || '—';
    found.add(sec);
    const m = cells[ym] || (cells[ym] = {});
    const c = m[sec] || (m[sec] = { liability: 0, paid: 0, on_time: 0, late: 0, count: 0, paid_count: 0 });
    c.liability += Number(r.tds) || 0; c.count++;
    if (!r.challan) continue;
    const paid = Number(r.paid_tds ?? r.tds) || 0;
    const onTime = String(r.challan.deposit_date) <= TC.dueDate(r.date);
    c.paid += paid; c.paid_count++;
    if (onTime) c.on_time += paid; else c.late += paid;
    const pm = paidBy[ym] || (paidBy[ym] = new Map());
    const x = pm.get(r.challan.id) || { id: r.challan.id, challan_no: r.challan.challan_no, bsr_code: r.challan.bsr_code, deposit_date: r.challan.deposit_date, tds: 0, count: 0, on_time: onTime };
    x.tds += paid; x.count++;
    pm.set(r.challan.id, x);
  }
  for (const m of Object.values(cells)) for (const c of Object.values(m)) for (const k of ['liability', 'paid', 'on_time', 'late']) c[k] = r2(c[k]);
  const fetched = new Map(coverage.map(c => [c.month, !!c.fetched_at]));
  const nowYm = String(today).slice(0, 7);
  const tracker = months.map(ym => {
    const list = Object.values(cells[ym] || {});
    const sum = k => r2(list.reduce((s, c) => s + c[k], 0));
    const t = { month: ym, due: TC.dueDate(`${ym}-01`), liability: sum('liability'), on_time: sum('on_time'), late: sum('late'), paid: sum('paid'), count: list.reduce((s, c) => s + c.count, 0),
      challans: [...(paidBy[ym] || new Map()).values()].map(x => ({ ...x, tds: r2(x.tds) })).sort((a, b) => String(a.deposit_date).localeCompare(String(b.deposit_date)) || String(a.challan_no).localeCompare(String(b.challan_no))),
      fetched: fetched.has(ym) ? fetched.get(ym) : list.length > 0, pending: Object.values(pending[ym] || {}).reduce((s, n) => s + (Number(n) || 0), 0) };
    t.balance = r2(t.liability - t.paid);
    t.statuses = statusesOf(t, today, nowYm);
    return t;
  });
  return { cells, tracker, sections: orderSections(found), found: [...found] };
}

/**
 * The status of a month in the TDS Tracker — the user's rule: paid on or before the due date (the 7th of the next month) = Complied,
 * after it = Non-Complied; a month paid partly in time and partly late gets both, each with its amount. TDS not paid yet is Non-Complied
 * once the due date has passed, otherwise still due.
 */
function statusesOf(t, today, nowYm) {
  if (!t.fetched) return [t.month > nowYm ? { code: 'future', label: 'Month not over yet' } : { code: 'not_fetched', label: 'Not fetched from Zoho Books' }];
  const out = [];
  if (t.on_time > 0.005) out.push({ code: 'complied', label: 'Complied', amount: t.on_time });
  if (t.late > 0.005) out.push({ code: 'non_complied', label: 'Non-Complied', amount: t.late, note: 'paid after the due date' });
  if (t.balance > 0.005) out.push(today > t.due ? { code: 'overdue', label: 'Non-Complied', amount: t.balance, note: 'not paid yet' } : { code: 'due', label: 'Not paid yet', amount: t.balance, note: `due by ${t.due}` });
  if (t.balance < -0.005) out.push({ code: 'excess', label: 'Paid more than the TDS now in Zoho', amount: r2(-t.balance) });
  if (!out.length) out.push({ code: 'nil', label: t.count ? 'No TDS to pay' : 'No TDS this month' });
  return out;
}

/** A working row as the Comparison report's drill-down lists it */
const reportRow = r => ({
  key: r.key, month: String(r.date).slice(0, 7), date: r.date, bill_date: r.bill_date || r.date, section: r.section || '—', type: r.type, kind: r.kind, number: r.number,
  vendor_name: r.vendor_name || r.party_label || '', vendor_category: r.vendor_category || '', basic: r.basic ?? null, rate: r.rate ?? null, tds: r.tds,
  bill_total: r.bill_total ?? null, doc_id: r.doc_id,
});

module.exports = { SECTION_ORDER, orderSections, cleanMonths, summarize, statusesOf, reportRow };
