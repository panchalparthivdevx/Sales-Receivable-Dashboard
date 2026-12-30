import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Modal } from './ui';
import { Icon, Fld, Combo, Money, DateBox, Confirm, LoanStatus, rupee, words, dmy, isIso, suggestEnd, indian } from './loanUi';
import { RepaymentTermsFields, emptyTerms, termsForm, termsBody, checkTerms, termsFilled } from './loanTermsUi';

// Loans → Add New Loans → the loan form (new loan or edit): 01 Company & Lender Details, 02 Loan & Financial Details, 03 ESCROW Bank
// Account Details (only with ESCROW Mechanism = Yes), 04 Client Details, 05 Lender Contact Details; sticky footer with Cancel, Reset,
// Save as Draft, Save Loan, Save & Add Another. The server (server/compliance2/lib/loans.js) checks everything again and is the rule;
// the checks here only show the messages while typing.

const tmp = p => `${p}${Math.random().toString(36).slice(2, 10)}`;
const blankContact = primary => ({ id: tmp('new'), name: '', email: '', mobile: '', primary: !!primary, editing: true });
export const emptyForm = () => ({
  loan: { entity_id: '', lender_id: '', category_id: '', loan_type: '', sanction: '', disbursed: '', rate: '', rate_type: '', interest_method: '', tenure_value: '', tenure_unit: 'Months', start_date: '', end_date: '', instalment_day: '', escrow: '', tds_applicable: '', tds_mode: '', repayment: emptyTerms() },
  escrow: { holder: '', bank: '', account: '', ifsc: '', branch: '' },
  clients: [],
  contacts: [blankContact(true)],
});
const str = v => (v === null || v === undefined ? '' : String(v));
export function fromLoan(L) {
  return {
    loan: { entity_id: L.entity_id, lender_id: L.lender_id || '', category_id: L.category_id || '', loan_type: L.loan_type || '', sanction: str(L.sanction), disbursed: str(L.disbursed), rate: str(L.rate),
      rate_type: L.rate_type || '', interest_method: L.interest_method || '', tenure_value: str(L.tenure_value), tenure_unit: L.tenure_unit || 'Months', start_date: L.start_date || '', end_date: L.end_date || '',
      instalment_day: str(L.instalment_day), escrow: L.escrow || '', tds_applicable: L.tds_applicable || '', tds_mode: L.tds_applicable === 'Yes' ? L.tds_mode || '' : '', repayment: termsForm(L.repayment_terms) },
    escrow: L.escrow_details ? { holder: L.escrow_details.holder || '', bank: L.escrow_details.bank || '', account: '', ifsc: L.escrow_details.ifsc || '', branch: L.escrow_details.branch || '' } : emptyForm().escrow,
    clients: (L.clients || []).map(c => ({ id: c.id, branch: c.branch, client: c.client, source: c.source, ref: c.ref || '', monthly_revenue: str(c.monthly_revenue), lockin_end: c.lockin_end || '', agreement_end: c.agreement_end || '', fetched: c.fetched || null })),
    contacts: (L.contacts || []).length ? L.contacts.map(c => ({ id: c.id, name: c.name, email: c.email || '', mobile: c.mobile_text || c.mobile || '', primary: !!c.primary, editing: false })) : [blankContact(true)],
  };
}
const strip = f => JSON.stringify({ ...f, contacts: f.contacts.map(({ editing, ...c }) => c) });

// ── Checks while typing (the same rules as the server) ────────────────────────
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const nk = s => String(s || '').normalize('NFKC').replace(/[.,]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export function mobileOk(v) {
  let s = String(v || '').replace(/[\s\-().]/g, '');
  if (!s) return '';
  if (/^\+91\d{10}$/.test(s)) s = s.slice(3); else if (/^0091\d{10}$/.test(s)) s = s.slice(4); else if (/^91\d{10}$/.test(s)) s = s.slice(2); else if (/^0\d{10}$/.test(s)) s = s.slice(1);
  if (/^[6-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^\+[1-9]\d{7,14}$/.test(s) && !s.startsWith('+91')) return s;
  return null;
}
const amountOk = v => v === '' || /^\d{1,13}(\.\d{1,2})?$/.test(String(v));
function tenureMonths(v, unit) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (unit === 'Years') return /^\d{1,2}(\.\d{1,2})?$/.test(s) && +s > 0 && +s <= 50 && Math.abs(+s * 12 - Math.round(+s * 12)) < 1e-9 ? Math.round(+s * 12) : NaN;
  return /^\d{1,3}$/.test(s) && +s >= 1 && +s <= 600 ? +s : NaN;
}
const dateErr = v => (v && !isIso(v) ? 'Enter a real date as DD/MM/YYYY' : '');
export const clientKey = r => `${nk(r.branch)}|${nk(r.client)}|${r.agreement_end || ''}`;

function check(f, mode, { savedAccount }) {
  const e = {};
  const L = f.loan;
  const final = mode === 'final';
  const req = (k, empty, label) => { if (final && empty) e[k] = e[k] || `${label} is required`; };
  if (!L.entity_id) e.entity_id = 'Choose the company';
  req('lender_id', !L.lender_id, 'Lender Name'); req('category_id', !L.category_id, 'Type of Category'); req('loan_type', !L.loan_type, 'Type of Loan');
  if (!amountOk(L.sanction)) e.sanction = 'Enter the amount in rupees (up to two decimals)'; else if (L.sanction !== '' && Number(L.sanction) === 0) e.sanction = 'Sanction Amount must be more than ₹0';
  if (!amountOk(L.disbursed)) e.disbursed = 'Enter the amount in rupees (up to two decimals)';
  req('sanction', L.sanction === '', 'Sanction Amount'); req('disbursed', L.disbursed === '', 'Disbursed Amount');
  if (L.rate !== '' && (!/^\d{1,3}(\.\d{1,4})?$/.test(L.rate) || Number(L.rate) > 100)) e.rate = 'Enter a rate between 0 and 100 (up to four decimals)';
  req('rate', L.rate === '', 'Rate of Interest'); req('rate_type', !L.rate_type, 'Type of Rate'); req('interest_method', !L.interest_method, 'Method of Calculating Interest');
  const months = tenureMonths(L.tenure_value, L.tenure_unit);
  if (Number.isNaN(months)) e.tenure_value = L.tenure_unit === 'Years' ? 'Years: more than 0, at most 50, in whole months (e.g. 2.5)' : 'Months: a whole number from 1 to 600';
  req('tenure_value', months === null, 'Tenure');
  for (const [k, label] of [['start_date', 'Start Date'], ['end_date', 'End Date']]) { const d = dateErr(L[k]); if (d) e[k] = d; req(k, !L[k], label); }
  if (isIso(L.start_date) && isIso(L.end_date) && L.end_date <= L.start_date) e.end_date = 'End Date must be after the Start Date';
  Object.assign(e, checkTerms(L.repayment, final, { start_date: L.start_date, end_date: L.end_date }));
  req('escrow', !L.escrow, 'ESCROW Mechanism');
  req('tds_applicable', !L.tds_applicable, 'TDS Applicable');
  if (L.tds_applicable === 'Yes') req('tds_mode', !L.tds_mode, 'TDS Mode');
  if (L.escrow === 'Yes') {
    const E = f.escrow;
    if (E.ifsc && !IFSC_RE.test(E.ifsc)) e['escrow.ifsc'] = 'IFSC: 4 letters, 0, then 6 letters or numbers (e.g. HDFC0001234)';
    const acc = String(E.account || '').replace(/[\s-]/g, '');
    if (acc && !/^[A-Za-z0-9]{6,20}$/.test(acc)) e['escrow.account'] = '6–20 letters or numbers (leading zeros are kept)';
    for (const [k, label] of [['holder', 'Bank Account Holder Name'], ['bank', 'Bank Name'], ['ifsc', 'IFSC Code'], ['branch', 'Bank Branch Name']]) {
      if (E[k] && E[k].trim().length < 2 && !e[`escrow.${k}`]) e[`escrow.${k}`] = `${label} is too short`;
      req(`escrow.${k}`, !E[k].trim(), label);
    }
    req('escrow.account', !acc && !savedAccount, 'Bank Account No.');
  }
  const seen = new Map();
  f.clients.forEach((r, i) => {
    if (!r.branch.trim()) e[`clients.${i}.branch`] = 'Branch Name is required';
    if (!r.client.trim()) e[`clients.${i}.client`] = 'Client Name is required';
    const k = clientKey(r);
    if (seen.has(k)) e[`clients.${i}.client`] = `Already mapped in row ${seen.get(k) + 1} for the same agreement`; else seen.set(k, i);
  });
  const rows = f.contacts.filter(c => c.name.trim() || c.email.trim() || c.mobile.trim());
  if (rows.length > 5) e.contacts = 'At most five contact persons';
  const dup = { name: new Map(), email: new Map(), mobile: new Map() };
  f.contacts.forEach((c, i) => {
    if (!(c.name.trim() || c.email.trim() || c.mobile.trim())) return;
    if (c.name.trim().length < 2) e[`contacts.${i}.name`] = 'Contact Person Name is required';
    if (c.email && !EMAIL_RE.test(c.email.trim())) e[`contacts.${i}.email`] = 'Enter a valid Mail ID (name@company.com)';
    const m = mobileOk(c.mobile);
    if (m === null) e[`contacts.${i}.mobile`] = '10 digits (Indian, +91 optional) or + country code and number';
    if (final && !c.email.trim() && !c.mobile.trim()) e[`contacts.${i}.email`] = e[`contacts.${i}.email`] || 'Give the Mail ID or the Mobile No.';
    for (const [k, v] of [['name', nk(c.name)], ['email', c.email.trim().toLowerCase()], ['mobile', m || '']]) {
      if (!v) continue;
      if (dup[k].has(v)) e[`contacts.${i}.${k}`] = `Same as contact ${dup[k].get(v) + 1}`; else dup[k].set(v, i);
    }
  });
  if (f.contacts.filter(c => c.primary).length > 1) e.contacts = 'Mark only one Primary Contact';
  return e;
}
const SECTION_OF = k => (/^(entity_id|lender_id|category_id|loan_type)$/.test(k) ? 's1' : k.startsWith('escrow.') ? 's3' : k.startsWith('clients') ? 's4' : k.startsWith('contacts') ? 's5' : 's2');

// ── Pieces ────────────────────────────────────────────────────────────────────
function FormSection({ id, no, icon, title, sub, open, onToggle, status, children, tone }) {
  return (
    <section aria-labelledby={`${id}-h`} style={{ background: '#fff', border: `1px solid ${tone === 'lav' ? '#D9D2FA' : C.border}`, borderRadius: 14, marginBottom: 16, boxShadow: '0 1px 2px rgba(16,24,40,0.04)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 18px', borderBottom: open ? `1px solid ${C.line}` : 'none' }}>
        <span aria-hidden="true" style={{ width: 38, height: 38, borderRadius: 10, background: '#EEEBFC', color: '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon name={icon} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 id={`${id}-h`} style={{ margin: 0, fontSize: 15, color: '#1B2452', fontWeight: 750 }}><span style={{ color: '#8B7FE0', fontWeight: 800, marginRight: 8 }}>{no}.</span>{title}</h3>
          {sub && <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{sub}</div>}
        </div>
        {status}
        <button type="button" className="ln-iconbtn" aria-expanded={open} aria-controls={`${id}-body`} aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`} onClick={onToggle}>
          <Icon name="chevron" size={18} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
        </button>
      </div>
      {open && <div id={`${id}-body`} style={{ padding: '16px 18px 18px' }}>{children}</div>}
    </section>
  );
}
const Done = ({ filled, total, optional }) => {
  const done = !optional && filled === total;
  const text = optional ? optional : done ? 'Complete' : `${filled} of ${total} filled`;
  return <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: optional ? '#F2F4F7' : done ? '#ECFDF3' : '#FFFAEB', color: optional ? '#475467' : done ? '#067647' : '#B54708', whiteSpace: 'nowrap' }}>{text}</span>;
};
const Mini = ({ label, value, color }) => (
  <div style={{ background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: '12px 14px', minWidth: 0 }}>
    <div style={{ fontSize: 11, color: '#738097', fontWeight: 650 }}>{label}</div>
    <div style={{ fontSize: 20, fontWeight: 800, color, marginTop: 4, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{value}</div>
  </div>
);
const RiskTags = ({ risks }) => (risks || []).map(r => <span key={r.code} title={r.text} style={{ display: 'inline-block', margin: '0 4px 3px 0', padding: '1px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, color: '#B54708', background: '#FFFAEB', border: '1px solid #FEDF89' }}>⚠ {r.short}</span>);
export function risksOf(r, loanEnd) {
  const out = [];
  if (isIso(r.lockin_end) && isIso(loanEnd) && r.lockin_end < loanEnd) out.push({ code: 'l', short: 'Lock-in before loan end', text: `Lock-in ends ${dmy(r.lockin_end)}, before the loan ends (${dmy(loanEnd)})` });
  if (isIso(r.agreement_end) && isIso(loanEnd) && r.agreement_end < loanEnd) out.push({ code: 'a', short: 'Agreement before loan end', text: `Agreement ends ${dmy(r.agreement_end)}, before the loan ends (${dmy(loanEnd)})` });
  if (isIso(r.lockin_end) && isIso(r.agreement_end) && r.lockin_end > r.agreement_end) out.push({ code: 'x', short: 'Lock-in after agreement', text: `Lock-in (${dmy(r.lockin_end)}) ends after the agreement (${dmy(r.agreement_end)})` });
  return out;
}

/** Add / edit one client row: branch and client from Management Cash Flow (or typed), its revenue and dates filled from there */
function ClientEditor({ row, dir, others, onSave, onCancel, isNew }) {
  const [r, setR] = useState(row);
  const [tried, setTried] = useState(false);
  const set = (k, v) => setR(x => ({ ...x, [k]: v }));
  const branchOpts = (dir.branches || []).map(b => ({ value: b, label: b }));
  const known = (dir.branches || []).some(b => nk(b) === nk(r.branch));
  const clientOpts = (dir.rows || []).filter(x => !r.branch.trim() || !known || nk(x.branch) === nk(r.branch))
    .map(x => ({ value: x.id, label: x.client, sub: [x.branch, x.monthly_amount !== null && x.monthly_amount !== undefined ? `${rupee(x.monthly_amount)} a month` : 'no monthly amount kept', x.agreement_end ? `agreement ends ${dmy(x.agreement_end)}` : ''].filter(Boolean).join(' · '), src: x }));
  const dup = others.some(o => clientKey(o) === clientKey(r));
  const errs = {};
  if (!r.branch.trim()) errs.branch = 'Branch Name is required';
  if (!r.client.trim()) errs.client = 'Client Name is required';
  if (!amountOk(r.monthly_revenue)) errs.monthly_revenue = 'Enter the amount in rupees';
  for (const k of ['lockin_end', 'agreement_end']) { const d = dateErr(r[k]); if (d) errs[k] = d; }
  const fetchedDiff = r.fetched && ((r.fetched.monthly_revenue ?? '') !== (r.monthly_revenue === '' ? '' : Number(r.monthly_revenue)) || (r.fetched.lockin_end || '') !== r.lockin_end || (r.fetched.agreement_end || '') !== r.agreement_end);
  const save = () => { setTried(true); if (Object.keys(errs).length || dup) return; onSave(r); };
  const show = k => (tried ? errs[k] : '');
  return (
    <div role="group" aria-label={isNew ? 'Add client' : 'Edit client'} style={{ border: `1px solid #D9D2FA`, background: '#FBFAFF', borderRadius: 12, padding: 14, marginTop: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: '#1B2452', marginBottom: 10 }}>{isNew ? 'Add client' : 'Edit client'}</div>
      <div className="ln-grid" style={{ gridTemplateColumns: undefined }}>
        <Fld id="ln-cl-branch" label="Branch Name" required error={show('branch')} hint={dir.branches && dir.branches.length ? 'Choose from the list or type' : 'Type the branch'}>
          <Combo id="ln-cl-branch" free value={r.branch} options={branchOpts} placeholder="Select branch" invalid={!!show('branch')}
            onChange={v => setR(x => ({ ...x, branch: v }))} />
        </Fld>
        <Fld id="ln-cl-client" label="Client Name" required error={show('client')} hint={r.source === 'cashflow' ? 'From Management Cash Flow' : clientOpts.length ? 'Choose from the list or type' : 'Type the client'}>
          <Combo id="ln-cl-client" free value={r.client} options={clientOpts} placeholder="Select client" invalid={!!show('client')}
            onChange={v => setR(x => ({ ...x, client: v, source: 'manual', ref: '' }))}
            onPick={o => setR(x => ({ ...x, client: o.src.client, branch: x.branch.trim() && known ? x.branch : o.src.branch, source: 'cashflow', ref: o.src.id,
              monthly_revenue: o.src.monthly_amount === null || o.src.monthly_amount === undefined ? x.monthly_revenue : String(o.src.monthly_amount), lockin_end: o.src.lockin_end || x.lockin_end, agreement_end: o.src.agreement_end || x.agreement_end,
              fetched: { monthly_revenue: o.src.monthly_amount ?? null, lockin_end: o.src.lockin_end || '', agreement_end: o.src.agreement_end || '' } }))} />
        </Fld>
        <Fld id="ln-cl-rev" label="Client Monthly Revenue" error={show('monthly_revenue')} hint={r.monthly_revenue ? words(r.monthly_revenue) : 'Monthly revenue in ₹'}>
          <Money id="ln-cl-rev" value={r.monthly_revenue} onChange={v => set('monthly_revenue', v)} invalid={!!show('monthly_revenue')} />
        </Fld>
        <div />
        <Fld id="ln-cl-lockin" label="Client Lock-in End Date" error={show('lockin_end')}>
          <DateBox id="ln-cl-lockin" value={r.lockin_end} onChange={v => set('lockin_end', v)} invalid={!!show('lockin_end')} label="Client Lock-in End Date" />
        </Fld>
        <Fld id="ln-cl-agr" label="Client Agreement End Date" error={show('agreement_end')}>
          <DateBox id="ln-cl-agr" value={r.agreement_end} onChange={v => set('agreement_end', v)} invalid={!!show('agreement_end')} label="Client Agreement End Date" />
        </Fld>
      </div>
      {dup && <div className="ln-err" role="alert" style={{ marginTop: 10 }}>⚠ {r.client} ({r.branch}) is already mapped to this loan for the same agreement — edit that row instead.</div>}
      {fetchedDiff && <div className="ln-hint" style={{ marginTop: 8 }}>Changed from what Management Cash Flow shows ({[r.fetched.monthly_revenue !== null && r.fetched.monthly_revenue !== undefined ? rupee(r.fetched.monthly_revenue) : 'no amount', r.fetched.lockin_end ? `lock-in ${dmy(r.fetched.lockin_end)}` : '', r.fetched.agreement_end ? `agreement ${dmy(r.fetched.agreement_end)}` : ''].filter(Boolean).join(', ')}) — your values are kept for this loan.</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <Btn kind="ghost" small onClick={onCancel}>Cancel</Btn>
        <Btn kind="primary" small onClick={save} disabled={dup}>{isNew ? 'Add to loan' : 'Save client'}</Btn>
      </div>
    </div>
  );
}

// ── The form ──────────────────────────────────────────────────────────────────
export default function LoanForm({ lm, setLm, loan, onSaved, onCancel, onDirty, toast }) {
  const initial = useMemo(() => (loan ? fromLoan(loan) : emptyForm()), [loan]);
  const [f, setF] = useState(initial);
  const [touched, setTouched] = useState({});
  const [tried, setTried] = useState(false);
  const [serverErr, setServerErr] = useState({});
  const [open, setOpen] = useState({ s1: true, s2: true, s3: true, s4: true, s5: true });
  const [endAuto, setEndAuto] = useState(() => !loan || !loan.end_date || loan.end_date === suggestEnd(loan.start_date, loan.tenure_months));
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState(null);
  const [catModal, setCatModal] = useState(null);
  const [dir, setDir] = useState({ rows: [], branches: [], note: '', source: '', loading: false });
  const [editing, setEditing] = useState(null);                       // client row being added / edited: { index | 'new', row }
  const [showAcc, setShowAcc] = useState(false);
  const [revealed, setRevealed] = useState('');
  const top = useRef(null);
  useEffect(() => { setF(initial); setTouched({}); setTried(false); setServerErr({}); setEditing(null); setRevealed(''); }, [initial]);
  const dirty = strip(f) !== strip(initial);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  useEffect(() => {
    if (!dirty) return undefined;
    const h = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const L = f.loan;
  const savedAccount = !!(loan && loan.escrow_details && loan.escrow_details.has_account);
  const isDraft = !loan || loan.status === 'Draft';
  const months = tenureMonths(L.tenure_value, L.tenure_unit);
  const suggested = Number.isInteger(months) && isIso(L.start_date) ? suggestEnd(L.start_date, months) : '';
  // End Date follows Start Date + Tenure until it is typed by hand
  useEffect(() => { if (endAuto && suggested && L.end_date !== suggested) setF(x => ({ ...x, loan: { ...x.loan, end_date: suggested } })); }, [endAuto, suggested, L.end_date]);
  // the company's branches and clients (Management Cash Flow)
  useEffect(() => {
    if (!L.entity_id) { setDir({ rows: [], branches: [], note: '', source: '', loading: false }); return undefined; }
    let live = true;
    setDir(d => ({ ...d, loading: true }));
    api.loanDirectory(L.entity_id).then(d => { if (live) setDir({ ...d, loading: false }); }).catch(e => { if (live) setDir({ rows: [], branches: [], note: errMsg(e), source: '', loading: false }); });
    return () => { live = false; };
  }, [L.entity_id]);

  const errs = useMemo(() => ({ ...check(f, 'draft', { savedAccount }), ...(tried === 'final' ? check(f, 'final', { savedAccount }) : {}) }), [f, tried, savedAccount]);
  const errOf = k => (serverErr[k] && strip(f) === serverErr.__for ? serverErr[k] : '') || ((touched[k] || tried) ? errs[k] : '');
  const setLoan = (k, v) => setF(x => ({ ...x, loan: { ...x.loan, [k]: v } }));
  const setEsc = (k, v) => setF(x => ({ ...x, escrow: { ...x.escrow, [k]: v } }));
  const touch = k => () => setTouched(t => (t[k] ? t : { ...t, [k]: true }));
  const over = L.sanction !== '' && L.disbursed !== '' && amountOk(L.sanction) && amountOk(L.disbursed) && Number(L.disbursed) > Number(L.sanction);
  const undisbursed = L.sanction !== '' && L.disbursed !== '' && amountOk(L.sanction) && amountOk(L.disbursed) ? Math.round(Number(L.sanction) * 100 - Number(L.disbursed) * 100) / 100 : null;
  const mismatch = suggested && isIso(L.end_date) && L.end_date > L.start_date && L.end_date !== suggested;

  const entities = lm.entities.filter(e => !e.inactive || e.id === L.entity_id).map(e => ({ value: e.id, label: e.legal_name, sub: `${e.short_code}${e.inactive ? ' · inactive' : ''}` }));
  const lenders = lm.lenders.map(l => ({ value: l.id, label: l.name }));
  const K = lm.constants;

  async function addLender(name) {
    try {
      const r = await api.loanAddLender(name);
      setLm(m => ({ ...m, lenders: r.lenders }));
      setLoan('lender_id', r.lender.id);
      if (r.existed) toast.warn(`"${r.lender.name}" is already in the lender list — it has been selected`); else toast.ok(`Lender "${r.lender.name}" added`);
    } catch (e) { toast.error(errMsg(e)); }
  }

  // ── Save ────────────────────────────────────────────────────────────────────
  const body = (mode, confirm) => ({
    mode, rev: loan ? loan.rev : undefined, confirm_over: !!confirm, loan: { ...L, tds_mode: L.tds_applicable === 'Yes' ? L.tds_mode : '', repayment: termsBody(L.repayment) },
    escrow: L.escrow === 'Yes' ? { ...f.escrow, account: f.escrow.account.replace(/[\s-]/g, ''), account_keep: !f.escrow.account && savedAccount } : undefined,
    clients: f.clients.map(({ id, branch, client, source, ref, monthly_revenue, lockin_end, agreement_end, fetched }) => ({ id, branch, client, source, ref, monthly_revenue, lockin_end, agreement_end, fetched })),
    contacts: f.contacts.map(({ id, name, email, mobile, primary }) => ({ id, name, email, mobile, primary })),
  });
  function focusFirst(e) {
    const legKeys = p => ['freq', 'day', 'final', 'dates', 'first', 'cycle', 'months', 'month', 'last'].map(k => `repayment.${p}.${k}`);
    const order = ['entity_id', 'lender_id', 'category_id', 'loan_type', 'sanction', 'disbursed', 'rate', 'rate_type', 'interest_method', 'tenure_value', 'start_date', 'end_date', 'tds_applicable', 'tds_mode', 'repayment.same', ...legKeys('common'), ...legKeys('interest'), ...legKeys('principal'), 'instalment_day', 'escrow',
      'escrow.holder', 'escrow.bank', 'escrow.account', 'escrow.ifsc', 'escrow.branch'];
    const first = order.find(k => e[k]) || Object.keys(e)[0];
    if (!first) return;
    setOpen(o => ({ ...o, [SECTION_OF(first)]: true }));
    setTimeout(() => {
      const m = /^contacts\.(\d+)\.(\w+)$/.exec(first);
      const el = document.getElementById(m ? `ln-ct-${m[1]}-${m[2]}` : /^clients\./.test(first) ? 'ln-clients' : `ln-${first}`);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); if (el.focus) el.focus({ preventScroll: true }); }
    }, 60);
  }
  async function save(how, confirm) {
    const mode = how === 'draft' ? 'draft' : 'final';
    setTried(mode === 'final' ? 'final' : true);
    const e = { ...check(f, 'draft', { savedAccount }), ...(mode === 'final' ? check(f, 'final', { savedAccount }) : {}) };
    if (Object.keys(e).length) { toast.error(`Check the highlighted fields (${Object.keys(e).length})`); focusFirst(e); return; }
    if (editing) { toast.error('Finish the client you are adding or editing first (Add to loan / Save client, or Cancel)'); document.getElementById('ln-clients')?.scrollIntoView({ block: 'center' }); return; }
    if (over && !confirm) { setAsk({ kind: 'over', how }); return; }
    setBusy(how);
    try {
      const r = await api.loanSave(body(mode, confirm), loan && loan.id);
      setServerErr({});
      const w = (r.warnings || []).map(x => x.message);
      toast.ok(r.message);
      if (w.length) toast.warn(w.join(' '));
      onSaved(r.loan, how);
    } catch (err) {
      const d = err.response && err.response.data;
      if (err.response && err.response.status === 409 && d && d.warnings) { setAsk({ kind: 'over', how, text: d.error }); return; }
      if (d && d.errors) { setServerErr({ ...d.errors, __for: strip(f) }); focusFirst(d.errors); }
      toast.error(errMsg(err));
    } finally { setBusy(''); }
  }
  async function reveal() {
    try { const r = await api.loanReveal(loan.id); setRevealed(r.account_no); setTimeout(() => setRevealed(''), 30000); } catch (e) { toast.error(errMsg(e)); }
  }

  // ── Section status ──────────────────────────────────────────────────────────
  const s1 = [L.entity_id, L.lender_id, L.category_id, L.loan_type].filter(Boolean).length;
  const s2 = [L.sanction !== '', L.disbursed !== '', L.rate !== '', L.rate_type, L.interest_method, Number.isInteger(months), isIso(L.start_date), isIso(L.end_date), termsFilled(L.repayment), L.escrow,
    L.tds_applicable, ...(L.tds_applicable === 'Yes' ? [L.tds_mode] : [])].filter(Boolean).length;
  const s2Total = L.tds_applicable === 'Yes' ? 12 : 11;                // TDS Mode counts only when TDS Applicable = Yes
  const s3 = [f.escrow.holder.trim(), f.escrow.bank.trim(), f.escrow.account || savedAccount, IFSC_RE.test(f.escrow.ifsc), f.escrow.branch.trim()].filter(Boolean).length;
  const totals = useMemo(() => {
    const monthly = f.clients.reduce((a, r) => a + (amountOk(r.monthly_revenue) && r.monthly_revenue !== '' ? Math.round(Number(r.monthly_revenue) * 100) : 0), 0) / 100;
    return { clients: f.clients.length, branches: new Set(f.clients.map(r => nk(r.branch)).filter(Boolean)).size, monthly, annual: Math.round(monthly * 1200) / 100 };
  }, [f.clients]);
  const contactsUsed = f.contacts.length;

  const sel = (k, opts, placeholder, extra = {}) => (
    <select id={`ln-${k}`} className="ln-input" value={L[k]} aria-invalid={errOf(k) ? 'true' : undefined} aria-describedby={`ln-${k}-msg`}
      onChange={e => { setLoan(k, e.target.value); touch(k)(); }} onBlur={touch(k)} {...extra}>
      <option value="">{placeholder}</option>
      {opts.map(o => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
    </select>
  );

  return (
    <div ref={top}>
      {/* 01 */}
      <FormSection id="ln-s1" no="01" icon="building" title="Company & Lender Details" sub="Company from Companies & GSTINs; lender and category from the masters (add new ones here)" open={open.s1} onToggle={() => setOpen(o => ({ ...o, s1: !o.s1 }))} status={<Done filled={s1} total={4} />}>
        <div className="ln-grid">
          <Fld id="ln-entity_id" label="Company Name" required error={errOf('entity_id')} hint={loan && !isDraft ? 'Fixed once the loan is registered' : 'Companies & GSTINs'}>
            <Combo id="ln-entity_id" value={L.entity_id} options={entities} placeholder="Select Company" invalid={!!errOf('entity_id')} describedBy="ln-entity_id-msg" disabled={!!loan && !isDraft}
              onChange={v => { setLoan('entity_id', v); touch('entity_id')(); }} />
          </Fld>
          <Fld id="ln-lender_id" label="Lender Name" required error={errOf('lender_id')} hint="Select a lender, or type a new name to add it">
            <Combo id="ln-lender_id" value={L.lender_id} options={lenders} placeholder="Select Lender" invalid={!!errOf('lender_id')} describedBy="ln-lender_id-msg"
              onChange={v => { setLoan('lender_id', v); touch('lender_id')(); }} onAdd={lm.can_edit ? addLender : undefined} addText={t => `+ Add new lender "${t}"`} />
          </Fld>
          <Fld id="ln-category_id" label="Type of Category" required error={errOf('category_id')}>
            <select id="ln-category_id" className="ln-input" value={L.category_id} aria-invalid={errOf('category_id') ? 'true' : undefined} aria-describedby="ln-category_id-msg" onBlur={touch('category_id')}
              onChange={e => { if (e.target.value === '__add') { setCatModal({ name: '', error: '', busy: false }); return; } setLoan('category_id', e.target.value); touch('category_id')(); }}>
              <option value="">Select Category</option>
              {lm.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              {lm.can_edit && <option value="__add">+ Add New Category</option>}
            </select>
          </Fld>
          <Fld id="ln-loan_type" label="Type of Loan" required error={errOf('loan_type')}>{sel('loan_type', K.loan_types, 'Select Type')}</Fld>
        </div>
      </FormSection>

      {/* 02 */}
      <FormSection id="ln-s2" no="02" icon="coins" title="Loan & Financial Details" sub="Amounts in ₹ · interest per annum · dates DD/MM/YYYY" open={open.s2} onToggle={() => setOpen(o => ({ ...o, s2: !o.s2 }))} status={<Done filled={s2} total={s2Total} />}>
        <div className="ln-grid">
          <Fld id="ln-sanction" label="Sanction Amount" required error={errOf('sanction')} hint={words(L.sanction) || 'e.g. 5,00,00,000'}>
            <Money id="ln-sanction" value={L.sanction} onChange={v => setLoan('sanction', v)} onBlur={touch('sanction')} invalid={!!errOf('sanction')} describedBy="ln-sanction-msg" />
          </Fld>
          <Fld id="ln-disbursed" label="Disbursed Amount" required error={errOf('disbursed')} warn={over ? `More than the Sanction Amount by ${rupee(Math.round((Number(L.disbursed) - Number(L.sanction)) * 100) / 100)} — you will be asked to confirm` : ''} hint={words(L.disbursed) || 'e.g. 4,50,00,000'}>
            <Money id="ln-disbursed" value={L.disbursed} onChange={v => setLoan('disbursed', v)} onBlur={touch('disbursed')} invalid={!!errOf('disbursed') || over} describedBy="ln-disbursed-msg" />
          </Fld>
          <Fld id="ln-undisbursed" label="Undisbursed Amount" hint="Sanction Amount − Disbursed Amount (calculated)">
            <div className="ln-adorn">
              <span className="ln-pre" aria-hidden="true">₹</span>
              <input id="ln-undisbursed" className="ln-input" readOnly value={undisbursed === null ? '' : indian(undisbursed)} placeholder="Auto calculated" style={{ paddingLeft: 24, fontWeight: 700, color: undisbursed < 0 ? C.red : '#1B2452', fontVariantNumeric: 'tabular-nums' }} />
            </div>
          </Fld>
          <Fld id="ln-rate" label="Rate of Interest" required error={errOf('rate')} hint="Per annum, e.g. 10.50">
            <div className="ln-adorn">
              <input id="ln-rate" className="ln-input" inputMode="decimal" placeholder="Enter ROI" value={L.rate} aria-invalid={errOf('rate') ? 'true' : undefined} aria-describedby="ln-rate-msg"
                onChange={e => { const t = e.target.value.replace(/[%\s]/g, ''); if (/^\d{0,3}(\.\d{0,4})?$/.test(t)) setLoan('rate', t); }} onBlur={touch('rate')} style={{ paddingRight: 56 }} />
              <span className="ln-post" aria-hidden="true">% p.a.</span>
            </div>
          </Fld>
        </div>
        <div className="ln-grid">
          <Fld id="ln-rate_type" label="Type of Rate" required error={errOf('rate_type')}>{sel('rate_type', K.rate_types, 'Select')}</Fld>
          <Fld id="ln-interest_method" label="Method of Calculating Interest" required error={errOf('interest_method')} hint={(K.methods.find(m => m.value === L.interest_method) || {}).description || 'Reducing or Fixed (flat)'}>
            {sel('interest_method', K.methods.map(m => [m.value, m.value === 'Fixed' ? 'Fixed (flat)' : m.value]), 'Select')}
          </Fld>
          <Fld id="ln-tenure_value" label="Tenure" required error={errOf('tenure_value')} hint={Number.isInteger(months) ? `= ${months} months` : 'Months or years'}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input id="ln-tenure_value" className="ln-input" inputMode="decimal" placeholder="e.g. 60" value={L.tenure_value} aria-invalid={errOf('tenure_value') ? 'true' : undefined} aria-describedby="ln-tenure_value-msg"
                onChange={e => { const t = e.target.value.trim(); if (/^\d{0,3}(\.\d{0,2})?$/.test(t)) setLoan('tenure_value', t); }} onBlur={touch('tenure_value')} style={{ flex: 1, minWidth: 0 }} />
              <select id="ln-tenure_unit" aria-label="Tenure unit" className="ln-input" value={L.tenure_unit} onChange={e => setLoan('tenure_unit', e.target.value)} style={{ width: 112, flex: 'none' }}>
                {K.units.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
          </Fld>
          <Fld id="ln-escrow" label="ESCROW Mechanism" required error={errOf('escrow')} hint={L.escrow === 'Yes' ? 'ESCROW Bank Account Details opened below' : 'Yes opens the ESCROW bank account details'}>
            {sel('escrow', ['Yes', 'No'], 'Select')}
          </Fld>
        </div>
        <div className="ln-grid">
          <Fld id="ln-start_date" label="Start Date" required error={errOf('start_date')}>
            <DateBox id="ln-start_date" value={L.start_date} onChange={v => setLoan('start_date', v)} onBlur={touch('start_date')} invalid={!!errOf('start_date')} describedBy="ln-start_date-msg" label="Start Date" />
          </Fld>
          <Fld id="ln-end_date" label="End Date" required error={errOf('end_date')}
            warn={mismatch ? `Tenure of ${months} months from ${dmy(L.start_date)} gives ${dmy(suggested)} — check the sanction letter / agreement` : ''}
            hint={suggested ? (endAuto ? 'Suggested from Start Date + Tenure — you may change it' : `Suggested: ${dmy(suggested)}`) : 'Suggested once Start Date and Tenure are filled'}>
            <DateBox id="ln-end_date" value={L.end_date} onChange={v => { setEndAuto(false); setLoan('end_date', v); }} onBlur={touch('end_date')} invalid={!!errOf('end_date')} describedBy="ln-end_date-msg" label="End Date" min={L.start_date || undefined} />
            {suggested && !endAuto && L.end_date !== suggested && <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={() => { setEndAuto(true); setLoan('end_date', suggested); }}>Use {dmy(suggested)}</button>}
          </Fld>
          <Fld id="ln-tds_applicable" label="TDS Applicable" required error={errOf('tds_applicable')}
            hint={L.tds_applicable === 'Yes' ? 'Choose the TDS Mode alongside' : L.tds_applicable === 'No' ? 'No TDS on this loan' : 'Yes asks for Direct Debit or Reimbursement'}>
            {sel('tds_applicable', ['Yes', 'No'], 'Select', {
              onChange: e => { const v = e.target.value; setF(x => ({ ...x, loan: { ...x.loan, tds_applicable: v, tds_mode: v === 'Yes' ? x.loan.tds_mode : '' } })); touch('tds_applicable')(); },
            })}
          </Fld>
          {L.tds_applicable === 'Yes' && (
            <Fld id="ln-tds_mode" label="TDS Mode" required error={errOf('tds_mode')} hint="Direct Debit or Reimbursement">
              {sel('tds_mode', K.tds_modes || ['Direct Debit', 'Reimbursement'], 'Select')}
            </Fld>
          )}
        </div>
        <RepaymentTermsFields value={L.repayment} onChange={v => setLoan('repayment', v)} errOf={errOf} touch={touch} K={K.terms} loan={{ start_date: L.start_date, end_date: L.end_date, tenure_months: Number.isInteger(months) ? months : null }}
          carried={loan && loan.repayment_terms && loan.repayment_terms.migrated ? { first: loan.repayment_terms.interest && loan.repayment_terms.interest.first_eff, fromSchedule: !(loan.repayment_terms.interest && loan.repayment_terms.interest.first_assumed) } : null} />
      </FormSection>

      {/* 03 — only with ESCROW Mechanism = Yes */}
      {L.escrow === 'Yes' && (
        <FormSection id="ln-s3" no="03" icon="bank" title="ESCROW Bank Account Details" sub="All five fields are required when ESCROW Mechanism is Yes · the account number is kept encrypted and shown masked" tone="lav"
          open={open.s3} onToggle={() => setOpen(o => ({ ...o, s3: !o.s3 }))} status={<Done filled={s3} total={5} />}>
          <div className="ln-grid">
            <Fld id="ln-escrow.holder" label="Bank Account Holder Name" required error={errOf('escrow.holder')}>
              <input id="ln-escrow.holder" className="ln-input" value={f.escrow.holder} maxLength={150} placeholder="As in the bank's records" aria-invalid={errOf('escrow.holder') ? 'true' : undefined}
                onChange={e => setEsc('holder', e.target.value)} onBlur={touch('escrow.holder')} />
            </Fld>
            <Fld id="ln-escrow.bank" label="Bank Name" required error={errOf('escrow.bank')} hint="Choose or type">
              <Combo id="ln-escrow.bank" free value={f.escrow.bank} options={K.banks.map(b => ({ value: b, label: b }))} placeholder="Select or type bank" invalid={!!errOf('escrow.bank')}
                onChange={v => { setEsc('bank', v); }} />
            </Fld>
            <Fld id="ln-escrow.account" label="Bank Account No." required error={errOf('escrow.account')}
              hint={savedAccount ? `Saved: ${loan.escrow_details.account_masked} — leave blank to keep it, type a number to replace it` : 'Leading zeros are kept'}>
              <div className="ln-adorn">
                <input id="ln-escrow.account" className="ln-input" type={showAcc ? 'text' : 'password'} autoComplete="off" value={f.escrow.account} maxLength={24}
                  placeholder={savedAccount ? loan.escrow_details.account_masked : 'Enter account number'} aria-invalid={errOf('escrow.account') ? 'true' : undefined}
                  onChange={e => setEsc('account', e.target.value.replace(/[^A-Za-z0-9\s-]/g, '').toUpperCase())} onBlur={touch('escrow.account')} style={{ paddingRight: 40, letterSpacing: showAcc ? 0.5 : 2 }} />
                <button type="button" className="ln-iconbtn" aria-label={showAcc ? 'Hide account number' : 'Show account number'} aria-pressed={showAcc} title={showAcc ? 'Hide' : 'Show'}
                  onClick={() => setShowAcc(s => !s)} style={{ position: 'absolute', right: 5, top: 5 }}><Icon name={showAcc ? 'eyeOff' : 'eye'} size={18} /></button>
              </div>
              {savedAccount && lm.can_reveal && (revealed
                ? <div className="ln-hint" style={{ color: C.text }}>Saved number: <b style={{ letterSpacing: 0.5 }}>{revealed}</b> <button type="button" className="ln-link" onClick={() => setRevealed('')}>Hide</button></div>
                : <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={reveal}>Show saved number (recorded in the audit trail)</button>)}
            </Fld>
            <Fld id="ln-escrow.ifsc" label="IFSC Code" required error={errOf('escrow.ifsc')} hint="11 characters, e.g. HDFC0001234">
              <input id="ln-escrow.ifsc" className="ln-input" value={f.escrow.ifsc} maxLength={11} placeholder="e.g. HDFC0001234" aria-invalid={errOf('escrow.ifsc') ? 'true' : undefined} style={{ textTransform: 'uppercase', letterSpacing: 0.5 }}
                onChange={e => setEsc('ifsc', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} onBlur={touch('escrow.ifsc')} />
            </Fld>
          </div>
          <div className="ln-grid">
            <Fld id="ln-escrow.branch" label="Bank Branch Name" required error={errOf('escrow.branch')}>
              <input id="ln-escrow.branch" className="ln-input" value={f.escrow.branch} maxLength={120} placeholder="Branch of the bank" aria-invalid={errOf('escrow.branch') ? 'true' : undefined}
                onChange={e => setEsc('branch', e.target.value)} onBlur={touch('escrow.branch')} />
            </Fld>
          </div>
        </FormSection>
      )}

      {/* 04 */}
      <FormSection id="ln-s4" no="04" icon="users" title="Client Details" sub="Clients whose revenue backs this loan — optional for a general corporate loan" open={open.s4} onToggle={() => setOpen(o => ({ ...o, s4: !o.s4 }))}
        status={<Done optional={f.clients.length ? `${f.clients.length} client${f.clients.length === 1 ? '' : 's'}` : 'Optional'} />}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 14 }}>
          <Mini label="Total Clients" value={totals.clients} color="#6554C5" />
          <Mini label="Total Branches" value={totals.branches} color="#249D98" />
          <Mini label="Total Monthly Revenue" value={rupee(totals.monthly)} color="#C58C2B" />
          <Mini label="Annualised Revenue" value={rupee(totals.annual)} color="#D85D70" />
        </div>
        <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>
          {!L.entity_id ? 'Choose the company first to see its branches and clients.' : dir.loading ? 'Loading the company\'s clients…' : dir.source ? <>Branches and clients from <b>{dir.source}</b>{dir.as_of ? ` — terms in force on ${dmy(dir.as_of)}` : ''}. Revenue and dates are filled from there; you can change them.</> : dir.note}
        </div>
        <div id="ln-clients" tabIndex={-1} className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
          <table className="ln-table">
            <thead><tr><th>Branch Name</th><th>Client Name</th><th className="num">Monthly Revenue</th><th>Lock-in End Date</th><th>Agreement End Date</th><th>Indicators</th><th>Action</th></tr></thead>
            <tbody>
              {f.clients.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: C.muted, padding: 18 }}>No clients mapped — a general corporate loan can be saved without clients.</td></tr>}
              {f.clients.map((r, i) => (
                <tr key={r.id} style={editing && editing.index === i ? { background: '#FBFAFF' } : undefined}>
                  <td>{r.branch}</td>
                  <td>{r.client}{r.source === 'cashflow' && <span title="From Management Cash Flow" style={{ marginLeft: 6, fontSize: 10, color: '#249D98', fontWeight: 700 }}>CASH FLOW</span>}
                    {(errOf(`clients.${i}.client`) || errOf(`clients.${i}.branch`)) && <div className="ln-err">{errOf(`clients.${i}.client`) || errOf(`clients.${i}.branch`)}</div>}</td>
                  <td className="num">{r.monthly_revenue === '' ? '—' : rupee(r.monthly_revenue)}</td>
                  <td>{r.lockin_end ? dmy(r.lockin_end) : '—'}</td>
                  <td>{r.agreement_end ? dmy(r.agreement_end) : '—'}</td>
                  <td><RiskTags risks={risksOf(r, L.end_date)} /></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button type="button" className="ln-link" onClick={() => setEditing({ index: i, row: { ...r } })} disabled={!!editing}>Edit</button>{' / '}
                    <button type="button" className="ln-link danger" onClick={() => setF(x => ({ ...x, clients: x.clients.filter((_, j) => j !== i) }))} disabled={!!editing} aria-label={`Remove ${r.client}`}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
            {f.clients.length > 0 && <tfoot><tr><td /><td>Total</td><td className="num">{rupee(totals.monthly)}</td><td colSpan={4} /></tr></tfoot>}
          </table>
        </div>
        {editing
          ? <ClientEditor key={editing.row.id} row={editing.row} dir={dir} isNew={editing.index === 'new'} others={f.clients.filter((_, j) => j !== editing.index)}
            onCancel={() => setEditing(null)}
            onSave={row => { setF(x => ({ ...x, clients: editing.index === 'new' ? [...x.clients, row] : x.clients.map((c, j) => (j === editing.index ? row : c)) })); setEditing(null); }} />
          : <Btn kind="soft" onClick={() => setEditing({ index: 'new', row: { id: tmp('new'), branch: '', client: '', source: 'manual', ref: '', monthly_revenue: '', lockin_end: '', agreement_end: '', fetched: null } })}
            disabled={!L.entity_id || f.clients.length >= K.max_clients} style={{ marginTop: 12 }} title={!L.entity_id ? 'Choose the company first' : undefined}><Icon name="plus" size={16} /> Add Client</Btn>}
        {f.clients.some(r => risksOf(r, L.end_date).length) && <div className="ln-warn" style={{ marginTop: 10 }}>⚠ Indicators are for management review only — they do not stop the loan from being saved.</div>}
      </FormSection>

      {/* 05 */}
      <FormSection id="ln-s5" no="05" icon="phone" title="Lender Contact Details" sub="Up to five contact persons; one is the Primary Contact" open={open.s5} onToggle={() => setOpen(o => ({ ...o, s5: !o.s5 }))}
        status={<Done optional={`${f.contacts.filter(c => c.name.trim()).length}/${K.max_contacts} contacts`} />}>
        {errOf('contacts') && <div className="ln-err" role="alert" style={{ marginBottom: 8 }}>{errOf('contacts')}</div>}
        <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
          <table className="ln-table">
            <thead><tr><th style={{ width: 70 }}>Primary</th><th>Contact Person Name</th><th>Mail ID</th><th>Mobile No.</th><th>Action</th></tr></thead>
            <tbody>
              {f.contacts.map((c, i) => {
                const setC = (k, v) => setF(x => ({ ...x, contacts: x.contacts.map((y, j) => (j === i ? { ...y, [k]: v } : y)) }));
                const e = k => errOf(`contacts.${i}.${k}`) || (touched[`contacts.${i}`] ? errs[`contacts.${i}.${k}`] : '');
                return (
                  <tr key={c.id}>
                    <td><input type="radio" name="ln-primary" checked={c.primary} aria-label={`Primary contact: ${c.name || `contact ${i + 1}`}`} onChange={() => setF(x => ({ ...x, contacts: x.contacts.map((y, j) => ({ ...y, primary: j === i })) }))} /></td>
                    {c.editing ? (
                      <>
                        <td><input id={`ln-ct-${i}-name`} className="ln-input" value={c.name} maxLength={120} placeholder="Contact Person Name" aria-label="Contact Person Name" aria-invalid={e('name') ? 'true' : undefined} onChange={ev => setC('name', ev.target.value)} />{e('name') && <div className="ln-err">{e('name')}</div>}</td>
                        <td><input id={`ln-ct-${i}-email`} className="ln-input" type="email" value={c.email} maxLength={254} placeholder="name@company.com" aria-label="Mail ID" aria-invalid={e('email') ? 'true' : undefined} onChange={ev => setC('email', ev.target.value.trim())} />{e('email') && <div className="ln-err">{e('email')}</div>}</td>
                        <td><input id={`ln-ct-${i}-mobile`} className="ln-input" type="tel" value={c.mobile} maxLength={20} placeholder="+91 XXXXX XXXXX" aria-label="Mobile No." aria-invalid={e('mobile') ? 'true' : undefined} onChange={ev => setC('mobile', ev.target.value.replace(/[^\d+\s-]/g, ''))} />{e('mobile') && <div className="ln-err">{e('mobile')}</div>}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="ln-link" onClick={() => { setTouched(t => ({ ...t, [`contacts.${i}`]: true })); const k = Object.keys(check({ ...f, contacts: f.contacts }, 'final', { savedAccount })).filter(x => x.startsWith(`contacts.${i}.`)); if (!k.length && c.name.trim()) setC('editing', false); }}>Done</button>{' / '}
                          <button type="button" className="ln-link danger" onClick={() => setF(x => { const left = x.contacts.filter((_, j) => j !== i); if (left.length && !left.some(y => y.primary)) left[0] = { ...left[0], primary: true }; return { ...x, contacts: left }; })}>Remove</button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{c.name}{c.primary && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#5543B2', background: '#EEEBFC', borderRadius: 999, padding: '1px 7px' }}>PRIMARY</span>}{(e('name')) && <div className="ln-err">{e('name')}</div>}</td>
                        <td>{c.email || '—'}{e('email') && <div className="ln-err">{e('email')}</div>}</td>
                        <td>{c.mobile || '—'}{e('mobile') && <div className="ln-err">{e('mobile')}</div>}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="ln-link" onClick={() => setC('editing', true)}>Edit</button>{' / '}
                          <button type="button" className="ln-link danger" aria-label={`Remove ${c.name}`} onClick={() => setF(x => { const left = x.contacts.filter((_, j) => j !== i); if (left.length && !left.some(y => y.primary)) left[0] = { ...left[0], primary: true }; return { ...x, contacts: left }; })}>Remove</button>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
              {f.contacts.length === 0 && <tr><td colSpan={5} style={{ textAlign: 'center', color: C.muted, padding: 16 }}>No contact persons.</td></tr>}
            </tbody>
          </table>
        </div>
        <Btn kind="soft" style={{ marginTop: 12 }} disabled={contactsUsed >= K.max_contacts} title={contactsUsed >= K.max_contacts ? 'Five contact persons is the most a loan can keep' : undefined}
          onClick={() => setF(x => ({ ...x, contacts: [...x.contacts, blankContact(!x.contacts.length)] }))}><Icon name="plus" size={16} /> Add Contact Person ({contactsUsed}/{K.max_contacts})</Btn>
      </FormSection>

      {/* sticky footer */}
      <div className="ln-footer" style={{ position: 'sticky', bottom: 0, zIndex: 25, background: 'rgba(255,255,255,0.97)', borderTop: `1px solid ${C.border}`, boxShadow: '0 -8px 20px rgba(16,24,40,0.08)', padding: '12px 18px', margin: '0 -4px', borderRadius: '12px 12px 0 0', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px', fontSize: 12, color: C.muted, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {loan ? <><b style={{ color: '#1B2452', fontSize: 13 }}>{loan.loan_no}</b><LoanStatus status={loan.status} /></> : <span>New loan — the Loan ID is given when it is first saved</span>}
          <span style={{ color: dirty ? C.amber : C.green, fontWeight: 600 }}>{dirty ? '● Unsaved changes' : '✓ No unsaved changes'}</span>
        </div>
        <Btn kind="ghost" onClick={() => (dirty ? setAsk({ kind: 'cancel' }) : onCancel())} disabled={!!busy}>Cancel</Btn>
        <Btn kind="ghost" onClick={() => setAsk({ kind: 'reset' })} disabled={!!busy || !dirty}>Reset</Btn>
        <Btn kind="soft" onClick={() => save('draft')} disabled={!!busy || !isDraft} title={!isDraft ? `A ${loan.status.toLowerCase()} loan cannot go back to Draft` : 'Save what is filled so far (only the company is needed)'}>{busy === 'draft' ? 'Saving…' : 'Save as Draft'}</Btn>
        <Btn kind="primary" onClick={() => save('final')} disabled={!!busy}>{busy === 'final' ? 'Saving…' : 'Save Loan'}</Btn>
        <Btn kind="primary" onClick={() => save('another')} disabled={!!busy} style={{ background: '#1B2452', borderColor: '#1B2452' }}>{busy === 'another' ? 'Saving…' : 'Save & Add Another'}</Btn>
      </div>

      {ask && ask.kind === 'over' && (
        <Confirm title="Disbursed Amount is more than the Sanction Amount" yes="Save anyway" no="Go back and correct" onNo={() => setAsk(null)} onYes={() => { const how = ask.how; setAsk(null); save(how, true); }}>
          {ask.text || <>Disbursed Amount ({rupee(L.disbursed)}) is more than the Sanction Amount ({rupee(L.sanction)}) by <b>{rupee(Math.round((Number(L.disbursed) - Number(L.sanction)) * 100) / 100)}</b>.</>}
          <p style={{ marginBottom: 0 }}>Save the loan with these amounts?</p>
        </Confirm>
      )}
      {ask && ask.kind === 'cancel' && <Confirm title="Discard unsaved changes?" yes="Discard and leave" no="Keep editing" danger onNo={() => setAsk(null)} onYes={() => { setAsk(null); onCancel(); }}>The changes made in this form since it was last saved will be lost.</Confirm>}
      {ask && ask.kind === 'reset' && <Confirm title="Reset the form?" yes="Reset" no="Keep my entries" danger onNo={() => setAsk(null)} onYes={() => { setAsk(null); setF(initial); setTouched({}); setTried(false); setServerErr({}); setEditing(null); setEndAuto(!loan || !loan.end_date || loan.end_date === suggestEnd(loan.start_date, loan.tenure_months)); top.current?.scrollIntoView({ block: 'start' }); }}>
        {loan ? 'Every field goes back to what was last saved.' : 'Every field you have entered will be cleared.'}
      </Confirm>}
      {catModal && (
        <Modal title="Add New Category" onClose={() => setCatModal(null)} width={420}>
          <form onSubmit={async ev => {
            ev.preventDefault();
            setCatModal(m => ({ ...m, busy: true, error: '' }));
            try {
              const r = await api.loanAddCategory(catModal.name);
              setLm(m => ({ ...m, categories: r.categories }));
              setLoan('category_id', r.category.id);
              setCatModal(null);
              toast.ok(`Category "${r.category.name}" added and selected`);
            } catch (e) { setCatModal(m => ({ ...m, busy: false, error: errMsg(e) })); }
          }}>
            <Fld id="ln-newcat" label="Category Name" required error={catModal.error} hint="Kept for every company's loans; a name already in the list is refused">
              <input id="ln-newcat" className="ln-input" autoFocus value={catModal.name} maxLength={60} onChange={e => setCatModal(m => ({ ...m, name: e.target.value, error: '' }))} aria-invalid={catModal.error ? 'true' : undefined} />
            </Fld>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <Btn kind="ghost" onClick={() => setCatModal(null)}>Cancel</Btn>
              <Btn kind="primary" type="submit" disabled={catModal.busy || catModal.name.trim().length < 2}>{catModal.busy ? 'Saving…' : 'Save'}</Btn>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
