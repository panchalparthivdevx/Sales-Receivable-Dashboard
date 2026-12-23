import React, { useEffect, useMemo, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn } from './ui';
import { useNm, rs, d8, ist, TextF, SelF, MoneyF, MultiF, Grid, Sec, Empty, Loading, exportXlsx } from './nmUi';

// Notice Management → Settings: the module's masters (departments, types, acts & sections, priorities, statuses, consultants, document
// folders, demand heads, closure reasons, email templates), the approval hierarchy, reminders and escalation, Notice ID numbering,
// roles and permissions, the reminder history and the state of the integrations. Records are never deleted — deactivated ones stay
// on the notices that use them. Only a Notice Management Administrator changes these (consultants: anyone who may assign).

const MASTER_LABEL = { departments: 'Departments', subdepts: 'Sub-Departments (Other)', notice_types: 'Notice Types', acts: 'Acts & Sections', priorities: 'Priority Levels', risks: 'Risk Classifications', statuses: 'Notice Statuses',
  consultants: 'Consultants', doc_categories: 'Document Categories', demand_heads: 'Demand Heads', closure_reasons: 'Closure Reasons', email_templates: 'Email Templates' };
const FIELD_LABEL = { code: 'Code', reg_label: 'Registration label', reg_source: 'Registration from', reg_types: 'Registration types', appeal_levels: 'Appeal levels (one per line)', demand_format: 'Demand format', uses_ay: 'Uses AY',
  dept: 'Department', form_no: 'Form No.', sections: 'Sections / Rules (one per line)', color: 'Colour', stage: 'Lifecycle stage', firm: 'Firm', phone: 'Phone', email: 'Email', fees: 'Fees', user_id: 'Login (portal user)', notes: 'Notes',
  format: 'Format', subject: 'Subject', body: 'Body' };
const ENUM_LABEL = { registration: 'Registration master', pan: 'Company PAN', cin: 'Company CIN', free: 'Typed on the notice', '': 'As the department', gst: 'GST (IGST / CGST / SGST / Cess)', other: 'Other departments', new: 'New', open: 'Open', closed: 'Closed', reopened: 'Reopened' };
const SECTIONS = [...Object.keys(MASTER_LABEL).map(k => [`m:${k}`, MASTER_LABEL[k], 'Masters']), ['approval', 'Approval Hierarchy', 'Workflow'], ['reminders', 'Reminders', 'Workflow'], ['escalation', 'Escalation Matrix', 'Workflow'],
  ['numbering', 'Notice ID Numbering', 'Workflow'], ['roles', 'Roles & Permissions', 'Access'], ['history', 'Reminder History', 'Records'], ['integrations', 'Integrations & AI', 'Records']];

function MasterEditor({ name, canEdit }) {
  const { meta, toast, reloadMeta } = useNm();
  const spec = meta.constants.master_fields[name] || {};
  const [rows, setRows] = useState(() => (meta.settings.masters[name] || []).map(r => ({ ...r })));
  const [scope, setScope] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setRows((meta.settings.masters[name] || []).map(r => ({ ...r }))); setDirty(false); setScope(''); }, [name, meta.settings.masters]);
  const depts = meta.settings.masters.departments;
  const scoped = spec.dept ? 'dept' : name === 'demand_heads' ? 'format' : '';
  const shown = rows.map((r, i) => [r, i]).filter(([r]) => !scope || r[scoped] === scope);
  const upd = (i, k, v) => { setRows(l => l.map((r, j) => (j === i ? { ...r, [k]: v } : r))); setDirty(true); };
  const add = () => { setRows(l => [...l, { _new: Math.random().toString(36).slice(2), name: '', active: true, order: l.length + 1, ...(scoped ? { [scoped]: scope || (scoped === 'dept' ? (depts[0] || {}).id : 'gst') } : {}) }]); setDirty(true); };
  const move = (i, dir) => { setRows(l => { const a = [...l]; const j = i + dir; if (j < 0 || j >= a.length) return a; [a[i], a[j]] = [a[j], a[i]]; return a.map((r, k) => ({ ...r, order: k + 1 })); }); setDirty(true); };
  async function save() {
    setBusy(true);
    try {
      const r = await nm.saveMaster(name, rows.map(({ _new, ...x }) => x));
      toast.ok(r.message); setDirty(false); await reloadMeta();
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  }
  const control = (r, i, f, kind) => {
    const v = r[f];
    const dis = !canEdit;
    if (kind === 'bool') return <input type="checkbox" checked={!!v} disabled={dis} onChange={e => upd(i, f, e.target.checked)} aria-label={FIELD_LABEL[f]} />;
    if (kind === 'color') return <input type="color" value={v || '#475467'} disabled={dis} onChange={e => upd(i, f, e.target.value)} aria-label={FIELD_LABEL[f]} style={{ width: 44, height: 30, border: 'none', background: 'none' }} />;
    if (kind === 'dept') return <select className="ln-input" value={v || ''} disabled={dis} onChange={e => upd(i, f, e.target.value)} aria-label="Department">{depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>;
    if (Array.isArray(kind)) return <select className="ln-input" value={v ?? kind[0]} disabled={dis || (f === 'stage' && r.system)} onChange={e => upd(i, f, e.target.value)} aria-label={FIELD_LABEL[f]}>{kind.map(o => <option key={o} value={o}>{ENUM_LABEL[o] || o}</option>)}</select>;
    if (kind === 'list') return <textarea className="ln-input" rows={2} value={Array.isArray(v) ? v.join('\n') : v || ''} disabled={dis} onChange={e => upd(i, f, e.target.value.split('\n'))} aria-label={FIELD_LABEL[f]} style={{ height: 'auto', minWidth: 200, padding: '6px 8px' }} />;
    if (kind === 'long') return <textarea className="ln-input" rows={2} value={v || ''} disabled={dis} onChange={e => upd(i, f, e.target.value)} aria-label={FIELD_LABEL[f]} style={{ height: 'auto', minWidth: 240, padding: '6px 8px' }} />;
    if (f === 'user_id') return <select className="ln-input" value={v || ''} disabled={dis} onChange={e => upd(i, f, e.target.value)} aria-label="Login"><option value="">—</option>{meta.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>;
    return <input className="ln-input" value={v || ''} disabled={dis} onChange={e => upd(i, f, kind === 'code' ? e.target.value.toUpperCase() : e.target.value)} aria-label={FIELD_LABEL[f]} style={{ minWidth: kind === 'code' ? 70 : 140 }} />;
  };
  const fields = Object.entries(spec).filter(([f]) => !(scoped && f === scoped && scope));
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 10 }}>
        <div className="nm-sub" style={{ marginTop: 0, maxWidth: 640 }}>Records are never deleted: untick “Active” to stop offering one. Notices that already use it keep it.{name === 'statuses' ? ' New, Closed and Reopened are part of the lifecycle and stay active.' : ''}{name === 'acts' ? ' Sections are offered on the notice form as suggestions; the Income-tax Act, 2025 sections are left for you to fill.' : ''}</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          {scoped && <SelF label={scoped === 'dept' ? 'Show department' : 'Show format'} value={scope} onChange={setScope} options={scoped === 'dept' ? depts.map(d => [d.id, d.name]) : [['gst', 'GST'], ['other', 'Other departments']]} placeholder="All" style={{ minWidth: 180 }} />}
          {canEdit && <Btn kind="soft" onClick={add}>+ Add</Btn>}
          {canEdit && <Btn kind="primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</Btn>}
        </div>
      </div>
      {shown.length === 0 ? <Empty>No record.</Empty> : (
        <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '62vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
          <table className="nm-table">
            <thead><tr><th>#</th><th>Name</th>{fields.map(([f]) => <th key={f}>{FIELD_LABEL[f] || f}</th>)}<th>Active</th>{canEdit && <th />}</tr></thead>
            <tbody>{shown.map(([r, i]) => (
              <tr key={r.id || r._new} style={{ opacity: r.active === false ? 0.55 : 1 }}>
                <td style={{ color: C.faint }}>{i + 1}</td>
                <td><input className="ln-input" value={r.name || ''} disabled={!canEdit} onChange={e => upd(i, 'name', e.target.value)} aria-label="Name" style={{ minWidth: 180 }} />{r.builtin && <div style={{ fontSize: 10.5, color: C.faint, marginTop: 2 }}>built in</div>}</td>
                {fields.map(([f, kind]) => <td key={f}>{control(r, i, f, kind)}</td>)}
                <td><input type="checkbox" checked={r.active !== false} disabled={!canEdit || r.system} onChange={e => upd(i, 'active', e.target.checked)} aria-label="Active" /></td>
                {canEdit && <td style={{ whiteSpace: 'nowrap' }}><button type="button" className="ln-link" aria-label="Move up" onClick={() => move(i, -1)}>↑</button> <button type="button" className="ln-link" aria-label="Move down" onClick={() => move(i, 1)}>↓</button></td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SaveBar({ canEdit, busy, onSave, text = 'Save' }) {
  if (!canEdit) return <div className="ln-hint">Only a Notice Management Administrator can change this.</div>;
  return <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}><Btn kind="primary" onClick={onSave} disabled={busy}>{busy ? 'Saving…' : text}</Btn></div>;
}
function useSave() {
  const { toast, reloadMeta } = useNm();
  const [busy, setBusy] = useState(false);
  const run = async fn => { setBusy(true); try { const r = await fn(); toast.ok(r.message || 'Saved'); await reloadMeta(); } catch (e) { toast.error(errMsg(e)); } setBusy(false); };
  return [busy, run];
}

function Approval({ canEdit }) {
  const { meta } = useNm();
  const a = meta.settings.approval;
  const [v, setV] = useState({ final_from: a.final_from_paise ? String(a.final_from_paise / 100) : '', final_when_named: a.final_when_named !== false, separation: a.separation !== false });
  const [busy, run] = useSave();
  return (
    <div style={{ maxWidth: 760 }}>
      <div className="nm-sub" style={{ marginTop: 0, marginBottom: 12 }}>A reply goes Draft → Reviewer → (Final Approver) → Submitted → Acknowledged. The Reviewer and Final Approver are named on each notice.</div>
      <Grid cols={2}>
        <MoneyF label="Final approval needed when the demand is at least" value={v.final_from} onChange={x => setV(y => ({ ...y, final_from: x }))} readOnly={!canEdit} hint="Empty or 0: only when a Final Approver is named" />
      </Grid>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 12 }}><input type="checkbox" checked={v.final_when_named} disabled={!canEdit} onChange={e => setV(y => ({ ...y, final_when_named: e.target.checked }))} /> Final approval is always needed when a Final Approver is named on the notice</label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 8 }}><input type="checkbox" checked={v.separation} disabled={!canEdit} onChange={e => setV(y => ({ ...y, separation: e.target.checked }))} /> Separation of duties: nobody reviews or approves a reply they prepared (or approves one they reviewed)</label>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveConfig({ approval: v }))} />
    </div>
  );
}

function Recipients({ value, onChange, disabled }) {
  const { meta } = useNm();
  return <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{Object.entries(meta.constants.recipients).map(([k, l]) => <button key={k} type="button" className="nm-chip" disabled={disabled} aria-pressed={value.includes(k)} style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => onChange(value.includes(k) ? value.filter(x => x !== k) : [...value, k])}>{l}</button>)}</div>;
}
function Reminders({ canEdit }) {
  const { meta } = useNm();
  const [v, setV] = useState(() => JSON.parse(JSON.stringify(meta.settings.reminders)));
  const [busy, run] = useSave();
  const setK = (k, x) => setV(y => ({ ...y, [k]: { ...y[k], ...x } }));
  return (
    <div>
      <div role="note" style={{ background: '#EFF8FF', border: '1px solid #B2DDFF', color: '#175CD3', borderRadius: 10, padding: '9px 12px', fontSize: 12.5, marginBottom: 12 }}>
        Reminders are recorded in the app (the bell and Reminder History). Email and Microsoft Teams are <b>not connected</b> for this module, so nothing is sent outside the app — the history shows them as “not sent”.
      </div>
      <div style={{ display: 'flex', gap: 16, fontSize: 13, marginBottom: 12, flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked disabled /> In-app notifications</label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: C.faint }}><input type="checkbox" checked={false} disabled /> Email (not connected)</label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: C.faint }}><input type="checkbox" checked={false} disabled /> Microsoft Teams (not connected)</label>
      </div>
      <div className="nm-two">
        {Object.entries(meta.constants.reminder_kinds).map(([k, l]) => {
          const x = v[k];
          return (
            <div key={k} className="nm-rec">
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 700, fontSize: 13.5 }}><input type="checkbox" checked={x.enabled} disabled={!canEdit} onChange={e => setK(k, { enabled: e.target.checked })} /> {l}</label>
              <table className="nm-table" style={{ marginTop: 8, opacity: x.enabled ? 1 : 0.5 }}>
                <thead><tr><th>Days before due</th><th>Remind</th>{canEdit && <th />}</tr></thead>
                <tbody>{x.schedule.map((s, i) => (
                  <tr key={i}>
                    <td><input className="ln-input" type="number" min={0} max={365} value={s.days} disabled={!canEdit} onChange={e => setK(k, { schedule: x.schedule.map((y, j) => (j === i ? { ...y, days: Number(e.target.value) } : y)) })} style={{ width: 80 }} aria-label="Days before" /></td>
                    <td><Recipients value={s.to} disabled={!canEdit} onChange={to => setK(k, { schedule: x.schedule.map((y, j) => (j === i ? { ...y, to } : y)) })} /></td>
                    {canEdit && <td><button type="button" className="ln-link danger" onClick={() => setK(k, { schedule: x.schedule.filter((_, j) => j !== i) })}>Remove</button></td>}
                  </tr>
                ))}</tbody>
              </table>
              {canEdit && <button type="button" className="ln-link" style={{ fontSize: 12, marginTop: 6 }} onClick={() => setK(k, { schedule: [...x.schedule, { days: 2, to: ['assigned'] }] })}>+ Add a day</button>}
              <div style={{ marginTop: 10, fontSize: 12.5, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={x.after.enabled} disabled={!canEdit} onChange={e => setK(k, { after: { ...x.after, enabled: e.target.checked } })} /> After the due date, every</label>
                <input className="ln-input" type="number" min={1} max={30} value={x.after.every_days} disabled={!canEdit} onChange={e => setK(k, { after: { ...x.after, every_days: Number(e.target.value) } })} style={{ width: 64 }} aria-label="Every days" /> day(s), for up to
                <input className="ln-input" type="number" min={1} max={365} value={x.after.max_days} disabled={!canEdit} onChange={e => setK(k, { after: { ...x.after, max_days: Number(e.target.value) } })} style={{ width: 70 }} aria-label="Up to days" /> days, to:
              </div>
              <div style={{ marginTop: 6 }}><Recipients value={x.after.to} disabled={!canEdit} onChange={to => setK(k, { after: { ...x.after, to } })} /></div>
            </div>
          );
        })}
      </div>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveConfig({ reminders: v }))} />
    </div>
  );
}

function Escalation({ canEdit }) {
  const { meta } = useNm();
  const e0 = meta.settings.escalation;
  const [v, setV] = useState({ finance_head: e0.finance_head || [], cfo: e0.cfo || [], by_company: JSON.parse(JSON.stringify(e0.by_company || {})) });
  const [busy, run] = useSave();
  const people = meta.users.map(u => [u.id, u.name]);
  const setCo = (id, k, x) => setV(y => ({ ...y, by_company: { ...y.by_company, [id]: { finance_head: [], cfo: [], ...(y.by_company[id] || {}), [k]: x } } }));
  return (
    <div>
      <div className="nm-sub" style={{ marginTop: 0, marginBottom: 12 }}>Who “Finance Head” and “CFO” are in the reminder schedule. A company's own names, when given, are used for its notices instead of the general ones.</div>
      <Grid cols={2}>
        <MultiF label="Finance Head (all companies)" value={v.finance_head} onChange={x => setV(y => ({ ...y, finance_head: x }))} options={people} placeholder="Nobody" />
        <MultiF label="CFO (all companies)" value={v.cfo} onChange={x => setV(y => ({ ...y, cfo: x }))} options={people} placeholder="Nobody" />
      </Grid>
      <Sec>By company</Sec>
      <table className="nm-table">
        <thead><tr><th>Company</th><th>Finance Head</th><th>CFO</th></tr></thead>
        <tbody>{meta.entities.map(e => (
          <tr key={e.id}><td>{e.short_code || ''} {e.legal_name}</td>
            <td><MultiF value={(v.by_company[e.id] || {}).finance_head || []} onChange={x => setCo(e.id, 'finance_head', x)} options={people} placeholder="As above" /></td>
            <td><MultiF value={(v.by_company[e.id] || {}).cfo || []} onChange={x => setCo(e.id, 'cfo', x)} options={people} placeholder="As above" /></td></tr>
        ))}</tbody>
      </table>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveConfig({ escalation: v }))} />
    </div>
  );
}

function Numbering({ canEdit }) {
  const { meta } = useNm();
  const n0 = meta.settings.numbering;
  const [v, setV] = useState({ pattern: n0.pattern, pad: String(n0.pad), other_code: n0.other_code });
  const [busy, run] = useSave();
  const co = (meta.entities[0] || {}).short_code || 'DEVX';
  const sample = v.pattern.replace('{CO}', co).replace('{DEPT}', 'GST').replace('{FY}', meta.fy).replace('{SEQ}', '1'.padStart(Number(v.pad) || 3, '0'));
  return (
    <div style={{ maxWidth: 760 }}>
      <div className="nm-sub" style={{ marginTop: 0, marginBottom: 12 }}>Each notice gets its ID when it is saved; the number runs per company, department and financial year. A change applies to new notices only — existing Notice IDs never change.</div>
      <Grid cols={3}>
        <TextF label="Pattern" value={v.pattern} onChange={x => setV(y => ({ ...y, pattern: x }))} disabled={!canEdit} hint="{CO} company code · {DEPT} department code · {FY} financial year · {SEQ} running number" style={{ gridColumn: 'span 2' }} />
        <SelF label="Digits in the number" value={v.pad} onChange={x => setV(y => ({ ...y, pad: x }))} options={['2', '3', '4', '5', '6']} placeholder={null} disabled={!canEdit} />
        <SelF label="“Other” department notices use" value={v.other_code} onChange={x => setV(y => ({ ...y, other_code: x }))} options={[['sub', 'the sub-department code (e.g. PT)'], ['dept', 'the department code (OTH)']]} placeholder={null} disabled={!canEdit} style={{ gridColumn: 'span 2' }} />
      </Grid>
      <div style={{ marginTop: 12, fontSize: 13 }}>Example: <b style={{ fontFamily: 'ui-monospace, Consolas, monospace' }}>{sample}</b></div>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveConfig({ numbering: { ...v, pad: Number(v.pad) } }))} />
    </div>
  );
}

function Roles({ canEdit }) {
  const { meta } = useNm();
  const K = meta.constants;
  const [mx, setMx] = useState(() => JSON.parse(JSON.stringify(meta.settings.roles.matrix)));
  const [users, setUsers] = useState(() => ({ ...meta.settings.roles.users }));
  const [busy, run] = useSave();
  const tick = (role, p) => setMx(m => ({ ...m, [role]: m[role].includes(p) ? m[role].filter(x => x !== p) : [...m[role], p] }));
  return (
    <div>
      <div className="nm-sub" style={{ marginTop: 0, marginBottom: 12 }}>The server checks these on every action, company by company (a user sees only the companies Compliance Vr.2.0 already gives them). Without a role given here, a user's role follows their existing Compliance Vr.2.0 ticks. External consultants see only notices they are named on, and only documents shared with them.</div>
      <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
        <table className="nm-table">
          <thead><tr><th className="nm-stick">Role</th>{K.perms.map(p => <th key={p} title={K.perm_text[p]} style={{ textAlign: 'center' }}>{p}</th>)}</tr></thead>
          <tbody>{Object.entries(K.roles).map(([r, l]) => (
            <tr key={r}><td className="nm-stick" style={{ fontWeight: 650 }}>{l}</td>
              {K.perms.map(p => <td key={p} style={{ textAlign: 'center' }}><input type="checkbox" checked={(mx[r] || []).includes(p)} disabled={!canEdit || r === 'administrator' || p === 'view'} onChange={() => tick(r, p)} aria-label={`${l}: ${K.perm_text[p]}`} /></td>)}</tr>
          ))}</tbody>
        </table>
      </div>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveRoles({ matrix: mx }))} text="Save permissions" />
      <Sec>People</Sec>
      <table className="nm-table">
        <thead><tr><th>User</th><th>Role now</th><th>Give a role</th></tr></thead>
        <tbody>{meta.users.map(u => (
          <tr key={u.id}><td>{u.name}{u.demo ? <span style={{ color: C.faint }}> · demo persona</span> : null}</td><td>{u.role_label}{!u.given ? <span style={{ color: C.faint }}> (from existing ticks)</span> : null}</td>
            <td>{canEdit ? <select className="ln-input" value={users[u.id] || ''} onChange={e => setUsers(x => { const y = { ...x }; if (e.target.value) y[u.id] = e.target.value; else delete y[u.id]; return y; })} aria-label={`Role of ${u.name}`} style={{ maxWidth: 240 }}>
              <option value="">Follow existing ticks</option>{Object.entries(K.roles).map(([r, l]) => <option key={r} value={r}>{l}</option>)}</select> : '—'}</td></tr>
        ))}</tbody>
      </table>
      <SaveBar canEdit={canEdit} busy={busy} onSave={() => run(() => nm.saveRoles({ users }))} text="Save roles" />
    </div>
  );
}

function History() {
  const { meta, toast, stamp } = useNm();
  const [x, setX] = useState(null);
  const [err, setErr] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => { nm.reminders().then(setX).catch(e => setErr(errMsg(e))); }, [stamp]);
  const list = useMemo(() => ((x && x.items) || []).filter(r => (!kind || r.kind === kind) && (!status || r.status === status)), [x, kind, status]);
  if (err) return <div className="ln-err">{err}</div>;
  if (!x) return <Loading />;
  const statuses = [...new Set(x.items.map(r => r.status))];
  const kinds = [...new Set(x.items.map(r => r.kind))];
  const cols = [{ key: 'at', label: 'Recorded (IST)' }, { key: 'notice_no', label: 'Notice ID' }, { key: 'label', label: 'Action' }, { key: 'due', label: 'Due', type: 'date' }, { key: 'days', label: 'Days', type: 'days' }, { key: 'recipient_name', label: 'To' }, { key: 'role', label: 'As' }, { key: 'channel', label: 'Channel' }, { key: 'status', label: 'Status' }, { key: 'reason', label: 'Note' }];
  return (
    <div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 10 }}>
        <SelF label="Kind" value={kind} onChange={setKind} options={kinds} placeholder="All" />
        <SelF label="Status" value={status} onChange={setStatus} options={statuses} placeholder="All" />
        <span style={{ flex: 1 }} />
        <span className="nm-sub">{x.all_people ? 'Everyone\'s reminders' : 'Your reminders'} · {list.length}</span>
        <Btn kind="ghost" small onClick={() => { if (!meta.perm.perms.export) { toast.error('Your role does not allow exports'); return; } exportXlsx({ title: 'Notice reminder history', cols, rows: list.map(r => ({ ...r, at: ist(r.at) })), file: `Notice reminders ${meta.today}` }); }}>Excel</Btn>
      </div>
      {list.length === 0 ? <Empty>No reminder has been recorded yet. Reminders are worked out when the Notice Management dashboard or the bell is opened.</Empty> : (
        <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '60vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
          <table className="nm-table" style={{ minWidth: 1000 }}>
            <thead><tr>{cols.map(c => <th key={c.key}>{c.label}</th>)}</tr></thead>
            <tbody>{list.slice(0, 1500).map((r, i) => <tr key={i}><td>{ist(r.at)}</td><td>{r.notice_no}</td><td>{r.label}</td><td>{d8(r.due)}</td><td className="num">{r.days}</td><td>{r.recipient_name}</td><td>{r.role}</td><td>{r.channel}</td>
              <td style={{ color: r.status === 'delivered' ? C.green : r.status === 'not_sent' ? '#B54708' : C.text, fontWeight: 650 }}>{r.status}</td><td style={{ fontSize: 11.5, color: C.muted }}>{r.reason}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Integrations() {
  const { meta } = useNm();
  const I = meta.integrations;
  const od = I.onedrive;
  const rows = [
    ['Email reminders', 'Not connected', 'Nothing is emailed. Reminders are recorded in the app and shown as “not sent”.', '#B54708'],
    ['Microsoft Teams', 'Not connected', 'Nothing is posted to Teams.', '#B54708'],
    ['OneDrive document copies', od ? (od.ready ? 'Connected' : od.connected ? 'Connected — folder not chosen' : 'Not connected') : 'Not available here', od && od.ready ? 'Uploaded documents are copied to Company / Notice_Management / Department / FY / Notice ID.' : 'Documents are kept in the encrypted vault of Compliance Vr.2.0; connect OneDrive in the Document Folders tab.', od && od.ready ? C.green : '#B54708'],
    ['Zoho Books', 'Reference only', 'A payment can carry its Zoho Books transaction number as a reference; nothing is read from or written to Zoho by this module.', C.muted],
    ['AI (notice reading, summaries, draft replies)', 'Phase 4 — not built', `${I.ai.configured ? 'An Anthropic API key is set on the server.' : 'An Anthropic API key is not configured on the server.'} The AI buttons say so and generate nothing. When built, AI output will never be submitted to an authority automatically.`, '#6656D6'],
  ];
  return (
    <table className="nm-table">
      <thead><tr><th>Integration</th><th>State</th><th>What it means</th></tr></thead>
      <tbody>{rows.map(([a, b, c, col]) => <tr key={a}><td style={{ fontWeight: 650 }}>{a}</td><td style={{ color: col, fontWeight: 700, whiteSpace: 'nowrap' }}>{b}</td><td>{c}</td></tr>)}</tbody>
    </table>
  );
}

export default function NoticeSettings() {
  const { meta } = useNm();
  const [sec, setSec] = useState(() => sessionStorage.getItem('c2_nm_settings') || 'm:departments');
  useEffect(() => { sessionStorage.setItem('c2_nm_settings', sec); }, [sec]);
  const admin = meta.writable && meta.perm.settings_admin;
  const groups = [...new Set(SECTIONS.map(s => s[2]))];
  const title = (SECTIONS.find(s => s[0] === sec) || [])[1];
  const master = sec.startsWith('m:') ? sec.slice(2) : '';
  const canMaster = meta.writable && (master === 'consultants' ? meta.perm.settings_admin || meta.perm.perms.assign : meta.perm.settings_admin);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 240px) minmax(0, 1fr)', gap: 16 }}>
      <nav aria-label="Settings" className="nm-card" style={{ padding: 8, alignSelf: 'start' }}>
        {groups.map(g => (
          <div key={g} style={{ marginBottom: 6 }}>
            <div className="nm-k" style={{ padding: '6px 9px' }}>{g}</div>
            {SECTIONS.filter(s => s[2] === g).map(([k, l]) => <button key={k} type="button" onClick={() => setSec(k)} aria-current={sec === k ? 'page' : undefined}
              style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', borderRadius: 8, padding: '6px 9px', fontSize: 12.5, cursor: 'pointer', fontFamily: 'inherit', background: sec === k ? C.lavSoft : 'none', color: sec === k ? C.lav : C.text, fontWeight: sec === k ? 700 : 500 }}>{l}</button>)}
          </div>
        ))}
      </nav>
      <section className="nm-card" style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
          <h3 className="nm-h">{title}</h3>
          {!admin && <span className="nm-sub" style={{ marginTop: 0 }}>Read only — your role: {meta.perm.label}</span>}
        </div>
        {master ? <MasterEditor key={master} name={master} canEdit={canMaster} />
          : sec === 'approval' ? <Approval canEdit={admin} /> : sec === 'reminders' ? <Reminders canEdit={admin} /> : sec === 'escalation' ? <Escalation canEdit={admin} />
            : sec === 'numbering' ? <Numbering canEdit={admin} /> : sec === 'roles' ? (meta.perm.settings_admin ? <Roles canEdit={admin} /> : <div className="ln-hint">Only a Notice Management Administrator can see and change roles.</div>)
              : sec === 'history' ? <History /> : <Integrations />}
        {sec === 'approval' && meta.settings.approval.final_from_paise > 0 && <div className="ln-hint">Now: final approval from {rs(meta.settings.approval.final_from_paise / 100)}.</div>}
      </section>
    </div>
  );
}
