import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, openFile, download } from './api';
import { S, C, Btn, Note, Empty, Modal, dt, dtm } from './ui';
import { Panel, Notice, Toolbar, Badge, Filters, FSel } from './ui2';
import { DownloadMenu } from './DocSetPage';

// Documents Management → 1. Company Master Documents (18 Dec 2026; server: server/compliance2/docmgmt.js, lib/docMaster.js). Choose the
// company; its documents follow in the user's order — Certificate of Incorporation, PAN, MOA & AOA, GST Certificate (read from Companies &
// GSTINs), TAN, IEC Code, LEI, LUT, Provident Fund, ESIC, Professional Tax, Shop & Establishment, MSME — then "+ Add Document" for anything
// missed (14, 15 …). One document per item (per registration where the company has several: two PF codes = two documents). Uploading
// where a document already is asks "want to replace the current document or to add updated document?": Replace Current Document deletes
// the current file (here, in the vault, in OneDrive); Add Updated Document keeps it and adds Version 2.0, 3.0 …

const SEL_KEY = 'c2_dm_master_sel';
const readSel = () => { try { return JSON.parse(sessionStorage.getItem(SEL_KEY) || '{}').entity_id || ''; } catch (_) { return ''; } };
const PLACE = {
  in_onedrive: ['In OneDrive', 'green'], waiting: ['Waiting to be copied', 'amber'], not_connected: ['Vault only (OneDrive not set up)', 'grey'],
  failed: ['Copy failed', 'red'], unrouted: ['No folder', 'red'],
};
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);
const ACCEPT = '.pdf,.xlsx,.xls,.docx,.csv,.txt,.json,.png,.jpg,.jpeg,.zip';
const vLabel = v => `Version ${v}.0`;
const placeOf = (data, item, reg) => data.uploads.filter(u => u.item === item.id && (u.reg_id || '') === (reg ? reg.id : '')).sort((a, b) => b.version - a.version);
const currentOf = list => list.find(u => u.status === 'active') || null;

export default function CompanyDocsPage({ cat, stamp, onChange }) {
  const [m, setM] = useState(null);
  const [mErr, setMErr] = useState('');
  const [entity, setEntity] = useState(readSel);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [ask, setAsk] = useState(null);                                  // { item, reg, file, current }
  const [busy, setBusy] = useState('');                                  // the place being uploaded to: "<item>@<reg>"
  const polls = useRef(0);

  useEffect(() => { api.cmMeta().then(setM).catch(e => setMErr(errMsg(e))); }, []);
  const valid = !!(m && m.companies.some(c => c.id === entity));
  useEffect(() => { try { sessionStorage.setItem(SEL_KEY, JSON.stringify({ entity_id: entity })); } catch (_) { /* optional */ } }, [entity]);
  // an answer for a company no longer on screen (a slow request, a look-again after an upload) is ignored
  const current = useRef(entity);
  current.current = valid ? entity : '';
  const load = useCallback(() => {
    if (!valid) { setData(null); return Promise.resolve(null); }
    const key = entity;
    return api.cmList({ entity_id: entity })
      .then(x => { if (current.current !== key) return null; setData(x); setErr(''); return x; })
      .catch(e => { if (current.current === key) setErr(errMsg(e)); return null; });
  }, [valid, entity]);
  useEffect(() => { setData(null); load(); }, [load]);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } load(); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  // after an upload the copy to OneDrive runs in the background: look again a few times until nothing is waiting
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), [entity]);
  const follow = useCallback(() => {
    polls.current = 0;
    clearTimeout(timer.current);
    const tick = () => { timer.current = setTimeout(async () => {
      const x = await load();
      polls.current += 1;
      if (x && x.onedrive.ready && x.uploads.some(u => u.status === 'active' && u.onedrive.status === 'waiting') && polls.current < 6) tick();
    }, 2500); };
    tick();
  }, [load]);

  if (!m) return mErr ? <Note tone="error">{mErr}</Note> : <Empty>Loading…</Empty>;
  const company = m.companies.find(c => c.id === entity);
  const done = text => { setMsg(text); setErr(''); load(); follow(); onChange && onChange(); };

  /** Sends the file; mode '' (nothing there yet), 'replace' or 'version'. The server asks again if someone uploaded meanwhile */
  const send = async (item, reg, file, mode) => {
    const k = `${item.id}@${reg ? reg.id : ''}`;
    const form = new FormData();
    form.append('entity_id', entity); form.append('item', item.id); if (reg) form.append('reg', reg.id); if (mode) form.append('mode', mode); form.append('file', file);
    setErr(''); setMsg('');
    setBusy(k);
    try {
      const r = await api.cmUpload(form);
      const where = `${item.no}. ${item.label}${reg ? ` › ${reg.label}` : ''}`;
      done(mode === 'replace'
        ? `${where}: the current document was replaced — "${file.name}" is ${vLabel(r.upload.version)}; the earlier file is deleted (also from OneDrive).`
        : `${where}: "${file.name}" uploaded as ${vLabel(r.upload.version)}${data.onedrive.ready ? ' — being copied to OneDrive' : ''}.`);
    } catch (x) {
      if (x?.response?.status === 409 && x.response.data?.ask) setAsk({ item, reg, file, current: x.response.data.current });
      else setErr(errMsg(x));
    }
    setBusy('');
  };
  const pick = (item, reg, file) => {
    if (!file) return;
    if (file.size > m.max_upload_mb * 1024 * 1024) { setErr(`${file.name} is larger than ${m.max_upload_mb} MB — not uploaded.`); return; }
    const cur = currentOf(placeOf(data, item, reg));
    if (cur) setAsk({ item, reg, file, current: cur });
    else send(item, reg, file, '');
  };
  const withdraw = async u => {
    const reason = window.prompt(`Why is "${u.original_name}" (${vLabel(u.version)}) withdrawn? (it is kept and stays listed, greyed; the version before it becomes current again)`);
    if (!reason) return;
    try { await api.cmWithdraw(u.id, { entity_id: entity, reason }); done(`"${u.original_name}" withdrawn.`); } catch (x) { setErr(errMsg(x)); }
  };

  const items = data ? data.items : m.items;
  const options = data ? [['all', 'All documents', 0], ...items.flatMap(it => (it.fetched ? [['gst', `${it.no}. ${it.label}`, 0]]
    : [[it.id, `${it.no}. ${it.label}`, 0], ...((data.regs && data.regs[it.id]) || []).map(r => [`${it.id}@${r.id}`, r.label, 1])]))] : [];
  const pass = { data, m, busy, onPick: pick, onWithdraw: withdraw, setErr };

  return (
    <div>
      <Panel title={`${cat.no}. ${cat.name}`} right={data ? <span style={S.muted}>{data.counts.all} document{data.counts.all === 1 ? '' : 's'} for {data.entity.short_code}</span> : null}>
        <p style={{ ...S.muted, margin: '0 0 12px' }}>Choose the company — its documents open below. Each document keeps its versions: uploading again asks whether to <b>replace the current document</b> or <b>add the updated document</b> (Version 2.0, 3.0 …). Every file is kept in the module&apos;s encrypted vault and copied to the company&apos;s OneDrive folder.</p>
        <Filters>
          <FSel label="Company" value={valid ? entity : ''} onChange={v => { setEntity(v); setMsg(''); setErr(''); }} width={420} placeholder="Choose the company"
            options={m.companies.map(c => [c.id, `${c.short_code} — ${c.legal_name}${c.inactive ? ' (inactive)' : ''}`])} />
        </Filters>
        {!m.companies.length && <Note tone="warn">No company is visible to you yet — companies are added in Companies &amp; GSTINs (or your access is limited in Settings → Access).</Note>}
      </Panel>
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      {!valid ? <Empty>Choose the company to see its documents.</Empty> : !data ? <Empty>Loading…</Empty> : (
        <>
          <Toolbar>
            <DownloadMenu options={options} counts={data.counts} note="Current version of each document only; withdrawn files are left out. The ZIP has the same folders as OneDrive, the GST certificates from Companies & GSTINs, and an index of the files."
              onDownload={async scope => {
                setErr('');
                try { await download('/docmgmt/master/bundle', { entity_id: entity, scope }, 'Company_Master_Documents.zip'); } catch (e) { setErr(errMsg(e)); }
              }} />
            {!m.can_upload && <span style={S.muted}>You can view and download; uploading needs the Initiator or Master data right.</span>}
          </Toolbar>
          {items.map(it => <ItemCard key={it.id} item={it} {...pass} />)}
          {m.can_upload && <AddDocument data={data} m={m} entity={entity} next={items.length + 1} onAdded={(text) => done(text)} />}
          <OneDriveLine od={data.onedrive} company={company} />
          <p style={S.small}>Read at {dtm(new Date().toISOString())}. &quot;Replace Current Document&quot; deletes the current file (from here, the vault and OneDrive — OneDrive keeps it in its recycle bin); the audit trail records what was deleted. A wrong file can also be withdrawn (with a reason): it stays listed, greyed, and the version before it is current again.</p>
        </>
      )}
      {ask && <AskModal ask={ask} onClose={() => setAsk(null)} onChoose={mode => { const a = ask; setAsk(null); send(a.item, a.reg, a.file, mode); }} data={data} />}
    </div>
  );
}

/** One item: its number and name, then its document (or one per registration, or — GST — the certificates of Companies & GSTINs) */
function ItemCard({ item, data, ...pass }) {
  const regs = item.split_by ? (data.regs && data.regs[item.id]) || [] : [];
  const loose = item.split_by && regs.length ? data.uploads.filter(u => u.item === item.id && !u.reg_id) : [];
  let badge;
  if (item.fetched) {
    const n = data.gst.filter(g => g.certificate).length;
    badge = <Badge tone={n ? 'green' : 'grey'}>{data.gst.length ? `${n} of ${data.gst.length} certificate${data.gst.length === 1 ? '' : 's'}` : 'No GSTIN recorded'}</Badge>;
  } else if (regs.length) {
    const n = regs.filter(r => currentOf(placeOf(data, item, r))).length;
    badge = <Badge tone={n ? 'green' : 'grey'}>{n} of {regs.length} uploaded</Badge>;
  } else {
    const cur = currentOf(placeOf(data, item, null));
    badge = <Badge tone={cur ? 'green' : 'grey'}>{cur ? vLabel(cur.version) : 'Not uploaded'}</Badge>;
  }
  return (
    <section aria-label={`${item.no}. ${item.label}`} style={{ background: '#fff', border: '1px solid #E4E7EF', borderRadius: 12, marginBottom: 10, padding: '12px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 15, color: '#1B2452' }}>{item.no}. {item.label}{item.added && <span style={{ ...S.small, fontWeight: 400, marginLeft: 8 }}>added by {item.by}{item.at ? ` on ${dt(item.at)}` : ''}</span>}</h3>
        {badge}
      </div>
      {item.fetched ? <GstList data={data} {...pass} />
        : item.split_by && regs.length
          ? <>
            {regs.map(r => <Place key={r.id} item={item} reg={r} data={data} {...pass} title={<>{r.label}{r.inactive && <> <Badge tone="grey">inactive</Badge></>}</>} />)}
            {loose.length > 0 && <Place item={item} reg={null} data={data} {...pass} noUpload title={`${item.label} — not tied to a registration (uploaded before one was recorded)`} />}
          </>
          : <>
            {item.split_by && <p style={{ ...S.small, margin: '6px 0 0' }}>No {item.label} registration is recorded for this company in Companies &amp; GSTINs — the document is kept for the company as a whole.</p>}
            <Place item={item} reg={null} data={data} {...pass} />
          </>}
    </section>
  );
}

/** 4. GST Certificate: each GSTIN of the company with the certificate attached to it in Companies & GSTINs (read-only here) */
function GstList({ data, setErr }) {
  if (!data.gst.length) return <p style={{ ...S.small, margin: '8px 0 0' }}>No GSTIN is recorded for this company — GSTINs and their certificates are added in Companies &amp; GSTINs.</p>;
  return (
    <div className="c2-scroll" style={{ overflow: 'auto', marginTop: 8 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: '#485570' }}>
        <thead><tr>{['State', 'GSTIN', 'Certificate', 'OneDrive', ''].map(h => <th key={h} scope="col" style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {data.gst.map(g => {
            const c = g.certificate;
            const [pl, tone] = c ? PLACE[c.onedrive.status] || [c.onedrive.status, 'grey'] : ['', 'grey'];
            return (
              <tr key={g.id} style={{ opacity: g.inactive ? 0.6 : 1 }}>
                <td style={td}>{g.state_name}{g.inactive && <> <Badge tone="grey">inactive</Badge></>}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}><b>{g.number}</b><small style={{ display: 'block', color: C.muted }}>{g.type_label}</small></td>
                <td style={{ ...td, minWidth: 200 }}>{c ? <>{c.name}<small style={{ display: 'block', color: C.muted }}>{kb(c.size)} · {c.by}{c.at ? ` · ${dt(c.at)}` : ''}</small></> : <span style={{ color: C.muted }}>No certificate attached — attach it to this GSTIN in Companies &amp; GSTINs</span>}</td>
                <td style={td}>{c && <><Badge tone={tone} title={c.onedrive.reason || c.onedrive.path || ''}>{pl}</Badge>{c.onedrive.web_url && <a href={c.onedrive.web_url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 12, marginTop: 3 }}>Open in OneDrive ↗</a>}</>}</td>
                <td style={{ ...td, textAlign: 'right' }}>{c && !c.infected && <Btn small kind="ghost" onClick={() => openFile(c.file_id).catch(x => setErr(errMsg(x)))}>View</Btn>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p style={{ ...S.small, margin: '6px 0 0' }}>Read straight from Companies &amp; GSTINs — to add or change a certificate, edit the GSTIN there; it shows here at once.</p>
    </div>
  );
}

/** One place for a document (an item, or one registration of it): the current version, the upload button, the older versions */
function Place({ item, reg, title, noUpload = false, data, m, busy, onPick, onWithdraw, setErr }) {
  const input = useRef(null);
  const [older, setOlder] = useState(false);
  const list = placeOf(data, item, reg);
  const cur = currentOf(list);
  const rest = list.filter(u => u !== cur);
  const k = `${item.id}@${reg ? reg.id : ''}`;
  const label = `${item.label}${reg ? ` — ${reg.label}` : ''}`;
  return (
    <div style={{ borderTop: '1px solid #EEF0F6', marginTop: 10, paddingTop: 10 }}>
      {title && <div style={{ fontSize: 13, fontWeight: 600, color: '#485570', marginBottom: 6 }}>{title}</div>}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          {cur ? <FileLine u={cur} current setErr={setErr} canWithdraw={m.can_upload} onWithdraw={onWithdraw} /> : <span style={S.muted}>{list.length ? 'No current document (the earlier ones were withdrawn).' : 'No document uploaded yet.'}</span>}
          {reg && reg.letter && (
            <div style={{ ...S.small, marginTop: 4 }}>In Companies &amp; GSTINs: {reg.letter.label} — {reg.letter.name}{' '}
              <button type="button" onClick={() => openFile(reg.letter.file_id).catch(x => setErr(errMsg(x)))} style={{ border: 'none', background: 'none', color: C.lav, cursor: 'pointer', padding: 0, font: 'inherit', textDecoration: 'underline' }}>View</button>
            </div>
          )}
        </div>
        {m.can_upload && !noUpload && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input ref={input} type="file" hidden accept={ACCEPT} aria-label={`Choose the file: ${label}`} onChange={e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; onPick(item, reg, f); }} />
            <Btn kind="soft" disabled={!!busy} onClick={() => input.current && input.current.click()}>{busy === k ? 'Uploading…' : cur ? '⬆ Upload new' : '⬆ Upload'}</Btn>
          </div>
        )}
      </div>
      {rest.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <button type="button" aria-expanded={older} onClick={() => setOlder(o => !o)} style={{ border: 'none', background: 'none', color: C.lav, cursor: 'pointer', padding: 0, fontFamily: 'inherit', fontSize: 12, fontWeight: 600 }}>
            {older ? '▾' : '▸'} Older versions ({rest.length})
          </button>
          {older && <div style={{ marginTop: 4, paddingLeft: 14 }}>{rest.map(u => <FileLine key={u.id} u={u} setErr={setErr} canWithdraw={m.can_upload} onWithdraw={onWithdraw} />)}</div>}
        </div>
      )}
    </div>
  );
}

/** A file: its version, name, size, who and when, where it stands in OneDrive; Open / Withdraw */
function FileLine({ u, current = false, setErr, canWithdraw, onWithdraw }) {
  const [pl, tone] = PLACE[u.onedrive.status] || [u.onedrive.status, 'grey'];
  const off = u.status !== 'active';
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', padding: '4px 0', opacity: off ? 0.55 : 1 }}>
      <Badge tone={current ? 'lav' : 'grey'}>{vLabel(u.version)}{current ? ' · current' : ''}</Badge>
      <div style={{ flex: '1 1 220px', minWidth: 0, fontSize: 13, color: '#485570' }}>
        <b style={{ textDecoration: off ? 'line-through' : 'none', overflowWrap: 'anywhere' }}>{u.original_name}</b>{off && <> <Badge tone="grey">withdrawn</Badge></>}
        <small style={{ display: 'block', color: C.muted }}>{kb(u.size)} · uploaded by {u.by} on {dtm(u.at)}{u.replaced ? ` · replaced ${u.replaced.name} (deleted)` : ''}{off ? ` · withdrawn by ${u.withdrawn.by} on ${dt(u.withdrawn.at)}: ${u.withdrawn.reason}` : ''}</small>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={tone} title={u.onedrive.reason || u.onedrive.path || ''}>{pl}</Badge>
        {u.onedrive.web_url && <a href={u.onedrive.web_url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12 }}>OneDrive ↗</a>}
        <Btn small kind="ghost" onClick={() => openFile(u.file_id).catch(x => setErr(errMsg(x)))}>Open</Btn>
        {canWithdraw && !off && <Btn small kind="ghost" onClick={() => onWithdraw(u)}>Withdraw</Btn>}
      </div>
      {u.onedrive.status === 'failed' && <small style={{ width: '100%', color: C.red }}>{String(u.onedrive.reason).slice(0, 120)}</small>}
    </div>
  );
}

/** The question when a document is already there (the user's words): replace the current document, or add the updated document */
function AskModal({ ask, data, onClose, onChoose }) {
  const { item, reg, file, current } = ask;
  const all = data ? placeOf(data, item, reg) : [];
  const next = all.reduce((mx, u) => Math.max(mx, u.version || 0), current.version || 0) + 1;
  const first = useRef(null);
  useEffect(() => { if (first.current) first.current.focus(); }, []);
  const choice = { display: 'block', width: '100%', textAlign: 'left', border: '1px solid #E4E7EF', borderRadius: 10, padding: '10px 12px', background: '#fff', cursor: 'pointer', fontFamily: 'inherit', marginBottom: 8 };
  return (
    <Modal title="This document is already uploaded" onClose={onClose} width={560}>
      <p style={{ margin: '0 0 6px', fontSize: 13, color: '#485570' }}><b>{item.no}. {item.label}{reg ? ` › ${reg.label}` : ''}</b> already has a document: <b>{current.original_name}</b> — {vLabel(current.version)}, uploaded by {current.by}{current.at ? ` on ${dt(current.at)}` : ''}.</p>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: '#485570' }}>New file: <b>{file.name}</b> ({kb(file.size)}). Do you want to replace the current document or to add the updated document?</p>
      <button ref={first} type="button" onClick={() => onChoose('replace')} style={{ ...choice, borderColor: '#F5C6CF' }}>
        <b style={{ color: '#9F3247', fontSize: 14 }}>Replace Current Document</b>
        <span style={{ display: 'block', fontSize: 12, color: C.muted, marginTop: 2 }}>{current.original_name} ({vLabel(current.version)}) is deleted — here, in the vault and in OneDrive — and the new file takes its place as {vLabel(current.version)}.</span>
      </button>
      <button type="button" onClick={() => onChoose('version')} style={{ ...choice, borderColor: '#E6DFF8' }}>
        <b style={{ color: '#5543B2', fontSize: 14 }}>Add Updated Document</b>
        <span style={{ display: 'block', fontSize: 12, color: C.muted, marginTop: 2 }}>The new file is added as {vLabel(next)}; {vLabel(current.version)} stays under Older versions, in the vault and in OneDrive.</span>
      </button>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}><Btn kind="ghost" onClick={onClose}>Cancel</Btn></div>
    </Modal>
  );
}

/** "+ Add Document": a document the list does not have — its name and the file; it becomes item 14, 15 … for this company */
function AddDocument({ m, entity, next, onAdded }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [doc, setDoc] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState('');
  const close = () => { setOpen(false); setName(''); setDoc(null); setFormErr(''); };
  const save = async e => {
    e.preventDefault();
    setFormErr('');
    const n = name.replace(/\s+/g, ' ').trim();
    if (n.length < 2) { setFormErr('Type the document name (at least 2 characters).'); return; }
    if (!doc) { setFormErr('Choose the document to upload.'); return; }
    if (doc.size > m.max_upload_mb * 1024 * 1024) { setFormErr(`${doc.name} is larger than ${m.max_upload_mb} MB — not uploaded.`); return; }
    const form = new FormData();
    form.append('entity_id', entity); form.append('name', n); form.append('file', doc);
    setBusy(true);
    try {
      const r = await api.cmAdd(form);
      close();
      onAdded(`"${r.item.label}" added as document ${r.item.no} — ${vLabel(r.upload.version)}.`);
    } catch (x) { setFormErr(errMsg(x)); }
    setBusy(false);
  };
  return (
    <section aria-label="Add Document" style={{ background: '#fff', border: '1px dashed #D9D4F3', borderRadius: 12, marginBottom: 10, padding: '12px 16px' }}>
      {!open ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Btn kind="soft" onClick={() => setOpen(true)}>+ Add Document</Btn>
          <span style={S.small}>A document not in the list above — type its name and choose the file; it becomes document {next} for this company, with versions like the others.</span>
        </div>
      ) : (
        <form onSubmit={save} aria-label="Add document" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
          <label style={{ flex: '1 1 260px', minWidth: 0 }}><span style={S.label}>Document name *</span>
            <input autoFocus aria-label="Document name" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="e.g. Trade Licence" style={S.input} /></label>
          <label style={{ flex: '1 1 260px', minWidth: 0 }}><span style={S.label}>Document *</span>
            <input type="file" aria-label="Document to upload" accept={ACCEPT} onChange={e => setDoc((e.target.files && e.target.files[0]) || null)} style={{ ...S.input, padding: '0.3rem 0.4rem' }} /></label>
          <div style={{ display: 'flex', gap: 6 }}>
            <Btn kind="primary" type="submit" disabled={busy}>{busy ? 'Uploading…' : '⬆ Add'}</Btn>
            <Btn kind="ghost" type="button" disabled={busy} onClick={close}>Cancel</Btn>
          </div>
          {formErr && <div role="alert" style={{ width: '100%', color: C.red, fontSize: 12 }}>{formErr}</div>}
          <div style={{ width: '100%', ...S.small }}>PDF, Excel, Word, CSV, images or ZIP · up to {m.max_upload_mb} MB. Saved as {vLabel(1)}; its own folder is made in OneDrive ({next}_&lt;name&gt;).</div>
        </form>
      )}
    </section>
  );
}

function OneDriveLine({ od, company }) {
  const where = `${company ? company.legal_name : 'the company'} / 00_Company_Documents / 04_Company_Master_Documents`;
  if (od.ready) return <Notice tone="lav"><b>OneDrive:</b> {od.simulated ? 'SIMULATED in the demo — ' : 'connected — '}{od.top}. Files are copied into {where} as soon as they are uploaded{od.copy_documents ? '' : ' — automatic copying is switched off in Document Folders → Settings; use "Copy waiting documents" under All documents'}. GST certificates stay where Companies &amp; GSTINs files them (00_Company_Documents / 01_Registrations).</Notice>;
  return <Notice>{od.connected ? 'OneDrive is connected, but its folder is not chosen yet' : 'OneDrive is not connected'} in this space — files are kept in the encrypted vault and copied to {where} once it is set up in Document Folders.</Notice>;
}

const th = { ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '8px 10px', whiteSpace: 'nowrap', position: 'static' };
const td = { ...S.td, padding: '7px 10px', borderColor: '#EDF0F6', verticalAlign: 'top' };
