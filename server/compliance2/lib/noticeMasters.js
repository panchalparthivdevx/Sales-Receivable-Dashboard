/**
 * Notice Management (Compliance Vr.2.0 → Notice Management, 22 Dec 2026) — masters and configuration.
 *
 * Store (per space): <sp>_nm_settings = { schema, masters: { <name>: [records] }, approval, reminders, escalation, numbering, roles }
 * Every master record: { id, name, active, builtin, order, …fields }. Built-in records are seeded once and may be renamed or
 * deactivated, never removed; a record a user adds gets an id of its own. Deactivated records stay attached to the notices that use
 * them (history is never rewritten) — they are only left out of the pick lists.
 *
 * The statutory references seeded here (notice types, acts and sections, appeal levels) are REFERENCE LISTS for picking — every one is
 * editable in Settings, and nothing in this module computes a legal deadline or decides applicability from them: due dates are the dates
 * the user enters from the notice / order.
 */

'use strict';

const U = require('./util');

const MASTER_NAMES = ['departments', 'subdepts', 'notice_types', 'acts', 'priorities', 'risks', 'statuses', 'consultants', 'doc_categories', 'demand_heads', 'closure_reasons', 'email_templates'];

const r = (id, name, extra = {}) => ({ id, name, active: true, builtin: true, ...extra });
// Registration identifiers: 'registration' = the company's registrations of the listed types (Companies & GSTINs); 'pan' / 'cin' = the
// company's own PAN / CIN (or LLPIN); 'free' = typed by the user
const DEPARTMENTS = [
  r('gst', 'GST', { code: 'GST', reg_label: 'GSTIN', reg_source: 'registration', reg_types: ['GST_REGULAR', 'GST_COMPOSITION', 'GST_ISD', 'GST_TDS', 'GST_TCS', 'GST_NRTP', 'GST_OIDAR', 'GST_CASUAL'],
    appeal_levels: ['Appellate Authority (First appeal)', 'GST Appellate Tribunal (GSTAT)', 'High Court', 'Supreme Court'], demand_format: 'gst', uses_ay: false }),
  r('it', 'Income Tax', { code: 'IT', reg_label: 'PAN', reg_source: 'pan', reg_types: [], appeal_levels: ['CIT(A) / JCIT(A)', 'Income Tax Appellate Tribunal (ITAT)', 'High Court', 'Supreme Court'], demand_format: 'other', uses_ay: true }),
  r('tds', 'TDS', { code: 'TDS', reg_label: 'TAN', reg_source: 'registration', reg_types: ['TAN'], appeal_levels: ['CIT(A) / JCIT(A)', 'Income Tax Appellate Tribunal (ITAT)', 'High Court', 'Supreme Court'], demand_format: 'other', uses_ay: true }),
  r('pf', 'Provident Fund', { code: 'PF', reg_label: 'Establishment Code', reg_source: 'registration', reg_types: ['PF'], appeal_levels: ['EPF Appellate Tribunal / CGIT', 'High Court', 'Supreme Court'], demand_format: 'other', uses_ay: false }),
  r('esic', 'ESIC', { code: 'ESIC', reg_label: 'Employer Code', reg_source: 'registration', reg_types: ['ESIC'], appeal_levels: ['ESI Court', 'High Court', 'Supreme Court'], demand_format: 'other', uses_ay: false }),
  r('other', 'Other', { code: 'OTH', reg_label: 'Registration / Reference No.', reg_source: 'free', reg_types: [], appeal_levels: ['First Appellate Authority', 'Tribunal', 'High Court', 'Supreme Court'], demand_format: 'other', uses_ay: false }),
].map((x, i) => ({ ...x, order: i + 1 }));

// Sub-departments: the "Other" categories the user listed (their code makes the Notice ID: DEVX/PT/2026-27/001), and the usual
// offices of the main departments (reference, editable)
const SUBDEPTS = [
  r('pt', 'Professional Tax', { dept: 'other', code: 'PT', reg_label: 'PTRC / PTEC No.', reg_source: 'registration', reg_types: ['PT_PTRC', 'PT_PTEC'] }),
  r('roc', 'MCA / ROC', { dept: 'other', code: 'ROC', reg_label: 'CIN / LLPIN', reg_source: 'cin', reg_types: [] }),
  r('labour', 'Labour Department', { dept: 'other', code: 'LAB', reg_label: 'Registration No.', reg_source: 'registration', reg_types: ['LWF', 'SHOPS_EST', 'CONTRACT_LABOUR'] }),
  r('municipal', 'Municipal Corporation', { dept: 'other', code: 'MUN', reg_label: 'Licence / Property No.', reg_source: 'registration', reg_types: ['TRADE_LICENCE', 'FIRE_NOC'] }),
  r('property', 'Property Tax', { dept: 'other', code: 'PRT', reg_label: 'Property / Tenement No.', reg_source: 'free', reg_types: [] }),
  r('stamp', 'Stamp Duty Department', { dept: 'other', code: 'STD', reg_label: 'Document / Reference No.', reg_source: 'free', reg_types: [] }),
  r('sebi', 'SEBI', { dept: 'other', code: 'SEBI', reg_label: 'CIN / Reference No.', reg_source: 'cin', reg_types: [] }),
  r('exchange', 'Stock Exchange', { dept: 'other', code: 'SE', reg_label: 'Scrip / Reference No.', reg_source: 'free', reg_types: [] }),
  r('legal', 'Legal Notices', { dept: 'other', code: 'LGL', reg_label: 'Reference No.', reg_source: 'free', reg_types: [] }),
  r('govt', 'Other Government Authorities', { dept: 'other', code: 'GOV', reg_label: 'Reference No.', reg_source: 'free', reg_types: [] }),
  r('custom', 'Custom Department', { dept: 'other', code: 'CUS', reg_label: 'Reference No.', reg_source: 'free', reg_types: [] }),
  r('gst_state', 'State GST Jurisdiction', { dept: 'gst', code: '' }), r('gst_central', 'Central GST Jurisdiction', { dept: 'gst', code: '' }),
  r('gst_dggi', 'DGGI / Anti-evasion', { dept: 'gst', code: '' }), r('gst_audit', 'GST Audit Wing', { dept: 'gst', code: '' }),
  r('it_ao', 'Assessing Officer (Jurisdictional)', { dept: 'it', code: '' }), r('it_faceless', 'Faceless Assessment / NaFAC', { dept: 'it', code: '' }),
  r('it_cpc', 'CPC Bengaluru', { dept: 'it', code: '' }), r('tds_cpc', 'TRACES / CPC-TDS', { dept: 'tds', code: '' }), r('tds_ao', 'TDS Assessing Officer', { dept: 'tds', code: '' }),
  r('pf_ro', 'Regional PF Office', { dept: 'pf', code: '' }), r('pf_enf', 'PF Enforcement', { dept: 'pf', code: '' }),
  r('esic_bo', 'ESIC Branch Office', { dept: 'esic', code: '' }), r('esic_ro', 'ESIC Regional Office', { dept: 'esic', code: '' }),
].map((x, i) => ({ ...x, order: i + 1 }));

const TYPES = {
  gst: ['ASMT-10', 'DRC-01', 'DRC-01A', 'DRC-07', 'DRC-01B', 'DRC-01C', 'REG-03', 'REG-17', 'GSTR-3A', 'ADT-01', 'Refund-related Notice', 'ITC Mismatch', 'GSTR-1 vs GSTR-3B Mismatch', 'GSTR-2B vs GSTR-3B Mismatch', 'E-way Bill-related Notice', 'Other'],
  it: ['Intimation', 'Defective Return', 'Scrutiny Assessment', 'Reassessment', 'Demand Notice', 'Refund Adjustment', 'Rectification', 'Penalty Proceedings', 'Information Request', 'Other'],
  tds: ['Short Deduction', 'Short Payment', 'Late Filing Fee', 'Interest Demand', 'Challan Mismatch', 'PAN-related Default', 'TRACES Default', 'Other'],
  pf: ['Contribution Mismatch', 'ECR Mismatch', 'Inspection', 'Delayed Payment', 'Interest', 'Damages', 'Employee Coverage', 'Other'],
  esic: ['Contribution Mismatch', 'Inspection', 'Delayed Payment', 'Interest', 'Damages', 'Employee Coverage', 'Other'],
  other: ['Show Cause Notice', 'Demand Notice', 'Inspection', 'Information Request', 'Summons', 'Legal Notice', 'Other'],
};
const GST_FORM = { 'ASMT-10': 'FORM GST ASMT-10', 'DRC-01': 'FORM GST DRC-01', 'DRC-01A': 'FORM GST DRC-01A', 'DRC-07': 'FORM GST DRC-07', 'DRC-01B': 'FORM GST DRC-01B', 'DRC-01C': 'FORM GST DRC-01C',
  'REG-03': 'FORM GST REG-03', 'REG-17': 'FORM GST REG-17', 'GSTR-3A': 'FORM GSTR-3A', 'ADT-01': 'FORM GST ADT-01' };
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const NOTICE_TYPES = Object.entries(TYPES).flatMap(([dept, list]) => list.map((name, i) => r(`${dept}_${slug(name)}`, name, { dept, form_no: dept === 'gst' ? GST_FORM[name] || '' : '', order: i + 1 })));

// Reference lists — the user verifies and edits them (Settings → Act and Section Master)
const ACTS = [
  r('cgst', 'Central Goods and Services Tax Act, 2017', { dept: 'gst', sections: ['Section 61', 'Section 62', 'Section 63', 'Section 65', 'Section 66', 'Section 67', 'Section 73', 'Section 74', 'Section 74A', 'Section 75', 'Section 76', 'Section 122', 'Section 125', 'Section 129', 'Section 130', 'Section 54 (Refund)', 'Section 107 (Appeal)', 'Section 112 (Appeal to Tribunal)', 'Rule 86A', 'Rule 88C', 'Rule 88D'] }),
  r('igst', 'Integrated Goods and Services Tax Act, 2017', { dept: 'gst', sections: ['Section 20'] }),
  r('sgst', 'State Goods and Services Tax Act, 2017', { dept: 'gst', sections: ['Section 61', 'Section 73', 'Section 74', 'Section 74A', 'Section 122'] }),
  r('ita61', 'Income-tax Act, 1961', { dept: 'it', sections: ['Section 139(9)', 'Section 142(1)', 'Section 143(1)', 'Section 143(2)', 'Section 143(3)', 'Section 144B', 'Section 147', 'Section 148', 'Section 148A', 'Section 154', 'Section 156', 'Section 220(2)', 'Section 245', 'Section 270A', 'Section 271(1)(c)', 'Section 271AAC', 'Section 274', 'Section 250 (Appeal order)'] }),
  r('ita25', 'Income-tax Act, 2025', { dept: 'it', sections: [] }),
  r('ita61_tds', 'Income-tax Act, 1961 (TDS / TCS)', { dept: 'tds', sections: ['Section 200A', 'Section 201(1)', 'Section 201(1A)', 'Section 206AA', 'Section 234E', 'Section 271H', 'Section 154', 'Section 220(2)'] }),
  r('ita25_tds', 'Income-tax Act, 2025 (TDS / TCS)', { dept: 'tds', sections: [] }),
  r('epf', 'Employees\' Provident Funds and Miscellaneous Provisions Act, 1952', { dept: 'pf', sections: ['Section 7A', 'Section 7B', 'Section 7C', 'Section 7Q', 'Section 14B', 'Section 8B', 'Section 13'] }),
  r('esi', 'Employees\' State Insurance Act, 1948', { dept: 'esic', sections: ['Section 45A', 'Section 45AA', 'Section 45B', 'Section 39(5)', 'Section 85B', 'Section 75'] }),
  r('pt_act', 'State Professional Tax Act', { dept: 'other', sections: [] }),
  r('companies', 'Companies Act, 2013', { dept: 'other', sections: ['Section 206', 'Section 207', 'Section 454'] }),
  r('llp', 'Limited Liability Partnership Act, 2008', { dept: 'other', sections: [] }),
  r('sebi_lodr', 'SEBI (LODR) Regulations, 2015', { dept: 'other', sections: [] }),
].map((x, i) => ({ ...x, order: i + 1 }));

const PRIORITIES = [r('critical', 'Critical', { color: '#B42318', order: 1 }), r('high', 'High', { color: '#C4320A', order: 2 }), r('medium', 'Medium', { color: '#B54708', order: 3 }), r('low', 'Low', { color: '#175CD3', order: 4 })];
const RISKS = [r('high', 'High — outflow probable', { order: 1 }), r('medium', 'Medium — outflow possible', { order: 2 }), r('low', 'Low — outflow remote', { order: 3 })];

// Case statuses. stage: new | open | closed | reopened. Closed and Reopened are set only by Close / Reopen (authorised actions).
const STATUSES = [
  ['new', 'New Notice', 'new'], ['acknowledged', 'Acknowledged', 'open'], ['under_review', 'Under Review', 'open'], ['documents_awaited', 'Documents Awaited', 'open'],
  ['consultant', 'Assigned to Consultant', 'open'], ['reply_prep', 'Reply Under Preparation', 'open'], ['pending_approval', 'Pending Internal Approval', 'open'],
  ['approved', 'Approved for Submission', 'open'], ['ext_requested', 'Extension Requested', 'open'], ['ext_granted', 'Extension Granted', 'open'],
  ['reply_submitted', 'Reply Submitted', 'open'], ['awaiting_dept', 'Awaiting Department Response', 'open'], ['hearing', 'Hearing Scheduled', 'open'],
  ['order', 'Order Received', 'open'], ['payment_pending', 'Payment Pending', 'open'], ['appeal_prep', 'Appeal Under Preparation', 'open'], ['appeal_filed', 'Appeal Filed', 'open'],
  ['stay', 'Stay Granted', 'open'], ['partial', 'Partially Resolved', 'open'], ['closed', 'Closed', 'closed'], ['reopened', 'Reopened', 'reopened'],
].map(([id, name, stage], i) => r(id, name, { stage, order: i + 1, system: ['closed', 'reopened'].includes(id) }));
const SYSTEM_STATUS = { new: 'new', closed: 'closed', reopened: 'reopened' };

// Document folders inside each Notice ID (the user's list; numbers make the OneDrive sub-folder names)
const DOC_CATEGORIES = ['Original Notice', 'Supporting Documents', 'Working Papers', 'Draft Replies', 'Approved Replies', 'Submitted Replies', 'Acknowledgements', 'Extension Letters',
  'Hearing Documents', 'Orders', 'Appeals', 'Payment Challans', 'Consultant Communications', 'Closure Documents'].map((name, i) => r(`d${String(i + 1).padStart(2, '0')}`, name, { order: i + 1 }));

// Financial demand heads: GST rows (× IGST / CGST / SGST-UTGST / Cess) and other departments' rows
const DEMAND_HEADS = [
  ...[['tax', 'Tax'], ['interest', 'Interest'], ['penalty', 'Penalty'], ['late_fee', 'Late Fees'], ['other', 'Other Charges']].map(([id, name], i) => r(`gst_${id}`, name, { format: 'gst', order: i + 1 })),
  ...[['principal', 'Principal Tax / Contribution'], ['interest', 'Interest'], ['penalty', 'Penalty'], ['late_fee', 'Late Fees'], ['damages', 'Damages'], ['other', 'Other Charges']].map(([id, name], i) => r(`oth_${id}`, name, { format: 'other', order: i + 1 })),
];
const GST_COLS = [['igst', 'IGST'], ['cgst', 'CGST'], ['sgst', 'SGST / UTGST'], ['cess', 'Cess']];

const CLOSURE_REASONS = ['Reply accepted — proceedings dropped', 'Demand paid in full', 'Order accepted and complied with', 'Appeal decided in favour', 'Appeal decided against — complied with',
  'Withdrawn by the department', 'Merged with another notice', 'Duplicate notice', 'Other'].map((name, i) => r(`c${i + 1}`, name, { order: i + 1 }));

const EMAIL_TEMPLATES = [
  r('reminder', 'Deadline reminder', { subject: 'Reminder: {action} for {notice_id} is due on {due_date}', body: 'Dear {recipient},\n\n{action} for notice {notice_id} ({company} · {department} · {notice_type}) is due on {due_date} ({days_text}).\n\nPlease update Notice Management once it is done.\n\nCompliance Dashboard Vr.2.0', order: 1 }),
  r('escalation', 'Overdue escalation', { subject: 'OVERDUE: {action} for {notice_id} was due on {due_date}', body: 'Dear {recipient},\n\n{action} for notice {notice_id} ({company} · {department}) was due on {due_date} and is {days_text}. Responsible: {assigned_to}.\n\nCompliance Dashboard Vr.2.0', order: 2 }),
  r('assignment', 'Notice assigned', { subject: 'Notice {notice_id} has been assigned to you', body: 'Dear {recipient},\n\nNotice {notice_id} ({company} · {department} · {notice_type}) has been assigned to you. Reply due: {due_date}.\n\nCompliance Dashboard Vr.2.0', order: 3 }),
];

// ── Roles and permissions (21. User Roles and Access Control) ───────────────────────────────────────────────
const PERMS = ['view', 'create', 'edit', 'assign', 'approve', 'upload', 'download', 'export', 'close', 'reopen', 'archive', 'delete'];
const ROLES = { administrator: 'Administrator', cfo: 'CFO', finance_manager: 'Finance Manager', accounts_executive: 'Accounts Executive', internal_auditor: 'Internal Auditor', external_consultant: 'External Consultant', view_only: 'View only' };
const MATRIX = {
  administrator: [...PERMS],
  cfo: ['view', 'create', 'edit', 'assign', 'approve', 'upload', 'download', 'export', 'close', 'reopen', 'archive'],
  finance_manager: ['view', 'create', 'edit', 'assign', 'approve', 'upload', 'download', 'export'],
  accounts_executive: ['view', 'create', 'edit', 'upload', 'download'],
  internal_auditor: ['view', 'download', 'export'],
  external_consultant: ['view', 'upload', 'download'],
  view_only: ['view'],
};
const READ_ONLY_PERMS = ['view', 'download', 'export'];

// ── Reminders (16) ────────────────────────────────────────────────────────────────────────────────────────────────
const RECIPIENTS = { assigned: 'Assigned person', reviewer: 'Reviewer', approver: 'Final approver', finance_head: 'Finance Head', cfo: 'CFO' };
const DEFAULT_SCHEDULE = [[15, ['assigned']], [10, ['assigned']], [7, ['assigned', 'reviewer']], [5, ['assigned', 'reviewer']], [3, ['assigned', 'finance_head']], [1, ['assigned', 'cfo']], [0, ['assigned', 'reviewer', 'cfo']]]
  .map(([days, to]) => ({ days, to }));
const REMINDER_KINDS = { reply: 'Replies', hearing: 'Hearings', payment: 'Payments', appeal: 'Appeals' };
const defaultReminders = () => ({
  channels: { in_app: true, email: false, teams: false },
  ...Object.fromEntries(Object.keys(REMINDER_KINDS).map(k => [k, { enabled: true, schedule: U.clone(DEFAULT_SCHEDULE), after: { enabled: true, every_days: 1, max_days: 30, to: ['assigned', 'reviewer', 'cfo'] } }])),
});

function defaults() {
  return {
    schema: 1,
    masters: { departments: DEPARTMENTS, subdepts: SUBDEPTS, notice_types: NOTICE_TYPES, acts: ACTS, priorities: PRIORITIES, risks: RISKS, statuses: STATUSES, consultants: [],
      doc_categories: DOC_CATEGORIES, demand_heads: DEMAND_HEADS, closure_reasons: CLOSURE_REASONS, email_templates: EMAIL_TEMPLATES },
    // replies are reviewed by the notice's Reviewer; a Final Approver also approves when one is named and the demand reaches the threshold
    approval: { final_from_paise: 0, final_when_named: true, separation: true },
    reminders: defaultReminders(),
    escalation: { finance_head: [], cfo: [], by_company: {} },
    numbering: { pattern: '{CO}/{DEPT}/{FY}/{SEQ}', pad: 3, other_code: 'sub' },
    roles: { matrix: U.clone(MATRIX), users: {} },
  };
}

/** The stored settings completed with what the code knows (new built-in records are added; nothing the user changed is undone) */
function complete(stored) {
  const d = defaults();
  if (!stored || typeof stored !== 'object') return d;
  const out = { ...d, ...stored, masters: { ...d.masters } };
  for (const name of MASTER_NAMES) {
    const mine = Array.isArray(stored.masters && stored.masters[name]) ? stored.masters[name] : null;
    if (!mine) continue;
    const ids = new Set(mine.map(x => x.id));
    out.masters[name] = [...mine, ...d.masters[name].filter(x => !ids.has(x.id))];
  }
  out.approval = { ...d.approval, ...(stored.approval || {}) };
  out.reminders = { ...d.reminders, ...(stored.reminders || {}), channels: { ...d.reminders.channels, ...((stored.reminders || {}).channels || {}) } };
  out.escalation = { ...d.escalation, ...(stored.escalation || {}) };
  out.numbering = { ...d.numbering, ...(stored.numbering || {}) };
  out.roles = { matrix: { ...d.roles.matrix, ...((stored.roles || {}).matrix || {}) }, users: { ...((stored.roles || {}).users || {}) } };
  return out;
}

const active = list => (list || []).filter(x => x.active !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
const byId = (list, id) => (list || []).find(x => x.id === id) || null;
const nameOf = (list, id, missing = '') => { const x = byId(list, id); return x ? x.name : missing; };

// ── Editing a master (Settings) ──────────────────────────────────────────────────────────────────────────────────
const tidy = s => String(s ?? '').normalize('NFKC').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
const key = s => tidy(s).toLowerCase();
// the fields each master keeps (besides id, name, active, order); lists are arrays of short strings
const FIELDS = {
  departments: { code: 'code', reg_label: 'text', reg_source: ['registration', 'pan', 'cin', 'free'], reg_types: 'list', appeal_levels: 'list', demand_format: ['gst', 'other'], uses_ay: 'bool' },
  subdepts: { dept: 'dept', code: 'code', reg_label: 'text', reg_source: ['', 'registration', 'pan', 'cin', 'free'], reg_types: 'list' },
  notice_types: { dept: 'dept', form_no: 'text' },
  acts: { dept: 'dept', sections: 'list' },
  priorities: { color: 'color' }, risks: {}, statuses: { stage: ['new', 'open', 'closed', 'reopened'] },
  consultants: { firm: 'text', phone: 'text', email: 'email', fees: 'text', user_id: 'text', notes: 'long' },
  doc_categories: {}, demand_heads: { format: ['gst', 'other'] }, closure_reasons: {},
  email_templates: { subject: 'text', body: 'long' },
};
const SCOPED = { notice_types: 'dept', acts: 'dept', subdepts: 'dept', demand_heads: 'format' };

/**
 * A master after an edit: `records` is the whole list from the screen. Existing records are matched by id and can never disappear
 * (a missing one is kept as it was); built-in system statuses keep their stage; names are unique (any capitals) within their scope.
 * → { list, changes: [{ id, name, what }] }
 */
function editMaster(name, current, records, actor) {
  if (!MASTER_NAMES.includes(name)) throw U.httpError(404, 'Unknown master');
  if (!Array.isArray(records)) throw U.httpError(400, 'records must be a list');
  if (records.length > 2000) throw U.httpError(400, 'Too many records');
  const spec = FIELDS[name];
  const old = new Map((current || []).map(x => [x.id, x]));
  const out = [], changes = [], seen = new Set(), errors = [];
  records.forEach((raw, i) => {
    const prev = raw && raw.id && old.get(String(raw.id));
    const nm = tidy(raw && raw.name).slice(0, 160);
    if (nm.length < 1) { errors.push(`Row ${i + 1}: the name is required`); return; }
    const rec = prev ? { ...prev } : { id: U.uid('NMR'), builtin: false, created_by: actor.name, created_at: U.nowIso() };
    rec.name = nm;
    rec.active = raw.active !== false;
    rec.order = Number.isFinite(Number(raw.order)) ? Number(raw.order) : i + 1;
    for (const [f, kind] of Object.entries(spec)) {
      const v = raw[f];
      if (kind === 'list') rec[f] = (Array.isArray(v) ? v : String(v ?? '').split(/\n|,(?![^(]*\))/)).map(tidy).filter(Boolean).slice(0, 300).map(s => s.slice(0, 160));
      else if (kind === 'bool') rec[f] = v === true || v === 'true' || v === 'Yes';
      else if (kind === 'long') rec[f] = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 4000);
      else if (kind === 'code') rec[f] = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      else if (kind === 'color') rec[f] = /^#[0-9A-Fa-f]{6}$/.test(String(v || '')) ? v : (prev && prev[f]) || '#475467';
      else if (kind === 'email') { const e = tidy(v).slice(0, 160); if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) errors.push(`Row ${i + 1}: "${e}" is not an email address`); rec[f] = e; }
      else if (kind === 'dept') rec[f] = tidy(v).slice(0, 40);
      else if (Array.isArray(kind)) rec[f] = kind.includes(v) ? v : (prev ? prev[f] : kind[0]);
      else rec[f] = tidy(v).slice(0, 300);
    }
    if (prev && prev.system) { rec.stage = prev.stage; rec.active = true; }               // Closed / Reopened / New are part of the lifecycle
    if (name === 'departments' && !rec.code) errors.push(`Row ${i + 1}: the department needs a short code for the Notice ID`);
    const scope = SCOPED[name] ? rec[SCOPED[name]] || '' : '';
    const k = `${scope}|${key(nm)}`;
    if (seen.has(k)) errors.push(`"${nm}" appears twice${scope ? ` (${scope})` : ''}`);
    seen.add(k);
    if (!prev) changes.push({ id: rec.id, name: rec.name, what: 'added' });
    else {
      const diff = Object.keys(rec).filter(f => !['order'].includes(f) && JSON.stringify(rec[f]) !== JSON.stringify(prev[f]));
      if (diff.length) changes.push({ id: rec.id, name: rec.name, what: diff.includes('active') ? (rec.active ? 'reactivated' : 'deactivated') : `changed (${diff.join(', ')})` });
    }
    out.push(rec);
  });
  for (const [id, prev] of old) if (!out.some(x => x.id === id)) out.push(prev);              // never removed — deactivate instead
  if (errors.length) throw U.httpError(400, errors.slice(0, 5).join('; '), { errors });
  return { list: out, changes };
}

// ── Roles ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The person's id as notices name people: a user id, or "demo:<persona>" for a demo persona */
const meId = actor => (actor.persona ? `demo:${actor.persona}` : actor.user_id);

/**
 * The notice role of a module user: the one an administrator gave them in Settings → Roles, else from their existing Compliance Vr.2.0
 * ticks (app admin / Administer → Administrator, Approver → Finance Manager, Initiator / Master data → Accounts Executive). The module's
 * read-only auditors are always Internal Auditor. In the DEMO space only, `demoRole` lets one person try any role.
 */
function roleOf(actor, settings, demoRole) {
  if (actor.auditor) return 'internal_auditor';
  if (demoRole && ROLES[demoRole]) return demoRole;
  const given = settings.roles.users[meId(actor)];
  if (given && ROLES[given]) return given;
  if (actor.persona === 'approver') return 'finance_manager';
  if (actor.persona === 'initiator') return 'accounts_executive';
  if (actor.persona === 'cfo') return 'cfo';                                  // demo personas of Notice Management (X-NM-As)
  if (actor.persona === 'consultant') return 'external_consultant';
  if (actor.admin || actor.rights.admin) return 'administrator';
  if (actor.rights.approve || actor.rights.review || actor.rights.verify) return 'finance_manager';
  if (actor.rights.prepare || actor.rights.file || actor.rights.master) return 'accounts_executive';
  return 'view_only';
}
/** → { role, label, perms: { view: true, … }, consultant } */
function permsOf(actor, settings, demoRole) {
  const role = roleOf(actor, settings, demoRole);
  const list = new Set(settings.roles.matrix[role] || MATRIX[role] || ['view']);
  list.add('view');
  if (actor.auditor) for (const p of PERMS) if (!READ_ONLY_PERMS.includes(p)) list.delete(p);
  return { role, label: ROLES[role], perms: Object.fromEntries(PERMS.map(p => [p, list.has(p)])), consultant: role === 'external_consultant', settings_admin: role === 'administrator' || actor.admin };
}

/** A role matrix from the screen: every role keeps "view"; Administrator keeps everything (so nobody locks the module) */
function cleanMatrix(raw) {
  const out = {};
  for (const role of Object.keys(ROLES)) {
    const list = Array.isArray(raw && raw[role]) ? raw[role].filter(p => PERMS.includes(p)) : MATRIX[role];
    out[role] = role === 'administrator' ? [...PERMS] : [...new Set(['view', ...list])];
  }
  return out;
}

module.exports = {
  MASTER_NAMES, FIELDS, DEPARTMENTS, SUBDEPTS, NOTICE_TYPES, ACTS, PRIORITIES, RISKS, STATUSES, SYSTEM_STATUS, DOC_CATEGORIES, DEMAND_HEADS, GST_COLS, CLOSURE_REASONS, EMAIL_TEMPLATES,
  PERMS, ROLES, MATRIX, RECIPIENTS, REMINDER_KINDS, DEFAULT_SCHEDULE, defaults, complete, active, byId, nameOf, editMaster, meId, roleOf, permsOf, cleanMatrix, tidy, key,
};
