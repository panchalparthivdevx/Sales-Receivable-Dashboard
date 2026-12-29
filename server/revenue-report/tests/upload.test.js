'use strict';

// FY 2026-27's first half from the user's own Excel (29 Dec 2026: April–September 2026), Zoho from 1 October: the Zoho window, the copy
// pruned when the window moves, credit notes of the Zoho months against the Excel's invoices, reading the file (header, remarks / blank /
// TOTAL rows, dates, numbers, problems), replacing by company and month, removing, and the API (preview, save, rows, export, rights).
// Every name, number and amount here is made up.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const XLSX = require('xlsx');
const H = require('./helpers');
const SY = require('../lib/sync');
const R = require('../lib/rows');
const C = require('../lib/config');
const UP = require('../lib/upload');
const store = require('../lib/store');

const TODAY = () => new Date('2026-12-29T06:30:00Z');
const FAST = { pace_ms: 0, ledger_pace_ms: 0 };
const PERIOD = C.uploadedPeriodOf(C.fyOf('2026-12-29'));

/** The test world plus an August invoice credited in November and a June journal */
function world() {
  const w = H.world();
  const o = w.orgs[H.DEVX];
  o.invoices.I7 = H.invoice('I7', 'IN/26-27/GJ/0007', '2026-08-12', 'paid', 'OMEGA PRIVATE LIMITED',
    [H.line('L10', 'it_ms', 'Managed office Space', 60000, { seats: 6, month: 'August' })], { cf: H.devxCf() });
  o.creditnotes.CN5 = H.creditnote('CN5', 'CN/26-27/GJ/0005', '2026-11-03', 'closed', 'OMEGA PRIVATE LIMITED',
    [H.line('CL5', 'it_ms', 'Managed office Space', 6000, { seats: 1, seatId: H.SEAT_CN, extra: { invoice_id: 'I7', invoice_item_id: 'L10' } })], { invoice_id: 'I7', invoice_number: 'IN/26-27/GJ/0007' });
  o.journals.J0 = { journal_id: 'J0', entry_number: 'JR/26-27/GJ/0050', journal_date: '2026-06-30', status: 'published', notes: 'June provision', line_items: [
    { line_id: 'JL0', account_id: 'a_mgd', account_name: 'Revenue from Managed office Spaces', debit_or_credit: 'credit', amount: 9000 },
    { line_id: 'JL0b', account_id: 'a_ar', account_name: 'Accounts Receivable', debit_or_credit: 'debit', amount: 9000 }] };
  return w;
}
const detailCalls = (zr, from = 0) => zr.calls.slice(from).filter(c => !c.list && /^\/(invoices|creditnotes|journals)\//.test(c.path)).map(c => c.path);

// ── The format's header (as in the user's "Revenue Report__.xlsx", trailing spaces and all) ──
const HEADER = ['Invoice Status', 'Company Name', 'Invoice Date', 'Invoice Number', 'Account', 'Associated Credit note Number ', 'Customer Name', 'Elemination', 'Branch Name', 'Item Name',
  'Item.CF.Managed Space Seat (Billed)', 'Item.CF.No of Seat (A)', 'Item.CF.Managed Space Sqft', "Associated Credit note's no of seat (B)",
  "Item.CF.No of Seat (A) Less Associated Credit note's no of seat (B)= Final Number of Seat", "Associated Credit Note's Item total (D)", 'Invoice Quantity', 'Invoice Item Total (C )',
  "Invoice Item Total (C ) Less Associated Credit Note's Item total (D)= Net Item Total", 'Invoice SubTotal', 'Invoice Total', 'Invoice Category', 'Category ', 'Sector', 'Model wise Revenue',
  'Tier wise Revenue', 'State Wise Revenue ', 'City Wise Revenue', 'Broker/Non Broker', 'Line Item Month', 'Discount Amount', 'TDS Amount'];
const col = label => HEADER.indexOf(label);
/** One line of the file: o = { 'Invoice Date': …, … } by header label */
const fileRow = o => HEADER.map(h => (h in o ? o[h] : (Object.keys(o).find(k => k.trim() === h.trim()) ? o[Object.keys(o).find(k => k.trim() === h.trim())] : null)));
const serial = iso => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400e3;
function workbook(rows, { remarks = true, extraSheet = false, header = HEADER, cells = {} } = {}) {
  const aoa = [header];
  if (remarks) aoa.push(header.map(() => 'Claude Remarks: fetch from Zoho Books'));
  for (const r of rows) aoa.push(Array.isArray(r) ? r : fileRow(r));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (const [addr, cell] of Object.entries(cells)) ws[addr] = cell;
  const wb = XLSX.utils.book_new();
  if (extraSheet) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Pivot'], ['Sum of Net', 123]]), 'Pivot');
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const DEVX = 'Dev Accelerator Limited', NEDDLE = 'Neddle And Thread Designs LLP';
// an Excel date (yyyy-mm-dd given), or the text as typed
const inv = (no, date, c, o = {}) => ({ 'Invoice Status': 'Paid', 'Company Name': DEVX, 'Invoice Date': /^\d{4}-\d{2}-\d{2}$/.test(date) ? serial(date) : date, 'Invoice Number': no, Account: 'Revenue from Managed office Spaces',
  'Customer Name': 'SIGMA LLP', 'Branch Name': 'Amd_Capital One', 'Item Name': 'Managed office Space', 'Invoice Item Total (C )': c, ...o });

// ── The Zoho window ──────────────────────────────────────────────────────────
test('the period: FY 2026-27 April–September from the Excel, Zoho from 1 October 2026; another year wholly from Zoho', () => {
  assert.deepEqual(PERIOD, { from: '2026-04-01', to: '2026-09-30', label: 'April–September 2026 (Q1 + Q2)', zoho_from: '2026-10-01' });
  const w = C.zohoWindowOf(C.fyOf('2026-12-29'));
  assert.deepEqual([w.from, w.to, w.fy_from, w.label], ['2026-10-01', '2027-03-31', '2026-04-01', 'FY 2026-27']);
  assert.equal(C.uploadedPeriodOf(C.fyOf('2027-05-01')), null);
  assert.equal(C.zohoWindowOf(C.fyOf('2027-05-01')).from, '2027-04-01');
});

test('Zoho is read from 1 October: nothing of April–September is read; the revenue ledgers from 1 October', async () => {
  H.tempStore();
  const zr = H.fakeZr(world());
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  for (const co of C.COMPANIES) await sync.step(co.id, { until: Date.now() + 60000 });
  const d = detailCalls(zr);
  for (const p of ['/invoices/I5', '/invoices/I7', '/invoices/N1', '/journals/J0']) assert.ok(!d.includes(p), `${p} (before 1 October) not read`);
  assert.ok(d.includes('/creditnotes/CN5'), 'a November credit note is read');
  const ledgers = zr.calls.filter(c => c.path === '/chartofaccounts/transactions');
  assert.ok(ledgers.length && ledgers.every(c => c.params.date_start === '2026-10-01' && c.params.date_end === '2027-03-31'));
  const st = (await sync.loadCompany('devx')).status;
  assert.equal(st.zoho_from, '2026-10-01');
  assert.equal(st.invoices, 4, 'I1 I2 I3 I4 — not I5 (April), I7 (August)');
  assert.ok(st.last_complete_at);
  // the November credit note against the August invoice stands alone
  const rows = R.buildCompanyRows('devx', await sync.loadCompany('devx'));
  const c5 = rows.find(r => r.key === 'cn:CN5:CL5');
  assert.deepEqual([c5.kind, c5.number, c5.date, c5.cn_total_d, c5.net_total], ['cn', 'IN/26-27/GJ/0007', '2026-11-03', 6000, -6000]);
  assert.ok(!rows.some(r => r.date < '2026-10-01'));
});

test('a copy read for the whole year: April–September leave it at once (no Zoho call); when the window opens again they are read back', async () => {
  H.tempStore();
  const w = world();
  const zr = H.fakeZr(w);
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  const keep = C.UPLOADED_PERIODS['FY 2026-27'];
  delete C.UPLOADED_PERIODS['FY 2026-27'];
  try { await sync.step('devx', { until: Date.now() + 60000 }); } finally { C.UPLOADED_PERIODS['FY 2026-27'] = keep; }
  let d = await sync.loadCompany('devx');
  assert.deepEqual(Object.keys(d.invoices).sort(), ['I1', 'I2', 'I3', 'I5', 'I7'], 'whole year read first');
  assert.ok(d.journals.J0);
  assert.ok(fs.existsSync(path.join(store.dataDir(), 'inv_devx_2026-04.json')));
  // even before the next step the rows show nothing Zoho dated before 1 October
  let rows = R.buildCompanyRows('devx', d);
  assert.ok(!rows.some(r => r.date < '2026-10-01'));
  assert.equal(rows.find(r => r.key === 'cn:CN5:CL5').kind, 'cn', 'the credit note of the August invoice stands alone at once');
  const from = zr.calls.length;
  await sync.step('devx', { until: Date.now() + 60000 });
  assert.deepEqual(detailCalls(zr, from).filter(p => /I5|I7|J0/.test(p)), [], 'pruned without asking Zoho');
  d = await sync.loadCompany('devx');
  assert.deepEqual(Object.keys(d.invoices).sort(), ['I1', 'I2', 'I3']);
  assert.ok(!d.journals.J0, 'the June journal left');
  assert.ok(!d.idx.months.some(m => m < '2026-10'), `months kept: ${d.idx.months}`);
  assert.ok(!fs.existsSync(path.join(store.dataDir(), 'inv_devx_2026-04.json')), 'the April file is gone');
  assert.equal(d.status.invoices, 4);
  // the user moves the start back: the whole year is listed again and April–September read back
  delete C.UPLOADED_PERIODS['FY 2026-27'];
  try {
    const f2 = zr.calls.length;
    await sync.step('devx', { until: Date.now() + 60000 });
    assert.ok(detailCalls(zr, f2).includes('/invoices/I7'));
    d = await sync.loadCompany('devx');
    assert.deepEqual(Object.keys(d.invoices).sort(), ['I1', 'I2', 'I3', 'I5', 'I7']);
    assert.ok(d.journals.J0, 'the ledgers are read again from 1 April');
    rows = R.buildCompanyRows('devx', d);
    assert.equal(rows.find(r => r.key === 'inv:I7:L10').cn_total_d, 6000, 'linked to its invoice again');
  } finally { C.UPLOADED_PERIODS['FY 2026-27'] = keep; }
});

// ── Reading a file ───────────────────────────────────────────────────────────
test('reading the file: the header row found under a remarks row and beside another sheet; dates, numbers, blank fills; remarks / blank / TOTAL rows skipped', () => {
  const rows = [
    inv('IN/26-27/GJ/0101', '2026-04-15', 100000, { 'Item.CF.No of Seat (A)': 10, "Associated Credit note's no of seat (B)": 2, "Associated Credit Note's Item total (D)": '20,000.50',
      'Associated Credit note Number ': 'CN/26-27/GJ/0101', 'Invoice SubTotal': 150000, 'Invoice Total': 177000, 'Category ': 'Enterprise', 'Discount Amount': '(1,000)', 'TDS Amount': '-' }),
    inv('IN/26-27/GJ/0101', '2026-04-15', 50000, { 'Item Name': 'Conference Room', 'Invoice SubTotal': 150000, Elemination: 'no' }),
    inv('IN/26-27/GJ/0102', '15-May-2026', '₹ 1,23,456.78', { 'Customer Name': 'DEV ACCELERATOR LIMITED', "Invoice Item Total (C ) Less Associated Credit Note's Item total (D)= Net Item Total": 100000 }),
    inv('NEDDLE/26-27/010', '30/09/2026', 80000, { 'Company Name': NEDDLE, 'Invoice Status': 'Overdue' }),
    [],
    inv('IN/26-27/GJ/0200', '2026-10-02', 5000),                  // Zoho's months: left out
    inv('IN/25-26/GJ/0900', '2026-03-31', 5000),                  // last year: left out
    ['TOTAL (6 rows)', null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, 330000],
  ];
  const p = UP.parseWorkbook(workbook(rows, { extraSheet: true }), PERIOD);
  assert.equal(p.error_count, 0, p.errors.join('\n'));
  assert.equal(p.sheet, 'Sheet1'); assert.equal(p.header_row, 1);
  assert.deepEqual(p.skipped, { remarks: 1, blank: 1, total: 1 });
  assert.deepEqual([p.outside.before, p.outside.after], [1, 1]);
  assert.equal(p.rows.length, 4);
  const [a, b, c, d] = p.rows;
  assert.deepEqual([a.co, a.n, a.date, a.item_total_c, a.cn_total_d, a.discount, a.tds, a.category, a.cn_numbers], ['devx', 3, '2026-04-15', 100000, 20000.5, -1000, undefined, 'Enterprise', 'CN/26-27/GJ/0101']);
  assert.equal(b.elimination, 'NO');
  assert.deepEqual([c.date, c.item_total_c, c.net_total], ['2026-05-15', 123456.78, 100000]);
  assert.deepEqual([d.co, d.date, d.status], ['neddle', '2026-09-30', 'Overdue']);
  assert.ok(p.warnings.some(x => /1 row\(s\) dated after 2026-09-30/.test(x)), p.warnings.join('\n'));
  assert.ok(p.warnings.some(x => /Net Item Total that is not C − D \(first: row 5\)/.test(x)), p.warnings.join('\n'));
  // as report rows: blanks filled by the rules, marked as filled
  const ra = UP.toReportRow(C.companyById('devx'), a, 'fX');
  assert.deepEqual([ra.final_seats, ra.net_total, ra.elimination, ra.status_group, ra.kind, ra._ro], [8, 79999.5, 'NO', 'paid', 'up', true]);
  assert.deepEqual(ra._derived.sort(), ['elimination', 'final_seats', 'net_total']);
  const rc = UP.toReportRow(C.companyById('devx'), c, 'fX');
  assert.deepEqual([rc.elimination, rc.net_total, rc._derived], ['YES', 100000, ['elimination']], 'a group company customer; the file\'s own Net kept');
  assert.equal(ra.doc_id, UP.toReportRow(C.companyById('devx'), b, 'fX').doc_id, 'two lines of one invoice are one document');
  const s = UP.summarise(p.rows);
  assert.deepEqual(Object.keys(s.devx.months).sort(), ['2026-04', '2026-05']);
  assert.equal(s.devx.months['2026-04'].net_total, 79999.5 + 50000);
  assert.equal(s.neddle.rows, 1);
});

test('reading the file: what cannot be read stops it, row by row (company, date, number, Excel error); a missing key column', () => {
  const rows = [inv('A1', '2026-04-01', 100), inv('A2', '2026-04-02', 'abc'), inv('A3', '31-Sep-2026', 100), inv('A4', '2026-04-04', 100, { 'Company Name': 'Some Other Co' }),
    inv('A5', '2026-04-05', 100, { 'Company Name': null }), inv('A6', '2026-04-06', 100)];
  const ref = XLSX.utils.encode_cell({ r: 7, c: col('Invoice Total') });     // row 8 = A6
  const p = UP.parseWorkbook(workbook(rows, { cells: { [ref]: { t: 'e', v: 42, w: '#N/A' } } }), PERIOD);
  assert.equal(p.error_count, 5);
  assert.deepEqual(p.errors, [
    'Row 4: Invoice Item Total (C ) "abc" is not a number.',
    'Row 5: Invoice Date "31-Sep-2026" is not a date.',
    'Row 6: Company Name "Some Other Co" is not Dev Accelerator, Neddle or Saasjoy.',
    'Row 7: no Company Name.',
    'Row 8: Invoice Total (#N/A) is an Excel error.']);
  assert.equal(p.rows.length, 1);
  const noDate = UP.parseWorkbook(workbook([inv('A1', '2026-04-01', 100)], { header: HEADER.map(h => (h === 'Invoice Date' ? 'Posting' : h)) }), PERIOD);
  assert.match(noDate.errors[0], /has no "Invoice Date" column/);
  assert.match(UP.parseWorkbook(Buffer.from('not a workbook at all'), PERIOD).errors[0], /No sheet has the Revenue Report's header|not an Excel file/);
  assert.deepEqual([UP.dateOf('2026-04-15').v, UP.dateOf('5-Sept-2026').v, UP.dateOf('05.06.26').v, UP.dateOf(46127).v], ['2026-04-15', '2026-09-05', '2026-06-05', '2026-04-15']);
  assert.deepEqual([UP.numOf('(2,500.50)').v, UP.numOf('Rs. 10').v, UP.numOf('–').v, UP.numOf('1e3').bad], [-2500.5, 10, null, true]);
  assert.deepEqual(['Dev Accelerator Ltd', 'NEEDLE & THREAD DESIGNS LLP', 'saasjoy solutions pvt ltd', 'devx', 'Mizuho'].map(UP.companyOf), ['devx', 'neddle', 'saasjoy', 'devx', null]);
  assert.deepEqual(['Paid', 'partially paid', 'Credit Note – Closed', 'Journal – Published', 'Closed', ''].map(UP.statusGroupOf), ['paid', 'partially_paid', 'cn', 'jr', 'other', 'other']);
});

// ── Store: replace by company and month, remove ──────────────────────────────
test('a new file replaces only the months it has, company by company; removing a file takes out the months it still holds', async () => {
  H.tempStore();
  const parse = rows => { const p = UP.parseWorkbook(workbook(rows), PERIOD); assert.equal(p.error_count, 0, p.errors.join('\n')); return p; };
  const q1 = parse([inv('D1', '2026-04-10', 100), inv('D2', '2026-05-10', 200), inv('D3', '2026-06-10', 300), inv('N1', '2026-04-11', 50, { 'Company Name': NEDDLE })]);
  const f1 = await UP.save(q1, { name: 'Q1.xlsx', size: 1, by: 'A', at: '2026-12-29T10:00:00Z' });
  const q2 = parse([inv('D4', '2026-07-10', 400), inv('D5', '2026-09-10', 500)]);
  const f2 = await UP.save(q2, { name: 'Q2.xlsx', size: 1, by: 'A', at: '2026-12-29T10:01:00Z' });
  assert.deepEqual(f2.replaced, [], 'Q2 replaces nothing of Q1');
  let devx = await UP.loadRows('devx', PERIOD);
  assert.deepEqual(devx.map(r => r.number).sort(), ['D1', 'D2', 'D3', 'D4', 'D5']);
  // a corrected April for Dev Accelerator only
  const fix = parse([inv('D1', '2026-04-10', 150), inv('D1b', '2026-04-20', 10)]);
  const f3 = await UP.save(fix, { name: 'April fix.xlsx', size: 1, by: 'B', at: '2026-12-29T10:02:00Z' });
  assert.deepEqual(f3.replaced, [{ co: 'devx', month: '2026-04', file: 'Q1.xlsx' }]);
  devx = await UP.loadRows('devx', PERIOD);
  assert.deepEqual(devx.map(r => [r.number, r.item_total_c]).sort(), [['D1', 150], ['D1b', 10], ['D2', 200], ['D3', 300], ['D4', 400], ['D5', 500]]);
  assert.equal((await UP.loadRows('neddle', PERIOD)).length, 1, "Neddle's April stays: the fix has no Neddle rows");
  const ov = await UP.overview(PERIOD);
  assert.deepEqual(ov.files.map(f => [f.name, f.rows, f.companies]), [
    ['April fix.xlsx', 2, { devx: ['2026-04'] }], ['Q2.xlsx', 2, { devx: ['2026-07', '2026-09'] }], ['Q1.xlsx', 3, { devx: ['2026-05', '2026-06'], neddle: ['2026-04'] }]]);
  assert.equal(ov.companies.devx.rows, 6);
  const r = await UP.remove(f2.file_id);
  assert.deepEqual(r, { found: true, removed: 2 });
  assert.deepEqual((await UP.loadRows('devx', PERIOD)).map(x => x.number).sort(), ['D1', 'D1b', 'D2', 'D3']);
  assert.deepEqual(await UP.remove(f2.file_id), { found: false, removed: 0 });
  assert.ok(f1.file_id !== f3.file_id);
  assert.equal(await UP.stamp('saasjoy'), 0);
  assert.ok(await UP.stamp('devx') > 0);
});

test('a Zoho credit note the Excel already counts (named in its Associated Credit note Number) is left out; one it does not name stays', async () => {
  H.tempStore();
  const zr = H.fakeZr(world());
  const sync = SY.create({ zr, now: TODAY, settings: FAST });
  await sync.step('devx', { until: Date.now() + 60000 });
  const zohoRows = R.buildCompanyRows('devx', await sync.loadCompany('devx'));
  const up = [UP.toReportRow(C.companyById('devx'), { n: 3, date: '2026-08-12', number: 'IN/26-27/GJ/0007', cn_numbers: 'CN/26-27/GJ/0099, cn/26-27/gj/0005', item_total_c: 60000, cn_total_d: 6000 }, 'fA')];
  const c = UP.combine(zohoRows, up);
  assert.deepEqual(c.cn_in_file, ['CN/26-27/GJ/0005']);
  assert.ok(!c.rows.some(r => r.key === 'cn:CN5:CL5'));
  assert.ok(c.rows.some(r => r.key === 'cn:CN2:CL2'), 'last year\'s credit note, not in the Excel, stays');
  assert.equal(c.rows.length, zohoRows.length);
  assert.deepEqual(UP.combine(zohoRows, []).rows, zohoRows);
});

test('query: uploaded rows by their status, the source filter, an invoice total counted once even when only one line has it', () => {
  const co = C.companyById('devx');
  const up = [
    UP.toReportRow(co, { n: 3, date: '2026-04-10', number: 'X1', status: 'Paid', item_total_c: 100, sub_total: null }, 'f'),
    UP.toReportRow(co, { n: 4, date: '2026-04-10', number: 'X1', status: 'Paid', item_total_c: 50, sub_total: 150, total: 177 }, 'f'),
    UP.toReportRow(co, { n: 5, date: '2026-05-01', number: 'X2', status: 'Void', item_total_c: 9 }, 'f'),
    UP.toReportRow(co, { n: 6, date: '2026-06-01', number: 'JR/1', status: 'Journal – Published', item_total_c: 70 }, 'f'),
  ];
  const zoho = [{ key: 'inv:Z:1', kind: 'inv', co: 'devx', doc_id: 'Z', date: '2026-11-01', status_code: 'paid', number: 'Z1', item_total_c: 1000, net_total: 1000, sub_total: 1000, total: 1180, elimination: 'NO', _ov: [], _zoho: [], _derived: [] }];
  const all = [...zoho, ...up];
  const q = R.query(all, {});
  assert.equal(q.total, 4, 'the Void row is hidden by default');
  assert.deepEqual([q.status_counts.paid, q.status_counts.void, q.status_counts.jr], [3, 1, 1]);
  assert.equal(q.totals.sub_total, 1150, '150 once for X1 (only its 2nd line has it) + 1,000');
  for (const dir of ['asc', 'desc']) assert.equal(R.query(all, { dir }).totals.sub_total, 1150, `whichever line of X1 comes first (${dir})`);
  assert.equal(q.totals.total, 1357);
  assert.equal(q.documents, 3);
  assert.equal(R.query(all, { source: 'file' }).total, 3);
  assert.equal(R.query(all, { source: 'zoho' }).total, 1);
  assert.equal(R.query(all, { types: 'jr' }).total, 1);
  assert.equal(R.query(all, { from: '2026-04-01', to: '2026-04-30' }).totals.item_total_c, 150);
});

// ── The API ──────────────────────────────────────────────────────────────────
async function app() {
  H.tempStore();
  const w = world();
  const router = require('..');
  const USERS = [
    { id: '1', username: 'admin', name: 'Admin A', role: 'admin', active: true },
    { id: '2', username: 'view', name: 'Viewer V', role: 'user', active: true, permissions: { sales: { enabled: true, sections: { section_revenue_report: true } } } },
    { id: '3', username: 'edit', name: 'Editor E', role: 'user', active: true, permissions: { sales: { enabled: true, sections: { section_revenue_report: true, rr_edit: true } } } },
  ];
  const zr = H.fakeZr(w);
  const ctx = router.init({ zr, zw: {}, loadUsers: async () => USERS, now: TODAY, log: { error() {} }, settings: FAST });
  for (const co of C.COMPANIES) await ctx.sync.step(co.id, { until: Date.now() + 60000 });
  const a = express(); a.use(express.json());
  a.use('/api/revenue-report', (req, res, next) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); }, router);
  const server = await new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/revenue-report`;
  const call = async (who, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'x-user': who, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  const send = async (who, buf, { dry = false, name = 'Revenue Q1 Q2.xlsx' } = {}) => {
    const f = new FormData();
    if (dry) f.append('dry_run', '1');
    f.append('file', new Blob([buf]), name);
    const r = await fetch(`${base}/upload`, { method: 'POST', headers: { 'x-user': who }, body: f });
    return { status: r.status, body: await r.json() };
  };
  return { call, send, close: () => server.close() };
}

test('API: check first (nothing saved), then save; the rows, months, source filter, export and status; uploaded rows are not edited; rights; remove', async () => {
  const { call, send, close } = await app();
  try {
    const buf = workbook([
      inv('IN/26-27/GJ/0101', '2026-04-15', 100000, { 'Invoice SubTotal': 100000, 'Invoice Total': 118000, 'Associated Credit note Number ': 'CN/26-27/GJ/0005' }),
      inv('IN/26-27/GJ/0102', '2026-08-01', 40000, { 'Invoice Status': 'Overdue' }),
      inv('NEDDLE/26-27/010', '2026-09-30', 80000, { 'Company Name': NEDDLE }),
      inv('IN/26-27/GJ/0200', '2026-10-02', 5000),
    ]);
    let m = (await call('1', 'GET', '/meta')).body;
    assert.equal(m.zoho_from, '2026-10-01');
    assert.deepEqual([m.upload.period.from, m.upload.period.to, m.upload.files.length], ['2026-04-01', '2026-09-30', 0]);
    assert.equal((await send('2', buf, { dry: true })).status, 403, 'view-only cannot upload');
    const pre = await send('3', buf, { dry: true });
    assert.equal(pre.status, 200);
    assert.deepEqual([pre.body.saved, pre.body.rows, pre.body.error_count, pre.body.summary.devx.rows, pre.body.summary.neddle.rows], [false, 3, 0, 2, 1]);
    assert.ok(pre.body.warnings.some(x => /dated after 2026-09-30/.test(x)));
    assert.equal((await call('1', 'GET', '/rows?source=file')).body.total, 0, 'the check saved nothing');
    const saved = await send('3', buf);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.saved, true);
    const all = (await call('1', 'GET', '/rows?size=100')).body;
    assert.ok(!all.rows.some(r => r.kind !== 'up' && r.date < '2026-10-01'), 'nothing from Zoho before 1 October');
    assert.equal(all.rows.filter(r => r.kind === 'up').length, 3);
    assert.ok(!all.rows.some(r => r.key === 'cn:CN5:CL5'), 'the November credit note the Excel names is not counted twice');
    const apr = (await call('1', 'GET', '/rows?from=2026-04-01&to=2026-04-30')).body;
    assert.deepEqual([apr.total, apr.totals.item_total_c, apr.totals.sub_total, apr.rows[0].company, apr.rows[0].status], [1, 100000, 100000, DEVX, 'Paid']);
    assert.equal((await call('1', 'GET', '/rows?source=zoho&from=2026-04-01&to=2026-09-30')).body.total, 0);
    assert.equal((await call('1', 'GET', '/rows?status=overdue&source=file')).body.total, 1);
    m = (await call('1', 'GET', '/meta')).body;
    assert.deepEqual(m.upload.files.map(f => [f.name, f.rows, f.by, f.companies]), [['Revenue Q1 Q2.xlsx', 3, 'Editor E', { devx: ['2026-04', '2026-08'], neddle: ['2026-09'] }]]);
    assert.deepEqual(m.companies.find(c => c.id === 'devx').uploaded, { rows: 2, cn_in_file: ['CN/26-27/GJ/0005'] });
    // export: the uploaded rows in the same 32 columns
    const x = await call('1', 'GET', '/export?from=2026-04-01&to=2026-09-30');
    const aoa = XLSX.utils.sheet_to_json(XLSX.read(x.body, { type: 'buffer' }).Sheets['Revenue Report'], { header: 1, raw: true });
    assert.equal(aoa[0].length, 32);
    assert.deepEqual(aoa.slice(1, -1).map(r => r[3]).sort(), ['IN/26-27/GJ/0101', 'IN/26-27/GJ/0102', 'NEDDLE/26-27/010']);
    // not edited here
    const key = apr.rows[0].key;
    const e = await call('1', 'POST', '/edit', { company: 'devx', key, col: 'category', value: 'Enterprise' });
    assert.equal(e.status, 400); assert.match(e.body.error, /uploaded Excel/);
    // a file with problems is refused and saves nothing
    const badBuf = workbook([inv('IN/26-27/GJ/0300', '2026-05-01', 'abc')]);
    const refused = await send('3', badBuf);
    assert.equal(refused.status, 400); assert.match(refused.body.error, /Nothing was saved: Row 3/);
    assert.equal((await call('1', 'GET', '/rows?source=file')).body.total, 3);
    // the edit log
    const log = (await call('1', 'GET', '/audit')).body.entries;
    assert.ok(log.some(l => l.col === 'upload' && l.saved_to === 'upload' && l.number === 'Revenue Q1 Q2.xlsx' && /3 rows, Apr-26 to Sep-26/.test(l.to)));
    // remove
    assert.equal((await call('2', 'DELETE', `/upload/${saved.body.file_id}`)).status, 403);
    const del = await call('3', 'DELETE', `/upload/${saved.body.file_id}`);
    assert.deepEqual(del.body, { ok: true, removed: 3 });
    assert.equal((await call('1', 'GET', '/rows?source=file')).body.total, 0);
    assert.ok((await call('1', 'GET', '/rows')).body.rows.some(r => r.key === 'cn:CN5:CL5'), 'with the Excel gone the credit note counts again');
    assert.equal((await call('3', 'DELETE', `/upload/${saved.body.file_id}`)).status, 404);
  } finally { close(); }
});
