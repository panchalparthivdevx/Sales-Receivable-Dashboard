/**
 * Management Cash Flow — Inflow (Cashflow Summary) configuration, taken from the user's workbook "Cashflow Format.xlsx":
 *   sheet "Bank Balances"       the accounts, their names, identifiers, grouping and order (two current, eight escrow)
 *   sheet "Client Receivables"  three sections in this order: Client Receivables, (Inter Company), (Others)
 *   sheet "Cashflow Summery"    months from November 2026, the summary rows and Total Inflow = SUM of the rows
 *
 * The workbook's zeros against the accounts are placeholders: balances come from Zoho Books.
 */

'use strict';

const GROUPS = [
  { key: 'regular', label: 'Client Receivables', summary: 'Client Receivables' },
  { key: 'intercompany', label: 'Client Receivables (Inter Company)', summary: 'Client Receivables (Inter Company)' },
  { key: 'other', label: 'Client Receivables (Others)', summary: 'Client Receivables (Other)' },
];
const GROUP_KEYS = GROUPS.map(g => g.key);

const BANK_GROUPS = [
  { key: 'current', label: 'Current Accounts', total: 'Total Bank Balance in Current Accounts', summary: 'Bank Balance in Current Accounts' },
  { key: 'escrow', label: 'ESCROW Bank Accounts', total: 'Total Bank Balance in ESCROW Accounts', summary: 'Bank Balance in ESCROW Accounts' },
];

/** The "Bank Balances" sheet, row for row. `ident` is the account identifier written after "#" in the name. */
const DEVX_BANK = [
  { id: 'icici_4485', group: 'current', label: 'ICICI Bank_Current Account #4485', ident: '4485' },
  { id: 'icici_5672', group: 'current', label: 'ICICI Bank_Statutory Payment A/c #5672', ident: '5672' },
  { id: 'zaveri', group: 'escrow', label: 'ICICI Bank_Zaveri Group ESCROW #002405033164', ident: '002405033164' },
  { id: 'tata', group: 'escrow', label: 'ICICI Bank_TATA ESCROW #5661', ident: '5661' },
  { id: 'poonawalla', group: 'escrow', label: 'ICICI Bank_Poonawalla ESCROW #777705888101', ident: '777705888101' },
  { id: 'mizuho', group: 'escrow', label: 'ICICI Bank_Mizuho ESCROW #777705888107', ident: '777705888107' },
  { id: 'aditya', group: 'escrow', label: 'HDFC Bank_Aditya(Recur) ESCROW #ABFCFG5023819', ident: 'ABFCFG5023819' },
  { id: 'banquity', group: 'escrow', label: 'ICICI Bank_Banquity ESCROW #777705888109', ident: '777705888109' },
  { id: 'jio', group: 'escrow', label: 'ICICI Bank_Jio Credit ESCROW #777705888102', ident: '777705888102' },
  { id: 'catalyst', group: 'escrow', label: 'ICICI Bank_Catalyst ESCROW #777705888103', ident: '777705888103' },
];

const DEFAULTS = {
  start_month: '2026-11',               // the workbook's first month; the report and the Zoho reading start here
  bank_accounts: { devx: DEVX_BANK },   // the workbook lists Dev Accelerator's accounts only
  // A customer whose name contains one of these starts in "Inter Company" (the group companies); the team can move it
  intercompany_names: ['neddle and thread', 'needle and thread', 'dev accelerator'],
  months_ahead: 11,                     // default range: the opening month and the 11 after it (a rolling 12 months)
  max_months: 36,
  bank_ttl_hours: 6,                    // a balance-sheet reading is reused for this long (Refresh from Zoho reads it again)
  full_list_hours: 20,                  // the whole invoice list of the window is read again after this long (else only changes)
  open_recheck_hours: 24,               // an invoice with money still due is read again after this long even if unchanged
  // Contracts are per Zoho item (the user, 10 Dec 2026 — replacing the invoice-category rule of 5 Dec): see lib/contracts.js
};

const MANUAL_FIELDS = ['monthly_amount', 'agreement_start', 'agreement_end', 'lockin_end', 'escalation_date', 'escalation_pct', 'security_deposit'];
const FIELD_LABEL = {
  monthly_amount: 'Monthly Billing/Contract Amount/Budgeted Amount', agreement_start: 'Agreement Start Date', agreement_end: 'Agreement End Date',
  lockin_end: 'Lock-in End Date', escalation_date: 'Escalation Date', escalation_pct: 'Escalation %', security_deposit: 'Client Sec. Deposit',
  item_name: 'Item Name', effective_from: 'Effective From',
  notes: 'Notes', group: 'Receivable group', client_label: 'Client name (as shown here)', branch_label: 'Branch name (as shown here)', links: 'Zoho customer / branch',
};

const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));

/**
 * The first month whose invoices are read from Zoho: April of the opening month's financial year (22 Dec 2026 — the tabs show the
 * months of the year before the opening month as one combined block, "Apr-26 to Oct-26" before Nov-26). The opening month itself still
 * starts the report and fixes the bank balance date.
 */
function readFrom(startMonth) {
  if (!isMonth(startMonth)) return startMonth;
  const y = Number(startMonth.slice(0, 4)), m = Number(startMonth.slice(5));
  return `${m >= 4 ? y : y - 1}-04`;
}

/** Stored inflow settings (config.inflow) over the defaults */
function merge(saved) {
  const c = JSON.parse(JSON.stringify(DEFAULTS));
  if (!saved || typeof saved !== 'object') return c;
  if (isMonth(saved.start_month)) c.start_month = saved.start_month;
  if (Array.isArray(saved.intercompany_names)) c.intercompany_names = saved.intercompany_names.map(s => String(s).trim().toLowerCase()).filter(Boolean).slice(0, 30);
  return c;
}

module.exports = { GROUPS, GROUP_KEYS, BANK_GROUPS, DEVX_BANK, DEFAULTS, MANUAL_FIELDS, FIELD_LABEL, merge, isMonth, readFrom };
