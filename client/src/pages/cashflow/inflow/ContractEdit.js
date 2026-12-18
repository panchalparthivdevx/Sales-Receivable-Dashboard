import React, { useEffect, useState } from 'react';
import { Trash2, Plus, Undo2 } from 'lucide-react';
import { S, Field, Tag, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, dmy } from '../cfApi';
import { Modal } from '../cfUi';

// ─── Item lines (contracts) of a client: one per Zoho item, every field changeable, a change effective from a date (10 Dec 2026) ───

export const TERM_FIELDS = [
  ['monthly_amount', 'Monthly Billing/ Contract Amount/ Budgeted Amount', 'amount'],
  ['item', 'Item Name', 'item'],
  ['agreement_start', 'Agreement Start Date', 'date'], ['agreement_end', 'Agreement End Date', 'date'], ['lockin_end', 'Lock-in End Date', 'date'],
  ['escalation_date', 'Escalation Date', 'date'], ['escalation_pct', 'Escalation %', 'pct'], ['security_deposit', 'Client Sec. Deposit', 'amount'],
];
const LABEL = Object.fromEntries(TERM_FIELDS.map(([k, l]) => [k, l]));
const KIND = Object.fromEntries(TERM_FIELDS.map(([k, , t]) => [k, t]));
const blank = v => v === '' || v === null || v === undefined;
export const fmtTerm = (v, kind) => (blank(v) ? '' : kind === 'amount' ? inr(v) : kind === 'date' ? dmy(v) : kind === 'pct' ? `${v}%` : String(v));
export const itemText = k => (k && k.item_name) || '(item not chosen)';
/** The values a field has had: [{ from: '' | date, value }] in date order */
export function timelineOf(k, f) {
  return (k ? k.versions : []).filter(v => Object.prototype.hasOwnProperty.call(v.fields, f)).map(v => ({ from: v.from, value: v.fields[f], by: v.by, at: v.at, via: v.via }));
}
export const everSet = (k, f) => timelineOf(k, f).some(t => !blank(t.value));
export function timelineText(k, f) {
  const t = timelineOf(k, f);
  if (!t.length) return '';
  return t.map(x => `${x.from ? `from ${dmy(x.from)}` : 'from the beginning'}: ${fmtTerm(x.value, KIND[f]) || '(cleared)'}`).join('\n');
}
const base = c => ({ company: c.company, zoho_cname: c.zoho_cname, zoho_bname: c.zoho_bname });
const full = { ...S.input, width: '100%' };

/** Zoho items: the client's own (on its invoices) first, then the rest by search */
export function ItemPicker({ company, clientId, value, onPick, exclude = [] }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = setTimeout(() => cf.items(company, clientId || '', q.trim()).then(d => { setList(d.items); setErr(''); }).catch(e => setErr(errMsg(e))), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [company, clientId, q]);
  const ex = new Set(exclude.filter(Boolean));
  const shown = (list || []).filter(i => !ex.has(i.id) && (!q.trim() || i.name.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <div>
      <input style={full} value={q} placeholder="Search Zoho items…" onChange={e => setQ(e.target.value)} aria-label="Search Zoho items" />
      {err && <div style={{ ...S.small, color: '#B91C1C' }}>{err}</div>}
      <div style={{ border: '1px solid #DFE7E3', borderRadius: 6, maxHeight: 240, overflow: 'auto', marginTop: 4, background: '#FFF' }}>
        {!list && <div style={{ ...S.small, padding: 6 }}>Loading Zoho items…</div>}
        {list && !shown.length && <div style={{ ...S.small, padding: 6 }}>No item matches.</div>}
        {shown.map(i => {
          const on = value && (value.item_id ? value.item_id === i.id : value.item_name === i.name);
          return <button key={i.id || i.name} type="button" data-item={i.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left', background: on ? '#E6F0EB' : 'none', border: 'none', borderBottom: '1px solid #F2F2F2', padding: '5px 8px', cursor: 'pointer', fontSize: '0.8rem' }}
            onClick={() => onPick({ item_id: i.id || '', item_name: i.name })}>
            <span>{i.name}{i.inactive ? <span style={S.small}> (inactive)</span> : null}</span>
            {i.used ? <Tag tone="green">on its invoices{i.last ? ` · ${dmy(i.last)}` : ''}</Tag> : null}
          </button>;
        })}
      </div>
    </div>
  );
}

/**
 * Change one field of an item line (or start the line). A value the line already had needs the date it changes from — months before
 * keep the old value — or "Correction" (the first value is replaced). The Item Name is the line's item, without a date.
 * edit: { client, contract (null = a new line), field }
 */
export function TermEditor({ edit, onClose, onSaved }) {
  // edit.save / labels / sub / name / hint: another kind of line (a Rent Expense owner line, an Electricity Charges vendor line) saved its own way, with its own field names
  const { client: c, contract: k, field } = edit;
  const kind = KIND[field];
  const label = { ...LABEL, ...(edit.labels || {}) }[field];
  const cur = k ? (field === 'item' ? '' : k.now[field]) : '';
  const [val, setVal] = useState(blank(cur) ? '' : String(cur));
  const [item, setItem] = useState(k && field === 'item' ? { item_id: k.item_id, item_name: k.item_name } : null);
  const [from, setFrom] = useState('');
  const [correction, setCorrection] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const isItem = field === 'item';
  const needsDate = !isItem && k && everSet(k, field);
  const changed = isItem ? !!item && (!k || item.item_id !== k.item_id || item.item_name !== k.item_name) : String(val.trim()) !== String(blank(cur) ? '' : cur);
  const ready = changed && (isItem || !needsDate || correction || !!from);
  const tl = timelineOf(k, field);
  async function save() {
    setBusy(true); setErr('');
    try {
      const body = { ...base(c) };
      if (isItem) Object.assign(body, item);
      else { body.fields = { [field]: val.trim() }; if (correction) body.correction = true; else if (from) body.from = from; }
      if (edit.save) await edit.save(body);
      else if (k) await cf.saveContract(c.id, k.id, body);
      else await cf.addContract(c.id, body);
      onSaved(`${edit.name || `${c.client}${k ? ` · ${itemText(k)}` : ''}`}: ${label} ${isItem ? `set to ${item.item_name}` : `${val.trim() === '' ? 'cleared' : `set to ${fmtTerm(val.trim().replace(/[₹,\s]/g, ''), kind)}`}${correction ? ' (correction, from the beginning)' : from ? ` from ${dmy(from)}` : ''}`}.`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={label} sub={edit.sub || `${c.client}${c.branch ? ` — ${c.branch}` : ''}${k ? ` · ${itemText(k)}` : ' · new item line'}`} onClose={onClose}
      footer={<><button type="button" style={S.ghost} onClick={onClose}>Cancel</button><button type="button" style={S.primary} disabled={busy || !ready} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      {isItem ? (
        <>
          <div style={{ ...S.small, marginBottom: 6 }}>The Zoho item this line's Monthly Billing is for — its invoice lines are compared with it, like for like.{k && k.item_name ? <> Now: <b>{k.item_name}</b>.</> : null}</div>
          <ItemPicker company={c.company} clientId={c.id} value={item} onPick={setItem} exclude={(c.contracts || []).filter(x => !k || x.id !== k.id).map(x => x.item_id)} />
        </>
      ) : (
        <>
          {tl.length > 0 && <div style={{ ...S.small, marginBottom: 8 }}>{tl.map((t, i) => <div key={i}>{t.from ? `From ${dmy(t.from)}` : 'From the beginning'}: <b>{fmtTerm(t.value, kind) || '(cleared)'}</b>{t.by ? ` — ${t.by}${t.at ? `, ${dtm(t.at)}` : ''}` : ''}</div>)}</div>}
          <Field label={`New ${label}`}>
            <input style={full} autoFocus onFocus={e => { if (kind !== 'date') e.target.select(); }} aria-label={`New ${label}`} type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'date' ? undefined : 'decimal'} value={val} placeholder={kind === 'pct' ? 'e.g. 5' : kind === 'amount' ? 'e.g. 100000' : ''} onChange={e => setVal(e.target.value)} />
          </Field>
          {field === 'monthly_amount' && <div style={{ ...S.small, marginTop: 4 }}>{edit.hint !== undefined ? edit.hint : 'The first amount is the amount before the Escalation Date. A changed amount is the amount in force from its date; later escalations apply to it.'}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10, alignItems: 'end' }}>
            <Field label={needsDate ? 'Effective from (required)' : 'Effective from (optional)'}>
              <input style={full} type="date" aria-label="Effective from" disabled={correction} value={from} onChange={e => setFrom(e.target.value)} />
            </Field>
            {needsDate && <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.78rem' }}><input type="checkbox" aria-label="Correction" checked={correction} onChange={e => { setCorrection(e.target.checked); if (e.target.checked) setFrom(''); }} /> Correction — replace the first value (from the beginning)</label>}
          </div>
          <div style={{ ...S.small, marginTop: 6 }}>
            {needsDate ? (correction ? 'The first value is replaced; changes from later dates stay as they are.' : from ? `From ${dmy(from)} on, the months use the new value; days before keep the old one (a month with the change inside it is split by days).` : 'Pick the date the change takes effect from, or tick Correction.')
              : (from ? `Applies from ${dmy(from)}; nothing before.` : 'First entry — applies from the beginning (or pick a date it starts from).')}
          </div>
        </>
      )}
    </Modal>
  );
}

/** The client's item lines in its details: terms in force today, each field's changes, take back a dated change, remove a line */
export function ContractsPanel({ client: c, canEdit, onEdit, onChanged, onError }) {
  const [busy, setBusy] = useState(false);
  async function act(fn, msg) { setBusy(true); try { await fn(); onChanged(msg); } catch (e) { onError(errMsg(e)); } finally { setBusy(false); } }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>Item lines — Monthly Billing and agreement terms per Zoho item</div>
        {canEdit && <button type="button" style={S.btn} onClick={() => onEdit({ client: c, contract: null, field: 'item' })}><Plus size={12} /> Add item</button>}
      </div>
      {!c.contracts.length && <div style={S.small}>No item line yet. Add the item this client's Monthly Billing is for (e.g. Managed office Space), then its amount and dates.</div>}
      {c.contracts.map(k => {
        const dated = k.versions.filter(v => v.from);
        return (
          <div key={k.id} style={{ border: '1px solid #DFE7E3', borderRadius: 8, padding: 8, marginBottom: 8, background: '#FFF' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{itemText(k)}{!k.item_id && k.item_name ? <Tag tone="amber" title="Not matched to a Zoho item — pick it to compare with the invoices">name only</Tag> : null}</div>
              {canEdit && <span style={{ display: 'flex', gap: 6 }}>
                <button type="button" style={S.ghost} onClick={() => onEdit({ client: c, contract: k, field: 'item' })}>Change item</button>
                <button type="button" style={S.danger} disabled={busy} aria-label={`Remove line ${itemText(k)}`} onClick={() => { if (window.confirm(`Remove the item line "${itemText(k)}" of ${c.client}?\n\nIts Monthly Billing and agreement terms leave the report. The change stays in the client's history and the activity log.`)) act(() => cf.delContract(c.id, k.id, c.company), `${c.client}: item line "${itemText(k)}" removed.`); }}><Trash2 size={12} /> Remove line</button>
              </span>}
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
              <tbody>{TERM_FIELDS.filter(([f]) => f !== 'item').map(([f, l, kind]) => {
                const up = k.upcoming && Object.prototype.hasOwnProperty.call(k.upcoming.fields, f) ? k.upcoming : null;
                return (
                  <tr key={f}>
                    <td style={{ ...S.td, fontSize: '0.76rem', width: '42%' }}>{l}</td>
                    <td style={{ ...S.td, fontSize: '0.78rem', fontWeight: 600 }} title={timelineText(k, f)}>{fmtTerm(k.now[f], kind) || <span style={S.small}>—</span>}{up ? <div style={S.small}>from {dmy(up.from)}: {fmtTerm(up.fields[f], kind) || '(cleared)'}</div> : null}</td>
                    <td style={{ ...S.td, width: 70, textAlign: 'right' }}>{canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.45rem' }} aria-label={`Change ${l} ${itemText(k)}`} onClick={() => onEdit({ client: c, contract: k, field: f })}>Change</button>}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            {dated.length > 0 && <div style={{ marginTop: 6 }}>
              <div style={{ ...S.small, fontWeight: 600 }}>Changes from a date</div>
              {dated.map(v => <div key={v.from} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', borderBottom: '1px solid #F2F2F2', padding: '2px 0' }}>
                <span>From <b>{dmy(v.from)}</b>: {Object.entries(v.fields).map(([f, x]) => `${LABEL[f] || f} ${fmtTerm(x, KIND[f]) || '(cleared)'}`).join(', ')}<span style={S.small}>{v.by ? ` — ${v.by}` : ''}{v.via && v.via !== 'manual' ? ` (${v.via})` : ''}</span></span>
                {canEdit && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.4rem' }} title="Take this change back" disabled={busy} onClick={() => { if (window.confirm(`Take back the change from ${dmy(v.from)}? The terms before it apply again.`)) act(() => cf.delVersion(c.id, k.id, v.from, c.company), `${c.client} · ${itemText(k)}: change from ${dmy(v.from)} taken back.`); }}><Undo2 size={12} /></button>}
              </div>)}
            </div>}
          </div>
        );
      })}
    </div>
  );
}
