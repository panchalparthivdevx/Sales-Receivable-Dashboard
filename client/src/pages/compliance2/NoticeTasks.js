import React, { useCallback, useEffect, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { useNm, d8, ist, daysText, daysBetween, Urg, urgOf, FormModal, TextF, AreaF, Grid, Empty, Loading, errorsOf } from './nmUi';
import { TaskCard } from './nmTalk';

// Notice Management → Tasks & Approvals: replies waiting for review / final approval, closure requests waiting for someone allowed to
// close notices, and the internal tasks (mine or everybody's). Deciding here is the same as deciding inside the notice.

function Decide({ item, kind, onClose, onDone }) {
  const { toast } = useNm();
  const [v, setV] = useState({ note: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const approve = kind === 'approve' || kind === 'close_ok';
  return (
    <FormModal title={`${item.notice_no} — ${kind === 'approve' ? `approve reply #${item.reply_no}` : kind === 'return' ? `return reply #${item.reply_no} for changes` : kind === 'close_ok' ? 'approve the closure' : 'reject the closure'}`}
      danger={!approve} saveText={kind === 'approve' ? 'Approve' : kind === 'return' ? 'Return for changes' : kind === 'close_ok' ? 'Approve and close' : 'Reject closure'} onClose={onClose} saving={busy} width={620}
      onSave={async () => {
        setBusy(true);
        try {
          const r = kind === 'approve' || kind === 'return' ? await nm.sub(item.notice_id, `replies/${item.reply_id}/do/${kind}`, { note: v.note })
            : await nm.op(item.notice_id, 'closure-decide', { decision: kind === 'close_ok' ? 'approve' : 'reject', note: v.note });
          toast.ok(r.message || 'Done'); onDone(); onClose();
        } catch (e) { setErrs(errorsOf(e)); toast.error(errMsg(e)); }
        setBusy(false);
      }}
      note={kind === 'approve' && item.level === 'Review' ? 'If a Final Approver is named on the notice, the reply goes to them next.' : kind === 'close_ok' ? 'The notice is closed with the outcome given in the request; it can be reopened later.' : undefined}>
      {item.outcome && <div className="nm-rec" style={{ background: '#FAFAFE' }}><div className="nm-k">Outcome given</div><div style={{ fontSize: 13, whiteSpace: 'pre-wrap', marginTop: 4 }}>{item.outcome}</div></div>}
      <Grid cols={2}>
        {kind === 'return' || kind === 'close_no' ? <AreaF label="What should change" required value={v.note} onChange={x => setV(y => ({ ...y, note: x }))} rows={3} error={errs.note} style={{ gridColumn: '1 / -1' }} />
          : <TextF label="Note" value={v.note} onChange={x => setV(y => ({ ...y, note: x }))} style={{ gridColumn: '1 / -1' }} />}
      </Grid>
    </FormModal>
  );
}

export default function NoticeTasks({ onOpen }) {
  const { meta, toast, stamp, bump } = useNm();
  const [ap, setAp] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [err, setErr] = useState('');
  const [whose, setWhose] = useState('mine');
  const [state, setState] = useState('open');
  const [act, setAct] = useState(null);
  const load = useCallback(() => {
    setErr('');
    Promise.all([nm.approvals(), nm.tasks()]).then(([a, t]) => { setAp(a); setTasks(t.tasks); }).catch(e => setErr(errMsg(e)));
  }, []);
  useEffect(() => { load(); }, [load, stamp]);
  const setTask = async (t, status) => { try { await nm.setTask(t.id, { status }); toast.ok('Task updated'); load(); if (bump) bump(); } catch (e) { toast.error(errMsg(e)); } };
  if (err) return <section className="nm-card"><div className="ln-err">{err}</div></section>;
  if (!ap || !tasks) return <section className="nm-card"><Loading /></section>;
  const shown = tasks.filter(t => (whose === 'all' || t.assignee === meta.me || t.created_by_id === meta.me) && (state === 'all' || t.status === state));
  const myReplies = ap.replies.filter(r => r.can_decide);
  const others = ap.replies.filter(r => !r.can_decide);
  return (
    <div className="nm-two" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)' }}>
      <section className="nm-card">
        <h3 className="nm-h">Approvals</h3>
        <div className="nm-sub">Replies wait here after “Send for review”. Nobody approves a reply they prepared; administrators and the CFO may decide any.</div>
        <h4 style={{ margin: '16px 0 8px', fontSize: 13 }}>Waiting for you ({myReplies.length})</h4>
        {myReplies.length === 0 && <Empty pad={14}>No reply is waiting for your decision.</Empty>}
        {myReplies.map(r => <ReplyItem key={`${r.notice_id}-${r.reply_id}`} r={r} onOpen={onOpen} actions={meta.writable && <><Btn small kind="primary" onClick={() => setAct({ item: r, kind: 'approve' })}>Approve</Btn><Btn small kind="ghost" onClick={() => setAct({ item: r, kind: 'return' })}>Return</Btn></>} />)}
        {others.length > 0 && <><h4 style={{ margin: '16px 0 8px', fontSize: 13 }}>Waiting for others ({others.length})</h4>{others.map(r => <ReplyItem key={`${r.notice_id}-${r.reply_id}`} r={r} onOpen={onOpen} />)}</>}
        <h4 style={{ margin: '18px 0 8px', fontSize: 13 }}>Closure requests ({ap.closures.length})</h4>
        {ap.closures.length === 0 && <Empty pad={14}>No closure request is pending.</Empty>}
        {ap.closures.map(cl => (
          <div key={cl.notice_id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div><button type="button" className="ln-link" onClick={() => onOpen(cl.notice_id, { tab: 'overview' })}>{cl.notice_no}</button> <span style={{ color: C.muted, fontSize: 12 }}>· {cl.company} · {cl.dept}</span></div>
              <span style={{ fontSize: 12, color: C.muted }}>Asked by {cl.by} · {ist(cl.at)}</span>
            </div>
            <div style={{ fontSize: 12.5, marginTop: 6 }}><b>{cl.reason}</b> — closing on {d8(cl.date)}</div>
            <div style={{ fontSize: 12.5, marginTop: 4, whiteSpace: 'pre-wrap' }}>{cl.outcome}</div>
            {(cl.warnings || []).length > 0 && <div className="ln-hint" style={{ color: '#B54708' }}>{cl.warnings.join(' · ')}</div>}
            {cl.can_decide && meta.writable ? <div style={{ display: 'flex', gap: 6, marginTop: 8 }}><Btn small kind="primary" onClick={() => setAct({ item: cl, kind: 'close_ok' })}>Approve closure</Btn><Btn small kind="ghost" onClick={() => setAct({ item: cl, kind: 'close_no' })}>Reject</Btn></div>
              : <div className="ln-hint">{cl.by_id === meta.me ? 'You asked for it — someone else decides.' : 'Your role cannot close notices.'}</div>}
          </div>
        ))}
      </section>
      <section className="nm-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <h3 className="nm-h">Tasks</h3>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {[['mine', 'Mine'], ['all', 'Everyone']].map(([k, l]) => <button key={k} type="button" className="nm-chip" aria-pressed={whose === k} onClick={() => setWhose(k)}>{l}</button>)}
            <span style={{ width: 6 }} />
            {[['open', 'Open'], ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All']].map(([k, l]) => <button key={k} type="button" className="nm-chip" aria-pressed={state === k} onClick={() => setState(k)}>{l}</button>)}
          </div>
        </div>
        <div className="nm-sub" style={{ marginBottom: 10 }}>Add a task from a notice → Internal Discussion. Open tasks with a deadline also show in Deadlines &amp; Hearings.</div>
        {shown.length === 0 ? <Empty pad={16}>No task here.</Empty> : shown.map(t => <TaskCard key={t.id} t={t} meta={meta} onSet={setTask} showNotice onOpen={id => onOpen(id, { tab: 'discussion' })} />)}
      </section>
      {act && <Decide item={act.item} kind={act.kind} onClose={() => setAct(null)} onDone={() => { load(); if (bump) bump(); }} />}
    </div>
  );
}

function ReplyItem({ r, onOpen, actions }) {
  const { meta } = useNm();
  const days = r.due ? daysBetween(meta.today, r.due) : null;
  const u = urgOf(days);
  return (
    <div className="nm-rec">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div><button type="button" className="ln-link" onClick={() => onOpen(r.notice_id, { tab: 'replies' })}>{r.notice_no}</button> <span style={{ color: C.muted, fontSize: 12 }}>· {r.company} · {r.dept}</span></div>
        {r.due ? <Urg u={u}>Due {d8(r.due)} · {daysText(days)}</Urg> : null}
      </div>
      <div style={{ fontSize: 12.5, marginTop: 6 }}>Reply #{r.reply_no} · {r.type} — <b>{r.level}</b> · waiting on {r.waiting_on_name || '—'} · prepared by {r.prepared_name || '—'}{r.since ? ` · sent ${ist(r.since)}` : ''}</div>
      {actions && <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>{actions}</div>}
    </div>
  );
}
