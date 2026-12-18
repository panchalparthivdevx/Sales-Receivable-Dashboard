/**
 * Documents Management → categories of the left side bar (lib/docCategories.js, docmgmt.js). ALL data is SYNTHETIC.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const DC = require('../lib/docCategories');

const { call } = H;
const ok = r => { assert.ok(r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
// 18 Dec 2026: Company Master Documents put first — the others follow it
const BUILT_IN = ['Company Master Documents', 'Financial Statements', 'GST', 'TDS', 'Payroll', 'Banking', 'Insurance', 'Agreements', 'Loans', 'Letters', 'Audit'];

test('categories: the eleven built in, in order and numbered; names checked; the same name twice refused', () => {
  const doc = DC.EMPTY();
  assert.deepEqual(DC.list(doc).map(c => [c.no, c.name, c.builtin]), BUILT_IN.map((n, i) => [i + 1, n, true]));
  const c = DC.add(doc, '  Statutory   Registers ', { id: 'm', name: 'Maker' });
  assert.equal(c.name, 'Statutory Registers', 'spaces tidied');
  assert.deepEqual(DC.list(doc).slice(-1).map(x => [x.no, x.name, x.builtin, x.by]), [[12, 'Statutory Registers', false, 'Maker']]);
  assert.throws(() => DC.add(doc, 'gst', { id: 'm', name: 'Maker' }), /already a category/, 'a built-in name in another case');
  assert.throws(() => DC.add(doc, 'STATUTORY registers', { id: 'm', name: 'Maker' }), /already a category/);
  assert.throws(() => DC.add(doc, 'x', { id: 'm', name: 'Maker' }), /at least 2/);
  assert.throws(() => DC.add(doc, 'a'.repeat(61), { id: 'm', name: 'Maker' }), /at most 60/);
  assert.throws(() => DC.add(doc, 'Board <script>', { id: 'm', name: 'Maker' }), /letters, numbers/);
  assert.throws(() => DC.add(doc, 'Tax / Other', { id: 'm', name: 'Maker' }), /letters, numbers/, 'no slash: the name later names a OneDrive folder');
  assert.equal(DC.add(doc, 'R&D (Grants) - 2026, Part-1', { id: 'm', name: 'Maker' }).name, 'R&D (Grants) - 2026, Part-1');
});

test.before(() => H.start());
test.after(() => H.stop());

test('routes: everyone sees the categories; master / admin add; auditors and others cannot; live and demo kept apart; audited', async () => {
  const first = ok(await call('c', 'GET', '/docmgmt/categories'));
  assert.deepEqual(first.categories.slice(0, 11).map(c => c.name), BUILT_IN);
  assert.equal(first.can_add, false, 'a reviewer cannot add');
  assert.equal(ok(await call('m', 'GET', '/docmgmt/categories')).can_add, true);
  assert.equal((await call('c', 'POST', '/docmgmt/categories', { name: 'Board Minutes' })).status, 403);
  assert.equal((await call('aud', 'POST', '/docmgmt/categories', { name: 'Board Minutes' })).status, 403, 'auditors read only');
  assert.equal((await call('n', 'GET', '/docmgmt/categories')).status, 403, 'no module access');
  const r = ok(await call('m', 'POST', '/docmgmt/categories', { name: 'Board Minutes' }));
  assert.equal(r.category.name, 'Board Minutes'); assert.equal(r.category.no, 12); assert.equal(r.categories.length, 12);
  assert.equal((await call('1', 'POST', '/docmgmt/categories', { name: 'board minutes' })).status, 409);
  assert.equal((await call('1', 'POST', '/docmgmt/categories', { name: '' })).status, 400);
  assert.deepEqual(ok(await call('c', 'GET', '/docmgmt/categories')).categories.map(c => c.name).slice(-1), ['Board Minutes'], 'everyone sees the added category');
  // the demo space has its own list
  assert.equal(ok(await call('c', 'GET', '/docmgmt/categories', undefined, { space: 'demo' })).categories.length, 11);
  // never deleted
  assert.equal((await call('1', 'DELETE', `/docmgmt/categories/${r.category.id}`)).status, 403);
  assert.equal(ok(await call('c', 'GET', '/docmgmt/categories')).categories.length, 12);
  // audited
  const audit = ok(await call('1', 'GET', '/audit?limit=20'));
  const rows = audit.entries || audit.rows || audit.audit || [];
  assert.ok(rows.some(e => e.action === 'docmgmt_category_added' && /Board Minutes/.test(e.summary || '')), 'the addition is in the audit trail');
});
