/**
 * Documents Management → the categories in the left side bar (11 Dec 2026, at the user's request): ten built in, in the user's order —
 * Financial Statements, GST, TDS, Payroll, Banking, Insurance, Agreements, Loans, Letters, Audit — plus categories people add; on
 * 18 Dec 2026 Company Master Documents was put FIRST ("remaining all the category to be start after this": 1. Company Master Documents,
 * 2. Financial Statements … 11. Audit; per company, not per year — lib/docMaster.js). What each
 * category holds is built later, one category at a time; every document kept there goes to the company's OneDrive folder like every
 * other document of the module.
 *
 * Store (space-prefixed): <sp>_docmgmt = { added: [{ id, name, by, by_id, at }] }. Nothing is deleted in this module, so a category
 * once added stays.
 */

'use strict';

const U = require('./util');

const KEY = sp => `${sp}_docmgmt`;
const EMPTY = () => ({ added: [] });
const DEFAULTS = [
  ['company_master', 'Company Master Documents'], ['financial_statements', 'Financial Statements'], ['gst', 'GST'], ['tds', 'TDS'], ['payroll', 'Payroll'], ['banking', 'Banking'],
  ['insurance', 'Insurance'], ['agreements', 'Agreements'], ['loans', 'Loans'], ['letters', 'Letters'], ['audit', 'Audit'],
];
const MAX_ADDED = 40;

// Where each category's documents are filed inside a company's FY folder (lib/folders.js CATS codes) — 12 Dec 2026, the user's choice
// "existing + new": existing folders reused (02_GST, 03_TDS, 15_Labour_and_Payroll, 09_Notices_and_Correspondence; Financial Statements
// in 01_Financials), 17_Banking … 21_Audit new, and categories added by users 22, 23 … in the order they were added. All created up
// front by the folder run (Document Folders), like the rest of the structure.
const FOLDER_CODE = { financial_statements: 'financials', gst: 'gst', tds: 'tds', payroll: 'labour', banking: 'banking', insurance: 'insurance', agreements: 'agreements', loans: 'loans', letters: 'notices', audit: 'audit' };
const FIRST_ADDED_FOLDER = 22;
/** The FY folder of every added category: [{ id, code: 'dm_<id>', name: '22_Board_Minutes' }] (fixed by the order of adding — never deleted) */
const addedFolders = doc => ((doc && doc.added) || []).map((c, i) => ({ id: c.id, code: `dm_${c.id}`, name: `${FIRST_ADDED_FOLDER + i}_${String(c.name).replace(/\s+/g, '_')}` }));

/** Every category in side-bar order, numbered: the built-in eleven, then the added ones in the order they were added */
function list(doc) {
  const all = [...DEFAULTS.map(([id, name]) => ({ id, name, builtin: true })),
    ...((doc && doc.added) || []).map(c => ({ id: c.id, name: c.name, builtin: false, by: c.by, at: c.at }))];
  return all.map((c, i) => ({ ...c, no: i + 1 }));
}

/** A category name: 2–60 characters of letters, digits, spaces and & ( ) - . , ' (it later names a OneDrive folder too) */
function cleanName(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length < 2) throw U.httpError(400, 'Type the category name (at least 2 characters)');
  if (s.length > 60) throw U.httpError(400, 'A category name can be at most 60 characters');
  if (!/^[\p{L}\p{N} &()\-.,']+$/u.test(s)) throw U.httpError(400, 'Use letters, numbers, spaces and & ( ) - . , \' only');
  return s;
}

/** Adds a category to `doc` (inside a store transaction); the same name twice (any case, built-in names too) is refused */
function add(doc, rawName, actor) {
  const name = cleanName(rawName);
  if (list(doc).some(c => c.name.toLowerCase() === name.toLowerCase())) throw U.httpError(409, `"${name}" is already a category`);
  doc.added = Array.isArray(doc.added) ? doc.added : [];
  if (doc.added.length >= MAX_ADDED) throw U.httpError(400, `At most ${MAX_ADDED} categories can be added`);
  const c = { id: U.uid('dc_'), name, by: actor.name, by_id: actor.id, at: U.nowIso() };
  doc.added.push(c);
  return c;
}

module.exports = { KEY, EMPTY, DEFAULTS, MAX_ADDED, FOLDER_CODE, FIRST_ADDED_FOLDER, addedFolders, list, cleanName, add };
