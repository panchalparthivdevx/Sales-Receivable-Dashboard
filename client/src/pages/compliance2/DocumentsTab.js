import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errMsg, openFile, openDocument } from './api';
import { S, C, Btn, Note, Empty, dt, dtm } from './ui';
import { Hero, Panel, Notice, Stats, Toolbar, Badge, downloadCsv } from './ui2';

// Documents — the index of every document in the module (server: index.js documentsIndex): task documents (returns, acknowledgements,
// challans, workings … attached to compliance tasks) and evidence files (registration certificates and letters, TDS challans from
// TDS → Returns and Challans, payment / reconciliation / payroll-import / tax-audit evidence). Each with the OneDrive folder it belongs in
// (Document Folders) and whether it is there yet. Opening a document uses a short-lived signed link from the encrypted vault.

const STATUS = {
  in_onedrive: ['In OneDrive', 'green'], waiting: ['Waiting to be copied', 'amber'], not_connected: ['Vault only (OneDrive not set up)', 'grey'],
  unrouted: ['No folder', 'red'], failed: ['Copy failed', 'red'],
};
const PAGE = 200;
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);

export default function DocumentsTab({ meta, stamp }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ company: '', fy: '', category: '', type: '', status: '', q: '' });
  const [page, setPage] = useState(1);
  const load = useCallback(() => api.docIndex().then(setD).catch(e => setErr(errMsg(e))), []);
  useEffect(() => { load(); }, [load, stamp]);
  const set = (k, v) => { setF(x => ({ ...x, [k]: v })); setPage(1); };

  const rows = useMemo(() => {
    if (!d) return [];
    const q = f.q.trim().toLowerCase();
    return d.rows.filter(r => (!f.company || r.company === f.company) && (!f.fy || r.fy === f.fy) && (!f.category || r.category === f.category) && (!f.type || r.type === f.type)
      && (!f.status || r.onedrive.status === f.status) && (!q || `${r.name} ${r.file_name} ${r.folder} ${r.linked} ${r.registration} ${r.period}`.toLowerCase().includes(q)));
  }, [d, f]);
  if (!d) return <div><Hero eyebrow="DOCUMENTS" title="Documents" sub="Every document of every company in one place — with the folder it is filed in." />{err ? <Note tone="error">{err}</Note> : <Empty>Loading…</Empty>}</div>;

  const opts = k => [...new Set(d.rows.map(r => r[k]).filter(Boolean))].sort((a, b) => (k === 'fy' ? b.localeCompare(a) : a.localeCompare(b)));
  const count = s => d.rows.filter(r => r.onedrive.status === s).length;
  const r = meta.actor.rights;
  const canCopy = (r.master || r.admin) && !meta.actor.auditor && d.ready;
  const waiting = d.rows.filter(x => x.status === 'active' && ['waiting', 'failed'].includes(x.onedrive.status)).length;
  const shown = rows.slice((page - 1) * PAGE, page * PAGE);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));

  const open = async x => { setErr(''); try { if (x.open.kind === 'doc') await openDocument(x.open.id, x.open.v); else await openFile(x.open.id); } catch (e) { setErr(errMsg(e)); } };
  const copy = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      let total = 0, failed = 0, res;
      do { res = await api.docIndexCopy(); total += res.copied; failed += res.failed; } while (res.more);
      setMsg(`${total} document(s) copied to OneDrive${failed ? `, ${failed} failed (shown below — try again later)` : ''}.`);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(false); load();
  };
  const csv = () => downloadCsv(`Documents_index_${new Date().toISOString().slice(0, 10)}.csv`, {
    Report: 'Documents — index', 'Top OneDrive folder': d.top, Filters: Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('; ') || 'none', Rows: rows.length,
    Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  }, ['Company', 'Financial year', 'Category', 'Document type', 'Document', 'File name in OneDrive', 'Linked to', 'Period', 'Registration', 'Folder', 'OneDrive', 'OneDrive link', 'Uploaded by', 'Uploaded on', 'Size', 'Version', 'Status'],
  rows.map(x => [x.company, x.fy, x.category, x.type, x.name, x.file_name, x.linked, x.period, x.registration, x.folder, STATUS[x.onedrive.status]?.[0] || x.onedrive.status, x.onedrive.web_url || '', x.uploaded_by, x.at ? x.at.slice(0, 10) : '', x.size || '', x.version, x.status]));

  // group headers: company → financial year → category, so the list reads like an index
  let lastGroup = '';
  return (
    <div>
      <Hero eyebrow="DOCUMENTS" title="Documents" sub="Every document of every company in one place — registration certificates, returns and acknowledgements, challans, workings and other evidence — with the folder each one is filed in." tag={d.simulated ? 'SIMULATED OneDrive (demo)' : d.ready ? `OneDrive · ${d.top}` : 'OneDrive not set up yet'} tagSub={d.ready ? 'Each document is copied into its folder' : 'Documents are kept in the encrypted vault'} />
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      {!d.ready && <Notice>{d.connected ? <>OneDrive is connected, but the folder is not chosen yet. </> : <>OneDrive is not connected yet. </>}Every document is safe in the module's encrypted vault and can be opened here; the <b>Folder</b> column already shows where each one will be filed. Set up OneDrive in <b>Document Folders</b> (an administrator connects it once and pastes the folder link), then copy the waiting documents from here.</Notice>}
      {d.ready && !d.copy_documents && <Notice>Automatic copying to OneDrive is switched off (Document Folders → Settings) — use <b>Copy waiting documents</b> below.</Notice>}
      <Stats items={[
        { label: 'Documents', value: d.rows.length, sub: `${opts('company').length} compan${opts('company').length === 1 ? 'y' : 'ies'}` },
        { label: 'In OneDrive', value: count('in_onedrive'), sub: d.ready ? d.top : 'After OneDrive is set up', color: '#249D98' },
        { label: 'Waiting to be copied', value: count('waiting') + count('failed'), sub: count('failed') ? `${count('failed')} failed — try again` : count('not_connected') ? `${count('not_connected')} in the vault only` : 'Nothing waiting', color: '#C58C2B' },
        { label: 'No folder', value: count('unrouted'), sub: 'Not attached to a record, or no folder for it', color: '#D85D70' },
      ]} />
      <Panel title="Filters">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
          {[['company', 'Company'], ['fy', 'Financial year'], ['category', 'Category'], ['type', 'Document type']].map(([k, l]) => (
            <label key={k}><span style={S.label}>{l}</span><select aria-label={l} value={f[k]} onChange={e => set(k, e.target.value)} style={S.input}><option value="">All</option>{opts(k).map(o => <option key={o} value={o}>{o}</option>)}</select></label>
          ))}
          <label><span style={S.label}>OneDrive</span><select aria-label="OneDrive status" value={f.status} onChange={e => set('status', e.target.value)} style={S.input}><option value="">All</option>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label style={{ gridColumn: 'span 2' }}><span style={S.label}>Search</span><input aria-label="Search documents" value={f.q} onChange={e => set('q', e.target.value)} placeholder="Document, folder, challan, GSTIN, period…" style={S.input} /></label>
        </div>
      </Panel>
      <Toolbar>
        <Btn kind="ghost" disabled={!rows.length} onClick={csv}>Export index · CSV</Btn>
        {canCopy && <Btn kind="primary" disabled={busy || !waiting} onClick={copy}>{busy ? 'Copying…' : `Copy waiting documents to OneDrive${waiting ? ` (${waiting})` : ''}`}</Btn>}
        {Object.values(f).some(Boolean) && <Btn kind="ghost" onClick={() => { setF({ company: '', fy: '', category: '', type: '', status: '', q: '' }); setPage(1); }}>Clear filters</Btn>}
      </Toolbar>
      <Panel title={`Index (${rows.length} document${rows.length === 1 ? '' : 's'})`} right={rows.length > PAGE ? <span style={S.muted}>Rows {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, rows.length)} of {rows.length} <Btn small kind="ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>‹ Previous</Btn><Btn small kind="ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next ›</Btn></span> : null}>
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: '#485570' }}>
            <thead><tr>{['Document', 'Linked to', 'Folder', 'Uploaded', 'OneDrive', ''].map(h => <th key={h} scope="col" style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {!rows.length && <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: C.muted, padding: '1.4rem' }}>{d.rows.length ? 'No document matches these filters.' : 'No document has been uploaded yet. Documents appear here as soon as they are uploaded anywhere in the module.'}</td></tr>}
              {shown.map(x => {
                const g = x.category === 'Company documents' ? `${x.company} · Company documents` : x.fy ? `${x.company} · FY ${x.fy} · ${x.category || 'Other'}` : `${x.company} · Not attached to a record`;
                const head = g !== lastGroup;
                lastGroup = g;
                const [label, tone] = STATUS[x.onedrive.status] || [x.onedrive.status, 'grey'];
                return (
                  <React.Fragment key={`${x.source}:${x.id}`}>
                    {head && <tr><td colSpan={6} style={{ ...td, background: '#F3F1FC', color: '#4B3FA0', fontWeight: 700, fontSize: 12 }}>{g}</td></tr>}
                    <tr style={{ opacity: x.status === 'withdrawn' ? 0.6 : 1 }}>
                      <td style={{ ...td, minWidth: 220 }}><b>{x.name}</b>{x.status === 'withdrawn' && <Badge tone="grey">withdrawn</Badge>}<small style={{ display: 'block', color: C.muted }}>{x.type}{x.version > 1 ? ` · version ${x.version}` : ''}{x.size ? ` · ${kb(x.size)}` : ''}</small></td>
                      <td style={{ ...td, minWidth: 180 }}>{x.linked || <span style={{ color: C.muted }}>—</span>}{x.period && <small style={{ display: 'block', color: C.muted }}>{x.period}</small>}</td>
                      <td style={{ ...td, minWidth: 260, fontSize: 12 }}>{x.folder ? <span title={x.file_name ? `${x.folder} / ${x.file_name}` : x.folder}>{x.folder.split(' / ').slice(2).join(' / ') || x.folder}{x.file_name && <small style={{ display: 'block', color: C.muted }}>{x.file_name}</small>}</span> : <span style={{ color: C.red }}>{x.onedrive.reason || 'No folder'}</span>}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>{x.uploaded_by || '—'}<small style={{ display: 'block', color: C.muted }}>{x.at ? dt(x.at) : ''}</small></td>
                      <td style={td}><Badge tone={tone} title={x.onedrive.reason || ''}>{label}</Badge>{x.onedrive.web_url && <a href={x.onedrive.web_url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 12, marginTop: 3 }}>Open in OneDrive ↗</a>}{x.onedrive.status === 'failed' && <small style={{ display: 'block', color: C.red }}>{String(x.onedrive.reason).slice(0, 90)}</small>}</td>
                      <td style={td}><Btn small kind="ghost" onClick={() => open(x)}>Open</Btn></td>
                    </tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <p style={S.small}>Read from the module's records at {dtm(new Date().toISOString())}. Documents are never deleted here; a replaced document keeps its earlier versions in the task.</p>
    </div>
  );
}

const th = { ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '10px', whiteSpace: 'nowrap' };
const td = { ...S.td, padding: '8px 10px', borderColor: '#EDF0F6', verticalAlign: 'top' };
