import React, { useEffect, useMemo, useRef, useState } from 'react';
import { nm, errMsg, nmDocBlobUrl, nmOpenDoc, nmZip } from './api';
import { C, Btn, Modal } from './ui';
import { useNm, d8, ist, FormModal, TextF, SelF, DateF, MultiF, Grid, Empty, Loading } from './nmUi';

// Notice Management → documents: the notice's Documents tab (14 folders, versions, preview, ZIP, link an existing file instead of
// uploading it twice, share with the consultant), the small "attach" strip under each reply / extension / hearing / order / appeal /
// payment, and the Document Repository across notices. Files go to the module's encrypted vault and, when OneDrive is connected,
// are copied to Company / Notice_Management / Department / FY / Notice ID / <folder>.

const LINK_TEXT = { reply: 'Reply', extension: 'Extension', hearing: 'Hearing', order: 'Order', appeal: 'Appeal', payment: 'Payment', comment: 'Comment', task: 'Task', closure: 'Closure' };
const size = b => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
export function linkText(n, link) {
  if (!link) return '';
  const k = link.kind;
  const list = { reply: n.replies, extension: n.extensions, hearing: n.hearings, order: n.orders, appeal: n.appeals, payment: n.payments }[k] || [];
  const x = list.find(y => y.id === link.id);
  if (!x) return LINK_TEXT[k] || k;
  return k === 'order' ? `Order ${x.order_no}` : `${LINK_TEXT[k]} #${x.no}`;
}
export function OneDriveChip({ od }) {
  if (!od) return null;
  const T = { in_onedrive: ['In OneDrive', '#067647', '#ECFDF3'], simulated: ['Demo — not uploaded', '#6656D6', '#EEEBFD'], not_connected: ['Vault only', '#475467', '#F2F4F7'], waiting: ['Copy waiting', '#B54708', '#FFFAEB'], failed: ['Copy failed', '#B42318', '#FEF3F2'], unrouted: ['No folder', '#B54708', '#FFFAEB'] }[od.status] || ['—', '#475467', '#F2F4F7'];
  const chip = <span title={od.reason || od.path || ''} style={{ display: 'inline-block', padding: '1px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, color: T[1], background: T[2], whiteSpace: 'nowrap' }}>{T[0]}</span>;
  return od.web_url ? <a href={od.web_url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>{chip}</a> : chip;
}

/** Preview of a PDF / picture in a pop-up (the login token travels in the header; the blob URL is freed on close) */
export function Preview({ noticeId, doc, v, onClose }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const ver = v || doc.current;
  useEffect(() => {
    let u = '';
    nmDocBlobUrl(noticeId, doc.id, ver.v).then(x => { u = x; setUrl(x); }).catch(e => setErr(errMsg(e)));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [noticeId, doc.id, ver.v]);
  return (
    <Modal title={`${doc.name} · ${ver.label}`} onClose={onClose} width={1000}>
      {err ? <div className="ln-err">{err}</div> : !url ? <Loading>Opening…</Loading> : ver.type === 'pdf' || /\.pdf$/i.test(ver.original_name || '')
        ? <iframe title={doc.name} src={url} style={{ width: '100%', height: '72vh', border: `1px solid ${C.border}`, borderRadius: 8 }} />
        : <img src={url} alt={doc.name} style={{ maxWidth: '100%', maxHeight: '72vh', display: 'block', margin: '0 auto' }} />}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, fontSize: 12, color: C.muted }}>
        <span>{ver.original_name} · {size(ver.size)} · {ver.by} · {ist(ver.at)}</span>
        <Btn kind="ghost" small onClick={() => nmOpenDoc(noticeId, doc.id, ver.v).catch(e => setErr(errMsg(e)))}>Download original</Btn>
      </div>
    </Modal>
  );
}

/** Upload one or several files (drag-and-drop or choose); preset = { category, link, choices } */
export function UploadModal({ d, preset = {}, docsInfo, onClose, onDone, initialFiles }) {
  const { meta, toast } = useNm();
  const cats = (docsInfo && docsInfo.categories) || meta.settings.masters.doc_categories.filter(c => c.active !== false).map(c => ({ id: c.id, name: c.name }));
  const [files, setFiles] = useState(() => (initialFiles ? [...initialFiles] : []));
  const [v, setV] = useState({ category: preset.category || 'd01', name: '', date: '', remarks: '', share_consultant: false });
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState([]);
  const input = useRef(null);
  const maxMb = (docsInfo && docsInfo.max_upload_mb) || meta.constants.max_upload_mb || 25;
  const allowed = meta.constants.allowed;
  const add = list => setFiles(f => [...f, ...[...list].filter(x => !f.some(y => y.name === x.name && y.size === x.size))]);
  const choices = preset.choices ? preset.choices.map(([id, l]) => [id, `${l} — ${(cats.find(c => c.id === id) || {}).name || id}`]) : cats.map(c => [c.id, c.name]);
  async function go() {
    if (!files.length) { toast.error('Choose the file(s) first'); return; }
    setBusy(true);
    const out = [];
    for (const f of files) {
      const form = new FormData();
      form.append('file', f); form.append('category', v.category); form.append('name', files.length === 1 && v.name ? v.name : f.name.replace(/\.[^.]+$/, ''));
      if (v.date) form.append('date', v.date); if (v.remarks) form.append('remarks', v.remarks); if (v.share_consultant) form.append('share_consultant', 'true');
      if (preset.link) { form.append('link_kind', preset.link.kind); form.append('link_id', preset.link.id); }
      try { const r = await nm.upload(d.notice.id, form); out.push({ name: f.name, ok: true, text: r.message }); } catch (e) { out.push({ name: f.name, ok: false, text: errMsg(e) }); }
      setDone([...out]);
    }
    setBusy(false);
    const ok = out.filter(x => x.ok).length;
    if (ok) { toast.ok(`${ok} file${ok === 1 ? '' : 's'} uploaded`); onDone(); }
    if (ok === out.length) onClose();
  }
  return (
    <FormModal title={`Upload documents — ${d.notice.notice_no}${preset.link ? ` · ${linkText(d.notice, preset.link)}` : ''}`} onClose={onClose} saving={busy} saveText={`Upload ${files.length || ''} file${files.length === 1 ? '' : 's'}`} onSave={go} width={760}
      note={`PDF, Excel, Word, pictures, CSV, ZIP or text, up to ${maxMb} MB each. Files are kept once, encrypted; the same file is never stored twice on a notice.`}>
      <div className={`nm-drop${on ? ' on' : ''}`} onDragOver={e => { e.preventDefault(); setOn(true); }} onDragLeave={() => setOn(false)} onDrop={e => { e.preventDefault(); setOn(false); add(e.dataTransfer.files); }}>
        Drag files here, or <button type="button" className="ln-link" onClick={() => input.current && input.current.click()}>choose files</button>
        <input ref={input} type="file" multiple hidden accept={allowed.map(x => `.${x === 'jpeg' ? 'jpg,.jpeg' : x}`).join(',')} onChange={e => { add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && <ul style={{ listStyle: 'none', padding: 0, margin: '10px 0', fontSize: 12.5 }}>{files.map(f => { const r = done.find(x => x.name === f.name); return (
        <li key={`${f.name}-${f.size}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: `1px solid ${C.line}` }}>
          <span>{f.name} <span style={{ color: C.faint }}>({size(f.size)})</span>{f.size > maxMb * 1048576 && <span style={{ color: C.red }}> — too big</span>}</span>
          {r ? <span style={{ color: r.ok ? C.green : C.red }}>{r.ok ? 'Uploaded' : r.text}</span> : !busy && <button type="button" className="ln-link danger" onClick={() => setFiles(x => x.filter(y => y !== f))}>Remove</button>}
        </li>); })}</ul>}
      <Grid cols={2} style={{ marginTop: 12 }}>
        <SelF label="Folder (document category)" required value={v.category} onChange={x => setV(y => ({ ...y, category: x }))} options={choices} placeholder={null} />
        {files.length <= 1 ? <TextF label="Document name" value={v.name} onChange={x => setV(y => ({ ...y, name: x }))} placeholder="The file name if left empty" /> : <div className="ln-hint" style={{ alignSelf: 'end' }}>Each file keeps its own name.</div>}
        <DateF label="Document Date" value={v.date} onChange={x => setV(y => ({ ...y, date: x }))} />
        <TextF label="Remarks" value={v.remarks} onChange={x => setV(y => ({ ...y, remarks: x }))} />
      </Grid>
      {d.notice.people.consultant_yes && d.can.edit && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 10 }}><input type="checkbox" checked={v.share_consultant} onChange={e => setV(y => ({ ...y, share_consultant: e.target.checked }))} /> Share with the external consultant</label>}
    </FormModal>
  );
}

/** The documents linked to one reply / extension / hearing / order / appeal / payment, with an Upload button */
export function Attach({ d, docs, loadDocs, link, category, choices, onError }) {
  const [up, setUp] = useState(false);
  const [pv, setPv] = useState(null);
  const list = ((docs && docs.documents) || []).filter(x => x.link && x.link.kind === link.kind && x.link.id === link.id);
  return (
    <div style={{ marginTop: 10, paddingTop: 8, borderTop: `1px dashed ${C.line}`, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
      <span style={{ color: C.muted }}>Documents:</span>
      {list.length === 0 && <span style={{ color: C.faint }}>none</span>}
      {list.map(x => (
        <button key={x.id} type="button" className="nm-chip" style={{ padding: '3px 9px' }} title={`${x.category_name} · ${x.version_label} · ${x.created_by}`}
          onClick={() => { if (x.current.previewable) setPv(x); else nmOpenDoc(d.notice.id, x.id, x.current.v).catch(e => onError && onError(errMsg(e))); }}>📄 {x.name} <span style={{ color: C.faint }}>{x.version_label}</span></button>
      ))}
      {d.can.upload && <button type="button" className="ln-link" onClick={() => setUp(true)}>+ Upload</button>}
      {up && <UploadModal d={d} docsInfo={docs} preset={{ category, link, choices }} onClose={() => setUp(false)} onDone={loadDocs} />}
      {pv && <Preview noticeId={d.notice.id} doc={pv} onClose={() => setPv(null)} />}
    </div>
  );
}

function LinkExisting({ d, docsInfo, onClose, onDone }) {
  const { toast } = useNm();
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(null);
  const [v, setV] = useState({ category: 'd02', name: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { nm.linkable(d.notice.id).then(x => setList(x.files)).catch(e => { toast.error(errMsg(e)); setList([]); }); }, [d.notice.id, toast]);
  const shown = (list || []).filter(f => !q || `${f.name} ${f.kind}`.toLowerCase().includes(q.toLowerCase())).slice(0, 200);
  return (
    <FormModal title="Link an existing file" onClose={onClose} saving={busy} saveText="Link to this notice" width={860}
      onSave={async () => { if (!pick) { toast.error('Choose a file'); return; } setBusy(true); try { const r = await nm.link(d.notice.id, { file_id: pick.id, category: v.category, name: v.name || pick.name }); toast.ok(r.message); onDone(); onClose(); } catch (e) { toast.error(errMsg(e)); } setBusy(false); }}
      note="Files this company already has in Compliance Vr.2.0 (evidence vault, loan documents, other notices…). Linking points to the same stored file — nothing is copied or stored twice.">
      <input className="ln-input" type="search" placeholder="Search file name or kind" value={q} onChange={e => setQ(e.target.value)} style={{ marginBottom: 10 }} aria-label="Search files" />
      {!list ? <Loading /> : !shown.length ? <Empty>No other file of this company is kept in the module.</Empty> : (
        <div className="c2-scroll" style={{ maxHeight: 280, overflow: 'auto', border: `1px solid ${C.border}`, borderRadius: 10 }}>
          <table className="nm-table"><thead><tr><th /><th>File</th><th>Kind</th><th>Uploaded</th><th className="num">Size</th></tr></thead>
            <tbody>{shown.map(f => <tr key={f.id} onClick={() => setPick(f)} style={{ cursor: 'pointer' }}><td><input type="radio" checked={pick === f} onChange={() => setPick(f)} aria-label={f.name} /></td><td>{f.name}</td><td>{f.kind}</td><td>{ist(f.at)}{f.uploaded_by ? ` · ${f.uploaded_by}` : ''}</td><td className="num">{size(f.size || 0)}</td></tr>)}</tbody></table>
        </div>
      )}
      <Grid cols={2} style={{ marginTop: 12 }}>
        <SelF label="Folder" value={v.category} onChange={x => setV(y => ({ ...y, category: x }))} options={((docsInfo && docsInfo.categories) || []).map(c => [c.id, c.name])} placeholder={null} />
        <TextF label="Name on this notice" value={v.name} onChange={x => setV(y => ({ ...y, name: x }))} placeholder={pick ? pick.name : ''} />
      </Grid>
    </FormModal>
  );
}
function NewVersion({ d, doc, onClose, onDone }) {
  const { toast } = useNm();
  const [file, setFile] = useState(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <FormModal title={`New version of "${doc.name}"`} onClose={onClose} saving={busy} saveText="Upload new version" width={600}
      onSave={async () => { if (!file) { toast.error('Choose the file'); return; } setBusy(true); const form = new FormData(); form.append('file', file); form.append('remarks', remarks); try { const r = await nm.version(d.notice.id, doc.id, form); toast.ok(r.message); onDone(); onClose(); } catch (e) { toast.error(errMsg(e)); } setBusy(false); }}
      note={`Now ${doc.version_label}. Earlier versions are kept and can still be opened.`}>
      <input type="file" onChange={e => setFile(e.target.files[0] || null)} aria-label="File" />
      <div style={{ marginTop: 12 }}><TextF label="What changed" value={remarks} onChange={setRemarks} /></div>
    </FormModal>
  );
}

export function DocsTab({ d, docs, loadDocs, add, setAdd }) {
  const { toast } = useNm();
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [up, setUp] = useState(add === 'add');
  const [linkOpen, setLinkOpen] = useState(false);
  const [pv, setPv] = useState(null);
  const [nv, setNv] = useState(null);
  const [open, setOpen] = useState('');
  const [drag, setDrag] = useState(false);
  const [dropped, setDropped] = useState(null);
  useEffect(() => { if (add === 'add') { setUp(true); setAdd(''); } }, [add, setAdd]);
  const list = useMemo(() => ((docs && docs.documents) || []).filter(x => (!cat || x.category === cat) && (!q || `${x.name} ${x.current.original_name} ${x.remarks} ${x.created_by}`.toLowerCase().includes(q.toLowerCase()))), [docs, cat, q]);
  if (!docs) return <Loading />;
  if (docs.error) return <div className="ln-err">The documents could not be read.</div>;
  const count = id => docs.documents.filter(x => x.category === id).length;
  const n = d.notice;
  return (
    <div onDragOver={e => { if (docs.can_upload) { e.preventDefault(); setDrag(true); } }} onDragLeave={e => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={e => { if (!docs.can_upload) return; e.preventDefault(); setDrag(false); setDropped(e.dataTransfer.files); setUp(true); }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0 }}>Folder: <b>{docs.folder_path}</b>{docs.onedrive ? ` · OneDrive ${docs.onedrive.ready ? 'connected' : docs.onedrive.connected ? 'connected — choose its folder in Document Folders' : 'not connected (files kept in the encrypted vault)'}` : ''}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {docs.can_download && docs.documents.length > 0 && <Btn kind="ghost" small onClick={() => nmZip(n.id, `${n.notice_no.replace(/\//g, '-')}_documents.zip`).catch(e => toast.error(errMsg(e)))}>Download all (ZIP)</Btn>}
          {docs.can_upload && <Btn kind="ghost" small onClick={() => setLinkOpen(true)}>Link existing file</Btn>}
          {docs.can_upload && <Btn kind="primary" onClick={() => setUp(true)}>Upload Documents</Btn>}
        </div>
      </div>
      {drag && <div className="nm-drop on" style={{ marginBottom: 12 }}>Drop the files to upload them to this notice</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(190px, 230px) minmax(0, 1fr)', gap: 14 }}>
        <nav aria-label="Folders" style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 12, padding: 6, alignSelf: 'start' }}>
          <button type="button" className="nm-chip" aria-pressed={!cat} onClick={() => setCat('')} style={{ display: 'flex', justifyContent: 'space-between', width: '100%', borderRadius: 8, marginBottom: 4 }}><span>All documents</span><b>{docs.documents.length}</b></button>
          {docs.categories.map(c => <button key={c.id} type="button" className="nm-chip" aria-pressed={cat === c.id} onClick={() => setCat(c.id)} style={{ display: 'flex', justifyContent: 'space-between', width: '100%', borderRadius: 8, marginBottom: 4, border: 'none' }}><span style={{ textAlign: 'left' }}>{c.folder.slice(0, 3)}{c.name}</span><span style={{ color: count(c.id) ? C.text : C.faint }}>{count(c.id)}</span></button>)}
        </nav>
        <div style={{ minWidth: 0 }}>
          <input className="ln-input" type="search" placeholder="Search documents" value={q} onChange={e => setQ(e.target.value)} style={{ marginBottom: 10 }} aria-label="Search documents" />
          {list.length === 0 ? <Empty>{docs.documents.length ? 'No document in this folder.' : 'No document yet — drag files here or click Upload Documents.'}</Empty> : (
            <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
              <table className="nm-table" style={{ minWidth: 820 }}>
                <thead><tr><th>Document</th><th>Folder</th><th>Linked to</th><th>Version</th><th>Uploaded by</th><th>Uploaded (IST)</th><th>OneDrive</th><th /></tr></thead>
                <tbody>{list.map(x => (
                  <React.Fragment key={x.id}>
                    <tr>
                      <td><b style={{ fontWeight: 650 }}>{x.name}</b><div style={{ fontSize: 11, color: C.faint }}>{x.current.original_name} · {size(x.current.size)}{x.date ? ` · dated ${d8(x.date)}` : ''}{x.source === 'linked' ? ' · linked file' : ''}{x.share_consultant ? ' · shared with consultant' : ''}</div>{x.current.infected && <div className="ln-err">Failed the malware scan</div>}</td>
                      <td>{x.category_name}</td><td>{linkText(n, x.link) || '—'}</td>
                      <td><button type="button" className="ln-link" onClick={() => setOpen(open === x.id ? '' : x.id)} aria-expanded={open === x.id}>{x.version_label}{x.versions.length > 1 ? ` (${x.versions.length})` : ''}</button></td>
                      <td>{x.current.by}</td><td>{ist(x.current.at)}</td><td><OneDriveChip od={x.current.onedrive} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {docs.can_download && x.current.previewable && !x.current.infected && <button type="button" className="ln-link" onClick={() => setPv({ doc: x })}>Preview</button>}{' '}
                        {docs.can_download && !x.current.infected && <button type="button" className="ln-link" onClick={() => nmOpenDoc(n.id, x.id, x.current.v).catch(e => toast.error(errMsg(e)))}>Download</button>}{' '}
                        {docs.can_upload && <button type="button" className="ln-link" onClick={() => setNv(x)}>New version</button>}{' '}
                        {docs.can_share && n.people.consultant_yes && <button type="button" className="ln-link" onClick={() => nm.share(n.id, x.id, !x.share_consultant).then(loadDocs).then(() => toast.ok(x.share_consultant ? 'No longer shared with the consultant' : 'Shared with the consultant')).catch(e => toast.error(errMsg(e)))}>{x.share_consultant ? 'Unshare' : 'Share'}</button>}
                      </td>
                    </tr>
                    {open === x.id && <tr><td colSpan={8} style={{ background: '#FAFAFE' }}>
                      {[...x.versions].reverse().map(vv => <div key={vv.v} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 12, padding: '3px 0', flexWrap: 'wrap' }}>
                        <b>{vv.label}</b><span>{vv.original_name}</span><span style={{ color: C.muted }}>{vv.by} · {ist(vv.at)}{vv.remarks ? ` · ${vv.remarks}` : ''}</span><OneDriveChip od={vv.onedrive} />
                        {docs.can_download && vv.previewable && <button type="button" className="ln-link" onClick={() => setPv({ doc: x, v: vv })}>Preview</button>}
                        {docs.can_download && <button type="button" className="ln-link" onClick={() => nmOpenDoc(n.id, x.id, vv.v).catch(e => toast.error(errMsg(e)))}>Download</button>}
                      </div>)}
                      {(x.history || []).length > 0 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>{x.history.map((h, i) => <div key={i}>{ist(h.at)} · {h.by} — {h.action}{h.note ? `: ${h.note}` : ''}</div>)}</div>}
                    </td></tr>}
                  </React.Fragment>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {up && <UploadModal d={d} docsInfo={docs} preset={{ category: cat || 'd01' }} initialFiles={dropped} onClose={() => { setUp(false); setDropped(null); }} onDone={loadDocs} />}
      {linkOpen && <LinkExisting d={d} docsInfo={docs} onClose={() => setLinkOpen(false)} onDone={loadDocs} />}
      {pv && <Preview noticeId={n.id} doc={pv.doc} v={pv.v} onClose={() => setPv(null)} />}
      {nv && <NewVersion d={d} doc={nv} onClose={() => setNv(null)} onDone={loadDocs} />}
    </div>
  );
}
/** Document Repository: every document of the notices the user may see */
export function NoticeRepository({ onOpen }) {
  const { meta, toast, stamp } = useNm();
  const [x, setX] = useState(null);
  const [err, setErr] = useState('');
  const [f, setF] = useState({ companies: [], depts: [], fys: [], cats: [], q: '' });
  const [pv, setPv] = useState(null);
  useEffect(() => { nm.repository().then(setX).catch(e => setErr(errMsg(e))); }, [stamp]);
  const list = useMemo(() => ((x && x.documents) || []).filter(dd => (!f.companies.length || f.companies.includes(dd.entity_id)) && (!f.depts.length || f.depts.includes(dd.dept_id)) && (!f.fys.length || f.fys.includes(dd.fy)) && (!f.cats.length || f.cats.includes(dd.category))
    && (!f.q || `${dd.name} ${dd.notice_no} ${dd.current.original_name} ${dd.created_by}`.toLowerCase().includes(f.q.toLowerCase()))), [x, f]);
  if (err) return <div className="ln-err">{err}</div>;
  if (!x) return <Loading>Loading the documents…</Loading>;
  const set = k => v => setF(y => ({ ...y, [k]: v }));
  const fys = [...new Set(x.documents.map(dd => dd.fy))].sort().reverse();
  return (
    <section className="nm-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <div><h3 className="nm-h">Document Repository</h3><div className="nm-sub">Company → Notice_Management → Department → FY → Notice ID → 14 folders. {x.onedrive ? (x.onedrive.ready ? 'OneDrive is connected: files are copied there.' : 'OneDrive is not connected yet — files are kept in the encrypted vault of this module (Document Folders tab to connect).') : ''}</div></div>
        <span className="nm-sub" style={{ marginTop: 0 }}>{list.length} of {x.documents.length} documents</span>
      </div>
      <div className="nm-bar">
        <MultiF label="Company" value={f.companies} onChange={set('companies')} options={meta.entities.map(e => [e.id, e.short_code || e.legal_name])} placeholder="All" style={{ flex: '1 1 150px' }} />
        <MultiF label="Department" value={f.depts} onChange={set('depts')} options={meta.settings.masters.departments.map(dd => [dd.id, dd.name])} placeholder="All" style={{ flex: '1 1 150px' }} />
        <MultiF label="Financial Year (of the Notice ID)" value={f.fys} onChange={set('fys')} options={fys.map(y => [y, `FY ${y}`])} placeholder="All" style={{ flex: '1 1 150px' }} />
        <MultiF label="Folder" value={f.cats} onChange={set('cats')} options={x.categories.map(c => [c.id, c.name])} placeholder="All" style={{ flex: '1 1 150px' }} />
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '2 1 220px' }}><span className="ln-label" style={{ marginBottom: 0 }}>Search</span><input className="ln-input" type="search" value={f.q} onChange={e => set('q')(e.target.value)} placeholder="Document, Notice ID, file, uploaded by" /></label>
      </div>
      {list.length === 0 ? <Empty>{x.documents.length ? 'No document matches.' : 'No document has been uploaded to a notice yet.'}</Empty> : (
        <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '64vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
          <table className="nm-table" style={{ minWidth: 1000 }}>
            <thead><tr><th>Notice ID</th><th>Company</th><th>Department</th><th>Folder</th><th>Document</th><th>Version</th><th>Uploaded by</th><th>Uploaded (IST)</th><th>OneDrive</th><th /></tr></thead>
            <tbody>{list.slice(0, 1000).map(dd => (
              <tr key={dd.id}>
                <td><button type="button" className="ln-link" onClick={() => onOpen(dd.notice_id, { tab: 'documents' })}>{dd.notice_no}</button></td><td>{dd.company}</td><td>{dd.dept}</td><td>{dd.category_name}</td>
                <td>{dd.name}<div style={{ fontSize: 11, color: C.faint }}>{dd.current.original_name}</div></td><td>{dd.version_label}</td><td>{dd.current.by}</td><td>{ist(dd.current.at)}</td><td><OneDriveChip od={dd.current.onedrive} /></td>
                <td style={{ whiteSpace: 'nowrap' }}>{x.can_download && dd.current.previewable && <button type="button" className="ln-link" onClick={() => setPv(dd)}>Preview</button>}{' '}{x.can_download && <button type="button" className="ln-link" onClick={() => nmOpenDoc(dd.notice_id, dd.id, dd.current.v).catch(e => toast.error(errMsg(e)))}>Download</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {pv && <Preview noticeId={pv.notice_id} doc={pv} onClose={() => setPv(null)} />}
    </section>
  );
}
