import React, { useMemo } from 'react';
import { C, Btn } from './ui';
import { MultiF, DateF, fyList } from './nmUi';

// Notice Management → the global filters (Dashboard, Notice Register, Reports). The server applies the same rules
// (lib/noticeReports.js applyFilters) to the dashboard and the reports; the register applies them here to the rows it has.

export const EMPTY_F = { companies: [], depts: [], fys: [], ays: [], states: [], branches: [], regs: [], statuses: [], priorities: [], assignees: [], from: '', to: '' };
export const isFiltered = f => Object.values(f || {}).some(v => (Array.isArray(v) ? v.length : !!v));
export const AGE = [[0, 30, '0–30 Days'], [31, 60, '31–60 Days'], [61, 90, '61–90 Days'], [91, 180, '91–180 Days'], [181, 365, '181–365 Days'], [366, Infinity, 'Above 365 Days']];
export const bucketOf = days => (AGE.find(([a, b]) => days >= a && days <= b) || AGE[AGE.length - 1])[2];
// a KPI card / chart opens the register with one of these "quick" filters on top of the global ones
export const QUICK = {
  open: ['Open notices', r => r.flags.open], new: ['New notices', r => r.flags.new], overdue_reply: ['Reply overdue', r => r.flags.overdue_reply], due_today: ['Reply due today', r => r.flags.due_today],
  due_7: ['Reply due in the next 7 days', r => r.flags.due_7], hearing_upcoming: ['Hearing coming up', r => r.flags.hearing_upcoming], pending_approval: ['Reply waiting for approval', r => r.flags.pending_approval],
  reply_filed: ['Reply filed — awaiting further action', r => r.flags.reply_filed], closed: ['Closed notices', r => r.flags.closed], has_demand: ['Demand raised', r => r.flags.has_demand],
  outstanding: ['Demand outstanding', r => r.flags.outstanding], paid: ['Amount paid', r => r.flags.paid], dropped: ['Demand dropped / reduced', r => r.flags.dropped],
  overdue_any: ['Any action overdue', r => r.flags.overdue_any], reopened: ['Reopened at some time', r => r.flags.reopened],
};
export function quickLabel(q) {
  if (!q) return '';
  if (q.startsWith('age:')) return `Open, received ${q.slice(4)} ago`;
  if (q.startsWith('month:')) return `Received in ${q.slice(6)}`;
  return (QUICK[q] || [q])[0];
}
export function quickTest(q) {
  if (!q) return () => true;
  if (q.startsWith('age:')) { const l = q.slice(4); return r => r.flags.open && bucketOf(r.age_days || 0) === l; }
  if (q.startsWith('month:')) { const m = q.slice(6); return r => String(r.received_date || '').slice(0, 7) === m; }
  return (QUICK[q] || [null, () => true])[1];
}

/** The same rules as the server's applyFilters (date range = Received Date) */
export function applyF(rows, f, { archived = 'exclude', search = '' } = {}) {
  const q = String(search || '').trim().toLowerCase();
  return rows.filter(r => {
    if (archived === 'exclude' && r.archived) return false;
    if (archived === 'only' && !r.archived) return false;
    if (f.companies.length && !f.companies.includes(r.entity_id)) return false;
    if (f.depts.length && !f.depts.includes(r.dept_id) && !f.depts.includes(`sub:${r.subdept_id}`)) return false;
    if (f.fys.length && !(r.fys || []).some(x => f.fys.includes(x))) return false;
    if (f.ays.length && !(r.ays || []).some(x => f.ays.includes(x))) return false;
    if (f.states.length && !f.states.includes(r.state)) return false;
    if (f.branches.length && !f.branches.includes(r.branch)) return false;
    if (f.regs.length && !f.regs.includes(r.reg_number)) return false;
    if (f.statuses.length && !f.statuses.includes(r.status)) return false;
    if (f.priorities.length && !f.priorities.includes(r.priority_id)) return false;
    if (f.assignees.length && !f.assignees.includes(r.assigned_to || '__none__')) return false;
    if (f.from && (r.received_date || '') < f.from) return false;
    if (f.to && (r.received_date || '') > f.to) return false;
    if (q && !`${r.notice_no} ${r.ref_no} ${r.din} ${r.subject} ${r.company} ${r.company_name} ${r.reg_number} ${r.type} ${r.assigned_name} ${r.section} ${r.dept} ${r.subdept}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** The filter bar. rows = the register rows (for the State, Branch and Registration choices) */
export function FilterBar({ meta, rows, f, setF, extra, compact }) {
  const s = meta.settings.masters;
  const set = k => v => setF(x => ({ ...x, [k]: v }));
  const opts = useMemo(() => {
    const uniq = list => [...new Set(list.filter(Boolean))].sort();
    const stateName = a => (meta.states.find(x => x.abbr === a) || {}).name || a;
    const depts = [];
    for (const d of s.departments.filter(x => x.active !== false)) {
      depts.push([d.id, d.name]);
      if (d.id === 'other') for (const sd of s.subdepts.filter(x => x.dept === 'other' && x.active !== false)) depts.push([`sub:${sd.id}`, `   Other › ${sd.name}`]);
    }
    return {
      companies: meta.entities.map(e => [e.id, `${e.short_code || e.legal_name}${e.inactive ? ' (inactive)' : ''}`]), depts,
      fys: fyList(meta.today).map(y => [y, `FY ${y}`]), ays: fyList(meta.today, 9, 2).map(y => [y, `AY ${y}`]),
      states: uniq([...(rows || []).map(r => r.state), ...meta.registrations.map(r => r.state)]).map(a => [a, stateName(a)]),
      branches: uniq([...(rows || []).map(r => r.branch), ...meta.establishments.map(b => b.name)]).map(b => [b, b]),
      regs: uniq([...(rows || []).map(r => r.reg_number), ...meta.registrations.map(r => r.number)]).map(n => [n, n]),
      statuses: s.statuses.filter(x => x.active !== false).map(x => [x.id, x.name]), priorities: s.priorities.filter(x => x.active !== false).map(x => [x.id, x.name]),
      assignees: [...meta.users.map(u => [u.id, u.name]), ['__none__', 'Not assigned']],
    };
  }, [meta, rows, s]);
  const W = { flex: '1 1 150px', minWidth: 140 };
  return (
    <div className="nm-bar nm-noprint" role="group" aria-label="Filters">
      <MultiF label="Company Name" value={f.companies} onChange={set('companies')} options={opts.companies} placeholder="All companies" style={W} />
      <MultiF label="Department" value={f.depts} onChange={set('depts')} options={opts.depts} placeholder="All departments" style={W} />
      <MultiF label="Financial Year" value={f.fys} onChange={set('fys')} options={opts.fys} placeholder="All years" style={W} />
      <MultiF label="Assessment Year" value={f.ays} onChange={set('ays')} options={opts.ays} placeholder="All" style={W} />
      {!compact && <MultiF label="State" value={f.states} onChange={set('states')} options={opts.states} placeholder="All states" style={W} />}
      {!compact && <MultiF label="Branch" value={f.branches} onChange={set('branches')} options={opts.branches} placeholder="All branches" style={W} />}
      {!compact && <MultiF label="GSTIN / Registration No." value={f.regs} onChange={set('regs')} options={opts.regs} placeholder="All" style={W} />}
      <MultiF label="Notice Status" value={f.statuses} onChange={set('statuses')} options={opts.statuses} placeholder="All statuses" style={W} />
      <MultiF label="Priority" value={f.priorities} onChange={set('priorities')} options={opts.priorities} placeholder="All" style={W} />
      <MultiF label="Assigned To" value={f.assignees} onChange={set('assignees')} options={opts.assignees} placeholder="Everyone" style={W} />
      <DateF label="Received from" value={f.from} onChange={set('from')} style={{ flex: '1 1 150px', minWidth: 150 }} />
      <DateF label="Received to" value={f.to} onChange={set('to')} style={{ flex: '1 1 150px', minWidth: 150 }} />
      {extra}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', paddingBottom: 2 }}>
        <Btn kind="ghost" small onClick={() => setF(EMPTY_F)} disabled={!isFiltered(f)} title="Clear every filter">Clear Filters</Btn>
        {isFiltered(f) && <span style={{ fontSize: 11.5, color: C.lav, fontWeight: 700 }}>Filtered</span>}
      </div>
    </div>
  );
}
