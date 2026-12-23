/**
 * Notice Management (Compliance Vr.2.0 → Notice Management, 22 Dec 2026) — notices and their proceedings: the rules.
 *
 * Stores (per space; the routes are in ../notices.js):
 *   <sp>_nm_settings      masters and configuration (lib/noticeMasters.js)
 *   <sp>_nm_notices       { notices: [notice], counters: { "<entity>|<code>|<FY>": last serial } }
 *   <sp>_nm_hist_<id>     activity history of one notice: [{ at, date, by, by_id, action, changes: [{ field, label, kind, from, to }], note }]
 *   <sp>_nm_talk_<id>     internal discussion and reply drafts of one notice: { comments: [], drafts: { <reply id>: [{ v, text, by, at, note }] } }
 *   <sp>_nm_tasks         { tasks: [] } — internal tasks of every notice (Tasks & Approvals)
 *   <sp>_nm_docs          { docs: [] } — documents of every notice (file records in <sp>_files, kind 'nm_doc')
 *   <sp>_nm_rem           reminder history and in-app notification reads
 * Amounts are kept in paise (whole numbers), dates as YYYY-MM-DD (Asia/Kolkata), shown DD/MM/YYYY.
 *
 * Business rules the user set (sections 6, 10–14 of their brief):
 *   • Reply Submitted never closes a notice; it only takes that reply out of the overdue count. Later replies and hearings are tracked
 *     on their own. Overdue is worked out each time from the pending actions and their effective due dates.
 *   • An extension changes the effective due date only once it is approved; the original date and every request are kept.
 *   • Demand: Total Raised = original demand + additional demand of later orders (an order that confirms the notice's demand is not
 *     counted again); Current = original − dropped + additional (orders in date order, then appellate relief); Outstanding = current −
 *     payments against the demand − refund adjustments − pre-deposits formally adjusted. A pre-deposit stays separate until adjusted;
 *     a stay never reduces the outstanding demand.
 *   • A notice is closed only by an authorised Close with its final outcome; Reopen keeps the whole history.
 */

'use strict';

const U = require('./util');
const LN = require('./loans');
const V = require('./validate');
const NM = require('./noticeMasters');

const KEYS = sp => ({ settings: `${sp}_nm_settings`, notices: `${sp}_nm_notices`, tasks: `${sp}_nm_tasks`, docs: `${sp}_nm_docs`, rem: `${sp}_nm_rem` });
const histKey = (sp, id) => `${sp}_nm_hist_${id}`;
const talkKey = (sp, id) => `${sp}_nm_talk_${id}`;
const EMPTY = { notices: () => ({ notices: [], counters: {} }), tasks: () => ({ tasks: [] }), docs: () => ({ docs: [] }), rem: () => ({ log: [], reads: {} }), talk: () => ({ comments: [], drafts: {} }) };

const MODES = ['Government Portal', 'Registered Email', 'Physical Letter', 'Registered Post', 'Speed Post', 'Hand Delivery', 'Consultant', 'Other'];
const DEMAND_FLAGS = { yes: 'Yes', no: 'No', unquantified: 'Not Yet Quantified' };
const REPLY_TYPES = ['Reply to notice', 'Additional submission', 'Written submission after hearing', 'Reply to order / rectification', 'Clarification / information', 'Other'];
const REPLY_STATES = { draft: 'Draft', in_review: 'Submitted for review', returned: 'Returned for correction', approved: 'Approved', submitted: 'Submitted', not_required: 'Not required' };
const SUBMISSION_MODES = ['Government Portal', 'Email', 'Physical (by hand)', 'Registered Post / Speed Post', 'Through Consultant', 'Other'];
const EXT_STATUSES = { requested: 'Requested', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const HEARING_STATUSES = ['Scheduled', 'Completed', 'Adjourned', 'Rescheduled', 'Cancelled', 'Missed'];
const HEARING_MODES = ['Physical', 'Virtual'];
const ORDER_TYPES = ['Assessment / adjudication order', 'Demand order (e.g. DRC-07)', 'Rectification order', 'Penalty order', 'Dropping order', 'Appellate order', 'Other'];
const APPEAL_STATUSES = ['Under Preparation', 'Filed', 'Hearing Scheduled', 'Decided', 'Withdrawn'];
const STAY_STATUSES = ['Not applied', 'Applied', 'Granted', 'Partly granted', 'Rejected'];
const APPEAL_OUTCOMES = ['', 'Allowed', 'Partly allowed', 'Dismissed', 'Remanded', 'Withdrawn'];
const PAYMENT_TYPES = {
  against_demand: { label: 'Payment against demand', reduces: true, cash: true },
  under_protest: { label: 'Paid under protest', reduces: true, cash: true },
  voluntary: { label: 'Voluntary payment (e.g. DRC-03)', reduces: true, cash: true },
  predeposit: { label: 'Pre-deposit for appeal', reduces: false, cash: true, adjustable: true },
  refund_adjustment: { label: 'Adjusted against refund', reduces: true, cash: false },
  other: { label: 'Other payment (not against the demand)', reduces: false, cash: true },
};
const TASK_KINDS = { task: 'Task', documents: 'Document submission', info: 'Request for information', follow_up: 'Follow-up', instruction: 'Internal instruction', consultant: 'Consultant discussion' };
const EXTRA_FIELDS = {
  gst: [['return_type', 'Return / Form concerned', ['', 'GSTR-1', 'GSTR-3B', 'GSTR-9', 'GSTR-9C', 'GSTR-4', 'ITC-04', 'Refund (RFD)', 'E-way Bill', 'Other']]],
  it: [['itr_form', 'Return form (ITR)', ['', 'ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6', 'ITR-7', 'Other']]],
  tds: [['quarter', 'Quarter', ['', 'Q1', 'Q2', 'Q3', 'Q4']], ['form_type', 'Form Type', ['', '24Q', '26Q', '27Q', '27EQ', '26QB', '26QC', 'Other']], ['tds_section', 'TDS Section', 'text']],
  pf: [['wage_period', 'Wage month(s) concerned', 'text'], ['employees', 'Employees concerned (count)', 'int']],
  esic: [['wage_period', 'Contribution period concerned', 'text'], ['employees', 'Employees concerned (count)', 'int']],
  other: [['authority_type', 'Authority / office', 'text']],
};
const MAX_NOTICES = 20000, MAX_SUB = 200;

const tidy = s => String(s ?? '').normalize('NFKC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, ' ').replace(/[ \t]+/g, ' ').trim();
const text = (v, max) => tidy(v).slice(0, max);
const long = (v, max = 8000) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[<>]/g, ' ').trim().slice(0, max);
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const inr = LN.inr;
const dmy = LN.dmy;
const istDate = iso => new Date(Date.parse(iso) + U.IST_MS).toISOString().slice(0, 10);
const sum = (list, f) => list.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d][\d\s\-()]{5,19}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Field reader that collects errors: d('reply_due', 'Original Reply Due Date') → ISO date | '' */
function reader(src, errors) {
  return {
    date(f, label, { required } = {}) {
      const v = LN.toDate(src[f]);
      if (v === undefined) { errors[f] = `${label} must be a date (DD/MM/YYYY)`; return ''; }
      if (required && !v) errors[f] = `${label} is required`;
      return v;
    },
    money(f, label, { required } = {}) {
      const v = LN.toPaise(src[f]);
      if (v === undefined) { errors[f] = `${label} must be an amount in rupees (up to 2 decimals)`; return null; }
      if (required && v === null) errors[f] = `${label} is required`;
      return v;
    },
    text(f, label, max = 300, { required, min = 1 } = {}) {
      const v = text(src[f], max);
      if (required && v.length < min) errors[f] = `${label} is required`;
      return v;
    },
    pick(f, label, list, { required } = {}) {
      const v = src[f] === undefined || src[f] === null ? '' : String(src[f]);
      if (v && !list.includes(v)) { errors[f] = `${label}: choose from the list`; return ''; }
      if (required && !v) errors[f] = `${label} is required`;
      return v;
    },
  };
}
const fail = (errors, what = 'Check the highlighted fields') => {
  const list = Object.values(errors);
  if (list.length) throw U.httpError(400, `${what}: ${list.slice(0, 3).join('; ')}${list.length > 3 ? ` (and ${list.length - 3} more)` : ''}`, { errors });
};

// ── Context: the masters a notice refers to ─────────────────────────────────────────────────────────────────────────
function deptOf(settings, id) { return NM.byId(settings.masters.departments, id); }
function subOf(settings, id) { return NM.byId(settings.masters.subdepts, id); }
/** Where the registration identifier of a department / sub-department comes from */
function regRule(settings, deptId, subId) {
  const d = deptOf(settings, deptId) || {};
  const s = subId ? subOf(settings, subId) : null;
  if (s && s.reg_source) return { source: s.reg_source, types: s.reg_types || [], label: s.reg_label || d.reg_label || 'Registration No.' };
  return { source: d.reg_source || 'free', types: d.reg_types || [], label: d.reg_label || 'Registration No.' };
}
/** The registrations a notice of this department may name for a company: [{ id, number, state, label }] */
function regOptions(org, entity, settings, deptId, subId) {
  const rule = regRule(settings, deptId, subId);
  if (!entity) return { rule, options: [] };
  if (rule.source === 'pan') return { rule, options: entity.pan ? [{ id: 'PAN', number: entity.pan, state: '', label: `PAN ${entity.pan}` }] : [] };
  if (rule.source === 'cin') { const n = entity.cin || entity.llpin || ''; return { rule, options: n ? [{ id: 'CIN', number: n, state: '', label: `${entity.cin ? 'CIN' : 'LLPIN'} ${n}` }] : [] }; }
  if (rule.source !== 'registration') return { rule, options: [] };
  const options = org.registrations.filter(r => r.entity_id === entity.id && rule.types.includes(r.type))
    .map(r => ({ id: r.id, number: r.number, state: r.state || '', city: r.city || '', label: `${r.number}${r.state ? ` · ${r.state}` : ''}${r.city ? ` · ${r.city}` : ''}${r.status === 'inactive' ? ' (inactive)' : ''}`, inactive: r.status === 'inactive' }));
  return { rule, options };
}

// ── Notice ID ─────────────────────────────────────────────────────────────────────────────────────────────────────
function idCode(settings, deptId, subId) {
  const d = deptOf(settings, deptId);
  const s = subId ? subOf(settings, subId) : null;
  if (deptId === 'other' && settings.numbering.other_code === 'sub' && s && s.code) return s.code;
  return (d && d.code) || 'NTC';
}
/** DEVX/GST/2026-27/001 — company, department, FY of receipt, running serial (never reused, even after a delete) */
function nextNoticeNo(doc, settings, entity, deptId, subId, fy) {
  const code = idCode(settings, deptId, subId);
  const k = `${entity.id}|${code}|${fy}`;
  doc.counters = doc.counters || {};
  const pad = Math.min(6, Math.max(2, Number(settings.numbering.pad) || 3));
  const make = n => String(settings.numbering.pattern || '{CO}/{DEPT}/{FY}/{SEQ}').replace('{CO}', entity.short_code || 'CO').replace('{DEPT}', code).replace('{FY}', fy).replace('{SEQ}', String(n).padStart(pad, '0'));
  let n = (doc.counters[k] || 0) + 1;
  const used = new Set(doc.notices.map(x => x.notice_no));
  while (used.has(make(n))) n += 1;
  doc.counters[k] = n;
  return make(n);
}

// ── The notice form ───────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The notice form → { notice fields, warnings } or throws 400 with { errors } per field.
 * ctx: { org, settings, entityIds (the companies the user may use), userIds (module users), existing }
 */
function clean(body, ctx) {
  const b = body || {};
  const errors = {};
  const warnings = [];
  const R = reader(b, errors);
  const { org, settings, existing } = ctx;
  const n = {};
  n.entity_id = String(b.entity_id || '');
  const entity = org.entities.find(e => e.id === n.entity_id);
  if (!entity || !ctx.entityIds.includes(n.entity_id)) errors.entity_id = 'Choose the company';
  n.dept_id = String(b.dept_id || '');
  const dept = deptOf(settings, n.dept_id);
  if (!dept || (dept.active === false && !(existing && existing.dept_id === n.dept_id))) errors.dept_id = 'Choose the department';
  n.subdept_id = String(b.subdept_id || '');
  const subs = settings.masters.subdepts.filter(s => s.dept === n.dept_id && (s.active !== false || (existing && existing.subdept_id === s.id)));
  if (n.subdept_id && !subs.some(s => s.id === n.subdept_id)) errors.subdept_id = 'Choose the sub-department from the list';
  if (n.dept_id === 'other' && !n.subdept_id) errors.subdept_id = 'Choose the category of "Other" (Professional Tax, MCA / ROC …)';
  if (existing) {
    if (existing.entity_id !== n.entity_id) errors.entity_id = 'The company of a saved notice cannot change (it is part of the Notice ID) — archive this notice and add it again';
    if (existing.dept_id !== n.dept_id) errors.dept_id = 'The department of a saved notice cannot change (it is part of the Notice ID)';
    if (n.dept_id === 'other' && existing.subdept_id !== n.subdept_id && idCode(settings, 'other', existing.subdept_id) !== idCode(settings, 'other', n.subdept_id)) errors.subdept_id = 'This category has another Notice ID code — it cannot change on a saved notice';
  }
  // registration: chosen from Companies & GSTINs; typed only when the company has none of that kind
  const { rule, options } = regOptions(org, entity, settings, n.dept_id, n.subdept_id);
  n.reg_label = rule.label;
  n.reg_id = String(b.reg_id || '');
  const opt = options.find(o => o.id === n.reg_id);
  if (opt) { n.reg_number = opt.number; if (opt.inactive) warnings.push(`${rule.label} ${opt.number} is marked inactive in Companies & GSTINs`); }
  else {
    n.reg_id = '';
    n.reg_number = text(b.reg_number, 40).toUpperCase();
    if (options.length && n.reg_number && !options.some(o => norm(o.number) === norm(n.reg_number))) warnings.push(`${rule.label} ${n.reg_number} is not one of the company's registrations in Companies & GSTINs`);
    if (options.length === 1 && !n.reg_number) { n.reg_id = options[0].id; n.reg_number = options[0].number; }
    else if (options.length > 1 && !n.reg_number) errors.reg_id = `Choose the ${rule.label}`;
    else if (!options.length && rule.source !== 'free' && !n.reg_number) warnings.push(`No ${rule.label} is recorded for this company in Companies & GSTINs — type it on the notice`);
  }
  if (n.reg_number && !/^[A-Z0-9/\-. ]{2,40}$/.test(n.reg_number)) errors.reg_number = `${rule.label} may hold letters, numbers, / - . only`;
  const reg = n.reg_id ? org.registrations.find(r => r.id === n.reg_id) : null;
  const stRaw = text(b.state, 40) || (reg && reg.state) || '';
  const st = stRaw ? V.stateOf(stRaw) : null;
  if (stRaw && !st) errors.state = 'Choose the state from the list';
  n.state = st ? st.abbr : '';
  n.branch = text(b.branch, 120);
  const est = org.establishments.find(x => x.entity_id === n.entity_id && LN.nameKey(x.name) === LN.nameKey(n.branch));
  n.branch_id = est ? est.id : '';
  // periods
  n.fys = [...new Set((Array.isArray(b.fys) ? b.fys : String(b.fys || '').split(',')).map(x => String(x).trim()).filter(Boolean))].sort();
  if (!n.fys.length) errors.fys = 'Choose the financial year(s) the notice concerns';
  else if (n.fys.some(f => !U.validFy(f))) errors.fys = 'Financial years look like 2025-26';
  n.ays = [...new Set((Array.isArray(b.ays) ? b.ays : String(b.ays || '').split(',')).map(x => String(x).trim()).filter(Boolean))].sort();
  if (n.ays.some(f => !U.validFy(f))) errors.ays = 'Assessment years look like 2026-27';
  n.period_from = String(b.period_from || '').slice(0, 7);
  n.period_to = String(b.period_to || '').slice(0, 7);
  if (n.period_from && !YM_RE.test(n.period_from)) errors.period_from = 'Tax Period From is a month';
  if (n.period_to && !YM_RE.test(n.period_to)) errors.period_to = 'Tax Period To is a month';
  if (n.period_from && n.period_to && n.period_from > n.period_to) errors.period_to = 'Tax Period To is before Tax Period From';
  // the notice
  n.ref_no = R.text('ref_no', 'Notice Reference Number', 80, { required: true });
  n.din = text(b.din, 60).toUpperCase();
  if (n.din && !/^[A-Z0-9/\-.]{4,60}$/.test(n.din)) errors.din = 'DIN may hold letters, numbers, / - . only';
  n.arn = text(b.arn, 60).toUpperCase();
  n.type_id = String(b.type_id || '');
  const type = NM.byId(settings.masters.notice_types, n.type_id);
  if (!type || type.dept !== n.dept_id || (type.active === false && !(existing && existing.type_id === n.type_id))) errors.type_id = 'Choose the Notice Type';
  n.type_name = type ? type.name : '';
  n.form_no = text(b.form_no, 60) || (type && type.form_no) || '';
  n.act_id = String(b.act_id || '');
  const act = NM.byId(settings.masters.acts, n.act_id);
  if (n.act_id && !act) errors.act_id = 'Choose the Act from the list';
  n.act = act ? act.name : text(b.act, 160);
  n.section = text(b.section, 160);
  n.subject = R.text('subject', 'Subject of Notice', 300, { required: true, min: 3 });
  n.description = long(b.description, 8000);
  n.authority = text(b.authority, 160);
  n.officer_designation = text(b.officer_designation, 120);
  n.jurisdiction = text(b.jurisdiction, 160);
  n.officer_email = text(b.officer_email, 160);
  if (n.officer_email && !EMAIL_RE.test(n.officer_email)) errors.officer_email = 'Officer Email ID is not an email address';
  n.officer_phone = text(b.officer_phone, 20);
  if (n.officer_phone && !PHONE_RE.test(n.officer_phone)) errors.officer_phone = 'Officer Contact Number: digits, spaces, + - ( ) only';
  n.issue_date = R.date('issue_date', 'Notice Issue Date', { required: true });
  n.received_date = R.date('received_date', 'Notice Received Date', { required: true });
  n.reply_due = R.date('reply_due', 'Original Reply Due Date');
  n.internal_target = R.date('internal_target', 'Internal Target Date');
  if (n.issue_date && n.received_date && n.received_date < n.issue_date) errors.received_date = 'The notice cannot be received before it was issued';
  if (n.reply_due && n.issue_date && n.reply_due < n.issue_date) errors.reply_due = 'The reply cannot be due before the notice was issued';
  if (n.internal_target && n.reply_due && n.internal_target > n.reply_due) warnings.push('The Internal Target Date is after the Reply Due Date');
  if (n.received_date && ctx.today && n.received_date > ctx.today) errors.received_date = 'The Received Date cannot be in the future';
  n.mode = R.pick('mode', 'Mode of Receipt', MODES, { required: true });
  n.priority_id = String(b.priority_id || '');
  if (!NM.byId(settings.masters.priorities, n.priority_id)) errors.priority_id = 'Choose the Priority';
  n.risk_id = String(b.risk_id || '');
  if (n.risk_id && !NM.byId(settings.masters.risks, n.risk_id)) errors.risk_id = 'Choose the Risk Classification from the list';
  n.remarks = long(b.remarks, 2000);
  n.reply_required = b.reply_required === false || b.reply_required === 'no' ? false : true;
  // department-wise fields
  n.extra = {};
  const ex = b.extra || {};
  for (const [f, label, kind] of EXTRA_FIELDS[n.dept_id] || EXTRA_FIELDS.other) {
    const v = ex[f];
    if (Array.isArray(kind)) { if (v && !kind.includes(v)) errors[`extra.${f}`] = `${label}: choose from the list`; else n.extra[f] = v || ''; }
    else if (kind === 'int') { if (v === '' || v === undefined || v === null) n.extra[f] = null; else if (!/^\d{1,7}$/.test(String(v))) errors[`extra.${f}`] = `${label} is a whole number`; else n.extra[f] = Number(v); }
    else n.extra[f] = text(v, 120);
  }
  // demand
  n.demand_flag = DEMAND_FLAGS[b.demand_flag] ? b.demand_flag : '';
  if (!n.demand_flag) errors.demand_flag = 'Does this notice involve a financial demand? Choose Yes, No or Not Yet Quantified';
  n.demand = cleanDemand(b.demand, settings, dept, errors);
  if (n.demand_flag === 'yes' && !demandTotal(n.demand)) errors.demand = 'Enter the demand amounts, or choose "Not Yet Quantified"';
  if (n.demand_flag !== 'yes') n.demand = { format: n.demand.format, lines: [] };
  // responsibility
  n.people = cleanPeople(b.people || {}, ctx, errors, warnings);
  fail(errors);
  return { notice: n, warnings, regOption: opt || null };
}

/** The demand table → { format: 'gst' | 'other', lines: [{ head, igst, cgst, sgst, cess } | { head, amount }] } in paise */
function cleanDemand(raw, settings, dept, errors) {
  const format = dept && dept.demand_format === 'gst' ? 'gst' : 'other';
  const heads = settings.masters.demand_heads.filter(h => h.format === format);
  const src = (raw && Array.isArray(raw.lines)) ? raw.lines : [];
  const lines = [];
  for (const h of heads) {
    const got = src.find(x => x && x.head === h.id) || {};
    if (format === 'gst') {
      const line = { head: h.id };
      for (const [c] of NM.GST_COLS) {
        const v = LN.toPaise(got[c]);
        if (v === undefined) errors[`demand.${h.id}.${c}`] = `${h.name} (${c.toUpperCase()}) must be an amount`;
        line[c] = v || 0;
      }
      if (line.igst || line.cgst || line.sgst || line.cess) lines.push(line);
    } else {
      const v = LN.toPaise(got.amount);
      if (v === undefined) errors[`demand.${h.id}`] = `${h.name} must be an amount`;
      if (v) lines.push({ head: h.id, amount: v });
    }
  }
  return { format, lines };
}
const lineTotal = l => (l.amount !== undefined ? l.amount : (l.igst || 0) + (l.cgst || 0) + (l.sgst || 0) + (l.cess || 0));
const demandTotal = d => sum((d && d.lines) || [], lineTotal);

function cleanPeople(p, ctx, errors, warnings) {
  const ids = new Set(ctx.userIds || []);
  const one = (f, label) => { const v = String(p[f] || ''); if (v && !ids.has(v)) { errors[`people.${f}`] = `${label}: choose a user of this module`; return ''; } return v; };
  const out = {
    resp_dept: text(p.resp_dept, 80) || 'Accounts & Finance',
    assigned_to: one('assigned_to', 'Assigned To'),
    supporting: [...new Set((Array.isArray(p.supporting) ? p.supporting : []).map(String).filter(v => ids.has(v)))].slice(0, 20),
    reviewer: one('reviewer', 'Reviewer'),
    approver: one('approver', 'Final Approver'),
    consultant_yes: p.consultant_yes === true || p.consultant_yes === 'yes',
    consultant_id: '', consultant: { name: '', firm: '', phone: '', email: '', fees: null }, consultant_user_id: one('consultant_user_id', 'Consultant login'),
    remarks: long(p.remarks, 1000),
  };
  if (!out.assigned_to) errors['people.assigned_to'] = 'Assigned To is required';
  if (out.consultant_yes) {
    const c = p.consultant || {};
    const m = p.consultant_id ? NM.byId(ctx.settings.masters.consultants, String(p.consultant_id)) : null;
    out.consultant_id = m ? m.id : '';
    out.consultant = { name: text(c.name || (m && m.name), 120), firm: text(c.firm || (m && m.firm), 160), phone: text(c.phone || (m && m.phone), 20), email: text(c.email || (m && m.email), 160), fees: null };
    const fee = LN.toPaise(c.fees);
    if (fee === undefined) errors['people.consultant.fees'] = 'Professional Fees must be an amount'; else out.consultant.fees = fee;
    if (!out.consultant.name) errors['people.consultant.name'] = 'Consultant Name is required when a consultant is appointed';
    if (out.consultant.email && !EMAIL_RE.test(out.consultant.email)) errors['people.consultant.email'] = 'Consultant Email ID is not an email address';
    if (out.consultant.phone && !PHONE_RE.test(out.consultant.phone)) errors['people.consultant.phone'] = 'Consultant Contact Number: digits, spaces, + - ( ) only';
  } else out.consultant_user_id = '';
  if (out.reviewer && out.reviewer === out.assigned_to) warnings.push('The Reviewer is also the person assigned — they cannot review their own reply');
  if (out.approver && out.approver === out.assigned_to) warnings.push('The Final Approver is also the person assigned — they cannot approve their own reply');
  return out;
}

/** Possible duplicates: same company, department and registration, with the same reference number or DIN (any spacing / capitals) */
function duplicatesOf(notices, n, excludeId) {
  const ref = norm(n.ref_no), din = norm(n.din), reg = norm(n.reg_number);
  return notices.filter(x => x.id !== excludeId && !x.deleted && x.entity_id === n.entity_id && x.dept_id === n.dept_id && norm(x.reg_number) === reg
    && ((ref && norm(x.ref_no) === ref) || (din && norm(x.din) === din)))
    .map(x => ({ id: x.id, notice_no: x.notice_no, ref_no: x.ref_no, din: x.din, received_date: x.received_date, why: ref && norm(x.ref_no) === ref ? 'same Notice Reference Number' : 'same DIN' }));
}

// ── Proceedings: the sub-records ──────────────────────────────────────────────────────────────────────────────────
const stamp = (rec, actor, now = U.nowIso()) => Object.assign(rec, { modified_by: actor.name, modified_by_id: NM.meId(actor), modified_at: now });
const created = (actor, now = U.nowIso()) => ({ created_by: actor.name, created_by_id: NM.meId(actor), created_at: now });
const nextNo = list => (list || []).reduce((m, x) => Math.max(m, x.no || 0), 0) + 1;
function cap(list, what) { if ((list || []).length >= MAX_SUB) throw U.httpError(400, `At most ${MAX_SUB} ${what} per notice`); }

function cleanReply(b, n, prev) {
  const errors = {};
  const R = reader(b, errors);
  const out = {};
  out.against = String(b.against || (prev && prev.against) || 'notice');
  const okAgainst = out.against === 'notice' || out.against === 'other' || /^(hearing|order|appeal):[A-Za-z0-9]+$/.test(out.against);
  if (!okAgainst) errors.against = 'Choose what the reply answers';
  else if (out.against.includes(':')) { const [k, id] = out.against.split(':'); const list = { hearing: n.hearings, order: n.orders, appeal: n.appeals }[k] || []; if (!list.some(x => x.id === id)) errors.against = 'That hearing / order / appeal is not on this notice'; }
  out.type = R.pick('type', 'Reply Type', REPLY_TYPES, { required: true });
  out.due_date = R.date('due_date', 'Reply Due Date');
  if (out.against !== 'notice' && !out.due_date) errors.due_date = 'Reply Due Date is required (the notice\'s own reply follows the notice\'s due date)';
  out.remarks = long(b.remarks, 2000);
  fail(errors);
  return out;
}
function cleanSubmission(b, n, reply, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = { submitted_date: R.date('submitted_date', 'Actual Submission Date', { required: true }), mode: R.pick('mode', 'Submission Mode', SUBMISSION_MODES, { required: true }),
    ack_no: R.text('ack_no', 'Acknowledgement Number', 80), arn: text(b.arn, 80).toUpperCase(), remarks: long(b.remarks, 2000) };
  if (out.submitted_date && today && out.submitted_date > today) errors.submitted_date = 'The submission date cannot be in the future';
  if (out.submitted_date && n.issue_date && out.submitted_date < n.issue_date) errors.submitted_date = 'The reply cannot be submitted before the notice was issued';
  if (reply.approval_date && out.submitted_date && out.submitted_date < reply.approval_date) errors.submitted_date = 'The reply was submitted before it was approved — check the dates';
  fail(errors);
  return out;
}
function cleanExtension(b, n, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = {};
  out.against = String(b.against || 'notice');
  if (out.against !== 'notice' && !(/^reply:/.test(out.against) && n.replies.some(x => `reply:${x.id}` === out.against))) errors.against = 'Choose the notice or one of its replies';
  const reply = out.against.startsWith('reply:') ? n.replies.find(x => `reply:${x.id}` === out.against) : null;
  out.original_due = reply ? reply.due_date : n.reply_due;
  if (!out.original_due) errors.against = 'This has no reply due date to extend — enter the due date first';
  out.request_date = R.date('request_date', 'Extension Request Date', { required: true });
  out.requested_date = R.date('requested_date', 'Requested Extended Date', { required: true });
  out.reason = R.text('reason', 'Reason for Extension', 1000, { required: true, min: 5 });
  if (out.request_date && today && out.request_date > today) errors.request_date = 'The request date cannot be in the future';
  const cur = effectiveDue(n, out.against, today);
  if (out.requested_date && cur && out.requested_date <= cur) errors.requested_date = `The requested date must be after the current due date (${dmy(cur)})`;
  fail(errors);
  return out;
}
function decideExtension(x, b, today) {
  const errors = {};
  const R = reader(b, errors);
  const status = R.pick('status', 'Extension Status', Object.keys(EXT_STATUSES), { required: true });
  if (status === 'requested') errors.status = 'Choose Approved, Rejected or Withdrawn';
  const out = { status, decided_on: R.date('decided_on', 'Decision date', { required: true }), approval_ref: text(b.approval_ref, 80), remarks: long(b.remarks, 1000) };
  if (status === 'approved') {
    out.approved_date = R.date('approved_date', 'Approved Extended Date', { required: true });
    if (out.approved_date && out.approved_date <= x.original_due) errors.approved_date = 'The approved date must be after the original due date';
  }
  if (out.decided_on && x.request_date && out.decided_on < x.request_date) errors.decided_on = 'The decision cannot come before the request';
  if (out.decided_on && today && out.decided_on > today) errors.decided_on = 'The decision date cannot be in the future';
  fail(errors);
  return out;
}
function cleanHearing(b, n) {
  const errors = {};
  const R = reader(b, errors);
  const out = {
    date: R.date('date', 'Hearing Date', { required: true }), time: String(b.time || '').slice(0, 5), mode: R.pick('mode', 'Hearing Mode', HEARING_MODES, { required: true }),
    location: text(b.location, 300), link: text(b.link, 500), officer: text(b.officer, 120), attendee: text(b.attendee, 160), consultant: text(b.consultant, 160),
    docs_required: long(b.docs_required, 2000), status: R.pick('status', 'Hearing Status', HEARING_STATUSES, { required: true }), proceedings: long(b.proceedings, 6000), outcome: long(b.outcome, 3000),
    next_date: R.date('next_date', 'Next Hearing Date'), next_time: String(b.next_time || '').slice(0, 5), next_action: text(b.next_action, 300), next_action_due: R.date('next_action_due', 'Next Action Due Date'),
    next_action_done: b.next_action_done === true,
  };
  if (out.time && !TIME_RE.test(out.time)) errors.time = 'Hearing Time is HH:MM (24 hours)';
  if (out.next_time && !TIME_RE.test(out.next_time)) errors.next_time = 'Time is HH:MM (24 hours)';
  if (out.link && !/^https:\/\//i.test(out.link)) errors.link = 'The meeting link must start with https://';
  if (out.date && n.issue_date && out.date < n.issue_date) errors.date = 'The hearing cannot be before the notice was issued';
  if (out.next_date && out.date && out.next_date <= out.date) errors.next_date = 'The next hearing must be after this one';
  if (['Adjourned', 'Rescheduled'].includes(out.status) && !out.next_date) errors.next_date = `A hearing ${out.status.toLowerCase()} needs the Next Hearing Date`;
  if (out.next_action && !out.next_action_due) errors.next_action_due = 'Give the Next Action Due Date';
  fail(errors);
  return out;
}
function cleanOrder(b, n) {
  const errors = {};
  const R = reader(b, errors);
  const out = {
    order_no: R.text('order_no', 'Order Number', 80, { required: true }), order_date: R.date('order_date', 'Order Date', { required: true }), received_date: R.date('received_date', 'Order Received Date'),
    type: R.pick('type', 'Order Type', ORDER_TYPES, { required: true }), authority: text(b.authority, 160), summary: long(b.summary, 6000),
    dropped_paise: R.money('dropped', 'Demand Dropped') || 0, additional_paise: R.money('additional', 'Additional Demand') || 0,
    payment_due: R.date('payment_due', 'Payment Due Date'), appeal_due: R.date('appeal_due', 'Appeal Due Date'),
    intends_appeal: ['yes', 'no', 'undecided'].includes(b.intends_appeal) ? b.intends_appeal : 'undecided', remarks: long(b.remarks, 2000), confirmed_typed: null,
  };
  // the user may type the Confirmed Demand instead: what was dropped / added follows from it (against the demand before this order)
  if (b.confirmed !== undefined && b.confirmed !== '' && b.confirmed !== null && b.use_confirmed) {
    const c = LN.toPaise(b.confirmed);
    if (c === undefined || c === null) errors.confirmed = 'Confirmed Demand must be an amount';
    else { out.confirmed_typed = c; out.dropped_paise = 0; out.additional_paise = 0; }
  }
  if (out.order_date && n.issue_date && out.order_date < n.issue_date) errors.order_date = 'The order cannot be dated before the notice';
  if (out.received_date && out.order_date && out.received_date < out.order_date) errors.received_date = 'The order cannot be received before its date';
  if (out.appeal_due && out.order_date && out.appeal_due < out.order_date) errors.appeal_due = 'The appeal cannot be due before the order date';
  if (out.payment_due && out.order_date && out.payment_due < out.order_date) errors.payment_due = 'Payment cannot be due before the order date';
  fail(errors);
  return out;
}
function cleanAppeal(b, n, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = {
    order_id: String(b.order_id || ''), level: R.text('level', 'Appeal Level', 160, { required: true }), authority: text(b.authority, 160), ref_no: text(b.ref_no, 80),
    due_date: R.date('due_date', 'Appeal Due Date'), filing_date: R.date('filing_date', 'Appeal Filing Date'), disputed_paise: R.money('disputed', 'Amount Disputed'),
    predeposit_required_paise: R.money('predeposit_required', 'Pre-deposit Required'), stay_status: R.pick('stay_status', 'Stay Application Status', STAY_STATUSES) || 'Not applied',
    stay_amount_paise: R.money('stay_amount', 'Stay Granted Amount'), status: R.pick('status', 'Appeal Status', APPEAL_STATUSES, { required: true }),
    consultant: text(b.consultant, 200), grounds: long(b.grounds, 8000), ack_no: text(b.ack_no, 80), hearing_details: long(b.hearing_details, 3000),
    outcome: R.pick('outcome', 'Final Outcome', APPEAL_OUTCOMES), outcome_date: R.date('outcome_date', 'Outcome Date'), relief_paise: R.money('relief', 'Relief granted (demand dropped)') || 0, remarks: long(b.remarks, 2000),
  };
  if (out.order_id && !n.orders.some(o => o.id === out.order_id)) errors.order_id = 'Choose one of this notice\'s orders';
  if (['Filed', 'Hearing Scheduled', 'Decided'].includes(out.status) && !out.filing_date) errors.filing_date = 'An appeal that is filed needs its Filing Date';
  if (out.filing_date && today && out.filing_date > today) errors.filing_date = 'The filing date cannot be in the future';
  if (out.status === 'Decided' && (!out.outcome || !out.outcome_date)) errors.outcome = 'A decided appeal needs its Final Outcome and Outcome Date';
  if (out.outcome && !out.outcome_date) errors.outcome_date = 'Give the Outcome Date';
  if (out.outcome_date && out.filing_date && out.outcome_date < out.filing_date) errors.outcome_date = 'The outcome cannot come before the filing';
  if (out.relief_paise && !['Allowed', 'Partly allowed'].includes(out.outcome)) errors.relief = 'Relief is recorded with an outcome of Allowed or Partly allowed';
  if (['Granted', 'Partly granted'].includes(out.stay_status) && !out.stay_amount_paise) errors.stay_amount = 'Give the amount stayed';
  fail(errors);
  return out;
}
function cleanPayment(b, n, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = {
    date: R.date('date', 'Payment Date', { required: true }), amount_paise: R.money('amount', 'Payment Amount', { required: true }), type: R.pick('type', 'Payment Type', Object.keys(PAYMENT_TYPES), { required: true }),
    appeal_id: String(b.appeal_id || ''), bank: text(b.bank, 160), challan_no: text(b.challan_no, 60), cin_utr: text(b.cin_utr, 60).toUpperCase(), reference: text(b.reference, 120),
    remarks: long(b.remarks, 1000), zoho_ref: text(b.zoho_ref, 120),
  };
  if (out.amount_paise === 0) errors.amount = 'The amount must be more than zero';
  if (out.date && today && out.date > today) errors.date = 'The payment date cannot be in the future';
  if (out.appeal_id && !n.appeals.some(a => a.id === out.appeal_id)) errors.appeal_id = 'Choose one of this notice\'s appeals';
  if (out.type === 'predeposit' && !out.appeal_id && n.appeals.length) errors.appeal_id = 'Choose the appeal this pre-deposit is for';
  if (PAYMENT_TYPES[out.type] && PAYMENT_TYPES[out.type].cash && out.type !== 'other' && !out.challan_no && !out.cin_utr && !out.reference) errors.challan_no = 'Give the Challan Number, CIN / UTR or a payment reference';
  fail(errors);
  return out;
}

// ── Demand engine ─────────────────────────────────────────────────────────────────────────────────────────────────
const live = p => !p.reversed;
/**
 * Demand of a notice as on a date (all amounts in paise) — see the rules at the top. Orders and appellate relief apply in date order.
 * → { original, additional, dropped, raised, current, paid_against, refund_adjusted, predeposit, predeposit_adjusted, predeposit_open, cash_paid,
 *     applied, outstanding, excess, stay, accepted, disputed, provision, estimated, contingent, quantified, steps: [{ date, what, base, dropped, additional, after }] }
 */
function demandOf(n, asOf) {
  const on = d => !asOf || (d && d <= asOf);
  const quantified = n.demand_flag === 'yes';
  const origDate = n.issue_date || n.received_date;
  const original = quantified && (!asOf || on(origDate)) ? demandTotal(n.demand) : 0;
  const events = [
    ...(n.orders || []).filter(o => on(o.order_date)).map(o => ({ date: o.order_date, k: 0, no: o.no, o })),
    ...(n.appeals || []).filter(a => a.relief_paise > 0 && a.outcome_date && on(a.outcome_date)).map(a => ({ date: a.outcome_date, k: 1, no: a.no, a })),
  ].sort((x, y) => x.date.localeCompare(y.date) || x.k - y.k || x.no - y.no);
  let current = original, dropped = 0, additional = 0;
  const steps = [];
  for (const e of events) {
    const base = current;
    if (e.o) {
      let drop = Math.min(e.o.dropped_paise || 0, base), add = e.o.additional_paise || 0;
      if (e.o.confirmed_typed !== undefined && e.o.confirmed_typed !== null) { const c = e.o.confirmed_typed; drop = c < base ? base - c : 0; add = c > base ? c - base : 0; }
      current = base - drop + add; dropped += drop; additional += add;
      steps.push({ date: e.date, what: `Order ${e.o.order_no}`, ref: `order:${e.o.id}`, base, dropped: drop, additional: add, after: current });
    } else {
      const drop = Math.min(e.a.relief_paise, current);
      current -= drop; dropped += drop;
      steps.push({ date: e.date, what: `Appeal (${e.a.level}) — ${e.a.outcome}`, ref: `appeal:${e.a.id}`, base, dropped: drop, additional: 0, after: current });
    }
  }
  const pays = (n.payments || []).filter(p => live(p) && on(p.date));
  const of = t => sum(pays.filter(p => p.type === t), p => p.amount_paise);
  const paid_against = of('against_demand') + of('under_protest') + of('voluntary');
  const refund_adjusted = of('refund_adjustment');
  const predeposit = of('predeposit');
  const predeposit_adjusted = sum(pays.filter(p => p.type === 'predeposit'), p => sum((p.adjusted || []).filter(a => !a.reversed && on(a.date)), a => a.amount_paise));
  const cash_paid = sum(pays.filter(p => PAYMENT_TYPES[p.type] && PAYMENT_TYPES[p.type].cash), p => p.amount_paise);
  const applied = paid_against + refund_adjusted + predeposit_adjusted;
  const ex = exposureOn(n, asOf);
  const stay = sum((n.appeals || []).filter(a => ['Granted', 'Partly granted'].includes(a.stay_status) && (!asOf || on(a.filing_date || a.due_date))), a => a.stay_amount_paise || 0);
  return {
    quantified, flag: n.demand_flag, original, additional, dropped, raised: original + additional, current, paid_against, refund_adjusted, predeposit, predeposit_adjusted,
    predeposit_open: predeposit - predeposit_adjusted, cash_paid, applied, outstanding: Math.max(0, current - applied), excess: Math.max(0, applied - current), stay,
    accepted: ex.accepted, disputed: ex.accepted === null ? null : Math.max(0, current - ex.accepted), provision: ex.provision, estimated: ex.estimated, contingent: ex.contingent, exposure_date: ex.date, remarks: ex.remarks, steps,
  };
}
const EXPOSURE_FIELDS = [['accepted', 'Demand Accepted'], ['provision', 'Provision Created in Books'], ['estimated', 'Estimated Financial Exposure'], ['contingent', 'Contingent Liability Amount']];
/** The financial exposure in force on a date (each save is dated; the latest dated on or before the date counts) */
function exposureOn(n, asOf) {
  const list = (n.exposure || []).filter(x => !asOf || x.date <= asOf).sort((a, b) => a.date.localeCompare(b.date) || String(a.at).localeCompare(String(b.at)));
  const x = list[list.length - 1];
  return x ? { accepted: x.accepted, provision: x.provision, estimated: x.estimated, contingent: x.contingent, remarks: x.remarks || '', date: x.date } : { accepted: null, provision: null, estimated: null, contingent: null, remarks: '', date: '' };
}
function cleanExposure(b, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = { date: R.date('date', 'Effective date', { required: true }) || today, remarks: long(b.remarks, 2000) };
  for (const [f, label] of EXPOSURE_FIELDS) out[f] = R.money(f, label);
  if (out.date && today && out.date > today) errors.date = 'The effective date cannot be in the future';
  fail(errors);
  return out;
}
/** A pre-deposit formally adjusted against the demand (on the adjustment date it starts reducing the outstanding demand) */
function cleanAdjust(b, p, today) {
  const errors = {};
  const R = reader(b, errors);
  const out = { date: R.date('date', 'Adjustment date', { required: true }), amount_paise: R.money('amount', 'Amount adjusted', { required: true }), note: long(b.note, 500) };
  const left = p.amount_paise - sum((p.adjusted || []).filter(a => !a.reversed), a => a.amount_paise);
  if (out.amount_paise !== null && out.amount_paise > left) errors.amount = `Only ${inr(left)} of this pre-deposit is not adjusted yet`;
  if (out.amount_paise === 0) errors.amount = 'The amount must be more than zero';
  if (out.date && out.date < p.date) errors.date = 'The adjustment cannot be before the pre-deposit was paid';
  if (out.date && today && out.date > today) errors.date = 'The adjustment date cannot be in the future';
  fail(errors);
  return out;
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Closed on a date? (the last close / reopen dated on or before it decides) */
function closedOn(n, asOf) {
  const ev = (n.lifecycle || []).filter(e => !asOf || e.date <= asOf).sort((a, b) => a.date.localeCompare(b.date) || String(a.at).localeCompare(String(b.at)));
  const last = ev[ev.length - 1];
  return last && last.type === 'closed' ? last : null;
}
const existsOn = (n, asOf) => !asOf || String(n.received_date || n.issue_date || String(n.created_at).slice(0, 10)) <= asOf;
/** The case status on a date (status changes are dated) */
function statusOn(n, asOf) {
  if (!asOf) return n.status;
  const log = (n.status_log || []).filter(s => s.date <= asOf);
  return log.length ? log[log.length - 1].to : NM.SYSTEM_STATUS.new;
}
const AUTO = { reply_prep: 'reply_prep', in_review: 'pending_approval', approved: 'approved', submitted: 'reply_submitted', ext_requested: 'ext_requested', ext_granted: 'ext_granted',
  hearing: 'hearing', order: 'order', payment_pending: 'payment_pending', appeal_prep: 'appeal_prep', appeal_filed: 'appeal_filed', stay: 'stay' };
/**
 * Moves the case status forward after an event (a reply submitted, a hearing scheduled …) — only forward in the status order, never out of
 * Closed, and only to statuses still active in the master. → the change or null
 */
function autoStatus(n, event, settings, actor, date) {
  const to = AUTO[event];
  const list = settings.masters.statuses;
  const target = NM.byId(list, to);
  const cur = NM.byId(list, n.status);
  if (!target || target.active === false || n.status === to) return null;
  if (cur && cur.stage === 'closed') return null;
  if (cur && !['new', 'reopened'].includes(cur.stage) && (target.order || 0) <= (cur.order || 0)) return null;
  return setStatus(n, to, actor, { date, reason: 'Moved automatically', auto: true });
}
function setStatus(n, to, actor, { date, reason, auto } = {}) {
  const from = n.status;
  n.status = to;
  n.status_log = [...(n.status_log || []), { at: U.nowIso(), date: date || U.todayIST(), from, to, by: actor.name, by_id: NM.meId(actor), reason: reason || '', auto: !!auto }];
  return { from, to };
}

// ── Due dates and pending actions ─────────────────────────────────────────────────────────────────────────────────
/** Effective due date of the notice's reply ('notice') or of one reply ('reply:<id>'): the latest extension approved by the date, else the original */
function effectiveDue(n, against, asOf) {
  const reply = against && against.startsWith('reply:') ? (n.replies || []).find(r => `reply:${r.id}` === against) : null;
  const original = reply ? reply.due_date : n.reply_due;
  const ok = (n.extensions || []).filter(x => x.against === against && x.status === 'approved' && x.approved_date && (!asOf || (x.decided_on || '') <= asOf))
    .sort((a, b) => String(a.decided_on).localeCompare(String(b.decided_on)) || String(a.at || a.created_at).localeCompare(String(b.at || b.created_at)));
  return ok.length ? ok[ok.length - 1].approved_date : original || '';
}
const submittedBy = (r, asOf) => r.state === 'submitted' && r.submitted_date && (!asOf || r.submitted_date <= asOf);
const doneBy = (r, asOf) => submittedBy(r, asOf) || (r.state === 'not_required' && (!asOf || String(r.modified_at || r.created_at).slice(0, 10) <= asOf));
const createdBy = (x, asOf) => !asOf || istDate(x.created_at || U.nowIso()) <= asOf;
/** How urgent a date is: overdue | soon (today – 3 days) | week (4–7 days) | upcoming */
function urgency(days) { return days < 0 ? 'overdue' : days <= 3 ? 'soon' : days <= 7 ? 'week' : 'upcoming'; }

/**
 * The open actions of a notice on a date: replies (the notice's own and later ones), the internal target, hearings, follow-ups,
 * payment and appeal deadlines, internal approvals and (given `tasks`) internal tasks with deadlines.
 * → [{ key, kind, label, due, days, urgency, ref }] most urgent first. A closed or archived notice has none.
 */
function pendingActions(n, { asOf, tasks = [], historical = false } = {}) {
  const today = asOf;
  if (!existsOn(n, asOf) || closedOn(n, asOf) || n.archived) return [];
  const out = [];
  const push = (kind, key, label, due, ref) => { if (!due) return; const days = U.daysBetween(today, due); out.push({ key, kind, label, due, days, urgency: urgency(days), ref }); };
  const replies = (n.replies || []).filter(r => createdBy(r, asOf) || submittedBy(r, asOf));
  const own = replies.filter(r => r.against === 'notice');
  const ownDone = own.some(r => doneBy(r, asOf));
  if (n.reply_required !== false && n.reply_due && !ownDone) {
    const due = effectiveDue(n, 'notice', asOf);
    push('reply', 'reply:notice', `Reply to notice${due !== n.reply_due ? ' (extended)' : ''}`, due, own[0] ? `reply:${own[0].id}` : 'notice');
    if (n.internal_target) push('target', 'target', 'Internal target date', n.internal_target, 'notice');
  }
  for (const r of replies.filter(x => x.against !== 'notice' && !doneBy(x, asOf))) push('reply', `reply:${r.id}`, `Reply #${r.no} — ${r.type}`, effectiveDue(n, `reply:${r.id}`, asOf), `reply:${r.id}`);
  for (const r of replies.filter(x => x.state === 'in_review' && !historical)) push('approval', `approval:${r.id}`, `Approve reply #${r.no}`, r.against === 'notice' ? effectiveDue(n, 'notice', asOf) : effectiveDue(n, `reply:${r.id}`, asOf), `reply:${r.id}`);
  for (const h of (n.hearings || []).filter(x => createdBy(x, asOf) || (x.date && x.date <= (asOf || '9999')))) {
    const scheduled = h.status === 'Scheduled' || (historical && h.date >= asOf && h.status !== 'Cancelled' && createdBy(h, asOf));
    if (scheduled) push('hearing', `hearing:${h.id}`, `Hearing #${h.no}${h.time ? ` at ${h.time}` : ''}${h.mode ? ` (${h.mode})` : ''}`, h.date, `hearing:${h.id}`);
    if (h.next_action && h.next_action_due && !h.next_action_done) push('follow_up', `follow:${h.id}`, `After hearing #${h.no}: ${h.next_action}`, h.next_action_due, `hearing:${h.id}`);
  }
  const d = demandOf(n, asOf);
  const orders = (n.orders || []).filter(o => !asOf || o.order_date <= asOf).sort((a, b) => a.order_date.localeCompare(b.order_date) || a.no - b.no);
  const lastPay = [...orders].reverse().find(o => o.payment_due);
  if (lastPay && d.outstanding > 0) push('payment', `payment:${lastPay.id}`, `Pay demand ${inr(d.outstanding)} (order ${lastPay.order_no})`, lastPay.payment_due, `order:${lastPay.id}`);
  for (const o of orders.filter(x => x.appeal_due && x.intends_appeal !== 'no')) {
    const filed = (n.appeals || []).some(a => a.order_id === o.id && a.filing_date && (!asOf || a.filing_date <= asOf));
    if (!filed) push('appeal', `appeal-order:${o.id}`, `Appeal against order ${o.order_no}${o.intends_appeal === 'undecided' ? ' (decision pending)' : ''}`, o.appeal_due, `order:${o.id}`);
  }
  for (const a of (n.appeals || []).filter(x => !x.order_id && x.due_date && !(x.filing_date && (!asOf || x.filing_date <= asOf)) && x.status !== 'Withdrawn')) push('appeal', `appeal:${a.id}`, `File appeal — ${a.level}`, a.due_date, `appeal:${a.id}`);
  for (const t of tasks.filter(x => x.notice_id === n.id && x.due_date && x.status !== 'done' && x.status !== 'cancelled' && createdBy(x, asOf))) {
    push(t.kind === 'documents' ? 'documents' : t.kind === 'follow_up' ? 'follow_up' : 'task', `task:${t.id}`, `${TASK_KINDS[t.kind] || 'Task'}: ${t.title}`, t.due_date, `task:${t.id}`);
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.label.localeCompare(b.label));
}

const REPLY_SUMMARY = ['Not required', 'Not started', 'Draft', 'Returned', 'In review', 'Approved', 'Submitted'];
/** Reply / hearing / payment / appeal status of a notice (tracked separately from the case status) */
function trackOf(n, asOf, d, actions) {
  const own = (n.replies || []).filter(r => r.against === 'notice');
  const all = n.replies || [];
  let reply;
  if (n.reply_required === false && !all.length) reply = 'Not required';
  else if (all.length && all.every(r => doneBy(r, asOf)) && (n.reply_required === false || own.some(r => doneBy(r, asOf)))) reply = all.some(r => submittedBy(r, asOf)) ? 'Submitted' : 'Not required';
  else if (all.some(r => r.state === 'approved')) reply = 'Approved';
  else if (all.some(r => r.state === 'in_review')) reply = 'In review';
  else if (all.some(r => r.state === 'returned')) reply = 'Returned';
  else if (all.some(r => r.state === 'draft')) reply = 'Draft';
  else reply = 'Not started';
  if (actions.some(a => a.kind === 'reply' && a.days < 0)) reply = `${reply} · overdue`;
  const hs = (n.hearings || []).filter(h => !asOf || h.date <= asOf || h.status === 'Scheduled');
  const next = hs.filter(h => h.status === 'Scheduled' && (!asOf || h.date >= asOf)).sort((a, b) => a.date.localeCompare(b.date))[0];
  const hearing = next ? `Scheduled ${dmy(next.date)}` : hs.length ? `${hs.sort((a, b) => a.date.localeCompare(b.date))[hs.length - 1].status}` : 'None';
  const payment = !d.quantified && !d.additional ? (n.demand_flag === 'unquantified' ? 'Not quantified' : 'No demand') : d.current === 0 ? 'No demand left' : d.outstanding === 0 ? (d.excess ? 'Paid (excess)' : 'Paid') : d.applied > 0 ? 'Partly paid' : 'Unpaid';
  const ap = (n.appeals || []).filter(a => !asOf || (a.filing_date || a.due_date || '') <= asOf || a.status === 'Under Preparation');
  const lastAp = ap.sort((a, b) => (a.no || 0) - (b.no || 0))[ap.length - 1];
  const appeal = lastAp ? `${lastAp.status}${lastAp.outcome ? ` — ${lastAp.outcome}` : ''}` : actions.some(a => a.kind === 'appeal') ? 'Appeal due' : 'None';
  return { reply, hearing, payment: d.stay && d.outstanding ? `${payment} · stay ${inr(d.stay)}` : payment, appeal, next_hearing: next ? next.date : '' };
}

/**
 * Everything the screens and reports need about one notice, worked out for a date (today, or a past reporting date).
 * ctx: { settings, today, asOf (default today), tasks, names: { entity, user } }
 */
function derive(n, ctx) {
  const asOf = ctx.asOf || ctx.today;
  const historical = !!ctx.asOf && ctx.asOf < ctx.today;
  const s = ctx.settings;
  const closed = closedOn(n, asOf);
  const exists = existsOn(n, asOf);
  const status = statusOn(n, historical ? asOf : null) || n.status;
  const st = NM.byId(s.masters.statuses, status);
  const actions = pendingActions(n, { asOf, tasks: ctx.tasks || [], historical });
  const d = demandOf(n, asOf);
  const track = trackOf(n, asOf, d, actions);
  const replyActs = actions.filter(a => a.kind === 'reply');
  const nextReply = replyActs[0] || null;
  const open = exists && !closed;
  const flags = {
    exists, open, closed: !!closed && exists, archived: !!n.archived, new: open && status === NM.SYSTEM_STATUS.new,
    overdue_reply: replyActs.some(a => a.days < 0), due_today: replyActs.some(a => a.days === 0), due_7: replyActs.some(a => a.days >= 1 && a.days <= 7),
    hearing_upcoming: actions.some(a => a.kind === 'hearing' && a.days >= 0), pending_approval: actions.some(a => a.kind === 'approval'),
    reply_filed: open && (n.replies || []).some(r => submittedBy(r, asOf)) && !replyActs.length,
    has_demand: d.raised > 0, outstanding: d.outstanding > 0, paid: d.cash_paid > 0, dropped: d.dropped > 0, overdue_any: actions.some(a => a.days < 0),
    reopened: (n.lifecycle || []).some(e => e.type === 'reopened' && e.date <= asOf),
  };
  const ageDays = exists ? U.daysBetween(n.received_date || n.issue_date, asOf) : null;
  return { status, status_name: st ? st.name : status, stage: closed ? 'closed' : st ? st.stage : 'open', actions, next_reply: nextReply, demand: d, track, flags, age_days: ageDays,
    closed_on: closed ? closed.date : '', urgency: !open ? 'closed' : actions[0] ? actions[0].urgency : 'none' };
}

/** One register row (dates as ISO; amounts in rupees) */
function rowOf(n, x, names) {
  const R = p => (p === null || p === undefined ? null : p / 100);
  return {
    id: n.id, notice_no: n.notice_no, entity_id: n.entity_id, company: names.entity[n.entity_id] || '', company_name: names.entityLong[n.entity_id] || '', dept_id: n.dept_id, dept: names.dept[n.dept_id] || n.dept_id,
    subdept_id: n.subdept_id, subdept: names.sub[n.subdept_id] || '', state: n.state, branch: n.branch, reg_label: n.reg_label, reg_number: n.reg_number, reg_id: n.reg_id, ref_no: n.ref_no, din: n.din,
    type_id: n.type_id, type: n.type_name, form_no: n.form_no, act: n.act, section: n.section, subject: n.subject, fys: n.fys, ays: n.ays, issue_date: n.issue_date, received_date: n.received_date,
    reply_due: x.next_reply ? x.next_reply.due : '', reply_days: x.next_reply ? x.next_reply.days : null, original_due: n.reply_due, internal_target: n.internal_target,
    next_hearing: x.track.next_hearing, demand: R(x.demand.raised), current_demand: R(x.demand.current), paid: R(x.demand.cash_paid), outstanding: R(x.demand.outstanding), dropped: R(x.demand.dropped),
    predeposit_open: R(x.demand.predeposit_open), provision: R(x.demand.provision), contingent: R(x.demand.contingent), estimated: R(x.demand.estimated), demand_flag: n.demand_flag,
    assigned_to: n.people.assigned_to, assigned_name: names.user(n.people.assigned_to), reviewer: n.people.reviewer, approver: n.people.approver, supporting: n.people.supporting,
    consultant: n.people.consultant_yes ? n.people.consultant.name : '', consultant_firm: n.people.consultant_yes ? n.people.consultant.firm : '', consultant_user_id: n.people.consultant_user_id,
    priority_id: n.priority_id, priority: names.priority[n.priority_id] || '', risk_id: n.risk_id, risk: names.risk[n.risk_id] || '', mode: n.mode,
    status: x.status, status_name: x.status_name, stage: x.stage, track: x.track, flags: x.flags, actions: x.actions, urgency: x.urgency, age_days: x.age_days, closed_on: x.closed_on,
    archived: !!n.archived, sample: !!n.sample, created_at: n.created_at, modified_at: n.modified_at, modified_by: n.modified_by, rev: n.rev,
    counts: { replies: (n.replies || []).length, extensions: (n.extensions || []).length, hearings: (n.hearings || []).length, orders: (n.orders || []).length, appeals: (n.appeals || []).length, payments: (n.payments || []).filter(live).length },
  };
}

// ── History ───────────────────────────────────────────────────────────────────────────────────────────────────────
const SNAP = [
  ['state', 'State'], ['branch', 'Branch'], ['reg_number', 'Registration Number'], ['fys', 'Financial Year'], ['ays', 'Assessment Year'], ['period_from', 'Tax Period From'], ['period_to', 'Tax Period To'],
  ['ref_no', 'Notice Reference Number'], ['din', 'DIN'], ['arn', 'ARN / RFN'], ['type_name', 'Notice Type'], ['form_no', 'Notice Form Number'], ['act', 'Applicable Act'], ['section', 'Section / Rule'],
  ['subject', 'Subject'], ['description', 'Description'], ['authority', 'Issuing Authority'], ['officer_designation', 'Designation of Officer'], ['jurisdiction', 'Jurisdiction'], ['officer_email', 'Officer Email ID'],
  ['officer_phone', 'Officer Contact Number'], ['issue_date', 'Notice Issue Date', 'due'], ['received_date', 'Notice Received Date', 'due'], ['reply_due', 'Original Reply Due Date', 'due'], ['internal_target', 'Internal Target Date', 'due'],
  ['mode', 'Mode of Receipt'], ['priority_id', 'Priority'], ['risk_id', 'Risk Classification'], ['remarks', 'Remarks'], ['reply_required', 'Reply required'], ['demand_flag', 'Financial demand', 'financial'],
  ['demand_total', 'Demand amount', 'financial'], ['people.assigned_to', 'Assigned To', 'assignment'], ['people.reviewer', 'Reviewer', 'assignment'], ['people.approver', 'Final Approver', 'assignment'],
  ['people.supporting', 'Supporting Team', 'assignment'], ['people.consultant', 'External Consultant', 'assignment'], ['people.resp_dept', 'Responsible Department'], ['extra', 'Department fields'],
];
function snapshot(n, label) {
  const out = {};
  for (const [f] of SNAP) {
    let v;
    if (f === 'demand_total') v = n.demand_flag === 'yes' ? inr(demandTotal(n.demand)) : '';
    else if (f === 'people.consultant') v = n.people.consultant_yes ? [n.people.consultant.name, n.people.consultant.firm].filter(Boolean).join(', ') : 'No';
    else if (f.startsWith('people.')) { const k = f.slice(7); v = n.people[k]; v = Array.isArray(v) ? v.map(label).join(', ') : ['assigned_to', 'reviewer', 'approver'].includes(k) ? label(v) : v; }
    else if (f === 'priority_id' || f === 'risk_id') v = label(`${f}:${n[f]}`);
    else if (f === 'extra') v = Object.entries(n.extra || {}).filter(([, x]) => x !== '' && x !== null).map(([k, x]) => `${k}: ${x}`).join('; ');
    else if (f === 'reply_required') v = n.reply_required === false ? 'No' : 'Yes';
    else v = n[f];
    if (Array.isArray(v)) v = v.join(', ');
    if (/_date$|^reply_due$|^internal_target$/.test(f) && v) v = dmy(v);
    out[f] = v === null || v === undefined ? '' : String(v);
  }
  return out;
}
function diff(before, after) {
  const out = [];
  for (const [f, label, kind] of SNAP) {
    const a = before ? before[f] || '' : '', b = after[f] || '';
    if (a !== b) out.push({ field: f, label, kind: kind || 'general', from: a.slice(0, 500), to: b.slice(0, 500) });
  }
  return out;
}

module.exports = {
  KEYS, histKey, talkKey, EMPTY, MODES, DEMAND_FLAGS, REPLY_TYPES, REPLY_STATES, SUBMISSION_MODES, EXT_STATUSES, HEARING_STATUSES, HEARING_MODES, ORDER_TYPES, APPEAL_STATUSES, STAY_STATUSES, APPEAL_OUTCOMES,
  PAYMENT_TYPES, TASK_KINDS, EXTRA_FIELDS, EXPOSURE_FIELDS, MAX_NOTICES, REPLY_SUMMARY,
  tidy, text, long, norm, inr, dmy, istDate, sum, deptOf, subOf, regRule, regOptions, idCode, nextNoticeNo, clean, cleanDemand, demandTotal, lineTotal, duplicatesOf,
  stamp, created, nextNo, cap, cleanReply, cleanSubmission, cleanExtension, decideExtension, cleanHearing, cleanOrder, cleanAppeal, cleanPayment, cleanExposure, cleanAdjust,
  demandOf, exposureOn, closedOn, existsOn, statusOn, autoStatus, setStatus, effectiveDue, submittedBy, urgency, pendingActions, trackOf, derive, rowOf, snapshot, diff, live, fail, reader,
};
