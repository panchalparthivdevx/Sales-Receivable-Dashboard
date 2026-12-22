import React, { useEffect, useMemo, useState } from 'react';
import { Upload, Download, Search, Undo2 } from 'lucide-react';
import { S, Field, Tag, dtm } from '../billbooking/ui';
import { REG_API, errMsg, inr, inr2, dmy, monthLabel, longMonth, columnsOf, columnLabel, isPeriod } from './cfApi';
import { C, Modal, Drawer } from './cfUi';
import { stick, stickHead, budgetHow, diffOf } from './inflow/inflowUi';
import { InlineAmount } from './inflow/ReceivablesTab';
import { TermEditor, fmtTerm, timelineText } from './inflow/ContractEdit';

// ─── Electricity Charges in the user's format (18 Dec 2026; server/cashflow/lib/rent.js, register 'electricity') ───
// One table, Branch → Vendor: a line per vendor per branch (a vendor with two meters at one branch is one line; its meter / consumer
// numbers read from the bills show under its name). Fixed columns: Branch Name, Vendor Name, the hand-kept monthly amount. Per month:
// Monthly Billing (A) — that amount, or the month's own — Difference (C) = (A) − (B), Basic Amount (B), GST, Bill Amount, Payment
// Processed Date, Payment Processed Amount and Outstanding Amount, from the Zoho bills, payments and vendor credits.
//
// The same component serves Recurring Expense and Recurring AMC Expense (21 Dec 2026, the user's format = this one with "Vendor
// Category" in front): prop register = 'electricity' | 'recurring' | 'amc' (REGS below). Those two show the Vendor Category (from
// Zoho) as the first column and the expense heads under the vendor's name instead of meters; an AMC line brought in by the bill's
// "AMC (Annual Main. Contract)" tag in Zoho is marked.
//
// 22 Dec 2026: the months of the year before the opening month come first as one block, "Apr-26 to Oct-26 (Combined Months)", with
// the same columns (each the months added up; its (A) is not typed there).

const AMOUNT = 'Monthly Billing/ Contract Amount/ Budgeted Amount';
const SUB = [['budget', `${AMOUNT} (A)`], ['diff', 'Difference Amount (C) = (A) − (B)'], ['basic', 'Basic Amount (B)'], ['gst', 'GST'], ['inv', 'Bill Amount'],
  ['dates', 'Payment Processed Date'], ['received', 'Payment Processed Amount'], ['out', 'Outstanding Amount']];
const NUM = ['basic', 'gst', 'inv', 'tds', 'received', 'credits', 'out'];
const W_BRANCH = 160, W_VENDOR = 250, W_AMOUNT = 124, W_SUB = 98, W_BUDGET = 112, H1 = 30;
const lineOf = v => ({ kind: v.kind, vid: v.vid, owner: v.owner, branch: v.branch_auto, office_auto: v.office_auto });
const asOfText = v => (v.as_of ? `as of ${dmy(v.as_of)}` : `as of today (${dmy(v.today)}), everything recorded in Zoho`);
const diffStyle = d => (d !== null && d < -0.5 ? C.neg : {});
const HINT = 'The amount expected every month for this vendor at this branch. A changed amount applies from its date; months before keep the earlier amount.';
const W_CAT = 140;
const AMC_TAG = 'Bills tagged "AMC (Annual Main. Contract)" in Zoho, booked to an account of no other tab';
/** What differs between the tabs this component serves */
const REGS = {
  electricity: { key: 'electricity', label: 'Electricity Charges', short: 'electricity', meters: true, category: false, searchLabel: 'Vendor / meter', searchPh: 'Vendor or meter no. contains…',
    what: roots => `Electricity bills (the "${roots}" accounts, also on a landlord's bill): Branch → Vendor, one line per vendor per branch, the meter / consumer numbers read from the bills under the name.` },
  recurring: { key: 'recurring', label: 'Recurring Expense', short: 'recurring', meters: false, category: true, searchLabel: 'Vendor / category / head', searchPh: 'Vendor, category or head contains…',
    what: roots => `Recurring expense bills — lines booked to ${roots} (or an account under them); electricity and rent lines on the same bills stay in their own tabs. Branch → Vendor, one line per vendor per branch, the expense heads under the name; Vendor Category from Zoho (the vendor master's, else the bill's).` },
  amc: { key: 'amc', label: 'Recurring AMC Expense', short: 'AMC', meters: false, category: true, searchLabel: 'Vendor / category / head', searchPh: 'Vendor, category or head contains…',
    what: roots => `AMC bills — lines booked to ${roots}, and the lines of bills tagged "AMC (Annual Main. Contract)" in Zoho booked to an account of no other tab (marked "AMC tag"). Branch → Vendor, one line per vendor per branch, the expense heads under the name; Vendor Category from Zoho (the vendor master's, else the bill's).` },
};

function sumRows(list, m) {
  const t = { budget: 0, basic: 0, gst: 0, inv: 0, tds: 0, received: 0, credits: 0, out: 0, n: 0, bills: [] };
  for (const v of list) {
    const x = v.cells[m];
    if (x) { for (const k of NUM) t[k] += x[k] || 0; t.n += x.n; t.bills.push(...x.bills); }
    if (v.budget[m]) t.budget += v.budget[m].amount;
  }
  return t;
}
const amountNow = list => list.reduce((s, v) => s + (Number(v.contract.now.monthly_amount) || 0), 0);

export default function ElectricityTab({ register = 'electricity', view, meta, rights, filters, onChanged }) {
  const reg = REGS[register] || REGS.electricity;
  const api = REG_API[reg.key];
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState('');
  const [cat, setCat] = useState('');
  const [vendor, setVendor] = useState(null);        // vid
  const [moving, setMoving] = useState(null);        // line moved to another branch (Zoho's branch wrong)
  const [editing, setEditing] = useState(null);
  const [drill, setDrill] = useState(null);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [err, setErr] = useState('');
  const company = filters.company === 'all' || !filters.company ? meta.companies[0].id : filters.company;
  const t = useMemo(() => view.tables[0] || { kind: reg.key, label: reg.label, rows: [], totals: {} }, [view, reg]);
  const branches = useMemo(() => [...new Set(t.rows.map(v => v.branch).filter(Boolean))].sort(), [t]);
  const cats = useMemo(() => [...new Set(t.rows.map(v => v.category || '—'))].sort(), [t]);
  const filtering = !!(q.trim() || branch || cat);
  const match = v => (!branch || v.branch === branch) && (!cat || (v.category || '—') === cat)
    && (!q.trim() || `${v.owner} ${v.branch} ${(v.meters || []).join(' ')} ${v.category || ''} ${(v.heads || []).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()));
  const saved = msg => { setErr(''); onChanged(msg); };
  const edit = v => setEditing({
    client: { client: v.owner, branch: v.branch, company }, contract: v.contract, field: 'monthly_amount', labels: { monthly_amount: AMOUNT }, hint: HINT,
    sub: `${v.owner} — ${v.branch}`, name: `${v.owner} · ${v.branch}`,
    save: body => api.save(v.id, { company, line: lineOf(v), fields: body.fields, from: body.from, correction: body.correction }),
  });
  async function downloadList() {
    setErr(''); setDownloading(true);
    try {
      const { blob, name } = await api.list(company);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setErr(errMsg(e)); } finally { setDownloading(false); }
  }
  const n = view.notices || {};
  const early = n.earlier && n.earlier[t.kind];

  return (
    <div>
      <div style={{ ...S.card, padding: '0.55rem 0.9rem', display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label><span style={S.label}>{reg.searchLabel}</span>
          <span style={{ position: 'relative', display: 'inline-block' }}>
            <Search size={12} style={{ position: 'absolute', left: 7, top: 9, color: '#9BA8B0' }} />
            <input style={{ ...S.input, paddingLeft: 24, width: 200 }} value={q} placeholder={reg.searchPh} onChange={e => setQ(e.target.value)} />
          </span></label>
        <label><span style={S.label}>Branch</span>
          <select style={S.select} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All branches</option>{branches.map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        {reg.category && <label><span style={S.label}>Vendor Category</span>
          <select style={S.select} value={cat} aria-label="Vendor Category" onChange={e => setCat(e.target.value)}><option value="">All categories</option>{cats.map(c => <option key={c} value={c}>{c === '—' ? '(none in Zoho)' : c}</option>)}</select></label>}
        <span style={{ ...S.small, flex: 1, minWidth: 220 }}>Payables {asOfText(view)}. {reg.what(((view.roots || {})[reg.key] || []).join(', '))} {AMOUNT} is kept here by hand{rights.plan ? ' (click it to set or change it from a date, type a month\'s own amount in (A), or download the vendor list, fill it in and import it)' : ''}; every month shows it as (A) and the Difference (C) = (A) − (B). The other columns come from the Zoho bills, payments and vendor credits. Click a vendor to see all its branches.</span>
        <button type="button" style={S.btn} disabled={downloading} onClick={downloadList} title="Every vendor × branch line as an Excel sheet with the monthly amount — fill it in and import it back"><Download size={12} /> {downloading ? 'Preparing…' : 'Download vendor list'}</button>
        {rights.plan && <button type="button" style={S.btn} onClick={() => setImporting(true)}><Upload size={12} /> Import from Excel</button>}
      </div>
      {!view.coa_ready && <div style={S.notice}>Zoho has not been read yet for these bills (the chart of accounts is missing) — they fill in once the reading runs.</div>}
      {early && early.count > 0 && <div style={S.notice}>{reg.label} bills dated before {monthLabel(view.first_month || view.from)} still unpaid: {early.count} bill(s) {inr(early.out)} — not in the months shown <button type="button" style={C.link} onClick={() => setDrill({ title: `${reg.label} bills before ${monthLabel(view.first_month || view.from)} still unpaid`, keys: n.earlier.rows.map(r => r.key) })}>show them</button></div>}
      {n.mismatches?.length > 0 && <div style={S.notice}>{n.mismatches.length} bill(s) differ from Zoho's balance: {n.mismatches.slice(0, 4).map(x => `${x.no} (${x.owner}: ours ${inr2(x.ours)}, Zoho ${inr2(x.zoho)})`).join('; ')}{n.mismatches.length > 4 ? ' …' : ''}</div>}
      {err && <div style={S.error}>{err} <button type="button" style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }} onClick={() => setErr('')}>✕</button></div>}

      <Table reg={reg} api={api} t={t} rows={t.rows.filter(match)} filtering={filtering} months={columnsOf(view)} view={view} canEdit={rights.plan} company={company}
        onVendor={setVendor} onBranch={setMoving} onDrill={setDrill} onEdit={edit} onSaved={saved} onError={setErr} />

      {vendor && <VendorDrawer reg={reg} api={api} vid={vendor} view={view} canEdit={rights.plan} company={company} onClose={() => setVendor(null)} onEdit={edit} onBranch={setMoving} onChanged={saved} onDrill={setDrill} onError={setErr} />}
      {moving && <BranchEditor reg={reg} api={api} line={moving} branches={view.branches || []} company={company} onClose={() => setMoving(null)} onSaved={msg => { setMoving(null); saved(msg); }} />}
      {editing && <TermEditor edit={editing} onClose={() => setEditing(null)} onSaved={msg => { setEditing(null); saved(msg); }} />}
      {importing && <ImportDialog reg={reg} api={api} company={company} onClose={() => setImporting(false)} onDone={msg => { setImporting(false); saved(msg); }} />}
      {drill && <BillsModal reg={reg} drill={drill} view={view} onClose={() => setDrill(null)} />}
    </div>
  );
}

/** The line's monthly amount in force today and a coming change; click → change it (from a date, or a correction) */
function AmountCell({ v, canEdit, onEdit }) {
  const val = v.contract.now.monthly_amount;
  const up = v.contract.upcoming && Object.prototype.hasOwnProperty.call(v.contract.upcoming.fields, 'monthly_amount') ? v.contract.upcoming : null;
  const text = fmtTerm(val, 'amount');
  const body = <>{text ? <span style={{ fontWeight: 600 }}>{text}</span> : (canEdit ? <span style={{ color: '#C9D3CE' }}>+ add</span> : '')}
    {up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields.monthly_amount, 'amount') || '(cleared)'}</div> : null}</>;
  const title = timelineText(v.contract, 'monthly_amount');
  if (!canEdit) return <span title={title}>{body}</span>;
  return <button type="button" aria-label={`${AMOUNT} ${v.owner} ${v.branch}`} title={title || undefined}
    style={{ ...C.link, textDecoration: 'none', color: 'inherit', minWidth: 50, minHeight: 18, textAlign: 'right', display: 'block', width: '100%' }}
    onClick={() => onEdit(v)}>{body}</button>;
}

/** A month's (A): its own amount, else the line's monthly amount; the combined months: their months added up, not typed there */
function BudgetCell({ api, v, m, canEdit: canEditMonth, company, onSaved, onError }) {
  const canEdit = canEditMonth && !isPeriod(m);
  const b = v.budget[m];
  const how = [...budgetHow(b), ...(b && b.src === 'default' && canEdit ? ['Type to set this month\'s own amount.'] : [])].join('\n');
  const display = b ? <span style={b.src === 'default' ? { color: '#5D6C7B' } : { fontWeight: 600 }} title={how}>{inr(b.amount)}</span> : null;
  const own = v.contract.by_month[m] !== undefined && v.contract.by_month[m] !== null ? String(v.contract.by_month[m]) : '';
  return <InlineAmount label={`Monthly Billing ${v.owner} ${v.branch} ${longMonth(m)}`} current={own} display={display}
    placeholder={b && b.src === 'default' ? String(b.amount) : ''} canEdit={canEdit} onError={onError}
    onSave={async val => {
      await api.save(v.id, { company, line: lineOf(v), by_month: { [m]: val === '' ? null : val } });
      onSaved(`${v.owner} · ${v.branch}: ${monthLabel(m)} ${val === '' ? 'back to the monthly amount' : `set to ${inr(Number(val.replace(/[₹,\s]/g, '')))}`}.`);
    }} />;
}

/** The Difference (C) = (A) − (B), with the working; a click shows the bills behind (B) */
function DiffCell({ budget, basic, onClick }) {
  const d = diffOf(budget, basic);
  if (d === null) return null;
  return <button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={onClick}
    title={`(A) ${inr2(budget || 0)} less (B) Basic Amount ${inr2(basic || 0)} = ${inr2(d)}`}>{inr(d)}</button>;
}

function Table({ reg, api, t, rows, filtering, months, view, canEdit, company, onVendor, onBranch, onDrill, onEdit, onSaved, onError }) {
  const X0 = reg.category ? W_CAT : 0;           // the Vendor Category column comes first (Recurring, AMC)
  const [collapsed, setCollapsed] = useState(false);
  const tree = useMemo(() => {
    const map = new Map();
    for (const v of rows) { if (!map.has(v.branch)) map.set(v.branch, []); map.get(v.branch).push(v); }
    return [...map];
  }, [rows]);
  const [openB, setOpenB] = useState(() => new Set());
  const branchKey = tree.map(([b]) => b).join('\u0001');
  useEffect(() => { if (filtering) setOpenB(new Set(branchKey ? branchKey.split('\u0001') : [])); }, [filtering, branchKey]);
  const toggle = b => setOpenB(s => { const nx = new Set(s); if (nx.has(b)) nx.delete(b); else nx.add(b); return nx; });
  const allOpen = tree.length > 0 && tree.every(([b]) => openB.has(b));
  const tot = m => (filtering ? sumRows(rows, m) : { ...t.totals[m] });
  const th = { ...S.th, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const BR = { background: '#F3F7F5' };
  const moreBranches = v => (view.owners[v.vid] || []).length;
  const first = i => (i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {});
  /** A total row's month cells (a branch, the filtered rows or all) */
  const sumCells = (x, title, strong, m) => SUB.map(([k], i) => {
    const st = { ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: strong ? 700 : 600, ...first(i) };
    const show = () => onDrill({ title: `${title} — ${longMonth(m)}`, keys: x.bills });
    if (k === 'dates') return <td key={`${m}-${k}`} style={st} />;
    if (k === 'budget') return <td key={`${m}-${k}`} style={st}>{x.budget ? inr(x.budget) : ''}</td>;
    if (k === 'diff') return <td key={`${m}-${k}`} style={{ ...st, ...diffStyle(diffOf(x.budget, x.basic)) }}><DiffCell budget={x.budget} basic={x.basic} onClick={show} /></td>;
    if (!x.n) return <td key={`${m}-${k}`} style={st} />;
    return <td key={`${m}-${k}`} style={{ ...st, ...(x[k] < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} title={`${x.n} bill(s) — show them`} onClick={show}>{inr(x[k])}</button></td>;
  });
  const vendorRow = v => (
    <tr key={v.id} data-line={`${v.branch}|${v.owner}`}>
      {reg.category && <td data-cat-cell="1" style={{ ...S.td, ...stick(0), minWidth: W_CAT, maxWidth: W_CAT, fontSize: '0.72rem' }} title="Vendor Category in Zoho (the vendor master's, else the latest bill's)">{v.category || <span style={S.small}>—</span>}</td>}
      <td style={{ ...S.td, ...stick(X0), minWidth: W_BRANCH, maxWidth: W_BRANCH, paddingLeft: '1.2rem', color: '#9BA8B0', fontSize: '0.72rem' }}><BranchText v={v} canEdit={canEdit} onBranch={onBranch} /></td>
      <td style={{ ...S.td, ...stick(X0 + W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_VENDOR, maxWidth: W_VENDOR }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600, textAlign: 'left' }} onClick={() => onVendor(v.vid)} title="All this vendor's branches and their outstanding">{v.owner}</button>
        {v.meters && v.meters.length > 0 && <div style={S.small} title="Meter / consumer numbers read from the bill lines">{v.meters.length > 1 ? 'Meters' : 'Meter'}: {v.meters.join(', ')}</div>}
        {reg.category && v.heads && v.heads.length > 0 && <div style={S.small} data-heads="1" title="The expense accounts (heads) its bill lines are booked to">{v.heads.join(', ')}</div>}
        {v.tagged && <div><Tag tone="amber" title={AMC_TAG}>AMC tag in Zoho</Tag></div>}
        {moreBranches(v) > 1 && <div><Tag tone="violet" title="This vendor bills other branches too — click the name">{moreBranches(v)} branches</Tag></div>}
      </td>
      <td style={{ ...S.td, ...C.num, minWidth: W_AMOUNT, background: '#FBFDFC' }}><AmountCell v={v} canEdit={canEdit} onEdit={onEdit} /></td>
      {months.flatMap(m => {
        const x = v.cells[m];
        const b = v.budget[m];
        const openIt = () => onDrill({ title: `${v.owner} — ${v.branch} — ${longMonth(m)}`, keys: x ? x.bills : [] });
        return SUB.map(([k], i) => {
          const st = { ...S.td, minWidth: W_SUB, ...(k !== 'dates' ? C.num : {}), ...first(i), ...(k === 'out' ? { fontWeight: 600 } : {}) };
          if (k === 'budget') return <td key={`${m}-${k}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC' }}><BudgetCell api={api} v={v} m={m} canEdit={canEdit} company={company} onSaved={onSaved} onError={onError} /></td>;
          if (k === 'diff') { const ba = x ? x.basic : 0, bb = b ? b.amount : 0; return <td key={`${m}-${k}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC', ...diffStyle(diffOf(bb, ba)) }}><DiffCell budget={bb} basic={ba} onClick={openIt} /></td>; }
          if (!x) return <td key={`${m}-${k}`} style={st} />;
          if (k === 'dates') return <td key={`${m}-${k}`} style={st} title={x.dates.map(dmy).join(', ')}>{x.dates.length ? <button type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={openIt}>{dmy(x.dates[0])}{x.dates.length > 1 ? <span style={S.small}> +{x.dates.length - 1}</span> : null}</button> : ''}</td>;
          return <td key={`${m}-${k}`} style={{ ...st, ...(x[k] < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={openIt} title={`${x.n} bill(s) — show them`}>{inr(x[k])}</button>
            {k === 'out' && x.tds > 0.5 ? <div style={S.small} title="TDS deducted on the bill is not paid to the vendor">after TDS {inr(x.tds)}</div> : null}
            {k === 'out' && x.credits > 0.5 ? <div style={S.small}>after credits {inr(x.credits)}</div> : null}</td>;
        });
      })}
    </tr>
  );
  return (
    <div style={S.card} data-table={t.kind}>
      <div style={{ ...S.cardHead, padding: '0.6rem 1rem' }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 700, fontSize: '0.9rem', color: '#18191B' }} onClick={() => setCollapsed(x => !x)}>{collapsed ? '▸' : '▾'} {t.label}</button>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={S.small}>{tree.length} branch{tree.length === 1 ? '' : 'es'} · {rows.length} vendor line{rows.length === 1 ? '' : 's'}{filtering ? ` shown of ${t.rows.length}` : ''}</span>
          {!collapsed && tree.length > 0 && <button type="button" style={{ ...S.ghost, padding: '0.2rem 0.55rem', fontSize: '0.72rem' }} onClick={() => setOpenB(allOpen ? new Set() : new Set(tree.map(([b]) => b)))}>{allOpen ? 'Collapse all branches' : 'Expand all branches'}</button>}
        </span>
      </div>
      {!collapsed && (
        <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr style={{ height: H1 }}>
                {reg.category && <th rowSpan={2} style={{ ...th, ...stickHead(0), minWidth: W_CAT, maxWidth: W_CAT }}>Vendor Category</th>}
                <th rowSpan={2} style={{ ...th, ...stickHead(X0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>Branch Name</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(X0 + W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_VENDOR, maxWidth: W_VENDOR }}>Vendor Name</th>
                <th rowSpan={2} style={{ ...th, ...C.num, whiteSpace: 'normal', minWidth: W_AMOUNT, maxWidth: W_AMOUNT, background: '#F3F7F5', fontSize: '0.62rem' }}>{AMOUNT}</th>
                {months.map(m => <th key={m} colSpan={SUB.length} data-col={m} style={{ ...th, textAlign: 'left', paddingLeft: 12, borderLeft: '2px solid #DFE7E3', background: '#EEF5F1', color: '#1C4942', fontSize: '0.74rem' }}>{columnLabel(m)}</th>)}
              </tr>
              <tr>
                {months.flatMap(m => SUB.map(([k, l], i) => <th key={`${m}-${k}`} style={{ ...th, top: H1, minWidth: k === 'budget' || k === 'diff' ? W_BUDGET : W_SUB, maxWidth: k === 'budget' || k === 'diff' ? W_BUDGET + 20 : W_SUB + 10, ...(k !== 'dates' ? C.num : {}), whiteSpace: 'normal', ...first(i), ...(k === 'budget' || k === 'diff' ? { background: '#F3F7F5' } : {}), fontSize: '0.62rem' }}>{l}</th>))}
              </tr>
            </thead>
            <tbody>
              {!rows.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }} colSpan={reg.category ? 3 : 2}>No lines{filtering ? ' match the filter' : ' yet'}.</td><td style={S.td} colSpan={1 + months.length * SUB.length} /></tr>}
              {tree.map(([b, list]) => {
                const isOpen = openB.has(b);
                return (
                  <React.Fragment key={b}>
                    <tr data-branch-row={b} style={BR}>
                      {reg.category && <td style={{ ...S.td, ...stick(0, BR), minWidth: W_CAT, maxWidth: W_CAT }} />}
                      <td style={{ ...S.td, ...stick(X0, BR), minWidth: W_BRANCH, maxWidth: W_BRANCH, fontWeight: 700 }}>
                        <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${b}`} style={{ ...C.link, textDecoration: 'none', fontWeight: 700, color: '#18191B', textAlign: 'left' }} onClick={() => toggle(b)}>{isOpen ? '▾' : '▸'} {b}</button>
                      </td>
                      <td style={{ ...S.td, ...stick(X0 + W_BRANCH, { ...BR, borderRight: '2px solid #DFE7E3' }), fontWeight: 600, color: '#1C4942' }}>Branch total <span style={{ ...S.small, fontWeight: 400 }}>· {list.length} vendor{list.length === 1 ? '' : 's'}</span></td>
                      <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{amountNow(list) ? inr(amountNow(list)) : ''}</td>
                      {months.flatMap(m => sumCells(sumRows(list, m), `${b} — ${reg.label}`, false, m))}
                    </tr>
                    {isOpen && list.map(vendorRow)}
                  </React.Fragment>
                );
              })}
              <tr data-total-row="1" style={C.groupRow}>
                {reg.category && <td style={{ ...S.td, ...stick(0, { background: '#E6F0EB' }), borderTop: '2px solid #A7C4BC' }} />}
                <td style={{ ...S.td, ...stick(X0, { background: '#E6F0EB' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{filtering ? 'Filtered total' : 'Total — all branches'}</td>
                <td style={{ ...S.td, ...stick(X0 + W_BRANCH, { background: '#E6F0EB', borderRight: '2px solid #DFE7E3' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{t.label}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}>{inr(amountNow(rows))}</td>
                {months.flatMap(m => sumCells(tot(m) || {}, filtering ? 'Filtered lines' : `All branches — ${reg.label}`, true, m).map(c => React.cloneElement(c, { style: { ...c.props.style, borderTop: '2px solid #A7C4BC' } })))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The line's branch: Zoho's, or the one the team moved it to (tagged); click → move it */
function BranchText({ v, canEdit, onBranch }) {
  const tag = v.branch_label ? <Tag tone="amber" title={`Moved here by the team — Zoho: ${v.branch_auto}`}>moved</Tag> : null;
  if (!canEdit) return <span>{v.branch} {tag}</span>;
  return <><button type="button" aria-label={`Branch ${v.owner} ${v.branch}`} title={`${v.branch_label ? `Moved here — Zoho: ${v.branch_auto}` : 'As in Zoho'} — click to move the line to another branch`}
    style={{ ...C.link, textDecoration: 'none', color: 'inherit', textAlign: 'left' }} onClick={() => onBranch(v)}>{v.branch}</button> {tag}</>;
}

function BranchEditor({ reg, api, line: v, branches, company, onClose, onSaved }) {
  const [val, setVal] = useState(v.branch);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(to) {
    setBusy(true); setErr('');
    try { await api.save(v.id, { company, line: lineOf(v), branch_label: to }); onSaved(`${v.owner}: moved to ${to === v.branch_auto ? `${to} (as in Zoho)` : to}.`); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Branch of this line" sub={`${v.owner} · ${reg.label}`} onClose={onClose}
      footer={<>{v.branch_label && <button type="button" style={S.ghost} disabled={busy} onClick={() => save(v.branch_auto)}>Back to Zoho's branch</button>}<button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.primary} disabled={busy || !val || val === v.branch} onClick={() => save(val)}>{busy ? 'Saving…' : 'Move'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ ...S.small, marginBottom: 6 }}>Zoho has this line's bills under <b>{v.branch_auto}</b>{v.branch_label ? <> — moved here to <b>{v.branch_label}</b></> : null}. Moving it changes where it is shown and totalled here (its monthly amount, history and bills stay with it); Zoho is not changed.</div>
      <Field label="Branch"><select style={{ ...S.select, width: '100%', maxWidth: 'none' }} aria-label="Branch" value={val} onChange={e => setVal(e.target.value)}>{branches.map(b => <option key={b} value={b}>{b}{b === v.branch_auto ? ' (as in Zoho)' : ''}</option>)}</select></Field>
    </Modal>
  );
}

/** All lines of one vendor: its branches, what is outstanding on each, the monthly amount and its dated changes */
function VendorDrawer({ reg, api, vid, view, canEdit, company, onClose, onEdit, onBranch, onChanged, onDrill, onError }) {
  const [busy, setBusy] = useState(false);
  const lines = view.owners[vid] || [];
  const rows = view.tables.flatMap(t => t.rows).filter(v => v.vid === vid);
  const name = (rows[0] && rows[0].owner) || 'Vendor';
  const total = lines.reduce((s, l) => s + l.out, 0);
  async function takeBack(v, from) {
    if (!window.confirm(`Take back the change from ${dmy(from)}? The amount before it applies again.`)) return;
    setBusy(true);
    try { await api.delVersion(v.id, from, company); onChanged(`${v.owner} · ${v.branch}: change from ${dmy(from)} taken back.`); } catch (e) { onError(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={name} sub={`${lines.length === 1 ? 'One branch' : `${lines.length} branches`} · outstanding ${asOfText(view)}`} onClose={onClose}>
      <div style={S.card}><div style={S.cardBody}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Branches and outstanding</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Branch', reg.meters ? 'Meters' : 'Expense heads', 'Monthly amount (today)', 'Bills read', 'Outstanding'].map(h => <th key={h} style={{ ...S.th, ...(/Monthly|Bills read|Outstanding/.test(h) ? C.num : {}) }}>{h}</th>)}</tr></thead>
          <tbody>
            {lines.map(l => (
              <tr key={l.id} data-vendor-line={l.branch}>
                <td style={S.td}>{l.branch}</td>
                <td style={{ ...S.td, fontSize: '0.72rem' }}>{((reg.meters ? l.meters : l.heads) || []).join(', ') || <span style={S.small}>—</span>}</td>
                <td style={{ ...S.td, ...C.num }}>{l.monthly !== '' && l.monthly !== undefined ? inr(l.monthly) : '—'}</td>
                <td style={{ ...S.td, ...C.num }}>{l.bills}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{l.bills ? <button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 600 }} onClick={() => onDrill({ title: `${name} — ${l.branch}`, keys: Object.values(view.bills).filter(x => x.row === l.key).map(x => x.key) })}>{inr(l.out)}</button> : inr(0)}</td>
              </tr>
            ))}
            <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }} colSpan={4}>Total</td><td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr(total)}</td></tr>
          </tbody>
        </table>
        <div style={{ ...S.small, marginTop: 6 }}>Outstanding on every bill of the line that was read (also those dated before {monthLabel(view.first_month || view.from)}).</div>
      </div></div>
      {rows.map(v => {
        const up = v.contract.upcoming && Object.prototype.hasOwnProperty.call(v.contract.upcoming.fields, 'monthly_amount') ? v.contract.upcoming : null;
        return (
          <div key={v.id} style={S.card}><div style={S.cardBody}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{v.branch}{v.branch_label ? <Tag tone="amber" title={`Zoho: ${v.branch_auto}`}>moved</Tag> : null}</div>
              {canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.45rem' }} aria-label={`Move ${v.branch} to another branch`} onClick={() => onBranch(v)}>Move to another branch</button>}
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>
              <tr>
                <td style={{ ...S.td, fontSize: '0.76rem', width: '44%' }}>{AMOUNT}</td>
                <td style={{ ...S.td, fontSize: '0.78rem', fontWeight: 600 }} title={timelineText(v.contract, 'monthly_amount')}>{fmtTerm(v.contract.now.monthly_amount, 'amount') || <span style={S.small}>—</span>}{up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields.monthly_amount, 'amount') || '(cleared)'}</div> : null}</td>
                <td style={{ ...S.td, width: 70, textAlign: 'right' }}>{canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.45rem' }} aria-label={`Change the monthly amount ${v.branch}`} onClick={() => onEdit(v)}>Change</button>}</td>
              </tr>
            </tbody></table>
            {v.contract.versions.filter(x => x.from).map(x => (
              <div key={x.from} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', borderBottom: '1px solid #F2F2F2', padding: '2px 0' }}>
                <span>From <b>{dmy(x.from)}</b>: {fmtTerm(x.fields.monthly_amount, 'amount') || '(cleared)'}<span style={S.small}>{x.by ? ` — ${x.by}` : ''}</span></span>
                {canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.4rem' }} title="Take this change back" disabled={busy} onClick={() => takeBack(v, x.from)}><Undo2 size={12} /></button>}
              </div>
            ))}
            {v.history.length > 0 && <details style={{ marginTop: 6, fontSize: '0.74rem' }}><summary>Changes ({v.history.length})</summary>{v.history.slice().reverse().map((h, i) => <div key={i} style={S.small}>{dtm(h.at)} · {h.by}{h.via ? ` (${h.via})` : ''}: {h.field} {String(h.from ?? '—')} → {String(h.to ?? '—')}{h.effective ? ` (${h.effective === 'from the beginning' ? 'from the beginning' : `from ${dmy(h.effective)}`})` : ''}</div>)}</details>}
          </div></div>
        );
      })}
    </Drawer>
  );
}

/** The bills behind a figure: vendor, bill, meters, Basic, GST, Bill Amount, TDS, payments, credits, outstanding */
function BillsModal({ reg, drill, view, onClose }) {
  const list = (drill.keys || []).map(k => view.bills[k]).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  const tot = f => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  const H = ['Vendor', 'Bill', 'Bill date', 'Basic Amount', 'GST', 'Bill Amount', 'TDS', 'Payments (date · amount)', 'Credits', 'Outstanding'];
  const numCols = new Set(['Basic Amount', 'GST', 'Bill Amount', 'TDS', 'Outstanding']);
  return (
    <Modal wide title={drill.title || 'Bills'} sub={`Payables ${asOfText(view)}`} onClose={onClose}>
      {!list.length ? <div style={S.center}>No bills.</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{H.map(h => <th key={h} style={{ ...S.th, ...(numCols.has(h) ? C.num : {}), whiteSpace: 'normal' }}>{h}</th>)}</tr></thead>
            <tbody>
              {list.map(x => (
                <tr key={x.key}>
                  <td style={S.td}>{x.owner}<div style={S.small}>{x.branch}</div></td>
                  <td style={S.td}>{x.no}{x.share < 1 ? <div style={S.small} title={`This bill also has other lines (another tab's or something else) — the figures here are the ${reg.short} share`}>{Math.round(x.share * 100)}% of the bill</div> : null}
                    {x.tagged && <div><Tag tone="amber" title={AMC_TAG}>AMC tag</Tag></div>}
                    {(x.meters || []).length > 0 && <div style={S.small}>Meter {x.meters.join(', ')}</div>}
                    {x.lines.map((l, i) => <div key={i} style={{ ...S.small, maxWidth: 260 }}>{String(l.desc || l.account).split('\n')[0]} {inr2(l.amount)}</div>)}</td>
                  <td style={S.td}>{dmy(x.date)}{x.due ? <div style={S.small}>due {dmy(x.due)}</div> : null}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.basic)}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.gst)}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.inv)}</td>
                  <td style={{ ...S.td, ...C.num }}>{inr2(x.at.tds)}</td>
                  <td style={S.td}>{x.at.pays.length ? x.at.pays.map((p, i) => <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(p.eff || p.date)} · {inr2(p.amt)} <span style={S.small}>{p.no}{p.advance ? ` (paid ${dmy(p.date)}, advance)` : ''}</span></div>) : <span style={S.small}>none yet</span>}</td>
                  <td style={S.td}>{x.at.creds.length ? x.at.creds.map((c, i) => <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(c.date)} · {inr2(c.amt)}</div>) : <span style={S.small}>—</span>}</td>
                  <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{inr2(x.at.out)}</td>
                </tr>
              ))}
              <tr style={C.groupRow}>
                <td style={{ ...S.td, fontWeight: 700 }} colSpan={3}>Total ({list.length} bill{list.length === 1 ? '' : 's'})</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.basic))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.gst))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.inv))}</td>
                <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.tds))}</td>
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
const FIELD_SHORT = { monthly_amount: 'monthly amount', branch: 'branch' };

function ImportDialog({ reg, api, company, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [check, setCheck] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(dry) {
    if (!file) { setErr('Choose the Excel file'); return; }
    setBusy(true); setErr('');
    try {
      const r = await api.import(company, file, dry);
      if (dry) setCheck(r);
      else onDone(`Imported: ${r.counts.updated} line(s) updated, ${r.counts.unchanged} unchanged${r.counts.kept_app_edits ? `, ${r.counts.kept_app_edits} with edits made here kept` : ''}${r.counts.not_found ? ` — ${r.counts.not_found} row(s) not found` : ''}.`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal wide title={`Import the ${reg.label} vendor list`} sub={`The vendor list (Download vendor list), filled in. Only "${AMOUNT}", Effective From and a changed Branch Name are taken; the bills${reg.category ? ', Vendor Category and expense heads' : ''} always come from Zoho.`}
      onClose={onClose} footer={<>
        <button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.btn} disabled={busy || !file} onClick={() => run(true)}>{busy && !check ? 'Checking…' : 'Check the file'}</button>
        <button type="button" style={S.primary} disabled={busy || !check} onClick={() => run(false)}>{busy && check ? 'Importing…' : 'Import'}</button>
      </>}>
      {err && <div style={S.error}>{err}</div>}
      <Field label="Excel file"><input type="file" accept=".xlsx,.xlsm,.xls" onChange={e => { setFile(e.target.files[0] || null); setCheck(null); }} /></Field>
      <div style={{ ...S.small, margin: '8px 0' }}>Each row lands on its line by its Row ID (else by branch and vendor). Effective From blank = the amount from the beginning; a date = the new amount applies from that date and earlier months keep the earlier amount. Importing again is safe; rows with nothing filled in are left alone. An amount changed here in the app is never overwritten by the file — it is listed as "kept".</div>
      {check && (<>
        <div style={S.ok}>Sheet "{check.sheet}": {check.rows} row(s) — {check.counts.updated} to update, {check.counts.unchanged} unchanged{check.counts.not_found ? `, ${check.counts.not_found} not found` : ''}{check.counts.duplicate ? `, ${check.counts.duplicate} duplicate(s) skipped` : ''}. Nothing is saved until you press Import.</div>
        {check.warnings.map((w, i) => <div key={i} style={S.notice}>{w}</div>)}
        <div style={{ maxHeight: '46vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Row', 'Vendor / branch (file)', 'Line', 'Result', 'Fields'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{check.actions.map((a, i) => (
              <tr key={i}>
                <td style={S.td}>{a.row}</td>
                <td style={S.td}>{a.owner}<div style={S.small}>{a.branch}</div></td>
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
