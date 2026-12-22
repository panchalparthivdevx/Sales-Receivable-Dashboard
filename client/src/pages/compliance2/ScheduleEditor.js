import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Modal } from './ui';
import { Fld, DateBox, Confirm, dmy, isIso } from './loanUi';
import { P2, R2, AMOUNTS, Kpi, kpiGrid, ScheduleGrid } from './loanSched';

// Loans → a loan → Repayment Schedule: the grid editor used to type / paste a schedule (Enter Data Manually), to edit a saved one and to
// check and confirm an import (LoanImport.js) — with the server's check (flags, calculated fills, reconciliation with the Loan Master)
// and saving (the reason for a revision, the confirmation of differences). Nothing here changes a figure by itself.

const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const h3 = { margin: 0, fontSize: 15, color: '#1B2452' };

/** Saving a schedule: the reason for a revision, the confirmation of differences, a stale view */
export function useSaver(loanId, s, toast, done) {
  const [ask, setAsk] = useState(null);           // { kind: 'reason' | 'confirm', body, message, warnings }
  const [busy, setBusy] = useState(false);
  const send = useCallback(async body => {
    setBusy(true);
    try {
      const r = await api.loanScheduleSave(loanId, { ...body, rev: s.rev });
      setAsk(null);
      toast.ok(r.message);
      done(r);
    } catch (e) {
      const d = e?.response?.data || {};
      if (e?.response?.status === 409 && d.warnings && !body.confirm) setAsk({ kind: 'confirm', body, message: d.error, warnings: d.warnings });
      else if (e?.response?.status === 400 && d.errors && d.errors.reason) setAsk({ kind: 'reason', body, error: d.errors.reason });
      else { toast.error(errMsg(e)); setAsk(a => (a ? { ...a, error: errMsg(e) } : a)); }
    } finally { setBusy(false); }
  }, [loanId, s.rev, toast, done]);
  const save = body => (s.active && body.mode !== 'draft' && !body.reason ? setAsk({ kind: 'reason', body, text: '' }) : send(body));
  const view = ask && (ask.kind === 'reason' ? (
    <Modal title="Reason for revising the schedule" onClose={() => setAsk(null)} width={520}>
      <div style={{ fontSize: 13, color: C.text, marginBottom: 10, lineHeight: 1.5 }}>The active schedule (Version {s.active?.v}) stays in the history. Say why it is being revised — kept with the new version, its date and your name.</div>
      <textarea id="ln-rev-reason" className="ln-input" autoFocus style={{ height: 90, padding: 10, resize: 'vertical' }} maxLength={500} value={ask.text || ''} onChange={e => setAsk(a => ({ ...a, text: e.target.value, error: '' }))} placeholder="e.g. Revised schedule received from the lender after part-prepayment" />
      {ask.error && <div className="ln-err" role="alert">{ask.error}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={() => setAsk(null)} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" disabled={busy || (ask.text || '').trim().length < 3} onClick={() => send({ ...ask.body, reason: ask.text.trim() })}>{busy ? 'Saving…' : 'Save new version'}</Btn>
      </div>
    </Modal>
  ) : (
    <Confirm title="Save with these differences?" yes="Save anyway" no="Go back and check" busy={busy} onNo={() => setAsk(null)} onYes={() => send({ ...ask.body, confirm: true })}>
      <div>{ask.message}</div>
      {(ask.warnings || []).filter(w => w.level === 'error' || w.code === 'final_balance').slice(0, 6).map((w, i) => <div key={i} style={{ fontSize: 12, color: '#B54708', marginTop: 6 }}>⚠ {w.message || w.text}</div>)}
      <div style={{ fontSize: 12, color: C.muted, marginTop: 10 }}>The figures are saved exactly as they are — nothing is moved into the last instalment to hide a difference. Your confirmation is recorded with the version.</div>
    </Confirm>
  ));
  return { save, send, view, busy };
}

// ── Manual entry and the corrections of an import (the grid) ──────────────────
const MONTHS_PER = { Monthly: 1, Quarterly: 3, 'Half-Yearly': 6, Yearly: 12 };
function shift(iso, months, day) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7);
  const t = y * 12 + (m - 1) + months, ny = Math.floor(t / 12), nm = (t % 12) + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const d = day === 'last' ? dim : Math.min(Number(day) || +iso.slice(8, 10), dim);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/** rows (paise, ISO dates) → the grid's text. blankCalc (an import being checked): figures the server calculated stay empty, so they stay
 *  "calculated" and the lender's own figures stay "lender" — a saved version being edited shows every figure */
export const rowsToText = (rows, blankCalc = false) => rows.map(r => [blankCalc && r.src && r.src.no === 'calc' ? '' : String(r.no ?? ''), r.raw && r.raw.date ? r.raw.date : r.date && !(blankCalc && r.src && r.src.date === 'calc') ? dmy(r.date) : '',
  ...AMOUNTS.map(k => (r.raw && r.raw[k] !== undefined ? r.raw[k] : blankCalc && r.src && r.src[k] === 'calc' ? '' : r[k] === null || r[k] === undefined ? '' : P2(r[k])))]);

export function ScheduleEditor({ loanId, s, initialRows, source, importId, editedFrom, toast, onDirty, onSaved, onCancel, title, intro, extraTop }) {
  const [rows, setRows] = useState(() => initialRows || []);
  const [ck, setCk] = useState(null);
  const [checking, setChecking] = useState(false);
  const [gen, setGen] = useState({ n: String(s.loan.tenure_months || ''), first: s.defaults.first_emi_date || '', freq: 'Monthly' });
  const [replace, setReplace] = useState(false);
  // the loan's own repayment terms (saved in Edit Loan): one row per due date, ₹0 on the side not due that day
  const termRows = s.terms && s.terms.same && !s.terms.migrated && (s.term_dates || []).length ? s.term_dates : null;
  const saver = useSaver(loanId, s, toast, r => { onDirty && onDirty(false); onSaved(r); });
  const first = useRef(JSON.stringify(initialRows || []));
  const timer = useRef(null);
  const seq = useRef(0);
  useEffect(() => { onDirty && onDirty(JSON.stringify(rows) !== first.current); }, [rows, onDirty]);
  useEffect(() => () => onDirty && onDirty(false), [onDirty]);
  const check = useCallback(async list => {
    if (!list.length) { setCk(null); return; }
    const my = ++seq.current;
    setChecking(true);
    try { const r = await api.loanScheduleCheck(loanId, list, importId); if (my === seq.current) setCk(r); }
    catch (e) { if (my === seq.current) toast.error(errMsg(e)); }
    finally { if (my === seq.current) setChecking(false); }
  }, [loanId, importId, toast]);
  useEffect(() => { clearTimeout(timer.current); timer.current = setTimeout(() => check(rows), 650); return () => clearTimeout(timer.current); }, [rows, check]);
  const create = () => {
    if (replace === 'terms') { createFromTerms(); return; }
    const n = Number(gen.n);
    if (!(n > 0 && n <= 720) || !isIso(gen.first)) { toast.error('Give the number of instalments (1–720) and the first EMI date'); return; }
    const day = s.loan.instalment_day || +gen.first.slice(8, 10);
    setRows(Array.from({ length: n }, (_, i) => [String(i + 1), dmy(i === 0 ? gen.first : shift(gen.first, i * MONTHS_PER[gen.freq], day)), '', '', '', '']));
    setReplace(false);
  };
  const createFromTerms = () => {
    setRows(termRows.map((d, i) => [String(i + 1), dmy(d.date), d.principal ? '' : '0', d.interest ? '' : '0', '', '']));
    setReplace(false);
  };
  const counts = ck ? ck.counts : null;
  const label = { missing: ['missing', 'missing'], unreadable: ['unreadable', 'unreadable'], mismatch: ['difference', 'differences'], rounding: ['rounding difference', 'rounding differences'], duplicates: ['duplicate', 'duplicates'], order: ['out of date order', 'out of date order'], verify: ['to check (scan)', 'to check (scan)'], calc: ['calculated', 'calculated'] };
  const body = mode => ({ source, mode, rows, import_id: importId || undefined, edited_from: editedFrom || undefined });
  return (
    <section style={card} aria-labelledby="ln-ed-h">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <h3 id="ln-ed-h" style={h3}>{title}</h3>
        <Btn kind="ghost" small onClick={onCancel}>← Back</Btn>
      </div>
      {intro && <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 12, lineHeight: 1.55 }}>{intro}</div>}
      {extraTop}
      {source === 'manual' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 10, marginBottom: 12 }}>
          <Fld id="ln-gen-n" label="Instalments" style={{ width: 110 }}><input id="ln-gen-n" className="ln-input" inputMode="numeric" value={gen.n} onChange={e => /^\d{0,3}$/.test(e.target.value) && setGen(g => ({ ...g, n: e.target.value }))} /></Fld>
          <Fld id="ln-gen-first" label="First EMI Date" style={{ width: 170 }}><DateBox id="ln-gen-first" value={gen.first} onChange={v => setGen(g => ({ ...g, first: v }))} label="First EMI Date" /></Fld>
          <Fld id="ln-gen-freq" label="Frequency" style={{ width: 150 }}><select id="ln-gen-freq" className="ln-input" value={gen.freq} onChange={e => setGen(g => ({ ...g, freq: e.target.value }))}>{Object.keys(MONTHS_PER).map(x => <option key={x}>{x}</option>)}</select></Fld>
          <Btn kind="soft" onClick={() => (rows.some(r => r.slice(2).some(Boolean)) ? setReplace(true) : create())}>Create rows</Btn>
          {termRows && <Btn kind="soft" onClick={() => (rows.some(r => r.slice(2).some(Boolean)) ? setReplace('terms') : createFromTerms())} title={`${s.terms.interest_text} interest · ${s.terms.principal_text} principal`}>Create rows from the repayment terms ({termRows.length})</Btn>}
          <span style={{ fontSize: 11.5, color: C.faint, flex: '1 1 240px' }}>Serial numbers and dates are filled from the tenure and the first EMI date{termRows ? ' — or from the loan\'s repayment terms, with ₹0 principal on interest-only dates and ₹0 interest on principal-only dates' : ''}; every cell stays editable. Or paste the lender's rows straight into the grid.</span>
        </div>
      )}
      {counts && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
          {Object.entries(counts).filter(([, n]) => n).map(([k, n]) => (
            <span key={k} style={{ fontSize: 11.5, fontWeight: 700, borderRadius: 999, padding: '2px 9px', background: ['missing', 'unreadable', 'duplicates', 'order', 'mismatch'].includes(k) ? '#FEF3F2' : k === 'calc' ? '#EFF8FF' : '#FFFAEB', color: ['missing', 'unreadable', 'duplicates', 'order', 'mismatch'].includes(k) ? C.red : k === 'calc' ? C.blue : C.amber }}>{n} {label[k][n === 1 ? 0 : 1]}</span>
          ))}
          {Object.values(counts).every(n => !n) && <span style={{ fontSize: 12, color: C.green, fontWeight: 650 }}>✓ Every row checks out</span>}
          {checking && <span style={{ fontSize: 11.5, color: C.faint }}>Checking…</span>}
          {(ck.issues || []).map((x, i) => <span key={i} style={{ fontSize: 11.5, color: x.level === 'error' ? C.red : C.amber }}>⚠ {x.text}</span>)}
        </div>
      )}
      <ScheduleGrid rows={rows} onChange={setRows} checked={ck && ck.rows} readOnly={!s.can_edit} />
      {ck && ck.reconciliation && ck.reconciliation.length > 0 && <Reconciliation lines={ck.reconciliation} totals={ck.totals} />}
      {s.can_edit && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' }}>
          <Btn kind="primary" disabled={!rows.length || saver.busy || checking || (ck && !ck.can_save)} onClick={() => saver.save(body('final'))}>{source === 'import' ? 'Confirm and Save' : s.active ? 'Save as new version' : 'Save'}</Btn>
          <Btn kind="soft" disabled={!rows.length || saver.busy} onClick={() => saver.send(body('draft'))}>Save as Draft</Btn>
          <Btn kind="ghost" onClick={() => check(rows)}>Validate</Btn>
          {ck && !ck.can_save && <span style={{ fontSize: 12, color: C.red }}>Fix the values marked ✕ before saving (a draft can be saved any time).</span>}
        </div>
      )}
      {replace && <Confirm title="Replace the rows?" yes="Replace" onNo={() => setReplace(false)} onYes={create}>The grid already has figures. Creating rows from the {replace === 'terms' ? 'repayment terms' : 'tenure'} replaces them (Undo brings them back).</Confirm>}
      {saver.view}
    </section>
  );
}

/** Loan Master vs the schedule: only what is available and comparable */
const ST = { matched: ['Matched', C.green, '#ECFDF3'], rounding: ['Rounding Difference', '#175CD3', '#EFF8FF'], mismatch: ['Mismatch', C.red, '#FEF3F2'], missing: ['Missing Data', '#475467', '#F2F4F7'], verify: ['Requires Verification', C.amber, '#FFFAEB'] };
export function Reconciliation({ lines, totals }) {
  const show = (x, v) => (v === null || v === undefined ? '—' : x.kind === 'money' ? R2(v) : x.kind === 'date' ? dmy(v) : String(v));
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 750, color: '#1B2452', marginBottom: 8 }}>Reconciliation with the Loan Master</div>
      {totals && (
        <div style={{ ...kpiGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))' }}>
          <Kpi label="Total Principal" value={R2(totals.principal)} /><Kpi label="Total Interest" value={R2(totals.interest)} /><Kpi label="Total Repayment" value={R2(totals.emi)} />
          <Kpi label="Instalments" value={totals.instalments} /><Kpi label="First EMI" value={totals.first_date ? dmy(totals.first_date) : '—'} /><Kpi label="Last EMI" value={totals.last_date ? dmy(totals.last_date) : '—'} />
          <Kpi label="Final Closing" value={totals.closing === null ? '—' : R2(totals.closing)} tone={totals.closing ? C.red : undefined} />
        </div>
      )}
      <div className="c2-scroll" style={{ overflowX: 'auto', border: `1px solid ${C.border}`, borderRadius: 11 }}>
        <table className="ln-table">
          <thead><tr><th>Particular</th><th className="num">Loan Master</th><th className="num">Schedule</th><th className="num">Difference</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            {lines.map(x => (
              <tr key={x.key}>
                <td>{x.label}</td><td className="num">{show(x, x.master)}</td><td className="num">{show(x, x.imported)}</td>
                <td className="num">{x.diff === null || x.diff === undefined ? '—' : x.kind === 'money' ? R2(x.diff) : x.diff}</td>
                <td><span style={{ fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 9px', color: ST[x.status][1], background: ST[x.status][2], whiteSpace: 'nowrap' }}>{ST[x.status][0]}</span></td>
                <td style={{ fontSize: 11.5, color: C.muted }}>{x.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

