import React, { useEffect, useMemo, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { useNm, rs, d8, fyList, DateF, SelF, Empty, Loading, exportXlsx, exportPdf, filterText } from './nmUi';
import { EMPTY_F } from './nmFilters';

// Notice Management → Reports: the 20 reports of the brief, worked out by the server for the chosen period and the global filters
// (company, department, FY, …). Figures for an earlier date are rebuilt from the notice's dated history (orders, payments, exposure,
// closures and reopenings), so a report for last March shows last March. Rows open the notice; summary rows open the filtered register.

const MONTHS = ['04', '05', '06', '07', '08', '09', '10', '11', '12', '01', '02', '03'];
const MON = { '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr', '05': 'May', '06': 'Jun', '07': 'Jul', '08': 'Aug', '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec' };
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ym = (fy, mm) => (+mm >= 4 ? +fy.slice(0, 4) : +fy.slice(0, 4) + 1);
const PERIODS = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['half', 'Half-yearly'], ['yearly', 'Yearly'], ['fytd', 'FY to date'], ['ason', 'As on date'], ['custom', 'Custom']];
/** from / to of a period choice */
export function periodRange(p, today) {
  const fy = p.fy, y0 = +fy.slice(0, 4);
  const fyStart = `${y0}-04-01`, fyEnd = `${y0 + 1}-03-31`;
  if (p.type === 'monthly') { const y = ym(fy, p.month); return { from: `${y}-${p.month}-01`, to: `${y}-${p.month}-${String(lastDay(y, +p.month)).padStart(2, '0')}` }; }
  if (p.type === 'quarterly') { const q = +p.quarter; const m1 = MONTHS[(q - 1) * 3], m3 = MONTHS[(q - 1) * 3 + 2]; const y1 = ym(fy, m1), y3 = ym(fy, m3); return { from: `${y1}-${m1}-01`, to: `${y3}-${m3}-${String(lastDay(y3, +m3)).padStart(2, '0')}` }; }
  if (p.type === 'half') return p.half === '1' ? { from: fyStart, to: `${y0}-09-30` } : { from: `${y0}-10-01`, to: fyEnd };
  if (p.type === 'yearly') return { from: fyStart, to: fyEnd };
  if (p.type === 'fytd') return { from: fyStart, to: today < fyEnd ? today : fyEnd };
  if (p.type === 'ason') { const d = p.ason || today; const y = +d.slice(0, 4), m = +d.slice(5, 7); const s = m >= 4 ? y : y - 1; return { from: `${s}-04-01`, to: d }; }
  return { from: p.from || fyStart, to: p.to || today };
}
const DRILL = { company: r => ({ f: { companies: [r.key] } }), dept: r => ({ f: { depts: [r.key] } }), fy: r => (r.key && r.key !== '—' ? { f: { fys: [r.key] } } : null), employee: r => (r.key ? { f: { assignees: [r.key] } } : null),
  ageing: r => ({ quick: `age:${r.key}` }), movement: r => ({ quick: `month:${r.key}` }) };

function cell(c, r, onOpen) {
  const v = r[c.key];
  const type = c.type === 'mixed' ? r._type : c.type;
  if (c.type === 'notice' && r._id) return <button type="button" className="ln-link" onClick={e => { e.stopPropagation(); onOpen(r._id); }}>{v}</button>;
  if (v === null || v === undefined || v === '') return <span style={{ color: C.faint }}>—</span>;
  if (type === 'money') return rs(v);
  if (type === 'date') return d8(v);
  if (type === 'days') return <span style={{ color: v < 0 ? C.red : undefined, fontWeight: v < 0 ? 700 : undefined }}>{v}</span>;
  if (type === 'int') return Number(v).toLocaleString('en-IN');
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

export default function NoticeReports({ f, onOpen, onDrill }) {
  const { meta, toast, stamp } = useNm();
  const today = meta.today;
  const [key, setKey] = useState(() => sessionStorage.getItem('c2_nm_report') || 'cfo');
  const [p, setP] = useState({ type: 'fytd', fy: meta.fy, month: today.slice(5, 7), quarter: '1', half: '1', ason: today, from: '', to: '' });
  const [basis, setBasis] = useState('period');
  const [archived, setArchived] = useState('include');
  const [x, setX] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const range = useMemo(() => periodRange(p, today), [p, today]);
  const bad = range.from > range.to;
  useEffect(() => { sessionStorage.setItem('c2_nm_report', key); }, [key]);
  useEffect(() => {
    if (bad) return undefined;
    let live = true;
    setBusy(true); setErr('');
    setX(prev => (prev && prev.key !== key ? null : prev));                // another report: never show (or export) the previous one meanwhile
    const { from: _f, to: _t, ...rest } = f || EMPTY_F;
    nm.report(key, { ...rest, from: range.from, to: range.to, basis: key === 'cfo' ? basis : undefined, archived })
      .then(r => { if (live) setX(r); }).catch(e => { if (live) { setErr(errMsg(e)); setX(null); } }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [key, f, range.from, range.to, basis, archived, bad, stamp]);
  const set = k => v => setP(y => ({ ...y, [k]: v }));
  const title = (meta.constants.reports.find(r => r[0] === key) || [key, key])[1];
  const drill = DRILL[key];
  const exp = kind => {
    if (!meta.perm.perms.export) { toast.error('Your Notice Management role does not allow exports'); return; }
    if (!x || busy || x.key !== key) return;
    const cols = x.columns.map(c => ({ ...c, type: c.type === 'notice' ? 'text' : c.type === 'mixed' ? 'text' : c.type }));
    const fmtMixed = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, x.columns.some(c => c.key === k && c.type === 'mixed') ? (r._type === 'money' ? (kind === 'xlsx' ? Number(v) : rs(v)) : Number(v)) : v]));
    const args = { title: x.title, cols: kind === 'xlsx' ? cols.map(c => (x.columns.find(y => y.key === c.key).type === 'mixed' ? { ...c, type: 'int' } : c)) : cols, rows: x.rows.map(fmtMixed), totals: x.totals || undefined, file: `${x.title} ${x.from} to ${x.to}`,
      meta: [['Period', `${d8(x.from)} to ${d8(x.to)}${x.as_of !== x.to ? ` (position as at ${d8(x.as_of)})` : ''}`], ['Filters', filterText({ ...(f || EMPTY_F), from: '', to: '' }, meta)], ...(key === 'cfo' ? [['Basis', basis === 'period' ? 'For the period' : 'Cumulative']] : []), ...(x.note ? [['Note', x.note]] : [])] };
    if (kind === 'xlsx') exportXlsx(args); else exportPdf(args);
  };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(210px, 250px) minmax(0, 1fr)', gap: 16 }}>
      <nav aria-label="Reports" className="nm-card" style={{ padding: 8, alignSelf: 'start' }}>
        {meta.constants.reports.map(([k, l], i) => (
          <button key={k} type="button" onClick={() => setKey(k)} aria-current={key === k ? 'page' : undefined}
            style={{ display: 'flex', gap: 8, width: '100%', textAlign: 'left', border: 'none', borderRadius: 8, padding: '7px 9px', fontSize: 12.5, cursor: 'pointer', fontFamily: 'inherit', background: key === k ? C.lavSoft : 'none', color: key === k ? C.lav : C.text, fontWeight: key === k ? 700 : 500 }}>
            <span style={{ color: C.faint, width: 18, flex: 'none' }}>{i + 1}.</span><span>{l}</span>
          </button>
        ))}
      </nav>
      <section className="nm-card" style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <div><h3 className="nm-h">{title}</h3><div className="nm-sub">{x && !bad ? `${d8(x.from)} to ${d8(x.to)}${x.as_of !== x.to ? ` · position as at ${d8(x.as_of)}` : ''}` : ''} · {filterText({ ...(f || EMPTY_F), from: '', to: '' }, meta)}</div></div>
          <div style={{ display: 'flex', gap: 6 }}><Btn kind="ghost" small onClick={() => exp('xlsx')} disabled={!x || busy}>Excel</Btn><Btn kind="ghost" small onClick={() => exp('pdf')} disabled={!x || busy}>PDF</Btn></div>
        </div>
        <div className="nm-bar">
          <SelF label="Period" value={p.type} onChange={set('type')} options={PERIODS} placeholder={null} style={{ flex: '1 1 140px' }} />
          {['monthly', 'quarterly', 'half', 'yearly', 'fytd'].includes(p.type) && <SelF label="Financial Year" value={p.fy} onChange={set('fy')} options={fyList(today).map(y => [y, `FY ${y}`])} placeholder={null} style={{ flex: '1 1 130px' }} />}
          {p.type === 'monthly' && <SelF label="Month" value={p.month} onChange={set('month')} options={MONTHS.map(m => [m, `${MON[m]} ${ym(p.fy, m)}`])} placeholder={null} style={{ flex: '1 1 120px' }} />}
          {p.type === 'quarterly' && <SelF label="Quarter" value={p.quarter} onChange={set('quarter')} options={[['1', 'Q1 (Apr–Jun)'], ['2', 'Q2 (Jul–Sep)'], ['3', 'Q3 (Oct–Dec)'], ['4', 'Q4 (Jan–Mar)']]} placeholder={null} style={{ flex: '1 1 130px' }} />}
          {p.type === 'half' && <SelF label="Half" value={p.half} onChange={set('half')} options={[['1', 'H1 (Apr–Sep)'], ['2', 'H2 (Oct–Mar)']]} placeholder={null} style={{ flex: '1 1 130px' }} />}
          {p.type === 'ason' && <DateF label="As on" value={p.ason} onChange={set('ason')} style={{ flex: '1 1 150px' }} />}
          {p.type === 'custom' && <><DateF label="From" value={p.from || range.from} onChange={set('from')} style={{ flex: '1 1 150px' }} error={bad ? 'After To' : undefined} /><DateF label="To" value={p.to || range.to} onChange={set('to')} style={{ flex: '1 1 150px' }} /></>}
          {key === 'cfo' && <SelF label="Amounts" value={basis} onChange={setBasis} options={[['period', 'For the period'], ['cumulative', 'Cumulative to period end']]} placeholder={null} style={{ flex: '1 1 170px' }} />}
          <SelF label="Archived notices" value={archived} onChange={setArchived} options={[['include', 'Included'], ['exclude', 'Left out'], ['only', 'Only archived']]} placeholder={null} style={{ flex: '1 1 140px' }} />
        </div>
        {err ? <div className="ln-err" role="alert">{err}</div> : bad ? <div className="ln-err">The period starts after it ends.</div> : !x ? <Loading>Working out the report…</Loading> : (
          <>
            {x.note && <div className="ln-hint" style={{ marginBottom: 8 }}>{x.note}</div>}
            {x.rows.length === 0 ? <Empty>Nothing for this period and these filters.</Empty> : (
              <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '66vh', border: `1px solid ${C.border}`, borderRadius: 11, opacity: busy ? 0.55 : 1 }}>
                <table className="nm-table" style={{ minWidth: Math.max(720, x.columns.length * 112) }}>
                  <thead><tr>{x.columns.map((c, i) => <th key={c.key} className={['money', 'int', 'days', 'mixed'].includes(c.type) ? 'num' : i === 0 ? 'nm-stick' : undefined}>{c.label}</th>)}</tr></thead>
                  <tbody>{x.rows.map((r, ri) => {
                    const dr = drill ? drill(r) : null;
                    const click = r._id ? () => onOpen(r._id) : dr ? () => onDrill(dr) : null;
                    return (
                      <tr key={r._id ? `${r._id}-${ri}` : r.key || ri} onClick={click || undefined} style={{ cursor: click ? 'pointer' : undefined }} title={dr ? 'Open these notices in the register' : undefined}>
                        {x.columns.map((c, i) => <td key={c.key} className={['money', 'int', 'days', 'mixed'].includes(c.type) ? 'num' : i === 0 ? 'nm-stick' : undefined} style={key === 'cfo' && ['closing', 'outstanding'].includes(r.key) ? { fontWeight: 750 } : undefined}>{cell(c, r, onOpen)}</td>)}
                      </tr>
                    );
                  })}</tbody>
                  {x.totals && <tfoot><tr>{x.columns.map((c, i) => <td key={c.key} className={['money', 'int', 'days'].includes(c.type) ? 'num' : i === 0 ? 'nm-stick' : undefined}>{x.totals[c.key] === undefined ? (i === 0 ? 'Total' : '') : c.type === 'money' ? rs(x.totals[c.key]) : c.type === 'int' ? Number(x.totals[c.key]).toLocaleString('en-IN') : x.totals[c.key]}</td>)}</tr></tfoot>}
                </table>
              </div>
            )}
            {drill && x.rows.length > 0 && <div className="ln-hint" style={{ marginTop: 6 }}>Click a row to open those notices in the Notice Register.</div>}
          </>
        )}
      </section>
    </div>
  );
}
