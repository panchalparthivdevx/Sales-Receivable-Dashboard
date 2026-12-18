/**
 * Documents Management → 1. Financial Statements (12 Dec 2026, at the user's request). For one company and one financial year:
 *
 *   1. Financials                    Q-1 · Q-2 & H-1 · Q-3 · Q-4 & H-2 — each: Standalone, Consolidated
 *   2. Tax Audit Report
 *   3. ITR Acknowledgement and STI
 *   4. 3CA & 3CD
 *   5. Other Supporting Documents    Documents Submitted to Auditor · Misc. Documents — each: the four periods of 1, where documents are
 *                                    added one by one with a FILE NAME typed by the user ("+ Add Document"; 12 Dec 2026, second request —
 *                                    no standalone / consolidated there)
 *
 * (The user's list was numbered 1, 3, 4, 5, 6 — shown here as 1–5.) Every end point of the tree ("slot") takes any number of files.
 * A file goes through the module's evidence pipeline (type check, malware scan, SHA-256, encrypted vault, one stored copy per content:
 * lib/documents.js prepare + lib/attachments.js) and is copied to the company's OneDrive folder like every other document:
 *
 *   <Company> / FY 2026-27 / 01_Financials / 03_Quarterly_Financials / 02_Q-2_and_H-1 / 01_Standalone / <file>
 *                                          / 04_Tax_Audit_Report · 05_ITR_Acknowledgement_and_STI · 06_Form_3CA_and_3CD
 *                                          / 07_Other_Supporting_Documents / 01_Documents_Submitted_to_Auditor / 01_Q-1 / <file named as typed>
 *
 * Files uploaded under the first version's "other.<sub>.<period>.<standalone|consolidated>" options (before the second request) are
 * read as uploads of their period (legacy(): counted, listed and bundled there; no new upload goes to those options).
 *
 * (03–07 follow the 01_Standalone / 02_Consolidated folders the approved structure already plans inside 01_Financials.) The download
 * bundle (a ZIP) uses the same folders. The logic is the shared Documents Management engine (lib/docSet.js, 18 Dec 2026).
 *
 * Store: <sp>_docfs_<entity id> (lib/docSet.js).
 */

'use strict';

const DS = require('./docSet');

const PERIODS = [['q1', 'Q-1 Financials', '01_Q-1', 'Q1'], ['q2h1', 'Q-2 & H-1 Financials', '02_Q-2_and_H-1', 'Q2-H1'], ['q3', 'Q-3 Financials', '03_Q-3', 'Q3'], ['q4h2', 'Q-4 & H-2 Financials', '04_Q-4_and_H-2', 'Q4-H2']];
const BASES = [['standalone', 'Standalone Financials', '01_Standalone', 'Standalone'], ['consolidated', 'Consolidated Financials', '02_Consolidated', 'Consolidated']];
// Financials: period → standalone / consolidated. Other Supporting Documents: the period itself takes documents, each with a typed name.
const periodNodes = (prefix, bases = true) => PERIODS.map(([p, label, folder, token]) => ({
  id: `${prefix}.${p}`, label, folder, token,
  ...(bases ? { children: BASES.map(([b, bl, bf, bt]) => ({ id: `${prefix}.${p}.${b}`, label: bl, folder: bf, token: bt })) } : { titled: true }),
}));

/** The upload options, in screen order. A node without children is a slot (files are uploaded there). */
const TREE = [
  { id: 'financials', no: 1, label: 'Financials', folder: '03_Quarterly_Financials', token: 'Financials', kind: 'fs_financials', children: periodNodes('financials') },
  { id: 'tax_audit', no: 2, label: 'Tax Audit Report', folder: '04_Tax_Audit_Report', token: 'TaxAuditReport', kind: 'fs_tax_audit' },
  { id: 'itr', no: 3, label: 'ITR Acknowledgement and STI', folder: '05_ITR_Acknowledgement_and_STI', token: 'ITR-Ack-STI', kind: 'fs_itr' },
  { id: 'form_3ca_3cd', no: 4, label: '3CA & 3CD', folder: '06_Form_3CA_and_3CD', token: 'Form3CA-3CD', kind: 'fs_3ca_3cd' },
  { id: 'other', no: 5, label: 'Other Supporting Documents', folder: '07_Other_Supporting_Documents', token: 'Supporting', skipToken: true, kind: 'fs_support', children: [
    { id: 'other.auditor', label: 'Documents Submitted to Auditor', folder: '01_Documents_Submitted_to_Auditor', token: 'AuditorDocs', children: periodNodes('other.auditor', false) },
    { id: 'other.misc', label: 'Misc. Documents', folder: '02_Misc_Documents', token: 'MiscDocs', children: periodNodes('other.misc', false) },
  ] },
];

/** A first-version option of Other Supporting Documents ("other.misc.q3.standalone") → its period ("other.misc.q3"); others unchanged */
const legacy = id => String(id || '').replace(/^(other\.(?:auditor|misc)\.(?:q1|q2h1|q3|q4h2))\.(?:standalone|consolidated)$/, '$1');

module.exports = DS.create({ id: 'fs', name: 'Financial Statements', keyPrefix: 'docfs', module: 'fs_doc', catCode: 'financials', uidPrefix: 'FSU-', zipName: 'Financial_Statements', tree: TREE, legacy });
