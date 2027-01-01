require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });
const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const path   = require('path');
const db     = require('./db');

const USERS_FILE = path.join(__dirname, 'users.json');
// No built-in fallback: a secret written in the code would let anyone who has seen
// the code sign an admin login. Set JWT_SECRET in .env (local) / Vercel settings.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is not set — add it to .env (local) or the Vercel project environment variables');

// ── Permission master list ────────────────────────────────────────────────────
const MODULES = {
  sales: {
    label: 'Sales & Receivables',
    sections: {
      kpi_avg_delay:           'Avg Payment Delay KPI',
      kpi_invoice_count:       'Invoice Count KPI',
      kpi_revenue:             'Revenue KPI',
      kpi_collections:         'Collections KPI',
      kpi_receivables:         'Receivables KPI',
      kpi_ar_ratios:           'AR Ratios',
      kpi_occupancy:           'Occupancy Report',
      kpi_ar_aging:            'AR Aging Report',
      chart_rev_category:      'Revenue by Category',
      chart_rev_tier:          'Revenue by Tier',
      chart_rev_city:          'Revenue by City',
      chart_branch_outstanding:'Branch Outstanding',
      chart_top_clients:       'Top Clients',
      chart_payment_delay:     'Client Payment Delay',
      section_agreements:      'Agreement Expiry',
      section_forex:           'Foreign Exchange',
      section_revenue_report:  'Revenue Report',
      // Edit right: only when ticked (see server/revenue-report/index.js `rights`)
      rr_edit:                 'Revenue Report – edit cells (labels are written back to Zoho invoices)',
    },
  },
  purchase: {
    label: 'Purchase & Payables',
    sections: {
      kpi_avg_delay:      'Avg Payment Delay KPI',
      kpi_bill_count:     'Bill Count KPI',
      kpi_expense:        'Expense KPI',
      kpi_payables:       'Payables KPI',
      kpi_payments:       'Payments KPI',
      kpi_ap_aging:       'AP Aging Report',
      chart_exp_category: 'Expense by Category',
      chart_exp_branch:   'Expense by Branch',
      chart_top_vendors:  'Top Vendors',
      report_rent:        'Rent Reports page (Month-wise Rent Report)',
      report_recurring:   'Recurring Exps. Reports page (Recurring Expense Report)',
      report_vendor_cat:  'Vendor Category Report',
      report_po:          'Project-wise PO Report',
      report_vendor_payments: 'Vendor Payment Report',
      report_msme:        'MSME Vendor Payment Report',
      // Edit rights on the Vendor Payment Report: only when ticked (see vprUser in index.js)
      vpr_purchase_team:  'Vendor Payment Report – Purchase Team (upload bills, Purchase Team Remarks)',
      vpr_accounts_team:  'Vendor Payment Report – Accounts Team (Accounts Team Remarks)',
    },
  },
  msme_compliance: { label: 'MSME Compliance', sections: {} },
  // Bill Collection & Booking: the module is seen only when ticked; each right is ticked one by one
  // (see server/bill-booking/index.js `rights`)
  bill_booking: {
    label: 'Bill Collection & Booking',
    sections: {
      bb_review:       'Review & correct bills (details, category, accounts, ERP upload, mappings)',
      bb_create_draft: 'Create Zoho draft bills',
      bb_config:       'Configure (team & mailboxes, categories & fields, settings)',
    },
  },
  // GSTR-2B Reco: the module is seen only when ticked; each right is ticked one by one
  // (see server/gstr2b/index.js `rights`)
  gstr2b: {
    label: 'GSTR-2B Reco',
    sections: {
      g2b_prepare: 'Prepare (Zoho sync, upload GSTR-2B statements, run reconciliation, notes)',
      g2b_review:  'Review (link / unlink, approve suggested matches, exclude documents)',
      g2b_approve: 'Approve / lock (ITC claim decisions, period locks — Phase 2)',
      g2b_config:  'Configure (companies, GSTINs, branches, tolerances, schedule)',
      g2b_rename:  'Update document numbers in Zoho (set a bill\'s number to the GSTR-2B number)',
    },
  },
  vendor_regs: { label: 'Vendor Registrations', sections: {} },
  rpt:         { label: 'Related Party Transactions', sections: {} },
  gst:         { label: 'GST Dashboard', sections: {} },
  tds:         { label: 'TDS Dashboard', sections: {} },
  // Payment Request: seen only when ticked; each right ticked one by one (see server/payment-request/index.js `rightsOf`)
  payment_request: { label: 'Payment Request', sections: require('./payment-request/lib/settings').SECTIONS },
  payroll:     { label: 'Payroll Dashboard', sections: {} },
  compliance:  { label: 'Compliance Dashboard', sections: {} },
  // Compliance Dashboard Vr.2.0: seen only when ticked; each right ticked one by one (see server/compliance2/lib/access.js)
  compliance_v2: { label: 'Compliance Dashboard Vr.2.0', sections: require('./compliance2/lib/access').SECTIONS },
  loan:        { label: 'Loan Module', sections: {} },
  pocm:        { label: 'POCM Dashboard', sections: {} },
  // Financial Statements: viewing follows the module tick; each edit right is ticked one by one (see server/fin-reporting/index.js `rights`)
  fin_stmt:    {
    label: 'Financial Statements',
    sections: {
      fs_import: 'Import workbooks (stage, commit and roll back import versions)',
      fs_adjust: 'Adjustments & source decisions (statement-level adjustments, resolving conflicting source figures)',
      fs_inputs: 'Management inputs (budgets, seats, schedules, covenants, share data, thresholds)',
    },
  },
  // 26AS Reconciliation: seen only when ticked; each right ticked one by one (see server/tds26as/index.js `rights`)
  tds26as:     {
    label: '26AS Reconciliation',
    sections: {
      t26_prepare: 'Prepare (Zoho sync, upload Form 26AS statements, re-run reconciliation)',
      t26_review:  'Review (final status, remarks, attachments, carry forward, client mapping, owners)',
      t26_config:  'Configure (entities, PAN, Zoho organisation, TDS Receivable ledgers, settings)',
    },
  },
  // Management Cash Flow: seen only when ticked; each right ticked one by one (see server/cashflow/index.js `rights`)
  cashflow:    {
    label: 'Management Cash Flow',
    sections: {
      cf_plan:     'Plan (budgets and commitments, Pay On date and amount, instalments, links to bills, client names)',
      cf_payments: 'Payments (record payment initiation and its status, payment advice slips)',
      cf_config:   'Configure (category accounts and rules, refresh from Zoho)',
    },
  },
  budget:      { label: 'Budget vs. Actual', sections: {} },
  portal:      { label: 'Finance Portal', sections: {} },
  activity:    { label: 'Activity Tracker', sections: {} },
};

function allPerms() {
  const p = {};
  for (const [mod, def] of Object.entries(MODULES)) {
    p[mod] = { enabled: true, sections: {} };
    for (const sk of Object.keys(def.sections)) {
      p[mod].sections[sk] = true;
    }
  }
  return p;
}

// ── User store (DB-backed, async) ─────────────────────────────────────────────
async function loadUsers() {
  // Online, a failed read must never look like "no users yet": that would replace every account with the default admin.
  // readJSONStamped throws when Neon cannot be read; `undefined` means the row really does not exist (first start).
  let users;
  if (db.USE_DB) {
    try { users = (await db.readJSONStamped('users')).value; }
    catch (e) {
      console.error('[auth] user list could not be read:', e.message);
      throw Object.assign(new Error('The database did not answer, so sign-in is not possible right now. Please try again in a minute.'), { status: 503 });
    }
  } else users = await db.readJSON('users', USERS_FILE, null);
  if (!users) {
    const admin = {
      id: '1', username: 'admin', name: 'Administrator',
      password: bcrypt.hashSync('Admin@1234', 10),
      role: 'admin', active: true, permissions: allPerms(),
    };
    await db.writeJSON('users', USERS_FILE, [admin]);
    return [admin];
  }
  return users;
}

async function saveUsers(users) {
  await db.writeJSON('users', USERS_FILE, users);
}

// ── JWT helpers ───────────────────────────────────────────────────────────────
function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    JWT_SECRET, { expiresIn: '30d' }
  );
}

// ── Middleware ────────────────────────────────────────────────────────────────
// authMiddleware stays sync (JWT verification is CPU-only, no I/O needed)
function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token  = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

module.exports = { MODULES, allPerms, loadUsers, saveUsers, signToken, authMiddleware, adminOnly };
