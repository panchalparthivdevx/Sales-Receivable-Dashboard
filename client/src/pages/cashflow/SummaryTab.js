import React, { useMemo, useState } from 'react';
import { Plus, AlertTriangle, Pencil, Trash2 } from 'lucide-react';
import { S, Tag, dtm } from '../billbooking/ui';
import { cf, errMsg, inr, dmy, monthLabel, longMonth, columnsOf, columnLabel, isPeriod } from './cfApi';
import { C, Modal } from './cfUi';
import { stick, stickHead } from './inflow/inflowUi';

// ─── Cashflow Summary — the user's "Cashflow Summery.xlsx" (21 Dec 2026; server/cashflow/summaryRoutes.js) ───
// Inflow and outflow rows down the left; every month: Budget Amt. (A) | Actual Amt. (B) | Paid Amount (C) | Bal. (A) − (C) | Bal. (B) − (C).
// (A) is typed by hand for the whole company (earlier amounts kept with date and name); (B) and (C) come from the tabs — amount less TDS,
// so (B) − (C) is each tab's Outstanding. Filters: Branch (server) and Select Period — a month, quarter or half year shows its months and a
// total block (bank balances in the total: the opening of its first month).
// 22 Dec 2026: with All months, the months of the year before the opening month come first as one block, "Apr-26 to Oct-26 (Combined
// Months)" — (B) and (C) the tabs' block, the bank balance its opening (1 April), (A) typed for the block as a whole (plus any amount
// typed for a month inside it, listed under the figure).

const SUB = [['a', 'Budget Amt. (A)'], ['b', 'Actual Amt. (B)'], ['c', 'Paid Amount (C)'], ['ab', 'Bal. Amt. (A) − (C)'], ['bc', 'Bal. Amt. (B) − (C)']];
const FIELD = { a: 'Budget Amt. (A)', b: 'Actual Amt. (B)', c: 'Paid Amount (C)' };
const LABEL_W = 300, COL_W = 112;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Indian financial year: Q1 Apr–Jun … Q4 Jan–Mar; H1 Apr–Sep, H2 Oct–Mar
const fyStart = m => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5)); return mo >= 4 ? y : y - 1; };
const fyText = y => `FY ${y}-${String((y + 1) % 100).padStart(2, '0')}`;
const qOf = m => { const mo = Number(m.slice(5)); return mo >= 4 ? Math.floor((mo - 4) / 3) + 1 : 4; };
const hOf = m => (Number(m.slice(5)) >= 4 && Number(m.slice(5)) <= 9 ? 1 : 2);
const span = ms => `${MON[Number(ms[0].slice(5)) - 1]}${ms.length > 1 ? `–${MON[Number(ms[ms.length - 1].slice(5)) - 1]}` : ''} ${ms[ms.length - 1].slice(2, 4)}`;
function periodsOf(months, type) {
  if (type === 'month') return months.map(m => ({ key: m, label: monthLabel(m), months: [m] }));
  const groups = new Map();
  for (const m of months) {
    const k = type === 'quarter' ? `${fyStart(m)}-Q${qOf(m)}` : `${fyStart(m)}-H${hOf(m)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  const full = type === 'quarter' ? 3 : 6;
  return [...groups.entries()].map(([k, ms]) => ({ key: k, months: ms,
    label: `${k.slice(5)} ${fyText(Number(k.slice(0, 4)))} · ${span(ms)}${ms.length < full ? ` (${ms.length} of ${full} months in view)` : ''}` }));
}

/** A row over several months: amounts added up; a bank balance is the opening of the first month */
function periodCell(row, months) {
  const cs = months.map(m => row.cells[m]).filter(Boolean);
  if (row.src === 'bank') { const f = cs[0] || {}; return { a: f.a ?? null, b: f.b ?? null, c: f.c ?? null, ab: f.ab ?? null, bc: f.bc ?? null }; }
  const s = k => cs.reduce((t, c) => (c[k] === null || c[k] === undefined ? t : (t || 0) + c[k]), null);
  const a = s('a'), b = s('b'), c = s('c');
  return { a, b, c, ab: a === null ? null : a - (c || 0), bc: b === null ? null : b - (c || 0) };
}
const addUp = (cells, k) => cells.reduce((t, c) => (c[k] === null || c[k] === undefined ? t : (t || 0) + c[k]), null);
const sideTotal = cells => Object.fromEntries(SUB.map(([k]) => [k, addUp(cells, k)]));
const netOf = (i, o) => Object.fromEntries(SUB.map(([k]) => [k, i[k] === null && o[k] === null ? null : (i[k] || 0) - (o[k] || 0)]));

const fmt = v => (v === null || v === undefined ? '' : inr(v));
const neg = v => v !== null && v !== undefined && v < -0.5;

export default function SummaryTab({ view, rights, branch, setBranch, onTab, onAddInflow, onChanged }) {
  const [ptype, setPtype] = useState('all');
  const [pick, setPick] = useState('');
  const [edit, setEdit] = useState(null);         // { row, month, field }
  const [addOut, setAddOut] = useState(false);
  const [rename, setRename] = useState(null);     // row
  const canType = rights.plan && !branch;

  const periods = useMemo(() => (ptype === 'all' ? [] : periodsOf(view.months, ptype)), [view.months, ptype]);
  const period = periods.find(p => p.key === pick) || null;
  const shown = period ? period.months : ptype === 'all' ? columnsOf(view) : [];
  const totalBlock = period && period.months.length > 1 ? period : null;
  const rowsIn = view.rows.filter(r => r.side === 'in'), rowsOut = view.rows.filter(r => r.side === 'out');
  const blockTotals = useMemo(() => {
    if (!totalBlock) return null;
    const i = sideTotal(rowsIn.map(r => periodCell(r, totalBlock.months))), o = sideTotal(rowsOut.map(r => periodCell(r, totalBlock.months)));
    return { in: i, out: o, net: netOf(i, o) };
  }, [totalBlock, rowsIn, rowsOut]);

  const blocks = [...shown.map(m => ({ key: m, label: columnLabel(m), month: m, combined: isPeriod(m) })), ...(totalBlock ? [{ key: `total:${totalBlock.key}`, label: `Total · ${totalBlock.label}`, total: true }] : [])];
  const head = { ...S.th, ...C.num, minWidth: COL_W, maxWidth: COL_W, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const first = (k, b) => (k === 'a' ? { borderLeft: b.total ? '2px solid #A7C4BC' : '1px solid #DFE7E3' } : {});
  const td = { ...S.td, ...C.num, minWidth: COL_W, maxWidth: COL_W };

  const sourceText = r => {
    if (r.src === 'none') return r.pending ? `Budget only — the ${r.pending} tab is not built yet` : 'Budget only — no tab yet';
    if (r.src === 'custom') return 'Added here · (A), (B) and (C) typed';
    if (r.src === 'other') return 'Other Inflows · (C) typed here';
    return null;
  };
  const labelCell = (r, extra = {}) => (
    <td style={{ ...S.td, ...stick(0), minWidth: LABEL_W, maxWidth: LABEL_W, ...extra }}>
      <div style={{ fontWeight: 600, display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ flex: 1 }}>{r.label}</span>
        {r.src === 'custom' && rights.plan && <>
          <button type="button" aria-label={`Rename ${r.label}`} title="Rename" style={{ ...C.link, textDecoration: 'none', color: '#5D6C7B' }} onClick={() => setRename(r)}><Pencil size={12} /></button>
          <button type="button" aria-label={`Remove ${r.label}`} title="Remove this line" style={{ ...C.link, textDecoration: 'none', color: '#B91C1C' }} onClick={() => removeRow(r)}><Trash2 size={12} /></button>
        </>}
      </div>
      <div style={S.small}>
        {r.tab && r.src !== 'other' ? <button type="button" style={{ ...C.link, fontSize: '0.7rem', color: '#5D6C7B' }} onClick={() => onTab(r.tab)}>from {r.from}</button>
          : r.src === 'other' ? <button type="button" style={{ ...C.link, fontSize: '0.7rem', color: '#5D6C7B' }} onClick={() => onTab('others')}>{sourceText(r)}</button> : sourceText(r)}
      </div>
    </td>
  );

  const valueCell = (r, b, k) => {
    const c = b.total ? periodCell(r, totalBlock.months) : r.cells[b.month];
    const v = c[k];
    const style = { ...td, ...first(k, b), ...(neg(v) ? C.neg : {}), ...(b.total ? { background: '#FBFCFB', fontWeight: 600 } : {}) };
    const id = `${r.key}|${b.key}|${k}`;
    if (!b.total && ['a', 'b', 'c'].includes(k) && r.typed.includes(k)) {
      const set = (c.set || {})[k];
      const prev = set && set.earlier && set.earlier.length ? set.earlier[0] : null;
      const within = (c.within || {})[k] || [];     // a block's (A): amounts typed for months (or a block) inside it, added in
      return (
        <td key={k} style={style} data-cell={id}>
          {canType ? (
            <button type="button" aria-label={`${FIELD[k]} ${r.label} ${b.label}`} title={`Type the ${FIELD[k]} for ${longMonth(b.month)}`}
              style={{ ...C.link, ...(v === null ? { color: '#9BA8B0', textDecoration: 'none', fontSize: '0.72rem' } : {}), ...(neg(v) ? C.neg : {}) }}
              onClick={() => setEdit({ row: r, month: b.month, field: k })}>{v === null ? '+ add' : inr(v)}</button>
          ) : fmt(v)}
          {prev && <div style={{ fontSize: '0.66rem', color: '#9BA8B0', marginTop: 2 }} title={(set.earlier || []).map(e => `${e.amount === null ? '(cleared)' : inr(e.amount)} — ${e.by} ${dtm(e.at)}`).join('\n')} data-was="1">
            {prev.amount === null ? 'was cleared' : `was ${inr(prev.amount)}`} · changed {dmy(String(set.at || '').slice(0, 10))}
          </div>}
          {within.length > 0 && <div style={{ fontSize: '0.66rem', color: '#9BA8B0', marginTop: 2 }} data-within="1"
            title={within.map(w => `${monthLabel(w.key)}: ${inr(w.amount)}`).join('\n')}>
            incl. {within.length === 1 ? `${monthLabel(within[0].key)} ${inr(within[0].amount)}` : `${within.length} amounts typed inside it ${inr(within.reduce((t, w) => t + w.amount, 0))}`}
          </div>}
        </td>
      );
    }
    let flag = null;
    if (!b.total && r.src === 'bank' && c.incomplete) flag = <span title={`Incomplete — could not be read: ${(c.attention || []).join('; ')}`} style={{ color: '#B45309', marginRight: 4 }}><AlertTriangle size={11} style={{ verticalAlign: '-1px' }} /></span>;
    return <td key={k} style={style} data-cell={id}>{flag}{fmt(v)}</td>;
  };

  const totalRow = (label, cellsOf, extra, sub, key) => (
    <tr key={key} data-total={key} style={{ background: extra.background }}>
      <td style={{ ...S.td, ...stick(0, { background: extra.background }), minWidth: LABEL_W, fontWeight: 700, borderTop: extra.borderTop }}>{label}{sub && <div style={{ ...S.small, fontWeight: 400 }}>{sub}</div>}</td>
      {blocks.map(b => SUB.map(([k]) => {
        const c = cellsOf(b);
        return <td key={`${b.key}${k}`} style={{ ...td, ...first(k, b), fontWeight: 700, borderTop: extra.borderTop, ...(neg(c[k]) ? C.neg : {}) }} data-cell={`${key}|${b.key}|${k}`}>{fmt(c[k])}</td>;
      }))}
    </tr>
  );
  const sectionRow = (label, key) => (
    <tr key={key} data-section={key} style={{ background: '#F6FAF8' }}>
      <td style={{ ...S.td, ...stick(0, { background: '#F6FAF8' }), fontWeight: 700, color: '#1C4942', textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.04em' }}>{label}</td>
      <td colSpan={blocks.length * SUB.length} style={{ ...S.td, background: '#F6FAF8' }} />
    </tr>
  );
  const addRow = (text, onClick, key) => (
    <tr key={key}>
      <td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }}><button type="button" style={{ ...C.link, textDecoration: 'none', display: 'inline-flex', gap: 4, alignItems: 'center' }} onClick={onClick}><Plus size={12} /> {text}</button></td>
      <td colSpan={blocks.length * SUB.length} style={S.td} />
    </tr>
  );
  const rowTr = r => <tr key={r.key} data-row={r.key}>{labelCell(r)}{blocks.map(b => SUB.map(([k]) => valueCell(r, b, k)))}</tr>;

  async function removeRow(r) {
    if (!window.confirm(`Remove the line "${r.label}" from the Cashflow Summary? Its amounts are kept in the history but no longer shown.`)) return;
    try { await cf.summaryDelRow(r.id, view.company.id); onChanged(`"${r.label}" removed.`); } catch (e) { onChanged(null, errMsg(e)); }
  }

  const tIn = b => (b.total ? blockTotals.in : view.totals.in[b.month]);
  const tOut = b => (b.total ? blockTotals.out : view.totals.out[b.month]);
  const tNet = b => (b.total ? blockTotals.net : view.totals.net[b.month]);
  const asOf = view.as_of ? `as of ${dmy(view.as_of)}` : `as of today (${dmy(view.today)}), everything recorded in Zoho`;

  return (
    <div>
      <div style={S.card}>
        <div style={S.cardHead}>
          <div>
            <span style={S.cardTitle}>Cashflow Summary — {longMonth(view.prior && ptype === 'all' ? view.prior.from : view.months[0])} to {longMonth(view.months[view.months.length - 1])}{branch ? ` · ${branch}` : ''}</span>
            <div style={{ ...S.small, maxWidth: 980, lineHeight: 1.45 }}>
              Figures {asOf}. Actual (B) = the month's invoices / bills less TDS (and credit notes / vendor credits applied), so (B) − (C) is the Outstanding each tab shows; bills and invoices sit in the month of their date. Bank balances: the opening balance of each month begun (Zoho closing of the day before); Paid is 0 and both balance columns show the bank balance. Budget (A) is typed for the whole company — a changed amount keeps the earlier one with its date.
              {view.prior && <> The first block, {monthLabel(view.prior.key)} (Combined Months), is those months added up (bank balance: its opening on {dmy(view.bank_as_of?.[view.prior.key] || '')}); its Budget (A) is typed for the block as a whole.</>}
            </div>
          </div>
          {rights.plan && <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={S.btn} onClick={onAddInflow}><Plus size={12} /> Add Inflow</button>
            <button type="button" style={S.btn} onClick={() => setAddOut(true)}><Plus size={12} /> Add Outflow</button>
          </div>}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', padding: '0.6rem 1.1rem', borderBottom: '1px solid #F0F2F1' }}>
          <span style={{ ...S.label, alignSelf: 'center', marginBottom: 0 }}>Filter:</span>
          <label><span style={S.label}>Branch</span>
            <select aria-label="Branch" style={S.select} value={branch} onChange={e => setBranch(e.target.value)}>
              <option value="">All branches</option>{view.branches.map(x => <option key={x} value={x}>{x}</option>)}
            </select></label>
          <label><span style={S.label}>Select Period</span>
            <select aria-label="Select Period" style={S.select} value={ptype} onChange={e => { setPtype(e.target.value); setPick(''); }}>
              <option value="all">All months</option><option value="month">Month</option><option value="quarter">Quarter</option><option value="half">Half Year</option>
            </select></label>
          {ptype !== 'all' && <label><span style={S.label}>Select {ptype === 'month' ? 'Month' : ptype === 'quarter' ? 'Quarter' : 'Half Year'}</span>
            <select aria-label={`Select ${ptype === 'month' ? 'Month' : ptype === 'quarter' ? 'Quarter' : 'Half Year'}`} style={{ ...S.select, maxWidth: 440 }} value={pick} onChange={e => setPick(e.target.value)}>
              <option value="">— choose —</option>{periods.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select></label>}
          {view.prior && ptype !== 'all' && <span style={{ ...S.small, alignSelf: 'center' }}>{monthLabel(view.prior.key)} (Combined Months) shows with All months.</span>}
          {branch && <span style={{ ...S.small, color: '#92400E', alignSelf: 'center' }}>Branch chosen: Budget (A), bank balances and typed lines are for the whole company, so they show with All branches only.</span>}
        </div>
        <div style={{ overflow: 'auto', maxHeight: '74vh' }}>
          <table data-table="summary" style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead>
              <tr>
                <th rowSpan={2} style={{ ...S.th, ...stickHead(0, { zIndex: 5 }), minWidth: LABEL_W, verticalAlign: 'bottom' }}>Particulars</th>
                {blocks.map(b => <th key={b.key} colSpan={SUB.length} style={{ ...S.th, textAlign: 'center', borderLeft: b.total ? '2px solid #A7C4BC' : '1px solid #DFE7E3', background: b.total || b.combined ? '#EEF5F2' : '#F9F9F9', color: '#1C4942' }} data-block={b.key}>{b.label}</th>)}
              </tr>
              <tr>
                {blocks.map(b => SUB.map(([k, l]) => <th key={`${b.key}${k}`} style={{ ...head, ...first(k, b), top: 30 }}>{l}</th>))}
              </tr>
            </thead>
            <tbody>
              {sectionRow('Inflow Details', 'in')}
              {rowsIn.map(rowTr)}
              {rights.plan && addRow('Add Inflow (Other Inflows tab)', onAddInflow, 'add-in')}
              {totalRow('Total Inflow', tIn, { background: '#F6FAF8', borderTop: '2px solid #A7C4BC' }, 'Bank balances + receivables + other inflows', 'in')}
              {sectionRow('Outflow Details', 'out')}
              {rowsOut.map(rowTr)}
              {rights.plan && !branch && addRow('Add Outflow', () => setAddOut(true), 'add-out')}
              {totalRow('Total Outflow', tOut, { background: '#F6FAF8', borderTop: '2px solid #A7C4BC' }, null, 'out')}
              {totalRow('Net (Total Inflow − Total Outflow)', tNet, { background: '#EEF5F2', borderTop: '2px solid #1C4942' }, null, 'net')}
            </tbody>
          </table>
        </div>
        <Notices view={view} onTab={onTab} />
      </div>
      {edit && <CellEditor edit={edit} view={view} onClose={() => setEdit(null)} onSaved={msg => { setEdit(null); onChanged(msg); }} />}
      {addOut && <NameForm title="Add Outflow" hint="A line of its own at the end of the outflow rows; its Budget (A), Actual (B) and Paid (C) are typed month by month." label="Outflow name"
        placeholder="e.g. Office Furniture Payables" onClose={() => setAddOut(false)}
        save={name => cf.summaryAddRow({ company: view.company.id, name }).then(() => { setAddOut(false); onChanged(`"${name}" added to the outflow rows.`); })} />}
      {rename && <NameForm title={`Rename "${rename.label}"`} label="New name" initial={rename.label} onClose={() => setRename(null)}
        save={name => cf.summaryRenameRow(rename.id, { company: view.company.id, name }).then(() => { setRename(null); onChanged('Line renamed.'); })} />}
    </div>
  );
}

/** Type an amount; the earlier amounts are listed with who changed them and when */
function CellEditor({ edit, view, onClose, onSaved }) {
  const { row, month, field } = edit;
  const set = (row.cells[month].set || {})[field] || null;
  const [val, setVal] = useState(set && set.amount !== null ? String(set.amount) : '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(amount) {
    setBusy(true); setErr('');
    try {
      const r = await cf.summarySet({ company: view.company.id, row: row.key, month, field, amount });
      onSaved(r.changed ? `${FIELD[field]} for ${row.label}, ${monthLabel(month)}: ${amount === '' ? 'cleared' : inr(Number(String(amount).replace(/[₹,\s]/g, '')))}` : 'No change.');
    } catch (e) { setErr(errMsg(e)); setBusy(false); }
  }
  const history = set ? [{ amount: set.amount, by: set.by, at: set.at, now: true }, ...(set.earlier || [])] : [];
  const within = ((row.cells[month].within || {})[field]) || [];
  return (
    <Modal title={`${FIELD[field]} — ${row.label}`} sub={`${longMonth(month)}${isPeriod(month) ? ' (Combined Months) — one amount for the block' : ''} · for the whole company`} onClose={onClose}
      footer={<>
        {set && set.amount !== null && <button type="button" style={S.ghost} disabled={busy} onClick={() => save('')}>Clear</button>}
        <button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.primary} disabled={busy} onClick={() => save(val)}>Save</button>
      </>}>
      <label><span style={S.label}>Amount (₹)</span>
        <input autoFocus aria-label={`New ${FIELD[field]}`} style={{ ...S.input, width: 220 }} value={val} inputMode="decimal" placeholder="e.g. 1500000"
          onChange={e => setVal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(val); }} /></label>
      {err && <div style={{ ...S.error, marginTop: 8 }}>{err}</div>}
      {within.length > 0 && <div style={{ ...S.small, marginTop: 8 }} data-within-note="1">
        Also added to this block (typed for months inside it): {within.map(w => `${monthLabel(w.key)} ${inr(w.amount)}`).join(' · ')}.
      </div>}
      <div style={{ marginTop: 14 }}>
        <div style={S.label}>History</div>
        {!history.length && <div style={S.small}>Not typed before.</div>}
        {history.length > 0 && <table style={{ borderCollapse: 'collapse', width: '100%' }}><tbody>
          {history.map((h, i) => (
            <tr key={i} data-history={i}>
              <td style={{ ...S.td, ...C.num, width: 130, fontWeight: h.now ? 700 : 400 }}>{h.amount === null ? '(cleared)' : inr(h.amount)}</td>
              <td style={S.td}>{h.now ? <Tag tone="green">now</Tag> : 'earlier'}</td>
              <td style={S.td}>{h.by || '—'}</td>
              <td style={{ ...S.td, color: '#5D6C7B' }}>{h.at ? dtm(h.at) : ''}</td>
            </tr>
          ))}
        </tbody></table>}
      </div>
    </Modal>
  );
}

function NameForm({ title, hint, label, placeholder, initial = '', onClose, save }) {
  const [name, setName] = useState(initial);
  const [err, setErr] = useState('');
  const go = () => save(name.trim()).catch(e => setErr(errMsg(e)));
  return (
    <Modal title={title} sub={hint} onClose={onClose} footer={<><button type="button" style={S.ghost} onClick={onClose}>Cancel</button><button type="button" style={S.primary} onClick={go}>Save</button></>}>
      <label><span style={S.label}>{label}</span>
        <input autoFocus aria-label={label} style={{ ...S.input, width: '100%' }} value={name} placeholder={placeholder} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') go(); }} /></label>
      {err && <div style={{ ...S.error, marginTop: 8 }}>{err}</div>}
    </Modal>
  );
}

function Notices({ view, onTab }) {
  const n = view.notices;
  const items = [];
  for (const e of n.earlier) items.push(<button key={`e${e.row}`} type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onTab(e.tab)}><Tag tone="violet">{e.label}: {inr(e.out)} outstanding on {e.count} {e.row.startsWith('rec_') ? 'invoice' : 'bill'}(s) dated before {monthLabel(view.first_month || view.from)} — not in this format</Tag></button>);
  for (const e of n.mismatches) items.push(<button key={`m${e.row}`} type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onTab(e.tab)}><Tag tone="red">{e.label}: {e.count} {e.row.startsWith('rec_') ? 'invoice' : 'bill'}(s) differ from Zoho's balance</Tag></button>);
  for (const b of n.bank) items.push(<button key={`b${b.month}`} type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onTab('bank')}><Tag tone="amber">Bank balances at {dmy(b.as_of)} incomplete: {b.attention.join(', ')}</Tag></button>);
  if (n.invoices_waiting) items.push(<Tag key="iw" tone="amber">{n.invoices_waiting} invoice(s) still being read from Zoho</Tag>);
  if (n.bills_waiting) items.push(<Tag key="bw" tone="amber">{n.bills_waiting} bill(s) still being read from Zoho</Tag>);
  return (
    <div style={{ padding: '0.6rem 1.1rem', display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid #F0F2F1', alignItems: 'center' }}>
      {items.length ? items : <span style={S.small}>Bank balances complete, every invoice and bill agrees with Zoho's balance.</span>}
    </div>
  );
}
