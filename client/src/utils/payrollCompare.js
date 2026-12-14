// Year-on-year payroll calculations for the Payroll Dashboard:
//   Report 11 — Employee Comparison (previous FY vs latest FY: month, department, company,
//               joiners & leavers)
//   Report 12 — Salary Increment (monthly CTC at the end of the previous FY vs the latest
//               month of the latest FY)
// Pure functions over the rows /api/payroll/data returns (one row per employee per month).

const FY_MONTHS = ['04', '05', '06', '07', '08', '09', '10', '11', '12', '01', '02', '03'];
const MONTH_NAMES = { '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr', '05': 'May', '06': 'Jun',
  '07': 'Jul', '08': 'Aug', '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec' };
const QUARTER_OF = { '04': 'Q1', '05': 'Q1', '06': 'Q1', '07': 'Q2', '08': 'Q2', '09': 'Q2',
  '10': 'Q3', '11': 'Q3', '12': 'Q3', '01': 'Q4', '02': 'Q4', '03': 'Q4' };

// Less than this (₹) between two monthly CTCs is rounding, not a revision
const CTC_TOLERANCE = 10;

export function fyOfMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return m >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
}

// '2025-26' + '11' → '2025-11'; '2025-26' + '02' → '2026-02'
export function fyMonthKey(fy, mm) {
  const y = parseInt(fy.slice(0, 4), 10);
  return `${mm >= '04' ? y : y + 1}-${mm}`;
}

export const monthName = mm => MONTH_NAMES[mm] || mm;

// ── Who is who across the two years ─────────────────────────────────────────
// A person is an employee number + name. The sheets sometimes give one person a new
// number (intern made permanent, a move to another group company) and sometimes put a
// colleague's number on a row for a month (SS1040 / SS1049 in Sep 2025, NS-003 / NS-008
// swapped Oct–Nov 2025). So:
//   • the same number with one name inside the other ("Khushi Kalal" / "Kalal Khushi
//     Prakashbhai") is one person;
//   • the same name under different numbers is one person when the numbers never appear
//     for that name in the same month.
// Returns row → person key.
const nameKey = s => [...new Set(String(s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean))].sort().join(' ');

export function personKeyFn(rows) {
  const nodeOf = r => `${r.emp_number}|${nameKey(r.emp_name)}`;
  const parent = {};
  const months = {};   // root → every month the (merged) person appears
  const find = x => { while (parent[x] !== undefined && parent[x] !== x) x = parent[x]; return x; };
  // mustNotOverlap: only merge when the two never appear in the same month (two different
  // people can share a name; one person is not on the same payroll twice in a month)
  const union = (a, b, mustNotOverlap) => {
    const ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (mustNotOverlap) for (const m of months[ra]) if (months[rb].has(m)) return;
    parent[ra] = rb;
    months[ra].forEach(m => months[rb].add(m));
    delete months[ra];
  };

  const nodes = {};
  rows.forEach(r => {
    const k = nodeOf(r);
    if (!nodes[k]) { nodes[k] = { k, num: r.emp_number, name: nameKey(r.emp_name), first: r.month }; months[k] = new Set(); }
    if (r.month < nodes[k].first) nodes[k].first = r.month;
    months[k].add(r.month);
  });
  const groupBy = (list, f) => list.reduce((m, n) => { const g = f(n); if (g) (m[g] || (m[g] = [])).push(n); return m; }, {});
  const pairs = (list, fn) => { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) fn(list[i], list[j]); };
  const inside = (a, b) => { const A = a.split(' '), B = new Set(b.split(' ')); return A.length >= 2 && A.every(t => B.has(t)); };

  const all = Object.values(nodes).sort((a, b) => a.first.localeCompare(b.first) || a.k.localeCompare(b.k));
  Object.values(groupBy(all, n => n.num)).forEach(list =>
    pairs(list, (a, b) => { if (inside(a.name, b.name) || inside(b.name, a.name)) union(a.k, b.k, false); }));
  Object.values(groupBy(all, n => n.name)).forEach(list =>
    pairs(list, (a, b) => union(a.k, b.k, true)));
  return r => find(nodeOf(r));
}

// ── Department names across the two years ───────────────────────────────────
// FY 2026-27 renamed several departments. Only spelling variants and clear one-to-one
// renames are put together (checked against people present in both years); real
// restructures (e.g. "Operations" → Facility Management / Community Experience) stay apart.
const DEPT_GROUPS = [
  ['Finance & Accounts',           ['account & finance', 'accounts & finance', 'accounts', 'finance & accounts']],
  ['Facility Management',          ['facility', 'facility management']],
  ['Culture & People Operations',  ['hr', 'human resource', 'human resources', 'culture & people operations']],
  ['Sales & Business Development', ['sales & business development', 'inside sales', 'business development']],
  ['Sales & Marketing',            ['sales & marketing']],
  ['Purchase & Procurement',       ['purchase', 'procurement', 'sourcing', 'purchase & procurement']],
  ['Billing & Commercials',        ['billing', 'billing & commericals', 'billing & commercials']],
  ['Legal & Corporate Governance', ['legal', 'corporate governance', 'legal & corporate governance']],
  ['Back Office Operations',       ['back office', 'back office ope. & admin', 'back office operations']],
  ['Designs',                      ['design', 'designs', 'interior designer']],
  ['Design & Graphics',            ['graphics', 'graphic designing', 'design & graphics']],
  ["Founder's Office",             ["founder's office"]],
];
const normDept = s => String(s || '').toLowerCase().replace(/\s+and\s+/g, ' & ').replace(/\s+/g, ' ').trim();
const DEPT_ALIAS = {};
DEPT_GROUPS.forEach(([label, names]) => names.forEach(n => { DEPT_ALIAS[n] = label; }));
export const NO_DEPT = 'Department not given';

export function deptGroup(raw) {
  const n = normDept(raw);
  if (!n) return NO_DEPT;
  return DEPT_ALIAS[n] || String(raw).trim().replace(/\s+/g, ' ');
}

// Department for every row: the row's own, else the same person's latest department in
// the same FY, else in any FY (the FY 2025-26 sheet leaves it blank for all of Saasjoy).
// Returns { deptOf(row) → group label, mergedNames: group → [sheet names] }.
export function deptResolver(rows, keyOf) {
  const sameFy = {}, anyFy = {};
  [...rows].sort((a, b) => a.month.localeCompare(b.month)).forEach(r => {
    if (!r.department) return;
    const k = keyOf(r);
    sameFy[`${k}|${fyOfMonth(r.month)}`] = r.department;
    anyFy[k] = r.department;
  });
  const raw = r => r.department
    || sameFy[`${keyOf(r)}|${fyOfMonth(r.month)}`]
    || anyFy[keyOf(r)] || '';
  const merged = {};
  rows.forEach(r => {
    const d = raw(r);
    if (!d) return;
    const g = deptGroup(d);
    (merged[g] || (merged[g] = new Set())).add(String(d).trim().replace(/\s+/g, ' '));
  });
  const mergedNames = {};
  Object.entries(merged).forEach(([g, set]) => { mergedNames[g] = [...set].sort(); });
  return { deptOf: r => deptGroup(raw(r)), mergedNames };
}

// ── Report 11: employee comparison ──────────────────────────────────────────
// basis: 'avg' = every month present in both years (within the quarter filter), or a
// month code ('04'…'03') = that month in each year.
export function buildYearComparison(rows, { prevFy, curFy, quarter = 'All', companies, basis = 'avg', keyOf, deptOf }) {
  const inCo = r => !companies || companies.includes(r.company);
  const scoped = rows.filter(inCo);
  const byMonth = {};
  scoped.forEach(r => { (byMonth[r.month] || (byMonth[r.month] = [])).push(r); });
  const have = new Set(rows.map(r => r.month));   // a month counts as present whatever the company filter

  const monthCodes = FY_MONTHS.filter(mm => quarter === 'All' || QUARTER_OF[mm] === quarter);
  const months = monthCodes.map(mm => {
    const p = fyMonthKey(prevFy, mm), c = fyMonthKey(curFy, mm);
    const pr = byMonth[p] || [], cr = byMonth[c] || [];
    return {
      mm, prevMonth: p, curMonth: c, hasPrev: have.has(p), hasCur: have.has(c),
      prev: { count: pr.length, gross: pr.reduce((s, r) => s + r.gross, 0) },
      cur:  { count: cr.length, gross: cr.reduce((s, r) => s + r.gross, 0) },
    };
  });
  const likeMonths = months.filter(m => m.hasPrev && m.hasCur);
  const sumOf = (list, side) => ({
    empMonths: list.reduce((s, m) => s + m[side].count, 0),
    gross: list.reduce((s, m) => s + m[side].gross, 0),
    months: list.length,
  });
  const like = { prev: sumOf(likeMonths, 'prev'), cur: sumOf(likeMonths, 'cur') };

  // Department / company breakdown on the chosen basis
  const basisMonths = basis === 'avg' ? likeMonths : months.filter(m => m.mm === basis && m.hasPrev && m.hasCur);
  const n = basisMonths.length;
  const group = (labelOf) => {
    const g = {};
    const add = (side, list) => list.forEach(r => {
      const k = labelOf(r);
      const e = g[k] || (g[k] = { label: k, prev: { empMonths: 0, gross: 0 }, cur: { empMonths: 0, gross: 0 } });
      e[side].empMonths += 1;
      e[side].gross += r.gross;
    });
    basisMonths.forEach(m => { add('prev', byMonth[m.prevMonth] || []); add('cur', byMonth[m.curMonth] || []); });
    return Object.values(g).map(e => ({
      ...e,
      prev: { ...e.prev, count: n ? e.prev.empMonths / n : 0 },
      cur:  { ...e.cur,  count: n ? e.cur.empMonths / n : 0 },
    })).sort((a, b) => b.cur.count - a.cur.count || b.prev.count - a.prev.count || a.label.localeCompare(b.label));
  };
  const byDept = n ? group(r => deptOf(r)) : [];
  const byCompany = n ? group(r => r.company) : [];

  return {
    months, likeMonths, like, basisMonths, byDept, byCompany,
    likeRange: likeMonths.length
      ? (likeMonths.length === 1 ? monthName(likeMonths[0].mm)
        : `${monthName(likeMonths[0].mm)}–${monthName(likeMonths[likeMonths.length - 1].mm)}`)
      : '',
  };
}

// Headcount bridge: last month of the previous FY → latest month of the latest FY
export function buildMovement(rows, { prevFy, curFy, companies, companyList, keyOf }) {
  const prevMonths = [...new Set(rows.filter(r => fyOfMonth(r.month) === prevFy).map(r => r.month))].sort();
  const curMonths  = [...new Set(rows.filter(r => fyOfMonth(r.month) === curFy).map(r => r.month))].sort();
  const openMonth = prevMonths[prevMonths.length - 1], closeMonth = curMonths[curMonths.length - 1];
  if (!openMonth || !closeMonth) return null;
  const snapshot = month => {
    const m = new Map();
    rows.filter(r => r.month === month).forEach(r => { const k = keyOf(r); if (!m.has(k)) m.set(k, r); });
    return m;
  };
  const open = snapshot(openMonth), close = snapshot(closeMonth);
  const lines = (companyList || []).filter(c => !companies || companies.includes(c)).map(co => {
    const e = { company: co, opening: 0, closing: 0, stayed: 0, left: [], joined: [], movedIn: [], movedOut: [] };
    open.forEach((r, k) => {
      if (r.company !== co) return;
      e.opening++;
      const c = close.get(k);
      if (!c) e.left.push(r);
      else if (c.company !== co) e.movedOut.push(c);
      else e.stayed++;
    });
    close.forEach((r, k) => {
      if (r.company !== co) return;
      e.closing++;
      const o = open.get(k);
      if (!o) e.joined.push(r);
      else if (o.company !== co) e.movedIn.push(r);
    });
    return e;
  });
  return { openMonth, closeMonth, lines };
}

// ── Report 12: salary increments ────────────────────────────────────────────
export const INC_BANDS = ['Decrease', 'No change', 'Up to 5%', '5–10%', '10–15%', '15–20%', '20–30%', 'Above 30%'];
export function incBand(e) {
  if (!e.changed) return 'No change';
  const p = e.pct;
  if (p < 0) return 'Decrease';
  if (p <= 5) return 'Up to 5%';
  if (p <= 10) return '5–10%';
  if (p <= 15) return '10–15%';
  if (p <= 20) return '15–20%';
  if (p <= 30) return '20–30%';
  return 'Above 30%';
}

export function buildIncrements(rows, { prevFy, curFy, keyOf, deptOf }) {
  const latestMonth = rows.filter(r => fyOfMonth(r.month) === curFy).reduce((m, r) => (r.month > m ? r.month : m), '');
  const people = {};
  rows.forEach(r => {
    const fy = fyOfMonth(r.month);
    if (fy !== prevFy && fy !== curFy) return;
    const p = people[keyOf(r)] || (people[keyOf(r)] = { prev: [], cur: [] });
    (fy === prevFy ? p.prev : p.cur).push(r);
  });
  const hasCtc = rows.some(r => r.ctc > 0);

  const list = [];
  // Everyone left out, as { name, company } (company = their latest one), so the page
  // can apply its company filter
  const notCompared = { joined: [], left: [], intern: [], noCtc: [] };
  const byMonth = (a, b) => a.month.localeCompare(b.month);
  Object.values(people).forEach(p => {
    const lastRow = [...p.prev, ...p.cur].sort(byMonth).pop();
    if (!p.prev.length) { notCompared.joined.push({ name: lastRow.emp_name, company: lastRow.company }); return; }
    if (!p.cur.length)  { notCompared.left.push({ name: lastRow.emp_name, company: lastRow.company }); return; }
    const prevRows = p.prev.filter(r => r.ctc > 0).sort(byMonth);
    const curRows  = p.cur.filter(r => r.ctc > 0).sort(byMonth);
    const lastPrev = [...p.prev].sort(byMonth).pop(), lastCur = [...p.cur].sort(byMonth).pop();
    if (lastPrev.intern || lastCur.intern) {
      notCompared.intern.push({ name: lastCur.emp_name, company: lastCur.company, permanent: lastPrev.intern && !lastCur.intern });
      return;
    }
    if (!prevRows.length || !curRows.length) { notCompared.noCtc.push({ name: lastCur.emp_name, company: lastCur.company }); return; }
    const closing = prevRows[prevRows.length - 1], latest = curRows[curRows.length - 1];
    const oldCtc = closing.ctc, newCtc = latest.ctc;
    const diff = newCtc - oldCtc;
    const changed = Math.abs(diff) >= CTC_TOLERANCE;
    // Each month the CTC moved during the latest FY
    const revisions = [];
    let last = oldCtc;
    curRows.forEach(r => {
      if (Math.abs(r.ctc - last) >= CTC_TOLERANCE) { revisions.push({ month: r.month, from: last, to: r.ctc }); last = r.ctc; }
    });
    const e = {
      key: keyOf(latest), name: latest.emp_name, emp_number: latest.emp_number,
      prevNumber: closing.emp_number !== latest.emp_number ? closing.emp_number : null,
      company: latest.company, prevCompany: closing.company, dept: deptOf(latest), job_title: latest.job_title,
      oldCtc, newCtc, oldMonth: closing.month, newMonth: latest.month,
      diff: changed ? diff : 0, pct: changed ? (diff / oldCtc) * 100 : 0, changed,
      effective: revisions.length ? revisions[0].month : null, revisions,
      estimated: !!closing.ctc_estimated,
      current: lastCur.month === latestMonth, lastMonth: lastCur.month,
    };
    e.band = incBand(e);
    list.push(e);
  });
  return { list, notCompared, hasCtc, latestMonth };
}

// Totals for a set of increment lines
export function incSummary(list) {
  const got = list.filter(e => e.changed && e.diff > 0);
  const pcts = got.map(e => e.pct).sort((a, b) => a - b);
  const mid = Math.floor(pcts.length / 2);
  const oldSum = list.reduce((s, e) => s + e.oldCtc, 0);
  const newSum = list.reduce((s, e) => s + e.newCtc, 0);
  const diffSum = newSum - oldSum;   // so old + increment = new in every total line
  return {
    count: list.length, got: got.length,
    decreased: list.filter(e => e.changed && e.diff < 0).length,
    avgPctGot: pcts.length ? pcts.reduce((s, p) => s + p, 0) / pcts.length : 0,
    medianPctGot: pcts.length ? (pcts.length % 2 ? pcts[mid] : (pcts[mid - 1] + pcts[mid]) / 2) : 0,
    oldSum, newSum, diffSum,
    pctOnTotal: oldSum ? (diffSum / oldSum) * 100 : 0,
  };
}
