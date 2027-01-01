/**
 * Test helpers for Payment Request. ALL names, numbers and amounts here are SYNTHETIC — no real vendor, invoice or amount.
 * The PO figures follow the worked example of the requirement (PO-001 / PO-002).
 */

'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-payment-request';

const fs = require('fs');
const os = require('os');
const path = require('path');
const N = require('../../gstr2b/lib/normalize');

const gstin = (state, pan, entity = '1') => { const f = `${state}${pan}${entity}Z`; return f + N.gstinCheckChar(f); };
const ORG = '60011111111';
const REC = gstin('24', 'AAFCD1234E');          // recipient (our company, Gujarat)
const G_ALPHA = gstin('24', 'AAACA1111A');       // vendor with category, POs and missing bills
const G_BETA = gstin('27', 'AAACB2222B');        // vendor without category
const G_DUP = gstin('24', 'AAACD3333D');         // two vendors share this GSTIN
const G_NOVENDOR = gstin('29', 'AAACE4444E');    // in GSTR-2B, not in Zoho

const tempDir = (p = 'prtest-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* ignore */ } };

/** Point every store at fresh temporary folders */
function freshStores() {
  const root = tempDir();
  require('../lib/store').configure({ dir: path.join(root, 'pr'), useDb: false });
  require('../lib/files').configure({ dir: path.join(root, 'files'), blob: null });
  require('../../gstr2b/lib/store').configure({ dir: path.join(root, 'g2b'), useDb: false });
  return root;
}

/** GSTR-2B Reco configuration + one saved reconciliation (written straight into its store, as its own run would) */
async function seedG2b({ rows, version = 1, company = 'devx' } = {}) {
  const g2b = require('../../gstr2b/lib/store');
  await g2b.write('config', { version: 1, companies: [{ id: company, name: 'Synthetic Co Ltd', short: 'SynCo', org_id: ORG, active: true, demo: false,
    registrations: [{ gstin: REC, label: 'Gujarat', state: 'GJ', active: true, branch_ids: ['br1'] }] }] });
  await g2b.write(`recon_${company}_${REC}`, { company, gstin: REC, version, ran_at: `2026-12-0${version}T10:00:00Z`, rows: rows || defaultRows() });
}

const amt = (taxable, cgst, sgst, igst = 0) => ({ taxable: taxable * 100, cgst: cgst * 100, sgst: sgst * 100, igst: igst * 100, cess: 0 });
/** A reconciliation row as GSTR-2B Reco saves it (only the fields this module reads) */
function row(status, { pid, sup = G_ALPHA, name = 'Alpha Electricals', no, date = '2026-10-10', period = '2026-10', a = amt(50000, 4500, 4500), type = 'INV', value } = {}) {
  const p = { id: pid, no, date, period, section: type === 'CRN' ? 'cdnr' : 'b2b', supplier: name, gstin: sup, amounts: a, value: value ?? (a.taxable + a.cgst + a.sgst + a.igst), itc: 'Y', filing_period: "Nov'26", filing_date: '2026-11-11' };
  const isB = status !== 'portal_only';
  return { id: `${status}:${pid}`, status, recipient_gstin: REC, supplier_gstin: sup, supplier_name: name, doc_type: type, books_ids: isB ? [`b-${pid}`] : [], portal_ids: [pid],
    b: isB ? [{ id: `b-${pid}`, no, date, url: 'https://books.zoho.in/x' }] : [], p: [p], flags: [] };
}
function defaultRows() {
  return [
    row('portal_only', { pid: 'P:a1', no: 'INV-101', date: '2026-10-10', period: '2026-10' }),
    row('portal_only', { pid: 'P:a2', no: 'INV-105', date: '2026-11-15', period: '2026-11', a: amt(25000, 2250, 2250) }),
    row('portal_only', { pid: 'P:a3', no: 'CN-7', type: 'CRN', a: amt(1000, 90, 90) }),
    row('portal_only', { pid: 'P:b1', sup: G_BETA, name: 'Beta Traders', no: 'B-1', a: amt(10000, 0, 0, 1800) }),
    row('portal_only', { pid: 'P:d1', sup: G_DUP, name: 'Dup Supplies', no: 'D-1' }),
    row('portal_only', { pid: 'P:n1', sup: G_NOVENDOR, name: 'Nobody Pvt Ltd', no: 'N-1' }),
    row('exact', { pid: 'P:m1', no: 'INV-90' }),
  ];
}

/** Users of the dashboard with Payment Request rights */
function users() {
  const u = (id, name, sections, extra = {}) => ({ id, username: name.toLowerCase(), name, role: 'user', active: true, permissions: { payment_request: { enabled: true, sections: Object.fromEntries(sections.map(s => [s, true])) } }, ...extra });
  return [
    { id: '1', username: 'admin', name: 'Administrator', role: 'admin', active: true, permissions: {} },
    u('p1', 'Priya Procurement', ['pr_procurement']),
    u('p2', 'Pavan Procurement', ['pr_procurement']),
    u('a1', 'Anurag', ['pr_level2']),
    u('s1', 'Sameer', ['pr_accounts', 'pr_gst_verify']),
    u('f1', 'Final Person', ['pr_final']),
    u('v1', 'Viewer', []),
    { id: 'x1', username: 'none', name: 'No Access', role: 'user', active: true, permissions: {} },
  ];
}

module.exports = { gstin, ORG, REC, G_ALPHA, G_BETA, G_DUP, G_NOVENDOR, tempDir, rm, freshStores, seedG2b, row, amt, defaultRows, users };
