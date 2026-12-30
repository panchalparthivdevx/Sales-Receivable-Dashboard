import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { api, errMsg } from './api';
import { C, Btn, Modal, Note } from './ui';
import { Icon, Fld, DateBox, Money, dmy, dtmText } from './loanUi';

// Loans → Reports (30 Dec 2026) — the three reports of the user's "Loan Report Format.xlsx": 1. Monthly EMI Report, 2. Loan Details Report,
// 3. EMI & TDS Report. Figures come from the server (server/compliance2/loanReports.js, lib/loanReports.js) in paise; the filters of the
// format (Company Name, Type of Category, Type of Loan, Lender Name) apply to all three. Each report downloads to Excel in the format's
// layout. Report 3 is where the users enter the EMI Paid Date and EMI Paid Amount of an instalment.

const REPORTS = [
  ['emi', 'Monthly EMI Report', 'Principal, interest, EMI and closing balance of every loan, month by month, by type of category'],
  ['details', 'Loan Details Report', 'Each loan\'s terms, fixed deposit and closing balance as on a month, quarter or year end'],
  ['tds', 'EMI & TDS Report', 'Each instalment due in the period: TDS by category, net payable, and the EMI paid date and amount'],
];
const DETAIL_PERIODS = [['month', 'As on this Month End'], ['quarter', 'As on This Quarter End'], ['year', 'As on this Year End']];
const TDS_PERIODS = [['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Financial Year']];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthHead = ym => `${MON[+ym.slice(5, 7) - 1]}-${ym.slice(2, 4)}`;
const read = (k, d) => { try { return sessionStorage.getItem(k) || d; } catch (_) { return d; } };
const write = (k, v) => { try { sessionStorage.setItem(k, v); } catch (_) { /* optional */ } };

// ── Amounts (the server sends paise) ──────────────────────────────────────────
const isNum = p => p !== null && p !== undefined && p !== '' && !Number.isNaN(Number(p));
/** paise → "1,23,456.00"; nil → "–" (as the format's accounting style); not known → "" */
const amt = p => (!isNum(p) ? '' : Number(p) === 0 ? '–' : `${Number(p) < 0 ? '−' : ''}${(Math.abs(Number(p)) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const rs = p => (isNum(p) ? Number(p) / 100 : '');
const pct = v => (v === null || v === undefined || v === '' ? '' : `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 })}%`);
const S = {
  th: { padding: '8px 10px', fontSize: 10.5, fontWeight: 700, color: '#5F6680', textTransform: 'uppercase', letterSpacing: 0.4, background: '#F3F4FA', borderBottom: `1px solid ${C.border}`, borderRight: '1px solid #E7E9F2', whiteSpace: 'nowrap', textAlign: 'right' },
  td: { padding: '7px 10px', fontSize: 12.5, color: '#344054', borderBottom: '1px solid #EDF0F6', borderRight: '1px solid #F2F3F8', whiteSpace: 'nowrap', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
};
const left = { textAlign: 'left' };

// ── Excel (the format's layout: the report's name, period and filters first, then the table) ─────────────────────
function download({ file, title, meta, head, body, merges = [], widths, numFrom = 0, pctCols = [] }) {
  const aoa = [['Report Name:', title], ...meta, [], ...head, ...body];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const top = meta.length + 2;
  for (let r = top + head.length; r < aoa.length; r++) {
    for (let c = numFrom; c < (aoa[r] || []).length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === 'number') cell.z = pctCols.includes(c) ? '0.00"%"' : '#,##,##0.00';
    }
  }
  ws['!merges'] = merges.map(m => ({ s: { r: m[0] + top, c: m[1] }, e: { r: m[2] + top, c: m[3] } }));
  ws['!cols'] = widths.map(w => ({ wch: w }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
  XLSX.writeFile(wb, `${file}.xlsx`.replace(/[\\/:*?"<>|]+/g, '-'));
}

/** The pick-list of a filter */
function FSel({ label, value, onChange, options, all = 'All', width = 170 }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 130, flex: `1 1 ${width}px` }}>
      <span style={{ fontSize: 11, color: '#7C87A0', fontWeight: 650 }}>{label}</span>
      <select className="ln-input" value={value} onChange={e => onChange(e.target.value)} style={{ height: 34, fontSize: 12.5 }}>
        {all !== null && <option value="">{all}</option>}
        {options.map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}
      </select>
    </label>
  );
}
function MonthBox({ label, value, onChange }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 140, flex: '0 1 160px' }}>
      <span style={{ fontSize: 11, color: '#7C87A0', fontWeight: 650 }}>{label}</span>
      <input className="ln-input" type="month" value={value} onChange={e => { if (/^\d{4}-\d{2}$/.test(e.target.value)) onChange(e.target.value); }} style={{ height: 34, fontSize: 12.5 }} />
    </label>
  );
}
const Warn = ({ children }) => <div style={{ fontSize: 12, color: '#B54708', background: '#FFFAEB', border: '1px solid #FEDF89', borderRadius: 9, padding: '8px 12px', marginBottom: 10, lineHeight: 1.5 }}>{children}</div>;
const LoanLink = ({ row, onOpen }) => <button type="button" className="ln-link" style={{ fontSize: 11.5 }} title="Open the loan's details page" onClick={() => onOpen(row.loan_id)}>{row.loan_no}</button>;

// ── Report 1: Monthly EMI Report ──────────────────────────────────────────────
const W1 = 132, W2 = 250;                         // the two columns kept in view while the months scroll
function EmiReport({ data, onOpen }) {
  const n = data.months.length;
  const stick = (l, w, bg, extra) => ({ ...S.td, ...left, position: 'sticky', left: l, zIndex: 2, minWidth: w, maxWidth: w, width: w, background: bg, whiteSpace: 'normal', ...extra });
  const tint = i => (Math.floor(i / 4) % 2 ? '#FBFBFE' : '#fff');
  const cells = (list, bg, bold) => list.flatMap((c, i) => c.map((v, k) => (
    <td key={`${i}-${k}`} style={{ ...S.td, background: bg || tint(i * 4 + k), fontWeight: bold ? 700 : 400, color: k === 3 && !bold ? '#475467' : S.td.color, borderRight: k === 3 ? '1px solid #E3E6F0' : S.td.borderRight }}>{amt(v)}</td>
  )));
  return (
    <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '72vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: W1 + W2 + n * 4 * 118 }}>
        <thead>
          <tr style={{ height: 34 }}>
            <th rowSpan={2} style={{ ...S.th, ...left, position: 'sticky', left: 0, top: 0, zIndex: 4, width: W1, minWidth: W1 }}>Type of Category</th>
            <th rowSpan={2} style={{ ...S.th, ...left, position: 'sticky', left: W1, top: 0, zIndex: 4, width: W2, minWidth: W2, boxShadow: '6px 0 8px -6px rgba(16,24,40,0.14)' }}>Lender Name</th>
            {data.months.map((m, i) => <th key={m} colSpan={4} style={{ ...S.th, textAlign: 'center', position: 'sticky', top: 0, zIndex: 3, background: i % 2 ? '#ECEBFA' : '#F3F4FA', color: '#1B2452', fontSize: 12, textTransform: 'none' }}>{monthHead(m)}</th>)}
          </tr>
          <tr style={{ height: 30 }}>
            {data.months.flatMap((m, i) => ['Principal Amount', 'Interest Amount', 'EMI Amount', 'Closing Balance'].map(h => (
              <th key={`${m}-${h}`} style={{ ...S.th, position: 'sticky', top: 34, zIndex: 3, minWidth: 118, background: i % 2 ? '#F4F3FC' : '#F8F9FD', fontSize: 10 }}>{h}</th>
            )))}
          </tr>
        </thead>
        <tbody>
          {data.blocks.map(b => {
            if (b.kind === 'group') {
              const head = `${b.name}`;
              return (
                <React.Fragment key={b.id}>
                  {b.rows.length === 0 && (
                    <tr>
                      <td style={stick(0, W1, '#fff', { fontWeight: 700, color: '#1B2452' })}>{head}</td>
                      <td style={stick(W1, W2, '#fff', { color: C.faint, fontStyle: 'italic', boxShadow: '6px 0 8px -6px rgba(16,24,40,0.14)' })}>No loans in this category</td>
                      <td colSpan={n * 4} style={{ ...S.td, background: '#fff' }} />
                    </tr>
                  )}
                  {b.rows.map((r, i) => (
                    <tr key={r.loan_id}>
                      <td style={stick(0, W1, '#fff', { fontWeight: 700, color: '#1B2452' })}>{i === 0 ? head : ''}</td>
                      <td style={stick(W1, W2, '#fff', { boxShadow: '6px 0 8px -6px rgba(16,24,40,0.14)' })}>
                        <div style={{ fontWeight: 600, color: C.text }}>{r.lender || '—'}</div>
                        <div style={{ fontSize: 11, color: C.faint }}><LoanLink row={r} onOpen={onOpen} />{r.status !== 'Active' ? ` · ${r.status}` : ''}</div>
                        {r.no_schedule && <div style={{ fontSize: 11, color: '#B54708' }}>No repayment schedule saved</div>}
                      </td>
                      {cells(r.cells)}
                    </tr>
                  ))}
                  <tr>
                    <td style={stick(0, W1, '#F1F0FB', { fontWeight: 700, color: '#1B2452' })}>{`Total (${b.letter})`}</td>
                    <td style={stick(W1, W2, '#F1F0FB', { boxShadow: '6px 0 8px -6px rgba(16,24,40,0.14)' })} />
                    {cells(b.total, '#F1F0FB', true)}
                  </tr>
                </React.Fragment>
              );
            }
            const bg = b.kind === 'grand' ? '#E4E1FA' : '#EAF2FF';
            return (
              <tr key={b.kind}>
                <td colSpan={1} style={stick(0, W1, bg, { fontWeight: 800, color: '#1B2452' })}>{b.kind === 'grand' ? 'Grand Total' : 'Sub Total'}</td>
                <td style={stick(W1, W2, bg, { fontWeight: 700, color: '#1B2452', fontSize: 11.5, boxShadow: '6px 0 8px -6px rgba(16,24,40,0.14)' })}>{b.label}</td>
                {cells(b.cells, bg, true)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
function emiExcel(data, filterText) {
  const months = data.months;
  const head = [['Type of Category', 'Lender Name', 'Loan ID', ...months.flatMap(m => [monthHead(m), '', '', ''])], ['', '', '', ...months.flatMap(() => ['Principal Amount', 'Interest Amount', 'EMI Amount', 'Closing Balance'])]];
  const merges = [[0, 0, 1, 0], [0, 1, 1, 1], [0, 2, 1, 2], ...months.map((m, i) => [0, 3 + i * 4, 0, 6 + i * 4])];
  const flat = cells => cells.flatMap(c => c.map(rs));
  const body = [];
  for (const b of data.blocks) {
    if (b.kind === 'group') {
      if (!b.rows.length) body.push([b.name, 'No loans in this category', '']);
      b.rows.forEach((r, i) => body.push([i === 0 ? b.name : '', r.lender + (r.no_schedule ? ' (no repayment schedule saved)' : ''), r.loan_no, ...flat(r.cells)]));
      body.push([`Total (${b.letter})`, '', '', ...flat(b.total)]);
    } else body.push([b.label, '', '', ...flat(b.cells)]);
  }
  download({ file: `Monthly EMI Report - ${data.period.label}`, title: 'Monthly EMI Report', meta: [['Period:', data.period.label], ['Filter:', filterText], ['Prepared:', `${dtmText(new Date().toISOString())} IST — from each loan's active repayment schedule (scheduled amounts, not actual payments)`]],
    head, body, merges, widths: [20, 34, 24, ...months.flatMap(() => [16, 16, 16, 18])], numFrom: 3 });
}

// ── Report 2: Loan Details Report ─────────────────────────────────────────────
const D_COLS = [
  ['Company Name', r => r.company, 'l'], ['Lender Name', r => r.lender, 'l'], ['Type of Category', r => r.category, 'l'], ['Type of Loan', r => r.loan_type, 'l'],
  ['Sanction Amount', r => r.sanction, 'a'], ['Disbursed Amount', r => r.disbursed, 'a'], ['Rate of Interest', r => r.rate, 'p'], ['Tenure', r => r.tenure_text, 'l'],
  ['ESCROW Mechanism', r => r.escrow, 'l'], ['Start Date', r => r.start_date, 'd'], ['End Date', r => r.end_date, 'd'], ['Fixed Deposit %', r => r.fd_pct, 'p'],
  ['Fixed Deposit Amount', r => r.fd_amount, 'a'], ['Repayment Frequency', r => r.frequency, 'l'], ['Monthly EMI Amount', r => r.emi, 'a'], ['Closing Balance', r => r.closing, 'a'],
];
const TOTAL_OF = { 'Sanction Amount': 'sanction', 'Disbursed Amount': 'disbursed', 'Fixed Deposit Amount': 'fd_amount', 'Monthly EMI Amount': 'emi', 'Closing Balance': 'closing' };
function DetailsReport({ data, onOpen }) {
  const cell = (r, [h, get, t]) => {
    const v = get(r);
    if (h === 'Fixed Deposit %' || h === 'Fixed Deposit Amount') {
      if (r.fd_state === 'na') return <span style={{ color: C.faint }}>Not applicable</span>;
      if (r.fd_state === 'none') return <span style={{ color: C.faint }} title="No fixed deposit recorded on the loan's Fixed Deposit tab">—</span>;
    }
    if (h === 'Fixed Deposit %' && v !== null && r.fd_pct_source !== 'entered') return <span title={`FD % on Loan ${r.fd_pct_missing ? `not entered for ${r.fd_pct_missing} FD${r.fd_pct_missing === 1 ? '' : 's'}` : 'not entered'} — worked out: FDs held ÷ Disbursed Amount`}>{pct(v)}<div style={{ fontSize: 10.5, color: '#B54708' }}>worked out</div></span>;
    if (h === 'Fixed Deposit %' && v !== null && r.fd_pct_worked !== null && r.fd_pct_worked !== v) return <span title={`As entered on the FDs (FD % on Loan); FDs held are ${r.fd_pct_worked}% of the Disbursed Amount`}>{pct(v)}</span>;
    if (h === 'Rate of Interest') return <>{pct(v)}{r.rate_revised && <div title={r.rate_revised} style={{ fontSize: 10.5, color: '#B54708' }}>revised</div>}</>;
    if ((h === 'Monthly EMI Amount' || h === 'Closing Balance') && r.no_schedule) return <span style={{ color: '#B54708', fontSize: 11.5 }} title="Save the loan's repayment schedule (Loan Details → Repayment Schedule)">No schedule</span>;
    if (h === 'Monthly EMI Amount' && v !== null && !r.emi_equal) return <span title="The instalments differ — the most common one">{amt(v)} *</span>;
    if (t === 'a') return amt(v);
    if (t === 'p') return pct(v);
    if (t === 'd') return v ? dmy(v) : '—';
    return v || '—';
  };
  return (
    <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '72vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: 2100 }}>
        <thead>
          <tr>
            <th style={{ ...S.th, ...left, position: 'sticky', top: 0, left: 0, zIndex: 4 }}>Loan ID</th>
            {D_COLS.map(([h, , t]) => <th key={h} style={{ ...S.th, ...(t === 'l' || t === 'd' ? left : {}), position: 'sticky', top: 0, zIndex: 3, whiteSpace: h === 'Repayment Frequency' ? 'normal' : 'nowrap', minWidth: h === 'Repayment Frequency' ? 170 : undefined }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 && <tr><td colSpan={D_COLS.length + 1} style={{ ...S.td, ...left, color: C.muted, padding: 22, textAlign: 'center' }}>No loan running on {dmy(data.period.as_on)} matches these filters.</td></tr>}
          {data.rows.map(r => (
            <tr key={r.loan_id}>
              <td style={{ ...S.td, ...left, position: 'sticky', left: 0, background: '#fff', zIndex: 1 }}><LoanLink row={r} onOpen={onOpen} />{r.status !== 'Active' && <div style={{ fontSize: 10.5, color: C.faint }}>{r.status}</div>}</td>
              {D_COLS.map(c => <td key={c[0]} style={{ ...S.td, ...(c[2] === 'l' || c[2] === 'd' ? left : {}), whiteSpace: c[0] === 'Repayment Frequency' || c[0] === 'Company Name' ? 'normal' : 'nowrap', minWidth: c[0] === 'Company Name' ? 180 : undefined }}>{cell(r, c)}</td>)}
            </tr>
          ))}
        </tbody>
        {data.rows.length > 0 && (
          <tfoot>
            <tr>
              <td style={{ ...S.td, ...left, fontWeight: 800, background: '#F1F0FB', position: 'sticky', left: 0 }}>Total</td>
              {D_COLS.map(([h]) => <td key={h} style={{ ...S.td, fontWeight: 700, background: '#F1F0FB' }}>{TOTAL_OF[h] ? amt(data.totals[TOTAL_OF[h]]) : ''}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
function detailsExcel(data, filterText) {
  const val = (r, [h, get, t]) => {
    const v = get(r);
    if ((h === 'Fixed Deposit %' || h === 'Fixed Deposit Amount') && r.fd_state !== 'ok') return r.fd_state === 'na' ? 'Not applicable' : '';
    if ((h === 'Monthly EMI Amount' || h === 'Closing Balance') && r.no_schedule) return 'No repayment schedule saved';
    if (t === 'a') return rs(v);
    if (t === 'p') return v === null || v === undefined ? '' : Number(v);
    if (t === 'd') return v ? dmy(v) : '';
    return v || '';
  };
  const head = [['Loan ID', ...D_COLS.map(c => c[0])]];
  const body = [...data.rows.map(r => [r.loan_no, ...D_COLS.map(c => val(r, c))]), ['Total', ...D_COLS.map(([h]) => (TOTAL_OF[h] ? rs(data.totals[TOTAL_OF[h]]) : ''))]];
  const pc = [1 + D_COLS.findIndex(c => c[0] === 'Rate of Interest'), 1 + D_COLS.findIndex(c => c[0] === 'Fixed Deposit %')];
  download({ file: `Loan Details Report - as on ${dmy(data.period.as_on).replace(/\//g, '-')}`, title: 'Loan Details Report', meta: [['Period:', `${data.period.label} — as on ${dmy(data.period.as_on)}`], ['Filter:', filterText], ['Prepared:', `${dtmText(new Date().toISOString())} IST — Monthly EMI and Closing Balance as per each loan's active repayment schedule (scheduled, not actual payments)`],
    ['Fixed Deposit %:', (() => { const w = data.rows.filter(r => r.fd_state === 'ok' && r.fd_pct !== null && r.fd_pct_source !== 'entered').map(r => r.loan_no); return `as entered on the FDs (FD % on Loan, active FDs added up)${w.length ? ` — not entered, worked out as FDs held ÷ Disbursed Amount for: ${w.join(', ')}` : ''}`; })()]],
    head, body, widths: [24, 34, 30, 18, 14, 18, 18, 12, 22, 12, 12, 12, 12, 18, 30, 18, 20], numFrom: 1, pctCols: pc });
}

// ── Report 3: EMI & TDS Report ────────────────────────────────────────────────
const TDS_TITLE = { bank: 'No TDS for a bank', no: 'TDS Applicable: No', dd: 'TDS Applicable: Yes · Direct Debit', reimb: 'TDS Applicable: Yes · Reimbursement', unfilled: 'TDS Applicable is not filled for this loan — Edit Loan to answer it', orphan: '' };
function PaidModal({ row, onClose, onSaved, toast }) {
  const [f, setF] = useState({ paid_date: row.paid ? row.paid.date : '', amount: row.paid ? String(row.paid.amount / 100) : '', remarks: row.paid ? row.paid.remarks : '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const save = async clear => {
    setBusy(true); setErrs({});
    try {
      const r = await api.loanEmiPaid({ loan_id: row.loan_id, due_date: row.due_date, rev: row.paid_rev, ...(clear ? { paid_date: '', amount: '', remarks: f.remarks } : f) });
      toast.ok(r.message); onSaved();
    } catch (e) { setErrs((e.response && e.response.data && e.response.data.errors) || {}); toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`EMI paid · ${row.loan_no} · due ${dmy(row.due_date)}`} onClose={onClose} width={560}>
      <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 14, lineHeight: 1.55 }}>
        {row.lender} · {row.category}{row.orphan ? ' · this date is no longer in the loan\'s repayment schedule' : <> · Principal ₹{amt(row.principal)} + Interest ₹{amt(row.interest)}{isNum(row.net_payable) && <> · <b>Net Payable ₹{amt(row.net_payable)}</b></>}</>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <Fld id="lr-paid-date" label="EMI Paid Date" required error={errs.paid_date}>
          <DateBox id="lr-paid-date" value={f.paid_date} onChange={v => setF(x => ({ ...x, paid_date: v }))} invalid={!!errs.paid_date} label="EMI Paid Date" />
        </Fld>
        <Fld id="lr-paid-amt" label="EMI Paid Amount" required error={errs.amount}
          hint={isNum(row.net_payable) ? <button type="button" className="ln-link" style={{ fontSize: 11.5 }} onClick={() => setF(x => ({ ...x, amount: String(row.net_payable / 100) }))}>Use Net Payable ₹{amt(row.net_payable)}</button> : null}>
          <Money id="lr-paid-amt" value={f.amount} onChange={v => setF(x => ({ ...x, amount: v }))} invalid={!!errs.amount} label="EMI Paid Amount" />
        </Fld>
        <Fld id="lr-paid-rem" label="Remarks" style={{ gridColumn: '1 / -1' }} hint="Optional — e.g. the bank reference / UTR">
          <input id="lr-paid-rem" className="ln-input" maxLength={300} value={f.remarks} onChange={e => setF(x => ({ ...x, remarks: e.target.value }))} />
        </Fld>
      </div>
      {row.paid && <div style={{ fontSize: 11.5, color: C.faint, marginTop: 12 }}>Last entered by {row.paid.by} on {dtmText(row.paid.at)} IST. Every change is kept in the loan's change history.</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
        {row.paid && <Btn kind="ghost" onClick={() => save(true)} disabled={busy} style={{ marginRight: 'auto', color: C.red }}>Clear payment</Btn>}
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={() => save(false)} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </div>
    </Modal>
  );
}
const T_COLS = [
  ['Principal Amount', 'principal'], ['Interest Amount', 'interest'], ['TDS Section', 'section'], ['TDS %', 'pct'], ['TDS Amount', 'tds'], ['Net Interest Amount', 'net_interest'],
  ['Net Payable Amount', 'net_payable'], ['EMI Paid Date', 'paid_date'], ['EMI Paid Amount', 'paid'], ['TDS Reimbursement', 'reimb'],
];
function TdsReport({ data, onOpen, canEdit, onEdit }) {
  const cell = (r, k) => {
    if (r.orphan && ['principal', 'interest', 'tds', 'net_interest', 'net_payable', 'reimb'].includes(k)) return <span style={{ color: C.faint }}>—</span>;
    if (k === 'section') return r.section ? <span title={r.assumed ? 'A category your team added: treated as 194A' : ''}>{r.section}{r.assumed ? ' *' : ''}</span> : <span style={{ color: C.faint }} title="No TDS for a bank">—</span>;
    if (k === 'pct') return r.pct ? `${r.pct}%` : <span style={{ color: C.faint }}>—</span>;
    if ((k === 'tds' || k === 'reimb' || k === 'net_interest' || k === 'net_payable') && r.state === 'unfilled') return <span style={{ color: '#B54708', fontSize: 11.5 }} title={TDS_TITLE.unfilled}>{k === 'tds' ? 'TDS not filled' : '—'}</span>;
    if (k === 'tds' || k === 'reimb') return <span title={TDS_TITLE[r.state]}>{amt(r[k])}</span>;
    if (k === 'paid_date') return r.paid ? dmy(r.paid.date) : '';
    if (k === 'paid') {
      const v = r.paid ? amt(r.paid.amount) : '';
      const diff = r.paid && isNum(r.net_payable) && r.paid.amount !== r.net_payable;
      return <>{v}{diff && <div title={`Net Payable is ₹${amt(r.net_payable)}`} style={{ fontSize: 10.5, color: '#B54708' }}>differs by ₹{amt(Math.abs(r.paid.amount - r.net_payable))}</div>}</>;
    }
    return amt(r[k]);
  };
  const totals = { principal: data.totals.principal, interest: data.totals.interest, tds: data.totals.tds, net_interest: data.totals.net_interest, net_payable: data.totals.net_payable, paid: data.totals.paid, reimb: data.totals.reimb };
  return (
    <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '72vh', border: `1px solid ${C.border}`, borderRadius: 11 }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: 1900 }}>
        <thead>
          <tr>
            {['EMI Due Date', 'Loan ID', 'Lender Name', 'Loan Category'].map((h, i) => <th key={h} style={{ ...S.th, ...left, position: 'sticky', top: 0, zIndex: 3, minWidth: i === 2 ? 200 : undefined }}>{h}</th>)}
            {T_COLS.map(([h]) => <th key={h} style={{ ...S.th, ...(h === 'EMI Paid Date' || h === 'TDS Section' ? left : {}), position: 'sticky', top: 0, zIndex: 3, background: h.startsWith('EMI Paid') ? '#EEF7F1' : S.th.background }}>{h}</th>)}
            {canEdit && <th style={{ ...S.th, position: 'sticky', top: 0, right: 0, zIndex: 4 }} aria-label="Action" />}
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 && <tr><td colSpan={T_COLS.length + 5} style={{ ...S.td, ...left, color: C.muted, padding: 22, textAlign: 'center' }}>No instalment falls due in this period for the loans chosen.</td></tr>}
          {data.rows.map(r => (
            <tr key={r.key}>
              <td style={{ ...S.td, ...left }}>{dmy(r.due_date)}</td>
              <td style={{ ...S.td, ...left }}><LoanLink row={r} onOpen={onOpen} /></td>
              <td style={{ ...S.td, ...left, whiteSpace: 'normal' }}>{r.lender || '—'}{r.orphan && <div style={{ fontSize: 10.5, color: '#B54708' }}>This date is no longer in the repayment schedule</div>}</td>
              <td style={{ ...S.td, ...left }}>{r.category || '—'}</td>
              {T_COLS.map(([h, k]) => <td key={h} style={{ ...S.td, ...(k === 'paid_date' || k === 'section' ? left : {}), background: k === 'paid_date' || k === 'paid' ? '#F7FBF8' : undefined }}>{cell(r, k)}</td>)}
              {canEdit && (
                <td style={{ ...S.td, position: 'sticky', right: 0, background: '#fff', boxShadow: '-6px 0 8px -6px rgba(16,24,40,0.14)' }}>
                  <button type="button" className="ln-link" style={{ fontSize: 12 }} onClick={() => onEdit(r)}>{r.paid ? 'Edit paid' : '+ Enter paid'}</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
        {data.rows.length > 0 && (
          <tfoot>
            <tr>
              <td colSpan={4} style={{ ...S.td, ...left, fontWeight: 800, background: '#F1F0FB' }}>Total ({data.rows.length} instalment{data.rows.length === 1 ? '' : 's'})</td>
              {T_COLS.map(([h, k]) => <td key={h} style={{ ...S.td, fontWeight: 700, background: '#F1F0FB' }}>{k in totals ? amt(totals[k]) : ''}</td>)}
              {canEdit && <td style={{ ...S.td, background: '#F1F0FB' }} />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
function tdsExcel(data, filterText) {
  const head = [['EMI Due Date', 'Loan ID', 'Lender Name', 'Loan Category', ...T_COLS.map(c => c[0])]];
  const v = (r, k) => {
    if (r.orphan && ['principal', 'interest', 'tds', 'net_interest', 'net_payable', 'reimb'].includes(k)) return '';
    if (k === 'section') return r.section || '';
    if (k === 'pct') return r.pct ? Number(r.pct) : '';
    if (r.state === 'unfilled' && ['tds', 'reimb', 'net_interest', 'net_payable'].includes(k)) return k === 'tds' ? 'TDS Applicable not filled' : '';
    if (k === 'paid_date') return r.paid ? dmy(r.paid.date) : '';
    if (k === 'paid') return r.paid ? rs(r.paid.amount) : '';
    return rs(r[k]);
  };
  const body = [...data.rows.map(r => [dmy(r.due_date), r.loan_no, r.lender, r.category, ...T_COLS.map(([, k]) => v(r, k))]),
    ['Total', '', '', '', ...T_COLS.map(([, k]) => (['principal', 'interest', 'tds', 'net_interest', 'net_payable', 'paid', 'reimb'].includes(k) ? rs(data.totals[k]) : ''))]];
  download({ file: `EMI and TDS Report - ${data.period.label}`, title: 'EMI & TDS Report', meta: [['Period:', `${data.period.label} (due dates ${dmy(data.period.from)} to ${dmy(data.period.to)})`], ['Filter:', filterText],
    ['TDS:', 'Section by category: NBFC, ICD 194A · NCD 193 · Sale & Lease Back 194I · Bank none; 10% except Bank. TDS Amount only with TDS Applicable = Yes and Direct Debit; TDS Reimbursement only with Reimbursement.']],
  head, body, widths: [13, 24, 34, 18, 18, 18, 12, 8, 16, 20, 20, 14, 18, 18], numFrom: 4, pctCols: [7] });
}

// ── The Reports sub-tab ───────────────────────────────────────────────────────
export default function LoanReports({ lm, toast, stamp, onOpen, onEditLoan }) {
  const thisMonth = (lm.today || new Date().toISOString().slice(0, 10)).slice(0, 7);
  const [rep, setRepRaw] = useState(() => read('c2_loan_report', 'emi'));
  const [f, setF] = useState({ entity: '', category: '', type: '', lender: '' });
  const [fy, setFy] = useState(lm.fy || '');
  const [dp, setDp] = useState({ period: 'month', month: thisMonth });
  const [tp, setTp] = useState({ period: 'month', month: thisMonth });
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [paidRow, setPaidRow] = useState(null);
  const [tick, setTick] = useState(0);
  // the report already shown is kept (clicking its card again used to clear the table until a filter changed); another report's data is
  // never shown for this one (d below)
  const setRep = r => { if (r === rep) return; setRepRaw(r); write('c2_loan_report', r); };
  const params = useMemo(() => ({ ...f, ...(rep === 'emi' ? { fy } : rep === 'details' ? dp : tp) }), [rep, f, fy, dp, tp]);
  useEffect(() => {
    let live = true;
    setLoading(true); setErr('');
    const call = rep === 'emi' ? api.loanReportEmi : rep === 'details' ? api.loanReportDetails : api.loanReportTds;
    call(params).then(d => { if (live) setData({ rep, ...d }); }).catch(e => { if (live) setErr(errMsg(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [rep, params, tick, stamp]);
  const reload = () => setTick(t => t + 1);
  const d = data && data.rep === rep ? data : null;
  const name = (list, id, key = 'name') => (list.find(x => x.id === id) || {})[key] || '';
  const filterText = [`Company Name: ${f.entity ? name(lm.entities, f.entity, 'legal_name') : 'All'}`, `Type of Category: ${f.category ? name(lm.categories, f.category) : 'All'}`,
    `Type of Loan: ${f.type || 'All'}`, `Lender Name: ${f.lender ? name(lm.lenders, f.lender) : 'All'}`].join(' · ');
  const filtered = Object.values(f).some(Boolean);
  const exportNow = () => { if (!d) return; if (rep === 'emi') emiExcel(d, filterText); else if (rep === 'details') detailsExcel(d, filterText); else tdsExcel(d, filterText); };
  const fyOptions = [...new Set([lm.fy, fy !== 'all' ? fy : '', ...(d && rep === 'emi' ? d.fys : [])].filter(Boolean))].sort();

  return (
    <section aria-label="Loan reports">
      <div role="tablist" aria-label="Loan reports" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, marginBottom: 14 }}>
        {REPORTS.map(([id, title, sub], i) => (
          <button key={id} type="button" role="tab" aria-selected={rep === id} onClick={() => setRep(id)}
            style={{ textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', borderRadius: 12, padding: '12px 14px', border: `1px solid ${rep === id ? '#B9AEF0' : C.border}`, background: rep === id ? '#F3F0FE' : '#fff', boxShadow: rep === id ? '0 0 0 3px #EEEBFD' : 'none', display: 'flex', gap: 11, alignItems: 'flex-start' }}>
            <span aria-hidden="true" style={{ flex: 'none', width: 28, height: 28, borderRadius: 8, background: rep === id ? '#5543B2' : '#EEEBFC', color: rep === id ? '#fff' : '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 13 }}>{i + 1}</span>
            <span><span style={{ display: 'block', fontSize: 13.5, fontWeight: 750, color: '#1B2452' }}>{title}</span><span style={{ display: 'block', fontSize: 11.5, color: C.muted, marginTop: 3, lineHeight: 1.45 }}>{sub}</span></span>
          </button>
        ))}
      </div>

      <section style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
          <span aria-hidden="true" style={{ width: 36, height: 36, borderRadius: 10, background: '#EEEBFC', color: '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="loan" /></span>
          <div style={{ flex: 1, minWidth: 220 }}>
            <h3 style={{ margin: 0, fontSize: 16, color: '#1B2452' }}>{REPORTS.find(r => r[0] === rep)[1]}</h3>
            <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
              {!d ? ' ' : rep === 'emi' ? `${d.period.label} · ${d.counts.loans} loan${d.counts.loans === 1 ? '' : 's'}` : rep === 'details' ? `${d.period.label} · as on ${dmy(d.period.as_on)} · ${d.counts.loans} loan${d.counts.loans === 1 ? '' : 's'}`
                : `${d.period.label} · due ${dmy(d.period.from)} to ${dmy(d.period.to)} · ${d.counts.rows} instalment${d.counts.rows === 1 ? '' : 's'}, ${d.counts.paid} marked paid`}
            </div>
          </div>
          <Btn kind="soft" onClick={exportNow} disabled={!d || loading}>Download Excel</Btn>
        </div>

        <div className="c2-noprint" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 12 }}>
          {rep === 'emi' && <FSel label="Period" all={null} value={fy} onChange={setFy} options={[...fyOptions.map(y => [y, `FY ${y} (Apr-${y.slice(2, 4)} to Mar-${y.slice(5)})`]), ['all', 'All years']]} width={220} />}
          {rep === 'details' && <><FSel label="Period" all={null} value={dp.period} onChange={v => setDp(x => ({ ...x, period: v }))} options={DETAIL_PERIODS} width={200} /><MonthBox label="Of the month" value={dp.month} onChange={v => setDp(x => ({ ...x, month: v }))} /></>}
          {rep === 'tds' && <><FSel label="Instalments due in the" all={null} value={tp.period} onChange={v => setTp(x => ({ ...x, period: v }))} options={TDS_PERIODS} width={170} /><MonthBox label="Holding the month" value={tp.month} onChange={v => setTp(x => ({ ...x, month: v }))} /></>}
          <FSel label="Company Name" value={f.entity} onChange={v => setF(x => ({ ...x, entity: v }))} options={lm.entities.map(e => [e.id, e.short_code || e.legal_name])} />
          <FSel label="Type of Category" value={f.category} onChange={v => setF(x => ({ ...x, category: v }))} options={lm.categories.map(c => [c.id, c.name])} />
          <FSel label="Type of Loan" value={f.type} onChange={v => setF(x => ({ ...x, type: v }))} options={lm.constants.loan_types.map(t => [t, t])} />
          <FSel label="Lender Name" value={f.lender} onChange={v => setF(x => ({ ...x, lender: v }))} options={lm.lenders.map(l => [l.id, l.name])} width={220} />
          {filtered && <Btn kind="ghost" small onClick={() => setF({ entity: '', category: '', type: '', lender: '' })}>Clear filters</Btn>}
        </div>

        {err && <Note tone="error">{err} <button type="button" className="ln-link" onClick={reload}>Try again</button></Note>}
        {loading && !d && <div style={{ padding: 24, textAlign: 'center', color: C.muted, fontSize: 13 }}>Preparing the report…</div>}
        {d && (
          <>
            {rep === 'emi' && d.period.capped && <Warn>Only the first {d.months.length} months are shown — choose a financial year to see the rest.</Warn>}
            {d.counts.no_schedule > 0 && rep !== 'tds' && <Warn>{d.counts.no_schedule} loan{d.counts.no_schedule === 1 ? ' has' : 's have'} no repayment schedule saved, so {rep === 'emi' ? 'its instalments and balances are blank' : 'the Monthly EMI Amount and Closing Balance are not known'}. Open the loan → Repayment Schedule to prepare or import it.</Warn>}
            {rep === 'tds' && d.unfilled.length > 0 && (
              <Warn>
                <b>TDS Applicable is not filled</b> for {d.unfilled.length} loan{d.unfilled.length === 1 ? '' : 's'} here, so no TDS, Net Interest or Net Payable is worked for {d.unfilled.length === 1 ? 'it' : 'them'}:{' '}
                {d.unfilled.map((u, i) => <React.Fragment key={u.loan_id}>{i ? ', ' : ''}{lm.can_edit && onEditLoan ? <button type="button" className="ln-link" style={{ fontSize: 12 }} title="Edit Loan → 02. Loan & Financial Details → TDS Applicable" onClick={() => onEditLoan(u.loan_id)}>{u.loan_no}</button> : u.loan_no} ({u.lender})</React.Fragment>)}.
              </Warn>
            )}
            {rep === 'tds' && d.no_schedule.length > 0 && <Warn>No repayment schedule saved for {d.no_schedule.length} loan{d.no_schedule.length === 1 ? '' : 's'}, so {d.no_schedule.length === 1 ? 'its' : 'their'} instalments cannot be listed: {d.no_schedule.map(x => x.loan_no).join(', ')}.</Warn>}
            {rep === 'emi' && <EmiReport data={d} onOpen={onOpen} />}
            {rep === 'details' && <DetailsReport data={d} onOpen={onOpen} />}
            {rep === 'tds' && <TdsReport data={d} onOpen={onOpen} canEdit={!!d.can_edit} onEdit={setPaidRow} />}
            <div style={{ fontSize: 11.5, color: C.faint, marginTop: 10, lineHeight: 1.55 }}>
              {rep === 'emi' && 'Amounts in ₹ from each loan\'s active repayment schedule — scheduled instalments, not actual payments. Closing Balance = the balance at the month end. Drafts and cancelled loans are left out; a closed or foreclosed loan stops at its closing date.'}
              {rep === 'details' && 'Rate of Interest as in force on the date (revisions included). Fixed Deposit % = fixed deposits held on the date ÷ Disbursed Amount. Monthly EMI Amount = the regular instalment of the active repayment schedule (* when the instalments differ); Closing Balance = the scheduled balance on the date, not based on payments.'}
              {rep === 'tds' && 'TDS Section by category: NBFC, ICD → 194A · NCD → 193 · Sale & Lease Back → 194I · Bank → none (no TDS worked). TDS % = 10% except Bank. TDS Amount only when the loan says TDS Applicable = Yes with Direct Debit; TDS Reimbursement only with Reimbursement. Net Interest = Interest − TDS Amount; Net Payable = Principal + Net Interest. EMI Paid Date and Amount are entered by your team (+ Enter paid).'}
            </div>
          </>
        )}
      </section>
      {paidRow && <PaidModal row={paidRow} toast={toast} onClose={() => setPaidRow(null)} onSaved={() => { setPaidRow(null); reload(); }} />}
    </section>
  );
}
