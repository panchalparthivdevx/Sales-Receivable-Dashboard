/**
 * Revenue Report — fixed settings: the three companies, the financial year read, the report's columns (the user's
 * "Revenue Report__.xlsx" format, 25 Dec 2026) and which Zoho field each editable column belongs to.
 */

'use strict';

const COMPANIES = [
  { id: 'devx',    name: 'Dev Accelerator Limited',          org_id: '60027116474' },
  { id: 'neddle',  name: 'Neddle And Thread Designs LLP',    org_id: '60007894213' },
  { id: 'saasjoy', name: 'Saasjoy Solutions Private Limited', org_id: '60028663442' },
];
const companyById = id => COMPANIES.find(c => c.id === id) || null;

/** Elimination = YES when the customer is one of the three group companies (the format's rule) */
const GROUP_CUSTOMER = [/dev\s*accelerator/i, /ne+d+le\s*(and|&)\s*thread/i, /saas\s*joy/i];
const isGroupCustomer = name => GROUP_CUSTOMER.some(re => re.test(String(name || '')));

/** India time, YYYY-MM-DD */
const todayIST = (now = new Date()) => new Date(now.getTime() + 330 * 60e3).toISOString().slice(0, 10);
/** The financial year (April–March) a date falls in */
function fyOf(date) {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label: `FY ${start}-${String(start + 1).slice(2)}`, start };
}

/**
 * Report columns in the format's order. `edit`:
 *   'cf'    an invoice custom field → written to Zoho when the company has that field, else kept in the dashboard
 *   'line'  a field on the invoice line (account, No of Seat, Line Item Month tag) → written to Zoho
 *   'cn'    No of Seat on the credit note line → written to Zoho when exactly one credit note line is linked
 *   'dash'  kept in the dashboard only (no Zoho field, or an amount the user chose not to change in Zoho)
 */
const COLUMNS = [
  { key: 'status',          label: 'Invoice Status' },
  { key: 'company',         label: 'Company Name' },
  { key: 'date',            label: 'Invoice Date', type: 'date' },
  { key: 'number',          label: 'Invoice Number' },
  { key: 'account',         label: 'Account', edit: 'line' },
  { key: 'cn_numbers',      label: 'Associated Credit note Number' },
  { key: 'customer',        label: 'Customer Name' },
  { key: 'elimination',     label: 'Elemination' },
  { key: 'branch',          label: 'Branch Name' },
  { key: 'item',            label: 'Item Name' },
  { key: 'seat_billed',     label: 'Item.CF.Managed Space Seat (Billed)', type: 'num' },
  { key: 'seats_a',         label: 'Item.CF.No of Seat (A)', type: 'num', edit: 'line' },
  { key: 'sqft',            label: 'Item.CF.Managed Space Sqft', type: 'num' },
  { key: 'cn_seats_b',      label: "Associated Credit note's no of seat (B)", type: 'num', edit: 'cn' },
  { key: 'final_seats',     label: "Item.CF.No of Seat (A) Less Associated Credit note's no of seat (B)= Final Number of Seat", type: 'num', edit: 'dash' },
  { key: 'cn_total_d',      label: "Associated Credit Note's Item total (D)", type: 'amt' },
  { key: 'quantity',        label: 'Invoice Quantity', type: 'num' },
  { key: 'item_total_c',    label: 'Invoice Item Total (C )', type: 'amt' },
  { key: 'net_total',       label: "Invoice Item Total (C ) Less Associated Credit Note's Item total (D)= Net Item Total", type: 'amt' },
  { key: 'sub_total',       label: 'Invoice SubTotal', type: 'amt', per: 'doc' },
  { key: 'total',           label: 'Invoice Total', type: 'amt', per: 'doc' },
  { key: 'invoice_category', label: 'Invoice Category', edit: 'cf' },
  { key: 'category',        label: 'Category', edit: 'dash' },
  { key: 'sector',          label: 'Sector', edit: 'cf' },
  { key: 'model',           label: 'Model wise Revenue', edit: 'cf' },
  { key: 'tier',            label: 'Tier wise Revenue', edit: 'cf' },
  { key: 'state',           label: 'State Wise Revenue', edit: 'cf' },
  { key: 'city',            label: 'City Wise Revenue', edit: 'cf' },
  { key: 'broker',          label: 'Broker/Non Broker', edit: 'cf' },
  { key: 'line_month',      label: 'Line Item Month', edit: 'line' },
  { key: 'discount',        label: 'Discount Amount', type: 'amt', edit: 'dash' },
  { key: 'tds',             label: 'TDS Amount', type: 'amt', edit: 'dash' },
];
const COLUMN = Object.fromEntries(COLUMNS.map(c => [c.key, c]));

/** Invoice custom fields by their label in Zoho (an organisation without the field keeps the edit in the dashboard) */
const CF_LABELS = {
  invoice_category: ['invoice category'],
  sector: ['sector'],
  model: ['model wise revenue'],
  tier: ['tier wise revenue'],
  state: ['state wise revenue', 'state'],
  city: ['city wise revenue'],
  broker: ['broker/non broker', 'broker / non broker', 'broker non broker'],
};
/** Item custom fields: on the invoice / credit note line, and on the item master */
const LINE_SEAT_LABELS = ['no of seat'];
const ITEM_MASTER_LABELS = { seat_billed: ['managed space seat (billed)'], sqft: ['managed space sqft'] };
const LINE_MONTH_TAG = 'line item month';

const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** India's GST state codes → state names (place of supply on an invoice) */
const STATE_CODES = {
  AN: 'Andaman and Nicobar Islands', AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam', BR: 'Bihar', CH: 'Chandigarh', CG: 'Chhattisgarh',
  DN: 'Dadra and Nagar Haveli and Daman and Diu', DD: 'Dadra and Nagar Haveli and Daman and Diu', DL: 'Delhi', GA: 'Goa', GJ: 'Gujarat', HR: 'Haryana',
  HP: 'Himachal Pradesh', JK: 'Jammu and Kashmir', JH: 'Jharkhand', KA: 'Karnataka', KL: 'Kerala', LA: 'Ladakh', LD: 'Lakshadweep', MP: 'Madhya Pradesh',
  MH: 'Maharashtra', MN: 'Manipur', ML: 'Meghalaya', MZ: 'Mizoram', NL: 'Nagaland', OR: 'Odisha', OD: 'Odisha', PY: 'Puducherry', PB: 'Punjab', RJ: 'Rajasthan',
  SK: 'Sikkim', TN: 'Tamil Nadu', TS: 'Telangana', TG: 'Telangana', TR: 'Tripura', UP: 'Uttar Pradesh', UK: 'Uttarakhand', UA: 'Uttarakhand', WB: 'West Bengal',
};

/**
 * Income accounts left out of the report at the user's request — everything booked to them (journal lines, invoice and credit note
 * lines). By Zoho account id; the name is only a reminder. 26 Dec 2026: every income and other-income account counts for now, except
 * Neddle's "Interest Income"; the user will name the others to remove later — add them here.
 */
const EXCLUDED_ACCOUNTS = {
  devx: {},
  neddle: { '493266000000000492': 'Interest Income' },
  saasjoy: {},
};
const excludedOf = company => new Set(Object.keys(EXCLUDED_ACCOUNTS[company] || {}));

/**
 * The part of a financial year that comes from the user's own Excel instead of Zoho Books (29 Dec 2026: the user prepared April–September
 * 2026, Q1 + Q2 of FY 2026-27, by hand; Zoho from 1 October 2026). Always from the year's first day; Zoho is read from the next day.
 * A year not listed here comes wholly from Zoho.
 */
const UPLOADED_PERIODS = { 'FY 2026-27': { to: '2026-09-30', label: 'April–September 2026 (Q1 + Q2)' } };
const nextDay = d => new Date(Date.parse(`${d}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);
const uploadedPeriodOf = fy => {
  const u = UPLOADED_PERIODS[fy.label];
  return u && u.to >= fy.from && u.to < fy.to ? { from: fy.from, to: u.to, label: u.label, zoho_from: nextDay(u.to) } : null;
};
/** The dates read from Zoho: the year, less the uploaded part (fy_from = the year's own first day) */
const zohoWindowOf = fy => { const u = uploadedPeriodOf(fy); return { ...fy, from: u ? u.zoho_from : fy.from, fy_from: fy.from }; };

const DEFAULTS = {
  pace_ms: 1000,               // invoice / credit note details: ~60 calls a minute (Zoho allows 150 a minute per organisation)
  ledger_pace_ms: 4000,        // the account-transactions report has its own low limit (blocked 1 h at ~80/min; 15/min is safe)
  full_list_hours: 20,         // the whole year's lists are read again about once a day (deleted documents leave)
  meta_hours: 20,              // custom field options, accounts, items, branches
  journals_hours: 20,          // revenue journals (ledger report) about once a day
};

module.exports = { UPLOADED_PERIODS, uploadedPeriodOf, zohoWindowOf, nextDay, EXCLUDED_ACCOUNTS, excludedOf, COMPANIES, companyById, isGroupCustomer, todayIST, fyOf, COLUMNS, COLUMN, CF_LABELS, LINE_SEAT_LABELS, ITEM_MASTER_LABELS, LINE_MONTH_TAG, norm, STATE_CODES, DEFAULTS };
