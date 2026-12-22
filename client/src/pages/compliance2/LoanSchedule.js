import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errMsg } from './api';
import { C, Btn, Modal, Empty, Note } from './ui';
import { Fld, Money, DateBox, Confirm, dmy, isIso, dtmText } from './loanUi';
import { R2, SourceChip, Kpi, kpiGrid, ScheduleKpis, ScheduleTable, useScheduleFilter, exportExcel, exportPdf } from './loanSched';
import { useSaver, ScheduleEditor, rowsToText } from './ScheduleEditor';
import LoanImport from './LoanImport';

// Loans → a loan → Repayment Schedule (21 Dec 2026). No schedule yet: two cards — Auto Prepare Repayment Schedule, or Enter Data
// Manually (import the lender's Excel / Word / PDF, or type / paste). A saved schedule: its cards, filters, table and the management
// actions (Regenerate, Edit, Import Revised, Revise Interest Rate, Previous Versions, Excel, PDF). Every save after the first one asks
// for the reason and keeps the earlier version. Server: server/compliance2/loanDetails.js, lib/loanSchedule.js.

const card = { background: '#fff', border: `1px solid ${C.border}`, borderRadius: 14, padding: 18, marginBottom: 14 };
const h3 = { margin: 0, fontSize: 15, color: '#1B2452' };
const rateText = v => (v === null || v === undefined || v === '' ? '—' : `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 })}%`);

const ICONS = {
  calc: 'M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 7h8M8 11h2M12 11h2M16 11h0M8 15h2M12 15h2M8 18h2M12 18h2M16 15v3',
  pen: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
  grid: 'M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16',
};
const Svg = ({ name, size = 26 }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>;

/** A big selectable card (the two ways to prepare a schedule) */
function ChoiceCard({ icon, title, text, onClick, disabled, note }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="ln-choice"
      style={{ textAlign: 'left', border: `1.5px solid ${disabled ? C.border : '#D9D3FA'}`, borderRadius: 16, padding: '22px 22px 20px', background: disabled ? '#FAFAFC' : 'linear-gradient(160deg, #FFFFFF 0%, #F7F5FF 100%)', cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: 10, minHeight: 170, opacity: disabled ? 0.7 : 1 }}>
      <span style={{ width: 50, height: 50, borderRadius: 14, background: disabled ? '#F2F4F7' : '#EEEBFC', color: disabled ? C.faint : '#5543B2', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Svg name={icon} /></span>
      <span style={{ fontSize: 16, fontWeight: 750, color: '#1B2452' }}>{title}</span>
      <span style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.55 }}>{text}</span>
      {note && <span style={{ fontSize: 11.5, color: '#B54708' }}>{note}</span>}
    </button>
  );
}
const choiceGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 };
const ChoiceStyle = () => <style>{'.c2 .ln-choice:not(:disabled):hover { border-color: #6656D6 !important; box-shadow: 0 10px 24px rgba(102,86,214,0.14); transform: translateY(-1px); } .c2 .ln-choice { transition: box-shadow .15s, transform .15s, border-color .15s; } .c2 .ln-choice:focus-visible { outline: 3px solid #CFC8F7; outline-offset: 2px; }'}</style>;

// ── Auto Prepare Repayment Schedule ──────────────────────────────────────────
const termsMeta = s => (s.terms && s.terms.same ? [['Interest Repayment', s.terms.interest_text || '—'], ['Principal Repayment', s.terms.principal_text || '—']] : []);
const amountsOf = v => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map(x => String(x).trim());

/** Different principal and interest dates: the principal plan and the interest basis (the dates come from the loan's terms) */
function SplitSettings({ s, f, set, errs, sel }) {
  const pDates = (s.term_dates || []).filter(x => x.principal).map(x => x.date);
  const amounts = amountsOf(f.principal_amounts);
  const setAmt = (i, v) => { const a = pDates.map((_, k) => amounts[k] || ''); a[i] = v; set('principal_amounts')(a); };
  const disb = s.loan.disbursed === null ? null : s.loan.disbursed;
  const fillEqual = () => { if (!disb || !pDates.length) return; const paise = Math.round(disb * 100), n = pDates.length, each = Math.round(paise / n); set('principal_amounts')(pDates.map((_, k) => String((k < n - 1 ? each : paise - each * (n - 1)) / 100))); };
  const total = amounts.reduce((a, x) => a + (Number(x) > 0 ? Math.round(Number(x) * 100) : 0), 0) / 100;
  return (
    <>
      <Note tone="info" style={{ marginBottom: 12 }}>Principal and interest fall due on different dates ({s.terms.interest_text} interest · {s.terms.principal_text} principal). The due dates come from the loan's Repayment Terms &amp; Frequency (Edit Loan); each interest date carries the interest since the previous one, worked on the balance outstanding — split where principal is repaid inside the period. The standard EMI formula is not used.</Note>
      <div className="ln-grid">
        <Fld id="ln-au-disb" label="Disbursement Date" required error={errs.disbursement_date} hint="Interest runs from here"><DateBox id="ln-au-disb" value={f.disbursement_date} onChange={set('disbursement_date')} invalid={!!errs.disbursement_date} label="Disbursement Date" /></Fld>
        {sel('principal_method', 'Principal Instalments', Object.entries(s.constants.split_methods || {}), `${pDates.length} principal date(s)`)}
        {sel('interest_basis', 'Interest Calculation Basis', s.constants.bases.map(b => [b, b === 'Monthly' ? 'Monthly (rate ÷ 12, split by days)' : 'Actual days']))}
        {f.interest_basis !== 'Monthly' && sel('day_count', 'Day Count Convention', s.constants.day_counts)}
        {sel('rounding', 'Rounding', s.constants.roundings.map(r => [r, r === 'Exact' ? 'Exact (paise)' : 'Nearest rupee']))}
      </div>
      {f.principal_method === 'amounts' && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <span className="ln-label">Principal amount for each principal date (as per the lender)</span>
            <button type="button" className="ln-link" style={{ fontSize: 12 }} onClick={fillEqual}>Fill equal amounts</button>
            <span style={{ fontSize: 12, color: disb !== null && Math.abs(total - disb) > 0.004 ? C.red : C.muted }}>Total {R2(Math.round(total * 100))}{disb !== null ? ` of ${R2(Math.round(disb * 100))} disbursed` : ''}</span>
          </div>
          {errs.principal_amounts && <div className="ln-err" role="alert">{errs.principal_amounts}</div>}
          <div className="c2-scroll" style={{ maxHeight: 260, overflowY: 'auto', border: `1px solid ${C.border}`, borderRadius: 10 }}>
            <table className="ln-table"><thead><tr><th>#</th><th>Principal date</th><th className="num">Principal amount (₹)</th></tr></thead>
              <tbody>{pDates.map((d, i) => <tr key={d}><td>{i + 1}</td><td>{dmy(d)}</td><td style={{ width: 220 }}><Money id={`ln-au-pa-${i}`} value={amounts[i] || ''} onChange={v => setAmt(i, v)} label={`Principal on ${dmy(d)}`} /></td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

function AutoForm({ loanId, s, initial, toast, onSaved, onCancel, onEditRows }) {
  const split = s.structure === 'split';
  const [f, setF] = useState(() => ({ ...s.defaults, ...(initial && (!split || initial.structure === 'split') ? initial : {}) }));
  const [errs, setErrs] = useState({});
  const [pv, setPv] = useState(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const saver = useSaver(loanId, s, toast, onSaved);
  const k = s.constants;
  const set = key => v => { setF(x => ({ ...x, [key]: v && v.target ? v.target.value : v })); setErrs(e => ({ ...e, [key]: '' })); if (pv) setStale(true); };
  const calc = async () => {
    setBusy(true);
    try { const r = await api.loanScheduleCalc(loanId, f); setPv(r); setStale(false); setErrs({}); }
    catch (e) { const d = e?.response?.data || {}; setErrs(d.errors || {}); toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };
  const L = s.loan;
  const meta = [['Loan ID', L.loan_no], ...termsMeta(s), ['Source', 'Auto Generated (not saved)'], ['Rate', rateText(pv ? pv.rate : L.rate)], ['Prepared', new Date().toLocaleString('en-IN')]];
  const sel = (key, label, options, hint) => (
    <Fld id={`ln-au-${key}`} label={label} error={errs[key]} hint={hint}>
      <select id={`ln-au-${key}`} className="ln-input" value={f[key]} onChange={set(key)} aria-invalid={errs[key] ? 'true' : undefined}>
        {options.map(o => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
      </select>
    </Fld>
  );
  return (
    <>
      <section style={card} aria-labelledby="ln-au-h">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <h3 id="ln-au-h" style={h3}>Auto Prepare Repayment Schedule</h3>
          <Btn kind="ghost" small onClick={onCancel}>← Back</Btn>
        </div>
        <div style={{ background: '#F8F9FD', border: `1px solid ${C.border}`, borderRadius: 11, padding: 12, marginBottom: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#7C87A0', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>From the Loan Master (not asked again)</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px 14px', fontSize: 12.5 }}>
            {[['Loan ID', L.loan_no], ['Sanction Amount', R2(L.sanction === null ? null : L.sanction * 100)], ['Disbursed Amount', R2(L.disbursed === null ? null : L.disbursed * 100)], ['Rate of Interest', `${rateText(L.rate)} p.a.`],
              ['Type of Rate', L.rate_type || '—'], ['Interest Method', L.method === 'Fixed' ? 'Flat (on the original principal)' : L.method === 'Reducing' ? 'Reducing balance' : '—'], ['Tenure', L.tenure_months ? `${L.tenure_months} months` : '—'],
              ['Start Date', dmy(L.start_date)], ['End Date', dmy(L.end_date)], ...(s.terms && s.terms.same ? termsMeta(s) : [['Monthly Instalment Date', L.instalment_day === 'last' ? 'Last day' : L.instalment_day ? `${L.instalment_day}` : '—']])].map(([a, b]) => (
              <div key={a}><div style={{ fontSize: 10.5, color: C.faint }}>{a}</div><div style={{ fontWeight: 650, color: C.text }}>{b}</div></div>
            ))}
          </div>
          {L.rate_now && L.rate_now.revised && <div style={{ fontSize: 11.5, color: '#B54708', marginTop: 8 }}>The rate was revised to {rateText(L.rate_now.rate)} from {dmy(L.rate_now.from)}. A regenerated schedule uses the Loan Master rate; use Revise Interest Rate afterwards.</div>}
        </div>
        {split ? <SplitSettings s={s} f={f} set={set} errs={errs} sel={sel} /> : (
        <div className="ln-grid">
          <Fld id="ln-au-disb" label="Disbursement Date" required error={errs.disbursement_date} hint="Actual disbursement (broken-period interest from here)"><DateBox id="ln-au-disb" value={f.disbursement_date} onChange={set('disbursement_date')} invalid={!!errs.disbursement_date} label="Disbursement Date" /></Fld>
          <Fld id="ln-au-first" label="First EMI Date" required error={errs.first_emi_date}><DateBox id="ln-au-first" value={f.first_emi_date} onChange={set('first_emi_date')} invalid={!!errs.first_emi_date} label="First EMI Date" /></Fld>
          {sel('frequency', 'Repayment Frequency', k.frequencies)}
          {sel('repayment_type', 'Repayment Type', k.types)}
          <Fld id="ln-au-n" label="Number of Instalments" required error={errs.instalments} hint={f.repayment_type === 'Bullet Repayment' ? 'One repayment' : 'From the tenure; change if the lender differs'}>
            <input id="ln-au-n" className="ln-input" inputMode="numeric" value={f.repayment_type === 'Bullet Repayment' ? '1' : f.instalments} disabled={f.repayment_type === 'Bullet Repayment'} onChange={e => /^\d{0,3}$/.test(e.target.value) && set('instalments')(e.target.value)} aria-invalid={errs.instalments ? 'true' : undefined} />
          </Fld>
          <Fld id="ln-au-emimode" label="Monthly EMI" error={errs.emi_amount} hint={f.emi_mode === 'manual' ? "The EMI in the lender's schedule" : 'Calculated'}>
            <div style={{ display: 'flex', gap: 6 }}>
              <select id="ln-au-emimode" className="ln-input" style={{ width: 120, flex: 'none' }} value={f.emi_mode} onChange={set('emi_mode')} disabled={f.repayment_type !== 'Equal EMI'}><option value="auto">Auto</option><option value="manual">Enter</option></select>
              {f.emi_mode === 'manual' && <Money id="ln-au-emi" value={f.emi_amount} onChange={set('emi_amount')} invalid={!!errs.emi_amount} label="EMI amount" />}
            </div>
          </Fld>
          <Fld id="ln-au-mor" label="Moratorium (months)" error={errs.moratorium_months}>
            <input id="ln-au-mor" className="ln-input" inputMode="numeric" value={f.moratorium_months} onChange={e => /^\d{0,3}$/.test(e.target.value) && set('moratorium_months')(e.target.value)} aria-invalid={errs.moratorium_months ? 'true' : undefined} />
          </Fld>
          {Number(f.moratorium_months) > 0 && sel('moratorium_treatment', 'During the moratorium', Object.entries(k.moratorium))}
          {sel('interest_basis', 'Interest Calculation Basis', k.bases.map(b => [b, b === 'Monthly' ? 'Monthly (rate ÷ 12)' : 'Actual days']))}
          {f.interest_basis !== 'Monthly' && sel('day_count', 'Day Count Convention', k.day_counts)}
          {sel('broken_period', 'Broken-period interest', Object.entries(k.broken), 'Interest from disbursement to the first EMI cycle')}
          {sel('rounding', 'Rounding', k.roundings.map(r => [r, r === 'Exact' ? 'Exact (paise)' : 'Nearest rupee']))}
          {['Equal EMI', 'Equal Principal'].includes(f.repayment_type) && <Fld id="ln-au-bal" label="Balloon Payment (optional)" error={errs.balloon} hint="Paid with the last instalment"><Money id="ln-au-bal" value={f.balloon} onChange={set('balloon')} invalid={!!errs.balloon} label="Balloon payment" /></Fld>}
        </div>
        )}
        {errs.loan && <Note tone="error" style={{ marginTop: 12 }}>{errs.loan}</Note>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          <Btn kind="primary" onClick={calc} disabled={busy}>{busy ? 'Calculating…' : pv ? 'Recalculate' : 'Generate Repayment Schedule'}</Btn>
          <Btn kind="ghost" onClick={() => { setF({ ...s.defaults }); setPv(null); setErrs({}); setStale(false); }}>Reset</Btn>
        </div>
      </section>
      {pv && (
        <section style={card} aria-labelledby="ln-pv-h">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <h3 id="ln-pv-h" style={h3}>Preview — {pv.rows.length} rows · EMI {pv.emi === null ? 'varies' : R2(pv.emi)} · {rateText(pv.rate)} p.a.</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn kind="ghost" small onClick={() => exportExcel({ title: `Repayment Schedule ${L.loan_no} (preview)`, meta, rows: pv.rows, file: `${L.loan_no} schedule preview` })}>Export to Excel</Btn>
              <Btn kind="ghost" small onClick={() => exportPdf({ title: `Repayment Schedule ${L.loan_no} (preview)`, meta, rows: pv.rows, file: `${L.loan_no} schedule preview` })}>Download PDF</Btn>
            </div>
          </div>
          {stale && <Note tone="warn">The settings were changed after this preview — click Recalculate before saving.</Note>}
          <ScheduleKpis rows={pv.rows} today={s.today} />
          {[...(pv.adjustments || []).map(a => ({ level: 'info', message: a.text })), ...(pv.warnings || [])].map((w, i) => (
            <div key={i} style={{ fontSize: 12.5, padding: '7px 10px', borderRadius: 8, marginBottom: 6, background: w.level === 'error' ? '#FEF3F2' : w.level === 'warn' ? '#FFFAEB' : '#F5F8FF', color: w.level === 'error' ? C.red : w.level === 'warn' ? C.amber : '#1D3A8A' }}>{w.level === 'error' ? '✕' : w.level === 'warn' ? '⚠' : 'ℹ'} {w.message}</div>
          ))}
          <ScheduleTable rows={pv.rows} today={s.today} showSource />
          {s.can_edit && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
              <Btn kind="primary" disabled={stale || saver.busy} onClick={() => saver.save({ source: 'auto', settings: f })}>{s.active ? 'Save as new version' : 'Save'}</Btn>
              <Btn kind="soft" disabled={saver.busy} onClick={() => saver.send({ source: 'auto', mode: 'draft', settings: f })}>Save as Draft</Btn>
              <Btn kind="ghost" onClick={() => onEditRows(pv.rows)}>Edit Schedule</Btn>
              <span style={{ fontSize: 11.5, color: C.faint, alignSelf: 'center' }}>The server calculates again when saving. Editing figures makes it a manually entered schedule.</span>
            </div>
          )}
        </section>
      )}
      {saver.view}
    </>
  );
}

// ── Versions and the rate revision ───────────────────────────────────────────
function VersionsModal({ loanId, s, onClose, loanNo }) {
  const [open, setOpen] = useState(null);
  const [err, setErr] = useState('');
  const view = async v => { setErr(''); try { const r = await api.loanScheduleVersion(loanId, v); setOpen(r.version); } catch (e) { setErr(errMsg(e)); } };
  return (
    <Modal title={`Repayment schedule versions · ${loanNo}`} onClose={onClose} width={open ? 1000 : 900}>
      {err && <div className="ln-err" role="alert">{err}</div>}
      {!open && (
        <div className="c2-scroll" style={{ overflowX: 'auto' }}>
          <table className="ln-table">
            <thead><tr><th>Version</th><th>Source</th><th>Status</th><th>Saved</th><th>Reason</th><th className="num">Instalments</th><th className="num">Total Repayment</th><th /></tr></thead>
            <tbody>
              {s.versions.map(v => (
                <tr key={v.v}>
                  <td style={{ fontWeight: 700 }}>V{v.v}</td><td><SourceChip label={v.source_label} extra={v.revision ? 'rate revised' : ''} /></td>
                  <td>{v.status === 'active' ? <span style={{ color: C.green, fontWeight: 700 }}>Active</span> : <span style={{ color: C.muted }}>Superseded{v.superseded_at ? ` · ${dtmText(v.superseded_at)}` : ''}</span>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{dtmText(v.at)}<div style={{ fontSize: 11, color: C.faint }}>{v.by}</div></td>
                  <td style={{ maxWidth: 260 }}>{v.reason || '—'}{v.confirm && <div style={{ fontSize: 11, color: C.amber }}>Differences confirmed by {v.confirm.by}</div>}{v.import && <div style={{ fontSize: 11, color: C.faint }}>File: {v.import.original_name}{v.import.edited ? ` · ${v.import.edited} figure(s) edited` : ''}</div>}</td>
                  <td className="num">{v.rows_count}</td><td className="num">{R2(v.totals.emi)}</td>
                  <td><button type="button" className="ln-link" onClick={() => view(v.v)}>View</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <Btn kind="ghost" small onClick={() => setOpen(null)}>← All versions</Btn>
            <b>Version {open.v}</b><SourceChip label={open.source_label} /><span style={{ fontSize: 12, color: C.muted }}>{dtmText(open.at)} · {open.by}{open.reason ? ` · ${open.reason}` : ''}</span>
            <span style={{ flex: 1 }} />
            <Btn kind="ghost" small onClick={() => exportExcel({ title: `Repayment Schedule ${loanNo} — Version ${open.v}`, meta: [['Source', open.source_label], ['Saved', `${dtmText(open.at)} by ${open.by}`], ['Status', open.status]], rows: open.rows, file: `${loanNo} schedule V${open.v}` })}>Export to Excel</Btn>
            <Btn kind="ghost" small onClick={() => exportPdf({ title: `Repayment Schedule ${loanNo} — Version ${open.v}`, meta: [['Source', open.source_label], ['Saved', `${dtmText(open.at)} by ${open.by}`], ['Status', open.status]], rows: open.rows, file: `${loanNo} schedule V${open.v}` })}>Download PDF</Btn>
          </div>
          <ScheduleTable rows={open.rows} showSource maxHeight={460} />
        </>
      )}
    </Modal>
  );
}

function RateModal({ loanId, s, toast, onClose, onSaved }) {
  const [f, setF] = useState({ rate: '', effective_date: '', mode: 'keep_tenure', reason: '' });
  const [pv, setPv] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fixedOk, setFixedOk] = useState(s.loan.rate_type === 'Floating');
  const split = s.structure === 'split' || !!(s.active && s.active.settings_form && s.active.settings_form.structure === 'split');
  const [askFixed, setAskFixed] = useState(false);
  const run = async preview => {
    setBusy(true); setErr('');
    try {
      const r = await api.loanReviseRate(loanId, { ...f, preview, rev: s.rev, confirm_fixed: fixedOk });
      if (preview) setPv(r); else { toast.ok(r.message); onSaved(); }
    } catch (e) {
      if (e?.response?.status === 409 && (e.response.data.warnings || []).some(w => w.code === 'fixed_rate')) setAskFixed(true);
      else setErr(errMsg(e));
    } finally { setBusy(false); }
  };
  return (
    <Modal title="Revise Interest Rate" onClose={onClose} width={pv ? 980 : 560}>
      <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 12, lineHeight: 1.55 }}>Instalments due on or before the effective date stay exactly as they are. The rest are recalculated at the new rate and marked <b>projected</b>; the instalment whose period holds the date pays the old rate up to it. Current rate: <b>{rateText(s.loan.rate_now ? s.loan.rate_now.rate : s.loan.rate)}</b>.</div>
      <div className="ln-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        <Fld id="ln-rr-rate" label="Revised Rate of Interest (% p.a.)" required><input id="ln-rr-rate" className="ln-input" inputMode="decimal" value={f.rate} onChange={e => { setF(x => ({ ...x, rate: e.target.value })); setPv(null); }} /></Fld>
        <Fld id="ln-rr-date" label="Effective Date" required><DateBox id="ln-rr-date" value={f.effective_date} onChange={v => { setF(x => ({ ...x, effective_date: v })); setPv(null); }} label="Effective Date" /></Fld>
      </div>
      {split ? <div style={{ fontSize: 12.5, color: C.muted, marginTop: 12 }}>Principal and interest fall due on different dates: the principal instalments stay as they are; the interest after the effective date is recalculated at the revised rate.</div> : (
      <fieldset style={{ border: 'none', padding: 0, margin: '12px 0 0' }}>
        <legend className="ln-label">Recalculate by</legend>
        {[['keep_tenure', 'Keeping the tenure — revise the EMI'], ['keep_emi', 'Keeping the EMI — revise the tenure (Equal EMI only)']].map(([v, l]) => (
          <label key={v} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 6, cursor: 'pointer' }}><input type="radio" name="ln-rr-mode" checked={f.mode === v} onChange={() => { setF(x => ({ ...x, mode: v })); setPv(null); }} /> {l}</label>
        ))}
      </fieldset>
      )}
      {err && <div className="ln-err" role="alert" style={{ marginTop: 8 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><Btn kind="soft" disabled={busy || !f.rate || !isIso(f.effective_date)} onClick={() => run(true)}>{busy && !pv ? 'Calculating…' : 'Preview'}</Btn></div>
      {pv && (
        <div style={{ marginTop: 14 }}>
          <div style={kpiGrid}>
            <Kpi label="Rate" value={`${rateText(pv.revision.old_rate)} → ${rateText(pv.revision.rate)}`} sub={`from ${dmy(pv.revision.effective_date)}`} />
            <Kpi label="Instalments kept" value={pv.revision.kept} /><Kpi label="Recalculated" value={pv.revision.changed} sub="marked projected" />
            <Kpi label="New EMI" value={pv.revision.emi === null ? 'varies' : R2(pv.revision.emi)} /><Kpi label="Total Repayment" value={R2(pv.totals.emi)} sub={`was ${R2(pv.base_totals.emi)}`} />
          </div>
          {[...(pv.adjustments || []).map(a => ({ message: a.text })), ...(pv.warnings || [])].map((w, i) => <div key={i} style={{ fontSize: 12, color: '#1D3A8A', marginBottom: 4 }}>ℹ {w.message}</div>)}
          <ScheduleTable rows={pv.rows} showSource maxHeight={320} />
          {s.can_edit && (
            <>
              <Fld id="ln-rr-reason" label="Reason" hint="Kept with the new version and the rate revision record" style={{ marginTop: 12 }}>
                <textarea id="ln-rr-reason" className="ln-input" style={{ height: 60, padding: 10, resize: 'vertical' }} maxLength={500} value={f.reason} onChange={e => setF(x => ({ ...x, reason: e.target.value }))} placeholder={`Rate revised to ${f.rate}% w.e.f. ${dmy(f.effective_date)}`} />
              </Fld>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
                <Btn kind="primary" disabled={busy} onClick={() => run(false)}>{busy ? 'Saving…' : 'Save revised schedule'}</Btn>
              </div>
            </>
          )}
        </div>
      )}
      {askFixed && <Confirm title="This loan has a Fixed rate" yes="Revise anyway" onNo={() => setAskFixed(false)} onYes={() => { setFixedOk(true); setAskFixed(false); setTimeout(() => document.getElementById('ln-rr-rate')?.focus(), 0); }}>The Loan Master records the Type of Rate as Fixed. Revise the interest rate anyway (for example, a reset agreed with the lender)? Then click Preview again.</Confirm>}
    </Modal>
  );
}

// ── The tab ──────────────────────────────────────────────────────────────────
export default function LoanSchedule({ loanId, loanNo, company, lender, toast, onDirty, onChanged, openImportDoc, clearImportDoc }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState({ kind: 'home' });          // home | choose | auto | manual | import
  const [modal, setModal] = useState('');
  const [setAside, setSetAside] = useState(false);
  const load = useCallback(() => api.loanSchedule(loanId).then(r => { setS(r); setErr(''); return r; }).catch(e => setErr(errMsg(e))), [loanId]);
  useEffect(() => { load(); }, [load]);
  // "Import into Repayment Schedule" from the Documents tab
  useEffect(() => { if (openImportDoc && s) { setMode({ kind: 'import', fromDoc: openImportDoc }); clearImportDoc && clearImportDoc(); } }, [openImportDoc, s, clearImportDoc]);
  const saved = () => { setMode({ kind: 'home' }); load(); onChanged && onChanged(); window.scrollTo?.(0, 0); };
  const back = () => { onDirty && onDirty(false); setMode({ kind: 'home' }); };
  const act = s && s.active;
  const flt = useScheduleFilter(act ? act.rows : [], s ? s.today : '');
  const meta = useMemo(() => (act ? [['Company', company || ''], ['Lender', lender || ''], ['Loan ID', loanNo], ...(s ? termsMeta(s) : []), ['Source', `${act.source_label}${act.revision ? ' (rate revised)' : ''}`], ['Version', `V${act.v} — saved ${dtmText(act.at)} by ${act.by}`], ['Generated', new Date().toLocaleString('en-IN')]] : []), [act, company, lender, loanNo, s]);
  if (err) return <Note tone="error">{err} <button type="button" className="ln-link" onClick={load}>Try again</button></Note>;
  if (!s) return <Empty>Loading the repayment schedule…</Empty>;
  const draftBanner = s.draft && mode.kind === 'home' && (
    <Note tone="warn" style={{ marginBottom: 12 }}>
      A draft ({{ auto: 'Auto Generated', manual: 'Manually Entered', import: 'Imported' }[s.draft.source]}, {s.draft.rows.length} row{s.draft.rows.length === 1 ? '' : 's'}) was saved by {s.draft.saved_by} on {dtmText(s.draft.saved_at)} — it is not the active schedule.
      {s.can_edit && <> <button type="button" className="ln-link" onClick={() => setMode(s.draft.source === 'auto' ? { kind: 'auto', initial: s.draft.settings_form } : { kind: 'manual', rows: s.draft.rows, source: s.draft.source === 'import' && s.draft.import_id ? 'import' : 'manual', importId: s.draft.import_id })}>Continue the draft</button> · <button type="button" className="ln-link" onClick={() => setSetAside(true)}>Set it aside</button></>}
    </Note>
  );
  let body;
  if (mode.kind === 'auto') body = <AutoForm loanId={loanId} s={s} initial={mode.initial} toast={toast} onSaved={saved} onCancel={back} onEditRows={rows => setMode({ kind: 'manual', rows: rowsToText(rows), source: 'manual', note: 'Edited from the auto-prepared figures — saved as Manually Entered' })} />;
  else if (mode.kind === 'manual') {
    body = <ScheduleEditor loanId={loanId} s={s} initialRows={mode.rows || []} source={mode.source || 'manual'} importId={mode.importId} editedFrom={mode.editedFrom} toast={toast} onDirty={onDirty} onSaved={saved} onCancel={back}
      title={mode.source === 'import' ? 'Imported schedule — check and confirm' : mode.editedFrom ? `Edit Schedule (from Version ${mode.editedFrom})` : 'Enter the Repayment Schedule'}
      intro={mode.note || (mode.editedFrom ? 'Change the figures that differ; the active version stays in the history. Saved as Manually Entered.' : 'Type or paste the six columns. EMI = Principal + Interest and Closing = previous Closing − Principal (row 1: the Disbursed Amount) are worked out for empty cells and checked where every figure is entered — differences are shown, never changed.')} />;
  } else if (mode.kind === 'import') body = <LoanImport loanId={loanId} s={s} toast={toast} onDirty={onDirty} onSaved={saved} onCancel={back} fromDoc={mode.fromDoc} />;
  else if (mode.kind === 'choose') {
    body = (
      <section style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}><h3 style={h3}>Enter Data Manually</h3><Btn kind="ghost" small onClick={back}>← Back</Btn></div>
        <div style={choiceGrid}>
          <ChoiceCard icon="upload" title="Import the lender's schedule" text="Upload the Excel (.xlsx, .xls), CSV, Word (.docx, .doc) or PDF the lender sent — scanned PDFs are read by OCR. The columns are found from their headings; you check, correct and confirm." onClick={() => setMode({ kind: 'import' })} />
          <ChoiceCard icon="grid" title="Type or paste the instalments" text="An Excel-like grid: Sr. No., Date of EMI, Principal, Interest, EMI and Closing Balance. Rows can be created from the tenure, pasted from Excel and saved as a draft." onClick={() => setMode({ kind: 'manual', rows: [], source: 'manual' })} />
        </div>
      </section>
    );
  } else if (!act) {
    body = (
      <section style={card} aria-labelledby="ln-ch-h">
        <h3 id="ln-ch-h" style={{ ...h3, marginBottom: 4 }}>No repayment schedule yet</h3>
        <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 16 }}>Choose how to prepare it. Either way you see a preview first; nothing is saved until you confirm.</div>
        {!s.can_edit && <Note tone="warn">You can view repayment schedules but not prepare them (needs the Initiator or Master data right).</Note>}
        <div style={choiceGrid}>
          <ChoiceCard icon="calc" title="Auto Prepare Repayment Schedule" disabled={!s.can_edit || s.gaps.length > 0} note={s.gaps.length ? `Complete ${s.gaps.join(', ')} in the Loan Master first (Edit Loan)` : ''}
            text="Calculated from the Loan Master — disbursed amount, rate, method, tenure and repayment terms (interest and principal dates) — with your choices for first EMI date, frequency, repayment type, moratorium, interest basis and rounding." onClick={() => setMode({ kind: 'auto' })} />
          <ChoiceCard icon="pen" title="Enter Data Manually" disabled={!s.can_edit} text="Import the schedule the lender sent (Excel, Word, PDF — scanned too), or type and paste the instalments yourself. The lender's figures are kept as they are." onClick={() => setMode({ kind: 'choose' })} />
        </div>
      </section>
    );
  } else {
    body = (
      <>
        <section style={card} aria-labelledby="ln-act-h">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <h3 id="ln-act-h" style={h3}>Repayment Schedule</h3>
            <SourceChip label={act.source_label} extra={act.revision ? `rate revised ${rateText(act.revision.old_rate)} → ${rateText(act.revision.rate)}` : ''} />
            <span style={{ fontSize: 12, color: C.muted }}>Version {act.v} · saved {dtmText(act.at)} by {act.by}{s.versions.length > 1 ? ` · ${s.versions.length} versions` : ''}</span>
          </div>
          {act.reason && <div style={{ fontSize: 12, color: C.muted, marginBottom: 6 }}>Reason: {act.reason}</div>}
          {act.import && <div style={{ fontSize: 12, color: C.muted, marginBottom: 6 }}>From the lender's file "{act.import.original_name}" (kept under Documents → Repayment Schedule){act.import.edited ? ` · ${act.import.edited} figure(s) corrected by the user` : ''}{act.import.calc ? ` · ${act.import.calc} calculated` : ''}</div>}
          {act.confirm && <div style={{ fontSize: 12, color: C.amber, marginBottom: 6 }}>⚠ Saved with differences confirmed by {act.confirm.by}: {act.confirm.note}</div>}
          {(s.terms_changed || []).length > 0 && (
            <Note tone="warn" style={{ margin: '8px 0' }}>
              {s.terms_changed.join('. ')}. This version stays as it is{s.can_edit ? ' — ' : '.'}
              {s.can_edit && <button type="button" className="ln-link" disabled={s.gaps.length > 0} onClick={() => setMode({ kind: 'auto', initial: null })}>Regenerate on the current terms</button>}
              {s.can_edit && ' (a preview first; saved as a new version only when you confirm), or import the lender\'s revised schedule.'}
            </Note>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0 14px' }} className="c2-noprint">
            {s.can_edit && <Btn kind="soft" small disabled={s.gaps.length > 0} title={s.gaps.length ? `Complete ${s.gaps.join(', ')} in the Loan Master` : ''} onClick={() => setMode({ kind: 'auto', initial: act.settings_form || null })}>Regenerate</Btn>}
            {s.can_edit && <Btn kind="soft" small onClick={() => setMode({ kind: 'manual', rows: rowsToText(act.rows), source: 'manual', editedFrom: act.v })}>Edit Schedule</Btn>}
            {s.can_edit && <Btn kind="soft" small onClick={() => setMode({ kind: 'import' })}>Import Revised Schedule</Btn>}
            {s.loan.method === 'Reducing' && <Btn kind="soft" small onClick={() => setModal('rate')}>Revise Interest Rate</Btn>}
            <Btn kind="ghost" small onClick={() => setModal('versions')}>View Previous Versions ({s.versions.length})</Btn>
            <Btn kind="ghost" small onClick={() => exportExcel({ title: `Repayment Schedule ${loanNo}`, meta, rows: flt.shown, file: `${loanNo} repayment schedule` })}>Export to Excel</Btn>
            <Btn kind="ghost" small onClick={() => exportPdf({ title: `Repayment Schedule ${loanNo}`, meta, rows: flt.shown, file: `${loanNo} repayment schedule` })}>Download PDF</Btn>
          </div>
          <ScheduleKpis rows={act.rows} today={s.today} asOf={flt.f.asOf} opening={s.loan.disbursed === null ? null : Math.round(s.loan.disbursed * 100)} />
          {(act.adjustments || []).map((a, i) => <div key={i} style={{ fontSize: 12, color: '#1D3A8A', marginBottom: 4 }}>ℹ {a.text}</div>)}
          {flt.view}
          {flt.active && <div style={{ fontSize: 12, color: C.muted, marginBottom: 8 }}>{flt.shown.length} of {act.rows.length} rows · exports follow the filters</div>}
          <ScheduleTable rows={flt.shown} today={s.today} showSource />
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 8 }}>Scheduled figures from the repayment schedule — not payments. Actual repayments and the actual outstanding will come with EMI tracking (a later phase).</div>
        </section>
        {s.revisions.length > 0 && (
          <section style={card}>
            <h3 style={{ ...h3, marginBottom: 10 }}>Interest rate revisions</h3>
            <table className="ln-table"><thead><tr><th>Effective from</th><th>Rate</th><th>Recalculated by</th><th>Versions</th><th>Reason</th><th>By</th></tr></thead>
              <tbody>{s.revisions.map(r => <tr key={r.id}><td>{dmy(r.effective_date)}</td><td>{rateText(r.old_rate)} → {rateText(r.rate)}</td><td>{r.mode === 'keep_emi' ? 'EMI kept, tenure revised' : 'Tenure kept, EMI revised'}</td><td>V{r.from_version} → V{r.version_to}</td><td>{r.reason}</td><td style={{ whiteSpace: 'nowrap' }}>{r.by}<div style={{ fontSize: 11, color: C.faint }}>{dtmText(r.at)}</div></td></tr>)}</tbody>
            </table>
          </section>
        )}
      </>
    );
  }
  return (
    <div>
      <ChoiceStyle />
      {draftBanner}
      {body}
      {modal === 'versions' && <VersionsModal loanId={loanId} s={s} loanNo={loanNo} onClose={() => setModal('')} />}
      {modal === 'rate' && <RateModal loanId={loanId} s={s} toast={toast} onClose={() => setModal('')} onSaved={() => { setModal(''); saved(); }} />}
      {setAside && <Confirm title="Set the draft aside?" yes="Set aside" onNo={() => setSetAside(false)} onYes={async () => { try { await api.loanScheduleDraftDiscard(loanId, s.rev); setSetAside(false); load(); toast.ok('Draft set aside (kept in the history)'); } catch (e) { toast.error(errMsg(e)); } }}>The draft is kept in the schedule's history but no longer offered here. The active schedule is not affected.</Confirm>}
    </div>
  );
}

