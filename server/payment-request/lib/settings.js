/**
 * Payment Request — module settings (stored under "settings"; changed in the module's Settings tab by a user with the
 * Configure right). Who does what is NOT set here: that is User Settings → Payment Request (the ticks below).
 */

'use strict';

const { httpError, s } = require('./util');

// Rights, ticked one by one in User Settings → Payment Request (see server/auth.js MODULES.payment_request)
const SECTIONS = {
  pr_procurement: 'Procurement Team — create payment requests, upload missing bills, Procurement Remarks',
  pr_level2:      'Level-2 approval (Anurag) — approve, return or reject procurement requests',
  pr_accounts:    'Accounts verification (Sameer) — TDS entry, first-level Accounts approval, Accounts Remarks, Bill Booked',
  pr_final:       'Final Accounts approval — final approve, return to Accounts verification, reject, Accounts Remarks, Bill Booked',
  pr_gst_verify:  'Record vendor GST verification (registration and return filing, with evidence)',
  pr_view_all:    'View all payment requests (consolidated view)',
  pr_config:      'Configure (stage names, company access, GST due-date extensions, vendor mapping)',
};

const DEFAULTS = {
  version: 1,
  // Names shown in statuses, views and buttons ("Pending Anurag Approval"). The final approver is still to be confirmed.
  names: { level2: 'Anurag', accounts: 'Sameer', final: 'Final Accounts Approver' },
  // userId → { companies: [company id] | null }   (missing / null = every company)
  access: {},
  // A recorded GST registration check counts for this many days; after that the check must be recorded again
  gst_registration_valid_days: 30,
  // Returns are checked from the later of the vendor's registration date and this month ('' = from the registration date)
  returns_check_from: '',
  // Statutory due dates moved by the government: [{ return_type, period: 'YYYY-MM', due: 'YYYY-MM-DD', states: ['24', …] | [], note }]
  due_date_extensions: [],
  // Missing GSTR-2B documents of these types stop a payment request until their bill is uploaded (INV invoice, DBN debit note, CRN credit note)
  blocking_doc_types: ['INV', 'DBN', 'CRN'],
  // The same person may not act at two levels of one request (creator, Level-2, Accounts, Final)
  segregation: true,
  // 'company|GSTIN' → Zoho contact id chosen where several vendors share one GSTIN ("Mapping Review Required")
  vendor_map: {},
};

const RETURN_TYPES = ['GSTR-1', 'GSTR-3B', 'CMP-08', 'GSTR-4'];

function merge(stored) {
  const x = stored || {};
  return {
    ...DEFAULTS, ...x,
    names: { ...DEFAULTS.names, ...(x.names || {}) },
    access: { ...(x.access || {}) },
    due_date_extensions: Array.isArray(x.due_date_extensions) ? x.due_date_extensions : [],
    blocking_doc_types: Array.isArray(x.blocking_doc_types) ? x.blocking_doc_types : DEFAULTS.blocking_doc_types,
    vendor_map: { ...(x.vendor_map || {}) },
  };
}

/** The editable part, checked; throws 400 with a plain message */
function validate(body, cur) {
  const out = { ...cur };
  if (body.names) {
    const n = {};
    for (const k of ['level2', 'accounts', 'final']) {
      const v = s(body.names[k] ?? cur.names[k]).trim();
      if (!v || v.length > 40) throw httpError(400, 'Each stage name must be 1–40 characters');
      n[k] = v;
    }
    out.names = n;
  }
  if (body.gst_registration_valid_days !== undefined) {
    const d = Number(body.gst_registration_valid_days);
    if (!Number.isInteger(d) || d < 1 || d > 365) throw httpError(400, 'Registration check validity must be 1–365 days');
    out.gst_registration_valid_days = d;
  }
  if (body.returns_check_from !== undefined) {
    const v = s(body.returns_check_from).trim();
    if (v && !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw httpError(400, 'Returns check-from must be a month (YYYY-MM) or empty');
    out.returns_check_from = v;
  }
  if (body.due_date_extensions !== undefined) {
    if (!Array.isArray(body.due_date_extensions) || body.due_date_extensions.length > 300) throw httpError(400, 'Invalid list of due-date extensions');
    out.due_date_extensions = body.due_date_extensions.map((e, i) => {
      const rt = s(e.return_type), per = s(e.period), due = s(e.due);
      if (!RETURN_TYPES.includes(rt)) throw httpError(400, `Extension ${i + 1}: choose a return type`);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(per)) throw httpError(400, `Extension ${i + 1}: the return period must be a month (YYYY-MM; for a quarter, its last month; for GSTR-4, March of the year)`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw httpError(400, `Extension ${i + 1}: enter the extended due date`);
      const states = (Array.isArray(e.states) ? e.states : s(e.states).split(',')).map(x => s(x).trim()).filter(Boolean);
      if (states.some(x => !/^\d{2}$/.test(x))) throw httpError(400, `Extension ${i + 1}: states are two-digit GST state codes, e.g. 24, 27`);
      return { return_type: rt, period: per, due, states, note: s(e.note).slice(0, 200) };
    });
  }
  if (body.blocking_doc_types !== undefined) {
    const v = (Array.isArray(body.blocking_doc_types) ? body.blocking_doc_types : []).filter(t => ['INV', 'DBN', 'CRN'].includes(t));
    out.blocking_doc_types = [...new Set(v)];
  }
  if (body.segregation !== undefined) out.segregation = body.segregation !== false;
  return out;
}

module.exports = { SECTIONS, DEFAULTS, RETURN_TYPES, merge, validate };
