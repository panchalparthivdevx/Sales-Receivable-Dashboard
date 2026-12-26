/**
 * Test helpers: a temporary store and a Zoho stand-in (GET only, shaped like the answers seen live on 25 Dec 2026) with three
 * organisations — DevX (custom fields, No of Seat, Line Item Month tag, item master seats / sqft), Neddle (no custom fields), Saasjoy (line TDS).
 * Every name, number and amount here is made up.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../lib/store');

function tempStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rrtest-'));
  store.configure({ dir: path.join(root, 'data'), useDb: false });
  return root;
}

const DEVX = '60027116474', NEDDLE = '60007894213', SAASJOY = '60028663442';

const cfDef = (id, api, label, options, mandatory = false) => ({ field_id: id, api_name: api, field_name_formatted: label, data_type: options ? 'dropdown' : 'string',
  is_custom_field: true, is_active: true, is_mandatory: mandatory, values: (options || []).map((n, i) => ({ name: n, value_id: `${id}_${i}`, is_active: true })) });
const cfVal = (id, api, label, value) => ({ customfield_id: id, api_name: api, label, value });
const SEAT_INV = 'cf_seat_inv', SEAT_CN = 'cf_seat_cn';
const seatCf = (id, v) => ({ customfield_id: id, api_name: 'cf_no_of_seat', label: 'No of Seat', value: String(v) });
const monthTag = (m) => ({ tag_id: 'tag_month', tag_name: 'Line Item Month', tag_option_id: `opt_${m}`, tag_option_name: m });

function line(id, item, name, total, { seats, month, acc = 'a_mgd', accName = 'Revenue from Managed office Spaces', qty = 1, rate, discount = 0, tds = 0, seatId = SEAT_INV, extra = {} } = {}) {
  return { line_item_id: id, item_id: item, name, description: `${name} desc`, item_order: 1, rate: rate === undefined ? total : rate, quantity: qty, discount, account_id: acc, account_name: accName,
    tax_id: 'tax_gst18', hsn_or_sac: '997212', product_type: 'service', item_total: total, tds_tax_amount: tds,
    item_custom_fields: seats === undefined ? [] : [seatCf(seatId, seats)], tags: month ? [monthTag(month)] : [], ...extra };
}

function invoice(id, no, date, status, customer, lines, o = {}) {
  const sub = lines.reduce((s, l) => s + l.item_total, 0);
  return { invoice_id: id, invoice_number: no, date, status, customer_id: `c_${customer.slice(0, 4)}`, customer_name: customer, branch_id: o.branch_id || 'b1', branch_name: o.branch || 'Amd_Capital One',
    place_of_supply: o.pos || 'GJ', sub_total: sub, tax_total: Math.round(sub * 0.18), total: o.total || Math.round(sub * 1.18), balance: o.balance || 0,
    discount_type: o.discount_type || 'entity_level', discount_total: o.discount_total || 0, discount: o.discount || 0, tax_amount_withheld: o.withheld || 0,
    last_modified_time: o.lmt || `${date}T10:00:00+0530`, created_time: o.created || `${date}T09:00:00+0530`, custom_fields: o.cf || [], line_items: lines,
    einvoice_details: { status: o.einvoice || 'yet_to_be_pushed' } };
}
function creditnote(id, no, date, status, customer, lines, o = {}) {
  const sub = lines.reduce((s, l) => s + l.item_total, 0);
  return { creditnote_id: id, creditnote_number: no, date, status, customer_id: `c_${customer.slice(0, 4)}`, customer_name: customer, branch_name: o.branch || 'Amd_Capital One',
    invoice_id: o.invoice_id || '', invoice_number: o.invoice_number || '', invoices: (o.invoices || []).map(x => ({ invoice_id: x })), sub_total: sub, total: Math.round(sub * 1.18), balance: 0,
    last_modified_time: o.lmt || `${date}T11:00:00+0530`, created_time: `${date}T10:30:00+0530`, custom_fields: o.cf || [], line_items: lines };
}
const devxCf = (cat = 'Managed Space ', city = 'Ahmedabad') => [cfVal('f_cat', 'cf_invoice_category', 'Invoice Category', cat), cfVal('f_sec', 'cf_sector', 'Sector', 'Consulting services'),
  cfVal('f_mod', 'cf_model_wise_revenue', 'Model wise Revenue', 'Straight Lease Model'), cfVal('f_tier', 'cf_tier_wise_revenue', 'Tier wise Revenue', 'Tier - 2'),
  cfVal('f_city', 'cf_city_wise_revenue', 'City Wise Revenue', city), cfVal('f_brk', 'cf_broker_non_broker', 'Broker/Non Broker', 'Direct Sale')];

function world() {
  const devx = {
    fields: {
      invoice: [cfDef('f_cat', 'cf_invoice_category', 'Invoice Category', ['Co-working Space', 'Managed Space ', 'Event Room '], true), cfDef('f_sec', 'cf_sector', 'Sector', ['Consulting services', 'Information Technology (IT)']),
        cfDef('f_mod', 'cf_model_wise_revenue', 'Model wise Revenue', ['Straight Lease Model', 'Revenue Share']), cfDef('f_tier', 'cf_tier_wise_revenue', 'Tier wise Revenue', ['Tier - 1', 'Tier - 2']),
        cfDef('f_city', 'cf_city_wise_revenue', 'City Wise Revenue', ['Ahmedabad', 'Pune']), cfDef('f_brk', 'cf_broker_non_broker', 'Broker/Non Broker', ['Broker ', 'Direct Sale']),
        cfDef('f_bill', 'cf_bill_id', 'Bill ID', null)],
      item: [{ field_id: 'fi1', api_name: 'cf_managed_space_seat_billed', field_name_formatted: 'Managed Space Seat (Billed)', data_type: 'number', is_custom_field: true },
        { field_id: 'fi2', api_name: 'cf_managed_space_sqft', field_name_formatted: 'Managed Space Sqft', data_type: 'decimal', is_custom_field: true },
        { field_id: 'fi3', api_name: 'cf_no_of_seat', field_name_formatted: 'No of Seat', data_type: 'number', is_custom_field: true }],
    },
    coa: [{ account_id: 'a_mgd', account_name: 'Revenue from Managed office Spaces', account_type: 'income', is_active: true },
      { account_id: 'a_cw', account_name: 'Revenue from Co-working office Spaces', account_type: 'income', is_active: true },
      { account_id: 'a_oth', account_name: 'Other Income', account_type: 'other_income', is_active: true },
      { account_id: 'a_ar', account_name: 'Accounts Receivable', account_type: 'accounts_receivable', is_active: true }],
    items: [{ item_id: 'it_ms', name: 'Managed office Space', cf_managed_space_seat_billed: '122', cf_managed_space_sqft: '9000.5' }, { item_id: 'it_cr', name: 'Conference Room' }],
    branches: [{ id: 'b1', name: 'Amd_Capital One', state: 'Gujarat', state_code: 'GJ', active: true }],
    invoices: {
      I1: invoice('I1', 'IN/26-27/GJ/0001', '2026-11-05', 'paid', 'MIZUHO CAPSAVE FINANCE PRIVATE LIMITED',
        [line('L1', 'it_ms', 'Managed office Space', 100000, { seats: 100, month: 'November' }), line('L2', 'it_cr', 'Conference Room', 20000, { seats: 0, month: 'November', acc: 'a_cw', accName: 'Revenue from Co-working office Spaces' })],
        { cf: devxCf(), withheld: 12000 }),
      I2: invoice('I2', 'IN/26-27/GJ/0002', '2026-12-10', 'overdue', 'DEV ACCELERATOR LIMITED',
        [line('L3', 'it_ms', 'Managed office Space', 50000, { seats: 50, month: 'December' }), line('L4', 'it_x', 'Parking', 50000, { month: 'December', acc: 'a_cw', accName: 'Revenue from Co-working office Spaces' })],
        { cf: devxCf('Co-working Space'), discount_total: 5000, balance: 100 }),
      I3: invoice('I3', 'IN/26-27/GJ/0003', '2026-12-20', 'draft', 'ABC TRADERS', [line('L5', 'it_cr', 'Conference Room', 3000, { seats: 0, month: 'December' })], { cf: devxCf('Event Room ') }),
      I4: invoice('I4', 'IN/26-27/GJ/0004', '2026-10-01', 'void', 'XYZ LLP', [line('L7', 'it_cr', 'Conference Room', 999)], { cf: devxCf() }),
      I5: invoice('I5', 'IN/26-27/GJ/0005', '2026-04-10', 'paid', 'PQR PRIVATE LIMITED', [line('L6', 'it_cw', 'Co-working', 10000, { seats: 2, month: 'April', acc: 'a_cw', accName: 'Revenue from Co-working office Spaces' })], { cf: devxCf('Co-working Space') }),
      OLD: invoice('OLD', 'IN/25-26/GJ/0999', '2026-03-20', 'paid', 'PQR PRIVATE LIMITED', [line('LO', 'it_ms', 'Managed office Space', 7000, { seats: 7 })], { cf: devxCf() }),
    },
    creditnotes: {
      CN1: creditnote('CN1', 'CN/26-27/GJ/0001', '2026-12-01', 'closed', 'MIZUHO CAPSAVE FINANCE PRIVATE LIMITED',
        [line('CL1', 'it_ms', 'Managed office Space', 20000, { seats: 20, seatId: SEAT_CN, extra: { invoice_id: 'I1', invoice_item_id: 'L1' } })], { invoice_id: 'I1', invoice_number: 'IN/26-27/GJ/0001' }),
      CN2: creditnote('CN2', 'CN/26-27/GJ/0002', '2026-11-20', 'open', 'PQR PRIVATE LIMITED',
        [line('CL2', 'it_ms', 'Managed office Space', 7000, { seats: 7, seatId: SEAT_CN, extra: { invoice_id: 'OLD', invoice_item_id: 'LO' } })], { invoice_id: 'OLD', invoice_number: 'IN/25-26/GJ/0999' }),
      CN3: creditnote('CN3', 'CN/26-27/GJ/0003', '2026-12-02', 'void', 'MIZUHO CAPSAVE FINANCE PRIVATE LIMITED', [line('CL3', 'it_ms', 'Managed office Space', 1, { extra: { invoice_item_id: 'L1' } })]),
      CN4: creditnote('CN4', 'CN/26-27/GJ/0004', '2026-12-15', 'closed', 'DEV ACCELERATOR LIMITED', [line('CL4', 'it_ms', 'Managed office Space', 5000, { seats: 5, seatId: SEAT_CN })], { invoice_id: 'I2' }),
    },
    journals: {
      J1: { journal_id: 'J1', entry_number: 'JR/26-27/GJ/0100', journal_date: '2026-10-01', status: 'published', branch_name: 'Amd_Capital One', notes: 'Sales Provision', line_items: [
        { line_id: 'JL1', account_id: 'a_mgd', account_name: 'Revenue from Managed office Spaces', customer_id: 'c_z', customer_name: 'ZETA PRIVATE LIMITED', debit_or_credit: 'credit', amount: 30000, description: 'Sales Provision' },
        { line_id: 'JL2', account_id: 'a_ar', account_name: 'Accounts Receivable', customer_id: 'c_z', customer_name: 'ZETA PRIVATE LIMITED', debit_or_credit: 'debit', amount: 30000, description: '' }] },
      J2: { journal_id: 'J2', entry_number: 'JR/26-27/GJ/0101', journal_date: '2026-11-01', status: 'published', branch_name: 'Amd_Capital One', notes: 'Provision reversal', line_items: [
        { line_id: 'JL3', account_id: 'a_cw', account_name: 'Revenue from Co-working office Spaces', customer_id: 'c_z', customer_name: 'ZETA PRIVATE LIMITED', debit_or_credit: 'debit', amount: 5000, description: '' },
        { line_id: 'JL4', account_id: 'a_ar', account_name: 'Accounts Receivable', customer_id: 'c_z', customer_name: 'ZETA PRIVATE LIMITED', debit_or_credit: 'credit', amount: 5000, description: '' }] },
    },
  };
  const neddle = {
    fields: { invoice: [cfDef('n_make', 'cf_make', 'Make', null)], item: [] },
    coa: [{ account_id: 'n_sales', account_name: 'Sales', account_type: 'income', is_active: true }],
    items: [], branches: null,
    invoices: { N1: invoice('N1', 'NEDDLE/26-27/001', '2026-09-15', 'paid', 'Saasjoy Solutions Private Limited', [line('NL1', 'n_it', 'Furniture & Fixtures', 80000, { acc: 'n_sales', accName: 'Sales' })], { pos: 'MH', branch: 'Head Office', branch_id: 'nb' }) },
    creditnotes: {}, journals: {},
  };
  const saasjoy = {
    fields: { invoice: [], item: [] },
    coa: [{ account_id: 's_sales', account_name: 'Sales', account_type: 'income', is_active: true }],
    items: [], branches: null,
    invoices: { S1: invoice('S1', 'SJ/26-27/000065', '2026-12-14', 'overdue', 'EEZILY NETWORK PRIVATE LIMITED',
      [line('SL1', 's_it', 'Sale of services', 10000, { acc: 's_sales', accName: 'Sales', tds: 1000 }), line('SL2', 's_it', 'Sale of services', 5000, { acc: 's_sales', accName: 'Sales', tds: 500 })], { pos: 'GJ', branch: '', branch_id: '' }) },
    creditnotes: {}, journals: {},
  };
  return { orgs: { [DEVX]: devx, [NEDDLE]: neddle, [SAASJOY]: saasjoy }, pageSize: 2 };
}

const gone = () => Object.assign(new Error('Zoho: The requested resource does not exist. (code 1002)'), { response: { status: 404, data: { code: 1002 } } });

/** Zoho stand-in over `world`; `calls` lists every GET */
function fakeZr(w) {
  const calls = [];
  const W = org => { const x = w.orgs[org]; if (!x) throw new Error(`unknown organisation ${org}`); return x; };
  const listRowInv = d => ({ invoice_id: d.invoice_id, invoice_number: d.invoice_number, date: d.date, status: d.status, customer_name: d.customer_name, branch_name: d.branch_name,
    total: d.total, balance: d.balance, last_modified_time: d.last_modified_time, created_time: d.created_time });
  const listRowCn = d => ({ creditnote_id: d.creditnote_id, creditnote_number: d.creditnote_number, date: d.date, status: d.status, customer_name: d.customer_name, branch_name: d.branch_name,
    total: d.total, balance: d.balance, last_modified_time: d.last_modified_time, created_time: d.created_time });
  async function get(org, p, params = {}) {
    calls.push({ org, path: p, params });
    const o = W(org); let m;
    if (p === '/settings/fields') return { fields: o.fields[params.entity] || [] };
    if ((m = p.match(/^\/invoices\/([\w-]+)$/))) { if (!o.invoices[m[1]]) throw gone(); return { invoice: JSON.parse(JSON.stringify(o.invoices[m[1]])) }; }
    if ((m = p.match(/^\/creditnotes\/([\w-]+)$/))) { if (!o.creditnotes[m[1]]) throw gone(); return { creditnote: JSON.parse(JSON.stringify(o.creditnotes[m[1]])) }; }
    if ((m = p.match(/^\/journals\/([\w-]+)$/))) { if (!o.journals[m[1]]) throw gone(); return { journal: JSON.parse(JSON.stringify(o.journals[m[1]])) }; }
    throw new Error(`unexpected GET ${p}`);
  }
  async function list(org, p, key, params = {}, { onPage, maxPages = 100 } = {}) {
    calls.push({ org, path: p, params, list: true });
    const o = W(org);
    let rows;
    const sortBy = (arr, f) => arr.sort((a, b) => String(b[f]).localeCompare(String(a[f])));
    if (p === '/invoices') rows = sortBy(Object.values(o.invoices).map(listRowInv), params.sort_column || 'date');
    else if (p === '/creditnotes') rows = sortBy(Object.values(o.creditnotes).map(listRowCn), params.sort_column || 'date');
    else if (p === '/chartofaccounts') rows = params.filter_by === 'AccountType.Income' ? o.coa.filter(a => ['income', 'other_income'].includes(a.account_type)) : o.coa.filter(a => a.account_type !== 'income');
    else if (p === '/items') rows = o.items.slice();
    else if (p === '/chartofaccounts/transactions') {
      rows = [];
      for (const j of Object.values(o.journals)) {
        if (j.journal_date < params.date_start || j.journal_date > params.date_end) continue;
        for (const l of j.line_items) if (l.account_id === params.account_id) rows.push({ transaction_type: 'journal', transaction_id: j.journal_id, transaction_date: j.journal_date,
          account_id: l.account_id, debit_amount: l.debit_or_credit === 'debit' ? l.amount : '', credit_amount: l.debit_or_credit === 'credit' ? l.amount : '' });
      }
      if (params.transaction_type !== 'journal') rows.push({ transaction_type: 'invoice', transaction_id: 'Ix', transaction_date: params.date_start, credit_amount: 1 });
    } else throw new Error(`unexpected list ${p}`);
    const size = w.pageSize || 200;
    const all = [];
    for (let i = 0, page = 1; page <= maxPages; i += size, page++) {
      const chunk = rows.slice(i, i + size);
      const more = i + size < rows.length;
      if (onPage) { const go = await onPage(chunk, page, {}); if (go === false) return { rows: all, pages: page, complete: false }; } else all.push(...chunk);
      if (!more || !chunk.length) return { rows: all, pages: page, complete: true };
    }
    throw new Error('too many pages');
  }
  async function listBranches(org) { calls.push({ org, path: '/branches' }); const b = W(org).branches; if (!b) throw new Error('Zoho: branches are not enabled'); return b; }
  const isGone = e => !!(e && e.response && e.response.status === 404);
  const errText = e => e.message;
  return { get, list, listBranches, isGone, errText, calls };
}

module.exports = { tempStore, world, fakeZr, DEVX, NEDDLE, SAASJOY, invoice, creditnote, line, devxCf, monthTag, SEAT_INV, SEAT_CN };
