import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { RefreshCw, Download, Search, History, X, Check, RotateCcw } from 'lucide-react';

// Revenue Report — the user's "Revenue Report__.xlsx" format (25 Dec 2026): invoices, credit notes and revenue journals of
// Dev Accelerator, Neddle and Saasjoy, one row per invoice line. Server: server/revenue-report.
const BASE = '/api/revenue-report';
const MON = { '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr', '05': 'May', '06': 'Jun', '07': 'Jul', '08': 'Aug', '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec' };
const fmtDate = d => (d && d.length >= 10 ? `${d.slice(8, 10)}-${MON[d.slice(5, 7)]}-${d.slice(0, 4)}` : d || '');
const fmtAmt = v => (v === null || v === undefined || v === '' ? '' : new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const fmtNum = v => (v === null || v === undefined || v === '' ? '' : new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
const fmtWhen = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const errOf = e => e?.response?.data?.error || e?.message || 'Something went wrong';

const WIDTH = { status: 120, company: 170, date: 112, number: 150, account: 200, cn_numbers: 150, customer: 230, elimination: 90, branch: 180, item: 200,
  category: 120, line_month: 110, state: 130, city: 120 };
const widthOf = c => WIDTH[c.key] || (c.type === 'amt' ? 140 : c.type === 'num' ? 100 : 150);
const STATUS_CHIPS = [['paid', 'Paid'], ['overdue', 'Overdue'], ['sent', 'Sent'], ['partially_paid', 'Partially Paid'], ['unpaid', 'Unpaid'], ['viewed', 'Viewed'],
  ['draft', 'Draft'], ['void', 'Void'], ['cn', 'Credit Notes (own rows)'], ['jr', 'Journals']];
const DEFAULT_OFF = new Set(['draft', 'void']);
const SUMMARY = [['item_total_c', 'Invoice Item Total (C)'], ['cn_total_d', 'Credit Notes (D)'], ['net_total', 'Net Item Total'], ['sub_total', 'Invoice SubTotal'],
  ['total', 'Invoice Total'], ['discount', 'Discount'], ['tds', 'TDS']];

function monthsOf(fy) {
  if (!fy) return [];
  const out = [];
  for (let i = 0; i < 12; i++) {
    const y = fy.start + (i >= 9 ? 1 : 0), m = ((i + 3) % 12) + 1;
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    out.push({ ym, label: `${MON[String(m).padStart(2, '0')]}-${String(y).slice(2)}` });
  }
  return out;
}
const lastDay = ym => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };

export default function RevenueReport() {
  const [meta, setMeta] = useState(null);
  const [metaErr, setMetaErr] = useState('');
  const [company, setCompany] = useState('all');
  const [period, setPeriod] = useState('fy');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [statuses, setStatuses] = useState(null);           // null = default (all but Draft and Void)
  const [elim, setElim] = useState('');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState({ col: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(null);              // { key, col, value }
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [log, setLog] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const reqId = useRef(0);
  const stampRef = useRef('');

  const columns = meta?.columns || [];
  const canEdit = !!meta?.can_edit;
  const months = useMemo(() => monthsOf(meta?.fy), [meta]);
  const range = useMemo(() => {
    if (!meta) return {};
    if (period === 'fy') return { from: meta.fy.from, to: meta.fy.to };
    if (period === 'custom') return { from: custom.from || meta.fy.from, to: custom.to || meta.fy.to };
    return { from: `${period}-01`, to: lastDay(period) };
  }, [meta, period, custom]);
  const params = useMemo(() => ({
    company, from: range.from, to: range.to, ...(statuses ? { status: [...statuses].join(',') || 'none' } : {}), ...(elim ? { elim } : {}), ...(q ? { q } : {}),
    sort: sort.col, dir: sort.dir, page, size: 100,
  }), [company, range, statuses, elim, q, sort, page]);

  const loadMeta = useCallback(() => axios.get(`${BASE}/meta`).then(r => {
    if (!r.data || typeof r.data !== 'object') throw new Error('The dashboard server is running an older version — restart it to use the Revenue Report.');
    setMeta(r.data); setMetaErr(''); return r.data;
  }).catch(e => { setMetaErr(errOf(e)); return null; }), []);

  const loadRows = useCallback(() => {
    if (!range.from) return;
    const id = ++reqId.current;
    setLoading(true);
    axios.get(`${BASE}/rows`, { params, timeout: 180000 })
      .then(r => { if (id === reqId.current) { setData(r.data); setErr(''); } })
      .catch(e => { if (id === reqId.current) setErr(errOf(e)); })
      .finally(() => { if (id === reqId.current) setLoading(false); });
  }, [params, range.from]);

  useEffect(() => { loadMeta(); }, [loadMeta]);
  useEffect(() => { loadRows(); }, [loadRows]);
  // only when the search text really changed: on first load this used to jump back to page 1 after a quick "Next"
  useEffect(() => {
    const v = qInput.trim();
    if (v === q) return undefined;
    const t = setTimeout(() => { setQ(v); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [qInput, q]);
  useEffect(() => { if (!toast) return undefined; const t = setTimeout(() => setToast(null), toast.type === 'error' ? 12000 : 6000); return () => clearTimeout(t); }, [toast]);

  // While Zoho is being read, look again every minute and reload the rows when something new came in
  const busy = !!meta?.companies?.some(c => c.status.running || c.status.remaining > 0 || !c.status.last_complete_at);
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(() => {
      loadMeta().then(m => {
        if (!m) return;
        const stamp = m.companies.map(c => `${c.status.last_step_at}|${c.status.invoices_read}`).join(';');
        if (stampRef.current && stamp !== stampRef.current) loadRows();
        stampRef.current = stamp;
      });
    }, 60000);
    return () => clearInterval(t);
  }, [busy, loadMeta, loadRows]);

  const effectiveStatuses = statuses || new Set(STATUS_CHIPS.map(s => s[0]).filter(s => !DEFAULT_OFF.has(s)));
  const toggleStatus = s => { const n = new Set(effectiveStatuses); if (n.has(s)) n.delete(s); else n.add(s); setStatuses(n); setPage(1); };
  const sortBy = col => { setSort(s => ({ col, dir: s.col === col && s.dir === 'desc' ? 'asc' : 'desc' })); setPage(1); };
  const coOf = id => meta?.companies?.find(c => c.id === id);

  // ── Editing ────────────────────────────────────────────────────────────────
  const startEdit = (row, col) => {
    if (!canEdit || !col.edit || row._ro || saving) return;
    const value = col.key === 'account' ? (row.account_id || '') : (row[col.key] === null || row[col.key] === undefined ? '' : row[col.key]);
    setEditing({ key: row.key, col: col.key, value: String(value) });
  };
  const save = async (row, col, { clear = false } = {}) => {
    const toZoho = !clear && row._zoho.includes(col.key);
    const opts = coOf(row.co)?.options || {};
    const shown = v => (col.key === 'account' ? (opts.accounts || []).find(a => a.id === v)?.name || v : v);
    if (toZoho) {
      const oldV = col.key === 'account' ? row.account : row[col.key];
      const sure = window.confirm(`Change "${col.label}" in Zoho Books?\n\n${row.company}\n${row.number}${row.item ? ` — ${row.item}` : ''}\n\nFrom: ${oldV === null || oldV === undefined || oldV === '' ? '(blank)' : oldV}\nTo:   ${shown(editing.value) || '(blank)'}`
        + (['invoice_category', 'sector', 'model', 'tier', 'state', 'city', 'broker'].includes(col.key) ? '\n\nThis is an invoice-level field: every line of the invoice changes.' : ''));
      if (!sure) return;
    }
    setSaving(true);
    try {
      const r = await axios.post(`${BASE}/edit`, { company: row.co, key: row.key, col: col.key, value: clear ? null : editing?.value, clear }, { timeout: 120000 });
      setEditing(null);
      const where = r.data.saved_to === 'zoho' ? 'Saved in Zoho Books' : r.data.saved_to === 'cleared' ? "Back to Zoho's value" : 'Saved in the dashboard';
      setToast(r.data.warning ? { type: 'warn', text: `${where}. ${r.data.warning}` } : { type: 'ok', text: `${where}: ${col.label} — ${row.number}` });
      if (r.data.row) setData(d => (d ? { ...d, rows: d.rows.map(x => (x.key === r.data.row.key ? r.data.row : x)) } : d));
      loadRows();
    } catch (e) {
      setToast({ type: 'error', text: errOf(e) });
    } finally { setSaving(false); }
  };

  const editor = (row, col) => {
    const opts = coOf(row.co)?.options || {};
    const set = v => setEditing(e => ({ ...e, value: v }));
    const cf = opts.cf ? opts.cf[col.key] : null;
    let input;
    if (col.key === 'account') {
      const list = opts.accounts || [];
      input = (
        <select autoFocus style={S.editInput} value={editing.value} onChange={e => set(e.target.value)}>
          {!list.some(a => a.id === editing.value) && <option value={editing.value}>{row.account || '—'}</option>}
          {list.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      );
    } else if (cf && cf.options && cf.options.length && row._zoho.includes(col.key)) {
      input = (
        <select autoFocus style={S.editInput} value={editing.value} onChange={e => set(e.target.value)}>
          {!cf.options.includes(editing.value) && <option value={editing.value}>{editing.value || '—'}</option>}
          {cf.options.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    } else if (col.key === 'line_month' && opts.months && row._zoho.includes('line_month')) {
      input = (
        <select autoFocus style={S.editInput} value={editing.value} onChange={e => set(e.target.value)}>
          {!opts.months.includes(editing.value) && <option value={editing.value}>{editing.value || '—'}</option>}
          {opts.months.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    } else {
      const numeric = col.type === 'num' || col.type === 'amt';
      input = <input autoFocus style={S.editInput} type={numeric ? 'number' : 'text'} step="any" value={editing.value} onChange={e => set(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(row, col); if (e.key === 'Escape') setEditing(null); }} />;
    }
    return (
      <div style={S.editBox} onClick={e => e.stopPropagation()}>
        {input}
        <div style={S.editBtns}>
          <button style={S.iconBtn} title="Save" disabled={saving} onClick={() => save(row, col)}><Check size={14} /></button>
          <button style={S.iconBtn} title="Cancel" disabled={saving} onClick={() => setEditing(null)}><X size={14} /></button>
          {row._ov.includes(col.key) && <button style={S.iconBtn} title="Remove the dashboard value (show Zoho's)" disabled={saving} onClick={() => save(row, col, { clear: true })}><RotateCcw size={13} /></button>}
        </div>
        <div style={S.editNote}>{saving ? 'Saving…' : row._zoho.includes(col.key) ? 'Saves to Zoho Books' : 'Kept in the dashboard only'}</div>
      </div>
    );
  };

  const cellText = (row, col) => {
    const v = row[col.key];
    if (col.type === 'date') return fmtDate(v);
    if (col.type === 'amt') return fmtAmt(v);
    if (col.type === 'num') return fmtNum(v);
    return v === null || v === undefined ? '' : String(v);
  };

  // ── Actions ────────────────────────────────────────────────────────────────
  const refresh = async () => {
    try {
      const r = await axios.post(`${BASE}/refresh`, { company });
      setToast({ type: 'ok', text: r.data.message });
      setTimeout(() => loadMeta(), 3000);
    } catch (e) { setToast({ type: 'error', text: errOf(e) }); }
  };
  const download = async () => {
    setDownloading(true);
    try {
      const { page: _p, size: _s, ...p } = params;
      const r = await axios.get(`${BASE}/export`, { params: p, responseType: 'blob', timeout: 300000 });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url; a.download = `Revenue Report ${company === 'all' ? 'All companies' : coOf(company)?.name || company} ${range.from} to ${range.to}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setToast({ type: 'error', text: errOf(e) }); }
    finally { setDownloading(false); }
  };
  const openLog = async () => {
    try { const r = await axios.get(`${BASE}/audit`, { params: company !== 'all' ? { company } : {} }); setLog(r.data.entries || []); }
    catch (e) { setToast({ type: 'error', text: errOf(e) }); }
  };

  if (metaErr && !meta) return <div style={S.card}><h3 style={S.title}>Revenue Report</h3><div style={S.err}>{metaErr}</div></div>;
  if (!meta) return <div style={S.card}><h3 style={S.title}>Revenue Report</h3><div style={S.skeleton} /></div>;

  const totalWidth = columns.reduce((s, c) => s + widthOf(c), 0);
  const colLabel = k => columns.find(c => c.key === k)?.label || k;

  return (
    <div style={S.card}>
      <div style={S.head}>
        <div>
          <h3 style={S.title}>Revenue Report</h3>
          <div style={S.sub}>{meta.fy.label} · Dev Accelerator, Neddle and Saasjoy · invoices, credit notes and revenue journals from Zoho Books, one row per invoice line</div>
        </div>
        <div style={S.actions}>
          <button style={S.btn} onClick={download} disabled={downloading}><Download size={14} /> {downloading ? 'Preparing…' : 'Download Excel'}</button>
          {canEdit && <button style={S.btn} onClick={openLog}><History size={14} /> Edit log</button>}
          {canEdit && <button style={S.btn} onClick={refresh} title="Read the latest changes from Zoho now"><RefreshCw size={14} /> Refresh from Zoho</button>}
        </div>
      </div>

      {/* Reading status */}
      <div style={S.statusBox}>
        {meta.companies.map(c => {
          const st = c.status;
          const jr = st.journals || {};
          const jrReading = !!(jr.accounts_left || jr.pending);
          const reading = st.running || st.remaining > 0 || !st.last_complete_at || jrReading;
          return (
            <div key={c.id} style={S.statusLine}>
              <span style={{ ...S.dot, background: st.errors.length ? '#ef4444' : reading ? '#f59e0b' : '#22c55e' }} />
              <b>{c.name}</b>
              <span>: {st.invoices_read.toLocaleString('en-IN')} of {st.invoices.toLocaleString('en-IN')} invoices read{st.remaining ? ` (${st.remaining.toLocaleString('en-IN')} to go)` : ''} · {st.creditnotes.toLocaleString('en-IN')} credit notes
                {typeof jr.journals === 'number' ? ` · ${jr.journals} revenue journals` : ''}
                {jr.accounts_left ? ' (reading the revenue ledgers…)' : jr.pending ? ` (${jr.pending} more to read)` : ''}
                {' · '}{st.last_complete_at ? `up to date at ${fmtWhen(st.last_complete_at)}` : st.last_step_at ? 'first reading in progress' : 'waiting for the first reading'}</span>
              {st.errors.length > 0 && <span style={S.statusErr} title={st.errors.join('\n')}> · {st.errors[0]}</span>}
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div style={S.filters}>
        <select style={S.select} value={company} onChange={e => { setCompany(e.target.value); setPage(1); }}>
          <option value="all">All three companies</option>
          {meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select style={S.select} value={period} onChange={e => { setPeriod(e.target.value); setPage(1); }}>
          <option value="fy">{meta.fy.label} (whole year)</option>
          {months.map(m => <option key={m.ym} value={m.ym}>{m.label}</option>)}
          <option value="custom">Custom dates…</option>
        </select>
        {period === 'custom' && <>
          <input type="date" style={S.select} value={custom.from} min={meta.fy.from} max={meta.fy.to} onChange={e => { setCustom(c => ({ ...c, from: e.target.value })); setPage(1); }} />
          <span style={{ color: '#5D6C7B' }}>to</span>
          <input type="date" style={S.select} value={custom.to} min={meta.fy.from} max={meta.fy.to} onChange={e => { setCustom(c => ({ ...c, to: e.target.value })); setPage(1); }} />
        </>}
        <select style={S.select} value={elim} onChange={e => { setElim(e.target.value); setPage(1); }}>
          <option value="">Elimination: all</option>
          <option value="NO">Elimination: NO (outside customers)</option>
          <option value="YES">Elimination: YES (group companies)</option>
        </select>
        <div style={S.searchWrap}>
          <Search size={14} color="#5D6C7B" />
          <input style={S.search} placeholder="Search number, customer, item, branch, account…" value={qInput} onChange={e => setQInput(e.target.value)} />
        </div>
      </div>
      <div style={S.chips}>
        {STATUS_CHIPS.map(([s, label]) => {
          const on = effectiveStatuses.has(s);
          const n = data?.status_counts?.[s] || 0;
          return <button key={s} style={{ ...S.chip, ...(on ? S.chipOn : {}) }} onClick={() => toggleStatus(s)}>{label}{n ? ` (${n.toLocaleString('en-IN')})` : ''}</button>;
        })}
        {statuses && <button style={S.chipReset} onClick={() => { setStatuses(null); setPage(1); }}>Reset</button>}
      </div>

      {/* Totals of everything filtered */}
      {data && (
        <div style={S.summary}>
          <div style={S.sumItem}><div style={S.sumLabel}>Rows</div><div style={S.sumVal}>{data.total.toLocaleString('en-IN')}</div></div>
          <div style={S.sumItem}><div style={S.sumLabel}>Documents</div><div style={S.sumVal}>{data.documents.toLocaleString('en-IN')}</div></div>
          {SUMMARY.map(([k, label]) => (
            <div key={k} style={S.sumItem}><div style={S.sumLabel}>{label}</div><div style={{ ...S.sumVal, color: (data.totals[k] || 0) < 0 ? '#b91c1c' : '#18191B' }}>₹{fmtAmt(data.totals[k] || 0)}</div></div>
          ))}
        </div>
      )}

      {toast && <div style={{ ...S.toast, ...(toast.type === 'error' ? S.toastErr : toast.type === 'warn' ? S.toastWarn : {}) }}>{toast.text}<button style={S.toastX} onClick={() => setToast(null)}><X size={13} /></button></div>}
      {err && <div style={S.err}>{err}</div>}

      <div style={S.tableWrap}>
        <table style={{ ...S.table, width: totalWidth }}>
          <colgroup>{columns.map(c => <col key={c.key} style={{ width: widthOf(c) }} />)}</colgroup>
          <thead>
            <tr>
              {columns.map(c => (
                <th key={c.key} style={{ ...S.th, textAlign: c.type === 'amt' || c.type === 'num' ? 'right' : 'left' }} title={c.edit ? `${c.label} — editable` : c.label} onClick={() => sortBy(c.key)}>
                  {c.label}{sort.col === c.key ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}
                  {c.edit && <span style={S.editMark}>{c.edit === 'dash' ? ' ✎' : ' ✎Z'}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody style={{ opacity: loading ? 0.55 : 1 }}>
            {data && data.rows.map(row => (
              <tr key={row.key} style={row.kind === 'cn' ? S.trCn : row.kind === 'jr' ? S.trJr : row._ro ? S.trRo : undefined}>
                {columns.map(c => {
                  const isEditing = editing && editing.key === row.key && editing.col === c.key;
                  const editable = canEdit && c.edit && !row._ro;
                  const ov = row._ov.includes(c.key), derived = row._derived.includes(c.key);
                  const v = row[c.key];
                  const neg = (c.type === 'amt' || c.type === 'num') && Number(v) < 0;
                  const title = ov ? 'Edited in the dashboard' : derived ? "Filled by rule (no such field in Zoho): the branch's state, else the place of supply" : editable ? (row._zoho.includes(c.key) ? 'Click to edit — saves to Zoho Books' : 'Click to edit — kept in the dashboard') : undefined;
                  return (
                    <td key={c.key} className={editable && !isEditing ? 'rr-edit' : undefined} title={title}
                      style={{ ...S.td, textAlign: c.type === 'amt' || c.type === 'num' ? 'right' : 'left', ...(ov ? S.tdOv : {}), ...(derived ? S.tdDerived : {}), ...(neg ? { color: '#b91c1c' } : {}),
                        ...(c.key === 'elimination' && v === 'YES' ? { color: '#9a3412', fontWeight: 600 } : {}), ...(editable ? { cursor: 'pointer' } : {}), ...(isEditing ? { overflow: 'visible', whiteSpace: 'normal' } : {}) }}
                      onClick={() => !isEditing && startEdit(row, c)}>
                      {isEditing ? editor(row, c) : cellText(row, c)}
                    </td>
                  );
                })}
              </tr>
            ))}
            {data && !data.rows.length && <tr><td colSpan={columns.length} style={S.empty}>{loading ? 'Loading…' : 'No rows for these filters.'}</td></tr>}
            {!data && <tr><td colSpan={columns.length} style={S.empty}>Loading…</td></tr>}
          </tbody>
          {data && data.total > 0 && (
            <tfoot>
              <tr>
                {columns.map((c, i) => (
                  <td key={c.key} style={{ ...S.tf, textAlign: c.type === 'amt' || c.type === 'num' ? 'right' : 'left', ...(i === 0 ? { whiteSpace: 'normal' } : {}) }}>
                    {i === 0 ? `TOTAL (${data.total.toLocaleString('en-IN')} rows)` : c.key in data.totals ? (c.type === 'amt' ? fmtAmt(data.totals[c.key]) : fmtNum(data.totals[c.key])) : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {data && data.pages > 1 && (
        <div style={S.pager}>
          <button style={S.btn} disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>‹ Previous</button>
          <span>Page {data.page} of {data.pages}</span>
          <button style={S.btn} disabled={page >= data.pages} onClick={() => setPage(p => p + 1)}>Next ›</button>
        </div>
      )}
      <div style={S.legend}>
        <span>✎Z = edit is written to Zoho Books (where the company has that field) · ✎ = kept in the dashboard</span>
        <span><span style={{ ...S.swatch, background: '#FFF4DB' }} /> edited in the dashboard</span>
        <span><span style={{ ...S.swatch, background: '#FDF0F0' }} /> credit note with no invoice line this year</span>
        <span><span style={{ ...S.swatch, background: '#EEF4FD' }} /> revenue journal</span>
        <span>Draft and Void are hidden until ticked. Invoice SubTotal / Total are counted once per invoice in the totals.</span>
        {meta.companies.some(c => (c.excluded_accounts || []).length > 0) && (
          <span>Left out at your request: {meta.companies.filter(c => (c.excluded_accounts || []).length).map(c => `${c.name} — ${c.excluded_accounts.join(', ')}`).join('; ')}</span>
        )}
      </div>

      {log && (
        <div style={S.modalBg} onClick={() => setLog(null)}>
          <div style={S.modal} onClick={e => e.stopPropagation()}>
            <div style={S.head}><h3 style={S.title}>Revenue Report — edit log</h3><button style={S.iconBtn} onClick={() => setLog(null)}><X size={16} /></button></div>
            <div style={{ overflow: 'auto', maxHeight: '65vh' }}>
              <table style={{ ...S.table, width: '100%' }}>
                <thead><tr>{['When', 'Who', 'Company', 'Document', 'Column', 'From', 'To', 'Saved to'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
                <tbody>
                  {log.map((e, i) => (
                    <tr key={i}>
                      <td style={S.td}>{fmtWhen(e.at)}</td><td style={S.td}>{e.by}</td><td style={S.td}>{coOf(e.company)?.name || e.company}</td><td style={S.td}>{e.number}</td>
                      <td style={S.td}>{colLabel(e.col)}</td><td style={S.td}>{e.from === null || e.from === undefined ? '' : String(e.from)}</td><td style={S.td}>{e.to === null || e.to === undefined ? '' : String(e.to)}</td>
                      <td style={{ ...S.td, whiteSpace: 'normal', color: e.refused ? '#b91c1c' : e.warning ? '#b45309' : '#18191B' }}>
                        {e.refused ? `Zoho refused: ${e.refused}` : e.saved_to === 'zoho' ? 'Zoho Books' : e.saved_to === 'cleared' ? "Dashboard value removed" : 'Dashboard'}{e.warning ? ` — ${e.warning}` : ''}
                      </td>
                    </tr>
                  ))}
                  {!log.length && <tr><td colSpan={8} style={S.empty}>No edits yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      <style>{`.rr-edit:hover { outline: 1px dashed #1C4942; outline-offset: -2px; background: #F3F8F6; }`}</style>
    </div>
  );
}

const S = {
  card: { background: '#FFFFFF', borderRadius: 10, padding: '1.25rem 1.5rem', border: '1px solid #DFE7E3', boxShadow: '0 1px 3px rgba(0,18,20,0.06)', marginBottom: '1.25rem' },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' },
  title: { margin: 0, color: '#18191B', fontSize: '0.95rem', fontWeight: 600 },
  sub: { color: '#5D6C7B', fontSize: '0.78rem', marginTop: 3 },
  actions: { display: 'flex', gap: '0.5rem', flexWrap: 'wrap' },
  btn: { display: 'inline-flex', alignItems: 'center', gap: 6, background: '#FFFFFF', border: '1px solid #DFE7E3', color: '#1C4942', padding: '0.4rem 0.8rem', borderRadius: 8, cursor: 'pointer', fontSize: '0.8rem', fontWeight: 500 },
  statusBox: { background: '#F9F9F9', border: '1px solid #EEF2F0', borderRadius: 8, padding: '0.5rem 0.75rem', marginBottom: '0.75rem', fontSize: '0.76rem', color: '#5D6C7B' },
  statusLine: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', lineHeight: 1.7 },
  statusErr: { color: '#b91c1c', maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dot: { width: 8, height: 8, borderRadius: '50%', display: 'inline-block', marginRight: 4 },
  filters: { display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.5rem' },
  select: { border: '1px solid #DFE7E3', borderRadius: 8, padding: '0.38rem 0.6rem', fontSize: '0.8rem', color: '#18191B', background: '#FFFFFF', fontFamily: 'inherit' },
  searchWrap: { display: 'flex', alignItems: 'center', gap: 6, border: '1px solid #DFE7E3', borderRadius: 8, padding: '0 0.6rem', background: '#FFFFFF', flex: '1 1 260px', maxWidth: 420 },
  search: { border: 'none', outline: 'none', padding: '0.4rem 0', fontSize: '0.8rem', flex: 1, fontFamily: 'inherit' },
  chips: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: '0.75rem' },
  chip: { border: '1px solid #DFE7E3', background: '#FFFFFF', color: '#5D6C7B', borderRadius: 999, padding: '3px 10px', fontSize: '0.74rem', cursor: 'pointer' },
  chipOn: { background: '#1C4942', color: '#FFFFFF', borderColor: '#1C4942' },
  chipReset: { border: 'none', background: 'none', color: '#1C4942', textDecoration: 'underline', fontSize: '0.74rem', cursor: 'pointer' },
  summary: { display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' },
  sumItem: { border: '1px solid #EEF2F0', borderRadius: 8, padding: '0.4rem 0.75rem', minWidth: 120, background: '#FBFCFB' },
  sumLabel: { fontSize: '0.68rem', color: '#5D6C7B', textTransform: 'uppercase', letterSpacing: '0.03em' },
  sumVal: { fontSize: '0.9rem', fontWeight: 600, marginTop: 2 },
  tableWrap: { overflow: 'auto', maxHeight: 640, border: '1px solid #EEF2F0', borderRadius: 8 },
  table: { borderCollapse: 'separate', borderSpacing: 0, tableLayout: 'fixed', fontSize: '0.78rem' },
  th: { position: 'sticky', top: 0, zIndex: 2, background: '#F4F7F6', color: '#3F4E5A', fontWeight: 600, fontSize: '0.7rem', padding: '0.5rem 0.55rem', borderBottom: '1px solid #DFE7E3',
    borderRight: '1px solid #EEF2F0', verticalAlign: 'bottom', whiteSpace: 'normal', lineHeight: 1.25, cursor: 'pointer', userSelect: 'none' },
  editMark: { color: '#1C4942', fontWeight: 700 },
  td: { padding: '0.4rem 0.55rem', borderBottom: '1px solid #F2F2F2', borderRight: '1px solid #F6F7F7', color: '#18191B', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'top' },
  tdOv: { background: '#FFF4DB' },
  tdDerived: { color: '#5D6C7B', fontStyle: 'italic' },
  trCn: { background: '#FDF0F0' },
  trJr: { background: '#EEF4FD' },
  trRo: { color: '#94a3b8', fontStyle: 'italic' },
  tf: { position: 'sticky', bottom: 0, zIndex: 1, background: '#EAF4EF', fontWeight: 700, padding: '0.5rem 0.55rem', borderTop: '2px solid #DFE7E3', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  empty: { padding: '1.5rem', textAlign: 'center', color: '#5D6C7B' },
  pager: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.6rem', fontSize: '0.8rem', color: '#5D6C7B' },
  legend: { display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '0.6rem', fontSize: '0.72rem', color: '#5D6C7B' },
  swatch: { display: 'inline-block', width: 10, height: 10, borderRadius: 2, border: '1px solid #DFE7E3', marginRight: 4, verticalAlign: 'middle' },
  editBox: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 180, position: 'relative', zIndex: 3, background: '#FFFFFF', padding: 4, border: '1px solid #1C4942', borderRadius: 6, boxShadow: '0 4px 14px rgba(0,18,20,0.15)' },
  editInput: { width: '100%', border: '1px solid #DFE7E3', borderRadius: 5, padding: '0.3rem 0.4rem', fontSize: '0.78rem', fontFamily: 'inherit' },
  editBtns: { display: 'flex', gap: 4 },
  editNote: { fontSize: '0.66rem', color: '#5D6C7B' },
  iconBtn: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: '1px solid #DFE7E3', background: '#FFFFFF', borderRadius: 5, padding: '3px 6px', cursor: 'pointer', color: '#1C4942' },
  toast: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start', background: '#EAF4EF', border: '1px solid #BFDCCD', color: '#14532d', borderRadius: 8, padding: '0.5rem 0.75rem', fontSize: '0.8rem', marginBottom: '0.6rem' },
  toastErr: { background: '#FEF2F2', borderColor: '#FECACA', color: '#991b1b' },
  toastWarn: { background: '#FFFBEB', borderColor: '#FDE68A', color: '#92400e' },
  toastX: { border: 'none', background: 'none', cursor: 'pointer', color: 'inherit' },
  err: { background: '#FEF2F2', border: '1px solid #FECACA', color: '#991b1b', borderRadius: 8, padding: '0.5rem 0.75rem', fontSize: '0.8rem', marginBottom: '0.6rem' },
  skeleton: { height: 160, background: '#EAF4EF', borderRadius: 8, marginTop: 12, animation: 'pulse 1.5s infinite' },
  modalBg: { position: 'fixed', inset: 0, background: 'rgba(0,18,20,0.35)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  modal: { background: '#FFFFFF', borderRadius: 10, padding: '1.25rem 1.5rem', width: 'min(1100px, 94vw)', boxShadow: '0 10px 40px rgba(0,18,20,0.25)' },
};
