/**
 * Documents Management → the categories in the left side bar (11 Dec 2026, at the user's request): ten built in, in the user's order —
 * Financial Statements, GST, TDS, Payroll, Banking, Insurance, Agreements, Loans, Letters, Audit — plus categories people add. What each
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
  ['financial_statements', 'Financial Statements'], ['gst', 'GST'], ['tds', 'TDS'], ['payroll', 'Payroll'], ['banking', 'Banking'],
  ['insurance', 'Insurance'], ['agreements', 'Agreements'], ['loans', 'Loans'], ['letters', 'Letters'], ['audit', 'Audit'],
];
const MAX_ADDED = 40;

/** Every category in side-bar order, numbered: the built-in ten, then the added ones in the order they were added */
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

module.exports = { KEY, EMPTY, DEFAULTS, MAX_ADDED, list, cleanName, add };
