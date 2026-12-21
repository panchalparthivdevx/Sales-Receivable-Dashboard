/**
 * Loans → a loan → Fixed Deposit (21 Dec 2026): the fixed deposits a lender asks the company to keep against a loan — one loan may have
 * several — with the FD's bank account. Lien (Yes / No) is kept apart from the FD's own status, so a released lien never closes an
 * active FD.
 *
 * Store <sp>_loan_fds = { <loan id>: { applicable: 'Yes' | 'No' | '', rev, updated_at, updated_by, fds: [fd] } }
 *   fd = { id, fd_no, amount_paise, date, rate_pct, tenure_value, tenure_unit, maturity_date, maturity_paise, payout, lien, auto_renewal, remarks, status,
 *          status_date, bank: { source, holder, bank, account (encrypted — lib/loans.js seal), account_last4, account_len, account_fp, ifsc, branch },
 *          created_*, modified_*, status_log: [...] }
 * Amounts in paise; the bank account number encrypted like the ESCROW account (shown masked; in full only to those who may change loans,
 * each time recorded in the audit trail). Nothing is deleted: an FD ends Matured, Renewed, Prematurely Withdrawn or Released.
 */

'use strict';

const U = require('./util');
const LN = require('./loans');

const KEY = sp => `${sp}_loan_fds`;
const EMPTY = () => ({});
const STATUSES = ['Active', 'Matured', 'Renewed', 'Prematurely Withdrawn', 'Released'];
const PAYOUTS = ['Monthly', 'Quarterly', 'Half-Yearly', 'Yearly', 'On Maturity'];
const UNITS = ['Days', 'Months', 'Years'];
const YES_NO = ['Yes', 'No'];
const MAX_FDS = 50;
const FIELD = {
  amount: 'Fixed Deposit Amount', date: 'Fixed Deposit Date', rate: 'Fixed Deposit Rate', fd_no: 'Fixed Deposit Number', tenure_value: 'Fixed Deposit Tenure', tenure_unit: 'Tenure unit',
  maturity_date: 'Fixed Deposit Maturity Date', maturity: 'Maturity Amount', payout: 'Interest Payout Frequency', lien: 'Lien Marked', auto_renewal: 'Auto Renewal', remarks: 'Remarks', status: 'Status',
  status_date: 'Status date', 'bank.holder': 'Bank Account Name', 'bank.bank': 'Bank Name', 'bank.account': 'Account No.', 'bank.ifsc': 'IFSC Code', 'bank.branch': 'Bank Branch',
};

/** Maturity date from the FD date and tenure (days added; months / years on the same day — a shorter month's last day) */
function maturityOf(date, value, unit) {
  if (!U.isDate(date) || !(value > 0)) return '';
  if (unit === 'Days') return U.addDays(date, value);
  const months = unit === 'Years' ? Math.round(value * 12) : value;
  const [y, m, d] = [+date.slice(0, 4), +date.slice(5, 7), +date.slice(8, 10)];
  const [ny, nm] = U.addMonths(y, m, months);
  return U.ymd(ny, nm, Math.min(d, U.daysInMonth(ny, nm)));
}
/**
 * A suggested maturity amount (the bank's own figure is what is kept): an FD paying interest out matures at its principal; a cumulative one
 * ("On Maturity") compounds quarterly, as Indian banks do — simple interest for less than six months.
 */
function suggestMaturity(amountPaise, rate, date, maturity, payout) {
  if (!amountPaise || rate === null || rate === undefined || !U.isDate(date) || !U.isDate(maturity) || maturity <= date) return null;
  if (payout !== 'On Maturity') return amountPaise;
  const days = U.daysBetween(date, maturity);
  if (days < 182) return Math.round(amountPaise * (1 + rate / 100 * days / 365));
  return Math.round(amountPaise * (1 + rate / 400) ** (4 * days / 365));
}

const FD_NO_RE = /^[A-Za-z0-9][A-Za-z0-9/\-_. ]{0,39}$/;
/**
 * body → { fd, bank, errors, warnings }. ctx: { loan, otherNos (FD numbers of the company, other FDs), savedAccount (the FD keeps its saved
 * number when none is typed), copied (bank details taken from the ESCROW / another recorded account, with its encrypted number) }
 */
function clean(body, ctx) {
  const B = body || {};
  const errors = {}, warnings = [];
  const err = (k, m) => { if (!errors[k]) errors[k] = m; };
  const fd = {};
  fd.amount_paise = LN.toPaise(B.amount);
  if (fd.amount_paise === undefined) err('amount', 'Fixed Deposit Amount must be an amount in rupees (up to two decimals)');
  else if (!fd.amount_paise) err('amount', 'Fixed Deposit Amount is required');
  fd.date = LN.toDate(B.date);
  if (!fd.date) err('date', 'Fixed Deposit Date is required (DD/MM/YYYY)');
  const rate = String(B.rate ?? '').replace(/[%\s]/g, '');
  if (!/^\d{1,2}(\.\d{1,4})?$/.test(rate) || Number(rate) > 30) err('rate', 'Fixed Deposit Rate must be a percentage per annum from 0 to 30 (up to four decimals)');
  fd.rate_pct = Number(rate) || 0;
  fd.fd_no = LN.tidy(B.fd_no).toUpperCase();
  if (!fd.fd_no) err('fd_no', 'Fixed Deposit Number is required');
  else if (!FD_NO_RE.test(fd.fd_no)) err('fd_no', 'Fixed Deposit Number may hold letters, numbers and / - _ . only (up to 40)');
  else if ((ctx.otherNos || []).some(n => n.no === fd.fd_no)) err('fd_no', `FD No. ${fd.fd_no} is already recorded (${ctx.otherNos.find(n => n.no === fd.fd_no).where})`);
  fd.tenure_unit = UNITS.includes(B.tenure_unit) ? B.tenure_unit : '';
  if (!fd.tenure_unit) err('tenure_unit', 'Choose Days, Months or Years');
  const tv = String(B.tenure_value ?? '').trim();
  fd.tenure_value = /^\d{1,4}$/.test(tv) ? Number(tv) : null;
  const maxT = { Days: 3650, Months: 120, Years: 10 }[fd.tenure_unit] || 3650;
  if (!fd.tenure_value || fd.tenure_value > maxT) err('tenure_value', `Fixed Deposit Tenure must be a whole number from 1 to ${maxT}${fd.tenure_unit ? ` ${fd.tenure_unit.toLowerCase()}` : ''}`);
  fd.maturity_date = LN.toDate(B.maturity_date);
  if (!fd.maturity_date) err('maturity_date', 'Fixed Deposit Maturity Date is required (DD/MM/YYYY)');
  else if (fd.date && fd.maturity_date <= fd.date) err('maturity_date', 'The Maturity Date must be after the Fixed Deposit Date');
  const expected = maturityOf(fd.date, fd.tenure_value, fd.tenure_unit);
  if (expected && fd.maturity_date && fd.maturity_date > fd.date && expected !== fd.maturity_date) warnings.push({ code: 'maturity_tenure', message: `A tenure of ${fd.tenure_value} ${fd.tenure_unit.toLowerCase()} from ${LN.dmy(fd.date)} ends on ${LN.dmy(expected)}; the Maturity Date entered is ${LN.dmy(fd.maturity_date)} — check it against the FD receipt` });
  fd.maturity_paise = LN.toPaise(B.maturity);
  if (fd.maturity_paise === undefined) err('maturity', 'Maturity Amount must be an amount in rupees');
  if (fd.maturity_paise && fd.amount_paise && fd.maturity_paise < fd.amount_paise) err('maturity', 'The Maturity Amount cannot be less than the Fixed Deposit Amount');
  fd.payout = PAYOUTS.includes(B.payout) ? B.payout : '';
  if (!fd.payout) err('payout', 'Choose the Interest Payout Frequency');
  for (const k of ['lien', 'auto_renewal']) { fd[k] = YES_NO.includes(B[k]) ? B[k] : ''; if (!fd[k]) err(k, `Choose ${FIELD[k]}: Yes or No`); }
  fd.remarks = String(B.remarks ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').trim().slice(0, 1000);
  fd.status = STATUSES.includes(B.status) ? B.status : 'Active';
  fd.status_date = '';
  if (fd.status !== 'Active') {
    fd.status_date = LN.toDate(B.status_date) || '';
    if (!fd.status_date) err('status_date', `Give the date the FD was ${fd.status.toLowerCase()} (DD/MM/YYYY)`);
    else if (fd.date && fd.status_date < fd.date) err('status_date', 'That date is before the Fixed Deposit Date');
    else if (ctx.today && fd.status_date > ctx.today) err('status_date', 'That date is in the future');
  }
  // bank account: typed, or copied from the ESCROW / an account already recorded for the company (its number stays encrypted)
  const K = B.bank || {};
  const bank = { source: ['manual', 'escrow', 'recorded'].includes(K.source) ? K.source : 'manual', holder: LN.tidy(K.holder).slice(0, 150), bank: LN.tidy(K.bank).slice(0, 120), ifsc: LN.tidy(K.ifsc).toUpperCase(), branch: LN.tidy(K.branch).slice(0, 120), account: null, keep: false, copied: null };
  if (!bank.bank || bank.bank.length < 2) err('bank.bank', 'Bank Name is required');
  if (bank.ifsc && !LN.IFSC_RE.test(bank.ifsc)) err('bank.ifsc', 'IFSC Code must be 11 characters: 4 letters, 0, then 6 letters or numbers (e.g. HDFC0001234)');
  const acc = LN.cleanAccount(K.account);
  if (acc) { if (!/^[A-Z0-9]{6,20}$/.test(acc)) err('bank.account', 'Account No. must be 6–20 letters or numbers (leading zeros are kept)'); else bank.account = acc; }
  else if (ctx.copied) bank.copied = ctx.copied;
  else if (K.account_keep && ctx.savedAccount) bank.keep = true;
  // warnings for the loan
  if (ctx.loan && ctx.loan.end_date && fd.maturity_date && fd.status === 'Active' && fd.maturity_date < ctx.loan.end_date) {
    warnings.push({ code: 'matures_before_loan', message: `The FD matures on ${LN.dmy(fd.maturity_date)}, before the loan ends (${LN.dmy(ctx.loan.end_date)})${fd.auto_renewal === 'Yes' ? ' — it is set to renew automatically' : ' — renew it or arrange a fresh FD if the lender needs it till the end'}` });
  }
  return { fd, bank, errors, warnings };
}

const bankView = b => (b ? { source: b.source || 'manual', holder: b.holder || '', bank: b.bank || '', ifsc: b.ifsc || '', branch: b.branch || '', has_account: !!b.account, account_masked: LN.mask(b.account_last4, b.account_len) } : null);
function fdView(fd, loan) {
  return {
    id: fd.id, fd_no: fd.fd_no, amount: LN.rupees(fd.amount_paise), date: fd.date, rate: fd.rate_pct, tenure_value: fd.tenure_value, tenure_unit: fd.tenure_unit, maturity_date: fd.maturity_date,
    maturity: LN.rupees(fd.maturity_paise ?? null), payout: fd.payout, lien: fd.lien, auto_renewal: fd.auto_renewal, remarks: fd.remarks, status: fd.status, status_date: fd.status_date || '',
    bank: bankView(fd.bank), created_by: fd.created_by, created_at: fd.created_at, modified_by: fd.modified_by, modified_at: fd.modified_at, status_log: fd.status_log || [],
    matures_before_loan: !!(loan && loan.end_date && fd.status === 'Active' && fd.maturity_date < loan.end_date), rev: fd.rev || 1,
  };
}

/** The cards of the Fixed Deposit tab (active FDs) */
function summary(fds, loan, today) {
  const active = fds.filter(f => f.status === 'Active');
  const sum = (list, k) => list.reduce((a, f) => a + (f[k] || 0), 0);
  const total = sum(active, 'amount_paise');
  const lien = sum(active.filter(f => f.lien === 'Yes'), 'amount_paise');
  const wavg = total ? active.reduce((a, f) => a + f.amount_paise * f.rate_pct, 0) / total : null;
  const upcoming = active.filter(f => f.maturity_date >= today).sort((a, b) => a.maturity_date.localeCompare(b.maturity_date))[0] || null;
  const withMat = active.filter(f => f.maturity_paise);
  const warnings = [];
  for (const f of active) if (loan.end_date && f.maturity_date < loan.end_date) warnings.push({ code: 'matures_before_loan', fd_no: f.fd_no, message: `FD No. ${f.fd_no} matures on ${LN.dmy(f.maturity_date)}, before the loan's End Date (${LN.dmy(loan.end_date)})${f.auto_renewal === 'Yes' ? ' (auto renewal: Yes)' : ''}` });
  for (const f of active) if (f.maturity_date < today) warnings.push({ code: 'past_maturity', fd_no: f.fd_no, message: `FD No. ${f.fd_no} reached maturity on ${LN.dmy(f.maturity_date)} but is still marked Active — update its status (Matured / Renewed)` });
  return {
    total_amount: LN.rupees(total), total_all: LN.rupees(sum(fds, 'amount_paise')), active_count: active.length, count: fds.length, lien_amount: LN.rupees(lien),
    weighted_rate: wavg === null ? null : Math.round(wavg * 10000) / 10000, upcoming_maturity: upcoming ? upcoming.maturity_date : '', upcoming_fd: upcoming ? upcoming.fd_no : '',
    total_maturity: withMat.length ? LN.rupees(sum(withMat, 'maturity_paise')) : null, maturity_missing: active.length - withMat.length,
    coverage_pct: loan.disbursed_paise ? Math.round(total / loan.disbursed_paise * 10000) / 100 : null, warnings,
  };
}

/** A short line per FD for the change history */
const fdLine = f => `${f.fd_no} · ${LN.inr(f.amount_paise)} · ${f.rate_pct}% · ${LN.dmy(f.date)} → ${LN.dmy(f.maturity_date)} · lien ${f.lien} · ${f.status}`;
const SNAP = [['fd_no', 'FD No.'], ['amount', 'FD Amount'], ['date', 'FD Date'], ['rate', 'FD Rate'], ['tenure', 'Tenure'], ['maturity_date', 'Maturity Date'], ['maturity', 'Maturity Amount'],
  ['payout', 'Interest Payout'], ['lien', 'Lien Marked'], ['auto_renewal', 'Auto Renewal'], ['status', 'Status'], ['status_date', 'Status date'], ['remarks', 'Remarks'], ['bank', 'Bank Name'],
  ['holder', 'Bank Account Name'], ['account', 'Account No.'], ['ifsc', 'IFSC Code'], ['branch', 'Bank Branch']];
function snap(f) {
  if (!f) return null;
  const b = f.bank || {};
  return { fd_no: f.fd_no, amount: LN.inr(f.amount_paise), date: LN.dmy(f.date), rate: `${f.rate_pct}%`, tenure: `${f.tenure_value} ${f.tenure_unit}`, maturity_date: LN.dmy(f.maturity_date),
    maturity: f.maturity_paise ? LN.inr(f.maturity_paise) : '', payout: f.payout, lien: f.lien, auto_renewal: f.auto_renewal, status: f.status, status_date: f.status_date ? LN.dmy(f.status_date) : '', remarks: f.remarks,
    bank: b.bank || '', holder: b.holder || '', account: b.account_last4 ? `${LN.mask(b.account_last4, b.account_len)}${b.account_fp ? ` [${b.account_fp.slice(0, 4)}]` : ''}` : '', ifsc: b.ifsc || '', branch: b.branch || '' };
}
function diff(before, after) {
  const a = snap(before), b = snap(after);
  const kindOf = k => (['amount', 'rate', 'maturity', 'date', 'maturity_date', 'tenure'].includes(k) ? 'financial' : ['bank', 'holder', 'account', 'ifsc', 'branch'].includes(k) ? 'banking' : 'general');
  return SNAP.filter(([k]) => (a ? a[k] : '') !== b[k]).map(([k, label]) => ({ section: 'fd', field: `${after.id}.${k}`, label: `FD No. ${after.fd_no} · ${label}`, kind: kindOf(k), from: a ? (k === 'account' ? a[k].replace(/ \[.*\]$/, '') : a[k]) : '', to: k === 'account' ? b[k].replace(/ \[.*\]$/, '') + (a && a[k] && a[k] !== b[k] && a[k].replace(/ \[.*\]$/, '') === b[k].replace(/ \[.*\]$/, '') ? ' (a different number)' : '') : b[k] }));
}

module.exports = { KEY, EMPTY, STATUSES, PAYOUTS, UNITS, YES_NO, MAX_FDS, FIELD, maturityOf, suggestMaturity, clean, bankView, fdView, summary, fdLine, diff };
