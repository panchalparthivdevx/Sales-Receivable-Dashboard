import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { C, Btn, Modal } from './ui';

// Loans (Compliance Dashboard Vr.2.0 → Loans → Add New Loans) — small pieces shared by the loan form and the register:
// searchable drop-down, ₹ amount box (Indian grouping), DD/MM/YYYY date box with a calendar, icons, notifications, confirmation.

// ── Formats ───────────────────────────────────────────────────────────────────
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
/** 45000000.5 → "4,50,00,000.50" (two decimals only when there are paise) */
export const indian = v => {
  const n = num(v);
  if (n === null) return '';
  const frac = Math.round(n * 100) % 100 !== 0;
  return n.toLocaleString('en-IN', { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 });
};
export const rupee = v => (num(v) === null ? '—' : `₹${indian(v)}`);
/** 45000000 → "₹4.50 crore"; 250000 → "₹2.50 lakh" */
export const words = v => {
  const n = num(v);
  if (n === null) return '';
  const a = Math.abs(n), s = n < 0 ? '−' : '';
  if (a >= 1e7) return `${s}₹${(a / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} crore`;
  if (a >= 1e5) return `${s}₹${(a / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} lakh`;
  return `${s}₹${a.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};
export const isIso = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const dmy = iso => (isIso(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso || '—');
/** "31/03/2031" → "2031-03-31"; null when it is not a real date */
export function parseDmy(t) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(t || '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return isIso(iso) ? iso : null;
}
/** the day before the same date `months` later — 01/04/2026 + 60 months → 31/03/2031 (same rule as the server) */
export function suggestEnd(start, months) {
  if (!isIso(start) || !Number.isInteger(months) || months < 1) return '';
  const y = +start.slice(0, 4), m = +start.slice(5, 7), d = +start.slice(8, 10);
  const t = y * 12 + (m - 1) + months;
  const ty = Math.floor(t / 12), tm = (t % 12) + 1;
  const dim = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const ann = d <= dim ? Date.UTC(ty, tm - 1, d) : Date.UTC(ty, tm, 1);
  return new Date(ann - 86400000).toISOString().slice(0, 10);
}
export const dtmText = s => (s ? new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

// ── Icons (simple line icons, 20 px) ─────────────────────────────────────────
const PATHS = {
  building: 'M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M8 8h3M8 12h3M8 16h3M3 21h18',
  coins: 'M12 3a8 3 0 1 0 0 .01M4 6v4c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 10v4c0 1.7 3.6 3 8 3s8-1.3 8-3v-4M4 14v4c0 1.7 3.6 3 8 3s8-1.3 8-3v-4',
  bank: 'M3 10h18L12 4 3 10zM5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18',
  users: 'M16 20v-1.5A3.5 3.5 0 0 0 12.5 15h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.2a3.5 3.5 0 0 1 0 6.6',
  phone: 'M5 4h3l1.5 4.5-2 1.2a11 11 0 0 0 6.8 6.8l1.2-2L20 16v3a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  chevron: 'M6 9l6 6 6-6',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  plus: 'M12 5v14M5 12h14',
  loan: 'M3 7h18v10H3zM7 12h.01M17 12h.01M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
};
export function Icon({ name, size = 20, color = 'currentColor', style }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none', ...style }}>
      <path d={PATHS[name] || ''} />
    </svg>
  );
}

// ── Styles used only by the Loans tab ─────────────────────────────────────────
export function LoanStyle() {
  return (
    <style>{`
      .c2 .ln-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px 16px; }
      .c2 .ln-grid + .ln-grid { margin-top: 14px; }
      @media (max-width: 1100px) { .c2 .ln-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @media (max-width: 640px) { .c2 .ln-grid { grid-template-columns: minmax(0, 1fr); } }
      .c2 .ln-label { display: block; font-size: 12px; font-weight: 650; color: #344054; margin-bottom: 6px; }
      .c2 .ln-req { color: ${C.red}; margin-left: 2px; }
      .c2 .ln-input { width: 100%; box-sizing: border-box; height: 38px; border: 1px solid #D0D5DD; border-radius: 9px; padding: 0 11px; font-size: 13px; font-family: inherit; color: ${C.text}; background: #fff; }
      .c2 .ln-input:focus { outline: none; border-color: ${C.lav}; box-shadow: 0 0 0 3px ${C.lavSoft}; }
      .c2 .ln-input[aria-invalid="true"] { border-color: #F04438; }
      .c2 .ln-input[aria-invalid="true"]:focus { box-shadow: 0 0 0 3px #FEE4E2; }
      .c2 .ln-input[readonly] { background: #F8F9FC; color: ${C.muted}; }
      .c2 .ln-input:disabled { background: #F2F4F7; color: ${C.faint}; cursor: not-allowed; }
      .c2 select.ln-input { padding-right: 28px; cursor: pointer; }
      .c2 .ln-adorn { position: relative; }
      .c2 .ln-adorn > .ln-pre { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: ${C.muted}; font-size: 13px; pointer-events: none; }
      .c2 .ln-adorn > .ln-post { position: absolute; right: 11px; top: 50%; transform: translateY(-50%); color: ${C.muted}; font-size: 13px; pointer-events: none; }
      .c2 .ln-err { color: #B42318; font-size: 11.5px; margin-top: 5px; line-height: 1.35; }
      .c2 .ln-hint { color: ${C.faint}; font-size: 11.5px; margin-top: 5px; line-height: 1.35; }
      .c2 .ln-warn { color: #B54708; font-size: 11.5px; margin-top: 5px; line-height: 1.35; }
      .c2 .ln-iconbtn { border: none; background: transparent; cursor: pointer; color: ${C.muted}; display: inline-flex; align-items: center; justify-content: center; border-radius: 7px; padding: 4px; }
      .c2 .ln-iconbtn:hover { background: #F2F4F7; color: ${C.text}; }
      .c2 .ln-opt[aria-selected="true"] { background: ${C.lavSoft}; color: ${C.lav}; }
      .c2 .ln-table { width: 100%; border-collapse: collapse; }
      .c2 .ln-table th { text-align: left; padding: 10px 12px; font-size: 10.5px; font-weight: 700; color: #7C87A0; text-transform: uppercase; letter-spacing: .5px; background: #F8F9FD; border-bottom: 1px solid ${C.border}; white-space: nowrap; }
      .c2 .ln-table td { padding: 10px 12px; font-size: 12.5px; color: #344054; border-bottom: 1px solid #EDF0F6; vertical-align: top; }
      .c2 .ln-table td.num, .c2 .ln-table th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .c2 .ln-table .ln-stick-l, .c2 .ln-table .ln-stick-r { position: sticky; z-index: 1; background: #fff; }
      .c2 .ln-table th.ln-stick-l, .c2 .ln-table th.ln-stick-r { background: #F8F9FD; }
      .c2 .ln-table .ln-stick-l { left: 0; box-shadow: 6px 0 8px -6px rgba(16,24,40,0.14); }
      .c2 .ln-table .ln-stick-r { right: 0; box-shadow: -6px 0 8px -6px rgba(16,24,40,0.14); }
      .c2 .ln-table tr.ln-hl td { background: #F4F1FF; }
      .c2 .ln-table tfoot td { font-weight: 700; background: #FAFAFE; color: ${C.text}; }
      .c2 .ln-link { border: none; background: none; color: ${C.lav}; cursor: pointer; font: inherit; font-weight: 600; padding: 0; }
      .c2 .ln-link:hover { text-decoration: underline; }
      .c2 .ln-link.danger { color: #B42318; }
      @media print { .c2 .ln-footer { display: none !important; } }
    `}</style>
  );
}

/** A form field: label (red * when required), the input, then the error / warning / hint */
export function Fld({ id, label, required, error, warn, hint, children, style }) {
  return (
    <div style={{ minWidth: 0, ...style }}>
      <label className="ln-label" htmlFor={id}>{label}{required && <span className="ln-req" aria-hidden="true">*</span>}{required && <span style={{ position: 'absolute', left: -9999 }}> (required)</span>}</label>
      {children}
      {error ? <div className="ln-err" id={`${id}-msg`} role="alert">{error}</div> : warn ? <div className="ln-warn" id={`${id}-msg`}>{warn}</div> : hint ? <div className="ln-hint" id={`${id}-msg`}>{hint}</div> : null}
    </div>
  );
}

/**
 * Searchable drop-down. options: [{ value, label, sub }]. free = the value is the text itself (branch, client, bank: any name may be
 * typed, the list only suggests); otherwise the value is the chosen option's value. onAdd(query) → "+ Add …" row when nothing matches
 * exactly. onPick(option) is called when an option is chosen (both modes).
 */
export function Combo({ id, value, options, onChange, onPick, placeholder, free, onAdd, addText, invalid, disabled, describedBy, maxShown = 80 }) {
  const lid = useId().replace(/:/g, '');
  const listId = `${id || lid}-list`;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const ref = useRef(null);
  const selected = free ? null : options.find(o => o.value === value);
  const shown = open ? q : free ? value || '' : selected ? selected.label : '';
  const query = (open ? q : '').trim().toLowerCase();
  const list = useMemo(() => {
    const words = query.split(/\s+/).filter(Boolean);
    return options.filter(o => words.every(w => `${o.label} ${o.sub || ''}`.toLowerCase().includes(w))).slice(0, maxShown);
  }, [options, query, maxShown]);
  const exact = options.some(o => o.label.trim().toLowerCase() === query);
  const addRow = onAdd && query && !exact ? { add: true, label: (addText || (t => `+ Add "${t}"`))(q.trim()) } : null;
  const rows = addRow ? [...list, addRow] : list;
  useEffect(() => { if (hi >= rows.length) setHi(Math.max(0, rows.length - 1)); }, [rows.length, hi]);
  useEffect(() => {
    if (!open) return undefined;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) close(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  });
  function close() { setOpen(false); setQ(''); }
  function choose(r) {
    if (!r) return;
    if (r.add) { onAdd(q.trim()); close(); return; }
    onChange(free ? r.label : r.value);
    if (onPick) onPick(r);
    close();
  }
  function key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) { setOpen(true); setQ(free ? value || '' : ''); } setHi(h => Math.min(rows.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)); }
    else if (e.key === 'Enter') { if (open && rows[hi]) { e.preventDefault(); choose(rows[hi]); } }
    else if (e.key === 'Escape') { if (open) { e.preventDefault(); e.stopPropagation(); close(); } }
    else if (e.key === 'Tab') close();
  }
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <input id={id} className="ln-input" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid ? 'true' : undefined} aria-describedby={describedBy}
        aria-activedescendant={open && rows[hi] ? `${listId}-${hi}` : undefined} autoComplete="off" disabled={disabled} placeholder={placeholder} value={shown}
        onFocus={() => { if (!open) { setOpen(true); setQ(free ? value || '' : ''); setHi(0); } }}
        onChange={e => { setQ(e.target.value); setOpen(true); setHi(0); if (free) onChange(e.target.value); }}
        onKeyDown={key} style={{ paddingRight: 30 }} />
      <span aria-hidden="true" style={{ position: 'absolute', right: 10, top: 11, color: C.muted, pointerEvents: 'none' }}><Icon name="chevron" size={16} /></span>
      {open && !disabled && (rows.length > 0 || !free) && (
        <ul id={listId} role="listbox" style={{ position: 'absolute', zIndex: 40, top: '100%', left: 0, right: 0, marginTop: 4, listStyle: 'none', padding: 5, background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.16)', maxHeight: 280, overflow: 'auto', minWidth: 220 }}>
          {rows.length === 0 && <li style={{ padding: '8px 10px', fontSize: 12.5, color: C.muted }}>No match</li>}
          {rows.map((r, i) => (
            <li key={r.add ? '__add' : `${r.value}-${i}`} id={`${listId}-${i}`} role="option" aria-selected={i === hi} className="ln-opt"
              onMouseDown={e => { e.preventDefault(); choose(r); }} onMouseEnter={() => setHi(i)}
              style={{ padding: '7px 10px', borderRadius: 7, cursor: 'pointer', fontSize: 13, color: r.add ? C.lav : C.text, fontWeight: r.add ? 650 : (!free && r.value === value ? 650 : 400), borderTop: r.add && i > 0 ? `1px solid ${C.line}` : 'none' }}>
              {r.label}{r.sub && <span style={{ display: 'block', fontSize: 11, color: C.faint, marginTop: 1 }}>{r.sub}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** ₹ amount: typed freely (digits, one point, two decimals), shown with Indian grouping when not being typed in */
export function Money({ id, value, onChange, onBlur, invalid, readOnly, placeholder = 'Enter amount', describedBy, label }) {
  // the text stays as shown when the box gets focus (Tab selects it all, so typing replaces the amount); what is typed is shown
  // as typed until the box is left, then it is formatted again — the value passed up is always plain digits
  const [draft, setDraft] = useState(null);
  const raw = value === null || value === undefined ? '' : String(value);
  const shown = draft !== null ? draft : (raw && !Number.isNaN(Number(raw)) ? indian(raw) : raw);
  return (
    <div className="ln-adorn">
      <span className="ln-pre" aria-hidden="true">₹</span>
      <input id={id} className="ln-input" inputMode="decimal" value={shown} readOnly={readOnly} placeholder={placeholder} aria-invalid={invalid ? 'true' : undefined} aria-describedby={describedBy} aria-label={label}
        onFocus={() => setDraft(null)} onBlur={() => { setDraft(null); if (onBlur) onBlur(); }}
        onChange={e => { const typed = e.target.value; const t = typed.replace(/[₹,\s]/g, ''); if (/^\d*(\.\d{0,2})?$/.test(t) && t.length <= 16) { setDraft(typed); onChange(t); } }}
        style={{ paddingLeft: 24, fontVariantNumeric: 'tabular-nums' }} />
    </div>
  );
}

/** DD/MM/YYYY typed (slashes added while typing) or picked from the calendar. value: ISO date, '' or the text typed when not a date yet */
export function DateBox({ id, value, onChange, onBlur, invalid, describedBy, label, min }) {
  const pick = useRef(null);
  const [text, setText] = useState(isIso(value) ? dmy(value) : value || '');
  // the parent holds an ISO date, '' or the text typed so far — a change from outside (suggested End Date, Reset) shows here
  useEffect(() => { setText(isIso(value) ? dmy(value) : value || ''); }, [value]);
  function typed(t) {
    let v = t.replace(/[^\d/]/g, '');
    const digits = v.replace(/\//g, '');
    if (!v.includes('/') && digits.length > 2) v = `${digits.slice(0, 2)}/${digits.slice(2, 4)}${digits.length > 4 ? `/${digits.slice(4, 8)}` : ''}`;
    else if ((v.match(/\//g) || []).length === 1 && /^\d{1,2}\/\d{3,}$/.test(v)) { const [d, rest] = v.split('/'); v = `${d}/${rest.slice(0, 2)}/${rest.slice(2, 6)}`; }
    v = v.slice(0, 10);
    setText(v);
    const iso = parseDmy(v);
    onChange(iso || v);
  }
  return (
    <div className="ln-adorn">
      <input id={id} className="ln-input" inputMode="numeric" placeholder="DD/MM/YYYY" value={text} aria-invalid={invalid ? 'true' : undefined} aria-describedby={describedBy} aria-label={label}
        onChange={e => typed(e.target.value)} onBlur={onBlur} style={{ paddingRight: 38 }} />
      <button type="button" className="ln-iconbtn" aria-label={`Open calendar${label ? ` — ${label}` : ''}`} title="Open calendar"
        onClick={() => { const el = pick.current; if (!el) return; try { if (el.showPicker) el.showPicker(); else el.focus(); } catch (_) { el.focus(); } }}
        style={{ position: 'absolute', right: 5, top: 5 }}><Icon name="calendar" size={18} /></button>
      <input ref={pick} type="date" tabIndex={-1} aria-hidden="true" min={min} value={isIso(value) ? value : ''}
        onChange={e => { const iso = e.target.value; setText(iso ? dmy(iso) : ''); onChange(iso || ''); if (onBlur) onBlur(); }}
        style={{ position: 'absolute', right: 6, bottom: 0, width: 28, height: 1, opacity: 0, pointerEvents: 'none', border: 0, padding: 0 }} />
    </div>
  );
}

// ── Notifications (top right, gone after a few seconds) ──────────────────────
export function useToasts() {
  const [list, setList] = useState([]);
  // a success clears the error notices still showing (they were about an earlier attempt)
  const push = (tone, text) => { const id = Math.random().toString(36).slice(2); setList(l => [...(tone === 'ok' ? l.filter(x => x.tone !== 'error') : l), { id, tone, text }]); setTimeout(() => setList(l => l.filter(x => x.id !== id)), tone === 'error' ? 8000 : 4500); };
  const view = (
    <div aria-live="polite" style={{ position: 'fixed', top: 18, right: 18, zIndex: 1300, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 'min(420px, calc(100vw - 36px))' }}>
      {list.map(t => (
        <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} style={{ background: t.tone === 'error' ? '#FEF3F2' : t.tone === 'warn' ? '#FFFAEB' : '#ECFDF3', border: `1px solid ${t.tone === 'error' ? '#FECDCA' : t.tone === 'warn' ? '#FEDF89' : '#ABEFC6'}`,
          color: t.tone === 'error' ? '#B42318' : t.tone === 'warn' ? '#B54708' : '#067647', borderRadius: 10, padding: '10px 14px', fontSize: 13, boxShadow: '0 10px 24px rgba(16,24,40,0.14)', lineHeight: 1.45, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <span style={{ flex: 1 }}>{t.text}</span>
          <button type="button" className="ln-iconbtn" aria-label="Close notification" onClick={() => setList(l => l.filter(x => x.id !== t.id))} style={{ color: 'inherit', padding: 0 }}>✕</button>
        </div>
      ))}
    </div>
  );
  return { ok: t => push('ok', t), error: t => push('error', t), warn: t => push('warn', t), view };
}

/** Yes / No question in a pop-up */
export function Confirm({ title, children, yes = 'Yes', no = 'Cancel', danger, onYes, onNo, busy }) {
  return (
    <Modal title={title} onClose={onNo} width={480}>
      <div style={{ fontSize: 13.5, color: C.text, lineHeight: 1.55 }}>{children}</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
        <Btn kind="ghost" onClick={onNo} disabled={busy}>{no}</Btn>
        <Btn kind={danger ? 'danger' : 'primary'} onClick={onYes} disabled={busy} autoFocus>{busy ? 'Please wait…' : yes}</Btn>
      </div>
    </Modal>
  );
}

export const STATUS_TONE = { Draft: ['#475467', '#F2F4F7'], Active: ['#067647', '#ECFDF3'], Closed: ['#175CD3', '#EFF8FF'], Foreclosed: ['#6656D6', '#EEEBFD'], Cancelled: ['#B42318', '#FEF3F2'] };
export function LoanStatus({ status }) {
  const [c, bg] = STATUS_TONE[status] || STATUS_TONE.Draft;
  return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{status}</span>;
}
