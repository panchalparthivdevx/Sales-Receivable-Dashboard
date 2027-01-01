import React, { useState, useEffect, useRef, useMemo } from 'react';
import { S as S0, Modal, Drawer, Msg, ReasonModal, Tag } from '../gstr2b/ui';
import { fileBlobUrl, downloadFile, errMsg } from './api';

// Payment Request — the GSTR-2B Reco look (same tokens, cards, tables) plus what this module needs:
// ₹ amounts with paise in Indian grouping, DD-MM-YYYY dates, coloured statuses, searchable pickers, file preview.
export { Modal, Drawer, Msg, ReasonModal, Tag };

/** A labelled form field. A <div>, not a <label>: inside a label, a click on a dropdown option is passed on to the dropdown's button and reopens it */
export function Field({ label, children, style, hint }) {
  return <div style={{ display: 'block', ...style }}><span style={S0.label}>{label}</span>{children}{hint && <span style={{ ...S0.small, display: 'block', marginTop: 2 }}>{hint}</span>}</div>;
}
export const S = {
  ...S0,
  overlay: { position: 'fixed', inset: 0, zIndex: 500, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,18,20,0.4)' },
  modal: { ...S0.card, marginBottom: 0, width: 'min(720px, 94vw)', maxHeight: '90vh', overflowY: 'auto' },
};

/** A figure with its label, a hover definition and an optional drill-down (same look as the GSTR-2B Reco cards) */
export function Card({ title, value, sub, tone, def, onDrill, active, drill = 'Show →' }) {
  const color = tone === 'bad' ? '#B91C1C' : tone === 'warn' ? '#B45309' : tone === 'good' ? '#15803D' : '#18191B';
  return (
    <div style={{ ...S0.card, marginBottom: 0, padding: '0.85rem 1rem', cursor: onDrill ? 'pointer' : 'default', outline: active ? '2px solid #1C4942' : 'none' }} onClick={onDrill} title={def}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ ...S0.label, marginBottom: 4 }}>{title}</span>
        {def && <span style={{ color: '#9BA8B0', fontSize: '0.72rem', cursor: 'help' }}>ⓘ</span>}
      </div>
      <div style={{ fontSize: '1.2rem', fontWeight: 700, color, lineHeight: 1.2 }}>{value}</div>
      {sub && <div style={{ ...S0.muted, marginTop: 3, lineHeight: 1.4 }}>{sub}</div>}
      {onDrill && <div style={{ ...S0.small, marginTop: 4, color: '#1C4942' }}>{drill}</div>}
    </div>
  );
}

/** paise → "₹12,34,567.89" */
export function rs(p, { blank = '—' } = {}) {
  if (p === null || p === undefined || p === '') return blank;
  const neg = p < 0, abs = Math.abs(Math.round(p));
  const r = String(Math.floor(abs / 100)), f = String(abs % 100).padStart(2, '0');
  const g = r.length > 3 ? `${r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${r.slice(-3)}` : r;
  return `${neg ? '-' : ''}₹${g}.${f}`;
}
/** paise → "1234.56" for an input box */
export const toInput = p => (p === null || p === undefined ? '' : (Math.round(p) / 100).toFixed(2));
/** typed rupees → paise (null when empty / not a number) */
export function fromInput(v) {
  const t = String(v ?? '').replace(/[₹,\s]/g, '');
  if (!t) return null;
  if (!/^-?\d*\.?\d*$/.test(t)) return NaN;
  const [i, f = ''] = t.replace('-', '').split('.');
  const p = Number(i || 0) * 100 + Number((f + '00').slice(0, 2));
  return t.startsWith('-') ? -p : p;
}
/** 'YYYY-MM-DD' (or an ISO time) → 'DD-MM-YYYY' */
export function d8(iso) {
  if (!iso) return '—';
  const s = String(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}`;
  const t = new Date(s);
  if (Number.isNaN(t.getTime())) return s;
  const ist = new Date(t.getTime() + 330 * 60000).toISOString();
  return `${ist.slice(8, 10)}-${ist.slice(5, 7)}-${ist.slice(0, 4)}`;
}
/** ISO time → 'DD-MM-YYYY HH:MM' (India time) */
export function dt8(iso) {
  if (!iso) return '—';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return String(iso);
  const ist = new Date(t.getTime() + 330 * 60000).toISOString();
  return `${ist.slice(8, 10)}-${ist.slice(5, 7)}-${ist.slice(0, 4)} ${ist.slice(11, 16)}`;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodLabel = p => (p && /^\d{4}-\d{2}$/.test(p) ? `${MON[+p.slice(5, 7) - 1]}-${p.slice(0, 4)}` : p || '—');
export const fyOf = iso => { if (!iso) return ''; const y = +iso.slice(0, 4), m = +iso.slice(5, 7); const st = m >= 4 ? y : y - 1; return `${st}-${String((st + 1) % 100).padStart(2, '0')}`; };
export const quarterOf = iso => { const m = +String(iso).slice(5, 7); return m >= 4 && m <= 6 ? 'Q1' : m <= 9 && m >= 7 ? 'Q2' : m >= 10 ? 'Q3' : 'Q4'; };
export const halfOf = iso => (['Q1', 'Q2'].includes(quarterOf(iso)) ? 'H1' : 'H2');

export const COLORS = {
  grey: ['#475569', '#F1F5F9', '#CBD5E1'], red: ['#B91C1C', '#FEF2F2', '#FECACA'], orange: ['#C2410C', '#FFF7ED', '#FED7AA'], amber: ['#B45309', '#FFFBEB', '#FDE68A'],
  blue: ['#1D4ED8', '#EFF6FF', '#BFDBFE'], purple: ['#7C3AED', '#F5F3FF', '#DDD6FE'], green: ['#15803D', '#F0FDF4', '#BBF7D0'], darkgreen: ['#FFFFFF', '#166534', '#166534'], teal: ['#0F766E', '#F0FDFA', '#99F6E4'],
};
export function Badge({ label, color = 'grey', title, small }) {
  const c = COLORS[color] || COLORS.grey;
  return <span title={title} style={{ display: 'inline-block', padding: small ? '1px 6px' : '2px 8px', borderRadius: 10, fontSize: small ? '0.64rem' : '0.7rem', fontWeight: 600, whiteSpace: 'nowrap', color: c[0], background: c[1], border: `1px solid ${c[2]}` }}>{label}</span>;
}
export const ResultIcon = ({ result }) => <span style={{ whiteSpace: 'nowrap', fontWeight: 700, color: result === 'pass' ? '#15803D' : result === 'fail' ? '#B91C1C' : '#C2410C' }}>{result === 'pass' ? '✅ Passed' : result === 'fail' ? '❌ Failed' : '⚠️ Pending'}</span>;

/** A dropdown with a search box; options [{ value, label, sub }] */
export function SearchSelect({ options, value, onChange, placeholder = 'Search…', disabled, width = 280, empty = 'Nothing found' }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => { const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const cur = options.find(o => o.value === value);
  const list = useMemo(() => { const t = q.trim().toLowerCase(); return (t ? options.filter(o => `${o.label} ${o.sub || ''}`.toLowerCase().includes(t)) : options).slice(0, 300); }, [options, q]);
  return (
    <div ref={ref} style={{ position: 'relative', width }}>
      <button type="button" disabled={disabled} onClick={() => setOpen(o => !o)} style={{ ...S.select, width: '100%', maxWidth: 'none', textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {cur ? cur.label : <span style={{ color: '#9BA8B0' }}>{placeholder}</span>} <span style={{ float: 'right', color: '#9BA8B0' }}>▾</span>
      </button>
      {open && (
        <div style={{ position: 'absolute', zIndex: 60, top: '100%', left: 0, right: 0, minWidth: 300, background: '#fff', border: '1px solid #DFE7E3', borderRadius: 8, boxShadow: '0 6px 18px rgba(0,18,20,0.12)', marginTop: 2 }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} style={{ ...S.input, width: '100%', border: 'none', borderBottom: '1px solid #DFE7E3', borderRadius: '8px 8px 0 0' }} />
          <div style={{ maxHeight: 280, overflowY: 'auto' }}>
            {list.length === 0 && <div style={{ ...S.small, padding: 10 }}>{empty}</div>}
            {list.map(o => (
              <div key={o.value} onClick={() => { onChange(o.value); setOpen(false); setQ(''); }} style={{ padding: '0.4rem 0.6rem', cursor: 'pointer', background: o.value === value ? '#EAF4EF' : undefined, borderBottom: '1px solid #F4F6F5' }}
                onMouseEnter={e => { e.currentTarget.style.background = '#F4F8F6'; }} onMouseLeave={e => { e.currentTarget.style.background = o.value === value ? '#EAF4EF' : ''; }}>
                <div style={{ fontSize: '0.78rem', color: '#18191B' }}>{o.label}</div>
                {o.sub && <div style={{ fontSize: '0.68rem', color: '#5D6C7B' }}>{o.sub}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Several choices with a search box; value = array of option values */
export function MultiSelect({ options, value, onChange, placeholder = 'All', width = 220 }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => { const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const set = new Set(value);
  const list = useMemo(() => { const t = q.trim().toLowerCase(); return (t ? options.filter(o => `${o.label} ${o.sub || ''}`.toLowerCase().includes(t)) : options).slice(0, 400); }, [options, q]);
  const text = !value.length ? placeholder : value.length === 1 ? (options.find(o => o.value === value[0]) || {}).label || value[0] : `${value.length} selected`;
  return (
    <div ref={ref} style={{ position: 'relative', width }}>
      <button type="button" onClick={() => setOpen(o => !o)} style={{ ...S.select, width: '100%', maxWidth: 'none', textAlign: 'left', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text} <span style={{ float: 'right', color: '#9BA8B0' }}>▾</span></button>
      {open && (
        <div style={{ position: 'absolute', zIndex: 60, top: '100%', left: 0, minWidth: Math.max(width, 300), background: '#fff', border: '1px solid #DFE7E3', borderRadius: 8, boxShadow: '0 6px 18px rgba(0,18,20,0.12)', marginTop: 2 }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search…" style={{ ...S.input, width: '100%', border: 'none', borderBottom: '1px solid #DFE7E3', borderRadius: '8px 8px 0 0' }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.3rem 0.6rem', borderBottom: '1px solid #F0F2F1' }}>
            <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.5rem' }} onClick={() => onChange([...new Set([...value, ...list.map(o => o.value)])])}>Select shown</button>
            <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.5rem' }} onClick={() => onChange([])}>Clear</button>
          </div>
          <div style={{ maxHeight: 280, overflowY: 'auto' }}>
            {list.map(o => (
              <label key={o.value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '0.35rem 0.6rem', cursor: 'pointer', borderBottom: '1px solid #F4F6F5' }}>
                <input type="checkbox" checked={set.has(o.value)} onChange={() => onChange(set.has(o.value) ? value.filter(v => v !== o.value) : [...value, o.value])} />
                <span><span style={{ fontSize: '0.78rem' }}>{o.label}</span>{o.sub && <span style={{ display: 'block', fontSize: '0.68rem', color: '#5D6C7B' }}>{o.sub}</span>}</span>
              </label>
            ))}
            {!list.length && <div style={{ ...S.small, padding: 10 }}>Nothing found</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Opens a stored file in a window (PDF or image), with a download button */
export function FilePreview({ file, onClose }) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let u = null, live = true;
    fileBlobUrl(file.id).then(x => { u = x; if (live) setUrl(x); }).catch(e => setErr(errMsg(e)));
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [file.id]);
  const isImg = /^image\//.test(file.type || '') || /\.(png|jpe?g)$/i.test(file.name || '');
  return (
    <Modal title={file.name} onClose={onClose} width={900}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
        <span style={S.muted}>{file.by ? `Uploaded by ${file.by.name} on ${dt8(file.at)}` : ''}{file.version ? ` · version ${file.version}` : ''}</span>
        <button style={S.btn} onClick={() => downloadFile(file.id, file.name).catch(e => setErr(errMsg(e)))}>Download</button>
      </div>
      {err && <div style={S.error}>{err}</div>}
      {!url && !err && <div style={S.center}>Loading…</div>}
      {url && (isImg ? <img src={url} alt={file.name} style={{ maxWidth: '100%', border: '1px solid #DFE7E3', borderRadius: 6 }} /> : <iframe title={file.name} src={url} style={{ width: '100%', height: '70vh', border: '1px solid #DFE7E3', borderRadius: 6 }} />)}
    </Modal>
  );
}

/** Page buttons under a table */
export function Pager({ page, pages, total, size, setPage, setSize }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.55rem 1rem', gap: 8, flexWrap: 'wrap', borderTop: '1px solid #DFE7E3' }}>
      <span style={S.muted}>{total ? `${(page - 1) * size + 1}–${Math.min(total, page * size)} of ${total}` : 'No rows'}</span>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select style={S.select} value={size} onChange={e => { setSize(+e.target.value); setPage(1); }}>{[25, 50, 100, 200].map(n => <option key={n} value={n}>{n} per page</option>)}</select>
        <button style={S.ghost} disabled={page <= 1} onClick={() => setPage(1)}>«</button>
        <button style={S.ghost} disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Prev</button>
        <span style={S.muted}>Page {page} of {Math.max(1, pages)}</span>
        <button style={S.ghost} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next ›</button>
        <button style={S.ghost} disabled={page >= pages} onClick={() => setPage(pages)}>»</button>
      </span>
    </div>
  );
}

/** A sortable column header */
export function Th({ k, sort, setSort, children, right, style, title }) {
  const on = sort.k === k;
  return (
    <th title={title} style={{ ...S.th, ...(right ? S.thR : {}), cursor: k ? 'pointer' : 'default', ...style }} onClick={() => k && setSort({ k, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' })}>
      {children}{on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
    </th>
  );
}
export function sortRows(rows, sort, get) {
  if (!sort.k) return rows;
  const sign = sort.dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => { const x = get(a, sort.k), y = get(b, sort.k); if (x === y) return 0; if (x === null || x === undefined || x === '') return 1; if (y === null || y === undefined || y === '') return -1; return (x < y ? -1 : 1) * sign; });
}

/** Excel download of rows built on the client from exactly what the table shows */
export async function exportXlsx(fileName, sheets) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const { name, cols, rows } of sheets) {
    const aoa = [cols.map(c => c[0])];
    for (const r of rows) aoa.push(cols.map(([, get, kind]) => {
      const v = get(r);
      if (kind === 'money') return v === null || v === undefined || v === '' ? '' : { t: 'n', v: Math.round(v) / 100, z: '#,##,##0.00' };
      return v === null || v === undefined ? '' : v;
    }));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map(c => ({ wch: Math.min(42, Math.max(10, String(c[0]).length + 2)) }));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  }
  XLSX.writeFile(wb, fileName);
}
