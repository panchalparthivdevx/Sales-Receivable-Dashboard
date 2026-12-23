import React, { useEffect, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn, Modal } from './ui';
import { useNm, d8, ist, daysText, Urg, FormModal, TextF, AreaF, SelF, DateF, Grid, KV, Empty, Loading, errorsOf, urgOf, daysBetween } from './nmUi';
import { Attach } from './nmDocs';

// Notice Management → workspace tabs: Replies & Submissions (draft → review → approve / return → submit → acknowledgement; every draft
// version kept), Extensions (the due date changes only when one is approved; the original stays) and Hearings (any number of them).

/** The effective due date of the notice's reply ('notice') or of one reply ('reply:<id>') — the latest approved extension, else the original */
export function effDue(n, against) {
  const reply = against.startsWith('reply:') ? n.replies.find(r => `reply:${r.id}` === against) : null;
  const orig = reply ? reply.due_date : n.reply_due;
  const ok = n.extensions.filter(x => x.against === against && x.status === 'approved' && x.approved_date).sort((a, b) => String(a.decided_on).localeCompare(String(b.decided_on)) || String(a.created_at).localeCompare(String(b.created_at)));
  return ok.length ? ok[ok.length - 1].approved_date : orig || '';
}
const STATE_TONE = { draft: ['#475467', '#F2F4F7'], in_review: ['#B54708', '#FFFAEB'], returned: ['#C4320A', '#FFF4ED'], approved: ['#6656D6', '#EEEBFD'], submitted: ['#067647', '#ECFDF3'], not_required: ['#475467', '#F2F4F7'] };
export const Pill = ({ tone, children }) => { const [c, bg] = tone || STATE_TONE.draft; return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{children}</span>; };
const againstText = (n, a) => {
  if (a === 'notice') return 'Reply to the notice';
  if (a === 'other') return 'Other';
  const [k, id] = a.split(':');
  if (k === 'hearing') { const h = n.hearings.find(x => x.id === id); return h ? `After hearing #${h.no} (${d8(h.date)})` : 'Hearing'; }
  if (k === 'order') { const o = n.orders.find(x => x.id === id); return o ? `Order ${o.order_no}` : 'Order'; }
  if (k === 'appeal') { const x = n.appeals.find(y => y.id === id); return x ? `Appeal #${x.no} (${x.level})` : 'Appeal'; }
  if (k === 'reply') { const r = n.replies.find(y => y.id === id); return r ? `Reply #${r.no}` : 'Reply'; }
  return a;
};

// ── Replies ───────────────────────────────────────────────────────────────────
function ReplyForm({ d, reply, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const ownOpen = n.replies.some(r => r.against === 'notice' && !['submitted', 'not_required'].includes(r.state));
  const [v, setV] = useState(reply ? { against: reply.against, type: reply.type, due_date: reply.due_date || '', remarks: reply.remarks || '', draft: '', note: '' }
    : { against: ownOpen || n.reply_required === false ? 'other' : 'notice', type: ownOpen ? 'Additional submission' : 'Reply to notice', due_date: '', remarks: '', draft: '', note: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [cur, setCur] = useState(null);
  useEffect(() => { if (reply && reply.draft_v) nm.drafts(n.id, reply.id).then(x => { const t = (x.versions[0] || {}).text || ''; setCur(t); setV(y => ({ ...y, draft: t })); }).catch(() => setCur('')); else setCur(''); }, [reply, n.id]);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const options = [['notice', 'Reply to the notice (due date of the notice)', ownOpen && !(reply && reply.against === 'notice')],
    ...n.hearings.map(h => [`hearing:${h.id}`, `After hearing #${h.no} — ${d8(h.date)}`]), ...n.orders.map(o => [`order:${o.id}`, `Order ${o.order_no} — ${d8(o.order_date)}`]),
    ...n.appeals.map(a => [`appeal:${a.id}`, `Appeal #${a.no} — ${a.level}`]), ['other', 'Other submission']];
  async function save() {
    setBusy(true);
    try {
      const body = { ...v, rev: n.rev };
      if (reply && v.draft === cur) delete body.draft;
      await run(() => nm.sub(n.id, reply ? `replies/${reply.id}` : 'replies', body));
      onClose();
    } catch (e) { setErrs(errorsOf(e)); }
    setBusy(false);
  }
  if (cur === null) return <Modal title="Reply" onClose={onClose}><Loading /></Modal>;
  return (
    <FormModal title={reply ? `Edit reply #${reply.no}` : 'Add Reply'} onClose={onClose} saving={busy} onSave={save} width={900}
      note="This is the text of the reply for the authority. Each save of a changed draft is kept as a new version. Internal comments belong in Internal Discussion.">
      <Grid cols={3}>
        <SelF label="What does it answer?" required value={v.against} onChange={set('against')} options={options} disabled={!!reply} error={errs.against} placeholder={null} />
        <SelF label="Reply Type" required value={v.type} onChange={set('type')} options={meta.constants.reply_types} error={errs.type} />
        {v.against === 'notice'
          ? <KV k="Reply Due Date" v={`${d8(effDue(n, 'notice'))} (the notice's${effDue(n, 'notice') !== n.reply_due ? ', extended' : ''})`} />
          : <DateF label="Reply Due Date" required value={v.due_date} onChange={set('due_date')} error={errs.due_date} />}
      </Grid>
      <div style={{ marginTop: 14 }}>
        <AreaF label={`Draft reply${reply && reply.draft_v ? ` (now version ${reply.draft_v})` : ''}`} value={v.draft} onChange={set('draft')} rows={12} placeholder="Type or paste the draft reply. A draft can also be uploaded as a document (Draft Replies)." />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
          <Btn kind="ghost" small onClick={async () => { try { await nm.ai('draft_reply', { notice_id: n.id }); } catch (e) { setErrs(x => ({ ...x, ai: errMsg(e) })); } }}>Generate Draft Reply (AI)</Btn>
          {errs.ai && <span className="ln-warn" style={{ marginTop: 0 }}>{errs.ai}</span>}
        </div>
      </div>
      <Grid cols={2} style={{ marginTop: 14 }}>
        {reply && <TextF label="What changed in this version" value={v.note} onChange={set('note')} placeholder="e.g. added the reconciliation for March" />}
        <TextF label="Remarks" value={v.remarks} onChange={set('remarks')} />
      </Grid>
    </FormModal>
  );
}
function ReplyStep({ d, reply, step, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const [v, setV] = useState({ note: '', date: meta.today, submitted_date: meta.today, mode: '', ack_no: reply.ack_no || '', arn: reply.arn || '', remarks: '', skip_approval_reason: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const T = { submit_review: 'Submit for review', withdraw_review: 'Take back from review', approve: 'Approve', return: 'Return for correction', submit: 'Record the submission to the authority', ack: 'Record the acknowledgement', not_required: 'Mark as not required', skip: 'Record a submission made without internal approval' };
  const action = step === 'skip' ? 'submit' : step;
  const who = reply.review_level === 2 ? n.people.approver : n.people.reviewer;
  return (
    <FormModal title={`Reply #${reply.no} — ${T[step]}`} onClose={onClose} saving={busy} width={640} saveText={T[step]} danger={step === 'return' || step === 'skip'}
      onSave={async () => { setBusy(true); try { await run(() => nm.sub(n.id, `replies/${reply.id}/do/${action}`, { ...v, rev: n.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note={step === 'submit' || step === 'skip' ? 'Recording the submission does not close the notice — it only stops this reply from being overdue.' : step === 'approve' ? 'Approval is internal; the submission to the authority is recorded separately.' : undefined}>
      {step === 'submit_review' && <p style={{ marginTop: 0, fontSize: 13 }}>It goes to the {n.people.reviewer ? `Reviewer (${d.people[n.people.reviewer] || n.people.reviewer})` : `Final Approver (${d.people[n.people.approver] || '—'})`}.</p>}
      {step === 'approve' && <p style={{ marginTop: 0, fontSize: 13 }}>{reply.review_level === 2 ? 'Final approval' : 'Review'} — named on the notice: {d.people[who] || who || '—'}.</p>}
      {(step === 'submit' || step === 'skip') && (
        <Grid cols={2}>
          <DateF label="Actual Submission Date" required value={v.submitted_date} onChange={set('submitted_date')} error={errs.submitted_date} />
          <SelF label="Submission Mode" required value={v.mode} onChange={set('mode')} options={meta.constants.submission_modes} error={errs.mode} />
          <TextF label="Acknowledgement Number" value={v.ack_no} onChange={set('ack_no')} error={errs.ack_no} />
          <TextF label="ARN / Reference Number" value={v.arn} onChange={x => set('arn')(x.toUpperCase())} />
          <TextF label="Remarks" value={v.remarks} onChange={set('remarks')} style={{ gridColumn: '1 / -1' }} />
          {step === 'skip' && <TextF label="Why was it submitted without internal approval?" required value={v.skip_approval_reason} onChange={set('skip_approval_reason')} style={{ gridColumn: '1 / -1' }} />}
        </Grid>
      )}
      {step === 'ack' && <Grid cols={2}><TextF label="Acknowledgement Number" value={v.ack_no} onChange={set('ack_no')} /><TextF label="ARN / Reference Number" value={v.arn} onChange={x => set('arn')(x.toUpperCase())} /></Grid>}
      {step === 'approve' && <Grid cols={2}><DateF label="Approval Date" value={v.date} onChange={set('date')} /><TextF label="Note (optional)" value={v.note} onChange={set('note')} /></Grid>}
      {['submit_review', 'withdraw_review', 'return', 'not_required'].includes(step) && <AreaF label={step === 'return' ? 'What needs correcting?' : step === 'not_required' ? 'Why is no reply needed?' : 'Note (optional)'} required={step === 'return' || step === 'not_required'} value={v.note} onChange={set('note')} rows={3} />}
    </FormModal>
  );
}
function Versions({ d, reply, onClose }) {
  const [x, setX] = useState(null);
  const [pick, setPick] = useState(0);
  useEffect(() => { nm.drafts(d.notice.id, reply.id).then(setX).catch(() => setX({ versions: [] })); }, [d.notice.id, reply.id]);
  return (
    <Modal title={`Reply #${reply.no} — draft versions`} onClose={onClose} width={900}>
      {!x ? <Loading /> : !x.versions.length ? <Empty>No typed draft yet (a draft may be uploaded under Documents → Draft Replies).</Empty> : (
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 14 }}>
          <div>{x.versions.map((v, i) => <button key={v.v} type="button" className="nm-chip" aria-pressed={pick === i} onClick={() => setPick(i)} style={{ display: 'block', width: '100%', marginBottom: 6, textAlign: 'left', borderRadius: 9 }}>Version {v.v}<span style={{ display: 'block', fontSize: 11, color: C.muted, fontWeight: 400 }}>{v.by} · {ist(v.at)}</span></button>)}</div>
          <div><div className="nm-sub" style={{ marginTop: 0, marginBottom: 6 }}>{x.versions[pick].note}</div><pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.55, background: '#F8F9FC', border: `1px solid ${C.border}`, borderRadius: 10, padding: 12, maxHeight: 460, overflow: 'auto', margin: 0 }}>{x.versions[pick].text}</pre></div>
        </div>
      )}
    </Modal>
  );
}
export function RepliesTab({ d, run, docs, loadDocs, add, setAdd, can }) {
  const { meta } = useNm();
  const n = d.notice;
  const [form, setForm] = useState(add === 'add' ? { reply: null } : null);
  const [step, setStep] = useState(null);
  const [ver, setVer] = useState(null);
  useEffect(() => { if (add === 'add') { setForm({ reply: null }); setAdd(''); } }, [add, setAdd]);
  const chief = ['administrator', 'cfo'].includes(d.role);
  const list = [...n.replies].sort((a, b) => b.no - a.no);
  const done = r => ['submitted', 'not_required'].includes(r.state);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0, maxWidth: 760 }}>Prepare Draft → Submit for Review → Approve / Return → Final Submission → Acknowledgement. A submitted reply stops counting as overdue but does not close the notice; later replies and hearings are tracked on their own.
          {n.reply_required !== false && n.reply_due && <> The notice's reply is due <b>{d8(effDue(n, 'notice'))}</b>{effDue(n, 'notice') !== n.reply_due ? ` (extended from ${d8(n.reply_due)})` : ''}.</>}</div>
        {can.edit && <Btn kind="primary" onClick={() => setForm({ reply: null })}>+ Add Reply</Btn>}
      </div>
      {list.length === 0 && <Empty>No reply yet.{can.edit && ' Click + Add Reply to start the draft.'}</Empty>}
      {list.map(r => {
        const due = r.against === 'notice' ? effDue(n, 'notice') : effDue(n, `reply:${r.id}`);
        const days = due && !done(r) ? daysBetween(meta.today, due) : null;
        const mine = r.prepared_by === d.me;
        const who = r.review_level === 2 ? n.people.approver : n.people.reviewer;
        const canDecide = can.approve && r.state === 'in_review' && !mine && (who === d.me || chief);
        return (
          <div key={r.id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4>Reply #{r.no} — {r.type} <span style={{ fontWeight: 400, color: C.muted, fontSize: 12.5 }}>· {againstText(n, r.against)}</span></h4>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{days !== null && <Urg u={urgOf(days)}>{daysText(days)}</Urg>}<Pill tone={STATE_TONE[r.state]}>{meta.constants.reply_states[r.state]}{r.state === 'in_review' ? ` — with the ${r.review_level === 2 ? 'Final Approver' : 'Reviewer'}` : ''}</Pill></div>
            </div>
            <div className="nm-sum" style={{ marginTop: 10 }}>
              <KV k="Reply Due Date" v={due ? d8(due) : '—'} /><KV k="Prepared By" v={r.prepared_name} /><KV k="Reviewed By" v={r.reviewed_name ? `${r.reviewed_name} · ${ist(r.reviewed_at)}` : ''} />
              <KV k="Approved By" v={r.approved_name} /><KV k="Approval Date" v={d8(r.approval_date)} /><KV k="Submission Date" v={d8(r.submitted_date)} /><KV k="Submission Mode" v={r.mode} />
              <KV k="Acknowledgement No." v={r.ack_no} /><KV k="ARN / Reference" v={r.arn} />
            </div>
            {r.approval_skipped && <div className="ln-warn">Submitted without internal approval — {r.approval_skipped}</div>}
            {r.draft_preview && <div style={{ marginTop: 10, fontSize: 12.5, background: '#F8F9FC', border: `1px solid ${C.line}`, borderRadius: 9, padding: '8px 10px', color: C.text, whiteSpace: 'pre-wrap' }}>{r.draft_preview}{r.draft_preview.length >= 280 ? '…' : ''}</div>}
            {r.remarks && <div className="nm-sub">Remarks: {r.remarks}</div>}
            {(r.log || []).length > 0 && <details style={{ marginTop: 8 }}><summary style={{ cursor: 'pointer', fontSize: 12, color: C.muted }}>Approval trail ({r.log.length})</summary>
              {r.log.map((l, i) => <div key={i} style={{ fontSize: 12, marginTop: 4 }}>{ist(l.at)} · <b>{l.by}</b> — {l.action}{l.note ? `: ${l.note}` : ''}</div>)}</details>}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
              {can.edit && ['draft', 'returned'].includes(r.state) && <><Btn small kind="soft" onClick={() => setForm({ reply: r })}>Edit draft</Btn><Btn small kind="primary" onClick={() => setStep({ r, s: 'submit_review' })}>Submit for review</Btn><Btn small kind="ghost" onClick={() => setStep({ r, s: 'not_required' })}>Not required</Btn></>}
              {r.state === 'in_review' && canDecide && <><Btn small kind="primary" onClick={() => setStep({ r, s: 'approve' })}>Approve</Btn><Btn small kind="danger" onClick={() => setStep({ r, s: 'return' })}>Return for correction</Btn></>}
              {r.state === 'in_review' && !canDecide && <span className="nm-sub" style={{ marginTop: 0 }}>Waiting for {d.people[who] || 'the reviewer'}{mine ? ' (you prepared it — someone else must approve)' : ''}</span>}
              {r.state === 'in_review' && (mine || can.approve) && <Btn small kind="ghost" onClick={() => setStep({ r, s: 'withdraw_review' })}>Take back</Btn>}
              {can.edit && r.state === 'approved' && <Btn small kind="primary" onClick={() => setStep({ r, s: 'submit' })}>Record submission</Btn>}
              {can.edit && chief && ['draft', 'returned', 'in_review'].includes(r.state) && <Btn small kind="ghost" onClick={() => setStep({ r, s: 'skip' })}>Submitted without approval…</Btn>}
              {can.edit && r.state === 'submitted' && <Btn small kind="soft" onClick={() => setStep({ r, s: 'ack' })}>{r.ack_no || r.arn ? 'Change acknowledgement' : 'Record acknowledgement'}</Btn>}
              {r.draft_v > 0 && <Btn small kind="ghost" onClick={() => setVer(r)}>Draft versions ({r.draft_v})</Btn>}
            </div>
            <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'reply', id: r.id }} category={r.state === 'submitted' ? 'd06' : r.state === 'approved' ? 'd05' : 'd04'}
              choices={[['d04', 'Draft reply'], ['d05', 'Approved reply'], ['d06', 'Reply letter (submitted)'], ['d02', 'Supporting document'], ['d07', 'Submission acknowledgement']]} />
          </div>
        );
      })}
      {form && <ReplyForm d={d} reply={form.reply} run={run} onClose={() => setForm(null)} />}
      {step && <ReplyStep d={d} reply={step.r} step={step.s} run={run} onClose={() => setStep(null)} />}
      {ver && <Versions d={d} reply={ver} onClose={() => setVer(null)} />}
    </div>
  );
}

// ── Extensions ────────────────────────────────────────────────────────────────
function ExtForm({ d, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const opts = [...(n.reply_due ? [['notice', `The notice's reply — now due ${d8(effDue(n, 'notice'))}`]] : []), ...n.replies.filter(r => r.against !== 'notice' && r.due_date && !['submitted', 'not_required'].includes(r.state)).map(r => [`reply:${r.id}`, `Reply #${r.no} (${r.type}) — now due ${d8(effDue(n, `reply:${r.id}`))}`])];
  const [v, setV] = useState({ against: opts[0] ? opts[0][0] : '', request_date: meta.today, requested_date: '', reason: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  return (
    <FormModal title="Request Extension" onClose={onClose} saving={busy} onSave={async () => { setBusy(true); try { await run(() => nm.sub(n.id, 'extensions', { ...v, rev: n.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="The due date stays as it is until the department approves the extension (record the decision on the request).">
      {!opts.length ? <Empty>There is no reply due date to extend — enter the notice's Original Reply Due Date (Edit Notice) or a reply's due date first.</Empty> : (
        <Grid cols={2}>
          <SelF label="Extension of" required value={v.against} onChange={set('against')} options={opts} error={errs.against} placeholder={null} style={{ gridColumn: '1 / -1' }} />
          <DateF label="Extension Request Date" required value={v.request_date} onChange={set('request_date')} error={errs.request_date} />
          <DateF label="Requested Extended Date" required value={v.requested_date} onChange={set('requested_date')} error={errs.requested_date} />
          <AreaF label="Reason for Extension" required value={v.reason} onChange={set('reason')} error={errs.reason} rows={3} style={{ gridColumn: '1 / -1' }} />
        </Grid>
      )}
    </FormModal>
  );
}
function ExtDecide({ d, x, onClose, run }) {
  const { meta } = useNm();
  const [v, setV] = useState({ status: 'approved', decided_on: meta.today, approved_date: x.requested_date, approval_ref: '', remarks: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => y => setV(z => ({ ...z, [k]: y }));
  return (
    <FormModal title={`Extension #${x.no} — department's decision`} onClose={onClose} saving={busy} width={640} onSave={async () => { setBusy(true); try { await run(() => nm.sub(d.notice.id, `extensions/${x.id}/decide`, { ...v, rev: d.notice.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note={`Original due date ${d8(x.original_due)} is kept; when approved, the effective due date becomes the approved date.`}>
      <Grid cols={2}>
        <SelF label="Extension Status" required value={v.status} onChange={set('status')} options={[['approved', 'Approved'], ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn']]} error={errs.status} placeholder={null} />
        <DateF label="Decision date" required value={v.decided_on} onChange={set('decided_on')} error={errs.decided_on} />
        {v.status === 'approved' && <DateF label="Approved Extended Date" required value={v.approved_date} onChange={set('approved_date')} error={errs.approved_date} />}
        <TextF label="Approval Reference Number" value={v.approval_ref} onChange={set('approval_ref')} />
        <TextF label="Remarks" value={v.remarks} onChange={set('remarks')} style={{ gridColumn: '1 / -1' }} />
      </Grid>
    </FormModal>
  );
}
const EXT_TONE = { requested: ['#B54708', '#FFFAEB'], approved: ['#067647', '#ECFDF3'], rejected: ['#B42318', '#FEF3F2'], withdrawn: ['#475467', '#F2F4F7'] };
export function ExtensionsTab({ d, run, docs, loadDocs, add, setAdd, can }) {
  const { meta } = useNm();
  const n = d.notice;
  const [form, setForm] = useState(add === 'add');
  const [dec, setDec] = useState(null);
  useEffect(() => { if (add === 'add') { setForm(true); setAdd(''); } }, [add, setAdd]);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0 }}>Original reply due date: <b>{d8(n.reply_due)}</b> · effective now: <b>{d8(effDue(n, 'notice'))}</b>. Every request and decision is kept.</div>
        {can.edit && <Btn kind="primary" onClick={() => setForm(true)}>+ Request Extension</Btn>}
      </div>
      {n.extensions.length === 0 && <Empty>No extension requested.</Empty>}
      {[...n.extensions].sort((a, b) => b.no - a.no).map(x => (
        <div key={x.id} className="nm-rec">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <h4>Extension #{x.no} <span style={{ fontWeight: 400, color: C.muted, fontSize: 12.5 }}>· {againstText(n, x.against)}</span></h4>
            <Pill tone={EXT_TONE[x.status]}>{meta.constants.ext_statuses[x.status]}</Pill>
          </div>
          <div className="nm-sum" style={{ marginTop: 10 }}>
            <KV k="Original Due Date" v={d8(x.original_due)} /><KV k="Request Date" v={d8(x.request_date)} /><KV k="Requested Extended Date" v={d8(x.requested_date)} />
            <KV k="Approved Extended Date" v={d8(x.approved_date)} /><KV k="Decided On" v={d8(x.decided_on)} /><KV k="Approval Ref. No." v={x.approval_ref} />
          </div>
          <div style={{ fontSize: 12.5, marginTop: 8 }}><span style={{ color: C.muted }}>Reason:</span> {x.reason}{x.remarks ? <> · <span style={{ color: C.muted }}>Remarks:</span> {x.remarks}</> : null}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>{can.edit && x.status === 'requested' && <Btn small kind="primary" onClick={() => setDec(x)}>Record decision</Btn>}</div>
          <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'extension', id: x.id }} category="d08" choices={[['d08', 'Extension request / approval letter']]} />
        </div>
      ))}
      {form && <ExtForm d={d} run={run} onClose={() => setForm(false)} />}
      {dec && <ExtDecide d={d} x={dec} run={run} onClose={() => setDec(null)} />}
    </div>
  );
}

// ── Hearings ──────────────────────────────────────────────────────────────────
function HearingForm({ d, h, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const blank = { date: '', time: '', mode: 'Physical', location: '', link: '', officer: '', attendee: '', consultant: n.people.consultant_yes ? n.people.consultant.name : '', docs_required: '', status: 'Scheduled', proceedings: '', outcome: '', next_date: '', next_time: '', next_action: '', next_action_due: '', next_action_done: false };
  const [v, setV] = useState(h ? { ...blank, ...Object.fromEntries(Object.keys(blank).map(k => [k, h[k] ?? blank[k]])) } : blank);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const held = ['Completed', 'Adjourned', 'Rescheduled', 'Missed'].includes(v.status);
  return (
    <FormModal title={h ? `Hearing #${h.no}` : 'Add Hearing'} onClose={onClose} saving={busy} width={920}
      onSave={async () => { setBusy(true); try { await run(() => nm.sub(n.id, h ? `hearings/${h.id}` : 'hearings', { ...v, rev: n.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="When a hearing is completed, adjourned or rescheduled with a Next Hearing Date, the next hearing is added for you (once). Hearings appear on the Dashboard, in Deadlines & Hearings and in the Compliance Calendar.">
      <Grid>
        <DateF label="Hearing Date" required value={v.date} onChange={set('date')} error={errs.date} />
        <TextF label="Hearing Time" type="time" value={v.time} onChange={set('time')} error={errs.time} />
        <SelF label="Hearing Mode" required value={v.mode} onChange={set('mode')} options={meta.constants.hearing_modes} error={errs.mode} placeholder={null} />
        <SelF label="Hearing Status" required value={v.status} onChange={set('status')} options={meta.constants.hearing_statuses} error={errs.status} placeholder={null} />
        {v.mode === 'Virtual' ? <TextF label="Meeting Link" value={v.link} onChange={set('link')} error={errs.link} placeholder="https://…" style={{ gridColumn: 'span 2' }} /> : <TextF label="Hearing Location" value={v.location} onChange={set('location')} style={{ gridColumn: 'span 2' }} />}
        <TextF label="Name of Officer" value={v.officer} onChange={set('officer')} />
        <TextF label="Person Attending" value={v.attendee} onChange={set('attendee')} />
        <TextF label="External Consultant" value={v.consultant} onChange={set('consultant')} />
      </Grid>
      <Grid cols={1} style={{ marginTop: 14 }}>
        <AreaF label="Documents Required" value={v.docs_required} onChange={set('docs_required')} rows={2} />
        {held && <AreaF label="Hearing Proceedings" value={v.proceedings} onChange={set('proceedings')} rows={3} />}
        {held && <AreaF label="Hearing Outcome" value={v.outcome} onChange={set('outcome')} rows={2} />}
      </Grid>
      {held && <Grid style={{ marginTop: 14 }}>
        <DateF label="Next Hearing Date" required={['Adjourned', 'Rescheduled'].includes(v.status)} value={v.next_date} onChange={set('next_date')} error={errs.next_date} />
        <TextF label="Next Hearing Time" type="time" value={v.next_time} onChange={set('next_time')} error={errs.next_time} />
        <TextF label="Next Action Required" value={v.next_action} onChange={set('next_action')} />
        <DateF label="Next Action Due Date" required={!!v.next_action} value={v.next_action_due} onChange={set('next_action_due')} error={errs.next_action_due} />
        {v.next_action && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={!!v.next_action_done} onChange={e => set('next_action_done')(e.target.checked)} /> Next action done</label>}
      </Grid>}
    </FormModal>
  );
}
const H_TONE = { Scheduled: ['#175CD3', '#EFF8FF'], Completed: ['#067647', '#ECFDF3'], Adjourned: ['#B54708', '#FFFAEB'], Rescheduled: ['#B54708', '#FFFAEB'], Cancelled: ['#475467', '#F2F4F7'], Missed: ['#B42318', '#FEF3F2'] };
export function HearingsTab({ d, run, docs, loadDocs, add, setAdd, can }) {
  const { meta } = useNm();
  const n = d.notice;
  const [form, setForm] = useState(add === 'add' ? { h: null } : null);
  useEffect(() => { if (add === 'add') { setForm({ h: null }); setAdd(''); } }, [add, setAdd]);
  const list = [...n.hearings].sort((a, b) => b.date.localeCompare(a.date) || b.no - a.no);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0 }}>{n.hearings.length} hearing{n.hearings.length === 1 ? '' : 's'} recorded — there is no limit.</div>
        {can.edit && <Btn kind="primary" onClick={() => setForm({ h: null })}>+ Add Hearing</Btn>}
      </div>
      {list.length === 0 && <Empty>No hearing yet.</Empty>}
      {list.map(h => {
        const days = h.status === 'Scheduled' ? daysBetween(meta.today, h.date) : null;
        return (
          <div key={h.id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4>Hearing #{h.no} — {d8(h.date)}{h.time ? ` at ${h.time}` : ''} · {h.mode}{h.created_from ? <span style={{ fontWeight: 400, color: C.muted, fontSize: 12 }}> · scheduled from hearing #{(n.hearings.find(x => x.id === h.created_from) || {}).no}</span> : null}</h4>
              <div style={{ display: 'flex', gap: 6 }}>{days !== null && <Urg u={urgOf(days)}>{daysText(days).replace('Due today', 'Today').replace(' left', ' to go')}</Urg>}<Pill tone={H_TONE[h.status]}>{h.status}</Pill></div>
            </div>
            <div className="nm-sum" style={{ marginTop: 10 }}>
              <KV k={h.mode === 'Virtual' ? 'Meeting Link' : 'Location'} v={h.mode === 'Virtual' ? (h.link ? <a href={h.link} target="_blank" rel="noopener noreferrer">{h.link}</a> : '') : h.location} />
              <KV k="Officer" v={h.officer} /><KV k="Person Attending" v={h.attendee} /><KV k="External Consultant" v={h.consultant} />
              <KV k="Next Hearing" v={h.next_date ? `${d8(h.next_date)}${h.next_time ? ` ${h.next_time}` : ''}` : ''} /><KV k="Next Action" v={h.next_action ? `${h.next_action} — by ${d8(h.next_action_due)}${h.next_action_done ? ' (done)' : ''}` : ''} />
            </div>
            {h.docs_required && <div style={{ fontSize: 12.5, marginTop: 8 }}><span style={{ color: C.muted }}>Documents required:</span> {h.docs_required}</div>}
            {h.proceedings && <div style={{ fontSize: 12.5, marginTop: 6, whiteSpace: 'pre-wrap' }}><span style={{ color: C.muted }}>Proceedings:</span> {h.proceedings}</div>}
            {h.outcome && <div style={{ fontSize: 12.5, marginTop: 6 }}><span style={{ color: C.muted }}>Outcome:</span> {h.outcome}</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              {can.edit && <Btn small kind="soft" onClick={() => setForm({ h })}>{h.status === 'Scheduled' ? 'Update / record outcome' : 'Edit'}</Btn>}
              {can.edit && h.next_action && !h.next_action_done && <Btn small kind="ghost" onClick={() => run(() => nm.sub(n.id, `hearings/${h.id}`, { ...h, next_action_done: true, rev: n.rev })).catch(() => {})}>Mark next action done</Btn>}
            </div>
            <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'hearing', id: h.id }} category="d09" choices={[['d09', 'Hearing document'], ['d02', 'Supporting document']]} />
          </div>
        );
      })}
      {form && <HearingForm d={d} h={form.h} run={run} onClose={() => setForm(null)} />}
    </div>
  );
}
