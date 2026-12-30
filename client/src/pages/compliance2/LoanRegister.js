import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Drawer, Modal, Empty } from './ui';
import { Icon, Fld, DateBox, LoanStatus, rupee, dmy, dtmText, isIso } from './loanUi';
import { TermsCell } from './loanTermsUi';

// Loans → Add New Loans → the loan register (the tab's landing view): every loan of the companies the user may see, filters, and per
// loan: View Loan, Edit Loan, View Client Details, View ESCROW Details, View Contact Details, View Change History; status changes
// (Closed / Foreclosed / Cancelled / re-open) from the loan's view. Nothing is ever deleted.

const ALL = '';
const rate = v => (v === null || v === undefined || v === '' ? '—' : `${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}%`);
const tenure = l => (l.tenure_value === null || l.tenure_value === undefined ? '—' : `${l.tenure_value} ${l.tenure_unit}`);
const termsOf = l => l.repayment || {};

/** Actions of one loan, in a small menu that stays on screen (fixed position) */
function Actions({ loan, canEdit, onAction }) {
  const [open, setOpen] = useState(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(null);
    const k = e => { if (e.key === 'Escape') { close(); btn.current?.focus(); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', k);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', k); window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [open]);
  const items = [['details', 'Open Loan Details'], ['view', 'View Loan'], ...(canEdit && loan.status !== 'Cancelled' ? [['edit', 'Edit Loan']] : []), ['clients', 'View Client Details'], ['escrow', 'View ESCROW Details'], ['contacts', 'View Contact Details'], ['history', 'View Change History']];
  return (
    <>
      <button ref={btn} type="button" className="ln-link" aria-haspopup="menu" aria-expanded={!!open} aria-label={`Actions for ${loan.loan_no}`} onMouseDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { top: Math.min(r.bottom + 4, window.innerHeight - 250), left: Math.max(8, Math.min(r.right - 200, window.innerWidth - 210)) }); }}
        style={{ whiteSpace: 'nowrap' }}>Actions ▾</button>
      {open && (
        <div role="menu" onMouseDown={e => e.stopPropagation()} style={{ position: 'fixed', top: open.top, left: open.left, width: 200, zIndex: 60, background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.18)', padding: 5 }}>
          {items.map(([k, l], i) => (
            <button key={k} type="button" role="menuitem" autoFocus={i === 0} onClick={() => { setOpen(null); onAction(k, loan); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '8px 10px', borderRadius: 7, fontSize: 13, color: C.text, cursor: 'pointer', fontFamily: 'inherit' }}
              onMouseEnter={e => { e.currentTarget.style.background = C.lavSoft; }} onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}>{l}</button>
          ))}
        </div>
      )}
    </>
  );
}

export const Row = ({ k, v }) => (
  <div style={{ minWidth: 0 }}>
    <div style={{ fontSize: 11, color: '#7C87A0', fontWeight: 650, textTransform: 'uppercase', letterSpacing: 0.4 }}>{k}</div>
    <div style={{ fontSize: 13.5, color: C.text, marginTop: 3, overflowWrap: 'anywhere' }}>{v === '' || v === null || v === undefined ? '—' : v}</div>
  </div>
);
export const Block = ({ title, children, right }) => (
  <section style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 12, padding: 16, marginBottom: 14 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}><h3 style={{ margin: 0, fontSize: 14, color: '#1B2452' }}>{title}</h3>{right}</div>
    {children}
  </section>
);
export const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 };

export function EscrowBlock({ loan, toast }) {
  const [shown, setShown] = useState('');
  const e = loan.escrow_details;
  return (
    <Block title="ESCROW Bank Account Details">
      {loan.escrow !== 'Yes' ? <div style={{ fontSize: 13, color: C.muted }}>ESCROW Mechanism: {loan.escrow || 'not chosen'} — no ESCROW bank account is kept for this loan.</div>
        : !e ? <div style={{ fontSize: 13, color: C.muted }}>ESCROW Mechanism is Yes, but no details are saved yet.</div>
          : (
            <div style={grid}>
              <Row k="Bank Account Holder Name" v={e.holder} />
              <Row k="Bank Name" v={e.bank} />
              <Row k="Bank Account No." v={<>
                <span style={{ letterSpacing: 0.6 }}>{shown || e.account_masked || '—'}</span>
                {e.has_account && loan.can_reveal && (shown
                  ? <button type="button" className="ln-link" style={{ marginLeft: 8, fontSize: 12 }} onClick={() => setShown('')}>Hide</button>
                  : <button type="button" className="ln-link" style={{ marginLeft: 8, fontSize: 12 }} title="Shown in full; recorded in the audit trail"
                    onClick={async () => { try { const r = await api.loanReveal(loan.id); setShown(r.account_no); setTimeout(() => setShown(''), 30000); } catch (err) { toast.error(errMsg(err)); } }}>Show</button>)}
              </>} />
              <Row k="IFSC Code" v={e.ifsc} />
              <Row k="Bank Branch Name" v={e.branch} />
            </div>
          )}
      {e && !loan.can_reveal && <div style={{ fontSize: 11.5, color: C.faint, marginTop: 10 }}>The account number is shown masked; users who may change loans can see it in full.</div>}
    </Block>
  );
}
export function ClientsBlock({ loan }) {
  const t = loan.client_totals;
  return (
    <Block title={`Client Details (${loan.clients.length})`}>
      <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', marginBottom: 12 }}>
        <Row k="Total Clients" v={t.clients} /><Row k="Total Branches" v={t.branches} /><Row k="Total Monthly Revenue" v={rupee(t.monthly)} /><Row k="Annualised Revenue" v={rupee(t.annual)} />
      </div>
      <div className="c2-scroll" style={{ overflowX: 'auto' }}>
        <table className="ln-table">
          <thead><tr><th>Branch Name</th><th>Client Name</th><th className="num">Monthly Revenue</th><th>Lock-in End Date</th><th>Agreement End Date</th><th>Indicators</th></tr></thead>
          <tbody>
            {loan.clients.length === 0 && <tr><td colSpan={6} style={{ textAlign: 'center', color: C.muted }}>No clients mapped (general corporate loan).</td></tr>}
            {loan.clients.map(c => (
              <tr key={c.id}>
                <td>{c.branch}</td><td>{c.client}{c.source === 'cashflow' && <span style={{ marginLeft: 6, fontSize: 10, color: '#249D98', fontWeight: 700 }}>CASH FLOW</span>}</td>
                <td className="num">{rupee(c.monthly_revenue)}</td><td>{c.lockin_end ? dmy(c.lockin_end) : '—'}</td><td>{c.agreement_end ? dmy(c.agreement_end) : '—'}</td>
                <td>{c.risks.map(r => <div key={r.code} style={{ fontSize: 11.5, color: '#B54708' }}>⚠ {r.text}</div>)}</td>
              </tr>
            ))}
          </tbody>
          {loan.clients.length > 0 && <tfoot><tr><td /><td>Total</td><td className="num">{rupee(t.monthly)}</td><td colSpan={3} /></tr></tfoot>}
        </table>
      </div>
    </Block>
  );
}
export function ContactsBlock({ loan }) {
  return (
    <Block title={`Lender Contact Details (${loan.contacts.length}/5)`}>
      <table className="ln-table">
        <thead><tr><th>Contact Person Name</th><th>Mail ID</th><th>Mobile No.</th></tr></thead>
        <tbody>
          {loan.contacts.length === 0 && <tr><td colSpan={3} style={{ textAlign: 'center', color: C.muted }}>No contact persons.</td></tr>}
          {loan.contacts.map(c => (
            <tr key={c.id}>
              <td>{c.name}{c.primary && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#5543B2', background: '#EEEBFC', borderRadius: 999, padding: '1px 7px' }}>PRIMARY</span>}</td>
              <td>{c.email ? <a href={`mailto:${c.email}`} style={{ color: C.lav }}>{c.email}</a> : '—'}</td>
              <td>{c.mobile_text || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Block>
  );
}

/** A loan in a side panel: everything, or one part (clients / ESCROW / contacts) */
export function LoanView({ id, focus, onClose, onEdit, onHistory, onChanged, toast }) {
  const [loan, setLoan] = useState(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState(null);
  useEffect(() => { api.loan(id).then(r => setLoan(r.loan)).catch(e => setErr(errMsg(e))); }, [id]);
  const title = loan ? `${{ clients: 'Client Details', escrow: 'ESCROW Details', contacts: 'Contact Details' }[focus] || 'Loan'} · ${loan.loan_no}` : 'Loan';
  return (
    <Drawer title={title} onClose={onClose} width={focus === 'all' ? 900 : 820}>
      {err && <div className="ln-err" role="alert">{err}</div>}
      {!loan && !err && <Empty>Loading…</Empty>}
      {loan && (
        <>
          <div style={{ background: 'linear-gradient(115deg, #18253F, #28365C)', color: '#fff', borderRadius: 12, padding: '14px 16px', marginBottom: 14, display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 18, fontWeight: 800 }}>{loan.loan_no} <LoanStatus status={loan.status} /></div>
              <div style={{ fontSize: 12.5, color: '#C4CCE0', marginTop: 4 }}>{loan.company} · {loan.lender || 'lender not chosen'} · {loan.category || '—'} · {loan.loan_type || '—'}</div>
              {loan.former_nos.length > 0 && <div style={{ fontSize: 11.5, color: '#AEBAD6', marginTop: 3 }}>Earlier Loan ID: {loan.former_nos.join(', ')}</div>}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {loan.can_edit && <Btn kind="onNavy" small onClick={() => onEdit(loan)}>Edit Loan</Btn>}
              <Btn kind="onNavy" small onClick={() => onHistory(loan)}>Change History</Btn>
              {loan.can_change && loan.moves.length > 0 && <Btn kind="onNavy" small onClick={() => setStatus({ to: loan.moves[0], reason: '', date: '', busy: false, error: '' })}>Change Status</Btn>}
            </div>
          </div>
          {focus === 'all' && (
            <>
              <Block title="Company & Lender Details">
                <div style={grid}><Row k="Company Name" v={loan.company} /><Row k="Lender Name" v={loan.lender} /><Row k="Type of Category" v={loan.category} /><Row k="Type of Loan" v={loan.loan_type} /></div>
              </Block>
              <Block title="Loan & Financial Details">
                <div style={grid}>
                  <Row k="Sanction Amount" v={rupee(loan.sanction)} /><Row k="Disbursed Amount" v={rupee(loan.disbursed)} />
                  <Row k="Undisbursed Amount" v={<span style={{ color: loan.undisbursed < 0 ? C.red : undefined, fontWeight: 700 }}>{rupee(loan.undisbursed)}</span>} />
                  <Row k="Rate of Interest" v={loan.rate === null ? '—' : `${rate(loan.rate)} p.a.`} /><Row k="Type of Rate" v={loan.rate_type} /><Row k="Method of Calculating Interest" v={loan.interest_method === 'Fixed' ? 'Fixed (flat)' : loan.interest_method} />
                  <Row k="Tenure" v={loan.tenure_text} /><Row k="Start Date" v={loan.start_date ? dmy(loan.start_date) : ''} />
                  <Row k="End Date" v={<>{loan.end_date ? dmy(loan.end_date) : '—'}{loan.tenure_mismatch && <div style={{ fontSize: 11.5, color: '#B54708' }}>⚠ Tenure gives {dmy(loan.suggested_end)}</div>}</>} />
                  <Row k="Interest Repayment" v={(loan.repayment_terms && loan.repayment_terms.interest_text) || '—'} /><Row k="Principal Repayment" v={(loan.repayment_terms && loan.repayment_terms.principal_text) || '—'} /><Row k="ESCROW Mechanism" v={loan.escrow} />
                  <Row k="TDS Applicable" v={loan.tds_applicable || <span style={{ color: C.faint, fontStyle: 'italic' }}>Not filled — Edit Loan to add it</span>} />
                  {loan.tds_applicable === 'Yes' && <Row k="TDS Mode" v={loan.tds_mode} />}
                  {loan.closed_on && <Row k={`${loan.status} on`} v={dmy(loan.closed_on)} />}
                </div>
              </Block>
            </>
          )}
          {(focus === 'all' || focus === 'escrow') && <EscrowBlock loan={loan} toast={toast} />}
          {(focus === 'all' || focus === 'clients') && <ClientsBlock loan={loan} />}
          {(focus === 'all' || focus === 'contacts') && <ContactsBlock loan={loan} />}
          {focus === 'all' && (
            <Block title="Record">
              <div style={grid}>
                <Row k="Created by" v={`${loan.created_by} · ${dtmText(loan.created_at)}`} /><Row k="Last changed by" v={`${loan.modified_by} · ${dtmText(loan.modified_at)}`} />
                <Row k="Status history" v={(loan.status_log || []).map((s, i) => <div key={i} style={{ fontSize: 12 }}>{s.from ? `${s.from} → ` : ''}{s.to} · {dtmText(s.at)} · {s.by}{s.reason ? ` — ${s.reason}` : ''}</div>)} />
              </div>
            </Block>
          )}
        </>
      )}
      {status && loan && (
        <Modal title={`Change status · ${loan.loan_no}`} onClose={() => setStatus(null)} width={460}>
          <div style={{ display: 'grid', gap: 12 }}>
            <Fld id="ln-st-to" label="New status" required>
              <select id="ln-st-to" className="ln-input" value={status.to} onChange={e => setStatus(s => ({ ...s, to: e.target.value, error: '' }))}>
                {loan.moves.map(m => <option key={m} value={m}>{ ['Active', 'Draft'].includes(m) && ['Closed', 'Foreclosed', 'Cancelled'].includes(loan.status) ? `${m} (re-open)` : m}</option>)}
              </select>
            </Fld>
            {['Closed', 'Foreclosed'].includes(status.to) && (
              <Fld id="ln-st-date" label={`Date ${status.to.toLowerCase()}`} required>
                <DateBox id="ln-st-date" value={status.date} onChange={v => setStatus(s => ({ ...s, date: v, error: '' }))} label={`Date ${status.to.toLowerCase()}`} />
              </Fld>
            )}
            <Fld id="ln-st-reason" label="Reason / remarks" required hint="Kept in the loan's change history and the audit trail">
              <textarea id="ln-st-reason" className="ln-input" style={{ height: 80, padding: 10, resize: 'vertical' }} maxLength={500} value={status.reason} onChange={e => setStatus(s => ({ ...s, reason: e.target.value, error: '' }))} />
            </Fld>
            {status.error && <div className="ln-err" role="alert">{status.error}</div>}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <Btn kind="ghost" onClick={() => setStatus(null)}>Cancel</Btn>
            <Btn kind={status.to === 'Cancelled' ? 'danger' : 'primary'} disabled={status.busy || status.reason.trim().length < 5 || (['Closed', 'Foreclosed'].includes(status.to) && !isIso(status.date))}
              onClick={async () => {
                setStatus(s => ({ ...s, busy: true }));
                try { const r = await api.loanStatus(loan.id, { status: status.to, reason: status.reason, date: status.date, rev: loan.rev }); setLoan(r.loan); setStatus(null); toast.ok(r.message); onChanged(); }
                catch (e) { setStatus(s => ({ ...s, busy: false, error: errMsg(e) })); }
              }}>{status.busy ? 'Saving…' : `Mark ${status.to}`}</Btn>
          </div>
        </Modal>
      )}
    </Drawer>
  );
}

/** The change history of a loan: who changed what, when — financial and banking changes marked */
export function LoanHistory({ loan, onClose }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.loanHistory(loan.id).then(setD).catch(e => setErr(errMsg(e))); }, [loan.id]);
  const KIND = { financial: ['Financial', '#B54708', '#FFFAEB'], banking: ['Banking', '#6656D6', '#EEEBFD'] };
  return (
    <Modal title={`Change History · ${loan.loan_no}`} onClose={onClose} width={860}>
      {err && <div className="ln-err" role="alert">{err}</div>}
      {!d && !err && <Empty>Loading…</Empty>}
      {d && d.entries.length === 0 && <Empty>No changes recorded.</Empty>}
      {d && d.entries.map((h, i) => (
        <div key={i} style={{ border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <b style={{ fontSize: 13 }}>{{ created: 'Created', updated: 'Changed', status: 'Status changed', schedule_saved: 'Repayment schedule saved', schedule_draft: 'Repayment schedule draft', schedule_rate: 'Interest rate revised', schedule_import: 'Repayment schedule file read', fd: 'Fixed deposit', fd_withdrawal: 'FD withdrawal', document: 'Document', emi_paid: 'EMI payment (Reports)' }[h.action] || h.action}</b>
            <span style={{ fontSize: 12, color: C.muted }}>{dtmText(h.at)} IST · {h.by}</span>
            <LoanStatus status={h.status} />
            {h.note && <span style={{ fontSize: 11.5, color: C.faint }}>{h.note}</span>}
          </div>
          {h.reason && <div style={{ fontSize: 12.5, marginBottom: 8 }}>Reason: {h.reason}</div>}
          {h.changes.length === 0 ? <div style={{ fontSize: 12, color: C.muted }}>No field changed.</div> : (
            <div className="c2-scroll" style={{ overflowX: 'auto' }}>
              <table className="ln-table">
                <thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>
                <tbody>
                  {h.changes.map((c, j) => (
                    <tr key={j}>
                      <td>{c.label}{KIND[c.kind] && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: KIND[c.kind][1], background: KIND[c.kind][2], borderRadius: 999, padding: '1px 7px' }}>{KIND[c.kind][0]}</span>}</td>
                      <td style={{ color: C.muted }}>{c.from || '—'}</td><td>{c.to || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
      <div style={{ fontSize: 11.5, color: C.faint }}>Bank account numbers appear masked in the history. Every change is also in Settings &amp; audit.</div>
    </Modal>
  );
}

// ── The register ──────────────────────────────────────────────────────────────
export default function LoanRegister({ lm, loans, loading, error, onAdd, onEdit, onDetails, onReload, toast, highlight }) {
  const [f, setF] = useState({ company: ALL, lender: ALL, category: ALL, type: ALL, rateType: ALL, escrow: ALL, status: ALL, q: '' });
  const [view, setView] = useState(null);
  const [hist, setHist] = useState(null);
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  const rows = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return (loans || []).filter(l => (!f.company || l.entity_id === f.company) && (!f.lender || l.lender_id === f.lender) && (!f.category || l.category_id === f.category) && (!f.type || l.loan_type === f.type)
      && (!f.rateType || l.rate_type === f.rateType) && (!f.escrow || l.escrow === f.escrow) && (!f.status || l.status === f.status)
      && (!q || l.loan_no.toLowerCase().includes(q) || (l.lender || '').toLowerCase().includes(q) || l.former_nos.some(n => n.toLowerCase().includes(q))));
  }, [loans, f]);
  const sum = k => rows.filter(l => l.status !== 'Cancelled').reduce((a, l) => a + (Number(l[k]) || 0), 0);
  const filtered = Object.entries(f).some(([, v]) => v);
  const act = (k, loan) => {
    if (k === 'details' && onDetails) onDetails(loan.id);
    else if (k === 'edit') onEdit(loan.id);
    else if (k === 'history') setHist(loan);
    else setView({ id: loan.id, focus: k === 'view' ? 'all' : k });
  };
  const fsel = (k, label, options) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 140, flex: '1 1 150px' }}>
      <span style={{ fontSize: 11, color: '#7C87A0', fontWeight: 650 }}>{label}</span>
      <select className="ln-input" value={f[k]} onChange={set(k)} style={{ height: 34, fontSize: 12.5 }}>
        <option value="">All</option>
        {options.map(o => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
      </select>
    </label>
  );
  return (
    <section style={{ background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18 }} aria-labelledby="ln-reg-h">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <span aria-hidden="true" style={{ width: 38, height: 38, borderRadius: 10, background: '#EEEBFC', color: '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="loan" /></span>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h3 id="ln-reg-h" style={{ margin: 0, fontSize: 16, color: '#1B2452' }}>Loan Register</h3>
          <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{loans ? `${rows.length}${filtered ? ` of ${loans.length}` : ''} loan${rows.length === 1 ? '' : 's'} · Sanctioned ${rupee(sum('sanction'))} · Disbursed ${rupee(sum('disbursed'))} (cancelled loans left out)` : ' '}</div>
        </div>
        {lm.can_edit && <Btn kind="primary" onClick={onAdd} style={{ padding: '0.6rem 1.1rem', fontSize: 13.5 }}><Icon name="plus" size={17} /> Add New Loan</Btn>}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 14 }} className="c2-noprint">
        {fsel('company', 'Company Name', lm.entities.map(e => [e.id, e.short_code || e.legal_name]))}
        {fsel('lender', 'Lender Name', lm.lenders.map(l => [l.id, l.name]))}
        {fsel('category', 'Category', lm.categories.map(c => [c.id, c.name]))}
        {fsel('type', 'Secured / Unsecured', lm.constants.loan_types)}
        {fsel('rateType', 'Fixed / Floating', lm.constants.rate_types)}
        {fsel('escrow', 'ESCROW', ['Yes', 'No'])}
        {fsel('status', 'Loan Status', lm.constants.statuses)}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 200, flex: '2 1 220px' }}>
          <span style={{ fontSize: 11, color: '#7C87A0', fontWeight: 650 }}>Search</span>
          <input className="ln-input" type="search" placeholder="Loan ID or lender name" value={f.q} onChange={set('q')} style={{ height: 34, fontSize: 12.5 }} />
        </label>
        {filtered && <Btn kind="ghost" small onClick={() => setF({ company: ALL, lender: ALL, category: ALL, type: ALL, rateType: ALL, escrow: ALL, status: ALL, q: '' })}>Clear filters</Btn>}
      </div>
      {error && <div className="ln-err" role="alert">{error} <button type="button" className="ln-link" onClick={onReload}>Try again</button></div>}
      <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
        <table className="ln-table" style={{ minWidth: 1560 }}>
          <thead>
            <tr>
              <th className="ln-stick-l">Loan ID</th><th>Company Name</th><th>Lender Name</th><th>Category</th><th>Type of Loan</th><th className="num">Sanction Amount</th><th className="num">Disbursed Amount</th>
              <th className="num">Rate of Interest</th><th>Tenure</th><th>Start Date</th><th>End Date</th><th style={{ whiteSpace: 'normal', minWidth: 96 }}>Interest Repayment</th><th style={{ whiteSpace: 'normal', minWidth: 96 }}>Principal Repayment</th><th>ESCROW</th><th>Status</th><th className="ln-stick-r">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading && !loans && <tr><td colSpan={16} style={{ textAlign: 'center', color: C.muted, padding: 22 }}>Loading loans…</td></tr>}
            {loans && rows.length === 0 && (
              <tr><td colSpan={16} style={{ textAlign: 'center', color: C.muted, padding: 26 }}>
                {loans.length ? 'No loan matches these filters.' : <>No loans registered yet.{lm.can_edit && <> Click <b>+ Add New Loan</b> to register the first one.</>}</>}
              </td></tr>
            )}
            {rows.map(l => (
              <tr key={l.id} className={highlight === l.id ? 'ln-hl' : undefined}>
                <td className="ln-stick-l" style={{ whiteSpace: 'nowrap' }}><button type="button" className="ln-link" title="Open the loan's details page" onClick={() => act(onDetails ? 'details' : 'view', l)}>{l.loan_no}</button></td>
                <td title={l.company}>{l.company_code || l.company}</td>
                <td>{l.lender || <span style={{ color: C.faint }}>—</span>}</td>
                <td>{l.category || '—'}</td>
                <td>{l.loan_type || '—'}</td>
                <td className="num">{rupee(l.sanction)}</td>
                <td className="num">{rupee(l.disbursed)}</td>
                <td className="num">{rate(l.rate)}{l.rate_type && <div style={{ fontSize: 10.5, color: C.faint }}>{l.rate_type}</div>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{tenure(l)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{l.start_date ? dmy(l.start_date) : '—'}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{l.end_date ? dmy(l.end_date) : '—'}{l.tenure_mismatch && <span title={`Tenure gives ${dmy(l.suggested_end)}`} style={{ color: '#B54708', marginLeft: 4 }}>⚠</span>}</td>
                <td><TermsCell text={termsOf(l).interest_text} review={termsOf(l).review} carried={termsOf(l).migrated} /></td>
                <td><TermsCell text={termsOf(l).principal_text} review={termsOf(l).review} carried={termsOf(l).migrated} /></td>
                <td>{l.escrow || '—'}</td>
                <td><LoanStatus status={l.status} />{l.client_risks > 0 && <div title="Clients whose lock-in / agreement ends before the loan" style={{ fontSize: 10.5, color: '#B54708', marginTop: 3 }}>⚠ {l.client_risks} client{l.client_risks === 1 ? '' : 's'}</div>}</td>
                <td className="ln-stick-r"><Actions loan={l} canEdit={lm.can_edit} onAction={act} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {view && <LoanView id={view.id} focus={view.focus} toast={toast} onClose={() => setView(null)} onEdit={l => { setView(null); onEdit(l.id); }} onHistory={l => setHist(l)} onChanged={onReload} />}
      {hist && <LoanHistory loan={hist} onClose={() => setHist(null)} />}
    </section>
  );
}
