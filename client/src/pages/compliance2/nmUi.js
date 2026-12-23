import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { C, Btn, Modal } from './ui';
import { Fld, Money, DateBox, indian, dmy, isIso } from './loanUi';

// Notice Management (Compliance Vr.2.0 → Notice Management, 22 Dec 2026) — pieces shared by its screens. The look is the Loans tab's
// (navy hero, lavender pills, white cards, ln-* form controls); colours of urgency follow the brief: red overdue, orange today / 3 days,
// yellow 4–7 days, blue upcoming, green completed, grey closed.

export const NmCtx = createContext(null);
export const useNm = () => useContext(NmCtx);

// ── Formats ───────────────────────────────────────────────────────────────────
export const rs = v => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? '—' : `₹${indian(Number(v).toFixed(2))}`);
export const rs0 = v => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? '—' : `₹${indian(v)}`);
export const d8 = s => (s ? dmy(String(s).slice(0, 10)) : '—');
export const ist = s => (s ? new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const daysText = d => (d === null || d === undefined ? '—' : d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? 'Due today' : `${d} day${d === 1 ? '' : 's'} left`);
export const fyLabel = fy => (fy ? `FY ${fy}` : '—');
export function fyList(today, back = 9, ahead = 1) {
  const y = +String(today).slice(0, 4), m = +String(today).slice(5, 7);
  const s = m >= 4 ? y : y - 1;
  const out = [];
  for (let i = s + ahead; i >= s - back; i--) out.push(`${i}-${String((i + 1) % 100).padStart(2, '0')}`);
  return out;
}
export const addDays = (iso, n) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const errorsOf = e => (e && e.response && e.response.data && e.response.data.errors) || {};
export const toNum = v => (v === '' || v === null || v === undefined ? '' : String(v));

// ── Urgency, status, priority ─────────────────────────────────────────────────
export const URG = {
  overdue: ['Overdue', '#B42318', '#FEF3F2'], soon: ['Due ≤ 3 days', '#C4320A', '#FFF4ED'], week: ['Due in 4–7 days', '#A15C07', '#FEF7C3'], upcoming: ['Upcoming', '#175CD3', '#EFF8FF'],
  done: ['Completed', '#067647', '#ECFDF3'], closed: ['Closed', '#475467', '#F2F4F7'], none: ['No open action', '#475467', '#F2F4F7'],
};
export const urgOf = days => (days === null || days === undefined ? 'none' : days < 0 ? 'overdue' : days <= 3 ? 'soon' : days <= 7 ? 'week' : 'upcoming');
export function Urg({ u, children, title }) {
  const [l, c, bg] = URG[u] || URG.none;
  return <span title={title || l} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}><span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 7, background: c }} />{children || l}</span>;
}
const STAGE_TONE = { new: ['#0E8C7F', '#E6F6F3'], open: ['#6656D6', '#EEEBFD'], closed: ['#067647', '#ECFDF3'], reopened: ['#B54708', '#FFFAEB'] };
export function CaseStatus({ row, name, stage }) {
  const st = row ? (row.flags && row.flags.closed ? 'closed' : row.stage) : stage;
  const [c, bg] = STAGE_TONE[st] || STAGE_TONE.open;
  return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{row ? (row.flags && row.flags.closed ? 'Closed' : row.status_name) : name}{row && row.archived ? ' · archived' : ''}</span>;
}
export function Prio({ id, name, list }) {
  const p = (list || []).find(x => x.id === id);
  const c = (p && p.color) || '#475467';
  if (!name && !p) return <span style={{ color: C.faint }}>—</span>;
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 650, color: c, whiteSpace: 'nowrap' }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: c }} />{name || p.name}</span>;
}
export const KIND = { reply: 'Reply', target: 'Internal target', hearing: 'Hearing', follow_up: 'Follow-up', payment: 'Payment', appeal: 'Appeal', approval: 'Approval', documents: 'Document submission', task: 'Task', closed: 'Closed' };
export const KIND_COLOR = { reply: '#6656D6', target: '#0E8C7F', hearing: '#175CD3', follow_up: '#B54708', payment: '#B42318', appeal: '#9E2A6B', approval: '#5543B2', documents: '#0E7090', task: '#475467', closed: '#475467' };

// ── Styles of the notice screens (on top of LoanStyle's ln-* classes) ─────────
export function NmStyle() {
  return (
    <style>{`
      .c2 .nm-card { background: #fff; border: 1px solid ${C.border}; border-radius: 14px; padding: 18px; margin-bottom: 16px; min-width: 0; }
      .c2 .nm-h { margin: 0; font-size: 15px; color: #1B2452; }
      .c2 .nm-sub { font-size: 12px; color: ${C.muted}; margin-top: 2px; line-height: 1.45; }
      .c2 .nm-bar { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; background: #F8F9FD; border: 1px solid ${C.border}; border-radius: 11px; padding: 12px; margin-bottom: 14px; }
      .c2 .nm-kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(178px, 1fr)); gap: 12px; margin-bottom: 18px; }
      .c2 .nm-kpi { text-align: left; background: #fff; border: 1px solid ${C.border}; border-radius: 13px; padding: 14px 15px; cursor: pointer; font-family: inherit; min-width: 0; position: relative; overflow: hidden; }
      .c2 .nm-kpi:hover { border-color: ${C.lavLine}; box-shadow: 0 6px 16px rgba(27,36,82,0.08); }
      .c2 .nm-kpi::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--tone); }
      .c2 .nm-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
      .c2 .nm-three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
      @media (max-width: 1100px) { .c2 .nm-three { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @media (max-width: 820px) { .c2 .nm-two, .c2 .nm-three { grid-template-columns: minmax(0, 1fr); } }
      .c2 .nm-table { width: 100%; border-collapse: separate; border-spacing: 0; }
      .c2 .nm-table th { text-align: left; padding: 9px 10px; font-size: 10.5px; font-weight: 700; color: #7C87A0; text-transform: uppercase; letter-spacing: .4px; background: #F8F9FD; border-bottom: 1px solid ${C.border}; white-space: nowrap; position: sticky; top: 0; z-index: 2; }
      .c2 .nm-table td { padding: 9px 10px; font-size: 12.5px; color: #344054; border-bottom: 1px solid #EDF0F6; vertical-align: top; background: #fff; }
      .c2 .nm-table td.num, .c2 .nm-table th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .c2 .nm-table tr:hover td { background: #FAF9FF; }
      .c2 .nm-table tfoot td { font-weight: 700; background: #FAFAFE; position: sticky; bottom: 0; }
      .c2 .nm-table .nm-stick { position: sticky; left: 0; z-index: 1; box-shadow: 6px 0 8px -6px rgba(16,24,40,0.14); }
      .c2 .nm-table th.nm-stick { z-index: 3; }
      .c2 .nm-table .nm-stick-r { position: sticky; right: 0; z-index: 1; box-shadow: -6px 0 8px -6px rgba(16,24,40,0.14); }
      .c2 .nm-table th.nm-stick-r { z-index: 3; }
      .c2 .nm-resize { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
      .c2 .nm-resize:hover { background: ${C.lavLine}; }
      .c2 .nm-sortbtn { border: none; background: none; font: inherit; color: inherit; text-transform: inherit; letter-spacing: inherit; cursor: pointer; padding: 0; display: inline-flex; gap: 4px; align-items: center; }
      .c2 .nm-chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid ${C.border}; background: #fff; border-radius: 999px; padding: 5px 11px; font-size: 12px; cursor: pointer; font-family: inherit; color: #485570; }
      .c2 .nm-chip[aria-pressed="true"], .c2 .nm-chip[aria-selected="true"] { background: #EEEBFC; border-color: #C9BFEE; color: #5543B2; font-weight: 700; }
      .c2 .nm-tl { position: relative; padding-left: 22px; }
      .c2 .nm-tl::before { content: ''; position: absolute; left: 7px; top: 4px; bottom: 4px; width: 2px; background: ${C.line}; }
      .c2 .nm-tl > div { position: relative; margin-bottom: 12px; }
      .c2 .nm-tl > div::before { content: ''; position: absolute; left: -19px; top: 4px; width: 10px; height: 10px; border-radius: 10px; background: var(--dot, ${C.lav}); box-shadow: 0 0 0 3px #fff; }
      .c2 .nm-drop { border: 2px dashed ${C.lavLine}; border-radius: 12px; padding: 18px; text-align: center; background: #FBFAFF; color: ${C.muted}; font-size: 13px; }
      .c2 .nm-drop.on { background: ${C.lavSoft}; border-color: ${C.lav}; color: ${C.lav}; }
      .c2 .nm-kanban { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 8px; align-items: flex-start; }
      .c2 .nm-col { flex: 0 0 260px; background: #F8F9FD; border: 1px solid ${C.border}; border-radius: 12px; padding: 10px; min-height: 120px; }
      .c2 .nm-col.over { border-color: ${C.lav}; background: ${C.lavSoft}; }
      .c2 .nm-kcard { background: #fff; border: 1px solid ${C.border}; border-radius: 10px; padding: 9px 10px; margin-bottom: 8px; cursor: grab; font-size: 12px; }
      .c2 .nm-kcard:hover { border-color: ${C.lavLine}; }
      .c2 .nm-wtabs { display: flex; gap: 2px; overflow-x: auto; border-bottom: 1px solid ${C.border}; margin-bottom: 14px; }
      .c2 .nm-wtabs button { border: none; background: none; padding: 9px 12px; font: inherit; font-size: 12.5px; color: ${C.muted}; cursor: pointer; border-bottom: 2px solid transparent; white-space: nowrap; }
      .c2 .nm-wtabs button[aria-selected="true"] { color: ${C.lav}; border-bottom-color: ${C.lav}; font-weight: 700; }
      .c2 .nm-sum { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px 16px; }
      .c2 .nm-k { font-size: 10.5px; color: #7C87A0; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; }
      .c2 .nm-v { font-size: 13px; color: ${C.text}; margin-top: 3px; overflow-wrap: anywhere; }
      .c2 .nm-rec { border: 1px solid ${C.border}; border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; background: #fff; }
      .c2 .nm-rec h4 { margin: 0; font-size: 13.5px; color: #1B2452; }
      .c2 .nm-gst td { padding: 4px 6px; }
      .c2 .nm-gst .ln-input { height: 34px; }
      .c2 .nm-sec { font-size: 12px; font-weight: 800; color: #1B2452; text-transform: uppercase; letter-spacing: .6px; margin: 22px 0 12px; display: flex; align-items: center; gap: 10px; }
      .c2 .nm-sec::after { content: ''; flex: 1; height: 1px; background: ${C.line}; }
      @media print { .c2 .nm-noprint { display: none !important; } }
    `}</style>
  );
}

// ── Form controls (label + control + error, the Loans form's look) ────────────
let seq = 0;
const useFid = p => { const r = useRef(null); if (!r.current) { seq += 1; r.current = `nm-${p || 'f'}-${seq}`; } return r.current; };
export function TextF({ label, value, onChange, error, hint, warn, required, placeholder, type = 'text', style, disabled, maxLength }) {
  const id = useFid('t');
  return <Fld id={id} label={label} required={required} error={error} hint={hint} warn={warn} style={style}><input id={id} className="ln-input" type={type} value={value ?? ''} placeholder={placeholder} disabled={disabled} maxLength={maxLength} aria-invalid={error ? 'true' : undefined} onChange={e => onChange(e.target.value)} /></Fld>;
}
export function AreaF({ label, value, onChange, error, hint, required, rows = 3, placeholder, style }) {
  const id = useFid('a');
  return <Fld id={id} label={label} required={required} error={error} hint={hint} style={style}><textarea id={id} className="ln-input" rows={rows} value={value ?? ''} placeholder={placeholder} aria-invalid={error ? 'true' : undefined} onChange={e => onChange(e.target.value)} style={{ height: 'auto', minHeight: rows * 22 + 16, padding: '9px 11px', resize: 'vertical', lineHeight: 1.45 }} /></Fld>;
}
export function SelF({ label, value, onChange, options, error, hint, warn, required, placeholder = 'Select', style, disabled }) {
  const id = useFid('s');
  return (
    <Fld id={id} label={label} required={required} error={error} hint={hint} warn={warn} style={style}>
      <select id={id} className="ln-input" value={value ?? ''} disabled={disabled} aria-invalid={error ? 'true' : undefined} onChange={e => onChange(e.target.value)}>
        {placeholder !== null && <option value="">{placeholder}</option>}
        {options.map(o => (Array.isArray(o) ? <option key={o[0]} value={o[0]} disabled={o[2]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
      </select>
    </Fld>
  );
}
export function DateF({ label, value, onChange, error, hint, warn, required, style }) {
  const id = useFid('d');
  return <Fld id={id} label={label} required={required} error={error} hint={hint} warn={warn} style={style}><DateBox id={id} value={value || ''} onChange={onChange} invalid={!!error} label={label} /></Fld>;
}
export function MoneyF({ label, value, onChange, error, hint, required, style, readOnly }) {
  const id = useFid('m');
  return <Fld id={id} label={label} required={required} error={error} hint={hint} style={style}><Money id={id} value={value} onChange={onChange} invalid={!!error} label={label} readOnly={readOnly} /></Fld>;
}
/** Multi-select as a checkbox drop-down in the ln-input look. options: [[value, label]] */
export function MultiF({ label, value = [], onChange, options, hint, error, style, placeholder = 'Select' }) {
  const id = useFid('ms');
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const k = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [open]);
  const text = !value.length ? placeholder : value.length <= 2 ? value.map(v => (options.find(o => o[0] === v) || [v, v])[1]).join(', ') : `${value.length} selected`;
  return (
    <Fld id={id} label={label} hint={hint} error={error} style={style}>
      <div ref={ref} style={{ position: 'relative' }}>
        <button id={id} type="button" className="ln-input" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(o => !o)} style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, color: value.length ? C.text : C.faint }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</span><span aria-hidden="true" style={{ color: C.muted }}>▾</span>
        </button>
        {open && (
          <div role="listbox" aria-multiselectable="true" style={{ position: 'absolute', zIndex: 45, top: '100%', left: 0, right: 0, minWidth: 220, marginTop: 4, background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.16)', maxHeight: 280, overflow: 'auto', padding: 5 }}>
            {value.length > 0 && <button type="button" className="ln-link" onClick={() => onChange([])} style={{ display: 'block', padding: '4px 8px', fontSize: 12 }}>Clear</button>}
            {options.length === 0 && <div style={{ padding: 8, fontSize: 12, color: C.muted }}>Nothing to choose</div>}
            {options.map(([v, l]) => (
              <label key={v} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '5px 8px', fontSize: 12.5, cursor: 'pointer', borderRadius: 6, background: value.includes(v) ? C.lavSoft : 'transparent' }}>
                <input type="checkbox" checked={value.includes(v)} onChange={() => onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v])} /> {l}
              </label>
            ))}
          </div>
        )}
      </div>
    </Fld>
  );
}
export const Grid = ({ cols = 4, children, style }) => <div className="ln-grid" style={{ gridTemplateColumns: cols === 4 ? undefined : `repeat(${cols}, minmax(0, 1fr))`, ...style }}>{children}</div>;
export const Sec = ({ children, right }) => <div className="nm-sec"><span>{children}</span>{right}</div>;
export const KV = ({ k, v, title }) => <div style={{ minWidth: 0 }} title={title}><div className="nm-k">{k}</div><div className="nm-v">{v === '' || v === null || v === undefined ? '—' : v}</div></div>;

// ── Actions menu (the Loans register's Actions ▾) ─────────────────────────────
export function ActionMenu({ items, onAction, label = 'Actions', aria, width = 210 }) {
  const [open, setOpen] = useState(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(null);
    const k = e => { if (e.key === 'Escape') { close(); if (btn.current) btn.current.focus(); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', k);
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', k); window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [open]);
  const shown = items.filter(Boolean);
  return (
    <>
      <button ref={btn} type="button" className="ln-link" aria-haspopup="menu" aria-expanded={!!open} aria-label={aria} onMouseDown={e => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}
        onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); const h = Math.min(420, shown.length * 34 + 12); setOpen(open ? null : { top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8)), left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 10)) }); }}>{label} ▾</button>
      {open && (
        <div role="menu" onMouseDown={e => e.stopPropagation()} style={{ position: 'fixed', top: open.top, left: open.left, width, maxHeight: 420, overflow: 'auto', zIndex: 1200, background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.18)', padding: 5 }}>
          {shown.map(([k, l, disabled, tone], i) => (
            <button key={k} type="button" role="menuitem" autoFocus={i === 0} disabled={disabled} title={typeof disabled === 'string' ? disabled : undefined} onClick={() => { setOpen(null); onAction(k); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '8px 10px', borderRadius: 7, fontSize: 13, color: tone === 'danger' ? C.red : C.text, cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: disabled ? 0.45 : 1 }}
              onMouseEnter={e => { e.currentTarget.style.background = C.lavSoft; }} onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}>{l}</button>
          ))}
        </div>
      )}
    </>
  );
}

/** A small form in a pop-up: title, children, Save / Cancel; busy disables both */
export function FormModal({ title, onClose, onSave, saving, children, width = 760, saveText = 'Save', danger, note }) {
  return (
    <Modal title={title} onClose={() => { if (!saving) onClose(); }} width={width}>
      <form onSubmit={e => { e.preventDefault(); onSave(); }}>
        {children}
        {note && <div className="ln-hint" style={{ marginTop: 12 }}>{note}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <Btn kind="ghost" onClick={onClose} disabled={saving}>Cancel</Btn>
          <Btn kind={danger ? 'danger' : 'primary'} type="submit" disabled={saving}>{saving ? 'Saving…' : saveText}</Btn>
        </div>
      </form>
    </Modal>
  );
}

export const Empty = ({ children, pad = 28 }) => <div style={{ textAlign: 'center', color: C.muted, padding: pad, fontSize: 13 }}>{children}</div>;
export const Loading = ({ children = 'Loading…' }) => <div role="status" style={{ textAlign: 'center', color: C.muted, padding: 28, fontSize: 13 }}>{children}</div>;

// ── Excel / PDF ───────────────────────────────────────────────────────────────
const fileName = s => String(s).replace(/[\\/:*?"<>|]+/g, '-');
/** cols: [{ key, label, type: text | money | date | int | days }]; rows: objects; meta: [[label, value]] shown on top */
export function exportXlsx({ title, meta = [], cols, rows, totals, file, sheet = 'Report' }) {
  const val = (c, r) => { const v = r[c.key]; if (c.type === 'money') return v === null || v === undefined || v === '' ? '' : Number(v); if (c.type === 'date') return isIso(String(v || '').slice(0, 10)) ? dmy(String(v).slice(0, 10)) : (v || ''); if (c.type === 'int' || c.type === 'days') return v === null || v === undefined || v === '' ? '' : Number(v); if (Array.isArray(v)) return v.join(', '); return v === null || v === undefined ? '' : String(v); };
  const aoa = [[title], ...meta.map(([k, v]) => [k, String(v ?? '')]), [], cols.map(c => c.label + (c.type === 'money' ? ' (₹)' : '')), ...rows.map(r => cols.map(c => val(c, r)))];
  if (totals) aoa.push(cols.map((c, i) => (totals[c.key] !== undefined ? (c.type === 'money' || c.type === 'int' ? Number(totals[c.key]) : totals[c.key]) : i === 0 ? 'Total' : '')));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const first = meta.length + 3;
  cols.forEach((c, ci) => { if (c.type !== 'money') return; for (let r = first; r < aoa.length; r++) { const cell = ws[XLSX.utils.encode_cell({ r, c: ci })]; if (cell && typeof cell.v === 'number') cell.z = '#,##,##0.00'; } });
  ws['!cols'] = cols.map(c => ({ wch: c.type === 'money' ? 16 : c.type === 'date' ? 12 : Math.min(40, Math.max(10, c.label.length + 2)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheet.slice(0, 31));
  XLSX.writeFile(wb, `${fileName(file || title)}.xlsx`);
}
export function exportPdf({ title, meta = [], cols, rows, totals, file, landscape = true }) {
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  doc.setFillColor(27, 36, 82); doc.rect(0, 0, W, 46, 'F');
  doc.setTextColor(255, 255, 255); doc.setFontSize(13); doc.text(title, 32, 28);
  doc.setFontSize(8); doc.text(`Compliance Dashboard Vr.2.0 · Notice Management · generated ${ist(new Date().toISOString())} IST`, 32, 40);
  doc.setTextColor(26, 29, 46);
  meta.forEach(([k, v], i) => doc.text(`${k}: ${v ?? ''}`.slice(0, 170), 32, 62 + i * 11));
  const fmt = (c, v) => { if (v === null || v === undefined || v === '') return ''; if (c.type === 'money') return `Rs. ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; if (c.type === 'date') return isIso(String(v).slice(0, 10)) ? dmy(String(v).slice(0, 10)) : String(v); if (Array.isArray(v)) return v.join(', '); return String(v).replace(/₹/g, 'Rs. '); };
  autoTable(doc, {
    startY: 70 + meta.length * 11, head: [cols.map(c => c.label)], body: rows.map(r => cols.map(c => fmt(c, r[c.key]))),
    foot: totals ? [cols.map((c, i) => (totals[c.key] !== undefined ? fmt(c, totals[c.key]) : i === 0 ? 'Total' : ''))] : undefined,
    styles: { fontSize: cols.length > 14 ? 6 : 7.2, cellPadding: 2.4, overflow: 'linebreak' }, headStyles: { fillColor: [27, 36, 82], fontSize: cols.length > 14 ? 6 : 7.2 },
    footStyles: { fillColor: [238, 235, 253], textColor: [26, 29, 46] }, alternateRowStyles: { fillColor: [248, 249, 253] },
    columnStyles: Object.fromEntries(cols.map((c, i) => [i, c.type === 'money' || c.type === 'int' || c.type === 'days' ? { halign: 'right' } : {}])),
    didDrawPage: () => { const p = doc.internal.getNumberOfPages(); doc.setFontSize(7); doc.setTextColor(120); doc.text(`Page ${p}`, W - 60, doc.internal.pageSize.getHeight() - 14); },
  });
  doc.save(`${fileName(file || title)}.pdf`);
}

/** The filters in words, for the top of an export */
export function filterText(f, meta) {
  if (!f) return '';
  const nameOf = (list, id, k = 'name') => { const x = (list || []).find(y => y.id === id); return x ? x[k] || x.short_code || x.name : id; };
  const parts = [];
  if (f.companies && f.companies.length) parts.push(`Company: ${f.companies.map(id => nameOf(meta.entities, id, 'short_code')).join(', ')}`);
  if (f.depts && f.depts.length) parts.push(`Department: ${f.depts.map(id => nameOf(meta.settings.masters.departments, id)).join(', ')}`);
  if (f.fys && f.fys.length) parts.push(`FY: ${f.fys.join(', ')}`);
  if (f.ays && f.ays.length) parts.push(`AY: ${f.ays.join(', ')}`);
  if (f.states && f.states.length) parts.push(`State: ${f.states.join(', ')}`);
  if (f.branches && f.branches.length) parts.push(`Branch: ${f.branches.join(', ')}`);
  if (f.regs && f.regs.length) parts.push(`Registration: ${f.regs.join(', ')}`);
  if (f.statuses && f.statuses.length) parts.push(`Status: ${f.statuses.map(id => nameOf(meta.settings.masters.statuses, id)).join(', ')}`);
  if (f.priorities && f.priorities.length) parts.push(`Priority: ${f.priorities.map(id => nameOf(meta.settings.masters.priorities, id)).join(', ')}`);
  if (f.assignees && f.assignees.length) parts.push(`Assigned to: ${f.assignees.map(id => nameOf(meta.users, id)).join(', ')}`);
  if (f.from || f.to) parts.push(`Received ${f.from ? `from ${d8(f.from)}` : ''}${f.to ? ` to ${d8(f.to)}` : ''}`);
  return parts.join(' · ') || 'No filters';
}
