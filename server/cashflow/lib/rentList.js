/**
 * Management Cash Flow — Rent Expense "Download owner list" and its import (14 Dec 2026).
 *
 * One sheet, "Rent Expense": a section per table ("Rent", "Maintenance (CAM)"), a heading row, then one row per owner × office
 * line with its terms in force today: Branch Name, Office No., Owner, Monthly Amount, Agreement Start / End, Lock-in End,
 * Escalation Date, Escalation %, Security Deposit, Effective From (the date those terms took effect; blank = from the beginning),
 * the last billed amount, and Row ID (do not change). Filled in and imported back, each row lands on its line by its Row ID; the
 * Office No. typed for an "Office not stated" line (or a corrected one) becomes the line's office number, and a Branch Name changed to
 * another branch of the bills moves the line there (Zoho unchanged).
 *
 * Electricity Charges (18 Dec 2026): "Download vendor list" — one sheet, "Electricity Charges", a row per vendor per branch: Branch
 * Name, Vendor Name, Meter / Consumer No. (read from the bills, for reference), Monthly Billing / Contract Amount / Budgeted Amount,
 * Effective From, the last billed amount and Row ID. Only the monthly amount (and a changed Branch Name) is taken back.
 *
 * Recurring Expense / Recurring AMC Expense (21 Dec 2026): the same "Download vendor list", with Vendor Category in front (the user's
 * format) and the expense heads (from the Zoho bills, for reference) instead of meters.
 */

'use strict';

const XLSX = require('xlsx');
const K = require('./contracts');
const IMP = require('./inflowImport');
const R = require('./rent');
const M = require('./months');

const HEAD = ['Branch Name', 'Office No.', 'Owner', 'Monthly Amount / Contract Amount / Budgeted Amount', 'Agreement Start Date', 'Agreement End Date', 'Lock-in End Date',
  'Escalation Date', 'Escalation %', 'Security Deposit', 'Effective From (blank = from the beginning)', 'Last billed (from Zoho)', 'Row ID (do not change)'];
const WIDTH = [30, 16, 44, 20, 14, 14, 14, 14, 11, 16, 18, 28, 22];
const C_AMOUNT = [3, 9], C_DATE = [4, 5, 6, 7, 10], C_PCT = 8;
const DATE_FIELDS = ['agreement_start', 'agreement_end', 'lockin_end', 'escalation_date'];
/** The latest month with bills of a line; the combined months before the opening month (22 Dec 2026) only when it has no other */
function lastKey(cells) {
  const keys = Object.keys(cells || {});
  return keys.filter(M.isMonth).sort().pop() || keys.find(M.isPeriod) || '';
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EPOCH = Date.UTC(1899, 11, 30);
const serial = iso => (Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / 86400e3;
const blank = v => v === '' || v === null || v === undefined;
const dmy = iso => `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
const inr = n => `₹${Math.round(n).toLocaleString('en-IN')}`;
const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9%]+/g, ' ').trim();

/** view: buildRent's result; company: { name }; today → xlsx Buffer */
function listWorkbook({ view, company, today }) {
  const aoa = [
    [`Rent Expense — owner list — ${company.name} — downloaded ${dmy(today)}`],
    ['One row per owner and office, Rent and Maintenance (CAM) apart. Fill the terms of each line: Monthly Amount (before the Escalation Date), agreement dates, lock-in, escalation and security deposit; type the Office No. where it is blank; change Branch Name to move a line billed under the wrong branch (Zoho is not changed). Effective From: blank = the terms from the beginning; a date = the changed values apply from that date (earlier months keep the earlier terms). Keep "Row ID" as it is. Then: Management Cash Flow → Rent Expense → Import from Excel.'],
    [],
  ];
  const kinds = [];
  const push = (r, k = null) => { aoa.push(r); kinds.push(k); };
  for (const t of view.tables || []) {
    push([t.label]);
    push(HEAD);
    for (const v of t.rows) {
      const n = v.contract.now;
      const since = v.contract.versions.filter(x => x.from && x.from <= today).map(x => x.from).sort().pop() || '';
      const last = lastKey(v.cells);
      push([v.branch, v.office, v.owner, blank(n.monthly_amount) ? '' : Number(n.monthly_amount), ...DATE_FIELDS.map(f => (blank(n[f]) ? '' : n[f])),
        blank(n.escalation_pct) ? '' : Number(n.escalation_pct), blank(n.security_deposit) ? '' : Number(n.security_deposit), since,
        last ? `${M.label(last)}: ${inr(v.cells[last].basic)}` : '', v.id], 'data');
    }
    push([]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  kinds.forEach((k, i) => {
    if (k !== 'data') return;
    const at = C => ws[XLSX.utils.encode_cell({ r: 3 + i, c: C })];
    for (const C of C_DATE) { const c = at(C); if (c && typeof c.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.v)) { c.t = 'n'; c.v = serial(c.v); c.z = 'dd-mmm-yyyy'; delete c.w; } }
    const p = at(C_PCT); if (p && typeof p.v === 'number') { p.v /= 100; p.z = '0.00%'; delete p.w; }
    for (const C of C_AMOUNT) { const c = at(C); if (c && typeof c.v === 'number') { c.z = '#,##0.00'; delete c.w; } }
  });
  ws['!cols'] = WIDTH.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Rent Expense');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

const E_HEAD = ['Branch Name', 'Vendor Name', 'Meter / Consumer No. (from the Zoho bills)', 'Monthly Billing / Contract Amount / Budgeted Amount',
  'Effective From (blank = from the beginning)', 'Last billed (from Zoho)', 'Row ID (do not change)'];
const E_WIDTH = [30, 46, 26, 22, 18, 28, 22];

/** Electricity Charges: view = buildRent(register 'electricity'); company: { name }; today → xlsx Buffer */
function elecWorkbook({ view, company, today }) {
  const aoa = [
    [`Electricity Charges — vendor list — ${company.name} — downloaded ${dmy(today)}`],
    ['One row per vendor and branch. Fill "Monthly Billing / Contract Amount / Budgeted Amount" — the amount expected every month (each month of the Electricity Charges tab shows it as (A), next to the Zoho bills). Effective From: blank = from the beginning; a date = the new amount applies from that date (earlier months keep the earlier amount). Change Branch Name to move a line billed under the wrong branch (Zoho is not changed). Keep "Row ID" as it is. Then: Management Cash Flow → Electricity Charges → Import from Excel.'],
    [],
  ];
  const data = [];
  for (const t of view.tables || []) {
    aoa.push(E_HEAD);
    for (const v of t.rows) {
      const n = v.contract.now;
      const since = v.contract.versions.filter(x => x.from && x.from <= today).map(x => x.from).sort().pop() || '';
      const last = lastKey(v.cells);
      data.push(aoa.length);
      aoa.push([v.branch, v.owner, (v.meters || []).join(', '), blank(n.monthly_amount) ? '' : Number(n.monthly_amount), since,
        last ? `${M.label(last)}: ${inr(v.cells[last].basic)}` : '', v.id]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (const r of data) {
    const a = ws[XLSX.utils.encode_cell({ r, c: 3 })]; if (a && typeof a.v === 'number') { a.z = '#,##0.00'; delete a.w; }
    const e = ws[XLSX.utils.encode_cell({ r, c: 4 })]; if (e && typeof e.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.v)) { e.t = 'n'; e.v = serial(e.v); e.z = 'dd-mmm-yyyy'; delete e.w; }
  }
  ws['!cols'] = E_WIDTH.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Electricity Charges');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

const V_HEAD = ['Vendor Category', 'Branch Name', 'Vendor Name', 'Expense heads (from the Zoho bills)', 'Monthly Billing / Contract Amount / Budgeted Amount',
  'Effective From (blank = from the beginning)', 'Last billed (from Zoho)', 'Row ID (do not change)'];
const V_WIDTH = [22, 30, 46, 34, 22, 18, 28, 22];
const SHEET = { recurring: 'Recurring Expense', amc: 'Recurring AMC Expense' };

/** Recurring Expense / Recurring AMC Expense: view = buildRent(register 'recurring' | 'amc'); company: { name }; today → xlsx Buffer */
function vendorWorkbook({ view, company, today }) {
  const t0 = (view.tables || [])[0] || { kind: 'recurring' };
  const name = SHEET[t0.kind] || 'Recurring Expense';
  const aoa = [
    [`${name} — vendor list — ${company.name} — downloaded ${dmy(today)}`],
    [`One row per vendor and branch. Fill "Monthly Billing / Contract Amount / Budgeted Amount" — the amount expected every month (each month of the ${name} tab shows it as (A), next to the Zoho bills). Effective From: blank = from the beginning; a date = the new amount applies from that date (earlier months keep the earlier amount). Change Branch Name to move a line billed under the wrong branch (Zoho is not changed). Vendor Category and the expense heads come from Zoho and are not imported. Keep "Row ID" as it is. Then: Management Cash Flow → ${name} → Import from Excel.`],
    [],
  ];
  const data = [];
  for (const t of view.tables || []) {
    aoa.push(V_HEAD);
    for (const v of t.rows) {
      const n = v.contract.now;
      const since = v.contract.versions.filter(x => x.from && x.from <= today).map(x => x.from).sort().pop() || '';
      const last = lastKey(v.cells);
      data.push(aoa.length);
      aoa.push([v.category || '', v.branch, v.owner, (v.heads || []).join(', '), blank(n.monthly_amount) ? '' : Number(n.monthly_amount), since,
        last ? `${M.label(last)}: ${inr(v.cells[last].basic)}` : '', v.id]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (const r of data) {
    const a = ws[XLSX.utils.encode_cell({ r, c: 4 })]; if (a && typeof a.v === 'number') { a.z = '#,##0.00'; delete a.w; }
    const e = ws[XLSX.utils.encode_cell({ r, c: 5 })]; if (e && typeof e.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.v)) { e.t = 'n'; e.v = serial(e.v); e.z = 'dd-mmm-yyyy'; delete e.w; }
  }
  ws['!cols'] = V_WIDTH.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, name);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

const HEADS = [
  ['branch', t => t === 'branch name' || t === 'branch'],
  ['office', t => /^office( no| number)?\b/.test(t)],
  ['owner', t => /^(owner|landlord|vendor)( name)?\b/.test(t) && !/categor/.test(t)],
  ['monthly_amount', t => /monthly|contract amount|budgeted/.test(t)],
  ['agreement_start', t => /agreement start|start date/.test(t)],
  ['agreement_end', t => /agreement end|end date/.test(t) && !/lock/.test(t)],
  ['lockin_end', t => /lock ?in/.test(t)],
  ['escalation_date', t => /escalation date/.test(t)],
  ['escalation_pct', t => /escalation/.test(t) && /%|percent|pct/.test(t)],
  ['security_deposit', t => /deposit/.test(t)],
  ['effective_from', t => /^effective( from| date)?\b/.test(t)],
  ['row_id', t => /^row id\b/.test(t)],
];
const KIND = { monthly_amount: 'amount', security_deposit: 'amount', escalation_pct: 'pct', agreement_start: 'date', agreement_end: 'date', lockin_end: 'date', escalation_date: 'date' };

/**
 * The workbook → { sheet, rows: [{ row, kind, branch, office, owner, row_id, effective_from, values, problems }], warnings }
 * register 'electricity' / 'recurring' / 'amc' (a vendor list): the heading row has Branch Name and Vendor Name; every row is of
 * that register's kind (owner = the vendor).
 */
const SHEET_RE = { rent: /rent/i, electricity: /electric/i, recurring: /recurring(?!.*amc)/i, amc: /amc/i };
function parseList(buffer, { register = 'rent' } = {}) {
  const elec = register !== 'rent';            // a vendor list (Electricity, Recurring, AMC)
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: false }); } catch (e) { throw Object.assign(new Error(`The file could not be read as an Excel workbook: ${e.message}`), { status: 400 }); }
  const own = wb.SheetNames.find(n => (SHEET_RE[register] || /rent/i).test(n));
  // another tab's vendor list (the same columns) is refused rather than matched by vendor and branch
  if (!own && elec) {
    const other = ['electricity', 'recurring', 'amc'].find(k => k !== register && wb.SheetNames.some(n => SHEET_RE[k].test(n)));
    if (other) throw Object.assign(new Error(`This is the ${R.KIND_LABEL[other]} vendor list — import it on the ${R.KIND_LABEL[other]} tab`), { status: 400 });
  }
  const sheet = own || wb.SheetNames[0];
  const ws = wb.Sheets[sheet];
  if (!ws || !ws['!ref']) throw Object.assign(new Error('The file has no sheet with data'), { status: 400 });
  const rg = XLSX.utils.decode_range(ws['!ref']);
  const out = [], warnings = [];
  let kind = elec ? register : 'rent', cols = null;
  for (let R0 = rg.s.r; R0 <= rg.e.r; R0++) {
    const cell = C => ws[XLSX.utils.encode_cell({ r: R0, c: C })];
    const text = C => { const c = cell(C); return c ? String(c.w ?? c.v ?? '').trim() : ''; };
    const first = norm(text(rg.s.c));
    const heads = []; for (let C = rg.s.c; C <= Math.min(rg.e.c, rg.s.c + 40); C++) heads.push(norm(text(C)));
    if (elec ? heads.some(h => /^vendor( name)?$/.test(h)) && heads.some(h => /^branch( name)?$/.test(h)) : heads.includes('owner') && heads.some(h => /^office/.test(h))) {
      cols = {};
      heads.forEach((t, i) => { if (!t) return; for (const [k, test] of HEADS) if (cols[k] === undefined && test(t)) { cols[k] = rg.s.c + i; break; } });
      continue;
    }
    if (!elec && /^maintenance|^cam\b/.test(first) && !heads.slice(1).some(Boolean)) { kind = 'cam'; cols = null; continue; }
    if (!elec && /^rent$/.test(first) && !heads.slice(1).some(Boolean)) { kind = 'rent'; cols = null; continue; }
    if (!cols || cols.owner === undefined) continue;
    const owner = text(cols.owner);
    if (!owner) continue;
    const r = { row: R0 + 1, kind, branch: cols.branch !== undefined ? text(cols.branch) : '', office: cols.office !== undefined ? text(cols.office) : '', owner,
      row_id: cols.row_id !== undefined ? text(cols.row_id) : '', effective_from: '', values: {}, problems: [] };
    if (cols.effective_from !== undefined) {
      const e = IMP.toDate(cell(cols.effective_from));
      if (e === null) { r.problems.push(`Effective From "${text(cols.effective_from)}" could not be read — the row was left out`); r.skip = true; } else r.effective_from = e;
    }
    for (const f of K.TERMS) {
      if (cols[f] === undefined) continue;
      const c = cell(cols[f]);
      let v;
      if (KIND[f] === 'amount') v = IMP.toAmount(c);
      else if (KIND[f] === 'date') v = IMP.toDate(c);
      else { const p = IMP.toPct(c); v = p.v; if (p.note) r.problems.push(`${K.LABEL[f]} ${p.note}`); }
      if (v === null) { r.problems.push(`${K.LABEL[f]} "${text(cols[f])}" could not be read — left out`); continue; }
      if (v !== '') r.values[f] = v;
    }
    out.push(r);
  }
  if (!out.length) warnings.push(elec ? 'No vendor rows were found (the heading row needs "Branch Name" and "Vendor Name").' : 'No owner rows were found (the heading row needs "Office No." and "Owner").');
  return { sheet, rows: out, warnings };
}

/**
 * Applies the parsed rows to rent_<co> (a copy — the caller keeps it or not). view: buildRent's result (the lines that exist).
 * A row lands on its line by Row ID, else by kind + branch + owner + office. Untouched rows change nothing.
 * → { actions, counts }
 */
function applyList(doc, parsed, { view, by = 'import', at = new Date().toISOString(), file = '', fields = null, offices = true }) {
  doc.rows = doc.rows || {};
  const lines = view.tables.flatMap(t => t.rows);
  const byId = new Map(lines.map(v => [v.id, v]));
  const actions = [];
  const counts = { updated: 0, unchanged: 0, not_found: 0, duplicate: 0, kept_app_edits: 0 };
  const seen = new Set();
  const via = `import${file ? ` (${file})` : ''}`;
  for (let x of parsed.rows) {
    const a = { row: x.row, kind: x.kind, branch: x.branch, office: x.office, owner: x.owner, changes: [], kept: [], problems: [...x.problems] };
    // a register that keeps only some fields (Electricity Charges: the monthly amount) takes only those from the file
    if (fields) x = { ...x, values: Object.fromEntries(Object.entries(x.values).filter(([f]) => fields.includes(f))) };
    let v = x.row_id ? byId.get(x.row_id) : null;
    if (!v) {
      const cands = lines.filter(l => l.kind === x.kind && (norm(l.branch) === norm(x.branch) || norm(l.branch_auto) === norm(x.branch)) && norm(l.owner) === norm(x.owner));
      v = cands.length === 1 ? cands[0] : cands.find(l => norm(l.office) === norm(x.office)) || null;
    }
    if (!v) { a.action = 'not_found'; a.problems.push(offices ? 'No such line (owner, branch and office) in the bills read — left out' : 'No such line (vendor and branch) in the bills read — left out'); counts.not_found++; actions.push(a); continue; }
    a.id = v.id; a.match = offices ? `${v.owner} · ${v.branch} · ${v.office || 'office not stated'}` : `${v.owner} · ${v.branch}`;
    if (seen.has(v.id)) { a.action = 'duplicate'; a.problems.push('The same line appears earlier in the file — skipped'); counts.duplicate++; actions.push(a); continue; }
    seen.add(v.id);
    if (x.skip) { a.action = 'unchanged'; counts.unchanged++; actions.push(a); continue; }
    // a Branch Name changed in the file moves the line (Zoho's branch wrong — e.g. office 317 billed under "Support Branch")
    let toBranch = null;
    if (x.branch && norm(x.branch) !== norm(v.branch)) {
      toBranch = (view.branches || []).find(b => norm(b) === norm(x.branch)) || null;
      if (!toBranch) a.problems.push(`Branch "${x.branch}" is not a branch of the bills in Zoho — the line stays in ${v.branch}`);
    }
    const hasData = Object.keys(x.values).length || (x.office && norm(x.office) !== norm(v.office)) || toBranch;
    if (!hasData && !doc.rows[v.id]) { a.action = 'unchanged'; counts.unchanged++; actions.push(a); continue; }
    const row = doc.rows[v.id] || { id: v.id, kind: v.kind, vid: v.vid, owner: v.owner, branch: v.branch_auto, office_auto: v.office_auto, office_label: '', branch_label: '', src: {}, history: [], contract: { versions: [], by_month: {}, src_by_month: {} }, created_by: by, created_at: at };
    const hist = [];
    if (x.office && norm(x.office) !== norm(row.office_label || row.office_auto)) {
      if (row.src.office_label === 'manual' && row.office_label) a.kept.push('office');
      else { hist.push({ at, by, field: 'Office No.', from: row.office_label || row.office_auto || null, to: x.office, via }); row.office_label = x.office; row.src.office_label = 'import'; a.changes.push('office'); }
    }
    if (toBranch) {
      const to = toBranch === row.branch ? '' : toBranch;
      if (to !== (row.branch_label || '')) {
        if (row.src.branch_label === 'manual' && row.branch_label) a.kept.push('branch');
        else { hist.push({ at, by, field: 'Branch', from: row.branch_label || row.branch || null, to: to || `(as in Zoho: ${row.branch})`, via }); row.branch_label = to; row.src.branch_label = 'import'; a.changes.push('branch'); }
      }
    }
    try {
      const r = K.applyTerms(row.contract, x.values, { from: x.effective_from || '', via: 'import', by, at, guard: true });
      for (const ch of r.changes) { hist.push({ at, by, field: K.LABEL[ch.field] || ch.field, from: ch.from_value, to: ch.to, effective: ch.effective || 'from the beginning', via }); a.changes.push(ch.field); }
      a.kept.push(...r.kept);
    } catch (e) { a.problems.push(`${e.message} — the row's terms were left as they were`); }
    if (x.effective_from) a.effective = x.effective_from;
    if (hist.length) { row.history = [...(row.history || []), ...hist].slice(-60); row.updated_by = by; row.updated_at = at; doc.rows[v.id] = row; }
    a.action = a.changes.length ? 'update' : 'unchanged';
    counts[a.action === 'update' ? 'updated' : 'unchanged']++;
    if (a.kept.length) counts.kept_app_edits++;
    actions.push(a);
  }
  return { actions, counts };
}

module.exports = { listWorkbook, elecWorkbook, vendorWorkbook, parseList, applyList, HEAD, E_HEAD, V_HEAD, KIND_LABEL: R.KIND_LABEL };
