/**
 * Management Cash Flow — "Download client list": every client of Client Receivables as an Excel sheet the team fills in and imports
 * back (Client Receivables → Import from Excel). Asked for on 5 Dec 2026.
 *
 * Laid out the way the import reads it (inflowImport.parseWorkbook): a section title per group ("Client Receivables", "… (Inter
 * Company)", "… (Others)"), a heading row with "Branch Name" and "Client Name", then one row per client. The "Client ID" column names
 * the row exactly, so the import lands every row on its own client without matching names. Dates are real Excel dates, Escalation %
 * a percentage cell, amounts numbers.
 */

'use strict';

const XLSX = require('xlsx');
const IC = require('./inflowConfig');

const HEAD = ['Branch Name', 'Client Name', 'Monthly Billing/ Contract Amount/ Budgeted Amount', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date',
  'Escalation Date', 'Escalation %', 'Client Sec. Deposit', 'Invoice Categories (from Zoho)', 'Client ID (do not change)'];
const WIDTH = [30, 44, 22, 14, 14, 14, 14, 11, 16, 36, 30];
const DATE_FIELDS = ['agreement_start', 'agreement_end', 'lockin_end', 'escalation_date'];

const EPOCH = Date.UTC(1899, 11, 30);
const serial = iso => (Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / 86400e3;
const blank = v => v === '' || v === null || v === undefined;

/**
 * view: buildInflow's result (groups with clients, invoices); company: { name }; today: YYYY-MM-DD → xlsx Buffer
 */
function clientListWorkbook({ view, company, today }) {
  const cats = new Map();       // client key → Set of invoice categories in the months shown
  for (const inv of Object.values(view.invoices || {})) {
    if (!cats.has(inv.row)) cats.set(inv.row, new Set());
    if (inv.cat) cats.get(inv.row).add(inv.cat);
  }
  const space = IC.DEFAULTS.space_categories.join(', ');
  const aoa = [
    [`Client list — ${company.name} — downloaded ${today}`],
    [`Fill the white columns and import this file on Management Cash Flow → Client Receivables → Import from Excel. Keep "Client ID" as it is. Monthly Billing/ Contract Amount/ Budgeted Amount: only for ${space} — the amount before the Escalation Date; the app works out each month from it (pro-rata by days inside the agreement period, rising by Escalation % from the Escalation Date and every 12 months after).`],
    [],
  ];
  const rowKinds = [];          // per aoa row: 'data' rows get number formats
  for (const g of view.groups || []) {
    aoa.push([g.label]); rowKinds.push(null);
    aoa.push(HEAD); rowKinds.push(null);
    const list = [...(g.clients || [])].sort((a, b) => String(a.branch).localeCompare(String(b.branch)) || String(a.client).localeCompare(String(b.client)));
    for (const c of list) {
      const linked = c.links && c.links.length;
      const m = c.manual || {};
      aoa.push([
        linked ? (c.zoho_bname || c.branch) : c.branch,
        linked ? (c.zoho_cname || c.client) : c.client,
        blank(m.monthly_amount) ? '' : Number(m.monthly_amount),
        ...DATE_FIELDS.map(f => (blank(m[f]) ? '' : m[f])),
        blank(m.escalation_pct) ? '' : Number(m.escalation_pct),
        blank(m.security_deposit) ? '' : Number(m.security_deposit),
        [...(cats.get(c.key) || [])].sort().join(', '),
        c.id,
      ]);
      rowKinds.push('data');
    }
    aoa.push([]); rowKinds.push(null);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  // formats: dates as Excel dates, Escalation % as a percentage, amounts with separators
  const first = 3;
  rowKinds.forEach((k, i) => {
    if (k !== 'data') return;
    const R = first + i;
    const at = C => ws[XLSX.utils.encode_cell({ r: R, c: C })];
    for (const C of [3, 4, 5, 6]) { const c = at(C); if (c && typeof c.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.v)) { c.t = 'n'; c.v = serial(c.v); c.z = 'dd-mmm-yyyy'; delete c.w; } }
    const p = at(7); if (p && typeof p.v === 'number') { p.v /= 100; p.z = '0.00%'; delete p.w; }
    for (const C of [2, 8]) { const c = at(C); if (c && typeof c.v === 'number') { c.z = '#,##0.00'; delete c.w; } }
  });
  ws['!cols'] = WIDTH.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Client Receivables');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { clientListWorkbook, HEAD };
