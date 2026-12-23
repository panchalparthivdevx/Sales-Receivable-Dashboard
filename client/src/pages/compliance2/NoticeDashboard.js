import React, { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, LineChart, Line, Legend } from 'recharts';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { compact } from './ui2';
import { useNm, rs, d8, Urg, KIND, Loading, Empty } from './nmUi';
import { FilterBar } from './nmFilters';

// Notice Management → Dashboard: 14 KPI cards (each opens the register filtered), Priority Actions (most urgent first) and the charts.
// Figures come from the server (/nm/dashboard) for the global filters; nothing here is a fixed or sample number.

// categorical slots in a fixed order (validated default palette); a department keeps its colour on every chart
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const ONE = '#7865D6';
const TONE = { navy: '#1B2452', lav: '#6656D6', teal: '#0E8C7F', red: '#B42318', amber: '#B54708', blue: '#175CD3', green: '#067647' };
const axis = { fontSize: 11, fill: '#5F6680' };
const num = n => Number(n || 0).toLocaleString('en-IN');

function ChartCard({ title, sub, children, table, empty }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className="nm-card" style={{ marginBottom: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start', marginBottom: 10 }}>
        <div><h3 className="nm-h">{title}</h3>{sub && <div className="nm-sub">{sub}</div>}</div>
        {!empty && <button type="button" className="nm-chip" aria-pressed={asTable} onClick={() => setAsTable(t => !t)}>{asTable ? 'Chart' : 'Table'}</button>}
      </div>
      {empty ? <Empty pad={34}>No notices for this selection.</Empty> : asTable ? table : children}
    </section>
  );
}
const MiniTable = ({ head, rows, numeric = [] }) => (
  <div className="c2-scroll" style={{ maxHeight: 260, overflow: 'auto' }}>
    <table className="nm-table"><thead><tr>{head.map((h, i) => <th key={h} className={numeric.includes(i) ? 'num' : undefined}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={numeric.includes(j) ? 'num' : undefined}>{c}</td>)}</tr>)}</tbody></table>
  </div>
);
const Tip = ({ active, payload, label, money, unit }) => {
  if (!active || !payload || !payload.length) return null;
  return (
    <div style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 8, padding: '8px 10px', fontSize: 12, boxShadow: '0 8px 20px rgba(16,24,40,0.14)' }}>
      {label !== undefined && <div style={{ fontWeight: 700, marginBottom: 4, color: C.text }}>{label}</div>}
      {payload.map(p => <div key={p.dataKey || p.name} style={{ display: 'flex', gap: 8, alignItems: 'center', color: C.text }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: p.color || p.payload.fill }} />{p.name}: <b>{money ? rs(p.value) : `${num(p.value)}${unit || ''}`}</b>{p.payload && p.payload.pct !== undefined && !money ? <span style={{ color: C.muted }}>({p.payload.pct}%)</span> : null}</div>)}
    </div>
  );
};

/** Donut with its legend (name, count, %) beside it; a slice / legend row opens the register filtered */
function Donut({ data, colorOf, onPick, total }) {
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
      <div style={{ width: 200, height: 200, position: 'relative', flex: 'none' }} role="img" aria-label={data.map(d => `${d.label} ${d.count} (${d.pct}%)`).join('; ')}>
        <ResponsiveContainer>
          <PieChart>
            <Pie data={data} dataKey="count" nameKey="label" innerRadius={58} outerRadius={92} paddingAngle={1.5} stroke="#fff" strokeWidth={2} isAnimationActive={false} onClick={d => onPick && onPick(d.key || (d.payload && d.payload.key))} cursor={onPick ? 'pointer' : undefined}>
              {data.map(d => <Cell key={d.key} fill={colorOf(d)} />)}
            </Pie>
            <Tooltip content={<Tip />} />
          </PieChart>
        </ResponsiveContainer>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
          <div style={{ fontSize: 24, fontWeight: 800, color: C.navy }}>{num(total)}</div><div style={{ fontSize: 11, color: C.muted }}>notices</div>
        </div>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, flex: '1 1 180px', minWidth: 0 }}>
        {data.map(d => (
          <li key={d.key}>
            <button type="button" onClick={() => onPick && onPick(d.key)} style={{ display: 'grid', gridTemplateColumns: '12px 1fr auto auto', gap: 8, alignItems: 'center', width: '100%', border: 'none', background: 'none', padding: '5px 4px', borderRadius: 6, cursor: onPick ? 'pointer' : 'default', fontFamily: 'inherit', fontSize: 12.5, color: C.text, textAlign: 'left' }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: colorOf(d) }} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.label}</span>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>{num(d.count)}</b><span style={{ color: C.muted, fontSize: 11.5, minWidth: 42, textAlign: 'right' }}>{d.pct}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function NoticeDashboard({ rows, f, setF, onDrill, onOpen }) {
  const { meta, stamp } = useNm();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [paFilter, setPaFilter] = useState('all');
  useEffect(() => {
    let live = true;
    setBusy(true); setErr('');
    nm.dashboard(f).then(r => { if (live) setData(r); }).catch(e => { if (live) setErr(errMsg(e)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [f, stamp]);
  const deptColor = useMemo(() => {
    const ids = meta.settings.masters.departments.map(d => d.id);
    return d => SERIES[Math.max(0, ids.indexOf(d.key)) % SERIES.length];
  }, [meta]);
  const statusColor = useMemo(() => {
    const ids = meta.settings.masters.statuses.map(s => s.id);
    const pal = ['#6656D6', '#0E8C7F', '#175CD3', '#B54708', '#9E2A6B', '#0E7090', '#5543B2', '#475467'];
    return d => (d.key === 'closed' ? '#067647' : d.key === 'new' ? '#00b894' : pal[Math.max(0, ids.indexOf(d.key)) % pal.length]);
  }, [meta]);
  if (err) return <div className="ln-err" role="alert" style={{ marginBottom: 12 }}>{err}</div>;
  if (!data) return <Loading>Working out the dashboard…</Loading>;
  const ch = data.charts;
  const drill = patch => onDrill(patch);
  const pa = data.priority.filter(a => paFilter === 'all' || a.urgency === paFilter || (paFilter === 'today' && a.days === 0));
  const paCount = u => data.priority.filter(a => a.urgency === u).length;
  return (
    <div style={{ opacity: busy ? 0.6 : 1, transition: 'opacity .15s' }}>
      <FilterBar meta={meta} rows={rows} f={f} setF={setF} />
      {data.filtered && <div className="nm-sub" style={{ margin: '-6px 0 12px' }}>{data.count} notice{data.count === 1 ? '' : 's'} match the filters. Archived notices are left out of the dashboard.</div>}
      <div className="nm-kpis" role="list" aria-label="Key figures">
        {data.kpis.map(k => (
          <button key={k.id} role="listitem" type="button" className="nm-kpi" style={{ '--tone': TONE[k.tone] || C.navy }} onClick={() => drill({ quick: k.id === 'all' ? '' : k.id })} title="Open the Notice Register with these notices">
            <div style={{ fontSize: 10.5, fontWeight: 750, color: C.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{k.label}</div>
            <div style={{ fontSize: k.money ? 19 : 26, fontWeight: 800, color: TONE[k.tone] || C.navy, margin: '6px 0 3px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{k.money ? rs(k.value) : num(k.value)}</div>
            <div style={{ fontSize: 11.5, color: C.muted, lineHeight: 1.35 }}>{k.sub}</div>
          </button>
        ))}
      </div>

      <div className="nm-two" style={{ marginBottom: 16, gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)' }}>
        <section className="nm-card" style={{ marginBottom: 0 }} aria-labelledby="nm-pa-h">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
            <div><h3 id="nm-pa-h" className="nm-h">Priority Actions</h3><div className="nm-sub">Replies, hearings, approvals, payments and appeals still open — most urgent first. Click one to open the notice.</div></div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }} role="group" aria-label="Show">
            {[['all', `All (${data.priority.length})`], ['overdue', `Overdue (${paCount('overdue')})`], ['soon', `Today – 3 days (${paCount('soon')})`], ['week', `4–7 days (${paCount('week')})`], ['upcoming', `Upcoming (${paCount('upcoming')})`]].map(([k, l]) => (
              <button key={k} type="button" className="nm-chip" aria-pressed={paFilter === k} onClick={() => setPaFilter(k)}>{l}</button>
            ))}
          </div>
          <div className="c2-scroll" style={{ maxHeight: 430, overflow: 'auto' }}>
            {pa.length === 0 ? <Empty>No open action{paFilter === 'all' ? '' : ' in this group'}.</Empty> : pa.slice(0, 150).map(a => (
              <button key={`${a.notice_id}|${a.key}`} type="button" onClick={() => onOpen(a.notice_id, { focus: a.kind })}
                style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 10, alignItems: 'center', width: '100%', textAlign: 'left', border: `1px solid ${C.line}`, borderLeft: `4px solid ${{ overdue: '#B42318', soon: '#C4320A', week: '#E2A600', upcoming: '#175CD3' }[a.urgency] || '#98A0B8'}`, background: '#fff', borderRadius: 9, padding: '8px 10px', marginBottom: 6, cursor: 'pointer', fontFamily: 'inherit' }}>
                <Urg u={a.urgency}>{a.days < 0 ? `${-a.days}d overdue` : a.days === 0 ? 'Today' : `in ${a.days}d`}</Urg>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 13, color: C.text, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.label}</span>
                  <span style={{ display: 'block', fontSize: 11.5, color: C.muted }}>{a.notice_no} · {a.company} · {a.dept}{a.assigned_name ? ` · ${a.assigned_name}` : ''}</span>
                </span>
                <span style={{ textAlign: 'right', fontSize: 11.5, color: C.muted, whiteSpace: 'nowrap' }}>{KIND[a.kind] || a.kind}<br /><b style={{ color: C.text }}>{d8(a.due)}</b></span>
              </button>
            ))}
            {pa.length > 150 && <div className="nm-sub" style={{ textAlign: 'center' }}>Showing the 150 most urgent of {pa.length} — the Deadlines & Hearings tab lists all of them.</div>}
          </div>
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {['overdue', 'soon', 'week', 'upcoming', 'done', 'closed'].map(u => <Urg key={u} u={u} />)}
          </div>
        </section>
        <ChartCard title="Department-wise Notice Distribution" sub="Count and share of notices; click a department to open them" empty={!ch.by_dept.length}
          table={<MiniTable head={['Department', 'Notices', '%']} numeric={[1, 2]} rows={ch.by_dept.map(d => [d.label, num(d.count), `${d.pct}%`])} />}>
          <Donut data={ch.by_dept} colorOf={deptColor} total={ch.by_dept.reduce((s, d) => s + d.count, 0)} onPick={k => drill({ f: { depts: [k] } })} />
        </ChartCard>
      </div>

      <div className="nm-two" style={{ marginBottom: 16 }}>
        <ChartCard title="Company-wise Notice Distribution" sub="All notices and the open ones, per company" empty={!ch.by_company.length}
          table={<MiniTable head={['Company', 'Notices', 'Open', '%']} numeric={[1, 2, 3]} rows={ch.by_company.map(d => [d.label, num(d.count), num(d.open), `${d.pct}%`])} />}>
          <div style={{ width: '100%', height: Math.max(180, ch.by_company.length * 46 + 40) }}>
            <ResponsiveContainer>
              <BarChart data={ch.by_company} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 4 }} barGap={2}>
                <CartesianGrid stroke="#EEF0F6" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={axis} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="label" tick={axis} axisLine={false} tickLine={false} width={90} />
                <Tooltip content={<Tip />} cursor={{ fill: '#F3F0FC' }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="count" name="All notices" fill={SERIES[0]} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false} cursor="pointer" onClick={d => drill({ f: { companies: [d.key] } })} />
                <Bar dataKey="open" name="Open" fill={SERIES[1]} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false} cursor="pointer" onClick={d => drill({ f: { companies: [d.key] }, quick: 'open' })} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
        <ChartCard title="Notice Status Distribution" sub="Case status of every notice (Closed includes notices closed and not reopened)" empty={!ch.by_status.length}
          table={<MiniTable head={['Status', 'Notices', '%']} numeric={[1, 2]} rows={ch.by_status.map(d => [d.label, num(d.count), `${d.pct}%`])} />}>
          <Donut data={ch.by_status} colorOf={statusColor} total={ch.by_status.reduce((s, d) => s + d.count, 0)} onPick={k => drill(k === 'closed' ? { quick: 'closed' } : { f: { statuses: [k] } })} />
        </ChartCard>
      </div>

      <div className="nm-two" style={{ marginBottom: 16 }}>
        <ChartCard title="Monthly Notices Received vs Closed" sub="Last 12 months (received by Received Date, closed by Closure Date)" empty={!ch.monthly.some(m => m.received || m.closed)}
          table={<MiniTable head={['Month', 'Received', 'Closed']} numeric={[1, 2]} rows={ch.monthly.map(m => [m.label, num(m.received), num(m.closed)])} />}>
          <div style={{ width: '100%', height: 250 }}>
            <ResponsiveContainer>
              <LineChart data={ch.monthly} margin={{ top: 10, right: 16, left: 0, bottom: 0 }} onClick={e => { if (e && e.activeLabel) { const m = ch.monthly.find(x => x.label === e.activeLabel); if (m) drill({ quick: `month:${m.key}` }); } }}>
                <CartesianGrid stroke="#EEF0F6" vertical={false} />
                <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={axis} axisLine={false} tickLine={false} width={34} />
                <Tooltip content={<Tip />} cursor={{ stroke: '#C9BFEE', strokeWidth: 1 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="received" name="Received" stroke={SERIES[0]} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 5 }} isAnimationActive={false} />
                <Line type="monotone" dataKey="closed" name="Closed" stroke={SERIES[1]} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 5 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
        <ChartCard title="Department-wise Outstanding Demand" sub="Current balance after orders, appeals and payments (a stay does not reduce it)" empty={!ch.outstanding_by_dept.length}
          table={<MiniTable head={['Department', 'Notices', 'Outstanding']} numeric={[1, 2]} rows={ch.outstanding_by_dept.map(d => [d.label, num(d.count), rs(d.amount)])} />}>
          <div style={{ width: '100%', height: Math.max(180, ch.outstanding_by_dept.length * 40 + 30) }}>
            <ResponsiveContainer>
              <BarChart data={ch.outstanding_by_dept} layout="vertical" margin={{ top: 4, right: 30, left: 8, bottom: 4 }}>
                <CartesianGrid stroke="#EEF0F6" horizontal={false} />
                <XAxis type="number" tickFormatter={compact} tick={axis} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="label" tick={axis} axisLine={false} tickLine={false} width={96} />
                <Tooltip content={<Tip money />} cursor={{ fill: '#F3F0FC' }} />
                <Bar dataKey="amount" name="Outstanding" radius={[0, 4, 4, 0]} maxBarSize={20} isAnimationActive={false} cursor="pointer" onClick={d => drill({ f: { depts: [d.key] }, quick: 'outstanding' })}>
                  {ch.outstanding_by_dept.map(d => <Cell key={d.key} fill={deptColor(d)} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
      </div>

      <div className="nm-three" style={{ marginBottom: 16 }}>
        <ChartCard title="Financial Year-wise Demand" sub="By the (first) year the notice concerns" empty={!ch.fy_demand.length}
          table={<MiniTable head={['Year', 'Notices', 'Raised', 'Dropped', 'Paid', 'Outstanding']} numeric={[1, 2, 3, 4, 5]} rows={ch.fy_demand.map(d => [d.label, num(d.count), rs(d.raised), rs(d.dropped), rs(d.paid), rs(d.outstanding)])} />}>
          <div style={{ width: '100%', height: 250 }}>
            <ResponsiveContainer>
              <BarChart data={ch.fy_demand} margin={{ top: 10, right: 8, left: 0, bottom: 0 }} barGap={2}>
                <CartesianGrid stroke="#EEF0F6" vertical={false} />
                <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={compact} tick={axis} axisLine={false} tickLine={false} width={58} />
                <Tooltip content={<Tip money />} cursor={{ fill: '#F3F0FC' }} />
                <Legend wrapperStyle={{ fontSize: 11.5 }} />
                {[['raised', 'Raised'], ['dropped', 'Dropped'], ['paid', 'Paid'], ['outstanding', 'Outstanding']].map(([k, l], i) => (
                  <Bar key={k} dataKey={k} name={l} fill={SERIES[i]} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} cursor="pointer" onClick={d => { if (d.key !== '—') drill({ f: { fys: [d.key] } }); }} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
        <ChartCard title="Notice Ageing (open notices)" sub="Days since the Received Date" empty={!ch.ageing.some(a => a.count)}
          table={<MiniTable head={['Age', 'Open notices', 'Outstanding']} numeric={[1, 2]} rows={ch.ageing.map(a => [a.label, num(a.count), rs(a.amount)])} />}>
          <div style={{ width: '100%', height: 250 }}>
            <ResponsiveContainer>
              <BarChart data={ch.ageing} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#EEF0F6" vertical={false} />
                <XAxis dataKey="label" tick={{ ...axis, fontSize: 10 }} axisLine={false} tickLine={false} interval={0} />
                <YAxis allowDecimals={false} tick={axis} axisLine={false} tickLine={false} width={30} />
                <Tooltip content={({ active, payload, label }) => (active && payload && payload.length ? <div style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 8, padding: '8px 10px', fontSize: 12 }}><b>{label}</b><div>{num(payload[0].payload.count)} open notice(s)</div><div>Outstanding {rs(payload[0].payload.amount)}</div></div> : null)} cursor={{ fill: '#F3F0FC' }} />
                <Bar dataKey="count" name="Open notices" fill={ONE} radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false} cursor="pointer" onClick={d => drill({ quick: `age:${d.key}` })} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
        <ChartCard title="Responsible Person-wise Pending" sub="Open notices per assigned person, and how many have an overdue action" empty={!ch.responsible.length}
          table={<MiniTable head={['Person', 'Open', 'With overdue action', '%']} numeric={[1, 2, 3]} rows={ch.responsible.map(d => [d.label, num(d.count), num(d.overdue), `${d.pct}%`])} />}>
          <div style={{ width: '100%', height: Math.max(220, ch.responsible.length * 42 + 40) }}>
            <ResponsiveContainer>
              <BarChart data={ch.responsible} layout="vertical" margin={{ top: 4, right: 20, left: 4, bottom: 4 }} barGap={2}>
                <CartesianGrid stroke="#EEF0F6" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={axis} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="label" tick={axis} axisLine={false} tickLine={false} width={104} />
                <Tooltip content={<Tip />} cursor={{ fill: '#F3F0FC' }} />
                <Legend wrapperStyle={{ fontSize: 11.5 }} />
                <Bar dataKey="count" name="Open" fill={SERIES[0]} radius={[0, 4, 4, 0]} maxBarSize={14} isAnimationActive={false} cursor="pointer" onClick={d => drill({ f: { assignees: [d.key] }, quick: 'open' })} />
                <Bar dataKey="overdue" name="With overdue action" fill={SERIES[1]} radius={[0, 4, 4, 0]} maxBarSize={14} isAnimationActive={false} cursor="pointer" onClick={d => drill({ f: { assignees: [d.key] }, quick: 'overdue_any' })} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
      </div>
      <div className="nm-sub" style={{ textAlign: 'right' }}>Figures as on {d8(data.today)} (India time). <Btn kind="ghost" small onClick={() => setF(x => ({ ...x }))}>Refresh</Btn></div>
    </div>
  );
}
