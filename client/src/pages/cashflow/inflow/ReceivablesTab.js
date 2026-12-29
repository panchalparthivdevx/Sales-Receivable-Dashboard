import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Upload, Download, Search, Trash2 } from 'lucide-react';
import { S, Tag, Field, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, inr2, dmy, monthLabel, longMonth, columnsOf, columnLabel, isPeriod } from '../cfApi';
import { C, Modal } from '../cfUi';
import { InflowDrill, asOfText, stick, stickHead, budgetHow, diffOf } from './inflowUi';
import { ClientDrawer, AddClientModal, ImportDialog } from './ClientForms';
import { TermEditor, TERM_FIELDS, fmtTerm, itemText, timelineText } from './ContractEdit';

// ─── Client Receivables: the workbook's sheet — three sections; per client its item lines (one per Zoho item: Monthly Billing, Item
// Name, agreement dates, escalation, deposit — each changeable from a date), then per month the Monthly Billing worked out from them,
// the difference Monthly Billing less Basic Amount and the seven columns from Zoho ───

const BUDGET_LABEL = 'Monthly Billing/ Contract Amount/ Budgeted Amount';
const DIFF_LABEL = 'Difference — Monthly Billing less Basic Amount';
const SUB = [
  ['budget', BUDGET_LABEL], ['diff', DIFF_LABEL],
  ['basic', 'Basic Amount'], ['inv', 'Invoice Amt.'], ['tds', 'TDS'], ['rec', 'Receivable Amount'],
  ['dates', 'Payment Received Date'], ['received', 'Payment Received Amount'], ['out', 'Outstanding Amount'],
];
// 29 Dec 2026 (asked by the user): the combined months block (e.g. Apr-26 to Oct-26) has no Monthly Billing and no Difference column —
// only the Zoho columns. Every month after it keeps all nine.
const PERIOD_SUB = SUB.filter(([k]) => k !== 'budget' && k !== 'diff');
const subOf = m => (isPeriod(m) ? PERIOD_SUB : SUB);
const WIDTH = { monthly_amount: 118, item: 150, agreement_start: 92, agreement_end: 92, lockin_end: 92, escalation_date: 92, escalation_pct: 74, security_deposit: 104 };
const FIXED = TERM_FIELDS.map(([k, l, kind]) => [k, l, WIDTH[k], kind]);
// 29 Dec 2026: the six agreement fields and each month block can be compressed into one narrow column (and expanded again);
// Monthly Billing and Item Name always show. The choice is kept in this browser and applies to every section of the tab.
const LEAD = FIXED.filter(([k]) => k === 'monthly_amount' || k === 'item');
const TERMS = FIXED.filter(([k]) => k !== 'monthly_amount' && k !== 'item');
const TERMS_KEY = 'terms', TERMS_LABEL = 'Agreement details';
const FOLD_W = 84;
const TOTAL_FOLD = { borderTop: '2px solid #A7C4BC' };
const FOLD_STORE = 'cf.receivables.folded';
function loadFolded() {
  try { const a = JSON.parse(window.localStorage.getItem(FOLD_STORE) || '[]'); return new Set(Array.isArray(a) ? a.filter(x => typeof x === 'string') : []); }
  catch (_) { return new Set(); }
}
const W_BUDGET = 118;
const amountText = v => inr(Number(String(v).replace(/[₹,\s]/g, '')));
const base = c => ({ company: c.company, zoho_cname: c.zoho_cname, zoho_bname: c.zoho_bname });

/**
 * A hand-kept amount typed over in place: Enter or leaving the box saves, Escape cancels. The amount is selected when the box opens,
 * so typing replaces it (as in Excel) instead of adding digits to it.
 */
export function InlineAmount({ label, current, display, placeholder = '', canEdit, onSave, onError }) {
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

/**
 * A month's Monthly Billing of an item line (k; null = the client has no line yet — typing starts one); empty = worked out from the line.
 * The combined months (22 Dec 2026) show their months' amounts added up — not typed there (hover lists the months).
 */
function BudgetCell({ c, k, m, canEdit: canEditMonth, onSaved, onError }) {
  const canEdit = canEditMonth && !isPeriod(m);
  const b = k ? k.budget[m] : null;
  const many = c.contracts.length > 1;
  const how = [...budgetHow(b), ...(b && b.src === 'default' && canEdit ? ['Type to set this month\'s own amount.'] : [])].join('\n');
  const display = b ? <span style={b.src === 'default' ? { color: '#5D6C7B' } : { fontWeight: 600 }} title={how}>{inr(b.amount)}</span> : null;
  const own = k && k.by_month[m] !== undefined && k.by_month[m] !== null ? String(k.by_month[m]) : '';
  return <InlineAmount label={`Monthly Billing ${c.client}${many ? ` · ${itemText(k)}` : ''} ${longMonth(m)}`} current={own} display={display}
    placeholder={b && b.src === 'default' ? String(b.amount) : ''} canEdit={canEdit} onError={onError}
    onSave={async v => {
      if (k) await cf.saveContract(c.id, k.id, { ...base(c), by_month: { [m]: v === '' ? null : v } });
      else if (v !== '') await cf.addContract(c.id, { ...base(c), by_month: { [m]: v } });
      onSaved(`${c.client}${many ? ` · ${itemText(k)}` : ''}: Monthly Billing for ${monthLabel(m)} ${v === '' ? 'worked out from the contract again' : `set to ${amountText(v)}`}.`);
    }} />;
}

/** One field of an item line: the value in force today (and a coming change); click → change it (effective from a date) */
function TermCell({ c, k, field, label, kind, canEdit, onEdit }) {
  const v = k ? (field === 'item' ? k.item_name : k.now[field]) : '';
  const up = k && field !== 'item' && k.upcoming && Object.prototype.hasOwnProperty.call(k.upcoming.fields, field) ? k.upcoming : null;
  const text = field === 'item' ? (k ? itemText(k) : '') : fmtTerm(v, kind);
  const nameOnly = field === 'item' && k && k.item_name && !k.item_id;
  const body = <>
    {text ? <span style={field === 'monthly_amount' ? { fontWeight: 600 } : field === 'item' && !k.item_name ? { color: '#B45309' } : {}}>{text}</span> : (canEdit ? <span style={{ color: '#C9D3CE' }}>+ add</span> : '')}
    {nameOnly ? <div><Tag tone="amber" title="Not matched to a Zoho item — pick it to compare with the invoices">name only</Tag></div> : null}
    {up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields[field], kind) || '(cleared)'}</div> : null}
  </>;
  const title = k && field !== 'item' ? timelineText(k, field) : '';
  if (!canEdit) return <span title={title}>{body}</span>;
  return <button type="button" aria-label={`${label} ${c.client}${c.contracts.length > 1 && k ? ` · ${itemText(k)}` : ''}`} title={title || undefined}
    style={{ ...C.link, textDecoration: 'none', color: 'inherit', minWidth: 50, minHeight: 18, textAlign: kind === 'amount' || kind === 'pct' ? 'right' : 'left', display: 'block', width: '100%' }}
    onClick={() => onEdit({ client: c, contract: k, field })}>{body}</button>;
}

/** Removes an item line (e.g. one added twice by mistake) after a confirmation; its Monthly Billing and terms leave the report */
function RemoveLine({ c, k, onSaved, onError }) {
  const [busy, setBusy] = useState(false);
  async function remove() {
    const what = itemText(k);
    if (!window.confirm(`Remove the item line "${what}" of ${c.client}?\n\nIts Monthly Billing and agreement terms leave the report. The change stays in the client's history and the activity log.`)) return;
    setBusy(true);
    try { await cf.delContract(c.id, k.id, c.company); onSaved(`${c.client}: item line "${what}" removed.`); }
    catch (e) { onError(errMsg(e)); } finally { setBusy(false); }
  }
  return <button type="button" aria-label={`Remove line ${itemText(k)} ${c.client}`} title="Remove this item line" disabled={busy} onClick={remove}
    style={{ ...C.link, color: '#B91C1C', fontSize: '0.68rem', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}><Trash2 size={11} /> {busy ? 'Removing…' : 'Remove'}</button>;
}

const W_BRANCH = 170, W_CLIENT = 230, W_SUB = 98;
const H1 = 30;   // first heading row height (the month row) — the second heading row sticks below it

export default function ReceivablesTab({ view, meta, rights, filters, onChanged, onTab }) {
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState('');
  const [open, setOpen] = useState(null);     // client key
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [drill, setDrill] = useState(null);
  const [editing, setEditing] = useState(null);   // { client, contract, field }
  const [noting, setNoting] = useState(null);     // the Difference whose comment is open: { c, k, m, budget, basic, basicName, drill }
  const [err, setErr] = useState('');
  const [folded, setFolded] = useState(loadFolded);   // compressed column groups: 'terms' and month keys
  useEffect(() => { try { window.localStorage.setItem(FOLD_STORE, JSON.stringify([...folded])); } catch (_) { /* this browser's convenience only */ } }, [folded]);
  const onFold = key => setFolded(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const onFoldMany = keys => setFolded(s => (keys ? new Set([...s, ...keys]) : new Set()));   // compress these too / expand everything
  const M = columnsOf(view);       // the combined months before the opening month first (22 Dec 2026), then the months
  const allClients = useMemo(() => view.groups.flatMap(g => g.clients), [view]);
  const branches = useMemo(() => [...new Set(allClients.map(c => c.branch).filter(Boolean))].sort(), [allClients]);
  const filtering = !!(q.trim() || branch);
  const matchQ = c => !q.trim() || `${c.client} ${c.zoho_cname} ${c.branch} ${c.contracts.map(k => k.item_name).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase());
  const match = c => (!branch || c.branch === branch) && matchQ(c);
  // 29 Dec 2026: from the client's "Billed from N branches" list — open that branch's client and show its row in the table
  // (its branch opened, scrolled to, marked for a moment); a filter that would hide it is moved to it (branch) or cleared (search)
  const [reveal, setReveal] = useState(null);
  const goTo = c => {
    if (branch && c.branch !== branch) setBranch(c.branch || '');
    if (!matchQ(c)) setQ('');
    setOpen(c.key);
    setReveal({ key: c.key, at: Date.now() });
  };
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
  const pending = view.notices && view.notices.lines_pending;

  return (
    <div>
      <div style={{ ...S.card, padding: '0.55rem 0.9rem', display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label><span style={S.label}>Client</span>
          <span style={{ position: 'relative', display: 'inline-block' }}>
            <Search size={12} style={{ position: 'absolute', left: 7, top: 9, color: '#9BA8B0' }} />
            <input style={{ ...S.input, paddingLeft: 24, width: 200 }} value={q} placeholder="Name or item contains…" onChange={e => setQ(e.target.value)} />
          </span></label>
        <label><span style={S.label}>Branch</span>
          <select style={S.select} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All branches</option>{branches.map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        <span style={{ ...S.small, flex: 1, minWidth: 220 }}>Receivables {asOfText(view)}. Each client has an item line per Zoho item it is billed for: Monthly Billing, Item Name, agreement dates, escalation and deposit, kept here by hand{rights.plan ? ' — click a value to change it (from a date you choose, or as a correction), or download the client list, fill it in and import it' : ''}. Each month's Monthly Billing is worked out from them (pro-rata by days, rising by Escalation % from the Escalation Date and every 12 months after) unless a month has its own amount; next to it, the Difference: Monthly Billing less Basic Amount (on an item's own row, less that item's invoice lines){rights.plan ? ' — click a Difference to add a comment explaining it; the comment shows below the amount for everyone' : ' — a comment explaining it shows below the amount (click to read it)'}. The other monthly columns come from Zoho.{view.prior ? ` The first block, ${monthLabel(view.prior.key)} (Combined Months), adds those months' Zoho figures together; it has no Monthly Billing or Difference column.` : ''} Click a client for its details, a month figure for its invoices. Click a month's heading (or "{TERMS_LABEL}") to compress its columns into one narrow column, and again to expand them.</span>
        <button type="button" style={S.btn} disabled={downloading} onClick={downloadList} title="Every client and item as an Excel sheet with the hand-kept columns — fill it in and import it back"><Download size={12} /> {downloading ? 'Preparing…' : 'Download client list'}</button>
        {rights.plan && <button type="button" style={S.btn} onClick={() => setImporting(true)}><Upload size={12} /> Import from Excel</button>}
        {rights.plan && <button type="button" style={S.primary} onClick={() => setAdding(true)}><Plus size={13} /> Add New Client</button>}
      </div>
      {pending > 0 && <div style={S.notice}>{pending} invoice{pending === 1 ? ' is' : 's are'} still to be read again for {pending === 1 ? 'its' : 'their'} items — until then {pending === 1 ? 'it is' : 'they are'} not in the Difference of the item rows (the client rows already count {pending === 1 ? 'it' : 'them'}). The scheduled reading catches up by itself.</div>}

      {err && <div style={S.error}>{err} <button type="button" style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }} onClick={() => setErr('')}>✕</button></div>}
      {view.groups.map(g => {
        const rows = g.clients.filter(match);
        return <Section key={g.key} g={g} rows={rows} filtering={filtering} months={M} view={view} canEdit={rights.plan} folded={folded} onFold={onFold} onFoldMany={onFoldMany} reveal={reveal}
          onOpen={c => setOpen(c.key)} onDrill={setDrill} onEdit={setEditing} onNote={setNoting} onSaved={msg => { setErr(''); onChanged(msg); }} onError={setErr} />;
      })}

      {openClient && <ClientDrawer key={openClient.key} client={openClient} view={view} meta={meta} rights={rights} onClose={() => setOpen(null)} onChanged={onChanged} onDrill={setDrill} onEdit={setEditing} onGo={goTo} />}
      {adding && <AddClientModal meta={meta} company={company} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged('Client added.'); }} />}
      {importing && <ImportDialog meta={meta} company={company} onClose={() => setImporting(false)} onDone={msg => { setImporting(false); onChanged(msg); }} />}
      {noting && <DiffNoteModal note={noting} canEdit={rights.plan} onClose={() => setNoting(null)} onSaved={msg => { setNoting(null); setErr(''); onChanged(msg); }} />}
      {editing && <TermEditor edit={editing} onClose={() => setEditing(null)} onSaved={msg => { setEditing(null); setErr(''); onChanged(msg); }} />}
      <InflowDrill drill={drill} view={view} onClose={() => setDrill(null)} onTab={onTab} />
    </div>
  );
}

const NUM = ['basic', 'inv', 'tds', 'rec', 'received', 'out'];
/** Totals of some clients for a month: Monthly Billing and the Zoho columns, and the invoices behind them */
function sumRows(list, m) {
  const t = { budget: 0, basic: 0, inv: 0, tds: 0, rec: 0, received: 0, out: 0, n: 0, invoices: [] };
  for (const c of list) {
    const x = c.cells[m];
    if (x) { for (const k of NUM) t[k] += x[k] || 0; t.n += x.n; t.invoices.push(...x.invoices); }
    if (c.budget[m]) t.budget += c.budget[m].amount;
  }
  return t;
}
/** Totals of the hand-kept amount columns (contract amount, security deposit) over the item lines, as in force today */
const sumOf = (list, k) => list.reduce((s, c) => s + c.contracts.reduce((t, x) => t + (Number(x.now[k]) || 0), 0), 0);
const NO_BRANCH = '(no branch)';
const FLASH = { background: '#FFF3C4' };   // the row of a client just opened from another branch's list
const diffStyle = d => (d !== null && d < -0.5 ? C.neg : {});
/**
 * The Difference as a button showing the working. On a client or item row (note given: the month's comment, or null) a click opens
 * the comment (19 Dec 2026) and the comment shows below the amount; on a branch or total row (no note) a click shows the invoices.
 */
function DiffCell({ budget, basic, basicName = 'Basic Amount', note, canEdit, onClick }) {
  const d = diffOf(budget, basic);
  if (d === null && !note) return null;
  const rowCell = note !== undefined;
  const title = [d === null ? '' : `Monthly Billing ${inr2(budget || 0)} less ${basicName} ${inr2(basic || 0)} = ${inr2(d)}`,
    note ? `Comment: ${note.text}\n— ${note.by}, ${dtm(note.at)}` : '',
    rowCell ? (note ? (canEdit ? 'Click to read or change the comment' : 'Click to read the comment') : canEdit ? 'Click to add a comment' : 'Click for the working and the invoices') : 'Click to see the invoices'].filter(Boolean).join('\n');
  return <button type="button" data-diff-cell={rowCell ? '1' : undefined} style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit', ...(rowCell ? { display: 'block', width: '100%', textAlign: 'right' } : {}) }} onClick={onClick}
    title={title}>{d === null ? '' : inr(d)}{note ? <NoteText note={note} /> : null}</button>;
}
/** A comment below its Difference: up to three lines (the whole text on hover and in the comment box) */
function NoteText({ note }) {
  return <span data-diff-note="1" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', marginTop: 3, maxWidth: W_BUDGET, marginLeft: 'auto',
    fontSize: '0.66rem', lineHeight: 1.3, fontWeight: 400, color: '#5D6C7B', textAlign: 'left', whiteSpace: 'pre-line', wordBreak: 'break-word', borderLeft: '2px solid #A7C4BC', paddingLeft: 4 }}>{note.text}</span>;
}
const NOTE_MAX = 500;
/** The comment on one month's Difference of a client row (k null) or an item row: read it, or (Plan) add / change / remove it */
function DiffNoteModal({ note: n, canEdit, onClose, onSaved }) {
  const { c, k, m, budget, basic, basicName } = n;
  const cur = ((k ? k.diff_notes : c.diff_notes) || {})[m] || null;
  const [text, setText] = useState(cur ? cur.text : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const d = diffOf(budget, basic);
  const what = `${c.client}${k ? ` · ${itemText(k)}` : ''}`;
  async function save(t) {
    setBusy(true); setErr('');
    try { await cf.saveDiffNote(c.id, { ...base(c), month: m, contract: k ? k.id : undefined, text: t }); onSaved(`${what}: comment on the ${monthLabel(m)} Difference ${t.trim() ? 'saved' : 'removed'}.`); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  const changed = text.trim() !== (cur ? cur.text : '');
  return (
    <Modal title={`Difference — ${longMonth(m)}`} sub={`${what}${c.branch ? ` — ${c.branch}` : ''}`} onClose={onClose}
      footer={<>
        <button type="button" style={{ ...S.ghost, marginRight: 'auto' }} onClick={() => { onClose(); n.drill(); }}>Show the invoices</button>
        {canEdit && cur && <button type="button" style={{ ...S.ghost, color: '#B91C1C' }} disabled={busy} onClick={() => { if (window.confirm('Remove this comment? It stays in the client\'s history.')) save(''); }}>Remove comment</button>}
        <button type="button" style={S.ghost} onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
        {canEdit && <button type="button" style={S.primary} disabled={busy || !changed || !text.trim() || text.trim().length > NOTE_MAX} onClick={() => save(text)}>{busy ? 'Saving…' : 'Save comment'}</button>}
      </>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ fontSize: '0.8rem', marginBottom: 10 }} data-diff-working="1">Monthly Billing <b>{inr2(budget || 0)}</b> less {basicName} <b>{inr2(basic || 0)}</b> = <b style={d !== null && d < -0.5 ? { color: '#B91C1C' } : {}}>{inr2(d || 0)}</b></div>
      {canEdit ? (
        <Field label="Comment — shown below the Difference for everyone who opens Client Receivables">
          <textarea aria-label="Comment on the Difference" autoFocus rows={4} maxLength={NOTE_MAX + 50} style={{ ...S.input, width: '100%', resize: 'vertical', fontFamily: 'inherit' }} value={text}
            placeholder="e.g. Extra seats billed for Nov only; credit note to follow" onChange={e => setText(e.target.value)} />
          <div style={{ ...S.small, textAlign: 'right', color: text.trim().length > NOTE_MAX ? '#B91C1C' : undefined }}>{text.trim().length}/{NOTE_MAX}</div>
        </Field>
      ) : cur ? <div style={{ whiteSpace: 'pre-line', fontSize: '0.82rem', borderLeft: '2px solid #A7C4BC', paddingLeft: 8 }}>{cur.text}</div> : <div style={S.small}>No comment for this month.</div>}
      {cur && <div style={{ ...S.small, marginTop: 4 }}>— {cur.by}, {dtm(cur.at)}</div>}
      {cur && cur.earlier && cur.earlier.length > 0 && <details style={{ marginTop: 8, fontSize: '0.74rem' }}><summary>Earlier comments ({cur.earlier.length})</summary>
        {cur.earlier.map((e, i) => <div key={i} style={{ marginTop: 4 }}><div style={{ whiteSpace: 'pre-line' }}>{e.text}</div><div style={S.small}>— {e.by}, {dtm(e.at)}</div></div>)}</details>}
    </Modal>
  );
}

function Section({ g, rows, filtering, months, view, canEdit, folded, onFold, onFoldMany, reveal, onOpen, onDrill, onEdit, onNote, onSaved, onError }) {
  const [collapsed, setCollapsed] = useState(false);
  const boxRef = useRef(null);
  const [flash, setFlash] = useState(null);       // the client row just opened from another branch: { key, at }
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
  // a client opened from another branch's list: if it is in this section, open the section and its branch, then mark the row
  useEffect(() => {
    const hit = reveal && rows.find(c => c.key === reveal.key);
    if (!hit) return;
    const b = hit.branch || NO_BRANCH;
    setCollapsed(false);
    setOpenB(s => (s.has(b) ? s : new Set([...s, b])));
    setFlash(reveal);
  }, [reveal]); // eslint-disable-line react-hooks/exhaustive-deps
  // … and once it is drawn, bring it to the middle of the table and of the screen (the table and the page scroll as needed); its
  // client-name cell is the one scrolled to — it stays put sideways, so the months in view stay in view. The mark goes after a few seconds.
  useEffect(() => {
    if (!flash) return undefined;
    const box = boxRef.current;
    const tr = box && [...box.querySelectorAll('tr[data-client-row]')].find(x => x.dataset.clientRow === flash.key);
    if (tr) (tr.cells[1] || tr).scrollIntoView({ block: 'center', inline: 'nearest' });
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);
  const toggle = b => setOpenB(s => { const n = new Set(s); if (n.has(b)) n.delete(b); else n.add(b); return n; });
  // the all-branches total: the group's own totals (= the summary row) unless a filter is on
  const tot = m => (filtering ? sumRows(rows, m) : g.totals[m]);
  const th = { ...S.th, whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom' };
  const multi = view.statuses && Object.keys(view.statuses).length > 1;
  const allOpen = branches.length > 0 && branches.every(([b]) => openB.has(b));
  const BR = { background: '#F3F7F5' };
  const IT = { background: '#FCFDFD' };
  const fixedTd = (kind, w, extra = {}) => ({ ...S.td, minWidth: w, ...(kind === 'amount' || kind === 'pct' ? C.num : {}), ...extra });
  const addItem = c => (canEdit ? <button type="button" style={{ ...C.link, fontSize: '0.68rem', display: 'block', marginTop: 2 }} onClick={() => onEdit({ client: c, contract: null, field: 'item' })}>+ item</button> : null);
  // compressed column groups: a compressed group is one narrow empty column whose heading expands it again
  const termsFolded = folded.has(TERMS_KEY);
  const anyFolded = termsFolded || months.some(m => folded.has(m));
  const groupName = key => (key === TERMS_KEY ? TERMS_LABEL : columnLabel(key));
  const foldBtn = key => {
    const f = folded.has(key), name = groupName(key);
    return <button type="button" data-fold={key} aria-expanded={!f} aria-label={`${f ? 'Expand' : 'Compress'} ${name}`}
      title={f ? `Expand ${name}` : `Compress ${name} into one narrow column (click again to expand)`}
      style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit', textAlign: 'left', textTransform: 'inherit', letterSpacing: 'inherit', fontSize: 'inherit' }}
      onClick={() => onFold(key)}>{f ? '▸' : '▾'} {name}</button>;
  };
  const band = key => ({ ...th, textAlign: 'left', paddingLeft: 12, background: '#EEF5F1', color: '#1C4942', fontSize: '0.74rem', ...(key === TERMS_KEY ? {} : { borderLeft: '2px solid #DFE7E3' }) });
  const foldTh = key => <th key={`fold-${key}`} rowSpan={2} data-col={key} data-folded-head={key} style={{ ...band(key), minWidth: FOLD_W, maxWidth: FOLD_W, paddingLeft: 8, whiteSpace: 'normal', verticalAlign: 'top', fontSize: '0.64rem' }}>{foldBtn(key)}</th>;
  const foldTd = (key, extra = {}) => <td key={`fold-${key}`} data-folded={key} title={`${groupName(key)} is compressed — click its heading to expand it`}
    style={{ ...S.td, minWidth: FOLD_W, maxWidth: FOLD_W, ...(key === TERMS_KEY ? {} : { borderLeft: '2px solid #DFE7E3' }), ...extra }} />;
  const fixedRow = (fn, extra) => [...LEAD.map(c => fn(c)), ...(termsFolded ? [foldTd(TERMS_KEY, extra)] : TERMS.map(c => fn(c)))];
  const monthRow = (m, fn, extra) => (folded.has(m) ? [foldTd(m, extra)] : fn());
  const colCount = LEAD.length + (termsFolded ? 1 : TERMS.length) + months.reduce((s, m) => s + (folded.has(m) ? 1 : subOf(m).length), 0);
  return (
    <div style={S.card}>
      <div style={{ ...S.cardHead, padding: '0.6rem 1rem' }}>
        <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 700, fontSize: '0.9rem', color: '#18191B' }} onClick={() => setCollapsed(x => !x)}>{collapsed ? '▸' : '▾'} {g.label}</button>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={S.small}>{branches.length} branch{branches.length === 1 ? '' : 'es'} · {rows.length} client{rows.length === 1 ? '' : 's'}{filtering ? ` shown of ${g.clients.length}` : ''}</span>
          {!collapsed && branches.length > 0 && <button type="button" style={{ ...S.ghost, padding: '0.2rem 0.55rem', fontSize: '0.72rem' }} onClick={() => setOpenB(allOpen ? new Set() : new Set(branches.map(([b]) => b)))}>{allOpen ? 'Collapse all branches' : 'Expand all branches'}</button>}
          {!collapsed && <button type="button" data-fold-all={anyFolded ? 'expand' : 'compress'} style={{ ...S.ghost, padding: '0.2rem 0.55rem', fontSize: '0.72rem' }}
            title={anyFolded ? 'Show every column again (in every section of this tab)' : 'Compress every month block into a narrow column — then expand only the ones you need (in every section of this tab)'}
            onClick={() => onFoldMany(anyFolded ? null : months)}>{anyFolded ? 'Expand all columns' : 'Compress all months'}</button>}
        </span>
      </div>
      {!collapsed && (
        <div ref={boxRef} style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr style={{ height: H1 }}>
                <th rowSpan={2} style={{ ...th, ...stickHead(0), minWidth: W_BRANCH, maxWidth: W_BRANCH }}>Branch Name</th>
                <th rowSpan={2} style={{ ...th, ...stickHead(W_BRANCH, { borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>Client Name</th>
                {LEAD.map(([k, l, w, kind]) => <th key={k} rowSpan={2} style={{ ...th, minWidth: w, maxWidth: w, ...(kind === 'amount' ? C.num : {}), whiteSpace: 'normal', background: '#F3F7F5', fontSize: '0.62rem' }}>{l}</th>)}
                {termsFolded ? foldTh(TERMS_KEY) : <th colSpan={TERMS.length} data-col={TERMS_KEY} style={band(TERMS_KEY)}>{foldBtn(TERMS_KEY)}</th>}
                {months.map(m => (folded.has(m) ? foldTh(m) : <th key={m} colSpan={subOf(m).length} data-col={m} style={band(m)}>{foldBtn(m)}</th>))}
              </tr>
              <tr>
                {!termsFolded && TERMS.map(([k, l, w, kind]) => <th key={k} style={{ ...th, top: H1, minWidth: w, maxWidth: w, ...(kind === 'amount' ? C.num : {}), whiteSpace: 'normal' }}>{l}</th>)}
                {months.filter(m => !folded.has(m)).flatMap(m => subOf(m).map(([k, l], i) => (
                  <th key={`${m}-${k}`} style={{ ...th, top: H1, minWidth: k === 'budget' || k === 'diff' ? W_BUDGET : W_SUB, maxWidth: (k === 'budget' || k === 'diff' ? W_BUDGET : W_SUB) + 10, ...(k !== 'dates' ? C.num : {}), whiteSpace: 'normal', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), ...(k === 'budget' || k === 'diff' ? { background: '#F3F7F5' } : {}), fontSize: '0.62rem' }}>{l}</th>
                )))}
              </tr>
            </thead>
            <tbody>
              {!rows.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }} colSpan={2}>No clients{filtering ? ' match the filter' : ' in this group yet'}.</td><td style={S.td} colSpan={colCount} /></tr>}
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
                      {fixedRow(([k, , , kind]) => { const s = kind === 'amount' ? sumOf(list, k) : 0; return <td key={k} style={{ ...S.td, ...C.num, fontWeight: 600 }}>{s ? inr(s) : ''}</td>; })}
                      {months.flatMap(m => monthRow(m, () => {
                        const t = sumRows(list, m);
                        return subOf(m).map(([k], i) => {
                          const st = { ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 600, ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) };
                          if (k === 'dates') return <td key={`${m}-${k}`} style={st} />;
                          const v = t[k];
                          if (k === 'budget') return <td key={`${m}-${k}`} style={st}>{v ? inr(v) : ''}</td>;
                          const showAll = () => onDrill({ kind: 'list', month: m, title: `${b} — ${g.label}`, keys: t.invoices });
                          if (k === 'diff') return <td key={`${m}-${k}`} style={{ ...st, ...diffStyle(diffOf(t.budget, t.basic)) }}><DiffCell budget={t.budget} basic={t.basic} onClick={showAll} /></td>;
                          if (!t.n) return <td key={`${m}-${k}`} style={st} />;
                          return <td key={`${m}-${k}`} style={{ ...st, ...(v < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} title={`${t.n} invoice(s) of ${b} — show them`}
                            onClick={showAll}>{inr(v)}</button></td>;
                        });
                      }))}
                    </tr>
                    {isOpen && list.map(c => {
                      const n = c.contracts.length, one = n <= 1 ? (c.contracts[0] || null) : null;
                      const hl = flash && flash.key === c.key ? FLASH : null;
                      return (
                        <React.Fragment key={c.key}>
                          <tr data-client-row={c.key} data-flash={hl ? '1' : undefined} style={hl || undefined}>
                            <td style={{ ...S.td, ...stick(0, hl || {}), minWidth: W_BRANCH, maxWidth: W_BRANCH, paddingLeft: '1.4rem', color: '#9BA8B0', fontSize: '0.72rem' }}>{c.branch || '—'}{multi ? <div style={S.small}>{c.company_name}</div> : null}</td>
                            <td style={{ ...S.td, ...stick(W_BRANCH, { ...(hl || {}), borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT }}>
                              <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600, textAlign: 'left' }} onClick={() => onOpen(c)} title="Open the client's details">{c.client}</button>
                              <div>
                                {!c.links.length && <Tag tone="amber" title="Not linked to a Zoho customer: no invoices can come in until it is linked">not linked to Zoho</Tag>}
                                {c.name_corrected && <Tag tone="grey" title={`Zoho: ${c.zoho_cname || '—'}${c.zoho_bname ? ` @ ${c.zoho_bname}` : ''}`}>name corrected</Tag>}
                                {c.group_set_by === 'auto' && c.group === 'intercompany' && <Tag tone="blue" title="Put in Inter Company because the name matches a group company — change it in the client's details">auto</Tag>}
                                {c.links.length > 1 && <Tag tone="violet">{c.links.length} Zoho links</Tag>}
                              </div>
                            </td>
                            {fixedRow(([k, l, w, kind]) => {
                              if (n <= 1) return <td key={k} style={fixedTd(kind, w, k === 'monthly_amount' || k === 'item' ? { background: '#FBFDFC' } : {})}><TermCell c={c} k={one} field={k} label={l} kind={kind} canEdit={canEdit} onEdit={onEdit} />{k === 'item' && one ? addItem(c) : null}{k === 'item' && one && canEdit ? <RemoveLine c={c} k={one} onSaved={onSaved} onError={onError} /> : null}</td>;
                              if (k === 'item') return <td key={k} style={fixedTd(kind, w, { background: '#FBFDFC' })}><span style={{ fontWeight: 600 }}>{n} items</span><div style={S.small}>lines below</div>{addItem(c)}</td>;
                              const s = kind === 'amount' ? sumOf([c], k) : 0;
                              return <td key={k} style={fixedTd(kind, w, k === 'monthly_amount' ? { background: '#FBFDFC', fontWeight: 600 } : {})} title={kind === 'amount' ? 'All item lines, as in force today' : undefined}>{s ? inr(s) : ''}</td>;
                            })}
                            {months.flatMap(m => monthRow(m, () => {
                              const x = c.cells[m];
                              return subOf(m).map(([k], i) => {
                                const st = { ...S.td, minWidth: W_SUB, ...(k !== 'dates' ? C.num : {}), ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}), ...(k === 'out' ? { fontWeight: 600 } : {}) };
                                if (k === 'budget') {
                                  const bst = { ...st, minWidth: W_BUDGET, background: '#FBFDFC' };
                                  if (n <= 1) return <td key={`${m}-${k}`} style={bst}><BudgetCell c={c} k={one} m={m} canEdit={canEdit} onSaved={onSaved} onError={onError} /></td>;
                                  const bb = c.budget[m];
                                  return <td key={`${m}-${k}`} style={{ ...bst, fontWeight: 600 }} title={`All ${n} item lines (each below)`}>{bb ? inr(bb.amount) : ''}</td>;
                                }
                                const openIt = () => onDrill({ kind: 'client', client: c, month: m });
                                if (k === 'diff') {
                                  const bb = c.budget[m] ? c.budget[m].amount : 0, ba = x ? x.basic : 0;
                                  const note = (c.diff_notes || {})[m] || null;
                                  return <td key={`${m}-${k}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC', ...diffStyle(diffOf(bb, ba)) }}><DiffCell budget={bb} basic={ba} note={note} canEdit={canEdit}
                                    onClick={() => onNote({ c, k: null, m, budget: bb, basic: ba, basicName: 'Basic Amount', drill: openIt })} /></td>;
                                }
                                if (!x) return <td key={`${m}-${k}`} style={st} />;
                                if (k === 'dates') return <td key={`${m}-${k}`} style={st} title={x.dates.map(dmy).join(', ')}>{x.dates.length ? <button type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={openIt}>{dmy(x.dates[0])}{x.dates.length > 1 ? <span style={S.small}> +{x.dates.length - 1}</span> : null}</button> : ''}</td>;
                                const v = x[k];
                                return <td key={`${m}-${k}`} style={{ ...st, ...(v < -0.5 ? C.neg : {}) }}><button type="button" style={{ ...C.link, textDecoration: 'none', color: 'inherit', fontWeight: 'inherit' }} onClick={openIt} title={`${x.n} invoice(s) — show them`}>{inr(v)}</button>{k === 'out' && x.credits > 0.5 ? <div style={S.small}>after CN {inr(x.credits)}</div> : null}</td>;
                              });
                            }))}
                          </tr>
                          {n > 1 && c.contracts.map(k => (
                            <tr key={`${c.key}-${k.id}`} data-item-row={`${c.key}|${k.item_name}`} style={IT}>
                              <td style={{ ...S.td, ...stick(0, IT), minWidth: W_BRANCH, maxWidth: W_BRANCH }} />
                              <td style={{ ...S.td, ...stick(W_BRANCH, { ...IT, borderRight: '2px solid #DFE7E3' }), minWidth: W_CLIENT, maxWidth: W_CLIENT, paddingLeft: '1.2rem', fontSize: '0.74rem', color: '#5D6C7B' }}>
                                <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}><span>↳ {itemText(k)}</span>{canEdit && <RemoveLine c={c} k={k} onSaved={onSaved} onError={onError} />}</span>
                              </td>
                              {fixedRow(([f, l, w, kind]) => <td key={f} style={fixedTd(kind, w, f === 'monthly_amount' || f === 'item' ? { background: '#FBFDFC' } : {})}><TermCell c={c} k={k} field={f} label={l} kind={kind} canEdit={canEdit} onEdit={onEdit} /></td>)}
                              {months.flatMap(m => monthRow(m, () => subOf(m).map(([s], i) => {
                                const st = { ...S.td, minWidth: W_SUB, ...(s !== 'dates' ? C.num : {}), ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) };
                                if (s === 'budget') return <td key={`${m}-${s}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC' }}><BudgetCell c={c} k={k} m={m} canEdit={canEdit} onSaved={onSaved} onError={onError} /></td>;
                                if (s === 'diff') {
                                  // an item's own row has no Basic Amount column: its Basic Amount is the item's invoice lines (before tax)
                                  const kc = k.cells[m], bb = k.budget[m] ? k.budget[m].amount : 0, ba = kc ? kc.amt : 0;
                                  const basicName = `Basic Amount of the ${itemText(k)} invoice lines`;
                                  const drillIt = () => (kc ? onDrill({ kind: 'list', title: `${c.client} — ${itemText(k)}`, keys: kc.invoices }) : onDrill({ kind: 'client', client: c, month: m }));
                                  return <td key={`${m}-${s}`} style={{ ...st, minWidth: W_BUDGET, background: '#FBFDFC', ...diffStyle(diffOf(bb, ba)) }}><DiffCell budget={bb} basic={ba} basicName={basicName} note={(k.diff_notes || {})[m] || null} canEdit={canEdit}
                                    onClick={() => onNote({ c, k, m, budget: bb, basic: ba, basicName, drill: drillIt })} /></td>;
                                }
                                return <td key={`${m}-${s}`} style={st} />;
                              })))}
                            </tr>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                );
              })}
              <tr data-total-row="1" style={C.groupRow}>
                <td style={{ ...S.td, ...stick(0, { background: '#E6F0EB' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }} colSpan={1}>{filtering ? 'Filtered total' : 'Total — all branches'}</td>
                <td style={{ ...S.td, ...stick(W_BRANCH, { background: '#E6F0EB', borderRight: '2px solid #DFE7E3' }), fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{g.label}</td>
                {fixedRow(([k, , , kind]) => <td key={k} style={{ ...S.td, ...C.num, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}>{kind === 'amount' ? inr(sumOf(rows, k)) : ''}</td>, TOTAL_FOLD)}
                {months.flatMap(m => monthRow(m, () => { const t = tot(m) || {}; return subOf(m).map(([k], i) => <td key={`${m}-${k}`} style={{ ...S.td, ...(k !== 'dates' ? C.num : {}), fontWeight: 700, borderTop: '2px solid #A7C4BC', ...(i === 0 ? { borderLeft: '2px solid #DFE7E3' } : {}) }}>{k === 'dates' ? '' : k === 'diff' ? <span style={diffStyle(diffOf(t.budget, t.basic))} title={`Monthly Billing ${inr2(t.budget || 0)} less Basic Amount ${inr2(t.basic || 0)}`}>{inr(diffOf(t.budget, t.basic) || 0)}</span> : (k === 'out' && !filtering ? <button type="button" style={{ ...C.link, fontWeight: 700 }} onClick={() => onDrill({ kind: 'group', group: g.key, month: m })} title="The figure in the Cashflow Summary">{inr(t[k] || 0)}</button> : inr(t[k] || 0))}</td>); }, TOTAL_FOLD))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
