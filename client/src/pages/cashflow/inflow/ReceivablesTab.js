import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Upload, Download, Search } from 'lucide-react';
import { S, Tag } from '../../billbooking/ui';
import { cf, errMsg, inr, dmy, monthLabel, longMonth } from '../cfApi';
import { C } from '../cfUi';
import { InflowDrill, asOfText, stick, stickHead, budgetHow, SPACE_SHORT } from './inflowUi';
import { ClientDrawer, AddClientModal, ImportDialog } from './ClientForms';

// ─── Client Receivables: the workbook's sheet — three sections, client details kept by hand (the contract amount first), then per
// month the Monthly Billing (kept by hand, else the contract amount) and the seven columns from Zoho ───

const BUDGET_LABEL = 'Monthly Billing/ Contract Amount/ Budgeted Amount';
// space = Basic Amount of the contract's categories only, so it compares like for like with Monthly Billing (the user, 5 Dec 2026)
const SUB = [
  ['budget', BUDGET_LABEL],
  ['space', `Basic Amount — ${SPACE_SHORT}`],
  ['basic', 'Basic Amount'], ['inv', 'Invoice Amt.'], ['tds', 'TDS'], ['rec', 'Receivable Amount'],
  ['dates', 'Payment Received Date'], ['received', 'Payment Received Amount'], ['out', 'Outstanding Amount'],
];
// monthly_amount = the client's contract amount (asked for before Agreement Start Date on 5 Dec 2026); a month without its own
// Monthly Billing shows it in grey (inside the agreement period when its dates are entered)
const FIXED = [
  ['monthly_amount', BUDGET_LABEL, 118, 'amount'],
  ['agreement_start', 'Agreement Start Date', 92, 'date'],
  ['agreement_end', 'Agreement End Date', 92, 'date'], ['lockin_end', 'Lock-in End Date', 92, 'date'], ['escalation_date', 'Escalation Date', 92, 'date'],
  ['escalation_pct', 'Escalation %', 74, 'pct'], ['security_deposit', 'Client Sec. Deposit', 104, 'amount'],
];
const W_BUDGET = 118;
const amountText = v => inr(Number(String(v).replace(/[₹,\s]/g, '')));

/**
 * A hand-kept amount typed over in place: Enter or leaving the box saves, Escape cancels. The amount is selected when the box opens,
 * so typing replaces it (as in Excel) instead of adding digits to it.
 */
function InlineAmount({ label, current, display, placeholder = '', canEdit, onSave, onError }) {
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const cancelled = useRef(false);
  useEffect(() => { if (edit && ref.current) { cancelled.current = false; ref.current.focus(); ref.current.select(); } }, [edit]);
  if (!canEdit) return display || '';
  if (!edit) return <button type="button" aria-label={label} style={{ ...C.link, textDecoration: 'none', color: 'inherit', minWidth: 60, minHeight: 18, textAlign: 'right' }} onClick={() => { setVal(current); setEdit(true); }}>{display || <span style={{ color: '#C9D3CE' }}>+ add</span>}</button>;
  async function save() {
    if (cancelled.current) return;
    if (val.trim() === current) { setEdit(false); return; }
    setBusy(true);
    try { await onSave(val.trim()); setEdit(false); } catch (e) { onError(errMsg(e)); } finally { setBusy(false); }
  }
  return <input ref={ref} aria-label={label} inputMode="decimal" disabled={busy} style={{ ...S.input, width: 100, textAlign: 'right', padding: '0.2rem 0.35rem' }}
    value={val} placeholder={placeholder} onChange={e => setVal(e.target.value)} onBlur={save}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { cancelled.current = true; setEdit(false); } }} />;
}

/** A month's Monthly Billing (empty = the client's contract amount) */
function BudgetCell({ c, m, canEdit, onSaved, onError }) {
  const b = c.budget[m];
  const how = [...budgetHow(b), ...(b && b.src === 'default' && canEdit ? ['Type to set this month\'s own amount.'] : [])].join('\n');
  const display = b ? <span style={b.src === 'default' ? { color: '#5D6C7B' } : { fontWeight: 600 }} title={how}>{inr(b.amount)}</span> : null;
  return <InlineAmount label={`Monthly Billing ${c.client} ${longMonth(m)}`} current={c.by_month[m] !== undefined && c.by_month[m] !== null ? String(c.by_month[m]) : ''} display={display}
    placeholder={b && b.src === 'default' ? String(b.amount) : ''} canEdit={canEdit} onError={onError}
    onSave={async v => {
      await cf.saveClient(c.id, { company: c.company, zoho_cname: c.zoho_cname, zoho_bname: c.zoho_bname, monthly_by_month: { [m]: v === '' ? null : v } });
      onSaved(`${c.client}: Monthly Billing for ${monthLabel(m)} ${v === '' ? 'back to the contract amount' : `set to ${amountText(v)}`}.`);
    }} />;
}

/** The client's Monthly Billing / Contract Amount / Budgeted Amount — every month without its own amount follows it */
function ContractCell({ c, canEdit, onSaved, onError }) {
  const v0 = c.manual.monthly_amount;
  const cur = v0 === '' || v0 === null || v0 === undefined ? '' : String(v0);
  const dates = c.manual.agreement_start || c.manual.agreement_end;
  const display = cur !== '' ? <span style={{ fontWeight: 600 }} title={`The amount before the Escalation Date (${SPACE_SHORT} only). Each month without an amount of its own is worked out from it: pro-rata by days inside the agreement period, rising by Escalation % from the Escalation Date and every 12 months after.`}>{inr(Number(cur))}</span> : null;
  return <InlineAmount label={`${BUDGET_LABEL} ${c.client}`} current={cur} display={display} canEdit={canEdit} onError={onError}
    onSave={async v => {
      await cf.saveClient(c.id, { company: c.company, zoho_cname: c.zoho_cname, zoho_bname: c.zoho_bname, monthly_amount: v });
      onSaved(`${c.client}: Monthly Billing / Contract Amount ${v === '' ? 'cleared' : `set to ${amountText(v)} — months without an amount of their own follow it${dates ? ' inside the agreement period' : ''}`}.`);
    }} />;
}
const W_BRANCH = 170, W_CLIENT = 230, W_SUB = 98;
const H1 = 30;   // first heading row height (the month row) — the second heading row sticks below it

const fixedVal = (v, kind) => (v === '' || v === null || v === undefined ? '' : kind === 'amount' ? inr(v) : kind === 'date' ? dmy(v) : `${v}%`);

export default function ReceivablesTab({ view, meta, rights, filters, onChanged, onTab }) {
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState('');
  const [open, setOpen] = useState(null);     // client key
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [drill, setDrill] = useState(null);
  const [err, setErr] = useState('');
  const M = view.months;
  const allClients = useMemo(() => view.groups.flatMap(g => g.clients), [view]);
  const branches = useMemo(() => [...new Set(allClients.map(c => c.branch).filter(Boolean))].sort(), [allClients]);
  const filtering = !!(q.trim() || branch);
  const match = c => (!branch || c.branch === branch) && (!q.trim() || `${c.client} ${c.zoho_cname} ${c.branch}`.toLowerCase().includes(q.trim().toLowerCase()));
  const openClient = allClients.find(c => c.key === open) || null;
  const company = filters.company === 'all' ? null : filters.company;
  const [downloading, setDownloading] = useState(false);
  async function downloadList() {
    setErr(''); setDownloading(true);
    try {
      const { blob, name } = await cf.clientList(company || (meta.companies && meta.companies[0] && meta.companies[0].id));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setErr(errMsg(e)); } finally { setDownloading(false); }
  }

  return (
    <div>
      <div style={{ ...S.card, padding: '0.55rem 0.9rem', display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label><span style={S.label}>Client</span>
          <span style={{ position: 'relative', display: 'inline-block' }}>
            <Search size={12} style={{ position: 'absolute', left: 7, top: 9, color: '#9BA8B0' }} />
            <input style={{ ...S.input, paddingLeft: 24, width: 200 }} value={q} placeholder="Name contains…" onChange={e => setQ(e.target.value)} />
          </span></label>
        <label><span style={S.label}>Branch</span>
          <select style={S.select} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All branches</option>{branches.map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        <span style={{ ...S.small, flex: 1, minWidth: 220 }}>Receivables {asOfText(view)}. The Monthly Billing / Contract Amount and the agreement columns are kept here by hand{rights.plan ? ' (click an amount to type it, or download the client list, fill it in and import it)' : ''}; each month's Monthly Billing is worked out from them (pro-rata by days inside the agreement, rising by Escalation % from the Escalation Date and every 12 months after) unless a month has its own amount, and sits next to the Basic Amount of {SPACE_SHORT} invoices. The other monthly columns come from Zoho invoices, customer payments and credit notes. Click a client to edit it, a month figure to see its invoices.</span>
        <button type="button" style={S.btn} disabled={downloading} onClick={downloadList} title="Every client as an Excel sheet with the hand-kept columns — fill it in and import it back"><Download size={12} /> {downloading ? 'Preparing…' : 'Download client list'}</button>
        {rights.plan && <button type="button" style={S.btn} onClick={() => setImporting(true)}><Upload size={12} /> Import from Excel</button>}
        {rights.plan && <button type="button" style={S.primary} onClick={() => setAdding(true)}><Plus size={13} /> Add New Client</button>}
      </div>

      {err && <div style={S.error}>{err} <button type="button" style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }} onClick={() => setErr('')}>✕</button></div>}
      {view.groups.map(g => {
        const rows = g.clients.filter(match);
        return <Section key={g.key} g={g} rows={rows} filtering={filtering} months={M} view={view} canEdit={rights.plan}
          onOpen={c => setOpen(c.key)} onDrill={setDrill} onSaved={msg => { setErr(''); onChanged(msg); }} onError={setErr} />;
      })}

      {openClient && <ClientDrawer key={openClient.key} client={openClient} view={view} meta={meta} rights={rights} onClose={() => setOpen(null)} onChanged={onChanged} onDrill={setDrill} />}
      {adding && <AddClientModal meta={meta} company={company} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged('Client added.'); }} />}
      {importing && <ImportDialog meta={meta} company={company} onClose={() => setImporting(false)} onDone={msg => { setImporting(false); onChanged(msg); }} />}
      <InflowDrill drill={drill} view={view} onClose={() => setDrill(null)} onTab={onTab} />
    </div>
  );
}

const NUM = ['space', 'basic', 'inv', 'tds', 'rec', 'received', 'out'];
/** Totals of some clients for a month: Monthly Billing and the Zoho columns, and the invoices behind them */
function sumRows(list, m) {
  const t = { budget: 0, space: 0, basic: 0, inv: 0, tds: 0, rec: 0, received: 0, out: 0, n: 0, space_n: 0, invoices: [], space_invoices: [] };
  for (const c of list) {
    const x = c.cells[m];
    if (x) { for (const k of NUM) t[k] += x[k] || 0; t.n += x.n; t.space_n += x.space_n || 0; t.invoices.push(...x.invoices); t.space_invoices.push(...(x.space_invoices || [])); }
    if (c.budget[m]) t.budget += c.budget[m].amount;
  }
  return t;
}
const NO_BRANCH = '(no branch)';

function Section({ g, rows, filtering, months, view, canEdit, onOpen, onDrill, onSaved, onError }) {
  const [collapsed, setCollapsed] = useState(false);
  // branches: a header row each, carrying the branch's own totals; clients show under an opened branch
  const branches = useMemo(() => {
    const map = new Map();
    for (const c of rows) { const b = c.branch || NO_BRANCH; if (!map.has(b)) map.set(b, []); map.get(b).push(c); }
    return [...map];
  }, [rows]);
  const [openB, setOpenB] = useState(() => new Set());
  const branchKey = branches.map(([b]) => b).join('\u0001');
  // a search opens the branches it finds (keyed on the names, so it runs once per change, not on every render)
  useEffect(() => { if (filtering) setOpenB(new Set(branchKey ? branchKey.split('\u0001') : [])); }, [filtering, branchKey]);
  const toggle = b => setOpenB(s => { const n = new Set(s); if (n.has(b)) n.delete(b); else n.add(b); return n; });
  // the all-branches total: the group's own totals (= the summary row) unless a filter is on
  const tot = m => (filtering ? sumRows(rows, m) : g.totals[m]);
  // totals of the hand-kept amount columns (contract amount, security deposit)
  const sumOf = (list, k) => list.reduce((s, c) => s + (Number(c.manual[k]) || 0), 0);
  const th = { ...S.th, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const multi = view.statuses && Object.keys(view.statuses).length > 1;
  const allOpen = branches.length > 0 && branches.every(([b]) => openB.has(b));
  const BR = { background: '#F3F7F5' };
  return (
    <div style={S.card}>
      <div style={{ ...S.cardHead, padding: '0.6rem 1rem' }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 700, fontSize: '0.9rem', color: '#18191B' }} onClick={() => setCollapsed(x => !x)}>{collapsed ? '▸' : '▾'} {g.label}</button>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={S.small}>{branches.length} branch{branches.length === 1 ? '' : 'es'} · {rows.length} client{rows.length === 1 ? '' : 's'}{filtering ? ` shown of ${g.clients.length}` : ''}</span>
          {!collapsed && branches.length > 0 && <button type="button" style={{ ...S.ghost, padding: '0.2rem 0.55rem', fontSize: '0.72rem' }} onClick={() => setOpenB(allOpen ? new Set() : new Set(branches.map(([b]) => b)))}>{allOpen ? 'Collapse all branches' : 'Expand all branches'}</button>}
        </span>
      </div>
      {!collapsed && (
        <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr style={{ height: H1 }}>
                <th rowSpan={2} style={{ ...th, ...stickHead(0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>Branch Name</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>Client Name</th>
                {FIXED.map(([k, l, w, kind]) => <th key={k} rowSpan={2} style={{ ...th, minWidth: w, maxWidth: w, ...(kind === 'amount' ? C.num : {}), whiteSpace: 'normal', ...(k === 'monthly_amount' ? { background: '#F3F7F5', fontSize: '0.62rem' } : {}) }}>{l}</th>)}
                {months.map(m => <th key={m} colSpan={SUB.length} style={{ ...th, textAlign: 'left', paddingLeft: 12, borderLeft: '2px solid #DFE7E3', background: '#EEF5F1', color: '#1C4942', fontSize: '0.74rem' }}>{monthLabel(m)}</th>)}
              </tr>
              <tr>
                {months.flatMap(m => SUB.map(([k, l], i) => (
                  <th key={`${m}-${k}`} style={{ ...th, top: H1, minWidth: k === 'budget' || k === 'space' ? W_BUDGET : W_SUB, maxWidth: (k === 'budget' || k === 'space' ? W_BUDGET : W_SUB) + 10, ...(k !== 'dates' ? C.num : {}), whiteSpace: 'normal', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3', background: '#F3F7F5' } : i === 1 ? { background: '#F3F7F5' } : {}), fontSize: '0.62rem' }}>{l}</th>
                )))}
              </tr>
            </thead>
            <tbody>
              {!rows.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }} colSpan={2}>No clients{filtering ? ' match the filter' : ' in this group yet'}.</td><td style={S.td} colSpan={FIXED.length + months.length * SUB.length} /></tr>}
              {branches.map(([b, list]) => {
                const isOpen = openB.has(b);
                return (
                  <React.Fragment key={b}>
                    <tr data-branch-row={b} style={BR}>
                      <td style={{ ...S.td, ...stick(0, BR), minWidth: W_BRANCH, maxWidth: W_BRANCH, fontWeight: 700 }}>
                        <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${b}`} style={{ ...C.link, textDecoration: 'none', fontWeight: 700, color: '#18191B', textAlign: 'left' }} onClick={() => toggle(b)}>{isOpen ? '▾' : '▸'} {b}</button>
                      </td>
                      <td style={{ ...S.td, ...stick(W_BRANCH, { ...BR, borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT, fontWeight: 600, color: '#1C4942' }}>
                        Branch total <span style={{ ...S.small, fontWeight: 400 }}>· {list.length} client{list.length === 1 ? '' : 's'}</span>
                      </td>
                      {FIXED.map(([k, , , kind]) => { const s = kind === 'amount' ? sumOf(list, k) : 0; return <td key={k} style={{ ...S.td, ...C.num, fontWeight: 600 }}>{s ? inr(s) : ''}</td>; })}
                      {months.flatMap(m => {
                        const t = sumRows(list, m);
                        return SUB.map(([k], i) => {
                          const st = { ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 600, ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) };
                          if (k === 'dates') return <td key={`${m}-${k}`} style={st} />;
                          const v = t[k];
                          if (k === 'budget') return <td key={`${m}-${k}`} style={st}>{v ? inr(v) : ''}</td>;
                          const sp = k === 'space';
                          if (sp ? !t.space_n : !t.n) return <td key={`${m}-${k}`} style={st} />;
                          return <td key={`${m}-${k}`} style={{ ...st, ...(v < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} title={`${sp ? t.space_n : t.n} invoice(s) of ${b}${sp ? ` (${SPACE_SHORT})` : ''} — show them`}
                            onClick={() => onDrill({ kind: 'list', month: m, title: `${b} — ${g.label}${sp ? ` — ${SPACE_SHORT}` : ''}`, keys: sp ? t.space_invoices : t.invoices })}>{inr(v)}</button></td>;
                        });
                      })}
                    </tr>
                    {isOpen && list.map(c => (
                <tr key={c.key}>
                  <td style={{ ...S.td, ...stick(0), minWidth: W_BRANCH, maxWidth: W_BRANCH, paddingLeft: '1.4rem', color: '#9BA8B0', fontSize: '0.72rem' }}>{c.branch || '—'}{multi ? <div style={S.small}>{c.company_name}</div> : null}</td>
                  <td style={{ ...S.td, ...stick(W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>
                    <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600, textAlign: 'left' }} onClick={() => onOpen(c)} title="Open the client's details">{c.client}</button>
                    <div>
                      {!c.links.length && <Tag tone="amber" title="Not linked to a Zoho customer: no invoices can come in until it is linked">not linked to Zoho</Tag>}
                      {c.name_corrected && <Tag tone="grey" title={`Zoho: ${c.zoho_cname || '—'}${c.zoho_bname ? ` @ ${c.zoho_bname}` : ''}`}>name corrected</Tag>}
                      {c.group_set_by === 'auto' && c.group === 'intercompany' && <Tag tone="blue" title="Put in Inter Company because the name matches a group company — change it in the client's details">auto</Tag>}
                      {c.links.length > 1 && <Tag tone="violet">{c.links.length} Zoho links</Tag>}
                    </div>
                  </td>
                  {FIXED.map(([k, , w, kind]) => (k === 'monthly_amount'
                    ? <td key={k} style={{ ...S.td, ...C.num, minWidth: w, background: '#FBFDFC' }}><ContractCell c={c} canEdit={canEdit} onSaved={onSaved} onError={onError} /></td>
                    : <td key={k} style={{ ...S.td, minWidth: w, ...(kind === 'amount' || kind === 'pct' ? C.num : {}) }}>{fixedVal(c.manual[k], kind)}</td>))}
                  {months.flatMap(m => {
                    const x = c.cells[m];
                    return SUB.map(([k], i) => {
                      const st = { ...S.td, minWidth: W_SUB, ...(k !== 'dates' ? C.num : {}), ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), ...(k === 'out' ? { fontWeight: 600 } : {}) };
                      if (k === 'budget') return <td key={`${m}-${k}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC' }}><BudgetCell c={c} m={m} canEdit={canEdit} onSaved={onSaved} onError={onError} /></td>;
                      if (k === 'space') {
                        const sst = { ...st, minWidth: W_BUDGET, background: '#FBFDFC' };
                        if (!x || !x.space_n) return <td key={`${m}-${k}`} style={sst} />;
                        const bud = c.budget[m];
                        const diff = bud ? x.space - bud.amount : 0;
                        return <td key={`${m}-${k}`} style={sst}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit' }} title={`${x.space_n} invoice(s) of ${SPACE_SHORT} — show them`}
                          onClick={() => onDrill({ kind: 'list', month: m, title: `${c.client} — ${SPACE_SHORT}`, keys: x.space_invoices })}>{inr(x.space)}</button>
                          {bud && Math.abs(diff) >= 1 ? <div style={{ ...S.small, color: diff < 0 ? '#B45309' : '#5D6C7B' }} title="Basic Amount of these categories minus Monthly Billing">{diff < 0 ? '−' : '+'}{inr(Math.abs(diff))} vs billing</div> : null}</td>;
                      }
                      if (!x) return <td key={`${m}-${k}`} style={st} />;
                      const open = () => onDrill({ kind: 'client', client: c, month: m });
                      if (k === 'dates') return <td key={`${m}-${k}`} style={st} title={x.dates.map(dmy).join(', ')}>{x.dates.length ? <button type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={open}>{dmy(x.dates[0])}{x.dates.length > 1 ? <span style={S.small}> +{x.dates.length - 1}</span> : null}</button> : ''}</td>;
                      const v = x[k];
                      return <td key={`${m}-${k}`} style={{ ...st, ...(v < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={open} title={`${x.n} invoice(s) — show them`}>{inr(v)}</button>{k === 'out' && x.credits > 0.5 ? <div style={S.small}>after CN {inr(x.credits)}</div> : null}</td>;
                    });
                  })}
                </tr>
                    ))}
                  </React.Fragment>
                );
              })}
              <tr data-total-row="1" style={C.groupRow}>
                <td style={{ ...S.td, ...stick(0, { background: '#E6F0EB' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }} colSpan={1}>{filtering ? 'Filtered total' : 'Total — all branches'}</td>
                <td style={{ ...S.td, ...stick(W_BRANCH, { background: '#E6F0EB', borderRight: '2px solid #DFE7E3' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{g.label}</td>
                {FIXED.map(([k, , , kind]) => <td key={k} style={{ ...S.td, ...C.num, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}>{kind === 'amount' ? inr(sumOf(rows, k)) : ''}</td>)}
                {months.flatMap(m => { const t = tot(m) || {}; return SUB.map(([k], i) => <td key={`${m}-${k}`} style={{ ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 700, borderTop: '2px solid #A7C4BC', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) }}>{k === 'dates' ? '' : (k === 'out' && !filtering ? <button type="button" style={{ ...C.link, fontWeight: 700 }} onClick={() => onDrill({ kind: 'group', group: g.key, month: m })} title="The figure in the Cashflow Summary">{inr(t[k] || 0)}</button> : inr(t[k] || 0))}</td>); })}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
