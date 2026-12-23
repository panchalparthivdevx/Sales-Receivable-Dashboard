import React, { useMemo, useState } from 'react';
import { C, Btn } from './ui';
import { d8, Urg, KIND, KIND_COLOR, addDays, Empty } from './nmUi';

// Notice Management → a calendar of notice events (reply due dates, internal targets, hearings, payment and appeal deadlines, document
// submissions, follow-ups, approvals; held hearings, submitted replies and closures in green / grey). Month, week, day and agenda views.
// events: [{ id, date, kind, label, urgency, days, done, notice_id, notice_no, company, dept, assigned_name }]

const URG_BAR = { overdue: '#B42318', soon: '#C4320A', week: '#E2A600', upcoming: '#175CD3', done: '#067647', closed: '#98A0B8' };
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthTitle = iso => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const dayTitle = iso => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
const mondayOf = iso => { const d = new Date(`${iso}T00:00:00Z`); return addDays(iso, -((d.getUTCDay() + 6) % 7)); };
const firstOf = iso => `${iso.slice(0, 7)}-01`;
const addMonths = (iso, n) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1 + n; const t = new Date(Date.UTC(y, m, 1)); return t.toISOString().slice(0, 10); };

function Chip({ e, onOpen, wide }) {
  const bar = URG_BAR[e.urgency] || C.lav;
  return (
    <button type="button" onClick={() => onOpen(e.notice_id, { focus: e.kind })} title={`${KIND[e.kind] || e.kind}: ${e.label}\n${e.notice_no} · ${e.company} · ${e.dept}${e.assigned_name ? ` · ${e.assigned_name}` : ''}`}
      style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', borderLeft: `3px solid ${bar}`, background: e.done ? '#F3FBF6' : '#F8F9FC', borderRadius: 4, padding: wide ? '5px 7px' : '2px 5px', marginBottom: 3, fontSize: wide ? 12.5 : 11, cursor: 'pointer', fontFamily: 'inherit', color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: e.done && e.kind !== 'hearing' ? 'none' : undefined }}>
      <span aria-hidden="true" style={{ display: 'inline-block', width: 6, height: 6, borderRadius: 6, background: KIND_COLOR[e.kind] || C.lav, marginRight: 5, verticalAlign: 'middle' }} />
      {wide ? <><b>{e.label}</b> · {e.notice_no} · {e.company}</> : <>{(KIND[e.kind] || e.kind).split(' ')[0]} · {e.notice_no.split('/').slice(-3).join('/')}</>}
    </button>
  );
}

export default function NoticeCalendar({ events, today, onOpen, view: view0 = 'month', start, title, right }) {
  const [view, setView] = useState(view0);
  const [cursor, setCursor] = useState(start || today);
  const byDay = useMemo(() => { const m = new Map(); for (const e of events || []) { if (!m.has(e.date)) m.set(e.date, []); m.get(e.date).push(e); } return m; }, [events]);
  const move = n => setCursor(c => (view === 'month' ? addMonths(c, n) : view === 'week' ? addDays(c, 7 * n) : view === 'day' ? addDays(c, n) : addDays(c, 30 * n)));
  let body;
  if (view === 'month') {
    const first = firstOf(cursor);
    const s = mondayOf(first);
    const days = Array.from({ length: 42 }, (_, i) => addDays(s, i));
    body = (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }} role="grid" aria-label={monthTitle(cursor)}>
        {DOW.map(d => <div key={d} style={{ fontSize: 10.5, fontWeight: 700, color: C.muted, textAlign: 'center', textTransform: 'uppercase' }}>{d}</div>)}
        {days.map(k => {
          const list = byDay.get(k) || []; const inMonth = k.slice(0, 7) === cursor.slice(0, 7);
          return (
            <div key={k} role="gridcell" aria-label={`${d8(k)}: ${list.length} event(s)`} style={{ minHeight: 96, background: inMonth ? '#fff' : '#FAFBFD', border: `1px solid ${k === today ? C.lav : C.line}`, borderRadius: 8, padding: 4, minWidth: 0 }}>
              <button type="button" onClick={() => { setCursor(k); setView('day'); }} style={{ border: 'none', background: k === today ? C.lav : 'none', color: k === today ? '#fff' : inMonth ? C.muted : C.faint, borderRadius: 999, fontSize: 11, fontWeight: 700, padding: '0 6px', cursor: 'pointer', fontFamily: 'inherit' }}>{+k.slice(8, 10)}</button>
              {list.slice(0, 3).map(e => <Chip key={e.id} e={e} onOpen={onOpen} />)}
              {list.length > 3 && <button type="button" onClick={() => { setCursor(k); setView('day'); }} style={{ border: 'none', background: 'none', color: C.lav, fontSize: 11, cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}>+{list.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    );
  } else if (view === 'week') {
    const s = mondayOf(cursor);
    body = (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 6 }}>
        {Array.from({ length: 7 }, (_, i) => addDays(s, i)).map(k => { const list = byDay.get(k) || []; return (
          <div key={k} style={{ background: '#fff', border: `1px solid ${k === today ? C.lav : C.line}`, borderRadius: 10, padding: 6, minHeight: 170, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: k === today ? C.lav : C.navy, marginBottom: 5 }}>{new Date(`${k}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}</div>
            {list.length ? list.map(e => <Chip key={e.id} e={e} onOpen={onOpen} />) : <div style={{ fontSize: 11.5, color: C.faint }}>Nothing</div>}
          </div>); })}
      </div>
    );
  } else if (view === 'day') {
    const list = byDay.get(cursor) || [];
    body = list.length ? list.map(e => <Chip key={e.id} e={e} onOpen={onOpen} wide />) : <Empty>Nothing on {d8(cursor)}.</Empty>;
  } else {
    const to = addDays(cursor, 30);
    const keys = [...byDay.keys()].filter(k => k >= cursor && k <= to).sort();
    body = keys.length ? keys.map(k => (
      <div key={k} style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: k === today ? C.lav : C.navy, marginBottom: 5 }}>{dayTitle(k)}{k === today ? ' — today' : ''}</div>
        {byDay.get(k).map(e => (
          <button key={e.id} type="button" onClick={() => onOpen(e.notice_id, { focus: e.kind })} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'center', width: '100%', textAlign: 'left', border: `1px solid ${C.line}`, borderLeft: `4px solid ${URG_BAR[e.urgency] || C.lav}`, background: '#fff', borderRadius: 8, padding: '7px 10px', marginBottom: 5, cursor: 'pointer', fontFamily: 'inherit' }}>
            <span style={{ minWidth: 0 }}><b style={{ fontSize: 13, color: C.text }}>{e.label}</b><span style={{ display: 'block', fontSize: 11.5, color: C.muted }}>{KIND[e.kind] || e.kind} · {e.notice_no} · {e.company} · {e.dept}{e.assigned_name ? ` · ${e.assigned_name}` : ''}</span></span>
            <Urg u={e.urgency}>{e.done ? (e.urgency === 'closed' ? 'Closed' : 'Done') : e.days < 0 ? `${-e.days}d overdue` : e.days === 0 ? 'Today' : `in ${e.days}d`}</Urg>
          </button>
        ))}
      </div>
    )) : <Empty>Nothing between {d8(cursor)} and {d8(to)}.</Empty>;
  }
  const head = view === 'month' ? monthTitle(cursor) : view === 'week' ? `Week of ${d8(mondayOf(cursor))}` : view === 'day' ? dayTitle(cursor) : `30 days from ${d8(cursor)}`;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <div><h3 className="nm-h">{title ? `${title} — ` : ''}{head}</h3></div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {right}
          <div role="tablist" aria-label="Calendar view" style={{ display: 'flex', gap: 4 }}>
            {[['month', 'Month'], ['week', 'Week'], ['day', 'Day'], ['agenda', 'Agenda']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={view === k} className="nm-chip" onClick={() => setView(k)}>{l}</button>)}
          </div>
          <Btn kind="ghost" small onClick={() => move(-1)} aria-label="Previous">‹</Btn>
          <Btn kind="ghost" small onClick={() => setCursor(today)}>Today</Btn>
          <Btn kind="ghost" small onClick={() => move(1)} aria-label="Next">›</Btn>
        </div>
      </div>
      {body}
      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 10, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>Colour:</span>{['overdue', 'soon', 'week', 'upcoming', 'done', 'closed'].map(u => <Urg key={u} u={u} />)}
        <span style={{ marginLeft: 6 }}>Due dates are the dates entered from the notice / order (after approved extensions) — never moved for holidays.</span>
      </div>
    </div>
  );
}
