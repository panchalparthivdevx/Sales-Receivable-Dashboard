/**
 * Loans — the DEMO space only: an illustrative client list per demo company and three illustrative loans. Every name, number and
 * amount here is invented. The live space never gets any of it: it starts with no loans (the user's rule, 19 Dec 2026).
 */

'use strict';

const BRANCHES = ['Ahmedabad', 'Pune', 'Mumbai'];
/** The client list a demo company gets in Client Details (live: Management Cash Flow → Client Receivables) */
function directory(entity) {
  const code = entity.short_code || 'DEMO';
  const rows = [
    ['Ahmedabad', 'Illustrative Client A (demo)', 1000000, '2028-03-31', '2030-03-31'],
    ['Ahmedabad', 'Illustrative Client D (demo)', 250000, '', '2027-09-30'],
    ['Pune', 'Illustrative Client B (demo)', 1500000, '2029-06-30', '2031-06-30'],
    ['Mumbai', 'Illustrative Client C (demo)', 800000, '2028-12-31', '2030-12-31'],
    ['Mumbai', 'Illustrative Client E (demo)', null, '', ''],
  ].map(([branch, client, monthly, lockin, agreement]) => ({ id: `demo:${code}:${client}`, branch, client, monthly_amount: monthly, lockin_end: lockin, agreement_end: agreement, group_label: 'Client Receivables' }));
  return { source: 'Illustrative client list (demo)', company: entity.legal_name, as_of: '', branches: BRANCHES, rows };
}

/** The loans the demo starts with: bodies for the module's own save logic (so they are checked like any loan) */
function seedLoans(entities) {
  const [A, B, C] = entities;
  const out = [];
  if (A) {
    out.push({
      mode: 'final', lender: 'Illustrative Bank Ltd (demo)', category_id: 'bank', status: 'Active',
      loan: { entity_id: A.id, loan_type: 'Secured', sanction: '50000000', disbursed: '45000000', rate: '10.5', rate_type: 'Floating', interest_method: 'Reducing', tenure_value: '5', tenure_unit: 'Years', start_date: '2026-04-01', end_date: '2031-03-31', instalment_day: '10', escrow: 'Yes', tds_applicable: 'No' },
      escrow: { holder: `${A.legal_name} - ESCROW (demo)`, bank: 'Illustrative Bank Ltd (demo)', account: '000123456789', ifsc: 'DEMO0000001', branch: 'Illustrative Branch, Ahmedabad' },
      clients: directory(A).rows.slice(0, 3).map(r => ({ branch: r.branch, client: r.client, source: 'cashflow', ref: r.id, monthly_revenue: r.monthly_amount, lockin_end: r.lockin_end, agreement_end: r.agreement_end })),
      contacts: [{ name: 'Relationship Manager (demo)', email: 'rm@example.com', mobile: '+91 90000 00001', primary: true }, { name: 'Credit Officer (demo)', email: 'credit@example.com', mobile: '' }],
    });
  }
  if (B) {
    out.push({
      mode: 'final', lender: 'Sample Finance NBFC Ltd (demo)', category_id: 'nbfc', status: 'Active',
      loan: { entity_id: B.id, loan_type: 'Unsecured', sanction: '20000000', disbursed: '20000000', rate: '12.75', rate_type: 'Fixed', interest_method: 'Reducing', tenure_value: '36', tenure_unit: 'Months', start_date: '2025-07-15', end_date: '2028-07-14', instalment_day: 'last', escrow: 'No', tds_applicable: 'Yes', tds_mode: 'Reimbursement' },
      clients: [], contacts: [{ name: 'Branch Manager (demo)', email: 'branch@example.com', mobile: '+91 90000 00002', primary: true }],
    });
  }
  if (C) {
    out.push({
      mode: 'draft', lender: 'Illustrative Group Company (demo ICD)', category_id: 'icd', status: 'Draft',
      loan: { entity_id: C.id, loan_type: 'Unsecured', sanction: '7500000', rate: '9', rate_type: 'Fixed', tenure_value: '1', tenure_unit: 'Years', start_date: '2026-10-01', escrow: 'No' },
      clients: [], contacts: [],
    });
  }
  return out;
}

module.exports = { directory, seedLoans, BRANCHES };
