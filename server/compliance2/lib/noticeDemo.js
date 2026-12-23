/**
 * Notice Management → the DEMO space's illustrative notices (22 Dec 2026). Never used in the live space.
 *
 * Fifteen notices across the three illustrative companies (ALPHA, BETA, GAMMA) and every department (GST, Income Tax, TDS, PF, ESIC,
 * Other: Professional Tax and MCA / ROC), built through the same rules as the screens (notices.js OPS), step by step on their own dates
 * (the clock is set to each step's date while it runs), so that history, reports on past dates and the CFO movement add up. They show:
 * several replies on one notice, a reply returned for correction, extensions (approved), several hearings (adjourned → next one made
 * automatically, completed, upcoming), an order that drops part of the demand, a dropping order, an appeal with pre-deposit and stay,
 * partial payments, a voluntary payment, closure, reopening and closing again, an archived notice, overdue replies, a reply due today,
 * internal tasks and discussion. Every name, number and amount is made up and marked ILLUSTRATIVE.
 */

'use strict';

const U = require('./util');
const NM = require('./noticeMasters');

const NOTE = 'ILLUSTRATIVE demo notice — not a real notice.';
const PEOPLE = { initiator: 'Initiator (demo)', approver: 'Approver (demo)', cfo: 'CFO (demo)', consultant: 'Consultant (demo)' };

/** Demo settings: the escalation matrix and a consultant, both illustrative */
function settings(base) {
  const s = U.clone(base);
  s.escalation = { finance_head: ['demo:approver'], cfo: ['demo:cfo'], by_company: {} };
  if (!s.masters.consultants.some(x => x.id === 'demo_consultant')) {
    s.masters.consultants.push({ id: 'demo_consultant', name: 'Illustrative Tax Advisors LLP (demo)', firm: 'Illustrative Tax Advisors LLP', phone: '+91 79 0000 0000', email: 'advisor@example.invalid',
      fees: '', user_id: 'demo:consultant', notes: 'Illustrative consultant for the demo', active: true, builtin: false, order: 1 });
  }
  return s;
}

function seed({ ops, c, today }) {
  const doc = { notices: [], counters: {} };
  const tasks = { tasks: [] };
  const hist = {}, talk = {};
  const D = n => U.addDays(today, n);
  const org = c.org;
  const E = code => org.entities.find(e => e.short_code === code);
  const regs = (code, type, state) => org.registrations.filter(r => r.entity_id === E(code).id && r.type === type && (!state || r.state === state));
  const branch = code => (org.establishments.find(b => b.entity_id === E(code).id) || {}).name || '';

  const realNow = U.clock.now;
  const at = (date, fn) => { const t = Date.parse(`${date}T06:30:00.000Z`); U.clock.now = () => t; try { return fn(); } finally { U.clock.now = realNow; } };
  const ctxAs = (persona, date) => {
    const actor = { id: `demo-${persona}-seed`, user_id: 'demo-seed', name: PEOPLE[persona], admin: false, auditor: false, rights: {}, entities: null, persona };
    return { ...c, actor, me: `demo:${persona}`, perm: NM.permsOf(actor, c.settings, null), today: date };
  };
  const talkOf = n => (talk[n.id] = talk[n.id] || { comments: [], drafts: {} });
  const log = (n, cc, action, changes, note) => (hist[n.id] = hist[n.id] || []).push({ at: U.nowIso(), date: cc.today, by: cc.actor.name, by_id: cc.me, action, notice_no: n.notice_no, status: n.status, changes: changes || [], note: note || '' });
  const helpers = (n, cc) => {
    const x = {
      all: doc,
      draft(r, txt, note) {
        if (!txt || txt.length < 2) return [];
        r.draft_v = (r.draft_v || 0) + 1;
        r.draft_preview = txt.slice(0, 280);
        const t = talkOf(n);
        t.drafts[r.id] = [...(t.drafts[r.id] || []), { v: r.draft_v, text: txt, note, by: cc.actor.name, by_id: cc.me, at: U.nowIso() }];
        return [{ field: `reply.${r.id}.draft`, label: `Reply #${r.no} draft`, kind: 'general', from: r.draft_v > 1 ? `Version ${r.draft_v - 1}` : '', to: `Version ${r.draft_v} — ${note}` }];
      },
      hasDraftDoc: () => false,
    };
    return x;
  };
  const step = (n, persona, date, op, body) => at(date, () => {
    const cc = ctxAs(persona, date);
    const r = ops[op](n, body, cc, helpers(n, cc));
    Object.assign(n, { modified_by: cc.actor.name, modified_by_id: cc.me, modified_at: U.nowIso(), rev: (n.rev || 0) + 1 });
    log(n, cc, r.action, r.changes, r.note);
    return r.sub || null;
  });
  const create = (date, body) => at(date, () => {
    const cc = ctxAs('initiator', date);
    const r = ops.create(doc, { reply_required: true, mode: 'Government Portal', risk_id: 'medium', ...body, remarks: `${NOTE}${body.remarks ? ` ${body.remarks}` : ''}`,
      people: { assigned_to: 'demo:initiator', reviewer: 'demo:approver', approver: 'demo:cfo', supporting: [], ...(body.people || {}) } }, cc);
    log(r.n, cc, 'created', r.changes, 'Illustrative demo notice');
    return r.n;
  });
  /** A reply taken through the whole workflow: draft → review (Approver) → final approval (CFO) → submitted */
  const replyFlow = (n, { against = 'notice', type = 'Reply to notice', due, draft, prep, review, approve, submit, ack }) => {
    const r = step(n, 'initiator', prep, 'reply_add', { against, type, due_date: due, draft });
    step(n, 'initiator', review, 'reply_action', { rid: r.id, action: 'submit_review' });
    step(n, 'approver', approve, 'reply_action', { rid: r.id, action: 'approve', note: 'Checked against the working papers' });
    step(n, 'cfo', approve, 'reply_action', { rid: r.id, action: 'approve', date: approve });
    if (submit) step(n, 'initiator', submit, 'reply_action', { rid: r.id, action: 'submit', submitted_date: submit, mode: 'Government Portal', ack_no: ack || `ILLUS-ACK-${n.notice_no.slice(-3)}-${r.no}` });
    return r;
  };
  const gst = (rows) => ({ lines: rows.map(([head, igst = 0, cgst = 0, sgst = 0]) => ({ head, igst, cgst, sgst, cess: 0 })) });
  const oth = (rows) => ({ lines: rows.map(([head, amount]) => ({ head, amount })) });
  const comment = (n, persona, date, kind, text, mentions = []) => at(date, () => talkOf(n).comments.push({ id: U.uid('CM'), kind, text, mentions, doc_ids: [], by: PEOPLE[persona], by_id: `demo:${persona}`, at: U.nowIso() }));
  const task = (n, date, kind, title, assignee, due) => at(date, () => tasks.tasks.push({ id: U.uid('TK'), notice_id: n.id, kind, title, details: 'Illustrative demo task', assignee, due_date: due, status: 'open', created_by: PEOPLE.approver, created_by_id: 'demo:approver', created_at: U.nowIso() }));

  const [gjA, gjB] = regs('ALPHA', 'GST_REGULAR', 'GJ');
  const mhA = regs('ALPHA', 'GST_REGULAR', 'MH')[0];
  const ptMH = regs('ALPHA', 'PT_PTRC', 'MH')[0];

  // 1. ALPHA · GST (Gujarat) — ASMT-10 scrutiny: extension approved, reply waiting for approval, due within a week
  const n1 = create(D(-40), { entity_id: E('ALPHA').id, dept_id: 'gst', subdept_id: 'gst_state', reg_id: gjA.id, branch: branch('ALPHA'), fys: ['2025-26'], period_from: '2025-04', period_to: '2026-03',
    ref_no: 'ILLUS/ASMT-10/2026/0001', din: 'ILLUSDIN20260001', type_id: 'gst_asmt_10', act_id: 'cgst', section: 'Section 61 read with Rule 99', subject: 'Scrutiny of returns: ITC in GSTR-3B higher than GSTR-2B (illustrative)',
    description: 'Illustrative: difference between ITC claimed in GSTR-3B and ITC available in GSTR-2B for FY 2025-26.', authority: 'Illustrative State Tax Officer, Ward 1', officer_designation: 'State Tax Officer', jurisdiction: 'Illustrative Ward 1',
    issue_date: D(-42), received_date: D(-40), reply_due: D(-10), internal_target: D(-14), priority_id: 'high', risk_id: 'medium', extra: { return_type: 'GSTR-3B' }, demand_flag: 'yes',
    demand: gst([['gst_tax', 450000], ['gst_interest', 60000]]) });
  step(n1, 'initiator', D(-39), 'status', { status: 'acknowledged', reason: 'Notice downloaded from the portal and read' });
  const x1 = step(n1, 'initiator', D(-13), 'ext_add', { request_date: D(-13), requested_date: D(5), reason: 'Supplier-wise reconciliation of ITC needs more time' });
  step(n1, 'initiator', D(-9), 'ext_decide', { xid: x1.id, status: 'approved', decided_on: D(-9), approved_date: D(5), approval_ref: 'ILLUS/EXT/0001' });
  step(n1, 'approver', D(-8), 'exposure', { date: D(-8), estimated: 300000, contingent: 510000, remarks: 'Illustrative: about ₹2,10,000 explained by supplier invoices filed late' });
  const r1 = step(n1, 'initiator', D(-6), 'reply_add', { against: 'notice', type: 'Reply to notice', draft: 'Illustrative draft: the difference is explained supplier by supplier in Annexure A …' });
  step(n1, 'initiator', D(-3), 'reply_action', { rid: r1.id, action: 'submit_review' });

  // 2. ALPHA · GST (Maharashtra) — DRC-01 SCN: reply, two hearings (adjourned → completed), order drops part, appeal with pre-deposit and stay
  const n2 = create(D(-210), { entity_id: E('ALPHA').id, dept_id: 'gst', subdept_id: 'gst_state', reg_id: mhA.id, branch: 'Alpha — Pune office', fys: ['2024-25'], period_from: '2024-04', period_to: '2025-03',
    ref_no: 'ILLUS/DRC-01/2026/0002', din: 'ILLUSDIN20260002', type_id: 'gst_drc_01', act_id: 'cgst', section: 'Section 73', subject: 'Show cause notice: excess ITC and short payment of tax (illustrative)',
    authority: 'Illustrative Deputy Commissioner of State Tax', officer_designation: 'Deputy Commissioner', jurisdiction: 'Illustrative Pune Division', issue_date: D(-212), received_date: D(-210), reply_due: D(-180),
    priority_id: 'critical', risk_id: 'high', demand_flag: 'yes', demand: gst([['gst_tax', 0, 600000, 600000], ['gst_interest', 0, 90000, 90000], ['gst_penalty', 0, 60000, 60000]]),
    people: { consultant_yes: true, consultant_id: 'demo_consultant', consultant_user_id: 'demo:consultant', supporting: ['demo:consultant'] } });
  replyFlow(n2, { prep: D(-200), review: D(-195), approve: D(-193), submit: D(-190), draft: 'Illustrative reply to the show cause notice, with invoice-wise ITC working …', ack: 'ILLUS-ACK-1001' });
  const h21 = step(n2, 'initiator', D(-175), 'hearing_save', { date: D(-160), time: '11:30', mode: 'Physical', location: 'Illustrative GST Bhavan, Pune', officer: 'Deputy Commissioner', attendee: 'Approver (demo)', consultant: 'Illustrative Tax Advisors LLP', status: 'Scheduled' });
  step(n2, 'initiator', D(-160), 'hearing_save', { hid: h21.id, date: D(-160), time: '11:30', mode: 'Physical', location: 'Illustrative GST Bhavan, Pune', officer: 'Deputy Commissioner', attendee: 'Approver (demo)', status: 'Adjourned',
    proceedings: 'Officer asked for an invoice-wise ITC reconciliation and supplier confirmations.', outcome: 'Adjourned', next_date: D(-140), next_time: '11:30' });
  const h22 = n2.hearings.find(h => h.date === D(-140));
  replyFlow(n2, { against: `hearing:${h21.id}`, type: 'Written submission after hearing', due: D(-145), prep: D(-155), review: D(-150), approve: D(-149), submit: D(-148), draft: 'Illustrative written submission with the reconciliation asked for …' });
  step(n2, 'initiator', D(-140), 'hearing_save', { hid: h22.id, date: D(-140), time: '11:30', mode: 'Physical', location: 'Illustrative GST Bhavan, Pune', officer: 'Deputy Commissioner', status: 'Completed', proceedings: 'Submissions heard.', outcome: 'Order reserved' });
  const o2 = step(n2, 'initiator', D(-95), 'order_save', { order_no: 'ILLUS/DRC-07/2026/0001', order_date: D(-100), received_date: D(-98), type: 'Demand order (e.g. DRC-07)', authority: 'Illustrative Deputy Commissioner of State Tax',
    summary: 'Illustrative: ITC of suppliers who filed late allowed; demand confirmed for the rest.', confirmed: 900000, use_confirmed: true, appeal_due: D(-10), intends_appeal: 'yes' });
  const a2 = step(n2, 'initiator', D(-60), 'appeal_save', { order_id: o2.id, level: 'Appellate Authority (First appeal)', authority: 'Illustrative Appellate Authority', ref_no: 'ILLUS/APL-01/2026/0001', due_date: D(-10), filing_date: D(-60),
    disputed: 900000, predeposit_required: 90000, stay_status: 'Granted', stay_amount: 810000, status: 'Filed', consultant: 'Illustrative Tax Advisors LLP', grounds: 'Illustrative grounds of appeal …', ack_no: 'ILLUS-APL-ACK-01' });
  step(n2, 'initiator', D(-60), 'payment_add', { date: D(-61), amount: 90000, type: 'predeposit', appeal_id: a2.id, bank: 'Illustrative Bank', challan_no: 'ILLUS-CPIN-0001', cin_utr: 'ILLUSUTR0001', remarks: '10% pre-deposit for the appeal' });
  step(n2, 'initiator', D(-40), 'payment_add', { date: D(-40), amount: 100000, type: 'under_protest', bank: 'Illustrative Bank', challan_no: 'ILLUS-CPIN-0002', cin_utr: 'ILLUSUTR0002', remarks: 'Paid under protest' });
  step(n2, 'approver', D(-38), 'exposure', { date: D(-38), accepted: 0, provision: 100000, estimated: 300000, contingent: 710000, remarks: 'Illustrative: provision for the amount paid under protest' });
  step(n2, 'initiator', D(-20), 'appeal_save', { aid: a2.id, ...a2, disputed: 900000, predeposit_required: 90000, stay_amount: 810000, status: 'Hearing Scheduled', hearing_details: `Personal hearing on ${dmy(D(12))} (illustrative)` });
  step(n2, 'initiator', D(-20), 'hearing_save', { date: D(12), time: '15:00', mode: 'Virtual', link: 'https://example.invalid/illustrative-hearing', officer: 'Illustrative Appellate Authority', attendee: 'Consultant (demo)', status: 'Scheduled', docs_required: 'Paper book, pre-deposit challan' });
  comment(n2, 'consultant', D(-21), 'consultant', 'Illustrative: the paper book for the appeal hearing is ready for review.', ['demo:approver']);

  // 3. ALPHA · Income Tax — scrutiny: reply submitted; a later clarification returned for correction and now overdue
  const n3 = create(D(-120), { entity_id: E('ALPHA').id, dept_id: 'it', subdept_id: 'it_faceless', fys: ['2024-25'], ays: ['2025-26'], ref_no: 'ILLUS/ITBA/SCR/2026/0003', din: 'ILLUSITBA20260003', type_id: 'it_scrutiny_assessment', act_id: 'ita61',
    section: 'Section 143(2)', subject: 'Scrutiny assessment for AY 2025-26 (illustrative)', authority: 'Illustrative National Faceless Assessment Centre', issue_date: D(-121), received_date: D(-120), reply_due: D(-100), priority_id: 'high',
    extra: { itr_form: 'ITR-6' }, demand_flag: 'unquantified' });
  replyFlow(n3, { prep: D(-112), review: D(-108), approve: D(-106), submit: D(-102), draft: 'Illustrative reply with the documents asked for in the questionnaire …' });
  const r3 = step(n3, 'initiator', D(-8), 'reply_add', { against: 'other', type: 'Clarification / information', due_date: D(-3), draft: 'Illustrative clarification on the bank credits …' });
  step(n3, 'initiator', D(-7), 'reply_action', { rid: r3.id, action: 'submit_review' });
  step(n3, 'approver', D(-5), 'reply_action', { rid: r3.id, action: 'return', note: 'Attach the bank statement for March and recheck the totals' });

  // 4. ALPHA · TDS — short payment / interest intimation (26Q, Q2): reply due today
  const n4 = create(D(-25), { entity_id: E('ALPHA').id, dept_id: 'tds', subdept_id: 'tds_cpc', fys: ['2026-27'], ref_no: 'ILLUS/TRACES/2026/0004', type_id: 'tds_short_payment', act_id: 'ita61_tds', section: 'Section 201(1A)',
    subject: 'Short payment and interest on late deduction — 26Q Q2 (illustrative)', authority: 'Illustrative TDS CPC', issue_date: D(-26), received_date: D(-25), reply_due: D(0), priority_id: 'medium', risk_id: 'low',
    extra: { quarter: 'Q2', form_type: '26Q', tds_section: '194J' }, demand_flag: 'yes', demand: oth([['oth_principal', 18500], ['oth_interest', 2340], ['oth_late_fee', 4000]]) });
  step(n4, 'initiator', D(-2), 'reply_add', { against: 'notice', type: 'Reply to notice', draft: 'Illustrative: challans for July to September are attached; the short payment is a PAN mismatch …' });
  task(n4, D(-2), 'documents', 'Collect challan copies for July–September', 'demo:initiator', D(1));

  // 5. ALPHA · PF — inspection: reply submitted, hearing in 3 days
  const n5 = create(D(-60), { entity_id: E('ALPHA').id, dept_id: 'pf', subdept_id: 'pf_enf', branch: branch('ALPHA'), fys: ['2025-26'], ref_no: 'ILLUS/EPFO/ENF/2026/0005', type_id: 'pf_inspection', act_id: 'epf', section: 'Section 7A',
    subject: 'Inquiry on coverage of contract staff (illustrative)', authority: 'Illustrative Enforcement Officer, EPFO', issue_date: D(-61), received_date: D(-60), reply_due: D(-40), priority_id: 'medium', demand_flag: 'unquantified',
    extra: { wage_period: 'Apr 2025 – Mar 2026', employees: 18 } });
  replyFlow(n5, { prep: D(-50), review: D(-46), approve: D(-44), submit: D(-41), draft: 'Illustrative reply with the contractor registers …' });
  step(n5, 'initiator', D(-30), 'hearing_save', { date: D(3), time: '10:30', mode: 'Physical', location: 'Illustrative EPFO Regional Office', officer: 'Enforcement Officer', attendee: 'Initiator (demo)', status: 'Scheduled', docs_required: 'Contractor ECRs, wage registers' });

  // 6. ALPHA · ESIC — contribution mismatch: just received, reply due in 2 days (critical)
  create(D(-6), { entity_id: E('ALPHA').id, dept_id: 'esic', subdept_id: 'esic_bo', fys: ['2025-26'], ref_no: 'ILLUS/ESIC/C18/2026/0006', type_id: 'esic_contribution_mismatch', act_id: 'esi', section: 'Section 45-A',
    subject: 'Contribution difference for October 2025 to March 2026 (illustrative)', authority: 'Illustrative ESIC Branch Office', issue_date: D(-7), received_date: D(-6), reply_due: D(2), priority_id: 'critical', risk_id: 'high',
    demand_flag: 'yes', demand: oth([['oth_principal', 145000], ['oth_interest', 12000]]), extra: { wage_period: 'Oct 2025 – Mar 2026', employees: 42 } });

  // 7. ALPHA · Other → Professional Tax (Maharashtra) — paid and closed, reopened on a query, answered and closed again
  const n7 = create(D(-320), { entity_id: E('ALPHA').id, dept_id: 'other', subdept_id: 'pt', reg_id: ptMH.id, branch: 'Alpha — Pune office', fys: ['2024-25'], ref_no: 'ILLUS/PT/MH/2026/0007', type_id: 'other_demand_notice', act_id: 'pt_act',
    section: 'Assessment of PTRC returns', subject: 'Short payment of Professional Tax (illustrative)', authority: 'Illustrative Profession Tax Officer', issue_date: D(-322), received_date: D(-320), reply_due: D(-300), priority_id: 'low', risk_id: 'low',
    demand_flag: 'yes', demand: oth([['oth_principal', 25000], ['oth_interest', 3000], ['oth_penalty', 2500]]) });
  replyFlow(n7, { prep: D(-315), review: D(-312), approve: D(-310), submit: D(-305), draft: 'Illustrative: we accept the demand and are paying it …' });
  step(n7, 'initiator', D(-295), 'payment_add', { date: D(-295), amount: 30500, type: 'against_demand', bank: 'Illustrative Bank', challan_no: 'ILLUS-PT-CH-0001', remarks: 'Paid in full' });
  step(n7, 'cfo', D(-280), 'close', { date: D(-280), reason_id: 'c2', outcome: 'Demand paid in full; the department confirmed nothing is due.', confirm: true });
  step(n7, 'cfo', D(-200), 'reopen', { date: D(-200), reason: 'The department raised a query on the interest period' });
  replyFlow(n7, { against: 'other', type: 'Clarification / information', due: D(-185), prep: D(-198), review: D(-195), approve: D(-193), submit: D(-188), draft: 'Illustrative clarification of the interest period …' });
  step(n7, 'cfo', D(-170), 'close', { date: D(-170), reason_id: 'c1', outcome: 'Query answered; the department dropped the matter.', confirm: true });

  // 8. BETA · GST (Karnataka) — ASMT-10 not answered: reply overdue (critical)
  const n8 = create(D(-70), { entity_id: E('BETA').id, dept_id: 'gst', subdept_id: 'gst_state', fys: ['2025-26'], period_from: '2025-04', period_to: '2025-09', ref_no: 'ILLUS/ASMT-10/2026/0008', din: 'ILLUSDIN20260008', type_id: 'gst_asmt_10',
    act_id: 'cgst', section: 'Section 61', subject: 'GSTR-1 and GSTR-3B turnover difference (illustrative)', authority: 'Illustrative Assistant Commissioner, Bengaluru', issue_date: D(-71), received_date: D(-70), reply_due: D(-20),
    priority_id: 'critical', risk_id: 'high', demand_flag: 'yes', demand: gst([['gst_tax', 220000]]), people: { supporting: ['demo:consultant'] } });
  task(n8, D(-15), 'task', 'Prepare the supplier-wise ITC reconciliation', 'demo:consultant', D(-5));
  comment(n8, 'approver', D(-12), 'instruction', 'Illustrative: please treat this as top priority — the reply is overdue.', ['demo:initiator']);

  // 9. BETA · TDS — short deduction: order accepted, paid, closed and archived
  const n9 = create(D(-420), { entity_id: E('BETA').id, dept_id: 'tds', subdept_id: 'tds_ao', fys: [U.fyOf(D(-420))], ref_no: 'ILLUS/TDS/AO/2026/0009', type_id: 'tds_short_deduction', act_id: 'ita61_tds', section: 'Section 201(1)',
    subject: 'Short deduction on contract payments (illustrative)', authority: 'Illustrative ITO (TDS)', issue_date: D(-422), received_date: D(-420), reply_due: D(-400), priority_id: 'medium', risk_id: 'low',
    extra: { quarter: 'Q3', form_type: '26Q', tds_section: '194C' }, demand_flag: 'yes', demand: oth([['oth_principal', 64000], ['oth_interest', 9800]]) });
  replyFlow(n9, { prep: D(-412), review: D(-408), approve: D(-405), submit: D(-402), draft: 'Illustrative reply accepting the short deduction …' });
  step(n9, 'initiator', D(-378), 'order_save', { order_no: 'ILLUS/TDS/ORD/0001', order_date: D(-380), received_date: D(-379), type: 'Assessment / adjudication order', confirmed: 73800, use_confirmed: true, payment_due: D(-350), intends_appeal: 'no' });
  step(n9, 'initiator', D(-360), 'payment_add', { date: D(-360), amount: 73800, type: 'against_demand', bank: 'Illustrative Bank', challan_no: 'ILLUS-281-0001', cin_utr: 'ILLUSCIN0009' });
  step(n9, 'cfo', D(-340), 'close', { date: D(-340), reason_id: 'c3', outcome: 'Order accepted; demand paid.', confirm: true });
  step(n9, 'cfo', D(-300), 'archive', { reason: 'Finished matter archived (illustrative)' });

  // 10. BETA · Income Tax — reassessment show cause: new, reply due in 12 days, demand not quantified
  create(D(-10), { entity_id: E('BETA').id, dept_id: 'it', subdept_id: 'it_ao', fys: ['2022-23'], ays: ['2023-24'], ref_no: 'ILLUS/ITBA/148A/2026/0010', din: 'ILLUSITBA20260010', type_id: 'it_reassessment', act_id: 'ita61',
    section: 'Section 148A(b)', subject: 'Show cause before reopening the assessment for AY 2023-24 (illustrative)', authority: 'Illustrative Assessing Officer', issue_date: D(-12), received_date: D(-10), reply_due: D(12), priority_id: 'high', risk_id: 'high',
    demand_flag: 'unquantified', mode: 'Registered Email' });

  // 11. GAMMA · GST (Delhi) — reply accepted, dropping order, closed
  const n11 = create(D(-160), { entity_id: E('GAMMA').id, dept_id: 'gst', subdept_id: 'gst_central', fys: ['2025-26'], period_from: '2025-04', period_to: '2025-12', ref_no: 'ILLUS/ASMT-10/2026/0011', type_id: 'gst_gstr_2b_vs_gstr_3b_mismatch',
    act_id: 'cgst', section: 'Section 61', subject: 'GSTR-2B and GSTR-3B ITC difference (illustrative)', authority: 'Illustrative Superintendent, CGST Delhi', issue_date: D(-161), received_date: D(-160), reply_due: D(-130), priority_id: 'medium',
    demand_flag: 'yes', demand: gst([['gst_tax', 0, 150000, 150000]]) });
  replyFlow(n11, { prep: D(-150), review: D(-145), approve: D(-140), submit: D(-135), draft: 'Illustrative reply: the difference is ITC of the previous year claimed in April …' });
  step(n11, 'initiator', D(-98), 'order_save', { order_no: 'ILLUS/ASMT-12/2026/0001', order_date: D(-100), received_date: D(-99), type: 'Dropping order', dropped: 300000, intends_appeal: 'no' });
  step(n11, 'cfo', D(-95), 'close', { date: D(-95), reason_id: 'c1', outcome: 'Reply accepted (ASMT-12); demand dropped in full.', confirm: true });

  // 12. GAMMA · PF — damages: consultant appointed, reply returned for correction, hearing in 20 days
  const n12 = create(D(-45), { entity_id: E('GAMMA').id, dept_id: 'pf', subdept_id: 'pf_ro', fys: ['2025-26'], ref_no: 'ILLUS/EPFO/14B/2026/0012', type_id: 'pf_damages', act_id: 'epf', section: 'Section 14B and 7Q',
    subject: 'Damages and interest for late PF deposit (illustrative)', authority: 'Illustrative Regional PF Commissioner', issue_date: D(-46), received_date: D(-45), reply_due: D(6), priority_id: 'high', risk_id: 'medium',
    demand_flag: 'yes', demand: oth([['oth_damages', 120000], ['oth_interest', 30000]]), extra: { wage_period: 'Jun 2025 – Nov 2025', employees: 140 },
    people: { consultant_yes: true, consultant_id: 'demo_consultant', consultant_user_id: 'demo:consultant' } });
  step(n12, 'initiator', D(-30), 'hearing_save', { date: D(20), time: '12:00', mode: 'Physical', location: 'Illustrative EPFO Regional Office, Delhi', officer: 'Regional PF Commissioner', attendee: 'Consultant (demo)', status: 'Scheduled' });
  const r12 = step(n12, 'initiator', D(-10), 'reply_add', { against: 'notice', type: 'Reply to notice', draft: 'Illustrative reply: delays were due to the bank migration …' });
  step(n12, 'initiator', D(-6), 'reply_action', { rid: r12.id, action: 'submit_review' });
  step(n12, 'approver', D(-4), 'reply_action', { rid: r12.id, action: 'return', note: 'Recompute the damages for each month of delay' });
  task(n12, D(-9), 'info', 'Share the wage register for the delay months', 'demo:approver', D(3));

  // 13. GAMMA · ESIC — inspection notice just received, no demand
  create(D(-3), { entity_id: E('GAMMA').id, dept_id: 'esic', subdept_id: 'esic_ro', fys: ['2026-27'], ref_no: 'ILLUS/ESIC/INSP/2026/0013', type_id: 'esic_inspection', act_id: 'esi', section: 'Section 45',
    subject: 'Inspection of records (illustrative)', authority: 'Illustrative ESIC Regional Office', issue_date: D(-4), received_date: D(-3), reply_due: D(25), priority_id: 'low', risk_id: 'low', demand_flag: 'no', mode: 'Registered Post' });

  // 14. GAMMA · Other → MCA / ROC — adjudication: reply submitted, hearing adjourned (next one made), follow-up due
  const n14 = create(D(-35), { entity_id: E('GAMMA').id, dept_id: 'other', subdept_id: 'roc', fys: ['2025-26'], ref_no: 'ILLUS/ROC/ADJ/2026/0014', type_id: 'other_show_cause_notice', act_id: 'companies', section: 'Section 92 read with 454',
    subject: 'Adjudication: annual return filed late (illustrative)', authority: 'Illustrative Registrar of Companies', officer_designation: 'Adjudicating Officer', issue_date: D(-36), received_date: D(-35), reply_due: D(-20), priority_id: 'medium',
    demand_flag: 'yes', demand: oth([['oth_penalty', 100000]]), mode: 'Registered Email' });
  replyFlow(n14, { prep: D(-30), review: D(-27), approve: D(-25), submit: D(-21), draft: 'Illustrative reply explaining the delay …' });
  const h14 = step(n14, 'initiator', D(-18), 'hearing_save', { date: D(-10), time: '11:00', mode: 'Virtual', link: 'https://example.invalid/illustrative-roc', officer: 'Adjudicating Officer', attendee: 'Approver (demo)', status: 'Scheduled' });
  step(n14, 'initiator', D(-10), 'hearing_save', { hid: h14.id, date: D(-10), time: '11:00', mode: 'Virtual', link: 'https://example.invalid/illustrative-roc', officer: 'Adjudicating Officer', attendee: 'Approver (demo)', status: 'Adjourned',
    proceedings: 'Officer asked for the board resolution and the revised filing.', next_date: D(8), next_time: '11:00', next_action: 'File the revised MGT-7 copy with the Adjudicating Officer', next_action_due: D(4) });

  // 15. ALPHA · GST (Gujarat, second GSTIN) — DRC-01A intimation: paid voluntarily (DRC-03), reply filed, awaiting the department
  const n15 = create(D(-22), { entity_id: E('ALPHA').id, dept_id: 'gst', subdept_id: 'gst_state', reg_id: gjB.id, fys: ['2025-26'], period_from: '2025-10', period_to: '2025-12', ref_no: 'ILLUS/DRC-01A/2026/0015', type_id: 'gst_drc_01a',
    act_id: 'cgst', section: 'Section 73(5)', subject: 'Intimation of tax ascertained: late fee and interest (illustrative)', authority: 'Illustrative State Tax Officer, Ward 4', issue_date: D(-23), received_date: D(-22), reply_due: D(-8), priority_id: 'medium', risk_id: 'low',
    demand_flag: 'yes', demand: gst([['gst_tax', 0, 40000, 40000], ['gst_interest', 0, 4800, 4800]]) });
  step(n15, 'initiator', D(-12), 'payment_add', { date: D(-12), amount: 89600, type: 'voluntary', bank: 'Illustrative Bank', challan_no: 'ILLUS-DRC03-0001', reference: 'DRC-03 (illustrative)' });
  replyFlow(n15, { prep: D(-12), review: D(-12), approve: D(-11), submit: D(-11), draft: 'Illustrative reply: paid through DRC-03; please close the proceedings (DRC-04) …' });
  step(n15, 'initiator', D(-10), 'status', { status: 'awaiting_dept', reason: 'Waiting for DRC-04 (illustrative)' });

  return { doc, tasks, hist, talk };
}
const dmy = d => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

module.exports = { settings, seed, NOTE };
