import React, { useEffect, useMemo, useRef, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { Icon } from './loanUi';
import { useNm, rs, d8, ist, daysText, Urg, CaseStatus, Prio, ActionMenu, FormModal, TextF, exportXlsx, exportPdf, filterText, Loading, Empty, urgOf } from './nmUi';
import { FilterBar, applyF, quickTest, quickLabel } from './nmFilters';
import NoticeCalendar from './NoticeCalendar';

// Notice Management → Notice Register: the 22 columns of the brief, search, filters, sorting, column choice and width, sticky header,
// pages, Excel / PDF, Excel import; Table, Kanban (by case status — drag a card to change it) and Calendar views.

export const COLS = [
  { key: 'notice_no', label: 'Notice ID', w: 190, fixed: true }, { key: 'company', label: 'Company Name', w: 120 }, { key: 'dept', label: 'Department', w: 130 }, { key: 'state', label: 'State', w: 70 },
  { key: 'reg_number', label: 'Registration Number', w: 160 }, { key: 'ref_no', label: 'Notice Reference Number', w: 170 }, { key: 'type', label: 'Notice Type', w: 150 }, { key: 'section', label: 'Section / Rule', w: 130 },
  { key: 'fy', label: 'Financial Year', w: 110 }, { key: 'issue_date', label: 'Notice Date', w: 100, type: 'date' }, { key: 'received_date', label: 'Received Date', w: 105, type: 'date' },
  { key: 'reply_due', label: 'Reply Due Date', w: 110, type: 'date' }, { key: 'reply_days', label: 'Days Remaining / Overdue', w: 140, type: 'days' }, { key: 'next_hearing', label: 'Next Hearing Date', w: 120, type: 'date' },
  { key: 'demand', label: 'Demand Amount', w: 130, type: 'money' }, { key: 'paid', label: 'Amount Paid', w: 120, type: 'money' }, { key: 'outstanding', label: 'Outstanding Demand', w: 140, type: 'money' },
  { key: 'assigned_name', label: 'Assigned To', w: 130 }, { key: 'priority', label: 'Priority', w: 90 }, { key: 'status_name', label: 'Status', w: 170 }, { key: 'modified_at', label: 'Last Updated', w: 140, type: 'time' },
];
const PREF = 'c2_nm_register_cols_v1';
const loadPref = () => { try { return JSON.parse(window.localStorage.getItem(PREF) || 'null'); } catch (_) { return null; } };
const savePref = p => { try { window.localStorage.setItem(PREF, JSON.stringify(p)); } catch (_) { /* private window */ } };
const sortVal = (r, c) => { const v = c.key === 'fy' ? (r.fys || []).join(',') : r[c.key]; if (c.type === 'money' || c.type === 'days') return v === null || v === undefined ? -Infinity : Number(v); return String(v || '').toLowerCase(); };

/** The Actions ▾ items of a notice, worked out from the user's role and the notice's state */
export function rowActions(row, perm, writable) {
  const P = perm.perms;
  const closed = row.flags.closed, arch = row.archived;
  const w = writable;
  const why = (ok, text) => (ok ? false : text);
  return [
    ['view', 'View Notice'],
    ['edit', 'Edit Notice', why(w && P.edit && !closed && !arch, closed ? 'Reopen the notice to edit it' : 'Your role cannot edit')],
    ['assign', 'Assign / Reassign', why(w && P.assign && !arch, 'Your role cannot assign')],
    ['reply', 'Add Reply', why(w && P.edit && !closed && !arch, 'Not on a closed / archived notice')],
    ['extension', 'Request Extension', why(w && P.edit && !closed && !arch, 'Not on a closed / archived notice')],
    ['hearing', 'Add Hearing', why(w && P.edit && !closed && !arch, 'Not on a closed / archived notice')],
    ['payment', 'Add Payment', why(w && P.edit && !arch, 'Your role cannot record payments')],
    ['order', 'Add Order', why(w && P.edit && !closed && !arch, 'Not on a closed / archived notice')],
    ['appeal', 'Initiate Appeal', why(w && P.edit && !closed && !arch, 'Not on a closed / archived notice')],
    ['upload', 'Upload Documents', why(w && P.upload && !arch, 'Your role cannot upload')],
    ['history', 'View History'],
    !closed && !arch && ['close', P.close ? 'Close Notice' : 'Request Closure', why(w && (P.close || P.edit), 'Your role cannot close notices')],
    closed && !arch && ['reopen', 'Reopen Notice', why(w && P.reopen, 'Your role cannot reopen notices')],
    !arch && ['archive', 'Archive Notice', why(w && P.archive && closed, closed ? 'Your role cannot archive' : 'Only a closed notice can be archived')],
    arch && ['unarchive', 'Take out of Archive', why(w && P.archive, 'Your role cannot archive')],
    P.delete && ['delete', 'Delete Permanently…', why(w, 'Read-only access'), 'danger'],
  ];
}

function ColumnChooser({ shown, setShown, onReset }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Btn kind="ghost" small onClick={() => setOpen(o => !o)} aria-expanded={open}>Columns ({shown.length}/{COLS.length}) ▾</Btn>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: '100%', marginTop: 4, zIndex: 50, width: 260, maxHeight: 380, overflow: 'auto', background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.16)', padding: 8 }}>
          {COLS.map(c => (
            <label key={c.key} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px', fontSize: 12.5, cursor: c.fixed ? 'not-allowed' : 'pointer', color: c.fixed ? C.faint : C.text }}>
              <input type="checkbox" disabled={c.fixed} checked={shown.includes(c.key)} onChange={() => setShown(shown.includes(c.key) ? shown.filter(k => k !== c.key) : COLS.map(x => x.key).filter(k => k === c.key || shown.includes(k)))} />{c.label}
            </label>
          ))}
          <button type="button" className="ln-link" onClick={onReset} style={{ marginTop: 6, fontSize: 12 }}>Show all columns, default widths</button>
        </div>
      )}
    </div>
  );
}

function cell(r, c, meta, onOpen) {
  switch (c.key) {
    case 'notice_no': return <button type="button" className="ln-link" onClick={() => onOpen(r.id)} title="Open the notice workspace">{r.notice_no}</button>;
    case 'company': return <span title={r.company_name}>{r.company}</span>;
    case 'dept': return <>{r.dept}{r.subdept && <div style={{ fontSize: 11, color: C.faint }}>{r.subdept}</div>}</>;
    case 'reg_number': return r.reg_number ? <><span style={{ fontSize: 10.5, color: C.faint }}>{r.reg_label}</span><div>{r.reg_number}</div></> : '—';
    case 'type': return <>{r.type}{r.form_no && <div style={{ fontSize: 11, color: C.faint }}>{r.form_no}</div>}</>;
    case 'fy': return (r.fys || []).join(', ') || '—';
    case 'reply_due': return r.reply_due ? <>{d8(r.reply_due)}{r.original_due && r.actions.some(a => a.key === 'reply:notice' && a.due === r.reply_due && a.due !== r.original_due) && <div style={{ fontSize: 10.5, color: C.faint }}>orig. {d8(r.original_due)}</div>}</> : '—';
    case 'reply_days': return r.reply_days === null || r.reply_days === undefined ? (r.flags.closed ? <Urg u="closed" /> : r.track.reply.startsWith('Submitted') ? <Urg u="done">Reply filed</Urg> : '—') : <Urg u={urgOf(r.reply_days)}>{daysText(r.reply_days)}</Urg>;
    case 'demand': case 'paid': case 'outstanding': return r[c.key] ? rs(r[c.key]) : r.demand_flag === 'unquantified' && c.key === 'demand' ? <span style={{ color: C.faint }}>Not quantified</span> : '—';
    case 'priority': return <Prio id={r.priority_id} name={r.priority} list={meta.settings.masters.priorities} />;
    case 'status_name': return <CaseStatus row={r} />;
    case 'modified_at': return <span title={`by ${r.modified_by}`}>{ist(r.modified_at)}</span>;
    case 'assigned_name': return r.assigned_name || <span style={{ color: C.faint }}>Not assigned</span>;
    default: return c.type === 'date' ? d8(r[c.key]) : (r[c.key] || '—');
  }
}

function Kanban({ rows, meta, onOpen, onMove }) {
  const sts = meta.settings.masters.statuses.filter(s => s.active !== false || rows.some(r => r.status === s.id)).sort((a, b) => (a.order || 0) - (b.order || 0));
  const [over, setOver] = useState('');
  const colOf = r => (r.flags.closed ? 'closed' : r.status);
  const used = sts.filter(s => rows.some(r => colOf(r) === s.id) || !['closed', 'reopened'].includes(s.stage));
  return (
    <div className="nm-kanban" role="list" aria-label="Notices by case status">
      {used.map(s => {
        const list = rows.filter(r => colOf(r) === s.id);
        const droppable = !['closed', 'reopened'].includes(s.stage);
        return (
          <div key={s.id} role="listitem" className={`nm-col${over === s.id ? ' over' : ''}`}
            onDragOver={e => { if (droppable) { e.preventDefault(); setOver(s.id); } }} onDragLeave={() => setOver('')}
            onDrop={e => { e.preventDefault(); setOver(''); const id = e.dataTransfer.getData('text/plain'); const r = rows.find(x => x.id === id); if (r && droppable && r.status !== s.id) onMove(r, s); }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 750, color: C.navy, marginBottom: 8 }}><span>{s.name}</span><span style={{ color: C.muted }}>{list.length}</span></div>
            {list.slice(0, 60).map(r => (
              <div key={r.id} className="nm-kcard" draggable={droppable || !r.flags.closed} onDragStart={e => e.dataTransfer.setData('text/plain', r.id)} onClick={() => onOpen(r.id)} onKeyDown={e => { if (e.key === 'Enter') onOpen(r.id); }} tabIndex={0} role="button" aria-label={`${r.notice_no} — open`}>
                <div style={{ fontWeight: 700, color: C.lav }}>{r.notice_no}</div>
                <div style={{ color: C.muted, margin: '2px 0 5px' }}>{r.company} · {r.dept} · {r.type}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  {r.reply_days !== null && r.reply_days !== undefined ? <Urg u={urgOf(r.reply_days)}>{daysText(r.reply_days)}</Urg> : <span style={{ fontSize: 11, color: C.faint }}>{r.track.reply}</span>}
                  <Prio id={r.priority_id} name={r.priority} list={meta.settings.masters.priorities} />
                </div>
                {r.outstanding > 0 && <div style={{ marginTop: 5, fontSize: 11.5 }}>Outstanding <b>{rs(r.outstanding)}</b></div>}
                <div style={{ marginTop: 3, fontSize: 11, color: C.faint }}>{r.assigned_name || 'Not assigned'}</div>
              </div>
            ))}
            {list.length > 60 && <div className="nm-sub">+{list.length - 60} more — use the table view</div>}
            {!list.length && <div style={{ fontSize: 11.5, color: C.faint, padding: 6 }}>{droppable ? 'Drop a notice here' : 'None'}</div>}
          </div>
        );
      })}
    </div>
  );
}

export default function NoticeRegister({ rows, loading, error, f, setF, quick, setQuick, search, setSearch, archived, setArchived, onOpen, onAction, onAdd, onImport, onReload }) {
  const { meta, toast } = useNm();
  const pref = loadPref();
  const [shown, setShown] = useState(pref && Array.isArray(pref.shown) ? pref.shown.filter(k => COLS.some(c => c.key === k)) : COLS.map(c => c.key));
  const [widths, setWidths] = useState((pref && pref.widths) || {});
  const [sort, setSort] = useState({ key: 'received_date', dir: -1 });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [view, setView] = useState('table');
  const [move, setMove] = useState(null);
  useEffect(() => { savePref({ shown, widths }); }, [shown, widths]);
  useEffect(() => { setPage(1); }, [f, quick, search, archived, size]);
  const list = useMemo(() => {
    const t = quickTest(quick);
    const out = applyF(rows || [], f, { archived, search }).filter(t);
    const c = COLS.find(x => x.key === sort.key) || COLS[10];
    return out.sort((a, b) => { const x = sortVal(a, c), y = sortVal(b, c); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || String(b.notice_no).localeCompare(String(a.notice_no)); });
  }, [rows, f, quick, search, archived, sort]);
  const cols = COLS.filter(c => shown.includes(c.key));
  const pages = Math.max(1, Math.ceil(list.length / size));
  const shownRows = list.slice((page - 1) * size, page * size);
  const total = k => Math.round(list.reduce((s, r) => s + (Number(r[k]) || 0), 0) * 100) / 100;
  const startResize = (e, key) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX; const w0 = widths[key] || COLS.find(c => c.key === key).w;
    const mv = ev => setWidths(w => ({ ...w, [key]: Math.max(60, Math.min(520, w0 + ev.clientX - x0)) }));
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  };
  const exportCols = cols.map(c => ({ key: c.key === 'fy' ? 'fy_text' : c.key === 'reply_days' ? 'days_text' : c.key, label: c.label, type: c.type === 'time' ? 'text' : c.type === 'days' ? 'text' : c.type || 'text' }));
  const exportRows = () => list.map(r => ({ ...r, fy_text: (r.fys || []).join(', '), days_text: r.reply_days === null || r.reply_days === undefined ? '' : daysText(r.reply_days), modified_at: ist(r.modified_at), status_name: r.flags.closed ? 'Closed' : r.status_name }));
  const exportMeta = () => [['Filters', filterText(f, meta)], ...(quick ? [['Showing', quickLabel(quick)]] : []), ...(search ? [['Search', search]] : []), ['Notices', String(list.length)], ['As on', `${d8(meta.today)} (IST)`], ...(meta.demo ? [['Data', 'DEMO SPACE — illustrative notices']] : [])];
  const doExport = kind => {
    if (!meta.perm.perms.export) { toast.error('Your Notice Management role does not allow exports'); return; }
    const args = { title: 'Notice Register', meta: exportMeta(), cols: exportCols, rows: exportRows(), totals: { notice_no: 'Total', demand: total('demand'), paid: total('paid'), outstanding: total('outstanding') }, file: `Notice Register ${meta.today}`, sheet: 'Notice Register' };
    if (kind === 'xlsx') exportXlsx(args); else exportPdf(args);
  };
  const calEvents = useMemo(() => list.flatMap(r => r.actions.map(a => ({ ...a, id: `${r.id}|${a.key}`, date: a.due, notice_id: r.id, notice_no: r.notice_no, company: r.company, dept: r.dept, assigned_name: r.assigned_name }))), [list]);
  async function doMove(reason) {
    try {
      await nm.op(move.r.id, 'status', { status: move.s.id, reason: reason || 'Moved on the Kanban board', rev: move.r.rev });
      toast.ok(`${move.r.notice_no}: status → ${move.s.name}`); setMove(null); onReload();
    } catch (e) { toast.error(errMsg(e)); }
  }
  const P = meta.perm.perms;
  return (
    <section className="nm-card" aria-labelledby="nm-reg-h">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <span aria-hidden="true" style={{ width: 38, height: 38, borderRadius: 10, background: '#EEEBFC', color: '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="calendar" /></span>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h3 id="nm-reg-h" style={{ margin: 0, fontSize: 16, color: '#1B2452' }}>Notice Register</h3>
          <div className="nm-sub">{rows ? `${list.length}${list.length !== rows.length ? ` of ${rows.length}` : ''} notice${list.length === 1 ? '' : 's'} · Demand ${rs(total('demand'))} · Paid ${rs(total('paid'))} · Outstanding ${rs(total('outstanding'))}` : ' '}</div>
        </div>
        <div role="tablist" aria-label="View" style={{ display: 'flex', gap: 4 }}>
          {[['table', 'Table'], ['kanban', 'Kanban'], ['calendar', 'Calendar']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={view === k} className="nm-chip" onClick={() => setView(k)}>{l}</button>)}
        </div>
        {P.export && <><Btn kind="ghost" small onClick={() => doExport('xlsx')} disabled={!list.length}>Excel</Btn><Btn kind="ghost" small onClick={() => doExport('pdf')} disabled={!list.length}>PDF</Btn></>}
        {P.create && meta.writable && <Btn kind="ghost" small onClick={onImport}>Import from Excel</Btn>}
        {P.create && meta.writable && <Btn kind="primary" onClick={onAdd}><Icon name="plus" size={16} /> Add Notice</Btn>}
      </div>
      <FilterBar meta={meta} rows={rows} f={f} setF={setF} extra={<>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '2 1 220px', minWidth: 200 }}>
          <span className="ln-label" style={{ marginBottom: 0 }}>Search</span>
          <input className="ln-input" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Notice ID, reference, DIN, subject, GSTIN…" />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '0 1 150px' }}>
          <span className="ln-label" style={{ marginBottom: 0 }}>Archived</span>
          <select className="ln-input" value={archived} onChange={e => setArchived(e.target.value)}><option value="exclude">Leave out</option><option value="include">Include</option><option value="only">Only archived</option></select>
        </label>
      </>} />
      {quick && <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, fontSize: 12.5 }}><span className="nm-chip" aria-pressed="true">{quickLabel(quick)}</span><button type="button" className="ln-link" onClick={() => setQuick('')}>Show all</button></div>}
      {error && <div className="ln-err" role="alert">{error} <button type="button" className="ln-link" onClick={onReload}>Try again</button></div>}
      {loading && !rows && <Loading>Loading notices…</Loading>}
      {rows && view === 'kanban' && <Kanban rows={list} meta={meta} onOpen={onOpen} onMove={(r, s) => { if (!meta.writable || !P.edit) { toast.error('Your role cannot change the status'); return; } setMove({ r, s }); }} />}
      {rows && view === 'calendar' && <NoticeCalendar events={calEvents} today={meta.today} onOpen={onOpen} title="Open actions of these notices" />}
      {rows && view === 'table' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <div className="nm-sub">Click a heading to sort · drag a heading's right edge to widen it · the Notice ID opens the workspace</div>
            <ColumnChooser shown={shown} setShown={setShown} onReset={() => { setShown(COLS.map(c => c.key)); setWidths({}); }} />
          </div>
          <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '68vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
            <table className="nm-table" style={{ tableLayout: 'fixed', width: cols.reduce((s, c) => s + (widths[c.key] || c.w), 0) + 110 }}>
              <colgroup>{cols.map(c => <col key={c.key} style={{ width: widths[c.key] || c.w }} />)}<col style={{ width: 110 }} /></colgroup>
              <thead>
                <tr>
                  {cols.map(c => (
                    <th key={c.key} className={`${c.type === 'money' ? 'num' : ''}${c.key === 'notice_no' ? ' nm-stick' : ''}`} scope="col" aria-sort={sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'} style={{ position: 'sticky' }}>
                      <button type="button" className="nm-sortbtn" onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key ? -s.dir : c.type === 'money' ? -1 : 1 }))} style={{ whiteSpace: 'normal', textAlign: 'left' }}>{c.label}{sort.key === c.key && <span aria-hidden="true">{sort.dir > 0 ? '▲' : '▼'}</span>}</button>
                      <span className="nm-resize" role="separator" aria-orientation="vertical" aria-label={`Resize ${c.label}`} onMouseDown={e => startResize(e, c.key)} />
                    </th>
                  ))}
                  <th className="nm-stick-r" scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shownRows.length === 0 && <tr><td colSpan={cols.length + 1}><Empty>{rows.length ? 'No notice matches these filters.' : <>No notices registered yet.{P.create && meta.writable && <> Click <b>+ Add Notice</b> to add the first one.</>}</>}</Empty></td></tr>}
                {shownRows.map(r => (
                  <tr key={r.id}>
                    {cols.map(c => <td key={c.key} className={`${c.type === 'money' ? 'num' : ''}${c.key === 'notice_no' ? ' nm-stick' : ''}`} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell(r, c, meta, onOpen)}</td>)}
                    <td className="nm-stick-r"><ActionMenu aria={`Actions for ${r.notice_no}`} items={rowActions(r, meta.perm, meta.writable)} onAction={k => onAction(k, r)} /></td>
                  </tr>
                ))}
              </tbody>
              {list.length > 0 && (
                <tfoot><tr>{cols.map((c, i) => <td key={c.key} className={c.type === 'money' ? 'num' : i === 0 ? 'nm-stick' : undefined}>{c.type === 'money' ? rs(total(c.key)) : i === 0 ? `Total (${list.length})` : ''}</td>)}<td className="nm-stick-r" /></tr></tfoot>
              )}
            </table>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap', fontSize: 12.5 }}>
            <span style={{ color: C.muted }}>{list.length ? `Showing ${(page - 1) * size + 1}–${Math.min(page * size, list.length)} of ${list.length}` : ''}</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <label style={{ color: C.muted }}>Rows per page <select className="ln-input" value={size} onChange={e => setSize(Number(e.target.value))} style={{ width: 80, height: 30, display: 'inline-block', marginLeft: 4 }}>{[25, 50, 100, 500].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
              <Btn kind="ghost" small onClick={() => setPage(1)} disabled={page <= 1}>«</Btn>
              <Btn kind="ghost" small onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}>‹ Prev</Btn>
              <span>Page {page} of {pages}</span>
              <Btn kind="ghost" small onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page >= pages}>Next ›</Btn>
              <Btn kind="ghost" small onClick={() => setPage(pages)} disabled={page >= pages}>»</Btn>
            </div>
          </div>
        </>
      )}
      {move && <MoveModal move={move} onClose={() => setMove(null)} onSave={doMove} />}
    </section>
  );
}

function MoveModal({ move, onClose, onSave }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <FormModal title={`Move ${move.r.notice_no}`} onClose={onClose} saving={busy} saveText={`Change to ${move.s.name}`} width={520} onSave={async () => { setBusy(true); await onSave(reason); setBusy(false); }}
      note="The change is dated today and kept in the notice's status history. Closed and Reopened are set only with Close / Reopen.">
      <p style={{ fontSize: 13.5, margin: '0 0 12px' }}>Case status: <b>{move.r.status_name}</b> → <b>{move.s.name}</b></p>
      <TextF label="Reason (optional)" value={reason} onChange={setReason} placeholder="e.g. documents received from the branch" />
    </FormModal>
  );
}
