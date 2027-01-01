/**
 * Payment Request — READ-ONLY view of the GSTR-2B Reco module's data.
 *
 * The GSTR-2B module is not changed in any way: this file only reads its stored configuration (companies, recipient GSTINs,
 * branches — the "company master") and its saved reconciliation results (one document per company + recipient GSTIN, rewritten
 * by every reconciliation run). Nothing here writes to the GSTR-2B store.
 */

'use strict';

const g2bStore = require('../../gstr2b/lib/store');
const CFG = require('../../gstr2b/lib/config');
const RC = require('../../gstr2b/lib/recon');
const N = require('../../gstr2b/lib/normalize');

/** Real companies set up in GSTR-2B Reco (the demo company is left out — production shows real data only) */
async function companies() {
  const cfg = CFG.merge(await g2bStore.read('config', null));
  return cfg.companies.filter(c => !c.demo).map(c => ({
    id: c.id, name: c.name, short: c.short || c.name, org_id: String(c.org_id || ''), active: c.active !== false,
    registrations: (c.registrations || []).map(r => ({ gstin: r.gstin, label: r.label || '', state: r.state || '', active: r.active !== false, branch_ids: r.branch_ids || [] })),
  }));
}

/** The saved reconciliation of one recipient GSTIN (null when it was never run) */
const reconDoc = (companyId, gstin) => g2bStore.read(RC.reconKey(companyId, gstin), null);

/** Every saved reconciliation of the given companies: [{ company, gstin, doc }] */
async function reconDocs(cos) {
  const out = [];
  for (const co of cos) for (const reg of co.registrations) {
    const doc = await reconDoc(co.id, reg.gstin);
    if (doc && Array.isArray(doc.rows)) out.push({ company: co, gstin: reg.gstin, doc });
  }
  return out;
}

const STATUS_TEXT = {
  exact: 'Exact matched', tolerance: 'Matched within approved tolerance', updated: 'Matched after Updation of Document Number',
  suggested: 'Suggested match — review required', mismatched: 'Mismatched', books_only: 'Books only', portal_only: 'GSTR-2B only', excluded: 'Excluded',
};
const MATCHED = new Set(['exact', 'tolerance', 'updated']);

module.exports = { companies, reconDoc, reconDocs, STATUS_TEXT, MATCHED, normGstin: N.normGstin, gstinInfo: N.gstinInfo };
