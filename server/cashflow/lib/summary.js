'use strict';

/**
 * Management Cash Flow — Cashflow Summary (21 Dec 2026): the user's "Cashflow Summery.xlsx" (sheet "Cashflow Summery").
 *
 * Inflow and outflow rows down the left; every month carries five columns:
 *   (A) Budget Amt.      typed by hand, for the whole company (a branch chosen → blank); a changed amount keeps the earlier ones
 *                        with their date and name, for reference
 *   (B) Actual Amt.      from the tabs: invoice / bill amount LESS TDS (and less credit notes / vendor credits and write-offs applied),
 *                        so (B) − (C) is the Outstanding the tab shows (the user's choice: TDS belongs to the "TDS Payables" row)
 *   (C) Paid Amount      received on the month's invoices / paid on the month's bills, as of the chosen date
 *   (A) − (C), (B) − (C) worked out
 * Bank balances (the format's own notes): (B) = the opening balance of the month (Zoho closing of the day before) from Bank Balances,
 * (C) = 0, and both balance columns show that bank balance; a month not begun yet has no bank figure.
 * Rows without a tab yet carry the Budget only (the user's choice). Added rows: Other Inflows lines (their amount = (B), (C) typed)
 * and outflow lines added here ((A), (B), (C) typed). Bills and invoices sit in the month of their date, as on every tab.
 *
 * The combined months (22 Dec 2026, the user: "April 26 to Oct 26 (Combined Months)" before Nov-26): a block keyed "2026-04..2026-10"
 * is a column like a month. (B) and (C) are the tabs' block cells; the bank balance is the opening of its first month; (A) and the other
 * typed columns are typed for the block as a whole — and an amount typed for a month or a block inside it counts too (the opening month
 * moved later: Nov-26's Budget is then part of "Apr-26 to Nov-26").
 */

const { r2 } = require('./inflow');
const M = require('./months');

const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const MEASURES = ['a', 'b', 'c', 'ab', 'bc'];
const FIELDS = ['a', 'b', 'c'];
const EARLIER_KEPT = 10;

/** The rows of the format, in its order. src: bank | receivables | register | none; tab: where (B) and (C) come from */
const IN_ROWS = [
  { key: 'bank_current', label: 'Bank Balance in Current Accounts', src: 'bank', bank: 'current', tab: 'bank', from: 'Bank Balances' },
  { key: 'bank_escrow', label: 'Bank Balance in ESCROW Accounts', src: 'bank', bank: 'escrow', tab: 'bank', from: 'Bank Balances' },
  { key: 'rec_regular', label: 'Client Receivables', src: 'receivables', group: 'regular', tab: 'receivables', from: 'Client Receivables' },
  { key: 'rec_intercompany', label: 'Client Receivables (Inter Company)', src: 'receivables', group: 'intercompany', tab: 'receivables', from: 'Client Receivables' },
  { key: 'rec_other', label: 'Client Receivables (Other)', src: 'receivables', group: 'other', tab: 'receivables', from: 'Client Receivables' },
];
const OUT_ROWS = [
  { key: 'rent', label: 'Rent Payables', src: 'register', register: 'rent', tab: 'rent', from: 'Rent Expense (Rent and Maintenance (CAM))' },
  { key: 'electricity', label: 'Electricity Payables', src: 'register', register: 'electricity', tab: 'electricity', from: 'Electricity Charges' },
  { key: 'salary', label: 'Salary & Wages Payables', src: 'none' },
  { key: 'property_tax', label: 'Property Tax Payables', src: 'none', pending: 'Property Tax' },
  { key: 'brokerage', label: 'Brokerage Charges Payables', src: 'register', register: 'brokerage', tab: 'brokerage', from: 'Brokerage Charges (bills by bill date)' },
  { key: 'consultancy', label: 'General Consultancy Charges Payables', src: 'none', pending: 'Gen. Consultancy Charges' },
  { key: 'recurring', label: 'Recurring Expenses Payables', src: 'register', register: 'recurring', tab: 'recurring', from: 'Recurring Expense' },
  { key: 'amc', label: 'Recurring AMC Payables', src: 'register', register: 'amc', tab: 'amc', from: 'Recurring AMC Expense' },
  { key: 'repairs', label: 'Repairs & Maintenance Payables', src: 'none' },
  { key: 'loan_emi', label: 'Loan EMI Payables', src: 'none' },
  { key: 'gst', label: 'GST Payables', src: 'none' },
  { key: 'tds', label: 'TDS Payables', src: 'none' },
  { key: 'pf_esic_pt', label: 'PF, ESIC & PT Payables', src: 'none' },
  { key: 'reimbursement', label: 'Employees Reimbursement Payables', src: 'none' },
  { key: 'ronak', label: 'Ronak Payables', src: 'none' },
  { key: 'petty_cash', label: 'Petty Cash Payables', src: 'none' },
  { key: 'deposit_refunds', label: 'Other Deposits Refunds', src: 'none' },
  { key: 'marketing', label: 'Marketing Expense Payables', src: 'none', pending: 'Marketing Expense' },
  { key: 'intercompany_pay', label: 'Payables to Inter Company', src: 'none', pending: 'Inter Company Expense' },
  { key: 'developer_deposit', label: 'Security Deposit Payable to Developer', src: 'none', pending: 'Developer Security Deposit' },
];
const FIXED = new Map([...IN_ROWS.map(r => [r.key, { ...r, side: 'in' }]), ...OUT_ROWS.map(r => [r.key, { ...r, side: 'out' }])]);
const REGISTER_KEYS = [...new Set(OUT_ROWS.filter(r => r.register).map(r => r.register))];

/** Which columns a row's user types: (A) everywhere; an Other Inflows line also (C); an outflow line added here (A), (B) and (C) */
function typedOf(rowKey) {
  if (FIXED.has(rowKey)) return ['a'];
  if (/^other:[\w-]{1,60}$/.test(rowKey)) return ['a', 'c'];
  if (/^custom:[\w-]{1,60}$/.test(rowKey)) return FIELDS;
  return [];
}

/**
 * A typed amount changed: the entry { amount, by, at, earlier: [{ amount, by, at }] } — the previous amount goes to the front of
 * `earlier` (newest first, the last ten). amount null = cleared (the earlier amounts stay for reference). → the new entry, or null
 * when nothing changed.
 */
function setTyped(entry, amount, by, at) {
  const cur = entry && entry.amount !== undefined ? entry.amount : null;
  if (cur === amount) return null;
  const earlier = entry && (cur !== null || (entry.earlier || []).length) ? [{ amount: cur, by: entry.by || '', at: entry.at || '' }, ...(entry.earlier || [])] : [];
  return { amount, by, at, earlier: earlier.filter(e => e.amount !== null || e.at).slice(0, EARLIER_KEPT) };
}

const blank = () => ({ a: null, b: null, c: null, ab: null, bc: null, n: 0 });
const add = (x, y) => (x === null && y === null ? null : r2((x || 0) + (y || 0)));

/**
 * months; branch ('' = all branches); bank: { month → bankView of the opening of the month (Zoho closing of the day before) };
 * groups (Client Receivables); others (Other Inflows lines); registers: { rent | electricity | brokerage | recurring | amc → [tables] };
 * doc (csum_<company>: { cells: { row → { month → { a|b|c → entry } } }, rows: { id → added outflow line } })
 * → { rows: [{ key, side, label, src, tab, from, pending, typed, cells: { month → { a, b, c, ab, bc, n, set: { a|b|c → entry } } } }],
 *     totals: { in, out, net: { month → measures } }, branches }
 */
function buildSummary({ months, branch = '', bank = {}, groups = [], others = [], registers = {}, doc = {} }) {
  const all = !branch;
  const typedCell = (rowKey, m) => (((doc.cells || {})[rowKey] || {})[m]) || {};
  const amountOf = e => (e && e.amount !== undefined && e.amount !== null ? e.amount : null);
  /** A typed column of a month (its own entry); of a block: its own entry plus those of the months / blocks inside it → { amount, within } */
  const typedAmount = (rowKey, key, f) => {
    const p = M.periodOf(key);
    if (!p) return { amount: amountOf(typedCell(rowKey, key)[f]), within: [] };
    let amount = null;
    const within = [];
    for (const [k, c] of Object.entries((doc.cells || {})[rowKey] || {})) {
      const q = M.isMonth(k) ? { from: k, to: k } : M.periodOf(k);
      if (!q || q.from < p.from || q.to > p.to) continue;
      const a = amountOf((c || {})[f]);
      if (a === null) continue;
      amount = r2((amount || 0) + a);
      if (k !== key) within.push({ key: k, amount: a });
    }
    within.sort((x, y) => x.key.localeCompare(y.key));
    return { amount, within };
  };
  /** An Other Inflows line's amount for a month or a block (its months added up) */
  const otherAmount = (amounts, key) => {
    const p = M.periodOf(key);
    const list = (p ? p.months : [key]).map(m => amounts && amounts[m]).filter(a => a !== undefined && a !== null && Number(a));
    return list.length ? r2(list.reduce((t, a) => t + Number(a), 0)) : null;
  };
  const inBranch = b => all || b === branch;

  // the sums behind (B) and (C) for a month: receivables and registers
  const sumCells = (lines, m, net) => {
    const cs = lines.map(l => l.cells[m]).filter(Boolean);
    const n = sum(cs, c => c.n);
    if (!n) return null;
    return { b: r2(sum(cs, net)), c: r2(sum(cs, c => c.received)), n };
  };

  const rowView = (def, extra = {}) => {
    const cells = {};
    for (const m of months) {
      const cell = blank();
      const t = typedCell(def.key, m);
      const typed = typedOf(def.key);
      cell.set = {};
      if (all) for (const f of typed) if (t[f]) cell.set[f] = t[f];      // the typed amounts belong to the whole company
      const typedOfCell = f => {
        const x = typedAmount(def.key, m, f);
        if (x.within.length) (cell.within = cell.within || {})[f] = x.within;
        return x.amount;
      };
      if (all) cell.a = typedOfCell('a');
      if (def.src === 'bank') {
        const x = all ? bank[m] : null;
        const g = x && x[def.bank];
        // a balance only when at least one account was read; an account that could not be read flags the month
        if (g && g.count && (g.attention || []).length < g.count) { cell.b = r2(g.total); cell.c = 0; cell.n = g.count; }
        if (g && g.incomplete) { cell.incomplete = true; cell.attention = g.attention || []; }
      } else if (def.src === 'receivables') {
        const grp = groups.find(x => x.key === def.group);
        // (B) = receivable after TDS less credit notes and write-offs → (B) − (C) = the tab's Outstanding Amount
        const s = grp ? sumCells(grp.clients.filter(c => inBranch(c.branch)), m, c => c.rec - c.credits - (c.wo || 0)) : null;
        if (s) Object.assign(cell, s);
      } else if (def.src === 'register') {
        const lines = (registers[def.register] || []).flatMap(t => t.rows).filter(l => inBranch(l.branch));
        const s = sumCells(lines, m, c => c.rec - c.credits);
        if (s) Object.assign(cell, s);
      } else if (def.src === 'other') {
        const amt = all ? otherAmount(extra.amounts, m) : null;
        if (amt !== null) { cell.b = amt; cell.n = 1; }
        if (all) cell.c = typedOfCell('c');
      } else if (def.src === 'custom') {
        if (all) { cell.b = typedOfCell('b'); cell.c = typedOfCell('c'); }
      }
      if (def.src === 'bank') { cell.ab = cell.b; cell.bc = cell.b; }       // the format: both balances = the bank balance
      else {
        cell.ab = cell.a === null ? null : r2(cell.a - (cell.c || 0));
        cell.bc = cell.b === null ? null : r2(cell.b - (cell.c || 0));
      }
      cells[m] = cell;
    }
    return { key: def.key, side: def.side, label: def.label, src: def.src, tab: def.tab || '', from: def.from || '', pending: def.pending || '',
      typed: typedOf(def.key), cells, ...extra.meta };
  };

  const rows = [];
  for (const d of IN_ROWS) rows.push(rowView({ ...d, side: 'in' }));
  for (const o of others) {
    rows.push(rowView({ key: `other:${o.id}`, side: 'in', label: o.name, src: 'other', tab: 'others', from: 'Other Inflows' },
      { amounts: o.amounts || {}, meta: { added: 'other', id: o.id, notes: o.notes || '' } }));
  }
  for (const d of OUT_ROWS) rows.push(rowView({ ...d, side: 'out' }));
  const added = Object.values(doc.rows || {}).filter(r => r && !r.deleted).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const r of added) {
    rows.push(rowView({ key: `custom:${r.id}`, side: r.side === 'in' ? 'in' : 'out', label: r.name, src: 'custom' },
      { meta: { added: 'custom', id: r.id, notes: r.notes || '', created_by: r.created_by || '', created_at: r.created_at || '' } }));
  }

  // totals: Total Inflow, Total Outflow, Net (Inflow − Outflow), per measure (a column with no figure at all stays blank)
  const totalOf = side => {
    const out = {};
    for (const m of months) {
      const t = {};
      for (const k of MEASURES) t[k] = rows.filter(r => r.side === side).reduce((s, r) => add(s, r.cells[m][k]), null);
      out[m] = t;
    }
    return out;
  };
  const tin = totalOf('in'), tout = totalOf('out');
  const net = {};
  for (const m of months) {
    net[m] = {};
    for (const k of MEASURES) net[m][k] = tin[m][k] === null && tout[m][k] === null ? null : r2((tin[m][k] || 0) - (tout[m][k] || 0));
  }

  const branches = new Set();
  for (const g of groups) for (const c of g.clients) if (c.branch) branches.add(c.branch);
  for (const tables of Object.values(registers)) for (const t of tables) for (const l of t.rows) if (l.branch) branches.add(l.branch);
  return { rows, totals: { in: tin, out: tout, net }, branches: [...branches].sort((a, b) => a.localeCompare(b)) };
}

module.exports = { IN_ROWS, OUT_ROWS, FIXED, REGISTER_KEYS, MEASURES, FIELDS, typedOf, setTyped, buildSummary };
