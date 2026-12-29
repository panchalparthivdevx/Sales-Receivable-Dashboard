import React, { useEffect, useState } from 'react';
import { Trash2, Link2, X } from 'lucide-react';
import { S, Field, Tag, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, dmy, monthLabel, columnsOf } from '../cfApi';
import { C, Modal, Drawer } from '../cfUi';
import { ContractsPanel, ItemPicker } from './ContractEdit';

// ─── Client details (edit), Add New Client, Zoho customer + branch picker, Excel import ───

const GROUPS = [['regular', 'Client Receivables'], ['intercompany', 'Client Receivables (Inter Company)'], ['other', 'Client Receivables (Others)']];
const MANUAL = [
  ['monthly_amount', 'Monthly Billing / Contract Amount / Budgeted Amount (₹) — before the Escalation Date', 'amount'], ['security_deposit', 'Client Sec. Deposit (₹)', 'amount'],
  ['agreement_start', 'Agreement Start Date', 'date'], ['agreement_end', 'Agreement End Date', 'date'], ['lockin_end', 'Lock-in End Date', 'date'],
  ['escalation_date', 'Escalation Date', 'date'], ['escalation_pct', 'Escalation %', 'pct'],
];
const SRC = { import: ['from the Excel import', 'blue'], manual: ['edited here', 'green'] };
const full = { ...S.input, width: '100%' };

// ─── The same client at other branches (asked 29 Dec 2026) ───
// A client row is one Zoho customer at one branch. The same client at another branch is either the same Zoho customer invoiced from
// that branch, or (as Zoho is often kept here) a separate Zoho customer whose name carries the branch: "MANUBHAI & SHAH LLP - Rajkot",
// "Divyarajsinh Rana_CapitalOne". The name is compared without that branch part: what follows the first " - ", "– ", "_", or a bare
// "-" right after a legal word ("ETERNAL LIMITED-Pune"); a "-" inside a name ("DATA-CORE", "E-COMMERCE") is kept.
const LEGAL_END = /\b(LIMITED|LTD|LLP|PVT|PRIVATE|INC|LLC|CORPORATION|CORP|COMPANY|CO|UNIVERSITY|TRUST|FOUNDATION)\.?$/i;
const SHORT = { LTD: 'LIMITED', PVT: 'PRIVATE' };
/** A name without its branch part, as a comparable key ("MANUBHAI & SHAH LLP -Rajkot" → "MANUBHAIANDSHAHLLP"); null if too short to trust */
export function nameKey(name) {
  const s = String(name || '').replace(/\s+/g, ' ').trim();
  const re = /\s[-–—]\s?|[-–—]\s|[–—]|_|-/g;
  let m, cut = -1;
  while ((m = re.exec(s))) {
    if (m[0] === '-' && !LEGAL_END.test(s.slice(0, m.index).trim())) continue;
    cut = m.index; break;
  }
  const words = (cut > 0 ? s.slice(0, cut) : s).toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]+/g, ' ').split(' ').filter(Boolean).map(w => SHORT[w] || w);
  const key = words.join('');
  return key.length >= 6 ? key : null;
}
const namesOf = c => [c.zoho_cname, c.client, ...(c.links || []).map(l => l.cname)];
/** This client's rows at every branch (this one first, then by branch): [{ c, self, how }] — same company only */
export function branchRows(c, all) {
  const custs = new Set((c.links || []).map(l => l.cust).filter(Boolean));
  const keys = new Set(namesOf(c).map(nameKey).filter(Boolean));
  const out = [];
  for (const x of all) {
    if (x.company !== c.company) continue;
    if (x.key === c.key) { out.push({ c: x, self: true }); continue; }
    const cust = (x.links || []).some(l => custs.has(l.cust));
    if (cust || namesOf(x).some(n => { const k = nameKey(n); return k && keys.has(k); })) out.push({ c: x, how: cust ? 'same Zoho customer' : 'same name in Zoho' });
  }
  return out.sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0) || String(a.c.branch || '').localeCompare(String(b.c.branch || '')) || String(a.c.client).localeCompare(String(b.c.client)));
}

/** "Billed from N branches": the client's rows at every branch; a click on another branch opens that one (and shows it in the table) */
function BranchesCard({ c, view, onGo }) {
  const all = view.groups.flatMap(g => g.clients);
  const list = branchRows(c, all);
  if (list.length < 2) return null;
  const cols = columnsOf(view);
  const groupName = k => (GROUPS.find(g => g[0] === k) || [k, k])[1];
  const sums = x => ({
    billing: x.contracts.reduce((s, k) => s + (Number(k.now && k.now.monthly_amount) || 0), 0),
    n: cols.reduce((s, m) => s + ((x.cells[m] && x.cells[m].n) || 0), 0),
    out: cols.reduce((s, m) => s + ((x.cells[m] && x.cells[m].out) || 0), 0),
  });
  const rows = list.map(r => ({ ...r, ...sums(r.c) }));
  const tot = rows.reduce((t, r) => ({ billing: t.billing + r.billing, n: t.n + r.n, out: t.out + r.out }), { billing: 0, n: 0, out: 0 });
  const nb = new Set(list.map(r => r.c.branch || '')).size;
  const td = { ...S.td, padding: '0.35rem 0.5rem' };
  return (
    <div style={S.card} data-branches-card="1"><div style={S.cardBody}>
      <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Billed from {nb} branch{nb === 1 ? '' : 'es'}{list.length !== nb ? <span style={{ ...S.small, fontWeight: 400 }}> · {list.length} client rows</span> : null}</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Branch', 'Name in Zoho', 'Monthly Billing', 'Invoices', 'Outstanding'].map(h => <th key={h} style={{ ...S.th, padding: '0.35rem 0.5rem', ...(h === 'Branch' || h === 'Name in Zoho' ? {} : C.num) }}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.c.key} data-branch-of={r.c.key} style={r.self ? { background: '#F3F7F5' } : undefined}>
              <td style={td}>
                {r.self ? <b>{r.c.branch || 'No branch'}</b> : onGo
                  ? <button type="button" style={{ ...C.link, fontWeight: 600, textAlign: 'left' }} title={`Open ${r.c.client} at ${r.c.branch || 'no branch'} — its details here and its row in the table`} onClick={() => onGo(r.c)}>{r.c.branch || 'No branch'}</button>
                  : (r.c.branch || 'No branch')}
                {r.self ? <span style={S.small}> · shown now</span> : null}
                {r.c.group !== c.group ? <div><Tag tone="blue">{groupName(r.c.group)}</Tag></div> : null}
              </td>
              <td style={{ ...td, fontSize: '0.74rem' }}>{r.c.zoho_cname || r.c.client}{r.how ? <div style={S.small}>{r.how}</div> : null}</td>
              <td style={{ ...td, ...C.num }}>{r.billing ? inr(r.billing) : ''}</td>
              <td style={{ ...td, ...C.num }}>{r.n || ''}</td>
              <td style={{ ...td, ...C.num, fontWeight: 600 }}>{r.n ? inr(r.out) : ''}</td>
            </tr>
          ))}
          <tr style={C.groupRow}><td style={{ ...td, fontWeight: 700 }} colSpan={2}>All {nb} branch{nb === 1 ? '' : 'es'}</td>
            <td style={{ ...td, ...C.num, fontWeight: 700 }}>{inr(tot.billing)}</td><td style={{ ...td, ...C.num, fontWeight: 700 }}>{tot.n}</td><td style={{ ...td, ...C.num, fontWeight: 700 }}>{inr(tot.out)}</td></tr>
        </tbody>
      </table>
      <div style={{ ...S.small, marginTop: 6 }}>The same client = the same Zoho customer, or the same name in Zoho without its branch part (e.g. "MANUBHAI & SHAH LLP - Rajkot"). Monthly Billing as in force today; Invoices and Outstanding in the months shown. {onGo ? 'Click a branch to open that one.' : ''}</div>
    </div></div>
  );
}

function ManualFields({ f, set, src = {} }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
      {MANUAL.map(([k, l, kind]) => (
        <Field key={k} label={<>{l} {src[k] && SRC[src[k]] ? <Tag tone={SRC[src[k]][1]}>{SRC[src[k]][0]}</Tag> : null}</>}>
          <input style={full} type={kind === 'date' ? 'date' : 'number'} min="0" step={kind === 'pct' ? '0.01' : 'any'} value={f[k] ?? ''} onChange={e => set(k, e.target.value)} />
        </Field>
      ))}
    </div>
  );
}

/** Zoho customer search + branch: → { cust, cust_name, bid, branch_name } */
export function CustomerPicker({ company, value, onChange }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState([]);
  const [branches, setBranches] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (value || q.trim().length < 2) { setHits([]); return undefined; }
    const t = setTimeout(() => cf.customers(company, q.trim()).then(d => { setHits(d.customers); setErr(''); }).catch(e => setErr(errMsg(e))), 300);
    return () => clearTimeout(t);
  }, [q, company, value]);
  useEffect(() => {
    if (!value?.cust) { setBranches(null); return; }
    cf.branches(company, value.cust).then(d => {
      setBranches(d);
      if (!d.has_branches) onChange({ ...value, bid: '', branch_name: '', no_branches: true });     // an organisation without branches
    }).catch(e => setErr(errMsg(e)));
  }, [company, value?.cust]); // eslint-disable-line react-hooks/exhaustive-deps
  if (value) {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <Field label="Zoho customer">
          <div style={{ ...S.input, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><span>{value.cust_name}</span>
            <button type="button" aria-label="Choose another customer" style={{ ...S.ghost, padding: '0 4px', border: 'none' }} onClick={() => onChange(null)}><X size={12} /></button></div>
        </Field>
        <Field label="Branch (Zoho)">
          {branches && !branches.has_branches ? <div style={S.small}>This company has no branches in Zoho.</div> : (
            <select style={{ ...S.select, width: '100%', maxWidth: 'none' }} value={value.bid || ''} onChange={e => { const b = branches.branches.find(x => x.id === e.target.value); onChange({ ...value, bid: e.target.value, branch_name: b ? b.name : '' }); }}>
              <option value="">{branches ? 'Choose the branch…' : 'Loading…'}</option>
              {(branches?.branches || []).map(b => <option key={b.id} value={b.id}>{b.name}{b.used ? ' — invoiced here' : ''}{b.active === false ? ' (inactive)' : ''}</option>)}
            </select>
          )}
        </Field>
        {err && <div style={{ ...S.error, gridColumn: '1 / -1' }}>{err}</div>}
      </div>
    );
  }
  return (
    <Field label="Zoho customer">
      <input style={full} value={q} placeholder="Type 2+ letters of the customer name…" onChange={e => setQ(e.target.value)} />
      {err && <div style={{ ...S.small, color: '#B91C1C' }}>{err}</div>}
      {hits.length > 0 && (
        <div style={{ border: '1px solid #DFE7E3', borderRadius: 6, maxHeight: 200, overflow: 'auto', marginTop: 4, background: '#FFF' }}>
          {hits.map(h => <button key={h.id} type="button" style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', borderBottom: '1px solid #F2F2F2', padding: '5px 8px', cursor: 'pointer', fontSize: '0.8rem' }}
            onClick={() => { onChange({ cust: h.id, cust_name: h.name, bid: '', branch_name: '' }); setQ(''); }}>{h.name}{h.status === 'inactive' ? <span style={S.small}> (inactive)</span> : null}</button>)}
        </div>
      )}
    </Field>
  );
}

export function ClientDrawer({ client: c, view, meta, rights, onClose, onChanged, onDrill, onEdit, onGo }) {
  const init = () => ({ group: c.group, client_label: c.client_label, branch_label: c.branch_label, notes: c.notes });
  const [f, setF] = useState(init);
  const [links, setLinks] = useState(c.links);
  const [adding, setAdding] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const base = init();
  const changed = Object.keys(f).filter(k => String(f[k] ?? '') !== String(base[k] ?? ''));
  const linksChanged = JSON.stringify(links.map(l => `${l.cust}|${l.bid}`)) !== JSON.stringify(c.links.map(l => `${l.cust}|${l.bid}`));
  const canEdit = rights.plan;
  const months = columnsOf(view).filter(m => c.cells[m]);   // the combined months first (22 Dec 2026)

  async function save() {
    setBusy(true); setErr('');
    try {
      const body = { company: c.company, zoho_cname: c.zoho_cname, zoho_bname: c.zoho_bname };
      for (const k of changed) body[k] = f[k];
      if (linksChanged) body.links = links;
      await cf.saveClient(c.id, body);
      onChanged('Client saved.');
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm(`Remove "${c.client}" from the list? Its details are kept in the activity log.`)) return;
    try { await cf.delClient(c.id, c.company); onClose(); onChanged('Client removed.'); } catch (e) { setErr(errMsg(e)); }
  }

  return (
    <Drawer title={c.client} sub={`${c.branch || 'No branch'} · ${GROUPS.find(g => g[0] === c.group)[1]}${Object.keys(view.statuses || {}).length > 1 ? ` · ${c.company_name}` : ''}`} onClose={onClose}>
      {err && <div style={S.error}>{err}</div>}
      <BranchesCard c={c} view={view} onGo={onGo ? x => { if ((changed.length || linksChanged) && !window.confirm('Your changes to this client are not saved. Open the other branch anyway?')) return; onGo(x); } : null} />
      <div style={S.card}><div style={S.cardBody}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Zoho records <Link2 size={12} style={{ verticalAlign: '-1px' }} /></div>
        {!links.length && <div style={S.notice}>Not linked to a Zoho customer — no invoice figures can come in until a Zoho customer (and branch) is linked.</div>}
        {links.map((l, i) => (
          <div key={`${l.cust}|${l.bid}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', padding: '3px 0', borderBottom: '1px solid #F2F2F2' }}>
            <span>{l.cname || (i === 0 && c.zoho_cname) || `Customer ${l.cust}`}{(l.bname || (i === 0 && c.zoho_bname)) ? ` @ ${l.bname || c.zoho_bname}` : ''} <span style={S.small}>Zoho id {l.cust}{l.bid ? ` / branch ${l.bid}` : ''}</span></span>
            {canEdit && `z:${l.cust}:${l.bid || '0'}` !== c.id && <button type="button" style={{ ...S.ghost, padding: '0.1rem 0.4rem' }} title="Unlink" onClick={() => setLinks(ls => ls.filter((_, j) => j !== i))}><X size={12} /></button>}
            {`z:${l.cust}:${l.bid || '0'}` === c.id && <span style={S.small}>this client's own Zoho record</span>}
          </div>
        ))}
        {canEdit && !adding && <button type="button" style={{ ...S.btn, marginTop: 6 }} onClick={() => setAdding(true)}>{links.length ? 'Link another Zoho customer / branch' : 'Link to a Zoho customer'}</button>}
        {canEdit && adding && (
          <div style={{ border: '1px dashed #A7C4BC', borderRadius: 8, padding: 8, marginTop: 6 }}>
            <CustomerPicker company={c.company} value={adding === true ? null : adding} onChange={v => setAdding(v || true)} />
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button type="button" style={S.primary} disabled={adding === true || !(adding.bid || adding.no_branches)} onClick={() => { setLinks(ls => [...ls, { cust: adding.cust, bid: adding.bid || '', cname: adding.cust_name, bname: adding.branch_name }]); setAdding(null); }}>Add link</button>
              <button type="button" style={S.ghost} onClick={() => setAdding(null)}>Cancel</button>
            </div>
          </div>
        )}
        <div style={{ ...S.small, marginTop: 6 }}>Invoices of every linked customer at that branch count for this client. The names below only change how the client is shown here; Zoho is not changed.</div>
      </div></div>

      <div style={S.card}><div style={S.cardBody}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
          <Field label="Receivable group">
            <select style={{ ...S.select, width: '100%', maxWidth: 'none' }} disabled={!canEdit} value={f.group} onChange={e => set('group', e.target.value)}>{GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {c.group_set_by === 'auto' && <div style={S.small}>Chosen automatically{c.group === 'intercompany' ? ' (the name matches a group company)' : ''}.</div>}
          </Field>
          <div />
          <Field label="Client name shown here"><input style={full} disabled={!canEdit} value={f.client_label || ''} placeholder={c.zoho_cname || 'Client name'} onChange={e => set('client_label', e.target.value)} /><div style={S.small}>Zoho: {c.zoho_cname || '—'} (leave empty to use it)</div></Field>
          <Field label="Branch name shown here"><input style={full} disabled={!canEdit} value={f.branch_label || ''} placeholder={c.zoho_bname || 'Branch'} onChange={e => set('branch_label', e.target.value)} /><div style={S.small}>Zoho: {c.zoho_bname || '—'}</div></Field>
        </div>
        <Field label="Notes" style={{ marginTop: 10 }}><textarea style={{ ...full, minHeight: 50 }} disabled={!canEdit} value={f.notes || ''} onChange={e => set('notes', e.target.value)} /></Field>
        {canEdit && <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
          <button type="button" style={S.primary} disabled={busy || (!changed.length && !linksChanged)} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          {(changed.length > 0 || linksChanged) && <button type="button" style={S.ghost} onClick={() => { setF(init()); setLinks(c.links); }}>Undo changes</button>}
          <span style={{ flex: 1 }} />
          {!c.links.length && <button type="button" style={S.danger} onClick={remove}><Trash2 size={12} /> Remove client</button>}
        </div>}
      </div></div>

      <div style={S.card}><div style={S.cardBody}>
        <ContractsPanel client={c} canEdit={canEdit} onEdit={onEdit} onChanged={onChanged} onError={setErr} />
        <div style={{ ...S.small, marginTop: 6 }}>A change takes effect from the date chosen — earlier months keep the earlier terms. A month's own Monthly Billing is typed in its cell in the table. The Client Sec. Deposit is kept apart: it is not a monthly receipt and is not in any total of the summary.</div>
      </div></div>

      <div style={S.card}><div style={S.cardBody}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Invoices in the months shown</div>
        {!months.length ? <div style={S.small}>None in {monthLabel((view.prior || {}).from || view.months[0])} – {monthLabel(view.months[view.months.length - 1])}.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Month', 'Invoices', 'Receivable', 'Received', 'Outstanding'].map(h => <th key={h} style={{ ...S.th, ...(h === 'Month' ? {} : C.num) }}>{h}</th>)}</tr></thead>
            <tbody>{months.map(m => { const x = c.cells[m]; return (
              <tr key={m} style={{ cursor: 'pointer' }} onClick={() => onDrill({ kind: 'client', client: c, month: m })}>
                <td style={S.td}>{monthLabel(m)}</td><td style={{ ...S.td, ...C.num }}>{x.n}</td><td style={{ ...S.td, ...C.num }}>{inr(x.rec)}</td><td style={{ ...S.td, ...C.num }}>{inr(x.received)}</td><td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{inr(x.out)}</td>
              </tr>); })}</tbody>
          </table>
        )}
      </div></div>

      {c.history.length > 0 && <div style={S.card}><div style={S.cardBody}>
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>Changes</div>
        {c.history.slice().reverse().map((h, i) => <div key={i} style={{ fontSize: '0.74rem', borderBottom: '1px solid #F2F2F2', padding: '2px 0' }}><span style={S.small}>{dtm(h.at)}</span> · <b>{h.by}</b>{h.via ? ` (${h.via})` : ''}: {(view.fields || {})[h.field] || h.field} {String(h.from ?? '—')} → {String(h.to ?? '—')}{h.effective ? <span style={S.small}> ({h.effective === 'from the beginning' ? 'from the beginning' : `from ${dmy(h.effective)}`})</span> : null}</div>)}
      </div></div>}
    </Drawer>
  );
}

export function AddClientModal({ meta, company, onClose, onSaved }) {
  const [f, setF] = useState({ company: company || meta.companies[0].id, group: 'regular', client_label: '', branch_label: '', notes: '' });
  const [pick, setPick] = useState(null);
  const [item, setItem] = useState(null);
  const [notInZoho, setNotInZoho] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  async function submit() {
    setBusy(true); setErr('');
    try {
      const body = { ...f, ...(item || {}) };
      for (const [k] of MANUAL) if (f[k] === undefined) delete body[k];
      if (!notInZoho) {
        if (!pick) throw new Error('Choose the Zoho customer (or tick "Not in Zoho yet")');
        if (!pick.bid && !pick.no_branches) throw new Error('Choose the branch');
        Object.assign(body, { cust: pick.cust, cust_name: pick.cust_name, bid: pick.bid || '', branch_name: pick.branch_name || '' });
      }
      await cf.addClient(body);
      onSaved();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Add New Client" sub="Pick the client from Zoho Books so its invoices, receipts and outstanding come in by themselves. A client at several branches gets one row per branch."
      onClose={onClose} footer={<><button type="button" style={S.ghost} onClick={onClose}>Cancel</button><button type="button" style={S.primary} disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Add client'}</button></>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
        {meta.companies.length > 1 ? <Field label="Company"><select style={{ ...S.select, width: '100%', maxWidth: 'none' }} value={f.company} onChange={e => { set('company', e.target.value); setPick(null); }}>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : null}
        <Field label="Receivable group"><select style={{ ...S.select, width: '100%', maxWidth: 'none' }} value={f.group} onChange={e => set('group', e.target.value)}>{GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      {!notInZoho && <CustomerPicker key={f.company} company={f.company} value={pick} onChange={setPick} />}
      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.78rem', margin: '8px 0' }}><input type="checkbox" checked={notInZoho} onChange={e => { setNotInZoho(e.target.checked); setPick(null); }} /> Not in Zoho yet (type the name; link it to Zoho later)</label>
      {notInZoho && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
        <Field label="Client name"><input style={full} value={f.client_label} onChange={e => set('client_label', e.target.value)} /></Field>
        <Field label="Branch name"><input style={full} value={f.branch_label} onChange={e => set('branch_label', e.target.value)} /></Field>
      </div>}
      <Field label={<>Item Name {item ? <b>— {item.item_name}</b> : <span style={S.small}>(the Zoho item the Monthly Billing is for; more items can be added later)</span>}</>} style={{ marginBottom: 10 }}>
        <ItemPicker company={f.company} clientId={pick && !notInZoho ? `z:${pick.cust}:${pick.bid || '0'}` : ''} value={item} onPick={setItem} />
      </Field>
      <ManualFields f={f} set={set} />
      <Field label="Notes" style={{ marginTop: 10 }}><textarea style={{ ...full, minHeight: 44 }} value={f.notes} onChange={e => set('notes', e.target.value)} /></Field>
    </Modal>
  );
}

const ACTION = { create: ['new', 'green'], update: ['updated', 'blue'], unchanged: ['no change', 'grey'], duplicate: ['skipped (duplicate)', 'red'] };
const fieldName = x => (String(x).startsWith('monthly:') ? `Monthly Billing ${monthLabel(x.slice(8))}` : FIELD_SHORT[x] || x);
const FIELD_SHORT = { monthly_amount: 'monthly billing', item_name: 'item', agreement_start: 'agreement start', agreement_end: 'agreement end', lockin_end: 'lock-in end', escalation_date: 'escalation date', escalation_pct: 'escalation %', security_deposit: 'security deposit', group: 'group' };

export function ImportDialog({ meta, company, onClose, onDone }) {
  const [co, setCo] = useState(company || meta.companies[0].id);
  const [file, setFile] = useState(null);
  const [check, setCheck] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(dry) {
    if (!file) { setErr('Choose the Excel file'); return; }
    setBusy(true); setErr('');
    try {
      const r = await cf.importClients(co, file, dry);
      if (dry) setCheck(r);
      else onDone(`Imported: ${r.counts.created} new, ${r.counts.updated} updated, ${r.counts.unchanged} unchanged${r.counts.kept_app_edits ? `, ${r.counts.kept_app_edits} with edits made here kept` : ''}${r.counts.unlinked ? ` — ${r.counts.unlinked} not linked to Zoho (link them in the client's details)` : ''}.`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal wide title="Import clients from Excel" sub="The client list (or the populated Client Receivables sheet). Only the hand-kept columns are taken — Monthly Billing, Item Name, the four dates, Escalation %, Client Sec. Deposit and Effective From; the monthly figures always come from Zoho."
      onClose={onClose} footer={<>
        <button type="button" style={S.ghost} onClick={onClose}>Cancel</button>
        <button type="button" style={S.btn} disabled={busy || !file} onClick={() => run(true)}>{busy && !check ? 'Checking…' : 'Check the file'}</button>
        <button type="button" style={S.primary} disabled={busy || !check} onClick={() => run(false)}>{busy && check ? 'Importing…' : 'Import'}</button>
      </>}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 10 }}>
        {meta.companies.length > 1 && <Field label="Company"><select style={S.select} value={co} onChange={e => { setCo(e.target.value); setCheck(null); }}>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
        <Field label="Excel file"><input type="file" accept=".xlsx,.xlsm,.xls" onChange={e => { setFile(e.target.files[0] || null); setCheck(null); }} /></Field>
      </div>
      <div style={{ ...S.small, marginBottom: 8 }}>Easiest: "Download client list" on Client Receivables (one row per client and item), fill in its columns and import it here — its Client ID and Item ID columns put every row on its own client and item. Effective From blank = the terms from the beginning; a date = the changed values apply from that date and earlier months keep the earlier terms. Your own sheet works too (rows matched by client, branch and item name). Importing again is safe: nothing is added twice; rows with nothing filled in are left alone. A value changed here in the app is never overwritten by the file — it is listed as "kept".</div>
      {check && (<>
        <div style={S.ok}>Sheet "{check.sheet}": {check.rows} client row(s) — {check.counts.created} new, {check.counts.updated} to update, {check.counts.unchanged} unchanged{check.counts.duplicate ? `, ${check.counts.duplicate} duplicate(s) skipped` : ''}{check.counts.unlinked ? `, ${check.counts.unlinked} not found in Zoho` : ''}. Nothing is saved until you press Import.</div>
        {check.warnings.map((w, i) => <div key={i} style={S.notice}>{w}</div>)}
        <div style={{ maxHeight: '46vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Row', 'Section', 'Client / branch (file)', 'Item', 'Zoho match', 'Result', 'Fields'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{check.actions.map((a, i) => (
              <tr key={i}>
                <td style={S.td}>{a.row}</td>
                <td style={S.td}>{GROUPS.find(g => g[0] === a.group)[1].replace('Client Receivables', 'Clients').replace('Clients (', '(')}</td>
                <td style={S.td}>{a.client}<div style={S.small}>{a.branch || '(no branch)'}</div></td>
                <td style={S.td}>{a.item || <span style={S.small}>—</span>}{a.effective ? <div style={S.small}>effective from {dmy(a.effective)}</div> : null}</td>
                <td style={S.td}>{a.match ? <>{a.match.customer}<div style={S.small}>{a.match.branch || ''}{a.match.customer_how !== 'same name' ? ` · ${a.match.customer_how}` : ''}{a.match.branch_how && a.match.branch_how !== 'same name' ? ` · branch: ${a.match.branch_how}` : ''}</div></> : <Tag tone="amber">not found</Tag>}</td>
                <td style={S.td}><Tag tone={ACTION[a.action][1]}>{ACTION[a.action][0]}</Tag></td>
                <td style={S.td}>
                  {a.changes.length > 0 && <div style={S.small}>sets {a.changes.map(fieldName).join(', ')}</div>}
                  {a.kept.length > 0 && <div style={{ ...S.small, color: '#15803D' }}>kept (edited here): {a.kept.map(fieldName).join(', ')}</div>}
                  {a.problems.map((p, j) => <div key={j} style={{ ...S.small, color: '#B45309' }}>{p}</div>)}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </>)}
      {!check && <div style={S.small}>Dates may be Excel dates or written as 01-04-2026, 01/04/2026 or 01-Apr-26. {dmy('2026-04-01')} is shown as an example of how they appear here.</div>}
    </Modal>
  );
}
