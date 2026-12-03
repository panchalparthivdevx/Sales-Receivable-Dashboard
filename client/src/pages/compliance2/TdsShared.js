import React, { useEffect, useState } from 'react';
import { S, C, Btn } from './ui';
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
