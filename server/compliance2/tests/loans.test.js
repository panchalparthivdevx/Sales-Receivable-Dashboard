/**
 * Loans → Add New Loans (lib/loans.js, loans.js): validation, calculations, Loan ID, categories and lenders without duplicates, ESCROW
 * details (shown masked, kept encrypted, inactive with ESCROW = No), client mapping and its risk flags, contact persons (up to five, one
 * primary), status changes, change history, rights, live / demo separation. ALL data is SYNTHETIC.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const LN = require('../lib/loans');
const router = require('..');

const { call } = H;
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const ACCOUNT = '000987654321';                       // leading zeros must survive

// ── Pure rules ──────────────────────────────────────────────────────────────
test('amounts, rates, tenure, dates: the user\'s examples', () => {
  assert.equal(LN.toPaise('₹5,00,00,000'), 5000000000);
  assert.equal(LN.toPaise('4,50,00,000.10'), 4500000010);
  assert.equal(LN.toPaise(45000000.5), 4500000050);
  assert.equal(LN.toPaise('1.234'), undefined);
  assert.equal(LN.toPaise('abc'), undefined);
  assert.equal(LN.toPaise(''), null);
  assert.equal(LN.inr(5000000000 - 4500000000), '₹50,00,000');
  // tenure in years → months; End Date suggested from Start Date + tenure (01/04/2026 + 60 months → 31/03/2031)
  const c = y => LN.clean({ loan: { entity_id: 'E', tenure_value: y, tenure_unit: 'Years' } }, { mode: 'draft', entityIds: ['E'], lenders: [], categories: [] }).loan.tenure_months;
  assert.deepEqual([c('3'), c('5'), c('7'), c('2.5')], [36, 60, 84, 30]);
  assert.ok(LN.clean({ loan: { entity_id: 'E', tenure_value: '1.1', tenure_unit: 'Years' } }, { mode: 'draft', entityIds: ['E'], lenders: [], categories: [] }).errors.tenure_value);
  assert.equal(LN.suggestEnd('2026-04-01', 60), '2031-03-31');
  assert.equal(LN.suggestEnd('2026-01-31', 1), '2026-02-28');
  assert.equal(LN.suggestEnd('2028-01-31', 1), '2028-02-29');
  // instalment day not in the month → the month's last day
  assert.equal(LN.instalmentOn(2026, 2, 31), '2026-02-28');
  assert.equal(LN.instalmentOn(2028, 2, 30), '2028-02-29');
  assert.equal(LN.instalmentOn(2026, 4, 'last'), '2026-04-30');
  assert.equal(LN.instalmentOn(2026, 5, 10), '2026-05-10');
  assert.equal(LN.toDate('31/03/2031'), '2031-03-31');
  assert.equal(LN.toDate('31/02/2031'), undefined);
  assert.equal(LN.toMobile('98765 43210'), '+919876543210');
  assert.equal(LN.toMobile('+91-98765-43210'), '+919876543210');
  assert.equal(LN.toMobile('12345'), null);
  assert.equal(LN.mobileText('+919876543210'), '+91 98765 43210');
  assert.ok(LN.IFSC_RE.test('HDFC0001234'));
  assert.ok(!LN.IFSC_RE.test('HDFC1001234'));
});

test('TDS Applicable: a draft needs no answer, Save Loan does; a body without the field changes nothing', () => {
  const ctx = mode => ({ mode, entityIds: ['E1'], lenders: [], categories: [] });
  const d = LN.clean({ loan: { entity_id: 'E1', tds_applicable: '' } }, ctx('draft'));
  assert.ok(!d.errors.tds_applicable);
  assert.deepEqual([d.loan.tds_applicable, d.loan.tds_mode], ['', '']);
  assert.ok(LN.clean({ loan: { entity_id: 'E1', tds_applicable: '' } }, ctx('final')).errors.tds_applicable);
  const y = LN.clean({ loan: { entity_id: 'E1', tds_applicable: ' Yes ', tds_mode: 'Direct Debit' } }, ctx('final'));
  assert.deepEqual([y.loan.tds_applicable, y.loan.tds_mode, y.errors.tds_applicable, y.errors.tds_mode], ['Yes', 'Direct Debit', undefined, undefined]);
  const old = LN.clean({ loan: { entity_id: 'E1' } }, ctx('final'));
  assert.ok(!('tds_applicable' in old.loan) && !('tds_mode' in old.loan) && !old.errors.tds_applicable);
});

test('client totals and risk indicators (the user\'s table: ₹33,00,000 a month → ₹3,96,00,000 a year)', () => {
  const rows = [
    { branch: 'Ahmedabad', client: 'Client A', monthly_revenue_paise: 100000000, lockin_end: '2028-03-31', agreement_end: '2030-03-31' },
    { branch: 'Pune', client: 'Client B', monthly_revenue_paise: 150000000, lockin_end: '2029-06-30', agreement_end: '2031-06-30' },
    { branch: 'Mumbai', client: 'Client C', monthly_revenue_paise: 80000000, lockin_end: '2028-12-31', agreement_end: '2030-12-31' },
  ];
  const t = LN.clientTotals(rows);
  assert.deepEqual([t.clients, t.branches, t.monthly, t.annual], [3, 3, 3300000, 39600000]);
  const loanEnd = '2031-03-31';
  assert.deepEqual(LN.risksOf(rows[0], loanEnd).map(r => r.code), ['lockin_before_loan_end', 'agreement_before_loan_end']);
  assert.deepEqual(LN.risksOf(rows[1], loanEnd).map(r => r.code), ['lockin_before_loan_end']);
  assert.deepEqual(LN.risksOf({ lockin_end: '2032-01-01', agreement_end: '2031-12-31' }, loanEnd).map(r => r.code), ['lockin_after_agreement']);
});

test('categories and lenders: no duplicates whatever the capitals or spaces; Loan ID numbers never repeat', () => {
  const actor = { id: 'u', name: 'Tester' };
  const cats = { categories: [] };
  assert.deepEqual(LN.categoriesOf(cats).map(c => c.name), ['Bank', 'NBFC', 'NCD', 'ICD', 'Sale & Lease Back']);
  const c = LN.addCategory(cats, '  Supplier   Credit ', actor);
  assert.equal(c.name, 'Supplier Credit');
  assert.throws(() => LN.addCategory(cats, 'supplier credit', actor), e => e.status === 409);
  assert.throws(() => LN.addCategory(cats, ' nbfc ', actor), e => e.status === 409 && /NBFC/.test(e.message));
  assert.throws(() => LN.addCategory(cats, 'x', actor), e => e.status === 400);
  const lenders = { lenders: [] };
  const a = LN.addLender(lenders, 'ICICI Bank Ltd.', actor);
  const b = LN.addLender(lenders, ' icici   bank ltd ', actor);
  assert.equal(b.existed, true);
  assert.equal(b.lender.id, a.lender.id);
  assert.equal(lenders.lenders.length, 1);
  const doc = { counters: {}, loans: [] };
  const E = { id: 'E1', short_code: 'DEVX' };
  const n1 = LN.nextLoanNo(doc, E, '2026-27');
  doc.loans.push({ loan_no: n1 });
  assert.equal(n1, 'DEVX/LN/2026-27/001');
  assert.equal(LN.nextLoanNo(doc, E, '2026-27'), 'DEVX/LN/2026-27/002');
  assert.equal(LN.nextLoanNo(doc, E, '2027-28'), 'DEVX/LN/2027-28/001');
  // a counter that is behind (e.g. a restored store) never hands out a number already used — a moved draft's former number included
  const behind = { counters: {}, loans: [{ loan_no: 'DEVX/LN/2026-27/001' }, { loan_no: 'DEVX/LN/2026-27/003', former_nos: ['DEVX/LN/2026-27/002'] }] };
  assert.equal(LN.nextLoanNo(behind, E, '2026-27'), 'DEVX/LN/2026-27/004');
});

test('bank account numbers: encrypted, opened only with the key, kept with leading zeros; history masks them', () => {
  const env = { C2_FILE_KEY: 'ab'.repeat(32), JWT_SECRET: 'x' };
  const box = LN.seal(ACCOUNT, env);
  assert.equal(box.k, 1);
  assert.ok(!JSON.stringify(box).includes(ACCOUNT));
  assert.equal(LN.open(box, env), ACCOUNT);
  assert.equal(LN.open(box, { C2_FILE_KEY: 'cd'.repeat(32) }), null);
  // made with JWT_SECRET before C2_FILE_KEY was set → still readable after it is added
  const old = LN.seal(ACCOUNT, { JWT_SECRET: 'x' });
  assert.equal(old.k, 2);
  assert.equal(LN.open(old, env), ACCOUNT);
  assert.equal(LN.mask('4321', 12), '••••••••4321');
});

// ── Routes ──────────────────────────────────────────────────────────────────
const directoryCalls = [];
router.init({ clientDirectory: async q => {
  directoryCalls.push(q);
  if (!/synthetic loans/i.test(q.name)) return null;
  return { company: 'Synthetic Loans Ltd (cash flow)', as_of: '2026-11-14', rows: [
    { id: 'k1', branch: 'Ahmedabad', client: 'Client A', monthly_amount: 1000000, lockin_end: '2028-03-31', agreement_end: '2030-03-31' },
    { id: 'k2', branch: 'Pune', client: 'Client B', monthly_amount: 1500000, lockin_end: '2029-06-30', agreement_end: '2031-06-30' },
    { id: 'k3', branch: 'Mumbai', client: 'Client C', monthly_amount: null, lockin_end: '', agreement_end: '' },
  ] };
} });
H.USERS.push({ id: 'cf', username: 'cashflow', name: 'Cash Flow Initiator', role: 'user', active: true, permissions: { compliance_v2: { enabled: true, sections: { c2_initiator: true } }, cashflow: { enabled: true } } });

const S = {};
const fullBody = over => ({
  mode: 'final',
  loan: { entity_id: S.E.id, lender_id: S.lender.id, category_id: 'bank', loan_type: 'Secured', sanction: '5,00,00,000', disbursed: '4,50,00,000', rate: '10.50', rate_type: 'Floating',
    interest_method: 'Reducing', tenure_value: '5', tenure_unit: 'Years', start_date: '01/04/2026', end_date: '2031-03-31', instalment_day: '10', escrow: 'Yes', ...(over && over.loan) },
  escrow: { holder: 'Synthetic Loans Ltd ESCROW', bank: 'HDFC Bank', account: ACCOUNT, ifsc: 'hdfc0001234', branch: 'Navrangpura', ...(over && over.escrow) },
  clients: [
    { branch: 'Ahmedabad', client: 'Client A', source: 'cashflow', ref: 'k1', monthly_revenue: '10,00,000', lockin_end: '2028-03-31', agreement_end: '2030-03-31' },
    { branch: 'Pune', client: 'Client B', source: 'cashflow', ref: 'k2', monthly_revenue: '15,00,000', lockin_end: '2029-06-30', agreement_end: '2031-06-30' },
    { branch: 'Mumbai', client: 'Client C', source: 'manual', monthly_revenue: '8,00,000', lockin_end: '31/12/2028', agreement_end: '31/12/2030' },
  ],
  contacts: [{ name: 'Contact Person 1', email: 'Person1@Example.com', mobile: '98765 43210', primary: true }, { name: 'Contact Person 2', email: 'person2@example.com', mobile: '' }],
  ...Object.fromEntries(Object.entries(over || {}).filter(([k]) => !['loan', 'escrow'].includes(k))),
});
/** every stored file of the temporary store — the account number must never be in any of them in clear */
const storeText = () => fs.readdirSync(H.dataDir).map(f => fs.readFileSync(path.join(H.dataDir, f), 'utf8')).join('\n');

test('routes: masters, client list, draft, Save Loan, validation, ESCROW, history, status, rights', async t => {
  await H.start();
  t.after(H.stop);
  S.E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Loans Limited', short_code: 'SYNLN', type: 'PUBLIC', pan: 'ZZZCL7901K', cin: 'U74999GJ2020PLC790011', listed: false })).record;
  S.F = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Other Limited', short_code: 'SYNOT', type: 'PUBLIC', pan: 'ZZZCL7902K', cin: 'U74999GJ2020PLC790012', listed: false })).record;

  await t.test('meta: built-in categories, no loans in the live space, rights', async () => {
    const m = ok(await call('m', 'GET', '/loans/meta'));
    assert.deepEqual(m.categories.map(c => c.name), ['Bank', 'NBFC', 'NCD', 'ICD', 'Sale & Lease Back']);
    assert.equal(m.fy, '2026-27');
    assert.equal(m.can_edit, true);
    assert.equal(m.constants.instalment_days.length, 32);
    assert.equal(m.constants.instalment_days[31][1], 'Last Day of the Month');
    assert.deepEqual(ok(await call('m', 'GET', '/loans')).loans, []);
    assert.equal(ok(await call('c', 'GET', '/loans/meta')).can_edit, false);           // reviewer only: sees, never changes
    assert.equal(ok(await call('aud', 'GET', '/loans/meta')).can_edit, false);
    assert.equal((await call('n', 'GET', '/loans/meta')).status, 403);
  });

  await t.test('categories: added once, duplicates refused, only by users who may register loans', async () => {
    const r = ok(await call('ini', 'POST', '/loans/categories', { name: '  Supplier  Credit ' }));
    assert.equal(r.category.name, 'Supplier Credit');
    assert.equal((await call('m', 'POST', '/loans/categories', { name: 'supplier credit' })).status, 409);
    assert.equal((await call('m', 'POST', '/loans/categories', { name: 'Sale & lease back' })).status, 409);
    assert.equal((await call('c', 'POST', '/loans/categories', { name: 'Bills' })).status, 403);
    assert.equal((await call('aud', 'POST', '/loans/categories', { name: 'Bills' })).status, 403);
    assert.ok(ok(await call('c', 'GET', '/loans/meta')).categories.some(c => c.name === 'Supplier Credit'));
  });

  await t.test('lenders: one record per lender', async () => {
    S.lender = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Bank Ltd.' })).lender;
    const again = ok(await call('ini', 'POST', '/loans/lenders', { name: 'synthetic  bank ltd' }));
    assert.equal(again.existed, true);
    assert.equal(again.lender.id, S.lender.id);
    assert.equal(ok(await call('m', 'GET', '/loans/meta')).lenders.length, 1);
  });

  await t.test('client list: from Management Cash Flow for users who have it, illustrative in the demo', async () => {
    const d = ok(await call('cf', 'GET', `/loans/directory?entity_id=${S.E.id}`));
    assert.equal(d.rows.length, 3);
    assert.deepEqual(d.branches, ['Ahmedabad', 'Mumbai', 'Pune']);
    assert.match(d.source, /Management Cash Flow/);
    assert.equal(directoryCalls[0].name, 'Synthetic Loans Limited');
    const none = ok(await call('m', 'GET', `/loans/directory?entity_id=${S.E.id}`));       // no Management Cash Flow access
    assert.equal(none.rows.length, 0);
    assert.match(none.note, /do not have access/);
    const other = ok(await call('1', 'GET', `/loans/directory?entity_id=${S.F.id}`));
    assert.equal(other.rows.length, 0);
    assert.match(other.note, /keeps no client list/);
  });

  await t.test('Save as Draft: only the company is needed; the Loan ID is company / LN / FY / number', async () => {
    assert.equal((await call('m', 'POST', '/loans', { mode: 'draft', loan: {} })).status, 400);
    const r = ok(await call('m', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id, sanction: '1,00,000' } }));
    assert.equal(r.loan.loan_no, 'SYNLN/LN/2026-27/001');
    assert.equal(r.loan.status, 'Draft');
    assert.equal(r.loan.sanction, 100000);
    S.draft = r.loan;
    // formats are checked in drafts too
    const bad = await call('m', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id, rate: 'ten', start_date: '2026-04-01', end_date: '2026-03-01' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.errors.rate && bad.body.errors.end_date);
  });

  await t.test('Save Loan: every field marked * is required', async () => {
    const r = await call('m', 'POST', '/loans', { mode: 'final', loan: { entity_id: S.E.id, escrow: 'Yes' }, escrow: {} });
    assert.equal(r.status, 400);
    for (const k of ['lender_id', 'category_id', 'loan_type', 'sanction', 'disbursed', 'rate', 'rate_type', 'interest_method', 'tenure_value', 'start_date', 'end_date', 'instalment_day',
      'escrow.holder', 'escrow.bank', 'escrow.account', 'escrow.ifsc', 'escrow.branch']) assert.ok(r.body.errors[k], `${k} should be required`);
    const ifsc = await call('m', 'POST', '/loans', fullBody({ escrow: { ifsc: 'HDFC1234' } }));
    assert.equal(ifsc.status, 400);
    assert.ok(ifsc.body.errors['escrow.ifsc']);
  });

  await t.test('Disbursed above Sanction: a warning that must be confirmed', async () => {
    const r = await call('m', 'POST', '/loans', fullBody({ loan: { disbursed: '5,10,00,000' } }));
    assert.equal(r.status, 409);
    assert.ok(r.body.warnings.some(w => w.code === 'over_disbursed'));
    assert.equal(ok(await call('m', 'GET', '/loans')).loans.length, 1);                    // nothing saved
  });

  await t.test('Save Loan: values, undisbursed, tenure, masked ESCROW account, clients, contacts', async () => {
    const r = ok(await call('m', 'POST', '/loans', fullBody()));
    const L = r.loan;
    S.loan = L;
    assert.equal(L.loan_no, 'SYNLN/LN/2026-27/002');
    assert.equal(L.status, 'Active');
    assert.deepEqual([L.sanction, L.disbursed, L.undisbursed, L.rate, L.tenure_months, L.start_date, L.end_date, L.tenure_mismatch], [50000000, 45000000, 5000000, 10.5, 60, '2026-04-01', '2031-03-31', false]);
    assert.equal(L.instalment_text, '10th of every month');
    assert.equal(L.escrow_details.ifsc, 'HDFC0001234');
    assert.equal(L.escrow_details.account_masked, '••••••••4321');
    assert.ok(!JSON.stringify(r).includes(ACCOUNT));
    assert.deepEqual([L.client_totals.clients, L.client_totals.branches, L.client_totals.monthly, L.client_totals.annual], [3, 3, 3300000, 39600000]);
    assert.deepEqual(L.clients[0].risks.map(x => x.code), ['lockin_before_loan_end', 'agreement_before_loan_end']);
    assert.equal(L.clients[2].lockin_end, '2028-12-31');
    assert.equal(L.contacts[0].email, 'person1@example.com');
    assert.equal(L.contacts[0].mobile_text, '+91 98765 43210');
    assert.deepEqual(L.contacts.map(c => c.primary), [true, false]);
    assert.ok(!storeText().includes(ACCOUNT), 'the account number is never stored in clear');
    const list = ok(await call('c', 'GET', '/loans')).loans;
    assert.equal(list.length, 2);
    assert.ok(!JSON.stringify(list).includes(ACCOUNT));
  });

  await t.test('full account number: only for users who may change the loan, each look audited', async () => {
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/reveal`, {})).status, 403);
    assert.equal((await call('aud', 'POST', `/loans/${S.loan.id}/reveal`, {})).status, 403);
    assert.equal(ok(await call('m', 'POST', `/loans/${S.loan.id}/reveal`, {})).account_no, ACCOUNT);
    const audit = ok(await call('1', 'GET', '/audit'));
    const entries = audit.entries || audit;
    assert.ok(entries.some(e => e.action === 'loan_escrow_viewed' && e.object_id === S.loan.id));
    assert.ok(!JSON.stringify(entries).includes(ACCOUNT));
  });

  await t.test('clients and contacts: duplicates refused, at most five contacts, one primary', async () => {
    const base = fullBody();
    const dup = await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, escrow: { ...base.escrow, account: '', account_keep: true }, clients: [...base.clients, { ...base.clients[0], client: ' client a ' }] });
    assert.equal(dup.status, 400);
    assert.ok(dup.body.errors['clients.3.client']);
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `Person ${i + 1}`, email: `p${i + 1}@example.com` }));
    assert.ok((await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, contacts: six })).body.errors.contacts);
    const sameMail = await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, contacts: [{ name: 'A Person', email: 'a@example.com' }, { name: 'B Person', email: 'A@example.com' }] });
    assert.ok(sameMail.body.errors['contacts.1.email']);
    const twoPrimary = await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, contacts: [{ name: 'A Person', email: 'a@example.com', primary: true }, { name: 'B Person', email: 'b@example.com', primary: true }] });
    assert.ok(twoPrimary.body.errors.contacts);
    const badMobile = await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, contacts: [{ name: 'A Person', mobile: '12345' }] });
    assert.ok(badMobile.body.errors['contacts.0.mobile']);
    // a general corporate loan: no clients at all
    const noClients = ok(await call('m', 'POST', '/loans', fullBody({ clients: [], loan: { escrow: 'No' } })));
    assert.equal(noClients.loan.clients.length, 0);
    assert.equal(noClients.loan.escrow_details, null);
    S.general = noClients.loan;
  });

  await t.test('edit: the account number is kept unless typed again; stale edits are refused; history field by field', async () => {
    const base = fullBody();
    const body = { ...base, rev: S.loan.rev, loan: { ...base.loan, rate: '11.25', disbursed: '4,75,00,000' }, escrow: { ...base.escrow, account: '', account_keep: true }, clients: S.loan.clients.map(c => ({ ...c })) };
    body.clients[1].monthly_revenue = 1600000;
    const r = ok(await call('m', 'PUT', `/loans/${S.loan.id}`, body));
    assert.equal(r.loan.rate, 11.25);
    assert.equal(r.loan.undisbursed, 2500000);
    assert.equal(r.loan.escrow_details.account_masked, '••••••••4321');
    assert.equal(ok(await call('m', 'POST', `/loans/${S.loan.id}/reveal`, {})).account_no, ACCOUNT);
    const stale = await call('m', 'PUT', `/loans/${S.loan.id}`, { ...body, rev: S.loan.rev });
    assert.equal(stale.status, 409);
    // a new account number → history shows the masked change, never the number
    const r2 = ok(await call('m', 'PUT', `/loans/${S.loan.id}`, { ...body, rev: r.loan.rev, escrow: { ...base.escrow, account: '001122334321' } }));
    S.loan = r2.loan;
    const h = ok(await call('c', 'GET', `/loans/${S.loan.id}/history`)).entries;
    assert.deepEqual(h.map(e => e.action), ['updated', 'updated', 'created']);
    const labels = h[1].changes.map(c => c.label);
    assert.ok(labels.includes('Rate of Interest') && labels.includes('Disbursed Amount'));
    assert.ok(labels.some(l => /Client B/.test(l) && /Monthly revenue/.test(l)));
    assert.equal(h[1].changes.find(c => c.label === 'Rate of Interest').kind, 'financial');
    const acc = h[0].changes.find(c => c.field === 'escrow_account');
    assert.ok(acc && acc.kind === 'banking' && /a different number/.test(acc.to));
    assert.ok(!JSON.stringify(h).includes('001122334321') && !JSON.stringify(h).includes(ACCOUNT));
    assert.ok(!storeText().includes('001122334321'));
  });

  await t.test('ESCROW = No: the details are no longer active (kept on record, not shown)', async () => {
    const base = fullBody();
    const r = ok(await call('m', 'PUT', `/loans/${S.loan.id}`, { ...base, rev: S.loan.rev, loan: { ...base.loan, escrow: 'No' }, escrow: { holder: 'should not be kept' }, clients: S.loan.clients }));
    assert.equal(r.loan.escrow_details, null);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/reveal`, {})).status, 404);
    assert.ok(!storeText().includes('should not be kept'));
    S.loan = r.loan;
  });

  await t.test('TDS Applicable (30 Dec 2026): required with Save Loan, Yes needs Direct Debit or Reimbursement, an older screen keeps the saved answer', async () => {
    assert.deepEqual(ok(await call('m', 'GET', '/loans/meta')).constants.tds_modes, ['Direct Debit', 'Reimbursement']);
    const count = ok(await call('m', 'GET', '/loans')).loans.length;
    const none = await call('m', 'POST', '/loans', fullBody({ loan: { tds_applicable: '' } }));
    assert.equal(none.status, 400);
    assert.match(none.body.errors.tds_applicable, /TDS Applicable is required/);
    const noMode = await call('m', 'POST', '/loans', fullBody({ loan: { tds_applicable: 'Yes', tds_mode: '' } }));
    assert.equal(noMode.status, 400);
    assert.ok(noMode.body.errors.tds_mode && !noMode.body.errors.tds_applicable);
    assert.ok((await call('m', 'POST', '/loans', fullBody({ loan: { tds_applicable: 'Yes', tds_mode: 'Cash' } }))).body.errors.tds_mode);
    assert.ok((await call('m', 'POST', '/loans', fullBody({ loan: { tds_applicable: 'Maybe' } }))).body.errors.tds_applicable);
    assert.ok((await call('m', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id, tds_applicable: 'Maybe' } })).body.errors.tds_applicable);   // drafts check the format too
    assert.equal(ok(await call('m', 'GET', '/loans')).loans.length, count);                 // nothing saved by the refused saves

    // an existing loan saved before the field existed: shown blank, then answered with Edit Loan
    assert.deepEqual([S.general.tds_applicable, S.general.tds_mode], ['', '']);
    const base = fullBody({ loan: { escrow: 'No' }, clients: [] });
    const yes = ok(await call('m', 'PUT', `/loans/${S.general.id}`, { ...base, rev: S.general.rev, loan: { ...base.loan, tds_applicable: 'Yes', tds_mode: 'Reimbursement' } }));
    assert.deepEqual([yes.loan.tds_applicable, yes.loan.tds_mode], ['Yes', 'Reimbursement']);
    const h = ok(await call('c', 'GET', `/loans/${S.general.id}/history`)).entries[0].changes;
    assert.deepEqual(['tds_applicable', 'tds_mode'].map(f => { const c = h.find(x => x.field === f); return c && [c.label, c.from, c.to, c.kind]; }),
      [['TDS Applicable', '', 'Yes', 'financial'], ['TDS Mode', '', 'Reimbursement', 'financial']]);
    // a save from a screen opened before this change (no TDS field sent) keeps the answer and is not refused
    const older = ok(await call('m', 'PUT', `/loans/${S.general.id}`, { ...base, rev: yes.loan.rev }));
    assert.deepEqual([older.loan.tds_applicable, older.loan.tds_mode], ['Yes', 'Reimbursement']);
    // No: no mode is kept, even when one is sent
    const no = ok(await call('m', 'PUT', `/loans/${S.general.id}`, { ...base, rev: older.loan.rev, loan: { ...base.loan, tds_applicable: 'No', tds_mode: 'Direct Debit' } }));
    assert.deepEqual([no.loan.tds_applicable, no.loan.tds_mode], ['No', '']);
    const kept = JSON.parse(fs.readFileSync(path.join(H.dataDir, 'live_loans.json'), 'utf8')).loans.find(l => l.id === S.general.id);
    assert.deepEqual([kept.tds_applicable, kept.tds_mode], ['No', ''], 'the stored record keeps no mode either');
    const listed = ok(await call('c', 'GET', '/loans')).loans.find(l => l.id === S.general.id);
    assert.deepEqual([listed.tds_applicable, listed.tds_mode], ['No', '']);
    S.general = no.loan;
  });

  await t.test('status: Active → Closed → re-opened; Cancelled loans cannot be changed; drafts never come back from Active', async () => {
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', date: '01/11/2026' })).status, 400);                     // reason needed
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', reason: ' ok ', date: '01/11/2026' })).status, 400);       // too short
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', reason: 'Repaid in full' })).status, 400);              // date needed
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', reason: 'Repaid in full', date: '2027-01-01' })).status, 400);  // future
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', reason: 'Repaid in full', date: '2026-11-01' })).status, 403);
    let r = ok(await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Closed', reason: 'Repaid in full', date: '01/11/2026' }));
    assert.equal(r.loan.status, 'Closed');
    assert.equal(r.loan.closed_on, '2026-11-01');
    assert.deepEqual(r.loan.moves, ['Active']);
    r = ok(await call('m', 'POST', `/loans/${S.loan.id}/status`, { status: 'Active', reason: 'Closed by mistake' }));
    assert.equal(r.loan.status, 'Active');
    assert.equal((await call('m', 'PUT', `/loans/${S.loan.id}`, { ...fullBody(), mode: 'draft', rev: r.loan.rev })).status, 400);
    assert.equal((await call('m', 'POST', `/loans/${S.draft.id}/status`, { status: 'Active', reason: 'try it' })).status, 400);
    const c = ok(await call('m', 'POST', `/loans/${S.general.id}/status`, { status: 'Cancelled', reason: 'Facility not taken' }));
    assert.equal(c.loan.can_edit, false);
    assert.equal((await call('m', 'PUT', `/loans/${S.general.id}`, { ...fullBody({ loan: { escrow: 'No' } }), rev: c.loan.rev })).status, 400);
    const h = ok(await call('m', 'GET', `/loans/${S.loan.id}/history`)).entries;
    assert.equal(h[0].action, 'status');
    assert.equal(h[0].reason, 'Closed by mistake');
  });

  await t.test('a draft moved to another company gets that company\'s number; numbers are never given again', async () => {
    const r = ok(await call('m', 'PUT', `/loans/${S.draft.id}`, { mode: 'draft', rev: S.draft.rev, loan: { entity_id: S.F.id } }));
    assert.equal(r.loan.loan_no, 'SYNOT/LN/2026-27/001');
    assert.deepEqual(r.loan.former_nos, ['SYNLN/LN/2026-27/001']);
    const n = ok(await call('m', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id } }));
    assert.equal(n.loan.loan_no, 'SYNLN/LN/2026-27/004');
    // completing the draft with Save Loan makes it Active
    const done = ok(await call('m', 'PUT', `/loans/${n.loan.id}`, { ...fullBody({ loan: { escrow: 'No' } }), rev: n.loan.rev }));
    assert.equal(done.loan.status, 'Active');
    assert.equal(done.loan.loan_no, 'SYNLN/LN/2026-27/004');
    assert.equal((await call('m', 'PUT', `/loans/${S.loan.id}`, { ...fullBody(), rev: S.loan.rev + 99, loan: { ...fullBody().loan, entity_id: S.F.id } })).status, 409);
  });

  await t.test('company scope, read-only users, no deletion', async () => {
    ok(await call('1', 'PUT', '/settings/access', { user_id: 's', entities: [S.F.id] }));
    const seen = ok(await call('s', 'GET', '/loans')).loans;
    assert.ok(seen.length >= 1 && seen.every(l => l.entity_id === S.F.id));
    assert.equal((await call('s', 'GET', `/loans/${S.loan.id}`)).status, 404);
    assert.equal((await call('s', 'GET', `/loans/${S.loan.id}/history`)).status, 404);
    assert.equal((await call('s', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id } })).status, 400);
    assert.equal((await call('aud', 'POST', '/loans', { mode: 'draft', loan: { entity_id: S.E.id } })).status, 403);
    assert.equal((await call('c', 'PUT', `/loans/${S.loan.id}`, { mode: 'draft', rev: S.loan.rev, loan: { entity_id: S.E.id } })).status, 403);
    assert.equal((await call('1', 'DELETE', `/loans/${S.loan.id}`)).status, 403);
    assert.equal(ok(await call('1', 'GET', `/loans/${S.loan.id}`)).loan.status, 'Active');
  });

  await t.test('demo: illustrative loans only there, never in live; reset makes them again', async () => {
    const live = ok(await call('1', 'GET', '/loans')).loans;
    assert.ok(live.every(l => !/demo/i.test(l.lender)));
    const demo = ok(await call('1', 'GET', '/loans', undefined, { space: 'demo' })).loans;
    assert.equal(demo.length, 3);
    assert.ok(demo.every(l => /demo/i.test(l.lender)));
    assert.deepEqual(demo.map(l => l.status).sort(), ['Active', 'Active', 'Draft']);
    assert.ok(demo.some(l => /^ALPHA\/LN\//.test(l.loan_no)));
    const dir = ok(await call('m', 'GET', `/loans/directory?entity_id=${demo[0].entity_id}`, undefined, { space: 'demo' }));
    assert.ok(dir.rows.length >= 3 && dir.rows.every(r => /demo/.test(r.client)));
    const one = demo.find(l => l.escrow === 'Yes');
    ok(await call('1', 'PUT', `/loans/${one.id}`, { mode: 'final', rev: one.rev, confirm_over: true, loan: { entity_id: one.entity_id, lender_id: one.lender_id, category_id: one.category_id, loan_type: 'Secured', sanction: '1', disbursed: '1', rate: '1', rate_type: 'Fixed', interest_method: 'Fixed', tenure_value: '1', tenure_unit: 'Months', start_date: '2026-04-01', end_date: '2026-04-30', instalment_day: '1', escrow: 'No' } }, { space: 'demo' }));
    ok(await call('1', 'POST', '/demo/reset', {}, { space: 'demo' }));
    const again = ok(await call('1', 'GET', '/loans', undefined, { space: 'demo' })).loans;
    assert.equal(again.length, 3);
    assert.equal(again.find(l => l.escrow === 'Yes').sanction, 50000000);
    assert.equal(ok(await call('1', 'GET', '/loans')).loans.length, live.length);         // live untouched
  });
});
