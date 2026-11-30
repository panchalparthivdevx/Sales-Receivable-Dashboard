import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { S, Tag, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, inr2, dmy, longMonth } from '../cfApi';
import { C } from '../cfUi';
import { STATUS_TEXT } from './inflowUi';

// ─── Bank Balances: the workbook's sheet — accounts in its order, two subtotals (each linked to the summary) and the total ───

export default function BankTab({ view, rights, onChanged }) {
  const parts = view.bank.companies;
  const listed = parts.filter(p => p.rows.length);
  return (
    <div>
      {listed.map(p => <CompanyBank key={p.company} p={p} view={view} rights={rights} onChanged={onChanged} multi={parts.length > 1} />)}
      {parts.filter(p => !p.rows.length).map(p => (
        <div key={p.company} style={{ ...S.card, padding: '0.7rem 1rem' }}><span style={S.muted}>{p.company_name}: the workbook lists no bank accounts for this company, so it adds nothing to the bank rows.</span></div>
      ))}
      <div style={S.small}>Balances are Zoho Books' closing balances at {dmy(view.bank_as_of)} (the opening balance of {longMonth(view.from)}), from Zoho's balance sheet with every account shown, zero ones included. A real zero shows as ₹0; an account that cannot be matched or read is named and its subtotal is marked incomplete.</div>
    </div>
  );
}

function CompanyBank({ p, view, rights, onChanged, multi }) {
  const [edit, setEdit] = useState(null);       // row id being mapped
  const [accounts, setAccounts] = useState(null);
  const [err, setErr] = useState('');
  async function startMap(id) {
    setEdit(id); setErr('');
    if (!accounts) { try { setAccounts((await cf.bankAccounts(p.company)).accounts); } catch (e) { setErr(errMsg(e)); } }
  }
  async function map(rowId, accId) {
    try { await cf.mapBank(rowId, p.company, accId); setEdit(null); onChanged('Bank account mapping saved.'); } catch (e) { setErr(errMsg(e)); }
  }
  const section = g => {
    const rows = p.rows.filter(r => r.group === g.key);
    const t = p[g.key];
    return (
      <React.Fragment key={g.key}>
        <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }} colSpan={4}>{g.label}</td></tr>
        {rows.map(r => (
          <tr key={r.id}>
            <td style={{ ...S.td, paddingLeft: '1.4rem' }}>{r.label}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 600, ...(r.balance < 0 ? C.neg : {}) }}>{r.status === 'ok' ? inr2(r.balance) : <span title={r.message} style={{ color: '#B45309' }}>—</span>}</td>
            <td style={S.td}>
              {edit === r.id ? (
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select style={{ ...S.select, maxWidth: 330 }} defaultValue={r.mapped_by === 'team' ? r.zoho_account_id : ''} onChange={e => map(r.id, e.target.value)}>
                    <option value="">Automatic (same name / identifier)</option>
                    {(accounts || []).map(a => <option key={a.id} value={a.id}>{a.name}{a.active ? '' : ' (inactive)'}</option>)}
                  </select>
                  <button type="button" style={S.ghost} onClick={() => setEdit(null)}>Cancel</button>
                </span>
              ) : (<>
                {r.zoho_name || <span style={S.small}>—</span>}
                {r.zoho_account_id && <div style={S.small}>{r.mapped_by === 'team' ? 'chosen by the team' : 'matched by name'} · Zoho id {r.zoho_account_id}{r.zoho_active === false ? ' · inactive in Zoho' : ''}</div>}
                {rights.config && <div><button type="button" style={{ ...C.link, fontSize: '0.72rem' }} onClick={() => startMap(r.id)}>{r.zoho_account_id ? 'Change' : 'Choose the Zoho account'}</button></div>}
              </>)}
            </td>
            <td style={S.td}>{r.status === 'ok' ? <Tag tone="green">{STATUS_TEXT.ok}</Tag> : <><Tag tone={r.status === 'error' ? 'red' : 'amber'}>{STATUS_TEXT[r.status]}</Tag><div style={{ ...S.small, maxWidth: 320 }}>{r.message}</div></>}</td>
          </tr>
        ))}
        <tr>
          <td style={{ ...S.td, fontWeight: 700 }}>{t.label}{t.incomplete && <span style={{ color: '#B45309', marginLeft: 6 }} title={`Needs attention: ${t.attention.join('; ')}`}><AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> <span style={{ fontSize: '0.7rem' }}>incomplete — {t.attention.length} account(s) left out</span></span>}</td>
          <td style={{ ...S.td, ...C.num, fontWeight: 700, borderTop: '1px solid #A7C4BC', ...(t.total < 0 ? C.neg : {}) }}>{inr2(t.total)}</td>
          <td style={S.td} colSpan={2}><span style={S.small}>→ "{g.summary}" in the Cashflow Summary ({longMonth(view.from)})</span></td>
        </tr>
      </React.Fragment>
    );
  };
  return (
    <div style={S.card}>
      <div style={S.cardHead}>
        <div>
          <span style={S.cardTitle}>Bank Balance Details{multi ? ` — ${p.company_name}` : ''}</span>
          <div style={S.small}>Balance as at {dmy(p.as_of)} (opening balance of {longMonth(view.from)}){p.read_at ? ` · read from Zoho ${dtm(p.read_at)}` : ' · not read from Zoho yet'}</div>
        </div>
        {p.incomplete ? <Tag tone="amber">Incomplete — see the accounts marked below</Tag> : <Tag tone="green">All {p.rows.length} accounts read</Tag>}
      </div>
      {err && <div style={{ ...S.error, margin: '0.6rem 1rem' }}>{err}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Bank Balance Details', 'Amount', 'Zoho Books account', 'Status'].map(h => <th key={h} style={{ ...S.th, ...(h === 'Amount' ? C.num : {}) }}>{h}</th>)}</tr></thead>
          <tbody>
            {view.bank_groups.map(section)}
            <tr style={{ background: '#F6FAF8' }}>
              <td style={{ ...S.td, fontWeight: 800 }}>Total Bank Balance</td>
              <td style={{ ...S.td, ...C.num, fontWeight: 800, borderTop: '2px solid #A7C4BC' }}>{inr2(p.total)}</td>
              <td style={S.td} colSpan={2}><span style={S.small}>{inr(p.current.total)} current + {inr(p.escrow.total)} escrow{p.incomplete ? ' (incomplete)' : ''}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
