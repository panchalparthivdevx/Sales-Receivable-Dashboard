import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { C, Btn } from './ui';
import { dmy, isIso, DateBox } from './loanUi';

// Loans → a loan → Repayment Schedule: pieces shared by the schedule views — amounts (the server sends paise), the six columns, Excel
// and PDF exports, the read-only schedule table with its filters and cards, and the Excel-like grid used to type, paste or correct a
// schedule (Manual entry and Import). The grid never changes a value by itself: figures the server can work out from the others are
// shown as suggestions in empty cells and saved marked "calculated".

export const P2 = p => (p === null || p === undefined || p === '' || Number.isNaN(Number(p)) ? '—' : (Number(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const R2 = p => (P2(p) === '—' ? '—' : Number(p) < 0 ? `−₹${P2(-Number(p))}` : `₹${P2(p)}`);
export const COLS = [['no', 'Sr. No.'], ['date', 'Date of EMI'], ['principal', 'Principal Amount'], ['interest', 'Interest Amount'], ['emi', 'EMI Amount'], ['closing', 'Closing Balance']];
export const AMOUNTS = ['principal', 'interest', 'emi', 'closing'];
export const SRC_TONE = { 'Auto Generated': ['#175CD3', '#EFF8FF'], 'Imported from Lender': ['#067647', '#ECFDF3'], 'Manually Entered': ['#6656D6', '#EEEBFD'] };
export function SourceChip({ label, extra }) {
  const [c, bg] = SRC_TONE[label] || ['#475467', '#F2F4F7'];
  return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{label}{extra ? ` · ${extra}` : ''}</span>;
}
export const fyOf = iso => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
export const quarterOf = iso => { const m = +iso.slice(5, 7); return m >= 4 && m <= 6 ? 'Q1 (Apr–Jun)' : m >= 7 && m <= 9 ? 'Q2 (Jul–Sep)' : m >= 10 ? 'Q3 (Oct–Dec)' : 'Q4 (Jan–Mar)'; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthText = ym => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
/** "1,23,456.78" / "₹ 5,000" / 5000 → paise (null when empty, NaN when not an amount) — for the grid's totals only; the server decides */
export function toPaise(v) {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v ?? '').replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  if (!s) return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}
const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);

// ── Exports ──────────────────────────────────────────────────────────────────
function tableRows(rows) {
  return rows.map(r => [r.no, dmy(r.date), r.principal / 100, r.interest / 100, r.emi / 100, r.closing === null || r.closing === undefined ? '' : r.closing / 100]);
}
export function exportExcel({ title, meta, rows, file }) {
  const head = COLS.map(c => c[1]);
  const aoa = [[title], ...meta.map(([k, v]) => [k, String(v ?? '')]), [], head, ...tableRows(rows), ['', 'Total', sum(rows, 'principal') / 100, sum(rows, 'interest') / 100, sum(rows, 'emi') / 100, '']];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const first = meta.length + 3;
  for (let r = first; r < aoa.length; r++) for (let c = 2; c <= 5; c++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && typeof cell.v === 'number') cell.z = '#,##,##0.00'; }
  ws['!cols'] = [{ wch: 9 }, { wch: 13 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 20 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Repayment Schedule');
  XLSX.writeFile(wb, `${file || title}.xlsx`.replace(/[\\/:*?"<>|]+/g, '-'));
}
export function exportPdf({ title, meta, rows, file }) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  doc.setFontSize(13); doc.text(title, 40, 40);
  doc.setFontSize(8);
  meta.forEach(([k, v], i) => doc.text(`${k}: ${v ?? ''}`.slice(0, 120), 40, 58 + i * 11));
  const rs = p => (p === null || p === undefined ? '' : (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  autoTable(doc, {
    startY: 66 + meta.length * 11, head: [COLS.map(c => c[1] + (AMOUNTS.includes(c[0]) ? ' (Rs.)' : ''))],
    body: rows.map(r => [r.no, dmy(r.date), rs(r.principal), rs(r.interest), rs(r.emi), rs(r.closing)]),
    foot: [['', 'Total', rs(sum(rows, 'principal')), rs(sum(rows, 'interest')), rs(sum(rows, 'emi')), '']],
    styles: { fontSize: 7.5, cellPadding: 2.5 }, headStyles: { fillColor: [27, 36, 82] }, footStyles: { fillColor: [238, 235, 253], textColor: [26, 29, 46] },
    columnStyles: { 0: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
  });
  doc.save(`${file || title}.pdf`.replace(/[\\/:*?"<>|]+/g, '-'));
}

// ── Cards ────────────────────────────────────────────────────────────────────
export function Kpi({ label, value, sub, tone }) {
  return (
    <div style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 11, padding: '10px 12px', minWidth: 0 }}>
      <div style={{ fontSize: 10.5, color: '#7C87A0', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 15.5, fontWeight: 750, color: tone || '#1B2452', marginTop: 4, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
export const kpiGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 };
/** Totals and the figures of a schedule (paise) on `today` / `asOf` — scheduled, never "paid" */
export function scheduleFigures(rows, today, asOf, opening) {
  const pay = rows.filter(r => (r.emi || 0) > 0);
  const next = pay.find(r => r.date >= today) || null;
  const done = rows.filter(r => r.date <= asOf);
  const open0 = opening ?? (rows.length ? (rows[0].closing || 0) + (rows[0].principal || 0) : null);
  return { principal: sum(rows, 'principal'), interest: sum(rows, 'interest'), emi: sum(rows, 'emi'), count: pay.length, first: pay[0]?.date || '', last: rows[rows.length - 1]?.date || '',
    next, outstanding: done.length ? done[done.length - 1].closing : open0, remaining: pay.filter(r => r.date >= today).length,
    // principal and interest on different dates (a row with only one of them): the next of each
    split: rows.some(r => (r.principal || 0) > 0 && !(r.interest > 0)) || rows.some(r => (r.interest || 0) > 0 && !(r.principal > 0) && rows.some(x => (x.principal || 0) > 0 && x.date < r.date)),
    nextI: rows.find(r => r.date >= today && (r.interest || 0) > 0) || null, remainingI: rows.filter(r => r.date >= today && (r.interest || 0) > 0).length,
    nextP: rows.find(r => r.date >= today && (r.principal || 0) > 0) || null, remainingP: rows.filter(r => r.date >= today && (r.principal || 0) > 0).length };
}
export function ScheduleKpis({ rows, today, asOf, opening }) {
  const f = scheduleFigures(rows, today, asOf || today, opening);
  return (
    <div style={kpiGrid}>
      <Kpi label="Total Principal" value={R2(f.principal)} />
      <Kpi label="Total Interest" value={R2(f.interest)} />
      <Kpi label="Total Repayment" value={R2(f.emi)} />
      <Kpi label="Instalments" value={f.count} sub={`${f.remaining} from ${dmy(today)}`} />
      <Kpi label="First EMI" value={f.first ? dmy(f.first) : '—'} />
      <Kpi label="Last EMI" value={f.last ? dmy(f.last) : '—'} />
      <Kpi label="Next EMI" value={f.next ? R2(f.next.emi) : 'None due'} sub={f.next ? `on ${dmy(f.next.date)}` : ''} />
      {f.split && <Kpi label="Next Interest Due" value={f.nextI ? R2(f.nextI.interest) : 'None due'} sub={f.nextI ? `on ${dmy(f.nextI.date)} · ${f.remainingI} left` : ''} />}
      {f.split && <Kpi label="Next Principal Due" value={f.nextP ? R2(f.nextP.principal) : 'None due'} sub={f.nextP ? `on ${dmy(f.nextP.date)} · ${f.remainingP} left` : ''} />}
      <Kpi label="Scheduled Outstanding" value={f.outstanding === null || f.outstanding === undefined ? 'Not Available' : R2(f.outstanding)} sub={`as on ${dmy(asOf || today)} · as per schedule, not actual`} />
    </div>
  );
}

// ── The schedule table (read only) with its filters ──────────────────────────
const fbox = { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 120, flex: '1 1 130px' };
const flabel = { fontSize: 11, color: '#7C87A0', fontWeight: 650 };
export function useScheduleFilter(rows, today) {
  const [f, setF] = useState({ fy: '', q: '', month: '', from: '', to: '', when: 'all', asOf: today });
  useEffect(() => { if (today) setF(x => (x.asOf ? x : { ...x, asOf: today })); }, [today]);
  const fys = useMemo(() => [...new Set(rows.map(r => fyOf(r.date)))], [rows]);
  const months = useMemo(() => [...new Set(rows.filter(r => !f.fy || fyOf(r.date) === f.fy).map(r => r.date.slice(0, 7)))], [rows, f.fy]);
  const shown = useMemo(() => rows.filter(r => (!f.fy || fyOf(r.date) === f.fy) && (!f.q || quarterOf(r.date) === f.q) && (!f.month || r.date.slice(0, 7) === f.month)
    && (!isIso(f.from) || r.date >= f.from) && (!isIso(f.to) || r.date <= f.to) && (f.when === 'all' || (f.when === 'upcoming' ? r.date >= today : r.date < today))), [rows, f, today]);
  const active = !!(f.fy || f.q || f.month || isIso(f.from) || isIso(f.to) || f.when !== 'all');
  const view = (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 10, marginBottom: 12 }} className="c2-noprint">
      <label style={fbox}><span style={flabel}>Financial Year</span>
        <select className="ln-input" style={{ height: 34, fontSize: 12.5 }} value={f.fy} onChange={e => setF(x => ({ ...x, fy: e.target.value, month: '' }))}><option value="">All</option>{fys.map(y => <option key={y} value={y}>FY {y}</option>)}</select></label>
      <label style={fbox}><span style={flabel}>Quarter</span>
        <select className="ln-input" style={{ height: 34, fontSize: 12.5 }} value={f.q} onChange={e => setF(x => ({ ...x, q: e.target.value }))}><option value="">All</option>{['Q1 (Apr–Jun)', 'Q2 (Jul–Sep)', 'Q3 (Oct–Dec)', 'Q4 (Jan–Mar)'].map(q => <option key={q} value={q}>{q}</option>)}</select></label>
      <label style={fbox}><span style={flabel}>Month</span>
        <select className="ln-input" style={{ height: 34, fontSize: 12.5 }} value={f.month} onChange={e => setF(x => ({ ...x, month: e.target.value }))}><option value="">All</option>{months.map(m => <option key={m} value={m}>{monthText(m)}</option>)}</select></label>
      <div style={{ ...fbox, minWidth: 150 }}><span style={flabel}>From</span><DateBox id="ln-sf-from" value={f.from} onChange={v => setF(x => ({ ...x, from: v }))} label="From date" /></div>
      <div style={{ ...fbox, minWidth: 150 }}><span style={flabel}>To</span><DateBox id="ln-sf-to" value={f.to} onChange={v => setF(x => ({ ...x, to: v }))} label="To date" /></div>
      <label style={fbox}><span style={flabel}>Instalments</span>
        <select className="ln-input" style={{ height: 34, fontSize: 12.5 }} value={f.when} onChange={e => setF(x => ({ ...x, when: e.target.value }))}><option value="all">All</option><option value="upcoming">Upcoming</option><option value="past">Past (due date gone)</option></select></label>
      <div style={{ ...fbox, minWidth: 150 }}><span style={flabel}>Outstanding as on</span><DateBox id="ln-sf-asof" value={f.asOf} onChange={v => setF(x => ({ ...x, asOf: isIso(v) ? v : x.asOf }))} label="Outstanding as on" /></div>
      {active && <Btn kind="ghost" small onClick={() => setF({ fy: '', q: '', month: '', from: '', to: '', when: 'all', asOf: f.asOf })}>Clear filters</Btn>}
    </div>
  );
  return { f, shown, view, active };
}

const FLAG_SRC = { edited: ['Edited', '#6656D6'], calc: ['Calculated', '#175CD3'], ocr: ['Read by OCR', '#B54708'] };
export function ScheduleTable({ rows, maxHeight = 520, showSource, today }) {
  return (
    <div className="c2-scroll" style={{ overflow: 'auto', maxHeight, border: `1px solid ${C.border}`, borderRadius: 11 }}>
      <table className="ln-table" style={{ minWidth: 760 }}>
        <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
          <tr>{COLS.map(([k, l]) => <th key={k} className={k === 'no' || AMOUNTS.includes(k) ? 'num' : undefined}>{l}</th>)}{showSource && <th>Notes</th>}</tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: C.muted, padding: 20 }}>No instalments in this selection.</td></tr>}
          {rows.map((r, i) => {
            const marks = Object.entries(r.src || {}).filter(([, v]) => FLAG_SRC[v]).map(([k, v]) => `${COLS.find(c => c[0] === k)?.[1] || k}: ${FLAG_SRC[v][0]}`);
            return (
              <tr key={`${r.no}-${r.date}-${i}`} style={{ background: r.projected ? '#FBFAFF' : today && r.date < today ? '#FCFCFD' : undefined }}>
                <td className="num">{r.no}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{dmy(r.date)}{r.kind === 'moratorium' && <span style={{ marginLeft: 6, fontSize: 10, color: '#B54708', fontWeight: 700 }}>MORATORIUM</span>}{r.kind === 'capitalised' && <span style={{ marginLeft: 6, fontSize: 10, color: '#B54708', fontWeight: 700 }}>CAPITALISED</span>}</td>
                <td className="num">{P2(r.principal)}</td><td className="num">{P2(r.interest)}</td><td className="num" style={{ fontWeight: 650 }}>{P2(r.emi)}</td><td className="num">{P2(r.closing)}</td>
                {showSource && <td style={{ fontSize: 11, color: C.muted }}>{r.projected && <span style={{ color: '#6656D6', fontWeight: 700 }}>Projected{r.rate !== null && r.rate !== undefined ? ` at ${r.rate}%` : ''}. </span>}{r.rate_note ? `${r.rate_note}. ` : ''}{marks.join(' · ')}{(r.flags || []).length ? <span style={{ color: '#B54708' }}> ⚠ {r.flags.join(', ').replace(/_/g, ' ')}</span> : ''}</td>}
              </tr>
            );
          })}
        </tbody>
        {rows.length > 0 && (
          <tfoot style={{ position: 'sticky', bottom: 0, zIndex: 2 }}>
            <tr><td /><td>Total ({rows.filter(r => (r.emi || 0) > 0).length})</td><td className="num">{P2(sum(rows, 'principal'))}</td><td className="num">{P2(sum(rows, 'interest'))}</td><td className="num">{P2(sum(rows, 'emi'))}</td><td />{showSource && <td />}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// ── The editing grid ─────────────────────────────────────────────────────────
/** rows: [[no, date, principal, interest, emi, closing], …] of text; checked: the server's check (flags, suggestions, sources) by row */
const TONE = { error: ['#FEF3F2', '#F04438'], warn: ['#FFFAEB', '#F79009'], info: ['#F5F8FF', '#B2CCFF'] };
const amountText = t => { const p = toPaise(t); return p === null || Number.isNaN(p) ? t : P2(p); };
export function ScheduleGrid({ rows, onChange, checked, readOnly, maxRows = 720, ariaLabel = 'Repayment schedule' }) {
  const box = useRef(null);
  const undo = useRef([]);
  const [focus, setFocus] = useState(null);
  const set = (next, keep = true) => { if (keep) undo.current = [...undo.current.slice(-49), rows]; onChange(next); };
  const go = (r, c) => { const el = box.current && box.current.querySelector(`input[data-r="${r}"][data-c="${c}"]`); if (el) { el.focus(); el.select?.(); } };
  // a row just added: its first date cell gets the focus once it is on the screen
  useEffect(() => {
    if (!focus) return;
    const el = box.current && box.current.querySelector(`input[data-r="${focus[0]}"][data-c="${focus[1]}"]`);
    if (el) el.focus();
    setFocus(null);
  }, [focus]);
  const edit = (r, c, v) => set(rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  function paste(e, r, c) {
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, '').replace(/\n+$/, '').split('\n').map(l => l.split('\t'));
    const next = rows.map(x => [...x]);
    lines.forEach((cells, i) => {
      const ri = r + i;
      if (ri >= maxRows) return;
      while (next.length <= ri) next.push(['', '', '', '', '', '']);
      cells.forEach((v, j) => { if (c + j < 6) next[ri][c + j] = String(v).trim(); });
    });
    set(next);
  }
  function key(e, r, c) {
    const el = e.currentTarget;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undo.current.length) { e.preventDefault(); const prev = undo.current.pop(); onChange(prev); return; }
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.altKey)) { e.preventDefault(); go(Math.min(rows.length - 1, r + 1), c); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(Math.max(0, r - 1), c); }
    else if (e.key === 'ArrowLeft' && el.selectionStart === 0 && el.selectionEnd === 0 && c > 0) { e.preventDefault(); go(r, c - 1); }
    else if (e.key === 'ArrowRight' && el.selectionStart === el.value.length && c < 5) { e.preventDefault(); go(r, c + 1); }
  }
  // totals of what is typed, with the suggested (calculated) figures of empty cells
  const totals = ['principal', 'interest', 'emi'].map((k, i) => rows.reduce((a, row, ri) => {
    const p = toPaise(row[i + 2]);
    if (p !== null && !Number.isNaN(p)) return a + p;
    const ck = checked && checked[ri];
    return a + (ck && ck.src && ck.src[k] === 'calc' ? ck[k] || 0 : 0);
  }, 0));
  return (
    <div>
      <div ref={box} className="c2-scroll" style={{ overflow: 'auto', maxHeight: 560, border: `1px solid ${C.border}`, borderRadius: 11 }} role="group" aria-label={ariaLabel}>
        <table className="ln-table" style={{ minWidth: 860 }}>
          <thead style={{ position: 'sticky', top: 0, zIndex: 3 }}>
            <tr>{COLS.map(([k, l]) => <th key={k} className={AMOUNTS.includes(k) ? 'num' : undefined} style={{ minWidth: k === 'no' ? 70 : k === 'date' ? 130 : 140 }}>{l}</th>)}<th style={{ width: 120 }}>Check</th>{!readOnly && <th style={{ width: 40 }} aria-label="Remove row" />}</tr>
          </thead>
          <tbody>
            {rows.map((row, r) => {
              const ck = checked && checked[r];
              const flags = (ck && ck.flags) || [];
              const worst = flags.some(f => f.level === 'error') ? 'error' : flags.some(f => f.level === 'warn') ? 'warn' : flags.length ? 'info' : '';
              return (
                <tr key={r}>
                  {COLS.map(([k, l], c) => {
                    const fl = flags.filter(f => f.field === k);
                    const lvl = fl.some(f => f.level === 'error') ? 'error' : fl.some(f => f.level === 'warn') ? 'warn' : fl.length ? 'info' : '';
                    const src = ck && ck.src && ck.src[k];
                    const suggest = !String(row[c] || '').trim() && src === 'calc' && ck[k] !== null && ck[k] !== undefined ? (k === 'date' ? dmy(ck[k]) : k === 'no' ? String(ck[k]) : P2(ck[k])) : '';
                    return (
                      <td key={k} style={{ padding: 3, background: lvl ? TONE[lvl][0] : undefined }} title={[...fl.map(f => f.text), src === 'calc' ? 'Calculated from the other figures — saved marked "calculated"' : src === 'edited' ? 'Changed by you — the lender\'s figure was different' : src === 'ocr' ? 'Read from a scan (OCR)' : ''].filter(Boolean).join('\n') || undefined}>
                        <input data-r={r} data-c={c} className="ln-input" readOnly={readOnly} value={row[c] ?? ''} placeholder={suggest} aria-label={`${l}, row ${r + 1}`} aria-invalid={lvl === 'error' ? 'true' : undefined}
                          onChange={e => edit(r, c, e.target.value)} onKeyDown={e => key(e, r, c)} onPaste={e => !readOnly && paste(e, r, c)}
                          onBlur={e => { if (AMOUNTS.includes(k) && e.target.value.trim()) { const t = amountText(e.target.value); if (t !== e.target.value) edit(r, c, t); } }}
                          style={{ height: 32, fontSize: 12.5, textAlign: AMOUNTS.includes(k) || k === 'no' ? 'right' : 'left', fontVariantNumeric: 'tabular-nums', borderColor: lvl ? TONE[lvl][1] : src === 'edited' ? '#9E8CF5' : undefined, fontStyle: src === 'calc' ? 'italic' : undefined, background: src === 'ocr' && ck.conf && ck.conf[k] < 60 ? '#FFFCF5' : undefined }} />
                      </td>
                    );
                  })}
                  <td style={{ fontSize: 11, color: worst === 'error' ? C.red : worst === 'warn' ? C.amber : C.green, whiteSpace: 'nowrap' }} title={flags.map(f => f.text).join('\n') || undefined}>
                    {!ck ? '' : worst === 'error' ? `✕ ${flags.filter(f => f.level === 'error').length} to fix` : worst === 'warn' ? `⚠ ${flags.filter(f => f.level === 'warn').length} to check` : '✓'}
                  </td>
                  {!readOnly && <td style={{ padding: 3 }}><button type="button" className="ln-iconbtn" aria-label={`Remove row ${r + 1}`} title="Remove this row" onClick={() => set(rows.filter((_, i) => i !== r))}>✕</button></td>}
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', color: C.muted, padding: 20 }}>No rows yet — add rows, create them from the tenure, or paste from Excel.</td></tr>}
          </tbody>
          <tfoot style={{ position: 'sticky', bottom: 0, zIndex: 3 }}>
            <tr><td /><td>Total ({rows.length} row{rows.length === 1 ? '' : 's'})</td>{totals.map((t, i) => <td key={i} className="num">{P2(t)}</td>)}<td /><td />{!readOnly && <td />}</tr>
          </tfoot>
        </table>
      </div>
      {!readOnly && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
          <Btn kind="soft" small onClick={() => { set([...rows, [String(rows.length + 1), '', '', '', '', '']]); setFocus([rows.length, 1]); }} disabled={rows.length >= maxRows}>+ Add row</Btn>
          <Btn kind="ghost" small disabled={!undo.current.length} onClick={() => { const prev = undo.current.pop(); if (prev) onChange(prev); }}>↶ Undo</Btn>
          <span style={{ fontSize: 11.5, color: C.faint }}>Tab / Enter / arrow keys move between cells · paste several rows copied from Excel into any cell · Ctrl+Z undoes</span>
        </div>
      )}
    </div>
  );
}
