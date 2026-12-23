import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { nm, errMsg } from './api';
import { C, Btn, Modal } from './ui';
import { useNm, TextF, Empty } from './nmUi';

// Notice Management → bulk import from Excel: download the template (its Lists sheet carries this company's own masters),
// fill one notice per row, check it (nothing is saved), then import. Every row is checked exactly like the Add Notice form:
// masters, dates, duplicates. Rows with errors are left out and listed; the rest get their Notice IDs.

const DATE_KEYS = ['issue_date', 'received_date', 'reply_due', 'internal_target'];
const pad = n => String(n).padStart(2, '0');
function excelDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const t = new Date(Math.round((v - 25569) * 86400000)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; }
  return v === null || v === undefined ? '' : String(v).trim();
}
function excelPeriod(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${pad(v.getMonth() + 1)}/${v.getFullYear()}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const t = new Date(Math.round((v - 25569) * 86400000)); return `${pad(t.getUTCMonth() + 1)}/${t.getUTCFullYear()}`; }
  return v === null || v === undefined ? '' : String(v).trim();
}

export function downloadTemplate(meta) {
  const cols = meta.constants.import_columns;
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([cols.map(([, l, req]) => (req ? `${l} *` : l))]);
  ws['!cols'] = cols.map(([, l]) => ({ wch: Math.min(34, Math.max(14, l.length + 2)) }));
  XLSX.utils.book_append_sheet(wb, ws, 'Notices');
  const ins = [
    ['Notice Management — bulk import template'], [],
    ['1. One notice per row on the "Notices" sheet, starting on row 2. Do not rename or move the headings. Columns marked * are required.'],
    ['2. Company: its short code (see Lists). Department, Notice Type, Priority, Risk, Mode of Receipt: exactly as in Lists.'],
    ['3. Dates as DD/MM/YYYY (or Excel dates). Tax periods as MM/YYYY. Several financial years: separate with commas (2024-25, 2025-26).'],
    ['4. Assigned To / Reviewer / Final Approver: the user\'s name as in Lists.'],
    ['5. Demand amounts in rupees. For GST notices, say IGST or CGST+SGST in "GST Tax Head"; CGST+SGST amounts are split half and half.'],
    ['6. The Notice ID is given by the system on import. Registration Number: the GSTIN / PAN / TAN / code; it is matched to the company\'s registrations.'],
    ['7. Click "Check file" first: nothing is saved until you click "Import".'],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ins), 'Instructions');
  const M = meta.settings.masters;
  const lists = [
    ['Companies (short code)', meta.entities.filter(e => !e.inactive).map(e => `${e.short_code || ''}${e.short_code ? ' — ' : ''}${e.legal_name}`)],
    ['Departments', M.departments.filter(d => d.active !== false).map(d => d.name)],
    ['Notice Types (Department: Type)', M.notice_types.filter(t => t.active !== false).map(t => `${(M.departments.find(d => d.id === t.dept) || {}).name}: ${t.name}`)],
    ['Sub-Departments (Other)', M.subdepts.filter(s => s.active !== false).map(s => s.name)],
    ['Priorities', M.priorities.filter(x => x.active !== false).map(x => x.name)], ['Risk Classifications', M.risks.filter(x => x.active !== false).map(x => x.name)],
    ['Modes of Receipt', meta.constants.modes], ['Financial Demand', ['Yes', 'No', 'Not Yet Quantified']], ['Acts', M.acts.filter(x => x.active !== false).map(x => x.name)],
    ['Users', meta.users.map(u => u.name)],
  ];
  const max = Math.max(...lists.map(l => l[1].length));
  const aoa = [lists.map(l => l[0]), ...Array.from({ length: max }, (_, i) => lists.map(l => l[1][i] || ''))];
  const ls = XLSX.utils.aoa_to_sheet(aoa);
  ls['!cols'] = lists.map(() => ({ wch: 34 }));
  XLSX.utils.book_append_sheet(wb, ls, 'Lists');
  XLSX.writeFile(wb, 'Notice import template.xlsx');
}

export default function NoticeImport({ onClose, onDone }) {
  const { meta, toast } = useNm();
  const [rows, setRows] = useState(null);
  const [fileName, setFileName] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dups, setDups] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const input = useRef(null);
  const cols = meta.constants.import_columns;
  async function read(file) {
    setErr(''); setRes(null); setRows(null); setFileName(file.name);
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const ws = wb.Sheets.Notices || wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
      if (!aoa.length) { setErr('The sheet is empty'); return; }
      const norm = s => String(s || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
      const idx = aoa[0].map(h => { const n = norm(h); const c = cols.find(([k, l]) => norm(l) === n || k === n); return c ? c[0] : null; });
      const missing = cols.filter(([k, , req]) => req && !idx.includes(k)).map(([, l]) => l);
      if (missing.length) { setErr(`These headings are missing: ${missing.join(', ')}. Use the template.`); return; }
      const out = [];
      for (const r of aoa.slice(1)) {
        if (!r.some(v => String(v === null || v === undefined ? '' : v).trim() !== '')) continue;
        const o = {};
        idx.forEach((k, i) => { if (!k) return; const v = r[i]; o[k] = DATE_KEYS.includes(k) ? excelDate(v) : k === 'period_from' || k === 'period_to' ? excelPeriod(v) : v instanceof Date ? excelDate(v) : v === null || v === undefined ? '' : String(v).trim(); });
        out.push(o);
      }
      if (!out.length) { setErr('No notice rows found under the headings'); return; }
      if (out.length > 1000) { setErr(`${out.length} rows — import at most 1,000 at a time`); return; }
      setRows(out);
    } catch (e) { setErr(`The file could not be read: ${e.message}`); }
  }
  async function go(commit) {
    if (dups && reason.trim().length < 5) { toast.error('Give the reason for importing possible duplicates (at least 5 characters)'); return; }
    setBusy(true);
    try {
      const r = await nm.importRows({ rows, commit, import_duplicates: dups, duplicate_reason: reason });
      setRes(r);
      if (commit) { toast.ok(`${r.ok} notice${r.ok === 1 ? '' : 's'} imported${r.failed ? `; ${r.failed} row${r.failed === 1 ? '' : 's'} left out` : ''}`); if (r.ok) onDone(); }
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  }
  const canImport = res && !res.committed && res.ok > 0;
  return (
    <Modal title="Import notices from Excel" onClose={() => { if (!busy) onClose(); }} width={1120}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <Btn kind="soft" onClick={() => downloadTemplate(meta)}>Download template</Btn>
        <Btn kind="ghost" onClick={() => input.current && input.current.click()} disabled={busy}>{fileName ? 'Choose another file' : 'Choose the filled file'}</Btn>
        <input ref={input} type="file" hidden accept=".xlsx,.xls" onChange={e => { if (e.target.files[0]) read(e.target.files[0]); e.target.value = ''; }} />
        {fileName && <span style={{ fontSize: 12.5, color: C.muted }}>{fileName}{rows ? ` — ${rows.length} row${rows.length === 1 ? '' : 's'}` : ''}</span>}
      </div>
      {err && <div className="ln-err" role="alert" style={{ marginBottom: 10 }}>{err}</div>}
      {rows && (
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={dups} onChange={e => { setDups(e.target.checked); setRes(null); }} /> Import rows that look like duplicates of existing notices</label>
          {dups && <TextF label="Why (kept on each notice)" required value={reason} onChange={setReason} style={{ flex: '1 1 300px' }} />}
          <span style={{ flex: 1 }} />
          <Btn kind="ghost" onClick={() => go(false)} disabled={busy}>{busy && !canImport ? 'Checking…' : 'Check file'}</Btn>
          <Btn kind="primary" onClick={() => go(true)} disabled={busy || !canImport}>{busy && canImport ? 'Importing…' : res && res.committed ? 'Imported' : `Import ${res && !res.committed ? res.ok : ''} notice${res && res.ok === 1 ? '' : 's'}`}</Btn>
        </div>
      )}
      {!rows && !err && <Empty>Download the template, fill one notice per row, then choose the file. You can check it before anything is saved.</Empty>}
      {res && (
        <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, fontSize: 13 }}>
            <span style={{ color: C.green, fontWeight: 700 }}>{res.ok} {res.committed ? 'imported' : 'ready to import'}</span>·<span style={{ color: res.failed ? C.red : C.muted, fontWeight: 700 }}>{res.failed} with errors{res.committed ? ' (not imported)' : ''}</span>
          </div>
          <div className="c2-scroll" style={{ maxHeight: '52vh', overflow: 'auto', border: `1px solid ${C.border}`, borderRadius: 10 }}>
            <table className="nm-table">
              <thead><tr><th>Excel row</th><th>Company</th><th>Notice Ref. No.</th><th>Result</th><th>Details</th></tr></thead>
              <tbody>{res.results.map(r => (
                <tr key={r.row}>
                  <td>{r.row}</td><td>{r.company}</td><td>{r.ref_no}</td>
                  <td style={{ color: r.ok ? C.green : C.red, fontWeight: 700, whiteSpace: 'nowrap' }}>{r.ok ? (res.committed ? r.notice_no : 'OK') : 'Not imported'}</td>
                  <td style={{ fontSize: 12 }}>{[...r.errors, ...r.warnings.map(w => `Note: ${w}`), ...(r.duplicates || []).map(d => `Possible duplicate of ${d.notice_no}${d.why ? ` (${d.why})` : ''}`)].join(' · ') || '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}><Btn kind="ghost" onClick={onClose} disabled={busy}>Close</Btn></div>
    </Modal>
  );
}
