import React, { useEffect, useState } from 'react';
import { api, errMsg, download, openFile } from './api';
import { C, S, Section, Note, Btn, Table, Tag, Tabs, Modal, Field, Input, Area, Select, Multi, Empty, dt } from './ui';

// Masters: group → legal entity → registrations → establishments, people, events, team mapping, import.
// Records are drafts until approved; live tasks are generated only for approved entities and registrations.
// Never enter portal passwords anywhere — the server refuses any field that looks like one.

const STATUS_TAG = { approved: ['green', 'Approved'], draft: ['amber', 'Draft — not approved'], illustrative: ['lav', 'Illustrative (demo)'] };
const tri = v => (v === true ? 'yes' : v === false ? 'no' : '');
const fromTri = v => (v === 'yes' ? true : v === 'no' ? false : null);
const label = k => k.replace(/^has_/, '').replace(/_/g, ' ');

function RecordModal({ kind, rec, meta, org, onClose, onSaved }) {
  const blank = { entity: { type: 'PRIVATE', listed: null, flags: {}, fy_facts: {} }, registration: { flags: {}, establishment_ids: [] }, establishment: { kind: 'office', flags: {} }, person: { roles: [] } }[kind];
  // an entity's TAN is its TAN registration (TDS tasks are keyed to it); with several TANs they are changed in Registrations
  const entTans = kind === 'entity' && rec ? org.registrations.filter(r => r.entity_id === rec.id && r.type === 'TAN' && r.status !== 'inactive') : [];
  // a recorded DIN comes masked; it is sent again only when retyped (the server keeps the stored one)
  const [f, setF] = useState(() => ({ ...JSON.parse(JSON.stringify(rec || blank)), ...(kind === 'person' && rec?.din_recorded ? { din: '' } : {}), ...(kind === 'entity' ? { tan: entTans.length === 1 ? entTans[0].number : '' } : {}) }));
  const [fyKey, setFyKey] = useState(Object.keys(f.fy_facts || {})[0] || '');
  const [err, setErr] = useState('');
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const setFlag = (k, v) => setF(x => ({ ...x, flags: { ...x.flags, [k]: fromTri(v) } }));
  const save = () => {
    const body = { ...f, rev: rec?.rev };
    if (kind === 'person' && rec?.din_recorded && !f.din) delete body.din;
    if (body.flags) body.flags = Object.fromEntries(Object.entries(body.flags).filter(([, v]) => v !== null));
    if (kind === 'entity') { delete body.flags; if (entTans.length > 1) delete body.tan; }   // facts are no longer asked here: the server keeps the stored ones
    api.saveOrg(kind, body, rec?.id).then(r => onSaved(r)).catch(e => setErr(errMsg(e) + (e?.response?.data?.warnings?.length ? ` (${e.response.data.warnings.join('; ')})` : '')));
  };
  const entOpts = org.entities.map(e => [e.id, `${e.short_code} — ${e.legal_name}`]);
  const states = (meta.constants.states || []).map(s => [s.abbr, `${s.abbr} — ${s.name}`]);
  const flagGrid = keys => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, gridColumn: '1 / -1' }}>{keys.map(k => <Field key={k} label={label(k)}><Select value={tri(f.flags?.[k])} onChange={v => setFlag(k, v)} options={[['yes', 'Yes'], ['no', 'No']]} placeholder="Not recorded" /></Field>)}</div>;
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 };
  return (
    <Modal title={`${rec ? 'Edit' : 'New'} ${kind}`} onClose={onClose} width={760}>
      {err && <Note tone="error">{err}</Note>}
      {rec?.data_status === 'approved' && <Note tone="warn">Changing identifiers, type, state, periodicity or dates sends an approved record back to draft until it is approved again.</Note>}
      {kind === 'entity' && <div style={grid}>
        <Field label="Legal name"><Input value={f.legal_name || ''} onChange={e => set('legal_name', e.target.value)} /></Field>
        <Field label="Short code (file names)"><Input value={f.short_code || ''} onChange={e => set('short_code', e.target.value)} /></Field>
        <Field label="Type"><Select value={f.type} onChange={v => set('type', v)} options={Object.entries(meta.constants.entity_types)} /></Field>
        <Field label="PAN"><Input value={f.pan || ''} onChange={e => set('pan', e.target.value)} /></Field>
        {entTans.length > 1
          ? <Field label="TAN No." hint="Several TANs — change them in Registrations">{entTans.map(r => r.number).join(', ')}</Field>
          : <Field label="TAN No." hint="Saved as this company's TAN registration; leave blank until the real TAN is known"><Input value={f.tan || ''} onChange={e => set('tan', e.target.value.toUpperCase())} placeholder="e.g. AHMD12345E" /></Field>}
        {f.type === 'LLP' ? <Field label="LLPIN"><Input value={f.llpin || ''} onChange={e => set('llpin', e.target.value)} /></Field> : <Field label="CIN"><Input value={f.cin || ''} onChange={e => set('cin', e.target.value)} /></Field>}
        {f.type !== 'LLP' && <Field label="Listed"><Select value={tri(f.listed)} onChange={v => set('listed', fromTri(v))} options={[['yes', 'Yes'], ['no', 'No']]} placeholder="Not recorded" /></Field>}
        {f.listed === true && <Field label="What is listed" hint="Shares and NCDs carry different SEBI obligations"><Select value={f.listing_type || ''} onChange={v => set('listing_type', v || null)} options={[['equity', 'Shares (equity)'], ['debt', 'Debt securities (NCDs) only'], ['equity_and_debt', 'Shares and NCDs']]} placeholder="Not recorded" /></Field>}
        {f.listed === true && <Field label="Exchanges"><Input value={(f.exchanges || []).join(', ')} onChange={e => set('exchanges', e.target.value.split(',').map(x => x.trim()).filter(Boolean))} placeholder="NSE, BSE" /></Field>}
        <Field label="Incorporation date"><Input type="date" value={f.incorporation_date || ''} onChange={e => set('incorporation_date', e.target.value)} /></Field>
        <Field label="Zoho Books organisation id"><Input value={f.zoho_org_id || ''} onChange={e => set('zoho_org_id', e.target.value)} /></Field>
        <Field label="Financial year">April–March</Field>
        <div style={{ gridColumn: '1 / -1', ...S.label, marginTop: 6 }}>Threshold history (per financial year)</div>
        <div style={{ gridColumn: '1 / -1', ...S.row }}>
          <Input placeholder="FY e.g. 2025-26" value={fyKey} onChange={e => setFyKey(e.target.value)} style={{ width: 140 }} />
          {fyKey && !f.fy_facts?.[fyKey] && <Btn small onClick={() => setF(x => ({ ...x, fy_facts: { ...x.fy_facts, [fyKey]: {} } }))}>Add year</Btn>}
          {Object.keys(f.fy_facts || {}).map(k => <Tag key={k} tone="lav">{k}</Tag>)}
        </div>
        {fyKey && f.fy_facts?.[fyKey] && <div style={{ gridColumn: '1 / -1', ...grid }}>
          {meta.constants.fy_facts.map(k => <Field key={k} label={`${k.replace(/_/g, ' ')} (₹ / count)`}><Input type="number" value={f.fy_facts[fyKey][k] ?? ''} onChange={e => setF(x => ({ ...x, fy_facts: { ...x.fy_facts, [fyKey]: { ...x.fy_facts[fyKey], [k]: e.target.value } } }))} /></Field>)}
          <Field label="Tax audit required"><Select value={tri(f.fy_facts[fyKey].tax_audit_required)} onChange={v => setF(x => ({ ...x, fy_facts: { ...x.fy_facts, [fyKey]: { ...x.fy_facts[fyKey], tax_audit_required: fromTri(v) } } }))} options={[['yes', 'Yes'], ['no', 'No']]} placeholder="Not recorded" /></Field>
          <Field label="Source of these figures"><Input value={f.fy_facts[fyKey].source || ''} onChange={e => setF(x => ({ ...x, fy_facts: { ...x.fy_facts, [fyKey]: { ...x.fy_facts[fyKey], source: e.target.value } } }))} /></Field>
        </div>}
        <Field label="Notes" style={{ gridColumn: '1 / -1' }}><Area value={f.notes || ''} onChange={e => set('notes', e.target.value)} /></Field>
      </div>}
      {kind === 'establishment' && <div style={grid}>
        <Field label="Entity"><Select value={f.entity_id || ''} onChange={v => set('entity_id', v)} options={entOpts} placeholder="Choose" /></Field>
        <Field label="Name"><Input value={f.name || ''} onChange={e => set('name', e.target.value)} /></Field>
        <Field label="Kind"><Select value={f.kind} onChange={v => set('kind', v)} options={['office', 'branch', 'factory', 'warehouse', 'site']} /></Field>
        <Field label="State"><Select value={f.state || ''} onChange={v => set('state', v)} options={states} placeholder="Choose" /></Field>
        <Field label="City"><Input value={f.city || ''} onChange={e => set('city', e.target.value)} /></Field>
        <Field label="Headcount"><Input type="number" value={f.headcount ?? ''} onChange={e => set('headcount', e.target.value)} /></Field>
        <Field label="Active from"><Input type="date" value={f.active_from || ''} onChange={e => set('active_from', e.target.value)} /></Field>
        <Field label="Active to"><Input type="date" value={f.active_to || ''} onChange={e => set('active_to', e.target.value)} /></Field>
        <Field label="Address" style={{ gridColumn: '1 / -1' }}><Input value={f.address || ''} onChange={e => set('address', e.target.value)} /></Field>
        {flagGrid(meta.constants.est_flags)}
      </div>}
      {kind === 'person' && <div style={grid}>
        <Field label="Name"><Input value={f.name || ''} onChange={e => set('name', e.target.value)} /></Field>
        <Field label="DIN / DPIN" hint={rec?.din_recorded ? 'Recorded (shown masked). Enter again only to change it.' : ''}><Input value={f.din || ''} onChange={e => set('din', e.target.value)} placeholder={rec?.din_recorded ? rec.din : ''} /></Field>
        <Field label="DSC expiry"><Input type="date" value={f.dsc_expiry || ''} onChange={e => set('dsc_expiry', e.target.value)} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><span style={S.label}>Roles (one DIR-3 KYC task per person, not per company)</span>
          {(f.roles || []).map((ro, i) => <div key={i} style={{ ...S.row, marginBottom: 6 }}><Select value={ro.entity_id} onChange={v => set('roles', f.roles.map((x, j) => (j === i ? { ...x, entity_id: v } : x)))} options={entOpts} style={{ width: 260 }} /><Input value={ro.designation} onChange={e => set('roles', f.roles.map((x, j) => (j === i ? { ...x, designation: e.target.value } : x)))} placeholder="Designation" style={{ width: 200 }} /><Btn small kind="ghost" onClick={() => set('roles', f.roles.filter((_, j) => j !== i))}>Remove</Btn></div>)}
          <Btn small onClick={() => set('roles', [...(f.roles || []), { entity_id: org.entities[0]?.id || '', designation: 'Director' }])}>Add role</Btn></div>
      </div>}
      <div style={{ ...S.row, justifyContent: 'flex-end', marginTop: 14 }}><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save}>Save</Btn></div>
    </Modal>
  );
}

// Registrations: the main types have their own field lists (TAN, GST regular / ISD, PF, ESIC, Professional Tax); every other
// type keeps the general form. Fields marked * are checked by the server too. Certificates and letters are uploaded files of
// the company (encrypted, stored once). Never a password: the server refuses such fields.
const SPECIAL = ['TAN', 'GST_REGULAR', 'GST_ISD', 'PF', 'ESIC', 'PT'];
const FREQ_OPTS = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['half_yearly', 'Half-yearly'], ['annual', 'Annual']];
const must = l => `${l} *`;

function DocField({ label, required, entityId, fileId, onChange }) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const upload = async file => {
    if (!file) return;
    setBusy(true); setErr('');
    const fd = new FormData(); fd.append('entity_id', entityId); fd.append('file', file);
    try { const r = await api.regFile(fd); setName(r.file.name); onChange(r.file.id); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Field label={required ? must(label) : label} hint={!entityId ? 'Choose the entity first' : busy ? 'Uploading…' : 'PDF or image — stored encrypted'}>
      <div style={{ ...S.row, gap: 6 }}>
        {fileId && <Btn small kind="ghost" onClick={() => openFile(fileId).catch(e => setErr(errMsg(e)))}>View {name || 'attached file'}</Btn>}
        <input type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={!entityId || busy} onChange={e => upload(e.target.files[0])} aria-label={label} style={{ fontSize: '0.75rem', maxWidth: 210 }} />
      </div>
      {err && <span style={{ color: C.red, fontSize: '0.72rem' }}>{err}</span>}
    </Field>
  );
}

function RegistrationModal({ rec, meta, org, onClose, onSaved }) {
  const isPt = t => t === 'PT_PTRC' || t === 'PT_PTEC';
  const partner = (r, type) => org.registrations.find(x => x.entity_id === r.entity_id && x.type === type && x.state === r.state && x.status !== 'inactive' && x.id !== r.id);
  const [f, setF] = useState(() => {
    if (rec && isPt(rec.type)) {
      const prc = rec.type === 'PT_PTRC' ? rec : partner(rec, 'PT_PTRC');
      const pec = rec.type === 'PT_PTEC' ? rec : partner(rec, 'PT_PTEC');
      return { entity_id: rec.entity_id, type: 'PT', state: rec.state, prc_number: prc?.number || '', pec_number: pec?.number || '', prc_frequency: prc?.filing_frequency || '', pec_frequency: pec?.filing_frequency || '',
        documents: { prc_letter: prc?.documents?.prc_letter || '', pec_letter: pec?.documents?.pec_letter || '' }, prc_id: prc?.id, pec_id: pec?.id };
    }
    return { flags: {}, establishment_ids: [], documents: {}, apob: [], ...JSON.parse(JSON.stringify(rec || {})) };
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const savedApob = (rec?.apob || []).length;                       // saved places of business can be corrected, not removed
  const t = f.type || '';
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const setDoc = (slot, id) => setF(x => ({ ...x, documents: { ...(x.documents || {}), [slot]: id } }));
  const setFlag = (k, v) => setF(x => ({ ...x, flags: { ...x.flags, [k]: fromTri(v) } }));
  const setApob = (i, k, v) => setF(x => ({ ...x, apob: x.apob.map((b, j) => (j === i ? { ...b, [k]: v } : b)) }));
  const entOpts = org.entities.map(e => [e.id, `${e.short_code} — ${e.legal_name}`]);
  const states = (meta.constants.states || []).map(s => [s.abbr, `${s.abbr} — ${s.name}`]);
  const typeOpts = Object.entries(meta.constants.reg_types).flatMap(([k, v]) => (k === 'PT_PTRC' ? (!rec || isPt(rec.type) ? [['PT', 'Professional Tax (PTRC + PTEC)']] : []) : k === 'PT_PTEC' ? [] : [[k, v]]));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      let res;
      if (t === 'PT') res = await api.savePt({ entity_id: f.entity_id, state: f.state, prc_number: f.prc_number, pec_number: f.pec_number, prc_frequency: f.prc_frequency, pec_frequency: f.pec_frequency, documents: f.documents, prc_id: f.prc_id, pec_id: f.pec_id, strict: true });
      else {
        const body = { ...f, rev: rec?.rev };
        if (SPECIAL.includes(t)) { body.strict = true; delete body.flags; }           // flags are not on these forms: the server keeps the stored ones
        else if (body.flags) body.flags = Object.fromEntries(Object.entries(body.flags).filter(([, v]) => v !== null));
        res = await api.saveOrg('registration', body, rec?.id);
      }
      onSaved(res);
    } catch (e) { setErr(errMsg(e) + (e?.response?.data?.warnings?.length ? ` (${e.response.data.warnings.join('; ')})` : '')); } finally { setBusy(false); }
  };
  const date = (k, label) => <Field label={label}><Input type="date" value={f[k] || ''} onChange={e => set(k, e.target.value)} /></Field>;
  const text = (k, label, extra = {}) => <Field label={label} hint={extra.hint}><Input value={f[k] || ''} placeholder={extra.placeholder} onChange={e => set(k, extra.upper ? e.target.value.toUpperCase() : e.target.value)} /></Field>;
  const stateSel = (label, hint) => <Field label={label} hint={hint}><Select value={f.state || ''} onChange={v => set('state', v)} options={states} placeholder="—" /></Field>;
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 };
  return (
    <Modal title={`${rec ? 'Edit' : 'New'} registration`} onClose={onClose} width={780}>
      {err && <Note tone="error">{err}</Note>}
      {rec?.data_status === 'approved' && <Note tone="warn">Changing the number, type, state, periodicity or dates sends an approved registration back to draft until it is approved again.</Note>}
      <div style={grid}>
        <Field label={must('Entity')}><Select value={f.entity_id || ''} onChange={v => set('entity_id', v)} options={entOpts} placeholder="Choose" disabled={!!rec && t === 'PT'} /></Field>
        <Field label={must('Type')}><Select value={t} onChange={v => set('type', v)} options={typeOpts} placeholder="Choose" disabled={!!rec && t === 'PT'} /></Field>
        {!t && <div style={{ ...S.muted, alignSelf: 'center' }}>Choose the type to see its fields.</div>}

        {t === 'TAN' && <>
          {text('number', must('TAN number'), { upper: true, placeholder: 'e.g. AHMD12345E' })}
          {stateSel('State')}
          {date('active_from', must('TAN active from'))}
          {date('active_to', 'Expiry')}
          {text('traces_user_id', 'TRACES / TAN user ID', { hint: 'The login ID only — never a password' })}
          <DocField label="TAN letter" entityId={f.entity_id} fileId={f.documents?.tan_letter} onChange={id => setDoc('tan_letter', id)} />
        </>}

        {(t === 'GST_REGULAR' || t === 'GST_ISD') && <>
          {text('number', must('GSTIN number'), { upper: true })}
          {stateSel(must('State'))}
          <Field label={must('Filing frequency')}><Select value={f.filing_frequency || ''} onChange={v => set('filing_frequency', v)} options={FREQ_OPTS} placeholder="Choose" /></Field>
          <Field label={must('Regime')}><Select value={f.regime || ''} onChange={v => set('regime', v)} options={[['regular', 'Regular'], ['qrmp', 'QRMP'], ['composition', 'Composition'], ['other', 'Other']]} placeholder="Choose" /></Field>
          {date('active_from', must('Active from'))}
          {date('active_to', 'Expiry')}
          {text('jurisdiction', must('Jurisdiction'))}
          {text('division', must('Division'))}
          {text('range', must('Range'))}
          {text('unit', must('Unit'))}
          <DocField label="GST certificate" required entityId={f.entity_id} fileId={f.documents?.gst_certificate} onChange={id => setDoc('gst_certificate', id)} />
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={{ ...S.label, marginTop: 6 }}>Additional places of business</div>
            {(f.apob || []).map((b, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 1fr) minmax(200px, 2fr) auto', gap: 8, marginBottom: 6 }}>
                <Input placeholder="Branch name" value={b.name || ''} onChange={e => setApob(i, 'name', e.target.value)} aria-label={`Branch name ${i + 1}`} />
                <Input placeholder="Branch address" value={b.address || ''} onChange={e => setApob(i, 'address', e.target.value)} aria-label={`Branch address ${i + 1}`} />
                {i >= savedApob ? <Btn small kind="ghost" onClick={() => setF(x => ({ ...x, apob: x.apob.filter((_, j) => j !== i) }))}>Remove</Btn> : <span />}
              </div>
            ))}
            <Btn small onClick={() => setF(x => ({ ...x, apob: [...(x.apob || []), { name: '', address: '' }] }))}>+ Add place of business</Btn>
          </div>
        </>}

        {(t === 'PF' || t === 'ESIC') && <>
          {text('number', must(t === 'PF' ? 'PF registration no.' : 'ESI registration no.'), { upper: true })}
          {text('city', must('City'))}
          {date('active_from', must('Active from'))}
          {date('active_to', 'Expiry')}
          <DocField label={t === 'PF' ? 'PF letter' : 'ESIC letter'} entityId={f.entity_id} fileId={f.documents?.[t === 'PF' ? 'pf_letter' : 'esic_letter']} onChange={id => setDoc(t === 'PF' ? 'pf_letter' : 'esic_letter', id)} />
        </>}

        {t === 'PT' && <>
          {stateSel(must('State'), 'Professional Tax rules differ by state')}
          {text('prc_number', must('PRC number (PTRC)'), { upper: true })}
          {text('pec_number', must('PEC number (PTEC)'), { upper: true })}
          <DocField label="PRC letter" entityId={f.entity_id} fileId={f.documents?.prc_letter} onChange={id => setDoc('prc_letter', id)} />
          <DocField label="PEC letter" entityId={f.entity_id} fileId={f.documents?.pec_letter} onChange={id => setDoc('pec_letter', id)} />
          <Field label="PTRC return periodicity" hint="Needed to schedule PT due dates"><Select value={f.prc_frequency || ''} onChange={v => set('prc_frequency', v)} options={FREQ_OPTS} placeholder="Not recorded" /></Field>
          <Field label="PTEC payment periodicity" hint="Needed to schedule PT due dates"><Select value={f.pec_frequency || ''} onChange={v => set('pec_frequency', v)} options={FREQ_OPTS} placeholder="Not recorded" /></Field>
        </>}

        {t && !SPECIAL.includes(t) && <>
          <Field label="Number (GSTIN / TAN / code)" hint="Leave the record out until the real number is known — never a placeholder"><Input value={f.number || ''} onChange={e => set('number', e.target.value)} /></Field>
          {stateSel('State')}
          <Field label="Filing frequency / periodicity"><Select value={f.filing_frequency || ''} onChange={v => set('filing_frequency', v)} options={['monthly', 'quarterly', 'half_yearly', 'annual']} placeholder="Not recorded" /></Field>
          <Field label="Regime"><Select value={f.regime || ''} onChange={v => set('regime', v)} options={[['regular', 'Regular'], ['qrmp', 'QRMP'], ['composition', 'Composition'], ['other', 'Other']]} placeholder="—" /></Field>
          {date('active_from', 'Active from')}
          {date('active_to', 'Active to / expiry')}
          {text('jurisdiction', 'Jurisdiction')}
          {text('authority', 'Authority')}
          {text('portal_url', 'Portal URL (no passwords)')}
          {org.establishments.some(b => b.entity_id === f.entity_id) && <div><Multi label="Establishments" options={org.establishments.filter(b => b.entity_id === f.entity_id).map(b => [b.id, b.name])} value={f.establishment_ids || []} onChange={v => set('establishment_ids', v)} width={220} /></div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, gridColumn: '1 / -1' }}>{meta.constants.reg_flags.map(k => <Field key={k} label={label(k)}><Select value={tri(f.flags?.[k])} onChange={v => setFlag(k, v)} options={[['yes', 'Yes'], ['no', 'No']]} placeholder="Not recorded" /></Field>)}</div>
          <Field label="Notes" style={{ gridColumn: '1 / -1' }}><Area value={f.notes || ''} onChange={e => set('notes', e.target.value)} /></Field>
        </>}
      </div>
      {SPECIAL.includes(t) && <p style={{ ...S.small, marginTop: 8 }}>* compulsory</p>}
      <div style={{ ...S.row, justifyContent: 'flex-end', marginTop: 14 }}><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={busy || !t} onClick={save}>Save</Btn></div>
    </Modal>
  );
}

function EventModal({ ev, meta, org, onClose, onSaved }) {
  const [f, setF] = useState(() => ({ status: 'open', ...(ev || {}), event_at_local: ev?.event_at ? new Date(Date.parse(ev.event_at) + 330 * 60000).toISOString().slice(0, 16) : '' }));
  const [err, setErr] = useState('');
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const save = () => {
    const { event_at_local, ...body } = f;
    body.event_at = event_at_local ? `${event_at_local}:00+05:30` : null;
    if (event_at_local && !body.event_date) body.event_date = event_at_local.slice(0, 10);
    api.saveEvent({ ...body, rev: ev?.rev }, ev?.id).then(onSaved).catch(e => setErr(errMsg(e)));
  };
  return (
    <Modal title={`${ev ? 'Edit' : 'Record'} event`} onClose={onClose} width={640}>
      {err && <Note tone="error">{err}</Note>}
      <Note tone="info">Saving an event creates the tasks it triggers (if their applicability is decided) and recomputes dates that depend on it, e.g. AOC-4 / MGT-7 from the AGM, a reply from the notice's date.</Note>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
        <Field label="Entity"><Select value={f.entity_id || ''} onChange={v => set('entity_id', v)} options={org.entities.map(e => [e.id, `${e.short_code} — ${e.legal_name}`])} placeholder="Choose" /></Field>
        <Field label="Registration (optional)"><Select value={f.registration_id || ''} onChange={v => set('registration_id', v || null)} options={org.registrations.filter(r => r.entity_id === f.entity_id).map(r => [r.id, `${r.type} ${r.number}`])} placeholder="—" /></Field>
        <Field label="Type"><Select value={f.type || ''} onChange={v => set('type', v)} options={Object.entries(meta.constants.event_types)} placeholder="Choose" /></Field>
        <Field label="Title"><Input value={f.title || ''} onChange={e => set('title', e.target.value)} /></Field>
        <Field label="Event date"><Input type="date" value={f.event_date || ''} onChange={e => set('event_date', e.target.value)} /></Field>
        <Field label="Event time (Indian time) — for hours-based deadlines"><Input type="datetime-local" value={f.event_at_local} onChange={e => set('event_at_local', e.target.value)} /></Field>
        {f.type === 'AGM' && <Field label="FY of the accounts adopted"><Input value={f.fy || ''} onChange={e => set('fy', e.target.value)} placeholder="2025-26" /></Field>}
        <Field label="Reply / action due (from the document)"><Input type="date" value={f.response_due || ''} onChange={e => set('response_due', e.target.value)} /></Field>
        <Field label="Reference (notice no., DIN, order no.)"><Input value={f.reference || ''} onChange={e => set('reference', e.target.value)} /></Field>
        <Field label="Authority"><Input value={f.authority || ''} onChange={e => set('authority', e.target.value)} /></Field>
        <Field label="Status"><Select value={f.status} onChange={v => set('status', v)} options={['open', 'closed', 'cancelled']} /></Field>
        {ev && <Field label="Reason for the change"><Input value={f.reason || ''} onChange={e => set('reason', e.target.value)} /></Field>}
        <Field label="Notes" style={{ gridColumn: '1 / -1' }}><Area value={f.notes || ''} onChange={e => set('notes', e.target.value)} /></Field>
      </div>
      <div style={{ ...S.row, justifyContent: 'flex-end', marginTop: 12 }}><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save}>Save</Btn></div>
    </Modal>
  );
}

function ImportPanel({ meta, onDone }) {
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const run = (step, v1) => {
    setErr('');
    let p;
    if (v1) p = api.importV1(step);
    else { if (!file) { setErr('Choose a file'); return; } const fd = new FormData(); fd.append('file', file); p = api.importStep(step, fd); }
    p.then(r => { setRes(r); if (r.committed) onDone(); }).catch(e => { setErr(errMsg(e)); if (e?.response?.data?.results) setRes(e.response.data); });
  };
  return (
    <Section title="Import master data" sub="Preview first. The import is all-or-nothing: a single error stops the whole file. Imported records are drafts until approved.">
      {err && <Note tone="error">{err}</Note>}
      <div style={S.row}>
        <Btn kind="ghost" onClick={() => download('/import/template.xlsx', {}, 'template.xlsx').catch(e => setErr(errMsg(e)))}>Download template</Btn>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={e => setFile(e.target.files[0] || null)} aria-label="Import file" />
        <Btn onClick={() => run('preview')}>Preview</Btn>
        {res && !res.committed && !res.errors && <Btn kind="primary" onClick={() => run('commit')}>Import</Btn>}
      </div>
      {meta.live && <div style={{ ...S.row, marginTop: 10 }}><span style={S.muted}>Carry over the companies of Compliance Dashboard v1 (as drafts; PAN, CIN and type must then be checked):</span><Btn small onClick={() => run('preview', true)}>Preview v1 companies</Btn><Btn small kind="primary" onClick={() => { if (window.confirm('Add the Compliance v1 companies as draft entities?')) run('commit', true); }}>Carry over</Btn></div>}
      {res && <div style={{ marginTop: 10 }}>
        <div style={S.muted}>{res.committed ? 'Imported.' : 'Preview — nothing saved yet.'} {Object.entries(res.counts || {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>
        {res.unknown_columns?.length > 0 && <Note tone="warn">Columns ignored: {res.unknown_columns.join('; ')}</Note>}
        <Table rows={res.results || []} rowKey={(r, i) => `${r.sheet}${r.row}${i}`} maxHeight={320} cols={[{ label: 'Sheet', key: 'sheet' }, { label: 'Row', key: 'row' }, { label: 'Record', render: r => r.label || '' }, { label: 'Result', render: r => <Tag tone={r.action === 'error' ? 'red' : r.action === 'new' ? 'green' : 'grey'}>{r.action}</Tag> }, { label: 'Messages', render: r => [r.error, ...(r.warnings || [])].filter(Boolean).join('; ') }]} />
      </div>}
    </Section>
  );
}

function TeamPanel({ meta, org, users, onDone }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.team().then(t => setRows(t.rows || [])).catch(e => setErr(errMsg(e))); }, []);
  if (!rows) return err ? <Note tone="error">{err}</Note> : <Empty>Loading…</Empty>;
  const people = [['', '—'], ...users.map(u => [u.id, u.name])];
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <Section title="Team mapping" sub="Owner, backup owner and reviewer for new tasks. The most specific row wins (registration > entity + category > category > entity > everything). Existing tasks keep their people.">
      {err && <Note tone="error">{err}</Note>}
      <Table rows={rows} rowKey={(r, i) => r.id || i} empty="No mapping yet — new tasks are unassigned"
        cols={[
          { label: 'Entity', render: (r) => <Select value={r.entity_id || '*'} onChange={v => set(rows.indexOf(r), 'entity_id', v)} options={[['*', 'Any entity'], ...org.entities.map(e => [e.id, e.short_code])]} /> },
          { label: 'Category', render: r => <Select value={r.category || '*'} onChange={v => set(rows.indexOf(r), 'category', v)} options={[['*', 'Any category'], ...meta.constants.categories.map(c => [c, c])]} /> },
          { label: 'Registration', render: r => <Select value={r.registration_id || ''} onChange={v => set(rows.indexOf(r), 'registration_id', v)} options={org.registrations.filter(x => !r.entity_id || r.entity_id === '*' || x.entity_id === r.entity_id).map(x => [x.id, `${x.type} ${x.number}`])} placeholder="Any" /> },
          { label: 'Owner', render: r => <Select value={r.owner_id || ''} onChange={v => set(rows.indexOf(r), 'owner_id', v)} options={people} /> },
          { label: 'Backup', render: r => <Select value={r.backup_owner_id || ''} onChange={v => set(rows.indexOf(r), 'backup_owner_id', v)} options={people} /> },
          { label: 'Reviewer', render: r => <Select value={r.checker_id || ''} onChange={v => set(rows.indexOf(r), 'checker_id', v)} options={people} /> },
          { label: '', render: r => <Btn small kind="ghost" onClick={() => setRows(rows.filter(x => x !== r))}>Remove</Btn> },
        ]} />
      <div style={{ ...S.row, marginTop: 10 }}><Btn onClick={() => setRows([...rows, { entity_id: '*', category: '*' }])}>Add row</Btn><Btn kind="primary" onClick={() => api.saveTeam(rows).then(t => { setRows(t.rows); onDone('Team mapping saved'); }).catch(e => setErr(errMsg(e)))}>Save mapping</Btn></div>
    </Section>
  );
}

export default function MastersTab({ meta, org, users, stamp, onChanged }) {
  const [tab, setTab] = useState('entities');
  const [edit, setEdit] = useState(null);
  const [events, setEvents] = useState(null);
  const [evEdit, setEvEdit] = useState(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { if (tab === 'events') api.events().then(r => setEvents(r.events)).catch(e => setErr(errMsg(e))); }, [tab, stamp]);
  const r = meta.actor.rights;
  const ent = new Map(org.entities.map(e => [e.id, e]));
  const approve = (kind, id) => api.approveOrg(kind, id).then(() => { setMsg('Approved'); onChanged(); }).catch(e => setErr(errMsg(e)));
  const statusCell = x => <>{(() => { const [t, l] = STATUS_TAG[x.data_status] || ['grey', x.data_status]; return <Tag tone={t}>{l}</Tag>; })()}{x.warnings?.length > 0 && <div style={{ ...S.small, color: C.amber }}>{x.warnings.join('; ')}</div>}</>;
  const approveBtn = (kind, x) => (r.approve && x.data_status === 'draft' ? <Btn small onClick={e => { e.stopPropagation(); approve(kind, x.id); }}>Approve</Btn> : null);
  // entities and registrations: every user of the module may add and edit (not read-only auditors; a user limited to some companies
  // cannot add a new company); establishments, people and events keep needing "Master data". Nothing here can be deleted.
  const canOrg = !meta.actor.auditor;
  const canAdd = kind => (kind === 'entity' ? canOrg && !meta.actor.scoped : kind === 'registration' ? canOrg : r.master);
  const add = kind => (canAdd(kind) ? <Btn kind="onNavy" small onClick={() => setEdit({ kind, rec: null })}>Add {kind}</Btn> : null);
  return (
    <div>
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      {!meta.live && <Note tone="demo">Demo masters are illustrative and can never be approved as real master data.</Note>}
      {/* Establishments, People and Events are hidden at the user's request (2 Dec 2026); their records and sections below are kept */}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'entities', label: 'Entities', count: org.entities.length }, { id: 'registrations', label: 'Registrations', count: org.registrations.length }, { id: 'team', label: 'Team mapping' }, ...(r.master ? [{ id: 'import', label: 'Import' }] : [])]} />
      {tab === 'entities' && <Section title="Legal entities" sub="Group → entity. Entity-level obligations (ITR, ROC, advance tax) are created once per entity, never once per GSTIN." right={add('entity')} flush>
        <Table rows={org.entities} onRow={canOrg ? x => setEdit({ kind: 'entity', rec: x }) : undefined} empty="No entities yet. Add one, import the template, or carry over the Compliance v1 companies (Import)."
          cols={[{ label: 'Entity', render: x => <><b>{x.short_code}</b> {x.legal_name}<div style={S.small}>{meta.constants.entity_types[x.type]}{x.listed ? ` · listed (${(x.exchanges || []).join(', ')})` : ''}</div></> }, { label: 'PAN', key: 'pan' }, { label: 'CIN / LLPIN', render: x => x.cin || x.llpin || '—', hideSm: true }, { label: 'Status', render: statusCell }, { label: '', render: x => approveBtn('entity', x) }]} /></Section>}
      {tab === 'registrations' && <Section title="Registrations" sub="GSTIN (regular / ISD / TDS / TCS), TAN, PF, ESIC, PT, LWF, IEC, licences — each with its own tasks. Several GSTINs in one state are tracked separately." right={add('registration')} flush>
        <Table rows={org.registrations} onRow={canOrg ? x => setEdit({ kind: 'registration', rec: x }) : undefined} empty="No registrations"
          cols={[{ label: 'Entity', render: x => ent.get(x.entity_id)?.short_code }, { label: 'Type', render: x => meta.constants.reg_types[x.type] }, { label: 'Number', render: x => <b>{x.number}</b> }, { label: 'State', key: 'state' }, { label: 'Frequency', render: x => x.filing_frequency || <i style={{ color: C.amber }}>not recorded</i> }, { label: 'Active', render: x => `${x.active_from ? dt(x.active_from) : '—'} → ${x.active_to ? dt(x.active_to) : 'open'}`, hideSm: true }, { label: 'Files', hideSm: true, render: x => { const n = Object.values(x.documents || {}).filter(Boolean).length; return n ? `${n} attached` : (x.type === 'GST_REGULAR' || x.type === 'GST_ISD') ? <i style={{ color: C.amber }}>certificate missing</i> : '—'; } }, { label: 'Status', render: statusCell }, { label: '', render: x => approveBtn('registration', x) }]} /></Section>}
      {tab === 'establishments' && <Section title="Establishments / branches" right={add('establishment')} flush>
        <Table rows={org.establishments} onRow={r.master ? x => setEdit({ kind: 'establishment', rec: x }) : undefined} empty="No establishments"
          cols={[{ label: 'Entity', render: x => ent.get(x.entity_id)?.short_code }, { label: 'Name', key: 'name' }, { label: 'State', key: 'state' }, { label: 'Headcount', num: true, render: x => x.headcount ?? '—' }, { label: 'Status', render: statusCell }]} /></Section>}
      {tab === 'people' && <Section title="People (directors / partners / signatories)" sub="DIR-3 KYC and DSC renewal are per person — once, even for a director of several group companies. DINs are shown masked." right={add('person')} flush>
        <Table rows={org.people} onRow={r.master ? x => setEdit({ kind: 'person', rec: x }) : undefined} empty="No people"
          cols={[{ label: 'Name', key: 'name' }, { label: 'DIN', render: x => x.din || '—' }, { label: 'DSC expiry', render: x => dt(x.dsc_expiry) }, { label: 'Roles', render: x => x.roles.map(ro => `${ent.get(ro.entity_id)?.short_code || '?'}: ${ro.designation}`).join(' · ') }]} /></Section>}
      {tab === 'events' && <Section title="Events" sub="AGMs, notices, hearings, orders, cancellations, material events, remittances … — they create and date event-driven tasks" right={r.master ? <Btn kind="onNavy" small onClick={() => setEvEdit({ ev: null })}>Record event</Btn> : null} flush>
        {!events ? <Empty>Loading…</Empty> : <Table rows={events} onRow={r.master ? x => setEvEdit({ ev: x }) : undefined} empty="No events"
          cols={[{ label: 'Date', render: x => <>{dt(x.event_date)}{x.event_at && <div style={S.small}>{new Date(x.event_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST</div>}</> }, { label: 'Type', render: x => meta.constants.event_types[x.type] }, { label: 'Entity', render: x => ent.get(x.entity_id)?.short_code }, { label: 'Title', render: x => <>{x.title}<div style={S.small}>{x.reference}</div></> }, { label: 'Reply due', render: x => dt(x.response_due) }, { label: 'Status', key: 'status' }]} />}
      </Section>}
      {tab === 'team' && <TeamPanel meta={meta} org={org} users={users} onDone={t => { setMsg(t); onChanged(); }} />}
      {tab === 'import' && <ImportPanel meta={meta} onDone={() => { setMsg('Imported'); onChanged(); }} />}
      {edit && edit.kind === 'registration' && <RegistrationModal rec={edit.rec} meta={meta} org={org} onClose={() => setEdit(null)} onSaved={res => { setEdit(null); setMsg(`Saved${res.prc || res.pec ? ` — Professional Tax: ${[res.prc && `PTRC ${res.prc.number}`, res.pec && `PTEC ${res.pec.number}`].filter(Boolean).join(', ')}` : ''}${res.warnings?.length ? ` — check: ${res.warnings.join('; ')}` : ''}`); onChanged(); }} />}
      {edit && edit.kind !== 'registration' && <RecordModal kind={edit.kind} rec={edit.rec} meta={meta} org={org} onClose={() => setEdit(null)} onSaved={res => { setEdit(null); setMsg(`Saved${res.tan_registration ? ` — TAN ${res.tan_registration.number} recorded under Registrations (approve it there)` : ''}${res.warnings?.length ? ` — check: ${res.warnings.join('; ')}` : ''}`); onChanged(); }} />}
      {evEdit && <EventModal ev={evEdit.ev} meta={meta} org={org} onClose={() => setEvEdit(null)} onSaved={res => { setEvEdit(null); setMsg(`Event saved: ${res.created.length} task(s) created, ${res.recomputed} date(s) recomputed${res.blocked.length ? `, ${res.blocked.length} blocked (see Coverage)` : ''}`); onChanged(); api.events().then(x => setEvents(x.events)); }} />}
    </div>
  );
}
