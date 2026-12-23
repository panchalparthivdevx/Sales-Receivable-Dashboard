/**
 * Notice Management — dashboard, management reports and reminders (sections 4, 16, 19 of the user's brief, 22 Dec 2026).
 *
 * Everything is worked out from the notices themselves each time (nothing is stored twice). A report for a past date uses the dates
 * recorded on the notice and its proceedings (received, reply submitted, extension decided, order, payment, closed / reopened), so a
 * previous period shows the position as it stood on that date.
 *
 * Counts that go together: Closing Pending = Opening Pending + New Received + Reopened − Closed (pending = received and not closed).
 */

'use strict';

const U = require('./util');
const NM = require('./noticeMasters');
const N = require('./notices');

const R = p => (p === null || p === undefined ? null : Math.round(p) / 100);
const list = v => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v.map(String) : String(v).split(',').map(s => s.trim()).filter(Boolean));
const AGE = [[0, 30, '0–30 Days'], [31, 60, '31–60 Days'], [61, 90, '61–90 Days'], [91, 180, '91–180 Days'], [181, 365, '181–365 Days'], [366, Infinity, 'Above 365 Days']];
const bucketOf = days => (AGE.find(([a, b]) => days >= a && days <= b) || AGE[AGE.length - 1])[2];

// ── Filters (the dashboard's global filters; also used by every report) ──────────────────────────────────────────
function parseFilters(q = {}) {
  return {
    companies: list(q.companies), depts: list(q.depts), fys: list(q.fys), ays: list(q.ays), states: list(q.states), branches: list(q.branches), regs: list(q.regs),
    statuses: list(q.statuses), priorities: list(q.priorities), assignees: list(q.assignees), from: U.isDate(q.from) ? q.from : '', to: U.isDate(q.to) ? q.to : '',
    archived: q.archived === 'include' ? 'include' : q.archived === 'only' ? 'only' : 'exclude', search: String(q.search || '').trim().toLowerCase().slice(0, 100),
  };
}
const isFiltered = f => Object.entries(f).some(([k, v]) => (Array.isArray(v) ? v.length : k === 'archived' ? v !== 'exclude' : !!v));
/** rows (register rows) narrowed by the filters; the date range is on the Received Date */
function applyFilters(rows, f) {
  return rows.filter(r => {
    if (f.archived === 'exclude' && r.archived) return false;
    if (f.archived === 'only' && !r.archived) return false;
    if (f.companies.length && !f.companies.includes(r.entity_id)) return false;
    if (f.depts.length && !f.depts.includes(r.dept_id) && !f.depts.includes(`sub:${r.subdept_id}`)) return false;
    if (f.fys.length && !r.fys.some(x => f.fys.includes(x))) return false;
    if (f.ays.length && !r.ays.some(x => f.ays.includes(x))) return false;
    if (f.states.length && !f.states.includes(r.state)) return false;
    if (f.branches.length && !f.branches.includes(r.branch)) return false;
    if (f.regs.length && !f.regs.includes(r.reg_number)) return false;
    if (f.statuses.length && !f.statuses.includes(r.status)) return false;
    if (f.priorities.length && !f.priorities.includes(r.priority_id)) return false;
    if (f.assignees.length && !f.assignees.includes(r.assigned_to || '__none__')) return false;
    if (f.from && (r.received_date || '') < f.from) return false;
    if (f.to && (r.received_date || '') > f.to) return false;
    if (f.search && !`${r.notice_no} ${r.ref_no} ${r.din} ${r.subject} ${r.company} ${r.reg_number} ${r.type} ${r.assigned_name}`.toLowerCase().includes(f.search)) return false;
    return true;
  });
}

// ── Dashboard ─────────────────────────────────────────────────────────────────────────────────────────────────────
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const groupCount = (rows, keyOf, labelOf, extra) => {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); if (!m.has(k)) m.set(k, { key: k, label: labelOf(r), count: 0, ...(extra ? extra.init() : {}) }); const g = m.get(k); g.count += 1; if (extra) extra.add(g, r); }
  const total = rows.length;
  return [...m.values()].map(g => ({ ...g, pct: pct(g.count, total) })).sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label)));
};
const monthKey = d => String(d || '').slice(0, 7);
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = [+from.slice(0, 4), +from.slice(5, 7)];
  const end = +to.slice(0, 4) * 12 + +to.slice(5, 7);
  while (y * 12 + m <= end && out.length < 120) { out.push(`${y}-${String(m).padStart(2, '0')}`); [y, m] = U.addMonths(y, m, 1); }
  return out;
}
const monthLabel = ym => `${U.MONTHS[+ym.slice(5, 7) - 1]}-${ym.slice(2, 4)}`;

/** Priority Actions: every pending action of the open notices, most urgent first */
function priorityActions(rows) {
  const out = [];
  for (const r of rows) if (r.flags.open && !r.archived) for (const a of r.actions) out.push({ ...a, notice_id: r.id, notice_no: r.notice_no, company: r.company, dept: r.dept, type: r.type, assigned_name: r.assigned_name, priority: r.priority });
  return out.sort((a, b) => a.days - b.days || a.label.localeCompare(b.label));
}

/** KPI cards, charts and Priority Actions for the filtered notices (rows worked out for today) */
function dashboard(rows, { today, notices }) {
  const exist = rows.filter(r => r.flags.exists);
  const acts = kind => exist.flatMap(r => r.actions.filter(a => a.kind === kind).map(a => ({ ...a, notice_id: r.id })));
  const replies = acts('reply');
  const distinct = l => new Set(l.map(a => a.notice_id)).size;
  const money = f => R(exist.reduce((s, r) => s + Math.round((r[f] || 0) * 100), 0));
  const od = replies.filter(a => a.days < 0), td = replies.filter(a => a.days === 0), wk = replies.filter(a => a.days >= 1 && a.days <= 7);
  const hearings = acts('hearing').filter(a => a.days >= 0), appr = acts('approval');
  const kpis = [
    { id: 'all', label: 'Total Notices', value: exist.length, sub: 'All notices received', tone: 'navy' },
    { id: 'open', label: 'Open Notices', value: exist.filter(r => r.flags.open).length, sub: 'Pending final closure', tone: 'lav' },
    { id: 'new', label: 'New Notices', value: exist.filter(r => r.flags.new).length, sub: 'Yet to be acted upon', tone: 'teal' },
    { id: 'overdue_reply', label: 'Overdue Replies', value: od.length, sub: `${distinct(od)} notice${distinct(od) === 1 ? '' : 's'} · due date passed`, tone: 'red' },
    { id: 'due_today', label: 'Due Today', value: td.length, sub: `Replies due ${N.dmy(today)}`, tone: 'amber' },
    { id: 'due_7', label: 'Due in Next 7 Days', value: wk.length, sub: 'Replies due, excluding today', tone: 'amber' },
    { id: 'hearing_upcoming', label: 'Upcoming Hearings', value: hearings.length, sub: 'Scheduled, not yet held', tone: 'blue' },
    { id: 'pending_approval', label: 'Pending Approval', value: appr.length, sub: 'Replies awaiting internal approval', tone: 'lav' },
    { id: 'reply_filed', label: 'Reply Filed', value: exist.filter(r => r.flags.reply_filed).length, sub: 'Submitted, awaiting further action', tone: 'teal' },
    { id: 'closed', label: 'Closed Notices', value: exist.filter(r => r.flags.closed).length, sub: 'Finally closed', tone: 'green' },
    { id: 'has_demand', label: 'Total Demand Raised', value: money('demand'), money: true, sub: 'Gross, without double counting orders', tone: 'navy' },
    { id: 'outstanding', label: 'Outstanding Demand', value: money('outstanding'), money: true, sub: 'Current balance (a stay does not reduce it)', tone: 'red' },
    { id: 'paid', label: 'Amount Paid', value: money('paid'), money: true, sub: `Incl. pre-deposits not yet adjusted ₹${(money('predeposit_open') || 0).toLocaleString('en-IN')}`, tone: 'green' },
    { id: 'dropped', label: 'Demand Dropped', value: money('dropped'), money: true, sub: 'Withdrawn or reduced by orders / appeals', tone: 'teal' },
  ];
  const open = exist.filter(r => r.flags.open);
  // monthly received vs closed — the last 12 months up to today (or the filtered date range)
  const to = today, from = (() => { const [y, m] = U.addMonths(+to.slice(0, 4), +to.slice(5, 7), -11); return `${y}-${String(m).padStart(2, '0')}-01`; })();
  const months = monthsBetween(from, to);
  const ids = new Set(exist.map(r => r.id));
  const closes = (notices || []).filter(n => ids.has(n.id)).flatMap(n => (n.lifecycle || []).filter(e => e.type === 'closed').map(e => monthKey(e.date)));
  const monthly = months.map(m => ({ key: m, label: monthLabel(m), received: exist.filter(r => monthKey(r.received_date) === m).length, closed: closes.filter(x => x === m).length }));
  const fyMap = new Map();
  for (const r of exist) { const fy = r.fys[0] || '—'; const g = fyMap.get(fy) || { key: fy, label: fy === '—' ? '—' : `FY ${fy}`, raised: 0, paid: 0, outstanding: 0, dropped: 0, count: 0 }; g.raised += r.demand || 0; g.paid += r.paid || 0; g.outstanding += r.outstanding || 0; g.dropped += r.dropped || 0; g.count += 1; fyMap.set(fy, g); }
  const round2 = g => ({ ...g, raised: Math.round(g.raised * 100) / 100, paid: Math.round(g.paid * 100) / 100, outstanding: Math.round(g.outstanding * 100) / 100, dropped: Math.round(g.dropped * 100) / 100 });
  const charts = {
    by_dept: groupCount(exist, r => r.dept_id, r => r.dept),
    by_company: groupCount(exist, r => r.entity_id, r => r.company, { init: () => ({ open: 0 }), add: (g, r) => { if (r.flags.open) g.open += 1; } }),
    by_status: groupCount(exist, r => (r.flags.closed ? 'closed' : r.status), r => (r.flags.closed ? 'Closed' : r.status_name)),
    monthly,
    outstanding_by_dept: groupCount(exist, r => r.dept_id, r => r.dept, { init: () => ({ amount: 0 }), add: (g, r) => { g.amount = Math.round((g.amount + (r.outstanding || 0)) * 100) / 100; } }).filter(g => g.amount > 0).sort((a, b) => b.amount - a.amount),
    fy_demand: [...fyMap.values()].map(round2).sort((a, b) => a.key.localeCompare(b.key)),
    ageing: AGE.map(([, , label]) => ({ key: label, label, count: open.filter(r => bucketOf(r.age_days || 0) === label).length, amount: Math.round(open.filter(r => bucketOf(r.age_days || 0) === label).reduce((s, r) => s + (r.outstanding || 0), 0) * 100) / 100 })),
    responsible: groupCount(open, r => r.assigned_to || '__none__', r => r.assigned_name || 'Not assigned', { init: () => ({ overdue: 0 }), add: (g, r) => { if (r.flags.overdue_any) g.overdue += 1; } }),
  };
  return { kpis, charts, priority: priorityActions(exist).slice(0, 300) };
}

// ── Reports ───────────────────────────────────────────────────────────────────────────────────────────────────────
const REPORTS = [
  ['register', 'Consolidated Notice Register'], ['company', 'Company-wise Notice Summary'], ['dept', 'Department-wise Notice Summary'], ['fy', 'Financial Year-wise Notice Summary'],
  ['pending', 'Pending Notice Report'], ['overdue', 'Overdue Reply Report'], ['upcoming', 'Upcoming Deadline Report'], ['hearings', 'Hearing Schedule Report'],
  ['employee', 'Employee-wise Responsibility Report'], ['consultant', 'Consultant-wise Notice Report'], ['raised_paid', 'Demand Raised vs Demand Paid Report'], ['outstanding', 'Outstanding Demand Report'],
  ['relief', 'Demand Dropped / Relief Received Report'], ['ageing', 'Notice Ageing Report'], ['appeals', 'Appeal Status Report'], ['contingent', 'Contingent Liability Report'],
  ['provision', 'Provision vs Financial Exposure Report'], ['closed', 'Closed Notice Report'], ['movement', 'Monthly Notice Movement Report'], ['cfo', 'Management / CFO Summary Report'],
];
const col = (key, label, type = 'text') => ({ key, label, type });
const NOTICE_COLS = [col('notice_no', 'Notice ID', 'notice'), col('company', 'Company'), col('dept', 'Department')];
const pendingOn = (n, d) => N.existsOn(n, d) && !N.closedOn(n, d);

/**
 * One report. ctx: { notices (the user may see, filters applied by the caller through rowsOn), settings, tasks, names, today, from, to, basis }
 * → { key, title, period, columns, rows (each with _id = notice id when it is one notice), totals, note }
 */
function report(key, ctx) {
  const def = REPORTS.find(r => r[0] === key);
  if (!def) throw U.httpError(404, 'Unknown report');
  const { today, from, to } = ctx;
  const asOf = to > today ? today : to;
  const rowsOn = d => ctx.rowsOn(d);                                // register rows on a date, filters applied, notices received by then
  const nById = new Map(ctx.notices.map(n => [n.id, n]));
  const out = { key, title: def[1], from, to, as_of: asOf, columns: [], rows: [], totals: null, note: '' };
  const sumCols = (rows, keys) => Object.fromEntries(keys.map(k => [k, Math.round(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0) * 100) / 100]));
  const summary = (groups, label) => {
    const rows = asOfRows();
    const m = new Map();
    for (const r of rows) {
      for (const [k, l] of groups(r)) {
        const g = m.get(k) || { key: k, label: l, total: 0, open: 0, closed: 0, overdue: 0, hearings: 0, raised: 0, paid: 0, dropped: 0, outstanding: 0 };
        g.total += 1; if (r.flags.open) g.open += 1; if (r.flags.closed) g.closed += 1; if (r.flags.overdue_reply) g.overdue += 1; if (r.flags.hearing_upcoming) g.hearings += 1;
        g.raised += r.demand || 0; g.paid += r.paid || 0; g.dropped += r.dropped || 0; g.outstanding += r.outstanding || 0;
        m.set(k, g);
      }
    }
    out.columns = [col('label', label), col('total', 'Total Notices', 'int'), col('open', 'Open', 'int'), col('closed', 'Closed', 'int'), col('overdue', 'With Overdue Reply', 'int'), col('hearings', 'Upcoming Hearings', 'int'),
      col('raised', 'Demand Raised', 'money'), col('dropped', 'Demand Dropped', 'money'), col('paid', 'Amount Paid', 'money'), col('outstanding', 'Outstanding Demand', 'money')];
    out.rows = [...m.values()].map(g => ({ ...g, raised: Math.round(g.raised * 100) / 100, paid: Math.round(g.paid * 100) / 100, dropped: Math.round(g.dropped * 100) / 100, outstanding: Math.round(g.outstanding * 100) / 100 }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label)));
    out.totals = { label: 'Total', ...sumCols(out.rows, ['total', 'open', 'closed', 'overdue', 'hearings', 'raised', 'dropped', 'paid', 'outstanding']) };
  };
  let cache = null;
  function asOfRows() { if (!cache) cache = rowsOn(asOf); return cache; }

  if (key === 'register') {
    out.columns = [...NOTICE_COLS, col('state', 'State'), col('reg_number', 'Registration No.'), col('ref_no', 'Notice Ref. No.'), col('type', 'Notice Type'), col('section', 'Section / Rule'), col('fy', 'Financial Year'),
      col('issue_date', 'Notice Date', 'date'), col('received_date', 'Received Date', 'date'), col('reply_due', 'Reply Due', 'date'), col('reply_days', 'Days Remaining', 'days'), col('next_hearing', 'Next Hearing', 'date'),
      col('demand', 'Demand', 'money'), col('paid', 'Paid', 'money'), col('outstanding', 'Outstanding', 'money'), col('assigned_name', 'Assigned To'), col('priority', 'Priority'), col('status_name', 'Status')];
    out.rows = asOfRows().map(r => ({ ...r, _id: r.id, fy: r.fys.join(', ') }));
    out.totals = { notice_no: 'Total', ...sumCols(out.rows, ['demand', 'paid', 'outstanding']) };
  } else if (key === 'company') summary(r => [[r.entity_id, r.company]], 'Company');
  else if (key === 'dept') summary(r => [[r.dept_id, r.dept]], 'Department');
  else if (key === 'fy') { summary(r => [[r.fys[0] || '—', r.fys[0] ? `FY ${r.fys[0]}` : '—']], 'Financial Year'); out.note = 'A notice concerning several years is counted once, under the earliest year it concerns.'; }
  else if (key === 'pending') {
    out.columns = [...NOTICE_COLS, col('type', 'Notice Type'), col('received_date', 'Received', 'date'), col('age_days', 'Age (days)', 'int'), col('status_name', 'Status'), col('next_action', 'Next Action'), col('next_due', 'Due', 'date'),
      col('next_days', 'Days', 'days'), col('assigned_name', 'Assigned To'), col('outstanding', 'Outstanding', 'money')];
    out.rows = asOfRows().filter(r => r.flags.open).map(r => ({ ...r, _id: r.id, next_action: r.actions[0] ? r.actions[0].label : '—', next_due: r.actions[0] ? r.actions[0].due : '', next_days: r.actions[0] ? r.actions[0].days : null }))
      .sort((a, b) => (a.next_days ?? 99999) - (b.next_days ?? 99999));
    out.totals = { notice_no: 'Total', ...sumCols(out.rows, ['outstanding']) };
  } else if (key === 'overdue' || key === 'upcoming') {
    const rows = asOfRows();
    out.columns = [...NOTICE_COLS, col('label', 'Action'), col('kind', 'Type'), col('due', 'Effective Due Date', 'date'), col('days', key === 'overdue' ? 'Days Overdue' : 'Days Remaining', 'days'), col('assigned_name', 'Assigned To'), col('priority', 'Priority')];
    const acts = rows.flatMap(r => r.actions.map(a => ({ ...a, _id: r.id, notice_no: r.notice_no, company: r.company, dept: r.dept, assigned_name: r.assigned_name, priority: r.priority })));
    out.rows = key === 'overdue' ? acts.filter(a => a.kind === 'reply' && a.days < 0).map(a => ({ ...a, days: -a.days })).sort((a, b) => b.days - a.days)
      : acts.filter(a => a.due >= asOf && a.due <= (to > asOf ? to : U.addDays(asOf, 30))).sort((a, b) => a.due.localeCompare(b.due));
    if (key === 'upcoming' && to <= asOf) out.note = 'The period ends today or earlier, so the next 30 days are shown.';
  } else if (key === 'hearings') {
    out.columns = [...NOTICE_COLS, col('no', 'Hearing No.', 'int'), col('date', 'Hearing Date', 'date'), col('time', 'Time'), col('mode', 'Mode'), col('where', 'Location / Link'), col('officer', 'Officer'), col('attendee', 'Attending'),
      col('status', 'Status'), col('outcome', 'Outcome'), col('next_date', 'Next Hearing', 'date')];
    const ids = new Set(rowsOn(today).map(r => r.id));
    out.rows = ctx.notices.filter(n => ids.has(n.id)).flatMap(n => (n.hearings || []).filter(h => h.date >= from && h.date <= to).map(h => ({ ...h, _id: n.id, notice_no: n.notice_no, company: ctx.names.entity[n.entity_id], dept: ctx.names.dept[n.dept_id], where: h.mode === 'Virtual' ? h.link : h.location })))
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)));
  } else if (key === 'employee') {
    const rows = asOfRows();
    const m = new Map();
    const g = id => { if (!m.has(id)) m.set(id, { key: id, label: ctx.names.user(id) || 'Not assigned', open: 0, overdue: 0, due7: 0, hearings: 0, approvals: 0, outstanding: 0, closed: 0 }); return m.get(id); };
    for (const r of rows) {
      const x = g(r.assigned_to || '__none__');
      if (r.flags.open) x.open += 1; if (r.flags.closed) x.closed += 1;
      x.overdue += r.actions.filter(a => a.kind === 'reply' && a.days < 0).length; x.due7 += r.actions.filter(a => a.kind === 'reply' && a.days >= 0 && a.days <= 7).length;
      x.hearings += r.actions.filter(a => a.kind === 'hearing' && a.days >= 0).length; x.outstanding = Math.round((x.outstanding + (r.outstanding || 0)) * 100) / 100;
      const n = nById.get(r.id);
      for (const rp of (n.replies || []).filter(q => q.state === 'in_review')) { const who = rp.review_level === 2 ? n.people.approver : n.people.reviewer; if (who) g(who).approvals += 1; }
    }
    out.columns = [col('label', 'Responsible Person'), col('open', 'Open Notices', 'int'), col('overdue', 'Overdue Replies', 'int'), col('due7', 'Replies Due ≤ 7 Days', 'int'), col('hearings', 'Upcoming Hearings', 'int'),
      col('approvals', 'Approvals Waiting on Them', 'int'), col('closed', 'Closed', 'int'), col('outstanding', 'Outstanding Demand', 'money')];
    out.rows = [...m.values()].sort((a, b) => b.open - a.open || a.label.localeCompare(b.label));
    out.totals = { label: 'Total', ...sumCols(out.rows, ['open', 'overdue', 'due7', 'hearings', 'approvals', 'closed', 'outstanding']) };
  } else if (key === 'consultant') {
    const rows = asOfRows().filter(r => r.consultant);
    const m = new Map();
    for (const r of rows) {
      const k = `${r.consultant}|${r.consultant_firm}`;
      const x = m.get(k) || { key: k, label: r.consultant, firm: r.consultant_firm, total: 0, open: 0, closed: 0, raised: 0, outstanding: 0, fees: 0 };
      const n = nById.get(r.id);
      x.total += 1; if (r.flags.open) x.open += 1; if (r.flags.closed) x.closed += 1; x.raised += r.demand || 0; x.outstanding += r.outstanding || 0; x.fees += (n.people.consultant.fees || 0) / 100;
      m.set(k, x);
    }
    out.columns = [col('label', 'Consultant'), col('firm', 'Firm'), col('total', 'Notices', 'int'), col('open', 'Open', 'int'), col('closed', 'Closed', 'int'), col('raised', 'Demand Raised', 'money'), col('outstanding', 'Outstanding', 'money'), col('fees', 'Professional Fees', 'money')];
    out.rows = [...m.values()].map(x => ({ ...x, raised: Math.round(x.raised * 100) / 100, outstanding: Math.round(x.outstanding * 100) / 100, fees: Math.round(x.fees * 100) / 100 })).sort((a, b) => b.total - a.total);
    out.totals = { label: 'Total', ...sumCols(out.rows, ['total', 'open', 'closed', 'raised', 'outstanding', 'fees']) };
  } else if (key === 'raised_paid' || key === 'outstanding') {
    const rows = asOfRows().filter(r => (key === 'outstanding' ? (r.outstanding || 0) > 0 : (r.demand || 0) > 0 || (r.paid || 0) > 0));
    const det = rows.map(r => { const d = N.demandOf(nById.get(r.id), asOf); return { ...r, _id: r.id, original: R(d.original), additional: R(d.additional), dropped: R(d.dropped), current: R(d.current), paid_against: R(d.paid_against), predeposit: R(d.predeposit), predeposit_adjusted: R(d.predeposit_adjusted), refund_adjusted: R(d.refund_adjusted), outstanding: R(d.outstanding), stay: R(d.stay), provision: R(d.provision), contingent: R(d.contingent) }; });
    if (key === 'raised_paid') {
      out.columns = [...NOTICE_COLS, col('original', 'Original Demand', 'money'), col('additional', 'Additional Demand', 'money'), col('dropped', 'Dropped / Reduced', 'money'), col('current', 'Current Demand', 'money'),
        col('paid_against', 'Paid Against Demand', 'money'), col('predeposit', 'Pre-deposit Paid', 'money'), col('predeposit_adjusted', 'Pre-deposit Adjusted', 'money'), col('refund_adjusted', 'Adjusted Against Refund', 'money'), col('outstanding', 'Outstanding', 'money')];
      out.note = 'Total Raised = Original + Additional. Current = Raised − Dropped. Outstanding = Current − Paid Against Demand − Pre-deposit Adjusted − Adjusted Against Refund (a pre-deposit not yet adjusted, and a stay, do not reduce it).';
    } else {
      out.columns = [...NOTICE_COLS, col('type', 'Notice Type'), col('current', 'Current Demand', 'money'), col('outstanding', 'Outstanding', 'money'), col('stay', 'Stay Granted', 'money'), col('provision', 'Provision in Books', 'money'),
        col('contingent', 'Contingent Liability', 'money'), col('status_name', 'Status'), col('assigned_name', 'Assigned To')];
    }
    out.rows = det;
    out.totals = { notice_no: 'Total', ...sumCols(det, ['original', 'additional', 'dropped', 'current', 'paid_against', 'predeposit', 'predeposit_adjusted', 'refund_adjusted', 'outstanding', 'stay', 'provision', 'contingent']) };
  } else if (key === 'relief') {
    const ids = new Set(asOfRows().map(r => r.id));
    out.columns = [...NOTICE_COLS, col('date', 'Date', 'date'), col('what', 'Order / Appeal'), col('base', 'Demand Before', 'money'), col('dropped', 'Dropped / Relief', 'money'), col('additional', 'Additional', 'money'), col('after', 'Demand After', 'money')];
    out.rows = ctx.notices.filter(n => ids.has(n.id)).flatMap(n => N.demandOf(n, asOf).steps.filter(s => s.dropped > 0 && s.date >= from && s.date <= to)
      .map(s => ({ _id: n.id, notice_no: n.notice_no, company: ctx.names.entity[n.entity_id], dept: ctx.names.dept[n.dept_id], date: s.date, what: s.what, base: R(s.base), dropped: R(s.dropped), additional: R(s.additional), after: R(s.after) })))
      .sort((a, b) => a.date.localeCompare(b.date));
    out.totals = { notice_no: 'Total', ...sumCols(out.rows, ['dropped', 'additional']) };
  } else if (key === 'ageing') {
    const rows = asOfRows();
    const open = rows.filter(r => r.flags.open);
    const overdue = rows.flatMap(r => r.actions.filter(a => a.days < 0).map(a => ({ ...a, _id: r.id })));
    out.columns = [col('label', 'Ageing Bucket'), col('open', 'Open Notices (by Received Date)', 'int'), col('outstanding', 'Outstanding Demand of Them', 'money'), col('overdue', 'Overdue Actions (by Effective Due Date)', 'int')];
    out.rows = AGE.map(([a, b, label]) => ({ key: label, label, open: open.filter(r => bucketOf(r.age_days || 0) === label).length,
      outstanding: Math.round(open.filter(r => bucketOf(r.age_days || 0) === label).reduce((s, r) => s + (r.outstanding || 0), 0) * 100) / 100,
      overdue: overdue.filter(x => -x.days >= Math.max(1, a) && -x.days <= b).length }));
    out.totals = { label: 'Total', ...sumCols(out.rows, ['open', 'outstanding', 'overdue']) };
    out.note = 'Open notices are aged from their Received Date; overdue actions from their effective due date (after approved extensions).';
  } else if (key === 'appeals') {
    const ids = new Set(asOfRows().map(r => r.id));
    out.columns = [...NOTICE_COLS, col('level', 'Appeal Level'), col('authority', 'Appellate Authority'), col('order', 'Against Order'), col('due_date', 'Due Date', 'date'), col('filing_date', 'Filed On', 'date'),
      col('disputed', 'Amount Disputed', 'money'), col('pre_req', 'Pre-deposit Required', 'money'), col('pre_paid', 'Pre-deposit Paid', 'money'), col('stay_status', 'Stay'), col('status', 'Appeal Status'), col('outcome', 'Outcome')];
    out.rows = ctx.notices.filter(n => ids.has(n.id)).flatMap(n => (n.appeals || []).map(a => ({ _id: n.id, notice_no: n.notice_no, company: ctx.names.entity[n.entity_id], dept: ctx.names.dept[n.dept_id], level: a.level, authority: a.authority,
      order: (n.orders.find(o => o.id === a.order_id) || {}).order_no || '—', due_date: a.due_date, filing_date: a.filing_date, disputed: R(a.disputed_paise), pre_req: R(a.predeposit_required_paise),
      pre_paid: R(N.sum((n.payments || []).filter(p => N.live(p) && p.type === 'predeposit' && p.appeal_id === a.id), p => p.amount_paise)), stay_status: a.stay_status, status: a.status, outcome: a.outcome || '—' })));
    out.totals = { notice_no: 'Total', ...sumCols(out.rows, ['disputed', 'pre_req', 'pre_paid']) };
  } else if (key === 'contingent' || key === 'provision') {
    const rows = asOfRows().filter(r => r.flags.open || (r.contingent || 0) > 0 || (r.provision || 0) > 0);
    const det = rows.map(r => ({ ...r, _id: r.id, gap: r.estimated === null || r.estimated === undefined ? null : Math.round(((r.estimated || 0) - (r.provision || 0)) * 100) / 100 }))
      .filter(r => (key === 'contingent' ? (r.contingent || 0) > 0 || (r.outstanding || 0) > 0 : true));
    out.columns = key === 'contingent'
      ? [...NOTICE_COLS, col('type', 'Notice Type'), col('risk', 'Risk Classification'), col('outstanding', 'Outstanding Demand', 'money'), col('provision', 'Provision in Books', 'money'), col('contingent', 'Contingent Liability', 'money'), col('status_name', 'Status')]
      : [...NOTICE_COLS, col('type', 'Notice Type'), col('risk', 'Risk'), col('current_demand', 'Current Demand', 'money'), col('estimated', 'Estimated Exposure', 'money'), col('provision', 'Provision in Books', 'money'), col('gap', 'Exposure not Provided', 'money')];
    out.rows = det;
    out.totals = { notice_no: 'Total', ...sumCols(det, ['outstanding', 'provision', 'contingent', 'current_demand', 'estimated', 'gap']) };
    out.note = 'Provision, contingent liability and estimated exposure are the figures entered under Financial Exposure, as in force on the report date.';
  } else if (key === 'closed') {
    const ids = new Set(rowsOn(to < today ? to : today).map(r => r.id));
    out.columns = [...NOTICE_COLS, col('type', 'Notice Type'), col('received_date', 'Received', 'date'), col('closed_date', 'Closed On', 'date'), col('days_open', 'Days Open', 'int'), col('reason', 'Closure Reason'), col('outcome', 'Final Outcome'),
      col('raised', 'Demand Raised', 'money'), col('dropped', 'Dropped', 'money'), col('paid', 'Paid', 'money')];
    out.rows = ctx.notices.filter(n => ids.has(n.id)).flatMap(n => (n.lifecycle || []).filter(e => e.type === 'closed' && e.date >= from && e.date <= to).map(e => {
      const d = N.demandOf(n, e.date);
      return { _id: n.id, notice_no: n.notice_no, company: ctx.names.entity[n.entity_id], dept: ctx.names.dept[n.dept_id], type: n.type_name, received_date: n.received_date, closed_date: e.date, days_open: U.daysBetween(n.received_date, e.date),
        reason: NM.nameOf(ctx.settings.masters.closure_reasons, e.reason_id, e.reason_id), outcome: e.outcome || '', raised: R(d.raised), dropped: R(d.dropped), paid: R(d.cash_paid) };
    })).sort((a, b) => a.closed_date.localeCompare(b.closed_date));
    out.totals = { notice_no: 'Total', ...sumCols(out.rows, ['raised', 'dropped', 'paid']) };
  } else if (key === 'movement') {
    const months = monthsBetween(from, to);
    const notices = ctx.filteredNotices();
    out.columns = [col('label', 'Month'), col('opening', 'Opening Pending', 'int'), col('received', 'New Received', 'int'), col('reopened', 'Reopened', 'int'), col('closed', 'Closed', 'int'), col('closing', 'Closing Pending', 'int')];
    out.rows = months.map(m => {
      const start = `${m}-01`, end = `${m}-${String(U.daysInMonth(+m.slice(0, 4), +m.slice(5, 7))).padStart(2, '0')}`;
      const before = U.addDays(start, -1);
      const inM = d => d >= start && d <= end;
      return { key: m, label: monthLabel(m), opening: notices.filter(n => pendingOn(n, before)).length, received: notices.filter(n => inM(n.received_date || '')).length,
        reopened: notices.reduce((s, n) => s + (n.lifecycle || []).filter(e => e.type === 'reopened' && inM(e.date)).length, 0),
        closed: notices.reduce((s, n) => s + (n.lifecycle || []).filter(e => e.type === 'closed' && inM(e.date)).length, 0), closing: notices.filter(n => pendingOn(n, end)).length };
    });
    out.totals = { label: 'Total', received: out.rows.reduce((s, r) => s + r.received, 0), reopened: out.rows.reduce((s, r) => s + r.reopened, 0), closed: out.rows.reduce((s, r) => s + r.closed, 0) };
    out.note = 'Closing Pending = Opening Pending + New Received + Reopened − Closed.';
  } else if (key === 'cfo') return cfoSummary(ctx, out);
  return out;
}

/** 19.2 CFO summary: departments across, the period's movement and the position at its end */
function cfoSummary(ctx, out) {
  const { today, from, to } = ctx;
  const end = to > today ? today : to;
  const before = U.addDays(from, -1);
  const notices = ctx.filteredNotices();
  const depts = NM.active(ctx.settings.masters.departments).filter(d => d.active !== false || notices.some(n => n.dept_id === d.id));
  for (const d of ctx.settings.masters.departments) if (!depts.some(x => x.id === d.id) && notices.some(n => n.dept_id === d.id)) depts.push(d);
  const by = id => notices.filter(n => n.dept_id === id);
  const inP = d => d >= from && d <= to;
  const period = ctx.basis !== 'cumulative';
  const amt = (list, f) => {
    const a = list.reduce((s, n) => s + (N.demandOf(n, end)[f] || 0), 0);
    if (!period || ['outstanding', 'provision', 'contingent'].includes(f)) return R(a);
    return R(a - list.reduce((s, n) => s + (N.demandOf(n, before)[f] || 0), 0));
  };
  const overdue = list => list.reduce((s, n) => s + N.pendingActions(n, { asOf: end, historical: end < today }).filter(a => a.kind === 'reply' && a.days < 0).length, 0);
  const lines = [
    ['opening', 'Opening Pending Notices', 'int', l => l.filter(n => pendingOn(n, before)).length],
    ['received', 'New Notices Received', 'int', l => l.filter(n => inP(n.received_date || '')).length],
    ['reopened', 'Notices Reopened', 'int', l => l.reduce((s, n) => s + (n.lifecycle || []).filter(e => e.type === 'reopened' && inP(e.date)).length, 0)],
    ['closed', 'Notices Closed', 'int', l => l.reduce((s, n) => s + (n.lifecycle || []).filter(e => e.type === 'closed' && inP(e.date)).length, 0)],
    ['closing', 'Closing Pending Notices', 'int', l => l.filter(n => pendingOn(n, end)).length],
    ['overdue', 'Overdue Replies', 'int', overdue],
    ['raised', `Total Demand Raised${period ? ' (in the period)' : ''}`, 'money', l => amt(l, 'raised')],
    ['dropped', `Demand Dropped${period ? ' (in the period)' : ''}`, 'money', l => amt(l, 'dropped')],
    ['paid', `Amount Paid${period ? ' (in the period)' : ''}`, 'money', l => amt(l, 'cash_paid')],
    ['outstanding', `Outstanding Demand (as at ${N.dmy(end)})`, 'money', l => amt(l, 'outstanding')],
    ['provision', `Provision Created (as at ${N.dmy(end)})`, 'money', l => amt(l, 'provision')],
    ['contingent', `Contingent Liability (as at ${N.dmy(end)})`, 'money', l => amt(l, 'contingent')],
  ];
  out.columns = [col('label', 'Particulars'), ...depts.map(d => col(d.id, d.name, 'mixed')), col('total', 'Total', 'mixed')];
  out.rows = lines.map(([k, label, type, f]) => {
    const row = { key: k, label, _type: type };
    for (const d of depts) row[d.id] = f(by(d.id));
    row.total = f(notices);
    return row;
  });
  out.note = `Closing Pending = Opening Pending + New Received + Reopened − Closed. ${period ? 'Raised, dropped and paid are for the period; outstanding, provision and contingent liability are as at its end.' : 'Raised, dropped and paid are cumulative up to the end of the period.'}`;
  out.depts = depts.map(d => d.id);
  return out;
}

// ── Reminders (16) ────────────────────────────────────────────────────────────────────────────────────────────────
const KIND_OF = { reply: 'reply', hearing: 'hearing', payment: 'payment', appeal: 'appeal' };
function recipientsOf(n, tokens, settings) {
  const esc = settings.escalation || {};
  const co = (esc.by_company || {})[n.entity_id] || {};
  const ids = [];
  for (const t of tokens) {
    if (t === 'assigned') ids.push([n.people.assigned_to, t]);
    else if (t === 'reviewer') ids.push([n.people.reviewer, t]);
    else if (t === 'approver') ids.push([n.people.approver, t]);
    else if (t === 'finance_head') for (const id of (co.finance_head && co.finance_head.length ? co.finance_head : esc.finance_head) || []) ids.push([id, t]);
    else if (t === 'cfo') for (const id of (co.cfo && co.cfo.length ? co.cfo : esc.cfo) || []) ids.push([id, t]);
  }
  const seen = new Map();
  for (const [id, t] of ids) { if (!seen.has(id || `__${t}`)) seen.set(id || `__${t}`, { id: id || '', role: t }); }
  return [...seen.values()];
}
/** The reminders due today for the open actions of the notices: [{ key, notice, action, days, to: [{ id, role }], escalation }] */
function dueReminders(items, settings, today) {
  const cfg = settings.reminders;
  const out = [];
  for (const { n, actions } of items) {
    for (const a of actions) {
      const kind = KIND_OF[a.kind];
      if (!kind || !cfg[kind] || cfg[kind].enabled === false) continue;
      const days = U.daysBetween(today, a.due);
      let tokens = null;
      if (days >= 0) { const s = (cfg[kind].schedule || []).find(x => Number(x.days) === days); if (s) tokens = s.to; }
      else { const af = cfg[kind].after || {}; const late = -days, every = Math.max(1, Number(af.every_days) || 1); if (af.enabled && late <= (Number(af.max_days) || 30) && late % every === 0) tokens = af.to; }
      if (!tokens || !tokens.length) continue;
      out.push({ key: `${n.id}|${a.key}|${a.due}|${days}`, n, a, days, to: recipientsOf(n, tokens, settings), escalation: days < 0 });
    }
  }
  return out;
}
/**
 * Records today's reminders in the history (once each). In-app reminders are delivered to the person's notification list; email and
 * Teams are NOT sent by this module (no integration is set up for it) and are recorded as not sent, with the reason — in the demo
 * space nothing is ever sent. → number of new entries
 */
function runReminders(rem, due, { settings, today, demo, userName }) {
  rem.log = Array.isArray(rem.log) ? rem.log : [];
  const have = new Set(rem.log.map(x => `${x.key}|${x.recipient_id}|${x.channel}`));
  const ch = settings.reminders.channels || {};
  let added = 0;
  const at = U.nowIso();
  for (const d of due) {
    for (const who of d.to) {
      const channels = [['in_app', ch.in_app !== false], ['email', !!ch.email], ['teams', !!ch.teams]].filter(([, on]) => on).map(([c]) => c);
      for (const channel of channels) {
        const k = `${d.key}|${who.id}|${channel}`;
        if (have.has(k)) continue;
        have.add(k);
        let status = 'delivered', reason = '';
        if (!who.id) { status = 'not_sent'; reason = `No ${NM.RECIPIENTS[who.role] || who.role} is named${['finance_head', 'cfo'].includes(who.role) ? ' in Settings → Escalation Matrix' : ' on the notice'}`; }
        else if (channel === 'email') { status = 'not_sent'; reason = demo ? 'Demo space — nothing is ever sent' : 'Email is not connected for Notice Management (no mail integration is set up) — nothing was sent'; }
        else if (channel === 'teams') { status = 'not_sent'; reason = demo ? 'Demo space — nothing is ever sent' : 'Microsoft Teams is not connected — nothing was sent'; }
        rem.log.push({ id: U.uid('RM'), at, date: today, key: d.key, notice_id: d.n.id, notice_no: d.n.notice_no, kind: d.a.kind, label: d.a.label, due: d.a.due, days: d.days, escalation: d.escalation,
          recipient_id: who.id, recipient_name: who.id ? userName(who.id) : '', role: who.role, channel, status, reason });
        added += 1;
      }
    }
  }
  if (rem.log.length > 20000) rem.log = rem.log.slice(-20000);
  return added;
}

module.exports = { AGE, bucketOf, parseFilters, isFiltered, applyFilters, dashboard, priorityActions, REPORTS, report, cfoSummary, monthsBetween, monthLabel, recipientsOf, dueReminders, runReminders, pendingOn };
