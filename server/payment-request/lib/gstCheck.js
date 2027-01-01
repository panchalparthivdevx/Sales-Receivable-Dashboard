/**
 * Payment Request — vendor GST registration and return-filing checks.
 *
 * LIVE VERIFICATION IS NOT AVAILABLE. The dashboard has no GST Suvidha Provider (GSP) connection (checked 1 Jan 2027; see
 * server/gstr2b/DESIGN.md §4.3), and the GST portal's "Search Taxpayer" page is protected by a CAPTCHA, which this module does
 * not bypass. So a person with the "Record vendor GST verification" right looks the vendor up on the portal and records what it
 * shows, with a screenshot or PDF as evidence; the date and the verifier are stored. Nothing is ever marked compliant without
 * such a record. lib/gstProvider.js is where a GSP connection would plug in.
 *
 * Registration: a recorded check counts for settings.gst_registration_valid_days (default 30). Only "Active" passes.
 * Returns: from the vendor's registration date (or the later month set in Settings) up to today, the system lists every return
 * whose statutory due date (or extended due date from Settings) has passed, for the vendor's taxpayer type and filing frequency:
 *   Regular, monthly    GSTR-1 by the 11th and GSTR-3B by the 20th of the next month
 *   Regular, quarterly  (QRMP) GSTR-1 by the 13th and GSTR-3B by the 22nd (category X states) / 24th (category Y) of the month after the quarter
 *   Composition         CMP-08 by the 18th of the month after the quarter; GSTR-4 by 30 April after the year (30 June from FY 2024-25)
 * A return is Filed when the recorded check says so; Pending when the check found it unfiled; "Not verified" when it fell due
 * after the check, or lies before the months the check covered — then the result is "Verification Incomplete" and the request
 * cannot pass. The due-date rules are data the Accounts team should confirm; extensions are entered in Settings.
 */

'use strict';

const N = require('../../gstr2b/lib/normalize');
const { daysBetween, todayIST, s } = require('./util');

// QRMP GSTR-3B: the 22nd for these states / UTs (category X), the 24th for all others (category Y) — CGST rule 61(5) proviso
const CATEGORY_X = new Set(['22', '23', '24', '25', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37']);

const REG_STATUSES = ['Active', 'Cancelled', 'Suspended', 'Inactive', 'Invalid GSTIN', 'GSTIN Not Available', 'Verification Failed'];
const TAXPAYER_TYPES = ['Regular', 'Composition', 'SEZ Unit', 'SEZ Developer', 'Input Service Distributor', 'Casual Taxable Person', 'Non-Resident Taxable Person', 'Tax Deductor / Collector', 'UN Body / Embassy', 'OIDAR'];

const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const addMonths = (p, n) => { const y = +p.slice(0, 4), m = +p.slice(5, 7) - 1 + n; return ym(y + Math.floor(m / 12), (((m % 12) + 12) % 12) + 1); };
const nextMonthDay = (p, day) => `${addMonths(p, 1)}-${String(day).padStart(2, '0')}`;
const isQuarterEnd = p => [3, 6, 9, 12].includes(+p.slice(5, 7));
const quarterEnd = p => { const m = +p.slice(5, 7); return ym(+p.slice(0, 4), m + ((3 - (m % 3)) % 3)); };
const fyOfPeriod = p => { const y = +p.slice(0, 4), m = +p.slice(5, 7); const st = m >= 4 ? y : y - 1; return `${st}-${String((st + 1) % 100).padStart(2, '0')}`; };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = p => `${MONTHS[+p.slice(5, 7) - 1]} ${p.slice(0, 4)}`;
const quarterLabel = p => { const e = +p.slice(5, 7); return `${MONTHS[e - 3].slice(0, 3)}–${MONTHS[e - 1].slice(0, 3)} ${p.slice(0, 4)}`; };

/** Filing frequency in force for a month: segments [{ from: 'YYYY-MM', freq: 'monthly' | 'quarterly' }] sorted by from */
function freqAt(segments, p) {
  let f = 'monthly';
  for (const sg of [...(segments || [])].sort((a, b) => a.from.localeCompare(b.from))) if (sg.from <= p) f = sg.freq;
  return f;
}

function extended(ext, type, period, stateCode, due) {
  const hit = (ext || []).find(e => e.return_type === type && e.period === period && (!e.states || !e.states.length || e.states.includes(stateCode)));
  return hit ? { due: hit.due, note: hit.note || 'Extended due date' } : { due, note: '' };
}

/**
 * Every return of the vendor from `start` (YYYY-MM) whose due date is before `today`:
 * [{ key, return_type, period, label, fy, frequency, due, due_note }]
 */
function schedule({ type, segments, stateCode, start, today = todayIST(), extensions = [] }) {
  const out = [];
  if (!start || !/^\d{4}-\d{2}$/.test(start)) return out;
  const cur = today.slice(0, 7);
  const push = (rt, period, freq, due, label) => {
    const e = extended(extensions, rt, period, stateCode, due);
    if (e.due < today) out.push({ key: `${rt}|${period}`, return_type: rt, period, label, fy: fyOfPeriod(period), frequency: freq, due: e.due, due_note: e.note });
  };
  if (type === 'Regular') {
    for (let p = start; p <= cur; p = addMonths(p, 1)) {
      const f = freqAt(segments, p);
      if (f === 'monthly') { push('GSTR-1', p, 'Monthly', nextMonthDay(p, 11), monthLabel(p)); push('GSTR-3B', p, 'Monthly', nextMonthDay(p, 20), monthLabel(p)); }
      else if (isQuarterEnd(p)) {
        push('GSTR-1', p, 'Quarterly (QRMP)', nextMonthDay(p, 13), quarterLabel(p));
        push('GSTR-3B', p, 'Quarterly (QRMP)', nextMonthDay(p, CATEGORY_X.has(stateCode) ? 22 : 24), quarterLabel(p));
      }
    }
  } else if (type === 'Composition') {
    for (let p = quarterEnd(start); p <= cur; p = addMonths(p, 3)) push('CMP-08', p, 'Quarterly', nextMonthDay(p, 18), quarterLabel(p));
    const firstFyEnd = +start.slice(5, 7) >= 4 ? +start.slice(0, 4) + 1 : +start.slice(0, 4);
    for (let y = firstFyEnd; ym(y, 3) <= cur; y++) {
      const fy = `${y - 1}-${String(y % 100).padStart(2, '0')}`;
      push('GSTR-4', ym(y, 3), 'Annual', y - 1 >= 2024 ? `${y}-06-30` : `${y}-04-30`, `FY ${fy}`);
    }
  }
  return out.sort((a, b) => a.period.localeCompare(b.period) || a.return_type.localeCompare(b.return_type));
}

const RETURN_TYPES_OF = { Regular: ['GSTR-1', 'GSTR-3B'], Composition: ['CMP-08', 'GSTR-4'] };

/** Registration check → { result: 'pass' | 'fail' | 'pending', code, text, status, record, age_days } */
function evalRegistration(gstin, rec, settings, today = todayIST()) {
  const g = N.normGstin(gstin);
  if (!g) return { result: 'fail', code: 'not_available', status: 'GSTIN Not Available', text: 'The vendor has no GSTIN in Zoho Books — payment is blocked until this is clarified.' };
  const info = N.gstinInfo(g);
  if (!info.valid) return { result: 'fail', code: 'invalid', status: 'Invalid GSTIN', text: `${g} is not a valid GSTIN (${!info.format_ok ? 'wrong format' : !info.checksum_ok ? 'check digit does not match' : 'unknown state code'}).` };
  if (!rec) return { result: 'pending', code: 'not_verified', status: 'Not verified', text: 'The vendor\'s GST registration has not been verified yet.' };
  const age = daysBetween(rec.verified_at, today);
  const valid = settings.gst_registration_valid_days || 30;
  if (rec.status === 'Verification Failed') return { result: 'pending', code: 'failed', status: 'Verification Failed', text: `The last verification (${rec.verified_at.slice(0, 10)}) failed — verify again.`, record: rec, age_days: age };
  if (age > valid) return { result: 'pending', code: 'expired', status: `${rec.status} (check expired)`, text: `Last verified ${age} days ago (checks count for ${valid} days) — verify again.`, record: rec, age_days: age };
  if (rec.status === 'Active') return { result: 'pass', code: 'active', status: 'Active', text: 'Active', record: rec, age_days: age };
  return { result: 'fail', code: String(rec.status || '').toLowerCase().replace(/\s+/g, '_'), status: rec.status, text: `GST registration is ${rec.status}${rec.cancel_date ? ` (cancelled on ${rec.cancel_date})` : ''}.`, record: rec, age_days: age };
}

/**
 * Return-filing check → { result, code, text, rows, by_type: { 'GSTR-1': {result, text, pending: [..]} … } }
 * reg = the registration record (registration date and taxpayer type come from it); rec = the return-filing record.
 */
function evalReturns(gstin, reg, rec, settings, today = todayIST()) {
  const g = N.normGstin(gstin);
  const none = (code, text, result = 'pending') => ({ result, code, text, rows: [], by_type: {} });
  if (!g || !N.gstinInfo(g).valid) return none('no_gstin', 'Return filing cannot be checked without a valid GSTIN.', 'fail');
  if (!reg || !reg.reg_date || !reg.taxpayer_type) return none('need_registration', 'Record the registration check first — the registration date and taxpayer type decide which returns are due.');
  const type = reg.taxpayer_type;
  if (!RETURN_TYPES_OF[type]) {
    if (rec && rec.declared_all_filed && daysBetween(rec.verified_at, today) <= 31) return { result: 'pass', code: 'declared', text: `${type}: all applicable returns recorded as filed on ${rec.verified_at.slice(0, 10)} by ${rec.verified_by?.name || 'the verifier'}.`, rows: [], by_type: {} };
    return none('manual_type', `${type}: the due-date calendar covers Regular and Composition taxpayers only — record the check with the "all applicable returns filed" declaration and evidence (valid 31 days).`);
  }
  const regMonth = reg.reg_date.slice(0, 7);
  const start = settings.returns_check_from && settings.returns_check_from > regMonth ? settings.returns_check_from : regMonth;
  const due = schedule({ type, segments: (rec && rec.segments) || [], stateCode: g.slice(0, 2), start, today, extensions: settings.due_date_extensions });
  if (!rec) return { result: 'pending', code: 'not_verified', text: 'Return filing has not been verified yet.', rows: due.map(d => ({ ...d, status: 'Not verified', filed_on: '' })), by_type: summarize(due.map(d => ({ ...d, status: 'Not verified' })), type) };
  const verifiedOn = rec.verified_at.slice(0, 10);
  const rows = due.map(d => {
    const e = (rec.entries || {})[d.key];
    let status;
    if (rec.check_from && d.period < rec.check_from) status = 'Not verified';
    else if (e && e.status === 'filed') status = 'Filed';
    else if (!e && (rec.upto || {})[d.return_type] && d.period <= rec.upto[d.return_type]) status = 'Filed';
    else if (d.due >= verifiedOn) status = 'Not verified';               // fell due after the check: nobody has looked yet
    else status = 'Pending';
    return { ...d, status, filed_on: (e && e.date) || '' };
  });
  const by_type = summarize(rows, type);
  const pend = rows.filter(r => r.status === 'Pending'), nv = rows.filter(r => r.status === 'Not verified');
  if (pend.length) return { result: 'fail', code: 'pending', text: `${pend.length} return(s) pending: ${pend.slice(0, 6).map(r => `${r.return_type} ${r.label}`).join(', ')}${pend.length > 6 ? '…' : ''}`, rows, by_type };
  if (nv.length) return { result: 'pending', code: 'incomplete', text: `Verification Incomplete — ${nv.length} due return(s) not covered by the last check (${verifiedOn}): ${nv.slice(0, 4).map(r => `${r.return_type} ${r.label}`).join(', ')}${nv.length > 4 ? '…' : ''}`, rows, by_type };
  return { result: 'pass', code: 'filed', text: 'All applicable returns filed', rows, by_type };
}

function summarize(rows, type) {
  const out = {};
  for (const t of RETURN_TYPES_OF[type] || []) {
    const mine = rows.filter(r => r.return_type === t);
    const pend = mine.filter(r => r.status === 'Pending'), nv = mine.filter(r => r.status === 'Not verified');
    out[t] = pend.length ? { result: 'fail', text: `${pend.length} return(s) pending`, pending: pend.map(r => r.label) }
      : nv.length ? { result: 'pending', text: `Verification Incomplete (${nv.length} not verified)`, pending: [] }
        : { result: 'pass', text: mine.length ? 'All applicable returns filed' : 'No return due yet', pending: [] };
  }
  return out;
}

/** A registration record from the form, checked (throws a message) */
function cleanRegistration(body) {
  const status = s(body.status);
  if (!REG_STATUSES.includes(status)) throw Object.assign(new Error('Choose the registration status shown on the GST portal'), { status: 400 });
  const date = v => { const x = s(v).trim(); if (x && !/^\d{4}-\d{2}-\d{2}$/.test(x)) throw Object.assign(new Error('Dates must be real dates'), { status: 400 }); return x; };
  const type = s(body.taxpayer_type);
  if (status === 'Active' && !TAXPAYER_TYPES.includes(type)) throw Object.assign(new Error('Choose the taxpayer type shown on the GST portal'), { status: 400 });
  if (status === 'Active' && !date(body.reg_date)) throw Object.assign(new Error('Enter the effective date of registration shown on the GST portal'), { status: 400 });
  if (status === 'Cancelled' && !date(body.cancel_date)) throw Object.assign(new Error('Enter the cancellation date shown on the GST portal'), { status: 400 });
  return {
    status, legal_name: s(body.legal_name).slice(0, 200), trade_name: s(body.trade_name).slice(0, 200), reg_date: date(body.reg_date), taxpayer_type: type,
    cancel_date: date(body.cancel_date), remarks: s(body.remarks).slice(0, 1000),
  };
}

/** A return-filing record from the form, checked */
function cleanReturns(body, reg) {
  const bad = m => Object.assign(new Error(m), { status: 400 });
  const per = v => { const x = s(v).trim(); if (x && !/^\d{4}-(0[1-9]|1[0-2])$/.test(x)) throw bad('Periods must be months (YYYY-MM)'); return x; };
  const segments = (Array.isArray(body.segments) ? body.segments : []).map(sg => ({ from: per(sg.from), freq: sg.freq === 'quarterly' ? 'quarterly' : 'monthly' })).filter(sg => sg.from);
  for (const sg of segments) if (sg.freq === 'quarterly' && ![1, 4, 7, 10].includes(+sg.from.slice(5, 7))) throw bad('A quarterly (QRMP) period must start in January, April, July or October');
  const upto = {};
  for (const t of ['GSTR-1', 'GSTR-3B', 'CMP-08', 'GSTR-4']) { const v = per((body.upto || {})[t]); if (v) upto[t] = v; }
  const entries = {};
  for (const [k, e] of Object.entries(body.entries || {})) {
    if (!/^(GSTR-1|GSTR-3B|CMP-08|GSTR-4)\|\d{4}-\d{2}$/.test(k)) continue;
    if (!['filed', 'pending'].includes(e && e.status)) continue;
    const d = s(e.date).trim();
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('Filing dates must be real dates');
    entries[k] = { status: e.status, date: e.status === 'filed' ? d : '' };
  }
  const check_from = per(body.check_from);
  if (!reg || !reg.taxpayer_type) throw bad('Record the registration check first');
  if (RETURN_TYPES_OF[reg.taxpayer_type] && !Object.keys(upto).length && !Object.keys(entries).length) throw bad('Enter the last return period filed for each return, or mark the returns one by one');
  return { segments, upto, entries, check_from, declared_all_filed: body.declared_all_filed === true, remarks: s(body.remarks).slice(0, 1000) };
}

/** The latest supplier filing the GSTR-2B statements show for a GSTIN (GSTR-1 / IFF period and date) — a hint, never a clearance */
function hintsFrom2b(docs, gstin) {
  let best = null;
  for (const { doc } of docs) for (const r of doc.rows || []) for (const p of r.p || []) {
    if (p.gstin !== gstin || !p.filing_date) continue;
    if (!best || p.filing_date > best.filing_date) best = { filing_period: p.filing_period || '', filing_date: p.filing_date, recipient_gstin: r.recipient_gstin };
  }
  return best;
}

module.exports = { REG_STATUSES, TAXPAYER_TYPES, CATEGORY_X, RETURN_TYPES_OF, schedule, evalRegistration, evalReturns, cleanRegistration, cleanReturns, hintsFrom2b, freqAt, monthLabel, quarterLabel };
