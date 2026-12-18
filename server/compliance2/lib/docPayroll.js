/**
 * Documents Management → 4. Payroll (18 Dec 2026, at the user's request). For one company and one financial year, the user picks a
 * month (April … March) and finds:
 *
 *   1. Salary Sheet                  Upload Salary Sheet
 *   2. Compliance
 *        Provident Fund              ECR Copy · Challan Copy · Payment Receipt Copy · Other Supporting Documents
 *        ESIC                        Challan Copy · Payment Receipt Copy · Other Supporting Documents
 *        Professional Tax            Challan Copy · Payment Receipt Copy · Other Supporting Documents   (fields not given by the user —
 *        Labour Welfare Fund         Challan Copy · Payment Receipt Copy · Other Supporting Documents    the ESIC list used; easy to change)
 *
 * Provident Fund is kept PER PF CODE (18 Dec 2026, the user: "we have 2 Provident Fund Code i.e. one is for Ahmedabad and one is for
 * Vadodara"): its four fields are offered once for every PF registration of the company recorded in Companies & GSTINs (type PF, with
 * its City) — splitBy: 'PF' (lib/docSet.js). Folder: … / 01_Provident_Fund / Ahmedabad_GJAHD0075001000 / <file>. A company with no
 * PF code recorded keeps one set of fields; files uploaded before codes were recorded stay where they are ("PF code not chosen").
 *
 * (The user wrote "Three Sub-Section" and named four — PF, ESIC, Professional Tax, Labour Welfare Fund — all four are here; ESIC was
 * "four attachment fields" with three named — the three named are here.)
 *
 * OneDrive (the Payroll category folder, lib/docCategories.js FOLDER_CODE: 15_Labour_and_Payroll), made up front like the rest:
 *
 *   <Company> / FY 2026-27 / 15_Labour_and_Payroll / 01_April / 01_Salary_Sheet / <file>
 *                                                             / 02_Compliance / 01_Provident_Fund / <SC>_FY2026-27_Apr-PF-ECR_<name>_<id>.txt
 *                                                                             / 02_ESIC · 03_Professional_Tax · 04_Labour_Welfare_Fund
 *
 * The attachment fields (ECR Copy, Challan Copy …) have no folder of their own: their files sit in the sub-section's folder, the field
 * in the file name (OneDrive) or in front of it (ZIP: "ECR Copy - ecr.txt"). Months are named 01_April … 12_March so they sort in the
 * order of the financial year. Store: <sp>_docpay_<entity id> (lib/docSet.js).
 */

'use strict';

const DS = require('./docSet');

const MONTHS = [['apr', 'April', 'Apr'], ['may', 'May', 'May'], ['jun', 'June', 'Jun'], ['jul', 'July', 'Jul'], ['aug', 'August', 'Aug'], ['sep', 'September', 'Sep'],
  ['oct', 'October', 'Oct'], ['nov', 'November', 'Nov'], ['dec', 'December', 'Dec'], ['jan', 'January', 'Jan'], ['feb', 'February', 'Feb'], ['mar', 'March', 'Mar']];
const field = (p, f, label, token) => ({ id: `${p}.${f}`, label, token });         // no folder: kept in its sub-section's folder
const payment = p => [field(p, 'challan', 'Challan Copy', 'Challan'), field(p, 'receipt', 'Payment Receipt Copy', 'PaymentReceipt'), field(p, 'other', 'Other Supporting Documents', 'Supporting')];
const SUBS = [['pf', 'Provident Fund', '01_Provident_Fund', 'PF', 'pay_pf', p => [field(p, 'ecr', 'ECR Copy', 'ECR'), ...payment(p)]],
  ['esic', 'ESIC', '02_ESIC', 'ESIC', 'pay_esic', payment], ['pt', 'Professional Tax', '03_Professional_Tax', 'PT', 'pay_pt', payment],
  ['lwf', 'Labour Welfare Fund', '04_Labour_Welfare_Fund', 'LWF', 'pay_lwf', payment]];

/** One top-level node per month of the financial year (April first), each with the salary sheet and the compliance section */
const TREE = MONTHS.map(([m, label, token], i) => ({
  id: m, no: i + 1, label, folder: `${String(i + 1).padStart(2, '0')}_${label}`, token, month: i,
  children: [
    { id: `${m}.salary`, no: 1, label: 'Salary Sheet', folder: '01_Salary_Sheet', token: 'SalarySheet', kind: 'pay_salary' },
    { id: `${m}.compliance`, no: 2, label: 'Compliance', folder: '02_Compliance', token: 'Compliance', skipToken: true, children:
      SUBS.map(([s, sl, sf, st, kind, fields]) => ({ id: `${m}.compliance.${s}`, label: sl, folder: sf, token: st, kind, ...(s === 'pf' ? { splitBy: 'PF' } : {}), children: fields(`${m}.compliance.${s}`) })) },
  ],
}));

module.exports = DS.create({ id: 'payroll', name: 'Payroll', keyPrefix: 'docpay', module: 'pay_doc', catCode: 'labour', uidPrefix: 'PYU-', zipName: 'Payroll', tree: TREE, pick: 'month' });
