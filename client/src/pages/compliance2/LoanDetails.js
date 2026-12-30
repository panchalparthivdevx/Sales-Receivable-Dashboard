import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Note, Empty } from './ui';
import { Icon, Confirm, LoanStatus, rupee, dmy, dtmText } from './loanUi';
import { Row, Block, grid, EscrowBlock, ClientsBlock, ContactsBlock, LoanHistory } from './LoanRegister';
import { SourceChip, R2 } from './loanSched';
import LoanSchedule from './LoanSchedule';
import LoanFd from './LoanFd';
import LoanDocs from './LoanDocs';
import { TermsPanels } from './loanTermsUi';

// Loans → a loan's details page (21 Dec 2026), opened by clicking a Loan ID in the Loan Register: the header, ten summary cards and the
// tabs Loan Overview | Repayment Schedule | Fixed Deposit | Documents. Server: server/compliance2/loanDetails.js (GET /loans/:id/details).
// A figure that is not recorded shows "Not Available" — never ₹0, and a scheduled instalment is never treated as paid (repayments are
// not recorded yet: the Outstanding Principal stays Not Available, with the scheduled figure as a note).

const TABS = [['overview', 'Loan Overview'], ['schedule', 'Repayment Schedule'], ['fd', 'Fixed Deposit'], ['docs', 'Documents']];
const readTab = () => { try { const t = sessionStorage.getItem('c2_loan_tab'); return TABS.some(x => x[0] === t) ? t : 'overview'; } catch (_) { return 'overview'; } };
const NA = 'Not Available';
const rateText = v => (v === null || v === undefined || v === '' ? null : `${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}% p.a.`);
const money = v => (v === null || v === undefined ? null : rupee(v));

const EXTRA = {
  percent: 'M19 5L5 19M7.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM16.5 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  trend: 'M3 17l6-6 4 4 8-8M14 7h7v7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  safe: 'M4 5h16v14H4zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 19v2M16 19v2',
  hand: 'M4 15h4l5 2h4a2 2 0 0 0 0-4h-3M8 15V9h3l4 2M2 13h2v6H2z',
};
const CardIcon = ({ name }) => (['building', 'coins', 'bank', 'calendar', 'loan'].includes(name)
  ? <Icon name={name} size={18} />
  : <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={EXTRA[name]} /></svg>);
const TONES = { lav: ['#5543B2', '#EEEBFC'], teal: ['#0E7C78', '#E6F6F5'], amber: ['#9A6A12', '#FBF3E2'], rose: ['#B23A52', '#FCEBEE'], blue: ['#175CD3', '#EFF8FF'] };

function Card({ icon, tone, label, value, note }) {
  const [c, bg] = TONES[tone] || TONES.lav;
  const missing = value === null || value === undefined || value === '';
  return (
    <div style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: '14px 14px 12px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <span aria-hidden="true" style={{ width: 32, height: 32, borderRadius: 9, background: bg, color: c, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}><CardIcon name={icon} /></span>
        <span style={{ fontSize: 11, fontWeight: 700, color: '#7C87A0', textTransform: 'uppercase', letterSpacing: 0.4, lineHeight: 1.3 }}>{label}</span>
      </div>
      <div style={{ fontSize: missing ? 14 : 17, fontWeight: missing ? 600 : 780, color: missing ? C.faint : '#1B2452', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere', fontStyle: missing ? 'italic' : 'normal' }}>{missing ? NA : value}</div>
      {note && <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.4 }}>{note}</div>}
    </div>
  );
}

function Overview({ d, toast, goSchedule }) {
  const L = d.loan, S = d.schedule;
  return (
    <div>
      <Block title="Company & Lender Details">
        <div style={grid}><Row k="Company Name" v={L.company} /><Row k="Lender Name" v={L.lender} /><Row k="Type of Category" v={L.category} /><Row k="Type of Loan" v={L.loan_type} /></div>
      </Block>
      <Block title="Loan & Financial Details">
        <div style={grid}>
          <Row k="Sanction Amount" v={money(L.sanction) || NA} /><Row k="Disbursed Amount" v={money(L.disbursed) || NA} />
          <Row k="Undisbursed Amount" v={L.undisbursed === null || L.undisbursed === undefined ? NA : <span style={{ color: L.undisbursed < 0 ? C.red : undefined, fontWeight: 700 }}>{rupee(L.undisbursed)}</span>} />
          <Row k="Rate of Interest" v={rateText(L.rate) || NA} /><Row k="Type of Rate" v={L.rate_type} /><Row k="Method of Calculating Interest" v={L.interest_method === 'Fixed' ? 'Fixed (flat)' : L.interest_method} />
          <Row k="Tenure" v={L.tenure_text} /><Row k="Start Date" v={L.start_date ? dmy(L.start_date) : ''} />
          <Row k="End Date" v={<>{L.end_date ? dmy(L.end_date) : NA}{L.tenure_mismatch && <div style={{ fontSize: 11.5, color: '#B54708' }}>⚠ Tenure gives {dmy(L.suggested_end)}</div>}</>} />
          <Row k="ESCROW Mechanism" v={L.escrow} />
          <Row k="TDS Applicable" v={L.tds_applicable || <span style={{ color: C.faint, fontStyle: 'italic' }}>Not filled — Edit Loan to add it</span>} />
          {L.tds_applicable === 'Yes' && <Row k="TDS Mode" v={L.tds_mode} />}
          {L.closed_on && <Row k={`${L.status} on`} v={dmy(L.closed_on)} />}
        </div>
      </Block>
      <Block title="Repayment Terms & Frequency">
        <TermsPanels terms={d.terms} legs={d.legs} changed={d.terms_changed} />
      </Block>
      <Block title="Repayment Schedule" right={<Btn kind="ghost" small onClick={goSchedule}>{S ? 'Open schedule' : 'Prepare schedule'}</Btn>}>
        {!S ? <div style={{ fontSize: 13, color: C.muted }}>No repayment schedule saved yet{d.has_draft ? ' (a draft is saved)' : ''}.</div> : (
          <div style={grid}>
            <Row k="Source" v={<SourceChip label={S.source_label} extra={S.revision ? 'rate revised' : ''} />} /><Row k="Version" v={`V${S.v} · ${dtmText(S.at)} · ${S.by}`} />
            <Row k="Instalments" v={`${S.kpis.instalments} (${S.kpis.remaining} remaining)`} /><Row k="First / Last EMI" v={`${dmy(S.kpis.first_date)} → ${dmy(S.kpis.last_date)}`} />
            <Row k="Total Principal" v={R2(S.kpis.total_principal)} /><Row k="Total Interest" v={R2(S.kpis.total_interest)} /><Row k="Total Repayment" v={R2(S.kpis.total_repayment)} />
            <Row k="Scheduled Outstanding" v={<>{R2(S.kpis.scheduled_outstanding)}<div style={{ fontSize: 11, color: C.faint }}>as on {dmy(d.today)} · as per schedule, not actual</div></>} />
          </div>
        )}
      </Block>
      <EscrowBlock loan={L} toast={toast} />
      <ClientsBlock loan={L} />
      <ContactsBlock loan={L} />
      <Block title="Record">
        <div style={grid}>
          <Row k="Created by" v={`${L.created_by} · ${dtmText(L.created_at)}`} /><Row k="Last changed by" v={`${L.modified_by} · ${dtmText(L.modified_at)}`} />
          <Row k="Status history" v={(L.status_log || []).map((s, i) => <div key={i} style={{ fontSize: 12 }}>{s.from ? `${s.from} → ` : ''}{s.to} · {dtmText(s.at)} · {s.by}{s.reason ? ` — ${s.reason}` : ''}</div>)} />
        </div>
      </Block>
    </div>
  );
}

export default function LoanDetails({ id, toast, onDirty, onBack, onEdit, onChanged, demo }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [tab, setTabRaw] = useState(readTab);
  const [ask, setAsk] = useState(null);
  const [hist, setHist] = useState(false);
  const [importDoc, setImportDoc] = useState(null);
  const dirty = useRef(false);
  const load = useCallback(() => api.loanDetails(id).then(r => { setD(r); setErr(''); }).catch(e => setErr(errMsg(e))), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { try { sessionStorage.setItem('c2_loan_tab', tab); } catch (_) { /* optional */ } }, [tab]);
  const markDirty = useCallback(v => { dirty.current = v; if (onDirty) onDirty(v); }, [onDirty]);
  const setTab = t => { if (t === tab) return; const go = () => { markDirty(false); setTabRaw(t); }; if (dirty.current) setAsk({ go }); else go(); };
  const changed = useCallback(() => { load(); if (onChanged) onChanged(); }, [load, onChanged]);
  const clearImport = useCallback(() => setImportDoc(null), []);
  if (err) return <div><button type="button" className="ln-link" onClick={onBack}>← Loan Register</button><Note tone="error" style={{ marginTop: 12 }}>{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note></div>;
  if (!d) return <Empty>Loading the loan…</Empty>;
  const L = d.loan, K = d.cards;
  const count = { schedule: d.versions ? `V${d.schedule ? d.schedule.v : d.versions}` : d.has_draft ? 'draft' : '', fd: d.fd_applicable === 'No' ? 'N/A' : d.fd_count || '', docs: d.docs_count || '' };
  return (
    <div>
      <nav aria-label="Breadcrumb" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 12, flexWrap: 'wrap' }}>
        <button type="button" className="ln-link" onClick={onBack}>← Loan Register</button>
        <span style={{ color: C.faint }}>/</span>
        <b style={{ color: '#1B2452' }}>{L.loan_no}</b>
      </nav>
      <div style={{ background: 'linear-gradient(115deg, #18253F, #28365C)', color: '#fff', borderRadius: 16, padding: '18px 22px', marginBottom: 14, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <span aria-hidden="true" style={{ width: 48, height: 48, borderRadius: 13, background: 'rgba(255,255,255,0.12)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}><Icon name="bank" size={24} /></span>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div style={{ fontSize: 20, fontWeight: 800, lineHeight: 1.25 }}>{L.lender || 'Lender not chosen'}</div>
          <div style={{ fontSize: 13, color: '#C4CCE0', marginTop: 5, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, color: '#fff' }}>{L.loan_no}</span><span aria-hidden="true">·</span><span>{L.loan_type || '—'}</span><span aria-hidden="true">·</span><span>{L.category || '—'}</span><span aria-hidden="true">·</span><LoanStatus status={L.status} />
          </div>
          <div style={{ fontSize: 12, color: '#AEBAD6', marginTop: 4 }}>{L.company}{demo ? ' · Demo space' : ''}{L.former_nos && L.former_nos.length ? ` · Earlier Loan ID: ${L.former_nos.join(', ')}` : ''}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {L.can_edit && <Btn kind="onNavy" small onClick={() => onEdit(L.id)}>Edit Loan</Btn>}
          <Btn kind="onNavy" small onClick={() => setHist(true)}>Change History</Btn>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12, marginBottom: 16 }}>
        <Card icon="building" tone="lav" label="Lender" value={K.lender} note={L.company} />
        <Card icon="coins" tone="teal" label="Sanction Amount" value={money(K.sanction)} />
        <Card icon="hand" tone="teal" label="Disbursed Amount" value={money(K.disbursed)} note={L.undisbursed > 0 ? `${rupee(L.undisbursed)} not disbursed` : ''} />
        <Card icon="percent" tone="amber" label="Rate of Interest" value={rateText(K.rate)} note={[K.rate_type, K.rate_note].filter(Boolean).join(' · ')} />
        <Card icon="trend" tone="rose" label="Outstanding Principal" value={K.outstanding === null ? null : money(K.outstanding)} note={K.outstanding_note} />
        <Card icon="loan" tone="blue" label={K.emi_label || 'Monthly EMI'} value={money(K.emi)} note={K.emi_note} />
        <Card icon="clock" tone="amber" label="Remaining Tenure" value={K.remaining} note={K.remaining_note} />
        <Card icon="calendar" tone="lav" label="Next EMI Date" value={K.next_date ? dmy(K.next_date) : null} note={K.next_date && K.next_emi !== null ? `${rupee(K.next_emi)} as per the schedule` : d.schedule ? 'No instalment due after today' : 'No repayment schedule saved'} />
        <Card icon="flag" tone="rose" label="Loan End Date" value={K.end_date ? dmy(K.end_date) : null} note={K.last_emi_date && K.last_emi_date !== K.end_date ? `Last scheduled EMI: ${dmy(K.last_emi_date)}` : ''} />
        <Card icon="safe" tone="blue" label="FD Amount" value={K.fd === 'not_applicable' ? 'Not Applicable' : money(K.fd)} note={K.fd_note} />
      </div>

      <div role="tablist" aria-label="Loan details" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${C.border}`, marginBottom: 16, flexWrap: 'wrap' }}>
        {TABS.map(([k, l]) => {
          const on = tab === k;
          return (
            <button key={k} type="button" role="tab" id={`ln-tab-${k}`} aria-selected={on} aria-controls={`ln-panel-${k}`} onClick={() => setTab(k)}
              style={{ border: 'none', borderBottom: `3px solid ${on ? '#6656D6' : 'transparent'}`, background: 'transparent', padding: '10px 14px', fontSize: 13.5, fontWeight: on ? 750 : 550, color: on ? '#3F2FA0' : C.muted, cursor: 'pointer', fontFamily: 'inherit', marginBottom: -1 }}>
              {l}{count[k] ? <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: on ? '#EEEBFC' : '#F2F4F7', color: on ? '#5543B2' : C.muted }}>{count[k]}</span> : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`ln-panel-${tab}`} aria-labelledby={`ln-tab-${tab}`}>
        {tab === 'overview' && <Overview d={d} toast={toast} goSchedule={() => setTab('schedule')} />}
        {tab === 'schedule' && <LoanSchedule loanId={L.id} loanNo={L.loan_no} company={L.company} lender={L.lender} toast={toast} onDirty={markDirty} onChanged={changed} openImportDoc={importDoc} clearImportDoc={clearImport} />}
        {tab === 'fd' && <LoanFd loanId={L.id} toast={toast} onChanged={changed} />}
        {tab === 'docs' && <LoanDocs loanId={L.id} loanNo={L.loan_no} toast={toast} onChanged={changed} onImport={doc => { setImportDoc(doc); setTabRaw('schedule'); window.scrollTo?.(0, 0); }} />}
      </div>
      {hist && <LoanHistory loan={L} onClose={() => setHist(false)} />}
      {ask && <Confirm title="Leave without saving?" yes="Leave" no="Keep editing" danger onNo={() => setAsk(null)} onYes={() => { const go = ask.go; setAsk(null); go(); }}>The repayment schedule being entered is not saved yet (Save as Draft keeps it). Leaving this tab discards it.</Confirm>}
    </div>
  );
}
