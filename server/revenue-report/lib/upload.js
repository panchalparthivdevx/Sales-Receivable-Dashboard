/**
 * Revenue Report — the user's own Excel for the first part of the year (29 Dec 2026: April–September 2026, Q1 + Q2 of FY 2026-27,
 * prepared by hand). Zoho Books gives the rest of the year (config.js UPLOADED_PERIODS / zohoWindowOf).
 *
 * The file: the report's own format (the 32 columns of "Revenue Report__.xlsx" or of "Download Excel", in any order). The header row is
 * looked for in the first 15 rows of every sheet (the sheet that has the most of the columns wins); "Claude Remarks" rows, blank rows and
 * TOTAL rows are skipped. Every row needs a Company Name (one of the three companies) and an Invoice Date; rows dated outside the uploaded
 * period are left out (Zoho gives the later ones) and counted. Amounts are as the file has them; only blanks are filled by the report's
 * rules: Elimination (the customer is a group company), Final Number of Seat = A − B, Net Item Total = C − D.
 * Anything the file cannot be read for (a date or a number that is not one, an Excel error, an unknown company) stops the upload, row by row.
 *
 * Kept per company: upi_<co> (which file holds each month, and the files) and up_<co>_<YYYY-MM> (that month's rows). A new file replaces,
 * company by company, the months it has rows for; months it does not cover keep the earlier file's rows.
 *
 * In the report (combine): a credit note from Zoho that stands alone (its invoice is in the Excel's months) and whose number the Excel's
 * "Associated Credit note Number" already names is left out — the Excel has counted it.
 */

'use strict';

const XLSX = require('xlsx');
const store = require('./store');
const C = require('./config');
const K = require('./compact');

const MAX_ROWS = 60000;
const nk = s => String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

// ── Columns ──────────────────────────────────────────────────────────────────
/** Other spellings of a column's header (compared without spaces and punctuation) */
const ALIASES = {
  status: ['status'],
  date: ['date'],
  number: ['invoiceno', 'invoicenumber'],
  cn_numbers: ['creditnotenumber', 'associatedcreditnotenumbers', 'associatedcreditnoteno'],
  customer: ['customer'],
  elimination: ['elimination', 'elemination'],
  branch: ['branch'],
  item: ['item'],
  seat_billed: ['managedspaceseatbilled'],
  seats_a: ['noofseata', 'noofseat'],
  sqft: ['managedspacesqft'],
  cn_seats_b: ['associatedcreditnotenoofseatb', 'associatedcreditnotesnoofseatb'],
  quantity: ['quantity', 'qty'],
  item_total_c: ['invoiceitemtotal', 'itemtotalc'],
  sub_total: ['subtotal'],
  total: ['total'],
  discount: ['discount'],
  tds: ['tds'],
};
/** Long headers: a distinctive part is enough */
const CONTAINS = [['final_seats', 'finalnumberofseat'], ['net_total', 'netitemtotal'], ['cn_total_d', 'creditnotesitemtotal']];
const strip = h => h.replace(/^itemcf/, '');

function columnOf(header) {
  const h = nk(header);
  if (!h) return null;
  for (const c of C.COLUMNS) if (nk(c.label) === h) return c.key;
  for (const c of C.COLUMNS) if (strip(nk(c.label)) === strip(h)) return c.key;
  for (const [key, list] of Object.entries(ALIASES)) if (list.includes(h) || list.includes(strip(h))) return key;
  for (const [key, part] of CONTAINS) if (h.includes(part)) return key;
  return null;
}

// ── Cell values ──────────────────────────────────────────────────────────────
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => {
  if (!(y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : null;       // 31-Sep is no date
};
/** Excel's day number (1 = 1 Jan 1900, with its leap-year slip), a date object, or text: 15-Apr-2026, 15/04/2026 (day first), 2026-04-15 */
function dateOf(v) {
  if (v === null || v === undefined || v === '') return { v: null };
  if (v instanceof Date) return { v: Number.isNaN(v.getTime()) ? null : iso(v.getFullYear(), v.getMonth() + 1, v.getDate()), bad: Number.isNaN(v.getTime()) };
  if (typeof v === 'number') {
    if (!(v > 20000 && v < 80000)) return { bad: true };
    const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400e3);
    return { v: t.toISOString().slice(0, 10) };
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) { const d = iso(+m[1], +m[2], +m[3]); return d ? { v: d } : { bad: true }; }
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9}|\d{1,2})[-/. ,]+(\d{2}|\d{4})$/);
  if (m) {
    const mon = /^\d+$/.test(m[2]) ? +m[2] : MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith('sept') ? 4 : 3)];
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const d = mon ? iso(y, mon, +m[1]) : null;
    return d ? { v: d } : { bad: true };
  }
  return { bad: true };
}
/** A number: 1,23,456.78 · ₹ 500 · (1,000) = −1,000 · "-" or blank = none */
function numOf(v) {
  if (v === null || v === undefined) return { v: null };
  if (typeof v === 'number') return Number.isFinite(v) ? { v } : { bad: true };
  let s = String(v).trim();
  if (!s || /^[-–—]$/.test(s)) return { v: null };
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/₹|rs\.?|inr|,|\s/gi, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return { bad: true };
  const n = Number(s);
  return { v: neg ? -n : n };
}
const textOf = v => (v === null || v === undefined ? '' : String(v).trim().replace(/\s+/g, ' ')).slice(0, 500);

const CO_RULES = [['devx', /dev\s*accelerator|^devx$/i], ['neddle', /ne+d+le\s*(and|&)?\s*thread/i], ['saasjoy', /saas\s*joy/i]];
function companyOf(v) {
  const t = textOf(v);
  if (!t) return null;
  const exact = C.COMPANIES.find(c => nk(c.name) === nk(t) || c.id === t.toLowerCase());
  if (exact) return exact.id;
  const r = CO_RULES.find(([, re]) => re.test(t));
  return r ? r[0] : null;
}

const STATUS_OF = { paid: 'paid', overdue: 'overdue', sent: 'sent', partiallypaid: 'partially_paid', unpaid: 'unpaid', viewed: 'viewed', draft: 'draft', void: 'void' };
/** An uploaded row's status chip, from its Invoice Status text */
function statusGroupOf(text) {
  const t = nk(text);
  if (t.includes('creditnote')) return 'cn';
  if (t.includes('journal')) return 'jr';
  return STATUS_OF[t] || 'other';
}

// ── Reading a file ───────────────────────────────────────────────────────────
const NUM_KEYS = new Set(C.COLUMNS.filter(c => c.type === 'num' || c.type === 'amt').map(c => c.key));
const label = key => (C.COLUMN[key] || {}).label || key;
const shortLabel = key => ({ final_seats: 'Final Number of Seat', net_total: 'Net Item Total', cn_seats_b: "Credit note's no of seat (B)", cn_total_d: "Credit Note's Item total (D)" })[key] || label(key);

/** The sheet and row that hold the report's header: the most of its columns within the first 15 rows */
function findHeader(wb) {
  let best = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) continue;
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 14); r++) {
      const cols = {}; const dup = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        const key = cell && cell.t === 's' ? columnOf(cell.v) : null;
        if (!key) continue;
        if (key in cols) dup.push(key); else cols[key] = c;
      }
      const n = Object.keys(cols).length;
      if (n >= 6 && (!best || n > best.n)) best = { sheet: name, ws, row: r, cols, dup, n, range };
    }
  }
  return best;
}

/**
 * Reads the file. `period` = config.js uploadedPeriodOf(fy). Returns
 *   { rows: [{ co, n (Excel row), ...columns }], sheet, header_row, found, missing, skipped, outside, errors, error_count, warnings }
 */
function parseWorkbook(buf, period) {
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer', cellDates: false, cellFormula: false, cellHTML: false, cellStyles: false }); }
  catch (e) { return { rows: [], errors: [`This is not an Excel file that can be read (${e.message})`], error_count: 1, warnings: [] }; }
  const h = findHeader(wb);
  if (!h) return { rows: [], errors: ['No sheet has the Revenue Report\'s header row (Invoice Status, Company Name, Invoice Date, Invoice Number, …) in its first 15 rows.'], error_count: 1, warnings: [] };
  const errors = []; let errorCount = 0;
  const err = m => { errorCount++; if (errors.length < 40) errors.push(m); };
  const warnings = [];
  const need = ['company', 'date'].filter(k => !(k in h.cols));
  if (!('item_total_c' in h.cols) && !('net_total' in h.cols)) need.push('item_total_c');
  if (need.length) return { rows: [], sheet: h.sheet, header_row: h.row + 1, errors: [`The header row (sheet "${h.sheet}", row ${h.row + 1}) has no ${need.map(k => `"${shortLabel(k)}"`).join(', ')} column.`], error_count: 1, warnings: [] };
  const missing = C.COLUMNS.filter(c => !(c.key in h.cols)).map(c => c.key);
  if (missing.length) warnings.push(`Not in the file, left blank: ${missing.map(shortLabel).join(', ')}.`);
  if (h.dup.length) warnings.push(`Two columns for ${[...new Set(h.dup)].map(k => `"${shortLabel(k)}"`).join(', ')}: the first one is read.`);

  const rows = [];
  const skipped = { remarks: 0, blank: 0, total: 0 };
  const outside = { before: 0, after: 0, after_first: null };
  let netDiff = 0, netDiffFirst = null;
  const keys = Object.keys(h.cols);
  for (let r = h.row + 1; r <= h.range.e.r; r++) {
    const n = r + 1;                                   // the row number Excel shows
    const raw = {};
    let any = false, remark = false, cellErr = null;
    for (const key of keys) {
      const cell = h.ws[XLSX.utils.encode_cell({ r, c: h.cols[key] })];
      if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === null || cell.v === '') continue;
      if (cell.t === 'e') { cellErr = cellErr || `${shortLabel(key)} (${cell.w || 'Excel error'})`; any = true; continue; }
      raw[key] = cell.v; any = true;
      if (cell.t === 's' && /^\s*claude\s*rema?r/i.test(cell.v)) remark = true;
    }
    if (remark) { skipped.remarks++; continue; }
    if (!any) { skipped.blank++; continue; }
    const first = keys.map(k => h.cols[k]).sort((a, b) => a - b).map(c => h.ws[XLSX.utils.encode_cell({ r, c })]).find(c => c && c.v !== undefined && c.v !== null && c.v !== '');
    if ((first && first.t === 's' && /^\s*(grand\s*)?total\b/i.test(first.v)) || /^\s*(grand\s*)?total\b/i.test(textOf(raw.status))) { skipped.total++; continue; }
    if (rows.length >= MAX_ROWS) { err(`More than ${MAX_ROWS.toLocaleString('en-IN')} rows — split the file.`); break; }
    if (cellErr) { err(`Row ${n}: ${cellErr} is an Excel error.`); continue; }
    const co = companyOf(raw.company);
    if (!co) { err(`Row ${n}: ${raw.company === undefined ? 'no Company Name' : `Company Name "${textOf(raw.company)}" is not Dev Accelerator, Neddle or Saasjoy`}.`); continue; }
    const d = dateOf(raw.date);
    if (!d.v) { err(`Row ${n}: ${d.bad ? `Invoice Date "${textOf(raw.date)}" is not a date` : 'no Invoice Date'}.`); continue; }
    if (d.v < period.from) { outside.before++; continue; }
    if (d.v > period.to) { outside.after++; if (!outside.after_first) outside.after_first = n; continue; }
    const row = { co, n, date: d.v };
    let bad = false;
    for (const key of keys) {
      if (key === 'company' || key === 'date' || !(key in raw)) continue;
      if (NUM_KEYS.has(key)) {
        const x = numOf(raw[key]);
        if (x.bad) { err(`Row ${n}: ${shortLabel(key)} "${textOf(raw[key])}" is not a number.`); bad = true; continue; }
        if (x.v !== null) row[key] = K.r2(x.v);
      } else {
        const t = textOf(raw[key]);
        if (t) row[key] = t;
      }
    }
    if (bad) continue;
    if (row.elimination) { const e = nk(row.elimination); row.elimination = e === 'yes' || e === 'y' ? 'YES' : e === 'no' || e === 'n' ? 'NO' : row.elimination; }
    if ('net_total' in row && ('item_total_c' in row || 'cn_total_d' in row)) {
      const calc = (row.item_total_c || 0) - (row.cn_total_d || 0);
      if (Math.abs(calc - row.net_total) > 1) { netDiff++; if (!netDiffFirst) netDiffFirst = n; }
    }
    rows.push(row);
  }
  if (outside.after) warnings.push(`${outside.after.toLocaleString('en-IN')} row(s) dated after ${period.to} are left out (first: row ${outside.after_first}) — the report reads those days from Zoho Books.`);
  if (outside.before) warnings.push(`${outside.before.toLocaleString('en-IN')} row(s) dated before ${period.from} (an earlier year) are left out.`);
  if (netDiff) warnings.push(`${netDiff.toLocaleString('en-IN')} row(s) have a Net Item Total that is not C − D (first: row ${netDiffFirst}) — kept as in your file.`);
  if (!rows.length && !errorCount) err(`No rows dated ${period.from} to ${period.to} in the file.`);
  return { rows, sheet: h.sheet, header_row: h.row + 1, found: keys, missing, skipped, outside, errors, error_count: errorCount, warnings };
}

// ── What a file adds, by company and month ───────────────────────────────────
const monthOf = d => String(d || '').slice(0, 7);
const SUMS = ['item_total_c', 'cn_total_d', 'net_total'];
function summarise(rows) {
  const out = {};
  for (const r of rows) {
    const co = out[r.co] || (out[r.co] = { rows: 0, months: {}, ...Object.fromEntries(SUMS.map(k => [k, 0])) });
    const m = co.months[monthOf(r.date)] || (co.months[monthOf(r.date)] = { rows: 0, ...Object.fromEntries(SUMS.map(k => [k, 0])) });
    const net = 'net_total' in r ? r.net_total : (r.item_total_c || 0) - (r.cn_total_d || 0);
    for (const [k, v] of [['item_total_c', r.item_total_c || 0], ['cn_total_d', r.cn_total_d || 0], ['net_total', net]]) { co[k] += v; m[k] += v; }
    co.rows++; m.rows++;
  }
  for (const co of Object.values(out)) { for (const k of SUMS) co[k] = K.r2(co[k]); for (const m of Object.values(co.months)) for (const k of SUMS) m[k] = K.r2(m[k]); }
  return out;
}

// ── Store ────────────────────────────────────────────────────────────────────
const idxDef = () => ({ v: 0, months: {}, files: {} });
const readIndex = async co => (await store.read(`upi_${co}`, null)) || idxDef();

/** Save a parsed file: for each company in it, the months it covers are replaced. Returns { file_id, replaced: [{co, month, file}] } */
async function save(parsed, { name, size, by, at = new Date().toISOString() }) {
  const fileId = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const sum = summarise(parsed.rows);
  const replaced = [];
  for (const [co, s] of Object.entries(sum)) {
    const byMonth = {};
    for (const r of parsed.rows) if (r.co === co) (byMonth[monthOf(r.date)] || (byMonth[monthOf(r.date)] = [])).push(r);
    for (const [m, rows] of Object.entries(byMonth)) await store.write(`up_${co}_${m}`, { file_id: fileId, rows });
    await store.update(`upi_${co}`, idxDef(), x => {
      x.months = x.months || {}; x.files = x.files || {};
      for (const m of Object.keys(byMonth)) {
        const old = x.months[m];
        if (old && old.file_id !== fileId) replaced.push({ co, month: m, file: (x.files[old.file_id] || {}).name || '' });
        x.months[m] = { file_id: fileId, ...s.months[m] };
      }
      x.files[fileId] = { id: fileId, name, size, by, at };
      for (const id of Object.keys(x.files)) if (!Object.values(x.months).some(v => v.file_id === id)) delete x.files[id];   // nothing of it left
      x.v = (Number(x.v) || 0) + 1;
    });
  }
  return { file_id: fileId, replaced, summary: sum };
}

/** Take a file out: the months it still holds, for every company. Returns { found, removed (rows) }. */
async function remove(fileId) {
  let removed = 0, found = false;
  for (const co of C.COMPANIES) {
    const x = await readIndex(co.id);
    const months = Object.entries(x.months || {}).filter(([, v]) => v.file_id === fileId).map(([m]) => m);
    if (!months.length && !(x.files || {})[fileId]) continue;
    found = true;
    for (const m of months) await store.remove(`up_${co.id}_${m}`);
    await store.update(`upi_${co.id}`, idxDef(), d => {
      for (const m of months) { removed += (d.months[m] || {}).rows || 0; delete d.months[m]; }
      delete d.files[fileId];
      d.v = (Number(d.v) || 0) + 1;
    });
  }
  return { found, removed };
}

/** The uploaded rows of a company as report rows (kind 'up': not editable — change the file and upload it again) */
async function loadRows(company, period) {
  const co = C.companyById(company);
  const x = await readIndex(company);
  const out = [];
  if (!period) return out;
  for (const m of Object.keys(x.months || {}).sort()) {
    const doc = await store.read(`up_${company}_${m}`, null);
    for (const r of (doc && doc.rows) || []) {
      if (r.date < period.from || r.date > period.to) continue;          // the period moved: Zoho has these days now
      out.push(toReportRow(co, r, doc.file_id));
    }
  }
  return out;
}

function toReportRow(co, r, fileId) {
  const derived = [];
  const row = { key: `up:${fileId}:${co.id}:${r.n}`, kind: 'up', co: co.id, company: co.name, line_id: String(r.n), _file: fileId, _row: r.n };
  for (const c of C.COLUMNS) {
    if (c.key === 'company') continue;
    const v = r[c.key];
    row[c.key] = v === undefined ? (NUM_KEYS.has(c.key) ? null : '') : v;
  }
  row.date = r.date;
  row.doc_id = `up:${nk(r.number) || nk(r.cn_numbers) || `row${r.n}`}`;    // Invoice SubTotal / Total count once per invoice
  row.status_group = statusGroupOf(r.status);
  row.status_code = `up_${row.status_group}`;
  if (!row.elimination) { row.elimination = C.isGroupCustomer(r.customer) ? 'YES' : 'NO'; derived.push('elimination'); }
  if (row.final_seats === null && (row.seats_a !== null || row.cn_seats_b !== null)) { row.final_seats = K.r2((Number(row.seats_a) || 0) - (Number(row.cn_seats_b) || 0)); derived.push('final_seats'); }
  if (row.net_total === null && (row.item_total_c !== null || row.cn_total_d !== null)) { row.net_total = K.r2((Number(row.item_total_c) || 0) - (Number(row.cn_total_d) || 0)); derived.push('net_total'); }
  Object.assign(row, { _zoho: [], _ov: [], _derived: derived, _ro: true });
  return row;
}

/** Credit note numbers the uploaded rows name (Associated Credit note Number: several split by , ; & or a new line) */
function creditNotesNamed(upRows) {
  const out = new Set();
  for (const r of upRows) for (const x of String(r.cn_numbers || '').split(/[,;&\n]+/)) { const k = nk(x); if (k) out.add(k); }
  return out;
}

/** Zoho rows + uploaded rows; a stand-alone Zoho credit note the Excel already counts is left out. Returns { rows, cn_in_file: [numbers] } */
function combine(zohoRows, upRows) {
  if (!upRows.length) return { rows: zohoRows, cn_in_file: [] };
  const named = creditNotesNamed(upRows);
  const left = new Set();
  const rows = zohoRows.filter(r => {
    if (r.kind === 'cn' && named.has(nk(r.cn_numbers))) { left.add(r.cn_numbers); return false; }
    return true;
  });
  return { rows: rows.concat(upRows), cn_in_file: [...left].sort() };
}

/** For the screen: the period, the files (merged across companies) and what each company holds */
async function overview(period) {
  const files = {}; const companies = {};
  for (const co of C.COMPANIES) {
    const x = await readIndex(co.id);
    const months = Object.fromEntries(Object.entries(x.months || {}).filter(([m]) => !period || (m >= period.from.slice(0, 7) && m <= period.to.slice(0, 7))).sort());
    companies[co.id] = { rows: Object.values(months).reduce((s, v) => s + (v.rows || 0), 0), months };
    for (const [id, f] of Object.entries(x.files || {})) {
      const held = Object.entries(months).filter(([, v]) => v.file_id === id);
      if (!held.length) continue;
      const e = files[id] || (files[id] = { ...f, rows: 0, companies: {} });
      e.companies[co.id] = held.map(([m]) => m);
      e.rows += held.reduce((s, [, v]) => s + (v.rows || 0), 0);
    }
  }
  return { period, companies, files: Object.values(files).sort((a, b) => String(b.at).localeCompare(String(a.at))) };
}

/** Changes whenever an upload or a removal is saved (part of the rows' memo stamp) */
async function stamp(company) { return (await readIndex(company)).v || 0; }

module.exports = { parseWorkbook, summarise, save, remove, loadRows, combine, overview, stamp, columnOf, dateOf, numOf, companyOf, statusGroupOf, toReportRow };
