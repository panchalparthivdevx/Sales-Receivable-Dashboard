import React, { useCallback, useEffect, useRef, useState } from 'react';
import { nm, errMsg, nmOpenDoc } from './api';
import { C, Btn } from './ui';
import { useNm, d8, ist, daysText, FormModal, TextF, AreaF, SelF, DateF, MultiF, Grid, Empty, Loading, errorsOf } from './nmUi';
import { Pill } from './nmProceed';

// Notice Management → workspace → Internal Discussion: comments, internal instructions, requests for information and consultant
// discussion, with @mentions (the person gets an in-app notification) and files; plus the notice's tasks. Nothing here is ever sent
// to a government authority — replies to the authority are kept in Replies & Submissions.

const KIND_TONE = { comment: ['#475467', '#F2F4F7'], instruction: ['#5543B2', '#EEEBFD'], info_request: ['#B54708', '#FFFAEB'], consultant: ['#0E7090', '#ECFDFF'] };
const TASK_STATE = { open: ['Open', '#175CD3', '#EFF8FF'], done: ['Done', '#067647', '#ECFDF3'], cancelled: ['Cancelled', '#475467', '#F2F4F7'] };

export function TaskForm({ d, onClose, onDone }) {
  const { meta, toast } = useNm();
  const n = d.notice;
  const [v, setV] = useState({ kind: 'task', title: '', details: '', assignee: n.people.assigned_to || '', due_date: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  return (
    <FormModal title={`New task — ${n.notice_no}`} onClose={onClose} saving={busy} width={720}
      onSave={async () => { setBusy(true); try { await nm.addTask(n.id, v); toast.ok('Task added — the person sees it in Tasks & Approvals'); onDone(); onClose(); } catch (e) { setErrs(errorsOf(e)); toast.error(errMsg(e)); } setBusy(false); }}>
      <Grid cols={2}>
        <SelF label="Kind" value={v.kind} onChange={set('kind')} options={Object.entries(meta.constants.task_kinds)} placeholder={null} />
        <SelF label="For" required value={v.assignee} onChange={set('assignee')} options={meta.users.map(u => [u.id, u.name])} error={errs.assignee} />
        <TextF label="Task" required value={v.title} onChange={set('title')} error={errs.title} style={{ gridColumn: '1 / -1' }} />
        <AreaF label="Details" value={v.details} onChange={set('details')} rows={3} style={{ gridColumn: '1 / -1' }} />
        <DateF label="Deadline" value={v.due_date} onChange={set('due_date')} error={errs.due_date} />
      </Grid>
    </FormModal>
  );
}

export function DiscussionTab({ d, docs, loadDocs }) {
  const { meta, toast } = useNm();
  const n = d.notice;
  const [talk, setTalk] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [err, setErr] = useState('');
  const [v, setV] = useState({ kind: meta.perm.consultant ? 'consultant' : 'comment', text: '', mentions: [] });
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState('');
  const [taskOpen, setTaskOpen] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const fileIn = useRef(null);
  const load = useCallback(() => {
    nm.comments(n.id).then(setTalk).catch(e => setErr(errMsg(e)));
    nm.tasks().then(x => setTasks(x.tasks.filter(t => t.notice_id === n.id))).catch(() => setTasks([]));
  }, [n.id]);
  useEffect(() => { load(); }, [load, n.rev]);
  const canTalk = meta.writable && !['internal_auditor', 'view_only'].includes(meta.perm.role);
  const canTask = meta.writable && (meta.perm.perms.edit || meta.perm.consultant) && !(d.row.flags && d.row.flags.closed);
  const kinds = talk ? Object.entries(talk.kinds).filter(([k]) => !meta.perm.consultant || k === 'consultant') : [];
  const people = meta.users.map(u => [u.id, u.name]);
  const docsById = new Map(((docs && docs.documents) || []).map(x => [x.id, x]));
  async function post() {
    if (v.text.trim().length < 2) { toast.error('Write the comment'); return; }
    setBusy(true);
    try {
      const r = await nm.comment(n.id, v);
      let failed = 0;
      for (const f of files) {
        const form = new FormData();
        form.append('file', f); form.append('category', v.kind === 'consultant' ? 'd13' : 'd03'); form.append('name', f.name.replace(/\.[^.]+$/, ''));
        form.append('link_kind', 'comment'); form.append('link_id', r.comment.id);
        try { await nm.upload(n.id, form); } catch (e) { failed += 1; toast.error(`${f.name}: ${errMsg(e)}`); }
      }
      if (files.length) loadDocs();
      toast.ok(failed ? 'Comment added; some files were not uploaded' : 'Comment added');
      setV(x => ({ ...x, text: '', mentions: [] })); setFiles([]); load();
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  }
  async function setTask(t, status) {
    try { await nm.setTask(t.id, { status }); toast.ok(`Task ${status === 'done' ? 'done' : status === 'cancelled' ? 'cancelled' : 'reopened'}`); load(); } catch (e) { toast.error(errMsg(e)); }
  }
  const commentDocs = id => ((docs && docs.documents) || []).filter(x => x.link && x.link.kind === 'comment' && x.link.id === id);
  if (err) return <div className="ln-err">{err}</div>;
  if (!talk) return <Loading />;
  const shown = talk.comments.filter(c => !kind || c.kind === kind);
  const openTasks = (tasks || []).filter(t => t.status === 'open');
  const otherTasks = (tasks || []).filter(t => t.status !== 'open');
  return (
    <div className="nm-two" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)' }}>
      <section>
        <div role="note" style={{ background: '#FFFAEB', border: '1px solid #FEDF89', color: '#7A2E0E', borderRadius: 10, padding: '9px 12px', fontSize: 12.5, marginBottom: 12 }}>
          <b>Internal only.</b> Comments here are for the team (and the consultant, for consultant discussion) and are <b>never sent to any authority</b>. The reply filed with the authority is kept in <i>Replies &amp; Submissions</i>.
        </div>
        {canTalk && (
          <div className="nm-rec" style={{ background: '#FBFAFF' }}>
            <Grid cols={2}>
              <SelF label="Type" value={v.kind} onChange={x => setV(y => ({ ...y, kind: x }))} options={kinds} placeholder={null} />
              <MultiF label="Mention (they are notified in the app)" value={v.mentions} onChange={x => setV(y => ({ ...y, mentions: x }))} options={people} placeholder="Nobody" />
              <AreaF label="Comment" required value={v.text} onChange={x => setV(y => ({ ...y, text: x }))} rows={3} style={{ gridColumn: '1 / -1' }} placeholder="Write an internal comment, an instruction or a request for information" />
            </Grid>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {d.can.upload && <button type="button" className="ln-link" onClick={() => fileIn.current && fileIn.current.click()}>📎 Attach files</button>}
                <input ref={fileIn} type="file" multiple hidden onChange={e => { setFiles(f => [...f, ...e.target.files]); e.target.value = ''; }} />
                {files.map(f => <span key={`${f.name}-${f.size}`} className="nm-chip" style={{ padding: '2px 8px', cursor: 'default' }}>{f.name} <button type="button" className="ln-link danger" aria-label={`Remove ${f.name}`} onClick={() => setFiles(x => x.filter(y => y !== f))}>✕</button></span>)}
              </div>
              <Btn kind="primary" disabled={busy} onClick={post}>{busy ? 'Posting…' : 'Post comment'}</Btn>
            </div>
          </div>
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
          <button type="button" className="nm-chip" aria-pressed={!kind} onClick={() => setKind('')}>All ({talk.comments.length})</button>
          {Object.entries(talk.kinds).map(([k, l]) => <button key={k} type="button" className="nm-chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{l} ({talk.comments.filter(c => c.kind === k).length})</button>)}
        </div>
        {shown.length === 0 && <Empty>No comment yet.</Empty>}
        {shown.map(c => (
          <div key={c.id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12.5 }}><b>{c.by}</b> <span style={{ color: C.faint }}>· {ist(c.at)}</span></span>
              <Pill tone={KIND_TONE[c.kind]}>{talk.kinds[c.kind] || c.kind}</Pill>
            </div>
            <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginTop: 6, lineHeight: 1.5 }}>{c.text}</div>
            {(c.mentions || []).length > 0 && <div style={{ fontSize: 11.5, color: C.lav, marginTop: 4 }}>{c.mentions.map(id => `@${(meta.users.find(u => u.id === id) || {}).name || d.people[id] || id}`).join('  ')}</div>}
            {[...commentDocs(c.id), ...(c.doc_ids || []).map(id => docsById.get(id)).filter(Boolean)].map(x => (
              <button key={x.id} type="button" className="nm-chip" style={{ padding: '2px 8px', marginTop: 6, marginRight: 6 }} onClick={() => nmOpenDoc(n.id, x.id, x.current.v).catch(e => toast.error(errMsg(e)))}>📄 {x.name}</button>
            ))}
          </div>
        ))}
      </section>
      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <h3 className="nm-h">Tasks on this notice</h3>
          {canTask && <Btn small kind="primary" onClick={() => setTaskOpen(true)}>+ Task</Btn>}
        </div>
        {!tasks ? <Loading /> : openTasks.length === 0 ? <Empty pad={16}>No open task.</Empty> : openTasks.map(t => <TaskCard key={t.id} t={t} meta={meta} onSet={setTask} />)}
        {otherTasks.length > 0 && <button type="button" className="ln-link" onClick={() => setShowDone(s => !s)} style={{ fontSize: 12, marginTop: 6 }}>{showDone ? 'Hide' : 'Show'} done / cancelled ({otherTasks.length})</button>}
        {showDone && otherTasks.map(t => <TaskCard key={t.id} t={t} meta={meta} onSet={setTask} />)}
      </section>
      {taskOpen && <TaskForm d={d} onClose={() => setTaskOpen(false)} onDone={load} />}
    </div>
  );
}

export function TaskCard({ t, meta, onSet, showNotice, onOpen }) {
  const [l, c, bg] = TASK_STATE[t.status] || TASK_STATE.open;
  const mine = t.assignee === meta.me || t.created_by_id === meta.me || meta.perm.perms.edit;
  return (
    <div className="nm-rec" style={{ padding: '10px 12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 650, fontSize: 13 }}>{t.title}</div>
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2 }}>
            {showNotice && <><button type="button" className="ln-link" onClick={() => onOpen(t.notice_id)}>{t.notice_no}</button> · {t.company} · </>}
            {meta.constants.task_kinds[t.kind] || 'Task'} · for {t.assignee_name}{t.due_date ? ` · by ${d8(t.due_date)}` : ''}{t.status === 'open' && t.days !== null && t.days !== undefined ? ` (${daysText(t.days)})` : ''}
          </div>
        </div>
        <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: t.status === 'open' && t.days !== null && t.days < 0 ? '#B42318' : c, background: t.status === 'open' && t.days !== null && t.days < 0 ? '#FEF3F2' : bg, whiteSpace: 'nowrap' }}>{t.status === 'open' && t.days !== null && t.days < 0 ? 'Overdue' : l}</span>
      </div>
      {t.details && <div style={{ fontSize: 12.5, marginTop: 6, whiteSpace: 'pre-wrap' }}>{t.details}</div>}
      <div style={{ fontSize: 11, color: C.faint, marginTop: 4 }}>Added by {t.created_by} · {ist(t.created_at)}{t.note ? ` · note: ${t.note}` : ''}</div>
      {meta.writable && mine && <div style={{ display: 'flex', gap: 10, marginTop: 6, fontSize: 12 }}>
        {t.status === 'open' ? <><button type="button" className="ln-link" onClick={() => onSet(t, 'done')}>Mark done</button><button type="button" className="ln-link danger" onClick={() => onSet(t, 'cancelled')}>Cancel</button></>
          : <button type="button" className="ln-link" onClick={() => onSet(t, 'open')}>Reopen</button>}
      </div>}
    </div>
  );
}
