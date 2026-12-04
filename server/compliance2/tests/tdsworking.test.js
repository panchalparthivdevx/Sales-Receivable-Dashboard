/**
 * TDS → Workings ("TDS Transaction Wise Detailed Working" from Zoho Books). Logic first (lib/tdsWorking.js), then the routes against a
 * stand-in Zoho reader. ALL data is SYNTHETIC — no real Zoho organisation, vendor or document.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const TW = require('../lib/tdsWorking');

const { call } = H;
const ok = r => { assert.ok(r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };

// ── Pure logic ────────────────────────────────────────────────────────────────
test('periods: month / quarter / half year inside the FY; compulsory and ordered', () => {
  assert.deepEqual(TW.periodMonths('2026-27', 'month', '2026-04', '2026-06'), ['2026-04', '2026-05', '2026-06']);
  assert.deepEqual(TW.periodMonths('2026-27', 'month', '2027-03', '2027-03'), ['2027-03']);
  assert.deepEqual(TW.periodMonths('2026-27', 'quarter', 'Q3', 'Q4'), ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
  assert.deepEqual(TW.periodMonths('2026-27', 'half', 'H1', 'H1'), ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']);
  assert.throws(() => TW.periodMonths('', 'month', '2026-04', '2026-04'), /financial year/);
  assert.throws(() => TW.periodMonths('2026-27', '', 'Q1', 'Q1'), /period/);
  assert.throws(() => TW.periodMonths('2026-27', 'month', '2026-03', '2026-04'), /inside FY 2026-27/);
  assert.throws(() => TW.periodMonths('2026-27', 'quarter', 'Q3', 'Q1'), /after/);
  assert.equal(TW.sectionFromName('TDS 194C'), '194C');
  assert.equal(TW.sectionFromName('194J technical services'), '194J');
  assert.equal(TW.sectionFromName('194Q - TDS ON PURCHASSING GOODS'), '194Q');
  assert.equal(TW.sectionFromName('TDS 193'), '193');
  assert.equal(TW.sectionFromName('Intermediate TDS Payable'), '');
  // a rate's section (real DevX rate names, 3 Dec 2026): its name, else Zoho's specific type
  assert.equal(TW.taxSection({ name: '194C_TDS Receivable [1%]', specific_type: 'contract_payments_individual_or_huf' }), '194C');
  assert.equal(TW.taxSection({ name: 'Professional Fees [10%]', specific_type: 'professional_fees' }), '194J');
  assert.equal(TW.taxSection({ name: 'Payment of contractors for Others [2%]', specific_type: '194C' }), '194C');
  assert.equal(TW.taxSection({ name: 'NA_Professional Fees [10%]', specific_type: 'professional_fees' }), '194J');
});

test('TDS per rate on a document: line-level basic, the posted (rounded) amount, sub-total only for a single rate', () => {
  // line level, as Zoho returns it (3 Dec 2026): two lines carry 194C 1 %, one line has no TDS
  const g = TW.tdsGroups({ sub_total: 30000, tds_summary: [{ tds_tax_id: 'T1', tds_name: '194C', tds_percentage: 1, tds_amount: 227 }],
    line_items: [{ item_total: 10575, tds_tax_id: 'T1', tds_tax_amount: 105.75, line_item_tds: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 105.75 }] },
      { item_total: 12117, tds_tax_id: 'T1', tds_tax_amount: 121.17, line_item_tds: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 121.17 }] },
      { item_total: 7308, tds_tax_id: '' }] });
  assert.deepEqual(g, [{ tax_id: 'T1', name: '194C', pct: 1, tds: 227, base: 22692 }]);
  // entity level without line detail → the sub-total is the basic amount
  assert.deepEqual(TW.tdsGroups({ sub_total: 5000, tds_tax_id: 'T2', tds_tax_name: '194J (10%)', tds_percent: '10', tds_amount: 500, line_items: [{ item_total: 5000 }] }),
    [{ tax_id: 'T2', name: '194J (10%)', pct: 10, tds: 500, base: 5000 }]);
  // two rates, no line detail → the basic cannot be split: null, never a guess
  const two = TW.tdsGroups({ sub_total: 9000, tds_summary: [{ tds_tax_id: 'T1', tds_amount: 50 }, { tds_tax_id: 'T2', tds_amount: 400 }], line_items: [] });
  assert.deepEqual(two.map(x => x.base), [null, null]);
  assert.deepEqual(TW.tdsGroups({ sub_total: 100, line_items: [] }), [], 'no TDS → nothing');
});

test('working: mapped accounts only; vendor credits negative; journal deposits left out; unmapped and unknown rates counted; PAN from Zoho or GSTIN', () => {
  const doc = {
    bills: {
      B1: { id: 'B1', no: 'INV-1', date: '2026-04-05', vendor_id: 'V1', vendor_name: 'Alpha Services', gst_no: '', detail: true, groups: [{ tax_id: 'T1', name: '194C', pct: 1, tds: 227, base: 22692 }] },
      B2: { id: 'B2', no: 'INV-2', date: '2026-04-09', vendor_id: 'V2', vendor_name: 'Beta Works', gst_no: '24AAACZ1234Q1Z5', detail: true, groups: [{ tax_id: 'T9', name: '194H', pct: 2, tds: 40, base: 2000 }] },
      B3: { id: 'B3', no: 'INV-3', date: '2026-04-10', vendor_id: 'V2', detail: true, groups: [{ tax_id: 'TX', name: 'old rate', tds: 15, base: 1500 }] },
      B4: { id: 'B4', no: 'INV-4', date: '2026-04-11', detail: false },
    },
    vendor_credits: { C1: { id: 'C1', no: 'DN-1', date: '2026-04-20', vendor_id: 'V2', vendor_name: 'Beta Works', gst_no: '24AAACZ1234Q1Z5', detail: true, groups: [{ tax_id: 'T1', name: '194C', tds: 50, base: 5000 }] } },
    journals: {
      J1: { id: 'J1', no: 'JR-1', date: '2026-04-30', detail: true, lines: [{ acc: 'EXP', dc: 'debit', amount: 100000 }, { acc: 'AP', dc: 'credit', amount: 90000, cust: 'V1', cust_name: 'Alpha Services' }, { acc: 'A194J', dc: 'credit', amount: 10000 }] },
      J2: { id: 'J2', no: 'JR-2', date: '2026-04-07', detail: true, lines: [{ acc: 'A194C', dc: 'debit', amount: 5000 }, { acc: 'BANK', dc: 'credit', amount: 5000 }] },
      J3: { id: 'J3', no: 'JR-3', date: '2026-04-15', detail: true, lines: [{ acc: 'EXP', dc: 'debit', amount: 3000 }, { acc: 'A194C', dc: 'credit', amount: 30 }, { acc: 'A194J', dc: 'credit', amount: 300 }, { acc: 'AP', dc: 'credit', amount: 2670 }] },
      J4: { id: 'J4', no: 'JR-4', date: '2026-04-16', detail: true, lines: [{ acc: 'EXP', dc: 'debit', amount: 10 }, { acc: 'BANK', dc: 'credit', amount: 10 }] },
    },
  };
  const w = TW.buildWorking({
    monthDocs: [{ ym: '2026-04', doc }],
    mapping: [{ account_id: 'A194C', section: '194C', name: 'TDS 194C' }, { account_id: 'A194J', section: '194J', name: 'TDS 194J' }],
    taxes: { T1: { account_id: 'A194C' }, T9: { account_id: 'A194H', account_name: 'TDS 194H' } },
    types: { EXP: 'expense', AP: 'accounts_payable', BANK: 'bank', A194C: 'other_current_liability', A194J: 'other_current_liability' },
    vendors: { V1: ['ABCDE1234F', ''], V2: ['', ''] },
    notes: { 'bill:B1:T1': { text: 'checked with the agreement' } },
  });
  assert.deepEqual(w.rows.map(r => [r.date, r.type, r.number, r.section, r.basic, r.tds]), [
    ['2026-04-05', 'Bill', 'INV-1', '194C', 22692, 227],
    ['2026-04-15', 'Journal', 'JR-3', '194C', null, 30],
    ['2026-04-15', 'Journal', 'JR-3', '194J', null, 300],
    ['2026-04-20', 'Vendor credit', 'DN-1', '194C', -5000, -50],
    ['2026-04-30', 'Journal', 'JR-1', '194J', 100000, 10000],
  ]);
  const b1 = w.rows[0], dn = w.rows[3], j1 = w.rows[4];
  assert.equal(b1.pan, 'ABCDE1234F'); assert.equal(b1.pan_source, 'zoho'); assert.equal(b1.remark, 'checked with the agreement');
  assert.equal(dn.pan, 'AAACZ1234Q'); assert.equal(dn.pan_source, 'gstin', 'no PAN on the vendor → read from the GSTIN, and said so');
  assert.equal(j1.vendor_name, 'Alpha Services'); assert.equal(j1.pan, 'ABCDE1234F', 'the journal vendor is the one contact on its lines');
  assert.ok(w.rows[1].several_tds_lines, 'two TDS lines in one journal → no basic split is guessed');
  assert.equal(w.totals.tds, 10507); assert.equal(w.totals.basic, 117692); assert.equal(w.totals.basic_missing, 2);
  assert.deepEqual(w.totals.by_section.map(s => [s.section, s.count, s.tds]), [['194C', 3, 207], ['194J', 2, 10300]]);
  assert.deepEqual(w.excluded.unmapped, [{ account_id: 'A194H', account: 'TDS 194H', count: 1, tds: 40 }]);
  assert.equal(w.excluded.unknown_tax.count, 1); assert.deepEqual(w.excluded.unknown_tax.names, ['old rate']);
  assert.deepEqual(w.excluded.deposits, { count: 1, tds: -5000, numbers: ['JR-2'] });
  assert.equal(w.excluded.pending.bill, 1, 'a document not read yet is counted, not shown with made-up figures');
  assert.deepEqual(w.excluded.pending_months, { '2026-04': { bill: 1, vendor_credit: 0, journal: 0 } }, 'and the month it belongs to is named');
  assert.deepEqual(w.excluded.journals, { read: 4, on_mapped: 3 });
  // an account mapped without a section (e.g. the parent "TDS Payable"): the section comes from the rate
  const parent = TW.buildWorking({ monthDocs: [{ ym: '2026-04', doc: { bills: { P1: { id: 'P1', no: 'PF-1', date: '2026-04-03', vendor_id: 'V1', detail: true, groups: [{ tax_id: 'T5', name: 'Professional Fees', tds: 1000, base: 10000 }] } } } }],
    mapping: [{ account_id: 'APARENT', section: '', name: 'TDS Payable' }], taxes: { T5: { account_id: 'APARENT', section: '194J' } } });
  assert.equal(parent.rows[0].section, '194J');
  // without account types the deposit cannot be told apart → kept (and no basic for journals)
  const noTypes = TW.buildWorking({ monthDocs: [{ ym: '2026-04', doc }], mapping: [{ account_id: 'A194C', section: '194C', name: 'TDS 194C' }], taxes: { T1: { account_id: 'A194C' } } });
  assert.ok(noTypes.rows.some(r => r.number === 'JR-2' && r.tds === -5000));
});

test('mapping: only liability accounts of the organisation; section from the name unless typed; duplicates dropped', () => {
  const coa = { liab: [{ account_id: 'A194C', name: 'TDS 194C', parent: 'TDS Payable', type: 'other_current_liability' }, { account_id: 'AINT', name: 'Intermediate TDS Payable', parent: '', type: 'other_current_liability' }] };
  assert.deepEqual(TW.cleanMapping([{ account_id: 'A194C' }, { account_id: 'A194C', section: 'x' }, { account_id: 'AINT', section: '194J <b>' }], coa).map(a => [a.account_id, a.section]), [['A194C', '194C'], ['AINT', '194J b']]);
  assert.throws(() => TW.cleanMapping([{ account_id: 'R194C' }], coa), /not a liability account/);
  assert.throws(() => TW.cleanMapping('A194C', coa), /list of accounts/);
});

// ── Routes against a stand-in Zoho ────────────────────────────────────────────
/** A synthetic Zoho organisation. `calls` records every GET; `state` can be changed between fetches. */
function fakeZoho() {
  const calls = [];
  const acc = (id, name, type, parent = '') => ({ account_id: id, account_name: name, account_type: type, parent_account_name: parent, is_active: true });
  const state = {
    coa: [acc('A194C', 'TDS 194C', 'other_current_liability', 'TDS Payable'), acc('A194J', 'TDS 194J', 'other_current_liability', 'TDS Payable'), acc('A194H', 'TDS 194H', 'other_current_liability', 'TDS Payable'),
      acc('AINT', 'Intermediate TDS Payable', 'other_current_liability'), acc('APAY', 'Accounts Payable', 'accounts_payable'), acc('R194C', '194C', 'other_current_asset', 'TDS Receivable'),
      acc('EXP', 'Property Maintenance', 'expense'), acc('BANK', 'Synthetic Bank', 'bank')],
    taxes: { T1: { tax_name: '194C', tax_name_formatted: '194C [1%]', tax_percentage: 1, tds_payable_account_id: 'A194C', tax_account_id: 'R194C' }, T2: { tax_name: '194J', tax_name_formatted: '194J [10%]', tax_percentage: 10, tds_payable_account_id: 'A194J' },
      T9: { tax_name: '194H', tax_name_formatted: '194H [2%]', tax_percentage: 2, tds_payable_account_id: 'A194H' } },
    listedTaxes: ['T1', 'T2'],                                        // T9 is found on a bill and read then
    vendors: [{ contact_id: 'V1', pan_no: 'ABCDE1234F', gst_no: '' }, { contact_id: 'V2', pan_no: '', gst_no: '24AAACZ1234Q1Z5' }],
    bills: [
      { bill_id: 'B1', bill_number: 'INV-1', date: '2026-04-05', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', tds_total: 227, last_modified_time: 't1', created_time: '1' },
      { bill_id: 'B2', bill_number: 'INV-2', date: '2026-04-06', status: 'open', vendor_id: 'V2', vendor_name: 'Beta Works', tds_total: 0, last_modified_time: 't1', created_time: '2' },
      { bill_id: 'B3', bill_number: 'INV-3', date: '2026-04-07', status: 'draft', vendor_id: 'V2', vendor_name: 'Beta Works', tds_total: 10, last_modified_time: 't1', created_time: '3' },
      { bill_id: 'B4', bill_number: 'INV-4', date: '2026-04-08', status: 'paid', vendor_id: 'V2', vendor_name: 'Beta Works', gst_no: '24AAACZ1234Q1Z5', tds_total: 40, last_modified_time: 't1', created_time: '4' },
      // May: three bills over two pages, and the ascending reading loses one at the page boundary
      ...[1, 2, 3].map(i => ({ bill_id: `M${i}`, bill_number: `MAY-${i}`, date: '2026-05-10', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', tds_total: 100, last_modified_time: 't1', created_time: `1${i}` })),
    ],
    details: {
      B1: { bill_id: 'B1', bill_number: 'INV-1', date: '2026-04-05', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', sub_total: 30000, last_modified_time: 't1',
        tds_summary: [{ tds_tax_id: 'T1', tds_name: '194C', tds_percentage: 1, tds_amount: 227 }],
        line_items: [{ item_total: 10575, line_item_tds: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 105.75 }] }, { item_total: 12117, line_item_tds: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 121.17 }] }, { item_total: 7308 }] },
      B4: { bill_id: 'B4', bill_number: 'INV-4', date: '2026-04-08', status: 'paid', vendor_id: 'V2', vendor_name: 'Beta Works', gst_no: '24AAACZ1234Q1Z5', sub_total: 2000, last_modified_time: 't1', tds_tax_id: 'T9', tds_tax_name: '194H (2%)', tds_percent: '2', tds_amount: 40, line_items: [] },
      ...Object.fromEntries([1, 2, 3].map(i => [`M${i}`, { bill_id: `M${i}`, bill_number: `MAY-${i}`, date: '2026-05-10', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', sub_total: 10000, last_modified_time: 't1', tds_summary: [{ tds_tax_id: 'T2', tds_name: '194J', tds_percentage: 1, tds_amount: 100 }], line_items: [] }])),
      VC1: { vendor_credit_id: 'VC1', vendor_credit_number: 'DN-1', date: '2026-04-20', status: 'open', vendor_id: 'V2', vendor_name: 'Beta Works', gst_no: '24AAACZ1234Q1Z5', sub_total: 5000, last_modified_time: 't1', tds_summary: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 50 }], line_items: [] },
      J1: { journal_id: 'J1', entry_number: 'JR-1', journal_date: '2026-04-30', status: 'published', last_modified_time: 't1', line_items: [{ account_id: 'EXP', debit_or_credit: 'debit', amount: 100000 }, { account_id: 'APAY', debit_or_credit: 'credit', amount: 90000, customer_id: 'V1', customer_name: 'Alpha Services' }, { account_id: 'A194J', debit_or_credit: 'credit', amount: 10000 }] },
      J2: { journal_id: 'J2', entry_number: 'JR-2', journal_date: '2026-04-07', status: 'published', last_modified_time: 't1', line_items: [{ account_id: 'A194C', debit_or_credit: 'debit', amount: 5000 }, { account_id: 'BANK', debit_or_credit: 'credit', amount: 5000 }] },
    },
    vcs: [{ vendor_credit_id: 'VC1', vendor_credit_number: 'DN-1', date: '2026-04-20', status: 'open', vendor_id: 'V2', vendor_name: 'Beta Works', last_modified_time: 't1', created_time: '1' }],
    journals: [{ journal_id: 'J1', entry_number: 'JR-1', journal_date: '2026-04-30', status: 'published', last_modified_time: 't1' }, { journal_id: 'J2', entry_number: 'JR-2', journal_date: '2026-04-07', status: 'published', last_modified_time: 't1' },
      { journal_id: 'J3', entry_number: 'JR-3', journal_date: '2026-04-09', status: 'draft', last_modified_time: 't1' }],
    ignoreDates: false,
  };
  const inMonth = (rows, field, p) => (state.ignoreDates ? rows : rows.filter(r => r[field] >= p.date_start && r[field] <= p.date_end))
    .filter(r => !(state.lostInRanges && r.journal_id === state.lostInRanges && p.date_start !== p.date_end && p.response_option !== 2));   // Zoho's count still has it
  const listOf = (rows, key, p) => {
    if (p.response_option === 2) return { page_context: { total: rows.length } };
    if (rows.length <= 2) return { [key]: rows, page_context: { has_more_page: false } };
    // more than one page (2 a page here): in the ascending reading page 2 repeats the last row of page 1 and loses the next one
    // (what Zoho does when rows sort alike); the descending reading is complete
    const chunk = list => list.reduce((a, r, i) => { if (i % 2 === 0) a.push([]); a[a.length - 1].push(r); return a; }, []);
    const pages = p.sort_order === 'A' ? chunk(rows).map((pg, i) => (i === 1 ? [rows[1], ...pg.slice(1)] : pg)) : chunk(rows.slice().reverse());
    return { [key]: pages[p.page - 1] || [], page_context: { has_more_page: p.page < pages.length } };
  };
  const zr = {
    errText: e => e.message, isGone: e => !!(e && e.response && e.response.status === 404),
    async get(org, path, params = {}, opts = {}) {
      if (opts.before) await opts.before();
      calls.push({ org, path, params });
      if (path === '/chartofaccounts') return { chartofaccounts: state.coa, page_context: { has_more_page: false } };
      // like Zoho: only the active rates by default, every rate (inactive / expired too) with filter_by=Taxes.All
      if (path === '/settings/taxes') return { taxes: (params.filter_by === 'Taxes.All' ? Object.keys(state.taxes) : state.listedTaxes).map(id => ({ tax_id: id, tax_type: 'tds_tax', last_modified_time: state.taxes[id].last_modified_time || 'x' })) };
      if (path.startsWith('/settings/taxes/')) { const id = path.split('/').pop(); return { tax: { tax_id: id, ...state.taxes[id] } }; }
      if (path === '/contacts') return { contacts: state.vendors, page_context: { has_more_page: false } };
      if (path === '/bills') return listOf(inMonth(state.bills, 'date', params), 'bills', params);
      if (path === '/vendorcredits') return listOf(inMonth(state.vcs, 'date', params), 'vendor_credits', params);
      if (path === '/journals') return listOf(inMonth(state.journals, 'journal_date', params), 'journals', params);
      const m = /^\/(bills|vendorcredits|journals)\/(.+)$/.exec(path);
      if (m) {
        const d = state.details[m[2]];
        if (!d) throw Object.assign(new Error('Not found'), { response: { status: 404, data: { code: 1002 } } });
        return { [{ bills: 'bill', vendorcredits: 'vendor_credit', journals: 'journal' }[m[1]]]: d };
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  return { zr, calls, state };
}

async function fetchAll(user, body) {
  let r = ok(await call(user, 'POST', '/tdsw/sync', body));
  for (let i = 0; r.more && i < 50; i++) r = ok(await call(user, 'POST', '/tdsw/sync', { entity_id: body.entity_id }));
  return r;
}

test.before(() => H.start());
test.after(() => H.stop());

test('routes: map the TDS accounts, fetch a period from Zoho, the working, remarks, rights, demo and re-fetch of changes only', async () => {
  const Z = fakeZoho();
  require('..').init({ zr: Z.zr, tdsWorking: { ratePerMin: 600000, concurrency: 3 } });
  const ent = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Books Pvt Ltd', short_code: 'SYNB', type: 'PRIVATE', pan: 'ZZZCB8301K', cin: 'U74999GJ2019PTC830001', zoho_org_id: '90000000001' })).record;
  const bare = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Bare LLP', short_code: 'SYNX', type: 'LLP', pan: 'ZZZFB8302L', llpin: 'ABC-8302' })).record;
  const q = `entity_id=${ent.id}&fy=2026-27&period=month&from=2026-04&to=2026-05`;

  // nothing mapped yet: the working says so; fetching is refused
  assert.equal(ok(await call('c', 'GET', `/tdsw/working?${q}`)).no_mapping, true);
  assert.match((await call('m', 'POST', '/tdsw/sync', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' })).body.error, /Map the TDS accounts first/);
  // mapping: master only; the list = liability accounts, TDS ones suggested, with the rates that post to them
  assert.equal((await call('c', 'GET', `/tdsw/accounts?entity_id=${ent.id}`)).status, 403);
  const list = ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`));
  assert.ok(!list.accounts.some(a => a.account_id === 'R194C' || a.account_id === 'EXP'), 'assets and expenses are not offered');
  const a194c = list.accounts.find(a => a.account_id === 'A194C');
  assert.equal(a194c.suggested, true); assert.equal(a194c.section, '194C'); assert.deepEqual(a194c.rates, ['194C [1%]']);
  assert.equal(list.accounts.find(a => a.account_id === 'APAY').suggested, false);
  assert.equal((await call('c', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'A194C' }] })).status, 403);
  assert.equal((await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'EXP' }] })).status, 400);
  const map = ok(await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'A194C' }, { account_id: 'A194J' }] })).mapping;
  assert.deepEqual(map.accounts.map(a => [a.name, a.section]), [['TDS 194C', '194C'], ['TDS 194J', '194J']]);

  // fetch April + May: rights first
  assert.equal((await call('c', 'POST', '/tdsw/sync', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' })).status, 403);
  assert.equal((await call('aud', 'POST', '/tdsw/sync', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' })).status, 403, 'auditors read only');
  assert.match((await call('m', 'POST', '/tdsw/sync', { entity_id: bare.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04' })).body.error, /no Zoho Books organisation id/);
  const done = await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' });
  assert.equal(done.more, false); assert.equal(done.error, null);
  assert.ok(Z.calls.every(c => c.org === '90000000001'), 'every call is for the company\'s own organisation');
  assert.ok(Z.calls.every(c => !/chartofaccounts\/transactions/.test(c.path)), 'the account-transactions report is not used');
  const detailIds = Z.calls.filter(c => /^\/(bills|vendorcredits|journals)\/./.test(c.path)).map(c => c.path.split('/').pop()).sort();
  assert.deepEqual(detailIds, ['B1', 'B4', 'J1', 'J2', 'M1', 'M2', 'M3', 'VC1'], 'details only for bills with TDS (no drafts), every vendor credit and published journal');
  assert.ok(Z.calls.some(c => c.path === '/settings/taxes' && c.params.filter_by === 'Taxes.All'), 'every rate is listed, inactive and expired ones too');
  assert.ok(Z.calls.some(c => c.path === '/settings/taxes/T9'), 'the inactive rate on a bill is known before the documents are read');
  assert.equal(Z.calls.filter(c => c.path === '/settings/taxes/T1').length, 1, 'a known, unchanged rate is not read again');
  {
    const U = require('../lib/util');
    const base = U.clock.now();
    U.clock.set(() => base + 13 * 3600e3);                                  // the rate list is older than 12 hours
    const n0 = Z.calls.length;
    ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`));
    const again = Z.calls.slice(n0);
    U.clock.set(() => base);
    assert.ok(again.some(c => c.path === '/settings/taxes'), 'the rate list is read again after 12 hours');
    assert.ok(!again.some(c => c.path.startsWith('/settings/taxes/')), 'unchanged rates are not read in detail again');
  }

  const w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.deepEqual(w.rows.map(r => [r.date, r.type, r.number, r.section, r.vendor_name, r.pan, r.basic, r.tds]), [
    ['2026-04-05', 'Bill', 'INV-1', '194C', 'Alpha Services', 'ABCDE1234F', 22692, 227],
    ['2026-04-20', 'Vendor credit', 'DN-1', '194C', 'Beta Works', 'AAACZ1234Q', -5000, -50],
    ['2026-04-30', 'Journal', 'JR-1', '194J', 'Alpha Services', 'ABCDE1234F', 100000, 10000],
    ['2026-05-10', 'Bill', 'MAY-1', '194J', 'Alpha Services', 'ABCDE1234F', 10000, 100],
    ['2026-05-10', 'Bill', 'MAY-2', '194J', 'Alpha Services', 'ABCDE1234F', 10000, 100],
    ['2026-05-10', 'Bill', 'MAY-3', '194J', 'Alpha Services', 'ABCDE1234F', 10000, 100],
  ], 'the May bill lost at a page boundary is found by the second reading');
  assert.equal(w.totals.tds, 10477);
  assert.deepEqual(w.excluded.unmapped.map(u => [u.account, u.count, u.tds]), [['TDS 194H', 1, 40]], 'TDS on an account not in the mapping is counted, not hidden');
  assert.equal(w.excluded.deposits.count, 1, 'the TDS deposit journal (bank) is not a deduction');
  assert.deepEqual(w.excluded.journals, { read: 2, on_mapped: 2 }, 'every published journal is read; those on the mapped accounts are counted');
  assert.deepEqual(w.excluded.pending_months, {});
  assert.deepEqual(w.missing, []);

  // remarks: typed by a reviewer, kept, shown; auditors cannot
  const key = w.rows[0].key;
  ok(await call('c', 'PUT', '/tdsw/remark', { entity_id: ent.id, key, text: '  Rate checked <ok>  ' }));
  assert.equal((await call('aud', 'PUT', '/tdsw/remark', { entity_id: ent.id, key, text: 'x' })).status, 403);
  assert.equal((await call('c', 'PUT', '/tdsw/remark', { entity_id: ent.id, key: 'other:1', text: 'x' })).status, 400);
  assert.equal(ok(await call('m', 'GET', `/tdsw/working?${q}`)).rows[0].remark, 'Rate checked <ok>');

  // a second fetch reads only new or changed documents; a document gone from Zoho's list drops out; remarks stay
  const before = Z.calls.length;
  Z.state.bills.find(b => b.bill_id === 'B1').last_modified_time = 't2';
  Z.state.details.B1.last_modified_time = 't2'; Z.state.details.B1.tds_summary[0].tds_amount = 230;
  Z.state.bills = Z.state.bills.filter(b => b.bill_id !== 'M3');
  await fetchAll('f', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' });
  const again = Z.calls.slice(before).filter(c => /^\/(bills|vendorcredits|journals)\/./.test(c.path)).map(c => c.path.split('/').pop());
  assert.deepEqual(again, ['B1'], 'only the changed bill is read again');
  const w2 = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.equal(w2.rows[0].tds, 230); assert.equal(w2.rows[0].remark, 'Rate checked <ok>');
  assert.ok(!w2.rows.some(r => r.number === 'MAY-3'));
  const audit = ok(await call('1', 'GET', '/audit?limit=200'));
  const actions = (audit.entries || audit.rows || audit.items || []).map(x => x.action);
  assert.ok(actions.includes('tds_working_mapping_saved') && actions.includes('tds_working_fetch_started'), 'mapping and fetches are in the audit trail');

  // months not fetched are listed as missing; a period outside the FY is refused
  const w3 = ok(await call('c', 'GET', `/tdsw/working?entity_id=${ent.id}&fy=2026-27&period=quarter&from=Q1&to=Q1`));
  assert.deepEqual(w3.missing, ['2026-06']);
  assert.equal((await call('c', 'GET', `/tdsw/working?entity_id=${ent.id}&fy=2026-27&period=month&from=2027-04&to=2027-04`)).status, 400);

  // Zoho ignoring the date filter stops the fetch instead of reading everything
  Z.state.ignoreDates = true;
  const bad = await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-06', to: '2026-06' });
  assert.match(bad.error, /date filter was not applied/);
  Z.state.ignoreDates = false;

  // demo space: no Zoho
  assert.match((await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`, undefined, { space: 'demo' })).body.error, /Live space only/);
  const demoEnt = ok(await call('1', 'GET', '/org', undefined, { space: 'demo' })).entities[0];
  assert.equal(ok(await call('1', 'GET', `/tdsw/working?entity_id=${demoEnt.id}&fy=2026-27&period=month&from=2026-04&to=2026-04`, undefined, { space: 'demo' })).demo, true);
  assert.match((await call('1', 'POST', '/tdsw/sync', { entity_id: demoEnt.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04' }, { space: 'demo' })).body.error, /Live space only/);
});

// ── Returns and Challans ──────────────────────────────────────────────────────
const TC = require('../lib/tdsChallans');

test('challans: compulsory fields, amounts from the working, no transaction paid twice, rounding only, cancel makes them payable again', () => {
  const rows = [
    { key: 'bill:B1:T1', date: '2026-04-05', section: '194C', type: 'Bill', number: 'INV-1', vendor_name: 'Alpha', pan: 'ABCDE1234F', tds: 227 },
    { key: 'vendor_credit:C1:T1', date: '2026-04-20', section: '194C', type: 'Vendor credit', number: 'DN-1', vendor_name: 'Beta', pan: '', tds: -50 },
    { key: 'journal:J1:A194J:0', date: '2026-04-30', section: '194J', type: 'Journal', number: 'JR-1', vendor_name: 'Alpha', pan: 'ABCDE1234F', tds: 10000.4 },
  ];
  const ctx = { rows, entityId: 'E-1', actor: { id: 'u', name: 'Maker' }, today: '2026-05-20' };
  const good = { keys: ['bill:B1:T1', 'vendor_credit:C1:T1'], amount: 177, deposit_date: '2026-05-07', bsr_code: '0510308', challan_no: '12345', file_id: 'F-1', fy: '2026-27', period: { kind: 'month', from: '2026-04', to: '2026-04' } };
  const d = TC.EMPTY();
  const err = (input, re) => assert.throws(() => TC.create(d, input, ctx), e => { assert.match(e.message, re); return true; });
  err({ ...good, keys: [] }, /Select at least one/);
  err({ ...good, amount: '', deposit_date: '', bsr_code: '', challan_no: '', file_id: '' }, /Challan Amount is compulsory.*Date of Deposit is compulsory.*BSR Code is compulsory.*Challan No\. is compulsory.*Attach the challan/);
  err({ ...good, bsr_code: '05103' }, /BSR Code must be 7 digits/);
  err({ ...good, challan_no: '123456' }, /up to 5 digits/);
  err({ ...good, deposit_date: '2026-05-21' }, /future/);
  err({ ...good, deposit_date: '2026-03-31' }, /before FY 2026-27/);
  err({ ...good, amount: 175.5 }, /less than the TDS selected/);
  err({ ...good, keys: ['bill:B9:T1'] }, /no longer in the working/);
  err({ ...good, keys: ['vendor_credit:C1:T1'] }, /add up to no TDS/);
  const c = TC.create(d, { ...good, amount: 176.5 }, ctx);                         // ₹0.50 short on one section: rounding, accepted
  assert.equal(c.selected_total, 177); assert.equal(c.difference, -0.5);
  assert.deepEqual(c.sections, [{ section: '194C', count: 2, tds: 177 }]);
  assert.equal(c.rows[0].tds, 227, 'the amounts are the working\'s, kept as paid');
  err({ ...good, keys: ['bill:B1:T1', 'journal:J1:A194J:0'], challan_no: '2' }, /already paid by challan 12345/);
  err({ ...good, keys: ['journal:J1:A194J:0'], amount: 10001 }, /already recorded/);
  const j = TC.create(d, { ...good, keys: ['journal:J1:A194J:0'], amount: 10100, challan_no: '6' }, ctx);
  assert.equal(j.difference, 99.6, 'paid more: interest / fee shown as the difference');
  assert.equal(TC.index(d).size, 3);
  assert.ok(TC.coversMonth(d, '2026-04')); assert.ok(!TC.coversMonth(d, '2026-05'));
  assert.ok(!TC.coversMonth({ challans: [{ status: 'active', file_id: '', rows: [{ date: '2026-04-05' }] }] }, '2026-04'), 'no challan copy → the monthly task does not close');
  assert.ok(!TC.coversMonth({ challans: [{ status: 'cancelled', file_id: 'F-1', rows: [{ date: '2026-04-05' }] }] }, '2026-04'), 'a cancelled challan does not count');
  assert.throws(() => TC.cancel(d, c.id, 'no', { name: 'F' }), /at least 5 characters/);
  TC.cancel(d, c.id, 'Wrong BSR code typed', { id: 'f', name: 'Filer' });
  assert.equal(d.challans.length, 2, 'a cancelled challan is kept');
  assert.equal(TC.index(d).has('bill:B1:T1'), false, 'its transactions are payable again');
  assert.ok(TC.create(d, { ...good, challan_no: '7' }, ctx));
  assert.throws(() => TC.cancel(d, c.id, 'again please', { name: 'F' }), /already cancelled/);
});

test('routes: Returns and Challans — select sections / transactions, submit with the challan copy, columns in the working, cancel, changes after payment', async () => {
  const Z = fakeZoho();
  require('..').init({ zr: Z.zr, tdsWorking: { ratePerMin: 600000, concurrency: 3 } });
  const ent = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Challan Pvt Ltd', short_code: 'SYNC', type: 'PRIVATE', pan: 'ZZZCC8303K', cin: 'U74999GJ2019PTC830003', zoho_org_id: '90000000003' })).record;
  ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`));
  ok(await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'A194C' }, { account_id: 'A194J' }] }));
  const per = { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-05' };
  await fetchAll('m', per);
  const q = `entity_id=${ent.id}&fy=2026-27&period=month&from=2026-04&to=2026-05`;
  let w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.equal(w.has_challans, false);
  const key = n => w.rows.find(r => r.number === n).key;
  const pdf = Buffer.from('%PDF-1.4\n% synthetic challan copy\n%%EOF\n');
  const file = ok(await call('m', 'POST', '/files', undefined, { form: H.fileForm(pdf, 'challan-194C.pdf', { entity_id: ent.id, kind: 'challan' }) })).file;

  const body = { ...per, keys: [key('INV-1'), key('DN-1')], amount: 177, deposit_date: '2026-05-07', bsr_code: '0510308', challan_no: '40001', file_id: file.id };
  assert.equal((await call('c', 'POST', '/tdsw/challans', body)).status, 403, 'a reviewer does not record challans');
  assert.equal((await call('aud', 'POST', '/tdsw/challans', body)).status, 403);
  assert.match((await call('m', 'POST', '/tdsw/challans', { ...body, bsr_code: '', file_id: '' })).body.error, /BSR Code is compulsory.*Attach the challan/);
  assert.match((await call('m', 'POST', '/tdsw/challans', { ...body, amount: 100000, keys: [key('INV-1'), 'bill:FAKE:T1'] })).body.error, /no longer in the working/);
  const c1 = ok(await call('m', 'POST', '/tdsw/challans', body)).challan;
  assert.equal(c1.selected_total, 177); assert.equal(c1.transactions, 2);
  assert.equal((await call('f', 'POST', '/tdsw/challans', { ...body, challan_no: '40002' })).status, 409, 'paid transactions cannot be paid again');
  // partial payment: one transaction of 194J, with interest
  const c2 = ok(await call('f', 'POST', '/tdsw/challans', { ...body, keys: [key('JR-1')], amount: 10120, challan_no: '40003' })).challan;
  assert.equal(c2.difference, 120);

  // the working now carries the four challan columns' values on the paid rows only
  w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.equal(w.has_challans, true);
  const inv1 = w.rows.find(r => r.number === 'INV-1');
  assert.deepEqual(inv1.challan, { id: c1.id, amount: 177, deposit_date: '2026-05-07', bsr_code: '0510308', challan_no: '40001' });
  assert.equal(w.rows.find(r => r.number === 'JR-1').challan.challan_no, '40003');
  assert.ok(!w.rows.find(r => r.number === 'MAY-1').challan, 'unpaid rows stay open');
  const list = ok(await call('c', 'GET', `/tdsw/challans?entity_id=${ent.id}&fy=2026-27`)).challans;
  assert.deepEqual(list.map(c => c.challan_no).sort(), ['40001', '40003']);
  assert.equal(list.find(c => c.challan_no === '40001').file.name, 'challan-194C.pdf');
  const files = ok(await call('1', 'GET', `/files?entity_id=${ent.id}`));
  assert.ok(JSON.stringify(files).includes('tdsw_challan'), 'the copy is linked to the challan');

  // Zoho changes after payment: an edited bill shows the difference; a deleted vendor credit is listed apart, still paid
  Z.state.bills.find(b => b.bill_id === 'B1').last_modified_time = 't2';
  Z.state.details.B1.last_modified_time = 't2'; Z.state.details.B1.tds_summary[0].tds_amount = 230;
  Z.state.vcs = [];
  await fetchAll('m', per);
  w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  const changed = w.rows.find(r => r.number === 'INV-1');
  assert.equal(changed.tds, 230); assert.equal(changed.paid_tds, 227); assert.equal(changed.paid_changed, true);
  assert.deepEqual(w.orphans.map(o => [o.number, o.tds, o.challan.challan_no]), [['DN-1', -50, '40001']]);

  // cancel: file / approve only, with a reason; the transactions are payable again
  assert.equal((await call('m', 'POST', `/tdsw/challans/${c2.id}/cancel`, { entity_id: ent.id, reason: 'Wrong challan number' })).status, 403);
  assert.equal((await call('f', 'POST', `/tdsw/challans/${c2.id}/cancel`, { entity_id: ent.id, reason: 'x' })).status, 400);
  ok(await call('f', 'POST', `/tdsw/challans/${c2.id}/cancel`, { entity_id: ent.id, reason: 'Wrong challan number typed' }));
  w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.ok(!w.rows.find(r => r.number === 'JR-1').challan);
  ok(await call('f', 'POST', '/tdsw/challans', { ...body, keys: [key('JR-1')], amount: 10000, challan_no: '40004' }));
  const audit = ok(await call('1', 'GET', '/audit?limit=300'));
  const actions = (audit.entries || audit.rows || audit.items || []).map(x => x.action);
  assert.ok(actions.includes('tds_challan_submitted') && actions.includes('tds_challan_cancelled'));
  const meta = ok(await call('m', 'GET', `/tdsw/meta?entity_id=${ent.id}`));
  assert.deepEqual([meta.can.challan, meta.can.cancel], [true, false]);

  // a TDS rate Zoho told no account for is asked again by the next fetch (documents already read are not read again)
  const Z2 = fakeZoho();
  Z2.state.taxes.T9 = { tax_name: '194H', tax_percentage: 2 };                  // no payable account yet
  require('..').init({ zr: Z2.zr });
  const ent2 = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Rates Pvt Ltd', short_code: 'SYNR', type: 'PRIVATE', pan: 'ZZZCR8304K', cin: 'U74999GJ2019PTC830004', zoho_org_id: '90000000004' })).record;
  ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent2.id}`));
  ok(await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent2.id, accounts: [{ account_id: 'A194C' }] }));
  const p2 = { entity_id: ent2.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04' };
  await fetchAll('m', p2);
  const q2 = `entity_id=${ent2.id}&fy=2026-27&period=month&from=2026-04&to=2026-04`;
  assert.equal(ok(await call('c', 'GET', `/tdsw/working?${q2}`)).excluded.unknown_tax.count, 1);
  Z2.state.taxes.T9.tds_payable_account_id = 'A194H';
  const n = Z2.calls.length;
  await fetchAll('m', p2);
  assert.ok(Z2.calls.slice(n).some(c => c.path === '/settings/taxes/T9'), 'asked again');
  assert.ok(!Z2.calls.slice(n).some(c => c.path === '/bills/B4'), 'the bill itself is not read again');
  const w2 = ok(await call('c', 'GET', `/tdsw/working?${q2}`));
  assert.equal(w2.excluded.unknown_tax.count, 0);
  assert.deepEqual(w2.excluded.unmapped.map(u => u.account), ['TDS 194H']);
});

// ── PAN typed for a party; journals a month list keeps losing (4 Dec 2026) ─────
test('PAN: Zoho first, then the one typed for the party (every month), then the GSTIN; a journal without a contact is the party of its expense account', () => {
  const lender = (id, date, no, amount) => ({ id, no, date, detail: true, notes: 'Interest provision', lines: [
    { acc: 'EXP-LENDER', acc_name: 'Interest_Unsecured Loan_Synthetic Lender', dc: 'debit', amount }, { acc: 'PROV', acc_name: 'Synthetic Lender Interest Provision', dc: 'credit', amount: amount * 0.9 },
    { acc: 'A194A', acc_name: 'TDS 194A', dc: 'credit', amount: amount * 0.1 }] });
  const docs = [
    { ym: '2026-04', doc: { journals: { J1: lender('J1', '2026-04-30', 'JR-1', 100000) }, bills: { B1: { id: 'B1', no: 'INV-1', date: '2026-04-05', vendor_id: 'V9', vendor_name: 'No Pan Vendor', gst_no: '24AAACZ1234Q1Z5', detail: true, groups: [{ tax_id: 'T1', tds: 10, base: 1000 }] } } } },
    { ym: '2026-05', doc: { journals: { J2: lender('J2', '2026-05-31', 'JR-2', 120000) } } },
  ];
  const base = { monthDocs: docs, mapping: [{ account_id: 'A194A', section: '194A', name: 'TDS 194A' }, { account_id: 'A194C', section: '194C', name: 'TDS 194C' }], taxes: { T1: { account_id: 'A194C' } },
    types: { 'EXP-LENDER': 'expense', PROV: 'other_current_liability', A194A: 'other_current_liability' } };
  let w = TW.buildWorking(base);
  const j = w.rows.filter(r => r.kind === 'journal');
  assert.deepEqual(j.map(r => [r.number, r.party_key, r.party_label, r.pan]), [['JR-1', 'A:EXP-LENDER', 'Interest_Unsecured Loan_Synthetic Lender', ''], ['JR-2', 'A:EXP-LENDER', 'Interest_Unsecured Loan_Synthetic Lender', '']]);
  assert.equal(w.rows.find(r => r.number === 'INV-1').pan_source, 'gstin');
  // one PAN typed for the lender: both months (and any later one) get it; typed beats the GSTIN; Zoho's own PAN beats everything
  w = TW.buildWorking({ ...base, pans: { 'A:EXP-LENDER': { pan: 'AAACL1234L' }, 'V:V9': { pan: 'AAACV9999V' } } });
  assert.deepEqual(w.rows.filter(r => r.kind === 'journal').map(r => [r.pan, r.pan_source]), [['AAACL1234L', 'manual'], ['AAACL1234L', 'manual']]);
  assert.deepEqual([w.rows.find(r => r.number === 'INV-1').pan, w.rows.find(r => r.number === 'INV-1').pan_source], ['AAACV9999V', 'manual']);
  w = TW.buildWorking({ ...base, vendors: { V9: ['AAACZ0000Z', ''] }, pans: { 'V:V9': { pan: 'AAACV9999V' } } });
  assert.equal(w.rows.find(r => r.number === 'INV-1').pan, 'AAACZ0000Z', 'the vendor master in Zoho wins');
  // a journal with two TDS lines: which party each line is for is not told → no party, no remembered PAN
  const two = lender('J3', '2026-04-15', 'JR-3', 1000); two.lines.push({ acc: 'A194C', acc_name: 'TDS 194C', dc: 'credit', amount: 5 });
  w = TW.buildWorking({ ...base, monthDocs: [{ ym: '2026-04', doc: { journals: { J3: two } } }] });
  assert.ok(w.rows.every(r => r.party_key === ''));
});

test('routes: a PAN typed for a party is kept and used for its later transactions; rights; audit; a journal lost by month lists is found day by day', async () => {
  const Z = fakeZoho();
  // April has five journals; month (range) lists never return J1, only the day list does — Zoho's count says 5
  for (const [id, no] of [['J4', 'JR-4'], ['J5', 'JR-5']]) {
    Z.state.journals.push({ journal_id: id, entry_number: no, journal_date: '2026-04-12', status: 'published', last_modified_time: 't1' });
    Z.state.details[id] = { journal_id: id, entry_number: no, journal_date: '2026-04-12', status: 'published', last_modified_time: 't1', line_items: [{ account_id: 'EXP', debit_or_credit: 'debit', amount: 10 }, { account_id: 'BANK', debit_or_credit: 'credit', amount: 10 }] };
  }
  Z.state.lostInRanges = 'J1';
  require('..').init({ zr: Z.zr, tdsWorking: { ratePerMin: 600000, concurrency: 3 } });
  const ent = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Pan Pvt Ltd', short_code: 'SYNP', type: 'PRIVATE', pan: 'ZZZCP8305K', cin: 'U74999GJ2019PTC830005', zoho_org_id: '90000000005' })).record;
  ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`));
  ok(await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'A194C' }, { account_id: 'A194J' }] }));
  await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04' });
  const q = `entity_id=${ent.id}&fy=2026-27&period=month&from=2026-04&to=2026-04`;
  let w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.ok(Z.calls.some(c => c.path === '/journals' && c.params.date_start === '2026-04-30' && c.params.date_end === '2026-04-30'), 'the short month list was read again day by day');
  const jr1 = w.rows.find(r => r.number === 'JR-1');
  assert.ok(jr1, 'the journal the month lists lost is in the working');
  assert.deepEqual(w.excluded.journals, { read: 4, on_mapped: 2 });
  // JR-1 names its contact (V1, PAN in Zoho); a bill vendor without PAN or GSTIN gets a typed PAN
  Z.state.vendors.push({ contact_id: 'V3', pan_no: '', gst_no: '' });
  Z.state.bills.find(b => b.bill_id === 'B1').vendor_id = 'V3';
  Z.state.details.B1.vendor_id = 'V3'; Z.state.details.B1.vendor_name = 'Gamma No-PAN'; Z.state.details.B1.last_modified_time = 't2'; Z.state.bills.find(b => b.bill_id === 'B1').last_modified_time = 't2';
  await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04', mode: 'full' });
  w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  const inv = w.rows.find(r => r.number === 'INV-1');
  assert.equal(inv.pan, ''); assert.equal(inv.party_key, 'V:V3');
  const body = { entity_id: ent.id, party_key: inv.party_key, pan: 'aaacg 1234g', label: 'Gamma No-PAN' };
  assert.equal((await call('c', 'PUT', '/tdsw/pan', body)).status, 403, 'a reviewer does not type PANs');
  assert.equal((await call('aud', 'PUT', '/tdsw/pan', body)).status, 403);
  assert.match((await call('m', 'PUT', '/tdsw/pan', { ...body, pan: 'ABC123' })).body.error, /10 characters/);
  assert.equal((await call('m', 'PUT', '/tdsw/pan', { ...body, party_key: 'X:bad' })).status, 400);
  assert.equal(ok(await call('m', 'PUT', '/tdsw/pan', body)).pan.pan, 'AAACG1234G');
  w = ok(await call('c', 'GET', `/tdsw/working?${q}`));
  assert.deepEqual([w.rows.find(r => r.number === 'INV-1').pan, w.rows.find(r => r.number === 'INV-1').pan_source], ['AAACG1234G', 'manual']);
  // a later month: a new bill of the same vendor gets the PAN without anyone typing it
  Z.state.bills.push({ bill_id: 'B9', bill_number: 'INV-9', date: '2026-06-03', status: 'open', vendor_id: 'V3', vendor_name: 'Gamma No-PAN', tds_total: 50, last_modified_time: 't1', created_time: '9' });
  Z.state.details.B9 = { bill_id: 'B9', bill_number: 'INV-9', date: '2026-06-03', status: 'open', vendor_id: 'V3', vendor_name: 'Gamma No-PAN', sub_total: 5000, last_modified_time: 't1', tds_summary: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 50 }], line_items: [] };
  await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-06', to: '2026-06' });
  const june = ok(await call('c', 'GET', `/tdsw/working?entity_id=${ent.id}&fy=2026-27&period=month&from=2026-06&to=2026-06`));
  assert.deepEqual([june.rows[0].number, june.rows[0].pan, june.rows[0].pan_source], ['INV-9', 'AAACG1234G', 'manual']);
  const audit = ok(await call('1', 'GET', '/audit?limit=300'));
  assert.ok((audit.entries || []).some(x => x.action === 'tds_working_pan_saved'));
});

// ── Zoho's booking (posting) date decides the month (4 Dec 2026) ───────────────
test('posting date: a bill dated October but booked in November is November\'s; one dated September but booked in October is October\'s', () => {
  const bill = (id, date, post, tds) => ({ id, no: id, date, post_date: post, vendor_id: 'V1', vendor_name: 'Alpha', detail: true, groups: [{ tax_id: 'T1', tds, base: tds * 10 }] });
  const docs = [
    { ym: '2026-09', doc: { bills: { S1: bill('S1', '2026-09-05', '2026-10-25', 300), S2: bill('S2', '2026-09-10', '2026-09-10', 50) } } },
    { ym: '2026-10', doc: { bills: { O1: bill('O1', '2026-10-01', '2026-11-01', 590), O2: bill('O2', '2026-10-12', '2026-10-12', 100) } } },
  ];
  const base = { monthDocs: docs, mapping: [{ account_id: 'A', section: '194I', name: 'TDS 194I' }], taxes: { T1: { account_id: 'A' } } };
  const oct = TW.buildWorking({ ...base, months: new Set(['2026-10']) });
  assert.deepEqual(oct.rows.map(r => [r.number, r.date, r.bill_date]), [['O2', '2026-10-12', ''], ['S1', '2026-10-25', '2026-09-05']]);
  assert.equal(oct.totals.tds, 400);
  const nov = TW.buildWorking({ ...base, months: new Set(['2026-11']) });
  assert.deepEqual(nov.rows.map(r => [r.number, r.date, r.bill_date]), [['O1', '2026-11-01', '2026-10-01']]);
  // documents read before the posting date was kept fall back to their date
  const old = TW.buildWorking({ ...base, monthDocs: [{ ym: '2026-10', doc: { bills: { X: { ...bill('X', '2026-10-03', '', 7), post_date: undefined } } } }], months: new Set(['2026-10']) });
  assert.equal(old.rows[0].date, '2026-10-03');
  assert.deepEqual(TW.lookbackOf(['2026-04', '2026-05']), ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']);
});

test('routes: fetching May also lists the months before it and keeps a bill dated April but booked in May — read in detail alone; April no longer shows it', async () => {
  const Z = fakeZoho();
  Z.state.bills.push({ bill_id: 'L1', bill_number: 'LATE-1', date: '2026-04-28', txn_value_date: '2026-05-06', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', tds_total: 700, last_modified_time: 't1', created_time: '21' });
  Z.state.details.L1 = { bill_id: 'L1', bill_number: 'LATE-1', date: '2026-04-28', txn_value_date: '2026-05-06', status: 'open', vendor_id: 'V1', vendor_name: 'Alpha Services', sub_total: 7000, last_modified_time: 't1', tds_summary: [{ tds_tax_id: 'T1', tds_name: '194C', tds_amount: 700 }], line_items: [] };
  require('..').init({ zr: Z.zr, tdsWorking: { ratePerMin: 600000, concurrency: 3 } });
  const ent = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Late Pvt Ltd', short_code: 'SYNL', type: 'PRIVATE', pan: 'ZZZCL8306K', cin: 'U74999GJ2019PTC830006', zoho_org_id: '90000000006' })).record;
  ok(await call('m', 'GET', `/tdsw/accounts?entity_id=${ent.id}`));
  ok(await call('m', 'PUT', '/tdsw/mapping', { entity_id: ent.id, accounts: [{ account_id: 'A194C' }, { account_id: 'A194J' }] }));
  await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-05', to: '2026-05' });
  assert.ok(Z.calls.some(c => c.path === '/bills' && c.params.date_start === '2026-04-01'), 'April (the month before) was listed');
  assert.ok(!Z.calls.some(c => c.path === '/journals' && c.params.date_start === '2026-04-01'), 'journals are booked on their own date: not listed for earlier months');
  const details = Z.calls.filter(c => /^\/bills\/./.test(c.path)).map(c => c.path.split('/').pop()).sort();
  assert.deepEqual(details, ['L1', 'M1', 'M2', 'M3'], 'from April only the bill booked in May is read in detail');
  const may = ok(await call('c', 'GET', `/tdsw/working?entity_id=${ent.id}&fy=2026-27&period=month&from=2026-05&to=2026-05`));
  const late = may.rows.find(r => r.number === 'LATE-1');
  assert.deepEqual([late.date, late.bill_date, late.tds], ['2026-05-06', '2026-04-28', 700]);
  assert.deepEqual(may.missing, [], 'a month listed only as an earlier month is not taken as fetched — May is');
  await fetchAll('m', { entity_id: ent.id, fy: '2026-27', period: 'month', from: '2026-04', to: '2026-04' });
  const apr = ok(await call('c', 'GET', `/tdsw/working?entity_id=${ent.id}&fy=2026-27&period=month&from=2026-04&to=2026-04`));
  assert.ok(!apr.rows.some(r => r.number === 'LATE-1'), 'not in April: Zoho booked it in May');
});
