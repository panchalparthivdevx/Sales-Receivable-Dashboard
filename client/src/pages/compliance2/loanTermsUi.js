import React from 'react';
import { C } from './ui';
import { Fld, DateBox, dmy, isIso, parseDmy, rupee } from './loanUi';

// Loans → Repayment Terms & Frequency (22 Dec 2026): are principal and interest due on the same dates? Then one set of terms; else an
// Interest leg and a Principal leg, each with its own frequency, due date, first and last EMI dates. Used by the loan form (Add New Loan /
// Edit Loan), the register and the loan's Overview. The server (server/compliance2/lib/loanTerms.js) is the rule; the due dates here
// are the same calculation, only to show them while typing.

const REGULAR = ['monthly', 'quarterly', 'half_yearly', 'yearly'];
const PER = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const FY = { quarterly: [3, 6, 9, 12], half_yearly: [3, 9] };
const DUE = { monthly: 'Monthly EMI Date', quarterly: 'Quarterly EMI Date', half_yearly: 'Half-Yearly EMI Date', yearly: 'Yearly EMI Date', bullet: 'Final Repayment Date', custom: 'Custom Repayment Dates' };
const ORD = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
export const DAYS = [...Array.from({ length: 31 }, (_, i) => [String(i + 1), ORD(i + 1)]), ['last', 'Last Day of the Month']];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ── Due dates (as the server) ───────────────────────────────────────────────
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const onDay = (y, m, day) => ymd(y, m, day === 'last' ? dim(y, m) : Math.min(Number(day), dim(y, m)));
function inCycle(leg, m, first) {
  const fm = +first.slice(5, 7);
  if (leg.freq === 'monthly') return true;
  if (leg.freq === 'yearly') return m === (Number(leg.month) || fm);
  if (leg.cycle === 'fy') return FY[leg.freq].includes(m);
  if (leg.cycle === 'months') return (leg.months || []).map(Number).includes(m);
  const per = PER[leg.freq];
  return ((m - fm) % per + per) % per === 0;
}
function pattern(leg, first, last) {
  const out = [first];
  if (!last || last < first) return out;
  let y = +first.slice(0, 4), m = +first.slice(5, 7);
  const ly = +last.slice(0, 4), lm = +last.slice(5, 7);
  for (let g = 0; (y < ly || (y === ly && m <= lm)) && g < 1200 && out.length <= 720; g++) {
    if (inCycle(leg, m, first)) { const d = onDay(y, m, leg.day || +first.slice(8, 10)); if (d > first && d <= last) out.push(d); }
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
function anniversary(start, months) {
  if (!isIso(start) || !(months > 0)) return '';
  const t = +start.slice(0, 4) * 12 + (+start.slice(5, 7) - 1) + months, y = Math.floor(t / 12), m = (t % 12) + 1;
  return ymd(y, m, Math.min(+start.slice(8, 10), dim(y, m)));
}
const boundOf = loan => { const a = anniversary(loan.start_date, loan.tenure_months), e = isIso(loan.end_date) ? loan.end_date : ''; return a && e ? (a > e ? a : e) : a || e; };
export function autoLast(leg, loan) {
  const b = boundOf(loan);
  if (!isIso(leg.first) || !b || !REGULAR.includes(leg.freq) || !leg.day) return '';
  const p = pattern(leg, leg.first, b);
  return p[p.length - 1];
}
const customList = text => [...new Set(String(text || '').split(/[\s,;]+/).map(t => (isIso(t) ? t : parseDmy(t))).filter(Boolean))].sort();
/** The due dates of a leg of the form */
export function legDates(leg, loan) {
  if (!leg || !leg.freq) return [];
  if (leg.freq === 'bullet') return isIso(leg.final) ? [leg.final] : [];
  if (leg.freq === 'custom') return customList(leg.dates);
  if (!isIso(leg.first) || !leg.day) return [];
  const last = !leg.last_auto && isIso(leg.last) ? leg.last : autoLast(leg, loan);
  return pattern(leg, leg.first, last || leg.first);
}

// ── Form state ⇄ the loan ───────────────────────────────────────────────────
export const emptyLeg = () => ({ freq: '', day: '', first: '', last: '', last_auto: true, cycle: '', months: [], month: '', dates: '', final: '' });
export const emptyTerms = () => ({ same: '', common: emptyLeg(), interest: emptyLeg(), principal: emptyLeg() });
const legForm = l => (!l ? emptyLeg() : {
  freq: l.freq || '', day: l.day === null || l.day === undefined ? '' : String(l.day), first: l.freq === 'bullet' || l.freq === 'custom' ? '' : l.first || l.first_eff || '', last: l.last_auto ? '' : l.last || '',
  last_auto: l.last_auto !== false, cycle: l.cycle || '', months: l.months || [], month: l.month ? String(l.month) : '', dates: (l.dates || []).map(dmy).join('\n'), final: l.final || '',
});
/** The loan's saved terms (or those carried over from the Monthly Instalment Date) → the form */
export function termsForm(t) {
  if (!t || !t.same) return emptyTerms();
  if (t.same === 'Yes') return { ...emptyTerms(), same: 'Yes', common: legForm(t.interest) };
  return { ...emptyTerms(), same: 'No', interest: legForm(t.interest), principal: legForm(t.principal) };
}
/** The form → what the server reads (dates of a custom leg as a list) */
export function termsBody(r) {
  const leg = l => ({ ...l, dates: customList(l.dates), last: l.last_auto ? '' : l.last });
  return r.same === 'Yes' ? { same: 'Yes', common: leg(r.common) } : r.same === 'No' ? { same: 'No', interest: leg(r.interest), principal: leg(r.principal) } : { same: '' };
}
/** Checks while typing (the server checks again) → { 'repayment.…': message } */
export function checkTerms(r, final, loan) {
  const e = {};
  const req = (k, empty, text) => { if (final && empty) e[k] = e[k] || text; };
  req('repayment.same', !r.same, 'Are Principal and Interest EMI Dates the Same? — choose Yes or No');
  const legs = r.same === 'Yes' ? [['common', r.common, '']] : r.same === 'No' ? [['interest', r.interest, 'Interest '], ['principal', r.principal, 'Principal ']] : [];
  for (const [k, l, n] of legs) {
    const p = `repayment.${k}`;
    req(`${p}.freq`, !l.freq, `${n}Repayment Frequency is required`);
    if (REGULAR.includes(l.freq)) {
      req(`${p}.day`, !l.day, `${DUE[l.freq]} is required`);
      if (l.first && !isIso(l.first)) e[`${p}.first`] = 'Enter a real date as DD/MM/YYYY';
      req(`${p}.first`, !l.first, `First ${n}EMI Date is required`);
      if (isIso(l.first) && isIso(loan.start_date) && l.first <= loan.start_date) e[`${p}.first`] = `Must be after the Start Date (${dmy(loan.start_date)})`;
      if ((l.freq === 'quarterly' || l.freq === 'half_yearly')) { req(`${p}.cycle`, !l.cycle, 'Choose the repayment cycle'); if (l.cycle === 'months') req(`${p}.months`, !(l.months || []).length, 'Choose the repayment months'); }
      if (!l.last_auto && l.last && !isIso(l.last)) e[`${p}.last`] = 'Enter a real date as DD/MM/YYYY';
      if (!l.last_auto && isIso(l.last) && isIso(l.first) && l.last < l.first) e[`${p}.last`] = 'Cannot be before the First EMI Date';
    } else if (l.freq === 'bullet') {
      req(`${p}.final`, !l.final, 'Final Repayment Date is required');
      if (isIso(l.final) && isIso(loan.start_date) && l.final <= loan.start_date) e[`${p}.final`] = `Must be after the Start Date (${dmy(loan.start_date)})`;
    } else if (l.freq === 'custom') {
      const bad = String(l.dates || '').split(/[\s,;]+/).filter(t => t && !isIso(t) && !parseDmy(t));
      if (bad.length) e[`${p}.dates`] = `Not a date: ${bad.slice(0, 3).join(', ')} (DD/MM/YYYY)`;
      req(`${p}.dates`, !customList(l.dates).length, 'Enter the repayment dates');
    }
  }
  return e;
}
/** For the "filled" count of the section */
export const termsFilled = r => !!r.same && (r.same === 'Yes' ? [r.common] : [r.interest, r.principal]).every(l => l.freq && (REGULAR.includes(l.freq) ? l.day && isIso(l.first) : l.freq === 'bullet' ? isIso(l.final) : customList(l.dates).length));

// ── The fields ──────────────────────────────────────────────────────────────
const preview = list => (list.length ? `${list.length} due date${list.length === 1 ? '' : 's'}: ${list.slice(0, 3).map(dmy).join(', ')}${list.length > 4 ? ' … ' : list.length === 4 ? ', ' : ''}${list.length > 3 ? dmy(list[list.length - 1]) : ''}` : '');
function LegFields({ prefix, kind, leg, set, errOf, touch, K, loan }) {
  const id = k => `ln-${prefix}.${k}`;
  const E = k => errOf(`${prefix}.${k}`);
  const up = (k, v) => set({ ...leg, [k]: v });
  const freqs = (K && K.freqs) || [];
  const auto = autoLast(leg, loan);
  const name = kind === 'interest' ? 'Interest ' : kind === 'principal' ? 'Principal ' : '';
  const cycles = (K && K.cycles && K.cycles[leg.freq]) || [];
  const dates = legDates(leg, loan);
  return (
    <>
      <div className="ln-grid">
        <Fld id={id('freq')} label={`${name}Repayment Frequency`} required error={E('freq')}>
          <select id={id('freq')} className="ln-input" value={leg.freq} aria-invalid={E('freq') ? 'true' : undefined} onBlur={touch(`${prefix}.freq`)}
            onChange={e => { const f = e.target.value; set({ ...leg, freq: f, cycle: f === 'quarterly' || f === 'half_yearly' ? leg.cycle || 'fy' : '', month: f === 'yearly' ? leg.month || (isIso(leg.first) ? String(+leg.first.slice(5, 7)) : '') : '', final: f === 'bullet' ? leg.final || loan.end_date || '' : leg.final }); touch(`${prefix}.freq`)(); }}>
            <option value="">Select</option>
            {freqs.map(f => <option key={f.value} value={f.value}>{kind === 'interest' ? f.interest : kind === 'principal' ? f.principal : f.label}</option>)}
          </select>
        </Fld>
        {REGULAR.includes(leg.freq) && (
          <>
            <Fld id={id('day')} label={`${name}${DUE[leg.freq]}`} required error={E('day')} hint={leg.day === 'last' ? 'The last day of the month' : Number(leg.day) >= 29 ? 'A month without this day uses its last day' : ''}>
              <select id={id('day')} className="ln-input" value={leg.day} aria-invalid={E('day') ? 'true' : undefined} onChange={e => { up('day', e.target.value); touch(`${prefix}.day`)(); }} onBlur={touch(`${prefix}.day`)}>
                <option value="">Select Date</option>
                {DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Fld>
            <Fld id={id('first')} label={`First ${name}EMI Date`} required error={E('first')}>
              <DateBox id={id('first')} value={leg.first} onChange={v => up('first', v)} onBlur={touch(`${prefix}.first`)} invalid={!!E('first')} label={`First ${name}EMI Date`} min={loan.start_date || undefined} />
            </Fld>
            {cycles.length > 0 && (
              <Fld id={id('cycle')} label="Repayment Cycle" required error={E('cycle')}>
                <select id={id('cycle')} className="ln-input" value={leg.cycle} onChange={e => { up('cycle', e.target.value); touch(`${prefix}.cycle`)(); }}>
                  <option value="">Select</option>
                  {cycles.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Fld>
            )}
            {leg.freq === 'yearly' && (
              <Fld id={id('month')} label="Repayment Month" required error={E('month')}>
                <select id={id('month')} className="ln-input" value={leg.month} onChange={e => up('month', e.target.value)}>
                  <option value="">Select</option>
                  {((K && K.months) || []).map((m, i) => <option key={m} value={String(i + 1)}>{m}</option>)}
                </select>
              </Fld>
            )}
            <Fld id={id('last')} label={`Last ${name}EMI Date`} error={E('last')} hint={leg.last_auto ? 'Calculated from the tenure — you may change it' : auto ? `Calculated: ${dmy(auto)}` : ''}>
              {leg.last_auto ? (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input id={id('last')} className="ln-input" readOnly value={auto ? dmy(auto) : ''} placeholder="Auto calculated" style={{ background: '#F8F9FD' }} />
                  <button type="button" className="ln-link" style={{ fontSize: 12, whiteSpace: 'nowrap' }} onClick={() => set({ ...leg, last_auto: false, last: auto || '' })}>Edit</button>
                </div>
              ) : (
                <>
                  <DateBox id={id('last')} value={leg.last} onChange={v => up('last', v)} invalid={!!E('last')} label={`Last ${name}EMI Date`} min={leg.first || undefined} />
                  <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={() => set({ ...leg, last_auto: true, last: '' })}>Use the calculated date{auto ? ` (${dmy(auto)})` : ''}</button>
                </>
              )}
            </Fld>
          </>
        )}
        {leg.freq === 'bullet' && (
          <Fld id={id('final')} label={kind === 'interest' ? 'Interest paid on (maturity)' : 'Final Repayment Date'} required error={E('final')}>
            <DateBox id={id('final')} value={leg.final} onChange={v => up('final', v)} onBlur={touch(`${prefix}.final`)} invalid={!!E('final')} label="Final Repayment Date" min={loan.start_date || undefined} />
            {isIso(loan.end_date) && leg.final !== loan.end_date && <button type="button" className="ln-link" style={{ fontSize: 11.5, marginTop: 4 }} onClick={() => up('final', loan.end_date)}>Use the End Date ({dmy(loan.end_date)})</button>}
          </Fld>
        )}
      </div>
      {leg.cycle === 'months' && (leg.freq === 'quarterly' || leg.freq === 'half_yearly') && (
        <Fld id={id('months')} label="Repayment months" required error={E('months')} style={{ marginTop: 10 }}>
          <div id={id('months')} role="group" aria-label="Repayment months" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {MONTHS.map((m, i) => { const on = (leg.months || []).map(Number).includes(i + 1); return (
              <button key={m} type="button" aria-pressed={on} onClick={() => up('months', on ? leg.months.filter(x => Number(x) !== i + 1) : [...(leg.months || []), i + 1].sort((a, b) => a - b))}
                style={{ border: `1px solid ${on ? '#6656D6' : '#D0D5DD'}`, background: on ? '#6656D6' : '#fff', color: on ? '#fff' : C.text, borderRadius: 8, padding: '5px 10px', fontSize: 12, fontWeight: 650, cursor: 'pointer', fontFamily: 'inherit' }}>{m}</button>
            ); })}
          </div>
        </Fld>
      )}
      {leg.freq === 'custom' && (
        <Fld id={id('dates')} label={`${name}Custom Repayment Dates`} required error={E('dates')} hint="One date per line (DD/MM/YYYY) — or separated by commas" style={{ marginTop: 10 }}>
          <textarea id={id('dates')} className="ln-input" style={{ height: 96, padding: 10, resize: 'vertical', fontVariantNumeric: 'tabular-nums' }} value={leg.dates} onChange={e => up('dates', e.target.value)} onBlur={touch(`${prefix}.dates`)} aria-invalid={E('dates') ? 'true' : undefined} />
        </Fld>
      )}
      {dates.length > 0 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }} aria-live="polite">{preview(dates)}</div>}
    </>
  );
}

/** "Repayment Terms & Frequency" in the loan form */
export function RepaymentTermsFields({ value, onChange, errOf, touch, K, loan, carried }) {
  const r = value;
  const set = k => v => onChange({ ...r, [k]: v });
  const sub = { fontSize: 13, fontWeight: 750, color: '#1B2452', margin: '14px 0 8px', display: 'flex', gap: 8, alignItems: 'center' };
  return (
    <div style={{ border: '1px solid #E4E0FB', background: '#FBFAFF', borderRadius: 12, padding: 14, marginTop: 14 }}>
      <div style={{ fontSize: 14, fontWeight: 760, color: '#1B2452', marginBottom: 4 }}>Repayment Terms &amp; Frequency</div>
      <div style={{ fontSize: 11.5, color: C.faint, marginBottom: 10 }}>When principal and interest fall due. Different dates or frequencies (e.g. interest monthly, principal quarterly) are kept separately.</div>
      {carried && <div className="ln-warn" style={{ marginBottom: 10 }}>⚠ Carried over from the earlier Monthly Instalment Date: Monthly, same dates for principal and interest{carried.first ? `, First EMI Date ${dmy(carried.first)} (${carried.fromSchedule ? 'the first instalment of the saved schedule' : 'suggested from the Start Date'})` : ''}. Check them against the sanction letter and save.</div>}
      <div className="ln-grid">
        <Fld id="ln-repayment.same" label="Are Principal and Interest EMI Dates the Same?" required error={errOf('repayment.same')}>
          <select id="ln-repayment.same" className="ln-input" value={r.same} aria-invalid={errOf('repayment.same') ? 'true' : undefined} onBlur={touch('repayment.same')}
            onChange={e => {
              const v = e.target.value;
              // switching keeps what was typed: Yes → No starts both legs from the common terms; No → Yes from the interest leg
              if (v === 'No' && r.same === 'Yes') onChange({ ...r, same: v, interest: r.interest.freq ? r.interest : { ...r.common }, principal: r.principal.freq ? r.principal : { ...r.common } });
              else if (v === 'Yes' && r.same === 'No') onChange({ ...r, same: v, common: r.common.freq ? r.common : { ...r.interest } });
              else onChange({ ...r, same: v });
              touch('repayment.same')();
            }}>
            <option value="">Select</option><option value="Yes">Yes</option><option value="No">No</option>
          </select>
        </Fld>
      </div>
      {r.same === 'Yes' && <div style={{ marginTop: 10 }}><LegFields prefix="repayment.common" kind="both" leg={r.common} set={set('common')} errOf={errOf} touch={touch} K={K} loan={loan} /></div>}
      {r.same === 'No' && (
        <>
          <div style={sub}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: '#6656D6' }} />Interest Repayment Details</div>
          <LegFields prefix="repayment.interest" kind="interest" leg={r.interest} set={set('interest')} errOf={errOf} touch={touch} K={K} loan={loan} />
          <div style={sub}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: '#0E9384' }} />Principal Repayment Details</div>
          <LegFields prefix="repayment.principal" kind="principal" leg={r.principal} set={set('principal')} errOf={errOf} touch={touch} K={K} loan={loan} />
        </>
      )}
    </div>
  );
}

// ── Showing the terms ───────────────────────────────────────────────────────
/** A compact cell of the register: "Monthly – 10th"; a review mark when the terms need checking */
export function TermsCell({ text, review, carried }) {
  if (!text) return <span style={{ color: C.faint }}>—</span>;
  return (
    <span title={review && review.length ? review.join('\n') : carried ? 'Carried over from the Monthly Instalment Date — confirm in Edit Loan' : undefined} style={{ whiteSpace: 'nowrap' }}>
      {text}{review && review.length > 0 && <span style={{ color: '#B54708', marginLeft: 4 }} aria-label="Needs review">⚠</span>}
    </span>
  );
}
const val = { fontSize: 13, color: C.text, fontWeight: 600, marginTop: 2 };
const lab = { fontSize: 10.5, color: C.faint, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: 700 };
/** Interest Repayment Details | Principal Repayment Details (the loan's Overview) */
export function TermsPanels({ terms, legs, changed }) {
  if (!terms || !terms.same) return <div style={{ fontSize: 13, color: C.muted }}>No repayment terms recorded — add them in Edit Loan.</div>;
  const panel = (title, leg, nx, tone) => (
    <div style={{ border: `1px solid ${C.border}`, borderRadius: 12, padding: 14, flex: '1 1 300px', minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: tone }} /><span style={{ fontSize: 13.5, fontWeight: 750, color: '#1B2452' }}>{title}</span></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
        <div><div style={lab}>Frequency</div><div style={val}>{leg.freq_label || '—'}{leg.cycle_text ? <div style={{ fontSize: 11, color: C.muted, fontWeight: 500 }}>{leg.cycle_text}</div> : null}</div></div>
        <div><div style={lab}>{leg.due_label || 'EMI Date'}</div><div style={val}>{leg.freq === 'bullet' ? dmy(leg.final) : leg.freq === 'custom' ? `${leg.count} dates` : leg.day === 'last' ? 'Last Day' : leg.day ? ORD(Number(leg.day)) : '—'}</div></div>
        <div><div style={lab}>First / Last EMI</div><div style={val}>{leg.first_eff ? `${dmy(leg.first_eff)} → ${dmy(leg.last_eff)}` : <i style={{ color: C.faint }}>Not Available</i>}{leg.first_assumed && <div style={{ fontSize: 11, color: '#B54708', fontWeight: 500 }}>first date suggested — confirm in Edit Loan</div>}</div></div>
        <div><div style={lab}>Next Due Date</div><div style={val}>{nx && nx.next_date ? dmy(nx.next_date) : <i style={{ color: C.faint }}>Not Available</i>}</div></div>
        <div><div style={lab}>Next Amount</div><div style={val}>{nx && nx.next_amount !== null && nx.next_amount !== undefined ? rupee(nx.next_amount) : <i style={{ color: C.faint }}>Not Available</i>}{nx && nx.source === 'terms' && <div style={{ fontSize: 11, color: C.faint, fontWeight: 500 }}>no schedule saved</div>}</div></div>
        <div><div style={lab}>Remaining Instalments</div><div style={val}>{nx && nx.remaining !== null && nx.remaining !== undefined ? nx.remaining : <i style={{ color: C.faint }}>Not Available</i>}<div style={{ fontSize: 11, color: C.faint, fontWeight: 500 }}>{nx && nx.source === 'schedule' ? 'as scheduled, not paid' : nx && nx.source === 'terms' ? 'from the terms' : ''}</div></div></div>
      </div>
    </div>
  );
  return (
    <div>
      {terms.migrated && <div style={{ fontSize: 12, color: C.muted, marginBottom: 8 }}>Carried over from the earlier Monthly Instalment Date — confirm the terms in Edit Loan.</div>}
      {(terms.review || []).map((t, i) => <div key={`r${i}`} className="ln-warn" style={{ marginBottom: 8 }}>⚠ Needs review: {t}</div>)}
      {(changed || []).map((t, i) => <div key={`c${i}`} className="ln-warn" style={{ marginBottom: 8 }}>⚠ {t} — open the Repayment Schedule tab to regenerate it (a preview first; saved only when you confirm).</div>)}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {panel(terms.same === 'Yes' ? 'Interest Repayment Details (same dates as principal)' : 'Interest Repayment Details', terms.interest, legs && legs.interest, '#6656D6')}
        {panel(terms.same === 'Yes' ? 'Principal Repayment Details (same dates as interest)' : 'Principal Repayment Details', terms.principal, legs && legs.principal, '#0E9384')}
      </div>
    </div>
  );
}
