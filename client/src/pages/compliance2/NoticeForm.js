import React, { useEffect, useMemo, useRef, useState } from 'react';
import { nm, errMsg } from './api';
import { C, Btn, Drawer } from './ui';
import { Combo, Fld, Money, Confirm } from './loanUi';
import { useNm, TextF, AreaF, SelF, DateF, MoneyF, MultiF, Grid, Sec, Loading, errorsOf, fyList, rs, d8, toNum } from './nmUi';

// Notice Management → + Add Notice / Edit Notice. Company, registration, state and branch come from Companies & GSTINs (nothing typed
// that is already in the masters); the Notice ID is given by the server on save (shown here as a preview). The demand is entered
// department-wise (GST: heads × IGST / CGST / SGST / Cess). Possible duplicates are shown while typing and asked about on save.

const R = p => (p === null || p === undefined ? '' : String(p / 100));
const blankPeople = () => ({ resp_dept: 'Accounts & Finance', assigned_to: '', supporting: [], reviewer: '', approver: '', consultant_yes: false, consultant_id: '', consultant: { name: '', firm: '', phone: '', email: '', fees: '' }, consultant_user_id: '', remarks: '' });
const blank = () => ({
  entity_id: '', dept_id: '', subdept_id: '', reg_id: '', reg_number: '', state: '', branch: '', fys: [], ays: [], period_from: '', period_to: '',
  ref_no: '', din: '', arn: '', type_id: '', form_no: '', act_id: '', act: '', section: '', subject: '', description: '', authority: '', officer_designation: '', jurisdiction: '', officer_email: '', officer_phone: '',
  issue_date: '', received_date: '', reply_due: '', internal_target: '', mode: '', priority_id: 'medium', risk_id: '', remarks: '', reply_required: 'yes',
  extra: {}, demand_flag: '', dem: {}, people: blankPeople(), exposure: { accepted: '', provision: '', estimated: '', contingent: '', remarks: '' }, change_reason: '',
});
function fromNotice(n) {
  const dem = {};
  for (const l of (n.demand && n.demand.lines) || []) dem[l.head] = l.amount !== undefined ? { amount: R(l.amount) } : { igst: R(l.igst), cgst: R(l.cgst), sgst: R(l.sgst), cess: R(l.cess) };
  const p = n.people || {};
  return {
    ...blank(), ...Object.fromEntries(Object.keys(blank()).filter(k => n[k] !== undefined && !['people', 'demand', 'extra', 'exposure'].includes(k)).map(k => [k, n[k] ?? ''])),
    reply_required: n.reply_required === false ? 'no' : 'yes', extra: { ...(n.extra || {}) }, dem,
    people: { ...blankPeople(), ...p, supporting: p.supporting || [], consultant: { ...blankPeople().consultant, ...(p.consultant || {}), fees: R(p.consultant && p.consultant.fees) } },
  };
}
const stateAbbr = (meta, v) => { if (!v) return ''; const s = meta.states.find(x => x.abbr === String(v).toUpperCase() || x.code === String(v)); return s ? s.abbr : ''; };

/** The registrations a notice of this department may name for the company (same rule as the server) */
export function regChoices(meta, entityId, deptId, subId) {
  const s = meta.settings.masters;
  const d = s.departments.find(x => x.id === deptId) || {};
  const sd = subId ? s.subdepts.find(x => x.id === subId) : null;
  const rule = sd && sd.reg_source ? { source: sd.reg_source, types: sd.reg_types || [], label: sd.reg_label || d.reg_label || 'Registration No.' } : { source: d.reg_source || 'free', types: d.reg_types || [], label: d.reg_label || 'Registration No.' };
  const e = meta.entities.find(x => x.id === entityId);
  if (!e) return { rule, options: [] };
  if (rule.source === 'pan') return { rule, options: e.pan ? [{ id: 'PAN', number: e.pan, label: `PAN ${e.pan}` }] : [] };
  if (rule.source === 'cin') return { rule, options: e.cin ? [{ id: 'CIN', number: e.cin, label: e.cin }] : [] };
  if (rule.source !== 'registration') return { rule, options: [] };
  return { rule, options: meta.registrations.filter(r => r.entity_id === e.id && rule.types.includes(r.type)).map(r => ({ id: r.id, number: r.number, state: r.state, label: `${r.number}${r.state ? ` · ${r.state}` : ''}${r.city ? ` · ${r.city}` : ''}${r.inactive ? ' (inactive)' : ''}`, inactive: r.inactive })) };
}

function DemandGrid({ meta, dept, dem, setDem, errs }) {
  const s = meta.settings.masters;
  const gst = dept && dept.demand_format === 'gst';
  const heads = s.demand_heads.filter(h => h.format === (gst ? 'gst' : 'other') && (h.active !== false || dem[h.id]));
  const cols = meta.constants.gst_cols;
  const n = v => (v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? 0 : Number(v));
  const set = (h, c, v) => setDem(d => ({ ...d, [h]: { ...(d[h] || {}), [c]: v } }));
  if (!gst) {
    const total = heads.reduce((t, h) => t + n((dem[h.id] || {}).amount), 0);
    return (
      <div>
        <Grid cols={3}>
          {heads.map(h => <MoneyF key={h.id} label={h.name} value={(dem[h.id] || {}).amount || ''} onChange={v => set(h.id, 'amount', v)} error={errs[`demand.${h.id}`]} />)}
          <Fld id="nm-dem-total" label="Total Demand Amount"><div className="ln-input" id="nm-dem-total" style={{ display: 'flex', alignItems: 'center', fontWeight: 800, background: '#F8F9FC' }}>{rs(total)}</div></Fld>
        </Grid>
      </div>
    );
  }
  const rowTotal = h => cols.reduce((t, [c]) => t + n((dem[h.id] || {})[c]), 0);
  const colTotal = c => heads.reduce((t, h) => t + n((dem[h.id] || {})[c]), 0);
  return (
    <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
      <table className="ln-table nm-gst" style={{ minWidth: 760 }}>
        <thead><tr><th>Particulars</th>{cols.map(([c, l]) => <th key={c} className="num">{l}</th>)}<th className="num">Total</th></tr></thead>
        <tbody>
          {heads.map(h => (
            <tr key={h.id}>
              <td style={{ fontWeight: 650, verticalAlign: 'middle' }}>{h.name}</td>
              {cols.map(([c, l]) => <td key={c}><Money value={(dem[h.id] || {})[c] || ''} onChange={v => set(h.id, c, v)} placeholder="0" label={`${h.name} — ${l}`} invalid={!!errs[`demand.${h.id}.${c}`]} /></td>)}
              <td className="num" style={{ fontWeight: 700, verticalAlign: 'middle' }}>{rs(rowTotal(h))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td>Total</td>{cols.map(([c]) => <td key={c} className="num">{rs(colTotal(c))}</td>)}<td className="num">{rs(heads.reduce((t, h) => t + rowTotal(h), 0))}</td></tr></tfoot>
      </table>
    </div>
  );
}

export default function NoticeForm({ id, onClose, onSaved, dirtyRef }) {
  const { meta, toast } = useNm();
  const s = meta.settings.masters;
  const [loaded, setLoaded] = useState(id ? null : { notice: null });
  const [v, setV] = useState(blank);
  const [errs, setErrs] = useState({});
  const [saving, setSaving] = useState(false);
  const [check, setCheck] = useState({ duplicates: [], next_no: '' });
  const [dupAsk, setDupAsk] = useState(null);
  const [dupReason, setDupReason] = useState('');
  const [closeAsk, setCloseAsk] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!id) return;
    nm.notice(id).then(d => { setLoaded(d); setV(fromNotice(d.notice)); }).catch(e => { toast.error(errMsg(e)); onClose(); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- load once per notice
  const set = (k, val) => { dirty.current = true; if (dirtyRef) dirtyRef.current = true; setV(x => ({ ...x, [k]: val })); };
  const setP = (k, val) => set('people', { ...v.people, [k]: val });
  const setCons = (k, val) => setP('consultant', { ...v.people.consultant, [k]: val });
  const dept = s.departments.find(d => d.id === v.dept_id);
  const subs = s.subdepts.filter(x => x.dept === v.dept_id && (x.active !== false || x.id === v.subdept_id));
  const types = s.notice_types.filter(t => t.dept === v.dept_id && (t.active !== false || t.id === v.type_id)).sort((a, b) => (a.order || 0) - (b.order || 0));
  const acts = s.acts.filter(a => (a.dept === v.dept_id || !a.dept) && (a.active !== false || a.id === v.act_id));
  const act = s.acts.find(a => a.id === v.act_id);
  const reg = useMemo(() => regChoices(meta, v.entity_id, v.dept_id, v.subdept_id), [meta, v.entity_id, v.dept_id, v.subdept_id]);
  const regNo = v.reg_id ? ((reg.options.find(o => o.id === v.reg_id) || {}).number || v.reg_number) : v.reg_number;
  const editing = !!id;
  const n0 = loaded && loaded.notice;
  // registration: one choice → taken; the state follows the registration
  useEffect(() => {
    if (reg.options.length === 1 && !v.reg_id && !v.reg_number) setV(x => ({ ...x, reg_id: reg.options[0].id, state: x.state || stateAbbr(meta, reg.options[0].state) }));
    if (v.reg_id && !reg.options.some(o => o.id === v.reg_id)) setV(x => ({ ...x, reg_id: '' }));
  }, [reg]); // eslint-disable-line react-hooks/exhaustive-deps -- reacts to the choice list only
  // Notice ID preview + possible duplicates
  useEffect(() => {
    if (!v.entity_id || !v.dept_id) { setCheck({ duplicates: [], next_no: '' }); return undefined; }
    const t = setTimeout(() => {
      nm.check({ id: id || '', entity_id: v.entity_id, dept_id: v.dept_id, subdept_id: v.subdept_id, received_date: v.received_date, ref_no: v.ref_no, din: v.din, reg_number: regNo || '' })
        .then(setCheck).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [id, v.entity_id, v.dept_id, v.subdept_id, v.received_date, v.ref_no, v.din, regNo]);
  const ents = meta.entities.filter(e => !e.inactive || e.id === v.entity_id);
  const users = meta.users.map(u => [u.id, `${u.name}${u.demo ? '' : ` — ${u.role_label}`}`]);
  const branches = meta.establishments.filter(b => b.entity_id === v.entity_id).map(b => ({ value: b.name, label: b.name, sub: [b.city, b.state].filter(Boolean).join(', ') }));
  const fyOpts = fyList(meta.today).map(y => [y, `FY ${y}`]);
  const ayOpts = fyList(meta.today, 9, 2).map(y => [y, `AY ${y}`]);
  const extras = meta.constants.extra_fields[v.dept_id] || (v.dept_id ? meta.constants.extra_fields.other : []);
  const peopleChanged = editing && n0 && ['assigned_to', 'reviewer', 'approver'].some(k => (n0.people[k] || '') !== (v.people[k] || ''));
  const effectiveDue = editing && loaded && loaded.row ? loaded.row.reply_due : '';

  function body(extra = {}) {
    const lines = Object.entries(v.dem).map(([head, x]) => ({ head, ...x }));
    const exp = v.exposure;
    const anyExp = !editing && ['accepted', 'provision', 'estimated', 'contingent'].some(k => exp[k] !== '' && exp[k] !== undefined);
    return {
      ...v, dem: undefined, exposure: anyExp ? { ...exp, date: v.received_date || meta.today } : undefined, demand: { lines }, reply_required: v.reply_required !== 'no',
      people: { ...v.people, consultant: { ...v.people.consultant } }, rev: n0 ? n0.rev : undefined, ...extra,
    };
  }
  async function save(extra = {}) {
    const local = {};
    if (!v.entity_id) local.entity_id = 'Choose the company';
    if (!v.dept_id) local.dept_id = 'Choose the department';
    if (v.dept_id === 'other' && !v.subdept_id) local.subdept_id = 'Choose the category of "Other"';
    if (!v.fys.length) local.fys = 'Choose the financial year(s)';
    if (!v.ref_no.trim()) local.ref_no = 'Notice Reference Number is required';
    if (!v.type_id) local.type_id = 'Choose the Notice Type';
    if (v.subject.trim().length < 3) local.subject = 'Subject of Notice is required';
    if (!v.issue_date) local.issue_date = 'Notice Issue Date is required';
    if (!v.received_date) local.received_date = 'Notice Received Date is required';
    if (!v.mode) local.mode = 'Mode of Receipt is required';
    if (!v.priority_id) local.priority_id = 'Choose the Priority';
    if (!v.demand_flag) local.demand_flag = 'Choose Yes, No or Not Yet Quantified';
    if (!v.people.assigned_to) local['people.assigned_to'] = 'Assigned To is required';
    if (v.people.consultant_yes && !v.people.consultant.name.trim()) local['people.consultant.name'] = 'Consultant Name is required';
    if (peopleChanged && v.change_reason.trim().length < 3) local.change_reason = 'Say why the responsibility changes';
    if (Object.keys(local).length) { setErrs(local); toast.error(`Check the highlighted fields: ${Object.values(local).slice(0, 3).join('; ')}`); return; }
    setSaving(true); setErrs({});
    try {
      const d = editing ? await nm.update(id, body(extra)) : await nm.create(body(extra));
      dirty.current = false; if (dirtyRef) dirtyRef.current = false;
      toast.ok(d.message || 'Saved');
      for (const w of d.warnings || []) toast.warn(w);
      onSaved(d);
    } catch (e) {
      const data = (e.response && e.response.data) || {};
      if (e.response && e.response.status === 409 && data.ask && data.duplicates) { setDupAsk(data); setDupReason(''); }
      else { setErrs(errorsOf(e)); toast.error(errMsg(e)); }
    } finally { setSaving(false); }
  }
  const tryClose = () => { if (dirty.current) setCloseAsk(true); else onClose(); };
  if (!loaded) return <Drawer title="Edit Notice" onClose={onClose} width={1180}><Loading /></Drawer>;
  const E = k => errs[k];
  return (
    <Drawer title={editing ? `Edit Notice ${n0.notice_no}` : 'Add Notice'} onClose={tryClose} width={1180}>
      <form onSubmit={e => { e.preventDefault(); save(); }} noValidate>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', background: '#fff', border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 16px', marginBottom: 6 }}>
          <div>
            <div className="nm-k">Notice ID</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: C.navy, marginTop: 2 }}>{editing ? n0.notice_no : check.next_no || <span style={{ color: C.faint, fontWeight: 500, fontSize: 14 }}>Given on save (choose company and department)</span>}</div>
            <div className="nm-sub">{editing ? 'The Notice ID never changes.' : 'Company / Department / FY of receipt / running number — given by the server when you save.'}</div>
          </div>
          {meta.demo && <span style={{ fontSize: 12, color: C.lav, fontWeight: 700, background: C.lavSoft, borderRadius: 8, padding: '6px 10px' }}>Demo space — saved to the demo data only</span>}
        </div>
        {check.duplicates.length > 0 && (
          <div role="alert" style={{ background: '#FFFAEB', border: '1px solid #FEDF89', color: '#B54708', borderRadius: 10, padding: '10px 12px', fontSize: 13, margin: '10px 0' }}>
            <b>Possible duplicate:</b> {check.duplicates.map(d => `${d.notice_no} (${d.why}, received ${d8(d.received_date)})`).join('; ')}. Same company, department and registration — check before saving.
          </div>
        )}

        <Sec>1 · Company and Registration Details</Sec>
        <Grid>
          <SelF label="Company Name" required value={v.entity_id} onChange={x => { dirty.current = true; if (dirtyRef) dirtyRef.current = true; setV(y => ({ ...y, entity_id: x, reg_id: '', reg_number: '', branch: '' })); }} error={E('entity_id')} disabled={editing}
            options={ents.map(e => [e.id, `${e.short_code ? `${e.short_code} — ` : ''}${e.legal_name}${e.inactive ? ' (inactive)' : ''}`])} placeholder={ents.length ? 'Select company' : 'No company in Companies & GSTINs'} hint={editing ? 'Part of the Notice ID — cannot change' : undefined} />
          <SelF label="Department" required value={v.dept_id} disabled={editing} onChange={x => setV(y => { dirty.current = true; if (dirtyRef) dirtyRef.current = true; return { ...y, dept_id: x, subdept_id: '', type_id: '', act_id: '', reg_id: '', reg_number: '', extra: {}, dem: {} }; })} error={E('dept_id')}
            options={s.departments.filter(d => d.active !== false || d.id === v.dept_id).map(d => [d.id, d.name])} hint={editing ? 'Part of the Notice ID — cannot change' : undefined} />
          <SelF label={v.dept_id === 'other' ? 'Category (Other)' : 'Sub-Department / Office'} required={v.dept_id === 'other'} value={v.subdept_id} onChange={x => set('subdept_id', x)} error={E('subdept_id')}
            options={subs.map(x => [x.id, x.name])} placeholder={v.dept_id ? (subs.length ? 'Select' : 'None defined') : 'Choose the department first'} disabled={!v.dept_id || !subs.length} />
          {reg.options.length > 0 ? (
            <SelF label={reg.rule.label} required={reg.options.length > 1} value={v.reg_id} error={E('reg_id') || E('reg_number')}
              onChange={x => { const o = reg.options.find(y => y.id === x); setV(y => ({ ...y, reg_id: x, reg_number: '', state: o && o.state ? stateAbbr(meta, o.state) || y.state : y.state })); dirty.current = true; if (dirtyRef) dirtyRef.current = true; }}
              options={reg.options.map(o => [o.id, o.label])} placeholder="Select" hint="From Companies & GSTINs" warn={(reg.options.find(o => o.id === v.reg_id) || {}).inactive ? 'Marked inactive in Companies & GSTINs' : undefined} />
          ) : (
            <TextF label={reg.rule.label} value={v.reg_number} onChange={x => set('reg_number', x.toUpperCase())} error={E('reg_number')} placeholder={v.entity_id && v.dept_id ? 'Type it' : ''}
              hint={v.entity_id && v.dept_id ? (reg.rule.source === 'free' ? 'Typed (no master for this department)' : `No ${reg.rule.label} is recorded for this company in Companies & GSTINs`) : 'Choose the company and department'} />
          )}
          <SelF label="State" value={v.state} onChange={x => set('state', x)} error={E('state')} options={meta.states.map(x => [x.abbr, `${x.name} (${x.abbr})`])} placeholder="Select state" hint={v.reg_id && v.state ? 'Filled from the registration' : undefined} />
          <Fld id="nm-branch" label="Branch" hint={branches.length ? 'From the company\'s establishments (or type)' : 'Type the branch (none recorded for this company)'}>
            <Combo id="nm-branch" value={v.branch} options={branches} onChange={x => set('branch', x)} free placeholder="Select or type" />
          </Fld>
          <MultiF label="Financial Year(s)" value={v.fys} onChange={x => set('fys', x)} options={fyOpts} error={E('fys')} placeholder="Select year(s)" />
          {(dept ? dept.uses_ay : false) || v.ays.length ? <MultiF label="Assessment Year(s)" value={v.ays} onChange={x => set('ays', x)} options={ayOpts} error={E('ays')} placeholder="Select AY" /> : <div />}
          <TextF label="Tax Period From" type="month" value={v.period_from} onChange={x => set('period_from', x)} error={E('period_from')} />
          <TextF label="Tax Period To" type="month" value={v.period_to} onChange={x => set('period_to', x)} error={E('period_to')} />
        </Grid>

        <Sec>2 · Notice Details</Sec>
        <Grid>
          <TextF label="Notice Reference Number" required value={v.ref_no} onChange={x => set('ref_no', x)} error={E('ref_no')} />
          <TextF label="DIN / Document Identification No." value={v.din} onChange={x => set('din', x.toUpperCase())} error={E('din')} />
          <TextF label="ARN / RFN" value={v.arn} onChange={x => set('arn', x.toUpperCase())} hint="Wherever applicable" />
          <SelF label="Notice Type" required value={v.type_id} error={E('type_id')} disabled={!v.dept_id}
            onChange={x => { const t = types.find(y => y.id === x); setV(y => ({ ...y, type_id: x, form_no: y.form_no && y.form_no !== ((types.find(z => z.id === y.type_id) || {}).form_no || '') ? y.form_no : (t && t.form_no) || '' })); dirty.current = true; if (dirtyRef) dirtyRef.current = true; }}
            options={types.map(t => [t.id, t.name])} placeholder={v.dept_id ? 'Select' : 'Choose the department first'} />
          <TextF label="Notice Form Number" value={v.form_no} onChange={x => set('form_no', x)} />
          <SelF label="Applicable Act" value={v.act_id} onChange={x => set('act_id', x)} error={E('act_id')} options={acts.map(a => [a.id, a.name])} placeholder={v.dept_id ? 'Select (or type below)' : 'Choose the department first'} />
          {!v.act_id ? <TextF label="Act (if not in the list)" value={v.act} onChange={x => set('act', x)} /> : <div />}
          <Fld id="nm-section" label="Applicable Section / Rule" hint={act && act.sections && act.sections.length ? 'Pick or type' : 'Type the section / rule from the notice'}>
            <Combo id="nm-section" value={v.section} options={((act && act.sections) || []).map(x => ({ value: x, label: x }))} onChange={x => set('section', x)} free placeholder="e.g. Section 73" />
          </Fld>
        </Grid>
        <Grid cols={1} style={{ marginTop: 14 }}>
          <TextF label="Subject of Notice" required value={v.subject} onChange={x => set('subject', x)} error={E('subject')} maxLength={300} />
          <AreaF label="Detailed Description" value={v.description} onChange={x => set('description', x)} rows={3} />
        </Grid>
        <Grid style={{ marginTop: 14 }}>
          <TextF label="Name of Issuing Authority" value={v.authority} onChange={x => set('authority', x)} />
          <TextF label="Designation of Officer" value={v.officer_designation} onChange={x => set('officer_designation', x)} />
          <TextF label="Jurisdiction" value={v.jurisdiction} onChange={x => set('jurisdiction', x)} />
          <TextF label="Officer Email ID" type="email" value={v.officer_email} onChange={x => set('officer_email', x)} error={E('officer_email')} />
          <TextF label="Officer Contact Number" value={v.officer_phone} onChange={x => set('officer_phone', x)} error={E('officer_phone')} />
          <DateF label="Notice Issue Date" required value={v.issue_date} onChange={x => set('issue_date', x)} error={E('issue_date')} />
          <DateF label="Notice Received Date" required value={v.received_date} onChange={x => set('received_date', x)} error={E('received_date')} hint="Its financial year makes the Notice ID" />
          <DateF label="Original Reply Due Date" value={v.reply_due} onChange={x => set('reply_due', x)} error={E('reply_due')} hint="As stated in the notice — no due date is calculated" />
          <Fld id="nm-ext-due" label="Extended Reply Due Date" hint="Changes only when an extension is approved (Extensions tab)">
            <div id="nm-ext-due" className="ln-input" style={{ display: 'flex', alignItems: 'center', background: '#F8F9FC', color: C.muted }}>{editing && effectiveDue && effectiveDue !== v.reply_due ? d8(effectiveDue) : 'No extension approved'}</div>
          </Fld>
          <DateF label="Internal Target Date" value={v.internal_target} onChange={x => set('internal_target', x)} error={E('internal_target')} />
          <SelF label="Mode of Receipt" required value={v.mode} onChange={x => set('mode', x)} error={E('mode')} options={meta.constants.modes} />
          <SelF label="Priority" required value={v.priority_id} onChange={x => set('priority_id', x)} error={E('priority_id')} options={s.priorities.filter(p => p.active !== false || p.id === v.priority_id).map(p => [p.id, p.name])} />
          <SelF label="Risk Classification" value={v.risk_id} onChange={x => set('risk_id', x)} error={E('risk_id')} options={s.risks.filter(p => p.active !== false || p.id === v.risk_id).map(p => [p.id, p.name])} />
          <SelF label="Reply required?" value={v.reply_required} onChange={x => set('reply_required', x)} options={[['yes', 'Yes — a reply is expected'], ['no', 'No — information only']]} placeholder={null} />
        </Grid>
        <Grid cols={1} style={{ marginTop: 14 }}><AreaF label="Remarks" value={v.remarks} onChange={x => set('remarks', x)} rows={2} /></Grid>

        {extras.length > 0 && <>
          <Sec>3 · {dept ? dept.name : ''} details</Sec>
          <Grid>
            {extras.map(([f, label, kind]) => (Array.isArray(kind)
              ? <SelF key={f} label={label} value={v.extra[f] || ''} onChange={x => set('extra', { ...v.extra, [f]: x })} options={kind.filter(Boolean)} error={E(`extra.${f}`)} />
              : <TextF key={f} label={label} type={kind === 'int' ? 'number' : 'text'} value={toNum(v.extra[f])} onChange={x => set('extra', { ...v.extra, [f]: x })} error={E(`extra.${f}`)} />))}
          </Grid>
        </>}

        <Sec>{extras.length ? 4 : 3} · Financial Demand</Sec>
        <div role="radiogroup" aria-label="Does this notice involve any financial demand?" style={{ marginBottom: 12 }}>
          <div className="ln-label">Does this notice involve any financial demand? <span className="ln-req">*</span></div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {Object.entries(meta.constants.demand_flags).map(([k, l]) => (
              <label key={k} className="nm-chip" aria-pressed={v.demand_flag === k} style={{ cursor: 'pointer' }}><input type="radio" name="nm-demand" checked={v.demand_flag === k} onChange={() => set('demand_flag', k)} style={{ margin: 0 }} /> {l}</label>
            ))}
          </div>
          {E('demand_flag') && <div className="ln-err" role="alert">{E('demand_flag')}</div>}
          {E('demand') && <div className="ln-err" role="alert">{E('demand')}</div>}
        </div>
        {v.demand_flag === 'yes' && <DemandGrid meta={meta} dept={dept} dem={v.dem} setDem={fn => { dirty.current = true; if (dirtyRef) dirtyRef.current = true; setV(x => ({ ...x, dem: fn(x.dem) })); }} errs={errs} />}
        {v.demand_flag === 'unquantified' && <div className="ln-hint">The amount can be entered later (Edit Notice), or comes from the order (Orders tab).</div>}
        {!editing && v.demand_flag && v.demand_flag !== 'no' && (
          <details style={{ marginTop: 14 }}>
            <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 650, color: C.lav }}>Financial exposure (optional now — also in the notice's Financial tab)</summary>
            <Grid style={{ marginTop: 12 }}>
              {meta.constants.exposure_fields.map(([f, l]) => <MoneyF key={f} label={l} value={v.exposure[f]} onChange={x => set('exposure', { ...v.exposure, [f]: x })} error={E(f)} />)}
            </Grid>
            <Grid cols={1} style={{ marginTop: 12 }}><TextF label="Management Remarks" value={v.exposure.remarks} onChange={x => set('exposure', { ...v.exposure, remarks: x })} /></Grid>
          </details>
        )}

        <Sec>{extras.length ? 5 : 4} · Responsibility and Assignment</Sec>
        <Grid>
          <TextF label="Responsible Department" value={v.people.resp_dept} onChange={x => setP('resp_dept', x)} />
          <SelF label="Assigned To" required value={v.people.assigned_to} onChange={x => setP('assigned_to', x)} error={E('people.assigned_to')} options={users} hint="From the users of this module" />
          <SelF label="Reviewer" value={v.people.reviewer} onChange={x => setP('reviewer', x)} error={E('people.reviewer')} options={users} placeholder="None" warn={v.people.reviewer && v.people.reviewer === v.people.assigned_to ? 'Same as Assigned To — they cannot review their own reply' : undefined} />
          <SelF label="Final Approver" value={v.people.approver} onChange={x => setP('approver', x)} error={E('people.approver')} options={users} placeholder="None" warn={v.people.approver && v.people.approver === v.people.assigned_to ? 'Same as Assigned To — they cannot approve their own reply' : undefined} />
          <MultiF label="Supporting Team Members" value={v.people.supporting} onChange={x => setP('supporting', x)} options={users} placeholder="None" />
          <SelF label="External Consultant Appointed?" value={v.people.consultant_yes ? 'yes' : 'no'} onChange={x => setP('consultant_yes', x === 'yes')} options={[['no', 'No'], ['yes', 'Yes']]} placeholder={null} />
        </Grid>
        {v.people.consultant_yes && (
          <Grid style={{ marginTop: 14 }}>
            <SelF label="From the Consultant Master" value={v.people.consultant_id} options={s.consultants.filter(c => c.active !== false || c.id === v.people.consultant_id).map(c => [c.id, `${c.name}${c.firm ? ` — ${c.firm}` : ''}`])} placeholder={s.consultants.length ? 'Select (or type below)' : 'None in Settings yet — type below'}
              onChange={x => { const c = s.consultants.find(y => y.id === x); set('people', { ...v.people, consultant_id: x, consultant: c ? { name: c.name, firm: c.firm || '', phone: c.phone || '', email: c.email || '', fees: c.fees ? String(c.fees).replace(/[^\d.]/g, '') : v.people.consultant.fees } : v.people.consultant, consultant_user_id: c && c.user_id ? c.user_id : v.people.consultant_user_id }); }} />
            <TextF label="Consultant Name" required value={v.people.consultant.name} onChange={x => setCons('name', x)} error={E('people.consultant.name')} />
            <TextF label="Consultant Firm Name" value={v.people.consultant.firm} onChange={x => setCons('firm', x)} />
            <TextF label="Contact Number" value={v.people.consultant.phone} onChange={x => setCons('phone', x)} error={E('people.consultant.phone')} />
            <TextF label="Email ID" type="email" value={v.people.consultant.email} onChange={x => setCons('email', x)} error={E('people.consultant.email')} />
            <MoneyF label="Professional Fees" value={v.people.consultant.fees} onChange={x => setCons('fees', x)} error={E('people.consultant.fees')} />
            <SelF label="Consultant's login (optional)" value={v.people.consultant_user_id} onChange={x => setP('consultant_user_id', x)} options={users} placeholder="No login" hint="Sees only this notice and the documents shared with them" />
          </Grid>
        )}
        <Grid cols={1} style={{ marginTop: 14 }}><TextF label="Assignment Remarks" value={v.people.remarks} onChange={x => setP('remarks', x)} /></Grid>
        {peopleChanged && <Grid cols={1} style={{ marginTop: 14 }}><TextF label="Reason for the change of responsibility" required value={v.change_reason} onChange={x => set('change_reason', x)} error={E('change_reason')} hint="Kept in the assignment history" /></Grid>}

        <div className="ln-footer" style={{ position: 'sticky', bottom: 0, background: C.canvas, borderTop: `1px solid ${C.border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 0', marginTop: 20, flexWrap: 'wrap' }}>
          <span className="nm-sub">Fields with <span className="ln-req">*</span> are required. Every change is kept in the notice's Activity History.</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn kind="ghost" onClick={tryClose} disabled={saving}>Cancel</Btn>
            <Btn kind="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save Changes' : 'Save Notice'}</Btn>
          </div>
        </div>
      </form>
      {dupAsk && (
        <Confirm title="Possible duplicate" yes={editing ? 'Save anyway' : 'Save as a separate notice'} onNo={() => setDupAsk(null)} busy={saving}
          onYes={() => { if (!editing && dupReason.trim().length < 5) { toast.error('Give the reason (at least 5 characters)'); return; } const r = dupReason; setDupAsk(null); save({ confirm_duplicate: true, duplicate_reason: r }); }}>
          <p style={{ marginTop: 0 }}>{dupAsk.error}</p>
          <ul style={{ paddingLeft: 18 }}>{dupAsk.duplicates.map(d => <li key={d.id}><b>{d.notice_no}</b> — {d.why}; ref. {d.ref_no}{d.din ? `, DIN ${d.din}` : ''}; received {d8(d.received_date)}</li>)}</ul>
          {!editing && <TextF label="Why is this a separate notice?" required value={dupReason} onChange={setDupReason} placeholder="e.g. a fresh notice for a different period with the same reference" />}
        </Confirm>
      )}
      {closeAsk && <Confirm title="Leave without saving?" yes="Leave" danger onNo={() => setCloseAsk(false)} onYes={() => { setCloseAsk(false); dirty.current = false; if (dirtyRef) dirtyRef.current = false; onClose(); }}>The changes on this form are not saved yet.</Confirm>}
    </Drawer>
  );
}

