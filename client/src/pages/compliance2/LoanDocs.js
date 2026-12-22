import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, loanDocBlobUrl, openLoanDoc } from './api';
import { C, Btn, Modal, Empty, Note } from './ui';
import { Panel, Notice } from './ui2';
import { Fld, Combo, DateBox, dmy, dtmText, LoanStyle, LoanStatus } from './loanUi';

// Loans → a loan → Documents (21 Dec 2026) and Documents Management → Loans (Company → Lender → Loan ID → document type): the SAME
// records and files (server/compliance2/loanDetails.js + lib/loanDocs.js) — nothing is stored twice. Sanction Letter and Repayment Schedule
// are built in; "+ Add Document Type" adds more (suggestions offered). Each document keeps every version (V1.0, V2.0 …). PDFs and pictures
// are previewed in the app, spreadsheets / Word / CSV as a table. The OneDrive status shows "In OneDrive" only once the copy has
// actually been uploaded.

const ACCEPT = '.pdf,.xlsx,.xls,.docx,.doc,.jpg,.jpeg,.png,.csv';
const OK_EXT = ['pdf', 'xlsx', 'xls', 'docx', 'doc', 'jpg', 'jpeg', 'png', 'csv'];
const TYPE_TEXT = { pdf: 'PDF', xlsx: 'Excel', xls: 'Excel', csv: 'CSV', docx: 'Word', doc: 'Word', jpeg: 'JPG', png: 'PNG' };
const OD = {
  in_onedrive: ['In OneDrive', '#067647', '#ECFDF3'], waiting: ['Waiting to be copied', '#B54708', '#FFFAEB'], not_connected: ['Vault only (OneDrive not set up)', '#475467', '#F2F4F7'],
  simulated: ['Simulated copy (demo)', '#6656D6', '#EEEBFD'], failed: ['OneDrive copy failed', '#B42318', '#FEF3F2'], unrouted: ['No OneDrive folder', '#B42318', '#FEF3F2'],
};
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);
const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const extOf = n => (String(n || '').match(/\.([A-Za-z0-9]{1,6})$/) || [null, ''])[1].toLowerCase();
const typeOfVersion = v => v.type || extOf(v.original_name);

function OdChip({ od }) {
  const [t, c, bg] = OD[od && od.status] || OD.waiting;
  return <span title={(od && (od.path || od.reason)) || undefined} style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{t}</span>;
}

/** A file picked by drag-and-drop or Browse (checked here for its kind; the server checks it properly) */
function FilePick({ file, setFile, disabled, accept = ACCEPT, ok = OK_EXT, hint }) {
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState('');
  const input = useRef(null);
  const pick = f => { if (!f) return; if (!ok.includes(extOf(f.name))) { setErr(`"${f.name}" is not a ${ok.map(x => x.toUpperCase()).join(', ')} file`); return; } setErr(''); setFile(f); };
  return (
    <div>
      <div role="button" tabIndex={0} aria-label="Choose the file, or drop it here" onClick={() => !disabled && input.current && input.current.click()}
        onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !disabled) { e.preventDefault(); input.current && input.current.click(); } }}
        onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); if (!disabled) pick(e.dataTransfer.files && e.dataTransfer.files[0]); }}
        style={{ border: `2px dashed ${drag ? '#6656D6' : '#CFC8F7'}`, background: drag ? '#F4F1FF' : '#FBFAFF', borderRadius: 12, padding: '16px 14px', textAlign: 'center', cursor: disabled ? 'default' : 'pointer' }}>
        {file ? (
          <span style={{ fontSize: 13, color: C.text }}><b style={{ overflowWrap: 'anywhere' }}>{file.name}</b> · {kb(file.size)} {!disabled && <button type="button" className="ln-link" onClick={e => { e.stopPropagation(); setFile(null); }}>Remove</button>}</span>
        ) : (
          <span style={{ fontSize: 13, color: C.text }}><b>Drag and drop</b> the file here, or <span style={{ color: '#6656D6', fontWeight: 650 }}>browse</span><div style={{ fontSize: 11.5, color: C.muted, marginTop: 4 }}>{hint || 'PDF, Excel, Word, JPG or PNG'}</div></span>
        )}
        <input ref={input} type="file" accept={accept} style={{ display: 'none' }} onChange={e => { pick(e.target.files && e.target.files[0]); e.target.value = ''; }} />
      </div>
      {err && <div className="ln-err" role="alert">{err}</div>}
    </div>
  );
}

function AddTypeModal({ types, suggested, onClose, onAdded, toast }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const have = new Set(types.map(t => t.name.trim().toLowerCase()));
  const offer = (suggested || []).filter(n => !have.has(n.trim().toLowerCase()));
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await api.loanDocTypeAdd(name.trim(), desc.trim()); toast.ok(`Document type "${r.type.name}" added`); onAdded(r); }
    catch (e) { setErr(errMsg(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Add Document Type" onClose={onClose} width={560}>
      <Fld id="ldt-name" label="Document Type Name" required error={err}><input id="ldt-name" className="ln-input" autoFocus maxLength={60} value={name} onChange={e => { setName(e.target.value); setErr(''); }} aria-invalid={err ? 'true' : undefined} /></Fld>
      {offer.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11.5, color: C.faint, marginBottom: 6 }}>Suggestions</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{offer.map(n => <button key={n} type="button" onClick={() => { setName(n); setErr(''); }} style={{ border: `1px solid ${name === n ? '#6656D6' : C.border}`, background: name === n ? '#EEEBFC' : '#fff', color: C.text, borderRadius: 999, padding: '4px 10px', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>{n}</button>)}</div>
        </div>
      )}
      <Fld id="ldt-desc" label="Description (optional)" style={{ marginTop: 12 }}><input id="ldt-desc" className="ln-input" maxLength={300} value={desc} onChange={e => setDesc(e.target.value)} /></Fld>
      <div style={{ fontSize: 11.5, color: C.faint, marginTop: 10 }}>The type is available for every loan of every company. Its OneDrive folder is numbered after the built-in ones (01_Sanction_Letter, 02_Repayment_Schedule, …).</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy || name.trim().length < 2}>{busy ? 'Adding…' : 'Add Document Type'}</Btn>
      </div>
    </Modal>
  );
}

function UploadModal({ loanId, types, canAddType, presetType, onAddType, onClose, onDone, toast }) {
  const [f, setF] = useState({ type_id: presetType || '', name: '', date: '', remarks: '' });
  const [file, setFile] = useState(null);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const set = k => v => { setF(x => ({ ...x, [k]: v && v.target ? v.target.value : v })); setErrs(e => ({ ...e, [k]: '' })); };
  useEffect(() => { if (presetType) setF(x => ({ ...x, type_id: presetType })); }, [presetType]);
  const save = async () => {
    const e = {};
    if (!f.type_id) e.type_id = 'Choose the Document Type';
    if (f.name.trim().length < 2) e.name = 'Document Name is required';
    if (!file) e.file = 'Choose the file';
    if (Object.keys(e).length) { setErrs(e); return; }
    const fd = new FormData();
    Object.entries(f).forEach(([k, v]) => fd.append(k, v));
    fd.append('file', file);
    setBusy(true); setPct(0);
    try { const r = await api.loanDocUpload(loanId, fd, x => x.total && setPct(Math.round((x.loaded / x.total) * 100))); toast.ok(r.message); onDone(r.document); }
    catch (x) { setErrs((x?.response?.data || {}).errors || {}); toast.error(errMsg(x)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Upload Document" onClose={busy ? () => {} : onClose} width={620}>
      <div className="ln-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        <Fld id="ld-type" label="Document Type" required error={errs.type_id}>
          <Combo id="ld-type" value={f.type_id} options={types.map(t => ({ value: t.id, label: t.name, sub: t.builtin ? 'Built in' : t.description }))} onChange={set('type_id')} invalid={!!errs.type_id} placeholder="Search or choose"
            onAdd={canAddType ? q => onAddType(q) : undefined} addText={q => `+ Add Document Type "${q}"`} />
        </Fld>
        <Fld id="ld-date" label="Document Date" error={errs.date}><DateBox id="ld-date" value={f.date} onChange={set('date')} invalid={!!errs.date} label="Document Date" /></Fld>
      </div>
      <Fld id="ld-name" label="Document Name" required error={errs.name} style={{ marginTop: 12 }}><input id="ld-name" className="ln-input" maxLength={150} value={f.name} onChange={set('name')} aria-invalid={errs.name ? 'true' : undefined} placeholder="e.g. Sanction letter dated 05/01/2026" /></Fld>
      <div style={{ marginTop: 12 }}><span className="ln-label">File<span className="ln-req" aria-hidden="true">*</span></span><FilePick file={file} setFile={v => { setFile(v); setErrs(e => ({ ...e, file: '' })); if (v && !f.name.trim()) setF(x => ({ ...x, name: v.name.replace(/\.[A-Za-z0-9]{1,6}$/, '').slice(0, 150) })); }} disabled={busy} />{errs.file && <div className="ln-err" role="alert">{errs.file}</div>}</div>
      <Fld id="ld-rem" label="Remarks" style={{ marginTop: 12 }}><textarea id="ld-rem" className="ln-input" style={{ height: 56, padding: 10, resize: 'vertical' }} maxLength={500} value={f.remarks} onChange={set('remarks')} /></Fld>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16, alignItems: 'center' }}>
        {busy && <span style={{ fontSize: 12, color: C.muted }}>{pct < 100 ? `Uploading ${pct}%…` : 'Checking and saving…'}</span>}
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</Btn>
      </div>
    </Modal>
  );
}

function VersionModal({ loanId, doc, onClose, onDone, toast }) {
  const [file, setFile] = useState(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (!file) { setErr('Choose the file'); return; }
    const fd = new FormData(); fd.append('remarks', remarks); fd.append('file', file);
    setBusy(true); setErr('');
    try { const r = await api.loanDocVersion(loanId, doc.id, fd); toast.ok(r.message); onDone(r.document); }
    catch (x) { setErr(errMsg(x)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Upload a new version — ${doc.name}`} onClose={busy ? () => {} : onClose} width={560}>
      <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 10 }}>Current: {doc.version_label} ({doc.current.original_name}). The new file becomes V{doc.version + 1}.0; every earlier version stays.</div>
      <FilePick file={file} setFile={v => { setFile(v); setErr(''); }} disabled={busy} />
      <Fld id="ldv-rem" label="What changed (remarks)" style={{ marginTop: 12 }}><input id="ldv-rem" className="ln-input" maxLength={500} value={remarks} onChange={e => setRemarks(e.target.value)} placeholder="e.g. Revised sanction letter after rate reset" /></Fld>
      {err && <div className="ln-err" role="alert">{err}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Uploading…' : `Upload V${doc.version + 1}.0`}</Btn>
      </div>
    </Modal>
  );
}

/** In-app preview: PDF / picture as it is (fetched with the login, shown from memory); spreadsheet, Word, CSV as a table */
function PreviewModal({ loanId, doc, v, onClose }) {
  const ver = doc.versions.find(x => x.v === v) || doc.current;
  const type = typeOfVersion(ver);
  const visual = ['pdf', 'png', 'jpeg', 'jpg'].includes(type);
  const [url, setUrl] = useState('');
  const [table, setTable] = useState(null);
  const [sheet, setSheet] = useState(0);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true, made = '';
    if (visual) loanDocBlobUrl(loanId, doc.id, ver.v).then(u => { made = u; if (alive) setUrl(u); else URL.revokeObjectURL(u); }).catch(e => alive && setErr(errMsg(e)));
    // a spreadsheet opens on its biggest sheet / table (a lender's file often starts with a cover sheet)
    else api.loanDocTable(loanId, doc.id, ver.v).then(t => { if (!alive) return; setTable(t); const big = t.sheets.reduce((k, x, i, all) => (x.rows.length + (x.more || 0) > all[k].rows.length + (all[k].more || 0) ? i : k), 0); setSheet(big); }).catch(e => alive && setErr(errMsg(e)));
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [loanId, doc.id, ver.v, visual]);
  const sh = table && table.sheets[sheet];
  return (
    <Modal title={`${doc.name} · ${ver.label}`} onClose={onClose} width={1040}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, color: C.muted, overflowWrap: 'anywhere' }}>{ver.original_name} · {kb(ver.size)} · {TYPE_TEXT[type] || type.toUpperCase()}</span>
        <span style={{ flex: 1 }} />
        <Btn kind="ghost" small onClick={() => openLoanDoc(loanId, doc.id, ver.v).catch(e => setErr(errMsg(e)))}>Download original</Btn>
      </div>
      {err && <Note tone="error">{err}</Note>}
      {visual && !url && !err && <Empty>Loading the preview…</Empty>}
      {visual && url && (type === 'pdf'
        ? <iframe title={`Preview of ${doc.name}`} src={url} style={{ width: '100%', height: '72vh', border: `1px solid ${C.border}`, borderRadius: 10 }} />
        : <div style={{ textAlign: 'center', background: '#F8F9FD', borderRadius: 10, padding: 10 }}><img src={url} alt={doc.name} style={{ maxWidth: '100%', maxHeight: '72vh' }} /></div>)}
      {!visual && !table && !err && <Empty>Reading the file…</Empty>}
      {table && (
        <>
          {table.notes && table.notes.length > 0 && <div style={{ fontSize: 12, color: '#B54708', marginBottom: 6 }}>{table.notes.join(' · ')}</div>}
          {table.sheets.length > 1 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>{table.sheets.map((s, k) => <Btn key={k} small kind={k === sheet ? 'primary' : 'ghost'} onClick={() => setSheet(k)}>{s.name}</Btn>)}</div>}
          {!sh ? <Empty>No table in this file — download the original to read it.</Empty> : (
            <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '66vh', border: `1px solid ${C.border}`, borderRadius: 10 }}>
              <table className="ln-table"><tbody>{sh.rows.map((r, k) => <tr key={k}><td style={{ color: C.faint, fontSize: 11, width: 36, textAlign: 'right' }}>{k + 1}</td>{r.map((c, j) => <td key={j} style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{c}</td>)}</tr>)}</tbody></table>
              {sh.more > 0 && <div style={{ fontSize: 11.5, color: C.faint, padding: 8 }}>… {sh.more} more row(s) — download the original for the whole file</div>}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 6 }}>A text view of the file's tables (formatting not shown).</div>
        </>
      )}
    </Modal>
  );
}

function VersionsModal({ loanId, doc, onClose, onPreview, onImport, canImport }) {
  const [err, setErr] = useState('');
  return (
    <Modal title={`Versions — ${doc.name}`} onClose={onClose} width={980}>
      <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 10 }}>{doc.type} · {doc.loan_no}{doc.date ? ` · dated ${dmy(doc.date)}` : ''}{doc.remarks ? ` · ${doc.remarks}` : ''}</div>
      {err && <Note tone="error">{err}</Note>}
      <div className="c2-scroll" style={{ overflowX: 'auto' }}>
        <table className="ln-table">
          <thead><tr><th>Version</th><th>File</th><th>Uploaded By</th><th>Uploaded On</th><th>Remarks</th><th>OneDrive</th><th>Action</th></tr></thead>
          <tbody>
            {[...doc.versions].reverse().map(v => (
              <tr key={v.v}>
                <td style={{ fontWeight: 700 }}>{v.label}{v.v === doc.version && <div style={{ fontSize: 10.5, color: C.green }}>Current</div>}</td>
                <td style={{ overflowWrap: 'anywhere', maxWidth: 240 }}>{v.original_name}<div style={{ fontSize: 11, color: C.faint }}>{TYPE_TEXT[typeOfVersion(v)] || ''} · {kb(v.size)}{v.source === 'import' ? ' · imported into the schedule' : ''}</div></td>
                <td>{v.by}</td><td style={{ whiteSpace: 'nowrap' }}>{dtmText(v.at)}</td><td style={{ maxWidth: 200 }}>{v.remarks || '—'}</td><td><OdChip od={v.onedrive} /></td>
                <td style={{ whiteSpace: 'nowrap' }}>{v.infected ? <span style={{ color: C.red }}>Failed the malware scan</span> : <>
                  <button type="button" className="ln-link" onClick={() => onPreview(v.v)}>Preview</button> · <button type="button" className="ln-link" onClick={() => openLoanDoc(loanId, doc.id, v.v).catch(e => setErr(errMsg(e)))}>Download</button>
                  {canImport && v.importable && <> · <button type="button" className="ln-link" onClick={() => onImport(v.v)}>Import</button></>}</>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {doc.history.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 750, color: '#1B2452', marginBottom: 6 }}>History</div>
          {[...doc.history].reverse().map((h, i) => <div key={i} style={{ fontSize: 12, color: C.muted, marginBottom: 3 }}>{dtmText(h.at)} · {h.by} · {h.note}</div>)}
        </div>
      )}
    </Modal>
  );
}

/** The documents of one loan: type filter, search, register, upload, versions, preview, import into the repayment schedule */
export default function LoanDocs({ loanId, loanNo, toast, onImport, onChanged, compact }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);     // { kind: 'upload' | 'type' | 'version' | 'versions' | 'preview', doc, v, preset }
  const [suggested, setSuggested] = useState([]);
  const [canAddType, setCanAddType] = useState(false);
  const load = useCallback(() => api.loanDocs(loanId).then(r => { setD(r); setErr(''); return r; }).catch(e => setErr(errMsg(e))), [loanId]);
  useEffect(() => { load(); api.loanDocTypes().then(r => { setSuggested(r.suggested); setCanAddType(r.can_add); }).catch(() => {}); }, [load]);
  const counts = useMemo(() => { const m = {}; (d ? d.documents : []).forEach(x => { m[x.type_id] = (m[x.type_id] || 0) + 1; }); return m; }, [d]);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (d ? d.documents : []).filter(x => (!type || x.type_id === type) && words.every(w => `${x.name} ${x.type} ${x.current.original_name} ${x.remarks} ${x.created_by}`.toLowerCase().includes(w)));
  }, [d, type, q]);
  if (err) return <Note tone="error">{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note>;
  if (!d) return <Empty>Loading documents…</Empty>;
  const changed = async () => { await load(); onChanged && onChanged(); };
  const pill = (id, label, n) => (
    <button key={id || 'all'} type="button" aria-pressed={type === id} onClick={() => setType(id)}
      style={{ border: `1px solid ${type === id ? '#6656D6' : C.border}`, background: type === id ? '#6656D6' : '#fff', color: type === id ? '#fff' : C.text, borderRadius: 999, padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
      {label} <span style={{ opacity: 0.75 }}>({n})</span>
    </button>
  );
  return (
    <div>
      <section style={compact ? { marginBottom: 10 } : card}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {pill('', 'All', d.documents.length)}
          {d.types.map(t => pill(t.id, t.name, counts[t.id] || 0))}
          {canAddType && <Btn kind="ghost" small onClick={() => setModal({ kind: 'type' })}>+ Add Document Type</Btn>}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
          <input className="ln-input" style={{ maxWidth: 340, height: 34 }} type="search" aria-label="Search documents" placeholder="Search name, file, remarks…" value={q} onChange={e => setQ(e.target.value)} />
          <span style={{ flex: 1 }} />
          {d.onedrive && !d.onedrive.ready && <span style={{ fontSize: 11.5, color: C.faint }}>{d.onedrive.connected ? 'OneDrive folder not chosen yet' : 'OneDrive not connected'} — files are kept in the encrypted vault</span>}
          {d.can_upload && <Btn kind="primary" onClick={() => setModal({ kind: 'upload', preset: type })}>+ Upload Document</Btn>}
        </div>
      </section>
      <section style={{ ...card, padding: 0, overflow: 'hidden' }}>
        {shown.length === 0 ? <Empty>{d.documents.length ? 'No document matches this selection.' : `No documents for ${loanNo || 'this loan'} yet${d.can_upload ? ' — use + Upload Document' : ''}.`}</Empty> : (
          <div className="c2-scroll" style={{ overflowX: 'auto' }}>
            <table className="ln-table" style={{ minWidth: 1000 }}>
              <thead><tr><th>Document Type</th><th>Document Name</th><th>Document Date</th><th>Version</th><th>Uploaded By</th><th>Uploaded On</th><th>OneDrive</th><th className="ln-stick-r">Action</th></tr></thead>
              <tbody>
                {shown.map(x => (
                  <tr key={x.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{x.type}</td>
                    <td style={{ maxWidth: 280 }}><button type="button" className="ln-link" style={{ textAlign: 'left' }} onClick={() => setModal({ kind: 'preview', doc: x, v: x.version })}>{x.name}</button>
                      <div style={{ fontSize: 11, color: C.faint, overflowWrap: 'anywhere' }}>{x.current.original_name} · {kb(x.current.size)}{x.source === 'import' ? ' · from the schedule import' : ''}</div>{x.link && x.link.kind === 'fd_withdrawal' && <div style={{ fontSize: 11, color: '#6656D6' }}>FD withdrawal · FD No. {x.link.fd_no} · {dmy(x.link.date)}</div>}{x.remarks && <div style={{ fontSize: 11, color: C.muted }}>{x.remarks}</div>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{x.date ? dmy(x.date) : '—'}</td>
                    <td><button type="button" className="ln-link" onClick={() => setModal({ kind: 'versions', doc: x })} title="All versions">{x.version_label}</button>{x.versions.length > 1 && <div style={{ fontSize: 10.5, color: C.faint }}>{x.versions.length} versions</div>}</td>
                    <td>{x.current.by}</td><td style={{ whiteSpace: 'nowrap' }}>{dtmText(x.current.at)}</td>
                    <td><OdChip od={x.current.onedrive} /></td>
                    <td className="ln-stick-r" style={{ whiteSpace: 'nowrap' }}>
                      {x.current.infected ? <span style={{ color: C.red, fontSize: 12 }}>Failed the malware scan</span> : <>
                        <button type="button" className="ln-link" onClick={() => setModal({ kind: 'preview', doc: x, v: x.version })}>Preview</button>{' · '}
                        <button type="button" className="ln-link" onClick={() => openLoanDoc(loanId, x.id, x.version).catch(e => toast.error(errMsg(e)))}>Download</button>
                        {d.can_upload && <>{' · '}<button type="button" className="ln-link" onClick={() => setModal({ kind: 'version', doc: x })}>New Version</button></>}
                        {d.can_upload && onImport && x.current.importable && <div style={{ marginTop: 4 }}><button type="button" className="ln-link" onClick={() => onImport({ docId: x.id, v: x.version, name: x.name })}>Import into Repayment Schedule</button></div>}
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {modal && modal.kind === 'type' && <AddTypeModal types={d.types} suggested={suggested} toast={toast} onClose={() => setModal(modal.back || null)} onAdded={async r => { await load(); setModal(modal.back ? { ...modal.back, preset: r.type.id } : null); }} />}
      {modal && modal.kind === 'upload' && <UploadModal loanId={loanId} types={d.types} canAddType={canAddType} presetType={modal.preset || ''} toast={toast} onClose={() => setModal(null)}
        onAddType={async name => { try { const r = await api.loanDocTypeAdd(name, ''); toast.ok(`Document type "${r.type.name}" added`); await load(); setModal({ kind: 'upload', preset: r.type.id }); } catch (e) { toast.error(errMsg(e)); } }}
        onDone={() => { setModal(null); changed(); }} />}
      {modal && modal.kind === 'version' && <VersionModal loanId={loanId} doc={modal.doc} toast={toast} onClose={() => setModal(null)} onDone={() => { setModal(null); changed(); }} />}
      {modal && modal.kind === 'versions' && <VersionsModal loanId={loanId} doc={modal.doc} canImport={d.can_upload && !!onImport} onClose={() => setModal(null)} onPreview={v => setModal({ kind: 'preview', doc: modal.doc, v, back: modal })} onImport={v => onImport({ docId: modal.doc.id, v, name: modal.doc.name })} />}
      {modal && modal.kind === 'preview' && <PreviewModal loanId={loanId} doc={modal.doc} v={modal.v} onClose={() => setModal(modal.back || null)} />}
    </div>
  );
}

/** Documents Management → Loans: Company → Lender → Loan ID → document type, over the same records as each loan's Documents tab */
export function LoanDocsPage({ cat, stamp, onChange }) {
  const [t, setT] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState({});
  const [loan, setLoan] = useState(null);
  const [toasts, setToasts] = useState([]);
  const toast = useMemo(() => {
    const push = (tone, text) => { const id = Math.random().toString(36).slice(2); setToasts(l => [...l, { id, tone, text }]); setTimeout(() => setToasts(l => l.filter(x => x.id !== id)), tone === 'error' ? 8000 : 4500); };
    return { ok: x => push('ok', x), error: x => push('error', x), warn: x => push('warn', x) };
  }, []);
  const load = useCallback(() => api.loanDocTree().then(r => { setT(r); setErr(''); }).catch(e => setErr(errMsg(e))), []);
  useEffect(() => { load(); }, [load, stamp]);
  const tree = useMemo(() => {
    if (!t) return [];
    const byLoan = {}; t.documents.forEach(x => { (byLoan[x.loan_id] = byLoan[x.loan_id] || []).push(x); });
    return t.companies.map(c => {
      const loans = t.loans.filter(l => l.entity_id === c.id);
      const lenders = [...new Set(loans.map(l => l.lender))].sort((a, b) => a.localeCompare(b)).map(name => {
        const ls = loans.filter(l => l.lender === name).sort((a, b) => a.loan_no.localeCompare(b.loan_no)).map(l => {
          const docs = byLoan[l.id] || [];
          const types = t.types.map(ty => ({ ...ty, n: docs.filter(x => x.type_id === ty.id).length })).filter(ty => ty.n);
          return { ...l, docs, types };
        });
        return { name, loans: ls, n: ls.reduce((a, l) => a + l.docs.length, 0) };
      });
      return { ...c, lenders, n: lenders.reduce((a, l) => a + l.n, 0), loanCount: loans.length };
    });
  }, [t]);
  const flip = k => setOpen(o => ({ ...o, [k]: !o[k] }));
  const row = (k, depth, label, right, onClick, active) => (
    <button key={k} type="button" onClick={onClick}
      style={{ display: 'flex', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left', border: 'none', borderRadius: 8, padding: `7px 10px 7px ${10 + depth * 16}px`, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, background: active ? '#EEEBFC' : 'transparent', color: active ? '#5543B2' : C.text, fontWeight: active || depth === 0 ? 650 : 500 }}>
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{label}</span><span style={{ fontSize: 11, color: C.faint, flex: 'none' }}>{right}</span>
    </button>
  );
  return (
    <div>
      <LoanStyle />
      <div aria-live="polite" style={{ position: 'fixed', top: 18, right: 18, zIndex: 1300, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 'min(420px, calc(100vw - 36px))' }}>
        {toasts.map(x => <div key={x.id} role={x.tone === 'error' ? 'alert' : 'status'} style={{ background: x.tone === 'error' ? '#FEF3F2' : x.tone === 'warn' ? '#FFFAEB' : '#ECFDF3', color: x.tone === 'error' ? '#B42318' : x.tone === 'warn' ? '#B54708' : '#067647', border: `1px solid ${C.border}`, borderRadius: 10, padding: '10px 14px', fontSize: 13, boxShadow: '0 10px 24px rgba(16,24,40,0.14)' }}>{x.text}</div>)}
      </div>
      <Panel title={`${cat.no}. ${cat.name}`} right={t ? <span style={{ fontSize: 12, color: C.muted }}>{t.documents.length} document(s) · {t.loans.length} loan(s)</span> : null}>
        <p style={{ fontSize: 13, color: C.muted, margin: 0, lineHeight: 1.55 }}>The documents of every loan, by <b>Company → Lender → Loan ID → document type</b> — the same files as each loan's Documents tab (Compliance → Loans → open a loan), stored once. Uploads made here appear there and the other way round.</p>
      </Panel>
      {t && <Notice tone="lav"><b>Folder:</b> &lt;Company&gt; / FY &lt;year of the Loan ID&gt; / {cat.folder || '20_Loans'} / &lt;Lender&gt; / &lt;Loan ID&gt; / &lt;NN_Document type&gt; — {t.onedrive && t.onedrive.ready ? 'copied to OneDrive once uploaded; a document shows "In OneDrive" only after its copy has succeeded.' : 'OneDrive is not set up in this space yet; files are kept in the encrypted vault and copied once it is.'}</Notice>}
      {err && <Note tone="error">{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note>}
      {!t && !err && <Empty>Loading…</Empty>}
      {t && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 290px) minmax(0, 1fr)', gap: 14, alignItems: 'start' }} className="ln-dm-grid">
          <style>{'@media (max-width: 1000px) { .c2 .ln-dm-grid { grid-template-columns: 1fr !important; } }'}</style>
          <nav aria-label="Loans by company and lender" style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 12, padding: 8, maxHeight: '75vh', overflow: 'auto' }}>
            {tree.length === 0 && <div style={{ fontSize: 12.5, color: C.muted, padding: 8 }}>No company in your scope.</div>}
            {tree.map(c => (
              <div key={c.id}>
                {row(`c${c.id}`, 0, `${open[`c${c.id}`] === false ? '▸' : '▾'} ${c.legal_name}`, `${c.loanCount} loan(s) · ${c.n}`, () => setOpen(o => ({ ...o, [`c${c.id}`]: o[`c${c.id}`] === false })))}
                {open[`c${c.id}`] !== false && (c.lenders.length === 0 ? <div style={{ fontSize: 11.5, color: C.faint, padding: '4px 26px' }}>No loans</div> : c.lenders.map(l => (
                  <div key={l.name}>
                    {row(`l${c.id}${l.name}`, 1, `${open[`l${c.id}${l.name}`] ? '▾' : '▸'} ${l.name}`, l.n, () => flip(`l${c.id}${l.name}`))}
                    {open[`l${c.id}${l.name}`] && l.loans.map(x => (
                      <div key={x.id}>
                        {row(`n${x.id}`, 2, x.loan_no, x.docs.length, () => setLoan(x), loan && loan.id === x.id)}
                        {loan && loan.id === x.id && x.types.map(ty => <div key={ty.id} style={{ fontSize: 11.5, color: C.muted, padding: `3px 10px 3px ${10 + 3 * 16}px` }}>{ty.name} ({ty.n})</div>)}
                      </div>
                    ))}
                  </div>
                )))}
              </div>
            ))}
          </nav>
          <div style={{ minWidth: 0 }}>
            {!loan ? <div style={{ ...card, color: C.muted, fontSize: 13 }}>Choose a Loan ID on the left (Company → Lender → Loan ID) to see, preview and upload its documents.</div> : (
              <>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                  <span style={{ fontSize: 15, fontWeight: 750, color: '#1B2452' }}>{loan.loan_no}</span><span style={{ fontSize: 13, color: C.muted }}>{loan.lender}</span><LoanStatus status={loan.status} />
                </div>
                <LoanDocs key={loan.id} loanId={loan.id} loanNo={loan.loan_no} toast={toast} compact onChanged={() => { load(); onChange && onChange(); }} />
                <div style={{ fontSize: 11.5, color: C.faint }}>To import a schedule from a document, open the loan in Compliance → Loans → Documents.</div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
