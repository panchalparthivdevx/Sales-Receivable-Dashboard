import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Pencil } from 'lucide-react';
import { S, Field, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, monthLabel, longMonth } from '../cfApi';
import { C, Modal } from '../cfUi';
import { stick, stickHead } from './inflowUi';

// ─── Other Inflows: lines the team adds (a meaningful name, amounts in one or more months) — each is its own row in the summary ───

const parse = v => { const s = String(v ?? '').replace(/[₹,\s]/g, ''); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : NaN; };

export default function OtherInflowsTab({ view, meta, rights, filters, onChanged, addOpen, setAddOpen }) {
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(null);
  const M = view.months;
  const multi = Object.keys(view.statuses || {}).length > 1;
  const company = filters.company === 'all' ? null : filters.company;

  async function saveCell(o, m, raw) {
    const v = parse(raw);
    const cur = o.amounts[m] ?? null;
    if (Number.isNaN(v) || (v !== null && v < 0)) { setErr(`"${raw}" is not an amount`); return; }
    if ((v || null) === (cur || null)) return;
    setErr('');
    try { await cf.saveOther(o.id, { company: o.company, amounts: { [m]: v || null } }); onChanged(`${o.name}: ${monthLabel(m)} ${v ? inr(v) : 'cleared'} — the summary is updated.`); }
    catch (e) { setErr(errMsg(e)); }
  }
  async function remove(o) {
    if (!window.confirm(`Remove "${o.name}" and its amounts from the cash flow?`)) return;
    try { await cf.delOther(o.id, o.company); onChanged('Inflow line removed.'); } catch (e) { setErr(errMsg(e)); }
  }

  return (
    <div>
      {err && <div style={S.error}>{err}</div>}
      <div style={S.card}>
        <div style={S.cardHead}>
          <div><span style={S.cardTitle}>Other Inflows</span><div style={S.small}>Each line is its own row under "Other Inflows" in the Cashflow Summary and adds exactly its amount to that month's Total Inflow. {rights.plan ? 'Type an amount in a month and leave the box to save it; clear it to remove it.' : ''}</div></div>
          {rights.plan && <button type="button" style={S.primary} onClick={() => setAddOpen(true)}><Plus size={13} /> Add Inflow</button>}
        </div>
        <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead><tr>
              <th style={{ ...S.th, ...stickHead(0), minWidth: 260 }}>Inflow</th>
              {M.map(m => <th key={m} style={{ ...S.th, ...C.num, minWidth: 108 }}>{monthLabel(m)}</th>)}
              <th style={{ ...S.th, ...C.num, minWidth: 110, borderLeft: '2px solid #DFE7E3' }}>Total</th>
              <th style={{ ...S.th, minWidth: 80 }} />
            </tr></thead>
            <tbody>
              {!view.others.length && <tr><td style={{ ...S.td, ...stick(0), color: '#9BA8B0' }}>No other inflows yet.</td><td style={S.td} colSpan={M.length + 2} /></tr>}
              {view.others.map(o => (
                <tr key={o.key}>
                  <td style={{ ...S.td, ...stick(0), minWidth: 260 }}>
                    <b>{o.name}</b>{multi ? <div style={S.small}>{o.company_name}</div> : null}
                    {o.notes && <div style={S.small}>{o.notes}</div>}
                    {o.outside.length > 0 && <div style={{ ...S.small, color: '#B45309' }}>Also {o.outside.map(x => `${monthLabel(x.month)} ${inr(x.amount)}`).join(', ')} (outside the months shown)</div>}
                    <div style={S.small}>by {o.updated_by || o.created_by}{o.updated_at || o.created_at ? ` · ${dtm(o.updated_at || o.created_at)}` : ''}</div>
                  </td>
                  {M.map(m => (
                    <td key={m} style={{ ...S.td, ...C.num, minWidth: 108 }}>
                      {rights.plan ? <AmountCell value={o.amounts[m]} onSave={raw => saveCell(o, m, raw)} label={`${o.name} ${longMonth(m)}`} /> : (o.amounts[m] ? inr(o.amounts[m]) : '')}
                    </td>
                  ))}
                  <td style={{ ...S.td, ...C.num, fontWeight: 700, borderLeft: '2px solid #DFE7E3' }}>{inr(o.total)}</td>
                  <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                    {rights.plan && <button type="button" title="Rename / notes" aria-label="Rename" style={{ ...S.ghost, padding: '0.15rem 0.4rem' }} onClick={() => setEditing(o)}><Pencil size={12} /></button>}{' '}
                    {rights.plan && <button type="button" title="Remove" aria-label="Remove" style={{ ...S.ghost, padding: '0.15rem 0.4rem' }} onClick={() => remove(o)}><Trash2 size={12} /></button>}
                  </td>
                </tr>
              ))}
              {view.others.length > 0 && (
                <tr style={C.groupRow}>
                  <td style={{ ...S.td, ...stick(0, { background: '#F6FAF8' }), fontWeight: 700 }}>Total other inflows</td>
                  {M.map(m => <td key={m} style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr(view.summary.others_total.cells[m])}</td>)}
                  <td style={{ ...S.td, ...C.num, fontWeight: 700, borderLeft: '2px solid #DFE7E3' }}>{inr(view.summary.others_total.total)}</td><td style={S.td} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {addOpen && <OtherForm meta={meta} company={company} months={M} onClose={() => setAddOpen(false)} onSaved={msg => { setAddOpen(false); onChanged(msg); }} />}
      {editing && <OtherForm meta={meta} edit={editing} months={M} onClose={() => setEditing(null)} onSaved={msg => { setEditing(null); onChanged(msg); }} />}
    </div>
  );
}

function AmountCell({ value, onSave, label }) {
  const [v, setV] = useState(value ? String(value) : '');
  useEffect(() => { setV(value ? String(value) : ''); }, [value]);
  return <input aria-label={label} inputMode="decimal" style={{ ...S.input, width: 96, textAlign: 'right' }} value={v} placeholder="—"
    onChange={e => setV(e.target.value)} onBlur={() => onSave(v)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(value ? String(value) : ''); } }} />;
}

/** Add an inflow line (name, months and amounts), or rename / change the notes of one */
function OtherForm({ meta, company, months, edit, onClose, onSaved }) {
  const [co, setCo] = useState(edit ? edit.company : company || meta.companies[0].id);
  const [name, setName] = useState(edit ? edit.name : '');
  const [notes, setNotes] = useState(edit ? edit.notes : '');
  const [lines, setLines] = useState([{ month: months[0], amount: '' }]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true); setErr('');
    try {
      if (edit) { await cf.saveOther(edit.id, { company: edit.company, name, notes }); onSaved('Inflow line saved.'); return; }
      const amounts = {};
      for (const l of lines) {
        const v = parse(l.amount);
        if (v === null) continue;
        if (Number.isNaN(v) || v < 0) throw new Error(`"${l.amount}" is not an amount`);
        if (!/^\d{4}-\d{2}$/.test(l.month)) throw new Error('Choose the month of each amount');
        amounts[l.month] = (amounts[l.month] || 0) + v;
      }
      await cf.addOther({ company: co, name, notes, amounts });
      onSaved(`"${name}" added${Object.keys(amounts).length ? ` — ${Object.entries(amounts).map(([m, a]) => `${monthLabel(m)} ${inr(a)}`).join(', ')}` : ''}.`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={edit ? 'Rename inflow line' : 'Add Inflow'} sub={edit ? 'Amounts are changed in the table.' : 'A future inflow the books do not show yet — e.g. "Expected Deposit Refund". Give it a meaningful name and put the amount in the month(s) you expect it.'}
      onClose={onClose} footer={<><button type="button" style={S.ghost} onClick={onClose}>Cancel</button><button type="button" style={S.primary} disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {!edit && meta.companies.length > 1 && <Field label="Company"><select style={{ ...S.select, width: '100%', maxWidth: 'none' }} value={co} onChange={e => setCo(e.target.value)}>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
        <Field label="Inflow name" style={edit || meta.companies.length === 1 ? { gridColumn: '1 / -1' } : {}}><input style={{ ...S.input, width: '100%' }} value={name} placeholder="Expected Deposit Refund" onChange={e => setName(e.target.value)} /></Field>
      </div>
      {!edit && (
        <div style={{ marginTop: 10 }}>
          <span style={S.label}>Amounts</span>
          {lines.map((l, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center' }}>
              <input type="month" aria-label="Month" style={S.input} value={l.month} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, month: e.target.value } : x)))} />
              <input aria-label="Amount" inputMode="decimal" style={{ ...S.input, width: 160, textAlign: 'right' }} placeholder="₹ amount" value={l.amount} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              {lines.length > 1 && <button type="button" aria-label="Remove month" style={{ ...S.ghost, padding: '0.15rem 0.4rem' }} onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}><Trash2 size={12} /></button>}
            </div>
          ))}
          <button type="button" style={S.btn} onClick={() => setLines(ls => [...ls, { month: ls.length ? ls[ls.length - 1].month : months[0], amount: '' }])}><Plus size={12} /> Another month</button>
        </div>
      )}
      <Field label="Notes" style={{ marginTop: 10 }}><textarea style={{ ...S.input, width: '100%', minHeight: 44 }} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
    </Modal>
  );
}
