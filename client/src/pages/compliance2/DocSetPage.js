import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, openFile, download } from './api';
import { S, C, Btn, Note, Empty, dt, dtm } from './ui';
import { Panel, Notice, Toolbar, Badge, Filters, FSel } from './ui2';

// Documents Management: the page of a category that keeps documents by company and financial year (server: server/compliance2/docmgmt.js,
// lib/docSet.js). 1. Financial Statements (12 Dec 2026): the upload options open as drop-downs — Financials (Q-1 … Q-4 & H-2, standalone /
// consolidated), Tax Audit Report, ITR Acknowledgement and STI, 3CA & 3CD, Other Supporting Documents ("+ Add Document" with a typed
// name). 4. Payroll (18 Dec 2026): after the company and the year, the month (April … March); then 1. Salary Sheet and 2. Compliance
// (Provident Fund, ESIC, Professional Tax, Labour Welfare Fund, each with its attachment fields). Every file is kept in the module's
// encrypted vault and copied to the company's OneDrive folder; "Download" gives a ZIP of everything or of one part. Nothing is deleted:
// a wrong file is withdrawn.

const SEL_KEY = set => `c2_dm_${set}_sel`;
const readSel = set => { try { const x = JSON.parse(sessionStorage.getItem(SEL_KEY(set)) || '{}'); return { entity_id: x.entity_id || '', fy: x.fy || '', pick: x.pick || '' }; } catch (_) { return { entity_id: '', fy: '', pick: '' }; } };
const PLACE = {
  in_onedrive: ['In OneDrive', 'green'], waiting: ['Waiting to be copied', 'amber'], not_connected: ['Vault only (OneDrive not set up)', 'grey'],
  failed: ['Copy failed', 'red'], unrouted: ['No folder', 'red'],
};
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);
const PERIOD = /\.(q1|q2h1|q3|q4h2)$/;
/** What a drop-down / button says: "Upload Q-1 Financials", "Upload Standalone Financials", "Upload Tax Audit Report" */
const headOf = n => (PERIOD.test(n.id) ? `Upload ${n.label}` : n.label);
const ACCEPT = '.pdf,.xlsx,.xls,.docx,.csv,.txt,.json,.png,.jpg,.jpeg,.zip';
/** A month of the financial year with its calendar year: "April 2026", "January 2027" (node.no: 1 = April … 12 = March) */
const monthLabel = (node, fy) => `${node.label} ${parseInt(String(fy).slice(0, 4), 10) + (node.no > 9 ? 1 : 0)}`;

export default function DocSetPage({ cat, set, stamp, onChange }) {
  const [m, setM] = useState(null);
  const [mErr, setMErr] = useState('');
  const [sel, setSel] = useState(() => readSel(set));
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [open, setOpen] = useState(() => new Set());
  const polls = useRef(0);

  useEffect(() => { api.dmMeta(set).then(setM).catch(e => setMErr(errMsg(e))); }, [set]);
  // a remembered company / year the user can no longer choose is dropped
  const valid = m && m.companies.some(c => c.id === sel.entity_id) && m.fys.includes(sel.fy);
  useEffect(() => { try { sessionStorage.setItem(SEL_KEY(set), JSON.stringify(sel)); } catch (_) { /* optional */ } }, [sel, set]);
  // the company / year on screen now: an answer for an earlier choice (a slow request, a look-again after an upload) is ignored
  const selKey = valid ? `${sel.entity_id}|${sel.fy}` : '';
  const current = useRef(selKey);
  current.current = selKey;
  const load = useCallback(() => {
    if (!valid) { setData(null); return Promise.resolve(null); }
    const key = `${sel.entity_id}|${sel.fy}`;
    return api.dmList(set, { entity_id: sel.entity_id, fy: sel.fy })
      .then(x => { if (current.current !== key) return null; setData(x); setErr(''); return x; })
      .catch(e => { if (current.current === key) setErr(errMsg(e)); return null; });
  }, [set, valid, sel.entity_id, sel.fy]);
  useEffect(() => { setData(null); load(); }, [load]);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } load(); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  // after an upload the copy to OneDrive runs in the background: look again a few times until nothing is waiting (stops when the
  // company or year is changed, or the page is left)
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), [selKey]);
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
  const toggle = id => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const regsOf = type => (data && data.regs && data.regs[type]) || [];
  const allIds = list => list.flatMap(n => (n.children ? [n.id, ...(n.split_by ? [...regsOf(n.split_by).map(r => `${n.id}@${r.id}`), `${n.id}@none`] : []), ...allIds(n.children)] : n.titled ? [n.id] : []));
  const company = m.companies.find(c => c.id === sel.entity_id);
  const done = (text, x) => { setMsg(text); setErr(''); if (x) load(); onChange && onChange(); };
  // Payroll: the month chosen; its parts are the sections shown
  const picking = !!m.set.pick;
  const picked = picking ? m.tree.find(n => n.id === sel.pick) || null : null;
  const top = picking ? (picked ? picked.children : []) : m.tree;
  const where = picked ? monthLabel(picked, sel.fy) : '';
  // Download choices: everything; Financial Statements: each section and its sub-categories; Payroll: each month, and the chosen
  // month's parts (those with a folder)
  const withFolder = (list, level) => list.flatMap(n => (n.folder ? [[n.id, n.label, level], ...(n.split_by ? regsOf(n.split_by).map(r => [`${n.id}@${r.id}`, r.label, level + 1]) : []),
    ...(n.children ? withFolder(n.children, level + 1) : [])] : []));
  const options = [['all', 'All documents', 0], ...(picking
    ? m.tree.flatMap(mo => [[mo.id, monthLabel(mo, sel.fy), 0], ...(picked && mo.id === picked.id ? withFolder(mo.children, 1) : [])])
    : m.tree.flatMap(s => [[s.id, `${s.no}. ${s.label}`, 0], ...(s.children || []).map(c => [c.id, c.label, 1])]))];

  return (
    <div>
      <Panel title={`${cat.no}. ${cat.name}`} right={data ? <span style={S.muted}>{data.counts.all} document{data.counts.all === 1 ? '' : 's'} for FY {data.fy}</span> : null}>
        <p style={{ ...S.muted, margin: '0 0 12px' }}>{picking
          ? <>Choose the company and the financial year, then the month — its salary sheet and compliance documents open below.</>
          : <>Choose the company and the financial year — the upload options open below.</>} Every file is kept in the module&apos;s encrypted vault and copied to the company&apos;s OneDrive folder.</p>
        <Filters>
          <FSel label="Company" value={m.companies.some(c => c.id === sel.entity_id) ? sel.entity_id : ''} onChange={v => { setSel(s => ({ ...s, entity_id: v })); setMsg(''); }} width={420} placeholder="Choose the company"
            options={m.companies.map(c => [c.id, `${c.short_code} — ${c.legal_name}${c.inactive ? ' (inactive)' : ''}`])} />
          <FSel label="Financial year" value={m.fys.includes(sel.fy) ? sel.fy : ''} onChange={v => { setSel(s => ({ ...s, fy: v })); setMsg(''); }} width={170} placeholder="Choose the year"
            options={m.fys.map(f => [f, `FY ${f}`])} />
        </Filters>
        {picking && valid && (
          <div role="group" aria-label="Month" style={{ marginTop: 4 }}>
            <span style={S.label}>Month</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(128px, 1fr))', gap: 8 }}>
              {m.tree.map(mo => {
                const on = picked && picked.id === mo.id;
                const n = data ? data.counts[mo.id] || 0 : null;
                return (
                  <button key={mo.id} type="button" aria-pressed={!!on} onClick={() => { setSel(s => ({ ...s, pick: mo.id })); setMsg(''); }}
                    style={{ textAlign: 'left', border: `1px solid ${on ? '#6554C5' : '#E4E7EF'}`, background: on ? '#6554C5' : '#fff', color: on ? '#fff' : '#1B2452', borderRadius: 10, padding: '8px 10px', cursor: 'pointer', fontFamily: 'inherit' }}>
                    <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{monthLabel(mo, sel.fy)}</span>
                    <span style={{ display: 'block', fontSize: 11, opacity: 0.8 }}>{n === null ? ' ' : `${n} file${n === 1 ? '' : 's'}`}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {!m.companies.length && <Note tone="warn">No company is visible to you yet — companies are added in Companies &amp; GSTINs (or your access is limited in Settings → Access).</Note>}
      </Panel>
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      {!valid ? <Empty>Choose the company and the financial year to see the upload options.</Empty> : !data ? <Empty>Loading…</Empty> : (
        <>
          <Toolbar>
            {top.length > 0 && <Btn kind="ghost" onClick={() => setOpen(new Set(allIds(top)))}>Expand all</Btn>}
            {top.length > 0 && <Btn kind="ghost" onClick={() => setOpen(new Set())}>Collapse all</Btn>}
            <DownloadMenu options={options} counts={data.counts} onDownload={async scope => {
              setErr('');
              try { await download(`/docmgmt/${set}/bundle`, { entity_id: sel.entity_id, fy: sel.fy, scope }, `${m.set.name.replace(/\s+/g, '_')}.zip`); } catch (e) { setErr(errMsg(e)); }
            }} />
            {!m.can_upload && <span style={S.muted}>You can view and download; uploading needs the Initiator or Master data right.</span>}
          </Toolbar>
          {picking && !picked && <Empty>Choose the month to see its salary sheet and compliance documents.</Empty>}
          {picked && <h3 style={{ margin: '4px 0 10px', fontSize: 15, color: '#1B2452' }}>{where}</h3>}
          {top.map(sec => (
            <Section key={sec.id} node={sec} depth={0} open={open} toggle={toggle} data={data} m={m} sel={sel} where={where}
              onUploaded={(text) => { done(text, true); follow(); }} onDone={done} setErr={setErr} />
          ))}
          <OneDriveLine od={data.onedrive} company={company} fy={data.fy} folder={cat.folder} />
          <p style={S.small}>Read at {dtm(new Date().toISOString())}. Files are never deleted here — a wrong file is withdrawn (with a reason): it stays listed, greyed, and is left out of the download bundles.</p>
        </>
      )}
    </div>
  );
}

/** A drop-down: a section (depth 0), a sub-category or a period (deeper); a node without children is an upload option */
function Section({ node, depth, open, toggle, data, m, sel, where, onUploaded, onDone, setErr }) {
  const isOpen = open.has(node.id);
  const n = data.counts[node.id] || 0;
  const id = `c2fs-${node.id.replace(/\./g, '-')}`;
  const pass = { data, m, sel, where, onUploaded, onDone, setErr };
  const head = (
    <button type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => toggle(node.id)}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
        background: depth === 0 ? '#fff' : isOpen ? '#F7F6FE' : '#FAFAFD', color: depth === 0 ? '#1B2452' : '#485570', fontSize: depth === 0 ? 15 : 13, fontWeight: depth === 0 ? 700 : 600,
        padding: depth === 0 ? '14px 16px' : '10px 12px', borderRadius: depth === 0 ? 12 : 8 }}>
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{depth === 0 ? `${node.no}. ${node.label}` : headOf(node)}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <Badge tone={n ? 'green' : 'grey'}>{n} file{n === 1 ? '' : 's'}</Badge>
        <span aria-hidden="true" style={{ display: 'inline-block', transition: 'transform .15s', transform: isOpen ? 'rotate(90deg)' : 'none', color: C.lav }}>▶</span>
      </span>
    </button>
  );
  const body = !isOpen ? null : (
    <div id={id} style={{ padding: depth === 0 ? '0 14px 14px' : '8px 0 4px 14px' }}>
      {node.split_by
        ? <PerRegistration node={node} open={open} toggle={toggle} {...pass} />
        : node.children
          ? node.children.map(c => (c.children || c.titled          // a period of Other Supporting Documents is a drop-down too
            ? <div key={c.id} style={{ border: '1px solid #EEF0F6', borderRadius: 9, marginTop: 8 }}><Section node={c} depth={depth + 1} open={open} toggle={toggle} {...pass} /></div>
            : <Slot key={c.id} node={c} {...pass} />))
          : <Slot node={node} {...pass} />}
    </div>
  );
  if (depth > 0) return <>{head}{body}</>;
  return <section aria-label={`${node.no}. ${node.label}`} style={{ background: '#fff', border: '1px solid #E4E7EF', borderRadius: 12, marginBottom: 10 }}>{head}{body}</section>;
}

/**
 * A node kept per registration (Payroll → Provident Fund, per PF code — 18 Dec 2026): a drop-down for each of the company's codes recorded
 * in Companies & GSTINs, each with the node's upload options. No code recorded: the options as they are, with a note. Files uploaded
 * before the codes were recorded: in a group of their own (no new uploads there — the server asks for the code).
 */
function PerRegistration({ node, open, toggle, data, ...pass }) {
  const regs = (data.regs && data.regs[node.split_by]) || [];
  const under = u => u.slot === node.id || u.slot.startsWith(`${node.id}.`);
  const loose = data.uploads.filter(u => under(u) && !u.reg_id);
  const slots = (reg, noUpload) => node.children.map(c => <Slot key={c.id} node={c} reg={reg} noUpload={noUpload} data={data} {...pass} />);
  if (!regs.length) {
    return (
      <>
        <p style={{ ...S.small, margin: '2px 0 4px' }}>No {node.label} code is recorded for this company — the files are kept for the company as a whole. To keep them per code, record the codes in Companies &amp; GSTINs (registration type {node.split_by}, with its City).</p>
        {slots(null, false)}
      </>
    );
  }
  const group = (gid, label, n, content, tag) => {
    const on = open.has(gid);
    return (
      <div key={gid} style={{ border: '1px solid #EEF0F6', borderRadius: 9, marginTop: 8 }}>
        <button type="button" aria-expanded={on} onClick={() => toggle(gid)}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
            background: on ? '#F7F6FE' : '#FAFAFD', color: '#485570', fontSize: 13, fontWeight: 600, padding: '10px 12px', borderRadius: 8 }}>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{label}{tag}</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <Badge tone={n ? 'green' : 'grey'}>{n} file{n === 1 ? '' : 's'}</Badge>
            <span aria-hidden="true" style={{ display: 'inline-block', transition: 'transform .15s', transform: on ? 'rotate(90deg)' : 'none', color: C.lav }}>▶</span>
          </span>
        </button>
        {on && <div style={{ padding: '8px 0 4px 14px' }}>{content}</div>}
      </div>
    );
  };
  return (
    <>
      {regs.map(r => group(`${node.id}@${r.id}`, r.label, data.counts[`${node.id}@${r.id}`] || 0, slots(r, !!r.inactive), r.inactive ? <> <Badge tone="grey">inactive</Badge></> : null))}
      {loose.length > 0 && group(`${node.id}@none`, `${node.label} code not chosen (uploaded before the codes were recorded)`, loose.filter(u => u.status === 'active').length, slots(null, true))}
    </>
  );
}

/**
 * One upload option: its button (several files at once) and the files uploaded there. In Other Supporting Documents (node.titled) it
 * is "+ Add Document" instead: type the file name, choose the document, upload — one document at a time. reg: the PF code the option
 * is shown for (Payroll → Provident Fund); noUpload: files only (an inactive code, or files from before the codes were recorded).
 */
function Slot({ node, reg = null, noUpload = false, data, m, sel, where, onUploaded, onDone, setErr }) {
  const input = useRef(null);
  const [busy, setBusy] = useState('');
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [doc, setDoc] = useState(null);
  const [formErr, setFormErr] = useState('');
  const set = m.set.id;
  const files = data.uploads.filter(u => u.slot === node.id && (u.reg_id || '') === (reg ? reg.id : ''));
  const label = `Upload ${node.label}`;
  // where the files went, for the message: the option (Financial Statements) or the month and the option's place in it (Payroll)
  const target = r => (where && r ? `${where} › ${String(r.upload.slot_label).split(' › ').slice(1).join(' › ')}` : node.label);
  const progress = p => setBusy(`Uploading — ${p.total ? Math.round((p.loaded / p.total) * 100) : 0}%`);
  const closeForm = () => { setAdding(false); setTitle(''); setDoc(null); setFormErr(''); };
  const addDocument = async e => {
    e.preventDefault();
    setFormErr(''); setErr('');
    const t = title.replace(/\s+/g, ' ').trim();
    if (t.length < 2) { setFormErr('Type the file name (at least 2 characters).'); return; }
    if (!doc) { setFormErr('Choose the document to upload.'); return; }
    if (doc.size > m.max_upload_mb * 1024 * 1024) { setFormErr(`${doc.name} is larger than ${m.max_upload_mb} MB — not uploaded.`); return; }
    const form = new FormData();
    form.append('entity_id', sel.entity_id); form.append('fy', sel.fy); form.append('slot', node.id); if (reg) form.append('reg', reg.id); form.append('title', t); form.append('file', doc);
    try {
      const r = await api.dmUpload(set, form, progress);
      setBusy(''); closeForm();
      onUploaded(`"${t}" added to ${target(r)}${data.onedrive.ready ? ' — being copied to OneDrive' : ''}.`);
    } catch (x) { setBusy(''); setFormErr(errMsg(x)); }
  };
  const pick = async e => {
    const list = [...(e.target.files || [])];
    e.target.value = '';
    if (!list.length) return;
    setErr('');
    const big = list.filter(f => f.size > m.max_upload_mb * 1024 * 1024);
    if (big.length) { setErr(`${big.map(f => f.name).join(', ')}: larger than ${m.max_upload_mb} MB — not uploaded.`); return; }
    let okCount = 0, last = null;
    const errors = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const form = new FormData();
      form.append('entity_id', sel.entity_id); form.append('fy', sel.fy); form.append('slot', node.id); if (reg) form.append('reg', reg.id); form.append('file', f);
      try {
        last = await api.dmUpload(set, form, p => setBusy(`Uploading ${list.length > 1 ? `${i + 1} of ${list.length} ` : ''}— ${p.total ? Math.round((p.loaded / p.total) * 100) : 0}%`));
        okCount += 1;
      } catch (x) { errors.push(`${f.name}: ${errMsg(x)}`); }
    }
    setBusy('');
    if (errors.length) setErr(errors.join(' · '));
    if (okCount) onUploaded(`${okCount} file${okCount === 1 ? '' : 's'} uploaded to ${target(last)}${data.onedrive.ready ? ' — being copied to OneDrive' : ''}.`);
  };
  const withdraw = async u => {
    const name = u.title || u.original_name;
    const reason = window.prompt(`Why is "${name}" withdrawn? (it is kept and stays listed, greyed; it is left out of the download bundles)`);
    if (!reason) return;
    try { await api.dmWithdraw(set, u.id, { entity_id: sel.entity_id, reason }); onDone(`"${name}" withdrawn.`, true); } catch (x) { setErr(errMsg(x)); }
  };
  const addForm = (
    <form onSubmit={addDocument} aria-label={`Add document: ${node.label}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', width: '100%', background: '#FAFAFD', border: '1px solid #EEF0F6', borderRadius: 9, padding: 12 }}>
      <label style={{ flex: '1 1 260px', minWidth: 0 }}><span style={S.label}>File name *</span>
        <input autoFocus aria-label="File name" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} placeholder="e.g. Bank balance confirmation – HDFC" style={S.input} /></label>
      <label style={{ flex: '1 1 260px', minWidth: 0 }}><span style={S.label}>Document *</span>
        <input type="file" aria-label="Document to upload" accept={ACCEPT} onChange={e => setDoc((e.target.files && e.target.files[0]) || null)} style={{ ...S.input, padding: '0.3rem 0.4rem' }} /></label>
      <div style={{ display: 'flex', gap: 6 }}>
        <Btn kind="primary" type="submit" disabled={!!busy}>{busy || '⬆ Upload'}</Btn>
        <Btn kind="ghost" type="button" disabled={!!busy} onClick={closeForm}>Cancel</Btn>
      </div>
      {formErr && <div role="alert" style={{ width: '100%', color: C.red, fontSize: 12 }}>{formErr}</div>}
      <div style={{ width: '100%', ...S.small }}>PDF, Excel, Word, CSV, images or ZIP · up to {m.max_upload_mb} MB. The file is saved under the name you type (in OneDrive and in the download ZIP).</div>
    </form>
  );
  return (
    <div style={{ borderTop: '1px solid #EEF0F6', padding: '10px 2px 6px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {node.titled
          ? (m.can_upload && !noUpload
            ? (adding ? addForm : <><Btn kind="soft" onClick={() => setAdding(true)}>+ Add Document</Btn><span style={S.small}>Type the file name, then choose the document to upload</span></>)
            : !files.length && <span style={S.muted}>No document added yet.</span>)
          : m.can_upload && !noUpload
            ? <>
              <input ref={input} type="file" multiple hidden onChange={pick} aria-label={`Choose files: ${label}${reg ? ` — ${reg.label}` : ''}`} accept={ACCEPT} />
              <Btn kind="soft" disabled={!!busy} onClick={() => input.current && input.current.click()}>{busy || `⬆ ${label}`}</Btn>
              <span style={S.small}>PDF, Excel, Word, CSV, images or ZIP · up to {m.max_upload_mb} MB each · several files at once</span>
            </>
            : <b style={{ fontSize: 13, color: '#485570' }}>{node.label}</b>}
      </div>
      {files.length > 0 && (
        <div className="c2-scroll" style={{ overflow: 'auto', marginTop: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: '#485570' }}>
            <thead><tr>{[node.titled ? 'Document' : 'File', 'Uploaded', 'OneDrive', ''].map(h => <th key={h} scope="col" style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {files.map(u => {
                const [pl, tone] = PLACE[u.onedrive.status] || [u.onedrive.status, 'grey'];
                const off = u.status !== 'active';
                return (
                  <tr key={u.id} style={{ opacity: off ? 0.55 : 1 }}>
                    <td style={{ ...td, minWidth: 220 }}><b style={{ textDecoration: off ? 'line-through' : 'none' }}>{u.title || u.original_name}</b>{off && <Badge tone="grey">withdrawn</Badge>}
                      <small style={{ display: 'block', color: C.muted }}>{u.title ? `${u.original_name} · ` : ''}{kb(u.size)}{off ? ` · withdrawn by ${u.withdrawn.by} on ${dt(u.withdrawn.at)}: ${u.withdrawn.reason}` : ''}</small></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{u.by}<small style={{ display: 'block', color: C.muted }}>{dtm(u.at)}</small></td>
                    <td style={td}><Badge tone={tone} title={u.onedrive.reason || u.onedrive.path || ''}>{pl}</Badge>
                      {u.onedrive.web_url && <a href={u.onedrive.web_url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 12, marginTop: 3 }}>Open in OneDrive ↗</a>}
                      {u.onedrive.status === 'failed' && <small style={{ display: 'block', color: C.red }}>{String(u.onedrive.reason).slice(0, 90)}</small>}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <Btn small kind="ghost" onClick={() => openFile(u.file_id).catch(x => setErr(errMsg(x)))}>Open</Btn>{' '}
                      {m.can_upload && !off && <Btn small kind="ghost" onClick={() => withdraw(u)}>Withdraw</Btn>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** "Download": everything, or one part, as a ZIP with the OneDrive folders. options: [[id, label, level]] (also used by CompanyDocsPage.js) */
export function DownloadMenu({ options, counts, onDownload, note = 'Withdrawn files are left out. The ZIP has the same folders as OneDrive, and an index of the files.' }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState('all');
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const chosen = options.some(o => o[0] === scope) && (counts[scope] || (scope === 'all' ? counts.all : 0)) > 0 ? scope : 'all';
  const go = async () => { setBusy(true); await onDownload(chosen); setBusy(false); setOpen(false); };
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Btn kind="primary" aria-haspopup="dialog" aria-expanded={open} disabled={!counts.all} onClick={() => setOpen(o => !o)} title={counts.all ? '' : 'Nothing uploaded for this year yet'}>⬇ Download ▾</Btn>
      {open && (
        <div role="dialog" aria-label="Download documents" style={{ position: 'absolute', zIndex: 20, top: 'calc(100% + 6px)', left: 0, width: 330, maxWidth: 'calc(100vw - 32px)', background: '#fff', border: '1px solid #E4E7EF', borderRadius: 12, boxShadow: '0 12px 32px rgba(16,24,40,.16)', padding: 12 }}>
          <div style={{ ...S.label, marginBottom: 8 }}>Download as one ZIP file</div>
          <fieldset style={{ border: 'none', margin: 0, padding: 0, maxHeight: 320, overflow: 'auto' }}>
            <legend style={{ position: 'absolute', left: -9999 }}>What to download</legend>
            {options.map(([id, label, level]) => {
              const n = id === 'all' ? counts.all : counts[id] || 0;
              return (
                <label key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', paddingLeft: 4 + level * 18, fontSize: 13, color: n ? '#1A1D2E' : C.faint, cursor: n ? 'pointer' : 'not-allowed', fontWeight: level ? 400 : 600 }}>
                  <input type="radio" name="c2fs-scope" value={id} checked={chosen === id} disabled={!n} onChange={() => setScope(id)} />
                  <span style={{ flex: 1 }}>{label}</span><span style={{ fontSize: 11 }}>{n}</span>
                </label>
              );
            })}
          </fieldset>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <Btn kind="primary" disabled={busy} onClick={go}>{busy ? 'Preparing…' : 'Download ZIP'}</Btn>
            <Btn kind="ghost" onClick={() => setOpen(false)}>Cancel</Btn>
          </div>
          <p style={{ ...S.small, margin: '8px 0 0' }}>{note}</p>
        </div>
      )}
    </div>
  );
}

function OneDriveLine({ od, company, fy, folder }) {
  const where = `${company ? company.legal_name : 'the company'} / FY ${fy}${folder ? ` / ${folder}` : ''}`;
  if (od.ready) return <Notice tone="lav"><b>OneDrive:</b> {od.simulated ? 'SIMULATED in the demo — ' : 'connected — '}{od.top}. Files are copied into {where} as soon as they are uploaded{od.copy_documents ? '' : ' — automatic copying is switched off in Document Folders → Settings; use "Copy waiting documents" under All documents'}.</Notice>;
  return <Notice>{od.connected ? 'OneDrive is connected, but its folder is not chosen yet' : 'OneDrive is not connected'} in this space — files are kept in the encrypted vault and copied to {where} once it is set up in Document Folders.</Notice>;
}

const th = { ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '8px 10px', whiteSpace: 'nowrap', position: 'static' };
const td = { ...S.td, padding: '7px 10px', borderColor: '#EDF0F6', verticalAlign: 'top' };
