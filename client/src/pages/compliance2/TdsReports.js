import React, { useEffect, useMemo, useState } from 'react';
import { api, errMsg } from './api';
import { S, C, Btn, Note, Modal, Empty, dt } from './ui';
import { Panel, Notice, Toolbar, PrintBtn, Badge, downloadCsv, monthName } from './ui2';
import { oneCompany, fyMonthList, HoverTip, pct } from './TdsShared';

// TDS → TDS Reports — the five reports of the user's "TDS Reports for Claude.xlsx" (10 Dec 2026). Server: tdsWorking.js
// (/tdsw/summary, /tdsw/report-rows, /tdsw/challans) + lib/tdsReports.js. Everything comes from the TDS working (Workings tab: the
// transactions read from Zoho Books) and the challans recorded in Returns and Challans; nothing here reads Zoho.
//   Liability of a month = TDS of the transactions Zoho booked in that month.
//   Paid of a month      = TDS of THOSE transactions paid by a challan, whenever deposited.
//   Within the due date  = deposited by the 7th of the next month (30 April for March).

const REPORTS = [['liability', '1 · TDS Liability & Payment'], ['section', '2 · Section-wise Liability & Payment'], ['tracker', '3 · TDS Tracker'], ['compare', '4 · TDS Comparison'], ['challans', '5 · Challans Report']];
const TITLES = { liability: 'TDS Liability & Payment Report', section: 'TDS Section wise Liability & Payment Report', tracker: 'TDS Tracker', compare: 'TDS Comparison Report', challans: 'Challans Report' };
const PTYPES = [['month', 'Monthly'], ['quarter', 'Quarterly'], ['half', 'Half Yearly']];
const CTYPES = [['month', 'Months'], ['quarter', 'Quarters'], ['half', 'Half Years']];
const PICK_WORD = { month: 'Month', quarter: 'Quarter', half: 'Half Year' };
const BASIS = 'Liability = TDS of the transactions Zoho booked in the month (Workings). Paid = TDS of those transactions paid by the challans recorded in Returns and Challans, whenever deposited. Amounts in ₹.';

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const n2 = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${Number(v) < 0 ? '−' : ''}${Math.abs(Number(v)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const diffText = v => (Math.abs(v) < 0.005 ? '0.00' : `${v > 0 ? '+' : '−'}${Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const read = (k, def) => { try { return { ...def, ...JSON.parse(sessionStorage.getItem(k) || '{}') }; } catch (_) { return def; } };
const keep = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* optional */ } };

// ── Periods ───────────────────────────────────────────────────────────────────
const prevFy = fy => { const s = parseInt(String(fy).slice(0, 4), 10) - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const span = ms => `${monthName(ms[0])} – ${monthName(ms[ms.length - 1])}`;
/** The periods of a financial year: 12 months, 4 quarters (Q-1 … Q-4) or 2 half years (H-1, H-2) */
function buckets(fy, type) {
  const ms = fyMonthList(fy);
  if (!ms.length) return [];
  if (type === 'quarter') return [0, 1, 2, 3].map(i => { const m = ms.slice(i * 3, i * 3 + 3); return { id: `${fy}|Q${i + 1}`, fy, label: `Q-${i + 1}`, sub: span(m), long: `Q-${i + 1} FY ${fy} (${span(m)})`, months: m }; });
  if (type === 'half') return [0, 1].map(i => { const m = ms.slice(i * 6, i * 6 + 6); return { id: `${fy}|H${i + 1}`, fy, label: `H-${i + 1}`, sub: span(m), long: `H-${i + 1} FY ${fy} (${span(m)})`, months: m }; });
  return ms.map(m => ({ id: `${fy}|${m}`, fy, label: monthName(m), sub: '', long: monthName(m), months: [m] }));
}
const fullYear = fy => ({ id: `${fy}|FY`, fy, label: `FY ${fy}`, sub: '', long: `Full year FY ${fy}`, months: fyMonthList(fy) });
/** The immediately previous period (the year before for the first period of a year, and for the full year) */
function previousOf(b, type) {
  if (b.id.endsWith('|FY')) return fullYear(prevFy(b.fy));
  const list = buckets(b.fy, type);
  const i = list.findIndex(x => x.id === b.id);
  if (i > 0) return list[i - 1];
  const p = buckets(prevFy(b.fy), type);
  return p[p.length - 1];
}
/** Default period: the latest one (not after today) that has fetched months, else the one holding today */
function autoPick(list, sum, today) {
  const ym = today.slice(0, 7);
  const fetched = fetchedSet(sum);
  const past = list.filter(b => b.months[0] <= ym);
  return [...past].reverse().find(b => b.months.some(m => fetched.has(m))) || past[past.length - 1] || list[0];
}
const fetchedSet = sum => new Set(((sum && sum.tracker) || []).filter(t => t.fetched).map(t => t.month));

/** Liability and paid of some months (one section, or all): { liability, paid, months, missing: [months not fetched] } */
function figures(sum, months, section) {
  let liability = 0, paid = 0;
  const fetched = fetchedSet(sum);
  for (const m of months) {
    const cell = (sum && sum.cells && sum.cells[m]) || {};
    for (const c of section ? [cell[section]].filter(Boolean) : Object.values(cell)) { liability += c.liability; paid += c.paid; }
  }
  return { liability: r2(liability), paid: r2(paid), months: months.length, missing: months.filter(m => !fetched.has(m)) };
}

// ── Small pieces ──────────────────────────────────────────────────────────────
const thBase = { ...S.th, position: 'static', background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.6, padding: '9px 10px' };
const stick = { position: 'sticky', left: 0, zIndex: 2, background: '#fff', boxShadow: 'inset -1px 0 0 #EDF0F6' };
const NOT_FETCHED = 'Not fetched from Zoho Books (or the month is not over yet)';
function Amount({ f, k, strong, paidTone }) {
  if (!f || f.missing.length === f.months) return <span title={NOT_FETCHED} style={{ color: C.faint }}>—</span>;
  const v = f[k];
  const short = paidTone && k === 'paid' && f.liability - f.paid > 0.5;
  return (
    <span title={f.missing.length ? `Not fetched yet: ${f.missing.map(monthName).join(', ')}` : short ? `Not paid yet: ${n2(r2(f.liability - f.paid))}` : undefined} style={{ fontWeight: strong ? 700 : 400, color: short ? C.amber : undefined }}>
      {n2(v)}{f.missing.length ? <sup style={{ color: C.amber }}>*</sup> : null}
    </span>
  );
}
const td = (extra = {}) => ({ ...S.td, ...S.num, padding: '9px 10px', borderColor: '#EDF0F6', ...extra });

function Filters({ fy, entity, rep, setRep, children }) {
  return (
    <Panel title="Filters">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 170px) 1fr', gap: '12px 18px', alignItems: 'center', fontSize: 13 }}>
        <b>Company *</b>
        <span>{entity ? <><b>{entity.short_code}</b> — {entity.legal_name} <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Choose one company in the Company filter above (compulsory)</span>}</span>
        <b>Financial Year *</b>
        <span>{fy ? <><b>{fy}</b> <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Select the financial year in the filter bar above (compulsory)</span>}</span>
        <b>Report</b>
        <div role="radiogroup" aria-label="Report" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {REPORTS.map(([k, l]) => <Btn key={k} small kind={rep === k ? 'primary' : 'ghost'} role="radio" aria-checked={rep === k} onClick={() => setRep(k)}>{l}</Btn>)}
        </div>
        {children}
      </div>
    </Panel>
  );
}
function Choice({ items, value, onChange, label }) {
  return <div role="radiogroup" aria-label={label} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{items.map(([k, l]) => <Btn key={k} small kind={value === k ? 'primary' : 'ghost'} role="radio" aria-checked={value === k} onClick={() => onChange(k)}>{l}</Btn>)}</div>;
}
function PeriodSelect({ label, options, value, onChange }) {
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} style={{ ...S.input, width: 'min(260px, 100%)' }}>{options.map(o => <option key={o.id} value={o.id}>{o.long}</option>)}</select>;
}

/** What the reports cannot show: months not fetched, documents not read, TDS left out, paid transactions gone from Zoho */
function Coverage({ sum, today, onGotoSub }) {
  if (!sum || sum.demo || sum.no_mapping) return null;
  const ym = today.slice(0, 7);
  const notFetched = (sum.tracker || []).filter(t => !t.fetched && t.month <= ym).map(t => t.month);
  const pend = sum.excluded ? Object.entries(sum.excluded.pending_months || {}).filter(([m]) => sum.months.includes(m)).map(([m, p]) => [m, (p.bill || 0) + (p.vendor_credit || 0) + (p.journal || 0)]).filter(([, n]) => n) : [];
  const left = sum.excluded ? (sum.excluded.unknown_tax?.count || 0) + (sum.excluded.unmapped || []).reduce((s, u) => s + u.count, 0) : 0;
  const go = onGotoSub ? <Btn small kind="ghost" onClick={() => onGotoSub('workings')}>Open Workings ↗</Btn> : null;
  return (
    <>
      {notFetched.length > 0 && <Notice>Not fetched from Zoho Books yet for FY {sum.fy}: <b>{notFetched.map(monthName).join(', ')}</b> — these show “—”. Fetch them in Workings (choose those months as the Period, then Fetch from Zoho Books). {go}</Notice>}
      {pend.length > 0 && <Notice>Documents listed but <b>not read in detail yet</b>, so the figures are short for: {pend.map(([m, n]) => `${monthName(m)} (${n})`).join(', ')}. Fetch those months again in Workings and keep the page open until it finishes. {go}</Notice>}
      {left > 0 && <Notice tone="red">{left} TDS amount(s) are not in these reports (account not mapped, or a TDS rate whose account Zoho did not tell) — Workings lists them. {go}</Notice>}
      {(sum.orphans || []).length > 0 && <Notice tone="red">{sum.orphans.length} transaction(s) paid by a challan are no longer in Zoho's documents for this year (deleted, re-dated or TDS removed), so their payment is not in Paid Amount: {sum.orphans.slice(0, 6).map(o => `${o.type} ${o.number} — challan ${o.challan_no}`).join('; ')}.</Notice>}
    </>
  );
}

// ── Reports 1 and 2: liability & payment, by period (and by section) ────────
function LiabilityReport({ kind, fy, entity, sum, prevSum, ptype, cur, prev }) {
  const cols = useMemo(() => buckets(fy, ptype), [fy, ptype]);
  const sections = kind === 'section' ? [...sum.sections, ...((prevSum && prevSum.sections) || []).filter(s => !sum.sections.includes(s))] : [null];
  const lines = sections.map(sec => {
    const cells = Object.fromEntries(cols.map(b => [b.id, figures(sum, b.months, sec)]));
    return { label: sec ? (sec === '—' ? 'No section' : `TDS ${sec}`) : 'TDS', sec, cells, total: figures(sum, fyMonthList(fy), sec) };
  });
  const totalLine = kind === 'section' ? { label: 'Total', cells: Object.fromEntries(cols.map(b => [b.id, figures(sum, b.months, null)])), total: figures(sum, fyMonthList(fy), null), strong: true } : null;
  const all = totalLine ? [...lines, totalLine] : lines;
  const cmp = all.map(l => ({ label: l.label, strong: l.strong, a: figures(prev.fy === fy ? sum : prevSum, prev.months, l.strong ? null : l.sec), b: figures(cur.fy === fy ? sum : prevSum, cur.months, l.strong ? null : l.sec) }));
  const cmpReady = (prev.fy === fy || prevSum) && (cur.fy === fy || prevSum);

  const csv = () => {
    const head = ['TDS', ...cols.flatMap(b => [`${b.label} Liability Amount`, `${b.label} Paid Amount`]), 'Total Liability Amount', 'Total Paid Amount'];
    const val = f => (f.missing.length === f.months ? '' : f.liability);
    const pv = f => (f.missing.length === f.months ? '' : f.paid);
    const body = all.map(l => [l.label, ...cols.flatMap(b => [val(l.cells[b.id]), pv(l.cells[b.id])]), val(l.total), pv(l.total)]);
    const dl = `${prev.label} less ${cur.label}`;
    const cmpRows = cmpReady ? [[], [`Comparison: ${cur.long} vs ${prev.long}`], ['TDS', `${prev.label} Liability Amount`, `${prev.label} Paid Amount`, `${cur.label} Liability Amount`, `${cur.label} Paid Amount`, `Difference (${dl}) Liability`, `Difference (${dl}) Paid`],
      ...cmp.map(c => [c.label, val(c.a), pv(c.a), val(c.b), pv(c.b), r2(c.a.liability - c.b.liability), r2(c.a.paid - c.b.paid)])] : [];
    downloadCsv(`${TITLES[kind]}_${entity.short_code}_${fy}_${ptype}.csv`, { Report: TITLES[kind], Company: `${entity.short_code} — ${entity.legal_name}`, 'Financial year': fy, Period: PTYPES.find(p => p[0] === ptype)[1], Basis: BASIS, Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) }, head, [...body, ...cmpRows]);
  };

  return (
    <>
      <Toolbar><Btn kind="ghost" onClick={csv}>Export · CSV</Btn><PrintBtn /></Toolbar>
      <Panel title={`${TITLES[kind]} — FY ${fy} · ${PTYPES.find(p => p[0] === ptype)[1]}`} note={`${BASIS} Paid shown in amber is less than the liability (hover for the amount not paid yet). * = some months of the period not fetched yet.`}>
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', color: '#485570', fontSize: 13, minWidth: '100%' }}>
            <thead>
              <tr>
                <th rowSpan={2} scope="col" style={{ ...thBase, ...stick, background: '#F8F9FD', textAlign: 'left', minWidth: 110 }}>{kind === 'section' ? 'TDS Section' : ''}</th>
                {[...cols, { id: 'total', label: 'Total', sub: `FY ${fy}` }].map(b => <th key={b.id} colSpan={2} scope="colgroup" style={{ ...thBase, textAlign: 'center', borderLeft: '1px solid #E3E6F0', fontSize: 11, color: '#485570' }}>{b.label}{b.sub && <div style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0, color: '#8E98B0' }}>{b.sub}</div>}</th>)}
              </tr>
              <tr>{[...cols, { id: 'total' }].flatMap(b => [<th key={`${b.id}l`} scope="col" style={{ ...thBase, textAlign: 'right', borderLeft: '1px solid #E3E6F0' }}>Liability Amount</th>, <th key={`${b.id}p`} scope="col" style={{ ...thBase, textAlign: 'right' }}>Paid Amount</th>])}</tr>
            </thead>
            <tbody>
              {all.map(l => (
                <tr key={l.label} style={l.strong ? { background: '#FAFAFE' } : undefined}>
                  <th scope="row" style={{ ...S.td, ...stick, background: l.strong ? '#FAFAFE' : '#fff', fontWeight: 700, padding: '9px 10px', whiteSpace: 'nowrap', textAlign: 'left' }}>{l.label}</th>
                  {cols.flatMap(b => [<td key={`${b.id}l`} style={td({ borderLeft: '1px solid #EDF0F6' })}><Amount f={l.cells[b.id]} k="liability" strong={l.strong} /></td>, <td key={`${b.id}p`} style={td()}><Amount f={l.cells[b.id]} k="paid" strong={l.strong} paidTone /></td>])}
                  <td style={td({ borderLeft: '1px solid #E3E6F0', fontWeight: 700 })}><Amount f={l.total} k="liability" strong /></td>
                  <td style={td({ fontWeight: 700 })}><Amount f={l.total} k="paid" strong paidTone /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title={`Comparison — ${cur.long} vs ${prev.long}`} note={`Previous Period is chosen automatically: the period just before the Current Period. Difference = ${prev.label} less ${cur.label}.`}>
        {!cmpReady ? <Empty>Loading FY {prev.fy}…</Empty> : (
          <div className="c2-scroll" style={{ overflow: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', color: '#485570', fontSize: 13, minWidth: '100%' }}>
              <thead>
                <tr>
                  <th rowSpan={2} scope="col" style={{ ...thBase, ...stick, background: '#F8F9FD', textAlign: 'left', minWidth: 110 }}>{kind === 'section' ? 'TDS Section' : ''}</th>
                  {[[`Previous Period — ${prev.label}`, prev.sub], [`Current Period — ${cur.label}`, cur.sub], [`Difference (${prev.label} less ${cur.label})`, '']].map(([h, s]) => <th key={h} colSpan={2} scope="colgroup" style={{ ...thBase, textAlign: 'center', borderLeft: '1px solid #E3E6F0', fontSize: 11, color: '#485570' }}>{h}{s && <div style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0, color: '#8E98B0' }}>{s}</div>}</th>)}
                </tr>
                <tr>{[0, 1, 2].flatMap(i => [<th key={`${i}l`} scope="col" style={{ ...thBase, textAlign: 'right', borderLeft: '1px solid #E3E6F0' }}>Liability Amount</th>, <th key={`${i}p`} scope="col" style={{ ...thBase, textAlign: 'right' }}>Paid Amount</th>])}</tr>
              </thead>
              <tbody>
                {cmp.map(c => {
                  const none = c.a.missing.length === c.a.months || c.b.missing.length === c.b.months;
                  return (
                    <tr key={c.label} style={c.strong ? { background: '#FAFAFE' } : undefined}>
                      <th scope="row" style={{ ...S.td, ...stick, background: c.strong ? '#FAFAFE' : '#fff', fontWeight: 700, padding: '9px 10px', whiteSpace: 'nowrap', textAlign: 'left' }}>{c.label}</th>
                      <td style={td({ borderLeft: '1px solid #EDF0F6' })}><Amount f={c.a} k="liability" strong={c.strong} /></td><td style={td()}><Amount f={c.a} k="paid" strong={c.strong} paidTone /></td>
                      <td style={td({ borderLeft: '1px solid #EDF0F6' })}><Amount f={c.b} k="liability" strong={c.strong} /></td><td style={td()}><Amount f={c.b} k="paid" strong={c.strong} paidTone /></td>
                      <td style={td({ borderLeft: '1px solid #EDF0F6', fontWeight: 700 })}>{none ? <span title={NOT_FETCHED} style={{ color: C.faint }}>—</span> : diffText(r2(c.a.liability - c.b.liability))}</td>
                      <td style={td({ fontWeight: 700 })}>{none ? <span title={NOT_FETCHED} style={{ color: C.faint }}>—</span> : diffText(r2(c.a.paid - c.b.paid))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

// ── Report 3: TDS Tracker ────────────────────────────────────────────────────
const STATUS_TONE = { complied: 'green', non_complied: 'red', overdue: 'red', due: 'amber', excess: 'amber', nil: 'grey', not_fetched: 'grey', future: 'grey' };
const statusText = s => `${s.label}${s.amount !== undefined ? ` ${n2(s.amount)}` : ''}${s.note ? ` (${s.note.replace(/(\d{4}-\d{2}-\d{2})/, d => dt(d))})` : ''}`;
function TrackerReport({ fy, entity, sum }) {
  const rows = sum.tracker;
  const tot = k => r2(rows.reduce((s, t) => s + t[k], 0));
  const csv = () => downloadCsv(`TDS_Tracker_${entity.short_code}_${fy}.csv`, { Report: 'TDS Tracker', Company: `${entity.short_code} — ${entity.legal_name}`, 'Financial year': fy, Rule: 'Due by the 7th of the next month (30 April for March). Paid on or before the due date = Complied; after it = Non-Complied. Paid Date from the challans matched to the transactions.', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) },
    ['Months', 'TDS Liability', 'Due Date', 'Paid Date', 'Paid Amount within Due Date', 'Paid Amount After Due Date', 'Not Paid Yet', 'Status', 'Challans'],
    [...rows.map(t => [monthName(t.month), t.fetched ? t.liability : '', t.due, [...new Set(t.challans.map(c => c.deposit_date))].join('; '), t.fetched ? t.on_time : '', t.fetched ? t.late : '', t.fetched ? Math.max(0, t.balance) : '', t.statuses.map(statusText).join('; '),
      t.challans.map(c => `${c.challan_no} (BSR ${c.bsr_code}, ${c.deposit_date}) ${c.tds}`).join('; ')]), ['Total', tot('liability'), '', '', tot('on_time'), tot('late'), r2(rows.reduce((s, t) => s + Math.max(0, t.balance), 0)), '', '']]);
  const H = ['Months', 'TDS Liability', 'Due Date', 'Paid Date', 'Paid Amount within Due Date', 'Paid Amount After Due Date', 'Not Paid Yet', 'Status'];
  const right = new Set([1, 4, 5, 6]);
  return (
    <>
      <Toolbar><Btn kind="ghost" onClick={csv}>Export · CSV</Btn><PrintBtn /></Toolbar>
      <Panel title={`TDS Tracker — FY ${fy}`} note="Due Date = the 7th of the next month (30 April for March's TDS). Paid Date = the Date of Deposit of the challans matched to that month's transactions (Returns and Challans). Paid on or before the due date = Complied; after it = Non-Complied. A month paid partly in time and partly late shows both, each with its amount. Not Paid Yet is also Non-Complied once the due date has passed. Amounts in ₹.">
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', color: '#485570', fontSize: 13 }}>
            <thead><tr>{H.map((h, i) => <th key={h} scope="col" style={{ ...thBase, textAlign: right.has(i) ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.month}>
                  <th scope="row" style={{ ...S.td, fontWeight: 700, padding: '10px', textAlign: 'left', whiteSpace: 'nowrap' }}>{monthName(t.month)}{t.count ? <div style={{ ...S.small, fontWeight: 400 }}>{t.count} transaction(s)</div> : null}</th>
                  <td style={td()}>{t.fetched ? n2(t.liability) : <span style={{ color: C.faint }}>—</span>}{t.pending ? <div style={{ fontSize: 11, color: C.amber, whiteSpace: 'normal' }}>{t.pending} document(s) not read yet</div> : null}</td>
                  <td style={{ ...S.td, padding: '10px', whiteSpace: 'nowrap' }}>{dt(t.due)}</td>
                  <td style={{ ...S.td, padding: '10px' }}>
                    {!t.challans.length ? <span style={{ color: C.faint }}>—</span> : t.challans.map(c => (
                      <div key={c.id} style={{ whiteSpace: 'nowrap', marginBottom: 2 }}>
                        <HoverTip width={300} tip={<span style={{ display: 'grid', gap: 3 }}><b>Challan {c.challan_no}</b><span>BSR {c.bsr_code} · deposited {dt(c.deposit_date)}</span><span>TDS of {monthName(t.month)} paid on it: {n2(c.tds)} ({c.count} transaction(s))</span><span>{c.on_time ? `On or before the due date ${dt(t.due)} — Complied` : `After the due date ${dt(t.due)} — Non-Complied`}</span></span>}>
                          <span style={{ color: c.on_time ? C.green : C.red, fontWeight: 600 }}>{dt(c.deposit_date)}</span>
                        </HoverTip>
                        <span style={{ ...S.small, marginLeft: 6 }}>#{c.challan_no}</span>
                      </div>
                    ))}
                  </td>
                  <td style={td({ color: t.on_time ? C.green : undefined })}>{t.fetched ? n2(t.on_time) : '—'}</td>
                  <td style={td({ color: t.late ? C.red : undefined })}>{t.fetched ? n2(t.late) : '—'}</td>
                  <td style={td({ color: t.balance > 0.005 ? C.amber : undefined })}>{t.fetched ? n2(Math.max(0, t.balance)) : '—'}</td>
                  <td style={{ ...S.td, padding: '10px', minWidth: 190 }}><div style={{ display: 'flex', flexDirection: 'column', gap: 5, alignItems: 'flex-start' }}>{t.statuses.map(s => (
                    <div key={s.code}>
                      <Badge tone={STATUS_TONE[s.code]}>{s.label}{s.amount !== undefined ? ` ${n2(s.amount)}` : ''}</Badge>
                      {s.note && <div style={{ fontSize: 11, color: C.muted, marginTop: 1 }}>{s.note.replace(/(\d{4}-\d{2}-\d{2})/, d => dt(d))}</div>}
                    </div>
                  ))}</div></td>
                </tr>
              ))}
              <tr style={{ background: '#FAFAFE' }}>
                <th scope="row" style={{ ...S.td, fontWeight: 800, padding: '10px', textAlign: 'left' }}>Total</th>
                <td style={td({ fontWeight: 800 })}>{n2(tot('liability'))}</td><td style={S.td} /><td style={S.td} />
                <td style={td({ fontWeight: 800 })}>{n2(tot('on_time'))}</td><td style={td({ fontWeight: 800 })}>{n2(tot('late'))}</td>
                <td style={td({ fontWeight: 800 })}>{n2(r2(rows.reduce((s, t) => s + Math.max(0, t.balance), 0)))}</td><td style={S.td} />
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ── Report 4: TDS Comparison ─────────────────────────────────────────────────
function CompareReport({ fy, entity, entityId, sum, prevSum, sel, prev }) {
  const [open, setOpen] = useState(false);
  const [drill, setDrill] = useState('');                         // a section → its category-wise transactions
  const ready = (prev.fy === fy || prevSum) && (sel.fy === fy || prevSum);
  const sumOf = b => (b.fy === fy ? sum : prevSum);
  const a = ready ? figures(sumOf(prev), prev.months, null) : null;
  const b = ready ? figures(sumOf(sel), sel.months, null) : null;
  const none = !ready || a.missing.length === a.months || b.missing.length === b.months;
  const diff = ready ? r2(a.liability - b.liability) : 0;
  const secs = ready ? [...new Set([...sumOf(prev).sections, ...sumOf(sel).sections])].map(s => ({ s, a: figures(sumOf(prev), prev.months, s).liability, b: figures(sumOf(sel), sel.months, s).liability })) : [];
  const dl = `${prev.label} less ${sel.label}`;
  const csv = () => downloadCsv(`TDS_Comparison_${entity.short_code}_${prev.label}_${sel.label}.csv`, { Report: 'TDS Comparison Report', Company: `${entity.short_code} — ${entity.legal_name}`, Compare: `${sel.long} with the immediately previous ${prev.long}`, Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) },
    ['TDS', prev.label, sel.label, `Difference (${dl})`], [['TDS', a?.liability ?? '', b?.liability ?? '', diff], [], ['TDS Section', prev.label, sel.label, 'Amount (difference)'], ...secs.map(x => [x.s === '—' ? 'No section' : `TDS ${x.s}`, x.a, x.b, r2(x.a - x.b)]), ['Total', a?.liability ?? '', b?.liability ?? '', diff]]);
  return (
    <>
      <Toolbar><Btn kind="ghost" disabled={!ready} onClick={csv}>Export · CSV</Btn><PrintBtn /></Toolbar>
      <Panel title={`TDS Comparison Report — ${sel.long} vs ${prev.long}`} note={`TDS = the liability (TDS of the transactions Zoho booked in the period). Difference = ${dl}. Click the difference for the section-wise difference, then a section's amount for its transactions by vendor category.`}>
        {!ready ? <Empty>Loading FY {prev.fy}…</Empty> : (
          <div className="c2-scroll" style={{ overflow: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', color: '#485570', fontSize: 13, minWidth: 'min(620px, 100%)' }}>
              <thead><tr>{['', prev.label, sel.label, `Difference (${dl})`].map((h, i) => <th key={i} scope="col" style={{ ...thBase, textAlign: i ? 'right' : 'left', fontSize: 11 }}>{h}</th>)}</tr></thead>
              <tbody><tr>
                <th scope="row" style={{ ...S.td, fontWeight: 700, padding: '12px 10px', textAlign: 'left' }}>TDS</th>
                <td style={td({ padding: '12px 10px' })}><Amount f={a} k="liability" /></td>
                <td style={td({ padding: '12px 10px' })}><Amount f={b} k="liability" /></td>
                <td style={td({ padding: '12px 10px' })}>{none ? <span title={NOT_FETCHED} style={{ color: C.faint }}>—</span> : <Btn small kind="ghost" title="Section-wise difference" onClick={() => { setDrill(''); setOpen(true); }}><b>{diffText(diff)}</b> ↗</Btn>}</td>
              </tr></tbody>
            </table>
          </div>
        )}
      </Panel>
      {open && <Modal title={drill ? `TDS ${drill === '—' ? '(no section)' : drill} — transactions by vendor category` : `Section-wise difference — ${dl}`} width={drill ? 1180 : 640} onClose={() => setOpen(false)}>
        {!drill ? (
          <>
            <table style={{ width: '100%', borderCollapse: 'collapse', color: '#485570', fontSize: 13 }}>
              <thead><tr>{['TDS Section', prev.label, sel.label, 'Amount (difference)'].map((h, i) => <th key={h} scope="col" style={{ ...thBase, textAlign: i ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
              <tbody>
                {secs.map(x => (
                  <tr key={x.s}>
                    <th scope="row" style={{ ...S.td, fontWeight: 700, padding: '9px 10px', textAlign: 'left' }}>{x.s === '—' ? 'No section' : `TDS ${x.s}`}</th>
                    <td style={td()}>{n2(x.a)}</td><td style={td()}>{n2(x.b)}</td>
                    <td style={td()}>{Math.abs(x.a) < 0.005 && Math.abs(x.b) < 0.005 ? '0.00' : <Btn small kind="ghost" title="Transactions by vendor category" onClick={() => setDrill(x.s)}><b>{diffText(r2(x.a - x.b))}</b> ↗</Btn>}</td>
                  </tr>
                ))}
                <tr style={{ background: '#FAFAFE' }}>
                  <th scope="row" style={{ ...S.td, fontWeight: 800, padding: '9px 10px', textAlign: 'left' }}>Total</th>
                  <td style={td({ fontWeight: 800 })}>{n2(a.liability)}</td><td style={td({ fontWeight: 800 })}>{n2(b.liability)}</td><td style={td({ fontWeight: 800, paddingRight: 22 })}>{diffText(diff)}</td>
                </tr>
              </tbody>
            </table>
            <p style={{ ...S.small, marginBottom: 0 }}>Click a section's amount to see its transactions in both periods, by vendor category.</p>
          </>
        ) : <CategoryRows entityId={entityId} entity={entity} section={drill} prev={prev} sel={sel} onBack={() => setDrill('')} />}
      </Modal>}
    </>
  );
}

const CAT_HEAD = ['Period', 'Vendor Category', 'Bill Date', 'Bill No.', 'Vendor Name', 'Basic Amount', 'TDS Percentage', 'TDS Amount', 'Bill Amount'];
/** The transactions of one section in both periods, grouped by vendor category (bill's own category, else the vendor master's) */
function CategoryRows({ entityId, entity, section, prev, sel, onBack }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);                         // null = default (small lists open), else Set of open categories
  const monthsKey = [...prev.months, ...sel.months].join(',');    // a string, so a re-render of the page does not read again
  useEffect(() => {
    let live = true;
    setD(null); setErr('');
    api.tdswReportRows({ entity_id: entityId, months: monthsKey, section }).then(x => { if (live) setD(x); }).catch(e => { if (live) setErr(errMsg(e)); });
    return () => { live = false; };
  }, [entityId, section, monthsKey]);
  const groups = useMemo(() => {
    if (!d) return [];
    const inA = new Set(prev.months), inB = new Set(sel.months);
    const g = new Map();
    for (const r of d.rows) {
      const side = inA.has(r.month) ? 'a' : inB.has(r.month) ? 'b' : '';
      if (!side) continue;
      const cat = r.vendor_category || 'Uncategorized';
      const x = g.get(cat) || { cat, rows: [], a: 0, b: 0 };
      x.rows.push({ ...r, side }); x[side] = r2(x[side] + r.tds);
      g.set(cat, x);
    }
    const list = [...g.values()];
    for (const x of list) x.rows.sort((p, q) => (p.side < q.side ? -1 : p.side > q.side ? 1 : String(p.bill_date).localeCompare(String(q.bill_date)) || String(p.number).localeCompare(String(q.number), 'en', { numeric: true })));
    return list.sort((p, q) => Math.abs(q.a - q.b) - Math.abs(p.a - p.b) || p.cat.localeCompare(q.cat));
  }, [d, prev, sel]);
  if (err) return <><Btn small kind="ghost" onClick={onBack}>‹ Back to sections</Btn><Note tone="error" style={{ marginTop: 10 }}>{err}</Note></>;
  if (!d) return <><Btn small kind="ghost" onClick={onBack}>‹ Back to sections</Btn><Empty>Loading the transactions…</Empty></>;
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const isOpen = cat => (open ? open.has(cat) : total <= 60);
  const toggle = cat => setOpen(o => { const s = new Set(o || (total <= 60 ? groups.map(g => g.cat) : [])); if (s.has(cat)) s.delete(cat); else s.add(cat); return s; });
  const A = r2(groups.reduce((s, g) => s + g.a, 0)), B = r2(groups.reduce((s, g) => s + g.b, 0));
  // a bill with two TDS rates is two rows: its Bill Amount counts once in the totals
  const billSum = rows => { const seen = new Set(); let s = 0; for (const r of rows) { const k = `${r.kind}:${r.doc_id}`; if (r.bill_total === null || seen.has(k)) continue; seen.add(k); s += r.bill_total; } return r2(s); };
  const periodOf = r => (r.side === 'a' ? prev.label : sel.label);
  const csv = () => downloadCsv(`TDS_${section}_by_category_${entity.short_code}_${prev.label}_${sel.label}.csv`, { Report: 'TDS Comparison Report — transactions by vendor category', Company: `${entity.short_code} — ${entity.legal_name}`, Section: section, Periods: `${prev.long} and ${sel.long}`, 'Bill Amount': 'the document total as Zoho shows it (after TDS)', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) },
    [...CAT_HEAD, 'Type', 'Booked on'], groups.flatMap(g => g.rows.map(r => [periodOf(r), g.cat, r.bill_date, r.number, r.vendor_name, r.basic ?? '', r.rate ?? '', r.tds, r.bill_total ?? '', r.type, r.date])));
  return (
    <div>
      <div style={{ ...S.row, justifyContent: 'space-between', marginBottom: 10 }}>
        <Btn small kind="ghost" onClick={onBack}>‹ Back to sections</Btn>
        <span style={S.row}>
          <Btn small kind="ghost" onClick={() => setOpen(new Set(groups.map(g => g.cat)))}>Expand all</Btn>
          <Btn small kind="ghost" onClick={() => setOpen(new Set())}>Collapse all</Btn>
          <Btn small kind="ghost" disabled={!total} onClick={csv}>Export · CSV</Btn>
        </span>
      </div>
      <p style={{ ...S.muted, margin: '0 0 10px' }}>{prev.label}: <b>{n2(A)}</b> · {sel.label}: <b>{n2(B)}</b> · Difference ({prev.label} less {sel.label}): <b>{diffText(r2(A - B))}</b> · {total} transaction(s) in {groups.length} vendor categor{groups.length === 1 ? 'y' : 'ies'}</p>
      {d.missing.length > 0 && <Notice>Not fetched from Zoho Books yet: {d.missing.map(monthName).join(', ')}.</Notice>}
      {d.bill_total_missing > 0 && <Notice>{d.bill_total_missing} document(s) show no Bill Amount: they were read before this report existed. A normal <b>Fetch from Zoho Books</b> in Workings for these months fills it in (and the bill's own vendor category), without reading every document again.</Notice>}
      <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: '62vh' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', color: '#485570', fontSize: 12.5 }}>
          <thead><tr>{CAT_HEAD.map((h, i) => <th key={h} scope="col" style={{ ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, padding: '9px 8px', textAlign: i >= 5 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>
            {!groups.length && <tr><td colSpan={CAT_HEAD.length} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.2rem' }}>No transactions of this section in these periods.</td></tr>}
            {groups.map(g => (
              <React.Fragment key={g.cat}>
                <tr style={{ background: '#F4F2FD' }}>
                  <td colSpan={5} style={{ ...S.td, padding: '8px' }}>
                    <button type="button" aria-expanded={isOpen(g.cat)} onClick={() => toggle(g.cat)} style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit', fontWeight: 700, color: '#3D3393', padding: 0, textAlign: 'left' }}>
                      {isOpen(g.cat) ? '▾' : '▸'} {g.cat} <span style={{ fontWeight: 400, color: C.muted }}>· {g.rows.length} transaction(s) · {prev.label} {n2(g.a)} · {sel.label} {n2(g.b)}</span>
                    </button>
                  </td>
                  <td colSpan={2} style={{ ...S.td, ...S.num, padding: '8px', color: C.muted }}>Difference</td>
                  <td style={{ ...S.td, ...S.num, padding: '8px', fontWeight: 700 }}>{diffText(r2(g.a - g.b))}</td>
                  <td style={{ ...S.td, ...S.num, padding: '8px', color: C.muted }}>{n2(billSum(g.rows))}</td>
                </tr>
                {isOpen(g.cat) && g.rows.map(r => (
                  <tr key={r.key}>
                    <td style={{ ...S.td, padding: '7px 8px', whiteSpace: 'nowrap' }}><Badge tone={r.side === 'a' ? 'grey' : 'lav'}>{periodOf(r)}</Badge></td>
                    <td style={{ ...S.td, padding: '7px 8px', color: C.muted }}>{g.cat}</td>
                    <td style={{ ...S.td, padding: '7px 8px', whiteSpace: 'nowrap' }}>{dt(r.bill_date)}{r.bill_date !== r.date ? <div style={S.small}>booked {dt(r.date)}</div> : null}</td>
                    <td style={{ ...S.td, padding: '7px 8px' }}>{r.number}{r.kind !== 'bill' ? <div style={S.small}>{r.type}</div> : null}</td>
                    <td style={{ ...S.td, padding: '7px 8px' }}>{r.vendor_name || '—'}</td>
                    <td style={{ ...S.td, ...S.num, padding: '7px 8px' }}>{r.basic === null ? '—' : n2(r.basic)}</td>
                    <td style={{ ...S.td, ...S.num, padding: '7px 8px' }}>{r.rate === null ? '—' : pct(r.rate)}</td>
                    <td style={{ ...S.td, ...S.num, padding: '7px 8px', fontWeight: 600 }}>{n2(r.tds)}</td>
                    <td style={{ ...S.td, ...S.num, padding: '7px 8px' }}>{r.bill_total === null ? '—' : n2(r.bill_total)}</td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ ...S.small, marginBottom: 0 }}>Vendor Category = the bill's own Vendor Category in Zoho, else the vendor's (as in the Vendor Category report). Bill Amount = the document's total as Zoho shows it (after TDS is deducted); a bill with two TDS rates is listed once per rate and its Bill Amount counts once in a category's total. Vendor credits are negative.</p>
    </div>
  );
}

// ── Report 5: Challans ───────────────────────────────────────────────────────
function ChallansReport({ fy, entity, entityId }) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    setList(null); setErr('');
    api.tdswChallans({ entity_id: entityId, fy }).then(x => { if (live) setList(x.challans || []); }).catch(e => { if (live) setErr(errMsg(e)); });
    return () => { live = false; };
  }, [entityId, fy]);
  if (err) return <Note tone="error">{err}</Note>;
  if (!list) return <Empty>Loading the challans…</Empty>;
  const active = list.filter(c => c.status === 'active').sort((a, b) => String(a.deposit_date).localeCompare(String(b.deposit_date)) || String(a.challan_no).localeCompare(String(b.challan_no), 'en', { numeric: true }));
  const cancelled = list.length - active.length;
  const isInt = c => c.kind === 'interest' || c.interest_only;
  const excessOf = c => (isInt(c) ? Math.max(0, r2(c.difference || 0)) : Math.max(0, r2(c.excess || 0)));
  const kindText = c => (isInt(c) ? 'Interest' : c.kind === 'tds_and_interest' ? 'TDS + interest' : 'TDS');
  const totA = r2(active.reduce((s, c) => s + c.amount, 0)), totE = r2(active.reduce((s, c) => s + excessOf(c), 0));
  const csv = () => downloadCsv(`Challans_Report_${entity.short_code}_${fy}.csv`, { Report: 'Challans Report', Company: `${entity.short_code} — ${entity.legal_name}`, 'Financial year': fy, 'Excess Amount': 'TDS challans: Challan Amount − TDS − interest − TDS adjusted later against it (what is left). Interest challans: Challan Amount − interest.', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) },
    ['Sr. No.', 'Challan Date', 'Challan Number', 'Challan Amount', 'Excess Amount', 'BSR Code', 'Type', 'TDS paid', 'Interest paid', 'Transactions'],
    [...active.map((c, i) => [i + 1, c.deposit_date, c.challan_no, c.amount, excessOf(c), c.bsr_code, kindText(c), c.tds_paid ?? c.selected_total ?? 0, c.interest_total || 0, c.transactions]), ['', 'Total', '', totA, totE, '', '', '', '', '']]);
  return (
    <>
      <Toolbar><Btn kind="ghost" disabled={!active.length} onClick={csv}>Export · CSV</Btn><PrintBtn /></Toolbar>
      <Panel title={`Challans Report — FY ${fy}`} note={`Active challans recorded in Returns and Challans, by Challan Date.${cancelled ? ` ${cancelled} cancelled challan(s) are not shown.` : ''} Excess Amount = what is left of the challan after the TDS and interest it paid, and after TDS adjusted later against its excess (hover for the working). Amounts in ₹.`}>
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', color: '#485570', fontSize: 13 }}>
            <thead><tr>{['Sr. No.', 'Challan Date', 'Challan Number', 'Challan Amount', 'Excess Amount'].map((h, i) => <th key={h} scope="col" style={{ ...thBase, textAlign: i >= 3 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
            <tbody>
              {!active.length && <tr><td colSpan={5} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.4rem' }}>No challans recorded for FY {fy} yet — record them in Returns and Challans.</td></tr>}
              {active.map((c, i) => {
                const ex = excessOf(c);
                const tip = isInt(c)
                  ? <span style={{ display: 'grid', gap: 3 }}><b>Interest challan</b><span>Challan Amount {n2(c.amount)} − interest {n2(c.interest_total || 0)} = {n2(r2(c.amount - (c.interest_total || 0)))}</span><span>An interest challan's excess cannot pay TDS.</span></span>
                  : <span style={{ display: 'grid', gap: 3 }}><b>Excess working</b><span>Challan Amount {n2(c.amount)}</span><span>− TDS paid when recorded {n2(c.selected_total || 0)}</span>{c.interest_total ? <span>− interest {n2(c.interest_total)}</span> : null}{c.adjusted_total ? <span>− TDS adjusted later against its excess {n2(c.adjusted_total)}</span> : null}<span>= excess left <b>{n2(ex)}</b></span></span>;
                return (
                  <tr key={c.id}>
                    <td style={{ ...S.td, padding: '10px' }}>{i + 1}</td>
                    <td style={{ ...S.td, padding: '10px', whiteSpace: 'nowrap' }}>{dt(c.deposit_date)}</td>
                    <td style={{ ...S.td, padding: '10px' }}><b>{c.challan_no}</b><div style={S.small}>BSR {c.bsr_code} · {kindText(c)} · {c.transactions} transaction(s)</div></td>
                    <td style={td({ padding: '10px' })}>{n2(c.amount)}</td>
                    <td style={td({ padding: '10px', color: ex > 0.005 ? C.amber : undefined })}><HoverTip width={320} tip={tip}>{n2(ex)}</HoverTip></td>
                  </tr>
                );
              })}
              {active.length > 0 && <tr style={{ background: '#FAFAFE' }}>
                <td style={S.td} /><th scope="row" style={{ ...S.td, fontWeight: 800, padding: '10px', textAlign: 'left' }}>Total</th><td style={S.td} />
                <td style={td({ fontWeight: 800, padding: '10px' })}>{n2(totA)}</td><td style={td({ fontWeight: 800, padding: '10px' })}>{n2(totE)}</td>
              </tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ── The tab ───────────────────────────────────────────────────────────────────
export default function TdsReports({ org, params, onGotoSub }) {
  const fy = params.fy || '';
  const entityId = oneCompany(org, params);
  const entity = org.entities.find(e => e.id === entityId);
  const [f, setF] = useState(() => read('c2_tdsr', { rep: 'liability', ptype: 'month', cur: '', ctype: 'month', csel: '' }));
  useEffect(() => keep('c2_tdsr', f), [f]);
  const set = v => setF(x => ({ ...x, ...v }));
  const [sums, setSums] = useState({});
  const [reload, setReload] = useState(0);
  const today = todayLocal();
  const sk = y => `${entityId}|${y}|${reload}`;
  const sum = fy ? sums[sk(fy)] : null;
  const S0 = sum && sum.data;

  // the period chosen (reports 1 and 2: Current Period; report 4: the month / quarter / half year) and the one just before it
  const pick = (type, id) => { const list = [fullYear(fy), ...buckets(fy, type)]; return list.find(b => b.id === id) || autoPick(buckets(fy, type), S0, today); };
  const cur = fy && (f.rep === 'liability' || f.rep === 'section') ? pick(f.ptype, f.cur) : null;
  const sel = fy && f.rep === 'compare' ? (buckets(fy, f.ctype).find(b => b.id === f.csel) || autoPick(buckets(fy, f.ctype), S0, today)) : null;
  const ref = cur || sel;
  const prev = ref ? previousOf(ref, cur ? f.ptype : f.ctype) : null;
  const pfy = prev && prev.fy !== fy ? prev.fy : '';
  const need = useMemo(() => (!entityId || !fy || f.rep === 'challans' ? [] : [fy, ...(pfy ? [pfy] : [])]), [entityId, fy, f.rep, pfy]);
  useEffect(() => {
    for (const y of need) {
      const k = `${entityId}|${y}|${reload}`;
      if (sums[k]) continue;
      setSums(s => ({ ...s, [k]: { loading: true } }));
      api.tdswSummary({ entity_id: entityId, fy: y }).then(d => setSums(s => ({ ...s, [k]: { data: d } }))).catch(e => setSums(s => ({ ...s, [k]: { err: errMsg(e) } })));
    }
  }, [need, entityId, reload, sums]);
  const prevSum = pfy ? sums[sk(pfy)]?.data || null : null;

  const filters = (
    <Filters fy={fy} entity={entity} rep={f.rep} setRep={rep => set({ rep })}>
      {(f.rep === 'liability' || f.rep === 'section') && fy && <>
        <b>Period *</b>
        <Choice label="Period" items={PTYPES} value={f.ptype} onChange={ptype => set({ ptype, cur: '' })} />
        <b>Comparison</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ fontSize: 12, color: '#738097' }}>Current Period<div style={{ marginTop: 4 }}><PeriodSelect label="Current Period" options={[fullYear(fy), ...buckets(fy, f.ptype)]} value={cur.id} onChange={v => set({ cur: v })} /></div></label>
          <label style={{ fontSize: 12, color: '#738097' }}>Previous Period (automatic)<div style={{ ...S.input, width: 'min(260px, 100%)', marginTop: 4, background: '#F8F9FD' }}>{prev.long}</div></label>
        </div>
      </>}
      {f.rep === 'compare' && fy && <>
        <b>Compare *</b>
        <Choice label="Compare" items={CTYPES} value={f.ctype} onChange={ctype => set({ ctype, csel: '' })} />
        <b>Select {PICK_WORD[f.ctype]} *</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <PeriodSelect label={`Select ${PICK_WORD[f.ctype]}`} options={buckets(fy, f.ctype)} value={sel.id} onChange={v => set({ csel: v })} />
          <span style={{ fontSize: 12, color: '#738097' }}>compared with the immediately previous {PICK_WORD[f.ctype].toLowerCase()}: <b style={{ color: C.text }}>{prev.long}</b></span>
        </div>
      </>}
    </Filters>
  );

  if (!entityId || !fy) return <>{filters}<Note tone="info">Choose <b>one company</b> and the <b>financial year</b> in the filter bar above — the reports are made per company and year.</Note></>;
  if (f.rep === 'challans') return <>{filters}<ChallansReport fy={fy} entity={entity} entityId={entityId} /></>;
  if (!sum || sum.loading) return <>{filters}<Empty>Working out the figures for FY {fy}…</Empty></>;
  if (sum.err) return <>{filters}<Note tone="error">{sum.err}</Note></>;
  if (S0.demo) return <>{filters}<Note tone="info">The TDS reports are worked out from the TDS working read from Zoho Books, so they work in the <b>Live</b> space only.</Note></>;
  if (S0.no_mapping) return <>{filters}<Note tone="info">No TDS accounts are mapped for <b>{entity.short_code}</b> yet. Map them and fetch the months in <b>Workings</b> first — the reports are worked out from that working. {onGotoSub && <Btn small kind="ghost" onClick={() => onGotoSub('workings')}>Open Workings ↗</Btn>}</Note></>;
  const pErr = pfy && !prevSum && sums[sk(pfy)]?.err;
  return (
    <div>
      {filters}
      <div className="c2-noprint" style={{ ...S.row, justifyContent: 'flex-end', marginTop: -6, marginBottom: 8 }}>
        <Btn small kind="ghost" title="Read the working and the challans again" onClick={() => setReload(n => n + 1)}>↻ Refresh figures</Btn>
      </div>
      <Coverage sum={S0} today={today} onGotoSub={onGotoSub} />
      {pErr && <Note tone="error">FY {pfy} (for the previous period): {pErr}</Note>}
      {(f.rep === 'liability' || f.rep === 'section') && <LiabilityReport kind={f.rep} fy={fy} entity={entity} sum={S0} prevSum={prevSum} ptype={f.ptype} cur={cur} prev={prev} />}
      {f.rep === 'tracker' && <TrackerReport fy={fy} entity={entity} sum={S0} />}
      {f.rep === 'compare' && <CompareReport fy={fy} entity={entity} entityId={entityId} sum={S0} prevSum={prevSum} sel={sel} prev={prev} />}
    </div>
  );
}
