/**
 * "Update number in Zoho" (user's request, 31 Dec 2026): which rows qualify, the one Zoho write, and the status it leads to.
 * SYNTHETIC data; Zoho is the fake organisation (tests/fakeZoho.js) — nothing here can reach the real Zoho.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./fakeZoho');
const { books, portal, SUP2 } = require('./helpers');
const RN = require('../lib/rename');
const ZW = require('../lib/zohoWrite');
const { matchSet } = require('../lib/match');

// ── which rows qualify ──
const W = { taxable: true, igst: true, cgst: true, sgst: true, cess: true };
const row = (o = {}) => ({
  status: 'suggested', rule: 'R4', doc_type: 'INV', flags: [], within: { ...W, ...(o.within || {}) },
  b: [{ id: 'zb:1:bill:a', kind: 'bill', no: '2025-26/CS-1163', date: '2026-03-25', date_assumed: false, gstin: F.SUP_GJ, vendor_id: 'v1', ...(o.b || {}) }],
  p: [{ id: 'p1', no: '20252026/CS/1163', date: '2026-03-25', gstin: F.SUP_GJ, period: '2026-04', ...(o.p || {}) }],
  ...(o.row || {}),
});

test('a suggested pair whose only difference is the number qualifies; every other case says why not', () => {
  const ok = RN.check(row());
  assert.deepEqual(ok, { ok: true, why: '', from: '2025-26/CS-1163', to: '20252026/CS/1163' });
  const why = o => { const c = RN.check(row(o)); assert.equal(c.ok, false); return c.why; };
  assert.match(why({ row: { status: 'mismatched' } }), /Only a suggested match/);
  assert.match(why({ row: { rule: 'X1' } }), /supplier GSTIN is not the same/);
  assert.match(why({ row: { rule: 'R6' } }), /grouped/);
  assert.match(why({ b: { kind: 'vendor_credit' } }), /Vendor credits are not updated/);
  assert.match(why({ b: { kind: 'expense' } }), /Only bills/);
  assert.match(why({ p: { gstin: SUP2 } }), /supplier GSTIN is not the same/);
  assert.match(why({ b: { date_assumed: true } }), /no supplier invoice date/);
  assert.match(why({ p: { date: '2026-03-26' } }), /invoice dates differ \(Zoho 2026-03-25, GSTR-2B 2026-03-26\)/);
  assert.match(why({ within: { cgst: false } }), /tax amount differs by more than the tolerance/);
  assert.ok(RN.check(row({ within: { taxable: false } })).ok, 'the taxable value alone does not stop it (taxes decide, as for the status)');
  assert.match(why({ row: { flags: ['tax_type_mismatch'] } }), /IGST and CGST/);
  assert.match(why({ row: { flags: ['ambiguous'] } }), /More than one document/);
  assert.match(why({ p: { no: '' } }), /no document number/);
  assert.match(why({ p: { no: '2025-26/CS-1163' } }), /already the same/);
  assert.match(why({ row: { b: [], p: [] } }), /one bill and one GSTR-2B/);
});

test('a number this vendor already uses on another bill is refused (two bills would carry one number)', () => {
  const target = row({ p: { no: 'K-100' }, b: { no: 'K-10O' } });
  const others = [{ b: [{ id: 'zb:1:bill:e', kind: 'bill', no: 'K100', vendor_id: 'v1', gstin: F.SUP_GJ, date: '2026-01-02' }] }];
  assert.equal(RN.duplicateOf(target, others).id, 'zb:1:bill:e');
  assert.equal(RN.duplicateOf(target, [{ b: [{ ...others[0].b[0], vendor_id: 'v9', gstin: SUP2 }] }]), null);           // another vendor may use the number
  assert.equal(RN.duplicateOf(target, [{ b: [{ ...target.b[0] }] }]), null);                                             // the bill itself is not a duplicate
  assert.match(RN.commentText({ from: '04 (2026-27)', to: '04/26-27', period: RN.periodText('2026-09'), gstin: 'X', by: 'Asha' }), /from "04 \(2026-27\)" to "04\/26-27" .*GSTR-2B \(Sep 2026\).*by Asha/);
});

// ── the one Zoho write ──
const fakeOrg = () => {
  const zr = F.makeFake();
  zr.put('bills', F.bill({ id: 'a', no: 'OLD-1', date: '2026-10-05' }));
  const w = F.writeHttp(zr);
  const zw = ZW.create({ zr, http: w, zoho: { getAccessToken: async () => 't' }, env: { ZOHO_API_DOMAIN: 'https://fake' }, sleep: async () => {} });
  return { zr, w, zw };
};

test('the update sends ONLY vendor_id + bill_number, re-reads the bill to prove nothing else changed, and leaves a comment', async () => {
  const { zr, w, zw } = fakeOrg();
  const out = await zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1', comment: 'changed by Asha' });
  assert.deepEqual(w.puts, [{ id: 'a', org: F.ORG, body: { vendor_id: 'v1', bill_number: 'NEW/1' } }]);
  assert.deepEqual(w.calls, ['PUT /bills/a', 'POST /bills/a/comments']);
  assert.deepEqual(zr.log.filter(x => x.startsWith('GET')), ['GET /bills/a', 'GET /bills/a']);                            // read before and after
  assert.deepEqual(out.changed_other, []); assert.equal(out.comment_ok, true); assert.equal(out.after.bill_number, 'NEW/1');
  assert.deepEqual(w.comments, [{ id: 'a', org: F.ORG, description: 'changed by Asha' }]);
  // Zoho already carrying the number → no write at all
  const again = await zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1' });
  assert.equal(again.already, true); assert.equal(w.puts.length, 1);
});

test('nothing is written when the number in Zoho was changed since the last sync, or the bill is void', async () => {
  const { zr, w, zw } = fakeOrg();
  zr.store.bills.get('a').detail.bill_number = 'SOMEONE-ELSE';
  await assert.rejects(zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1' }), /now "SOMEONE-ELSE", not "OLD-1".*Nothing was changed/);
  zr.store.bills.get('a').detail.bill_number = 'OLD-1'; zr.store.bills.get('a').detail.status = 'void';
  await assert.rejects(zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1' }), /void/);
  await assert.rejects(zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: '' }), /empty/);
  assert.equal(w.puts.length, 0); assert.equal(w.comments.length, 0);
});

test('Zoho refusing the change is reported in its own words; a change Zoho made to anything else is reported, not hidden', async () => {
  const { zr, w, zw } = fakeOrg();
  w.fail = { code: 13011, message: 'Bill number already exists for this vendor.' };
  const e = await zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1', comment: 'x' }).catch(x => x);
  assert.equal(ZW.errText(e), 'Zoho: Bill number already exists for this vendor. (code 13011)');
  assert.equal(w.comments.length, 0); assert.equal(zr.store.bills.get('a').detail.bill_number, 'OLD-1');
  w.fail = null;
  w.sideEffect = entry => { entry.detail.tds_amount = 99; };                                                              // Zoho recalculated something
  const out = await zw.updateBillNumber(F.ORG, 'a', { from: 'OLD-1', to: 'NEW/1' });
  assert.deepEqual(out.changed_other, ['tds_amount']);
  assert.deepEqual(ZW.changedFields({ a: 1, last_modified_time: 'x', bill_number: 'p' }, { a: 1, last_modified_time: 'y', bill_number: 'q' }), []);
});

// ── the status after the update ──
test('a renamed pair shows "Matched after Updation of Document Number" while Zoho carries the GSTR-2B number', () => {
  const b = books({ no: 'NEW/1', cgst: 90, sgst: 90 }), p = portal({ no: 'NEW/1', cgst: 92, sgst: 90 });
  const lk = { books_ids: [b.id], portal_ids: [p.id], by: 'Asha', at: '2026-12-31T10:00:00Z', approved_from: 'R4', renamed: { from: 'OLD-1', to: 'NEW/1', by: 'Asha', at: '2026-12-31T10:00:00Z' } };
  const r = matchSet([b], [p], {}, { links: [lk] }).rows[0];
  assert.equal(r.status, 'updated'); assert.equal(r.rule, 'UPD'); assert.ok(r.flags.includes('doc_no_updated'));
  assert.equal(r.decision.renamed.from, 'OLD-1');
  assert.match(r.explain[0], /changed in Zoho from "OLD-1" to "NEW\/1".*by Asha on 2026-12-31/);
  // later a tax moved beyond ±₹3 → Mismatched (still flagged as renamed)
  const p2 = portal({ no: 'NEW/1', cgst: 95, sgst: 90 });
  const r2 = matchSet([b], [p2], {}, { links: [{ ...lk, portal_ids: [p2.id] }] }).rows[0];
  assert.equal(r2.status, 'mismatched'); assert.ok(r2.flags.includes('doc_no_updated'));
  // someone changed the number again in Zoho → an ordinary reviewer's link, said so
  const b3 = books({ no: 'OTHER', cgst: 90, sgst: 90 });
  const r3 = matchSet([b3], [p], {}, { links: [{ ...lk, books_ids: [b3.id] }] }).rows[0];
  assert.equal(r3.rule, 'MANUAL'); assert.equal(r3.status, 'tolerance'); assert.ok(!r3.flags.includes('doc_no_updated'));
  assert.match(r3.explain[0], /Zoho now shows "OTHER"/);
});
