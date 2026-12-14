import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Users, IndianRupee, RefreshCw, ChevronDown, ChevronRight, Search, Lock } from 'lucide-react';
import { api } from '../utils/api';
import {
  personKeyFn, deptResolver, buildYearComparison, buildMovement, buildIncrements, incSummary, INC_BANDS, monthName,
} from '../utils/payrollCompare';

// ── Constants ──────────────────────────────────────────────────────────────────
const COMPANIES = ['Dev Accelerator Limited', 'Neddle And Thread Designs LLP', 'Saasjoy Solutions Pvt Ltd', 'Eezily Network Pvt Ltd'];
const CO_SHORT  = {
  'Dev Accelerator Limited': 'DevX',
  'Neddle And Thread Designs LLP': 'Neddle',
  'Saasjoy Solutions Pvt Ltd': 'Saasjoy',
  'Eezily Network Pvt Ltd': 'Eezily',
};
const MONTH_LABELS = { '01':'Jan','02':'Feb','03':'Mar','04':'Apr','05':'May','06':'Jun','07':'Jul','08':'Aug','09':'Sep','10':'Oct','11':'Nov','12':'Dec' };

function monthLabel(key) {
  if (!key) return '';
  const [y, m] = key.split('-');
  return `${MONTH_LABELS[m] || m} ${y}`;
}

function fyOf(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return m >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
}

function quarterOf(monthKey) {
  const m = parseInt(monthKey.split('-')[1]);
  if (m >= 4 && m <= 6)  return 'Q1';
  if (m >= 7 && m <= 9)  return 'Q2';
  if (m >= 10 && m <= 12) return 'Q3';
  return 'Q4';
}

const INR = n => typeof n === 'number' && n > 0
  ? `₹${Math.round(n).toLocaleString('en-IN')}` : '—';

// ── Shared styles ──────────────────────────────────────────────────────────────
const card = { background: '#FFFFFF', borderRadius: 12, border: '1px solid #DFE7E3', overflow: 'hidden' };
const thSt = { padding: '0.55rem 0.85rem', color: '#9BA8B0', fontWeight: 600, fontSize: '0.7rem',
               textTransform: 'uppercase', letterSpacing: '0.04em', background: '#F9F9F9',
               borderBottom: '1px solid #DFE7E3', whiteSpace: 'nowrap' };
const tdSt = { padding: '0.65rem 0.85rem', borderBottom: '1px solid #DFE7E3', whiteSpace: 'nowrap' };
const numTd = { ...tdSt, textAlign: 'right' };
const totalTd = { ...numTd, fontWeight: 700, color: '#18191B' };

// ── Section wrapper with collapse ─────────────────────────────────────────────
function Section({ title, sub, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ ...card, marginBottom: '1.25rem' }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                 padding: '1rem 1.25rem', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}>
        <div>
          <div style={{ color: '#18191B', fontWeight: 700, fontSize: '0.95rem' }}>{title}</div>
          {sub && <div style={{ color: '#5D6C7B', fontSize: '0.75rem', marginTop: 2 }}>{sub}</div>}
        </div>
        {open ? <ChevronDown size={16} color="#5D6C7B" /> : <ChevronRight size={16} color="#5D6C7B" />}
      </button>
      {open && <div style={{ borderTop: '1px solid #DFE7E3' }}>{children}</div>}
    </div>
  );
}

// ── KPI Card ──────────────────────────────────────────────────────────────────
function KCard({ label, value, sub, icon: Icon, color }) {
  return (
    <div style={{ ...card, padding: '1.25rem', flex: 1 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          <div style={{ color: '#5D6C7B', fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>{label}</div>
          <div style={{ color: '#18191B', fontSize: '1.6rem', fontWeight: 700, lineHeight: 1.2 }}>{value}</div>
          {sub && <div style={{ color: '#5D6C7B', fontSize: '0.76rem', marginTop: 4 }}>{sub}</div>}
        </div>
        <div style={{ background: `${color}22`, borderRadius: 10, padding: '0.5rem' }}>
          <Icon size={20} color={color} />
        </div>
      </div>
    </div>
  );
}

// ── Scrollable table wrapper ───────────────────────────────────────────────────
const TblWrap = ({ children }) => (
  <div style={{ overflowX: 'auto' }}>
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>{children}</table>
  </div>
);

// ── Dept count helper (pure) — company-list-agnostic, derives columns from data ─
function deptCountsForMonth(scopedAllRows, month) {
  const src = month ? scopedAllRows.filter(r => r.month === month) : scopedAllRows;
  const dMap = {};
  src.forEach(r => {
    // FY 2025-26 sheet leaves Department blank on some rows (all of Saasjoy) — keep
    // them on their own line so this report's totals still equal the headcount
    const dept = r.department || 'Department not given';
    if (!dMap[dept]) dMap[dept] = { _all: new Set(), _byCo: {} };
    const id = `${r.company}|${r.emp_number || r.emp_name}`;
    if (!dMap[dept]._byCo[r.company]) dMap[dept]._byCo[r.company] = new Set();
    dMap[dept]._byCo[r.company].add(id);
    dMap[dept]._all.add(id);
  });
  const result = {};
  Object.entries(dMap).forEach(([dept, d]) => {
    result[dept] = { Total: d._all.size };
    Object.entries(d._byCo).forEach(([co, set]) => { result[dept][co] = set.size; });
  });
  return result;
}

// ── Global company multi-select chips ──────────────────────────────────────────
function CompanyMultiSelect({ selected, onChange }) {
  const allSelected = selected.length === COMPANIES.length;
  const toggle = c => {
    if (selected.includes(c)) {
      const next = selected.filter(x => x !== c);
      onChange(next.length ? next : COMPANIES); // never allow an empty selection
    } else {
      onChange([...selected, c]);
    }
  };
  const chip = active => ({
    background: active ? '#1C4942' : '#F9F9F9', color: active ? '#fff' : '#5D6C7B',
    border: '1px solid', borderColor: active ? '#1C4942' : '#DFE7E3',
    borderRadius: 6, padding: '0.35rem 0.7rem', fontSize: '0.75rem', cursor: 'pointer', fontWeight: 600,
  });
  return (
    <>
      <button onClick={() => onChange(COMPANIES)} style={chip(allSelected)}>All Companies</button>
      {COMPANIES.map(c => (
        <button key={c} onClick={() => toggle(c)} style={chip(!allSelected && selected.includes(c))}>
          {CO_SHORT[c]}
        </button>
      ))}
    </>
  );
}

// ── Generic multi-select dropdown (checkbox list) — used where the option set
// is too long for chips (months, categories, etc.) ────────────────────────────
function MultiSelectDropdown({ label, options, selected, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    function onDocClick(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const allSelected = options.length > 0 && selected.length === options.length;
  const toggle = v => {
    if (selected.includes(v)) {
      const next = selected.filter(x => x !== v);
      onChange(next.length ? next : options.map(o => o.v));
    } else {
      onChange([...selected, v]);
    }
  };

  const summary = options.length === 0 ? '—'
    : allSelected ? 'All'
    : selected.length === 1 ? (options.find(o => o.v === selected[0])?.l || selected[0])
    : `${selected.length} selected`;

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" onClick={() => setOpen(o => !o)}
        style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.65rem', fontSize: '0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ color: '#5D6C7B' }}>{label}:</span> {summary}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 30, background: '#FFFFFF', border: '1px solid #DFE7E3', borderRadius: 8, padding: '0.4rem', minWidth: 190, maxHeight: 260, overflowY: 'auto', boxShadow: '0 10px 30px rgba(0,0,0,0.15)' }}>
          <button type="button" onClick={() => onChange(options.map(o => o.v))}
            style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', color: '#1C4942', fontSize: '0.75rem', fontWeight: 600, padding: '0.3rem 0.4rem', cursor: 'pointer', borderBottom: '1px solid #DFE7E3', marginBottom: 4 }}>
            Select All
          </button>
          {options.map(o => (
            <label key={o.v} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0.28rem 0.4rem', fontSize: '0.78rem', color: '#18191B', cursor: 'pointer', borderRadius: 4 }}>
              <input type="checkbox" checked={selected.includes(o.v)} onChange={() => toggle(o.v)} />
              {o.l}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Reports 11 & 12 — previous FY vs latest FY (calculations: utils/payrollCompare.js)
// ══════════════════════════════════════════════════════════════════════════════
const PREV_C = '#1C4942', PREV_BG = '#EAF4EF';                // previous-FY columns
const CUR_C  = '#15803D', CUR_BG  = 'rgba(21,128,61,0.06)';   // latest-FY columns

const pctOf = (a, b) => (a > 0 ? ((b - a) / a) * 100 : null);
const fmtNum = (n, digits = 0) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtPct = (p, digits = 1) => (p == null ? '—' : `${p > 0.05 ? '+' : p < -0.05 ? '−' : ''}${fmtNum(Math.abs(p), digits)}%`);
const fmtSigned = (n, digits = 0) => (Math.abs(n) < 0.05 ? '0' : `${n > 0 ? '+' : '−'}${fmtNum(Math.abs(n), digits)}`);
const INR0 = n => `₹${Math.round(n || 0).toLocaleString('en-IN')}`;
const INRsigned = n => (Math.round(n) === 0 ? '₹0' : `${n > 0 ? '+' : '−'}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`);
const deltaColor = n => (n == null || Math.abs(n) < 0.05 ? '#5D6C7B' : n > 0 ? '#15803D' : '#DC2626');

const ctlSelect   = { background: '#F9F9F9', color: '#18191B', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' };
const barSt       = { display: 'flex', gap: 8, padding: '0.65rem 1.25rem', borderBottom: '1px solid #DFE7E3', flexWrap: 'wrap', alignItems: 'center' };
const noteSt      = { padding: '0.6rem 1.25rem', borderTop: '1px solid #DFE7E3', color: '#5D6C7B', fontSize: '0.7rem', lineHeight: 1.6 };
const totalRowSt  = { background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' };
const totalLblTd  = { ...tdSt, color: '#5D6C7B', fontWeight: 700, fontSize: '0.72rem', textTransform: 'uppercase' };
const grpTh = (c, bg) => ({ ...thSt, textAlign: 'center', color: c, background: bg });
const subTh = (c, bg) => ({ ...thSt, textAlign: 'right', color: c, background: bg });
const zebra = i => ({ background: i % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.015)' });

function ChipTabs({ value, onChange, options }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {options.map(o => (
        <button key={o.v} onClick={() => onChange(o.v)}
          style={{ background: value === o.v ? '#1C4942' : '#F9F9F9', color: value === o.v ? '#fff' : '#5D6C7B',
                   border: '1px solid', borderColor: value === o.v ? '#1C4942' : '#DFE7E3',
                   borderRadius: 6, padding: '0.3rem 0.75rem', fontSize: '0.72rem', cursor: 'pointer', fontWeight: 600 }}>
          {o.l}
        </button>
      ))}
    </div>
  );
}

function MiniStat({ label, prev, cur, change, changeColor, sub }) {
  return (
    <div style={{ flex: '1 1 220px', background: '#F9F9F9', border: '1px solid #DFE7E3', borderRadius: 10, padding: '0.75rem 1rem' }}>
      <div style={{ color: '#5D6C7B', fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
        {prev != null && <><span style={{ color: PREV_C, fontWeight: 600, fontSize: '0.92rem' }}>{prev}</span><span style={{ color: '#9BA8B0' }}>→</span></>}
        <span style={{ color: '#18191B', fontWeight: 700, fontSize: '1.08rem' }}>{cur}</span>
        {change != null && <span style={{ color: changeColor || '#5D6C7B', fontWeight: 700, fontSize: '0.78rem' }}>{change}</span>}
      </div>
      {sub && <div style={{ color: '#9BA8B0', fontSize: '0.7rem', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

// Lines of a year-on-year table (department or company) + their total line
function YoyGroupTable({ lines, head, labelOf, subOf, countDigits, P, C }) {
  const tot = lines.reduce((t, e) => {
    ['prev', 'cur'].forEach(s => { t[s].count += e[s].count; t[s].gross += e[s].gross; t[s].empMonths += e[s].empMonths; });
    return t;
  }, { prev: { count: 0, gross: 0, empMonths: 0 }, cur: { count: 0, gross: 0, empMonths: 0 } });
  const cells = (e, strong) => {
    const perP = e.prev.empMonths ? e.prev.gross / e.prev.empMonths : 0;
    const perC = e.cur.empMonths ? e.cur.gross / e.cur.empMonths : 0;
    const dCount = e.cur.count - e.prev.count;
    const w = strong ? 700 : 400;
    return (
      <>
        <td style={{ ...numTd, color: PREV_C, fontWeight: w }}>{e.prev.count ? fmtNum(e.prev.count, countDigits) : '—'}</td>
        <td style={{ ...numTd, color: CUR_C, fontWeight: w }}>{e.cur.count ? fmtNum(e.cur.count, countDigits) : '—'}</td>
        <td style={{ ...numTd, color: deltaColor(dCount), fontWeight: 700 }}>{fmtSigned(dCount, countDigits)}</td>
        <td style={{ ...numTd, color: PREV_C, fontWeight: w }}>{INR(e.prev.gross)}</td>
        <td style={{ ...numTd, color: CUR_C, fontWeight: w }}>{INR(e.cur.gross)}</td>
        <td style={{ ...numTd, color: deltaColor(pctOf(e.prev.gross, e.cur.gross)), fontWeight: 700 }}>{e.prev.gross > 0 && e.cur.gross > 0 ? fmtPct(pctOf(e.prev.gross, e.cur.gross)) : '—'}</td>
        <td style={{ ...numTd, color: PREV_C }}>{INR(perP)}</td>
        <td style={{ ...numTd, color: CUR_C }}>{INR(perC)}</td>
        <td style={{ ...numTd, color: deltaColor(pctOf(perP, perC)), fontWeight: 600 }}>{perP > 0 && perC > 0 ? fmtPct(pctOf(perP, perC)) : '—'}</td>
      </>
    );
  };
  return (
    <TblWrap>
      <thead>
        <tr>
          <th rowSpan={2} style={{ ...thSt, textAlign: 'left', verticalAlign: 'middle' }}>{head}</th>
          <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Employees</th>
          <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Gross Salary</th>
          <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Avg Gross / Employee / Month</th>
        </tr>
        <tr>
          {[0, 1, 2].map(k => (
            <React.Fragment key={k}>
              <th style={subTh(PREV_C, PREV_BG)}>{P}</th>
              <th style={subTh(CUR_C, CUR_BG)}>{C}</th>
              <th style={subTh('#18191B', '#F9F9F9')}>Change</th>
            </React.Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {lines.length === 0 && (
          <tr><td colSpan={10} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No months with data in both years for this selection</td></tr>
        )}
        {lines.map((e, i) => (
          <tr key={e.label} style={zebra(i)}>
            <td style={{ ...tdSt, color: '#18191B', whiteSpace: 'normal', minWidth: 190 }}>
              {labelOf(e)}
              {subOf && subOf(e) && <div style={{ color: '#9BA8B0', fontSize: '0.66rem', marginTop: 2 }}>{subOf(e)}</div>}
            </td>
            {cells(e, false)}
          </tr>
        ))}
        {lines.length > 0 && (
          <tr style={totalRowSt}>
            <td style={totalLblTd}>Total</td>
            {cells({ ...tot }, true)}
          </tr>
        )}
      </tbody>
    </TblWrap>
  );
}

function EmployeeComparisonReport({ rows, prevFy, curFy, quarter, companies, keyOf, deptInfo }) {
  const [view, setView]   = useState('month');
  const [basis, setBasis] = useState('avg');
  const [showNames, setShowNames] = useState(false);

  const cmp = useMemo(() => buildYearComparison(rows, { prevFy, curFy, quarter, companies, basis, keyOf, deptOf: deptInfo.deptOf }),
    [rows, prevFy, curFy, quarter, companies, basis, keyOf, deptInfo]);
  const move = useMemo(() => buildMovement(rows, { prevFy, curFy, companies, companyList: COMPANIES, keyOf }),
    [rows, prevFy, curFy, companies, keyOf]);
  // A single month picked for Department/Company-wise can drop out with the Quarter filter
  useEffect(() => {
    if (basis !== 'avg' && !cmp.likeMonths.some(m => m.mm === basis)) setBasis('avg');
  }, [cmp.likeMonths, basis]);

  const P = `FY ${prevFy}`, C = `FY ${curFy}`;
  const { like } = cmp;
  const n = like.prev.months;
  const avgP = n ? like.prev.empMonths / n : 0, avgC = n ? like.cur.empMonths / n : 0;
  const perP = like.prev.empMonths ? like.prev.gross / like.prev.empMonths : 0;
  const perC = like.cur.empMonths ? like.cur.gross / like.cur.empMonths : 0;
  const basisMonth = cmp.likeMonths.find(m => m.mm === basis);
  const basisText = basis === 'avg'
    ? `average of ${cmp.likeRange} in each year`
    : basisMonth ? `${monthLabel(basisMonth.prevMonth)} vs ${monthLabel(basisMonth.curMonth)}` : '';
  const countDigits = basis === 'avg' ? 1 : 0;

  const mvTot = move ? move.lines.reduce((t, l) => ({
    opening: t.opening + l.opening, closing: t.closing + l.closing, stayed: t.stayed + l.stayed,
    left: t.left + l.left.length, joined: t.joined + l.joined.length, movedIn: t.movedIn + l.movedIn.length, movedOut: t.movedOut + l.movedOut.length,
  }), { opening: 0, closing: 0, stayed: 0, left: 0, joined: 0, movedIn: 0, movedOut: 0 }) : null;

  return (
    <Section title={`11. Employee Comparison — ${P} vs ${C}`}
      sub={`Same months in both years${cmp.likeRange ? ` (${cmp.likeRange})` : ''} · respects the Quarter and Company filters above (not the FY box)`}>
      {/* Summary tiles */}
      <div style={{ display: 'flex', gap: 10, padding: '0.9rem 1.25rem', flexWrap: 'wrap', borderBottom: '1px solid #DFE7E3' }}>
        <MiniStat label={`Employees · avg / month${cmp.likeRange ? ` (${cmp.likeRange})` : ''}`}
          prev={fmtNum(avgP, 1)} cur={fmtNum(avgC, 1)} change={n ? fmtPct(pctOf(avgP, avgC)) : null} changeColor={deltaColor(avgC - avgP)} />
        <MiniStat label={`Gross salary${cmp.likeRange ? ` (${cmp.likeRange})` : ''}`}
          prev={INR(like.prev.gross)} cur={INR(like.cur.gross)} change={n ? fmtPct(pctOf(like.prev.gross, like.cur.gross)) : null}
          changeColor={deltaColor(like.cur.gross - like.prev.gross)} />
        <MiniStat label="Avg gross / employee / month"
          prev={INR(perP)} cur={INR(perC)} change={n ? fmtPct(pctOf(perP, perC)) : null} changeColor={deltaColor(perC - perP)} />
        {move && mvTot && (
          <MiniStat label={`Headcount ${monthLabel(move.openMonth)} → ${monthLabel(move.closeMonth)}`}
            prev={fmtNum(mvTot.opening)} cur={fmtNum(mvTot.closing)} change={fmtSigned(mvTot.closing - mvTot.opening)}
            changeColor={deltaColor(mvTot.closing - mvTot.opening)}
            sub={`${mvTot.left} left · ${mvTot.joined} joined`} />
        )}
      </div>

      <div style={barSt}>
        <ChipTabs value={view} onChange={setView} options={[
          { v: 'month', l: 'Month-wise' }, { v: 'dept', l: 'Department-wise' },
          { v: 'company', l: 'Company-wise' }, { v: 'move', l: 'Joiners & Leavers' },
        ]} />
        {(view === 'dept' || view === 'company') && cmp.likeMonths.length > 0 && (
          <>
            <span style={{ color: '#DFE7E3', margin: '0 4px' }}>|</span>
            <span style={{ color: '#5D6C7B', fontSize: '0.72rem' }}>Compare:</span>
            <select value={basis} onChange={e => setBasis(e.target.value)} style={ctlSelect}>
              <option value="avg">Average of {cmp.likeRange} (each year)</option>
              {cmp.likeMonths.map(m => <option key={m.mm} value={m.mm}>{monthLabel(m.prevMonth)} vs {monthLabel(m.curMonth)}</option>)}
            </select>
          </>
        )}
      </div>

      {/* ── Month-wise ── */}
      {view === 'month' && (
        <>
          <TblWrap>
            <thead>
              <tr>
                <th rowSpan={2} style={{ ...thSt, textAlign: 'left', verticalAlign: 'middle' }}>Month</th>
                <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Employees</th>
                <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Gross Salary</th>
                <th colSpan={3} style={grpTh('#18191B', '#F9F9F9')}>Avg Gross / Employee</th>
              </tr>
              <tr>
                {[0, 1, 2].map(k => (
                  <React.Fragment key={k}>
                    <th style={subTh(PREV_C, PREV_BG)}>{P}</th>
                    <th style={subTh(CUR_C, CUR_BG)}>{C}</th>
                    <th style={subTh('#18191B', '#F9F9F9')}>Change</th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {cmp.months.map((m, i) => {
                const both = m.hasPrev && m.hasCur;
                const pp = m.prev.count ? m.prev.gross / m.prev.count : 0;
                const pc = m.cur.count ? m.cur.gross / m.cur.count : 0;
                return (
                  <tr key={m.mm} style={zebra(i)}>
                    <td style={{ ...tdSt, color: '#18191B' }}>
                      {monthName(m.mm)}
                      {!m.hasCur && <span style={{ color: '#9BA8B0', fontSize: '0.68rem', marginLeft: 6 }}>{C} not yet</span>}
                    </td>
                    <td style={{ ...numTd, color: PREV_C }}>{m.hasPrev ? fmtNum(m.prev.count) : '—'}</td>
                    <td style={{ ...numTd, color: CUR_C }}>{m.hasCur ? fmtNum(m.cur.count) : '—'}</td>
                    <td style={{ ...numTd, color: deltaColor(m.cur.count - m.prev.count), fontWeight: 700 }}>{both ? fmtSigned(m.cur.count - m.prev.count) : '—'}</td>
                    <td style={{ ...numTd, color: PREV_C }}>{m.hasPrev ? INR(m.prev.gross) : '—'}</td>
                    <td style={{ ...numTd, color: CUR_C }}>{m.hasCur ? INR(m.cur.gross) : '—'}</td>
                    <td style={{ ...numTd, color: deltaColor(pctOf(m.prev.gross, m.cur.gross)), fontWeight: 700 }}>{both && m.prev.gross > 0 ? fmtPct(pctOf(m.prev.gross, m.cur.gross)) : '—'}</td>
                    <td style={{ ...numTd, color: PREV_C }}>{m.hasPrev ? INR(pp) : '—'}</td>
                    <td style={{ ...numTd, color: CUR_C }}>{m.hasCur ? INR(pc) : '—'}</td>
                    <td style={{ ...numTd, color: deltaColor(pctOf(pp, pc)), fontWeight: 600 }}>{both && pp > 0 && pc > 0 ? fmtPct(pctOf(pp, pc)) : '—'}</td>
                  </tr>
                );
              })}
              {n > 0 && (
                <tr style={totalRowSt}>
                  <td style={totalLblTd}>{cmp.likeRange} (both years)</td>
                  <td style={{ ...numTd, color: PREV_C, fontWeight: 700 }}>{fmtNum(avgP, 1)}</td>
                  <td style={{ ...numTd, color: CUR_C, fontWeight: 700 }}>{fmtNum(avgC, 1)}</td>
                  <td style={{ ...numTd, color: deltaColor(avgC - avgP), fontWeight: 700 }}>{fmtSigned(avgC - avgP, 1)}</td>
                  <td style={{ ...numTd, color: PREV_C, fontWeight: 700 }}>{INR(like.prev.gross)}</td>
                  <td style={{ ...numTd, color: CUR_C, fontWeight: 700 }}>{INR(like.cur.gross)}</td>
                  <td style={{ ...numTd, color: deltaColor(pctOf(like.prev.gross, like.cur.gross)), fontWeight: 700 }}>{fmtPct(pctOf(like.prev.gross, like.cur.gross))}</td>
                  <td style={{ ...numTd, color: PREV_C, fontWeight: 700 }}>{INR(perP)}</td>
                  <td style={{ ...numTd, color: CUR_C, fontWeight: 700 }}>{INR(perC)}</td>
                  <td style={{ ...numTd, color: deltaColor(pctOf(perP, perC)), fontWeight: 700 }}>{fmtPct(pctOf(perP, perC))}</td>
                </tr>
              )}
            </tbody>
          </TblWrap>
          <div style={noteSt}>
            Employees = payroll rows in the month (same count as Report 1). Total line: employees = average per month, gross = total of
            the {cmp.likeRange || '—'} months, which both years have — months {C} has not reached yet are left out of the total.
          </div>
        </>
      )}

      {/* ── Department-wise ── */}
      {view === 'dept' && (
        <>
          <YoyGroupTable lines={cmp.byDept} head="Department" P={P} C={C} countDigits={countDigits}
            labelOf={e => e.label}
            subOf={e => {
              const names = deptInfo.mergedNames[e.label] || [];
              return names.length > 1 || (names.length === 1 && names[0] !== e.label) ? `Sheet names: ${names.join(', ')}` : '';
            }} />
          <div style={noteSt}>
            Basis: {basisText}{basis === 'avg' ? ' (employees = average per month, gross = total of those months)' : ''}.
            Departments were renamed and partly reorganised in {C} (e.g. "Operations" became Facility Management / Community Experience),
            so only spelling variants and clear renames are put together — each line lists the sheet names it holds.
            Where {P} leaves a department blank (all of Saasjoy, some others), the person's department from their other months is used.
          </div>
        </>
      )}

      {/* ── Company-wise ── */}
      {view === 'company' && (
        <>
          <YoyGroupTable lines={COMPANIES.map(co => cmp.byCompany.find(e => e.label === co)).filter(Boolean)}
            head="Company" P={P} C={C} countDigits={countDigits} labelOf={e => CO_SHORT[e.label] || e.label} />
          <div style={noteSt}>Basis: {basisText}{basis === 'avg' ? ' (employees = average per month, gross = total of those months)' : ''}.</div>
        </>
      )}

      {/* ── Joiners & Leavers ── */}
      {view === 'move' && move && (
        <>
          <TblWrap>
            <thead>
              <tr>
                <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
                <th style={subTh(PREV_C, PREV_BG)}>{monthLabel(move.openMonth)}</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Left</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Joined</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Moved in</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Moved out</th>
                <th style={subTh(CUR_C, CUR_BG)}>{monthLabel(move.closeMonth)}</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Net Change</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Still Here</th>
              </tr>
            </thead>
            <tbody>
              {move.lines.map((l, i) => (
                <tr key={l.company} style={zebra(i)}>
                  <td style={{ ...tdSt, color: '#18191B' }}>{CO_SHORT[l.company]}</td>
                  <td style={{ ...numTd, color: PREV_C, fontWeight: 600 }}>{l.opening}</td>
                  <td style={{ ...numTd, color: l.left.length ? '#DC2626' : '#9BA8B0' }}>{l.left.length ? `−${l.left.length}` : '—'}</td>
                  <td style={{ ...numTd, color: l.joined.length ? '#15803D' : '#9BA8B0' }}>{l.joined.length ? `+${l.joined.length}` : '—'}</td>
                  <td style={{ ...numTd, color: l.movedIn.length ? '#15803D' : '#9BA8B0' }}>{l.movedIn.length ? `+${l.movedIn.length}` : '—'}</td>
                  <td style={{ ...numTd, color: l.movedOut.length ? '#DC2626' : '#9BA8B0' }}>{l.movedOut.length ? `−${l.movedOut.length}` : '—'}</td>
                  <td style={{ ...numTd, color: CUR_C, fontWeight: 600 }}>{l.closing}</td>
                  <td style={{ ...numTd, color: deltaColor(l.closing - l.opening), fontWeight: 700 }}>{fmtSigned(l.closing - l.opening)}</td>
                  <td style={{ ...numTd, color: '#5D6C7B' }}>{l.opening ? `${l.stayed} (${fmtNum((l.stayed / l.opening) * 100, 0)}%)` : '—'}</td>
                </tr>
              ))}
              {mvTot && (
                <tr style={totalRowSt}>
                  <td style={totalLblTd}>Total</td>
                  <td style={{ ...numTd, color: PREV_C, fontWeight: 700 }}>{mvTot.opening}</td>
                  <td style={{ ...numTd, color: '#DC2626', fontWeight: 700 }}>{mvTot.left ? `−${mvTot.left}` : '—'}</td>
                  <td style={{ ...numTd, color: '#15803D', fontWeight: 700 }}>{mvTot.joined ? `+${mvTot.joined}` : '—'}</td>
                  <td style={{ ...numTd, color: '#5D6C7B', fontWeight: 700 }}>{mvTot.movedIn ? `+${mvTot.movedIn}` : '—'}</td>
                  <td style={{ ...numTd, color: '#5D6C7B', fontWeight: 700 }}>{mvTot.movedOut ? `−${mvTot.movedOut}` : '—'}</td>
                  <td style={{ ...numTd, color: CUR_C, fontWeight: 700 }}>{mvTot.closing}</td>
                  <td style={{ ...numTd, color: deltaColor(mvTot.closing - mvTot.opening), fontWeight: 700 }}>{fmtSigned(mvTot.closing - mvTot.opening)}</td>
                  <td style={{ ...numTd, color: '#5D6C7B', fontWeight: 700 }}>{mvTot.opening ? `${mvTot.stayed + mvTot.movedOut} (${fmtNum(((mvTot.stayed + mvTot.movedOut) / mvTot.opening) * 100, 0)}%)` : '—'}</td>
                </tr>
              )}
            </tbody>
          </TblWrap>
          <div style={{ padding: '0.6rem 1.25rem', borderTop: '1px solid #DFE7E3' }}>
            <button onClick={() => setShowNames(s => !s)}
              style={{ background: 'none', border: 'none', color: '#1C4942', fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}>
              {showNames ? 'Hide names' : 'Show names'}
            </button>
            {showNames && move.lines.map(l => (
              <div key={l.company} style={{ marginTop: 8, fontSize: '0.74rem', color: '#18191B', lineHeight: 1.6 }}>
                <b>{CO_SHORT[l.company]}</b>
                {[['Left', l.left, r => r.emp_name], ['Joined', l.joined, r => r.emp_name],
                  ['Moved in', l.movedIn, r => r.emp_name], ['Moved out', l.movedOut, r => `${r.emp_name} (to ${CO_SHORT[r.company] || r.company})`]]
                  .filter(([, list]) => list.length).map(([lbl, list, f]) => (
                    <div key={lbl} style={{ color: '#5D6C7B' }}>
                      <span style={{ fontWeight: 600 }}>{lbl} ({list.length}):</span> {list.map(f).sort().join(', ')}
                    </div>
                  ))}
              </div>
            ))}
          </div>
          <div style={noteSt}>
            {monthLabel(move.openMonth)} = last month of {P}; {monthLabel(move.closeMonth)} = latest month of {C}. Left = on the
            {' '}{monthLabel(move.openMonth)} payroll but not on {monthLabel(move.closeMonth)}'s; Joined = the other way round. Someone who
            changed employee number or moved to another group company counts as the same person (matched by name); a move shows under
            Moved in / Moved out. "Still Here" = on both payrolls in the same company (the Total line also counts moves).
          </div>
        </>
      )}
    </Section>
  );
}

// Per-group increment totals (department / company)
function groupIncrements(list, keyOf) {
  const g = {};
  list.forEach(e => { const k = keyOf(e); (g[k] || (g[k] = [])).push(e); });
  return Object.entries(g).map(([label, l]) => ({ label, ...incSummary(l) }));
}

function IncrementReport({ rows, prevFy, curFy, companies, keyOf, deptInfo }) {
  const [view, setView]     = useState('employee');
  const [search, setSearch] = useState('');
  const [dept, setDept]     = useState('All');
  const [band, setBand]     = useState('All');
  const [status, setStatus] = useState('All');
  const [sortBy, setSortBy] = useState('pct');

  const inc = useMemo(() => buildIncrements(rows, { prevFy, curFy, keyOf, deptOf: deptInfo.deptOf }),
    [rows, prevFy, curFy, keyOf, deptInfo]);
  const scoped = useMemo(() => inc.list.filter(e => companies.includes(e.company)), [inc, companies]);
  const sum    = useMemo(() => incSummary(scoped), [scoped]);
  const depts  = useMemo(() => [...new Set(scoped.map(e => e.dept))].sort(), [scoped]);
  const byDept = useMemo(() => groupIncrements(scoped, e => e.dept).sort((a, b) => b.count - a.count), [scoped]);
  const byCo   = useMemo(() => groupIncrements(scoped, e => e.company)
    .sort((a, b) => COMPANIES.indexOf(a.label) - COMPANIES.indexOf(b.label)), [scoped]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const order = {
      pct:    (a, b) => b.pct - a.pct || b.diff - a.diff,
      amount: (a, b) => b.diff - a.diff || b.pct - a.pct,
      ctc:    (a, b) => b.newCtc - a.newCtc,
      name:   (a, b) => a.name.localeCompare(b.name),
    }[sortBy];
    return scoped
      .filter(e => !q || e.name.toLowerCase().includes(q) || String(e.emp_number).toLowerCase().includes(q))
      .filter(e => dept === 'All' || e.dept === dept)
      .filter(e => band === 'All' || e.band === band)
      .filter(e => status === 'All' || (status === 'current' ? e.current : !e.current))
      .sort(order);
  }, [scoped, search, dept, band, status, sortBy]);

  const P = `FY ${prevFy}`, C = `FY ${curFy}`;
  const inCo = x => companies.includes(x.company);
  const nc = inc.notCompared;
  const interns = nc.intern.filter(inCo);
  const madePermanent = interns.filter(x => x.permanent);
  const noCtc = nc.noCtc.filter(inCo);
  const usualOld = (() => {   // the month most FY-end salaries come from (normally March)
    const c = {};
    scoped.forEach(e => { c[e.oldMonth] = (c[e.oldMonth] || 0) + 1; });
    return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  })();
  const shownCompanies = COMPANIES.filter(c => companies.includes(c));

  const title = `12. Salary Increment — ${P} → ${C}`;
  if (!inc.hasCtc) {
    return (
      <Section title={title} sub="Monthly CTC before and after the increment, employee-wise">
        <div style={{ padding: '1.5rem', textAlign: 'center', color: '#5D6C7B', fontSize: '0.82rem', lineHeight: 1.6 }}>
          This report needs the CTC columns of the salary sheet, which the stored copy does not have yet.<br />
          Upload the salary sheet again: Sync Monitor → Excel Files → Group Salary Sheet → Upload new.
        </div>
      </Section>
    );
  }

  const incTd = e => ({ ...numTd, fontWeight: 700, color: !e.changed ? '#9BA8B0' : e.diff > 0 ? '#15803D' : '#DC2626' });
  const groupHeadCells = (
    <>
      <th style={{ ...thSt, textAlign: 'right' }}>Employees</th>
      <th style={{ ...thSt, textAlign: 'right' }}>Got Increment</th>
      <th style={subTh(PREV_C, PREV_BG)}>{P} CTC / Month</th>
      <th style={subTh(CUR_C, CUR_BG)}>{C} CTC / Month</th>
      <th style={{ ...thSt, textAlign: 'right' }}>Increment / Month</th>
      <th style={{ ...thSt, textAlign: 'right' }}>Increment % (on total)</th>
      <th style={{ ...thSt, textAlign: 'right' }}>Avg % (who got one)</th>
      <th style={{ ...thSt, textAlign: 'right' }}>Yearly Impact</th>
    </>
  );
  const groupCells = (g, strong) => (
    <>
      <td style={{ ...numTd, fontWeight: strong ? 700 : 400 }}>{g.count}</td>
      <td style={{ ...numTd, color: '#5D6C7B', fontWeight: strong ? 700 : 400 }}>{g.got}{g.count ? ` (${fmtNum((g.got / g.count) * 100)}%)` : ''}</td>
      <td style={{ ...numTd, color: PREV_C, fontWeight: strong ? 700 : 400 }}>{INR0(g.oldSum)}</td>
      <td style={{ ...numTd, color: CUR_C, fontWeight: strong ? 700 : 400 }}>{INR0(g.newSum)}</td>
      <td style={{ ...numTd, color: deltaColor(g.diffSum), fontWeight: 700 }}>{INRsigned(g.diffSum)}</td>
      <td style={{ ...numTd, color: deltaColor(g.pctOnTotal), fontWeight: 700 }}>{fmtPct(g.pctOnTotal)}</td>
      <td style={{ ...numTd, color: '#5D6C7B', fontWeight: strong ? 700 : 400 }}>{g.got ? fmtPct(g.avgPctGot) : '—'}</td>
      <td style={{ ...numTd, color: deltaColor(g.diffSum), fontWeight: strong ? 700 : 400 }}>{INRsigned(g.diffSum * 12)}</td>
    </>
  );

  return (
    <Section title={title}
      sub={`Monthly CTC at the end of ${P} vs the latest month of ${C}, for employees on both payrolls · respects the Company filter above`}>
      {/* Summary tiles */}
      <div style={{ display: 'flex', gap: 10, padding: '0.9rem 1.25rem', flexWrap: 'wrap', borderBottom: '1px solid #DFE7E3' }}>
        <MiniStat label="Employees compared" cur={fmtNum(sum.count)} sub={`on the ${P} and ${C} payrolls`} />
        <MiniStat label="Got an increment" cur={fmtNum(sum.got)}
          change={sum.count ? `${fmtNum((sum.got / sum.count) * 100)}% of them` : null}
          sub={`${fmtNum(sum.count - sum.got - sum.decreased)} no change${sum.decreased ? ` · ${sum.decreased} decrease${sum.decreased > 1 ? 's' : ''}` : ''}`} />
        <MiniStat label="Average increment" cur={sum.got ? `${fmtNum(sum.avgPctGot, 1)}%` : '—'}
          sub={sum.got ? `of those who got one · middle value ${fmtNum(sum.medianPctGot, 1)}%` : ''} />
        <MiniStat label="Increment cost" cur={`${INRsigned(sum.diffSum)} / month`}
          change={fmtPct(sum.pctOnTotal)} changeColor={deltaColor(sum.pctOnTotal)}
          sub={`${INRsigned(sum.diffSum * 12)} a year · on ${INR0(sum.oldSum)} monthly CTC`} />
      </div>

      <div style={barSt}>
        <ChipTabs value={view} onChange={setView} options={[
          { v: 'employee', l: 'Employee-wise' }, { v: 'dept', l: 'Department-wise' },
          { v: 'company', l: 'Company-wise' }, { v: 'band', l: 'Increment Bands' },
        ]} />
      </div>

      {/* ── Employee-wise ── */}
      {view === 'employee' && (
        <>
          <div style={barSt}>
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: '#5D6C7B' }} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name / number…"
                style={{ ...ctlSelect, padding: '0.3rem 0.6rem 0.3rem 1.6rem', width: 180 }} />
            </div>
            <select value={dept} onChange={e => setDept(e.target.value)} style={ctlSelect}>
              <option value="All">All Departments</option>
              {depts.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
            <select value={band} onChange={e => setBand(e.target.value)} style={ctlSelect}>
              <option value="All">All Increments</option>
              {INC_BANDS.map(b => <option key={b} value={b}>{b}</option>)}
            </select>
            <select value={status} onChange={e => setStatus(e.target.value)} style={ctlSelect}>
              <option value="All">On payroll + left</option>
              <option value="current">On payroll ({monthLabel(inc.latestMonth)})</option>
              <option value="left">Left during {C}</option>
            </select>
            <span style={{ color: '#5D6C7B', fontSize: '0.72rem' }}>Sort:</span>
            <select value={sortBy} onChange={e => setSortBy(e.target.value)} style={ctlSelect}>
              <option value="pct">Increment % (high → low)</option>
              <option value="amount">Increment ₹ (high → low)</option>
              <option value="ctc">{C} CTC (high → low)</option>
              <option value="name">Name (A → Z)</option>
            </select>
            <span style={{ color: '#9BA8B0', fontSize: '0.72rem', marginLeft: 4 }}>{shown.length} employees</span>
          </div>
          <TblWrap>
            <thead>
              <tr>
                <th style={{ ...thSt, textAlign: 'left' }}>Employee</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Department</th>
                <th style={subTh(PREV_C, PREV_BG)}>{P} CTC / Month{usualOld ? <div style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>{monthLabel(usualOld)}</div> : null}</th>
                <th style={subTh(CUR_C, CUR_BG)}>{C} CTC / Month<div style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>{monthLabel(inc.latestMonth)}</div></th>
                <th style={{ ...thSt, textAlign: 'right' }}>Increment / Month</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Increment %</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Effective From</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={9} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No employees match the filter</td></tr>
              )}
              {shown.map((e, i) => (
                <tr key={e.key} style={zebra(i)}>
                  <td style={{ ...tdSt, color: '#18191B' }}>
                    <div style={{ fontWeight: 600 }}>{e.name}</div>
                    <div style={{ color: '#9BA8B0', fontSize: '0.68rem' }}>
                      {e.emp_number}{e.prevNumber ? ` · earlier ${e.prevNumber}` : ''}{e.job_title ? ` · ${e.job_title}` : ''}
                    </div>
                  </td>
                  <td style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.75rem' }}>
                    {CO_SHORT[e.company] || e.company}
                    {e.prevCompany !== e.company && <div style={{ color: '#9BA8B0', fontSize: '0.66rem' }}>from {CO_SHORT[e.prevCompany] || e.prevCompany}</div>}
                  </td>
                  <td style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.75rem', whiteSpace: 'normal', minWidth: 140 }}>{e.dept}</td>
                  <td style={{ ...numTd, color: PREV_C }}
                    title={e.estimated ? 'Worked out from the salary paid — this sheet has no CTC column for this company' : undefined}>
                    {e.estimated ? '≈ ' : ''}{INR0(e.oldCtc)}
                    {e.oldMonth !== usualOld && <div style={{ color: '#9BA8B0', fontSize: '0.66rem' }}>{monthLabel(e.oldMonth)}</div>}
                  </td>
                  <td style={{ ...numTd, color: CUR_C }}>
                    {INR0(e.newCtc)}
                    {e.newMonth !== inc.latestMonth && <div style={{ color: '#9BA8B0', fontSize: '0.66rem' }}>{monthLabel(e.newMonth)}</div>}
                  </td>
                  <td style={incTd(e)}>{e.changed ? INRsigned(e.diff) : '—'}</td>
                  <td style={incTd(e)}>{e.changed ? fmtPct(e.pct) : 'No change'}</td>
                  <td style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.75rem' }}
                    title={e.revisions.length > 1 ? e.revisions.map(r => `${monthLabel(r.month)}: ${INR0(r.from)} → ${INR0(r.to)}`).join('\n') : undefined}>
                    {e.effective ? monthLabel(e.effective) : '—'}
                    {e.revisions.length > 1 && <div style={{ color: '#9BA8B0', fontSize: '0.66rem' }}>revised {e.revisions.length} times</div>}
                  </td>
                  <td style={{ ...tdSt, fontSize: '0.72rem' }}>
                    {e.current
                      ? <span style={{ color: '#1C4942' }}>On payroll</span>
                      : <span style={{ color: '#B45309' }}>Left after {monthLabel(e.lastMonth)}</span>}
                  </td>
                </tr>
              ))}
              {shown.length > 0 && (() => {
                const s = incSummary(shown);
                return (
                  <tr style={totalRowSt}>
                    <td colSpan={3} style={totalLblTd}>Total · {s.count} employees · {s.got} got an increment</td>
                    <td style={{ ...numTd, color: PREV_C, fontWeight: 700 }}>{INR0(s.oldSum)}</td>
                    <td style={{ ...numTd, color: CUR_C, fontWeight: 700 }}>{INR0(s.newSum)}</td>
                    <td style={{ ...numTd, color: deltaColor(s.diffSum), fontWeight: 700 }}>{INRsigned(s.diffSum)}</td>
                    <td style={{ ...numTd, color: deltaColor(s.pctOnTotal), fontWeight: 700 }}>{fmtPct(s.pctOnTotal)}</td>
                    <td colSpan={2} style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.7rem' }}>% on total CTC</td>
                  </tr>
                );
              })()}
            </tbody>
          </TblWrap>
        </>
      )}

      {/* ── Department-wise / Company-wise ── */}
      {(view === 'dept' || view === 'company') && (
        <TblWrap>
          <thead>
            <tr><th style={{ ...thSt, textAlign: 'left' }}>{view === 'dept' ? 'Department' : 'Company'}</th>{groupHeadCells}</tr>
          </thead>
          <tbody>
            {(view === 'dept' ? byDept : byCo).map((g, i) => (
              <tr key={g.label} style={zebra(i)}>
                <td style={{ ...tdSt, color: '#18191B', whiteSpace: 'normal', minWidth: 170 }}>{view === 'dept' ? g.label : (CO_SHORT[g.label] || g.label)}</td>
                {groupCells(g, false)}
              </tr>
            ))}
            {sum.count > 0 && (
              <tr style={totalRowSt}>
                <td style={totalLblTd}>Total</td>
                {groupCells(sum, true)}
              </tr>
            )}
          </tbody>
        </TblWrap>
      )}

      {/* ── Increment bands ── */}
      {view === 'band' && (
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Increment</th>
              {shownCompanies.map(c => <th key={c} style={{ ...thSt, textAlign: 'right' }}>{CO_SHORT[c]}</th>)}
              <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>Employees</th>
              <th style={{ ...thSt, textAlign: 'right' }}>% of Employees</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Increment / Month</th>
            </tr>
          </thead>
          <tbody>
            {INC_BANDS.map((b, i) => {
              const inBand = scoped.filter(e => e.band === b);
              const s = incSummary(inBand);
              return (
                <tr key={b} style={zebra(i)}>
                  <td style={{ ...tdSt, color: '#18191B' }}>{b}</td>
                  {shownCompanies.map(c => {
                    const k = inBand.filter(e => e.company === c).length;
                    return <td key={c} style={{ ...numTd, color: k ? '#5D6C7B' : '#DFE7E3' }}>{k || '—'}</td>;
                  })}
                  <td style={totalTd}>{inBand.length || '—'}</td>
                  <td style={{ ...numTd, color: '#5D6C7B' }}>{scoped.length ? `${fmtNum((inBand.length / scoped.length) * 100, 1)}%` : '—'}</td>
                  <td style={{ ...numTd, color: deltaColor(s.diffSum), fontWeight: 600 }}>{inBand.length ? INRsigned(s.diffSum) : '—'}</td>
                </tr>
              );
            })}
            <tr style={totalRowSt}>
              <td style={totalLblTd}>Total</td>
              {shownCompanies.map(c => <td key={c} style={{ ...numTd, fontWeight: 700 }}>{scoped.filter(e => e.company === c).length}</td>)}
              <td style={totalTd}>{scoped.length}</td>
              <td style={{ ...numTd, fontWeight: 700 }}>100%</td>
              <td style={{ ...numTd, color: deltaColor(sum.diffSum), fontWeight: 700 }}>{INRsigned(sum.diffSum)}</td>
            </tr>
          </tbody>
        </TblWrap>
      )}

      <div style={noteSt}>
        <b>How it is worked out:</b> monthly CTC = the sheet's "MONTHLY CTC" ({P}) and "Remuneration Amount" ({C}) — the fixed monthly
        salary including employer PF/ESI, before leave deductions. {P} salary = the employee's last month of {P}
        {usualOld ? ` (normally ${monthLabel(usualOld)})` : ''}; {C} salary = their latest month ({monthLabel(inc.latestMonth)}, or their
        last month if they left). Increment = {C} − {P}; % = increment ÷ {P} salary. Effective From = the first month the new CTC
        was paid. Increment % on total = total increment ÷ total {P} CTC; yearly impact = monthly increment × 12.
        <br />
        <b>≈</b> Saasjoy's {P} sheet has no CTC column: worked out from salary paid (gross less employer PF and one-off earnings,
        grossed up for leave days, plus employer PF) — it equals their {C} April CTC wherever nothing changed.
        <br />
        <b>Not compared:</b> {nc.joined.filter(inCo).length} joined during {C} · {nc.left.filter(inCo).length} left by the end of {P}
        {interns.length > 0 && ` · ${interns.length} intern${interns.length > 1 ? 's' : ''}${madePermanent.length ? ` (${madePermanent.length} made permanent: ${madePermanent.map(x => x.name).join(', ')})` : ''}`}
        {noCtc.length > 0 && ` · no ${P} salary figure: ${noCtc.map(x => x.name).join(', ')}`}.
        Someone who changed employee number or group company is matched by name.
      </div>
    </Section>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Password gate — protects Payroll Dashboard only. Token stored in sessionStorage
// so it clears when the tab closes; re-entered per browser session.
// ══════════════════════════════════════════════════════════════════════════════
function PayrollPasswordGate({ onUnlock }) {
  const [password, setPassword] = useState('');
  const [error, setError]       = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async e => {
    e.preventDefault();
    if (!password) return;
    setSubmitting(true); setError('');
    try {
      const { token } = await api.payrollAuth(password);
      sessionStorage.setItem('payroll_token', token);
      onUnlock(token);
    } catch (err) {
      setError(err.response?.data?.error || 'Incorrect password');
    } finally {
      setSubmitting(false);
      setPassword('');
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#F9F9F9', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
      <form onSubmit={handleSubmit} style={{ background: '#FFFFFF', border: '1px solid #DFE7E3', borderRadius: 12, padding: '2rem', width: '100%', maxWidth: 380, boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14 }}>
          <div style={{ background: '#EAF4EF', borderRadius: '50%', padding: 14, display: 'flex' }}>
            <Lock size={22} color="#1C4942" />
          </div>
        </div>
        <h2 style={{ color: '#18191B', fontSize: '1.05rem', fontWeight: 700, textAlign: 'center', margin: '0 0 6px' }}>Payroll Dashboard</h2>
        <p style={{ color: '#5D6C7B', fontSize: '0.8rem', textAlign: 'center', margin: '0 0 20px', lineHeight: 1.5 }}>
          This dashboard contains confidential employee salary data.<br />Enter the password to continue.
        </p>
        <input
          type="password" value={password} autoFocus
          onChange={e => setPassword(e.target.value)}
          placeholder="Password"
          style={{ width: '100%', boxSizing: 'border-box', background: '#FFFFFF', border: '1px solid #DFE7E3', borderRadius: 8, color: '#18191B', fontSize: '0.9rem', padding: '0.65rem 0.85rem', marginBottom: 12 }}
        />
        {error && <div style={{ color: '#DC2626', fontSize: '0.8rem', marginBottom: 12, textAlign: 'center' }}>{error}</div>}
        <button type="submit" disabled={submitting || !password}
          style={{ width: '100%', padding: '0.65rem', borderRadius: 8, border: 'none', background: '#1C4942', color: '#fff', fontWeight: 600, fontSize: '0.88rem', cursor: 'pointer', opacity: (submitting || !password) ? 0.6 : 1 }}>
          {submitting ? 'Checking…' : 'Unlock Dashboard'}
        </button>
      </form>
    </div>
  );
}

export default function PayrollDashboard() {
  const [token, setToken] = useState(() => sessionStorage.getItem('payroll_token') || '');

  if (!token) {
    return <PayrollPasswordGate onUnlock={t => setToken(t)} />;
  }
  return (
    <PayrollDashboardContent
      token={token}
      onLocked={() => { sessionStorage.removeItem('payroll_token'); setToken(''); }}
    />
  );
}

// ══════════════════════════════════════════════════════════════════════════════
function PayrollDashboardContent({ token, onLocked }) {
  const [raw, setRaw]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]   = useState(false);

  // Global FY/Quarter/Company filter (used across ALL reports)
  const [fy, setFy]         = useState('');
  const [quarter, setQuarter] = useState('All');
  const [selectedCompanies, setSelectedCompanies] = useState(COMPANIES);

  // Employee search filters (Report 11)
  const [sfName,    setSfName]    = useState('');
  const [r11Month,  setR11Month]  = useState('All');
  const [sfCaptive, setSfCaptive] = useState('All');
  const [sfBranch,  setSfBranch]  = useState('All');
  const [sfCat,     setSfCat]     = useState('All');

  // Section 2 month / comparison filters
  const [r2Month,       setR2Month]       = useState('');
  const [r2CompareMode, setR2CompareMode] = useState(false);
  const [r2MonthA,      setR2MonthA]      = useState('');
  const [r2MonthB,      setR2MonthB]      = useState('');

  // Section 6 churn granularity
  const [r6Granularity, setR6Granularity] = useState('Monthly'); // Monthly | Quarterly | HalfYearly | Yearly

  // Section 5 filters — independent of the global filter bar, own Company/Month/Category
  const [r5Companies,  setR5Companies]  = useState(COMPANIES);
  const [r5Months,     setR5Months]     = useState([]);
  const [r5Categories, setR5Categories] = useState([]);

  const load = useCallback(async () => {
    setLoading(true); setError(false);
    try {
      setRaw(await api.payrollData(token));
    } catch (e) {
      if (e.response?.status === 401) { onLocked(); return; }
      setError(true);
    } finally { setLoading(false); }
  }, [token, onLocked]);

  useEffect(() => { load(); }, [load]);

  // ── Derived base values ────────────────────────────────────────────────────
  const rows = useMemo(() => raw?.rows || [], [raw]);

  // Company-scoped rows — the global company filter applies to every report below.
  // availableMonths/fys stay based on the FULL row set so toggling companies never
  // hides an FY/month option just because that company had no data that period.
  const scopedRows = useMemo(() =>
    rows.filter(r => selectedCompanies.includes(r.company)), [rows, selectedCompanies]);

  const availableMonths = useMemo(() =>
    [...new Set(rows.map(r => r.month))].sort(), [rows]);

  const fys = useMemo(() =>
    [...new Set(availableMonths.map(fyOf))].sort().reverse(), [availableMonths]);

  // Set default FY once data loads
  useEffect(() => { if (fys.length && !fy) setFy(fys[0]); }, [fys, fy]);

  // Reset Section 2 month selectors when global FY/Quarter filter changes
  useEffect(() => {
    if (!filteredMonths.length) return;
    const last = filteredMonths[filteredMonths.length - 1];
    const prev = filteredMonths.length >= 2 ? filteredMonths[filteredMonths.length - 2] : last;
    setR2Month(last);
    setR2MonthA(prev);
    setR2MonthB(last);
  }, [fy, quarter]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredMonths = useMemo(() =>
    availableMonths.filter(m => {
      if (fy && fyOf(m) !== fy) return false;
      if (quarter !== 'All' && quarterOf(m) !== quarter) return false;
      return true;
    }), [availableMonths, fy, quarter]);

  const currentMonth = useMemo(() =>
    availableMonths.length ? availableMonths[availableMonths.length - 1] : '', [availableMonths]);

  // Latest month of the selected FY — the month the KPI cards and Report 7 open on
  // (FY 2026-27 → the newest month; FY 2025-26 → Mar 2026)
  const fyLastMonth = useMemo(() => {
    const ms = availableMonths.filter(m => !fy || fyOf(m) === fy);
    return ms.length ? ms[ms.length - 1] : currentMonth;
  }, [availableMonths, fy, currentMonth]);

  const filteredRows = useMemo(() =>
    scopedRows.filter(r => filteredMonths.includes(r.month)), [scopedRows, filteredMonths]);

  // ── KPI values ────────────────────────────────────────────────────────────
  const currentMonthRows = useMemo(() =>
    scopedRows.filter(r => r.month === fyLastMonth), [scopedRows, fyLastMonth]);

  const totalEmp = currentMonthRows.length;
  const totalGrossMonth = currentMonthRows.reduce((s, r) => s + r.gross, 0);
  const totalGrossCumulative = scopedRows.filter(r => fy ? fyOf(r.month) === fy : true)
    .reduce((s, r) => s + r.gross, 0);

  // ── Report 1: Month-wise employee count ───────────────────────────────────
  const r1Data = useMemo(() => {
    return filteredMonths.map(m => {
      const mr = scopedRows.filter(r => r.month === m);
      const counts = {};
      selectedCompanies.forEach(c => { counts[c] = mr.filter(r => r.company === c).length; });
      counts['Total'] = mr.length;
      return { month: m, ...counts };
    });
  }, [scopedRows, filteredMonths, selectedCompanies]);

  // ── Report 2: Dept & company employee count ───────────────────────────────
  const r2SingleData = useMemo(() => {
    const counts = deptCountsForMonth(scopedRows, r2Month);
    return Object.entries(counts)
      .map(([dept, c]) => ({ dept, ...c }))
      .sort((a, b) => b.Total - a.Total);
  }, [scopedRows, r2Month]);

  const r2CompData = useMemo(() => {
    const cA = deptCountsForMonth(scopedRows, r2MonthA);
    const cB = deptCountsForMonth(scopedRows, r2MonthB);
    const depts = [...new Set([...Object.keys(cA), ...Object.keys(cB)])];
    return depts.map(dept => ({
      dept,
      ...selectedCompanies.reduce((acc, c) => ({
        ...acc,
        [`${c}_A`]: cA[dept]?.[c] || 0,
        [`${c}_B`]: cB[dept]?.[c] || 0,
      }), {}),
      TotalA: cA[dept]?.Total || 0,
      TotalB: cB[dept]?.Total || 0,
      delta:  (cB[dept]?.Total || 0) - (cA[dept]?.Total || 0),
    })).sort((a, b) => b.TotalB - a.TotalB);
  }, [scopedRows, r2MonthA, r2MonthB, selectedCompanies]);

  // ── Report 3: Month-wise Gross & Net Salary ────────────────────────────────
  const r3Data = useMemo(() => {
    return filteredMonths.map(m => {
      const mr = scopedRows.filter(r => r.month === m);
      return {
        month: m,
        gross: mr.reduce((s, r) => s + r.gross, 0),
        netPay: mr.reduce((s, r) => s + r.net_pay, 0),
        totalNetPay: mr.reduce((s, r) => s + r.total_net_pay, 0),
      };
    });
  }, [scopedRows, filteredMonths]);

  // ── Report 4: Branch & company Gross Salary ───────────────────────────────
  const r4Data = useMemo(() => {
    const bMap = {};
    filteredRows.forEach(r => {
      if (!r.branch) return;
      if (!bMap[r.branch]) bMap[r.branch] = {};
      bMap[r.branch][r.company] = (bMap[r.branch][r.company] || 0) + r.gross;
    });
    return Object.entries(bMap).map(([branch, byCompany]) => {
      const total = Object.values(byCompany).reduce((s, v) => s + v, 0);
      return { branch, ...byCompany, Total: total };
    }).sort((a, b) => b.Total - a.Total);
  }, [filteredRows]);

  // ── Report 5: Promoter / KMP salary ──────────────────────────────────────
  // Own Company/Month/Category filters — independent of the global filter bar.
  const promoterCategories = useMemo(() =>
    [...new Set(rows.map(r => r.category).filter(c => c && c !== 'Employee'))].sort(), [rows]);

  // Month filter starts on the selected FY's months (any month can still be picked)
  useEffect(() => {
    const ms = availableMonths.filter(m => !fy || fyOf(m) === fy);
    if (ms.length) setR5Months(ms);
  }, [availableMonths, fy]);
  useEffect(() => { if (promoterCategories.length)   setR5Categories(promoterCategories); }, [promoterCategories]);

  const promoterRows = useMemo(() =>
    rows.filter(r => r.category && r.category !== 'Employee')
      .filter(r => r5Companies.includes(r.company))
      .filter(r => r5Months.length === 0 || r5Months.includes(r.month))
      .filter(r => r5Categories.length === 0 || r5Categories.includes(r.category))
      .sort((a, b) => b.gross - a.gross),
  [rows, r5Companies, r5Months, r5Categories]);

  // ── Report 6: Churning Rate ───────────────────────────────────────────────
  // Groups months into periods per the selected granularity, then diffs the
  // employee set at the last month of each period vs. the previous period —
  // the same headcount-snapshot logic as before, just re-bucketed.
  const r6Data = useMemo(() => {
    const sorted = [...availableMonths.filter(m => fy ? fyOf(m) === fy : true)].sort();
    if (sorted.length < 2) return [];

    let periods;
    if (r6Granularity === 'Monthly') {
      periods = sorted.map(m => ({ lastMonth: m, label: monthLabel(m) }));
    } else {
      const groups = {};
      sorted.forEach(m => {
        const mm = parseInt(m.split('-')[1], 10);
        let key, label;
        if (r6Granularity === 'Quarterly')       { key = `${fyOf(m)}|${quarterOf(m)}`; label = `${quarterOf(m)} FY${fyOf(m)}`; }
        else if (r6Granularity === 'HalfYearly') { const half = (mm >= 4 && mm <= 9) ? 'H1' : 'H2'; key = `${fyOf(m)}|${half}`; label = `${half} FY${fyOf(m)}`; }
        else                                     { key = fyOf(m); label = `FY ${fyOf(m)}`; }
        if (!groups[key]) groups[key] = { months: [], label };
        groups[key].months.push(m);
      });
      periods = Object.values(groups)
        .map(g => ({ lastMonth: [...g.months].sort().slice(-1)[0], label: g.label }))
        .sort((a, b) => a.lastMonth.localeCompare(b.lastMonth));
    }
    if (periods.length < 2) return [];

    const result = [];
    for (let i = 1; i < periods.length; i++) {
      const prev = periods[i - 1].lastMonth;
      const curr = periods[i].lastMonth;
      selectedCompanies.forEach(co => {
        const prevEmps = new Set(rows.filter(r => r.month === prev && r.company === co).map(r => r.emp_number));
        const currEmps = new Set(rows.filter(r => r.month === curr && r.company === co).map(r => r.emp_number));
        const joined = [...currEmps].filter(e => !prevEmps.has(e)).length;
        const left   = [...prevEmps].filter(e => !currEmps.has(e)).length;
        const avg    = (prevEmps.size + currEmps.size) / 2;
        const churnRate = avg > 0 ? Math.round((left / avg) * 10000) / 100 : 0;
        result.push({ period: `${periods[i - 1].label} → ${periods[i].label}`, company: CO_SHORT[co],
                      prevCount: prevEmps.size, currCount: currEmps.size, joined, left, churnRate });
      });
    }
    return result;
  }, [rows, availableMonths, fy, r6Granularity, selectedCompanies]);

  // ── Report 7: Net Salary Payable (selectable month, company-wise) ─────────
  const [r7Month, setR7Month] = useState('');
  // Opens on the selected FY's latest month, and moves with the FY dropdown
  useEffect(() => { if (fyLastMonth) setR7Month(fyLastMonth); }, [fyLastMonth]);

  const r7MonthRows = useMemo(() =>
    scopedRows.filter(r => r.month === r7Month), [scopedRows, r7Month]);

  const r7Data = useMemo(() => {
    return selectedCompanies.map(co => {
      const coRows = r7MonthRows.filter(r => r.company === co);
      return {
        company: co,
        count: coRows.length,
        netPay: coRows.reduce((s, r) => s + r.net_pay, 0),
        totalNetPay: coRows.reduce((s, r) => s + r.total_net_pay, 0),
      };
    });
  }, [r7MonthRows, selectedCompanies]);

  // ── Report 8: Captive Billing (quarterly, per-employee % split) ───────────
  const captiveBilling = useMemo(() => {
    const cap = raw?.captiveSalary;
    if (!cap || !cap.employees.length) return { quarters: [], billingCodes: [], devxCode: null };

    const { employees, monthKeys, companyOrder } = cap;
    const devxCode      = companyOrder.find(c => /devx/i.test(c)) || null;
    const selectedShort = new Set(selectedCompanies.map(c => CO_SHORT[c]));
    // "Bill to" columns are narrowed to the globally-selected companies (DevX itself
    // is never a "bill to" column — its own share always shows separately)
    const billingCodes = companyOrder.filter(c => c !== devxCode && selectedShort.has(c));

    const relevantMonths = monthKeys.filter(m => filteredMonths.includes(m));
    const qMap = {};
    relevantMonths.forEach(m => {
      const q = quarterOf(m);
      if (!qMap[q]) qMap[q] = [];
      qMap[q].push(m);
    });

    const quarters = Object.keys(qMap).sort().map(q => {
      const qMonths = qMap[q];
      const deptMap = {};
      employees.forEach(emp => {
        let empGross = 0;
        let devxInternal = 0;
        const billing = Object.fromEntries(billingCodes.map(c => [c, 0]));
        qMonths.forEach(m => {
          const g = emp.months[m] || 0;
          if (!g) return;
          empGross += g;
          billingCodes.forEach(c => { billing[c] += g * (emp.pctByCompanyByMonth[c]?.[m] || 0); });
          if (devxCode) devxInternal += g * (emp.pctByCompanyByMonth[devxCode]?.[m] || 0);
        });
        if (empGross <= 0) return;
        const dept = emp.department || 'Unassigned';
        if (!deptMap[dept]) deptMap[dept] = { department: dept, totalGross: 0, devxInternal: 0, billing: Object.fromEntries(billingCodes.map(c => [c, 0])) };
        deptMap[dept].totalGross   += empGross;
        deptMap[dept].devxInternal += devxInternal;
        billingCodes.forEach(c => { deptMap[dept].billing[c] += billing[c]; });
      });
      const depts = Object.values(deptMap).sort((a, b) => b.totalGross - a.totalGross);
      const [y0, m0] = qMonths[0].split('-');
      const mN = qMonths[qMonths.length - 1].split('-')[1];
      const rangeLabel = `${MONTH_LABELS[m0] || m0} – ${MONTH_LABELS[mN] || mN} ${y0}`;
      return { quarter: q, rangeLabel, months: qMonths, depts };
    }).filter(qb => qb.depts.length > 0);

    return { quarters, billingCodes, devxCode };
  }, [raw, filteredMonths, selectedCompanies]);

  // ── Reports 9 & 10: PF / ESIC / PT (aggregated from payroll rows) ────────
  const r9r10Data = useMemo(() => {
    const src = (raw?.pfEsicPt) || [];

    const allMonths = [...new Set(src.map(r => r.month))].sort();
    const fyMonths  = allMonths.filter(m => !fy || fyOf(m) === fy);

    const qMap = {};
    fyMonths.forEach(m => {
      const q = quarterOf(m);
      if (!qMap[q]) qMap[q] = [];
      qMap[q].push(m);
    });

    const cols = ['Q1','Q2','Q3','Q4'].filter(q => qMap[q]).map(q => {
      const qMonths = qMap[q];
      const qRows   = src.filter(r =>
        qMonths.includes(r.month) &&
        selectedCompanies.includes(r.company)
      );
      const [y0, m0] = qMonths[0].split('-');
      const [, mN]   = qMonths[qMonths.length - 1].split('-');
      const label = `${MONTH_LABELS[m0] || m0}–${MONTH_LABELS[mN] || mN} ${y0}`;
      const sum = f => qRows.reduce((s, r) => s + (r[f] || 0), 0);
      return {
        quarter: q, label,
        esic_employer: sum('esic_employer'),
        eps_ac10:      sum('eps_ac10'),
        epf_ac01:      sum('epf_ac01'),
        total_pf:      sum('total_pf'),
        total_esic:    sum('total_esic'),
        total_pt:      sum('total_pt'),
      };
    });

    const fyTotal = cols.reduce((acc, c) => {
      ['esic_employer','eps_ac10','epf_ac01','total_pf','total_esic','total_pt']
        .forEach(k => { acc[k] = (acc[k] || 0) + c[k]; });
      return acc;
    }, {});

    return { cols, fyTotal };
  }, [raw, fy, selectedCompanies]);

  // ── Report 13: All Employees (any month, not just current) ───────────────
  const allBranches  = useMemo(() => ['All', ...new Set(scopedRows.map(r => r.branch).filter(Boolean))].sort(), [scopedRows]);
  const allCats      = useMemo(() => ['All', ...new Set(scopedRows.map(r => r.category).filter(Boolean))].sort(), [scopedRows]);

  const empTableRows = useMemo(() => {
    return scopedRows
      .filter(r => r11Month === 'All' || r.month === r11Month)
      .filter(r => !sfName    || r.emp_name.toLowerCase().includes(sfName.toLowerCase()))
      .filter(r => sfCaptive === 'All' || r.captive === sfCaptive)
      .filter(r => sfBranch  === 'All' || r.branch  === sfBranch)
      .filter(r => sfCat     === 'All' || r.category === sfCat)
      .sort((a, b) => b.month === a.month ? a.emp_name.localeCompare(b.emp_name) : b.month.localeCompare(a.month));
  }, [scopedRows, r11Month, sfName, sfCaptive, sfBranch, sfCat]);

  // ── Reports 11 & 12: previous FY vs latest FY ─────────────────────────────
  // One person across both years (matched over all companies), and each row's department
  const prevFy = fys[1] || '';
  const curFy  = fys[0] || '';
  const personKey = useMemo(() => personKeyFn(rows), [rows]);
  const deptInfo  = useMemo(() => deptResolver(rows, personKey), [rows, personKey]);

  // ── Render ────────────────────────────────────────────────────────────────
  if (loading) return (
    <div style={{ padding: '3rem', textAlign: 'center', color: '#5D6C7B' }}>
      <div style={{ fontSize: '0.9rem' }}>Loading payroll data…</div>
    </div>
  );
  if (error) return (
    <div style={{ padding: '3rem', textAlign: 'center', color: '#DC2626' }}>
      <div>Failed to load payroll data. Check server.</div>
      <button onClick={load} style={{ marginTop: 12, padding: '0.4rem 1rem', background: '#F9F9F9', border: '1px solid #DFE7E3', color: '#9BA8B0', borderRadius: 6, cursor: 'pointer' }}>Retry</button>
    </div>
  );

  return (
    <div style={{ padding: '1.5rem 2rem', background: '#F9F9F9', minHeight: '100vh', fontFamily: "'Figtree','Inter',-apple-system,sans-serif" }}>

      {/* ── Page header ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ margin: 0, color: '#18191B', fontSize: '1.3rem', fontWeight: 700 }}>Payroll Dashboard</h1>
          <p style={{ margin: '4px 0 0', color: '#5D6C7B', fontSize: '0.8rem' }}>
            Payroll data for {selectedCompanies.map(c => CO_SHORT[c]).join(', ')} · Data up to {monthLabel(currentMonth)}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#9BA8B0', fontSize: '0.72rem' }}>
            <Lock size={11} /> Confidential
          </span>
          <button onClick={load} style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#F9F9F9', border: '1px solid #DFE7E3', color: '#9BA8B0', padding: '0.45rem 1rem', borderRadius: 7, cursor: 'pointer', fontSize: '0.82rem' }}>
            <RefreshCw size={13} /> Refresh Data
          </button>
        </div>
      </div>

      {/* ── KPI row ── */}
      <div style={{ display: 'flex', gap: '1rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        <KCard label={`Total Employees — ${monthLabel(fyLastMonth)}`}
          value={totalEmp.toLocaleString('en-IN')}
          sub={selectedCompanies.map(c => `${CO_SHORT[c]} ${currentMonthRows.filter(r=>r.company===c).length}`).join(' · ')}
          icon={Users} color="#1C4942" />
        <KCard label={`Total Gross Salary — ${monthLabel(fyLastMonth)}`}
          value={INR(totalGrossMonth)}
          sub={selectedCompanies.map(c => `${CO_SHORT[c]} ${INR(currentMonthRows.filter(r=>r.company===c).reduce((s,r)=>s+r.gross,0))}`).join(' · ')}
          icon={IndianRupee} color="#15803D" />
        <KCard label={`Total Gross Salary — FY ${fy} (Cumulative)`}
          value={INR(totalGrossCumulative)}
          sub={`Across ${scopedRows.filter(r => fy ? fyOf(r.month) === fy : true).reduce((s,r)=>s+1,0).toLocaleString('en-IN')} employee-months`}
          icon={IndianRupee} color="#8b5cf6" />
      </div>

      {/* ── Global FY / Quarter / Company filter — applies to every report below ── */}
      <div style={{ display: 'flex', gap: 8, marginBottom: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ color: '#5D6C7B', fontSize: '0.78rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Filter Reports:</span>
        <select value={fy} onChange={e => setFy(e.target.value)}
          style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.35rem 0.7rem', fontSize: '0.78rem' }}>
          {fys.map(f => <option key={f} value={f}>FY {f}</option>)}
        </select>
        {['All','Q1','Q2','Q3','Q4'].map(q => (
          <button key={q} onClick={() => setQuarter(q)}
            style={{ background: quarter === q ? '#1C4942' : '#F9F9F9', color: quarter === q ? '#fff' : '#5D6C7B',
                     border: '1px solid', borderColor: quarter === q ? '#1C4942' : '#DFE7E3',
                     borderRadius: 6, padding: '0.35rem 0.7rem', fontSize: '0.75rem', cursor: 'pointer' }}>
            {q}
          </button>
        ))}
        <span style={{ color: '#DFE7E3' }}>|</span>
        <CompanyMultiSelect selected={selectedCompanies} onChange={setSelectedCompanies} />
      </div>
      <div style={{ marginBottom: '1.25rem' }}>
        <span style={{ color: '#9BA8B0', fontSize: '0.72rem' }}>
          Showing: {selectedCompanies.length === COMPANIES.length ? 'All Companies' : selectedCompanies.map(c => CO_SHORT[c]).join(', ')}
          {' · '}{filteredMonths.map(monthLabel).join(', ') || 'No months'}
        </span>
      </div>

      {/* ════ Report 1: Month-wise Employee Count ════ */}
      <Section title="1. Month-wise Employee Count" sub="Selected companies — combined and individual">
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Month</th>
              {selectedCompanies.map(c => <th key={c} style={{ ...thSt, textAlign: 'right' }}>{CO_SHORT[c]}</th>)}
              <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {r1Data.length === 0 && (
              <tr><td colSpan={selectedCompanies.length + 2} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No data for selected period</td></tr>
            )}
            {r1Data.map((row, i) => (
              <tr key={row.month} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                <td style={{ ...tdSt, color: '#18191B' }}>{monthLabel(row.month)}</td>
                {selectedCompanies.map(c => <td key={c} style={{ ...numTd, color: '#9BA8B0' }}>{(row[c]||0).toLocaleString('en-IN')}</td>)}
                <td style={totalTd}>{row.Total.toLocaleString('en-IN')}</td>
              </tr>
            ))}
            {r1Data.length > 1 && (
              <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                <td style={{ ...tdSt, color: '#5D6C7B', fontWeight: 700, fontSize: '0.72rem', textTransform: 'uppercase' }}>Avg / Month</td>
                {selectedCompanies.map(c => <td key={c} style={{ ...numTd, color: '#5D6C7B' }}>{Math.round(r1Data.reduce((s,r)=>s+(r[c]||0),0)/r1Data.length)}</td>)}
                <td style={{ ...totalTd, color: '#5D6C7B' }}>{Math.round(r1Data.reduce((s,r)=>s+r.Total,0)/r1Data.length)}</td>
              </tr>
            )}
          </tbody>
        </TblWrap>
      </Section>

      {/* ════ Report 2: Dept & Company-wise Employee Count ════ */}
      <Section
        title="2. Department-wise & Company-wise Employee Count"
        sub={r2CompareMode
          ? `Comparing ${monthLabel(r2MonthA)} vs ${monthLabel(r2MonthB)}`
          : `Unique employees · ${monthLabel(r2Month)}`}
      >
        {/* ── Filter bar ── */}
        <div style={{ display: 'flex', gap: 8, padding: '0.65rem 1.25rem', borderBottom: '1px solid #DFE7E3', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* Mode toggle */}
          {[false, true].map(mode => (
            <button key={String(mode)} onClick={() => setR2CompareMode(mode)}
              style={{ background: r2CompareMode === mode ? '#1C4942' : '#F9F9F9',
                       color: r2CompareMode === mode ? '#fff' : '#5D6C7B',
                       border: '1px solid', borderColor: r2CompareMode === mode ? '#1C4942' : '#DFE7E3',
                       borderRadius: 6, padding: '0.3rem 0.75rem', fontSize: '0.72rem', cursor: 'pointer', fontWeight: 600 }}>
              {mode ? 'Compare Months' : 'Single Month'}
            </button>
          ))}
          <span style={{ color: '#DFE7E3', margin: '0 4px' }}>|</span>
          {!r2CompareMode ? (
            <select value={r2Month} onChange={e => setR2Month(e.target.value)}
              style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}>
              {filteredMonths.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          ) : (
            <>
              <span style={{ color: '#5D6C7B', fontSize: '0.72rem' }}>Month A</span>
              <select value={r2MonthA} onChange={e => setR2MonthA(e.target.value)}
                style={{ background: '#F9F9F9', color: '#1C4942', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}>
                {availableMonths.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </select>
              <span style={{ color: '#5D6C7B', fontSize: '0.72rem', fontWeight: 700 }}>vs</span>
              <span style={{ color: '#5D6C7B', fontSize: '0.72rem' }}>Month B</span>
              <select value={r2MonthB} onChange={e => setR2MonthB(e.target.value)}
                style={{ background: '#F9F9F9', color: '#15803D', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}>
                {availableMonths.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </select>
            </>
          )}
        </div>

        {/* ── Single Month Table ── */}
        {!r2CompareMode && (
          <TblWrap>
            <thead>
              <tr>
                <th style={{ ...thSt, textAlign: 'left' }}>Department</th>
                {selectedCompanies.map(c => <th key={c} style={{ ...thSt, textAlign: 'right' }}>{CO_SHORT[c]}</th>)}
                <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {r2SingleData.length === 0 && (
                <tr><td colSpan={selectedCompanies.length + 2} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No data for selected month</td></tr>
              )}
              {r2SingleData.map((row, i) => (
                <tr key={row.dept} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                  <td style={{ ...tdSt, color: '#18191B' }}>{row.dept}</td>
                  {selectedCompanies.map(c => <td key={c} style={{ ...numTd, color: '#9BA8B0' }}>{row[c] || '—'}</td>)}
                  <td style={totalTd}>{row.Total}</td>
                </tr>
              ))}
              <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                <td style={{ ...tdSt, color: '#5D6C7B', fontWeight: 700, fontSize: '0.72rem', textTransform: 'uppercase' }}>Total</td>
                {selectedCompanies.map(c => <td key={c} style={{ ...numTd, color: '#5D6C7B', fontWeight: 700 }}>{r2SingleData.reduce((s,r)=>s+(r[c]||0),0)||'—'}</td>)}
                <td style={totalTd}>{r2SingleData.reduce((s,r)=>s+r.Total,0)}</td>
              </tr>
            </tbody>
          </TblWrap>
        )}

        {/* ── Comparison Table ── */}
        {r2CompareMode && (
          <TblWrap>
            <thead>
              <tr>
                <th rowSpan={2} style={{ ...thSt, textAlign: 'left', verticalAlign: 'middle' }}>Department</th>
                <th colSpan={selectedCompanies.length + 1} style={{ ...thSt, textAlign: 'center', color: '#1C4942', background: '#EAF4EF', borderBottom: '1px solid #DFE7E3' }}>{monthLabel(r2MonthA)}</th>
                <th colSpan={selectedCompanies.length + 1} style={{ ...thSt, textAlign: 'center', color: '#15803D', background: 'rgba(21,128,61,0.08)', borderBottom: '1px solid rgba(21,128,61,0.3)' }}>{monthLabel(r2MonthB)}</th>
                <th rowSpan={2} style={{ ...thSt, textAlign: 'right', color: '#18191B', verticalAlign: 'middle' }}>Change</th>
              </tr>
              <tr>
                {selectedCompanies.map(c => <th key={`A_${c}`} style={{ ...thSt, textAlign: 'right', color: '#1C4942', background: '#EAF4EF' }}>{CO_SHORT[c]}</th>)}
                <th style={{ ...thSt, textAlign: 'right', color: '#1C4942', fontWeight: 800, background: '#EAF4EF' }}>Total</th>
                {selectedCompanies.map(c => <th key={`B_${c}`} style={{ ...thSt, textAlign: 'right', color: '#15803D', background: 'rgba(21,128,61,0.06)' }}>{CO_SHORT[c]}</th>)}
                <th style={{ ...thSt, textAlign: 'right', color: '#15803D', fontWeight: 800, background: 'rgba(21,128,61,0.06)' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {r2CompData.length === 0 && (
                <tr><td colSpan={2 * selectedCompanies.length + 3} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No data</td></tr>
              )}
              {r2CompData.map((row, i) => {
                const deltaColor = row.delta > 0 ? '#15803D' : row.delta < 0 ? '#DC2626' : '#5D6C7B';
                return (
                  <tr key={row.dept} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                    <td style={{ ...tdSt, color: '#18191B' }}>{row.dept}</td>
                    {selectedCompanies.map(c => <td key={`A_${c}`} style={{ ...numTd, color: '#5D6C7B' }}>{row[`${c}_A`]||'—'}</td>)}
                    <td style={{ ...numTd, color: '#1C4942', fontWeight: 700 }}>{row.TotalA || '—'}</td>
                    {selectedCompanies.map(c => <td key={`B_${c}`} style={{ ...numTd, color: '#5D6C7B' }}>{row[`${c}_B`]||'—'}</td>)}
                    <td style={{ ...numTd, color: '#15803D', fontWeight: 700 }}>{row.TotalB || '—'}</td>
                    <td style={{ ...numTd, color: deltaColor, fontWeight: 700 }}>
                      {row.delta === 0 ? '—' : row.delta > 0 ? `+${row.delta}` : row.delta}
                    </td>
                  </tr>
                );
              })}
              {/* Totals row */}
              {r2CompData.length > 0 && (
                <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                  <td style={{ ...tdSt, color: '#5D6C7B', fontWeight: 700, fontSize: '0.72rem', textTransform: 'uppercase' }}>Total</td>
                  {selectedCompanies.map(c => <td key={`A_${c}`} style={{ ...numTd, color: '#1C4942', fontWeight: 700 }}>{r2CompData.reduce((s,r)=>s+(r[`${c}_A`]||0),0)||'—'}</td>)}
                  <td style={{ ...numTd, color: '#1C4942', fontWeight: 800 }}>{r2CompData.reduce((s,r)=>s+r.TotalA,0)}</td>
                  {selectedCompanies.map(c => <td key={`B_${c}`} style={{ ...numTd, color: '#15803D', fontWeight: 700 }}>{r2CompData.reduce((s,r)=>s+(r[`${c}_B`]||0),0)||'—'}</td>)}
                  <td style={{ ...numTd, color: '#15803D', fontWeight: 800 }}>{r2CompData.reduce((s,r)=>s+r.TotalB,0)}</td>
                  <td style={{ ...numTd, fontWeight: 800, color: (() => { const d = r2CompData.reduce((s,r)=>s+r.delta,0); return d>0?'#15803D':d<0?'#DC2626':'#5D6C7B'; })() }}>
                    {(() => { const d = r2CompData.reduce((s,r)=>s+r.delta,0); return d===0?'—':d>0?`+${d}`:d; })()}
                  </td>
                </tr>
              )}
            </tbody>
          </TblWrap>
        )}
      </Section>

      {/* ════ Report 3: Month-wise Gross & Net Salary ════ */}
      <Section title="3. Month-wise Gross Salary & Net Salary" sub={selectedCompanies.length === COMPANIES.length ? 'Combined across all companies' : `Combined across ${selectedCompanies.map(c => CO_SHORT[c]).join(', ')}`}>
        <div style={{ display: 'flex', gap: 8, padding: '0.75rem 1.25rem', borderBottom: '1px solid #DFE7E3', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: '#5D6C7B', fontSize: '0.75rem', fontWeight: 600 }}>Company:</span>
          <CompanyMultiSelect selected={selectedCompanies} onChange={setSelectedCompanies} />
        </div>
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Month</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Gross Salary (A)</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Net Pay (A-B-C)</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Total Net Pay</th>
            </tr>
          </thead>
          <tbody>
            {r3Data.map((row, i) => (
              <tr key={row.month} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                <td style={{ ...tdSt, color: '#18191B' }}>{monthLabel(row.month)}</td>
                <td style={{ ...numTd, color: '#15803D', fontWeight: 600 }}>{INR(row.gross)}</td>
                <td style={{ ...numTd, color: '#9BA8B0' }}>{INR(row.netPay)}</td>
                <td style={{ ...numTd, color: '#18191B', fontWeight: 600 }}>{INR(row.totalNetPay)}</td>
              </tr>
            ))}
            {r3Data.length > 1 && (
              <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                <td style={{ ...tdSt, fontWeight: 700, color: '#5D6C7B', fontSize: '0.72rem', textTransform: 'uppercase' }}>Total</td>
                <td style={{ ...numTd, color: '#15803D', fontWeight: 700 }}>{INR(r3Data.reduce((s,r)=>s+r.gross,0))}</td>
                <td style={{ ...numTd, color: '#5D6C7B', fontWeight: 700 }}>{INR(r3Data.reduce((s,r)=>s+r.netPay,0))}</td>
                <td style={{ ...numTd, color: '#18191B', fontWeight: 700 }}>{INR(r3Data.reduce((s,r)=>s+r.totalNetPay,0))}</td>
              </tr>
            )}
          </tbody>
        </TblWrap>
      </Section>

      {/* ════ Report 4: Branch & Company-wise Gross Salary ════ */}
      <Section title="4. Branch-wise & Company-wise Gross Salary" sub="Gross salary grouped by branch and company for selected period">
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Branch</th>
              {selectedCompanies.map(c => <th key={c} style={{ ...thSt, textAlign: 'right' }}>{CO_SHORT[c]}</th>)}
              <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {r4Data.length === 0 && (
              <tr><td colSpan={selectedCompanies.length + 2} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No data</td></tr>
            )}
            {r4Data.map((row, i) => (
              <tr key={row.branch} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                <td style={{ ...tdSt, color: '#18191B' }}>{row.branch || '—'}</td>
                {selectedCompanies.map(c => <td key={c} style={{ ...numTd, color: '#9BA8B0' }}>{row[c] ? INR(row[c]) : '—'}</td>)}
                <td style={{ ...totalTd, color: '#15803D' }}>{INR(row.Total)}</td>
              </tr>
            ))}
            <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
              <td style={{ ...tdSt, fontWeight: 700, color: '#5D6C7B', fontSize: '0.72rem', textTransform: 'uppercase' }}>Grand Total</td>
              {selectedCompanies.map(c => <td key={c} style={{ ...numTd, fontWeight: 700, color: '#5D6C7B' }}>{INR(r4Data.reduce((s,r)=>s+(r[c]||0),0))}</td>)}
              <td style={{ ...totalTd, color: '#15803D' }}>{INR(r4Data.reduce((s,r)=>s+r.Total,0))}</td>
            </tr>
          </tbody>
        </TblWrap>
      </Section>

      {/* ════ Report 5: Promoter / KMP Salary ════ */}
      <Section title="5. Promoter & KMP Salary" sub="Employees with category KMP / SMP / Relative / Promoter">
        <div style={{ display: 'flex', gap: 8, padding: '0.75rem 1.25rem', borderBottom: '1px solid #DFE7E3', alignItems: 'center', flexWrap: 'wrap' }}>
          <MultiSelectDropdown label="Company" options={COMPANIES.map(c => ({ v: c, l: CO_SHORT[c] }))} selected={r5Companies} onChange={setR5Companies} />
          <MultiSelectDropdown label="Month" options={availableMonths.map(m => ({ v: m, l: monthLabel(m) }))} selected={r5Months} onChange={setR5Months} />
          <MultiSelectDropdown label="Category" options={promoterCategories.map(c => ({ v: c, l: c }))} selected={r5Categories} onChange={setR5Categories} />
          <span style={{ color: '#9BA8B0', fontSize: '0.72rem', marginLeft: 4 }}>{promoterRows.length} records</span>
        </div>
        {promoterRows.length === 0
          ? <div style={{ padding: '1.5rem', textAlign: 'center', color: '#9BA8B0', fontSize: '0.82rem' }}>No promoter/KMP data match the filter</div>
          : (
          <TblWrap>
            <thead>
              <tr>
                <th style={{ ...thSt, textAlign: 'left' }}>Employee</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Category</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Department</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Month</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Gross Salary</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Net Pay</th>
              </tr>
            </thead>
            <tbody>
              {promoterRows.map((r, i) => (
                <tr key={`${r.company}-${r.emp_number}-${r.month}-${i}`} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                  <td style={{ ...tdSt, color: '#18191B' }}>{r.emp_name}</td>
                  <td style={{ ...tdSt }}>
                    <span style={{ background: 'rgba(245,158,11,0.15)', color: '#B45309', borderRadius: 4, padding: '1px 7px', fontSize: '0.7rem', fontWeight: 600 }}>{r.category}</span>
                  </td>
                  <td style={{ ...tdSt, color: '#5D6C7B' }}>{CO_SHORT[r.company] || r.company}</td>
                  <td style={{ ...tdSt, color: '#5D6C7B' }}>{r.department || '—'}</td>
                  <td style={{ ...tdSt, color: '#5D6C7B' }}>{monthLabel(r.month)}</td>
                  <td style={{ ...numTd, color: '#15803D', fontWeight: 600 }}>{INR(r.gross)}</td>
                  <td style={{ ...numTd, color: '#9BA8B0' }}>{INR(r.net_pay)}</td>
                </tr>
              ))}
              <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                <td colSpan={5} style={{ ...tdSt, fontWeight: 700, color: '#5D6C7B', fontSize: '0.72rem', textTransform: 'uppercase' }}>Total</td>
                <td style={{ ...numTd, color: '#15803D', fontWeight: 700 }}>{INR(promoterRows.reduce((s,r)=>s+r.gross,0))}</td>
                <td style={{ ...numTd, color: '#9BA8B0', fontWeight: 700 }}>{INR(promoterRows.reduce((s,r)=>s+r.net_pay,0))}</td>
              </tr>
            </tbody>
          </TblWrap>
        )}
      </Section>

      {/* ════ Report 6: Churning Rate ════ */}
      <Section title="6. Employee Churning Rate" sub={`${r6Granularity === 'HalfYearly' ? 'Half-Yearly' : r6Granularity} turnover by company (within selected FY)`} defaultOpen={false}>
        <div style={{ display: 'flex', gap: 8, padding: '0.65rem 1.25rem', borderBottom: '1px solid #DFE7E3', flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ color: '#5D6C7B', fontSize: '0.72rem', fontWeight: 600 }}>Period:</span>
          {['Monthly','Quarterly','HalfYearly','Yearly'].map(g => (
            <button key={g} onClick={() => setR6Granularity(g)}
              style={{ background: r6Granularity === g ? '#1C4942' : '#F9F9F9', color: r6Granularity === g ? '#fff' : '#5D6C7B',
                       border: '1px solid', borderColor: r6Granularity === g ? '#1C4942' : '#DFE7E3',
                       borderRadius: 6, padding: '0.3rem 0.7rem', fontSize: '0.72rem', cursor: 'pointer' }}>
              {g === 'HalfYearly' ? 'Half-Yearly' : g}
            </button>
          ))}
        </div>
        {r6Data.length === 0
          ? <div style={{ padding: '1.5rem', textAlign: 'center', color: '#9BA8B0', fontSize: '0.82rem' }}>At least 2 periods of data required to compute churning rate</div>
          : (
          <TblWrap>
            <thead>
              <tr>
                <th style={{ ...thSt, textAlign: 'left' }}>Period</th>
                <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Opening</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Closing</th>
                <th style={{ ...thSt, textAlign: 'right', color: '#15803D' }}>Joined</th>
                <th style={{ ...thSt, textAlign: 'right', color: '#DC2626' }}>Left</th>
                <th style={{ ...thSt, textAlign: 'right' }}>Churn Rate</th>
              </tr>
            </thead>
            <tbody>
              {r6Data.map((row, i) => (
                <tr key={`${row.period}-${row.company}`} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                  <td style={{ ...tdSt, color: '#9BA8B0' }}>{row.period}</td>
                  <td style={{ ...tdSt, color: '#18191B' }}>{row.company}</td>
                  <td style={numTd}>{row.prevCount}</td>
                  <td style={numTd}>{row.currCount}</td>
                  <td style={{ ...numTd, color: '#15803D', fontWeight: 600 }}>+{row.joined}</td>
                  <td style={{ ...numTd, color: row.left > 0 ? '#DC2626' : '#9BA8B0', fontWeight: 600 }}>{row.left > 0 ? `-${row.left}` : '0'}</td>
                  <td style={{ ...numTd, color: row.churnRate > 5 ? '#B45309' : '#9BA8B0', fontWeight: 600 }}>
                    {row.churnRate.toFixed(2)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </TblWrap>
        )}
      </Section>

      {/* ════ Report 7: Net Salary Payable (selectable month) ════ */}
      <Section title={`7. Net Salary Payable — ${monthLabel(r7Month)}`} sub="Company-wise net salary for the selected payroll month">
        <div style={{ display: 'flex', gap: 8, padding: '0.75rem 1.25rem', borderBottom: '1px solid #DFE7E3', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: '#5D6C7B', fontSize: '0.75rem', fontWeight: 600 }}>Month:</span>
          <select value={r7Month} onChange={e => setR7Month(e.target.value)}
            style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}>
            {availableMonths.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </div>
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Employees</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Net Pay (A-B-C)</th>
              <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>Total Net Pay (incl. advances)</th>
            </tr>
          </thead>
          <tbody>
            {r7Data.map((row, i) => (
              <tr key={row.company} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                <td style={{ ...tdSt, color: '#18191B' }}>{row.company}</td>
                <td style={numTd}>{row.count.toLocaleString('en-IN')}</td>
                <td style={{ ...numTd, color: '#9BA8B0' }}>{INR(row.netPay)}</td>
                <td style={{ ...numTd, color: '#15803D', fontWeight: 600 }}>{INR(row.totalNetPay)}</td>
              </tr>
            ))}
            <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
              <td style={{ ...tdSt, fontWeight: 700, color: '#5D6C7B', fontSize: '0.72rem', textTransform: 'uppercase' }}>Grand Total</td>
              <td style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>{r7Data.reduce((s,r)=>s+r.count,0)}</td>
              <td style={{ ...numTd, fontWeight: 700, color: '#5D6C7B' }}>{INR(r7Data.reduce((s,r)=>s+r.netPay,0))}</td>
              <td style={{ ...numTd, fontWeight: 700, color: '#15803D' }}>{INR(r7Data.reduce((s,r)=>s+r.totalNetPay,0))}</td>
            </tr>
          </tbody>
        </TblWrap>
      </Section>

      {/* ════ Captive Billing ════ */}
      <Section title="8. Captive Department Billing — Quarterly" sub="Bills raised from DevX to subsidiary entities each quarter · based on the Captive sheet's per-employee allocation %">
        {captiveBilling.quarters.length === 0
          ? <div style={{ padding: '1.5rem', textAlign: 'center', color: '#9BA8B0', fontSize: '0.82rem' }}>No captive billing data for the selected period</div>
          : (() => {
            const { quarters, billingCodes, devxCode } = captiveBilling;

            const fyGross   = quarters.reduce((s, q) => s + q.depts.reduce((ss, d) => ss + d.totalGross, 0), 0);
            const fyDevx    = quarters.reduce((s, q) => s + q.depts.reduce((ss, d) => ss + d.devxInternal, 0), 0);
            const fyBilling = {};
            billingCodes.forEach(c => {
              fyBilling[c] = quarters.reduce((s, q) => s + q.depts.reduce((ss, d) => ss + (d.billing[c] || 0), 0), 0);
            });

            return (
              <>
                <TblWrap>
                  <thead>
                    <tr>
                      <th style={{ ...thSt, textAlign: 'left', minWidth: 180 }}>Quarter / Department</th>
                      <th style={{ ...thSt, textAlign: 'right' }}>Total Gross</th>
                      <th style={{ ...thSt, textAlign: 'right' }}>{devxCode || 'DevX'} Share</th>
                      {billingCodes.map(c => (
                        <th key={c} style={{ ...thSt, textAlign: 'right', color: '#1C4942' }}>
                          Bill to {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {quarters.map(qb => (
                      <React.Fragment key={qb.quarter}>
                        <tr style={{ background: 'rgba(28,73,66,0.06)' }}>
                          <td colSpan={3 + billingCodes.length} style={{
                            ...tdSt, borderBottom: 'none',
                            color: '#1C4942', fontWeight: 700, fontSize: '0.78rem',
                            letterSpacing: '0.05em', textTransform: 'uppercase',
                            paddingTop: '0.75rem', paddingBottom: '0.5rem',
                          }}>
                            {qb.quarter} &nbsp;·&nbsp; {qb.rangeLabel}
                          </td>
                        </tr>

                        {qb.depts.map((d, i) => (
                          <tr key={d.department} style={{ background: i % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.015)' }}>
                            <td style={{ ...tdSt, color: '#18191B', paddingLeft: '2rem' }}>{d.department}</td>
                            <td style={{ ...numTd, color: '#18191B', fontWeight: 600 }}>{INR(d.totalGross)}</td>
                            <td style={{ ...numTd, color: '#9BA8B0' }}>{INR(d.devxInternal)}</td>
                            {billingCodes.map(c => (
                              <td key={c} style={{ ...numTd, color: '#1C4942', fontWeight: 600 }}>{INR(d.billing[c])}</td>
                            ))}
                          </tr>
                        ))}

                        <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '1px solid #DFE7E3', borderBottom: '2px solid #DFE7E3' }}>
                          <td style={{ ...tdSt, fontWeight: 700, color: '#9BA8B0', fontSize: '0.75rem', textTransform: 'uppercase' }}>
                            {qb.quarter} Total
                          </td>
                          <td style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>
                            {INR(qb.depts.reduce((s, d) => s + d.totalGross, 0))}
                          </td>
                          <td style={{ ...numTd, fontWeight: 700, color: '#5D6C7B' }}>
                            {INR(qb.depts.reduce((s, d) => s + d.devxInternal, 0))}
                          </td>
                          {billingCodes.map(c => (
                            <td key={c} style={{ ...numTd, fontWeight: 700, color: '#1C4942' }}>
                              {INR(qb.depts.reduce((s, d) => s + (d.billing[c] || 0), 0))}
                            </td>
                          ))}
                        </tr>
                      </React.Fragment>
                    ))}

                    {quarters.length > 1 && (
                      <tr style={{ background: 'rgba(28,73,66,0.06)', borderTop: '2px solid #DFE7E3' }}>
                        <td style={{ ...tdSt, fontWeight: 700, color: '#1C4942', textTransform: 'uppercase', fontSize: '0.75rem' }}>
                          FY Total
                        </td>
                        <td style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>{INR(fyGross)}</td>
                        <td style={{ ...numTd, fontWeight: 700, color: '#5D6C7B' }}>{INR(fyDevx)}</td>
                        {billingCodes.map(c => (
                          <td key={c} style={{ ...numTd, fontWeight: 700, color: '#1C4942' }}>{INR(fyBilling[c])}</td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </TblWrap>
                <div style={{ padding: '0.6rem 1.25rem', borderTop: '1px solid #DFE7E3', color: '#9BA8B0', fontSize: '0.7rem' }}>
                  Source: "{raw?.captiveSalary?.sources?.[fy] || 'Captive F.Y. 2026-27'}" sheet · Bill to entity = employee's monthly gross × that employee's allocation % for the entity · Only employees with Captive = Yes appear on this sheet
                </div>
              </>
            );
          })()
        }
      </Section>

      {/* ════ Section 9: Defined Contribution Plans ════ */}
      {(() => {
        const qCols = r9r10Data.cols;
        const ft = r9r10Data.fyTotal;
        const items9 = [
          { key: 'esic_employer', label: "Employer's Contribution to State Insurance Corporation (ESIC)", color: '#15803D' },
          { key: 'eps_ac10',      label: "Employer's EPS Contribution — AC-10",                           color: '#B45309' },
          { key: 'epf_ac01',      label: "Employer's Contribution to Provident Fund — EPF (AC-01)",       color: '#8b5cf6' },
        ];
        return (
          <Section title="9. Defined Contribution Plans — Employer's Contribution" sub="Quarterly employer statutory contributions (ESIC · EPS · EPF) — respects the company filter above">
            {qCols.length === 0
              ? <div style={{ padding: '1.5rem', textAlign: 'center', color: '#9BA8B0', fontSize: '0.82rem' }}>No data for selected FY</div>
              : (
              <TblWrap>
                <thead>
                  <tr>
                    <th style={{ ...thSt, textAlign: 'left', minWidth: 260 }}>Particulars</th>
                    {qCols.map(c => (
                      <th key={c.quarter} style={{ ...thSt, textAlign: 'right' }}>
                        <div>{c.quarter}</div>
                        <div style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, fontSize: '0.67rem', marginTop: 2 }}>{c.label}</div>
                      </th>
                    ))}
                    <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>FY {fy} Total</th>
                  </tr>
                </thead>
                <tbody>
                  {items9.map((item, i) => (
                    <tr key={item.key} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                      <td style={{ ...tdSt, color: '#18191B' }}>{item.label}</td>
                      {qCols.map(c => (
                        <td key={c.quarter} style={{ ...numTd, color: item.color, fontWeight: 600 }}>{INR(c[item.key])}</td>
                      ))}
                      <td style={{ ...numTd, fontWeight: 700, color: item.color }}>{INR(ft[item.key] || 0)}</td>
                    </tr>
                  ))}
                  <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                    <td style={{ ...tdSt, fontWeight: 700, color: '#9BA8B0', fontSize: '0.75rem', textTransform: 'uppercase' }}>Total Employer Contribution</td>
                    {qCols.map(c => (
                      <td key={c.quarter} style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>
                        {INR((c.esic_employer||0) + (c.eps_ac10||0) + (c.epf_ac01||0))}
                      </td>
                    ))}
                    <td style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>
                      {INR((ft.esic_employer||0) + (ft.eps_ac10||0) + (ft.epf_ac01||0))}
                    </td>
                  </tr>
                </tbody>
              </TblWrap>
            )}
            <div style={{ padding: '0.6rem 1.25rem', borderTop: '1px solid #DFE7E3', color: '#9BA8B0', fontSize: '0.7rem' }}>
              EPS (AC-10) = min(Basic × 8.33%, ₹1,250) per employee per month when PF is applicable · EPF (AC-1) = PF Employer − EPS
            </div>
          </Section>
        );
      })()}

      {/* ════ Section 10: Total PF / ESIC / PT ════ */}
      {(() => {
        const qCols = r9r10Data.cols;
        const ft = r9r10Data.fyTotal;
        const items10 = [
          { label: 'Total PF (Employee + Employer)',   color: '#8b5cf6', colVal: c => c.total_pf||0,   fyVal: ft.total_pf||0 },
          { label: 'Total ESIC (Employee + Employer)', color: '#15803D', colVal: c => c.total_esic||0, fyVal: ft.total_esic||0 },
          { label: 'Professional Tax (PT)',             color: '#1C4942', colVal: c => c.total_pt||0,   fyVal: ft.total_pt||0 },
        ];
        const grandFy = items10.reduce((s, i) => s + i.fyVal, 0);
        return (
          <Section title="10. Total PF, ESIC & Professional Tax Summary" sub="Combined employee + employer contributions, quarterly and FY-wise — respects the company filter above">
            {qCols.length === 0
              ? <div style={{ padding: '1.5rem', textAlign: 'center', color: '#9BA8B0', fontSize: '0.82rem' }}>No data for selected FY</div>
              : (
              <TblWrap>
                <thead>
                  <tr>
                    <th style={{ ...thSt, textAlign: 'left', minWidth: 260 }}>Particulars</th>
                    {qCols.map(c => (
                      <th key={c.quarter} style={{ ...thSt, textAlign: 'right' }}>
                        <div>{c.quarter}</div>
                        <div style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, fontSize: '0.67rem', marginTop: 2 }}>{c.label}</div>
                      </th>
                    ))}
                    <th style={{ ...thSt, textAlign: 'right', color: '#18191B' }}>FY {fy} Total</th>
                  </tr>
                </thead>
                <tbody>
                  {items10.map((item, i) => (
                    <tr key={item.label} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                      <td style={{ ...tdSt, color: '#18191B' }}>{item.label}</td>
                      {qCols.map(c => (
                        <td key={c.quarter} style={{ ...numTd, color: item.color, fontWeight: 600 }}>{INR(item.colVal(c))}</td>
                      ))}
                      <td style={{ ...numTd, fontWeight: 700, color: item.color }}>{INR(item.fyVal)}</td>
                    </tr>
                  ))}
                  <tr style={{ background: 'rgba(28,73,66,0.04)', borderTop: '2px solid #DFE7E3' }}>
                    <td style={{ ...tdSt, fontWeight: 700, color: '#9BA8B0', fontSize: '0.75rem', textTransform: 'uppercase' }}>Grand Total</td>
                    {qCols.map(c => (
                      <td key={c.quarter} style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>
                        {INR(items10.reduce((s, item) => s + item.colVal(c), 0))}
                      </td>
                    ))}
                    <td style={{ ...numTd, fontWeight: 700, color: '#18191B' }}>{INR(grandFy)}</td>
                  </tr>
                </tbody>
              </TblWrap>
            )}
            <div style={{ padding: '0.6rem 1.25rem', borderTop: '1px solid #DFE7E3', color: '#9BA8B0', fontSize: '0.7rem' }}>
              Total PF = PF Employee + PF Employer (EPF AC-1 + EPS AC-10) · Total ESIC = ESI Employee + ESI Employer
            </div>
          </Section>
        );
      })()}

      {/* ════ Reports 11 & 12: year-on-year comparison and increments ════ */}
      {prevFy && curFy && (
        <>
          <EmployeeComparisonReport rows={rows} prevFy={prevFy} curFy={curFy} quarter={quarter}
            companies={selectedCompanies} keyOf={personKey} deptInfo={deptInfo} />
          <IncrementReport rows={rows} prevFy={prevFy} curFy={curFy}
            companies={selectedCompanies} keyOf={personKey} deptInfo={deptInfo} />
        </>
      )}

      {/* ════ Employee Search Table ════ */}
      <Section title="13. All Employees" sub={r11Month === 'All' ? 'All payroll months — use the Month filter to narrow to one' : `Payroll month: ${monthLabel(r11Month)}`} defaultOpen={false}>
        {/* Filter controls */}
        <div style={{ display: 'flex', gap: 8, padding: '0.85rem 1.25rem', flexWrap: 'wrap', alignItems: 'center', borderBottom: '1px solid #DFE7E3' }}>
          <div style={{ position: 'relative' }}>
            <Search size={13} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: '#5D6C7B' }} />
            <input value={sfName} onChange={e => setSfName(e.target.value)} placeholder="Search name…"
              style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem 0.3rem 1.6rem', fontSize: '0.75rem', width: 160 }} />
          </div>
          {[
            { label: 'Month', state: r11Month, set: setR11Month, opts: [{ v: 'All', l: 'All Months' }, ...availableMonths.map(m => ({ v: m, l: monthLabel(m) }))] },
            { label: 'Captive', state: sfCaptive, set: setSfCaptive, opts: [{ v:'All', l:'All' }, { v:'Yes', l:'Captive' }, { v:'No', l:'Non-Captive' }] },
            { label: 'Branch', state: sfBranch, set: setSfBranch, opts: allBranches.map(b => ({ v: b, l: b })) },
            { label: 'Category', state: sfCat, set: setSfCat, opts: allCats.map(c => ({ v: c, l: c })) },
          ].map(({ label, state, set, opts }) => (
            <select key={label} value={state} onChange={e => set(e.target.value)}
              style={{ background: '#F9F9F9', color: '#9BA8B0', border: '1px solid #DFE7E3', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}>
              {opts.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
            </select>
          ))}
          <span style={{ color: '#9BA8B0', fontSize: '0.72rem', marginLeft: 4 }}>{empTableRows.length} employee-records</span>
        </div>
        <TblWrap>
          <thead>
            <tr>
              <th style={{ ...thSt, textAlign: 'left' }}>Name</th>
              <th style={{ ...thSt, textAlign: 'left' }}>Month</th>
              <th style={{ ...thSt, textAlign: 'left' }}>Company</th>
              <th style={{ ...thSt, textAlign: 'left' }}>Department</th>
              <th style={{ ...thSt, textAlign: 'left' }}>Branch</th>
              <th style={{ ...thSt, textAlign: 'left' }}>Category</th>
              <th style={{ ...thSt, textAlign: 'center' }}>Captive</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Gross</th>
              <th style={{ ...thSt, textAlign: 'right' }}>Net Pay</th>
            </tr>
          </thead>
          <tbody>
            {empTableRows.length === 0 && (
              <tr><td colSpan={9} style={{ ...tdSt, textAlign: 'center', color: '#9BA8B0' }}>No employees match the filter</td></tr>
            )}
            {empTableRows.slice(0, 200).map((r, i) => (
              <tr key={`${r.company}-${r.emp_number}-${r.month}-${i}`} style={{ background: i%2===0?'transparent':'rgba(0,0,0,0.015)' }}>
                <td style={{ ...tdSt, color: '#18191B' }}>{r.emp_name}</td>
                <td style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.75rem' }}>{monthLabel(r.month)}</td>
                <td style={{ ...tdSt, color: '#5D6C7B', fontSize: '0.75rem' }}>{CO_SHORT[r.company] || r.company}</td>
                <td style={{ ...tdSt, color: '#9BA8B0', fontSize: '0.75rem' }}>{r.department || '—'}</td>
                <td style={{ ...tdSt, color: '#9BA8B0', fontSize: '0.72rem' }}>{r.branch || '—'}</td>
                <td style={{ ...tdSt }}>
                  {r.category && r.category !== 'Employee'
                    ? <span style={{ background: 'rgba(245,158,11,0.15)', color: '#B45309', borderRadius: 4, padding: '1px 6px', fontSize: '0.67rem', fontWeight: 600 }}>{r.category}</span>
                    : <span style={{ color: '#9BA8B0', fontSize: '0.72rem' }}>Employee</span>}
                </td>
                <td style={{ ...tdSt, textAlign: 'center' }}>
                  {r.captive?.toLowerCase() === 'yes'
                    ? <span style={{ background: '#EAF4EF', color: '#1C4942', borderRadius: 4, padding: '1px 6px', fontSize: '0.67rem', fontWeight: 600 }}>Captive</span>
                    : <span style={{ color: '#9BA8B0', fontSize: '0.67rem' }}>—</span>}
                </td>
                <td style={{ ...numTd, color: '#15803D', fontWeight: 600 }}>{INR(r.gross)}</td>
                <td style={{ ...numTd, color: '#9BA8B0' }}>{INR(r.net_pay)}</td>
              </tr>
            ))}
            {empTableRows.length > 200 && (
              <tr><td colSpan={9} style={{ ...tdSt, textAlign: 'center', color: '#5D6C7B', fontSize: '0.72rem' }}>
                Showing first 200 of {empTableRows.length} — use filters to narrow down
              </td></tr>
            )}
          </tbody>
        </TblWrap>
      </Section>

    </div>
  );
}
