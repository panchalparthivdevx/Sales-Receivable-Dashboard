import React, { useEffect, useState } from 'react';
import { api, errMsg } from './api';
import { S, Btn, Note, StatusBadge, Flags, Empty, dt } from './ui';
import { Hero, Panel, Notice, DataTable, Filters, FSel, Badge, Pills } from './ui2';
import { InputCards, ReconEditor, useRecon } from './ReconParts';
import Gstr1Tab from './Gstr1Tab';

// GST workspace and Provident Fund & PT (V2 + V8): the section's own tasks (from the register, same filters) plus the monthly
// reconciliation inputs for that section. The TDS tab has its own file (TdsTab.js).

export function TaskBlock({ title, params, categories, stamp, onOpenTask, note }) {
  const [tasks, setTasks] = useState(null);
  const [err, setErr] = useState('');
  const key = categories.join(',');
  useEffect(() => { setTasks(null); api.tasks({ ...params, categories: key }).then(r => setTasks(r.tasks)).catch(e => setErr(errMsg(e))); }, [params, key, stamp]);
  return (
    <Panel title={title} note={note}>
      {err && <Note tone="error">{err}</Note>}
      {!tasks && !err ? <Empty>Loading…</Empty> : (
        <DataTable headers={['Obligation / scope', 'Period', 'Due date', 'Status', 'Owner', '']}
          rows={(tasks || []).slice(0, 300).map(t => [<><b>{t.rule_name}</b><br /><small>{t.scope_label}</small></>, t.period_label, <>{t.effective_due ? dt(t.effective_due) : <Badge tone="amber">Not scheduled</Badge>}{t.missing_rule && <><br /><small>State rule missing — never overdue</small></>}</>,
            <><StatusBadge status={t.status} label={t.status_label} /><br /><Flags flags={t.flags} skip={['sample']} /></>, t.owner_name || 'Unassigned', <Btn small kind="ghost" onClick={() => onOpenTask(t.id)}>Open ↗</Btn>])}
          empty="No tasks for these filters. Generate tasks from Coverage & rules once registrations and rules are approved." />
      )}
    </Panel>
  );
}

function useDataset(demo) {
  const [dataset, setDataset] = useState(demo ? 'illustrative' : 'recorded');
  useEffect(() => setDataset(demo ? 'illustrative' : 'recorded'), [demo]);
  return [dataset, setDataset];
}
const DatasetPicker = ({ ws, dataset, setDataset }) => (ws.datasets.length > 1 ? <Filters><FSel label="Reconciliation dataset" value={dataset} onChange={setDataset} options={[['illustrative', 'Illustrative reconciliation (demo)'], ['recorded', 'Team inputs']]} width={260} /></Filters> : null);

// GST workspace: four sections — GSTR-1 (Gstr1Tab.js: sales invoices and credit notes from Zoho Books, Format A / B / Net) opens first;
// GSTR-2B, GSTR-3B and GST Reports are placeholders for the next phases. The monthly reporting inputs and the GST filing tasks stay
// below every section, in a part that opens and closes.
const GST_SUBS = [['gstr1', 'GSTR-1'], ['gstr2b', 'GSTR-2B'], ['gstr3b', 'GSTR-3B'], ['reports', 'GST Reports']];
const PLACEHOLDER = {
  gstr2b: ['GSTR-2B', 'The GSTR-2B section will be built here in a later phase.', 'Until then, the GSTR-2B Reco page in the sidebar reconciles purchase bills with the GSTR-2B downloaded from the GST portal.'],
  gstr3b: ['GSTR-3B', 'The GSTR-3B section will be built here in a later phase.', 'The "GST monthly liability & settlement" inputs below (Monthly reporting inputs & GST filing tasks) keep feeding the existing GST reconciliation reports.'],
  reports: ['GST Reports', 'GST reports will be built here in a later phase.', 'The existing GST reconciliation reports are in Reports.'],
};
const readInputsOpen = () => { try { return sessionStorage.getItem('c2_gst_inputs_open') === '1'; } catch (_) { return false; } };

export function GstTab({ meta, org, ws, demo, params, stamp, onOpenTask, onGotoReport }) {
  const [sub, setSub] = useState('gstr1');                                // GSTR-1 opens by default every time the tab is opened
  const [inputsOpen, setInputsOpen] = useState(readInputsOpen);
  useEffect(() => { try { sessionStorage.setItem('c2_gst_inputs_open', inputsOpen ? '1' : '0'); } catch (_) { /* optional */ } }, [inputsOpen]);
  const ph = PLACEHOLDER[sub];
  return (
    <div>
      <Hero eyebrow="GST WORKSPACE" title="GST reconciliation workspace" sub="Tax-head liability comparisons, actual ledger utilisation and supplier ITC assessments, alongside every GST filing task." tag="GSTR-1 · GSTR-3B · GSTR-2B" tagSub="Inputs entered once, reports read them" />
      <Pills items={GST_SUBS} value={sub} onChange={setSub} label="GST sections" />
      {sub === 'gstr1' && <Gstr1Tab meta={meta} org={org} params={params} />}
      {ph && (
        <Panel title={ph[0]}>
          <p style={{ margin: '0 0 8px', fontSize: 14 }}><b>{ph[1]}</b></p>
          <p style={{ ...S.muted, margin: 0 }}>{ph[2]}</p>
          {sub === 'reports' && <div style={{ marginTop: 12 }}><Btn kind="ghost" onClick={() => onGotoReport('gst13b')}>Open the GST reports in Reports →</Btn></div>}
        </Panel>
      )}
      <div style={{ background: '#fff', border: '1px solid #E4E7EF', borderRadius: 12, marginBottom: 16 }}>
        <button type="button" onClick={() => setInputsOpen(o => !o)} aria-expanded={inputsOpen} aria-controls="c2-gst-inputs"
          style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'none', border: 'none', padding: '14px 18px', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
          <span><b style={{ fontSize: 14, color: '#1A1D2E' }}>Monthly reporting inputs &amp; GST filing tasks</b><br /><span style={S.muted}>GST monthly liability &amp; settlement, vendor filing &amp; ITC assessment, and the GST filing tasks for the filters above</span></span>
          <span style={{ color: '#6656D6', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}>{inputsOpen ? 'Hide ▴' : 'Show ▾'}</span>
        </button>
        {inputsOpen && <div id="c2-gst-inputs" style={{ padding: '0 18px 4px' }}><GstInputs meta={meta} org={org} ws={ws} demo={demo} params={params} stamp={stamp} onOpenTask={onOpenTask} onGotoReport={onGotoReport} /></div>}
      </div>
    </div>
  );
}

/** The GST workspace's earlier content, unchanged: reconciliation inputs (GST, vendor), the GST filing tasks and the note */
function GstInputs({ meta, org, ws, demo, params, stamp, onOpenTask, onGotoReport }) {
  const [dataset, setDataset] = useDataset(demo);
  const [recs, reload, err] = useRecon(['GST', 'VENDOR'], dataset, stamp);
  const [edit, setEdit] = useState(null);
  return (
    <div>
      <DatasetPicker ws={ws} dataset={dataset} setDataset={setDataset} />
      {err && <Note tone="error">{err}</Note>}
      <InputCards types={['GST', 'VENDOR']} ws={ws} org={org} records={recs} canPrepare={meta.actor.rights.prepare} illustrative={dataset === 'illustrative'} onOpen={(type, id) => setEdit({ type, id })} onReports={() => onGotoReport('gst13b')} />
      <TaskBlock title="GST filing tasks" params={params} categories={['GST']} stamp={stamp} onOpenTask={onOpenTask} />
      <Notice>Enter the cash / credit ledger debits used to discharge tax — not challan deposits. Compare outward liability on the same scope and period; RCM and other liabilities are kept apart. A variance starts an internal review; it does not guarantee that a notice is avoided.</Notice>
      {edit && <ReconEditor type={edit.type} id={edit.id} ws={ws} org={org} meta={meta} onClose={() => setEdit(null)} onSaved={reload} />}
    </div>
  );
}

export function PayrollTab({ meta, org, ws, demo, params, stamp, onOpenTask, onGotoReport, onGoto }) {
  const [dataset, setDataset] = useDataset(demo);
  const [recs, reload, err] = useRecon(['PF', 'ESIC', 'PT'], dataset, stamp);
  const [edit, setEdit] = useState(null);
  const ptRegs = org.registrations.filter(r => r.type.startsWith('PT_'));
  return (
    <div>
      <Hero eyebrow="PROVIDENT FUND & PROFESSIONAL TAX" title="Provident Fund, ESIC & Professional Tax" sub="ECR preparation and the separate contribution payment, ESIC contributions, state-wise PTRC deduction / return and PTEC enrolment — with payroll-to-return reconciliation inputs." tag="EPFO · ESIC · State PT" tagSub="No nationwide PT date is assumed" />
      <DatasetPicker ws={ws} dataset={dataset} setDataset={setDataset} />
      <Notice>PF: ECR submission and the contribution payment are separate tasks; capture the TRRN and keep the ECR and payment evidence apart. PT: each state has its own rules, slabs and periodicity — a state without an approved rule stays unscheduled in the missing-rule queue and is never shown as overdue. PTEC is the entity's own enrolment, not a payroll deduction.</Notice>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <Panel title="Registrations in scope">
          <DataTable headers={['Company', 'Type', 'Number', 'State / periodicity']} rows={org.registrations.filter(r => ['PF', 'ESIC', 'PT_PTRC', 'PT_PTEC', 'LWF'].includes(r.type)).map(r => [org.entities.find(e => e.id === r.entity_id)?.short_code, r.type.replace('PT_', 'PT · '), r.number, `${r.state || '—'}${r.filing_frequency ? ` · ${r.filing_frequency}` : r.type.startsWith('PT_') ? ' · periodicity not recorded' : ''}`])} empty="No PF / ESIC / PT registrations yet — add them in Companies & GSTINs." />
        </Panel>
        <Panel title="Payroll imports" note="Upload the salary file and the member-wise ECR / ESIC list, match on exact UAN / IP numbers, then send the reviewed batch here as the reconciliation grid.">
          <Btn kind="primary" onClick={() => onGoto('imports')}>Open Payroll imports →</Btn>
          {ptRegs.some(r => !r.filing_frequency) && <p style={{ ...S.muted, marginTop: 10 }}>Some PT registrations have no periodicity recorded: their tasks stay unscheduled until it is.</p>}
        </Panel>
      </div>
      {err && <Note tone="error">{err}</Note>}
      <InputCards types={['PF', 'ESIC', 'PT']} ws={ws} org={org} records={recs} canPrepare={meta.actor.rights.prepare} illustrative={dataset === 'illustrative'} onOpen={(type, id) => setEdit({ type, id })} onReports={() => onGotoReport('pf')} />
      <TaskBlock title="Provident Fund tasks" params={params} categories={['Provident Fund']} stamp={stamp} onOpenTask={onOpenTask} />
      <TaskBlock title="ESIC tasks" params={params} categories={['ESIC']} stamp={stamp} onOpenTask={onOpenTask} />
      <TaskBlock title="Professional Tax tasks (state-wise)" params={params} categories={['Professional Tax']} stamp={stamp} onOpenTask={onOpenTask} note="Unscheduled PT items have no approved state rule or periodicity yet — they are listed, never counted as overdue." />
      {edit && <ReconEditor type={edit.type} id={edit.id} ws={ws} org={org} meta={meta} onClose={() => setEdit(null)} onSaved={reload} />}
    </div>
  );
}
