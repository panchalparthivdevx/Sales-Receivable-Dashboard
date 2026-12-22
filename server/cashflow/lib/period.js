/**
 * Management Cash Flow — the combined months (22 Dec 2026). The user: "April 26 to Oct 26 (Combined Months)" before Nov-26, with the
 * same columns as Nov-26, in the Cashflow Summary, Client Receivables, Rent Expense, Recurring Expense, Electricity Charges and
 * Recurring AMC Expense tabs.
 *
 * The block is the months of the opening month's financial year before it (months.priorOf: opening Nov-26 → "2026-04..2026-10"). Each
 * tab works its months out as before, then the block's months are added into one cell under the block's key — amounts and counts added
 * up, the invoices / bills and payment dates joined — and the single months leave the view. Monthly Billing of the block = the months'
 * own Monthly Billing added up (each worked out from the terms as before, or the month's own amount).
 */

'use strict';

const r2 = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return v === 0 ? 0 : v; };   // never −0

/** Cells of several months → one: numbers added up, lists joined (payment dates once each, in order); null when there are none */
function foldCells(list) {
  const cs = list.filter(Boolean);
  if (!cs.length) return null;
  const out = {};
  for (const c of cs) {
    for (const [k, v] of Object.entries(c)) {
      if (typeof v === 'number') out[k] = r2((out[k] || 0) + v);
      else if (Array.isArray(v)) out[k] = (out[k] || []).concat(v);
    }
  }
  if (out.dates) out.dates = [...new Set(out.dates)].sort();
  return out;
}

/** Monthly Billing of the block's months → { amount: their total, src: 'period', months: [{ month, amount, src }] }; null when none */
function foldBudgets(list, months) {
  const parts = list.map((b, i) => (b ? { month: months[i], amount: r2(b.amount), src: b.src || '' } : null)).filter(Boolean);
  return parts.length ? { amount: r2(parts.reduce((s, p) => s + p.amount, 0)), src: 'period', months: parts } : null;
}

/** obj[month] for every month of the block → obj[block key]; the single months are removed. Returns obj. */
function foldInto(obj, period, fold = foldCells) {
  if (!obj || !period) return obj;
  const v = fold(period.months.map(m => obj[m]), period.months);
  for (const m of period.months) delete obj[m];
  if (v) obj[period.key] = v;
  return obj;
}
const foldBudgetInto = (obj, period) => foldInto(obj, period, foldBudgets);

/** The months a view works out: the block's months first, then the months shown */
const spanOf = (months, period) => (period ? [...period.months, ...months] : months);
/** The columns of a view: the block first (its key), then the months shown */
const keysOf = (months, period) => (period ? [period.key, ...months] : months);
/** What a view tells the screens about the block */
const viewOf = period => (period ? { key: period.key, from: period.from, to: period.to, months: period.months } : null);

module.exports = { foldCells, foldBudgets, foldInto, foldBudgetInto, spanOf, keysOf, viewOf };
