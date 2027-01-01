'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PC = require('../lib/poCalc');
const G = require('../lib/gstCheck');
const SET = require('../lib/settings');
const H = require('./helpers');

const L = r => Math.round(r * 100);   // rupees → paise

test('PO figures: the requirement\'s worked example (TDS on the bill, advance against the PO)', () => {
  const po1 = { purchaseorder_id: 'po1', purchaseorder_number: 'PO-001', status: 'partially_billed', total: 1180000, tax_total: 180000, line_items: [], bills: [{ bill_id: 'b1', status: 'paid', total: 490000, balance: 0 }] };
  const r1 = PC.computePo(po1, { billsById: new Map([['b1', { total: 490000, balance: 0, tds_total: 10000 }]]) });
  assert.equal(r1.basic, L(1000000)); assert.equal(r1.gst, L(180000)); assert.equal(r1.total, L(1180000));
  assert.equal(r1.settled, L(500000)); assert.equal(r1.outstanding, L(680000));
  const po2 = { purchaseorder_id: 'po2', purchaseorder_number: 'PO-002', status: 'open', total: 590000, tax_total: 90000, line_items: [], bills: [] };
  const r2 = PC.computePo(po2, { payments: [{ payment_id: 'p', balance: 200000, cf_purchase_order_no_unformatted: 'po2', status: 'paid' }] });
  assert.equal(r2.settled, L(200000)); assert.equal(r2.outstanding, L(390000));
});

test('PO figures: unpaid bill counts only its TDS; a partly paid bill counts what was paid + TDS; void bills ignored', () => {
  const po = { purchaseorder_id: 'x', status: 'billed', total: 118000, tax_total: 18000, line_items: [], bills: [{ bill_id: 'u', status: 'open', total: 116000, balance: 116000 }, { bill_id: 'v', status: 'void', total: 5000, balance: 0 }] };
  const r = PC.computePo(po, { billsById: new Map([['u', { total: 116000, balance: 116000, tds_total: 2000 }]]) });
  assert.equal(r.settled, L(2000)); assert.equal(r.outstanding, L(116000));
  const part = PC.computePo({ ...po, bills: [{ bill_id: 'u', status: 'partially_paid', total: 116000, balance: 16000 }] }, { billsById: new Map([['u', { total: 116000, balance: 16000, tds_total: 2000 }]]) });
  assert.equal(part.settled, L(102000));
});

test('PO figures: an advance applied to a linked bill is counted once; Zoho\'s own PO advance is not doubled', () => {
  const po = { purchaseorder_id: 'x', purchaseorder_number: 'PO-9', status: 'partially_billed', total: 100000, tax_total: 0, fcy_total_advance_unused: 10000, line_items: [], bills: [{ bill_id: 'b', status: 'paid', total: 40000, balance: 0 }] };
  const pays = [
    { payment_id: 'applied', balance: 0, amount: 40000, cf_purchase_order_no_unformatted: 'x' },           // applied to the bill: only in the bill
    { payment_id: 'native', balance: 10000, amount: 10000, cf_purchase_order_no_unformatted: 'x', purchaseorder_number: 'PO-9' },   // Zoho's own advance
    { payment_id: 'cf', balance: 5000, amount: 5000, cf_purchase_order_no_unformatted: 'x' },
    { payment_id: 'other', balance: 7000, amount: 7000, cf_purchase_order_no_unformatted: 'y' },
  ];
  const r = PC.computePo(po, { billsById: new Map([['b', { total: 40000, balance: 0, tds_total: 0 }]]), payments: pays });
  assert.equal(r.settled, L(40000 + 10000 + 5000));
});

test('PO figures: a bill shared by two POs counts only its share (from the bill\'s line items); unknown split is flagged', () => {
  const owner = new Map([['l1', 'A'], ['l2', 'B']]);
  const share = PC.allocate({ line_items: [{ item_total: 300, purchaseorder_item_id: 'l1', line_item_taxes: [] }, { item_total: 100, purchaseorder_item_id: 'l2', line_item_taxes: [] }] }, owner);
  assert.deepEqual(share, { A: 0.75, B: 0.25 });
  const po = id => ({ purchaseorder_id: id, status: 'billed', total: 1000, tax_total: 0, line_items: [], bills: [{ bill_id: 's', status: 'paid', total: 400, balance: 0 }] });
  const ctx = { billsById: new Map([['s', { total: 400, balance: 0, tds_total: 0 }]]), sharedBills: new Set(['s']), shares: { s: share } };
  assert.equal(PC.computePo(po('A'), ctx).settled, L(300));
  assert.equal(PC.computePo(po('B'), ctx).settled, L(100));
  const unknown = PC.computePo(po('A'), { ...ctx, shares: { s: null } });
  assert.equal(unknown.settled, L(400));
  assert.ok(unknown.flags.some(f => f.code === 'shared_bill'));
});

test('PO eligibility: only approved POs', () => {
  for (const st of ['approved', 'open', 'partially_billed', 'billed', 'closed', 'accepted']) assert.equal(PC.isEligible(st), true, st);
  for (const st of ['draft', 'pending_approval', 'cancelled', 'rejected', 'void', '']) assert.equal(PC.isEligible(st), false, st);
});

test('Reservations: waiting requests hold their amount; approved ones until Zoho shows them paid; closed ones nothing', () => {
  const r = (id, status, amount, extra = {}) => ({ id, number: id, status, lines: [{ po_id: 'po', requested: amount, ...extra }], approvals: extra.at ? { l4: { at: extra.at } } : {} });
  const reqs = [r('a', 'pending_l2', 100), r('b', 'returned', 50), r('c', 'rejected', 999), r('d', 'cancelled', 999), r('e', 'draft', 999), r('f', 'approved', 200, { settled_at_approval: 1000, at: '2026-12-01' })];
  assert.equal(PC.reservations('po', reqs, 1000).reserved, 350);
  assert.equal(PC.reservations('po', reqs, 1150).reserved, 200, 'Zoho shows 150 of the approved 200 paid');
  assert.equal(PC.reservations('po', reqs, 1500).reserved, 150, 'fully paid: nothing held for it');
  assert.equal(PC.reservations('po', reqs, 1000, 'a').reserved, 250, 'the request itself is left out');
});

test('Amounts typed by a person', () => {
  assert.equal(PC.parseAmount('3,00,000').p, L(300000));
  assert.equal(PC.parseAmount('1.5').p, 150);
  assert.match(PC.parseAmount('-5').error, /negative/);
  assert.match(PC.parseAmount('abc').error, /not a valid/);
  assert.match(PC.parseAmount('').error, /required/);
  assert.match(PC.parseAmount('1.005').error, /two decimals/);
});

// ── GST due-date calendar and checks ──
const S = SET.merge(null);
const reg = (o = {}) => ({ status: 'Active', taxpayer_type: 'Regular', reg_date: '2026-04-01', verified_at: '2026-12-28T10:00:00Z', ...o });

test('Due dates: monthly GSTR-1 on the 11th and GSTR-3B on the 20th; nothing not yet due', () => {
  const rows = G.schedule({ type: 'Regular', segments: [], stateCode: '24', start: '2026-10', today: '2027-01-01' });
  assert.deepEqual(rows.map(r => `${r.return_type} ${r.period} ${r.due}`), ['GSTR-1 2026-10 2026-11-11', 'GSTR-3B 2026-10 2026-11-20', 'GSTR-1 2026-11 2026-12-11', 'GSTR-3B 2026-11 2026-12-20']);
});

test('Due dates: QRMP quarters — GSTR-1 on the 13th, GSTR-3B on the 22nd (category X, Gujarat) or 24th (category Y, Rajasthan)', () => {
  const seg = [{ from: '2026-04', freq: 'quarterly' }];
  const gj = G.schedule({ type: 'Regular', segments: seg, stateCode: '24', start: '2026-04', today: '2027-01-01' });
  assert.deepEqual(gj.map(r => `${r.return_type} ${r.period} ${r.due}`), ['GSTR-1 2026-06 2026-07-13', 'GSTR-3B 2026-06 2026-07-22', 'GSTR-1 2026-09 2026-10-13', 'GSTR-3B 2026-09 2026-10-22']);
  const rj = G.schedule({ type: 'Regular', segments: seg, stateCode: '08', start: '2026-04', today: '2027-01-01' });
  assert.equal(rj.find(r => r.return_type === 'GSTR-3B').due, '2026-07-24');
});

test('Due dates: composition CMP-08 and GSTR-4 (30 June from FY 2024-25); extensions from Settings apply by state', () => {
  const c = G.schedule({ type: 'Composition', segments: [], stateCode: '24', start: '2025-04', today: '2026-07-01' });
  assert.ok(c.some(r => r.return_type === 'GSTR-4' && r.due === '2026-06-30' && r.label === 'FY 2025-26'));
  assert.ok(c.some(r => r.return_type === 'CMP-08' && r.period === '2026-03' && r.due === '2026-04-18'));
  const ext = [{ return_type: 'GSTR-3B', period: '2026-11', due: '2027-01-10', states: ['24'] }];
  const gj = G.schedule({ type: 'Regular', segments: [], stateCode: '24', start: '2026-11', today: '2027-01-01', extensions: ext });
  assert.ok(!gj.some(r => r.return_type === 'GSTR-3B'), 'extended to 10 Jan: not yet due');
  const mh = G.schedule({ type: 'Regular', segments: [], stateCode: '27', start: '2026-11', today: '2027-01-01', extensions: ext });
  assert.ok(mh.some(r => r.return_type === 'GSTR-3B'), 'the extension was only for Gujarat');
});

test('Registration check: no GSTIN, invalid GSTIN, not verified, expired, active, cancelled', () => {
  const today = '2027-01-01';
  assert.equal(G.evalRegistration('', null, S, today).status, 'GSTIN Not Available');
  assert.equal(G.evalRegistration('24AAACA1111A1ZZ', null, S, today).status, 'Invalid GSTIN');
  assert.equal(G.evalRegistration(H.G_ALPHA, null, S, today).result, 'pending');
  assert.equal(G.evalRegistration(H.G_ALPHA, reg({ verified_at: '2026-11-01T10:00:00Z' }), S, today).code, 'expired');
  assert.equal(G.evalRegistration(H.G_ALPHA, reg(), S, today).result, 'pass');
  const c = G.evalRegistration(H.G_ALPHA, reg({ status: 'Cancelled', cancel_date: '2026-12-01' }), S, today);
  assert.equal(c.result, 'fail'); assert.match(c.text, /Cancelled/);
  assert.equal(G.evalRegistration(H.G_ALPHA, reg({ status: 'Verification Failed' }), S, today).result, 'pending');
});

test('Return check: filed up to a period, a gap found pending, returns due after the check are "not verified"', () => {
  const today = '2027-01-01', r = reg({ reg_date: '2026-09-15' });
  const ok = G.evalReturns(H.G_ALPHA, r, { upto: { 'GSTR-1': '2026-11', 'GSTR-3B': '2026-11' }, verified_at: '2026-12-28T10:00:00Z' }, S, today);
  assert.equal(ok.result, 'pass'); assert.equal(ok.rows.length, 6);
  const gap = G.evalReturns(H.G_ALPHA, r, { upto: { 'GSTR-1': '2026-11', 'GSTR-3B': '2026-11' }, entries: { 'GSTR-3B|2026-10': { status: 'pending' } }, verified_at: '2026-12-28T10:00:00Z' }, S, today);
  assert.equal(gap.result, 'fail'); assert.equal(gap.by_type['GSTR-3B'].result, 'fail'); assert.equal(gap.by_type['GSTR-1'].result, 'pass');
  const behind = G.evalReturns(H.G_ALPHA, r, { upto: { 'GSTR-1': '2026-10', 'GSTR-3B': '2026-10' }, verified_at: '2026-12-28T10:00:00Z' }, S, today);
  assert.equal(behind.result, 'fail', 'November was due before the check and not filed');
  const old = G.evalReturns(H.G_ALPHA, r, { upto: { 'GSTR-1': '2026-10', 'GSTR-3B': '2026-10' }, verified_at: '2026-11-25T10:00:00Z' }, S, today);
  assert.equal(old.result, 'pending'); assert.equal(old.code, 'incomplete');
  const partial = G.evalReturns(H.G_ALPHA, r, { check_from: '2026-11', upto: { 'GSTR-1': '2026-11', 'GSTR-3B': '2026-11' }, verified_at: '2026-12-28T10:00:00Z' }, S, today);
  assert.equal(partial.code, 'incomplete', 'months before the checked range are not verified');
  assert.equal(G.evalReturns(H.G_ALPHA, null, null, S, today).code, 'need_registration');
});

test('Settings: names, extensions and validity are checked', () => {
  const cur = SET.merge(null);
  assert.equal(SET.validate({ names: { level2: 'Anurag S', accounts: 'Sameer M', final: 'CFO' } }, cur).names.final, 'CFO');
  assert.throws(() => SET.validate({ names: { level2: '' } }, cur), /1–40/);
  assert.throws(() => SET.validate({ due_date_extensions: [{ return_type: 'GSTR-9', period: '2026-11', due: '2027-01-10' }] }, cur), /return type/);
  assert.deepEqual(SET.validate({ due_date_extensions: [{ return_type: 'GSTR-3B', period: '2026-11', due: '2027-01-10', states: '24, 27' }] }, cur).due_date_extensions[0].states, ['24', '27']);
  assert.throws(() => SET.validate({ gst_registration_valid_days: 0 }, cur), /1–365/);
});
