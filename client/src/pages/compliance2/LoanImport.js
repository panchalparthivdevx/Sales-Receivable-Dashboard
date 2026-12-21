import React, { useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Modal, Note } from './ui';
import { Fld, Confirm, dmy, isIso, dtmText } from './loanUi';
import { P2, toPaise } from './loanSched';
import { ScheduleEditor } from './ScheduleEditor';

// Loans → a loan → Repayment Schedule → Enter Data Manually → Import (21 Dec 2026). The lender's Excel / CSV / Word / PDF (scans by OCR)
// is read on the server (lib/loanImport.js); the columns are found from their headings and can be mapped by hand; the rows come into the
// grid AS READ — the server only adds what the other figures give exactly (marked "calculated") and flags what does not agree. The user
// corrects, sees the reconciliation with the Loan Master and confirms. The original file is kept once, under Documents → Repayment Schedule.

const ACCEPT = '.xlsx,.xls,.csv,.docx,.doc,.pdf';
const OK_EXT = ['xlsx', 'xls', 'csv', 'docx', 'doc', 'pdf'];
const METHOD = { excel: 'Excel workbook', csv: 'CSV file', docx: 'Word document (.docx)', doc: 'Word 97–2003 document (.doc)', pdf_text: 'PDF (text)', ocr: 'Scanned PDF — read by OCR', pdf_scan: 'Scanned PDF' };
const FIELDS = [['no', 'Sr. No.'], ['date', 'Date of EMI'], ['principal', 'Principal Amount'], ['interest', 'Interest Amount'], ['emi', 'EMI Amount'], ['closing', 'Closing Balance']];
const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const sizeText = b => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const STATUS = { read: ['Read — not saved', C.amber], no_table: ['No table found', C.amber], confirmed: ['Saved in the schedule', C.green], discarded: ['Discarded', C.muted], failed: ['Could not be read', C.red] };

/** The rows as read from the file → the grid's text (amounts shown with Indian grouping; dates as read when not a plain date) */
const gridRows = ext => (ext && ext.rows ? ext.rows : []).map(r => [
  r.no === null || r.no === undefined ? '' : String(r.no),
  isIso(r.date) ? dmy(r.date) : String(r.date ?? ''),
  ...['principal', 'interest', 'emi', 'closing'].map(k => { const v = r[k]; if (v === null || v === undefined || v === '') return ''; const p = toPaise(v); return p === null || Number.isNaN(p) ? String(v) : P2(p); }),
]);

function PreviewModal({ loanId, importId, detected, onClose }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  const [i, setI] = useState(0);
  useEffect(() => { api.loanImportPreview(loanId, importId).then(setP).catch(e => setErr(errMsg(e))); }, [loanId, importId]);
  const sh = p && p.sheets[i];
  const header = new Set((detected && detected.header) || []);
  return (
    <Modal title="The file as read" onClose={onClose} width={1040}>
      {err && <Note tone="error">{err}</Note>}
      {!p && !err && <div style={{ color: C.muted, fontSize: 13 }}>Loading…</div>}
      {p && (
        <>
          <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 8 }}>{METHOD[p.method] || p.method}{p.notes.length ? ` · ${p.notes.join(' · ')}` : ''}. Row numbers help with "Data starts at row".</div>
          {p.sheets.length > 1 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>{p.sheets.map((s, k) => <Btn key={k} small kind={k === i ? 'primary' : 'ghost'} onClick={() => setI(k)}>{s.name}</Btn>)}</div>}
          {sh && (
            <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: 520, border: `1px solid ${C.border}`, borderRadius: 10 }}>
              <table className="ln-table">
                <tbody>
                  {sh.rows.map((r, k) => (
                    <tr key={k} style={{ background: header.has(k) ? '#EEEBFC' : detected && k === detected.data_start ? '#ECFDF3' : undefined }}>
                      <td style={{ color: C.faint, fontSize: 11, width: 40, textAlign: 'right' }}>{k + 1}</td>
                      {r.map((c, j) => <td key={j} style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{c}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              {sh.more > 0 && <div style={{ fontSize: 11.5, color: C.faint, padding: 8 }}>… {sh.more} more row(s) not shown</div>}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 6 }}>Purple: the heading row(s) found · green: where the instalments start.</div>
        </>
      )}
    </Modal>
  );
}

/** The sheet / table, the column mapping and the start row — read again on the server */
function MappingPanel({ out, busy, onRead, onPreview }) {
  const [map, setMap] = useState(() => Object.fromEntries(FIELDS.map(([f]) => [f, out.detected.mapping[f] ?? ''])));
  const [start, setStart] = useState(String((out.detected.data_start ?? 0) + 1));
  const [open, setOpen] = useState(!out.rows.length);
  useEffect(() => { setMap(Object.fromEntries(FIELDS.map(([f]) => [f, out.detected.mapping[f] ?? '']))); setStart(String((out.detected.data_start ?? 0) + 1)); }, [out]);
  const used = Object.values(map).filter(v => v !== '');
  const dup = used.length !== new Set(used.map(String)).size;
  const sk = out.skipped || {};
  const skipText = [sk.headers && `${sk.headers} repeated heading row(s)`, sk.totals && `${sk.totals} total row(s)`, sk.text && `${sk.text} text line(s)`, sk.empty && `${sk.empty} empty row(s)`].filter(Boolean).join(', ');
  return (
    <div style={{ background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: 12.5, color: C.text }}><b>{out.import.original_name}</b> · {METHOD[out.import.method] || out.import.method} · {out.rows.length} instalment row(s) read{skipText ? ` · skipped ${skipText}` : ''}</span>
        <span style={{ flex: 1 }} />
        <Btn kind="ghost" small onClick={onPreview}>Preview file</Btn>
        <Btn kind="ghost" small onClick={() => setOpen(o => !o)} aria-expanded={open}>{open ? 'Hide column mapping' : 'Map columns'}</Btn>
      </div>
      {out.notes.map((n, i) => <div key={i} style={{ fontSize: 12, color: '#B54708', marginTop: 6 }}>⚠ {n}</div>)}
      {out.detected.inferred && out.detected.inferred.length > 0 && <div style={{ fontSize: 12, color: '#1D3A8A', marginTop: 6 }}>ℹ Column(s) recognised from their figures (the heading said nothing known): {out.detected.inferred.map(f => FIELDS.find(x => x[0] === f)?.[1] || f).join(', ')} — check the mapping.</div>}
      {!out.opening_from_file && <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>No disbursement line in the file: row 1's Closing Balance is checked against the Disbursed Amount in the Loan Master.</div>}
      {open && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
            {out.sheets.length > 1 && (
              <Fld id="ln-im-sheet" label="Worksheet / table">
                <select id="ln-im-sheet" className="ln-input" value={out.sheet} disabled={busy} onChange={e => onRead({ sheet: Number(e.target.value) })}>
                  {out.sheets.map(s => <option key={s.index} value={s.index}>{s.name} — {s.instalments ? `${s.instalments} instalment(s)` : 'no table found'}</option>)}
                </select>
              </Fld>
            )}
            {FIELDS.map(([f, l]) => (
              <Fld key={f} id={`ln-im-map-${f}`} label={l}>
                <select id={`ln-im-map-${f}`} className="ln-input" value={map[f]} onChange={e => setMap(m => ({ ...m, [f]: e.target.value === '' ? '' : Number(e.target.value) }))}>
                  <option value="">— not in the file —</option>
                  {out.columns.map(c => <option key={c.index} value={c.index}>{c.label}{c.sample.length ? ` (e.g. ${c.sample.slice(0, 2).join(', ')})` : ''}</option>)}
                </select>
              </Fld>
            ))}
            <Fld id="ln-im-start" label="Data starts at row" hint="Row number as in Preview file">
              <input id="ln-im-start" className="ln-input" inputMode="numeric" value={start} onChange={e => /^\d{0,5}$/.test(e.target.value) && setStart(e.target.value)} />
            </Fld>
          </div>
          {dup && <div className="ln-err" role="alert">One column is chosen for two fields — each column can be used once.</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Btn kind="soft" small disabled={busy || dup || !used.length} onClick={() => onRead({ sheet: out.sheet, mapping: Object.fromEntries(Object.entries(map).filter(([, v]) => v !== '')), data_start: Math.max(0, (Number(start) || 1) - 1) })}>{busy ? 'Reading…' : 'Read again with this mapping'}</Btn>
            <span style={{ fontSize: 11.5, color: C.faint }}>Reading again replaces the rows below with the file's figures (your corrections are not kept).</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default function LoanImport({ loanId, s, toast, onDirty, onSaved, onCancel, fromDoc }) {
  const [file, setFile] = useState(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState('');                 // '' | 'upload' | 'read' | 'extract'
  const [pct, setPct] = useState(0);
  const [out, setOut] = useState(null);
  const [seq, setSeq] = useState(0);
  const [err, setErr] = useState('');
  const [preview, setPreview] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [history, setHistory] = useState(null);
  const input = useRef(null);
  const started = useRef(false);
  const got = r => { setOut(r); setSeq(x => x + 1); setErr(''); if (r.message) toast.warn(r.message); };
  useEffect(() => {
    if (!fromDoc || started.current) return;
    started.current = true;
    setBusy('read');
    api.loanImportDoc(loanId, fromDoc.docId, fromDoc.v).then(got).catch(e => setErr(errMsg(e))).finally(() => setBusy(''));
  }, [fromDoc, loanId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.loanImports(loanId).then(r => setHistory(r.imports)).catch(() => setHistory([])); }, [loanId, out]);
  const pick = f => {
    if (!f) return;
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (!OK_EXT.includes(ext)) { setErr(`"${f.name}" is not an Excel, CSV, Word or PDF file`); return; }
    setErr(''); setFile(f);
  };
  async function upload() {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    setBusy('upload'); setPct(0); setErr('');
    try {
      const r = await api.loanImport(loanId, fd, e => { if (e.total) { const p = Math.round((e.loaded / e.total) * 100); setPct(p); if (p >= 100) setBusy('read'); } });
      got(r);
    } catch (e) { setErr(errMsg(e)); }
    finally { setBusy(''); }
  }
  async function readAgain(body) {
    setBusy('extract');
    try { got(await api.loanImportExtract(loanId, out.import.id, body)); }
    catch (e) { toast.error(errMsg(e)); }
    finally { setBusy(''); }
  }
  async function doDiscard() {
    try { await api.loanImportDiscard(loanId, out.import.id); toast.ok('Import discarded — nothing was saved in the schedule'); onDirty && onDirty(false); onCancel(); }
    catch (e) { toast.error(errMsg(e)); }
  }

  if (out) {
    const extra = (
      <>
        <MappingPanel out={out} busy={busy === 'extract'} onRead={readAgain} onPreview={() => setPreview(true)} />
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <Btn kind="ghost" small onClick={() => setDiscard(true)}>Discard this import</Btn>
          {!fromDoc && <Btn kind="ghost" small onClick={() => { onDirty && onDirty(false); setOut(null); setFile(null); }}>Use another file</Btn>}
        </div>
        {preview && <PreviewModal loanId={loanId} importId={out.import.id} detected={out.detected} onClose={() => setPreview(false)} />}
        {discard && <Confirm title="Discard this import?" yes="Discard" onNo={() => setDiscard(false)} onYes={doDiscard}>Nothing from "{out.import.original_name}" is saved in the schedule. The upload stays in the import history.</Confirm>}
      </>
    );
    return (
      <ScheduleEditor key={seq} loanId={loanId} s={s} source="import" importId={out.import.id} initialRows={gridRows(out.ext)} toast={toast} onDirty={onDirty} onSaved={onSaved} onCancel={onCancel} extraTop={extra}
        title={s.active ? 'Import Revised Schedule — check and confirm' : 'Imported schedule — check and confirm'}
        intro="The lender's figures are shown as read. Empty cells show (in grey) what the other figures give — saved marked calculated. Values that do not agree are marked, never changed: correct them here if the file was read wrongly (your change is recorded as edited), then Confirm and Save." />
    );
  }

  const reading = busy === 'read' || (busy === 'upload' && pct >= 100);
  return (
    <section style={card} aria-labelledby="ln-im-h">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <h3 id="ln-im-h" style={{ margin: 0, fontSize: 15, color: '#1B2452' }}>{s.active ? 'Import Revised Repayment Schedule' : 'Import the Lender\'s Repayment Schedule'}</h3>
        <Btn kind="ghost" small onClick={onCancel} disabled={!!busy}>← Back</Btn>
      </div>
      {fromDoc ? (
        <div style={{ fontSize: 13, color: C.text, padding: '8px 0' }}>{busy ? `Reading "${fromDoc.name}" from Documents…` : ''}</div>
      ) : (
        <>
          <div role="button" tabIndex={0} aria-label="Choose the lender's schedule file, or drop it here"
            onClick={() => !busy && input.current && input.current.click()} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); input.current && input.current.click(); } }}
            onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); if (!busy) pick(e.dataTransfer.files && e.dataTransfer.files[0]); }}
            style={{ border: `2px dashed ${drag ? '#6656D6' : '#CFC8F7'}`, background: drag ? '#F4F1FF' : '#FBFAFF', borderRadius: 14, padding: '30px 20px', textAlign: 'center', cursor: busy ? 'default' : 'pointer' }}>
            <div style={{ fontSize: 30, color: '#6656D6', lineHeight: 1 }} aria-hidden="true">⇪</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#1B2452', marginTop: 8 }}>Drag and drop the file here, or click to browse</div>
            <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>Excel (.xlsx, .xls), CSV, Word (.docx, .doc) or PDF — digital or scanned (scans are read by OCR and every unsure figure is marked for checking)</div>
            <input ref={input} type="file" accept={ACCEPT} style={{ display: 'none' }} onChange={e => { pick(e.target.files && e.target.files[0]); e.target.value = ''; }} />
          </div>
          {file && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, padding: '10px 12px', border: `1px solid ${C.border}`, borderRadius: 10, background: '#fff', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 650, color: C.text, fontSize: 13, overflowWrap: 'anywhere' }}>{file.name}</span>
              <span style={{ fontSize: 12, color: C.muted }}>{sizeText(file.size)}</span>
              <span style={{ flex: 1 }} />
              {!busy && <Btn kind="ghost" small onClick={() => setFile(null)}>Remove</Btn>}
              <Btn kind="primary" small disabled={!!busy} onClick={upload}>{busy === 'upload' && pct < 100 ? `Uploading ${pct}%…` : reading ? 'Reading…' : 'Upload and read'}</Btn>
            </div>
          )}
        </>
      )}
      {reading && <Note tone="info" style={{ marginTop: 12 }}>Reading the file{file && /\.pdf$/i.test(file.name) ? ' — a scanned PDF is read page by page by OCR and can take a minute or two' : ''}…</Note>}
      {err && <Note tone="error" style={{ marginTop: 12 }}>{err}{fromDoc && <> <button type="button" className="ln-link" onClick={onCancel}>Back</button></>}</Note>}
      <div style={{ fontSize: 11.5, color: C.faint, marginTop: 12, lineHeight: 1.5 }}>Nothing is saved until you confirm. When you do, the original file is kept once under Documents → Repayment Schedule (a file already imported into this loan is not imported twice).</div>
      {history && history.length > 0 && (
        <details style={{ marginTop: 14 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 650, color: C.text }}>Earlier imports for this loan ({history.length})</summary>
          <table className="ln-table" style={{ marginTop: 8 }}>
            <thead><tr><th>File</th><th>Read as</th><th>Status</th><th>By</th><th>On</th></tr></thead>
            <tbody>{history.map(h => (
              <tr key={h.id}><td style={{ overflowWrap: 'anywhere' }}>{h.original_name}</td><td>{METHOD[h.method] || h.method || h.type}</td>
                <td style={{ color: (STATUS[h.status] || [])[1] }}>{(STATUS[h.status] || [h.status])[0]}{h.version ? ` (Version ${h.version})` : ''}{h.error ? ` — ${h.error}` : ''}</td><td>{h.by}</td><td style={{ whiteSpace: 'nowrap' }}>{dtmText(h.at)}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}
    </section>
  );
}
