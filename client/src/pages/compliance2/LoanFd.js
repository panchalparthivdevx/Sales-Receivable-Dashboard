import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, openLoanDoc } from './api';
import { C, Btn, Modal, Empty, Note } from './ui';
import { Fld, Combo, Money, DateBox, Confirm, Icon, rupee, dmy, isIso, dtmText } from './loanUi';
import { Kpi, kpiGrid } from './loanSched';

// Loans → a loan → Fixed Deposit (21 Dec 2026): Fixed Deposit Applicable Yes / No; the FDs kept against the loan (several allowed) with
// their bank account — typed, or copied from an account already recorded for the company (the ESCROW of its loans, other FDs; no company
// bank master exists yet). Lien is kept apart from the FD's status. Nothing is deleted: an FD ends Matured, Renewed, Prematurely
// Withdrawn or Released. Account numbers stay encrypted on the server and are shown masked; "Show" is recorded in the audit trail.
// 22 Dec 2026: partial withdrawals (Record Withdrawal, history with opening / closing balances, correction / reversal with a reason, supporting
// documents), the FD register with Original / Withdrawn / Outstanding and a Total row, the cards on the outstanding FD, and an As on Date.
// 30 Dec 2026: Fixed Deposit % on Loan — typed by the user on each FD (optional; FD amount ÷ Disbursed Amount only offered as a suggestion);
// shown in the pop-up, the register and a card, and used by Reports → Loan Details Report.
// Server: server/compliance2/loanDetails.js + lib/loanFd.js.

const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const ST_TONE = { Active: ['#067647', '#ECFDF3'], Matured: ['#175CD3', '#EFF8FF'], Renewed: ['#6656D6', '#EEEBFD'], 'Prematurely Withdrawn': ['#B54708', '#FFFAEB'], Released: ['#475467', '#F2F4F7'], 'Partially Withdrawn': ['#B54708', '#FFFAEB'], 'Fully Withdrawn': ['#475467', '#F2F4F7'] };
const Chip = ({ text, tone }) => { const [c, bg] = tone || ST_TONE[text] || ST_TONE.Released; return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{text}</span>; };
const pct = v => (v === null || v === undefined || v === '' ? '—' : `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 })}%`);
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

// the same calculation as the server (lib/loanFd.js) — only to suggest; what is saved is what the user enters from the FD receipt
function addMonths(iso, months) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  const t = y * 12 + (m - 1) + months, ny = Math.floor(t / 12), nm = (t % 12) + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, dim)).padStart(2, '0')}`;
}
function maturityOf(date, value, unit) {
  const v = Number(value);
  if (!isIso(date) || !(v > 0) || !Number.isInteger(v)) return '';
  if (unit === 'Days') { const t = new Date(`${date}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + v); return t.toISOString().slice(0, 10); }
  if (unit === 'Months') return addMonths(date, v);
  if (unit === 'Years') return addMonths(date, v * 12);
  return '';
}
function suggestMaturity(amount, rate, date, maturity, payout) {
  const a = Number(amount), r = Number(rate);
  if (!(a > 0) || String(rate).trim() === '' || Number.isNaN(r) || !isIso(date) || !isIso(maturity) || maturity <= date || !payout) return null;
  if (payout !== 'On Maturity') return a;
  const days = Math.round((Date.parse(`${maturity}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  const v = days < 182 ? a * (1 + r / 100 * days / 365) : a * (1 + r / 400) ** (4 * days / 365);
  return Math.round(v * 100) / 100;
}

const EMPTY_FORM = { fd_no: '', amount: '', loan_pct: '', date: '', rate: '', tenure_value: '', tenure_unit: 'Months', maturity_date: '', maturity: '', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No', remarks: '', status: 'Active', status_date: '',
  bank: { source: 'manual', holder: '', bank: '', ifsc: '', branch: '', account: '', copy_ref: '', account_keep: false } };
const formOf = f => ({
  fd_no: f.fd_no, amount: f.amount === null ? '' : String(f.amount), loan_pct: f.loan_pct === null || f.loan_pct === undefined ? '' : String(f.loan_pct), date: f.date, rate: String(f.rate ?? ''), tenure_value: String(f.tenure_value ?? ''), tenure_unit: f.tenure_unit || 'Months', maturity_date: f.maturity_date,
  maturity: f.maturity === null || f.maturity === undefined ? '' : String(f.maturity), payout: f.payout, lien: f.lien, auto_renewal: f.auto_renewal, remarks: f.remarks || '', status: f.status, status_date: f.status_date || '',
  bank: { source: f.bank ? f.bank.source : 'manual', holder: f.bank ? f.bank.holder : '', bank: f.bank ? f.bank.bank : '', ifsc: f.bank ? f.bank.ifsc : '', branch: f.bank ? f.bank.branch : '', account: '', copy_ref: '', account_keep: !!(f.bank && f.bank.has_account) },
});

function YesNo({ id, value, onChange, disabled, label }) {
  return (
    <div id={id} role="radiogroup" aria-label={label} style={{ display: 'inline-flex', border: `1px solid #D0D5DD`, borderRadius: 9, overflow: 'hidden' }}>
      {['Yes', 'No'].map(v => (
        <button key={v} type="button" role="radio" aria-checked={value === v} disabled={disabled} onClick={() => onChange(v)}
          style={{ border: 'none', padding: '8px 18px', fontSize: 13, fontWeight: 650, fontFamily: 'inherit', cursor: disabled ? 'not-allowed' : 'pointer', background: value === v ? '#6656D6' : '#fff', color: value === v ? '#fff' : C.text }}>{v}</button>
      ))}
    </div>
  );
}

function FdForm({ loanId, data, fd, toast, onClose, onSaved }) {
  const [f, setF] = useState(() => (fd ? formOf(fd) : { ...EMPTY_FORM, bank: { ...EMPTY_FORM.bank } }));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(null);
  const [warn, setWarn] = useState(null);
  const set = k => v => { setF(x => ({ ...x, [k]: v && v.target ? v.target.value : v })); setErrs(e => ({ ...e, [k]: '' })); };
  const setB = k => v => { setF(x => ({ ...x, bank: { ...x.bank, [k]: v && v.target ? v.target.value : v } })); setErrs(e => ({ ...e, [`bank.${k}`]: '' })); };
  const expected = maturityOf(f.date, f.tenure_value, f.tenure_unit);
  const suggestion = suggestMaturity(f.amount, f.rate, f.date, isIso(f.maturity_date) ? f.maturity_date : expected, f.payout);
  const choices = data.bank_choices || [];
  // a suggestion only (FD amount ÷ Disbursed Amount): what is saved is the % typed, as agreed with the lender
  const disb = Number(data.loan && data.loan.disbursed), amtN = Number(String(f.amount).replace(/,/g, ''));
  const pctHint = disb > 0 && amtN > 0 ? Math.round(amtN / disb * 10000) / 100 : null;
  const copyFrom = ref => {
    const c = choices.find(x => x.ref === ref);
    if (!c) { setCopied(null); setF(x => ({ ...x, bank: { ...x.bank, copy_ref: '', source: 'manual' } })); return; }
    setCopied(c);
    setF(x => ({ ...x, bank: { ...x.bank, source: c.source, holder: c.holder, bank: c.bank, ifsc: c.ifsc, branch: c.branch, account: '', copy_ref: c.has_account ? c.ref : '', account_keep: false } }));
    setErrs(e => ({ ...e, 'bank.bank': '', 'bank.ifsc': '' }));
  };
  async function save() {
    const e = {};
    if (f.bank.ifsc && !IFSC_RE.test(f.bank.ifsc)) e['bank.ifsc'] = 'IFSC Code must be 11 characters: 4 letters, 0, then 6 letters or numbers';
    if (Object.keys(e).length) { setErrs(e); return; }
    setBusy(true);
    try {
      const r = await api.loanFdSave(loanId, { ...f, rev: fd ? fd.rev : undefined }, fd ? fd.id : null);
      toast.ok(r.message);
      if (r.warnings && r.warnings.length) setWarn(r.warnings); else onSaved();
    } catch (x) { setErrs((x?.response?.data || {}).errors || {}); toast.error(errMsg(x)); }
    finally { setBusy(false); }
  }
  if (warn) {
    return (
      <Modal title="Saved — please check" onClose={onSaved} width={520}>
        {warn.map((w, i) => <Note key={i} tone="warn">{w.message}</Note>)}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}><Btn kind="primary" onClick={onSaved}>OK</Btn></div>
      </Modal>
    );
  }
  const E = k => errs[k];
  return (
    <Modal title={fd ? `Edit Fixed Deposit ${fd.fd_no}` : 'Add Fixed Deposit'} onClose={onClose} width={980}>
      <div className="ln-grid">
        <Fld id="fd-no" label="Fixed Deposit Number" required error={E('fd_no')}><input id="fd-no" className="ln-input" maxLength={40} value={f.fd_no} onChange={e => set('fd_no')(e.target.value.toUpperCase())} aria-invalid={E('fd_no') ? 'true' : undefined} /></Fld>
        <Fld id="fd-amt" label="Fixed Deposit Amount" required error={E('amount')} hint={fd && fd.withdrawals && fd.withdrawals.some(w => w.status !== 'reversed') ? `The original amount — withdrawals (${rupee(Math.round((fd.amount - fd.outstanding_now) * 100) / 100)}) are recorded separately` : ''}><Money id="fd-amt" value={f.amount} onChange={set('amount')} invalid={!!E('amount')} label="Fixed Deposit Amount" /></Fld>
        <Fld id="fd-lpct" label="Fixed Deposit % on Loan" error={E('loan_pct')} hint="Optional — as agreed with the lender">
          <div className="ln-adorn"><input id="fd-lpct" className="ln-input" inputMode="decimal" placeholder="e.g. 10" value={f.loan_pct} onChange={e => /^\d{0,3}(\.\d{0,4})?$/.test(e.target.value) && set('loan_pct')(e.target.value)} aria-invalid={E('loan_pct') ? 'true' : undefined} style={{ paddingRight: 28 }} /><span className="ln-post">%</span></div>
          {pctHint !== null && pctHint > 0 && pctHint <= 100 && String(pctHint) !== f.loan_pct && <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4, textAlign: 'left' }} onClick={() => set('loan_pct')(String(pctHint))} title={`FD amount ÷ Disbursed Amount ${rupee(disb)}`}>Use {pctHint}% (FD ÷ Disbursed)</button>}
        </Fld>
        <Fld id="fd-date" label="Fixed Deposit Date" required error={E('date')}><DateBox id="fd-date" value={f.date} onChange={set('date')} invalid={!!E('date')} label="Fixed Deposit Date" /></Fld>
        <Fld id="fd-rate" label="Fixed Deposit Rate (% p.a.)" required error={E('rate')}>
          <div className="ln-adorn"><input id="fd-rate" className="ln-input" inputMode="decimal" value={f.rate} onChange={e => /^\d{0,2}(\.\d{0,4})?$/.test(e.target.value) && set('rate')(e.target.value)} aria-invalid={E('rate') ? 'true' : undefined} style={{ paddingRight: 28 }} /><span className="ln-post">%</span></div>
        </Fld>
        <Fld id="fd-ten" label="Fixed Deposit Tenure" required error={E('tenure_value') || E('tenure_unit')}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input id="fd-ten" className="ln-input" inputMode="numeric" value={f.tenure_value} onChange={e => /^\d{0,4}$/.test(e.target.value) && set('tenure_value')(e.target.value)} aria-invalid={E('tenure_value') ? 'true' : undefined} />
            <select className="ln-input" aria-label="Tenure unit" style={{ width: 110, flex: 'none' }} value={f.tenure_unit} onChange={set('tenure_unit')}>{data.constants.units.map(u => <option key={u}>{u}</option>)}</select>
          </div>
        </Fld>
        <Fld id="fd-mat" label="Fixed Deposit Maturity Date" required error={E('maturity_date')} warn={expected && isIso(f.maturity_date) && f.maturity_date !== expected ? `The tenure gives ${dmy(expected)} — check the FD receipt` : ''}>
          <DateBox id="fd-mat" value={f.maturity_date} onChange={set('maturity_date')} invalid={!!E('maturity_date')} label="Maturity Date" />
          {expected && f.maturity_date !== expected && <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={() => set('maturity_date')(expected)}>Use {dmy(expected)} (from the tenure)</button>}
        </Fld>
        <Fld id="fd-payout" label="Interest Payout Frequency" required error={E('payout')}><select id="fd-payout" className="ln-input" value={f.payout} onChange={set('payout')}>{data.constants.payouts.map(u => <option key={u}>{u}</option>)}</select></Fld>
        <Fld id="fd-matamt" label="Maturity Amount" error={E('maturity')} hint="As on the FD receipt (optional)">
          <Money id="fd-matamt" value={f.maturity} onChange={set('maturity')} invalid={!!E('maturity')} label="Maturity Amount" />
          {suggestion !== null && String(suggestion) !== f.maturity && <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={() => set('maturity')(String(suggestion))}>Use ₹{suggestion.toLocaleString('en-IN', { maximumFractionDigits: 2 })} ({f.payout === 'On Maturity' ? 'quarterly compounding — the bank\'s figure may differ' : 'interest paid out'})</button>}
        </Fld>
        <Fld id="fd-lien" label="Lien Marked" required error={E('lien')}><YesNo id="fd-lien" label="Lien Marked" value={f.lien} onChange={set('lien')} /></Fld>
        <Fld id="fd-auto" label="Auto Renewal" required error={E('auto_renewal')}><YesNo id="fd-auto" label="Auto Renewal" value={f.auto_renewal} onChange={set('auto_renewal')} /></Fld>
        <Fld id="fd-status" label="Status" required><select id="fd-status" className="ln-input" value={f.status} onChange={set('status')}>{data.constants.statuses.map(u => <option key={u}>{u}</option>)}</select></Fld>
        {f.status !== 'Active' && <Fld id="fd-sdate" label={`Date ${f.status.toLowerCase()}`} required error={E('status_date')}><DateBox id="fd-sdate" value={f.status_date} onChange={set('status_date')} invalid={!!E('status_date')} label="Status date" /></Fld>}
      </div>
      {fd && f.status !== fd.status && <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>Status {fd.status} → {f.status}: the change is kept in the FD's status history. Lien stays as chosen above — releasing the lien does not close the FD.</div>}
      <Fld id="fd-rem" label="Remarks" style={{ marginTop: 14 }}><textarea id="fd-rem" className="ln-input" style={{ height: 60, padding: 10, resize: 'vertical' }} maxLength={1000} value={f.remarks} onChange={set('remarks')} /></Fld>

      <div style={{ borderTop: `1px solid ${C.border}`, marginTop: 16, paddingTop: 14 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 750, color: '#1B2452' }}><Icon name="bank" size={18} /> Bank Account Details</span>
          <span style={{ fontSize: 11.5, color: C.faint }}>{data.constants.master_note}</span>
        </div>
        {choices.length > 0 && (
          <Fld id="fd-copy" label="Copy from a recorded account" hint="ESCROW accounts of this company's loans and accounts of other FDs" style={{ maxWidth: 560, marginBottom: 12 }}>
            <select id="fd-copy" className="ln-input" value={copied ? copied.ref : ''} onChange={e => copyFrom(e.target.value)}>
              <option value="">— type the details —</option>
              {choices.map(c => <option key={c.ref} value={c.ref}>{c.label}</option>)}
            </select>
          </Fld>
        )}
        <div className="ln-grid">
          <Fld id="fd-holder" label="Bank Account Name" error={E('bank.holder')}><input id="fd-holder" className="ln-input" maxLength={150} value={f.bank.holder} onChange={setB('holder')} /></Fld>
          <Fld id="fd-bank" label="Bank Name" required error={E('bank.bank')}><Combo id="fd-bank" free value={f.bank.bank} options={(data.constants.banks || []).map(b => ({ value: b, label: b }))} onChange={setB('bank')} invalid={!!E('bank.bank')} placeholder="Type or choose" /></Fld>
          <Fld id="fd-acc" label="Account No." error={E('bank.account')} hint={copied && copied.has_account && !f.bank.account ? `Copied: ${copied.account_masked} (kept encrypted)` : fd && fd.bank && fd.bank.has_account && !f.bank.account ? `Saved: ${fd.bank.account_masked} — type a new number to change it` : 'Leading zeros are kept'}>
            <input id="fd-acc" className="ln-input" autoComplete="off" inputMode="text" maxLength={20} value={f.bank.account} onChange={e => setB('account')(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} aria-invalid={E('bank.account') ? 'true' : undefined}
              placeholder={copied && copied.has_account ? copied.account_masked : fd && fd.bank && fd.bank.has_account ? fd.bank.account_masked : ''} />
          </Fld>
          <Fld id="fd-ifsc" label="IFSC Code" error={E('bank.ifsc')}><input id="fd-ifsc" className="ln-input" maxLength={11} value={f.bank.ifsc} onChange={e => setB('ifsc')(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} aria-invalid={E('bank.ifsc') ? 'true' : undefined} placeholder="e.g. HDFC0001234" /></Fld>
          <Fld id="fd-branch" label="Bank Branch" error={E('bank.branch')}><input id="fd-branch" className="ln-input" maxLength={120} value={f.bank.branch} onChange={setB('branch')} /></Fld>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : fd ? 'Save changes' : 'Add Fixed Deposit'}</Btn>
      </div>
    </Modal>
  );
}

function FdView({ loanId, fd, canReveal, onClose, onEdit, canEdit, toast, onWithdraw, onHistory }) {
  const [shown, setShown] = useState('');
  const reveal = async () => { try { const r = await api.loanFdReveal(loanId, fd.id); setShown(r.account_no); setTimeout(() => setShown(''), 30000); } catch (e) { toast.error(errMsg(e)); } };
  const row = (l, v) => <div><div style={{ fontSize: 10.5, color: C.faint, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: 700 }}>{l}</div><div style={{ fontSize: 13, color: C.text, fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>{v || '—'}</div></div>;
  return (
    <Modal title={`Fixed Deposit ${fd.fd_no}`} onClose={onClose} width={820}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}><FdStatus f={fd} />{fd.lien === 'Yes' && <Chip text="Lien marked" tone={['#B42318', '#FEF3F2']} />}{fd.matures_before_loan && <Chip text="Matures before the loan ends" tone={['#B54708', '#FFFAEB']} />}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
        {row('FD Amount', rupee(fd.amount))}{row('FD % on Loan', fd.loan_pct === null ? 'Not entered' : pct(fd.loan_pct))}{row('FD Date', dmy(fd.date))}{row('Rate', pct(fd.rate))}{row('Tenure', `${fd.tenure_value} ${fd.tenure_unit}`)}
        {row('Maturity Date', dmy(fd.maturity_date))}{row('Maturity Amount', fd.maturity === null ? 'Not entered' : rupee(fd.maturity))}{row('Interest Payout', fd.payout)}{row('Auto Renewal', fd.auto_renewal)}
        {fd.status !== 'Active' && row(`Date ${fd.status.toLowerCase()}`, dmy(fd.status_date))}
        {row('Withdrawn', fd.withdrawn ? `${rupee(fd.withdrawn)} (${fd.withdrawals.filter(w => w.status !== 'reversed').length})` : '—')}{row('Outstanding FD', rupee(fd.outstanding))}
        {fd.withdrawn > 0 && row('Maturity Amount after withdrawals', fd.effective_maturity === null ? 'Not entered — from the bank advice' : rupee(fd.effective_maturity))}
      </div>
      {fd.remarks && <div style={{ marginTop: 12, fontSize: 12.5, color: C.text }}><b>Remarks:</b> {fd.remarks}</div>}
      <div style={{ borderTop: `1px solid ${C.border}`, marginTop: 14, paddingTop: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 750, color: '#1B2452', marginBottom: 10 }}>Bank Account Details{fd.bank && fd.bank.source !== 'manual' ? <span style={{ fontWeight: 500, fontSize: 11.5, color: C.faint }}> · copied from {fd.bank.source === 'escrow' ? 'an ESCROW account' : 'a recorded account'}</span> : ''}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
          {row('Bank Account Name', fd.bank && fd.bank.holder)}{row('Bank Name', fd.bank && fd.bank.bank)}
          <div><div style={{ fontSize: 10.5, color: C.faint, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: 700 }}>Account No.</div>
            <div style={{ fontSize: 13, color: C.text, fontWeight: 600, marginTop: 2, display: 'flex', gap: 6, alignItems: 'center', fontVariantNumeric: 'tabular-nums' }}>{fd.bank && fd.bank.has_account ? (shown || fd.bank.account_masked) : '—'}
              {fd.bank && fd.bank.has_account && canReveal && <button type="button" className="ln-iconbtn" onClick={() => (shown ? setShown('') : reveal())} aria-label={shown ? 'Hide the account number' : 'Show the account number (recorded in the audit trail)'} title={shown ? 'Hide' : 'Show (recorded in the audit trail)'}><Icon name={shown ? 'eyeOff' : 'eye'} size={16} /></button>}</div></div>
          {row('IFSC Code', fd.bank && fd.bank.ifsc)}{row('Bank Branch', fd.bank && fd.bank.branch)}
        </div>
      </div>
      {fd.status_log.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 750, color: '#1B2452', marginBottom: 6 }}>Status history</div>
          {fd.status_log.map((s, i) => <div key={i} style={{ fontSize: 12, color: C.muted, marginBottom: 3 }}>{s.from ? `${s.from} → ` : ''}<b style={{ color: C.text }}>{s.to}</b>{s.date ? ` on ${dmy(s.date)}` : ''} · {s.by}, {dtmText(s.at)}</div>)}
        </div>
      )}
      <div style={{ fontSize: 11.5, color: C.faint, marginTop: 12 }}>Added by {fd.created_by} on {dtmText(fd.created_at)}{fd.modified_at && fd.modified_at !== fd.created_at ? ` · last changed by ${fd.modified_by} on ${dtmText(fd.modified_at)}` : ''}</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose}>Close</Btn>
        {onHistory && <Btn kind="ghost" onClick={onHistory}>Withdrawal History ({fd.withdrawals.length})</Btn>}
        {canEdit && onWithdraw && <Btn kind="soft" disabled={!fd.can_withdraw} title={fd.can_withdraw ? '' : fd.outstanding_now <= 0 ? 'Nothing left to withdraw' : `The FD is ${fd.status}`} onClick={onWithdraw}>+ Record Withdrawal</Btn>}
        {canEdit && <Btn kind="primary" onClick={onEdit}>Edit</Btn>}
      </div>
    </Modal>
  );
}

// ── Withdrawals (22 Dec 2026) ────────────────────────────────────────────────
// Partial withdrawals, one after another until nothing is left; each one is its own record with the bank account it was credited to and
// its supporting documents (kept under Loan Documents too). The original FD amount never changes; the balances are worked again on the
// server after every change; a correction or a reversal needs a reason and is kept in the withdrawal's history (nothing is deleted).
const newRef = () => (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const num = v => (String(v ?? '').trim() === '' ? 0 : Number(v));
const r2 = v => Math.round(v * 100) / 100;
const DOC_ACCEPT = '.pdf,.xlsx,.xls,.docx,.doc,.jpg,.jpeg,.png,.csv';
const ro = (l, v) => <div><div style={{ fontSize: 10.5, color: C.faint, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: 700 }}>{l}</div><div style={{ fontSize: 13, color: C.text, fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>{v ?? '—'}</div></div>;

/** Supporting documents of a withdrawal: type + file (+ name); uploaded after the withdrawal is saved, linked to it */
function DocRows({ rows, setRows, types }) {
  const up = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <div>
      {rows.map((r, i) => (
        <div key={r.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 }}>
          <Fld id={`wd-dt-${r.key}`} label="Document" style={{ width: 230 }}>
            <select id={`wd-dt-${r.key}`} className="ln-input" value={r.type} onChange={e => up(i, 'type', e.target.value)}>
              <option value="">Select</option>{types.map(t => <option key={t}>{t}</option>)}
            </select>
          </Fld>
          <Fld id={`wd-dn-${r.key}`} label="Document Name" style={{ flex: '1 1 200px' }}><input id={`wd-dn-${r.key}`} className="ln-input" maxLength={150} value={r.name} placeholder={r.type || 'e.g. FD withdrawal advice'} onChange={e => up(i, 'name', e.target.value)} /></Fld>
          <Fld id={`wd-df-${r.key}`} label="File" style={{ flex: '1 1 220px' }}>
            <input id={`wd-df-${r.key}`} type="file" accept={DOC_ACCEPT} className="ln-input" style={{ paddingTop: 7 }} onChange={e => up(i, 'file', (e.target.files && e.target.files[0]) || null)} />
          </Fld>
          <button type="button" className="ln-link" style={{ fontSize: 12, marginBottom: 10 }} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="ln-link" style={{ fontSize: 12.5 }} onClick={() => setRows([...rows, { key: newRef(), type: '', name: '', file: null }])}>+ Add a supporting document</button>
    </div>
  );
}
/** Uploads the documents of the rows to a saved withdrawal → the names that failed */
async function uploadWdDocs(loanId, fd, w, rows) {
  const failed = [];
  for (const r of rows.filter(x => x.file && x.type)) {
    const form = new FormData();
    form.append('file', r.file);
    form.append('name', (r.name || r.type).trim());
    form.append('date', w.date);
    form.append('remarks', `FD No. ${fd.fd_no} · withdrawal of ${dmy(w.date)}`);
    form.append('link_fd', fd.id);
    form.append('link_wd', w.id);
    form.append('type_name', r.type);
    try { await api.loanDocUpload(loanId, form); } catch (e) { failed.push(`${r.file.name}: ${errMsg(e)}`); }
  }
  return failed;
}

const EMPTY_BANK = { source: 'manual', holder: '', bank: '', ifsc: '', branch: '', account: '', copy_ref: '', account_keep: false };
/** Record Withdrawal (wd = null) or correct one (wd given; a reason is asked) */
function WdForm({ loanId, d, fd, wd, toast, onClose, onSaved }) {
  const correcting = !!wd;
  const ref = useRef(newRef());
  const avail = r2(fd.outstanding_now + (correcting && wd.status !== 'reversed' ? wd.amount : 0));
  const [f, setF] = useState(() => (wd ? {
    date: wd.date, amount: String(wd.amount), type: wd.type_chosen || wd.type, interest: wd.interest ? String(wd.interest) : '', tds: wd.tds ? String(wd.tds) : '', charges: wd.charges ? String(wd.charges) : '',
    revised_maturity: wd.revised_maturity ? String(wd.revised_maturity) : '', utr: wd.utr, remarks: wd.remarks, reason: '',
    bank: { ...EMPTY_BANK, source: wd.bank ? wd.bank.source : 'manual', holder: wd.bank ? wd.bank.holder : '', bank: wd.bank ? wd.bank.bank : '', ifsc: wd.bank ? wd.bank.ifsc : '', branch: wd.bank ? wd.bank.branch : '', account_keep: !!(wd.bank && wd.bank.has_account) },
  } : { date: d.today, amount: '', type: 'Partial', interest: '', tds: '', charges: '', revised_maturity: '', utr: '', remarks: '', reason: '', bank: { ...EMPTY_BANK } }));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(null);
  const [docs, setDocs] = useState([]);
  const set = k => v => { setF(x => ({ ...x, [k]: v && v.target ? v.target.value : v })); setErrs(e => ({ ...e, [k]: '' })); };
  const setB = k => v => { setF(x => ({ ...x, bank: { ...x.bank, [k]: v && v.target ? v.target.value : v } })); setErrs(e => ({ ...e, [`bank.${k}`]: '' })); };
  // "Full" follows the amount: the whole available balance is a full withdrawal; choosing Full fills it in
  const setAmount = v => { setF(x => ({ ...x, amount: v, type: num(v) > 0 && r2(num(v)) === avail ? 'Full' : 'Partial' })); setErrs(e => ({ ...e, amount: '', type: '' })); };
  const setType = v => { setF(x => ({ ...x, type: v, amount: v === 'Full' ? String(avail) : x.type === 'Full' ? '' : x.amount })); setErrs(e => ({ ...e, amount: '', type: '' })); };
  const amount = num(f.amount), net = r2(amount + num(f.interest) - num(f.tds) - num(f.charges)), left = r2(avail - amount);
  const choices = d.bank_choices || [];
  const copyFrom = refId => {
    const c = choices.find(x => x.ref === refId);
    if (!c) { setCopied(null); setF(x => ({ ...x, bank: { ...x.bank, copy_ref: '', source: 'manual' } })); return; }
    setCopied(c);
    setF(x => ({ ...x, bank: { ...x.bank, source: c.source, holder: c.holder, bank: c.bank, ifsc: c.ifsc, branch: c.branch, account: '', copy_ref: c.has_account ? c.ref : '', account_keep: false } }));
    setErrs(e => ({ ...e, 'bank.holder': '', 'bank.bank': '', 'bank.ifsc': '', 'bank.account': '' }));
  };
  async function save() {
    const e = {};
    if (!isIso(f.date)) e.date = 'Date of Withdrawal is required';
    else if (fd.date && f.date < fd.date) e.date = `Cannot be before the FD date (${dmy(fd.date)})`;
    if (!(amount > 0)) e.amount = 'Withdrawal Amount must be more than ₹0';
    else if (amount > avail + 0.001) e.amount = `At most ${rupee(avail)} is available`;
    if (num(f.tds) > num(f.interest)) e.tds = 'TDS is more than the interest received';
    if (amount > 0 && net < 0) e.charges = 'The charges and TDS are more than the amount received';
    if (f.bank.holder.trim().length < 2) e['bank.holder'] = 'Bank Account Name is required';
    if (f.bank.bank.trim().length < 2) e['bank.bank'] = 'Bank Name is required';
    if (!f.bank.ifsc) e['bank.ifsc'] = 'IFSC Code is required'; else if (!IFSC_RE.test(f.bank.ifsc)) e['bank.ifsc'] = 'IFSC Code must be 11 characters: 4 letters, 0, then 6 letters or numbers';
    if (!f.bank.account && !f.bank.copy_ref && !f.bank.account_keep) e['bank.account'] = 'Account Number is required';
    if (correcting && f.reason.trim().length < 5) e.reason = 'Give the reason for the correction (at least 5 characters)';
    if (docs.some(r => r.file && !r.type)) e.docs = 'Choose the document type of every file';
    if (Object.keys(e).length) { setErrs(e); toast.error('Check the highlighted fields'); return; }
    setBusy(true);
    try {
      const body = { ...f, client_ref: ref.current, rev: wd ? wd.rev : undefined };
      let r;
      try { r = correcting ? await api.loanWdCorrect(loanId, fd.id, wd.id, body) : await api.loanWdRecord(loanId, fd.id, body); }
      catch (x) {
        // the same form already went through (a retry after a lost answer): nothing is recorded twice
        if (!correcting && x?.response?.status === 409 && /already recorded/.test(errMsg(x))) { toast.ok('This withdrawal was already recorded'); onSaved(); return; }
        throw x;
      }
      const failed = docs.length ? await uploadWdDocs(loanId, fd, r.withdrawal, docs) : [];
      toast.ok(r.message);
      if (failed.length) toast.error(`Saved, but ${failed.length} document(s) were not uploaded — add them again from Withdrawal History: ${failed.join('; ')}`);
      onSaved();
    } catch (x) { setErrs((x?.response?.data || {}).errors || {}); toast.error(errMsg(x)); }
    finally { setBusy(false); }
  }
  const E = k => errs[k];
  const box = { background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 12 };
  const sec = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, fontWeight: 750, color: '#1B2452', margin: '16px 0 10px' };
  return (
    <Modal title={correcting ? `Correct the withdrawal of ${dmy(wd.date)} · FD No. ${fd.fd_no}` : `Record Withdrawal · FD No. ${fd.fd_no}`} onClose={busy ? () => {} : onClose} width={1000}>
      <div style={{ ...box, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        {ro('FD No.', fd.fd_no)}{ro('Bank', fd.bank ? fd.bank.bank : '—')}{ro('Original FD Amount', rupee(fd.amount))}{ro('FD Date', dmy(fd.date))}
        {ro('Rate of Interest', pct(fd.rate))}{ro('Maturity Date', dmy(fd.maturity_date))}{ro('Already Withdrawn', rupee(r2(fd.amount - avail)))}{ro('Available Balance', <span style={{ color: '#067647' }}>{rupee(avail)}</span>)}
      </div>
      <div style={sec}>Withdrawal Details</div>
      <div className="ln-grid">
        <Fld id="wd-date" label="Date of Withdrawal" required error={E('date')}><DateBox id="wd-date" value={f.date} onChange={set('date')} invalid={!!E('date')} label="Date of Withdrawal" min={fd.date || undefined} /></Fld>
        <Fld id="wd-amt" label="Withdrawal Amount (principal)" required error={E('amount')} hint={`Up to ${rupee(avail)}`}><Money id="wd-amt" value={f.amount} onChange={setAmount} invalid={!!E('amount')} label="Withdrawal Amount" /></Fld>
        <Fld id="wd-type" label="Withdrawal Type" required error={E('type')} hint={f.type === 'Full' ? 'The whole available balance' : 'Part of the balance stays in the FD'}>
          <select id="wd-type" className="ln-input" value={f.type} onChange={e => setType(e.target.value)}>{(d.constants.wd_types || ['Partial', 'Full']).map(t => <option key={t} value={t}>{t === 'Full' ? 'Full Withdrawal' : 'Partial Withdrawal'}</option>)}</select>
        </Fld>
        <Fld id="wd-int" label="Interest Received" error={E('interest')}><Money id="wd-int" value={f.interest} onChange={set('interest')} invalid={!!E('interest')} label="Interest Received" /></Fld>
        <Fld id="wd-tds" label="TDS Deducted" error={E('tds')}><Money id="wd-tds" value={f.tds} onChange={set('tds')} invalid={!!E('tds')} label="TDS Deducted" /></Fld>
        <Fld id="wd-chg" label="Premature Withdrawal Charges" error={E('charges')}><Money id="wd-chg" value={f.charges} onChange={set('charges')} invalid={!!E('charges')} label="Premature Withdrawal Charges" /></Fld>
        <Fld id="wd-utr" label="Transaction Reference / UTR" error={E('utr')}><input id="wd-utr" className="ln-input" maxLength={60} value={f.utr} onChange={e => set('utr')(e.target.value.toUpperCase())} /></Fld>
        {left > 0 && <Fld id="wd-rev" label="Revised Maturity Amount" error={E('revised_maturity')} hint="From the bank advice, for the balance left (optional)"><Money id="wd-rev" value={f.revised_maturity} onChange={set('revised_maturity')} invalid={!!E('revised_maturity')} label="Revised Maturity Amount" /></Fld>}
      </div>
      <div style={{ ...box, display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }} aria-live="polite">
        <div><div style={{ fontSize: 11, color: C.faint }}>Net Amount Received</div><div style={{ fontSize: 17, fontWeight: 800, color: net < 0 ? C.red : '#1B2452' }}>{rupee(net)}</div><div style={{ fontSize: 11, color: C.faint }}>withdrawal + interest − TDS − charges</div></div>
        <div><div style={{ fontSize: 11, color: C.faint }}>Remaining FD Balance</div><div style={{ fontSize: 17, fontWeight: 800, color: left < 0 ? C.red : '#067647' }}>{rupee(left)}</div><div style={{ fontSize: 11, color: C.faint }}>available − withdrawal (interest, TDS and charges never reduce it)</div></div>
      </div>
      <Fld id="wd-rem" label="Remarks" style={{ marginTop: 12 }}><textarea id="wd-rem" className="ln-input" style={{ height: 54, padding: 10, resize: 'vertical' }} maxLength={1000} value={f.remarks} onChange={set('remarks')} /></Fld>

      <div style={sec}><Icon name="bank" size={18} /> Withdrawal in Bank Account <span style={{ fontWeight: 500, fontSize: 11.5, color: C.faint }}>the account the money was credited to</span></div>
      {choices.length > 0 && (
        <Fld id="wd-copy" label="Fetch from a recorded account" hint={d.constants.master_note} style={{ maxWidth: 620, marginBottom: 12 }}>
          <select id="wd-copy" className="ln-input" value={copied ? copied.ref : ''} onChange={e => copyFrom(e.target.value)}>
            <option value="">— type the details —</option>
            {choices.map(c => <option key={c.ref} value={c.ref}>{c.label}</option>)}
          </select>
        </Fld>
      )}
      <div className="ln-grid">
        <Fld id="wd-holder" label="Bank Account Name" required error={E('bank.holder')}><input id="wd-holder" className="ln-input" maxLength={150} value={f.bank.holder} onChange={setB('holder')} aria-invalid={E('bank.holder') ? 'true' : undefined} /></Fld>
        <Fld id="wd-bank" label="Bank Name" required error={E('bank.bank')}><Combo id="wd-bank" free value={f.bank.bank} options={(d.constants.banks || []).map(b => ({ value: b, label: b }))} onChange={setB('bank')} invalid={!!E('bank.bank')} placeholder="Type or choose" /></Fld>
        <Fld id="wd-acc" label="Bank Account Number" required error={E('bank.account')} hint={copied && copied.has_account && !f.bank.account ? `Copied: ${copied.account_masked} (kept encrypted)` : f.bank.account_keep && !f.bank.account && wd && wd.bank ? `Saved: ${wd.bank.account_masked} — type a new number to change it` : 'Leading zeros are kept'}>
          <input id="wd-acc" className="ln-input" autoComplete="off" maxLength={20} value={f.bank.account} onChange={e => setB('account')(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} aria-invalid={E('bank.account') ? 'true' : undefined}
            placeholder={copied && copied.has_account ? copied.account_masked : f.bank.account_keep && wd && wd.bank ? wd.bank.account_masked : ''} />
        </Fld>
        <Fld id="wd-ifsc" label="IFSC Code" required error={E('bank.ifsc')}><input id="wd-ifsc" className="ln-input" maxLength={11} value={f.bank.ifsc} onChange={e => setB('ifsc')(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} aria-invalid={E('bank.ifsc') ? 'true' : undefined} placeholder="e.g. HDFC0001234" /></Fld>
        <Fld id="wd-branch" label="Bank Branch" error={E('bank.branch')}><input id="wd-branch" className="ln-input" maxLength={120} value={f.bank.branch} onChange={setB('branch')} /></Fld>
      </div>

      <div style={sec}>Supporting Documents <span style={{ fontWeight: 500, fontSize: 11.5, color: C.faint }}>optional — kept with this withdrawal and under Loan Documents</span></div>
      {E('docs') && <div className="ln-err" role="alert">{E('docs')}</div>}
      <DocRows rows={docs} setRows={setDocs} types={d.constants.wd_doc_types || []} />
      {correcting && (
        <Fld id="wd-reason" label="Reason for the correction" required error={E('reason')} hint="Kept in the withdrawal's history and the loan's change history" style={{ marginTop: 14 }}>
          <textarea id="wd-reason" className="ln-input" style={{ height: 54, padding: 10, resize: 'vertical' }} maxLength={500} value={f.reason} onChange={set('reason')} aria-invalid={E('reason') ? 'true' : undefined} />
        </Fld>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : correcting ? 'Save correction' : 'Record Withdrawal'}</Btn>
      </div>
    </Modal>
  );
}

/** Reverse a withdrawal: kept in the history, no longer counted */
function ReverseModal({ loanId, fd, w, toast, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (reason.trim().length < 5) { toast.error('Give the reason (at least 5 characters)'); return; }
    setBusy(true);
    try { const r = await api.loanWdReverse(loanId, fd.id, w.id, { reason, rev: w.rev }); toast.ok(r.message); onDone(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Reverse the withdrawal of ${dmy(w.date)}?`} onClose={busy ? () => {} : onClose} width={560}>
      <div style={{ fontSize: 13, color: C.text, marginBottom: 10, lineHeight: 1.55 }}>{rupee(w.amount)} from FD No. {fd.fd_no}. The withdrawal stays in the history marked <b>Reversed</b> and is no longer counted; the balances of the later withdrawals are worked again. Use this for an entry made by mistake — to change figures, use Correct instead.</div>
      <Fld id="wd-rr" label="Reason" required><textarea id="wd-rr" className="ln-input" style={{ height: 60, padding: 10, resize: 'vertical' }} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Fld>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={go} disabled={busy}>{busy ? 'Reversing…' : 'Reverse the withdrawal'}</Btn>
      </div>
    </Modal>
  );
}

/** Add documents to a saved withdrawal */
function WdDocsUpload({ loanId, d, fd, w, toast, onClose, onDone }) {
  const [rows, setRows] = useState([{ key: newRef(), type: '', name: '', file: null }]);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const list = rows.filter(r => r.file);
    if (!list.length || list.some(r => !r.type)) { toast.error('Choose the document type and the file'); return; }
    setBusy(true);
    const failed = await uploadWdDocs(loanId, fd, w, list);
    setBusy(false);
    if (failed.length) toast.error(failed.join('; ')); else { toast.ok(`${list.length} document${list.length === 1 ? '' : 's'} uploaded`); onDone(); }
  };
  return (
    <Modal title={`Supporting documents · withdrawal of ${dmy(w.date)} · FD No. ${fd.fd_no}`} onClose={busy ? () => {} : onClose} width={860}>
      <DocRows rows={rows} setRows={setRows} types={d.constants.wd_doc_types || []} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={go} disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</Btn>
      </div>
    </Modal>
  );
}

/** View Withdrawal History: every withdrawal of the FD in date order with the balance before and after; correct, reverse, documents */
function WdHistory({ loanId, d, fd, toast, onClose, onCorrect, onChanged }) {
  const [sub, setSub] = useState(null);           // { kind: 'reverse' | 'docs' | 'log', w }
  const [shown, setShown] = useState({});
  const reveal = async w => { try { const r = await api.loanWdReveal(loanId, fd.id, w.id); setShown(s => ({ ...s, [w.id]: r.account_no })); setTimeout(() => setShown(s => ({ ...s, [w.id]: '' })), 30000); } catch (e) { toast.error(errMsg(e)); } };
  const list = fd.withdrawals || [];
  const valid = list.filter(w => w.status !== 'reversed');
  const tot = k => r2(valid.reduce((a, w) => a + (w[k] || 0), 0));
  return (
    <Modal title={`Withdrawal History · FD No. ${fd.fd_no}`} onClose={onClose} width={1240}>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12.5, color: C.muted, marginBottom: 10 }}>
        <span>Original FD <b style={{ color: C.text }}>{rupee(fd.amount)}</b></span><span>Withdrawn <b style={{ color: C.text }}>{rupee(r2(fd.amount - fd.outstanding_now))}</b></span><span>Outstanding <b style={{ color: '#067647' }}>{rupee(fd.outstanding_now)}</b></span>
        <span>{valid.length} withdrawal{valid.length === 1 ? '' : 's'}{list.length > valid.length ? ` · ${list.length - valid.length} reversed` : ''}</span>
      </div>
      {list.length === 0 ? <Empty>No withdrawal recorded for this FD.</Empty> : (
        <div className="c2-scroll" style={{ overflowX: 'auto' }}>
          <table className="ln-table" style={{ minWidth: 1180 }}>
            <thead><tr><th>Date</th><th className="num">Opening Balance</th><th className="num">Withdrawal</th><th>Type</th><th className="num">Interest</th><th className="num">TDS</th><th className="num">Charges</th><th className="num">Net Received</th><th className="num">Closing Balance</th><th>Credited to</th><th>UTR</th><th>Docs</th><th className="ln-stick-r">Action</th></tr></thead>
            <tbody>
              {list.map(w => {
                const rev = w.status === 'reversed';
                const dim = rev ? { color: C.faint, textDecoration: 'line-through' } : undefined;
                return (
                  <tr key={w.id}>
                    <td style={{ whiteSpace: 'nowrap' }}><span style={dim}>{dmy(w.date)}</span>{rev && <div><Chip text="Reversed" tone={['#475467', '#F2F4F7']} /></div>}</td>
                    <td className="num" style={dim}>{w.opening === null ? '—' : rupee(w.opening)}</td><td className="num" style={{ fontWeight: 700, ...dim }}>{rupee(w.amount)}</td>
                    <td>{rev ? '—' : <Chip text={w.type === 'Full' ? 'Full' : 'Partial'} tone={w.type === 'Full' ? ['#475467', '#F2F4F7'] : ['#B54708', '#FFFAEB']} />}</td>
                    <td className="num" style={dim}>{rupee(w.interest)}</td><td className="num" style={dim}>{rupee(w.tds)}</td><td className="num" style={dim}>{rupee(w.charges)}</td><td className="num" style={{ fontWeight: 650, ...dim }}>{rupee(w.net)}</td>
                    <td className="num" style={dim}>{w.closing === null ? '—' : rupee(w.closing)}</td>
                    <td style={{ minWidth: 170, ...dim }}>{w.bank ? <>{w.bank.bank}<div style={{ fontSize: 11, color: C.faint, display: 'flex', gap: 4, alignItems: 'center', fontVariantNumeric: 'tabular-nums' }}>{shown[w.id] || w.bank.account_masked} · {w.bank.ifsc}
                      {w.bank.has_account && d.can_reveal && !rev && <button type="button" className="ln-iconbtn" onClick={() => (shown[w.id] ? setShown(s => ({ ...s, [w.id]: '' })) : reveal(w))} aria-label={shown[w.id] ? 'Hide the account number' : 'Show the account number (recorded in the audit trail)'} title={shown[w.id] ? 'Hide' : 'Show (recorded in the audit trail)'}><Icon name={shown[w.id] ? 'eyeOff' : 'eye'} size={14} /></button>}</div></> : '—'}</td>
                    <td style={{ overflowWrap: 'anywhere', ...dim }}>{w.utr || '—'}</td>
                    <td>{w.docs.length || '—'}</td>
                    <td className="ln-stick-r" style={{ whiteSpace: 'nowrap' }}>
                      {d.can_edit && !rev && <><button type="button" className="ln-link" onClick={() => onCorrect(w)}>Correct</button> · <button type="button" className="ln-link" onClick={() => setSub({ kind: 'reverse', w })}>Reverse</button> · <button type="button" className="ln-link" onClick={() => setSub({ kind: 'docs', w })}>+ Document</button> · </>}
                      <button type="button" className="ln-link" onClick={() => setSub({ kind: 'log', w })}>Changes ({w.history.length})</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr style={{ fontWeight: 750, background: '#F8F9FD' }}><td>Total</td><td /><td className="num">{rupee(tot('amount'))}</td><td /><td className="num">{rupee(tot('interest'))}</td><td className="num">{rupee(tot('tds'))}</td><td className="num">{rupee(tot('charges'))}</td><td className="num">{rupee(tot('net'))}</td><td className="num">{rupee(fd.outstanding_now)}</td><td colSpan={4} style={{ fontSize: 11, fontWeight: 500, color: C.faint }}>reversed withdrawals are not counted</td></tr></tfoot>
          </table>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}><Btn kind="ghost" onClick={onClose}>Close</Btn></div>
      {sub && sub.kind === 'reverse' && <ReverseModal loanId={loanId} fd={fd} w={sub.w} toast={toast} onClose={() => setSub(null)} onDone={() => { setSub(null); onChanged(); }} />}
      {sub && sub.kind === 'docs' && <WdDocsUpload loanId={loanId} d={d} fd={fd} w={sub.w} toast={toast} onClose={() => setSub(null)} onDone={() => { setSub(null); onChanged(); }} />}
      {sub && sub.kind === 'log' && (
        <Modal title={`Changes · withdrawal of ${dmy(sub.w.date)}`} onClose={() => setSub(null)} width={820}>
          {sub.w.status === 'reversed' && <Note tone="warn">Reversed — not counted in the balances.</Note>}
          {sub.w.history.map((h, i) => (
            <div key={i} style={{ border: `1px solid ${C.border}`, borderRadius: 10, padding: 10, marginBottom: 8 }}>
              <div style={{ fontSize: 12.5, marginBottom: 6 }}><b>{{ recorded: 'Recorded', corrected: 'Corrected', reversed: 'Reversed' }[h.action] || h.action}</b> · {h.by} · {dtmText(h.at)}{h.reason ? <> · Reason: {h.reason}</> : null}</div>
              {h.changes.map((c, j) => <div key={j} style={{ fontSize: 12, color: C.muted }}>{c.label}: {c.from ? <><span style={{ textDecoration: 'line-through' }}>{c.from}</span> → </> : ''}<span style={{ color: C.text }}>{c.to || '—'}</span></div>)}
            </div>
          ))}
        </Modal>
      )}
    </Modal>
  );
}

/** View Supporting Documents: the loan documents linked to this FD's withdrawals */
function FdDocs({ loanId, fd, toast, onClose }) {
  const [list, setList] = useState(null);
  useEffect(() => { api.loanDocs(loanId).then(r => setList((r.documents || []).filter(x => x.link && x.link.fd_id === fd.id))).catch(e => { toast.error(errMsg(e)); setList([]); }); }, [loanId, fd.id, toast]);
  return (
    <Modal title={`Supporting Documents · FD No. ${fd.fd_no}`} onClose={onClose} width={860}>
      {!list ? <Empty>Loading…</Empty> : list.length === 0 ? <Empty>No supporting document is linked to the withdrawals of this FD.</Empty> : (
        <table className="ln-table">
          <thead><tr><th>Withdrawal of</th><th>Document</th><th>Name</th><th>File</th><th>Uploaded</th><th /></tr></thead>
          <tbody>{[...list].sort((a, b) => String(a.link.date).localeCompare(String(b.link.date))).map(x => (
            <tr key={x.id}><td>{dmy(x.link.date)}</td><td>{x.type}</td><td>{x.name} <span style={{ fontSize: 11, color: C.faint }}>{x.version_label}</span></td><td style={{ fontSize: 11.5, color: C.muted, overflowWrap: 'anywhere' }}>{x.current.original_name}</td><td style={{ fontSize: 11.5 }}>{x.current.by} · {dtmText(x.current.at)}</td>
              <td><button type="button" className="ln-link" disabled={x.current.infected} onClick={() => openLoanDoc(loanId, x.id, x.version).catch(e => toast.error(errMsg(e)))}>Open</button></td></tr>
          ))}</tbody>
        </table>
      )}
      <div style={{ fontSize: 11.5, color: C.faint, marginTop: 10 }}>Also kept in the loan's Documents tab (and Documents Management → Loans) under their document type.</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><Btn kind="ghost" onClick={onClose}>Close</Btn></div>
    </Modal>
  );
}

/** View Audit History: the loan's change history, only what concerns this FD (its details, status and withdrawals) */
function FdAudit({ loanId, fd, toast, onClose }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    api.loanHistory(loanId).then(r => setList((r.entries || []).map(h => ({ ...h, changes: (h.changes || []).filter(c => c.section === 'fd' && String(c.field || '').startsWith(`${fd.id}.`)) })).filter(h => h.changes.length)))
      .catch(e => { toast.error(errMsg(e)); setList([]); });
  }, [loanId, fd.id, toast]);
  return (
    <Modal title={`Audit History · FD No. ${fd.fd_no}`} onClose={onClose} width={900}>
      {!list ? <Empty>Loading…</Empty> : list.length === 0 ? <Empty>No change recorded for this FD.</Empty> : list.map((h, i) => (
        <div key={i} style={{ border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 10 }}>
          <div style={{ fontSize: 12.5, marginBottom: 6 }}><b>{h.action === 'fd_withdrawal' ? 'Withdrawal' : 'Fixed deposit'}</b> · {dtmText(h.at)} IST · {h.by}{h.reason ? <> · Reason: {h.reason}</> : null}</div>
          <table className="ln-table"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>
            <tbody>{h.changes.map((c, j) => <tr key={j}><td>{c.label}</td><td style={{ color: C.muted }}>{c.from || '—'}</td><td>{c.to || '—'}</td></tr>)}</tbody></table>
        </div>
      ))}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><Btn kind="ghost" onClick={onClose}>Close</Btn></div>
    </Modal>
  );
}

/** The Action menu of an FD (fixed position, stays on screen) */
function FdActions({ fd, items, onPick }) {
  const [open, setOpen] = useState(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(null);
    const k = e => { if (e.key === 'Escape') { close(); btn.current?.focus(); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', k); window.addEventListener('scroll', close, true); window.addEventListener('resize', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', k); window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [open]);
  return (
    <>
      <button ref={btn} type="button" className="ln-link" aria-haspopup="menu" aria-expanded={!!open} aria-label={`Actions for FD No. ${fd.fd_no}`} onMouseDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { top: Math.min(r.bottom + 4, window.innerHeight - 290), left: Math.max(8, Math.min(r.right - 240, window.innerWidth - 250)) }); }} style={{ whiteSpace: 'nowrap' }}>Actions ▾</button>
      {open && (
        <div role="menu" onMouseDown={e => e.stopPropagation()} style={{ position: 'fixed', top: open.top, left: open.left, width: 240, zIndex: 60, background: '#fff', border: `1px solid ${C.border}`, borderRadius: 10, boxShadow: '0 12px 28px rgba(16,24,40,0.18)', padding: 5 }}>
          {items.map(([k, l, off], i) => (
            <button key={k} type="button" role="menuitem" autoFocus={i === 0} aria-disabled={off ? 'true' : undefined} title={off || undefined} onClick={() => { if (off) return; setOpen(null); onPick(k, fd); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '8px 10px', borderRadius: 7, fontSize: 13, color: off ? C.faint : C.text, cursor: off ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}
              onMouseEnter={e => { if (!off) e.currentTarget.style.background = C.lavSoft; }} onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}>{l}{off && <div style={{ fontSize: 11 }}>{off}</div>}</button>
          ))}
        </div>
      )}
    </>
  );
}

/** Status of an FD on the date: its own status, the withdrawal status and the maturity — each shown on its own (lien in its own chip) */
function FdStatus({ f }) {
  const st = f.status_at || f.status;
  const chips = [];
  if (st === 'Active') chips.push([f.withdrawal_status || 'Active']);
  else { chips.push([st]); if (f.withdrawal_status) chips.push([f.withdrawal_status]); }
  if (f.maturity_reached && f.outstanding > 0) chips.push(['Maturity date reached', ST_TONE.Matured]);
  return <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{chips.map(([t, tone]) => <Chip key={t} text={t} tone={tone} />)}</div>;
}

export default function LoanFd({ loanId, toast, onChanged }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(null);         // { fd } | { fd: null } (new)
  const [view, setView] = useState(null);
  const [modal, setModal] = useState(null);       // { kind: 'withdraw' | 'correct' | 'history' | 'docs' | 'audit', fdId, wd }
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [asOn, setAsOn] = useState('');           // '' = today
  const [asOnText, setAsOnText] = useState('');
  const load = useCallback(() => api.loanFds(loanId, isIso(asOn) ? asOn : undefined).then(r => { setD(r); setErr(''); return r; }).catch(e => setErr(errMsg(e))), [loanId, asOn]);
  useEffect(() => { load(); }, [load]);
  if (err) return <Note tone="error">{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note>;
  if (!d) return <Empty>Loading fixed deposits…</Empty>;
  const S = d.summary;
  const past = d.as_on !== d.today;
  const setApplicable = async v => {
    setBusy(true);
    try { await api.loanFdApplicable(loanId, v, d.rev); setAsk(''); await load(); onChanged && onChanged(); toast.ok(`Fixed Deposit Applicable: ${v}`); }
    catch (e) { toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };
  const saved = async () => { setForm(null); setView(null); await load(); onChanged && onChanged(); };
  const wdSaved = async () => { setModal(m => (m && m.kind === 'correct' ? { kind: 'history', fdId: m.fdId } : null)); await load(); onChanged && onChanged(); };
  const mFd = modal ? d.fds.find(x => x.id === modal.fdId) : null;
  // the FDs held on the date (an FD made later is not shown for a past date)
  const shown = d.fds.filter(f => !past || !f.date || f.date <= d.as_on);
  const T = k => Math.round(shown.reduce((a, f) => a + (f[k] || 0), 0) * 100) / 100;
  const items = f => [['view', 'View'], ...(d.can_edit ? [['edit', 'Edit'], ['withdraw', '+ Record Withdrawal', f.can_withdraw ? '' : f.outstanding_now <= 0 ? 'Nothing left to withdraw' : `The FD is ${f.status} — only an Active FD`]] : []),
    ['history', `View Withdrawal History (${f.withdrawals.length})`], ['docs', 'View Supporting Documents'], ['audit', 'View Audit History']];
  const pick = (k, f) => { if (k === 'view') setView(f); else if (k === 'edit') setForm({ fd: f }); else setModal({ kind: k, fdId: f.id }); };
  const lienTone = ['#B42318', '#FEF3F2'];
  return (
    <div>
      <section style={card}>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 750, color: '#1B2452' }}>Fixed Deposit Applicable?</span>
          <YesNo id="fd-app" label="Fixed Deposit Applicable" value={d.applicable} disabled={!d.can_edit || busy} onChange={v => (v === d.applicable ? null : v === 'No' ? setAsk('No') : setApplicable('Yes'))} />
          {!d.applicable && <span style={{ fontSize: 12, color: C.muted }}>Not answered yet</span>}
          <span style={{ flex: 1 }} />
          {d.applicable !== 'No' && d.can_edit && <Btn kind="primary" onClick={() => setForm({ fd: null })}>+ Add Fixed Deposit</Btn>}
        </div>
        {d.applicable === 'No' && <div style={{ fontSize: 12.5, color: C.muted, marginTop: 10 }}>No fixed deposit is kept against this loan.{d.fds.length ? ` ${d.fds.length} earlier FD record(s) are kept below.` : ''}</div>}
      </section>
      {(d.applicable === 'Yes' || d.fds.length > 0) && (
        <>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
            <Fld id="fd-ason" label="As on Date" style={{ width: 190 }} hint={past ? 'Withdrawals up to this date' : ''}><DateBox id="fd-ason" value={asOnText || d.as_on} onChange={v => { setAsOnText(v); if (isIso(v)) setAsOn(v === d.today ? '' : v); else if (!v) setAsOn(''); }} label="As on Date" /></Fld>
            {past && <Btn kind="ghost" small onClick={() => { setAsOn(''); setAsOnText(''); }}>Today</Btn>}
            {past && <span style={{ fontSize: 12, color: '#B54708', marginBottom: 10 }}>Showing the position as on {dmy(d.as_on)} — withdrawals and FDs after it are not counted.</span>}
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#7C87A0', textTransform: 'uppercase', letterSpacing: 0.4, margin: '0 0 6px' }}>Fixed deposits and withdrawals</div>
          <div style={kpiGrid}>
            <Kpi label="Original FD Amount" value={rupee(S.original_amount)} sub={`${S.count} FD${S.count === 1 ? '' : 's'} · never reduced`} />
            <Kpi label="Total Withdrawal" value={rupee(S.withdrawn_amount)} sub={`${S.withdrawals_count} withdrawal${S.withdrawals_count === 1 ? '' : 's'}`} />
            <Kpi label="Outstanding FD" value={rupee(S.total_amount)} sub={`active FDs after withdrawals${S.outstanding_amount !== S.total_amount ? ` · all FDs ${rupee(S.outstanding_amount)}` : ''}`} />
            <Kpi label="Interest Received" value={rupee(S.interest_received)} />
            <Kpi label="TDS Deducted" value={rupee(S.tds_deducted)} />
            <Kpi label="Premature Charges" value={rupee(S.charges)} />
            <Kpi label="Net Amount Received" value={rupee(S.net_received)} sub="withdrawals + interest − TDS − charges" />
            <Kpi label="Active FDs" value={S.active_count} sub={`${S.count} recorded`} />
            <Kpi label="Partially Withdrawn" value={S.partially_count} />
            <Kpi label="Fully Withdrawn" value={S.fully_count} />
            <Kpi label="Outstanding Lien" value={rupee(S.lien_amount)} sub="lien-marked FDs, after withdrawals" />
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#7C87A0', textTransform: 'uppercase', letterSpacing: 0.4, margin: '0 0 6px' }}>Exposure against the loan (on the outstanding FD)</div>
          <div style={kpiGrid}>
            <Kpi label="FD % on Loan" value={!S.active_count ? '—' : S.loan_pct === null ? 'Not entered' : pct(S.loan_pct)} sub={!S.active_count ? 'no active FD' : S.loan_pct_missing ? `not entered for ${S.loan_pct_missing} active FD${S.loan_pct_missing === 1 ? '' : 's'} — Edit the FD` : 'as entered on the active FDs'} />
            <Kpi label="FD % of Disbursed" value={S.coverage_pct === null ? 'Not Available' : `${S.coverage_pct}%`} sub={d.loan.disbursed === null ? 'Disbursed Amount not recorded' : `outstanding FD of ${rupee(d.loan.disbursed)}`} />
            <Kpi label="Weighted Avg. Rate" value={S.weighted_rate === null ? '—' : pct(S.weighted_rate)} sub="on the outstanding FD" />
            <Kpi label="Estimated Future Interest" value={S.future_interest === null ? 'Not Available' : rupee(S.future_interest)} sub="simple interest to maturity, an estimate" />
            <Kpi label="Net Borrowing Exposure" value={S.net_exposure === null ? 'Not Available' : rupee(S.net_exposure)} sub="disbursed − outstanding FD" />
            <Kpi label="Upcoming Maturity" value={S.upcoming_maturity ? dmy(S.upcoming_maturity) : '—'} sub={S.upcoming_fd ? `FD No. ${S.upcoming_fd}${S.upcoming_amount !== null ? ` · ${rupee(S.upcoming_amount)}` : ' · amount not known'}` : ''} />
            <Kpi label="Total Maturity Amount" value={S.total_maturity === null ? 'Not Available' : rupee(S.total_maturity)} sub={S.maturity_missing ? `${S.maturity_missing} FD${S.maturity_missing === 1 ? '' : 's'} without a maturity amount` : ''} />
          </div>
          {S.warnings.map((w, i) => <Note key={i} tone="warn">{w.message}</Note>)}
          <section style={{ ...card, padding: 0, overflow: 'hidden' }}>
            {shown.length === 0 ? <Empty>{d.fds.length ? `No fixed deposit was held on ${dmy(d.as_on)}.` : `No fixed deposit recorded yet${d.can_edit ? ' — use + Add Fixed Deposit' : ''}.`}</Empty> : (
              <div className="c2-scroll" style={{ overflowX: 'auto' }}>
                <table className="ln-table" style={{ minWidth: 1160 }}>
                  <thead><tr><th>FD No.</th><th>Bank</th><th className="num">Original FD</th><th className="num">FD % on Loan</th><th className="num">Withdrawn</th><th className="num">Outstanding FD</th><th className="num">ROI</th><th>Maturity Date</th><th>Status</th><th className="ln-stick-r">Action</th></tr></thead>
                  <tbody>
                    {shown.map(f => (
                      <tr key={f.id}>
                        <td style={{ fontWeight: 700 }}><button type="button" className="ln-link" onClick={() => setView(f)}>{f.fd_no}</button><div style={{ fontSize: 11, color: C.faint, fontWeight: 500 }}>dated {dmy(f.date)}</div></td>
                        <td>{f.bank ? f.bank.bank : '—'}{f.bank && f.bank.has_account && <div style={{ fontSize: 11, color: C.faint }}>{f.bank.account_masked}</div>}</td>
                        <td className="num">{rupee(f.amount)}</td>
                        <td className="num">{f.loan_pct === null ? <span style={{ color: C.faint }} title="Not entered — Edit the FD to add it">—</span> : pct(f.loan_pct)}</td>
                        <td className="num">{f.withdrawn ? rupee(f.withdrawn) : '—'}{f.withdrawals.filter(w => w.status !== 'reversed').length > 0 && <div style={{ fontSize: 11, color: C.faint }}>{f.withdrawals.filter(w => w.status !== 'reversed' && w.date <= d.as_on).length} withdrawal(s)</div>}</td>
                        <td className="num" style={{ fontWeight: 700 }}>{rupee(f.outstanding)}</td>
                        <td className="num">{pct(f.rate)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{dmy(f.maturity_date)}
                          <div style={{ fontSize: 11, color: C.faint }}>{f.outstanding <= 0 ? '' : f.effective_maturity !== null ? rupee(f.effective_maturity) : f.withdrawn ? 'revised amount not entered' : ''}</div>
                          {f.matures_before_loan && <div style={{ fontSize: 11, color: '#B54708' }} title={`The loan ends on ${dmy(d.loan.end_date)}`}>⚠ before the loan ends</div>}</td>
                        <td><FdStatus f={f} />{f.lien === 'Yes' && f.outstanding > 0 && <div style={{ marginTop: 4 }}><Chip text="Lien marked" tone={lienTone} /></div>}{f.status !== 'Active' && f.status_date && <div style={{ fontSize: 11, color: C.faint }}>{f.status} {dmy(f.status_date)}</div>}</td>
                        <td className="ln-stick-r"><FdActions fd={f} items={items(f)} onPick={pick} /></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr style={{ fontWeight: 750, background: '#F8F9FD' }}><td>Total</td><td style={{ fontSize: 11, fontWeight: 500, color: C.faint }}>{shown.length} FD{shown.length === 1 ? '' : 's'}</td><td className="num">{rupee(T('amount'))}</td><td className="num" title="Active FDs">{S.loan_pct !== null && !S.loan_pct_missing ? pct(S.loan_pct) : ''}</td><td className="num">{rupee(T('withdrawn'))}</td><td className="num">{rupee(T('outstanding'))}</td><td className="num">{S.weighted_rate === null ? '' : pct(S.weighted_rate)}</td><td colSpan={2} style={{ fontSize: 11, fontWeight: 500, color: C.faint }}>rate: weighted on the outstanding of active FDs · FD % on Loan: active FDs added up</td><td className="ln-stick-r" /></tr></tfoot>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {form && <FdForm loanId={loanId} data={d} fd={form.fd} toast={toast} onClose={() => setForm(null)} onSaved={saved} />}
      {view && <FdView loanId={loanId} fd={view} canReveal={d.can_reveal} canEdit={d.can_edit} toast={toast} onClose={() => setView(null)} onEdit={() => { setForm({ fd: view }); setView(null); }}
        onWithdraw={() => { setModal({ kind: 'withdraw', fdId: view.id }); setView(null); }} onHistory={() => { setModal({ kind: 'history', fdId: view.id }); setView(null); }} />}
      {modal && mFd && modal.kind === 'withdraw' && <WdForm loanId={loanId} d={d} fd={mFd} toast={toast} onClose={() => setModal(null)} onSaved={wdSaved} />}
      {modal && mFd && modal.kind === 'correct' && <WdForm loanId={loanId} d={d} fd={mFd} wd={modal.wd} toast={toast} onClose={() => setModal({ kind: 'history', fdId: mFd.id })} onSaved={wdSaved} />}
      {modal && mFd && modal.kind === 'history' && <WdHistory loanId={loanId} d={d} fd={mFd} toast={toast} onClose={() => setModal(null)} onCorrect={w => setModal({ kind: 'correct', fdId: mFd.id, wd: w })} onChanged={async () => { await load(); onChanged && onChanged(); }} />}
      {modal && mFd && modal.kind === 'docs' && <FdDocs loanId={loanId} fd={mFd} toast={toast} onClose={() => setModal(null)} />}
      {modal && mFd && modal.kind === 'audit' && <FdAudit loanId={loanId} fd={mFd} toast={toast} onClose={() => setModal(null)} />}
      {ask === 'No' && <Confirm title="No fixed deposit for this loan?" yes="Yes, not applicable" busy={busy} onNo={() => setAsk('')} onYes={() => setApplicable('No')}>Fixed Deposit Applicable becomes No. FDs already recorded are kept (an Active FD must first be marked Matured, Released …).</Confirm>}
    </div>
  );
}
