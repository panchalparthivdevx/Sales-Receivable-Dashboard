/**
 * Management Cash Flow — importing the user's populated "Client Receivables" sheet (same layout as Cashflow Format.xlsx).
 *
 * The sheet is read by its headings, not fixed cells: a section title in column A ("Client Receivables", "Client Receivables (Inter
 * Company)", "Client Receivables (Others)"), then a heading row with "Branch Name" and "Client Name", then client rows until the next
 * section. Only the hand-kept columns are taken (Monthly Billing …, the four dates, Escalation %, Client Sec. Deposit); the monthly
 * invoice columns always come from Zoho.
 *
 * Each row is matched to a Zoho customer (same name; else the only customer whose name contains it or is contained in it) and branch.
 * A matched row lands on that customer + branch's row, so importing twice never makes two rows; an unmatched row becomes a client of
 * its own (shown as "not linked to Zoho") and is found again by its name and branch on the next import.
 * A field the team changed in the app is never overwritten by an import (it is reported instead); a field that came from an earlier
 * import is updated when the file differs.
 */

'use strict';

const XLSX = require('xlsx');
const IN = require('./inflow');
const IC = require('./inflowConfig');
const K = require('./contracts');

const norm = IN.norm;
const pad = n => String(n).padStart(2, '0');
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function excelDate(v) {
  const p = XLSX.SSF.parse_date_code(v);
  return p && p.y > 1900 ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : '';
}
/** A date cell → YYYY-MM-DD ('' when empty; null when it cannot be read) */
function toDate(cell) {
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return '';
  if (typeof cell.v === 'number') return excelDate(cell.v) || null;
  if (cell.v instanceof Date) return `${cell.v.getFullYear()}-${pad(cell.v.getMonth() + 1)}-${pad(cell.v.getDate())}`;
  const s = String(cell.v).trim();
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s))) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${pad(m[2])}-${pad(m[1])}`; }
  if ((m = /^(\d{1,2})[-\s/]([A-Za-z]{3,4})[a-z]*[-\s/,]*(\d{2,4})$/.exec(s)) && MON[m[2].toLowerCase()]) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${pad(MON[m[2].toLowerCase()])}-${pad(m[1])}`; }
  return null;
}
function toAmount(cell) {
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return '';
  if (typeof cell.v === 'number') return Math.round(cell.v * 100) / 100;
  const s = String(cell.v).replace(/[₹,\s]|rs\.?|inr/gi, '');
  if (s === '' || s === '-') return '';
  const n = Number(s.replace(/^\((.*)\)$/, '-$1'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
function toPct(cell) {
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return { v: '' };
  const w = String(cell.w || '');
  if (typeof cell.v === 'number') {
    if (w.includes('%') || (cell.v > 0 && cell.v < 1)) return { v: Math.round(cell.v * 10000) / 100, note: w.includes('%') ? '' : 'read as a fraction' };
    return { v: cell.v };
  }
  const n = Number(String(cell.v).replace(/[%\s]/g, ''));
  return Number.isFinite(n) ? { v: n } : { v: null };
}

/** A month heading cell (an Excel date such as Nov-26, or text "Nov-26" / "November/26") → YYYY-MM */
function monthOfHeader(c) {
  if (!c || c.v === undefined || c.v === null || c.v === '') return null;
  if (typeof c.v === 'number') return c.v > 30000 && c.v < 80000 ? (excelDate(c.v) || '').slice(0, 7) || null : null;
  const m = /^([A-Za-z]{3,9})[\s\-/'’]*(\d{2}|\d{4})$/.exec(String(c.w ?? c.v).trim());
  const mo = m && MON[m[1].slice(0, 3).toLowerCase()];
  return mo ? `${m[2].length === 2 ? `20${m[2]}` : m[2]}-${pad(mo)}` : null;
}

const HEAD = [
  ['branch', t => t === 'branch name' || t === 'branch'],
  ['client', t => t === 'client name' || t === 'client' || t === 'customer name'],
  ['monthly_amount', t => /monthly|contract amount|budgeted/.test(t)],
  ['agreement_start', t => /agreement start|start date/.test(t)],
  ['agreement_end', t => /agreement end|end date/.test(t) && !/lock/.test(t)],
  ['lockin_end', t => /lock ?in/.test(t)],
  ['escalation_date', t => /escalation date/.test(t)],
  ['escalation_pct', t => /escalation/.test(t) && /%|percent|pct/.test(t)],
  ['security_deposit', t => /deposit/.test(t)],
  ['row_id', t => /^client id\b/.test(t)],            // the downloaded client list's own key (exact match, no name matching)
  ['item_id', t => /^item id\b/.test(t)],             // the Zoho item of the line (downloaded list)
  ['item_name', t => t === 'item' || /^item name\b/.test(t)],
  ['effective_from', t => /^effective( from| date)?\b/.test(t)],
];
const KIND = { monthly_amount: 'amount', security_deposit: 'amount', escalation_pct: 'pct', agreement_start: 'date', agreement_end: 'date', lockin_end: 'date', escalation_date: 'date' };

/** The workbook → { sheet, sections: { regular: [...], intercompany: [...], other: [...] }, warnings } */
function parseWorkbook(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: false }); } catch (e) { throw Object.assign(new Error(`The file could not be read as an Excel workbook: ${e.message}`), { status: 400 }); }
  const isHead = (ws, R, C0, C1) => { const t = []; for (let C = C0; C <= C1; C++) { const c = ws[XLSX.utils.encode_cell({ r: R, c: C })]; if (c) t.push(norm(c.w ?? c.v)); } return t.includes('client name') && t.some(x => x === 'branch name' || x === 'branch'); };
  let sheet = null;
  for (const n of [...wb.SheetNames.filter(s => /client\s*receiv/i.test(s)), ...wb.SheetNames]) {
    const ws = wb.Sheets[n];
    if (!ws || !ws['!ref']) continue;
    const r = XLSX.utils.decode_range(ws['!ref']);
    for (let R = r.s.r; R <= Math.min(r.e.r, r.s.r + 200); R++) if (isHead(ws, R, r.s.c, Math.min(r.e.c, r.s.c + 60))) { sheet = n; break; }
    if (sheet) break;
  }
  if (!sheet) throw Object.assign(new Error('No sheet with the Client Receivables headings ("Branch Name", "Client Name") was found in the file'), { status: 400 });
  const ws = wb.Sheets[sheet];
  const rg = XLSX.utils.decode_range(ws['!ref']);
  const lastC = Math.min(rg.e.c, rg.s.c + 80);
  const sections = { regular: [], intercompany: [], other: [] };
  const warnings = [];
  let group = null, cols = null;
  for (let R = rg.s.r; R <= rg.e.r; R++) {
    const cell = C => ws[XLSX.utils.encode_cell({ r: R, c: C })];
    const text = C => { const c = cell(C); return c ? String(c.w ?? c.v ?? '').trim() : ''; };
    const first = norm(text(rg.s.c));
    if (/^client receivables?\b/.test(first) && !isHead(ws, R, rg.s.c, lastC)) {
      group = /inter ?company/.test(first) ? 'intercompany' : /\bothers?\b/.test(first) ? 'other' : 'regular';
      cols = null;
      continue;
    }
    if (isHead(ws, R, rg.s.c, lastC)) {
      cols = {};
      for (let C = rg.s.c; C <= lastC; C++) {
        const t = norm(text(C));
        if (!t) continue;
        for (const [k, test] of HEAD) if (cols[k] === undefined && test(t)) { cols[k] = C; break; }
      }
      // month blocks: a month heading (Nov-26 …) spans its columns; a "Monthly Billing …" heading in the row below, inside a block,
      // is that month's own amount (the screen's layout). A single column D (the workbook's layout) is the every-month amount.
      cols.byMonth = {};
      let cur = null;
      for (let C = rg.s.c; C <= lastC; C++) {
        const m = monthOfHeader(cell(C));
        if (m) cur = m;
        if (!cur) continue;
        const below = ws[XLSX.utils.encode_cell({ r: R + 1, c: C })];
        if (/monthly|contract amount|budget/.test(norm(below ? below.w ?? below.v : ''))) cols.byMonth[C] = cur;
      }
      if (!group) group = 'regular';
      continue;
    }
    if (!cols || cols.client === undefined) continue;
    const client = text(cols.client);
    if (!client || /^(sub ?)?total\b/i.test(client) || /claude remarks/i.test(client)) continue;
    const row = { row: R + 1, group, client, branch: cols.branch !== undefined ? text(cols.branch) : '', row_id: cols.row_id !== undefined ? text(cols.row_id) : '',
      item_id: cols.item_id !== undefined ? text(cols.item_id) : '', item_name: cols.item_name !== undefined ? text(cols.item_name) : '', effective_from: '', values: {}, problems: [] };
    if (cols.effective_from !== undefined) {
      const e = toDate(cell(cols.effective_from));
      if (e === null) row.problems.push(`Effective From "${text(cols.effective_from)}" could not be read — the row was left out`);
      else row.effective_from = e;
      if (e === null) { row.skip = true; }
    }
    for (const f of IC.MANUAL_FIELDS) {
      if (cols[f] === undefined) continue;
      const c = cell(cols[f]);
      let v;
      if (KIND[f] === 'amount') v = toAmount(c);
      else if (KIND[f] === 'date') v = toDate(c);
      else { const p = toPct(c); v = p.v; if (p.note) row.problems.push(`${IC.FIELD_LABEL[f]} ${p.note}`); }
      if (v === null) { row.problems.push(`${IC.FIELD_LABEL[f]} "${text(cols[f])}" could not be read — left out`); continue; }
      if (v !== '') row.values[f] = v;
    }
    row.byMonth = {};
    for (const [C, m] of Object.entries(cols.byMonth || {})) {
      const v = toAmount(cell(Number(C)));
      if (v === null) row.problems.push(`Monthly Billing for ${m} "${text(Number(C))}" could not be read — left out`);
      else if (v !== '') row.byMonth[m] = v;
    }
    sections[group].push(row);
  }
  const total = Object.values(sections).reduce((s, a) => s + a.length, 0);
  if (!total) warnings.push('The headings were found but no client rows below them.');
  return { sheet, sections, warnings, rows: total };
}

// ── Matching and applying ─────────────────────────────────────────────────────

/** Customer by name: same name (preferring one with invoices) → else the only one containing / contained in it */
function findCustomer(name, customers, withInvoices) {
  const n = norm(name);
  if (!n) return null;
  const exact = customers.filter(c => norm(c.name) === n);
  if (exact.length) return { c: exact.find(c => withInvoices.has(c.id)) || exact[0], how: 'same name' };
  const near = customers.filter(c => { const x = norm(c.name); return x && (x.includes(n) || n.includes(x)) && Math.min(x.length, n.length) >= 6; });
  const nearInv = near.filter(c => withInvoices.has(c.id));
  if (nearInv.length === 1) return { c: nearInv[0], how: 'similar name' };
  if (near.length === 1) return { c: near[0], how: 'similar name' };
  return null;
}
function findBranch(name, branches) {
  const n = norm(name);
  if (!n) return null;
  const exact = branches.filter(b => norm(b.name) === n);
  if (exact.length === 1) return { b: exact[0], how: 'same name' };
  const near = branches.filter(b => { const x = norm(b.name); return x && (x.includes(n) || n.includes(x)) && Math.min(x.length, n.length) >= 4; });
  return near.length === 1 ? { b: near[0], how: 'similar name' } : null;
}

const sameItem = (c, it) => (it.item_id && c.item_id ? c.item_id === it.item_id : norm(c.item_name) === norm(it.item_name));
/**
 * The Zoho item of a file row: its Item ID (downloaded list) when the Item Name still names that item — a row copied to add another
 * item for the client, with only the name changed, goes by the name — else the Item Name among Zoho's items (same name; else the
 * only one containing it or contained in it); else the name as written.
 */
function resolveItem(x, items) {
  const id = String(x.item_id || '').trim(), name = String(x.item_name || '').trim();
  if (/^\d{1,25}$/.test(id)) {
    const z = items.find(i => i.id === id);
    if (!name || !z || norm(z.name) === norm(name)) return { item_id: id, item_name: (z && z.name) || name };
  }
  if (!name) return { item_id: '', item_name: '' };
  const n = norm(name);
  const exact = items.filter(i => norm(i.name) === n);
  if (exact.length) return { item_id: exact[0].id, item_name: exact[0].name };
  const near = items.filter(i => { const t = norm(i.name); return t && (t.includes(n) || n.includes(t)) && Math.min(t.length, n.length) >= 5; });
  if (near.length === 1) return { item_id: near[0].id, item_name: near[0].name, problem: `Item "${name}" read as Zoho's "${near[0].name}"` };
  return { item_id: '', item_name: name, problem: items.length ? `Item "${name}" is not among Zoho's items — kept by its name (pick the item in the app to compare with invoices)` : '' };
}

/**
 * Applies the parsed sections to a company's inflow document (a copy — the caller decides whether to keep it).
 *   customers   Zoho customers [{id,name}]          branches   Zoho branches [{id,name}] (empty for an organisation without branches)
 *   pairs       Map customer id → Set of branch ids seen on its invoices (to pick the branch when the file has none / to prefer)
 * → report { actions, counts }
 */
function applyImport(doc, parsed, { customers = [], branches = [], items = [], pairs = new Map(), by = 'import', at = new Date().toISOString(), newId, file = '', icNames = IC.DEFAULTS.intercompany_names }) {
  doc.clients = doc.clients || {};
  const withInvoices = new Set(pairs.keys());
  const noBranches = !branches.length;
  const actions = [];
  const seen = new Set();
  const counts = { created: 0, updated: 0, unchanged: 0, duplicate: 0, unlinked: 0, kept_app_edits: 0 };
  const { claim } = IN.claims(doc);
  const labelKey = (client, branch) => `${norm(client)}|${norm(branch)}`;
  const byLabel = new Map();
  for (const r of Object.values(doc.clients)) if (!r.deleted && !IN.linksOf(r).length) byLabel.set(labelKey(r.client_label, r.branch_label), r.id);

  for (const g of IC.GROUP_KEYS) {
    for (const x of parsed.sections[g] || []) {
      const a = { row: x.row, group: g, client: x.client, branch: x.branch, problems: [...x.problems], changes: [], kept: [] };
      // a row of the downloaded client list: its Client ID names the row (a kept row, or a Zoho customer + branch not kept yet)
      const rid = String(x.row_id || '').trim();
      const ridRow = rid && doc.clients[rid] && !doc.clients[rid].deleted ? doc.clients[rid] : null;
      const ridZ = !ridRow && /^z:[^:]+:[^:]+$/.test(rid) ? IN.linksOf({ id: rid })[0] : null;
      const cm = ridRow || ridZ ? null : findCustomer(x.client, customers, withInvoices);
      let bm = null;
      if (cm && !noBranches) {
        bm = findBranch(x.branch, branches);
        if (!bm) {
          const seenB = [...(pairs.get(cm.c.id) || [])];
          if (seenB.length === 1) { const b = branches.find(y => y.id === seenB[0]); if (b) bm = { b, how: x.branch ? 'the customer\'s only invoicing branch (file branch not found)' : 'the customer\'s only invoicing branch' }; }
        }
      }
      let id;
      if (ridRow) {
        id = rid;
        a.match = { customer: ridRow.zoho_cname || ridRow.client_label || x.client, customer_how: 'Client ID', branch: ridRow.zoho_bname || ridRow.branch_label || x.branch, branch_how: 'Client ID' };
        if (!IN.linksOf(ridRow).length) a.unlinked = true;
      } else if (ridZ) {
        id = claim.get(IN.linkKey(ridZ.cust, ridZ.bid)) || rid;
        a.match = { customer: x.client, customer_how: 'Client ID', branch: x.branch, branch_how: 'Client ID' };
      } else if (cm && (bm || noBranches)) {
        const bid = noBranches ? '' : bm.b.id;
        id = claim.get(IN.linkKey(cm.c.id, bid)) || IN.autoId(cm.c.id, bid);
        a.match = { customer: cm.c.name, customer_how: cm.how, branch: bm ? bm.b.name : '', branch_how: bm ? bm.how : '' };
      } else {
        id = byLabel.get(labelKey(x.client, x.branch)) || null;
        a.unlinked = true;
        a.problems.push(cm ? `Customer found in Zoho (${cm.c.name}) but not the branch "${x.branch || '(blank)'}" — added as a client not linked to Zoho; link it in the client's details` : 'No Zoho customer with this name — added as a client not linked to Zoho; link it in the client\'s details');
      }
      // the item of the line: the Item ID of the downloaded list, else the Item Name found among Zoho's items
      const it = resolveItem(x, items);
      if (it.problem) a.problems.push(it.problem);
      a.item = it.item_name || '';
      const itemKey = it.item_id || norm(it.item_name) || '-';
      const dupKey = `${id || labelKey(x.client, x.branch)}|${itemKey}`;
      if (seen.has(dupKey)) { a.action = 'duplicate'; a.problems.push('The same client, branch and item appear earlier in the file — this row was skipped'); counts.duplicate++; actions.push(a); continue; }
      seen.add(dupKey);
      if (x.skip) { a.action = 'unchanged'; counts.unchanged++; actions.push(a); continue; }
      let row = id ? doc.clients[id] : null;
      const isNew = !row || row.deleted;
      // nothing filled in (most rows of a downloaded client list) and in its usual group: nothing to keep
      const hasData = Object.keys(x.values).length || Object.keys(x.byMonth || {}).length;
      if (isNew && !a.unlinked && !hasData && IN.autoGroup(a.match.customer || x.client, icNames) === g) {
        a.id = id; a.action = 'unchanged'; counts.unchanged++; actions.push(a); continue;
      }
      if (isNew) {
        if (!id) id = newId('cl');
        row = { id, source: a.unlinked ? 'import' : 'zoho', created_by: by, created_at: at, src: {}, history: [], contracts: [] };
        if (a.unlinked) { row.links = []; row.client_label = x.client; row.branch_label = x.branch; row.src.client_label = 'import'; row.src.branch_label = 'import'; byLabel.set(labelKey(x.client, x.branch), id); }
        else { row.zoho_cname = a.match.customer; row.zoho_bname = a.match.branch; }
        doc.clients[id] = row;
      }
      K.migrateRow(row);
      row.src = row.src || {};
      const hist = [];
      const via = `import${file ? ` (${file})` : ''}`;
      // the client's line for this item: same item; else its one line without an item (it gets the item); else a new line
      const live = row.contracts.filter(c => !c.deleted);
      let c = live.find(k => (it.item_id || it.item_name) && sameItem(k, it));
      if (!c && (it.item_id || it.item_name)) c = live.find(k => !k.item_id && !k.item_name);
      if (!c && !(it.item_id || it.item_name) && live.length === 1) c = live[0];
      let newLine = false;
      if (c && (it.item_id || it.item_name) && !c.item_id && !c.item_name) {
        c.item_id = it.item_id; c.item_name = it.item_name;
        hist.push({ at, by, field: 'Item Name', from: null, to: it.item_name, via }); a.changes.push('item_name');
      }
      if (!c && hasData) {
        c = { id: newId('ct'), item_id: it.item_id, item_name: it.item_name, versions: [], by_month: {}, src_by_month: {}, created_by: by, created_at: at };
        row.contracts.push(c); newLine = true;
        hist.push({ at, by, field: `Item line added: ${it.item_name || '(item not chosen)'}`, from: null, to: it.item_name || '(item not chosen)', via });
      }
      if (c) {
        // the row's values are the terms from its Effective From (blank = from the beginning)
        try {
          const r = K.applyTerms(c, x.values, { from: x.effective_from || '', via: 'import', by, at, guard: !newLine });
          for (const ch of r.changes) {
            hist.push({ at, by, field: `${c.item_name || '(item not chosen)'} · ${K.LABEL[ch.field] || ch.field}`, from: ch.from_value, to: ch.to, effective: ch.effective || 'from the beginning', via });
            a.changes.push(ch.field);
          }
          a.kept.push(...r.kept);
        } catch (e) { a.problems.push(`${e.message} — the row's terms were left as they were`); }
        for (const [m, v] of Object.entries(x.byMonth || {})) {                 // the month's own Monthly Billing
          const cur = c.by_month && c.by_month[m] !== undefined ? c.by_month[m] : '';
          if (String(cur) === String(v)) continue;
          if (!newLine && c.src_by_month && c.src_by_month[m] === 'manual') { a.kept.push(`monthly:${m}`); continue; }
          hist.push({ at, by, field: `${c.item_name || '(item not chosen)'} · Monthly Billing ${m}`, from: cur === '' ? null : cur, to: v, via });
          c.by_month = { ...(c.by_month || {}), [m]: v };
          c.src_by_month = { ...(c.src_by_month || {}), [m]: 'import' };
          a.changes.push(`monthly:${m}`);
        }
        if (x.effective_from) a.effective = x.effective_from;
      }
      // the section the row is in; the same as the group the client already has (kept, or found by name) changes nothing
      const curGroup = row.group || IN.autoGroup(row.zoho_cname || row.client_label || x.client, icNames);
      if (curGroup !== g) {
        if (!isNew && row.src.group === 'manual' && row.group) a.kept.push('group');
        else { hist.push({ at, by, field: 'group', from: curGroup || null, to: g, via: 'import' }); row.group = g; row.src.group = 'import'; a.changes.push('group'); }
      }
      if (hist.length) { row.history = [...(row.history || []), ...hist].slice(-60); row.updated_by = by; row.updated_at = at; }
      a.id = id;
      a.action = isNew || newLine ? 'create' : a.changes.length ? 'update' : 'unchanged';
      counts[a.action === 'create' ? 'created' : a.action === 'update' ? 'updated' : 'unchanged']++;
      if (a.unlinked) counts.unlinked++;
      if (a.kept.length) counts.kept_app_edits++;
      actions.push(a);
    }
  }
  return { actions, counts };
}

module.exports = { parseWorkbook, applyImport, findCustomer, findBranch, toDate, toAmount, toPct };
