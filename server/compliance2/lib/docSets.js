/**
 * Documents Management: the categories built so far that keep documents by company and financial year (lib/docSet.js engine).
 * Each is reached at /docmgmt/<id>/… (docmgmt.js), files are linked as <module> (lib/attachments.js) and filed in its category's FY
 * folder (lib/folders.js routeFile / plan). Add a category here when it is built.
 */

'use strict';

const SETS = [require('./docFinancials'), require('./docPayroll')];
const BY_ID = new Map(SETS.map(s => [s.id, s]));
const BY_MODULE = new Map(SETS.map(s => [s.module, s]));
/** The Documents Management category (side bar id) each set belongs to */
const CATEGORY = { fs: 'financial_statements', payroll: 'payroll' };

module.exports = { SETS, byId: id => BY_ID.get(String(id)) || null, byModule: m => BY_MODULE.get(String(m)) || null, CATEGORY };
