/**
 * Loans → a loan → Fixed Deposit (21 Dec 2026): the fixed deposits a lender asks the company to keep against a loan — one loan may have
 * several — with the FD's bank account. Lien (Yes / No) is kept apart from the FD's own status, so a released lien never closes an
 * active FD.
 *
 * Store <sp>_loan_fds = { <loan id>: { applicable: 'Yes' | 'No' | '', rev, updated_at, updated_by, fds: [fd] } }
 *   fd = { id, fd_no, amount_paise, loan_pct, date, rate_pct, tenure_value, tenure_unit, maturity_date, maturity_paise, payout, lien, auto_renewal, remarks, status,
 *          status_date, bank: { source, holder, bank, account (encrypted — lib/loans.js seal), account_last4, account_len, account_fp, ifsc, branch },
 *          created_*, modified_*, status_log: [...] }
 * Amounts in paise; the bank account number encrypted like the ESCROW account (shown masked; in full only to those who may change loans,
 * each time recorded in the audit trail). Nothing is deleted: an FD ends Matured, Renewed, Prematurely Withdrawn or Released.
 *
 * Withdrawals (22 Dec 2026): part of an FD's principal taken out, once or many times, until nothing is left — fd.withdrawals = [{ id,
 * entity_id, loan_id, fd_id, date, original_paise, opening_paise, amount_paise (principal withdrawn), interest_paise, tds_paise,
 * charges_paise, net_paise, closing_paise, type ('Partial' | 'Full', from the balance), type_chosen, revised_maturity_paise, utr, remarks,
 * bank: { source, holder, bank, account (encrypted), account_last4, account_len, account_fp, ifsc, branch, copied_from }, docs: [doc ids],
 * status: 'valid' | 'reversed', client_ref, created_*, modified_*, rev, history: [{ at, by, action, reason, changes }] }].
 *   Net Amount Received = Withdrawal Amount + Interest Received − TDS − Premature Withdrawal Charges; only the principal withdrawn reduces
 *   the FD (interest, TDS and charges never do). The original FD amount never changes. Balances are worked in date order after every
 *   change (a correction, a reversal or a withdrawal dated earlier moves every later balance) and may never go below zero at any point.
 *   A withdrawal is corrected or reversed with a reason — never removed. The FD's withdrawal status (Partially / Fully Withdrawn) is kept
 *   apart from its own status (Active, Matured …) and from the lien.
 * Figures "as on" a date count the withdrawals up to that date, and the FDs held then (status Active then).
 *
 * Fixed Deposit % on Loan (30 Dec 2026): fd.loan_pct — the share of the loan the FD stands for, as typed by the user (e.g. the lender's
 * condition); optional (null = not entered), above 0 and up to 100, up to four decimals. Never worked out on its own: the form only offers
 * FD amount ÷ Disbursed Amount as a suggestion. Withdrawals do not change it. A body without loan_pct (an older open screen) keeps the
 * saved figure. Reports → Loan Details Report shows it (the active FDs' figures added up) in place of the worked-out FD %.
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
const WD_TYPES = ['Partial', 'Full'];
const WD_DOC_TYPES = ['FD Withdrawal Advice', 'Bank Credit Advice', 'Revised FD Receipt', 'Interest Certificate', 'Other Supporting Documents'];
const MAX_WD = 500;
const UTR_RE = /^[A-Za-z0-9][A-Za-z0-9/\-_. ]{0,59}$/;
const FIELD = {
  amount: 'Fixed Deposit Amount', loan_pct: 'Fixed Deposit % on Loan', date: 'Fixed Deposit Date', rate: 'Fixed Deposit Rate', fd_no: 'Fixed Deposit Number', tenure_value: 'Fixed Deposit Tenure', tenure_unit: 'Tenure unit',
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
  if (Object.prototype.hasOwnProperty.call(B, 'loan_pct')) {
    const lp = String(B.loan_pct ?? '').replace(/[%\s,]/g, '');
    fd.loan_pct = null;
    if (lp !== '') {
      if (!/^\d{1,3}(\.\d{1,4})?$/.test(lp) || !(Number(lp) > 0) || Number(lp) > 100) err('loan_pct', 'Fixed Deposit % on Loan must be a percentage above 0 and up to 100 (up to four decimals) — or leave it blank');
      else fd.loan_pct = Number(lp);
    }
  } else fd.loan_pct = ctx.savedLoanPct ?? null;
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
function fdView(fd, loan, asOf) {
  const on = asOf || '9999-12-31';
  const wd = validWd(fd);
  const till = wd.filter(w => w.date <= on);
  const withdrawn = till.reduce((a, w) => a + w.amount_paise, 0);
  const outstanding = fd.amount_paise - withdrawn;
  const now = wd.reduce((a, w) => a + w.amount_paise, 0);
  return {
    withdrawn: LN.rupees(withdrawn), outstanding: LN.rupees(outstanding), withdrawal_status: withdrawalStatus(fd.amount_paise, withdrawn), status_at: statusAt(fd, on),
    maturity_reached: statusAt(fd, on) === 'Active' && fd.maturity_date <= on, effective_maturity: LN.rupees(effectiveMaturity(fd, on)),
    withdrawals_count: (fd.withdrawals || []).length, outstanding_now: LN.rupees(fd.amount_paise - now), can_withdraw: fd.amount_paise - now > 0 && fd.status === 'Active',
    withdrawals: (fd.withdrawals || []).map(wdView).sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at)),
    id: fd.id, fd_no: fd.fd_no, amount: LN.rupees(fd.amount_paise), loan_pct: fd.loan_pct ?? null, date: fd.date, rate: fd.rate_pct, tenure_value: fd.tenure_value, tenure_unit: fd.tenure_unit, maturity_date: fd.maturity_date,
    maturity: LN.rupees(fd.maturity_paise ?? null), payout: fd.payout, lien: fd.lien, auto_renewal: fd.auto_renewal, remarks: fd.remarks, status: fd.status, status_date: fd.status_date || '',
    bank: bankView(fd.bank), created_by: fd.created_by, created_at: fd.created_at, modified_by: fd.modified_by, modified_at: fd.modified_at, status_log: fd.status_log || [],
    matures_before_loan: !!(loan && loan.end_date && fd.status === 'Active' && fd.maturity_date < loan.end_date && fd.amount_paise - now > 0), rev: fd.rev || 1,
  };
}

// ── Withdrawals ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The valid withdrawals of an FD in date order (then the order entered) */
const validWd = fd => (fd.withdrawals || []).filter(w => w.status !== 'reversed').sort((a, b) => a.date.localeCompare(b.date) || String(a.created_at).localeCompare(String(b.created_at)));
const withdrawalStatus = (amount, withdrawn) => (withdrawn <= 0 ? '' : withdrawn >= amount ? 'Fully Withdrawn' : 'Partially Withdrawn');
/** The FD's own status on a date: a status changed later (status date after it) was still Active then */
const statusAt = (fd, on) => (fd.status === 'Active' ? 'Active' : fd.status_date && fd.status_date > on ? 'Active' : fd.status);
/** The maturity amount to show: the FD receipt's, or after a withdrawal the bank's revised one (else not known — never guessed) */
function effectiveMaturity(fd, on) {
  const till = validWd(fd).filter(w => w.date <= (on || '9999-12-31'));
  if (!till.length) return fd.maturity_paise ?? null;
  const rev = [...till].reverse().find(w => w.revised_maturity_paise);
  return rev ? rev.revised_maturity_paise : null;
}
/** Opening and closing balance of every valid withdrawal in date order; problems where a balance would go below zero */
function ledger(fd, list) {
  const rows = [], problems = [];
  let bal = fd.amount_paise;
  for (const w of list) {
    const opening = bal, closing = opening - w.amount_paise;
    if (closing < 0) problems.push({ id: w.id, date: w.date, text: `On ${LN.dmy(w.date)} only ${LN.inr(Math.max(0, opening))} of FD No. ${fd.fd_no} is available — a withdrawal of ${LN.inr(w.amount_paise)} would take the balance below zero` });
    rows.push({ w, opening, closing });
    bal = closing;
  }
  return { rows, balance: bal, problems };
}
/** After any change: the balances, the type (Full when nothing is left) and the FD's withdrawal figures, worked again from the start */
function settle(fd) {
  const L = ledger(fd, validWd(fd));
  for (const r of L.rows) Object.assign(r.w, { original_paise: fd.amount_paise, opening_paise: r.opening, closing_paise: r.closing, type: r.closing === 0 ? 'Full' : 'Partial' });
  for (const w of fd.withdrawals || []) if (w.status === 'reversed') Object.assign(w, { opening_paise: null, closing_paise: null });
  fd.withdrawn_paise = fd.amount_paise - L.balance;
  fd.outstanding_paise = L.balance;
  fd.withdrawal_status = withdrawalStatus(fd.amount_paise, fd.withdrawn_paise);
  return L;
}

/**
 * The withdrawal form → { w, bank, errors }. ctx: { fd, today, copied (an account chosen from the recorded ones), savedAccount (a correction
 * keeps the number when none is typed), available (paise on that date, for the message) }
 */
function cleanWithdrawal(body, ctx) {
  const B = body || {};
  const errors = {};
  const err = (k, m) => { if (!errors[k]) errors[k] = m; };
  const w = {};
  w.date = LN.toDate(B.date);
  if (!w.date) err('date', 'Date of Withdrawal is required (DD/MM/YYYY)');
  else if (ctx.fd.date && w.date < ctx.fd.date) err('date', `The withdrawal cannot be before the Fixed Deposit Date (${LN.dmy(ctx.fd.date)})`);
  else if (ctx.today && w.date > ctx.today) err('date', 'The Date of Withdrawal is in the future');
  w.amount_paise = LN.toPaise(B.amount);
  if (w.amount_paise === undefined) err('amount', 'Withdrawal Amount must be an amount in rupees (up to two decimals)');
  else if (!w.amount_paise) err('amount', 'Withdrawal Amount must be more than ₹0');
  w.type_chosen = WD_TYPES.includes(B.type) ? B.type : '';
  if (!w.type_chosen) err('type', 'Choose the Withdrawal Type: Partial or Full');
  for (const [k, label] of [['interest', 'Interest Received'], ['tds', 'TDS Deducted'], ['charges', 'Premature Withdrawal Charges'], ['revised_maturity', 'Revised Maturity Amount']]) {
    const p = LN.toPaise(B[k]);
    if (p === undefined) err(k, `${label} must be an amount in rupees`);
    w[`${k}_paise`] = p || 0;
  }
  if (!w.revised_maturity_paise) w.revised_maturity_paise = null;
  if (w.tds_paise && w.tds_paise > w.interest_paise) err('tds', 'TDS Deducted is more than the Interest Received');
  w.net_paise = (w.amount_paise || 0) + w.interest_paise - w.tds_paise - w.charges_paise;
  if (w.amount_paise && w.net_paise < 0) err('charges', 'The charges and TDS are more than the amount received');
  w.utr = LN.tidy(B.utr).slice(0, 60);
  if (w.utr && !UTR_RE.test(w.utr)) err('utr', 'Transaction Reference / UTR may hold letters, numbers and / - _ . only (up to 60)');
  w.remarks = String(B.remarks ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').trim().slice(0, 1000);
  const K = B.bank || {};
  const bank = { source: ['manual', 'escrow', 'recorded'].includes(K.source) ? K.source : 'manual', holder: LN.tidy(K.holder).slice(0, 150), bank: LN.tidy(K.bank).slice(0, 120), ifsc: LN.tidy(K.ifsc).toUpperCase(), branch: LN.tidy(K.branch).slice(0, 120), account: null, keep: false, copied: null };
  if (bank.holder.length < 2) err('bank.holder', 'Bank Account Name is required');
  if (bank.bank.length < 2) err('bank.bank', 'Bank Name is required');
  if (!bank.ifsc) err('bank.ifsc', 'IFSC Code is required');
  else if (!LN.IFSC_RE.test(bank.ifsc)) err('bank.ifsc', 'IFSC Code must be 11 characters: 4 letters, 0, then 6 letters or numbers (e.g. HDFC0001234)');
  const acc = LN.cleanAccount(K.account);
  if (acc) { if (!/^[A-Z0-9]{6,20}$/.test(acc)) err('bank.account', 'Account Number must be 6–20 letters or numbers (leading zeros are kept)'); else bank.account = acc; }
  else if (ctx.copied) bank.copied = ctx.copied;
  else if (K.account_keep && ctx.savedAccount) bank.keep = true;
  else err('bank.account', 'Account Number is required');
  return { w, bank, errors };
}
const wdBank = b => (b ? { source: b.source || 'manual', holder: b.holder || '', bank: b.bank || '', ifsc: b.ifsc || '', branch: b.branch || '', has_account: !!b.account, account_masked: LN.mask(b.account_last4, b.account_len), copied_from: b.copied_from || '' } : null);
function wdView(w) {
  const r = p => (p === null || p === undefined ? null : LN.rupees(p));
  return { id: w.id, fd_id: w.fd_id, date: w.date, original: r(w.original_paise), opening: r(w.opening_paise), amount: r(w.amount_paise), interest: r(w.interest_paise), tds: r(w.tds_paise), charges: r(w.charges_paise),
    net: r(w.net_paise), closing: r(w.closing_paise), type: w.type, type_chosen: w.type_chosen, revised_maturity: r(w.revised_maturity_paise), utr: w.utr || '', remarks: w.remarks || '', bank: wdBank(w.bank),
    docs: w.docs || [], status: w.status, created_by: w.created_by, created_at: w.created_at, modified_by: w.modified_by || '', modified_at: w.modified_at || '', rev: w.rev || 1, history: w.history || [] };
}
const wdLine = w => `${LN.dmy(w.date)} · ${LN.inr(w.amount_paise)}${w.interest_paise ? ` + interest ${LN.inr(w.interest_paise)}` : ''}${w.tds_paise ? ` − TDS ${LN.inr(w.tds_paise)}` : ''}${w.charges_paise ? ` − charges ${LN.inr(w.charges_paise)}` : ''} = net ${LN.inr(w.net_paise)} → ${(w.bank && w.bank.bank) || 'bank'}${w.bank && w.bank.account_last4 ? ` ${LN.mask(w.bank.account_last4, w.bank.account_len)}` : ''}${w.utr ? ` · UTR ${w.utr}` : ''}`;
const WD_SNAP = [['date', 'Date of Withdrawal', d => LN.dmy(d)], ['amount_paise', 'Withdrawal Amount', LN.inr], ['interest_paise', 'Interest Received', LN.inr], ['tds_paise', 'TDS Deducted', LN.inr], ['charges_paise', 'Premature Withdrawal Charges', LN.inr],
  ['net_paise', 'Net Amount Received', LN.inr], ['type_chosen', 'Withdrawal Type', v => v || ''], ['revised_maturity_paise', 'Revised Maturity Amount', v => (v ? LN.inr(v) : '')], ['utr', 'Transaction Reference / UTR', v => v || ''], ['remarks', 'Remarks', v => v || ''],
  ['bank_line', 'Credited Bank Account', v => v || '']];
const bankLine = b => (b ? `${b.holder || ''} · ${b.bank || ''}${b.account_last4 ? ` ${LN.mask(b.account_last4, b.account_len)}${b.account_fp ? ` [${String(b.account_fp).slice(0, 4)}]` : ''}` : ''} · ${b.ifsc || ''}${b.branch ? ` · ${b.branch}` : ''}` : '');
/** What changed in a withdrawal (for its own history and the loan's change history; account numbers only masked) */
function wdDiff(before, after) {
  const A = before ? { ...before, bank_line: bankLine(before.bank) } : {}, B = { ...after, bank_line: bankLine(after.bank) };
  return WD_SNAP.filter(([k]) => (A[k] ?? '') !== (B[k] ?? '')).map(([k, label, f]) => ({ field: k, label, from: before ? String(f(A[k]) ?? '').replace(/ \[.*?\]/, '') : '', to: String(f(B[k]) ?? '').replace(/ \[.*?\]/, '') }));
}

/** The cards of the Fixed Deposit tab as on a date (default today): withdrawals up to then, the FDs held then */
function summary(fds, loan, today, asOf) {
  const on = asOf || today;
  const exists = fds.filter(f => !f.date || f.date <= on);
  const till = f => validWd(f).filter(w => w.date <= on);
  const wdOf = f => till(f).reduce((a, w) => a + w.amount_paise, 0);
  const outOf = f => f.amount_paise - wdOf(f);
  const active = exists.filter(f => statusAt(f, on) === 'Active' && outOf(f) > 0);
  const sumBy = (list, fn) => list.reduce((a, f) => a + fn(f), 0);
  const total = sumBy(active, outOf);
  const lien = sumBy(active.filter(f => f.lien === 'Yes'), outOf);
  const wavg = total ? active.reduce((a, f) => a + outOf(f) * f.rate_pct, 0) / total : null;
  const upcoming = active.filter(f => f.maturity_date >= on).sort((a, b) => a.maturity_date.localeCompare(b.maturity_date))[0] || null;
  const withMat = active.filter(f => effectiveMaturity(f, on));
  const wds = exists.flatMap(till);
  const original = sumBy(exists, f => f.amount_paise), withdrawn = sumBy(exists, wdOf);
  const withPct = active.filter(f => f.loan_pct !== null && f.loan_pct !== undefined);
  const future = active.reduce((a, f) => a + (f.maturity_date > on ? outOf(f) * f.rate_pct / 100 * U.daysBetween(on, f.maturity_date) / 365 : 0), 0);
  const warnings = [];
  for (const f of active) if (loan.end_date && f.maturity_date < loan.end_date) warnings.push({ code: 'matures_before_loan', fd_no: f.fd_no, message: `FD No. ${f.fd_no} matures on ${LN.dmy(f.maturity_date)}, before the loan's End Date (${LN.dmy(loan.end_date)})${f.auto_renewal === 'Yes' ? ' (auto renewal: Yes)' : ''}` });
  for (const f of active) if (f.maturity_date < today) warnings.push({ code: 'past_maturity', fd_no: f.fd_no, message: `FD No. ${f.fd_no} reached maturity on ${LN.dmy(f.maturity_date)} but is still marked Active — update its status (Matured / Renewed) or record the withdrawal` });
  for (const f of exists) if (statusAt(f, on) === 'Prematurely Withdrawn' && outOf(f) > 0) warnings.push({ code: 'withdrawn_not_recorded', fd_no: f.fd_no, message: `FD No. ${f.fd_no} is marked Prematurely Withdrawn but ${LN.inr(outOf(f))} of it has no withdrawal recorded — record the withdrawal so the balances add up` });
  for (const f of active) if (wdOf(f) && !effectiveMaturity(f, on)) warnings.push({ code: 'revised_maturity_missing', fd_no: f.fd_no, message: `FD No. ${f.fd_no}: after the withdrawal the maturity amount depends on the bank — enter the revised maturity amount from the bank advice` });
  const r = LN.rupees;
  return {
    as_of: on,
    // the FD exposure (FDs held on the date, after withdrawals)
    total_amount: r(total), total_all: r(sumBy(exists, outOf)), active_count: active.length, count: exists.length, lien_amount: r(lien),
    weighted_rate: wavg === null ? null : Math.round(wavg * 10000) / 10000, upcoming_maturity: upcoming ? upcoming.maturity_date : '', upcoming_fd: upcoming ? upcoming.fd_no : '',
    upcoming_amount: upcoming ? r(effectiveMaturity(upcoming, on)) : null,
    total_maturity: withMat.length ? r(sumBy(withMat, f => effectiveMaturity(f, on))) : null, maturity_missing: active.length - withMat.length,
    coverage_pct: loan.disbursed_paise ? Math.round(total / loan.disbursed_paise * 10000) / 100 : null,
    // Fixed Deposit % on Loan as typed on the active FDs, added up (null when none has it); loan_pct_missing = active FDs without it
    loan_pct: withPct.length ? Math.round(withPct.reduce((a, f) => a + f.loan_pct, 0) * 10000) / 10000 : null, loan_pct_missing: active.length - withPct.length,
    future_interest: active.length ? r(Math.round(future)) : null, net_exposure: loan.disbursed_paise ? r(loan.disbursed_paise - total) : null,
    // withdrawals up to the date
    original_amount: r(original), withdrawn_amount: r(withdrawn), outstanding_amount: r(original - withdrawn),
    interest_received: r(sumBy(wds, w => w.interest_paise || 0)), tds_deducted: r(sumBy(wds, w => w.tds_paise || 0)), charges: r(sumBy(wds, w => w.charges_paise || 0)), net_received: r(sumBy(wds, w => w.net_paise || 0)),
    partially_count: exists.filter(f => wdOf(f) > 0 && outOf(f) > 0).length, fully_count: exists.filter(f => wdOf(f) > 0 && outOf(f) <= 0).length, withdrawals_count: wds.length,
    warnings,
  };
}

/** A short line per FD for the change history */
const fdLine = f => `${f.fd_no} · ${LN.inr(f.amount_paise)}${f.loan_pct !== null && f.loan_pct !== undefined ? ` (${f.loan_pct}% of the loan)` : ''} · ${f.rate_pct}% · ${LN.dmy(f.date)} → ${LN.dmy(f.maturity_date)} · lien ${f.lien} · ${f.status}`;
const SNAP = [['fd_no', 'FD No.'], ['amount', 'FD Amount'], ['loan_pct', 'FD % on Loan'], ['date', 'FD Date'], ['rate', 'FD Rate'], ['tenure', 'Tenure'], ['maturity_date', 'Maturity Date'], ['maturity', 'Maturity Amount'],
  ['payout', 'Interest Payout'], ['lien', 'Lien Marked'], ['auto_renewal', 'Auto Renewal'], ['status', 'Status'], ['status_date', 'Status date'], ['remarks', 'Remarks'], ['bank', 'Bank Name'],
  ['holder', 'Bank Account Name'], ['account', 'Account No.'], ['ifsc', 'IFSC Code'], ['branch', 'Bank Branch']];
function snap(f) {
  if (!f) return null;
  const b = f.bank || {};
  return { fd_no: f.fd_no, amount: LN.inr(f.amount_paise), loan_pct: f.loan_pct === null || f.loan_pct === undefined ? '' : `${f.loan_pct}%`, date: LN.dmy(f.date), rate: `${f.rate_pct}%`, tenure: `${f.tenure_value} ${f.tenure_unit}`, maturity_date: LN.dmy(f.maturity_date),
    maturity: f.maturity_paise ? LN.inr(f.maturity_paise) : '', payout: f.payout, lien: f.lien, auto_renewal: f.auto_renewal, status: f.status, status_date: f.status_date ? LN.dmy(f.status_date) : '', remarks: f.remarks,
    bank: b.bank || '', holder: b.holder || '', account: b.account_last4 ? `${LN.mask(b.account_last4, b.account_len)}${b.account_fp ? ` [${b.account_fp.slice(0, 4)}]` : ''}` : '', ifsc: b.ifsc || '', branch: b.branch || '' };
}
function diff(before, after) {
  const a = snap(before), b = snap(after);
  const kindOf = k => (['amount', 'loan_pct', 'rate', 'maturity', 'date', 'maturity_date', 'tenure'].includes(k) ? 'financial' : ['bank', 'holder', 'account', 'ifsc', 'branch'].includes(k) ? 'banking' : 'general');
  return SNAP.filter(([k]) => (a ? a[k] : '') !== b[k]).map(([k, label]) => ({ section: 'fd', field: `${after.id}.${k}`, label: `FD No. ${after.fd_no} · ${label}`, kind: kindOf(k), from: a ? (k === 'account' ? a[k].replace(/ \[.*\]$/, '') : a[k]) : '', to: k === 'account' ? b[k].replace(/ \[.*\]$/, '') + (a && a[k] && a[k] !== b[k] && a[k].replace(/ \[.*\]$/, '') === b[k].replace(/ \[.*\]$/, '') ? ' (a different number)' : '') : b[k] }));
}

module.exports = {
  KEY, EMPTY, STATUSES, PAYOUTS, UNITS, YES_NO, MAX_FDS, FIELD, WD_TYPES, WD_DOC_TYPES, MAX_WD, maturityOf, suggestMaturity, clean, bankView, fdView, summary, fdLine, diff,
  validWd, withdrawalStatus, statusAt, effectiveMaturity, ledger, settle, cleanWithdrawal, wdView, wdLine, wdDiff, bankLine,
};
