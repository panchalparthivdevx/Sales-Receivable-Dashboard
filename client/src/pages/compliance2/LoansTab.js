import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Note, Empty } from './ui';
import { Hero, Pills } from './ui2';
import { LoanStyle, useToasts, Confirm, Icon } from './loanUi';
import LoanForm from './LoanForm';
import LoanRegister from './LoanRegister';
import LoanDetails from './LoanDetails';
import LoanReports from './LoanReports';

// Loans (19 Dec 2026) — the tab between Provident Fund & PT and Payroll imports. Sub-tabs: Dashboard and Reports (coming soon — the
// user will give their requirements later) and Add New Loans: the loan register (landing view) with "+ Add New Loan", and the
// five-section loan form. Server: server/compliance2/loans.js + lib/loans.js. Live and demo spaces never share loans.
// 21 Dec 2026: clicking a Loan ID opens the loan's details page (LoanDetails.js — Loan Overview, Repayment Schedule, Fixed Deposit,
// Documents; server/compliance2/loanDetails.js). Dashboard and Reports are not changed.
// 30 Dec 2026: Reports built (LoanReports.js — Monthly EMI, Loan Details, EMI & TDS, from the user's "Loan Report Format.xlsx"); a Loan ID
// there opens the loan's details page here, and a loan whose TDS Applicable is not filled opens in Edit Loan.

const SUBS = [['dashboard', 'Dashboard'], ['reports', 'Reports'], ['add', 'Add New Loans']];
const read = (k, d) => { try { return sessionStorage.getItem(k) || d; } catch (_) { return d; } };
const write = (k, v) => { try { sessionStorage.setItem(k, v); } catch (_) { /* optional */ } };

function ComingSoon({ what, text, onGo }) {
  return (
    <section style={{ background: '#fff', border: `1px dashed #CFC8F7`, borderRadius: 14, padding: '42px 24px', textAlign: 'center' }}>
      <span aria-hidden="true" style={{ width: 54, height: 54, borderRadius: 14, background: '#EEEBFC', color: '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="loan" size={26} /></span>
      <h3 style={{ margin: '14px 0 6px', fontSize: 18, color: '#1B2452' }}>{what} — coming soon</h3>
      <p style={{ margin: '0 auto', maxWidth: 560, fontSize: 13, color: C.muted, lineHeight: 1.6 }}>{text}</p>
      <Btn kind="soft" onClick={onGo} style={{ marginTop: 16 }}>Go to Add New Loans</Btn>
    </section>
  );
}

export default function LoansTab({ demo, stamp, setLeaveGuard }) {
  const [sub, setSubRaw] = useState(() => read('c2_loans_sub', 'add'));
  const [lm, setLm] = useState(null);
  const [err, setErr] = useState('');
  const [loans, setLoans] = useState(null);
  const [listErr, setListErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState({ kind: 'list' });                 // list | new | edit (with the loan) | details (with its id)
  const [formKey, setFormKey] = useState(0);
  const [highlight, setHighlight] = useState('');
  const [leaveAsk, setLeaveAsk] = useState(null);
  const dirty = useRef(false);
  const toast = useToasts();

  const loadMeta = useCallback(() => api.loansMeta().then(m => { setLm(m); setErr(''); }).catch(e => setErr(errMsg(e))), []);
  const loadList = useCallback(() => { setLoading(true); return api.loans().then(r => { setLoans(r.loans); setListErr(''); }).catch(e => setListErr(errMsg(e))).finally(() => setLoading(false)); }, []);
  useEffect(() => { loadMeta(); loadList(); }, [loadMeta, loadList, stamp]);

  // unsaved changes in the form: leaving the tab (or this sub-tab, or the form) asks first
  const onDirty = useCallback(d => { dirty.current = d; }, []);
  useEffect(() => {
    if (!setLeaveGuard) return undefined;
    setLeaveGuard(go => { if (!dirty.current) return true; setLeaveAsk({ go }); return false; });
    return () => setLeaveGuard(null);
  }, [setLeaveGuard]);
  const guarded = go => { if (dirty.current) setLeaveAsk({ go }); else go(); };
  const setSub = s => guarded(() => { setSubRaw(s); write('c2_loans_sub', s); if (s !== 'add') setMode({ kind: 'list' }); });
  const toList = () => { dirty.current = false; setMode({ kind: 'list' }); window.scrollTo?.(0, 0); };
  const openEdit = async id => {
    try { const r = await api.loan(id); setMode({ kind: 'edit', loan: r.loan }); setHighlight(id); window.scrollTo?.(0, 0); } catch (e) { toast.error(errMsg(e)); }
  };
  const onSaved = (loan, how) => {
    loadList();
    dirty.current = false;
    if (how === 'draft') setMode({ kind: 'edit', loan });
    else if (how === 'another') { setMode({ kind: 'new' }); setFormKey(k => k + 1); window.scrollTo?.(0, 0); }
    else { setHighlight(loan.id); setMode({ kind: 'list' }); window.scrollTo?.(0, 0); }
  };

  // from Reports: a Loan ID opens the loan's details page; "TDS Applicable not filled" opens Edit Loan
  const fromReport = (id, how) => guarded(() => {
    setSubRaw('add'); write('c2_loans_sub', 'add'); setHighlight(id);
    if (how === 'edit') openEdit(id); else { setMode({ kind: 'details', id }); window.scrollTo?.(0, 0); }
  });

  const formTitle = mode.kind === 'edit' ? `Edit loan ${mode.loan.loan_no}` : 'Register a new loan';
  return (
    <div>
      <LoanStyle />
      {toast.view}
      <Hero eyebrow="LOANS" title="Loans" sub="Every loan and borrowing facility of the group companies — lender, terms, ESCROW bank account, the clients whose revenue backs it and the lender's contact persons."
        tag={demo ? 'Demo space · illustrative loans' : 'Live space'} tagSub={demo ? 'Invented names and amounts — never mixed with live data' : 'No sample loans — only what your team registers'} />
      <Pills items={SUBS} value={sub} onChange={setSub} label="Loans" />
      {err && <Note tone="error">{err} <button type="button" className="ln-link" onClick={loadMeta}>Try again</button></Note>}
      {sub === 'dashboard' && <ComingSoon what="Dashboard" onGo={() => setSub('add')} text="The overall loan portfolio and financial overview will be built here once you share its requirements. Every loan registered in Add New Loans will feed it." />}
      {sub === 'reports' && !lm && !err && <Empty>Loading reports…</Empty>}
      {sub === 'reports' && lm && <LoanReports lm={lm} toast={toast} stamp={stamp} onOpen={id => fromReport(id)} onEditLoan={id => fromReport(id, 'edit')} />}
      {sub === 'add' && !lm && !err && <Empty>Loading loans…</Empty>}
      {sub === 'add' && lm && mode.kind === 'list' && (
        <LoanRegister lm={lm} loans={loans} loading={loading} error={listErr} toast={toast} highlight={highlight} onReload={loadList}
          onAdd={() => { setHighlight(''); setMode({ kind: 'new' }); setFormKey(k => k + 1); window.scrollTo?.(0, 0); }} onEdit={openEdit}
          onDetails={id => { setHighlight(id); setMode({ kind: 'details', id }); window.scrollTo?.(0, 0); }} />
      )}
      {sub === 'add' && lm && mode.kind === 'details' && (
        <LoanDetails key={mode.id} id={mode.id} lm={lm} toast={toast} onDirty={onDirty} onBack={() => guarded(toList)} onEdit={id => guarded(() => openEdit(id))} onChanged={loadList} demo={demo} />
      )}
      {sub === 'add' && lm && (mode.kind === 'new' || mode.kind === 'edit') && (
        <>
          <nav aria-label="Breadcrumb" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 12, flexWrap: 'wrap' }}>
            <button type="button" className="ln-link" onClick={() => guarded(toList)}>← Loan Register</button>
            <span style={{ color: C.faint }}>/</span>
            <b style={{ color: '#1B2452' }}>{formTitle}</b>
            <span style={{ fontSize: 12, color: C.muted, marginLeft: 6 }}>Fields marked <span style={{ color: C.red }}>*</span> are required for Save Loan; Save as Draft needs only the company.</span>
          </nav>
          {!lm.can_edit && <Note tone="warn">You can view loans but not register or change them (needs the Initiator or Master data right).</Note>}
          <LoanForm key={`${mode.kind}-${mode.loan ? mode.loan.id : 'new'}-${formKey}`} lm={lm} setLm={setLm} loan={mode.kind === 'edit' ? mode.loan : null} toast={toast}
            onDirty={onDirty} onCancel={toList} onSaved={onSaved} />
        </>
      )}
      {leaveAsk && (
        <Confirm title="Discard unsaved changes?" yes="Discard and leave" no="Keep editing" danger onNo={() => setLeaveAsk(null)}
          onYes={() => { const go = leaveAsk.go; setLeaveAsk(null); dirty.current = false; setMode({ kind: 'list' }); go(); }}>
          {mode.kind === 'details' ? 'The repayment schedule being entered is not saved yet (Save as Draft keeps it). Leaving now discards it.' : 'The loan form has changes that are not saved yet. Leaving now discards them.'}
        </Confirm>
      )}
    </div>
  );
}
