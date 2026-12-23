import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { nm, errMsg, setNmAs, getNmAs } from './api';
import { C, Btn, Note } from './ui';
import { Hero, Pills } from './ui2';
import { LoanStyle, useToasts, Confirm } from './loanUi';
import { NmCtx, NmStyle, ist, Loading } from './nmUi';
import { EMPTY_F, isFiltered, FilterBar } from './nmFilters';
import NoticeDashboard from './NoticeDashboard';
import NoticeRegister from './NoticeRegister';
import NoticeForm from './NoticeForm';
import NoticeWorkspace, { openFor } from './NoticeWorkspace';
import NoticeDeadlines from './NoticeDeadlines';
import NoticeTasks from './NoticeTasks';
import NoticeReports from './NoticeReports';
import NoticeSettings from './NoticeSettings';
import NoticeImport from './NoticeImport';
import { NoticeRepository } from './nmDocs';

// Compliance Vr.2.0 → Notice Management (22 Dec 2026): the tab right after Loans. Notices from GST, Income Tax, TDS, PF, ESIC and
// other authorities for every group company — register, workspace (replies, extensions, hearings, orders, appeals, demand and
// payments, documents, discussion, history), deadlines, approvals, 20 reports and the module's settings. Server:
// server/compliance2/notices.js (+ lib/notices.js, noticeMasters.js, noticeReports.js, noticeDocs.js, noticeDemo.js).
// Live and demo spaces never share notices; the demo space holds illustrative notices only.

const SUBS = [['dashboard', 'Dashboard'], ['register', 'Notice Register'], ['deadlines', 'Deadlines & Hearings'], ['tasks', 'Tasks & Approvals'], ['reports', 'Reports'], ['documents', 'Document Repository'], ['settings', 'Settings']];
const read = (k, d) => { try { return sessionStorage.getItem(k) || d; } catch (_) { return d; } };
const write = (k, v) => { try { sessionStorage.setItem(k, v); } catch (_) { /* optional */ } };

function Bell({ stamp, onOpen }) {
  const [x, setX] = useState(null);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const load = useCallback(() => nm.notifications().then(setX).catch(() => setX(null)), []);
  useEffect(() => { load(); const t = setInterval(load, 120000); return () => clearInterval(t); }, [load, stamp]);
  useEffect(() => {
    if (!open) return undefined;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const k = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [open]);
  const unread = (x && x.unread) || 0;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Btn kind="onNavy" onClick={() => { setOpen(o => !o); if (!open && unread) nm.readAll().then(load).catch(() => {}); }} aria-label={`Notifications${unread ? ` — ${unread} unread` : ''}`} aria-expanded={open}>
        🔔{unread ? <span style={{ marginLeft: 6, background: '#F04438', color: '#fff', borderRadius: 999, padding: '0 6px', fontSize: 11, fontWeight: 800 }}>{unread}</span> : null}
      </Btn>
      {open && (
        <div role="dialog" aria-label="Notifications" style={{ position: 'absolute', right: 0, top: '110%', zIndex: 60, width: 380, maxHeight: 420, overflow: 'auto', background: '#fff', color: C.text, border: `1px solid ${C.border}`, borderRadius: 12, boxShadow: '0 16px 36px rgba(16,24,40,0.2)', padding: 8 }}>
          <div style={{ fontSize: 11.5, color: C.muted, padding: '4px 6px 8px' }}>In-app only — nothing is emailed.</div>
          {!x || !x.items.length ? <div style={{ padding: 16, fontSize: 13, color: C.muted, textAlign: 'center' }}>No notification.</div> : x.items.map(i => (
            <button key={i.id} type="button" onClick={() => { setOpen(false); onOpen(i.notice_id); }} style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', borderBottom: `1px solid ${C.line}`, background: i.unread ? '#FAF9FF' : '#fff', padding: '8px 8px', cursor: 'pointer', fontFamily: 'inherit', borderRadius: 6 }}>
              <div style={{ fontSize: 12.5, fontWeight: i.unread ? 700 : 500 }}>{i.label}</div>
              <div style={{ fontSize: 11, color: C.faint, marginTop: 2 }}>{i.notice_no} · {ist(i.at)}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function NoticesTab({ demo, stamp: outer, setLeaveGuard, openNotice, onOpenedNotice }) {
  const [sub, setSubRaw] = useState(() => read('c2_nm_sub', 'dashboard'));
  const [meta, setMeta] = useState(null);
  const [metaErr, setMetaErr] = useState('');
  const [rows, setRows] = useState(null);
  const [rowsErr, setRowsErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [local, setLocal] = useState(0);
  const [f, setF] = useState(EMPTY_F);
  const [quick, setQuick] = useState('');
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState('exclude');
  const [ws, setWs] = useState(null);                  // { id, open: { tab, add, modal } }
  const [form, setForm] = useState(null);              // { id } — id empty for a new notice
  const [importing, setImporting] = useState(false);
  const [leaveAsk, setLeaveAsk] = useState(null);
  const [as, setAs] = useState(() => (demo ? getNmAs() : ''));
  const dirtyRef = useRef(false);
  const t0 = useToasts();
  const tRef = useRef(t0);
  tRef.current = t0;
  const toast = useMemo(() => ({ ok: m => tRef.current.ok(m), error: m => tRef.current.error(m), warn: m => tRef.current.warn(m) }), []);
  const stamp = `${outer || 0}.${local}`;

  const loadMeta = useCallback(() => nm.meta().then(m => { setMeta(m); setMetaErr(''); return m; }).catch(e => { setMetaErr(errMsg(e)); }), []);
  const loadRows = useCallback(() => { setLoading(true); return nm.notices().then(r => { setRows(r.rows); setRowsErr(''); }).catch(e => setRowsErr(errMsg(e))).finally(() => setLoading(false)); }, []);
  useEffect(() => { if (!demo) { setNmAs(''); setAs(''); } }, [demo]);
  useEffect(() => { loadMeta(); loadRows(); }, [loadMeta, loadRows, outer, as]);
  const bump = useCallback(() => { setLocal(n => n + 1); loadRows(); }, [loadRows]);

  // the form's unsaved changes: leaving the tab, the form or the sub-tab asks first
  useEffect(() => {
    if (!setLeaveGuard) return undefined;
    setLeaveGuard(go => { if (!dirtyRef.current) return true; setLeaveAsk({ go }); return false; });
    return () => setLeaveGuard(null);
  }, [setLeaveGuard]);
  const guarded = go => { if (dirtyRef.current) setLeaveAsk({ go }); else go(); };
  const setSub = s => { setSubRaw(s); write('c2_nm_sub', s); window.scrollTo?.(0, 0); };

  const open = useCallback((id, opts = {}) => {
    const [tab, add] = opts.tab ? [opts.tab] : opts.focus ? openFor(opts.focus, false) : ['overview'];
    setWs({ id, open: { tab, add: add || '', modal: opts.modal || '', at: Date.now() } });
  }, []);
  // a click on a notice entry in the Compliance Calendar tab
  useEffect(() => { if (openNotice && openNotice.id) { open(openNotice.id, { focus: openNotice.kind }); if (onOpenedNotice) onOpenedNotice(); } }, [openNotice, open, onOpenedNotice]);
  const onAction = (key, row) => {
    if (key === 'edit') { setForm({ id: row.id }); return; }
    if (['assign', 'close', 'reopen', 'archive', 'unarchive', 'delete', 'status'].includes(key)) { open(row.id, { tab: 'overview', modal: key }); return; }
    const [tab, add] = openFor(key, true);
    setWs({ id: row.id, open: { tab, add: add || '', modal: '', at: Date.now() } });
  };
  const drill = patch => {
    if (!patch) return;
    setF(x => ({ ...(patch.f ? { ...x, ...patch.f } : x) }));
    setQuick(patch.quick || '');
    setSearch('');
    setSub('register');
  };
  const resetAll = () => { setF(EMPTY_F); setQuick(''); setSearch(''); setArchived('exclude'); };
  const ctx = useMemo(() => (meta ? { meta, toast, stamp, bump, reloadMeta: loadMeta } : null), [meta, toast, stamp, bump, loadMeta]);

  const personaPick = demo && meta && meta.demo_as ? (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#C4CCE0' }} title="Demo space only: try Notice Management in another role (the persona chosen at the top of the page still applies when this says Myself)">
      Demo: try a role
      <select className="ln-input" value={as} onChange={e => { setNmAs(e.target.value); setAs(e.target.value); setWs(null); setForm(null); }} style={{ height: 34, minWidth: 200 }} aria-label="Notice Management demo role">
        <option value="">Myself ({meta.perm.label})</option>
        {Object.entries(meta.demo_as).map(([k, l]) => <option key={k} value={k}>{l} (demo)</option>)}
      </select>
    </label>
  ) : null;
  const filtersOn = isFiltered(f) || quick || search || archived !== 'exclude';
  return (
    <div>
      <LoanStyle />
      <NmStyle />
      {t0.view}
      <Hero eyebrow="NOTICE MANAGEMENT" title="Notice Management" sub="Notices from GST, Income Tax, TDS, PF, ESIC and other authorities for every group company — replies, extensions, hearings, orders, appeals, demand and payments, documents and deadlines in one place."
        tag={demo ? 'Demo space · illustrative notices' : 'Live space'} tagSub={demo ? 'Invented notices and amounts — never mixed with live data' : 'No sample notices — only what your team records'}
        right={meta ? <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div title={demo ? 'Invented notices and amounts — never mixed with live data' : 'No sample notices — only what your team records'} style={{ border: '1px solid #7380A455', borderRadius: 8, padding: '7px 11px', fontSize: 12, color: '#E1E7F4', alignSelf: 'center' }}>{demo ? 'Demo space · illustrative notices' : 'Live space'}</div>
          {personaPick}
          <Bell stamp={stamp} onOpen={id => open(id)} />
          {meta.writable && meta.perm.perms.create && <Btn kind="primary" onClick={() => setForm({ id: '' })} style={{ fontSize: 14, padding: '10px 16px' }}>+ Add Notice</Btn>}
        </div> : null} />
      {metaErr && <Note tone="error">{metaErr} <button type="button" className="ln-link" onClick={loadMeta}>Try again</button></Note>}
      {!meta && !metaErr && <Loading>Loading Notice Management…</Loading>}
      {ctx && (
        <NmCtx.Provider value={ctx}>
          {!meta.writable && <Note tone="warn">Read-only access: you can view notices but not change them.</Note>}
          {meta.perm.consultant && <Note tone="info">External consultant view: only the notices you are named on, and only the documents shared with you.</Note>}
          <Pills items={SUBS} value={sub} onChange={s => guarded(() => setSub(s))} label="Notice Management" />
          {['deadlines', 'reports'].includes(sub) && (
            <FilterBar meta={meta} rows={rows || []} f={f} setF={setF} extra={filtersOn ? <Btn kind="ghost" small onClick={resetAll}>Reset all</Btn> : null} compact />
          )}
          {sub === 'dashboard' && <NoticeDashboard rows={rows || []} f={f} setF={setF} onDrill={drill} onOpen={open} />}
          {sub === 'register' && <NoticeRegister rows={rows} loading={loading} error={rowsErr} f={f} setF={setF} quick={quick} setQuick={setQuick} search={search} setSearch={setSearch} archived={archived} setArchived={setArchived}
            onOpen={open} onAction={onAction} onAdd={() => setForm({ id: '' })} onImport={() => setImporting(true)} onReload={loadRows} />}
          {sub === 'deadlines' && <NoticeDeadlines f={f} rows={rows} onOpen={open} />}
          {sub === 'tasks' && <NoticeTasks onOpen={open} />}
          {sub === 'reports' && <NoticeReports f={f} onOpen={open} onDrill={drill} />}
          {sub === 'documents' && <NoticeRepository onOpen={open} />}
          {sub === 'settings' && <NoticeSettings />}
          {ws && <NoticeWorkspace key={ws.id} id={ws.id} open={ws.open} onClose={() => setWs(null)} onEdit={id => setForm({ id })} onChanged={bump}
            onDeleted={() => { setWs(null); bump(); }} />}
          {form && <NoticeForm key={form.id || 'new'} id={form.id} dirtyRef={dirtyRef}
            onClose={() => { dirtyRef.current = false; setForm(null); }}
            onSaved={d => { dirtyRef.current = false; setForm(null); bump(); if (d && d.notice) open(d.notice.id); }} />}
          {importing && <NoticeImport onClose={() => setImporting(false)} onDone={bump} />}
          {leaveAsk && (
            <Confirm title="Discard unsaved changes?" yes="Discard and leave" no="Keep editing" danger onNo={() => setLeaveAsk(null)}
              onYes={() => { const go = leaveAsk.go; setLeaveAsk(null); dirtyRef.current = false; setForm(null); go(); }}>
              The notice form has changes that are not saved yet. Leaving now discards them.
            </Confirm>
          )}
        </NmCtx.Provider>
      )}
    </div>
  );
}
