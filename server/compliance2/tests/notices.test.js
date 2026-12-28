/**
 * Notice Management (notices.js, lib/notices.js, lib/noticeMasters.js, lib/noticeReports.js, lib/noticeDocs.js, lib/noticeDemo.js):
 * Notice ID, demand reconciliation without double counting, extensions, due dates and pending actions, replies with review and final
 * approval (separation of duties), hearings, orders, appeals, pre-deposits, partial payments, closure / reopening / archive, permanent
 * deletion (administrators only), roles and company scope, documents with versions and OneDrive folders, reports and the CFO movement,
 * reminders (nothing sent), Excel import, settings, live / demo separation. ALL data is SYNTHETIC or the demo's ILLUSTRATIVE data.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const N = require('../lib/notices');
const NM = require('../lib/noticeMasters');
const NR = require('../lib/noticeReports');
const FO = require('../lib/folders');
const ND = require('../lib/noticeDocs');

const { call, fileForm } = H;
const ok = (r, what = '') => { assert.ok(r.status < 300, `${what} ${r.status} ${JSON.stringify(r.body).slice(0, 900)}`); return r.body; };
const S = {};
const PAN_A = 'ZZZCN7101K', PAN_B = 'ZZZFN7102L';
const TODAY = '2026-11-14';
const pdf = s => Buffer.from(`%PDF-1.4\n% synthetic ${s}\n`, 'latin1');

// ── Pure rules ──────────────────────────────────────────────────────────────
const blank = (over = {}) => ({
  id: 'X1', notice_no: 'T/OTH/2026-27/001', entity_id: 'E', dept_id: 'other', demand_flag: 'yes', issue_date: '2026-04-01', received_date: '2026-04-02', reply_due: '2026-05-01', reply_required: true,
  demand: { format: 'other', lines: [{ head: 'oth_principal', amount: 10000000 }] }, orders: [], appeals: [], payments: [], exposure: [], replies: [], extensions: [], hearings: [], lifecycle: [],
  status: 'new', status_log: [], people: { assigned_to: 'u', supporting: [] }, ...over,
});

test('demand: raised counts an order\'s additional demand once, confirming orders are not added again; drops, relief, payments, pre-deposit, stay', () => {
  const n = blank({
    orders: [
      { id: 'o1', no: 1, order_no: 'O1', order_date: '2026-06-01', confirmed_typed: 10000000, dropped_paise: 0, additional_paise: 0 },   // confirms ₹1,00,000
      { id: 'o2', no: 2, order_no: 'O2', order_date: '2026-07-01', confirmed_typed: null, dropped_paise: 0, additional_paise: 500000 },  // + ₹5,000
      { id: 'o3', no: 3, order_no: 'O3', order_date: '2026-08-01', confirmed_typed: null, dropped_paise: 3000000, additional_paise: 0 }, // − ₹30,000
    ],
    appeals: [{ id: 'a1', no: 1, level: 'First appeal', outcome: 'Partly allowed', outcome_date: '2026-09-01', relief_paise: 2000000, stay_status: 'Granted', stay_amount_paise: 3000000, filing_date: '2026-08-10' }],
    payments: [
      { id: 'p1', no: 1, date: '2026-06-10', amount_paise: 1000000, type: 'under_protest', adjusted: [] },
      { id: 'p2', no: 2, date: '2026-07-05', amount_paise: 750000, type: 'predeposit', adjusted: [{ date: '2026-09-10', amount_paise: 250000 }] },
      { id: 'p3', no: 3, date: '2026-08-05', amount_paise: 500000, type: 'refund_adjustment', adjusted: [] },
      { id: 'p4', no: 4, date: '2026-08-06', amount_paise: 999900, type: 'against_demand', adjusted: [], reversed: { reason: 'entered twice' } },
      { id: 'p5', no: 5, date: '2026-08-07', amount_paise: 100000, type: 'other', adjusted: [] },
    ],
  });
  const d = N.demandOf(n, null);
  assert.equal(d.original, 10000000);
  assert.equal(d.raised, 10500000, 'original + additional; the confirming order is not counted again');
  assert.equal(d.current, 5500000, '1,00,000 + 5,000 − 30,000 − relief 20,000');
  assert.equal(d.dropped, 5000000);
  assert.equal(d.applied, 1000000 + 500000 + 250000, 'under protest + refund adjustment + pre-deposit adjusted (reversed and "other" payments do not count)');
  assert.equal(d.outstanding, 3750000);
  assert.equal(d.cash_paid, 1000000 + 750000 + 100000);
  assert.equal(d.predeposit_open, 500000, 'pre-deposit stays separate until adjusted');
  assert.equal(d.stay, 3000000);
  assert.equal(d.outstanding, d.current - d.applied, 'a stay never reduces the outstanding demand');
  // as on a past date: only what had happened by then
  const p = N.demandOf(n, '2026-06-15');
  assert.deepEqual([p.raised, p.current, p.applied, p.outstanding], [10000000, 10000000, 1000000, 9000000]);
  assert.equal(N.demandOf(n, '2026-03-31').raised, 0, 'nothing before the notice was issued');
});

test('extensions change the effective due date only when approved, and only from the decision date', () => {
  const n = blank({ extensions: [
    { id: 'x1', no: 1, against: 'notice', status: 'approved', approved_date: '2026-05-15', decided_on: '2026-04-25', created_at: '2026-04-20T06:00:00Z' },
    { id: 'x2', no: 2, against: 'notice', status: 'requested', requested_date: '2026-06-01', created_at: '2026-05-10T06:00:00Z' },
    { id: 'x3', no: 3, against: 'notice', status: 'rejected', requested_date: '2026-06-10', decided_on: '2026-05-12', created_at: '2026-05-11T06:00:00Z' },
  ] });
  assert.equal(N.effectiveDue(n, 'notice', null), '2026-05-15');
  assert.equal(N.effectiveDue(n, 'notice', '2026-04-20'), '2026-05-01', 'before the approval the original date applies');
  assert.equal(n.reply_due, '2026-05-01', 'the original date is kept');
});

test('pending actions: a submitted reply is not a closure; overdue is worked out from the date; hearings, follow-ups, payments, appeals', () => {
  const n = blank({
    replies: [{ id: 'r1', no: 1, against: 'notice', state: 'submitted', submitted_date: '2026-04-28', created_at: '2026-04-20T06:00:00Z' },
      { id: 'r2', no: 2, against: 'other', type: 'Clarification / information', state: 'draft', due_date: '2026-06-01', created_at: '2026-05-20T06:00:00Z' }],
    hearings: [{ id: 'h1', no: 1, date: '2026-06-20', status: 'Scheduled', created_at: '2026-05-25T06:00:00Z' },
      { id: 'h2', no: 2, date: '2026-05-25', status: 'Adjourned', next_action: 'Send ledger', next_action_due: '2026-06-05', next_action_done: false, created_at: '2026-05-20T06:00:00Z' }],
    orders: [{ id: 'o1', no: 1, order_no: 'O1', order_date: '2026-06-02', confirmed_typed: null, dropped_paise: 0, additional_paise: 0, payment_due: '2026-07-02', appeal_due: '2026-09-02', intends_appeal: 'yes' }],
  });
  const acts = N.pendingActions(n, { asOf: '2026-06-03' });
  const keys = acts.map(a => a.key);
  assert.ok(!keys.includes('reply:notice'), 'the notice\'s reply was submitted');
  assert.ok(keys.includes('reply:r2') && acts.find(a => a.key === 'reply:r2').urgency === 'overdue');
  assert.ok(keys.includes('hearing:h1') && keys.includes('follow:h2') && keys.includes('payment:o1') && keys.includes('appeal-order:o1'));
  assert.equal(N.closedOn(n, null), null, 'a submitted reply never closes the notice');
  n.appeals = [{ id: 'a1', no: 1, order_id: 'o1', filing_date: '2026-06-10', level: 'First appeal', status: 'Filed' }];
  assert.ok(!N.pendingActions(n, { asOf: '2026-06-11' }).some(a => a.kind === 'appeal'), 'the appeal is filed');
  n.lifecycle = [{ type: 'closed', date: '2026-06-12', at: '2026-06-12T06:00:00Z' }];
  assert.deepEqual(N.pendingActions(n, { asOf: '2026-06-13' }), [], 'a closed notice has no actions');
  assert.ok(N.pendingActions(n, { asOf: '2026-06-11' }).length, 'before its closure it had');
});

test('Notice ID: company / department / FY of receipt / serial — the serial is never reused', () => {
  const settings = NM.defaults();
  const doc = { notices: [], counters: {} };
  const e = { id: 'E1', short_code: 'DEVX' };
  const a = N.nextNoticeNo(doc, settings, e, 'gst', '', '2026-27');
  doc.notices.push({ notice_no: a });
  const b = N.nextNoticeNo(doc, settings, e, 'gst', '', '2026-27');
  assert.deepEqual([a, b], ['DEVX/GST/2026-27/001', 'DEVX/GST/2026-27/002']);
  doc.notices = [];                                                    // even if both were deleted
  assert.equal(N.nextNoticeNo(doc, settings, e, 'gst', '', '2026-27'), 'DEVX/GST/2026-27/003');
  assert.equal(N.nextNoticeNo(doc, settings, e, 'gst', '', '2025-26'), 'DEVX/GST/2025-26/001');
  assert.equal(N.nextNoticeNo(doc, settings, e, 'other', 'pt', '2026-27'), 'DEVX/PT/2026-27/001', '"Other" uses its category\'s code');
  assert.equal(N.nextNoticeNo(doc, settings, e, 'it', '', '2026-27'), 'DEVX/IT/2026-27/001');
});

test('duplicates: same company, department and registration with the same reference number or DIN, whatever the spacing', () => {
  const list = [{ id: 'a', notice_no: 'X/1', entity_id: 'E', dept_id: 'gst', reg_number: '24ABC', ref_no: 'ZD/24/001', din: 'DIN-77' }];
  assert.equal(N.duplicatesOf(list, { entity_id: 'E', dept_id: 'gst', reg_number: '24abc', ref_no: 'zd 24 001', din: '' }, null).length, 1);
  assert.equal(N.duplicatesOf(list, { entity_id: 'E', dept_id: 'gst', reg_number: '24ABC', ref_no: 'OTHER', din: 'din77' }, null)[0].why, 'same DIN');
  assert.equal(N.duplicatesOf(list, { entity_id: 'E', dept_id: 'tds', reg_number: '24ABC', ref_no: 'ZD/24/001', din: '' }, null).length, 0, 'another department');
  assert.equal(N.duplicatesOf(list, { entity_id: 'E', dept_id: 'gst', reg_number: '24ABC', ref_no: 'ZD/24/001', din: '' }, 'a').length, 0, 'itself when edited');
});

test('reminders: schedule and escalation; in-app delivered, email and Teams recorded as NOT sent; each only once', () => {
  const settings = NM.defaults();
  settings.reminders.channels.email = true;
  settings.escalation.cfo = ['cfo1'];
  const n = blank({ id: 'R1', people: { assigned_to: 'u1', reviewer: 'u2', approver: '', supporting: [] } });
  const items = [{ n, actions: [{ key: 'reply:notice', kind: 'reply', label: 'Reply to notice', due: '2026-05-01' }] }];
  assert.equal(NR.dueReminders(items, settings, '2026-04-20').length, 0, 'no step 11 days before');
  const d1 = NR.dueReminders(items, settings, '2026-04-30');      // 1 day before: assigned + CFO (default schedule)
  assert.equal(d1.length, 1);
  assert.deepEqual(d1[0].to.map(x => x.id).sort(), ['cfo1', 'u1']);
  assert.deepEqual(NR.dueReminders(items, settings, '2026-05-01')[0].to.map(x => x.id).sort(), ['cfo1', 'u1', 'u2'], 'on the due date the reviewer too');
  const rem = { log: [] };
  const added = NR.runReminders(rem, d1, { settings, today: '2026-04-30', demo: false, userName: id => id });
  assert.equal(added, 4, 'two people × in-app and email');
  assert.ok(rem.log.filter(x => x.channel === 'in_app').every(x => x.status === 'delivered'));
  assert.ok(rem.log.filter(x => x.channel === 'email').every(x => x.status === 'not_sent' && /not connected/.test(x.reason)));
  assert.equal(NR.runReminders(rem, d1, { settings, today: '2026-04-30', demo: false, userName: id => id }), 0, 'not twice');
  const late = NR.dueReminders(items, settings, '2026-05-03');
  assert.ok(late[0].escalation && late[0].days === -2, 'after the due date: daily escalation');
  const rd = { log: [] };
  NR.runReminders(rd, late, { settings, today: '2026-05-03', demo: true, userName: id => id });
  assert.ok(rd.log.filter(x => x.channel === 'email').every(x => x.status === 'not_sent' && /Demo/.test(x.reason)));
});

test('folders: a notice\'s documents go to Notice_Management / Department / FY / Notice ID / NN_Category, planned up front', () => {
  const settings = NM.defaults();
  const n = { id: 'NMX', notice_no: 'SYN/GST/2026-27/004', entity_id: 'E9', dept_id: 'gst', subdept_id: '' };
  const chain = ND.chainOf(settings, n, 'd06');
  assert.deepEqual(chain.map(c => c.name), ['Notice_Management', 'GST', 'FY 2026-27', 'SYN-GST-2026-27-004', '06_Submitted_Replies']);
  for (let i = 1; i < chain.length; i++) assert.ok(chain[i].key.startsWith(`${chain[i - 1].key}|`) && chain[i].parent === chain[i - 1].key, 'each key nests its parent');
  const org = { entities: [{ id: 'E9', legal_name: 'Synthetic Folders Ltd', short_code: 'SYN', status: 'active' }], registrations: [], establishments: [], people: [] };
  const specs = ND.folderSpecs({ notices: [n, { ...n, id: 'gone', notice_no: 'SYN/GST/2026-27/005', deleted: true }] }, settings);
  const planned = FO.plan(org, { fys: ['2026-27'], live: false, notices: specs });
  const mine = planned.nodes.filter(x => x.key.startsWith('E:E9|NM'));
  assert.equal(mine.length, 4 + 14, 'four levels + fourteen sub-folders');
  const r = FO.routeFile({ file: { id: 'F-abcdef', original_name: 'reply.pdf' }, link: { module: 'nm_doc', id: 'D@1' }, record: { chain, notice_no: n.notice_no, category_name: 'Submitted Replies', name: 'Reply', v: 1, fy: '2026-27' }, entity: org.entities[0], org });
  assert.deepEqual(r.path.map(p => p.key), chain.map(c => c.key), 'the file goes to the folder made up front');
  assert.match(r.file_name, /^SYN_SYN-GST-2026-27-004_.*_V1_/);
  assert.ok(FO.plan(org, { fys: ['2026-27'], live: false }).nodes.every(x => !x.key.includes('|NM')), 'other callers are unchanged');
});

// ── Through the API ─────────────────────────────────────────────────────────
test('setup: synthetic live companies, GSTINs, TAN', async () => {
  await H.start();
  S.A = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Notices Pvt Ltd', short_code: 'SYNNT', type: 'PRIVATE', pan: PAN_A, cin: 'U74999GJ2019PTC710001', listed: false })).record;
  S.B = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Other LLP', short_code: 'SYNNO', type: 'LLP', pan: PAN_B, llpin: 'ABC-7102' })).record;
  const reg = async x => ok(await call('1', 'POST', '/org/registration', x), x.number).record;
  S.GJ1 = await reg({ entity_id: S.A.id, type: 'GST_REGULAR', number: H.gstin('24', PAN_A, '1'), state: 'GJ', filing_frequency: 'monthly', regime: 'regular' });
  S.GJ2 = await reg({ entity_id: S.A.id, type: 'GST_REGULAR', number: H.gstin('24', PAN_A, '2'), state: 'GJ', filing_frequency: 'monthly', regime: 'regular' });
  S.TAN = await reg({ entity_id: S.A.id, type: 'TAN', number: 'AHMS71001A', flags: { deducts_salary: true } });
  S.DL = await reg({ entity_id: S.B.id, type: 'GST_REGULAR', number: H.gstin('07', PAN_B, '1'), state: 'DL', filing_frequency: 'monthly', regime: 'regular' });
  const m = ok(await call('1', 'GET', '/nm/meta'));
  assert.equal(m.perm.role, 'administrator');
  assert.equal(m.demo, false);
  assert.equal(m.today, TODAY);
  assert.equal(m.integrations.email, false, 'no email integration claimed');
  assert.equal(m.integrations.ai.built, false);
  const role = id => m.users.find(u => u.id === id).role;
  assert.deepEqual(['1', 'ini', 'apr', 'm', 'aud', 'r'].map(role), ['administrator', 'accounts_executive', 'finance_manager', 'accounts_executive', 'internal_auditor', 'view_only']);
  assert.ok(!m.users.some(u => u.id === 'n'), 'only users of the module');
  assert.ok(!m.users.some(u => u.demo), 'no demo people in live');
  assert.equal((await call('n', 'GET', '/nm/meta')).status, 403);
});

const gstBody = (over = {}) => ({
  entity_id: S.A.id, dept_id: 'gst', fys: ['2025-26'], ref_no: 'SYN/ASMT-10/0001', din: 'SYNDIN0001', type_id: 'gst_asmt_10', act_id: 'cgst', section: 'Section 61', subject: 'Synthetic scrutiny notice',
  issue_date: '2026-11-01', received_date: '03/11/2026', reply_due: '2026-11-20', mode: 'Government Portal', priority_id: 'high', demand_flag: 'yes',
  demand: { lines: [{ head: 'gst_tax', igst: '1,00,000' }, { head: 'gst_interest', igst: 18000 }] }, people: { assigned_to: 'ini', reviewer: 'apr', approver: 'a' }, ...over,
});

test('add a notice: masters reused, registration chosen when several, required fields, Notice ID, duplicate warning', async () => {
  const noReg = await call('ini', 'POST', '/nm/notices', gstBody());
  assert.equal(noReg.status, 400);
  assert.ok(noReg.body.errors.reg_id, 'two Gujarat GSTINs: one must be chosen');
  const bad = await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, subject: '', demand_flag: '', received_date: '2026-12-01' }));
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors.subject && bad.body.errors.demand_flag && bad.body.errors.received_date);
  assert.equal((await call('r', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id }))).status, 403, 'view-only role');
  const chk = ok(await call('ini', 'POST', '/nm/check', { entity_id: S.A.id, dept_id: 'gst', received_date: '2026-11-03', ref_no: 'SYN/ASMT-10/0001' }));
  assert.equal(chk.next_no, 'SYNNT/GST/2026-27/001');
  const a = ok(await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id })));
  S.n1 = a.notice;
  assert.equal(S.n1.notice_no, 'SYNNT/GST/2026-27/001');
  assert.equal(S.n1.state, 'GJ', 'state from the registration');
  assert.equal(S.n1.reg_number, S.GJ1.number);
  assert.equal(a.row.demand, 118000);
  assert.equal(a.row.outstanding, 118000);
  assert.equal(a.row.status, 'new');
  // the same reference again: a warning, saved only with a reason
  const dup = await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, ref_no: 'syn asmt 10 0001', din: '' }));
  assert.equal(dup.status, 409);
  assert.equal(dup.body.duplicates[0].notice_no, 'SYNNT/GST/2026-27/001');
  assert.equal((await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, ref_no: 'syn asmt 10 0001', din: '', confirm_duplicate: true }))).status, 400);
  const d2 = ok(await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, ref_no: 'syn asmt 10 0001', din: '', confirm_duplicate: true, duplicate_reason: 'Department sent a second copy with a new date' })));
  assert.equal(d2.notice.notice_no, 'SYNNT/GST/2026-27/002');
  assert.equal(d2.notice.duplicate_ack.of[0], 'SYNNT/GST/2026-27/001');
  S.dup = d2.notice;
  // TDS: the one TAN is taken by itself; a type of another department is refused
  assert.equal((await call('ini', 'POST', '/nm/notices', { ...gstBody(), dept_id: 'tds', type_id: 'gst_asmt_10' })).status, 400);
  const t = ok(await call('ini', 'POST', '/nm/notices', { ...gstBody(), dept_id: 'tds', type_id: 'tds_short_payment', act_id: 'ita61_tds', ref_no: 'SYN/TDS/0001', din: '', demand: { lines: [{ head: 'oth_principal', amount: 25000 }] }, extra: { quarter: 'Q2', form_type: '26Q', tds_section: '194C' } }));
  S.n2 = t.notice;
  assert.equal(S.n2.notice_no, 'SYNNT/TDS/2026-27/001');
  assert.equal(S.n2.reg_number, 'AHMS71001A');
  assert.equal(t.row.demand, 25000);
});

test('edit: history of changes, company cannot change, stale edits refused', async () => {
  const body = { ...gstBody({ reg_id: S.GJ1.id }), subject: 'Synthetic scrutiny notice — ITC difference', rev: S.n1.rev };
  const e = ok(await call('ini', 'PUT', `/nm/notices/${S.n1.id}`, body));
  assert.equal(e.notice.subject, 'Synthetic scrutiny notice — ITC difference');
  assert.equal((await call('ini', 'PUT', `/nm/notices/${S.n1.id}`, { ...body, subject: 'Older screen', rev: S.n1.rev })).status, 409, 'changed by someone after it was opened');
  assert.equal((await call('ini', 'PUT', `/nm/notices/${S.n1.id}`, { ...body, entity_id: S.B.id, rev: e.notice.rev })).status, 400);
  const h = ok(await call('ini', 'GET', `/nm/notices/${S.n1.id}/history`));
  assert.ok(h.entries.some(x => x.action === 'updated' && x.changes.some(c => c.field === 'subject' && c.to.includes('ITC difference'))));
  assert.ok(h.entries.some(x => x.action === 'created'));
});

test('replies: draft versions → review → final approval → submitted; separation of duties; a submitted reply never closes the notice', async () => {
  const id = S.n1.id;
  const r = ok(await call('ini', 'POST', `/nm/notices/${id}/replies`, { against: 'notice', type: 'Reply to notice', draft: 'Synthetic draft, version one' }));
  const rid = r.sub_id;
  assert.equal(r.notice.status, 'reply_prep');
  ok(await call('ini', 'POST', `/nm/notices/${id}/replies/${rid}`, { type: 'Reply to notice', draft: 'Synthetic draft, version two', note: 'Annexure added' }));
  const drafts = ok(await call('ini', 'GET', `/nm/notices/${id}/replies/${rid}/drafts`));
  assert.deepEqual(drafts.versions.map(v => v.v), [2, 1], 'every version kept');
  assert.equal(ok(await call('ini', 'POST', `/nm/notices/${id}/replies/${rid}/do/submit_review`, {})).notice.status, 'pending_approval');
  const ap = ok(await call('apr', 'GET', '/nm/approvals'));
  assert.ok(ap.replies.some(x => x.reply_id === rid && x.mine && x.can_decide));
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/replies/${rid}/do/approve`, {})).status, 403, 'Accounts Executive cannot approve');
  assert.equal((await call('c', 'POST', `/nm/notices/${id}/replies/${rid}/do/approve`, {})).status, 403, 'a Finance Manager who is not the named reviewer');
  const lv2 = ok(await call('apr', 'POST', `/nm/notices/${id}/replies/${rid}/do/approve`, {}));
  assert.equal(lv2.notice.replies[0].state, 'in_review');
  assert.equal(lv2.notice.replies[0].review_level, 2, 'reviewed → waits for the Final Approver');
  assert.equal((await call('apr', 'POST', `/nm/notices/${id}/replies/${rid}/do/approve`, {})).status, 403);
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/replies/${rid}/do/submit`, { submitted_date: TODAY, mode: 'Government Portal' })).status, 400, 'not approved yet');
  ok(await call('a', 'POST', `/nm/notices/${id}/replies/${rid}/do/approve`, {}));
  const sub = ok(await call('ini', 'POST', `/nm/notices/${id}/replies/${rid}/do/submit`, { submitted_date: '14/11/2026', mode: 'Government Portal', ack_no: 'SYN-ACK-1' }));
  assert.equal(sub.notice.replies[0].state, 'submitted');
  assert.equal(sub.notice.status, 'reply_submitted');
  assert.equal(sub.row.flags.closed, false);
  assert.equal(sub.row.flags.reply_filed, true);
  assert.ok(!sub.derived.actions.some(a => a.key === 'reply:notice'));
  // a further submission asked for later, already overdue
  const r2 = ok(await call('ini', 'POST', `/nm/notices/${id}/replies`, { against: 'other', type: 'Clarification / information', due_date: '2026-11-12' }));
  assert.ok(r2.row.flags.overdue_reply && r2.derived.actions.some(a => a.kind === 'reply' && a.urgency === 'overdue'));
  S.r2 = r2.sub_id;
  // the person who prepared a reply cannot approve it, even as the named reviewer
  const r3 = ok(await call('apr', 'POST', `/nm/notices/${id}/replies`, { against: 'other', type: 'Other', due_date: '2026-11-30', draft: 'Prepared by the reviewer' }));
  ok(await call('apr', 'POST', `/nm/notices/${id}/replies/${r3.sub_id}/do/submit_review`, {}));
  const self = await call('apr', 'POST', `/nm/notices/${id}/replies/${r3.sub_id}/do/approve`, {});
  assert.equal(self.status, 403);
  assert.match(self.body.error, /prepared this reply/);
  ok(await call('apr', 'POST', `/nm/notices/${id}/replies/${r3.sub_id}/do/withdraw_review`, {}));
  ok(await call('apr', 'POST', `/nm/notices/${id}/replies/${r3.sub_id}/do/not_required`, { note: 'Covered by the first reply' }));
  ok(await call('ini', 'POST', `/nm/notices/${id}/replies/${S.r2}/do/not_required`, { note: 'Officer said it is not needed' }));
  S.n1 = ok(await call('ini', 'GET', `/nm/notices/${id}`)).notice;
});

test('extensions: requested keeps the due date; approved moves it; rejected does not; the original stays', async () => {
  const id = S.n2.id;
  const x1 = ok(await call('ini', 'POST', `/nm/notices/${id}/extensions`, { request_date: TODAY, requested_date: '2026-11-30', reason: 'Challans are being collected' }));
  assert.equal(x1.row.reply_due, '2026-11-20', 'pending approval: the due date does not change');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/extensions`, { request_date: TODAY, requested_date: '2026-12-05', reason: 'Another request' })).status, 409);
  const ok1 = ok(await call('ini', 'POST', `/nm/notices/${id}/extensions/${x1.sub_id}/decide`, { status: 'approved', decided_on: TODAY, approved_date: '30/11/2026', approval_ref: 'SYN/EXT/1' }));
  assert.equal(ok1.row.reply_due, '2026-11-30');
  assert.equal(ok1.notice.reply_due, '2026-11-20', 'the original due date is kept');
  assert.equal(ok1.notice.status, 'ext_granted');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/extensions`, { request_date: TODAY, requested_date: '2026-11-25', reason: 'Too early a date' })).status, 400, 'must be after the current due date');
  const x2 = ok(await call('ini', 'POST', `/nm/notices/${id}/extensions`, { request_date: TODAY, requested_date: '2026-12-10', reason: 'Second request' }));
  const rej = ok(await call('ini', 'POST', `/nm/notices/${id}/extensions/${x2.sub_id}/decide`, { status: 'rejected', decided_on: TODAY, remarks: 'Officer refused' }));
  assert.equal(rej.row.reply_due, '2026-11-30');
  assert.deepEqual(rej.notice.extensions.map(e => e.status), ['approved', 'rejected']);
});

test('hearings: an adjourned hearing makes the next one; a future hearing cannot be completed', async () => {
  const id = S.n1.id;
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/hearings`, { date: '2026-11-10', mode: 'Physical', status: 'Adjourned' })).status, 400, 'next date needed');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/hearings`, { date: '2026-11-20', mode: 'Physical', status: 'Completed' })).status, 400);
  const h = ok(await call('ini', 'POST', `/nm/notices/${id}/hearings`, { date: '2026-11-10', time: '11:00', mode: 'Physical', status: 'Adjourned', proceedings: 'Asked for ledgers', next_date: '2026-11-25', next_time: '11:30' }));
  assert.deepEqual(h.notice.hearings.map(x => [x.no, x.date, x.status]), [[1, '2026-11-10', 'Adjourned'], [2, '2026-11-25', 'Scheduled']]);
  assert.equal(h.row.next_hearing, '2026-11-25');
  assert.ok(h.row.flags.hearing_upcoming);
  assert.equal(h.notice.status, 'hearing');
});

test('order, appeal, pre-deposit, partial payments and stay: the demand reconciles without double counting', async () => {
  const id = S.n1.id;
  const o = ok(await call('ini', 'POST', `/nm/notices/${id}/orders`, { order_no: 'SYN/DRC-07/1', order_date: '2026-11-12', type: 'Demand order (e.g. DRC-07)', confirmed: '80,000', use_confirmed: true, payment_due: '2026-12-14', appeal_due: '2027-02-12', intends_appeal: 'yes' }));
  S.order = o.sub_id;
  assert.deepEqual([o.row.demand, o.row.current_demand, o.row.dropped, o.row.outstanding], [118000, 80000, 38000, 80000]);
  assert.ok(o.derived.actions.some(a => a.kind === 'payment') && o.derived.actions.some(a => a.kind === 'appeal'));
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/orders`, { order_no: 'SYN/X', order_date: '2026-11-13', type: 'Dropping order', dropped: 500000 })).status, 400, 'cannot drop more than is demanded');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/orders`, { order_no: 'SYN/Y', order_date: '2026-11-20', type: 'Penalty order' })).status, 400, 'no future order');
  const ap = ok(await call('ini', 'POST', `/nm/notices/${id}/appeals`, { order_id: S.order, level: 'Appellate Authority (First appeal)', filing_date: '2026-11-13', status: 'Filed', disputed: 80000, predeposit_required: 8000, stay_status: 'Granted', stay_amount: 72000 }));
  S.appeal = ap.sub_id;
  assert.ok(!ap.derived.actions.some(a => a.kind === 'appeal'), 'appeal filed');
  const p1 = ok(await call('ini', 'POST', `/nm/notices/${id}/payments`, { date: '2026-11-13', amount: 8000, type: 'predeposit', appeal_id: S.appeal, challan_no: 'SYN-CH-1' }));
  assert.deepEqual([p1.row.outstanding, p1.row.predeposit_open, p1.row.paid], [80000, 8000, 8000], 'a pre-deposit does not reduce the demand until adjusted');
  const p2 = ok(await call('ini', 'POST', `/nm/notices/${id}/payments`, { date: TODAY, amount: '20,000', type: 'under_protest', challan_no: 'SYN-CH-2' }));
  assert.equal(p2.row.outstanding, 60000);
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/payments`, { date: TODAY, amount: 20000, type: 'under_protest', challan_no: 'syn ch 2' })).status, 409, 'same challan again');
  const pre = p1.notice.payments.find(p => p.type === 'predeposit');
  const adj = ok(await call('ini', 'POST', `/nm/notices/${id}/payments/${pre.id}/adjust`, { date: TODAY, amount: 8000 }));
  assert.deepEqual([adj.row.outstanding, adj.row.predeposit_open], [52000, 0]);
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/payments/${pre.id}/adjust`, { date: TODAY, amount: 1 })).status, 400);
  const prot = p2.notice.payments.find(p => p.type === 'under_protest');
  const rev = ok(await call('ini', 'POST', `/nm/notices/${id}/payments/${prot.id}/reverse`, { reason: 'Entered against the wrong notice' }));
  assert.equal(rev.row.outstanding, 72000);
  assert.equal(rev.notice.payments.length, 2, 'the reversed payment stays on record');
  const a = rev.notice.appeals[0];
  const dec = ok(await call('ini', 'POST', `/nm/notices/${id}/appeals/${S.appeal}`, { ...a, disputed: 80000, predeposit_required: 8000, stay_amount: 72000, status: 'Decided', outcome: 'Partly allowed', outcome_date: TODAY, relief: 30000 }));
  assert.deepEqual([dec.row.demand, dec.row.current_demand, dec.row.dropped, dec.row.outstanding], [118000, 50000, 68000, 42000]);
  assert.match(dec.row.track.payment, /stay/);
  const ex = ok(await call('apr', 'POST', `/nm/notices/${id}/exposure`, { date: TODAY, accepted: 10000, provision: 10000, estimated: 42000, contingent: 32000, remarks: 'Synthetic estimate' }));
  assert.deepEqual([ex.row.provision, ex.row.contingent], [10000, 32000]);
  assert.equal(ex.derived.demand.disputed, 40000, 'disputed = current − accepted');
});

test('closure: outcome and authority needed (a request otherwise); reopen; close again; archive only when closed', async () => {
  const id = S.n1.id;
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/close`, { date: TODAY, reason_id: 'c3', outcome: 'ok' })).status, 400, 'final outcome required');
  const ask = await call('ini', 'POST', `/nm/notices/${id}/close`, { date: TODAY, reason_id: 'c3', outcome: 'Order complied with, appeal partly allowed' });
  assert.equal(ask.status, 409);
  assert.ok(ask.body.ask && ask.body.warnings.some(w => /outstanding/.test(w)));
  const req = ok(await call('ini', 'POST', `/nm/notices/${id}/close`, { date: TODAY, reason_id: 'c3', outcome: 'Order complied with, appeal partly allowed', confirm: true }));
  assert.equal(req.notice.closure_request.state, 'pending', 'an Accounts Executive asks; the notice stays open');
  assert.equal(req.row.flags.closed, false);
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/closure-decide`, { decision: 'approve' })).status, 403);
  assert.equal((await call('apr', 'POST', `/nm/notices/${id}/closure-decide`, { decision: 'approve' })).status, 403, 'Finance Manager cannot close');
  assert.equal(ok(await call('1', 'GET', '/nm/approvals')).closures.length, 1);
  const closed = ok(await call('1', 'POST', `/nm/notices/${id}/closure-decide`, { decision: 'approve' }));
  assert.equal(closed.row.stage, 'closed');
  assert.equal(closed.notice.status, 'closed');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/replies`, { against: 'other', type: 'Other', due_date: '2026-11-30' })).status, 400, 'closed: reopen first');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/reopen`, { date: TODAY, reason: 'A fresh query arrived' })).status, 403);
  const re = ok(await call('1', 'POST', `/nm/notices/${id}/reopen`, { date: TODAY, reason: 'A fresh query arrived from the officer' }));
  assert.equal(re.notice.status, 'reopened');
  assert.ok(re.row.flags.open && re.row.flags.reopened);
  assert.equal((await call('1', 'POST', `/nm/notices/${id}/archive`, { reason: 'Not yet' })).status, 400, 'only a closed notice can be archived');
  const again = ok(await call('1', 'POST', `/nm/notices/${id}/close`, { date: TODAY, reason_id: 'c4', outcome: 'Query answered; matter ended', confirm: true }));
  assert.deepEqual(again.notice.lifecycle.map(e => e.type), ['closed', 'reopened', 'closed']);
  assert.equal((await call('apr', 'POST', `/nm/notices/${id}/archive`, { reason: 'Done' })).status, 403);
  const arc = ok(await call('1', 'POST', `/nm/notices/${id}/archive`, { reason: 'Finished matter' }));
  assert.ok(arc.notice.archived);
  const h = ok(await call('1', 'GET', `/nm/notices/${id}/history`));
  for (const a of ['closure_requested', 'closed', 'reopened', 'archived', 'payment', 'order', 'appeal', 'hearing', 'reply', 'financial']) assert.ok(h.entries.some(e => e.action === a), a);
  const dash = ok(await call('1', 'GET', '/nm/dashboard'));
  assert.equal(dash.count, 2, 'the archived notice is left out unless asked for');
  assert.equal(ok(await call('1', 'GET', '/nm/dashboard?archived=include')).count, 3);
});

test('rights: auditor read-only within scope, company scope, roles given by an administrator', async () => {
  assert.equal(ok(await call('aud', 'GET', '/nm/notices')).rows.length, 0, 'an auditor sees nothing until given a scope');
  ok(await call('1', 'PUT', '/settings/access', { user_id: 'aud', entities: [S.A.id] }));
  assert.equal(ok(await call('aud', 'GET', '/nm/notices')).rows.length, 3);
  assert.equal(ok(await call('aud', 'GET', '/nm/meta')).perm.role, 'internal_auditor');
  assert.equal((await call('aud', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ2.id, ref_no: 'SYN/AUD/1' }))).status, 403);
  assert.equal((await call('aud', 'POST', `/nm/notices/${S.n2.id}/comments`, { text: 'Auditor note' })).status, 403);
  ok(await call('1', 'PUT', '/settings/access', { user_id: 's', entities: [S.B.id] }));
  assert.equal(ok(await call('s', 'GET', '/nm/notices')).rows.length, 0);
  assert.equal((await call('s', 'GET', `/nm/notices/${S.n2.id}`)).status, 404);
  assert.equal((await call('s', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, ref_no: 'SYN/S/1' }))).status, 400, 'cannot add for a company outside the scope');
  const b = ok(await call('s', 'POST', '/nm/notices', { ...gstBody(), entity_id: S.B.id, ref_no: 'SYN/B/0001', din: '', people: { assigned_to: 's', reviewer: 'apr' } }));
  assert.equal(b.notice.notice_no, 'SYNNO/GST/2026-27/001');
  assert.equal(b.notice.reg_number, S.DL.number);
  S.nB = b.notice;
  // roles
  assert.equal((await call('apr', 'PUT', '/nm/settings/roles', { users: { r: 'accounts_executive' } })).status, 403);
  ok(await call('1', 'PUT', '/nm/settings/roles', { users: { r: 'accounts_executive' } }));
  assert.equal(ok(await call('r', 'GET', '/nm/meta')).perm.role, 'accounts_executive');
  const byR = ok(await call('r', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ2.id, ref_no: 'SYN/R/0001', din: '' })));
  S.nR = byR.notice;
  const matrix = ok(await call('1', 'GET', '/nm/meta')).settings.roles.matrix;
  ok(await call('1', 'PUT', '/nm/settings/roles', { matrix: { ...matrix, accounts_executive: matrix.accounts_executive.filter(p => p !== 'upload') } }));
  assert.equal((await call('r', 'POST', `/nm/notices/${S.nR.id}/documents`, undefined, { form: fileForm(pdf('r'), 'r.pdf', { category: 'd01' }) })).status, 403, 'upload taken away from the role');
  ok(await call('1', 'PUT', '/nm/settings/roles', { matrix }));
  assert.ok(ok(await call('1', 'GET', '/nm/meta')).settings.roles.matrix.administrator.includes('delete'), 'administrators keep every permission');
});

test('permanent deletion: administrators only, Notice ID typed again and a reason; the record stays in the audit trail; DELETE stays refused', async () => {
  const id = S.dup.id;
  assert.equal((await call('a', 'POST', `/nm/notices/${id}/delete`, { confirm_no: S.dup.notice_no, reason: 'Duplicate entered by mistake' })).status, 403);
  assert.equal((await call('1', 'POST', `/nm/notices/${id}/delete`, { confirm_no: 'WRONG', reason: 'Duplicate entered by mistake' })).status, 400);
  assert.equal((await call('1', 'POST', `/nm/notices/${id}/delete`, { confirm_no: S.dup.notice_no, reason: 'dup' })).status, 400);
  assert.equal((await call('1', 'DELETE', `/nm/notices/${id}`)).status, 403, 'the module-wide refusal of DELETE requests is untouched');
  ok(await call('1', 'POST', `/nm/notices/${id}/delete`, { confirm_no: S.dup.notice_no, reason: 'Duplicate entered by mistake' }));
  assert.equal((await call('1', 'GET', `/nm/notices/${id}`)).status, 404);
  const audit = ok(await call('1', 'GET', '/audit?limit=2000')).entries;
  const del = audit.find(e => e.action === 'nm_deleted');
  assert.ok(del && del.before && del.before.notice_no === S.dup.notice_no, 'the whole record is kept in the audit entry');
  const next = ok(await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ1.id, ref_no: 'SYN/ASMT-10/0003', din: '' })));
  assert.equal(next.notice.notice_no, 'SYNNT/GST/2026-27/004', 'the deleted serial is not reused');
  S.n3 = next.notice;
});

test('documents: folder per category, versions, the same file not stored twice, ZIP, preview, signed link, documents index', async () => {
  const id = S.n2.id;
  const up = ok(await call('ini', 'POST', `/nm/notices/${id}/documents`, undefined, { form: fileForm(pdf('original'), 'notice.pdf', { category: 'd01', name: 'Original notice', date: '2026-11-01' }) }));
  assert.ok(up.document_id);
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/documents`, undefined, { form: fileForm(pdf('original'), 'copy.pdf', { category: 'd02' }) })).status, 409, 'same content');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/documents`, undefined, { form: fileForm(Buffer.from('%PDF-1.4 X5O!P%@AP-TEST-SIGNATURE'), 'v.pdf', { category: 'd02' }) })).status, 422, 'malware scan');
  assert.equal((await call('ini', 'POST', `/nm/notices/${id}/documents`, undefined, { form: fileForm(pdf('x'), 'x.pdf', { category: 'nope' }) })).status, 400);
  ok(await call('ini', 'POST', `/nm/notices/${id}/documents/${up.document_id}/version`, undefined, { form: fileForm(pdf('original v2'), 'notice-v2.pdf', { remarks: 'Clear copy' }) }));
  const list = ok(await call('ini', 'GET', `/nm/notices/${id}/documents`));
  assert.equal(list.documents.length, 1);
  const d = list.documents[0];
  assert.deepEqual([d.version, d.folder, d.versions.length], [2, '01_Original_Notice', 2]);
  assert.equal(list.folder_path, 'Notice_Management / TDS / FY 2026-27 / SYNNT-TDS-2026-27-001');
  assert.equal(list.categories.length, 14);
  const inline = await call('ini', 'GET', `/nm/notices/${id}/documents/${d.id}/v/1/inline`);
  assert.equal(inline.status, 200);
  assert.equal(inline.headers.get('content-type'), 'application/pdf');
  assert.ok(inline.raw.equals(pdf('original')));
  const inp = await call('ini', 'GET', `/nm/notices/${id}/documents/${d.id}/v/1/inline?part=0`);   // in pieces (lib/parts.js)
  assert.deepEqual([inp.status, inp.headers.get('x-c2-parts'), inp.headers.get('x-c2-type')], [200, '1', 'application/pdf']);
  assert.ok(inp.raw.equals(pdf('original')));
  const zip = await call('ini', 'GET', `/nm/notices/${id}/documents.zip`);
  assert.equal(zip.status, 200);
  const entries = H.unzip(zip.raw);
  assert.deepEqual(entries.map(e => e.name), ['01_Original_Notice/Original notice.pdf']);
  assert.ok(entries[0].data.equals(pdf('original v2')), 'the current version');
  const link = ok(await call('ini', 'POST', `/nm/notices/${id}/documents/${d.id}/link-url`, { v: 2 }));
  const dl = await call(null, 'GET', link.url.replace('/api/compliance2', ''));
  assert.equal(dl.status, 200);
  assert.ok(dl.raw.equals(pdf('original v2')));
  // link an existing file of the company instead of uploading it again
  const linkable = ok(await call('ini', 'GET', `/nm/notices/${S.n3.id}/linkable`));
  assert.ok(linkable.files.some(f => f.name === 'notice-v2.pdf'));
  const fv2 = linkable.files.find(f => f.name === 'notice-v2.pdf');
  ok(await call('ini', 'POST', `/nm/notices/${S.n3.id}/documents/link`, { file_id: fv2.id, category: 'd02', name: 'Related notice' }));
  const l3 = ok(await call('ini', 'GET', `/nm/notices/${S.n3.id}/documents`));
  assert.equal(l3.documents[0].source, 'linked');
  const repo = ok(await call('1', 'GET', '/nm/documents'));
  assert.equal(repo.documents.length, 2);
  const idx = ok(await call('1', 'GET', '/documents-index'));
  const row = idx.rows.find(r => r.name === 'notice.pdf');
  assert.ok(row && /^Notice Management · SYNNT\/TDS\/2026-27\/001 · Original Notice/.test(row.linked), JSON.stringify(row));
  assert.ok(row.folder.endsWith('Notice_Management / TDS / FY 2026-27 / SYNNT-TDS-2026-27-001 / 01_Original_Notice'), row.folder);
  assert.equal((await call('aud', 'POST', `/nm/notices/${id}/documents`, undefined, { form: fileForm(pdf('aud'), 'a.pdf', { category: 'd01' }) })).status, 403);
});

test('internal discussion and tasks: mentions reach people in-app; tasks with deadlines; auditors read only', async () => {
  const id = S.n2.id;
  ok(await call('apr', 'POST', `/nm/notices/${id}/comments`, { kind: 'instruction', text: 'Please attach the Q2 challans', mentions: ['ini'] }));
  const cm = ok(await call('aud', 'GET', `/nm/notices/${id}/comments`));
  assert.equal(cm.comments[0].kind, 'instruction');
  const t = ok(await call('apr', 'POST', `/nm/notices/${id}/tasks`, { kind: 'documents', title: 'Collect Q2 challans', assignee: 'ini', due_date: '2026-11-16' }));
  assert.equal((await call('c', 'POST', `/nm/tasks/${t.task.id}`, { status: 'done' })).status, 200, 'an editor may update tasks');
  ok(await call('ini', 'POST', `/nm/tasks/${t.task.id}`, { status: 'open' }));
  const mine = ok(await call('ini', 'GET', '/nm/tasks'));
  assert.ok(mine.tasks.some(x => x.id === t.task.id && x.status === 'open' && x.days === 2));
  const det = ok(await call('ini', 'GET', `/nm/notices/${id}`));
  assert.ok(det.derived.actions.some(a => a.kind === 'documents' && a.due === '2026-11-16'), 'a task deadline is a pending action');
  const note = ok(await call('ini', 'GET', '/nm/notifications'));
  assert.ok(note.items.some(x => x.kind === 'mention') && note.items.some(x => x.kind === 'task'));
  assert.ok(note.unread > 0);
  ok(await call('ini', 'POST', '/nm/notifications/read', {}));
  assert.equal(ok(await call('ini', 'GET', '/nm/notifications')).unread, 0);
});

test('import from Excel rows: checked first, then imported; errors per row; duplicates caught', async () => {
  const good = { company: 'SYNNT', dept: 'TDS', fys: 'FY 2026-27', ref_no: 'SYN/IMP/0001', type: 'Short Deduction', subject: 'Imported synthetic notice', issue_date: '01/11/2026', received_date: '02/11/2026',
    reply_due: '30/11/2026', mode: 'Registered Email', priority: 'Medium', demand_flag: 'Yes', d_tax: '10,000', d_interest: '1,200', assigned_to: 'Initiator One' };
  const bad = { company: 'NOPE', dept: 'GST', fys: '2026-27', ref_no: 'SYN/IMP/0002', type: 'Nothing', subject: 'Bad', issue_date: 'yesterday', received_date: '', mode: 'Pigeon', priority: 'Urgent', demand_flag: 'Maybe', assigned_to: 'Nobody' };
  const dry = ok(await call('ini', 'POST', '/nm/import', { rows: [good, bad], commit: false }));
  assert.deepEqual([dry.ok, dry.failed, dry.committed], [1, 1, false]);
  assert.ok(dry.results[1].errors.length >= 3);
  assert.equal(ok(await call('ini', 'GET', '/nm/notices')).rows.filter(r => r.ref_no === 'SYN/IMP/0001').length, 0, 'nothing saved by the check');
  const done = ok(await call('ini', 'POST', '/nm/import', { rows: [good, bad], commit: true }));
  assert.equal(done.ok, 1);
  const row = ok(await call('ini', 'GET', '/nm/notices')).rows.find(r => r.ref_no === 'SYN/IMP/0001');
  assert.ok(row && row.notice_no === done.results[0].notice_no);
  assert.equal(row.demand, 11200);
  assert.equal(row.reg_number, 'AHMS71001A');
  const again = ok(await call('ini', 'POST', '/nm/import', { rows: [good], commit: true }));
  assert.equal(again.ok, 0);
  assert.equal(again.results[0].duplicates.length, 1);
});

test('settings: masters keep history, numbering applies to new notices only, non-administrators refused', async () => {
  const meta = ok(await call('1', 'GET', '/nm/meta'));
  const types = meta.settings.masters.notice_types;
  assert.equal((await call('apr', 'PUT', '/nm/settings/master/notice_types', { records: types })).status, 403);
  const added = ok(await call('1', 'PUT', '/nm/settings/master/notice_types', { records: [...types, { name: 'Synthetic custom GST notice', dept: 'gst' }] }));
  assert.equal(added.changes[0].what, 'added');
  const off = ok(await call('1', 'PUT', '/nm/settings/master/notice_types', { records: types.filter(t => t.id === 'gst_asmt_10').map(t => ({ ...t, active: false })) }));
  assert.equal(off.changes[0].what, 'deactivated');
  const after = ok(await call('1', 'GET', '/nm/meta')).settings.masters.notice_types;
  assert.equal(after.length, types.length + 1, 'nothing removed');
  assert.equal((await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ2.id, ref_no: 'SYN/OFF/1', din: '' }))).status, 400, 'inactive type not offered for new notices');
  const kept = ok(await call('1', 'GET', `/nm/notices/${S.n3.id}`)).notice;
  assert.equal(kept.type_id, 'gst_asmt_10', 'a saved notice keeps its (now inactive) type');
  assert.ok(kept.type_name);
  ok(await call('1', 'PUT', '/nm/settings/master/notice_types', { records: after.map(t => (t.id === 'gst_asmt_10' ? { ...t, active: true } : t)) }));
  assert.equal((await call('1', 'PUT', '/nm/settings/config', { numbering: { pattern: '{CO}-{DEPT}-{FY}', pad: 3 } })).status, 400);
  ok(await call('1', 'PUT', '/nm/settings/config', { numbering: { pattern: '{CO}-{DEPT}-{FY}-{SEQ}', pad: 4 } }));
  const nn = ok(await call('ini', 'POST', '/nm/notices', gstBody({ reg_id: S.GJ2.id, ref_no: 'SYN/NUM/1', din: '' })));
  assert.equal(nn.notice.notice_no, 'SYNNT-GST-2026-27-0005');
  assert.equal(ok(await call('1', 'GET', `/nm/notices/${S.n3.id}`)).notice.notice_no, 'SYNNT/GST/2026-27/004', 'existing Notice IDs never change');
  ok(await call('1', 'PUT', '/nm/settings/config', { numbering: { pattern: '{CO}/{DEPT}/{FY}/{SEQ}', pad: 3 }, escalation: { cfo: ['a'], finance_head: ['apr'] }, approval: { final_from: '0', final_when_named: true, separation: true } }));
  assert.equal((await call('ini', 'PUT', '/nm/settings/config', { approval: { final_from: '0' } })).status, 403);
});

test('reports: all twenty run; the CFO movement adds up for every department; as on earlier dates', async () => {
  const { REPORTS } = NR;
  for (const sp of ['live', 'demo']) {
    for (const [key] of REPORTS) {
      const r = await call('1', 'GET', `/nm/reports/${key}?from=2026-04-01&to=${TODAY}`, undefined, { space: sp });
      assert.equal(r.status, 200, `${sp} ${key}: ${JSON.stringify(r.body).slice(0, 400)}`);
      assert.ok(Array.isArray(r.body.columns) && Array.isArray(r.body.rows), key);
    }
    for (const [from, to, basis] of [['2026-04-01', TODAY, 'period'], ['2025-04-01', '2026-03-31', 'period'], ['2026-10-01', '2026-10-31', 'cumulative'], ['2025-10-01', TODAY, 'period']]) {
      const c = ok(await call('1', 'GET', `/nm/reports/cfo?from=${from}&to=${to}&basis=${basis}`, undefined, { space: sp }));
      const row = k => c.rows.find(x => x.key === k);
      for (const d of [...c.depts, 'total']) assert.equal(row('closing')[d], row('opening')[d] + row('received')[d] + row('reopened')[d] - row('closed')[d], `${sp} ${from}..${to} ${d}`);
    }
  }
  const demoCfo = ok(await call('1', 'GET', `/nm/reports/cfo?from=2026-04-01&to=${TODAY}`, undefined, { space: 'demo' }));
  const r = k => demoCfo.rows.find(x => x.key === k).total;
  assert.ok(r('received') > 0 && r('closed') >= 2 && r('reopened') >= 1);
  const ageing = ok(await call('1', 'GET', `/nm/reports/ageing?to=${TODAY}`, undefined, { space: 'demo' }));
  assert.ok(ageing.rows.length > 0);
  const reg = ok(await call('1', 'GET', '/nm/reports/register?archived=exclude', undefined, { space: 'demo' }));
  const regAll = ok(await call('1', 'GET', '/nm/reports/register', undefined, { space: 'demo' }));
  assert.ok(regAll.rows.length > reg.rows.length, 'reports count archived notices unless left out');
});

test('demo: illustrative notices across companies and departments; dashboard figures; calendar; demo roles; nothing sent', async () => {
  const list = ok(await call('1', 'GET', '/nm/notices', undefined, { space: 'demo' }));
  assert.equal(list.rows.length, 15);
  assert.ok(list.rows.every(x => x.sample));
  assert.deepEqual([...new Set(list.rows.map(x => x.company))].sort(), ['ALPHA', 'BETA', 'GAMMA']);
  assert.deepEqual([...new Set(list.rows.map(x => x.dept_id))].sort(), ['esic', 'gst', 'it', 'other', 'pf', 'tds']);
  const live = ok(await call('1', 'GET', '/nm/notices'));
  assert.ok(!live.rows.some(x => x.sample), 'demo notices never in live');
  assert.equal((await call('1', 'GET', `/nm/notices/${list.rows[0].id}`)).status, 404);
  assert.equal((await call('1', 'GET', `/nm/notices/${S.n2.id}`, undefined, { space: 'demo' })).status, 404);
  const d = ok(await call('1', 'GET', '/nm/dashboard', undefined, { space: 'demo' }));
  const k = Object.fromEntries(d.kpis.map(x => [x.id, x.value]));
  assert.deepEqual([k.all, k.open, k.new, k.overdue_reply, k.due_today, k.due_7, k.hearing_upcoming, k.pending_approval, k.reply_filed, k.closed],
    [14, 12, 4, 2, 1, 3, 4, 1, 4, 2]);
  assert.deepEqual([k.has_demand, k.outstanding, k.paid, k.dropped], [3081940, 1961840, 310100, 900000]);
  assert.ok(d.priority.length && d.priority[0].urgency === 'overdue', 'most urgent first');
  const beta = list.rows.find(x => x.company === 'BETA').entity_id;
  assert.equal(ok(await call('1', 'GET', `/nm/dashboard?companies=${beta}`, undefined, { space: 'demo' })).count, 2);
  // the scrutiny notice with several replies, hearings, order, appeal, pre-deposit
  const n2 = list.rows.find(x => x.counts.appeals > 0);
  assert.ok(n2.counts.replies >= 2 && n2.counts.hearings >= 3 && n2.counts.payments >= 2);
  assert.equal(n2.outstanding, 800000);
  assert.equal(n2.predeposit_open, 90000);
  // a notice closed, reopened and closed again
  const pt = list.rows.find(x => x.subdept_id === 'pt');
  assert.ok(pt.flags.closed && pt.flags.reopened);
  const ev = ok(await call('1', 'GET', '/nm/events', undefined, { space: 'demo' }));
  assert.ok(ev.events.some(e => e.kind === 'hearing' && !e.done) && ev.events.some(e => e.kind === 'reply' && e.days === 0));
  // demo roles: the consultant sees only the notices they are named on
  const cons = ok(await call('1', 'GET', '/nm/notices', undefined, { space: 'demo', headers: { 'x-nm-as': 'consultant' } }));
  assert.equal(cons.rows.length, 3);
  assert.equal(ok(await call('1', 'GET', '/nm/meta', undefined, { space: 'demo', headers: { 'x-nm-as': 'consultant' } })).perm.role, 'external_consultant');
  assert.equal(ok(await call('1', 'GET', '/nm/meta', undefined, { space: 'demo', headers: { 'x-nm-as': 'cfo' } })).perm.role, 'cfo');
  assert.equal(ok(await call('1', 'GET', '/nm/meta', undefined, { headers: { 'x-nm-as': 'consultant' } })).perm.role, 'administrator', 'ignored in live');
  const n2id = n2.id;
  const up = ok(await call('1', 'POST', `/nm/notices/${n2id}/documents`, undefined, { space: 'demo', persona: 'initiator', form: fileForm(pdf('demo internal'), 'internal.pdf', { category: 'd03', name: 'Internal working' }) }));
  assert.equal(ok(await call('1', 'GET', `/nm/notices/${n2id}/documents`, undefined, { space: 'demo', headers: { 'x-nm-as': 'consultant' } })).documents.length, 0, 'not shared with the consultant');
  ok(await call('1', 'POST', `/nm/notices/${n2id}/documents/${up.document_id}/share`, { share: true }, { space: 'demo', persona: 'approver' }));
  assert.equal(ok(await call('1', 'GET', `/nm/notices/${n2id}/documents`, undefined, { space: 'demo', headers: { 'x-nm-as': 'consultant' } })).documents.length, 1);
  // reminders: in-app for the people named; email switched on → recorded as not sent (demo)
  const note = ok(await call('1', 'GET', '/nm/notifications', undefined, { space: 'demo', persona: 'initiator' }));
  assert.ok(note.items.some(x => /Reply|Hearing/.test(x.label)), JSON.stringify(note.items.slice(0, 3)));
  const s = ok(await call('1', 'GET', '/nm/meta', undefined, { space: 'demo' })).settings;
  ok(await call('1', 'PUT', '/nm/settings/config', { reminders: { ...s.reminders, channels: { in_app: true, email: true, teams: true } } }, { space: 'demo' }));
  ok(await call('1', 'GET', '/nm/dashboard', undefined, { space: 'demo' }));
  const hist = ok(await call('1', 'GET', '/nm/reminders', undefined, { space: 'demo' })).items;
  const mail = hist.filter(x => x.channel === 'email');
  assert.ok(mail.length && mail.every(x => x.status === 'not_sent' && /Demo space/.test(x.reason)));
  assert.ok(hist.filter(x => x.channel === 'teams').every(x => x.status === 'not_sent'));
  // AI is not built: it says so, generates nothing
  const ai = await call('1', 'POST', `/nm/ai/summary`, { notice_id: n2id }, { space: 'demo' });
  assert.equal(ai.status, 501);
  assert.match(ai.body.error, /not built yet/);
});

test('demo workflow through the API: replies, extension, partial payments, hearings, appeal, closure and reopening on the demo notices', async () => {
  const sp = { space: 'demo' };
  const rows = ok(await call('1', 'GET', '/nm/notices', undefined, sp)).rows;
  const n = rows.find(x => x.company === 'BETA' && x.dept_id === 'gst');   // the overdue ASMT-10
  const as = p => ({ ...sp, headers: { 'x-nm-as': p } });
  const ext = ok(await call('1', 'POST', `/nm/notices/${n.id}/extensions`, { request_date: TODAY, requested_date: '2026-11-28', reason: 'Reconciliation pending' }, as('initiator')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/extensions/${ext.sub_id}/decide`, { status: 'approved', decided_on: TODAY, approved_date: '2026-11-28' }, as('initiator')));
  const r = ok(await call('1', 'POST', `/nm/notices/${n.id}/replies`, { against: 'notice', type: 'Reply to notice', draft: 'Synthetic demo reply' }, as('initiator')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/replies/${r.sub_id}/do/submit_review`, {}, as('initiator')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/replies/${r.sub_id}/do/approve`, {}, as('approver')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/replies/${r.sub_id}/do/approve`, {}, as('cfo')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/replies/${r.sub_id}/do/submit`, { submitted_date: TODAY, mode: 'Government Portal', ack_no: 'DEMO-ACK' }, as('initiator')));
  ok(await call('1', 'POST', `/nm/notices/${n.id}/hearings`, { date: '2026-11-21', mode: 'Virtual', link: 'https://example.invalid/h', status: 'Scheduled' }, as('initiator')));
  const o = ok(await call('1', 'POST', `/nm/notices/${n.id}/orders`, { order_no: 'DEMO/ORD/1', order_date: TODAY, type: 'Assessment / adjudication order', dropped: 20000, payment_due: '2026-12-14', intends_appeal: 'no' }, as('initiator')));
  assert.equal(o.row.outstanding, 200000);
  ok(await call('1', 'POST', `/nm/notices/${n.id}/payments`, { date: TODAY, amount: 50000, type: 'against_demand', challan_no: 'DEMO-CH-1' }, as('initiator')));
  const p = ok(await call('1', 'POST', `/nm/notices/${n.id}/payments`, { date: TODAY, amount: 150000, type: 'against_demand', challan_no: 'DEMO-CH-2' }, as('initiator')));
  assert.equal(p.row.outstanding, 0);
  assert.equal((await call('1', 'POST', `/nm/notices/${n.id}/close`, { date: TODAY, reason_id: 'c2', outcome: 'Paid in full', confirm: true }, as('cfo'))).status, 200);
  const re = ok(await call('1', 'POST', `/nm/notices/${n.id}/reopen`, { date: TODAY, reason: 'Officer sent a rectification query' }, as('cfo')));
  assert.equal(re.notice.status, 'reopened');
  assert.equal((await call('1', 'POST', `/nm/notices/${n.id}/close`, { date: TODAY, reason_id: 'c1', outcome: 'Query answered', confirm: true }, as('auditor'))).status, 403, 'demo auditor is read-only');
  // the demo reset brings back the illustrative notices as they were
  ok(await call('1', 'POST', '/demo/reset', {}, sp));
  const again = ok(await call('1', 'GET', '/nm/notices', undefined, sp)).rows;
  assert.equal(again.length, 15);
  assert.equal(again.find(x => x.company === 'BETA' && x.dept_id === 'gst').flags.overdue_reply, true);
});

test('stop', async () => { await H.stop(); });
