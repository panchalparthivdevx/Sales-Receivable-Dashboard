import React, { useEffect, useMemo, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { useNm, d8, daysText, addDays, Urg, KIND, KIND_COLOR, DateF, Empty, Loading, exportXlsx, exportPdf, filterText } from './nmUi';
import NoticeCalendar from './NoticeCalendar';
import { applyF, isFiltered } from './nmFilters';

// Notice Management → Deadlines & Hearings: every open action of every notice (reply, internal target, hearing, follow-up,
// payment, appeal, approval, tasks) on one list and calendar, with quick windows (overdue, today, tomorrow, 7 / 15 / 30 days,
// this month, custom). The same entries appear in the Compliance Calendar tab (once each — they are read, not copied).

const WINDOWS = [['all', 'All open'], ['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['d7', 'Next 7 days'], ['d15', 'Next 15 days'], ['d30', 'Next 30 days'], ['month', 'This month'], ['custom', 'Custom']];
const monthEnd = iso => { const t = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`); t.setUTCMonth(t.getUTCMonth() + 1); t.setUTCDate(0); return t.toISOString().slice(0, 10); };

export default function NoticeDeadlines({ f, rows, onOpen }) {
  const { meta, toast, stamp } = useNm();
  const today = meta.today;
  const [x, setX] = useState(null);
  const [err, setErr] = useState('');
  const [win, setWin] = useState('all');
  const [kinds, setKinds] = useState([]);
  const [done, setDone] = useState(false);
  const [range, setRange] = useState({ from: today, to: addDays(today, 30) });
  const [view, setView] = useState('list');
  useEffect(() => {
    setErr('');
    nm.events({ from: addDays(today, -1100), to: addDays(today, 730) }).then(setX).catch(e => setErr(errMsg(e)));
  }, [today, stamp]);
  // the global filters, applied exactly as in the register (to the notice each entry belongs to)
  const allowed = useMemo(() => (rows && isFiltered(f) ? new Set(applyF(rows, f, { archived: 'exclude' }).map(r => r.id)) : null), [rows, f]);
  const scoped = useMemo(() => ((x && x.events) || []).filter(e => (!allowed || allowed.has(e.notice_id)) && (!kinds.length || kinds.includes(e.kind)) && (done || !e.done)), [x, allowed, kinds, done]);
  const inWin = e => {
    if (win === 'all') return true;
    if (e.done) return win === 'custom' ? e.date >= range.from && e.date <= range.to : false;
    const dd = e.days;
    if (win === 'overdue') return dd < 0;
    if (win === 'today') return dd === 0;
    if (win === 'tomorrow') return dd === 1;
    if (win === 'd7') return dd >= 0 && dd <= 7;
    if (win === 'd15') return dd >= 0 && dd <= 15;
    if (win === 'd30') return dd >= 0 && dd <= 30;
    if (win === 'month') return e.date >= `${today.slice(0, 7)}-01` && e.date <= monthEnd(today);
    if (win === 'custom') return e.date >= range.from && e.date <= range.to;
    return true;
  };
  const list = scoped.filter(inWin);
  const count = k => scoped.filter(e => {
    if (e.done) return false;
    const dd = e.days;
    return k === 'all' || (k === 'overdue' && dd < 0) || (k === 'today' && dd === 0) || (k === 'tomorrow' && dd === 1) || (k === 'd7' && dd >= 0 && dd <= 7) || (k === 'd15' && dd >= 0 && dd <= 15)
      || (k === 'd30' && dd >= 0 && dd <= 30) || (k === 'month' && e.date >= `${today.slice(0, 7)}-01` && e.date <= monthEnd(today));
  }).length;
  const kindsHere = [...new Set(((x && x.events) || []).map(e => e.kind))];
  const cols = [{ key: 'date', label: 'Due / Date', type: 'date' }, { key: 'state', label: 'Status', type: 'text' }, { key: 'kind_name', label: 'Kind', type: 'text' }, { key: 'label', label: 'Action', type: 'text' }, { key: 'notice_no', label: 'Notice ID', type: 'text' },
    { key: 'company', label: 'Company', type: 'text' }, { key: 'dept', label: 'Department', type: 'text' }, { key: 'assigned_name', label: 'Responsible', type: 'text' }];
  const out = list.map(e => ({ ...e, kind_name: KIND[e.kind] || e.kind, state: e.done ? 'Completed' : daysText(e.days) }));
  const exp = kind => {
    if (!meta.perm.perms.export) { toast.error('Your Notice Management role does not allow exports'); return; }
    const args = { title: 'Notice Deadlines & Hearings', meta: [['Window', (WINDOWS.find(w => w[0] === win) || [])[1] + (win === 'custom' ? ` ${d8(range.from)} to ${d8(range.to)}` : '')], ['Filters', filterText(f, meta)], ['As on', d8(today)]], cols, rows: out, file: `Notice deadlines ${today}` };
    if (kind === 'xlsx') exportXlsx(args); else exportPdf(args);
  };
  if (err) return <section className="nm-card"><div className="ln-err">{err}</div></section>;
  if (!x) return <section className="nm-card"><Loading>Loading the deadlines…</Loading></section>;
  return (
    <section className="nm-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <div><h3 className="nm-h">Deadlines &amp; Hearings</h3><div className="nm-sub">Due dates follow approved extensions only. Entries also show in the Compliance Calendar tab. Reminders are recorded in the app; no email is sent.</div></div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <div role="tablist" aria-label="View" style={{ display: 'flex', gap: 4 }}>{[['list', 'List'], ['calendar', 'Calendar']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={view === k} className="nm-chip" onClick={() => setView(k)}>{l}</button>)}</div>
          <Btn kind="ghost" small onClick={() => exp('xlsx')}>Excel</Btn><Btn kind="ghost" small onClick={() => exp('pdf')}>PDF</Btn>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {WINDOWS.map(([k, l]) => <button key={k} type="button" className="nm-chip" aria-pressed={win === k} onClick={() => setWin(k)}>{l}{k !== 'custom' ? <b style={{ marginLeft: 2 }}>{count(k)}</b> : null}</button>)}
      </div>
      {win === 'custom' && <div style={{ display: 'flex', gap: 12, marginBottom: 10, flexWrap: 'wrap', maxWidth: 520 }}><DateF label="From" value={range.from} onChange={v => setRange(r => ({ ...r, from: v }))} style={{ flex: 1 }} /><DateF label="To" value={range.to} onChange={v => setRange(r => ({ ...r, to: v }))} style={{ flex: 1 }} /></div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <span style={{ fontSize: 12, color: C.muted }}>Kind:</span>
        <button type="button" className="nm-chip" aria-pressed={!kinds.length} onClick={() => setKinds([])}>All</button>
        {kindsHere.map(k => <button key={k} type="button" className="nm-chip" aria-pressed={kinds.includes(k)} onClick={() => setKinds(v => (v.includes(k) ? v.filter(y => y !== k) : [...v, k]))}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: KIND_COLOR[k] || C.lav }} />{KIND[k] || k}</button>)}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginLeft: 8 }}><input type="checkbox" checked={done} onChange={e => setDone(e.target.checked)} /> Show completed (hearings held, replies submitted, closures)</label>
      </div>
      {view === 'calendar' ? <NoticeCalendar events={scoped} today={today} onOpen={onOpen} start={win === 'custom' ? range.from : today} title="Notice calendar" />
        : list.length === 0 ? <Empty>Nothing in this window.</Empty> : (
          <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '64vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
            <table className="nm-table" style={{ minWidth: 980 }}>
              <thead><tr>{cols.map(c => <th key={c.key}>{c.label}</th>)}</tr></thead>
              <tbody>{out.map(e => (
                <tr key={e.id} onClick={() => onOpen(e.notice_id, { focus: e.kind })} style={{ cursor: 'pointer' }}>
                  <td style={{ whiteSpace: 'nowrap', fontWeight: 650 }}>{d8(e.date)}</td>
                  <td><Urg u={e.urgency}>{e.done ? 'Completed' : daysText(e.days)}</Urg></td>
                  <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: KIND_COLOR[e.kind] || C.lav }} />{e.kind_name}</span></td>
                  <td>{e.label}</td>
                  <td><button type="button" className="ln-link" onClick={ev => { ev.stopPropagation(); onOpen(e.notice_id, { focus: e.kind }); }}>{e.notice_no}</button></td>
                  <td>{e.company}</td><td>{e.dept}</td><td>{e.assigned_name || '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
    </section>
  );
}
