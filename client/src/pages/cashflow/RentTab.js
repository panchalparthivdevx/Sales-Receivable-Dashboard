import React, { useEffect, useMemo, useState } from 'react';
import { Upload, Download, Search, Undo2 } from 'lucide-react';
import { S, Field, Tag, dtm } from '../billbooking/ui';
import { cf, errMsg, inr, inr2, dmy, monthLabel, longMonth, columnsOf, columnLabel, isPeriod } from './cfApi';
import { C, Modal, Drawer } from './cfUi';
import { stick, stickHead, budgetHow, diffOf } from './inflow/inflowUi';
import { InlineAmount } from './inflow/ReceivablesTab';
import { TermEditor, TERM_FIELDS, fmtTerm, timelineText } from './inflow/ContractEdit';

// ─── Rent Expense in the Client Receivables layout (14 Dec 2026; server/cashflow/lib/rent.js) ───
// Two tables — Rent, then Maintenance (CAM) — each Branch → Office No. → Owner. An office with several owners gets an office total;
// every branch a total. An owner leasing several offices appears under each (never combined); clicking the owner lists them all.
// 22 Dec 2026: the months of the year before the opening month come first as one block, "Apr-26 to Oct-26 (Combined Months)", with
// the same columns (each the months added up; its monthly amount is not typed there).

const AMOUNT_LABEL = { rent: 'Monthly Rent/ Contract Amount/ Budgeted Amount', cam: 'Monthly CAM/ Contract Amount/ Budgeted Amount' };
const MONTHLY = kind => AMOUNT_LABEL[kind].split('/')[0];
const W = { monthly_amount: 118, agreement_start: 92, agreement_end: 92, lockin_end: 92, escalation_date: 92, escalation_pct: 74, security_deposit: 104 };
const FIXED = TERM_FIELDS.filter(([k]) => k !== 'item').map(([k, l, kind]) => [k, k === 'security_deposit' ? 'Security Deposit' : l, W[k], kind]);
// 22 Dec 2026: each month's second column is the Difference — the month's amount less the bills' Basic Amount (as Client Receivables)
const SUB = kind => [['budget', MONTHLY(kind)], ['diff', `Difference — ${MONTHLY(kind)} less Basic Amount`], ['basic', 'Basic Amount'], ['inv', 'Bill Amt.'], ['tds', 'TDS'], ['rec', 'Payable Amount'],
  ['dates', 'Payment Date'], ['received', 'Payment Amount'], ['out', 'Outstanding Amount']];
const WIDE = k => k === 'budget' || k === 'diff';
const diffTitle = (kind, budget, basic) => `${MONTHLY(kind)} ${inr2(budget || 0)} less Basic Amount ${inr2(basic || 0)} = ${inr2(diffOf(budget, basic) || 0)}`;
const NUM = ['basic', 'inv', 'tds', 'rec', 'received', 'out'];
const W_BRANCH = 150, W_OFFICE = 104, W_OWNER = 220, W_SUB = 98, W_BUDGET = 112, H1 = 30;
const NOT_STATED = 'Office not stated';
const lineOf = v => ({ kind: v.kind, vid: v.vid, owner: v.owner, branch: v.branch, office_auto: v.office_auto });
const labelsOf = kind => ({ monthly_amount: AMOUNT_LABEL[kind], security_deposit: 'Security Deposit' });
const asOfText = v => (v.as_of ? `as of ${dmy(v.as_of)}` : `as of today (${dmy(v.today)}), everything recorded in Zoho`);

function sumRows(list, m) {
  const t = { budget: 0, basic: 0, inv: 0, tds: 0, rec: 0, received: 0, out: 0, n: 0, bills: [] };
  for (const v of list) {
    const x = v.cells[m];
    if (x) { for (const k of NUM) t[k] += x[k]; t.n += x.n; t.bills.push(...x.bills); }
    if (v.budget[m]) t.budget += v.budget[m].amount;
  }
  return t;
}
const sumOf = (list, k) => list.reduce((s, v) => s + (Number(v.contract.now[k]) || 0), 0);
const naturalOffice = (a, b) => (a === '') - (b === '') || String(a).localeCompare(String(b), undefined, { numeric: true });

export default function RentTab({ view, meta, rights, filters, onChanged }) {
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState('');
  const [owner, setOwner] = useState(null);          // vid
  const [office, setOffice] = useState(null);        // line whose office number is edited
  const [moving, setMoving] = useState(null);        // line moved to another branch (Zoho's branch wrong)
  const [editing, setEditing] = useState(null);
  const [drill, setDrill] = useState(null);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [err, setErr] = useState('');
  const company = filters.company === 'all' || !filters.company ? meta.companies[0].id : filters.company;
  const all = useMemo(() => view.tables.flatMap(t => t.rows), [view]);
  const branches = useMemo(() => [...new Set(all.map(v => v.branch).filter(Boolean))].sort(), [all]);
  const filtering = !!(q.trim() || branch);
  const match = v => (!branch || v.branch === branch) && (!q.trim() || `${v.owner} ${v.office} ${v.branch}`.toLowerCase().includes(q.trim().toLowerCase()));
  const saved = msg => { setErr(''); onChanged(msg); };
  const edit = (v, field) => setEditing({
    client: { client: v.owner, branch: v.branch, company }, contract: v.contract, field, labels: labelsOf(v.kind),
    sub: `${v.owner} — ${v.branch} · ${v.office ? `Office ${v.office}` : NOT_STATED} · ${v.kind === 'rent' ? 'Rent' : 'Maintenance (CAM)'}`, name: `${v.owner} · ${v.office || NOT_STATED}`,
    save: body => cf.rentSave(v.id, { company, line: lineOf(v), fields: body.fields, from: body.from, correction: body.correction }),
  });
  async function downloadList() {
    setErr(''); setDownloading(true);
    try {
      const { blob, name } = await cf.rentList(company);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setErr(errMsg(e)); } finally { setDownloading(false); }
  }
  const n = view.notices || {};
  const ownerLines = owner ? (view.owners[owner] || []) : [];

  return (
    <div>
      <div style={{ ...S.card, padding: '0.55rem 0.9rem', display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label><span style={S.label}>Owner / office</span>
          <span style={{ position: 'relative', display: 'inline-block' }}>
            <Search size={12} style={{ position: 'absolute', left: 7, top: 9, color: '#9BA8B0' }} />
            <input style={{ ...S.input, paddingLeft: 24, width: 200 }} value={q} placeholder="Owner or office contains…" onChange={e => setQ(e.target.value)} />
          </span></label>
        <label><span style={S.label}>Branch</span>
          <select style={S.select} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All branches</option>{branches.map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        <span style={{ ...S.small, flex: 1, minWidth: 220 }}>Payables {asOfText(view)}. Rent bills (the "{(view.roots?.rent || []).join(', ')}" accounts) and Maintenance (CAM) bills (the "{(view.roots?.cam || []).join(', ')}" accounts) in two tables, never mixed: Branch → Office No. → Owner. The office number is read from the bill ("Office No. 1001") or the owner's name ("(1001)"){rights.plan ? ' — click it to set or correct it' : ''}. Each line's terms are kept here by hand{rights.plan ? ' (click a value to change it, from a date you choose or as a correction, or download the owner list, fill it in and import it)' : ''}; each month's amount is worked out from them like Client Receivables, and its Difference is that amount less the month's Basic Amount (red when the bills are more). The other monthly columns come from the Zoho bills, payments and vendor credits. Click an owner to see all their offices.</span>
        <button type="button" style={S.btn} disabled={downloading} onClick={downloadList} title="Every owner × office line as an Excel sheet with the hand-kept columns — fill it in and import it back"><Download size={12} /> {downloading ? 'Preparing…' : 'Download owner list'}</button>
        {rights.plan && <button type="button" style={S.btn} onClick={() => setImporting(true)}><Upload size={12} /> Import from Excel</button>}
      </div>
      {!view.coa_ready && <div style={S.notice}>Zoho has not been read yet for these bills (the chart of accounts is missing) — they fill in once the reading runs.</div>}
      {(n.earlier?.rent?.count > 0 || n.earlier?.cam?.count > 0) && <div style={S.notice}>Bills dated before {monthLabel(view.first_month || view.from)} still unpaid: Rent {n.earlier.rent.count} bill(s) {inr(n.earlier.rent.out)} · Maintenance (CAM) {n.earlier.cam.count} bill(s) {inr(n.earlier.cam.out)} — not in the months shown <button type="button" style={C.link} onClick={() => setDrill({ title: `Bills before ${monthLabel(view.first_month || view.from)} still unpaid`, keys: n.earlier.rows.map(r => r.key) })}>show them</button></div>}
      {n.not_stated > 0 && <div style={S.notice}>{n.not_stated} line(s) have no office number in Zoho ("{NOT_STATED}"){rights.plan ? ' — click the office cell to set it, or fill "Office No." in the owner list' : ''}.</div>}
      {n.mismatches?.length > 0 && <div style={S.notice}>{n.mismatches.length} bill(s) differ from Zoho's balance: {n.mismatches.slice(0, 4).map(x => `${x.no} (${x.owner}: ours ${inr2(x.ours)}, Zoho ${inr2(x.zoho)})`).join('; ')}{n.mismatches.length > 4 ? ' …' : ''}</div>}
      {err && <div style={S.error}>{err} <button type="button" style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }} onClick={() => setErr('')}>✕</button></div>}

      {view.tables.map(t => <Section key={t.kind} t={t} rows={t.rows.filter(match)} filtering={filtering} months={columnsOf(view)} view={view} canEdit={rights.plan} company={company}
        onOwner={setOwner} onOffice={setOffice} onBranch={setMoving} onDrill={setDrill} onEdit={edit} onSaved={saved} onError={setErr} />)}

      {owner && <OwnerDrawer vid={owner} lines={ownerLines} view={view} canEdit={rights.plan} company={company} onClose={() => setOwner(null)} onEdit={edit} onBranch={setMoving} onChanged={saved} onDrill={setDrill} onError={setErr} />}
      {office && <OfficeEditor line={office} company={company} onClose={() => setOffice(null)} onSaved={msg => { setOffice(null); saved(msg); }} />}
      {moving && <BranchEditor line={moving} branches={view.branches || []} company={company} onClose={() => setMoving(null)} onSaved={msg => { setMoving(null); saved(msg); }} />}
      {editing && <TermEditor edit={editing} onClose={() => setEditing(null)} onSaved={msg => { setEditing(null); saved(msg); }} />}
      {importing && <RentImportDialog company={company} onClose={() => setImporting(false)} onDone={msg => { setImporting(false); saved(msg); }} />}
      {drill && <BillsModal drill={drill} view={view} onClose={() => setDrill(null)} />}
    </div>
  );
}

/** One field of a line: the value in force today and a coming change; click → change it (from a date, or a correction) */
function TermCell({ v, field, label, kind, canEdit, onEdit }) {
  const val = v.contract.now[field];
  const up = v.contract.upcoming && Object.prototype.hasOwnProperty.call(v.contract.upcoming.fields, field) ? v.contract.upcoming : null;
  const text = fmtTerm(val, kind);
  const body = <>{text ? <span style={field === 'monthly_amount' ? { fontWeight: 600 } : {}}>{text}</span> : (canEdit ? <span style={{ color: '#C9D3CE' }}>+ add</span> : '')}
    {up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields[field], kind) || '(cleared)'}</div> : null}</>;
  const title = timelineText(v.contract, field);
  if (!canEdit) return <span title={title}>{body}</span>;
  return <button type="button" aria-label={`${label} ${v.owner} ${v.office || NOT_STATED} ${v.kind}`} title={title || undefined}
    style={{ ...C.link, textDecoration: 'none', color: 'inherit', minWidth: 50, minHeight: 18, textAlign: kind === 'amount' || kind === 'pct' ? 'right' : 'left', display: 'block', width: '100%' }}
    onClick={() => onEdit(v, field)}>{body}</button>;
}

/** A month's amount of a line (empty = worked out from its terms); the combined months: their months added up, not typed there */
function BudgetCell({ v, m, canEdit: canEditMonth, company, onSaved, onError }) {
  const canEdit = canEditMonth && !isPeriod(m);
  const b = v.budget[m];
  const how = [...budgetHow(b), ...(b && b.src === 'default' && canEdit ? ['Type to set this month\'s own amount.'] : [])].join('\n');
  const display = b ? <span style={b.src === 'default' ? { color: '#5D6C7B' } : { fontWeight: 600 }} title={how}>{inr(b.amount)}</span> : null;
  const own = v.contract.by_month[m] !== undefined && v.contract.by_month[m] !== null ? String(v.contract.by_month[m]) : '';
  return <InlineAmount label={`Monthly amount ${v.owner} ${v.office || NOT_STATED} ${v.kind} ${longMonth(m)}`} current={own} display={display}
    placeholder={b && b.src === 'default' ? String(b.amount) : ''} canEdit={canEdit} onError={onError}
    onSave={async val => {
      await cf.rentSave(v.id, { company, line: lineOf(v), by_month: { [m]: val === '' ? null : val } });
      onSaved(`${v.owner} · ${v.office || NOT_STATED}: ${monthLabel(m)} ${val === '' ? 'worked out from the terms again' : `set to ${inr(Number(val.replace(/[₹,\s]/g, '')))}`}.`);
    }} />;
}

/** A month's Difference: the monthly amount less the bills' Basic Amount (red when the bills are more); hover shows the working, click the bills */
function DiffTd({ st, kind, budget, basic, onClick }) {
  const d = diffOf(budget, basic);
  const style = { ...st, ...(d !== null && d < -0.5 ? C.neg : {}) };
  if (d === null) return <td style={style} data-diff="" />;
  const title = diffTitle(kind, budget, basic) + (onClick ? '\nClick to see the bills' : '\nNo bill in this month');
  return <td style={style} data-diff={d} title={title}>{onClick
    ? <button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={onClick}>{inr(d)}</button>
    : inr(d)}</td>;
}

function Section({ t, rows, filtering, months, view, canEdit, company, onOwner, onOffice, onBranch, onDrill, onEdit, onSaved, onError }) {
  const [collapsed, setCollapsed] = useState(false);
  const sub = SUB(t.kind);
  const tree = useMemo(() => {
    const map = new Map();
    for (const v of rows) {
      if (!map.has(v.branch)) map.set(v.branch, new Map());
      const offs = map.get(v.branch);
      if (!offs.has(v.office)) offs.set(v.office, []);
      offs.get(v.office).push(v);
    }
    return [...map].map(([b, offs]) => [b, [...offs].sort((x, y) => naturalOffice(x[0], y[0]))]);
  }, [rows]);
  const [openB, setOpenB] = useState(() => new Set());
  const branchKey = tree.map(([b]) => b).join('\u0001');
  useEffect(() => { if (filtering) setOpenB(new Set(branchKey ? branchKey.split('\u0001') : [])); }, [filtering, branchKey]);
  const toggle = b => setOpenB(s => { const nx = new Set(s); if (nx.has(b)) nx.delete(b); else nx.add(b); return nx; });
  const allOpen = tree.length > 0 && tree.every(([b]) => openB.has(b));
  const tot = m => (filtering ? sumRows(rows, m) : t.totals[m]);
  const th = { ...S.th, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const BR = { background: '#F3F7F5' }, OF = { background: '#F8FBF9' };
  const fixedHead = FIXED.map(([k, l, w, kind]) => [k, k === 'monthly_amount' ? AMOUNT_LABEL[t.kind] : l, w, kind]);
  const moreOffices = v => (view.owners[v.vid] || []).length;
  const fixedSums = (list, strong) => FIXED.map(([k, , , kind]) => { const s = kind === 'amount' ? sumOf(list, k) : 0; return <td key={k} style={{ ...S.td, ...C.num, fontWeight: strong ? 600 : 500 }}>{s ? inr(s) : ''}</td>; });
  const monthSums = (list, title, strong) => months.flatMap(m => {
    const x = sumRows(list, m);
    return sub.map(([k], i) => {
      const st = { ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: strong ? 600 : 500, ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) };
      if (k === 'dates') return <td key={`${m}-${k}`} style={st} />;
      if (k === 'budget') return <td key={`${m}-${k}`} style={st}>{x.budget ? inr(x.budget) : ''}</td>;
      if (k === 'diff') return <DiffTd key={`${m}-${k}`} st={st} kind={t.kind} budget={x.budget} basic={x.basic} onClick={x.n ? () => onDrill({ title: `${title} — ${longMonth(m)}`, keys: x.bills }) : null} />;
      if (!x.n) return <td key={`${m}-${k}`} style={st} />;
      return <td key={`${m}-${k}`} style={{ ...st, ...(x[k] < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} title={`${x.n} bill(s) — show them`}
        onClick={() => onDrill({ title: `${title} — ${longMonth(m)}`, keys: x.bills })}>{inr(x[k])}</button></td>;
    });
  });
  const ownerRow = (v, indent) => (
    <tr key={v.id} data-line={`${t.kind}|${v.owner}|${v.office}`}>
      <td style={{ ...S.td, ...stick(0), minWidth: W_BRANCH, maxWidth: W_BRANCH, paddingLeft: '1.2rem', color: '#9BA8B0', fontSize: '0.72rem' }}>{indent ? '' : <BranchText v={v} canEdit={canEdit} onBranch={onBranch} />}</td>
      <td style={{ ...S.td, ...stick(W_BRANCH), minWidth: W_OFFICE, maxWidth: W_OFFICE, fontSize: '0.78rem' }}>
        {indent ? <span style={{ color: '#9BA8B0' }}>↳</span> : <OfficeText v={v} canEdit={canEdit} onOffice={onOffice} />}
      </td>
      <td style={{ ...S.td, ...stick(W_BRANCH + W_OFFICE, { borderRight: '2px solid #DFE7E3' }), minWidth: W_OWNER, maxWidth: W_OWNER, paddingLeft: indent ? '1rem' : undefined }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600, textAlign: 'left' }} onClick={() => onOwner(v.vid)} title="All this owner's offices and their outstanding">{v.owner}</button>
        {moreOffices(v) > 1 && <div><Tag tone="violet" title="This owner has other lines (offices, or Rent and CAM) — click the name">{moreOffices(v)} lines</Tag></div>}
        {indent && canEdit && <div><OfficeText v={v} canEdit={canEdit} onOffice={onOffice} small /> · <BranchText v={v} canEdit={canEdit} onBranch={onBranch} small /></div>}
        {indent && !canEdit && v.branch_label ? <div><Tag tone="amber" title={`Zoho: ${v.branch_auto}`}>moved here</Tag></div> : null}
      </td>
      {FIXED.map(([k, l, w, kind]) => <td key={k} style={{ ...S.td, minWidth: w, ...(kind === 'amount' || kind === 'pct' ? C.num : {}), ...(k === 'monthly_amount' ? { background: '#FBFDFC' } : {}) }}>
        <TermCell v={v} field={k} label={k === 'monthly_amount' ? AMOUNT_LABEL[v.kind] : l} kind={kind} canEdit={canEdit} onEdit={onEdit} /></td>)}
      {months.flatMap(m => {
        const x = v.cells[m];
        return sub.map(([k], i) => {
          const st = { ...S.td, minWidth: W_SUB, ...(k !== 'dates' ? C.num : {}), ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), ...(k === 'out' ? { fontWeight: 600 } : {}) };
          if (k === 'budget') return <td key={`${m}-${k}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC' }}><BudgetCell v={v} m={m} canEdit={canEdit} company={company} onSaved={onSaved} onError={onError} /></td>;
          const openIt = x ? () => onDrill({ title: `${v.owner} — ${v.office || NOT_STATED} — ${longMonth(m)}`, keys: x.bills }) : null;
          if (k === 'diff') return <DiffTd key={`${m}-${k}`} st={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC' }} kind={v.kind} budget={v.budget[m] ? v.budget[m].amount : 0} basic={x ? x.basic : 0} onClick={openIt} />;
          if (!x) return <td key={`${m}-${k}`} style={st} />;
          if (k === 'dates') return <td key={`${m}-${k}`} style={st} title={x.dates.map(dmy).join(', ')}>{x.dates.length ? <button type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={openIt}>{dmy(x.dates[0])}{x.dates.length > 1 ? <span style={S.small}> +{x.dates.length - 1}</span> : null}</button> : ''}</td>;
          return <td key={`${m}-${k}`} style={{ ...st, ...(x[k] < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={openIt} title={`${x.n} bill(s) — show them`}>{inr(x[k])}</button>{k === 'out' && x.credits > 0.5 ? <div style={S.small}>after credits {inr(x.credits)}</div> : null}</td>;
        });
      })}
    </tr>
  );
  return (
    <div style={S.card} data-table={t.kind}>
      <div style={{ ...S.cardHead, padding: '0.6rem 1rem' }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 700, fontSize: '0.9rem', color: '#18191B' }} onClick={() => setCollapsed(x => !x)}>{collapsed ? '▸' : '▾'} {t.label}</button>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={S.small}>{tree.length} branch{tree.length === 1 ? '' : 'es'} · {tree.reduce((s, [, o]) => s + o.length, 0)} offices · {rows.length} owner line{rows.length === 1 ? '' : 's'}{filtering ? ` shown of ${t.rows.length}` : ''}</span>
          {!collapsed && tree.length > 0 && <button type="button" style={{ ...S.ghost, padding: '0.2rem 0.55rem', fontSize: '0.72rem' }} onClick={() => setOpenB(allOpen ? new Set() : new Set(tree.map(([b]) => b)))}>{allOpen ? 'Collapse all branches' : 'Expand all branches'}</button>}
        </span>
      </div>
      {!collapsed && (
        <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr style={{ height: H1 }}>
                <th rowSpan={2} style={{ ...th, ...stickHead(0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>Branch Name</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(W_BRANCH), minWidth: W_OFFICE, maxWidth: W_OFFICE }}>Office No.</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(W_BRANCH + W_OFFICE, { borderRight: '2px solid #DFE7E3' }), minWidth: W_OWNER, maxWidth: W_OWNER }}>Owner</th>
                {fixedHead.map(([k, l, w, kind]) => <th key={k} rowSpan={2} style={{ ...th, minWidth: w, maxWidth: w, ...(kind === 'amount' ? C.num : {}), whiteSpace: 'normal', ...(k === 'monthly_amount' ? { background: '#F3F7F5', fontSize: '0.62rem' } : {}) }}>{l}</th>)}
                {months.map(m => <th key={m} colSpan={sub.length} data-col={m} style={{ ...th, textAlign: 'left', paddingLeft: 12, borderLeft: '2px solid #DFE7E3', background: '#EEF5F1', color: '#1C4942', fontSize: '0.74rem' }}>{columnLabel(m)}</th>)}
              </tr>
              <tr>
                {months.flatMap(m => sub.map(([k, l], i) => <th key={`${m}-${k}`} style={{ ...th, top: H1, minWidth: WIDE(k) ? W_BUDGET : W_SUB, maxWidth: (WIDE(k) ? W_BUDGET : W_SUB) + 10, ...(k !== 'dates' ? C.num : {}), whiteSpace: 'normal', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3', background: '#F3F7F5' } : k === 'diff' ? { background: '#F3F7F5' } : {}), fontSize: '0.62rem' }}>{l}</th>))}
              </tr>
            </thead>
            <tbody>
              {!rows.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }} colSpan={3}>No lines{filtering ? ' match the filter' : ' yet'}.</td><td style={S.td} colSpan={FIXED.length + months.length * sub.length} /></tr>}
              {tree.map(([b, offices]) => {
                const isOpen = openB.has(b);
                const list = offices.flatMap(([, l]) => l);
                return (
                  <React.Fragment key={b}>
                    <tr data-branch-row={b} style={BR}>
                      <td style={{ ...S.td, ...stick(0, BR), minWidth: W_BRANCH, maxWidth: W_BRANCH, fontWeight: 700 }}>
                        <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${b}`} style={{ ...C.link, textDecoration: 'none', fontWeight: 700, color: '#18191B', textAlign: 'left' }} onClick={() => toggle(b)}>{isOpen ? '▾' : '▸'} {b}</button>
                      </td>
                      <td style={{ ...S.td, ...stick(W_BRANCH, BR) }} />
                      <td style={{ ...S.td, ...stick(W_BRANCH + W_OFFICE, { ...BR, borderRight: '2px solid #DFE7E3' }), fontWeight: 600, color: '#1C4942' }}>Branch total <span style={{ ...S.small, fontWeight: 400 }}>· {offices.length} office{offices.length === 1 ? '' : 's'} · {list.length} owner line{list.length === 1 ? '' : 's'}</span></td>
                      {fixedSums(list, true)}
                      {monthSums(list, `${b} — ${t.label}`, true)}
                    </tr>
                    {isOpen && offices.map(([o, owners]) => (owners.length === 1 ? ownerRow(owners[0], false) : (
                      <React.Fragment key={`${b}|${o}`}>
                        <tr data-office-row={`${t.kind}|${b}|${o}`} style={OF}>
                          <td style={{ ...S.td, ...stick(0, OF), paddingLeft: '1.2rem', color: '#9BA8B0', fontSize: '0.72rem' }}>{b}</td>
                          <td style={{ ...S.td, ...stick(W_BRANCH, OF), fontWeight: 700 }}>{o || <span style={{ color: '#B45309', fontWeight: 400 }}>{NOT_STATED}</span>}</td>
                          <td style={{ ...S.td, ...stick(W_BRANCH + W_OFFICE, { ...OF, borderRight: '2px solid #DFE7E3' }), fontWeight: 600, color: '#1C4942' }}>Office total <span style={{ ...S.small, fontWeight: 400 }}>· {owners.length} owners</span></td>
                          {fixedSums(owners, false)}
                          {monthSums(owners, `${b} — ${o || NOT_STATED} — ${t.label}`, false)}
                        </tr>
                        {owners.map(v => ownerRow(v, true))}
                      </React.Fragment>
                    )))}
                  </React.Fragment>
                );
              })}
              <tr data-total-row="1" style={C.groupRow}>
                <td style={{ ...S.td, ...stick(0, { background: '#E6F0EB' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }} colSpan={1}>{filtering ? 'Filtered total' : 'Total — all branches'}</td>
                <td style={{ ...S.td, ...stick(W_BRANCH, { background: '#E6F0EB' }), borderTop: '2px solid #A7C4BC' }} />
                <td style={{ ...S.td, ...stick(W_BRANCH + W_OFFICE, { background: '#E6F0EB', borderRight: '2px solid #DFE7E3' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{t.label}</td>
                {FIXED.map(([k, , , kind]) => <td key={k} style={{ ...S.td, ...C.num, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}>{kind === 'amount' ? inr(sumOf(rows, k)) : ''}</td>)}
                {months.flatMap(m => {
                  const x = tot(m) || {};
                  return sub.map(([k], i) => {
                    const st = { ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 700, borderTop: '2px solid #A7C4BC', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) };
                    if (k === 'diff') { const d = diffOf(x.budget, x.basic); return <td key={`${m}-${k}`} style={{ ...st, ...(d !== null && d < -0.5 ? C.neg : {}) }} title={diffTitle(t.kind, x.budget, x.basic)}>{inr(d || 0)}</td>; }
                    return <td key={`${m}-${k}`} style={st}>{k === 'dates' ? '' : inr(x[k] || 0)}</td>;
                  });
                })}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The line's branch: Zoho's, or the one the team moved it to (tagged); click → move it */
function BranchText({ v, canEdit, onBranch, small }) {
  const tag = v.branch_label ? <Tag tone="amber" title={`Moved here by the team — Zoho: ${v.branch_auto}`}>moved</Tag> : null;
  if (!canEdit) return <span>{v.branch} {tag}</span>;
  return <><button type="button" aria-label={`Branch ${v.owner} ${v.office || NOT_STATED} ${v.kind}`} title={`${v.branch_label ? `Moved here — Zoho: ${v.branch_auto}` : 'As in Zoho'} — click to move the line to another branch`}
    style={{ ...C.link, textDecoration: 'none', color: 'inherit', textAlign: 'left', fontSize: small ? '0.68rem' : undefined }} onClick={() => onBranch(v)}>{small ? 'branch' : v.branch}</button>{small ? null : <> {tag}</>}</>;
}

function BranchEditor({ line: v, branches, company, onClose, onSaved }) {
  const [val, setVal] = useState(v.branch);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(to) {
    setBusy(true); setErr('');
    try { await cf.rentSave(v.id, { company, line: lineOf(v), branch_label: to }); onSaved(`${v.owner} · ${v.office || NOT_STATED}: moved to ${to === v.branch_auto ? `${to} (as in Zoho)` : to}.`); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Branch of this line" sub={`${v.owner} · ${v.office ? `Office ${v.office}` : NOT_STATED} · ${v.kind === 'rent' ? 'Rent' : 'Maintenance (CAM)'}`} onClose={onClose}
      footer={<>{v.branch_label && <button type="button" style={S.ghost} disabled={busy} onClick={() => save(v.branch_auto)}>Back to Zoho's branch</button>}<button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.primary} disabled={busy || !val || val === v.branch} onClick={() => save(val)}>{busy ? 'Saving…' : 'Move'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ ...S.small, marginBottom: 6 }}>Zoho has this line's bills under <b>{v.branch_auto}</b>{v.branch_label ? <> — moved here to <b>{v.branch_label}</b></> : null}. Moving it changes where it is shown and totalled here (its terms, history and bills stay with it); Zoho is not changed — correcting the branch on the bills in Zoho moves it too.</div>
      <Field label="Branch"><select style={{ ...S.select, width: '100%', maxWidth: 'none' }} aria-label="Branch" value={val} onChange={e => setVal(e.target.value)}>{branches.map(b => <option key={b} value={b}>{b}{b === v.branch_auto ? ' (as in Zoho)' : ''}</option>)}</select></Field>
    </Modal>
  );
}

function OfficeText({ v, canEdit, onOffice, small }) {
  const text = v.office || NOT_STATED;
  const title = v.office_label ? `Set here${v.office_auto ? ` — read from Zoho: ${v.office_auto}` : ' — Zoho does not state it'}` : v.office_auto ? 'Read from the Zoho bill / owner name' : 'Zoho does not state the office number';
  const st = { fontSize: small ? '0.68rem' : undefined, ...(v.office ? {} : { color: '#B45309' }) };
  if (!canEdit) return <span style={st} title={title}>{text}</span>;
  return <button type="button" aria-label={`Office No. ${v.owner} ${v.kind}`} title={`${title} — click to set or correct it`} style={{ ...C.link, textDecoration: 'none', color: v.office ? 'inherit' : '#B45309', textAlign: 'left', ...st }} onClick={() => onOffice(v)}>{small ? `office: ${text}` : text}</button>;
}

function OfficeEditor({ line: v, company, onClose, onSaved }) {
  const [val, setVal] = useState(v.office_label || v.office_auto || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(label) {
    setBusy(true); setErr('');
    try { await cf.rentSave(v.id, { company, line: lineOf(v), office_label: label }); onSaved(`${v.owner}: Office No. ${label ? `set to ${label}` : `back to what Zoho says (${v.office_auto || 'not stated'})`}.`); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Office No." sub={`${v.owner} — ${v.branch} · ${v.kind === 'rent' ? 'Rent' : 'Maintenance (CAM)'}`} onClose={onClose}
      footer={<>{v.office_label && <button type="button" style={S.ghost} disabled={busy} onClick={() => save('')}>Use what Zoho says</button>}<button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.primary} disabled={busy || !val.trim() || val.trim() === (v.office_label || v.office_auto)} onClick={() => save(val.trim())}>{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ ...S.small, marginBottom: 6 }}>Zoho says: <b>{v.office_auto || 'nothing (not stated)'}</b>. The number set here is how the line is grouped and shown; Zoho is not changed.</div>
      <Field label="Office No."><input style={{ ...S.input, width: '100%' }} autoFocus aria-label="Office No." value={val} placeholder="e.g. 1001 or 206 & 207" onChange={e => setVal(e.target.value)} /></Field>
    </Modal>
  );
}

/** All lines of one owner: offices (Rent and CAM), what is outstanding on each, their terms and dated changes */
function OwnerDrawer({ vid, lines, view, canEdit, company, onClose, onEdit, onBranch, onChanged, onDrill, onError }) {
  const [busy, setBusy] = useState(false);
  const rows = view.tables.flatMap(t => t.rows).filter(v => v.vid === vid);
  const name = (rows[0] && rows[0].owner) || 'Owner';
  const offices = [...new Set(lines.filter(l => l.kind === 'rent').map(l => `${l.branch}|${l.office}`))];
  const tot = k => lines.filter(l => l.kind === k).reduce((s, l) => s + l.out, 0);
  async function takeBack(v, from) {
    if (!window.confirm(`Take back the change from ${dmy(from)}? The terms before it apply again.`)) return;
    setBusy(true);
    try { await cf.rentDelVersion(v.id, from, company); onChanged(`${v.owner} · ${v.office || NOT_STATED}: change from ${dmy(from)} taken back.`); } catch (e) { onError(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={name} sub={`${offices.length === 1 ? 'Leases one office' : `Leases ${offices.length} offices`} · outstanding ${asOfText(view)}`} onClose={onClose}>
      <div style={S.card}><div style={S.cardBody}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Offices and outstanding</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Branch', 'Office No.', 'Bills of', 'Monthly amount (today)', 'Bills read', 'Outstanding'].map(h => <th key={h} style={{ ...S.th, ...(/Monthly|Bills read|Outstanding/.test(h) ? C.num : {}) }}>{h}</th>)}</tr></thead>
          <tbody>
            {lines.map(l => (
              <tr key={l.id} data-owner-line={`${l.kind}|${l.office}`}>
                <td style={S.td}>{l.branch}</td>
                <td style={S.td}>{l.office || <span style={{ color: '#B45309' }}>{NOT_STATED}</span>}</td>
                <td style={S.td}>{l.kind === 'rent' ? 'Rent' : 'Maintenance (CAM)'}</td>
                <td style={{ ...S.td, ...C.num }}>{l.monthly !== '' && l.monthly !== undefined ? inr(l.monthly) : '—'}</td>
                <td style={{ ...S.td, ...C.num }}>{l.bills}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{l.bills ? <button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 600 }} onClick={() => onDrill({ title: `${name} — ${l.office || NOT_STATED} — ${l.kind === 'rent' ? 'Rent' : 'CAM'}`, keys: Object.values(view.bills).filter(x => x.row === l.key).map(x => x.key) })}>{inr(l.out)}</button> : inr(0)}</td>
              </tr>
            ))}
            <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }} colSpan={5}>Total — Rent {inr(tot('rent'))} · Maintenance (CAM) {inr(tot('cam'))}</td><td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr(tot('rent') + tot('cam'))}</td></tr>
          </tbody>
        </table>
        <div style={{ ...S.small, marginTop: 6 }}>Outstanding on every bill of the line that was read (also those dated before {monthLabel(view.first_month || view.from)}).</div>
      </div></div>
      {rows.map(v => (
        <div key={v.id} style={S.card}><div style={S.cardBody}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{v.kind === 'rent' ? 'Rent' : 'Maintenance (CAM)'} — {v.branch} · {v.office ? `Office ${v.office}` : NOT_STATED}{v.branch_label ? <Tag tone="amber" title={`Zoho: ${v.branch_auto}`}>moved</Tag> : null}</div>
            {canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.45rem' }} aria-label={`Move ${v.office || NOT_STATED} to another branch`} onClick={() => onBranch(v)}>Move to another branch</button>}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>{FIXED.map(([f, l, , kind]) => {
              const label = f === 'monthly_amount' ? AMOUNT_LABEL[v.kind] : l;
              const up = v.contract.upcoming && Object.prototype.hasOwnProperty.call(v.contract.upcoming.fields, f) ? v.contract.upcoming : null;
              return (
                <tr key={f}>
                  <td style={{ ...S.td, fontSize: '0.76rem', width: '44%' }}>{label}</td>
                  <td style={{ ...S.td, fontSize: '0.78rem', fontWeight: 600 }} title={timelineText(v.contract, f)}>{fmtTerm(v.contract.now[f], kind) || <span style={S.small}>—</span>}{up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields[f], kind) || '(cleared)'}</div> : null}</td>
                  <td style={{ ...S.td, width: 70, textAlign: 'right' }}>{canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.45rem' }} aria-label={`Change ${label} ${v.office}`} onClick={() => onEdit(v, f)}>Change</button>}</td>
                </tr>
              );
            })}</tbody>
          </table>
          {v.contract.versions.filter(x => x.from).map(x => (
            <div key={x.from} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', borderBottom: '1px solid #F2F2F2', padding: '2px 0' }}>
              <span>From <b>{dmy(x.from)}</b>: {Object.entries(x.fields).map(([f, y]) => `${(view.fields || {})[f] || f} ${fmtTerm(y, (FIXED.find(z => z[0] === f) || [])[3]) || '(cleared)'}`).join(', ')}<span style={S.small}>{x.by ? ` — ${x.by}` : ''}</span></span>
              {canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.4rem' }} title="Take this change back" disabled={busy} onClick={() => takeBack(v, x.from)}><Undo2 size={12} /></button>}
            </div>
          ))}
          {v.history.length > 0 && <details style={{ marginTop: 6, fontSize: '0.74rem' }}><summary>Changes ({v.history.length})</summary>{v.history.slice().reverse().map((h, i) => <div key={i} style={S.small}>{dtm(h.at)} · {h.by}{h.via ? ` (${h.via})` : ''}: {h.field} {String(h.from ?? '—')} → {String(h.to ?? '—')}{h.effective ? ` (${h.effective === 'from the beginning' ? 'from the beginning' : `from ${dmy(h.effective)}`})` : ''}</div>)}</details>}
        </div></div>
      ))}
    </Drawer>
  );
}

/** The bills behind a figure: office, bill, Basic, Bill Amt., TDS, Payable, payments, credits, outstanding */
function BillsModal({ drill, view, onClose }) {
  const list = (drill.keys || []).map(k => view.bills[k]).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  const tot = f => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  const H = ['Bills of', 'Office No.', 'Owner', 'Bill', 'Bill date', 'Basic Amount', 'Bill Amt.', 'TDS', 'Payable Amount', 'Payments (date · amount)', 'Credits', 'Outstanding'];
  const numCols = new Set(['Basic Amount', 'Bill Amt.', 'TDS', 'Payable Amount', 'Outstanding']);
  return (
    <Modal wide title={drill.title || 'Bills'} sub={`Payables ${asOfText(view)}`} onClose={onClose}>
      {!list.length ? <div style={S.center}>No bills.</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{H.map(h => <th key={h} style={{ ...S.th, ...(numCols.has(h) ? C.num : {}), whiteSpace: 'normal' }}>{h}</th>)}</tr></thead>
            <tbody>
              {list.map(x => (
                <tr key={x.key}>
                  <td style={S.td}>{x.kind === 'rent' ? 'Rent' : 'CAM'}</td>
                  <td style={S.td}>{x.office || <span style={{ color: '#B45309' }}>{NOT_STATED}</span>}</td>
                  <td style={S.td}>{x.owner}<div style={S.small}>{x.branch}</div></td>
                  <td style={S.td}>{x.no}{x.share < 1 ? <div style={S.small} title="This bill also has other lines (another office, CAM or something else) — the figures here are this part's share">{Math.round(x.share * 100)}% of the bill</div> : null}
                    {x.lines.map((l, i) => <div key={i} style={{ ...S.small, maxWidth: 260 }}>{String(l.desc || l.account).split('\n')[0]} {inr2(l.amount)}</div>)}</td>
                  <td style={S.td}>{dmy(x.date)}{x.due ? <div style={S.small}>due {dmy(x.due)}</div> : null}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.basic)}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.inv)}{x.at.gst ? <div style={S.small}>GST {inr2(x.at.gst)}</div> : null}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.tds)}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.rec)}</td>
                  <td style={S.td}>{x.at.pays.length ? x.at.pays.map((p, i) => <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(p.eff || p.date)} · {inr2(p.amt)} <span style={S.small}>{p.no}{p.advance ? ` (paid ${dmy(p.date)}, advance)` : ''}</span></div>) : <span style={S.small}>none yet</span>}</td>
                  <td style={S.td}>{x.at.creds.length ? x.at.creds.map((c, i) => <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(c.date)} · {inr2(c.amt)}</div>) : <span style={S.small}>—</span>}</td>
                  <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{inr2(x.at.out)}</td>
                </tr>
              ))}
              <tr style={C.groupRow}>
                <td style={{ ...S.td, fontWeight: 700 }} colSpan={5}>Total ({list.length} bill{list.length === 1 ? '' : 's'})</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.basic))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.inv))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.tds))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.rec))}</td>
                <td style={{ ...S.td, fontWeight: 700 }}>{inr2(tot(x => x.at.received))}</td>
                <td style={{ ...S.td, fontWeight: 700 }}>{inr2(tot(x => x.at.credits))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.out))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

const ACTION = { update: ['updated', 'blue'], unchanged: ['no change', 'grey'], not_found: ['not found', 'red'], duplicate: ['skipped (duplicate)', 'red'] };
const FIELD_SHORT = { monthly_amount: 'monthly amount', office: 'office no.', agreement_start: 'agreement start', agreement_end: 'agreement end', lockin_end: 'lock-in end', escalation_date: 'escalation date', escalation_pct: 'escalation %', security_deposit: 'security deposit' };

function RentImportDialog({ company, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [check, setCheck] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(dry) {
    if (!file) { setErr('Choose the Excel file'); return; }
    setBusy(true); setErr('');
    try {
      const r = await cf.rentImport(company, file, dry);
      if (dry) setCheck(r);
      else onDone(`Imported: ${r.counts.updated} line(s) updated, ${r.counts.unchanged} unchanged${r.counts.kept_app_edits ? `, ${r.counts.kept_app_edits} with edits made here kept` : ''}${r.counts.not_found ? ` — ${r.counts.not_found} row(s) not found` : ''}.`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal wide title="Import the Rent Expense owner list" sub="The owner list (Download owner list), filled in. Only the hand-kept columns are taken — Office No., the monthly amount, the four dates, Escalation %, Security Deposit and Effective From; the bills always come from Zoho."
      onClose={onClose} footer={<>
        <button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.btn} disabled={busy || !file} onClick={() => run(true)}>{busy && !check ? 'Checking…' : 'Check the file'}</button>
        <button type="button" style={S.primary} disabled={busy || !check} onClick={() => run(false)}>{busy && check ? 'Importing…' : 'Import'}</button>
      </>}>
      {err && <div style={S.error}>{err}</div>}
      <Field label="Excel file"><input type="file" accept=".xlsx,.xlsm,.xls" onChange={e => { setFile(e.target.files[0] || null); setCheck(null); }} /></Field>
      <div style={{ ...S.small, margin: '8px 0' }}>Each row lands on its line by its Row ID (else by table, branch, owner and office). Effective From blank = the terms from the beginning; a date = the changed values apply from that date and earlier months keep the earlier terms. Importing again is safe; rows with nothing filled in are left alone. A value changed here in the app is never overwritten by the file — it is listed as "kept".</div>
      {check && (<>
        <div style={S.ok}>Sheet "{check.sheet}": {check.rows} row(s) — {check.counts.updated} to update, {check.counts.unchanged} unchanged{check.counts.not_found ? `, ${check.counts.not_found} not found` : ''}{check.counts.duplicate ? `, ${check.counts.duplicate} duplicate(s) skipped` : ''}. Nothing is saved until you press Import.</div>
        {check.warnings.map((w, i) => <div key={i} style={S.notice}>{w}</div>)}
        <div style={{ maxHeight: '46vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Row', 'Table', 'Owner / branch / office (file)', 'Line', 'Result', 'Fields'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{check.actions.map((a, i) => (
              <tr key={i}>
                <td style={S.td}>{a.row}</td>
                <td style={S.td}>{a.kind === 'rent' ? 'Rent' : 'CAM'}</td>
                <td style={S.td}>{a.owner}<div style={S.small}>{a.branch} · {a.office || NOT_STATED}</div></td>
                <td style={S.td}>{a.match || <span style={S.small}>—</span>}{a.effective ? <div style={S.small}>effective from {dmy(a.effective)}</div> : null}</td>
                <td style={S.td}><Tag tone={ACTION[a.action][1]}>{ACTION[a.action][0]}</Tag></td>
                <td style={S.td}>
                  {a.changes.length > 0 && <div style={S.small}>sets {a.changes.map(f => FIELD_SHORT[f] || f).join(', ')}</div>}
                  {a.kept.length > 0 && <div style={{ ...S.small, color: '#15803D' }}>kept (edited here): {a.kept.map(f => FIELD_SHORT[f] || f).join(', ')}</div>}
                  {a.problems.map((p, j) => <div key={j} style={{ ...S.small, color: '#B45309' }}>{p}</div>)}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </>)}
    </Modal>
  );
}
