/**
 * Management Cash Flow — "Download client list": every client of Client Receivables as an Excel sheet the team fills in and imports
 * back (Client Receivables → Import from Excel). Asked for on 5 Dec 2026; one row per client and Zoho item since 10 Dec 2026.
 *
 * Laid out the way the import reads it (inflowImport.parseWorkbook): a section title per group ("Client Receivables", "… (Inter
 * Company)", "… (Others)"), a heading row with "Branch Name" and "Client Name", then one row per client × item:
 *   - each item line the client already has, with its terms in force today and the date those terms took effect ("Effective From",
 *     blank = from the beginning) — left as it is, it imports back without a change;
 *   - each other item on the client's invoices in the months shown, blank (fill it to start a contract for that item);
 *   - a client with neither gets one blank row.
 * "Client ID" and "Item ID" name the row exactly, so the import lands every row on its own client and item without matching names.
 * Dates are real Excel dates, Escalation % a percentage cell, amounts numbers.
 */

'use strict';

const XLSX = require('xlsx');
const IN = require('./inflow');

const HEAD = ['Branch Name', 'Client Name', 'Monthly Billing/ Contract Amount/ Budgeted Amount', 'Item Name', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date',
  'Escalation Date', 'Escalation %', 'Client Sec. Deposit', 'Effective From (blank = from the beginning)', 'Last invoiced for this item (from Zoho)', 'Client ID (do not change)', 'Item ID (do not change)'];
const WIDTH = [30, 44, 20, 32, 14, 14, 14, 14, 11, 16, 18, 30, 28, 22];
const C_AMOUNT = [2, 9], C_DATE = [4, 5, 6, 7, 10], C_PCT = 8;
const DATE_FIELDS = ['agreement_start', 'agreement_end', 'lockin_end', 'escalation_date'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const EPOCH = Date.UTC(1899, 11, 30);
const serial = iso => (Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / 86400e3;
const blank = v => v === '' || v === null || v === undefined;
const dmy = iso => `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
const inr = n => `₹${Math.round(n).toLocaleString('en-IN')}`;
const itemKey = (id, name) => id || `n:${IN.norm(name)}`;

/** view: buildInflow's result (groups with clients and their contracts, invoices with lines); company: { name }; today: YYYY-MM-DD → xlsx Buffer */
function clientListWorkbook({ view, company, today }) {
  // per client: items on its invoices — the latest month with that item and the item's amount in it
  const seen = new Map();
  for (const inv of Object.values(view.invoices || {})) {
    if (!seen.has(inv.row)) seen.set(inv.row, new Map());
    const m = inv.date.slice(0, 7);
    for (const l of inv.lines || []) {
      const k = itemKey(l.id, l.name);
      const cur = seen.get(inv.row).get(k) || { id: l.id, name: l.name, month: '', amt: 0 };
      if (m > cur.month) { cur.month = m; cur.amt = 0; }
      if (m === cur.month) cur.amt += l.amt;
      seen.get(inv.row).set(k, cur);
    }
  }
  const lastText = s => (s && s.month ? `${MON[Number(s.month.slice(5)) - 1]}-${s.month.slice(2, 4)}: ${inr(s.amt)}` : '');
  const aoa = [
    [`Client list — ${company.name} — downloaded ${dmy(today)}`],
    ['One row per client and item. Fill Monthly Billing/ Contract Amount/ Budgeted Amount (the amount before the Escalation Date) and the other columns for the items that have a contract; leave the rest blank. Effective From: blank = the terms from the beginning; a date = the changed values apply from that date (earlier months keep the earlier terms). To add an item for a client, copy its row and change the Item Name (Zoho\'s item name). Keep "Client ID" and "Item ID" as they are. Then: Management Cash Flow → Client Receivables → Import from Excel.'],
    [],
  ];
  const kinds = [];
  const push = (r, k = null) => { aoa.push(r); kinds.push(k); };
  for (const g of view.groups || []) {
    push([g.label]);
    push(HEAD);
    const list = [...(g.clients || [])].sort((a, b) => String(a.branch).localeCompare(String(b.branch)) || String(a.client).localeCompare(String(b.client)));
    for (const c of list) {
      const linked = c.links && c.links.length;
      const base = [linked ? (c.zoho_bname || c.branch) : c.branch, linked ? (c.zoho_cname || c.client) : c.client];
      const items = seen.get(c.key) || new Map();
      const done = new Set();
      for (const k of c.contracts || []) {
        const t = k.now || {};
        const since = [...(k.versions || [])].filter(v => v.from && v.from <= today).map(v => v.from).sort().pop() || '';
        const key = itemKey(k.item_id, k.item_name);
        done.add(key);
        push([...base, blank(t.monthly_amount) ? '' : Number(t.monthly_amount), k.item_name || '', ...DATE_FIELDS.map(f => (blank(t[f]) ? '' : t[f])),
          blank(t.escalation_pct) ? '' : Number(t.escalation_pct), blank(t.security_deposit) ? '' : Number(t.security_deposit), since, lastText(items.get(key)), c.id, k.item_id || ''], 'data');
      }
      for (const [key, s] of [...items].sort((a, b) => b[1].amt - a[1].amt)) {
        if (done.has(key)) continue;
        push([...base, '', s.name, '', '', '', '', '', '', '', lastText(s), c.id, s.id || ''], 'data');
        done.add(key);
      }
      if (!done.size) push([...base, '', '', '', '', '', '', '', '', '', '', c.id, ''], 'data');
    }
    push([]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  kinds.forEach((k, i) => {
    if (k !== 'data') return;
    const R = 3 + i;
    const at = C => ws[XLSX.utils.encode_cell({ r: R, c: C })];
    for (const C of C_DATE) { const c = at(C); if (c && typeof c.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.v)) { c.t = 'n'; c.v = serial(c.v); c.z = 'dd-mmm-yyyy'; delete c.w; } }
    const p = at(C_PCT); if (p && typeof p.v === 'number') { p.v /= 100; p.z = '0.00%'; delete p.w; }
    for (const C of C_AMOUNT) { const c = at(C); if (c && typeof c.v === 'number') { c.z = '#,##0.00'; delete c.w; } }
  });
  ws['!cols'] = WIDTH.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Client Receivables');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { clientListWorkbook, HEAD };
