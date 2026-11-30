import React, { useState } from 'react';
import { ChevronRight, ChevronDown, Info, AlertTriangle, Plus } from 'lucide-react';
import { S, Tag } from '../../billbooking/ui';
import { inr, dmy, monthLabel, longMonth } from '../cfApi';
import { C, Num } from '../cfUi';
import { InflowDrill, asOfText, stick, stickHead } from './inflowUi';

// ─── Cashflow Summary: the workbook's "Cashflow Summery" sheet — inflow categories down the left, months across, Total on the right ───

const TOTAL_TIP = 'Total Inflow = opening bank balances (shown once, in the first month) + outstanding client receivables (amounts still due on each month\'s invoices) + other inflows entered here. It is not the cash actually received in the month.';

export default function InflowSummary({ view, rights, onTab, onAddInflow }) {
  const [drill, setDrill] = useState(null);
  const [othersOpen, setOthersOpen] = useState(true);
  const M = view.months;
  const S_ = view.summary;
  const labelW = 290;

  const cellStyle = { ...S.td, ...C.num, minWidth: 104 };
  const totalCol = { ...S.td, ...C.num, minWidth: 116, borderLeft: '2px solid #DFE7E3', fontWeight: 600 };
  const bankRow = r => {
    const g = r.bank;
    const count = view.bank[g].count;
    return (
      <tr key={r.key}>
        <td style={{ ...S.td, ...stick(0), minWidth: labelW, fontWeight: 600 }}>
          {r.label}
          {r.incomplete && count > 0 && <span title={`Incomplete — needs attention: ${r.attention.join('; ')}`} style={{ marginLeft: 6, color: '#B45309' }}><AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> <span style={{ fontSize: '0.68rem', fontWeight: 700 }}>incomplete</span></span>}
          <div style={S.small}>{count ? `Opening balance (Zoho closing ${dmy(view.bank_as_of)})` : 'No accounts listed for the company shown'}</div>
        </td>
        {M.map(m => (
          <td key={m} style={cellStyle}>
            {m === view.from && count > 0 ? <Num value={r.cells[m]} zeroDash={false} onClick={() => setDrill({ kind: 'bank', group: g, month: m })} title="Show the accounts behind this balance" /> : ''}
          </td>
        ))}
        <td style={totalCol}>{count > 0 ? <Num value={r.total} zeroDash={false} onClick={() => setDrill({ kind: 'bank', group: g })} /> : ''}</td>
      </tr>
    );
  };
  const groupRow = r => {
    const g = view.groups.find(x => x.key === r.group);
    return (
      <tr key={r.key}>
        <td style={{ ...S.td, ...stick(0), minWidth: labelW, fontWeight: 600 }}>
          <button type="button" style={{ ...C.link, textDecoration: 'none', fontWeight: 600 }} onClick={() => onTab('receivables')}>{r.label}</button>
          <div style={S.small}>Outstanding Amount of the month's invoices</div>
        </td>
        {/* ₹0 stays clickable when the month has invoices (all settled), so it can be checked too */}
        {M.map(m => <td key={m} style={cellStyle}><Num value={r.cells[m]} zeroDash={!(g && g.totals[m].n > 0)} onClick={() => setDrill({ kind: 'group', group: r.group, month: m })} title="Show the clients and invoices behind this figure" /></td>)}
        <td style={totalCol}><Num value={r.total} onClick={() => setDrill({ kind: 'row', row: r })} /></td>
      </tr>
    );
  };

  return (
    <div>
      <div style={S.card}>
        <div style={S.cardHead}>
          <div>
            <span style={S.cardTitle}>Cashflow Summary — {longMonth(M[0])} to {longMonth(M[M.length - 1])}</span>
            <div style={S.small}>Receivables {asOfText(view)} · Bank balances: opening balance of {monthLabel(view.from)} (Zoho closing {dmy(view.bank_as_of)}) · click any figure to see what is behind it</div>
          </div>
          {rights.plan && <button type="button" style={S.btn} onClick={onAddInflow}><Plus size={12} /> Add Inflow</button>}
        </div>
        <div style={{ overflow: 'auto', maxHeight: '72vh' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead><tr>
              <th style={{ ...S.th, ...stickHead(0), minWidth: labelW }}>Inflow Details</th>
              {M.map(m => <th key={m} style={{ ...S.th, ...C.num, minWidth: 104 }}>{monthLabel(m)}</th>)}
              <th style={{ ...S.th, ...C.num, minWidth: 116, borderLeft: '2px solid #DFE7E3' }}>Total</th>
            </tr></thead>
            <tbody>
              {S_.rows.filter(r => r.kind === 'bank').map(bankRow)}
              {S_.rows.filter(r => r.kind === 'group').map(groupRow)}
              <tr style={{ background: '#FBFCFB' }}>
                <td style={{ ...S.td, ...stick(0, { background: '#FBFCFB' }), minWidth: labelW, fontWeight: 600 }}>
                  <button type="button" aria-expanded={othersOpen} style={{ ...C.link, textDecoration: 'none', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }} onClick={() => setOthersOpen(o => !o)}>
                    {othersOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Other Inflows
                  </button>
                  <span style={S.small}> ({S_.others.length} line{S_.others.length === 1 ? '' : 's'})</span>
                </td>
                {/* the heading row carries no amount while open (as in the workbook); closed, it shows the lines' total */}
                {M.map(m => <td key={m} style={{ ...cellStyle, color: '#5D6C7B' }}>{othersOpen ? '' : <Num value={S_.others_total.cells[m]} />}</td>)}
                <td style={{ ...totalCol, color: '#5D6C7B' }}>{othersOpen ? '' : <Num value={S_.others_total.total} />}</td>
              </tr>
              {othersOpen && S_.others.map(r => (
                <tr key={r.key}>
                  <td style={{ ...S.td, ...stick(0), minWidth: labelW, paddingLeft: '1.8rem' }}>{r.label}</td>
                  {M.map(m => <td key={m} style={cellStyle}><Num value={r.cells[m]} onClick={() => setDrill({ kind: 'other', other: r.other, month: m })} title="Show this entry" /></td>)}
                  <td style={totalCol}><Num value={r.total} onClick={() => setDrill({ kind: 'other', other: r.other })} /></td>
                </tr>
              ))}
              {othersOpen && !S_.others.length && (
                <tr><td style={{ ...S.td, ...stick(0), paddingLeft: '1.8rem', color: '#9BA8B0' }} colSpan={1}>
                  No other inflows yet{rights.plan ? <> — <button type="button" style={C.link} onClick={onAddInflow}>Add Inflow</button></> : null}
                </td><td style={S.td} colSpan={M.length + 1} /></tr>
              )}
              <tr style={{ background: '#F6FAF8' }}>
                <td style={{ ...S.td, ...stick(0, { background: '#F6FAF8' }), minWidth: labelW, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}>
                  Total Inflow <span title={TOTAL_TIP} aria-label={TOTAL_TIP} style={{ color: '#5D6C7B', cursor: 'help' }}><Info size={13} style={{ verticalAlign: '-2px' }} /></span>
                  <div style={{ ...S.small, fontWeight: 400 }}>Includes opening bank balances and outstanding receivables</div>
                </td>
                {M.map(m => <td key={m} style={{ ...cellStyle, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}><Num value={S_.total.cells[m]} strong onClick={() => setDrill({ kind: 'total', month: m })} title="Show how this total is made" /></td>)}
                <td style={{ ...totalCol, fontWeight: 700, borderTop: '2px solid #A7C4BC' }}><Num value={S_.total.total} strong onClick={() => setDrill({ kind: 'total' })} /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <Notices view={view} onDrill={setDrill} />
      </div>
      <InflowDrill drill={drill} view={view} onClose={() => setDrill(null)} onTab={onTab} />
    </div>
  );
}

function Notices({ view, onDrill }) {
  const n = view.notices;
  const st = Object.values(view.statuses || {});
  const notRead = Object.entries(view.statuses || {}).filter(([, s]) => !s.read).map(([k]) => k);
  const items = [];
  if (view.bank.current.incomplete || view.bank.escrow.incomplete) items.push(<button key="bank" type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onDrill({ kind: 'bank', group: view.bank.current.incomplete ? 'current' : 'escrow' })}><Tag tone="amber">Bank balances incomplete: {[...view.bank.current.attention, ...view.bank.escrow.attention].length} account(s) need attention</Tag></button>);
  if (n.earlier.count) items.push(<button key="earlier" type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onDrill({ kind: 'earlier' })}><Tag tone="violet">{inr(n.earlier.out)} outstanding on {n.earlier.count} invoice(s) dated before {monthLabel(view.from)} — not in this format</Tag></button>);
  if (n.mismatches.length) items.push(<button key="mm" type="button" style={{ ...C.link, textDecoration: 'none' }} onClick={() => onDrill({ kind: 'mismatch' })}><Tag tone="red">{n.mismatches.length} invoice(s) differ from Zoho's balance</Tag></button>);
  if (n.pending) items.push(<Tag key="pending" tone="amber">{n.pending} invoice(s) still being read from Zoho — figures fill in as they arrive</Tag>);
  if (notRead.length) items.push(<Tag key="nr" tone="amber">Invoices not read from Zoho yet for {notRead.join(', ')}</Tag>);
  if (st.some(s => (s.errors || []).length)) items.push(<Tag key="err" tone="red" title={st.flatMap(s => s.errors || []).join('\n')}>Last Zoho reading reported problems (see Settings)</Tag>);
  return (
    <div style={{ padding: '0.6rem 1.1rem', display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid #F0F2F1', alignItems: 'center' }}>
      {items.length ? items : <span style={S.small}>Bank balances complete, every invoice agrees with Zoho's balance.</span>}
    </div>
  );
}
