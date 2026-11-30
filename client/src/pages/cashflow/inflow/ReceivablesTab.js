import React, { useMemo, useState } from 'react';
import { Plus, Upload, Search } from 'lucide-react';
import { S, Tag } from '../../billbooking/ui';
import { inr, dmy, monthLabel } from '../cfApi';
import { C } from '../cfUi';
import { InflowDrill, asOfText, stick, stickHead } from './inflowUi';
import { ClientDrawer, AddClientModal, ImportDialog } from './ClientForms';

// ─── Client Receivables: the workbook's sheet — three sections, client details (D–J kept by hand), then seven columns per month ───

const SUB = [
  ['basic', 'Basic Amount'], ['inv', 'Invoice Amt.'], ['tds', 'TDS'], ['rec', 'Receivable Amount'],
  ['dates', 'Payment Received Date'], ['received', 'Payment Received Amount'], ['out', 'Outstanding Amount'],
];
const FIXED = [
  ['monthly_amount', 'Monthly Billing/ Contract Amount/ Budgeted Amount', 118, 'amount'], ['agreement_start', 'Agreement Start Date', 92, 'date'],
  ['agreement_end', 'Agreement End Date', 92, 'date'], ['lockin_end', 'Lock-in End Date', 92, 'date'], ['escalation_date', 'Escalation Date', 92, 'date'],
  ['escalation_pct', 'Escalation %', 74, 'pct'], ['security_deposit', 'Client Sec. Deposit', 104, 'amount'],
];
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
  const M = view.months;
  const allClients = useMemo(() => view.groups.flatMap(g => g.clients), [view]);
  const branches = useMemo(() => [...new Set(allClients.map(c => c.branch).filter(Boolean))].sort(), [allClients]);
  const filtering = !!(q.trim() || branch);
  const match = c => (!branch || c.branch === branch) && (!q.trim() || `${c.client} ${c.zoho_cname} ${c.branch}`.toLowerCase().includes(q.trim().toLowerCase()));
  const openClient = allClients.find(c => c.key === open) || null;
  const company = filters.company === 'all' ? null : filters.company;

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
        <span style={{ ...S.small, flex: 1, minWidth: 220 }}>Receivables {asOfText(view)}. Columns D–J are kept here by hand; the monthly columns come from Zoho invoices, customer payments and credit notes. Click a client to edit it, a month figure to see its invoices.</span>
        {rights.plan && <button type="button" style={S.btn} onClick={() => setImporting(true)}><Upload size={12} /> Import from Excel</button>}
        {rights.plan && <button type="button" style={S.primary} onClick={() => setAdding(true)}><Plus size={13} /> Add New Client</button>}
      </div>

      {view.groups.map(g => {
        const rows = g.clients.filter(match);
        return <Section key={g.key} g={g} rows={rows} filtering={filtering} months={M} view={view} onOpen={c => setOpen(c.key)} onDrill={setDrill} />;
      })}

      {openClient && <ClientDrawer key={openClient.key} client={openClient} view={view} meta={meta} rights={rights} onClose={() => setOpen(null)} onChanged={onChanged} onDrill={setDrill} />}
      {adding && <AddClientModal meta={meta} company={company} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged('Client added.'); }} />}
      {importing && <ImportDialog meta={meta} company={company} onClose={() => setImporting(false)} onDone={msg => { setImporting(false); onChanged(msg); }} />}
      <InflowDrill drill={drill} view={view} onClose={() => setDrill(null)} onTab={onTab} />
    </div>
  );
}

function Section({ g, rows, filtering, months, view, onOpen, onDrill }) {
  const [collapsed, setCollapsed] = useState(false);
  // totals: the group's own totals (= the summary row) unless a filter is on
  const tot = m => (filtering ? rows.reduce((t, c) => { const x = c.cells[m]; if (x) for (const [k] of SUB) if (k !== 'dates') t[k] = (t[k] || 0) + x[k]; return t; }, {}) : g.totals[m]);
  const fixedTot = k => rows.reduce((s, c) => s + (Number(c.manual[k]) || 0), 0);
  const th = { ...S.th, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const multi = view.statuses && Object.keys(view.statuses).length > 1;
  return (
    <div style={S.card}>
      <div style={{ ...S.cardHead, padding: '0.6rem 1rem' }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 700, fontSize: '0.9rem', color: '#18191B' }} onClick={() => setCollapsed(x => !x)}>{collapsed ? '▸' : '▾'} {g.label}</button>
        <span style={S.small}>{rows.length} client{rows.length === 1 ? '' : 's'}{filtering ? ` shown of ${g.clients.length}` : ''}</span>
      </div>
      {!collapsed && (
        <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr style={{ height: H1 }}>
                <th rowSpan={2} style={{ ...th, ...stickHead(0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>Branch Name</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>Client Name</th>
                {FIXED.map(([k, l, w]) => <th key={k} rowSpan={2} style={{ ...th, minWidth: w, maxWidth: w, ...(k === 'monthly_amount' || k === 'security_deposit' ? C.num : {}), whiteSpace: 'normal' }}>{l}</th>)}
                {months.map(m => <th key={m} colSpan={SUB.length} style={{ ...th, textAlign: 'left', paddingLeft: 12, borderLeft: '2px solid #DFE7E3', background: '#EEF5F1', color: '#1C4942', fontSize: '0.74rem' }}>{monthLabel(m)}</th>)}
              </tr>
              <tr>
                {months.flatMap(m => SUB.map(([k, l], i) => (
                  <th key={`${m}-${k}`} style={{ ...th, top: H1, minWidth: W_SUB, maxWidth: W_SUB + 10, ...(k !== 'dates' ? C.num : {}), whiteSpace: 'normal', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), fontSize: '0.62rem' }}>{l}</th>
                )))}
              </tr>
            </thead>
            <tbody>
              {!rows.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }} colSpan={2}>No clients{filtering ? ' match the filter' : ' in this group yet'}.</td><td style={S.td} colSpan={FIXED.length + months.length * SUB.length} /></tr>}
              {rows.map(c => (
                <tr key={c.key}>
                  <td style={{ ...S.td, ...stick(0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>{c.branch || <span style={S.small}>—</span>}{multi ? <div style={S.small}>{c.company_name}</div> : null}</td>
                  <td style={{ ...S.td, ...stick(W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>
                    <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600, textAlign: 'left' }} onClick={() => onOpen(c)} title="Open the client's details">{c.client}</button>
                    <div>
                      {!c.links.length && <Tag tone="amber" title="Not linked to a Zoho customer: no invoices can come in until it is linked">not linked to Zoho</Tag>}
                      {c.name_corrected && <Tag tone="grey" title={`Zoho: ${c.zoho_cname || '—'}${c.zoho_bname ? ` @ ${c.zoho_bname}` : ''}`}>name corrected</Tag>}
                      {c.group_set_by === 'auto' && c.group === 'intercompany' && <Tag tone="blue" title="Put in Inter Company because the name matches a group company — change it in the client's details">auto</Tag>}
                      {c.links.length > 1 && <Tag tone="violet">{c.links.length} Zoho links</Tag>}
                    </div>
                  </td>
                  {FIXED.map(([k, , w, kind]) => <td key={k} style={{ ...S.td, minWidth: w, ...(kind === 'amount' || kind === 'pct' ? C.num : {}) }}>{fixedVal(c.manual[k], kind)}</td>)}
                  {months.flatMap(m => {
                    const x = c.cells[m];
                    return SUB.map(([k], i) => {
                      const st = { ...S.td, minWidth: W_SUB, ...(k !== 'dates' ? C.num : {}), ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), ...(k === 'out' ? { fontWeight: 600 } : {}) };
                      if (!x) return <td key={`${m}-${k}`} style={st} />;
                      const open = () => onDrill({ kind: 'client', client: c, month: m });
                      if (k === 'dates') return <td key={`${m}-${k}`} style={st} title={x.dates.map(dmy).join(', ')}>{x.dates.length ? <button type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={open}>{dmy(x.dates[0])}{x.dates.length > 1 ? <span style={S.small}> +{x.dates.length - 1}</span> : null}</button> : ''}</td>;
                      const v = x[k];
                      return <td key={`${m}-${k}`} style={{ ...st, ...(v < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={open} title={`${x.n} invoice(s) — show them`}>{inr(v)}</button>{k === 'out' && x.credits > 0.5 ? <div style={S.small}>after CN {inr(x.credits)}</div> : null}</td>;
                    });
                  })}
                </tr>
              ))}
              <tr style={C.groupRow}>
                <td style={{ ...S.td, ...stick(0, { background: '#F6FAF8' }), fontWeight: 700 }} colSpan={1}>{filtering ? 'Filtered total' : 'Total'}</td>
                <td style={{ ...S.td, ...stick(W_BRANCH, { background: '#F6FAF8', borderRight: '2px solid #DFE7E3' }), fontWeight: 700 }}>{g.label}</td>
                {FIXED.map(([k, , , kind]) => <td key={k} style={{ ...S.td, ...C.num, fontWeight: 700 }}>{kind === 'amount' ? inr(fixedTot(k)) : ''}</td>)}
                {months.flatMap(m => { const t = tot(m) || {}; return SUB.map(([k], i) => <td key={`${m}-${k}`} style={{ ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 700, ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) }}>{k === 'dates' ? '' : (k === 'out' && !filtering ? <button type="button" style={{ ...C.link, fontWeight: 700 }} onClick={() => onDrill({ kind: 'group', group: g.key, month: m })} title="The figure in the Cashflow Summary">{inr(t[k] || 0)}</button> : inr(t[k] || 0))}</td>); })}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
