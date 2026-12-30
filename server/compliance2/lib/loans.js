/**
 * Loans → Add New Loans (19 Dec 2026): the register of every loan and borrowing facility of the group companies.
 *
 * Stores of a space (live and demo never share one) — the "tables" asked for, one document each:
 *   <sp>_loans             Loan Master        { counters: { '<entity id>|<FY>': last number }, loans: [loan] }
 *   <sp>_loan_lenders      Lender Master      { lenders: [{ id, name, created_* }] } — group-wide, one record per lender
 *   <sp>_loan_categories   Category Master    the categories ADDED by users (Bank, NBFC, NCD, ICD, Sale & Lease Back are built in)
 *   <sp>_loan_escrow       ESCROW details     { <loan id>: { active, holder, bank, account (encrypted), account_last4, ifsc, branch, past } }
 *   <sp>_loan_clients      Client mapping     { <loan id>: [{ id, branch, client, source, ref, monthly_revenue_paise, lockin_end, agreement_end }] }
 *   <sp>_loan_contacts     Contact persons    { <loan id>: [{ id, name, email, mobile, primary }] } — up to five, one primary
 *   <sp>_loan_hist_<id>    Change history of one loan, field by field (bank account numbers only masked)
 * Companies come from Companies & GSTINs; branches and clients from Management Cash Flow (read only, routes file loans.js). Every
 * change also goes to the module's hash-chained audit trail. Nothing is deleted (module rule): a loan ends Closed, Foreclosed or
 * Cancelled.
 *
 * Money is kept in paise (whole numbers, exact); rates per annum with up to four decimals; tenure also as months. Bank account
 * numbers are kept encrypted (AES-256-GCM; key from C2_FILE_KEY, else JWT_SECRET — the key used is recorded with the number) with
 * the last four characters in clear for the masked display.
 * Ready for later phases (EMI, schedules, several disbursements, rate revisions, part payments …): they hang off the loan id, and
 * `rate_history` already holds the rate in force from the start date, so revisions with effective dates add entries.
 */

'use strict';

const crypto = require('crypto');
const U = require('./util');
const LT = require('./loanTerms');

const KEYS = sp => ({ loans: `${sp}_loans`, lenders: `${sp}_loan_lenders`, categories: `${sp}_loan_categories`, escrow: `${sp}_loan_escrow`, clients: `${sp}_loan_clients`, contacts: `${sp}_loan_contacts` });
const histKey = (sp, id) => `${sp}_loan_hist_${id}`;
const EMPTY = { loans: () => ({ counters: {}, loans: [] }), lenders: () => ({ lenders: [] }), categories: () => ({ categories: [] }), escrow: () => ({}), clients: () => ({}), contacts: () => ({}) };

const BUILTIN_CATEGORIES = [['bank', 'Bank'], ['nbfc', 'NBFC'], ['ncd', 'NCD'], ['icd', 'ICD'], ['slb', 'Sale & Lease Back']];
const LOAN_TYPES = ['Secured', 'Unsecured'];
const RATE_TYPES = ['Fixed', 'Floating'];
const METHODS = { Reducing: 'Interest calculated on the outstanding principal amount', Fixed: 'Flat interest calculated on the original principal amount' };
const UNITS = ['Months', 'Years'];
const STATUSES = ['Draft', 'Active', 'Closed', 'Foreclosed', 'Cancelled'];
const ENDED = ['Closed', 'Foreclosed', 'Cancelled'];
const YES_NO = ['Yes', 'No'];
const TDS_MODES = ['Direct Debit', 'Reimbursement'];               // asked when TDS Applicable = Yes (30 Dec 2026)
const MAX_CONTACTS = 5, MAX_CLIENTS = 200, MAX_LENDERS = 2000, MAX_CATEGORIES = 100;
const MAX_PAISE = 1e14;                                      // ₹1,00,000 crore
const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
const INSTALMENT_DAYS = [...Array.from({ length: 31 }, (_, i) => [String(i + 1), ordinal(i + 1)]), ['last', 'Last Day of the Month']];
// Suggestions for "Bank Name" (the user may type any other): banks operating in India
const BANKS = ['Axis Bank', 'AU Small Finance Bank', 'Bandhan Bank', 'Bank of Baroda', 'Bank of India', 'Bank of Maharashtra', 'Canara Bank', 'Central Bank of India', 'Citibank',
  'City Union Bank', 'CSB Bank', 'DBS Bank India', 'DCB Bank', 'Equitas Small Finance Bank', 'Federal Bank', 'HDFC Bank', 'HSBC', 'ICICI Bank', 'IDBI Bank', 'IDFC FIRST Bank',
  'Indian Bank', 'Indian Overseas Bank', 'IndusInd Bank', 'Jammu & Kashmir Bank', 'Karnataka Bank', 'Karur Vysya Bank', 'Kotak Mahindra Bank', 'Punjab & Sind Bank',
  'Punjab National Bank', 'RBL Bank', 'South Indian Bank', 'Standard Chartered Bank', 'State Bank of India', 'Tamilnad Mercantile Bank', 'UCO Bank', 'Ujjivan Small Finance Bank',
  'Union Bank of India', 'Yes Bank'];

// ── Names: one record per lender / category, whatever the capitals, spaces or full stops ─────────────────────────
const tidy = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const nameKey = s => tidy(s).toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
const NAME_RE = /^[\p{L}\p{N} &()\-\u2013\u2014.,'/]+$/u;            // – and — too: names are often copied from letters and PDFs
function checkName(raw, what, max = 120) {
  const name = tidy(raw);
  if (name.length < 2 || name.length > max) throw U.httpError(400, `${what} must be 2–${max} characters`);
  if (!NAME_RE.test(name)) throw U.httpError(400, `${what} may hold letters, numbers, spaces and & ( ) - . , ' / only`);
  return name;
}

function categoriesOf(doc) {
  return [...BUILTIN_CATEGORIES.map(([id, name]) => ({ id, name, builtin: true })), ...((doc && doc.categories) || []).map(c => ({ id: c.id, name: c.name, builtin: false, created_by: c.created_by, created_at: c.created_at }))];
}
/** "+ Add New Category": a name nobody has used (any capitals / spacing) → the new category */
function addCategory(doc, raw, actor) {
  const name = checkName(raw, 'Category name', 60);
  const same = categoriesOf(doc).find(c => nameKey(c.name) === nameKey(name));
  if (same) throw U.httpError(409, `The category "${same.name}" already exists — choose it from the list`);
  if ((doc.categories || []).length >= MAX_CATEGORIES) throw U.httpError(400, `At most ${MAX_CATEGORIES} categories can be added`);
  const c = { id: U.uid('LC'), name, created_by: actor.name, created_by_id: actor.id, created_at: U.nowIso() };
  doc.categories = [...(doc.categories || []), c];
  return { id: c.id, name: c.name, builtin: false, created_by: c.created_by, created_at: c.created_at };
}
/** A new lender — or the one already kept under that name (any capitals / spacing): never a second record */
function addLender(doc, raw, actor) {
  const name = checkName(raw, 'Lender name', 120);
  const same = (doc.lenders || []).find(l => nameKey(l.name) === nameKey(name));
  if (same) return { lender: same, existed: true };
  if ((doc.lenders || []).length >= MAX_LENDERS) throw U.httpError(400, 'Too many lenders');
  const l = { id: U.uid('LL'), name, created_by: actor.name, created_by_id: actor.id, created_at: U.nowIso() };
  doc.lenders = [...(doc.lenders || []), l];
  return { lender: l, existed: false };
}

// ── Values ────────────────────────────────────────────────────────────────────────────────────────────────────────
const blank = v => v === undefined || v === null || String(v).trim() === '';
/** "4,50,00,000.50", "₹4,50,00,000", 45000000.5 → paise (exact); null when blank; undefined when not an amount */
function toPaise(v) {
  if (blank(v)) return null;
  const s = String(v).replace(/[₹,\s]/g, '');
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(s)) return undefined;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(`${f}00`.slice(0, 2));
  return p > MAX_PAISE ? undefined : p;
}
const rupees = p => (p === null || p === undefined ? null : p / 100);
const inr = p => (p === null || p === undefined ? '—' : `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: p % 100 ? 2 : 0 })}`);
/** ISO date or DD/MM/YYYY → ISO; '' when blank; undefined when not a date */
function toDate(v) {
  if (blank(v)) return '';
  const s = String(v).trim();
  if (U.isDate(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return undefined;
  const iso = U.ymd(+m[3], +m[2], +m[1]);
  return U.isDate(iso) ? iso : undefined;
}
const dmy = iso => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
const instalmentLabel = d => (d === 'last' ? 'Last day of every month' : d ? `${ordinal(Number(d))} of every month` : '—');
/** The instalment date of a month: the chosen day, or the month's last day when the month is shorter (subject to the agreement) */
function instalmentOn(y, m, day) {
  const last = U.daysInMonth(y, m);
  return U.ymd(y, m, day === 'last' ? last : Math.min(Number(day), last));
}
/** End Date suggested by Start Date + tenure: the day before the same date `months` later (01/04/2026 + 60 → 31/03/2031) */
function suggestEnd(start, months) {
  if (!U.isDate(start) || !Number.isInteger(months) || months < 1) return '';
  const y = +start.slice(0, 4), m = +start.slice(5, 7), d = +start.slice(8, 10);
  const [ty, tm] = U.addMonths(y, m, months);
  let ann;
  if (d <= U.daysInMonth(ty, tm)) ann = U.ymd(ty, tm, d);
  else { const [ny, nm] = U.addMonths(ty, tm, 1); ann = U.ymd(ny, nm, 1); }       // 31 Jan + 1 month → 1 Mar, so it ends 28/29 Feb
  return U.addDays(ann, -1);
}
const tenureText = (value, unit, months) => (value === null || value === undefined || !unit ? '—' : `${value} ${value === 1 ? unit.replace(/s$/, '') : unit}${unit === 'Years' ? ` (${months} months)` : ''}`);
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
/** Mobile number → "+91XXXXXXXXXX" (Indian) or "+<country><number>"; '' when blank; null when not a mobile number */
function toMobile(v) {
  let s = String(v ?? '').replace(/[\s\-().]/g, '');
  if (!s) return '';
  if (/^\+91\d{10}$/.test(s)) s = s.slice(3); else if (/^0091\d{10}$/.test(s)) s = s.slice(4); else if (/^91\d{10}$/.test(s)) s = s.slice(2); else if (/^0\d{10}$/.test(s)) s = s.slice(1);
  if (/^[6-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^\+[1-9]\d{7,14}$/.test(s) && !s.startsWith('+91')) return s;
  return null;
}
const mobileText = m => (m && m.startsWith('+91') && m.length === 13 ? `+91 ${m.slice(3, 8)} ${m.slice(8)}` : m || '');
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const cleanAccount = v => String(v ?? '').replace(/[\s-]/g, '').toUpperCase();
const ACCOUNT_RE = /^[A-Z0-9]{6,20}$/;
const mask = (last4, len) => (last4 ? `${'•'.repeat(Math.max(2, Math.min((len || 8) - 4, 8)))}${last4}` : '');

// ── Bank account numbers: encrypted at rest ───────────────────────────────────────────────────────────────────────
function keys(env) {
  const out = {};
  if (/^[0-9a-f]{64}$/i.test(env.C2_FILE_KEY || '')) out[1] = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(env.C2_FILE_KEY, 'hex'), 'compliance2', 'loan-bank-account', 32));
  if (env.JWT_SECRET) out[2] = Buffer.from(crypto.hkdfSync('sha256', env.JWT_SECRET, 'compliance2', 'loan-bank-account', 32));
  return out;
}
function seal(text, env = process.env) {
  const k = keys(env);
  const id = k[1] ? 1 : k[2] ? 2 : 0;
  if (!id) throw U.httpError(503, 'Bank account numbers cannot be kept yet: the encryption key C2_FILE_KEY is not set on the server');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k[id], iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return { k: id, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
/** A keyed fingerprint of an account number: tells "the number changed" in the history without keeping the number there */
function fingerprint(text, env = process.env) {
  const base = /^[0-9a-f]{64}$/i.test(env.C2_FILE_KEY || '') ? Buffer.from(env.C2_FILE_KEY, 'hex') : env.JWT_SECRET || 'loans';
  return crypto.createHmac('sha256', Buffer.from(crypto.hkdfSync('sha256', base, 'compliance2', 'loan-bank-account-fp', 32))).update(String(text)).digest('hex').slice(0, 16);
}
function open(box, env = process.env) {
  if (!box) return null;
  const key = keys(env)[box.k];
  if (!key) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
  } catch (_) { return null; }
}

// ── The form → stored values ──────────────────────────────────────────────────────────────────────────────────────
const FIELD = {
  entity_id: 'Company Name', lender_id: 'Lender Name', category_id: 'Type of Category', loan_type: 'Type of Loan', sanction: 'Sanction Amount', disbursed: 'Disbursed Amount',
  rate: 'Rate of Interest', rate_type: 'Type of Rate', interest_method: 'Method of Calculating Interest', tenure_value: 'Tenure', tenure_unit: 'Tenure unit', start_date: 'Start Date',
  end_date: 'End Date', instalment_day: 'Monthly Instalment Date', escrow: 'ESCROW Mechanism', tds_applicable: 'TDS Applicable', tds_mode: 'TDS Mode',
  'escrow.holder': 'Bank Account Holder Name', 'escrow.bank': 'Bank Name', 'escrow.account': 'Bank Account No.', 'escrow.ifsc': 'IFSC Code', 'escrow.branch': 'Bank Branch Name',
};
const str = (v, max) => tidy(v).slice(0, max);
/** A row's id as sent (rows keep their id across saves), or a new one — never the same id twice in one list */
const rowIds = prefix => { const used = new Set(); return v => { let id = /^[A-Za-z0-9_-]{1,40}$/.test(String(v || '')) ? String(v) : ''; if (!id || used.has(id)) id = U.uid(prefix); used.add(id); return id; }; };

/**
 * body: { loan: {…}, escrow: {…}, clients: [...], contacts: [...] } from the form. mode 'draft' (Save as Draft: only the company is
 * needed) or 'final' (Save Loan: every field marked * is). Formats are checked in both modes — a draft never keeps an impossible
 * value. ctx: { entityIds (companies allowed), lenders, categories, savedAccount (an active ESCROW account number is kept) }
 * → { loan, escrow (null = no active ESCROW details), clients, contacts, errors: { field: message }, warnings: [{ code, message, confirm? }] }
 */
function clean(body, { mode, entityIds, lenders, categories, savedAccount = false }) {
  const errors = {}, warnings = [];
  const final = mode === 'final';
  const L = (body && body.loan) || {};
  const err = (k, m) => { if (!errors[k]) errors[k] = m; };
  const need = (k, missing) => { if (final && missing) err(k, `${FIELD[k] || k} is required`); };
  const pick = (k, list) => { const v = tidy(L[k]); if (v && !list.includes(v)) err(k, `Choose the ${FIELD[k]}`); return list.includes(v) ? v : ''; };

  const loan = {};
  loan.entity_id = String(L.entity_id || '');
  if (!loan.entity_id) err('entity_id', 'Choose the company');
  else if (!entityIds.includes(loan.entity_id)) err('entity_id', 'Choose one of the companies in the list');
  loan.lender_id = String(L.lender_id || '');
  if (loan.lender_id && !lenders.some(l => l.id === loan.lender_id)) err('lender_id', 'Choose a lender from the list (or add it)');
  need('lender_id', !loan.lender_id);
  loan.category_id = String(L.category_id || '');
  if (loan.category_id && !categories.some(c => c.id === loan.category_id)) err('category_id', 'Choose a category from the list');
  need('category_id', !loan.category_id);
  loan.loan_type = pick('loan_type', LOAN_TYPES); need('loan_type', !loan.loan_type);

  for (const [k, out] of [['sanction', 'sanction_paise'], ['disbursed', 'disbursed_paise']]) {
    const p = toPaise(L[k]);
    if (p === undefined) err(k, `${FIELD[k]} must be an amount in rupees (up to two decimals)`);
    loan[out] = p === undefined ? null : p;
  }
  need('sanction', loan.sanction_paise === null);
  if (loan.sanction_paise === 0) err('sanction', 'Sanction Amount must be more than ₹0');
  need('disbursed', loan.disbursed_paise === null);
  if (loan.sanction_paise !== null && loan.disbursed_paise !== null && loan.disbursed_paise > loan.sanction_paise) {
    warnings.push({ code: 'over_disbursed', confirm: true, message: `Disbursed Amount (${inr(loan.disbursed_paise)}) is more than the Sanction Amount (${inr(loan.sanction_paise)}) by ${inr(loan.disbursed_paise - loan.sanction_paise)}` });
  }

  loan.rate_pct = null;
  if (!blank(L.rate)) {
    const s = String(L.rate).replace(/[%\s]/g, '');
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(s) || Number(s) > 100) err('rate', 'Rate of Interest must be a percentage per annum between 0 and 100 (up to four decimals)');
    else loan.rate_pct = Number(s);
  }
  need('rate', loan.rate_pct === null);
  loan.rate_type = pick('rate_type', RATE_TYPES); need('rate_type', !loan.rate_type);
  loan.interest_method = pick('interest_method', Object.keys(METHODS)); need('interest_method', !loan.interest_method);

  loan.tenure_value = null; loan.tenure_unit = ''; loan.tenure_months = null;
  if (!blank(L.tenure_value)) {
    const unit = tidy(L.tenure_unit) || 'Months';
    const s = String(L.tenure_value).trim();
    if (!UNITS.includes(unit)) err('tenure_unit', 'Choose Months or Years');
    else if (unit === 'Months') {
      if (!/^\d{1,3}$/.test(s) || +s < 1 || +s > 600) err('tenure_value', 'Tenure in months must be a whole number from 1 to 600');
      else Object.assign(loan, { tenure_value: +s, tenure_unit: unit, tenure_months: +s });
    } else if (!/^\d{1,2}(\.\d{1,2})?$/.test(s) || +s <= 0 || +s > 50) err('tenure_value', 'Tenure in years must be more than 0 and at most 50');
    else if (Math.abs(+s * 12 - Math.round(+s * 12)) > 1e-9) err('tenure_value', `${s} years is not a whole number of months — e.g. 2.5 years = 30 months`);
    else Object.assign(loan, { tenure_value: +s, tenure_unit: unit, tenure_months: Math.round(+s * 12) });
  }
  need('tenure_value', loan.tenure_months === null);

  for (const k of ['start_date', 'end_date']) {
    const d = toDate(L[k]);
    if (d === undefined) err(k, `${FIELD[k]} must be a date (DD/MM/YYYY)`);
    loan[k] = d || '';
    need(k, !loan[k]);
  }
  if (loan.start_date && loan.end_date && loan.end_date <= loan.start_date) err('end_date', 'End Date must be after the Start Date');
  const suggested = suggestEnd(loan.start_date, loan.tenure_months);
  if (suggested && loan.end_date && loan.end_date > loan.start_date && loan.end_date !== suggested) {
    warnings.push({ code: 'tenure_mismatch', message: `A tenure of ${loan.tenure_months} months from ${dmy(loan.start_date)} ends on ${dmy(suggested)}; the End Date entered is ${dmy(loan.end_date)}. Check it against the sanction letter / loan agreement.` });
  }

  // Repayment Terms & Frequency (22 Dec 2026, lib/loanTerms.js) replaces the single Monthly Instalment Date. A body without `repayment`
  // (an older screen or a script) keeps the Monthly Instalment Date exactly as before; with it, the Monthly Instalment Date follows the
  // terms (the day, when principal and interest fall due together every month — else none).
  if (L.repayment !== undefined) {
    const t = LT.clean(L.repayment, { final, loan, err });
    loan.repayment = t.repayment;
    warnings.push(...t.warnings);
    const leg = t.repayment.same === 'Yes' ? t.repayment.interest : null;
    loan.instalment_day = leg && leg.freq === 'monthly' && leg.day ? leg.day : '';
  } else {
    const day = tidy(L.instalment_day);
    loan.instalment_day = '';
    if (day) { if (!INSTALMENT_DAYS.some(([v]) => v === day)) err('instalment_day', 'Choose the Monthly Instalment Date'); else loan.instalment_day = day === 'last' ? 'last' : Number(day); }
    need('instalment_day', !loan.instalment_day);
  }
  loan.escrow = pick('escrow', YES_NO); need('escrow', !loan.escrow);

  // TDS Applicable (30 Dec 2026): Yes asks how the TDS is handled — Direct Debit or Reimbursement; with No (or not chosen) no mode is
  // kept. A body without the field (an older screen still open, a script, the demo seed) leaves the loan's saved answer as it is:
  // nothing is required or cleared then, so a loan saved from an old screen never loses its TDS answer.
  if (L.tds_applicable !== undefined) {
    const tds = tidy(L.tds_applicable), how = tidy(L.tds_mode);
    if (tds && !YES_NO.includes(tds)) err('tds_applicable', 'TDS Applicable must be Yes or No');
    loan.tds_applicable = YES_NO.includes(tds) ? tds : '';
    need('tds_applicable', !loan.tds_applicable);
    loan.tds_mode = '';
    if (loan.tds_applicable === 'Yes') {
      if (how && !TDS_MODES.includes(how)) err('tds_mode', 'Choose Direct Debit or Reimbursement');
      loan.tds_mode = TDS_MODES.includes(how) ? how : '';
      need('tds_mode', !loan.tds_mode);
    }
  }

  // ESCROW details only with ESCROW Mechanism = Yes; with No (or not chosen) nothing is kept as active bank account details
  let escrow = null;
  if (loan.escrow === 'Yes') {
    const E = (body && body.escrow) || {};
    escrow = { holder: str(E.holder, 150), bank: str(E.bank, 120), ifsc: tidy(E.ifsc).toUpperCase(), branch: str(E.branch, 120), account: null, keep: false };
    for (const [k, min] of [['holder', 2], ['bank', 2], ['branch', 2]]) if (escrow[k] && escrow[k].length < min) err(`escrow.${k}`, `${FIELD[`escrow.${k}`]} is too short`);
    if (escrow.holder && !NAME_RE.test(escrow.holder)) err('escrow.holder', 'Bank Account Holder Name may hold letters, numbers, spaces and & ( ) - . , \' / only');
    if (escrow.ifsc && !IFSC_RE.test(escrow.ifsc)) err('escrow.ifsc', 'IFSC Code must be 11 characters: 4 letters, 0, then 6 letters or numbers (e.g. HDFC0001234)');
    const acc = cleanAccount(E.account);
    if (acc) { if (!ACCOUNT_RE.test(acc)) err('escrow.account', 'Bank Account No. must be 6–20 letters or numbers (leading zeros are kept)'); else escrow.account = acc; }
    else if (E.account_keep && savedAccount) escrow.keep = true;
    for (const k of ['holder', 'bank', 'ifsc', 'branch']) need(`escrow.${k}`, !escrow[k]);
    need('escrow.account', !escrow.account && !escrow.keep);
  }

  // Client mapping (optional — a general corporate loan has none)
  const clients = [];
  const rawClients = Array.isArray(body && body.clients) ? body.clients : [];
  if (rawClients.length > MAX_CLIENTS) err('clients', `At most ${MAX_CLIENTS} clients can be mapped to one loan`);
  const seenClient = new Map();
  const clientId = rowIds('LCM');
  rawClients.slice(0, MAX_CLIENTS).forEach((r, i) => {
    const row = {
      id: clientId(r && r.id), branch: str(r && r.branch, 120), client: str(r && r.client, 200), source: r && r.source === 'cashflow' ? 'cashflow' : 'manual', ref: str(r && r.ref, 160),
      monthly_revenue_paise: null, lockin_end: '', agreement_end: '',
    };
    if (!row.branch) err(`clients.${i}.branch`, 'Branch Name is required');
    if (!row.client) err(`clients.${i}.client`, 'Client Name is required');
    const p = toPaise(r && r.monthly_revenue);
    if (p === undefined) err(`clients.${i}.monthly_revenue`, 'Monthly revenue must be an amount in rupees'); else row.monthly_revenue_paise = p;
    for (const k of ['lockin_end', 'agreement_end']) { const d = toDate(r && r[k]); if (d === undefined) err(`clients.${i}.${k}`, 'Enter a date (DD/MM/YYYY)'); else row[k] = d; }
    if (r && r.fetched && typeof r.fetched === 'object') {
      const f = {}; const fp = toPaise(r.fetched.monthly_revenue); if (fp !== undefined) f.monthly_revenue_paise = fp;
      for (const k of ['lockin_end', 'agreement_end']) { const d = toDate(r.fetched[k]); if (d !== undefined) f[k] = d; }
      row.fetched = f;
    }
    const key = `${nameKey(row.branch)}|${nameKey(row.client)}|${row.agreement_end}`;
    if (row.branch && row.client && seenClient.has(key)) err(`clients.${i}.client`, `${row.client} (${row.branch}) is already mapped to this loan for the same agreement — row ${seenClient.get(key) + 1}`);
    else seenClient.set(key, i);
    clients.push(row);
  });

  // Lender contact persons: rows left completely blank are skipped
  const contacts = [];
  const rawContacts = (Array.isArray(body && body.contacts) ? body.contacts : []).filter(r => r && !(blank(r.name) && blank(r.email) && blank(r.mobile)));
  if (rawContacts.length > MAX_CONTACTS) err('contacts', `At most ${MAX_CONTACTS} contact persons can be kept for a loan`);
  const seen = { name: new Map(), email: new Map(), mobile: new Map() };
  const contactId = rowIds('LCP');
  rawContacts.slice(0, MAX_CONTACTS).forEach((r, i) => {
    const c = { id: contactId(r.id), name: str(r.name, 120), email: tidy(r.email).toLowerCase(), mobile: '', primary: r.primary === true };
    if (c.name.length < 2) err(`contacts.${i}.name`, 'Contact Person Name is required');
    else if (!NAME_RE.test(c.name)) err(`contacts.${i}.name`, 'The name may hold letters, numbers, spaces and & ( ) - . , \' / only');
    if (c.email && (c.email.length > 254 || !EMAIL_RE.test(c.email))) err(`contacts.${i}.email`, 'Enter a valid Mail ID (name@company.com)');
    const m = toMobile(r.mobile);
    if (m === null) err(`contacts.${i}.mobile`, 'Enter a valid mobile number: 10 digits (Indian, +91 optional) or + country code and number'); else c.mobile = m;
    if (final && !c.email && !c.mobile && !errors[`contacts.${i}.email`] && !errors[`contacts.${i}.mobile`]) err(`contacts.${i}.email`, 'Give the Mail ID or the Mobile No.');
    for (const [k, v] of [['name', nameKey(c.name)], ['email', c.email], ['mobile', c.mobile]]) {
      if (!v) continue;
      if (seen[k].has(v)) err(`contacts.${i}.${k}`, `The same ${k === 'name' ? 'contact person' : k === 'email' ? 'Mail ID' : 'mobile number'} is already in row ${seen[k].get(v) + 1}`);
      else seen[k].set(v, i);
    }
    contacts.push(c);
  });
  const primaries = contacts.filter(c => c.primary).length;
  if (primaries > 1) err('contacts', 'Mark only one contact person as the Primary Contact');
  if (contacts.length && !primaries) contacts[0].primary = true;

  return { loan, escrow, clients, contacts, errors, warnings };
}

// ── Loan ID: <company short code>/LN/<FY of registration>/<number> — numbers are never given twice ────────────────────
function nextLoanNo(doc, entity, fy) {
  const k = `${entity.id}|${fy}`;
  doc.counters = doc.counters || {};
  let n = doc.counters[k] || 0;
  const taken = new Set((doc.loans || []).flatMap(l => [l.loan_no, ...(l.former_nos || [])]));
  let no;
  do { n += 1; no = `${entity.short_code || 'CO'}/LN/${fy}/${String(n).padStart(3, '0')}`; } while (taken.has(no));
  doc.counters[k] = n;
  return no;
}

// ── Status ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a loan may move to from its status (Draft becomes Active only through Save Loan, which checks every field) */
function movesOf(loan) {
  if (loan.status === 'Draft') return ['Cancelled'];
  if (loan.status === 'Active') return ['Closed', 'Foreclosed', 'Cancelled'];
  if (ENDED.includes(loan.status)) return [loan.status_before_end === 'Draft' ? 'Draft' : 'Active'];          // re-open
  return [];
}
function changeStatus(loan, to, { reason, date, today, actor }) {
  if (!STATUSES.includes(to)) throw U.httpError(400, 'Choose the status');
  if (!movesOf(loan).includes(to)) throw U.httpError(400, `A ${loan.status} loan cannot be marked ${to}${to === 'Active' && loan.status === 'Draft' ? ' — complete it and click Save Loan' : ''}`);
  const why = tidy(reason);
  if (why.length < 5) throw U.httpError(400, 'Give the reason / remarks (at least 5 characters)');
  let on = '';
  if (['Closed', 'Foreclosed'].includes(to)) {
    on = toDate(date);
    if (!on) throw U.httpError(400, `Give the date the loan was ${to.toLowerCase()} (DD/MM/YYYY)`);
    if (on > today) throw U.httpError(400, 'That date is in the future');
    if (loan.start_date && on < loan.start_date) throw U.httpError(400, 'That date is before the loan\'s Start Date');
  }
  const from = loan.status;
  if (ENDED.includes(to)) loan.status_before_end = from;
  loan.status = to;
  loan.closed_on = on || '';
  if (!ENDED.includes(to)) delete loan.status_before_end;
  loan.status_log = [...(loan.status_log || []), { from, to, at: U.nowIso(), by: actor.name, by_id: actor.id, reason: why.slice(0, 500), date: on }];
  return { from, to, on };
}

// ── Views ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Informational warnings for management review: the client's lock-in / agreement against the loan's End Date */
function risksOf(row, loanEnd) {
  const out = [];
  if (row.lockin_end && loanEnd && row.lockin_end < loanEnd) out.push({ code: 'lockin_before_loan_end', text: `Lock-in ends ${dmy(row.lockin_end)}, before the loan ends (${dmy(loanEnd)})` });
  if (row.agreement_end && loanEnd && row.agreement_end < loanEnd) out.push({ code: 'agreement_before_loan_end', text: `Agreement ends ${dmy(row.agreement_end)}, before the loan ends (${dmy(loanEnd)})` });
  if (row.lockin_end && row.agreement_end && row.lockin_end > row.agreement_end) out.push({ code: 'lockin_after_agreement', text: `Lock-in (${dmy(row.lockin_end)}) ends after the agreement (${dmy(row.agreement_end)})` });
  return out;
}
function clientTotals(rows) {
  const monthly = rows.reduce((a, r) => a + (r.monthly_revenue_paise || 0), 0);
  return { clients: rows.length, branches: new Set(rows.map(r => nameKey(r.branch)).filter(Boolean)).size, monthly_paise: monthly, annual_paise: monthly * 12, monthly: rupees(monthly), annual: rupees(monthly * 12) };
}
const computed = loan => {
  const suggested = suggestEnd(loan.start_date, loan.tenure_months);
  return {
    undisbursed_paise: loan.sanction_paise !== null && loan.disbursed_paise !== null ? loan.sanction_paise - loan.disbursed_paise : null,
    tenure_text: tenureText(loan.tenure_value, loan.tenure_unit, loan.tenure_months), suggested_end: suggested,
    tenure_mismatch: !!(suggested && loan.end_date && loan.end_date !== suggested), instalment_text: instalmentLabel(loan.instalment_day),
  };
};
function escrowView(e) {
  if (!e || !e.active) return null;
  return { holder: e.holder, bank: e.bank, ifsc: e.ifsc, branch: e.branch, has_account: !!e.account, account_masked: mask(e.account_last4, e.account_len), updated_at: e.updated_at || '', updated_by: e.updated_by || '' };
}
/** names: { entity: id → {legal_name, short_code}, lender: id → name, category: id → name } */
function rowOf(loan, { names, escrow, clients, contacts, review, firstGuess, firstAssumed }) {
  const c = computed(loan);
  const T = LT.repaymentOf(loan);
  const rv = LT.view(T, loan, { first: firstGuess || '', review: review || [], assumed: firstAssumed });
  const cl = clients || [];
  const e = names.entity[loan.entity_id] || {};
  return {
    id: loan.id, loan_no: loan.loan_no, former_nos: loan.former_nos || [], status: loan.status, entity_id: loan.entity_id, company: e.legal_name || '(company not found)', company_code: e.short_code || '',
    lender_id: loan.lender_id, lender: names.lender[loan.lender_id] || '', category_id: loan.category_id, category: names.category[loan.category_id] || '', loan_type: loan.loan_type,
    sanction: rupees(loan.sanction_paise), disbursed: rupees(loan.disbursed_paise), undisbursed: rupees(c.undisbursed_paise), rate: loan.rate_pct, rate_type: loan.rate_type,
    interest_method: loan.interest_method, tenure_value: loan.tenure_value, tenure_unit: loan.tenure_unit, tenure_months: loan.tenure_months, tenure_text: c.tenure_text,
    start_date: loan.start_date, end_date: loan.end_date, suggested_end: c.suggested_end, tenure_mismatch: c.tenure_mismatch, instalment_day: loan.instalment_day === '' ? '' : String(loan.instalment_day), instalment_text: c.instalment_text,
    repayment: { same: rv.same, migrated: rv.migrated, interest_text: rv.interest_text, principal_text: rv.principal_text, review: rv.review },
    escrow: loan.escrow, escrow_active: !!(escrow && escrow.active), tds_applicable: loan.tds_applicable || '', tds_mode: loan.tds_applicable === 'Yes' ? loan.tds_mode || '' : '', clients_count: cl.length, client_risks: cl.filter(r => risksOf(r, loan.end_date).length).length,
    contacts_count: (contacts || []).length, primary_contact: ((contacts || []).find(x => x.primary) || {}).name || '',
    closed_on: loan.closed_on || '', created_by: loan.created_by, created_at: loan.created_at, modified_by: loan.modified_by, modified_at: loan.modified_at, rev: loan.rev,
  };
}
function fullOf(loan, parts) {
  const row = rowOf(loan, parts);
  const clients = (parts.clients || []).map(r => ({ id: r.id, branch: r.branch, client: r.client, source: r.source, ref: r.ref || '', monthly_revenue: rupees(r.monthly_revenue_paise), lockin_end: r.lockin_end, agreement_end: r.agreement_end,
    fetched: r.fetched ? { monthly_revenue: rupees(r.fetched.monthly_revenue_paise ?? null), lockin_end: r.fetched.lockin_end || '', agreement_end: r.fetched.agreement_end || '' } : null, risks: risksOf(r, loan.end_date) }));
  return {
    ...row, repayment_terms: LT.view(LT.repaymentOf(loan), loan, { first: parts.firstGuess || '', review: parts.review || [], assumed: parts.firstAssumed }), escrow_details: escrowView(parts.escrow), clients, client_totals: clientTotals(parts.clients || []), contacts: (parts.contacts || []).map(c => ({ ...c, mobile_text: mobileText(c.mobile) })),
    status_log: loan.status_log || [], rate_history: loan.rate_history || [], moves: movesOf(loan), created_by_id: loan.created_by_id,
  };
}

// ── Change history: what changed, field by field — bank account numbers masked, never in clear ─────────────────────
const SNAP_FIELDS = [
  ['company', 'Company Name', 'general'], ['lender', 'Lender Name', 'general'], ['category', 'Type of Category', 'general'], ['loan_type', 'Type of Loan', 'general'],
  ['sanction', 'Sanction Amount', 'financial'], ['disbursed', 'Disbursed Amount', 'financial'], ['rate', 'Rate of Interest', 'financial'], ['rate_type', 'Type of Rate', 'financial'],
  ['interest_method', 'Method of Calculating Interest', 'financial'], ['tenure', 'Tenure', 'financial'], ['start_date', 'Start Date', 'financial'], ['end_date', 'End Date', 'financial'],
  ['instalment', 'Monthly Instalment Date', 'financial'], ['escrow', 'ESCROW Mechanism', 'banking'], ['escrow_holder', 'ESCROW · Bank Account Holder Name', 'banking'],
  ['escrow_bank', 'ESCROW · Bank Name', 'banking'], ['escrow_account', 'ESCROW · Bank Account No.', 'banking'], ['escrow_ifsc', 'ESCROW · IFSC Code', 'banking'],
  ['escrow_branch', 'ESCROW · Bank Branch Name', 'banking'], ['status', 'Status', 'general'],
  ['repayment_same', 'Principal and Interest EMI Dates the Same?', 'financial'], ['interest_terms', 'Interest Repayment', 'financial'], ['principal_terms', 'Principal Repayment', 'financial'],
  ['tds_applicable', 'TDS Applicable', 'financial'], ['tds_mode', 'TDS Mode', 'financial'],
];
function snapshot(loan, { names, escrow, clients, contacts }) {
  const e = escrow && escrow.active ? escrow : null;
  const ent = names.entity[loan.entity_id] || {};
  return {
    fields: {
      company: ent.legal_name || loan.entity_id || '', lender: names.lender[loan.lender_id] || '', category: names.category[loan.category_id] || '', loan_type: loan.loan_type || '',
      sanction: loan.sanction_paise === null ? '' : inr(loan.sanction_paise), disbursed: loan.disbursed_paise === null ? '' : inr(loan.disbursed_paise),
      rate: loan.rate_pct === null ? '' : `${loan.rate_pct}% p.a.`, rate_type: loan.rate_type || '', interest_method: loan.interest_method || '',
      tenure: loan.tenure_months ? tenureText(loan.tenure_value, loan.tenure_unit, loan.tenure_months) : '', start_date: loan.start_date ? dmy(loan.start_date) : '', end_date: loan.end_date ? dmy(loan.end_date) : '',
      instalment: loan.instalment_day ? instalmentLabel(loan.instalment_day) : '', escrow: loan.escrow || '',
      tds_applicable: loan.tds_applicable || '', tds_mode: loan.tds_applicable === 'Yes' ? loan.tds_mode || '' : '',
      escrow_holder: e ? e.holder : '', escrow_bank: e ? e.bank : '', escrow_account: e && e.account_last4 ? mask(e.account_last4, e.account_len) : '', escrow_ifsc: e ? e.ifsc : '', escrow_branch: e ? e.branch : '',
      status: loan.status,
      ...(t => ({ repayment_same: t.same, interest_terms: t.interest, principal_terms: t.principal }))(LT.snapText(LT.repaymentOf(loan))),
    },
    // the account number's own fingerprint, so a change of number with the same last four digits still shows (the history never holds it)
    account_tag: e && e.account ? e.account_fp || '' : '',
    clients: Object.fromEntries((clients || []).map(r => [r.id, { what: `${r.client} (${r.branch})`, 'Monthly revenue': r.monthly_revenue_paise === null ? '' : inr(r.monthly_revenue_paise), 'Lock-in end date': r.lockin_end ? dmy(r.lockin_end) : '', 'Agreement end date': r.agreement_end ? dmy(r.agreement_end) : '', Branch: r.branch, Client: r.client }])),
    contacts: Object.fromEntries((contacts || []).map(c => [c.id, { what: c.name, Name: c.name, 'Mail ID': c.email, 'Mobile No.': mobileText(c.mobile), Primary: c.primary ? 'Yes' : 'No' }])),
  };
}
function diff(before, after) {
  const out = [];
  for (const [k, label, kind] of SNAP_FIELDS) {
    const a = before ? before.fields[k] : '', b = after.fields[k];
    if (k === 'escrow_account' && before && a === b && before.account_tag !== after.account_tag && b) { out.push({ section: 'loan', field: k, label, kind, from: a, to: `${b} (a different number)` }); continue; }
    if ((a || '') !== (b || '')) out.push({ section: 'loan', field: k, label, kind, from: a || '', to: b || '' });
  }
  for (const [sec, title, kind] of [['clients', 'Client', 'general'], ['contacts', 'Contact person', 'general']]) {
    const A = before ? before[sec] : {}, B = after[sec];
    for (const [id, r] of Object.entries(B)) {
      const o = A[id];
      if (!o) { out.push({ section: sec, field: id, label: `${title} added`, kind, from: '', to: Object.entries(r).filter(([f, v]) => f !== 'what' && v).map(([f, v]) => `${f}: ${v}`).join(' · ') }); continue; }
      for (const [f, v] of Object.entries(r)) if (f !== 'what' && (o[f] || '') !== (v || '')) out.push({ section: sec, field: `${id}.${f}`, label: `${title} ${r.what} · ${f}`, kind: sec === 'clients' && f === 'Monthly revenue' ? 'financial' : kind, from: o[f] || '', to: v || '' });
    }
    for (const [id, o] of Object.entries(A)) if (!B[id]) out.push({ section: sec, field: id, label: `${title} removed`, kind, from: o.what, to: '' });
  }
  return out;
}

module.exports = {
  KEYS, histKey, EMPTY, BUILTIN_CATEGORIES, LOAN_TYPES, RATE_TYPES, METHODS, UNITS, STATUSES, ENDED, YES_NO, TDS_MODES, INSTALMENT_DAYS, MAX_CONTACTS, MAX_CLIENTS, BANKS, FIELD,
  tidy, nameKey, checkName, categoriesOf, addCategory, addLender, toPaise, rupees, inr, toDate, dmy, ordinal, instalmentLabel, instalmentOn, suggestEnd, tenureText, toMobile, mobileText,
  IFSC_RE, cleanAccount, mask, seal, open, fingerprint, clean, nextLoanNo, movesOf, changeStatus, risksOf, clientTotals, computed, escrowView, rowOf, fullOf, snapshot, diff,
};
