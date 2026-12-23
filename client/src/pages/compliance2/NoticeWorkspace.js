import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn, Drawer } from './ui';
import { Confirm } from './loanUi';
import { useNm, rs, d8, ist, daysText, Urg, CaseStatus, Prio, KV, KIND, KIND_COLOR, FormModal, TextF, AreaF, SelF, DateF, MultiF, Grid, Sec, Loading, Empty, errorsOf, urgOf, exportXlsx } from './nmUi';
import { RepliesTab, ExtensionsTab, HearingsTab } from './nmProceed';
import { OrdersTab, AppealsTab, FinanceTab } from './nmMoney';
import { DocsTab } from './nmDocs';
import { DiscussionTab } from './nmTalk';

// Notice Management → the workspace of one notice: the summary of the brief (section 9) on top, then ten tabs. Every change goes through
// the server (rules, rights, history, audit) and the workspace shows the notice as the server returns it.

export const WTABS = [['overview', 'Overview'], ['replies', 'Replies & Submissions'], ['extensions', 'Extensions'], ['hearings', 'Hearings'], ['orders', 'Orders'], ['appeals', 'Appeals'],
  ['finance', 'Financial Demand & Payments'], ['documents', 'Documents'], ['discussion', 'Internal Discussion'], ['history', 'Activity History']];
const FOCUS_TAB = { reply: 'replies', approval: 'replies', target: 'overview', hearing: 'hearings', follow_up: 'hearings', payment: 'finance', appeal: 'appeals', documents: 'discussion', task: 'discussion', closed: 'overview' };
const ACTION_OPEN = { view: ['overview'], reply: ['replies', 'add'], extension: ['extensions', 'add'], hearing: ['hearings', 'add'], payment: ['finance', 'add'], order: ['orders', 'add'], appeal: ['appeals', 'add'], upload: ['documents', 'add'], history: ['history'] };
export const openFor = (kind, isAction) => (isAction ? ACTION_OPEN[kind] || ['overview'] : [FOCUS_TAB[kind] || 'overview']);

// ── Pop-ups on the notice as a whole ──────────────────────────────────────────
function AssignModal({ d, onClose, run }) {
  const { meta } = useNm();
  const p = d.notice.people;
  const [v, setV] = useState({ assigned_to: p.assigned_to || '', reviewer: p.reviewer || '', approver: p.approver || '', supporting: p.supporting || [], reason: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const users = meta.users.map(u => [u.id, `${u.name}${u.demo ? '' : ` — ${u.role_label}`}`]);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  return (
    <FormModal title={`Assign / Reassign — ${d.notice.notice_no}`} onClose={onClose} saving={busy} onSave={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'assign', { ...v, rev: d.notice.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="The previous and new names, who changed them and the reason are kept in the assignment history.">
      <Grid cols={2}>
        <SelF label="Assigned To" required value={v.assigned_to} onChange={set('assigned_to')} options={users} error={errs.assigned_to} />
        <SelF label="Reviewer" value={v.reviewer} onChange={set('reviewer')} options={users} placeholder="None" error={errs.reviewer} />
        <SelF label="Final Approver" value={v.approver} onChange={set('approver')} options={users} placeholder="None" error={errs.approver} />
        <MultiF label="Supporting Team Members" value={v.supporting} onChange={set('supporting')} options={users} placeholder="None" />
      </Grid>
      <Grid cols={1} style={{ marginTop: 14 }}><TextF label="Reason for the (re)assignment" required value={v.reason} onChange={set('reason')} error={errs.reason} /></Grid>
    </FormModal>
  );
}
function StatusModal({ d, onClose, run }) {
  const { meta } = useNm();
  const [v, setV] = useState({ status: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const list = meta.settings.masters.statuses.filter(s => s.active !== false && !['closed', 'reopened'].includes(s.stage) && s.id !== d.notice.status).sort((a, b) => (a.order || 0) - (b.order || 0));
  return (
    <FormModal title={`Change case status — ${d.notice.notice_no}`} onClose={onClose} saving={busy} width={560} saveText="Change status" onSave={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'status', { ...v, rev: d.notice.rev })); onClose(); } catch (_) { /* shown */ } setBusy(false); }}
      note="The case status moves forward on its own when a reply, extension, hearing, order or appeal is recorded; here you set it by hand. Closed and Reopened are set only with Close / Reopen.">
      <p style={{ margin: '0 0 12px', fontSize: 13 }}>Now: <b>{d.row.status_name}</b></p>
      <Grid cols={1}>
        <SelF label="New status" required value={v.status} onChange={x => setV(y => ({ ...y, status: x }))} options={list.map(s => [s.id, s.name])} />
        <TextF label="Reason" value={v.reason} onChange={x => setV(y => ({ ...y, reason: x }))} />
      </Grid>
    </FormModal>
  );
}
function CloseModal({ d, onClose, run }) {
  const { meta } = useNm();
  const direct = d.can.close_direct;
  const [v, setV] = useState({ date: meta.today, reason_id: '', outcome: '', remarks: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  async function go(confirm) {
    setBusy(true);
    try { await run(() => nm.op(d.notice.id, 'close', { ...v, confirm, rev: d.notice.rev })); onClose(); }
    catch (e) { const r = e.response && e.response.data; if (e.response && e.response.status === 409 && r && r.ask) setAsk(r); else setErrs(errorsOf(e)); }
    setBusy(false);
  }
  return (
    <>
      <FormModal title={`${direct ? 'Close' : 'Request closure of'} ${d.notice.notice_no}`} onClose={onClose} saving={busy} saveText={direct ? 'Close Notice' : 'Request Closure'} onSave={() => go(false)}
        note={direct ? 'A notice is closed only with its final outcome. A closed notice can be reopened later (its history stays).' : 'Your role cannot close notices: this request waits for someone who can (CFO / Administrator), in Tasks & Approvals.'}>
        <Grid cols={2}>
          <DateF label="Closure Date" required value={v.date} onChange={set('date')} error={errs.date} />
          <SelF label="Closure Reason" required value={v.reason_id} onChange={set('reason_id')} error={errs.reason_id} options={meta.settings.masters.closure_reasons.filter(r => r.active !== false).map(r => [r.id, r.name])} />
        </Grid>
        <Grid cols={1} style={{ marginTop: 14 }}>
          <AreaF label="Final Outcome" required value={v.outcome} onChange={set('outcome')} error={errs.outcome} rows={3} placeholder="What was finally decided — e.g. the reply was accepted and the proceedings dropped by order dated …" />
          <TextF label="Remarks" value={v.remarks} onChange={set('remarks')} />
        </Grid>
      </FormModal>
      {ask && <Confirm title="Close anyway?" yes={direct ? 'Close anyway' : 'Request anyway'} danger busy={busy} onNo={() => setAsk(null)} onYes={() => { setAsk(null); go(true); }}>
        <p style={{ marginTop: 0 }}>{ask.error}</p><ul style={{ paddingLeft: 18 }}>{(ask.warnings || []).map(w => <li key={w}>{w}</li>)}</ul>
      </Confirm>}
    </>
  );
}
function ReopenModal({ d, onClose, run }) {
  const { meta } = useNm();
  const [v, setV] = useState({ date: meta.today, reason: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  return (
    <FormModal title={`Reopen ${d.notice.notice_no}`} onClose={onClose} saving={busy} width={560} saveText="Reopen Notice" onSave={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'reopen', { ...v, rev: d.notice.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="The earlier closure stays in the history; reports for past dates still show the notice as closed on those dates.">
      <Grid cols={1}>
        <DateF label="Reopening Date" required value={v.date} onChange={x => setV(y => ({ ...y, date: x }))} error={errs.date} />
        <AreaF label="Reason for reopening" required value={v.reason} onChange={x => setV(y => ({ ...y, reason: x }))} error={errs.reason} rows={3} />
      </Grid>
    </FormModal>
  );
}
function ArchiveModal({ d, onClose, run, un }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <FormModal title={`${un ? 'Take out of the archive' : 'Archive'} — ${d.notice.notice_no}`} onClose={onClose} saving={busy} width={520} saveText={un ? 'Unarchive' : 'Archive'}
      onSave={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'archive', { archive: !un, reason, rev: d.notice.rev })); onClose(); } catch (_) { /* shown */ } setBusy(false); }}
      note={un ? undefined : 'An archived notice is left out of the dashboard and the register (choose "Include archived" to see it); nothing in it is deleted, and reports for past periods still count it.'}>
      <TextF label="Reason" required={!un} value={reason} onChange={setReason} />
    </FormModal>
  );
}
function DeleteModal({ d, onClose, onDeleted }) {
  const { toast } = useNm();
  const [v, setV] = useState({ confirm_no: '', reason: '' });
  const [busy, setBusy] = useState(false);
  return (
    <FormModal title={`Delete ${d.notice.notice_no} permanently`} danger onClose={onClose} saving={busy} width={560} saveText="Delete permanently"
      onSave={async () => { setBusy(true); try { const r = await nm.remove(d.notice.id, v); toast.ok(r.message); onDeleted(); } catch (e) { toast.error(errMsg(e)); } setBusy(false); }}
      note="Only an Administrator may do this. The notice leaves the register and every report; its full record is kept in the audit trail, its documents stay in the vault and its Notice ID is never given again. To keep it visible, close or archive it instead.">
      <Grid cols={1}>
        <TextF label={`Type the Notice ID (${d.notice.notice_no}) to confirm`} required value={v.confirm_no} onChange={x => setV(y => ({ ...y, confirm_no: x }))} />
        <AreaF label="Reason for deleting" required value={v.reason} onChange={x => setV(y => ({ ...y, reason: x }))} rows={2} hint="At least 10 characters — e.g. entered twice by mistake" />
      </Grid>
    </FormModal>
  );
}
function ClosureDecide({ d, run }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const r = d.notice.closure_request;
  const { meta } = useNm();
  const can = d.can.close_direct && r.by_id !== d.me;
  const reason = (meta.settings.masters.closure_reasons.find(x => x.id === r.reason_id) || {}).name || '';
  return (
    <div role="status" style={{ background: '#FFFAEB', border: '1px solid #FEDF89', borderRadius: 12, padding: '12px 14px', marginBottom: 14, fontSize: 13 }}>
      <b>Closure requested</b> by {r.by} on {ist(r.at)} — closure date {d8(r.date)}, {reason}. <i>{r.outcome}</i>
      {(r.warnings || []).length > 0 && <div style={{ color: '#B54708', marginTop: 4 }}>Noted: {r.warnings.join('; ')}</div>}
      {can ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <Btn kind="primary" small disabled={busy} onClick={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'closure-decide', { decision: 'approve', rev: d.notice.rev })); } catch (_) { /* shown */ } setBusy(false); }}>Approve and close</Btn>
          <input className="ln-input" style={{ width: 280, height: 32 }} placeholder="Reason, to reject" value={note} onChange={e => setNote(e.target.value)} aria-label="Reason for rejecting the closure" />
          <Btn kind="danger" small disabled={busy} onClick={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'closure-decide', { decision: 'reject', note, rev: d.notice.rev })); } catch (_) { /* shown */ } setBusy(false); }}>Reject</Btn>
        </div>
      ) : <div className="nm-sub" style={{ marginTop: 6 }}>{r.by_id === d.me ? 'Someone else must approve your request.' : 'Waiting for someone allowed to close notices (CFO / Administrator).'}</div>}
    </div>
  );
}

// ── Overview ──────────────────────────────────────────────────────────────────
function timelineOf(n, meta) {
  const ev = [];
  const push = (date, kind, text, sub) => { if (date) ev.push({ date, kind, text, sub }); };
  push(n.issue_date, 'notice', 'Notice issued', `${n.type_name} · ${n.ref_no}`);
  push(n.received_date, 'notice', 'Notice received', n.mode);
  for (const r of n.replies || []) { if (r.submitted_date) push(r.submitted_date, 'reply', `Reply #${r.no} submitted`, `${r.type} · ${r.mode}${r.ack_no ? ` · Ack ${r.ack_no}` : ''}`); else if (r.approval_date) push(r.approval_date, 'approval', `Reply #${r.no} approved`, `by ${r.approved_name}`); }
  for (const x of n.extensions || []) { push(x.request_date, 'target', `Extension #${x.no} requested`, `to ${d8(x.requested_date)}`); if (x.decided_on) push(x.decided_on, x.status === 'approved' ? 'approval' : 'task', `Extension #${x.no} ${meta.constants.ext_statuses[x.status].toLowerCase()}`, x.status === 'approved' ? `reply now due ${d8(x.approved_date)}` : x.remarks); }
  for (const h of n.hearings || []) push(h.date, 'hearing', `Hearing #${h.no} — ${h.status}`, [h.time, h.mode, h.outcome].filter(Boolean).join(' · '));
  for (const o of n.orders || []) push(o.order_date, 'payment', `Order ${o.order_no}`, `${o.type} · demand ${rs((o.base_paise || 0) / 100)} → ${rs((o.confirmed_paise || 0) / 100)}`);
  for (const a of n.appeals || []) { if (a.filing_date) push(a.filing_date, 'appeal', `Appeal filed — ${a.level}`, a.ref_no); if (a.outcome_date) push(a.outcome_date, 'appeal', `Appeal decided — ${a.outcome}`, a.relief_paise ? `relief ${rs(a.relief_paise / 100)}` : ''); }
  for (const p of n.payments || []) push(p.date, 'payment', `Payment #${p.no} ${p.reversed ? '(reversed)' : ''}`, `${rs(p.amount_paise / 100)} · ${(meta.constants.payment_types[p.type] || {}).label || p.type}`);
  for (const e of n.lifecycle || []) push(e.date, e.type === 'closed' ? 'closed' : 'follow_up', e.type === 'closed' ? 'Notice closed' : 'Notice reopened', e.type === 'closed' ? e.outcome : e.reason);
  return ev.sort((a, b) => a.date.localeCompare(b.date));
}
function OverviewTab({ d, run, setTab }) {
  const { meta } = useNm();
  const n = d.notice, r = d.row, t = d.derived.track;
  const s = meta.settings.masters;
  const name = id => d.people[id] || (meta.users.find(u => u.id === id) || {}).name || (id ? id : '—');
  const extraDefs = meta.constants.extra_fields[n.dept_id] || meta.constants.extra_fields.other;
  const tl = useMemo(() => timelineOf(n, meta), [n, meta]);
  const [ai, setAi] = useState('');
  const closedEv = (n.lifecycle || []).filter(e => e.type === 'closed').slice(-1)[0];
  return (
    <div>
      {n.closure_request && n.closure_request.state === 'pending' && <ClosureDecide d={d} run={run} />}
      {r.flags.closed && closedEv && <div role="status" style={{ background: '#ECFDF3', border: '1px solid #ABEFC6', color: '#067647', borderRadius: 12, padding: '10px 14px', marginBottom: 14, fontSize: 13 }}><b>Closed on {d8(closedEv.date)}</b> by {closedEv.by} — {(s.closure_reasons.find(x => x.id === closedEv.reason_id) || {}).name}. {closedEv.outcome}{closedEv.requested_by ? ` (requested by ${closedEv.requested_by})` : ''}</div>}
      {n.archived && <div role="status" style={{ background: '#F2F4F7', border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 14px', marginBottom: 14, fontSize: 13 }}>Archived on {ist(n.archived.at)} by {n.archived.by} — {n.archived.reason}</div>}
      {n.duplicate_ack && <div className="ln-warn" style={{ marginBottom: 12 }}>Saved although it may duplicate {n.duplicate_ack.of.join(', ')} — {n.duplicate_ack.reason} ({n.duplicate_ack.by})</div>}
      {n.sample && <div className="ln-hint" style={{ marginBottom: 12, color: C.lav }}>Illustrative demo notice — not a real record.</div>}
      <div className="nm-three" style={{ marginBottom: 16 }}>
        <div className="nm-rec" style={{ marginBottom: 0 }}><h4>Separate tracking</h4>
          <div className="nm-sum" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', marginTop: 10 }}>
            <KV k="Case status" v={<CaseStatus row={r} />} /><KV k="Reply" v={t.reply} /><KV k="Hearing" v={t.hearing} /><KV k="Payment" v={t.payment} /><KV k="Appeal" v={t.appeal} /><KV k="Age" v={r.age_days !== null ? `${r.age_days} days since receipt` : '—'} />
          </div>
        </div>
        <div className="nm-rec" style={{ marginBottom: 0, gridColumn: 'span 2' }}><h4>Open actions</h4>
          {d.derived.actions.length === 0 ? <Empty pad={14}>{r.flags.closed ? 'The notice is closed.' : 'Nothing is pending on this notice.'}</Empty> : d.derived.actions.map(a => (
            <button key={a.key} type="button" onClick={() => setTab(openFor(a.kind)[0])} style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 10, alignItems: 'center', width: '100%', border: 'none', borderBottom: `1px solid ${C.line}`, background: 'none', padding: '7px 2px', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
              <Urg u={a.urgency}>{daysText(a.days)}</Urg><span style={{ fontSize: 13 }}>{a.label}</span><span style={{ fontSize: 12, color: C.muted }}>{KIND[a.kind]} · {d8(a.due)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="nm-two">
        <div>
          <Sec>Company and registration</Sec>
          <div className="nm-sum">
            <KV k="Company" v={r.company_name} /><KV k="Department" v={`${r.dept}${r.subdept ? ` › ${r.subdept}` : ''}`} /><KV k={n.reg_label || 'Registration'} v={n.reg_number} /><KV k="State" v={n.state} /><KV k="Branch" v={n.branch} />
            <KV k="Financial Year(s)" v={(n.fys || []).join(', ')} /><KV k="Assessment Year(s)" v={(n.ays || []).join(', ')} /><KV k="Tax period" v={n.period_from || n.period_to ? `${n.period_from || '…'} to ${n.period_to || '…'}` : ''} />
          </div>
          <Sec>Notice</Sec>
          <div className="nm-sum">
            <KV k="Reference No." v={n.ref_no} /><KV k="DIN" v={n.din} /><KV k="ARN / RFN" v={n.arn} /><KV k="Notice Type" v={n.type_name} /><KV k="Form No." v={n.form_no} /><KV k="Act" v={n.act} /><KV k="Section / Rule" v={n.section} />
            <KV k="Issued" v={d8(n.issue_date)} /><KV k="Received" v={d8(n.received_date)} /><KV k="Mode" v={n.mode} /><KV k="Original reply due" v={d8(n.reply_due)} /><KV k="Effective reply due" v={r.reply_due ? d8(r.reply_due) : '—'} /><KV k="Internal target" v={d8(n.internal_target)} />
            <KV k="Reply required" v={n.reply_required === false ? 'No' : 'Yes'} /><KV k="Risk" v={r.risk} /><KV k="Authority" v={n.authority} /><KV k="Officer" v={[n.officer_designation, n.officer_email, n.officer_phone].filter(Boolean).join(' · ')} /><KV k="Jurisdiction" v={n.jurisdiction} />
            {extraDefs.map(([f, l]) => <KV key={f} k={l} v={n.extra && n.extra[f] !== null && n.extra[f] !== undefined ? String(n.extra[f]) : ''} />)}
          </div>
          <div style={{ marginTop: 12 }}><KV k="Subject" v={n.subject} /></div>
          {n.description && <div style={{ marginTop: 10, whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5, color: C.text }}>{n.description}</div>}
          {n.remarks && <div style={{ marginTop: 10 }}><KV k="Remarks" v={n.remarks} /></div>}
          <Sec>Responsibility</Sec>
          <div className="nm-sum">
            <KV k="Responsible Department" v={n.people.resp_dept} /><KV k="Assigned To" v={name(n.people.assigned_to)} /><KV k="Reviewer" v={name(n.people.reviewer)} /><KV k="Final Approver" v={name(n.people.approver)} />
            <KV k="Supporting team" v={(n.people.supporting || []).map(name).join(', ')} /><KV k="External consultant" v={n.people.consultant_yes ? [n.people.consultant.name, n.people.consultant.firm, n.people.consultant.phone, n.people.consultant.email].filter(Boolean).join(' · ') : 'No'} />
            {n.people.consultant_yes && <KV k="Professional fees" v={n.people.consultant.fees ? rs(n.people.consultant.fees / 100) : ''} />}
          </div>
          <div className="nm-sub" style={{ marginTop: 14 }}>Created by {n.created_by} on {ist(n.created_at)} · last changed by {n.modified_by} on {ist(n.modified_at)}</div>
        </div>
        <div>
          <Sec>Lifecycle</Sec>
          {tl.length ? <div className="nm-tl">{tl.map((e, i) => (
            <div key={i} style={{ '--dot': KIND_COLOR[e.kind] || C.lav }}>
              <div style={{ fontSize: 11.5, color: C.muted }}>{d8(e.date)}</div><div style={{ fontSize: 13, fontWeight: 650, color: C.text }}>{e.text}</div>{e.sub && <div style={{ fontSize: 12, color: C.muted }}>{e.sub}</div>}
            </div>))}</div> : <Empty>Nothing yet.</Empty>}
          <Sec>AI notice summary</Sec>
          <div className="nm-rec">
            <div className="nm-sub" style={{ marginTop: 0 }}>A plain-language summary (why the notice was issued, what is asked, amounts, deadlines, next steps) is part of Phase 4 and is not built yet. Nothing is read or generated, and nothing would ever be sent to an authority.</div>
            <Btn kind="ghost" small style={{ marginTop: 8 }} onClick={async () => { try { await nm.ai('summary', { notice_id: n.id }); } catch (e) { setAi(errMsg(e)); } }}>Check AI availability</Btn>
            {ai && <div className="ln-warn" role="status">{ai}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Activity history ──────────────────────────────────────────────────────────
const HKIND = { status: 'Status', assignment: 'Assignment', due: 'Due dates', document: 'Documents', approval: 'Approvals', financial: 'Financial / payments', general: 'Other changes' };
function HistoryTab({ d }) {
  const { meta } = useNm();
  const [h, setH] = useState(null);
  const [err, setErr] = useState('');
  const [kind, setKind] = useState('');
  useEffect(() => { nm.history(d.notice.id).then(setH).catch(e => setErr(errMsg(e))); }, [d.notice.id, d.notice.rev]);
  if (err) return <div className="ln-err">{err}</div>;
  if (!h) return <Loading />;
  const list = h.entries.filter(e => !kind || (e.changes || []).some(c => c.kind === kind));
  const name = id => d.people[id] || (meta.users.find(u => u.id === id) || {}).name || id || '—';
  const flat = () => h.entries.flatMap(e => ((e.changes || []).length ? e.changes : [{ label: e.action, from: '', to: '' }]).map(c => ({ at: ist(e.at), by: e.by, action: e.action, field: c.label, from: c.from, to: c.to, note: e.note || '' })));
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <button type="button" className="nm-chip" aria-pressed={!kind} onClick={() => setKind('')}>All ({h.entries.length})</button>
        {Object.entries(HKIND).map(([k, l]) => <button key={k} type="button" className="nm-chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}
        <span style={{ flex: 1 }} />
        {meta.perm.perms.export && <Btn kind="ghost" small onClick={() => exportXlsx({ title: `Activity history — ${h.notice_no}`, cols: [{ key: 'at', label: 'Date & time (IST)' }, { key: 'by', label: 'By' }, { key: 'action', label: 'Action' }, { key: 'field', label: 'Field' }, { key: 'from', label: 'Previous value' }, { key: 'to', label: 'Updated value' }, { key: 'note', label: 'Note' }], rows: flat(), file: `History ${h.notice_no}` })}>Excel</Btn>}
      </div>
      {list.length === 0 && <Empty>No entries.</Empty>}
      {list.map((e, i) => (
        <div key={i} className="nm-rec">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}><b style={{ fontSize: 13, color: C.navy, textTransform: 'capitalize' }}>{String(e.action).replace(/_/g, ' ')}</b><span className="nm-sub" style={{ marginTop: 0 }}>{ist(e.at)} IST · {e.by}</span></div>
          {(e.changes || []).filter(c => !kind || c.kind === kind).map((c, j) => (
            <div key={j} style={{ fontSize: 12.5, marginTop: 5, display: 'grid', gridTemplateColumns: 'minmax(140px, 220px) 1fr', gap: 8 }}>
              <span style={{ color: C.muted }}>{c.label}</span><span>{c.from ? <><s style={{ color: C.faint }}>{c.from}</s> → </> : ''}<b style={{ fontWeight: 600 }}>{c.to || '(blank)'}</b></span>
            </div>
          ))}
          {e.note && <div style={{ fontSize: 12.5, marginTop: 6, color: C.muted }}>“{e.note}”</div>}
        </div>
      ))}
      <Sec>Assignment history</Sec>
      <table className="nm-table"><thead><tr><th>When</th><th>By</th><th>Assigned To</th><th>Reviewer</th><th>Final Approver</th><th>Reason</th></tr></thead>
        <tbody>{h.assign_log.map((a, i) => <tr key={i}><td>{ist(a.at)}</td><td>{a.by}</td><td>{a.from.assigned_to !== a.to.assigned_to && a.from.assigned_to ? <><s>{name(a.from.assigned_to)}</s> → </> : ''}{name(a.to.assigned_to)}</td><td>{name(a.to.reviewer)}</td><td>{name(a.to.approver)}</td><td>{a.reason}</td></tr>)}</tbody></table>
      <Sec>Status history</Sec>
      <table className="nm-table"><thead><tr><th>Date</th><th>From</th><th>To</th><th>By</th><th>Reason</th></tr></thead>
        <tbody>{h.status_log.map((s, i) => { const nmOf = id => (meta.settings.masters.statuses.find(x => x.id === id) || {}).name || id || '—'; return <tr key={i}><td>{d8(s.date)}</td><td>{nmOf(s.from)}</td><td>{nmOf(s.to)}</td><td>{s.by}</td><td>{s.auto ? `${s.reason} (automatic)` : s.reason}</td></tr>; })}</tbody></table>
      {h.lifecycle.length > 0 && <><Sec>Closure and reopening</Sec>
        <table className="nm-table"><thead><tr><th>Date</th><th>Event</th><th>By</th><th>Details</th></tr></thead>
          <tbody>{h.lifecycle.map((e, i) => <tr key={i}><td>{d8(e.date)}</td><td>{e.type === 'closed' ? 'Closed' : 'Reopened'}</td><td>{e.by}</td><td>{e.type === 'closed' ? e.outcome : e.reason}</td></tr>)}</tbody></table></>}
    </div>
  );
}

export default function NoticeWorkspace({ id, open, onClose, onEdit, onChanged, onDeleted }) {
  const { meta, toast } = useNm();
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState((open && open.tab) || 'overview');
  const [add, setAdd] = useState((open && open.add) || '');
  const [modal, setModal] = useState((open && open.modal) || '');
  const [docs, setDocs] = useState(null);
  const load = useCallback(() => nm.notice(id).then(x => { setD(x); setErr(''); return x; }).catch(e => setErr(errMsg(e))), [id]);
  const loadDocs = useCallback(() => nm.docs(id).then(setDocs).catch(() => setDocs({ documents: [], categories: [], error: true })), [id]);
  useEffect(() => { load(); loadDocs(); }, [load, loadDocs]);
  useEffect(() => { if (open) { setTab(open.tab || 'overview'); setAdd(open.add || ''); setModal(open.modal || ''); } }, [open]);
  /** a change → the notice as the server returns it; register reloaded */
  const run = useCallback(async fn => {
    try { const x = await fn(); if (x && x.notice) setD(x); toast.ok((x && x.message) || 'Saved'); onChanged(); return x; }
    catch (e) { toast.error(errMsg(e)); if (e.response && e.response.status === 409 && e.response.data && e.response.data.current_rev) load(); throw e; }
  }, [toast, onChanged, load]);
  if (err && !d) return <Drawer title="Notice" onClose={onClose} width={1240}><div className="ln-err" role="alert">{err}</div></Drawer>;
  if (!d) return <Drawer title="Notice" onClose={onClose} width={1240}><Loading>Opening the notice…</Loading></Drawer>;
  const n = d.notice, r = d.row, dm = d.derived.demand;
  const counts = { replies: n.replies.length, extensions: n.extensions.length, hearings: n.hearings.length, orders: n.orders.length, appeals: n.appeals.length, finance: n.payments.filter(p => !p.reversed).length, documents: d.docs_count, discussion: d.tasks_open };
  const can = d.can;
  const ctx = { d, run, reload: load, docs, loadDocs, add, setAdd, setTab, can };
  return (
    <Drawer title={`${n.notice_no}${meta.demo ? ' · demo' : ''}`} onClose={onClose} width={1240}>
      <section style={{ background: 'linear-gradient(115deg, #18253F, #28365C)', color: '#fff', borderRadius: 14, padding: '16px 18px', marginBottom: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10.5, color: '#B3BEE0', letterSpacing: 1.4, textTransform: 'uppercase', fontWeight: 650 }}>Notice ID</div>
            <div style={{ fontSize: 22, fontWeight: 800, margin: '4px 0' }}>{n.notice_no}</div>
            <div style={{ fontSize: 13, color: '#C4CCE0' }}>{n.subject}</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {can.edit && <Btn kind="onNavy" small onClick={() => onEdit(n.id)}>Edit Notice</Btn>}
            {can.assign && <Btn kind="onNavy" small onClick={() => setModal('assign')}>Assign / Reassign</Btn>}
            {can.edit && <Btn kind="onNavy" small onClick={() => setModal('status')}>Change Status</Btn>}
            {can.close && !(n.closure_request && n.closure_request.state === 'pending') && <Btn kind="onNavy" small onClick={() => setModal('close')}>{can.close_direct ? 'Close Notice' : 'Request Closure'}</Btn>}
            {can.reopen && <Btn kind="onNavy" small onClick={() => setModal('reopen')}>Reopen</Btn>}
            {can.archive && !n.archived && <Btn kind="onNavy" small onClick={() => setModal('archive')}>Archive</Btn>}
            {n.archived && meta.perm.perms.archive && meta.writable && <Btn kind="onNavy" small onClick={() => setModal('unarchive')}>Unarchive</Btn>}
            {can.delete && <Btn kind="onNavy" small onClick={() => setModal('delete')} style={{ color: '#FECDCA' }}>Delete…</Btn>}
          </div>
        </div>
        <div className="nm-sum" style={{ marginTop: 14, gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
          {[['Company', r.company_name], ['Department', `${r.dept}${r.subdept ? ` › ${r.subdept}` : ''}`], ['Notice Type', r.type], ['Current Status', <CaseStatus key="s" row={r} />], ['Priority', <span key="p" style={{ background: '#fff', borderRadius: 6, padding: '1px 6px' }}><Prio id={r.priority_id} name={r.priority} list={meta.settings.masters.priorities} /></span>],
            ['Responsible Person', r.assigned_name || 'Not assigned'], ['Reply Due Date', r.reply_due ? d8(r.reply_due) : '—'], ['Days Remaining', r.reply_days === null || r.reply_days === undefined ? (r.flags.closed ? 'Closed' : r.track.reply) : <Urg key="u" u={urgOf(r.reply_days)}>{daysText(r.reply_days)}</Urg>],
            ['Original Demand', n.demand_flag === 'yes' ? rs(dm.original) : n.demand_flag === 'unquantified' ? 'Not yet quantified' : 'No demand'], ['Outstanding Demand', rs(dm.outstanding)]].map(([k, v]) => (
            <div key={k} style={{ minWidth: 0 }}><div style={{ fontSize: 10, color: '#AEBAD6', textTransform: 'uppercase', letterSpacing: 0.6, fontWeight: 700 }}>{k}</div><div style={{ fontSize: 13, marginTop: 3, overflowWrap: 'anywhere' }}>{v}</div></div>
          ))}
        </div>
      </section>
      <div className="nm-wtabs" role="tablist" aria-label="Notice workspace">
        {WTABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setAdd(''); }}>{l}{counts[k] ? <span style={{ marginLeft: 5, background: tab === k ? C.lav : C.line, color: tab === k ? '#fff' : C.muted, borderRadius: 999, padding: '0 6px', fontSize: 11 }}>{counts[k]}</span> : null}</button>)}
      </div>
      {tab === 'overview' && <OverviewTab d={d} run={run} setTab={setTab} />}
      {tab === 'replies' && <RepliesTab {...ctx} />}
      {tab === 'extensions' && <ExtensionsTab {...ctx} />}
      {tab === 'hearings' && <HearingsTab {...ctx} />}
      {tab === 'orders' && <OrdersTab {...ctx} />}
      {tab === 'appeals' && <AppealsTab {...ctx} />}
      {tab === 'finance' && <FinanceTab {...ctx} />}
      {tab === 'documents' && <DocsTab {...ctx} />}
      {tab === 'discussion' && <DiscussionTab {...ctx} />}
      {tab === 'history' && <HistoryTab d={d} />}
      {modal === 'assign' && <AssignModal d={d} run={run} onClose={() => setModal('')} />}
      {modal === 'status' && <StatusModal d={d} run={run} onClose={() => setModal('')} />}
      {modal === 'close' && <CloseModal d={d} run={run} onClose={() => setModal('')} />}
      {modal === 'reopen' && <ReopenModal d={d} run={run} onClose={() => setModal('')} />}
      {modal === 'archive' && <ArchiveModal d={d} run={run} onClose={() => setModal('')} />}
      {modal === 'unarchive' && <ArchiveModal d={d} run={run} un onClose={() => setModal('')} />}
      {modal === 'delete' && <DeleteModal d={d} onClose={() => setModal('')} onDeleted={onDeleted} />}
    </Drawer>
  );
}
