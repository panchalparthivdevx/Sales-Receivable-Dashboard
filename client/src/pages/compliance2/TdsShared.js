import React, { useEffect, useRef, useState } from 'react';
import { S, C, Btn, dt } from './ui';
import { Panel, money, monthName } from './ui2';

// Pieces shared by TDS → Workings (TdsWorkings.js) and TDS → Returns and Challans (TdsChallans.js): the Company / Financial Year /
// Period filters (company and year come from the tab's filter bar; the period is chosen here and kept for both sub-tabs).

/** The twelve months (YYYY-MM) of a financial year "2026-27" */
export const fyMonthList = fy => {
  const s = parseInt(String(fy || '').slice(0, 4), 10);
  if (!s) return [];
  return Array.from({ length: 12 }, (_, i) => { const m = ((3 + i) % 12) + 1; return `${i < 9 ? s : s + 1}-${String(m).padStart(2, '0')}`; });
};
export const PERIODS = [['month', 'Month'], ['quarter', 'Quarter'], ['half', 'Half Year']];
const QUARTERS = [['Q1', 'Q1 (Apr–Jun)'], ['Q2', 'Q2 (Jul–Sep)'], ['Q3', 'Q3 (Oct–Dec)'], ['Q4', 'Q4 (Jan–Mar)']];
const HALVES = [['H1', 'H1 (Apr–Sep)'], ['H2', 'H2 (Oct–Mar)']];

/** ₹ amount with a proper minus sign in front (vendor credits, reversals): −₹5,000 */
export const amt = v => (v === null || v === undefined ? '—' : Number(v) < 0 ? `−${money(-Number(v))}` : money(v));
export const periodText = p => {
  const lab = v => (p.period === 'month' ? monthName(v) : v);
  if (!p.period || !p.from) return '';
  return `${PERIODS.find(x => x[0] === p.period)[1]}: ${lab(p.from)}${p.to && p.to !== p.from ? ` to ${lab(p.to)}` : ''}`;
};
/** The one company of the filter bar (or the only company there is), else '' */
export const oneCompany = (org, params) => {
  const chosen = String(params.entity_ids || '').split(',').filter(Boolean);
  return chosen.length === 1 ? chosen[0] : (!chosen.length && org.entities.length === 1 ? org.entities[0].id : '');
};

const readPer = () => { try { return { period: '', from: '', to: '', ...JSON.parse(sessionStorage.getItem('c2_tdsw_period') || '{}') }; } catch (_) { return { period: '', from: '', to: '' }; } };
/** The period chosen (Month / Quarter / Half Year, From – To), kept for both sub-tabs */
export function usePeriod(fy) {
  const [per, setPer] = useState(readPer);
  useEffect(() => { try { sessionStorage.setItem('c2_tdsw_period', JSON.stringify(per)); } catch (_) { /* optional */ } }, [per]);
  const opts = per.period === 'month' ? fyMonthList(fy).map(x => [x, monthName(x)]) : per.period === 'quarter' ? QUARTERS : per.period === 'half' ? HALVES : [];
  const valid = v => opts.some(o => o[0] === v);
  return { per, setPer, opts, valid, complete: !!(fy && per.period && valid(per.from) && valid(per.to)) };
}

/** Filters: Company *, Financial Year * (both from the filter bar above) and Period * (chosen here) */
export function PeriodFilters({ fy, entity, p, note }) {
  const { per, setPer, opts, valid } = p;
  const idx = v => opts.findIndex(o => o[0] === v);
  return (
    <Panel title="Filters">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 170px) 1fr', gap: '12px 18px', alignItems: 'center', fontSize: 13 }}>
        <b>Company *</b>
        <span>{entity ? <><b>{entity.short_code}</b> — {entity.legal_name} <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Choose one company in the Company filter above (compulsory)</span>}</span>
        <b>Financial Year *</b>
        <span>{fy ? <><b>{fy}</b> <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Select the financial year in the filter bar above (compulsory)</span>}</span>
        <b>Period *</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div role="radiogroup" aria-label="Period type" style={{ display: 'flex', gap: 6 }}>
            {PERIODS.map(([k, l]) => <Btn key={k} small kind={per.period === k ? 'primary' : 'ghost'} aria-checked={per.period === k} role="radio" onClick={() => setPer({ period: k, from: '', to: '' })}>{l}</Btn>)}
          </div>
          {per.period && <>
            <label style={{ fontSize: 12, color: '#738097' }}>From<select aria-label="Period from" value={valid(per.from) ? per.from : ''} onChange={e => { const v = e.target.value; setPer(x => ({ ...x, from: v, to: x.to && idx(x.to) >= idx(v) ? x.to : v })); }} style={{ ...S.input, width: 150, display: 'block', marginTop: 4 }}><option value="">Choose…</option>{opts.map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select></label>
            <label style={{ fontSize: 12, color: '#738097' }}>To<select aria-label="Period to" value={valid(per.to) ? per.to : ''} onChange={e => { const v = e.target.value; setPer(x => ({ ...x, to: v })); }} style={{ ...S.input, width: 150, display: 'block', marginTop: 4 }}><option value="">Choose…</option>{opts.filter(o => !per.from || idx(o[0]) >= idx(per.from)).map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select></label>
          </>}
          {!per.period && <span style={{ color: C.red, fontSize: 12 }}>Choose Month, Quarter or Half Year (compulsory)</span>}
        </div>
      </div>
      {note && <p style={{ ...S.small, marginBottom: 0 }}>{note}</p>}
    </Panel>
  );
}

// ── Interest for late payment of TDS (the same rule as server/compliance2/lib/tdsChallans.js) ──
// Due by the 7th of the next month (deducted in March: 30 April). Paid later: 1.5% per month or part of a month, from the month of
// deduction to the month of payment, both counted in full — April's TDS paid on 8 June = Apr, May, Jun = 3 months = 4.5%.
export const INTEREST_RATE = 1.5;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
export function dueDate(date) {
  const y = +String(date).slice(0, 4), m = +String(date).slice(5, 7);
  if (m === 3) return `${y}-04-30`;
  return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-07`;
}
export function interestCalc(date, tds, upto) {
  const due = dueDate(date);
  if (!isYmd(date) || !isYmd(upto) || upto <= due) return { due, months: 0, rate: 0, amount: 0 };
  const months = (+upto.slice(0, 4) - +date.slice(0, 4)) * 12 + (+upto.slice(5, 7) - +date.slice(5, 7)) + 1;
  const rate = r2(months * INTEREST_RATE);
  return { due, months, rate, amount: r2((Number(tds) || 0) * rate / 100) };
}
/** What a row's interest counts for: paid → as per the Income Tax portal; late (TDS paid or not) → calculated; in time → 0 */
export const interestValue = i => (!i ? 0 : i.status === 'paid' ? i.paid : i.status === 'due' || i.status === 'accruing' ? i.amount : 0);
export const isLate = i => !!(i && i.months);
export const pct = v => `${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const monthSpan = (from, upto) => {
  const out = [];
  let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const end = +upto.slice(0, 4) * 12 + +upto.slice(5, 7);
  while (y * 12 + m <= end && out.length < 40) { out.push(monthName(`${y}-${String(m).padStart(2, '0')}`)); m += 1; if (m > 12) { m = 1; y += 1; } }
  return out;
};

/** The interest working of one transaction (hover on its interest amount) */
export function InterestTip({ i, challan }) {
  if (!i) return 'No interest information.';
  const span = i.months ? monthSpan(i.from, i.upto) : [];
  return (
    <span style={{ display: 'grid', gap: 4 }}>
      <b>Interest working</b>
      <span>TDS {amt(i.base)} deducted on {dt(i.from)} (the date Zoho booked it)</span>
      <span>Due by {dt(i.due)} — the 7th of the next month{String(i.from).slice(5, 7) === '03' ? ' (30 April for March)' : ''}</span>
      <span>{i.basis === 'deposit' ? <>TDS paid on {dt(i.upto)}{challan ? ` — challan ${challan.challan_no}` : ''}</> : <>TDS not paid yet — counted till today, {dt(i.upto)}</>}</span>
      {i.months ? <>
        <span>Late: {span.length > 6 ? `${span[0]} to ${span[span.length - 1]}` : span.join(', ')} = {i.months} month(s) × {pct(INTEREST_RATE)} = <b>{pct(i.rate)}</b></span>
        <span>Interest = {amt(i.base)} × {pct(i.rate)} = <b>{amt(i.amount)}</b></span>
      </> : <span>{i.basis === 'deposit' ? 'Paid in time — no interest.' : `Not late yet — no interest if paid by ${dt(i.due)}.`}</span>}
      {i.status === 'paid' && <span style={{ color: '#9BE3C8' }}>Interest paid as per the Income Tax portal: <b>{amt(i.paid)}</b> on challan {i.paid_on.challan_no} ({dt(i.paid_on.deposit_date)}){Math.abs(i.paid - i.amount) > 0.004 ? ` — calculated ${amt(i.amount)}` : ''}</span>}
      {i.status === 'due' && <span style={{ color: '#FFC9D1' }}>Interest not paid yet — tick this transaction and use Submit Interest challan.</span>}
      {i.status === 'accruing' && <span style={{ color: '#FFE2A8' }}>It grows by {pct(INTEREST_RATE)} of the TDS each month until the TDS is paid; the interest is then paid on its own challan.</span>}
    </span>
  );
}

/** Month-wise interest working of many transactions (hover on a section's or the period's interest) */
export function InterestGroupTip({ items, title = 'Interest working' }) {
  const g = new Map();
  for (const i of items) {
    if (!i) continue;
    const k = `${String(i.from).slice(0, 7)}|${i.basis}|${i.upto}|${i.status}`;
    const x = g.get(k) || { month: String(i.from).slice(0, 7), basis: i.basis, upto: i.upto, status: i.status, months: i.months, rate: i.rate, n: 0, base: 0, calc: 0, value: 0 };
    x.n += 1; x.base = r2(x.base + i.base); x.calc = r2(x.calc + i.amount); x.value = r2(x.value + interestValue(i));
    if (i.months > x.months) { x.months = i.months; x.rate = i.rate; }
    g.set(k, x);
  }
  const list = [...g.values()].sort((a, b) => a.month.localeCompare(b.month) || String(a.upto).localeCompare(String(b.upto)));
  const shown = list.slice(0, 14);
  const total = r2(list.reduce((s, x) => s + x.value, 0));
  return (
    <span style={{ display: 'grid', gap: 5 }}>
      <b>{title}</b>
      <span style={{ color: '#C9D2E8' }}>{pct(INTEREST_RATE)} per month or part of a month, from the month of deduction to the month of payment, when the TDS is paid after the 7th of the next month (30 April for March).</span>
      {!list.length && <span>No transactions.</span>}
      {shown.map((x, n) => (
        <span key={n}>
          <b>{monthName(x.month)}</b> · {x.n} txn · TDS {amt(x.base)} · {x.basis === 'deposit' ? `paid ${dt(x.upto)}` : `not paid (till ${dt(x.upto)})`} → {x.months ? <>{x.months} × {pct(INTEREST_RATE)} = {pct(x.rate)} = <b>{amt(x.calc)}</b></> : 'in time, no interest'}
          {x.status === 'paid' && <span style={{ color: '#9BE3C8' }}> · paid as per portal {amt(x.value)}</span>}
          {x.status === 'due' && <span style={{ color: '#FFC9D1' }}> · interest not paid</span>}
        </span>
      ))}
      {list.length > shown.length && <span>… and {list.length - shown.length} more group(s)</span>}
      <span style={{ borderTop: '1px solid rgba(255,255,255,0.25)', paddingTop: 5 }}>Total interest: <b>{amt(total)}</b></span>
    </span>
  );
}

/** Hover (or keyboard focus, or tap) shows `tip` in a box that is not cut off by scrolling tables or dialogs */
export function HoverTip({ tip, children, width = 380 }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const show = () => {
    const el = ref.current;
    if (!el) return;
    const b = el.getBoundingClientRect();
    const w = Math.min(width, window.innerWidth - 16);
    const below = window.innerHeight - b.bottom > 260 || b.top < 260;
    setPos({ left: Math.max(8, Math.min(b.left + b.width / 2 - w / 2, window.innerWidth - w - 8)), width: w, ...(below ? { top: b.bottom + 6 } : { bottom: window.innerHeight - b.top + 6 }) });
  };
  const hide = () => setPos(null);
  useEffect(() => {
    if (!pos) return undefined;
    window.addEventListener('scroll', hide, true); window.addEventListener('resize', hide);
    return () => { window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); };
  }, [pos]);
  return (
    <span ref={ref} tabIndex={0} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onClick={() => (pos ? hide() : show())}
      style={{ borderBottom: '1px dotted #8E98B0', cursor: 'help', outline: 'none' }}>
      {children}
      {pos && <span role="tooltip" style={{ position: 'fixed', zIndex: 1300, ...pos, background: '#1F2A44', color: '#fff', borderRadius: 10, padding: '10px 12px', fontSize: 12, lineHeight: 1.45, fontWeight: 400, textAlign: 'left', whiteSpace: 'normal', boxShadow: '0 12px 28px rgba(16,24,40,0.28)', pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}>{tip}</span>}
    </span>
  );
}
