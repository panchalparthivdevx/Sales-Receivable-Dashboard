/**
 * Months and financial years (April–March), in India time. A month is "YYYY-MM"; a financial year is "2026-27".
 */

'use strict';

const pad = n => String(n).padStart(2, '0');

/** Today in India (YYYY-MM-DD), whatever the server's own time zone */
function todayIST(now = new Date()) {
  return new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
}

const monthOf = d => String(d || '').slice(0, 7);
const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

/** "2026-11" → "2026-11-01" / "2026-11-30" */
const monthStart = m => `${m}-01`;
function monthEnd(m) {
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${m}-${pad(last)}`;
}
function addMonths(m, n) {
  const [y, mo] = m.split('-').map(Number);
  const t = y * 12 + (mo - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
const monthDiff = (a, b) => { const [ya, ma] = a.split('-').map(Number); const [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); };

/** Financial year of a month or date: "2026-11" → "2026-27", "2027-02" → "2026-27" */
function fyOf(dOrM) {
  const [y, m] = String(dOrM).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${pad((start + 1) % 100)}`;
}
const isFy = fy => /^\d{4}-\d{2}$/.test(String(fy || '')) && (Number(fy.slice(0, 4)) + 1) % 100 === Number(fy.slice(5));
/** The twelve months of a financial year, April first */
function fyMonths(fy) {
  const y = Number(fy.slice(0, 4));
  return Array.from({ length: 12 }, (_, i) => addMonths(`${y}-04`, i));
}
const fyStart = fy => `${fy.slice(0, 4)}-04-01`;
const fyEnd = fy => `${Number(fy.slice(0, 4)) + 1}-03-31`;

// ── The combined months (22 Dec 2026) ─────────────────────────────────────────
// The user: "April 26 to Oct 26 (Combined Months)" before Nov-26 in the Cashflow Summary and every register tab. A block of months is
// keyed "2026-04..2026-10" — wherever a month key goes (cells, budgets, totals, typed amounts), the block's key goes too.

const PERIOD_RE = /^(\d{4}-(?:0[1-9]|1[0-2]))\.\.(\d{4}-(?:0[1-9]|1[0-2]))$/;
/** "2026-04..2026-10" → { key, from, to, months } — months of one financial year, first ≤ last; else null */
function periodOf(key) {
  const p = PERIOD_RE.exec(String(key || ''));
  if (!p || p[1] > p[2] || fyOf(p[1]) !== fyOf(p[2])) return null;
  const months = [];
  for (let m = p[1]; m <= p[2]; m = addMonths(m, 1)) months.push(m);
  return { key: `${p[1]}..${p[2]}`, from: p[1], to: p[2], months };
}
const isPeriod = k => !!periodOf(k);
/** The months of the opening month's financial year before it, as one block: Nov-26 → Apr-26 to Oct-26; April → none (null) */
function priorOf(from) {
  if (!isMonth(from)) return null;
  const first = `${fyOf(from).slice(0, 4)}-04`;
  return first < from ? periodOf(`${first}..${addMonths(from, -1)}`) : null;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11" → "Nov-26" (the user's sheet headings); a block "2026-04..2026-10" → "Apr-26 to Oct-26" */
function label(m) {
  const p = periodOf(m);
  if (p) return `${label(p.from)} to ${label(p.to)}`;
  return `${MONTH_NAMES[Number(m.slice(5)) - 1]}-${m.slice(2, 4)}`;
}
function longLabel(m) {
  const p = periodOf(m);
  if (p) return `${longLabel(p.from)} to ${longLabel(p.to)}`;
  return `${LONG_NAMES[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
}

/** Days from date a to date b (b − a) */
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

module.exports = { todayIST, monthOf, isMonth, isDate, monthStart, monthEnd, addMonths, monthDiff, fyOf, isFy, fyMonths, fyStart, fyEnd, label, longLabel, daysBetween, MONTH_NAMES,
  periodOf, isPeriod, priorOf };
