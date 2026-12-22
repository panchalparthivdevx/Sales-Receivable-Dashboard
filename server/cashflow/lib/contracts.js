/**
 * Management Cash Flow — client contracts per Zoho item, with dated changes (asked for on 10 Dec 2026).
 *
 * A client row (Zoho customer × branch) has one contract per Zoho item it is billed for (e.g. "Managed office Space" and "Facility
 * Management Services" on the same invoice). A contract keeps its terms as versions:
 *   { from: ''  → the terms from the beginning (the first entry, or a correction),
 *     from: date → the changed fields apply from that day; earlier days keep the earlier terms }
 * Each version holds only the fields it changes, so a change carries forward through later versions that leave that field alone.
 *
 * Monthly Billing of a month = the amount in force on each day of the month, inside the agreement period of that day, pro-rata by
 * days (rules of 5 Dec 2026), where the amount in force:
 *   - starts as the first Monthly Billing entered (the amount before the Escalation Date);
 *   - rises by Escalation % on the Escalation Date and on every anniversary of it, each time on the latest amount (compounding);
 *   - is replaced by a Monthly Billing changed from a date (the amount in force from that day — later escalations apply to it; an
 *     escalation falling on that same day is taken as included).
 * A month's own amount, set by hand, wins over all of this.
 */

'use strict';

const M = require('./months');

const TERMS = ['monthly_amount', 'agreement_start', 'agreement_end', 'lockin_end', 'escalation_date', 'escalation_pct', 'security_deposit'];
const MIN = '0001-01-01';
const r2 = x => { const v = Math.round((Number(x) || 0) * 100) / 100; return Object.is(v, -0) ? 0 : v; };
const num = x => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const blank = v => v === '' || v === null || v === undefined;
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const amt = v => (blank(v) ? null : num(v));

// ── Dates ────────────────────────────────────────────────────────────────────
const DAY = 86400e3;
const dayMs = d => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const isoOf = ms => new Date(ms).toISOString().slice(0, 10);
const nextDay = d => isoOf(dayMs(d) + DAY);
const prevDay = d => isoOf(dayMs(d) - DAY);
const daysIn = (a, b) => Math.round((dayMs(b) - dayMs(a)) / DAY) + 1;     // a..b inclusive
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** The same day n years later (29 Feb → 28 Feb in a common year) */
function addYears(d, n) {
  const y = Number(d.slice(0, 4)) + n, md = d.slice(5);
  return md === '02-29' && !isLeap(y) ? `${y}-02-28` : `${y}-${md}`;
}
const isAnniversary = (esc, d) => d >= esc && addYears(esc, Number(d.slice(0, 4)) - Number(esc.slice(0, 4))) === d;
/** The first anniversary of esc (esc itself included) strictly after the day `after` */
function nextAnniversary(esc, after) {
  if (esc > after) return esc;
  let n = Number(after.slice(0, 4)) - Number(esc.slice(0, 4));
  let a = addYears(esc, n);
  while (a <= after) a = addYears(esc, ++n);
  return a;
}
/** Escalations in force on day d under one escalation date: 0 before it, 1 from it, one more on each anniversary */
function escalationsOn(d, esc) {
  if (!esc || d < esc) return 0;
  let n = Number(d.slice(0, 4)) - Number(esc.slice(0, 4));
  if (addYears(esc, n) > d) n--;
  return n + 1;
}

// ── Contracts of a client row ────────────────────────────────────────────────

/**
 * The contracts of a stored client row (removed ones left out). A row kept before 10 Dec 2026 has its terms on the row itself
 * (monthly_amount, agreement_start …, monthly_by_month): it reads as one contract without an item, id "c0", until it is saved again.
 */
function contractsOf(row) {
  if (!row) return [];
  if (Array.isArray(row.contracts)) return row.contracts.filter(c => c && !c.deleted);
  const fields = {}, src = {};
  for (const f of TERMS) if (!blank(row[f])) { fields[f] = row[f]; src[f] = (row.src && row.src[f]) || 'manual'; }
  const byMonth = row.monthly_by_month || {};
  if (!Object.keys(fields).length && !Object.keys(byMonth).length) return [];
  return [{ id: 'c0', item_id: '', item_name: '', legacy: true,
    versions: [{ from: '', fields, src, at: row.updated_at || row.created_at || '', by: row.updated_by || row.created_by || '', via: 'kept before items' }],
    by_month: { ...byMonth }, src_by_month: { ...((row.src && row.src.monthly_by_month) || {}) } }];
}
/** Moves a row kept the old way onto contracts (before it is saved again) */
function migrateRow(row) {
  if (Array.isArray(row.contracts)) return row;
  row.contracts = contractsOf(row).map(c => { const x = { ...c }; delete x.legacy; return x; });
  for (const f of TERMS) delete row[f];
  delete row.monthly_by_month;
  if (row.src) { for (const f of TERMS) delete row.src[f]; delete row.src.monthly_by_month; }
  return row;
}

const sorted = c => [...(c.versions || [])].sort((a, b) => (a.from || '').localeCompare(b.from || ''));
/** The terms in force on day d ('' = the first terms only) */
function termsAt(c, d) {
  const t = {};
  for (const v of sorted(c)) if (!v.from || (d && v.from <= d)) Object.assign(t, v.fields);
  for (const f of TERMS) if (!has(t, f)) t[f] = '';
  return t;
}
/** Whether a field has ever had a value in the contract (a change of it then needs its date, or "correction") */
const everSet = (c, f) => (c.versions || []).some(v => has(v.fields, f) && !blank(v.fields[f]));
/** The next dated change after day d, or null */
function nextChange(c, d) {
  const v = sorted(c).find(x => x.from && x.from > d);
  return v ? { from: v.from, fields: { ...v.fields } } : null;
}

/** Constant-amount stretches of a contract up to `until`: [{ from, to, rate (null = no amount), steps, terms }] */
function segments(c, until) {
  const vs = sorted(c);
  const terms = {};
  for (const v of vs) if (!v.from) Object.assign(terms, v.fields);
  const later = vs.filter(v => v.from);
  let rate = amt(terms.monthly_amount), steps = 0, cursor = MIN, vi = 0;
  const escOf = t => { const p = num(t.escalation_pct); return p > 0 && M.isDate(t.escalation_date) ? { date: t.escalation_date, pct: p } : null; };
  const segs = [];
  for (let guard = 0; guard < 5000; guard++) {
    const e = escOf(terms);
    const nextA = e ? nextAnniversary(e.date, cursor) : null;
    const nextV = vi < later.length ? later[vi].from : null;
    const t = [nextA, nextV].filter(Boolean).sort()[0] || null;
    if (!t || t > until) { segs.push({ from: cursor, to: until, rate, steps, terms: { ...terms } }); break; }
    segs.push({ from: cursor, to: prevDay(t), rate, steps, terms: { ...terms } });
    let reset = false;
    while (vi < later.length && later[vi].from === t) {           // changes of that day first: a typed amount is the amount in force
      const v = later[vi++];
      Object.assign(terms, v.fields);
      if (has(v.fields, 'monthly_amount')) { rate = amt(v.fields.monthly_amount); steps = 0; reset = true; }
    }
    const e2 = escOf(terms);
    if (!reset && e2 && rate !== null && isAnniversary(e2.date, t)) { rate *= 1 + e2.pct / 100; steps++; }
    cursor = t;
  }
  return segs;
}

/**
 * The Agreement Start / End Date of a stretch with none in force: the next one entered on the line (null: none, or cleared).
 * A date entered "from" a date — often its own (Agreement Start 01-Dec-26 from 01-Dec-26) — is the agreement's date all the same:
 * without this, the days before that change had no start date and were billed (asked 23 Dec 2026: EDME, Kashvi Soni, LINKMD).
 */
function boundAfter(vs, from, f) {
  for (const v of vs) if (v.from && v.from > from && has(v.fields, f)) return M.isDate(v.fields[f]) ? v.fields[f] : null;
  return null;
}

/**
 * Monthly Billing of a contract for month m. Takes a contract, or plain terms (read as the first terms).
 * → { amount, src: 'month' } (set by hand) | { amount, src: 'default', days, parts: [{from,to,days,rate,steps}], note } | null
 */
function contractMonth(cOrTerms, m) {
  const c = cOrTerms && Array.isArray(cOrTerms.versions) ? cOrTerms : { versions: [{ from: '', fields: cOrTerms || {} }] };
  const own = c.by_month && c.by_month[m];
  if (!blank(own)) return { amount: r2(own), src: 'month' };
  const first = M.monthStart(m), last = M.monthEnd(m), days = Number(last.slice(8));
  const vs = sorted(c);
  const parts = [], notes = new Set();
  let total = 0;
  for (const s of segments(c, last)) {
    if (s.to < first || s.rate === null) continue;
    const st = M.isDate(s.terms.agreement_start) ? s.terms.agreement_start : (boundAfter(vs, s.from, 'agreement_start') || MIN);
    const en = M.isDate(s.terms.agreement_end) ? s.terms.agreement_end : (boundAfter(vs, s.from, 'agreement_end') || last);
    const from = [first, s.from, st].sort().pop();
    const to = [last, s.to, en].sort()[0];
    if (from > to) continue;
    const n = daysIn(from, to);
    total += (s.rate * n) / days;
    const prev = parts[parts.length - 1];
    if (prev && prev.rate === r2(s.rate) && prev.steps === s.steps && nextDay(prev.to) === from) { prev.to = to; prev.days += n; }
    else parts.push({ from, to, days: n, rate: r2(s.rate), steps: s.steps });
    if (num(s.terms.escalation_pct) > 0 && !M.isDate(s.terms.escalation_date)) notes.add('Escalation % has no Escalation Date — not applied');
  }
  if (!parts.length) return null;
  return { amount: r2(total), src: 'default', days, parts, note: [...notes].join(' ') };
}

/**
 * Applies changed terms to a contract.
 *   fields      { field: value } (cleaned)        from   '' (from the beginning) or a date
 *   correction  true → the first terms are corrected (from the beginning) whatever was there
 *   guard       'manual' fields of the target version are not overwritten (an import) → listed as kept
 * A field that already had a value needs `from` or `correction` (else an error naming it).
 * → { changes: [{ field, from_value, to, effective }], kept: [field] }
 */
function applyTerms(c, fields, { from = '', correction = false, via = 'manual', by = '', at = new Date().toISOString(), guard = false } = {}) {
  const eff = correction ? '' : from;
  if (eff && !M.isDate(eff)) throw Object.assign(new Error('The effective date is not a date'), { status: 400 });
  const need = Object.keys(fields).filter(f => !eff && !correction && everSet(c, f) && String(termsAt(c, '')[f]) !== String(fields[f]));
  if (need.length && !guard) throw Object.assign(new Error(`Choose the date the change of ${need.map(f => LABEL[f] || f).join(', ')} takes effect from — or mark it a correction (from the beginning)`), { status: 400, needs_date: need });
  c.versions = c.versions || [];
  const saved = JSON.stringify(c.versions);
  try { return applyIn(c, fields, eff, { via, by, at, guard }); }
  catch (e) { c.versions = JSON.parse(saved); throw e; }                     // left exactly as it was
}
function applyIn(c, fields, eff, { via, by, at, guard }) {
  let v = c.versions.find(x => (x.from || '') === eff);
  const before = termsAt(c, eff || '');
  const changes = [], kept = [];
  for (const [f, val] of Object.entries(fields)) {
    if (!TERMS.includes(f)) continue;
    if (String(before[f]) === String(val)) continue;                       // already in force from that day
    if (v && guard && v.src && v.src[f] === 'manual' && String(v.fields[f]) !== String(val)) { kept.push(f); continue; }
    if (!v) { v = { from: eff, fields: {}, src: {}, at, by, via }; c.versions.push(v); }
    v.fields[f] = val; v.src = { ...(v.src || {}), [f]: via === 'manual' ? 'manual' : 'import' };
    v.at = at; v.by = by; v.via = via;
    changes.push({ field: f, from_value: blank(before[f]) ? null : before[f], to: val, effective: eff });
  }
  check(c);
  return { changes, kept };
}
/** Agreement end never before its start, in any stretch */
function check(c) {
  const days = ['', ...sorted(c).filter(v => v.from).map(v => v.from)];
  for (const d of days) {
    const t = termsAt(c, d);
    if (M.isDate(t.agreement_start) && M.isDate(t.agreement_end) && t.agreement_end < t.agreement_start) {
      throw Object.assign(new Error(`The agreement end date is before its start date${d ? ` (terms from ${d})` : ''}`), { status: 400 });
    }
  }
}

const LABEL = {
  monthly_amount: 'Monthly Billing/ Contract Amount/ Budgeted Amount', agreement_start: 'Agreement Start Date', agreement_end: 'Agreement End Date',
  lockin_end: 'Lock-in End Date', escalation_date: 'Escalation Date', escalation_pct: 'Escalation %', security_deposit: 'Client Sec. Deposit',
};

module.exports = {
  TERMS, LABEL, contractsOf, migrateRow, termsAt, everSet, nextChange, segments, contractMonth, applyTerms, check,
  escalationsOn, addYears, nextAnniversary, isAnniversary, nextDay, prevDay, daysIn,
};
