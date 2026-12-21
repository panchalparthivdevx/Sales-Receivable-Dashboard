import React, { useCallback, useEffect, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Modal, Empty, Note } from './ui';
import { Fld, Combo, Money, DateBox, Confirm, Icon, rupee, dmy, isIso, dtmText } from './loanUi';
import { Kpi, kpiGrid } from './loanSched';

// Loans → a loan → Fixed Deposit (21 Dec 2026): Fixed Deposit Applicable Yes / No; the FDs kept against the loan (several allowed) with
// their bank account — typed, or copied from an account already recorded for the company (the ESCROW of its loans, other FDs; no company
// bank master exists yet). Lien is kept apart from the FD's status. Nothing is deleted: an FD ends Matured, Renewed, Prematurely
// Withdrawn or Released. Account numbers stay encrypted on the server and are shown masked; "Show" is recorded in the audit trail.
// Server: server/compliance2/loanDetails.js + lib/loanFd.js.

const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const ST_TONE = { Active: ['#067647', '#ECFDF3'], Matured: ['#175CD3', '#EFF8FF'], Renewed: ['#6656D6', '#EEEBFD'], 'Prematurely Withdrawn': ['#B54708', '#FFFAEB'], Released: ['#475467', '#F2F4F7'] };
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

const EMPTY_FORM = { fd_no: '', amount: '', date: '', rate: '', tenure_value: '', tenure_unit: 'Months', maturity_date: '', maturity: '', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No', remarks: '', status: 'Active', status_date: '',
  bank: { source: 'manual', holder: '', bank: '', ifsc: '', branch: '', account: '', copy_ref: '', account_keep: false } };
const formOf = f => ({
  fd_no: f.fd_no, amount: f.amount === null ? '' : String(f.amount), date: f.date, rate: String(f.rate ?? ''), tenure_value: String(f.tenure_value ?? ''), tenure_unit: f.tenure_unit || 'Months', maturity_date: f.maturity_date,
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
        <Fld id="fd-amt" label="Fixed Deposit Amount" required error={E('amount')}><Money id="fd-amt" value={f.amount} onChange={set('amount')} invalid={!!E('amount')} label="Fixed Deposit Amount" /></Fld>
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

function FdView({ loanId, fd, canReveal, onClose, onEdit, canEdit, toast }) {
  const [shown, setShown] = useState('');
  const reveal = async () => { try { const r = await api.loanFdReveal(loanId, fd.id); setShown(r.account_no); setTimeout(() => setShown(''), 30000); } catch (e) { toast.error(errMsg(e)); } };
  const row = (l, v) => <div><div style={{ fontSize: 10.5, color: C.faint, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: 700 }}>{l}</div><div style={{ fontSize: 13, color: C.text, fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>{v || '—'}</div></div>;
  return (
    <Modal title={`Fixed Deposit ${fd.fd_no}`} onClose={onClose} width={820}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}><Chip text={fd.status} />{fd.lien === 'Yes' && <Chip text="Lien marked" tone={['#B42318', '#FEF3F2']} />}{fd.matures_before_loan && <Chip text="Matures before the loan ends" tone={['#B54708', '#FFFAEB']} />}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
        {row('FD Amount', rupee(fd.amount))}{row('FD Date', dmy(fd.date))}{row('Rate', pct(fd.rate))}{row('Tenure', `${fd.tenure_value} ${fd.tenure_unit}`)}
        {row('Maturity Date', dmy(fd.maturity_date))}{row('Maturity Amount', fd.maturity === null ? 'Not entered' : rupee(fd.maturity))}{row('Interest Payout', fd.payout)}{row('Auto Renewal', fd.auto_renewal)}
        {fd.status !== 'Active' && row(`Date ${fd.status.toLowerCase()}`, dmy(fd.status_date))}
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
        {canEdit && <Btn kind="primary" onClick={onEdit}>Edit</Btn>}
      </div>
    </Modal>
  );
}

export default function LoanFd({ loanId, toast, onChanged }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(null);         // { fd } | { fd: null } (new)
  const [view, setView] = useState(null);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.loanFds(loanId).then(r => { setD(r); setErr(''); return r; }).catch(e => setErr(errMsg(e))), [loanId]);
  useEffect(() => { load(); }, [load]);
  if (err) return <Note tone="error">{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note>;
  if (!d) return <Empty>Loading fixed deposits…</Empty>;
  const S = d.summary;
  const setApplicable = async v => {
    setBusy(true);
    try { await api.loanFdApplicable(loanId, v, d.rev); setAsk(''); await load(); onChanged && onChanged(); toast.ok(`Fixed Deposit Applicable: ${v}`); }
    catch (e) { toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };
  const saved = async () => { setForm(null); setView(null); await load(); onChanged && onChanged(); };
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
          <div style={kpiGrid}>
            <Kpi label="Total FD Amount" value={rupee(S.total_amount)} sub={`active FDs${S.count > S.active_count ? ` · all ${S.count}: ${rupee(S.total_all)}` : ''}`} />
            <Kpi label="Active FDs" value={S.active_count} sub={`${S.count} recorded`} />
            <Kpi label="Lien Marked Amount" value={rupee(S.lien_amount)} />
            <Kpi label="Weighted Avg. Rate" value={S.weighted_rate === null ? '—' : pct(S.weighted_rate)} />
            <Kpi label="Upcoming Maturity" value={S.upcoming_maturity ? dmy(S.upcoming_maturity) : '—'} sub={S.upcoming_fd ? `FD No. ${S.upcoming_fd}` : ''} />
            <Kpi label="Total Maturity Amount" value={S.total_maturity === null ? 'Not Available' : rupee(S.total_maturity)} sub={S.maturity_missing ? `${S.maturity_missing} FD${S.maturity_missing === 1 ? '' : 's'} without a maturity amount` : ''} />
            <Kpi label="FD % of Disbursed" value={S.coverage_pct === null ? 'Not Available' : `${S.coverage_pct}%`} sub={d.loan.disbursed === null ? 'Disbursed Amount not recorded' : `of ${rupee(d.loan.disbursed)}`} />
          </div>
          {S.warnings.map((w, i) => <Note key={i} tone="warn">{w.message}</Note>)}
          <section style={{ ...card, padding: 0, overflow: 'hidden' }}>
            {d.fds.length === 0 ? <Empty>No fixed deposit recorded yet{d.can_edit ? ' — use + Add Fixed Deposit' : ''}.</Empty> : (
              <div className="c2-scroll" style={{ overflowX: 'auto' }}>
                <table className="ln-table" style={{ minWidth: 980 }}>
                  <thead><tr><th>FD No.</th><th>Bank</th><th className="num">FD Amount</th><th>FD Date</th><th className="num">ROI</th><th>Maturity Date</th><th className="num">Maturity Amount</th><th>Lien</th><th>Status</th><th className="ln-stick-r">Action</th></tr></thead>
                  <tbody>
                    {d.fds.map(f => (
                      <tr key={f.id}>
                        <td style={{ fontWeight: 700 }}><button type="button" className="ln-link" onClick={() => setView(f)}>{f.fd_no}</button></td>
                        <td>{f.bank ? f.bank.bank : '—'}{f.bank && f.bank.has_account && <div style={{ fontSize: 11, color: C.faint }}>{f.bank.account_masked}</div>}</td>
                        <td className="num">{rupee(f.amount)}</td><td>{dmy(f.date)}</td><td className="num">{pct(f.rate)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{dmy(f.maturity_date)}{f.matures_before_loan && <div style={{ fontSize: 11, color: '#B54708' }} title={`The loan ends on ${dmy(d.loan.end_date)}`}>⚠ before the loan ends</div>}</td>
                        <td className="num">{f.maturity === null ? '—' : rupee(f.maturity)}</td>
                        <td>{f.lien === 'Yes' ? <Chip text="Yes" tone={['#B42318', '#FEF3F2']} /> : <Chip text="No" tone={['#475467', '#F2F4F7']} />}</td>
                        <td><Chip text={f.status} />{f.status_date && <div style={{ fontSize: 11, color: C.faint }}>{dmy(f.status_date)}</div>}</td>
                        <td className="ln-stick-r" style={{ whiteSpace: 'nowrap' }}><button type="button" className="ln-link" onClick={() => setView(f)}>View</button>{d.can_edit && <> · <button type="button" className="ln-link" onClick={() => setForm({ fd: f })}>Edit</button></>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {form && <FdForm loanId={loanId} data={d} fd={form.fd} toast={toast} onClose={() => setForm(null)} onSaved={saved} />}
      {view && <FdView loanId={loanId} fd={view} canReveal={d.can_reveal} canEdit={d.can_edit} toast={toast} onClose={() => setView(null)} onEdit={() => { setForm({ fd: view }); setView(null); }} />}
      {ask === 'No' && <Confirm title="No fixed deposit for this loan?" yes="Yes, not applicable" busy={busy} onNo={() => setAsk('')} onYes={() => setApplicable('No')}>Fixed Deposit Applicable becomes No. FDs already recorded are kept (an Active FD must first be marked Matured, Released …).</Confirm>}
    </div>
  );
}
