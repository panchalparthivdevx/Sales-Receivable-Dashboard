/**
 * Loans → Repayment Schedule → Import (21 Dec 2026): reading the repayment schedule a lender sends — Excel (.xlsx / .xls, every
 * worksheet), CSV, Word (.docx and the older .doc — every table), PDF with a text layer, and scanned PDF (OCR) — into the module's six
 * columns. The file is never executed or rendered: only its text and numbers are read, and everything read is treated as untrusted data.
 *
 *   readGrids(buffer, type)  → { method, sheets: [{ name, rows: [[cell]] }], pages, notes }   cell = { t: text, v?: number, d?: ISO date, c?: OCR confidence }
 *   detect(sheet)            → the header row and which column holds Sr. No. / Date of EMI / Principal / Interest / EMI / Closing Balance (by the
 *                              heading's words; by the figures themselves when there is no usable heading — then marked for checking)
 *   extract(sheet, mapping)  → the instalment rows (as read — nothing calculated here), with repeated headings, total / sub-total rows, notes and
 *                              blank rows left out and counted
 * Numbers in Indian (1,00,000.00) and international (100,000.00) formats and dates in the usual formats are read by lib/loanSchedule.js
 * (parseAmount / parseDate), which also checks the rows. Values read from a scan with low confidence are marked for checking.
 */

'use strict';

const XLSX = require('xlsx');

const MAX_SHEETS = 30, MAX_ROWS = 2000, MAX_COLS = 40, MAX_PAGES = 40, OCR_PAGES = 8, OCR_MAX_MS = 150000;
const clean = s => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

// ── Headings → the six columns ──────────────────────────────────────────────────────────────────────────────────
const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9#%]+/g, ' ').trim();
const EXACT = {
  'sr no': 'no', 'sr': 'no', 'sno': 'no', 's no': 'no', 'srno': 'no', 'sl no': 'no', 'slno': 'no', 'serial no': 'no', 'serial number': 'no', '#': 'no', 'no': 'no', 'emi no': 'no',
  'instalment no': 'no', 'installment no': 'no', 'inst no': 'no', 'instl no': 'no', 'instalment number': 'no', 'installment number': 'no', 'emi number': 'no', 'payment no': 'no', 'period': 'no', 'month no': 'no',
  'date of emi': 'date', 'emi date': 'date', 'due date': 'date', 'repayment date': 'date', 'instalment date': 'date', 'installment date': 'date', 'payment date': 'date', 'date': 'date',
  'due on': 'date', 'due dt': 'date', 'emi dt': 'date', 'inst dt': 'date', 'instl dt': 'date', 'dt': 'date', 'date of payment': 'date', 'date of instalment': 'date', 'date of installment': 'date', 'month': 'date', 'emi due date': 'date', 'instalment due date': 'date', 'installment due date': 'date', 'repayment month': 'date', 'value date': 'date', 'demand date': 'date',
  'principal': 'principal', 'principal amount': 'principal', 'principal component': 'principal', 'principal repayment': 'principal', 'principal repaid': 'principal', 'principal portion': 'principal', 'principal recovery': 'principal', 'principal due': 'principal',
  'interest': 'interest', 'interest amount': 'interest', 'interest component': 'interest', 'interest portion': 'interest', 'interest payable': 'interest', 'interest due': 'interest',
  'emi': 'emi', 'emi amount': 'emi', 'instalment': 'emi', 'installment': 'emi', 'instalment amount': 'emi', 'installment amount': 'emi', 'total payment': 'emi', 'total instalment': 'emi', 'total installment': 'emi',
  'inst amt': 'emi', 'instl amt': 'emi', 'emi amt': 'emi', 'total emi': 'emi', 'repayment amount': 'emi', 'total amount': 'emi', 'total': 'emi', 'total due': 'emi', 'payment': 'emi', 'emi payable': 'emi', 'amount payable': 'emi', 'instalment payable': 'emi',
  'closing balance': 'closing', 'closing principal': 'closing', 'balance principal': 'closing', 'principal outstanding': 'closing', 'outstanding principal': 'closing', 'balance': 'closing', 'outstanding': 'closing',
  'balance outstanding': 'closing', 'closing': 'closing', 'o s principal': 'closing', 'os principal': 'closing', 'closing outstanding': 'closing', 'principal balance': 'closing', 'balance amount': 'closing',
  'outstanding balance': 'closing', 'loan outstanding': 'closing', 'closing principal outstanding': 'closing', 'principal outstanding after emi': 'closing',
  'opening balance': 'opening', 'opening principal': 'opening', 'opening': 'opening', 'opening outstanding': 'opening', 'beginning balance': 'opening', 'principal opening': 'opening', 'opening principal outstanding': 'opening',
};
/** A heading → { field, strength } (2 = a known heading, 1 = by its words) or null */
function fieldOf(text) {
  const t = norm(text);
  if (!t || t.length > 70) return null;
  if (EXACT[t]) return { field: EXACT[t], strength: 2 };
  if (/\bopening\b/.test(t)) return { field: 'opening', strength: 1 };
  if (/^(sr|s|sl|serial|inst|instl|emi|instalment|installment|payment|period|month)\s*(no|number|#)\b/.test(t)) return { field: 'no', strength: 1 };
  if (/\b(closing|outstanding|balance)\b|\bo s\b/.test(t)) return { field: 'closing', strength: 1 };
  if (/\bprincipal\b/.test(t)) return { field: 'principal', strength: 1 };
  if (/\binterest\b/.test(t)) return { field: 'interest', strength: 1 };
  if (/\b(date|dt|due on)\b/.test(t)) return { field: 'date', strength: 1 };
  if (/\b(emi|instal+ments?|repayment amount|total payment|amount payable)\b/.test(t)) return { field: 'emi', strength: 1 };
  return null;
}
const FIELDS = ['no', 'date', 'principal', 'interest', 'emi', 'closing', 'opening'];
const AMOUNT_FIELDS = ['principal', 'interest', 'emi', 'closing'];

/** The best mapping a row of headings gives → { mapping: { field: column }, score, labels } */
function mapRow(cells) {
  const best = {};
  cells.forEach((c, i) => {
    const f = fieldOf(c && c.t);
    if (!f) return;
    if (!best[f.field] || f.strength > best[f.field].strength) best[f.field] = { col: i, strength: f.strength };
  });
  const mapping = Object.fromEntries(Object.entries(best).map(([k, v]) => [k, v.col]));
  const amounts = AMOUNT_FIELDS.filter(k => mapping[k] !== undefined).length;
  const score = Object.keys(mapping).filter(k => k !== 'opening').length + Object.values(best).reduce((a, v) => a + (v.strength === 2 ? 0.1 : 0), 0);
  return { mapping, score, amounts };
}
const headerLike = cells => { const m = mapRow(cells); return m.score >= 2.5 && m.amounts >= 1; };
const merged = (a, b) => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({ t: clean(`${(a[i] && a[i].t) || ''} ${(b[i] && b[i].t) || ''}`) }));

// ── Figures (for headings that say nothing) ─────────────────────────────────────────────────────────────────────
let _LS = null;
const LS = () => (_LS || (_LS = require('./loanSchedule')));
const cellNum = c => { if (!c) return null; if (typeof c.v === 'number') return c.v; const a = LS().parseAmount(c.t); return a === null || Number.isNaN(a) ? null : a; };
const cellDate = c => (c && c.d) || (c && c.t ? LS().parseDate(c.t)?.iso || null : null);

/** No usable heading: find the columns from the figures — dates; a running 1, 2, 3…; C = A + B (EMI = principal + interest); a balance that falls by the principal */
function inferMapping(rows) {
  const width = Math.min(MAX_COLS, Math.max(0, ...rows.map(r => r.length)));
  const body = rows.filter(r => r.some(c => cellNum(c) !== null || cellDate(c)));
  if (body.length < 2) return null;
  const col = i => body.map(r => r[i]);
  const frac = (i, f) => { const v = col(i).filter(c => c && String(c.t || c.v || '').trim()); return v.length ? v.filter(f).length / v.length : 0; };
  const mapping = {};
  for (let i = 0; i < width; i++) if (mapping.date === undefined && frac(i, c => !!cellDate(c) && !(typeof c.v === 'number' && c.v < 1000)) >= 0.6) mapping.date = i;
  for (let i = 0; i < width; i++) {
    if (i === mapping.date || mapping.no !== undefined) continue;
    const v = col(i).map(cellNum);
    const ints = v.filter(x => Number.isInteger(x) && x > 0 && x < 1000);
    if (ints.length >= body.length * 0.6 && ints.every((x, k) => k === 0 || x === ints[k - 1] + 1)) mapping.no = i;
  }
  const nums = [];
  for (let i = 0; i < width; i++) if (i !== mapping.date && i !== mapping.no && frac(i, c => cellNum(c) !== null) >= 0.6) nums.push(i);
  const close = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 1;
  let found = null;
  for (const c of nums) for (const a of nums) for (const b of nums) {
    if (found || a === b || a === c || b === c || a > b) continue;
    const hits = body.filter(r => close(cellNum(r[c]), (cellNum(r[a]) ?? NaN) + (cellNum(r[b]) ?? NaN))).length;
    if (hits >= body.length * 0.7) found = { a, b, c };
  }
  if (found) {
    mapping.emi = found.c;
    // principal rises over the life of a reducing loan, interest falls
    const trend = i => { const v = col(i).map(cellNum).filter(x => x !== null); return v.length > 1 ? v[v.length - 1] - v[0] : 0; };
    const [p, q] = trend(found.a) >= trend(found.b) ? [found.a, found.b] : [found.b, found.a];
    mapping.principal = p; mapping.interest = q;
    for (const i of nums) {
      if ([found.a, found.b, found.c].includes(i)) continue;
      const v = body.map(r => cellNum(r[i]));
      const pr = body.map(r => cellNum(r[p]));
      const hits = v.filter((x, k) => k > 0 && x !== null && v[k - 1] !== null && pr[k] !== null && Math.abs(v[k - 1] - pr[k] - x) <= 1).length;
      if (hits >= (body.length - 1) * 0.7) { mapping.closing = i; break; }
    }
  }
  return Object.keys(mapping).length >= 3 ? mapping : null;
}

/** Where the schedule's headings are in a sheet and which column is which → { header, data_start, mapping, labels, columns, inferred, score } */
function detect(sheet) {
  const rows = sheet.rows || [];
  let best = null;
  const lim = Math.min(rows.length, 80);
  for (let i = 0; i < lim; i++) {
    const tries = [{ cells: rows[i], start: i + 1, header: [i] }];
    if (i + 1 < rows.length) tries.push({ cells: merged(rows[i], rows[i + 1]), start: i + 2, header: [i, i + 1] });
    for (const t of tries) {
      const m = mapRow(t.cells);
      if (m.amounts < 2 || m.score < 3) continue;
      if (!best || m.score > best.score + 0.05) best = { ...m, header: t.header, data_start: t.start, cells: t.cells };
    }
  }
  const width = Math.min(MAX_COLS, Math.max(0, ...rows.map(r => r.length)));
  if (best) {
    // a "date" column that holds only small whole numbers is the serial number
    if (best.mapping.date !== undefined && best.mapping.no === undefined) {
      const v = rows.slice(best.data_start, best.data_start + 30).map(r => r[best.mapping.date]).filter(c => c && String(c.t || '').trim());
      if (v.length && v.every(c => /^\d{1,3}$/.test(String(c.t).trim()))) { best.mapping.no = best.mapping.date; delete best.mapping.date; }
    }
    // a column whose heading says nothing known ("Inst", "Particulars"): taken from its figures when they are unmistakable — dates, a
    // running 1, 2, 3 …, EMI = principal + interest — never over a column the headings already gave
    const filled = [];
    const inf = inferMapping(rows.slice(best.data_start, best.data_start + 60));
    if (inf) for (const f of ['no', 'date', 'principal', 'interest', 'emi', 'closing']) {
      if (best.mapping[f] === undefined && inf[f] !== undefined && !Object.values(best.mapping).includes(inf[f])) { best.mapping[f] = inf[f]; filled.push(f); }
    }
    return { header: best.header, data_start: best.data_start, mapping: best.mapping, labels: best.cells.map(c => clean(c && c.t)), columns: width, inferred: false, filled, score: best.score };
  }
  const inferred = inferMapping(rows);
  if (inferred) return { header: [], data_start: 0, mapping: inferred, labels: [], columns: width, inferred: true, score: Object.keys(inferred).length };
  return { header: [], data_start: 0, mapping: {}, labels: [], columns: width, inferred: true, score: 0 };
}

const TOTAL_RE = /^(grand\s*)?(sub\s*-?\s*)?totals?\b|^total\s+(amount|repayment|payable)|^g\.?\s*total/i;
/**
 * The instalment rows of a sheet under a mapping { field: column } → { rows, skipped: { headers, totals, text, empty }, opening } — values as
 * read (text / Excel numbers and dates), with OCR confidence per field. Nothing is calculated here.
 */
function extract(sheet, mapping, dataStart = 0) {
  const rows = sheet.rows || [];
  const out = [];
  const skipped = { headers: 0, totals: 0, text: 0, empty: 0 };
  let opening = null;
  const used = FIELDS.filter(f => mapping[f] !== undefined && mapping[f] !== null && mapping[f] !== '');
  // a scan read without the decimal point ("8571900" in a column of "85,719.00"-style figures): the point is put back and the value marked for checking
  const twoDec = {};
  for (const f of AMOUNT_FIELDS) {
    if (!used.includes(f)) continue;
    const t = rows.slice(dataStart).map(r => r && r[Number(mapping[f])]).filter(c => c && c.c !== undefined && /\d/.test(c.t || ''));
    twoDec[f] = t.length >= 3 && t.filter(c => /[.,]\d{2}$/.test(c.t)).length >= 0.6 * t.length;
  }
  for (let i = dataStart; i < rows.length && out.length < 1500; i++) {
    const row = rows[i] || [];
    const cell = f => (used.includes(f) ? row[Number(mapping[f])] : null);
    const txt = f => clean(cell(f) && (cell(f).t ?? cell(f).v));
    if (used.every(f => !txt(f))) { skipped.empty += 1; continue; }
    if (headerLike(row)) { skipped.headers += 1; continue; }
    const label = clean((row.find(c => c && /[A-Za-z]/.test(String(c.t || ''))) || {}).t || '');
    const date = cellDate(cell('date'));
    const amounts = AMOUNT_FIELDS.filter(f => cellNum(cell(f)) !== null).length;
    if (!date && TOTAL_RE.test(label)) { skipped.totals += 1; continue; }
    if (!date && amounts === 0) { skipped.text += 1; continue; }
    // a total row without the word "Total": no date, no serial number, and its principal is the sum of the rows above
    const noVal = cellNum(cell('no'));
    if (!date && noVal === null && out.length > 1) {
      const big = f => { const v = cellNum(cell(f)); if (v === null) return false; const prev = out.map(r => Math.abs(LS().parseAmount(r[f]) || 0)); const sum = prev.reduce((a, x) => a + x, 0); return Math.abs(v - sum) <= Math.max(1, out.length) || v > 2.5 * Math.max(...prev); };
      if (['principal', 'interest', 'emi'].some(f => cell(f) && big(f))) { skipped.totals += 1; continue; }
    }
    // the disbursement line at the top: only a balance (no principal, interest or EMI) before any instalment
    if (!out.length && ['principal', 'interest', 'emi'].every(f => !cellNum(cell(f))) && cellNum(cell('closing'))) { opening = cellNum(cell('closing')); skipped.text += 1; continue; }
    const r = { conf: {}, src: {} };
    for (const f of used) {
      const c = cell(f);
      if (!c) { r[f] = ''; continue; }
      r[f] = f === 'date' ? (c.d || clean(c.t)) : (typeof c.v === 'number' ? c.v : clean(c.t));
      if (twoDec[f] && c.c !== undefined && /^\d{4,}$/.test(r[f])) { r[f] = `${r[f].slice(0, -2)}.${r[f].slice(-2)}`; r.conf[f] = Math.min(c.c, 40); r.repaired = [...(r.repaired || []), f]; }
      // a scan often reads a small comma as a full stop ("2.34.464.00"): with two or more separators and two digits after the last, the
      // earlier ones are grouping — read so, and marked for checking (the EMI and closing-balance checks catch a wrong reading)
      else if (c.c !== undefined && AMOUNT_FIELDS.includes(f) && /^\d+(\.\d+)+[.,]\d{2}$|^\d+([.,]\d+)*\.\d+,\d{2}$/.test(String(r[f]))) {
        const t = String(r[f]);
        r[f] = `${t.slice(0, -3).replace(/[.,]/g, '')}.${t.slice(-2)}`; r.conf[f] = Math.min(c.c, 45); r.repaired = [...(r.repaired || []), f];
      }
      r.src[f] = c.c !== undefined ? 'ocr' : 'lender';
      if (c.c !== undefined && r.conf[f] === undefined) r.conf[f] = c.c;
    }
    r.line = i + 1;
    out.push(r);
  }
  return { rows: out, skipped, opening };
}

// ── Excel and CSV ───────────────────────────────────────────────────────────────────────────────────────────────
function excelGrids(buf, type) {
  const wb = type === 'csv'
    ? XLSX.read(buf.toString('utf8').replace(/^﻿/, ''), { type: 'string', raw: true, sheetRows: MAX_ROWS })
    : XLSX.read(buf, { type: 'buffer', cellFormula: false, cellHTML: false, cellNF: true, cellDates: false, sheetRows: MAX_ROWS });
  const sheets = [];
  for (const name of wb.SheetNames.slice(0, MAX_SHEETS)) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) { sheets.push({ name, rows: [] }); continue; }
    const rg = XLSX.utils.decode_range(ws['!ref']);
    const rows = [];
    for (let r = rg.s.r; r <= Math.min(rg.e.r, rg.s.r + MAX_ROWS - 1); r++) {
      const row = [];
      for (let c = rg.s.c; c <= Math.min(rg.e.c, rg.s.c + MAX_COLS - 1); c++) {
        const x = ws[XLSX.utils.encode_cell({ r, c })];
        if (!x || x.v === undefined || x.v === null) { row.push({ t: '' }); continue; }
        if (x.t === 'n' && x.z && XLSX.SSF.is_date(x.z)) {
          const p = XLSX.SSF.parse_date_code(x.v);
          const iso = p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : '';
          row.push({ t: clean(x.w || iso), d: iso });
        } else if (x.t === 'n') row.push({ t: clean(x.w !== undefined ? x.w : String(x.v)), v: x.v });
        else if (x.t === 'd') row.push({ t: clean(x.w || ''), d: new Date(x.v).toISOString().slice(0, 10) });
        else row.push({ t: clean(x.w !== undefined ? x.w : String(x.v)) });
      }
      while (row.length && !row[row.length - 1].t) row.pop();
      rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return { method: type === 'csv' ? 'csv' : 'excel', sheets, notes: wb.SheetNames.length > MAX_SHEETS ? [`Only the first ${MAX_SHEETS} worksheets were read`] : [] };
}

// ── Word: .docx (Office Open XML) and .doc (Word 97–2003) ───────────────────────────────────────────────────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
const unxml = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? m));
function textOfXml(xml) {
  const parts = [];
  for (const m of String(xml).matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) parts.push(m[1] !== undefined ? unxml(m[1]) : ' ');
  return clean(parts.join(''));
}
/** The outermost <w:tbl> elements of a document (nested tables stay inside their cell) */
function topTables(xml) {
  const out = [];
  const re = /<w:tbl>|<w:tbl\s[^>]*>|<\/w:tbl>/g;
  let depth = 0, start = -1, m;
  while ((m = re.exec(xml))) {
    if (m[0].startsWith('</')) { depth -= 1; if (depth === 0 && start >= 0) { out.push(xml.slice(start, m.index + m[0].length)); start = -1; } }
    else { if (depth === 0) start = m.index; depth += 1; }
  }
  return out;
}
function docxGrids(buf) {
  const cfb = XLSX.CFB.read(buf, { type: 'buffer' });
  const i = cfb.FullPaths.findIndex(p => /(^|\/)word\/document\.xml$/i.test(p));
  if (i < 0) throw Object.assign(new Error('This Word file has no document body'), { status: 422 });
  const xml = Buffer.from(cfb.FileIndex[i].content).toString('utf8');
  const sheets = [];
  topTables(xml).slice(0, MAX_SHEETS).forEach((tbl, n) => {
    const rows = [];
    for (const tr of tbl.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || []) {
      const row = [];
      for (const tc of tr.match(/<w:tc>[\s\S]*?<\/w:tc>|<w:tc\s[^>]*>[\s\S]*?<\/w:tc>/g) || []) {
        row.push({ t: textOfXml(tc) });
        const span = /<w:gridSpan w:val="(\d+)"/.exec(tc);
        for (let k = 1; k < Math.min(Number(span ? span[1] : 1), 20); k++) row.push({ t: '' });
      }
      rows.push(row);
      if (rows.length >= MAX_ROWS) break;
    }
    sheets.push({ name: `Table ${n + 1}`, rows });
  });
  if (!sheets.length) {
    // no table: lines of text with the columns separated by tabs
    const rows = [];
    for (const p of xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || []) {
      const t = String(p).replace(/<w:tab\/>/g, '<w:t>\t</w:t>');
      const line = [...t.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(x => unxml(x[1])).join('');
      if (line.trim()) rows.push(line.split(/\t+| {3,}/).map(x => ({ t: clean(x) })));
    }
    sheets.push({ name: 'Document text', rows: rows.slice(0, MAX_ROWS) });
  }
  return { method: 'docx', sheets: combineTables(sheets), notes: [] };
}
/** A schedule split over several tables (one per page, the headings repeated): the tables with the same columns are read as one */
function combineTables(sheets) {
  if (sheets.length < 2) return sheets;
  const sig = s => { const d = detect(s); return d.inferred ? null : JSON.stringify(d.mapping); };
  const out = [];
  let run = null;
  sheets.forEach(s => {
    const k = sig(s);
    if (run && k && k === run.key) { run.sheet.rows.push(...s.rows); run.last = s.name; run.sheet.name = `${run.first} – ${run.last} (combined)`; }
    else { run = { key: k, first: s.name, last: s.name, sheet: { name: s.name, rows: [...s.rows] } }; out.push(run.sheet); }
  });
  return [...out, ...(out.length < sheets.length ? sheets : [])].slice(0, MAX_SHEETS);
}
/** Word 97–2003: the text from the piece table; tables come as cells ended by character 7, each row ended by one more */
function docText(buf) {
  const cfb = XLSX.CFB.read(buf, { type: 'buffer' });
  const find = name => { const i = cfb.FullPaths.findIndex(p => p.replace(/\/$/, '').split('/').pop() === name); return i >= 0 ? Buffer.from(cfb.FileIndex[i].content) : null; };
  const w = find('WordDocument');
  if (!w || w.length < 0x1AA || w.readUInt16LE(0) !== 0xA5EC) throw Object.assign(new Error('This is not a Word 97–2003 document'), { status: 422 });
  const flags = w.readUInt16LE(0x0A);
  if (flags & 0x0100) throw Object.assign(new Error('The Word document is password-protected (encrypted) — send a copy without a password'), { status: 422 });
  const tbl = find(flags & 0x0200 ? '1Table' : '0Table');
  if (!tbl) throw Object.assign(new Error('The Word document could not be read (no table stream)'), { status: 422 });
  const ccpText = w.readUInt32LE(0x4C);
  const fcClx = w.readUInt32LE(0x01A2), lcbClx = w.readUInt32LE(0x01A6);
  let pos = fcClx;
  while (pos < fcClx + lcbClx && tbl[pos] === 0x01) pos += 3 + tbl.readUInt16LE(pos + 1);
  if (tbl[pos] !== 0x02) throw Object.assign(new Error('The Word document could not be read (no piece table)'), { status: 422 });
  const lcb = tbl.readUInt32LE(pos + 1);
  pos += 5;
  const n = Math.floor((lcb - 4) / 12);
  const cps = Array.from({ length: n + 1 }, (_, k) => tbl.readUInt32LE(pos + 4 * k));
  const base = pos + 4 * (n + 1);
  let text = '';
  for (let k = 0; k < n && text.length < ccpText; k++) {
    const raw = tbl.readUInt32LE(base + 8 * k + 2);
    const len = cps[k + 1] - cps[k];
    if (raw & 0x40000000) { const at = (raw & 0x3FFFFFFF) / 2; text += w.subarray(at, at + len).toString('latin1'); }
    else text += w.subarray(raw, raw + 2 * len).toString('utf16le');
  }
  text = text.slice(0, ccpText);
  // fields: keep the result, drop the instruction ({ PAGE } etc.)
  text = text.replace(/\u0013[^\u0013\u0014\u0015]*\u0014([^\u0013\u0015]*)\u0015/g, '$1').replace(/\u0013[^\u0013\u0015]*\u0015/g, '');
  return text.replace(/[\u0001\u0008]/g, '').replace(/\u000b/g, ' ');
}
function docGrids(buf) {
  const text = docText(buf);
  const sheets = [];
  // table material: runs of paragraphs holding cell marks
  const segs = text.split('\r');
  let cur = null;
  const flush = () => { if (cur) { sheets.push(tableFromCells(cur, `Table ${sheets.length + 1}`)); cur = null; } };
  for (const s of segs) {
    if (s.includes('\u0007')) cur = (cur === null ? '' : `${cur} `) + s;
    else flush();
  }
  flush();
  const real = sheets.filter(s => s.rows.length);
  if (!real.length) {
    const rows = segs.filter(s => s.trim()).map(s => s.split(/\t+| {3,}/).map(x => ({ t: clean(x) }))).slice(0, MAX_ROWS);
    return { method: 'doc', sheets: [{ name: 'Document text', rows }], notes: [] };
  }
  return { method: 'doc', sheets: combineTables(real.slice(0, MAX_SHEETS)), notes: ['Read from a Word 97–2003 (.doc) file — check the columns, empty cells can shift them'] };
}
/** "A\x07B\x07C\x07\x07D\x07…": the first run of filled cells followed by an empty one (the row end) gives the number of columns */
function tableFromCells(s, name) {
  const tok = s.split('\u0007');
  if (tok.length && tok[tok.length - 1].trim() === '') tok.pop();
  let width = 0;
  for (let i = 0; i < tok.length; i++) {
    if (tok[i].trim() === '') { let k = 0; while (k < i && tok[i - 1 - k].trim() !== '') k += 1; if (k >= 2) { width = k; break; } }
  }
  const rows = [];
  if (!width) return { name, rows: [tok.map(t => ({ t: clean(t) }))] };
  let i = 0;
  while (i < tok.length && rows.length < MAX_ROWS) {
    const row = tok.slice(i, i + width).map(t => ({ t: clean(t) }));
    rows.push(row);
    i += width;
    if (i < tok.length && tok[i].trim() === '') i += 1;            // the row-end mark
  }
  return { name, rows };
}

// ── PDF: the text layer (positions → lines → columns), or OCR for a scan ────────────────────────────────────────
function shimCanvas() {
  try { require('canvas'); } catch (_) {
    try { const p = require.resolve('canvas'); require.cache[p] = { id: p, filename: p, loaded: true, exports: require('@napi-rs/canvas') }; } catch (_2) { /* rendering then fails with its own message */ }
  }
}
function pdfjs() {
  shimCanvas();
  const lib = require('pdfjs-dist/legacy/build/pdf.js');
  lib.GlobalWorkerOptions.workerSrc = false;
  return lib;
}
const openPdf = buf => pdfjs().getDocument({ data: new Uint8Array(buf), disableFontFace: true, verbosity: 0, isEvalSupported: false }).promise;

/** items { t, x0, x1, yc (higher = further up the page), h, c? } → lines of tokens (neighbouring pieces of one cell joined) */
function groupLines(items) {
  // left to right, each piece joins the line whose right-most piece it overlaps most in height — a slightly tilted scan keeps its rows
  const byX = [...items].sort((a, b) => a.x0 - b.x0 || b.yc - a.yc);
  const lines = [];
  for (const it of byX) {
    let best = null, bestOv = 0.4;
    for (const L of lines) {
      const ref = L.items[L.items.length - 1];
      if (it.x0 < ref.x1 - 0.5 * Math.min(ref.h, it.h)) continue;                // beside it, not on top of it
      const ov = (Math.min(it.yc + it.h / 2, ref.yc + ref.h / 2) - Math.max(it.yc - it.h / 2, ref.yc - ref.h / 2)) / Math.min(it.h, ref.h);
      const near = Math.abs(it.yc - L.items[0].yc) <= 1.5 * Math.max(it.h, ref.h);   // and not drifting onto the next row
      if (ov > bestOv && near) { best = L; bestOv = ov; }
    }
    if (best) best.items.push(it); else lines.push({ items: [it] });
  }
  for (const L of lines) {
    const ys = L.items.map(x => x.yc).sort((a, b) => a - b);
    L.yc = ys[Math.floor(ys.length / 2)];
    L.h = Math.max(...L.items.map(x => x.h));
  }
  lines.sort((a, b) => b.yc - a.yc);
  for (const L of lines) {
    L.items.sort((a, b) => a.x0 - b.x0);
    const toks = [];
    for (const it of L.items) {
      const prev = toks[toks.length - 1];
      const gap = prev ? it.x0 - prev.x1 : Infinity;
      if (prev && gap < 0.4 * L.h) { prev.t = clean(`${prev.t}${gap > 0.12 * L.h ? ' ' : ''}${it.t}`); prev.x1 = Math.max(prev.x1, it.x1); if (it.c !== undefined) prev.c = Math.min(prev.c ?? 100, it.c); }
      else toks.push({ t: clean(it.t), x0: it.x0, x1: it.x1, ...(it.c !== undefined ? { c: it.c } : {}) });
    }
    L.tokens = toks.filter(t => t.t);
  }
  return lines.filter(L => L.tokens.length);
}
const isFigure = t => /\d/.test(t) && (LS().parseAmount(t) !== null && !Number.isNaN(LS().parseAmount(t)) || !!LS().parseDate(t));
/** Lines of every page → one grid: each page's heading line fixes the columns (a page without one keeps the last page's) */
function linesToSheet(pages, name) {
  const rows = [];
  let bounds = null, width = 0;
  const lineScore = L => mapRow(L.tokens.map(t => ({ t: t.t }))).score;
  pages.forEach(lines => {
    let hi = -1, best = 0;
    lines.forEach((L, i) => { const s = lineScore(L); if (s >= 3 && s > best) { best = s; hi = i; } });
    if (hi >= 0) {
      let head = lines[hi].tokens.map(t => ({ ...t }));
      // a heading on two lines ("Principal" over "Amount"): the line below without figures joins it
      const next = lines[hi + 1];
      if (next && !next.tokens.some(t => isFigure(t.t)) && Math.abs(lines[hi].yc - next.yc) < 2.6 * lines[hi].h) {
        for (const t of next.tokens) {
          const c = (t.x0 + t.x1) / 2;
          const h = head.find(x => c >= x.x0 - 4 && c <= x.x1 + 4);
          if (h) h.t = `${h.t} ${t.t}`; else head.push({ ...t });
        }
        head.sort((a, b) => a.x0 - b.x0);
        lines.splice(hi + 1, 1);
      }
      bounds = head.slice(0, -1).map((t, i) => (t.x1 + head[i + 1].x0) / 2);
      width = head.length;
      for (let i = 0; i < hi; i++) rows.push([{ t: lines[i].tokens.map(t => t.t).join(' ') }]);
      rows.push(head.map(t => ({ t: clean(t.t) })));
      lines = lines.slice(hi + 1);
    } else if (!bounds) {
      // no heading yet: columns from where the figures line up
      const xs = lines.filter(L => L.tokens.length >= 3).flatMap(L => L.tokens.map(t => (t.x0 + t.x1) / 2)).sort((a, b) => a - b);
      const centres = [];
      for (const x of xs) { if (!centres.length || x - centres[centres.length - 1].last > 18) centres.push({ sum: x, n: 1, last: x }); else { const c = centres[centres.length - 1]; c.sum += x; c.n += 1; c.last = x; } }
      const cs = centres.filter(c => c.n >= 2).map(c => c.sum / c.n);
      if (cs.length >= 3) { bounds = cs.slice(0, -1).map((x, i) => (x + cs[i + 1]) / 2); width = cs.length; }
    }
    for (const L of lines) {
      if (!bounds) { rows.push(L.tokens.map(t => ({ t: t.t, ...(t.c !== undefined ? { c: t.c } : {}) }))); continue; }
      const cells = Array.from({ length: width }, () => ({ t: '' }));
      for (const t of L.tokens) {
        const c = (t.x0 + t.x1) / 2;
        let k = bounds.findIndex(b => c < b);
        if (k < 0) k = width - 1;
        cells[k] = { t: clean(`${cells[k].t} ${t.t}`), ...(t.c !== undefined || cells[k].c !== undefined ? { c: Math.min(cells[k].c ?? 100, t.c ?? 100) } : {}) };
      }
      rows.push(cells);
    }
  });
  return { name, rows: rows.slice(0, MAX_ROWS) };
}

async function pdfGrids(buf, { ocr = true, ocrPages = OCR_PAGES, ocrMs = OCR_MAX_MS } = {}) {
  let doc;
  try { doc = await openPdf(buf); }
  catch (e) {
    if (/password/i.test(String(e && (e.name || e.message)))) throw Object.assign(new Error('The PDF is password-protected — upload a copy without a password'), { status: 422 });
    throw Object.assign(new Error(`The PDF could not be opened (${String(e && e.message).slice(0, 120)})`), { status: 422 });
  }
  const pages = [];
  let chars = 0;
  const N = Math.min(doc.numPages, MAX_PAGES);
  for (let p = 1; p <= N; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim()).map(it => ({ t: it.str, x0: it.transform[4], x1: it.transform[4] + (it.width || 0), yc: it.transform[5] + (Math.abs(it.transform[3]) || it.height || 8) / 2, h: Math.abs(it.transform[3]) || it.height || 8 }));
    chars += items.reduce((a, it) => a + it.t.trim().length, 0);
    pages.push(groupLines(items));
    page.cleanup();
  }
  const notes = doc.numPages > MAX_PAGES ? [`Only the first ${MAX_PAGES} pages were read`] : [];
  if (chars >= 40 * N) { await doc.destroy(); return { method: 'pdf_text', sheets: [linesToSheet(pages, `PDF (${N} page${N === 1 ? '' : 's'})`)], pages: doc.numPages, notes }; }
  // a scan (no text layer to speak of): read with OCR
  if (!ocr) { await doc.destroy(); return { method: 'pdf_scan', sheets: [], pages: doc.numPages, notes: ['The PDF is a scan (no text layer) — OCR was not run'] }; }
  const imgs = [];
  const { createCanvas } = require('@napi-rs/canvas');
  const M = Math.min(doc.numPages, ocrPages);
  for (let p = 1; p <= M; p++) {
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(4, Math.sqrt(12e6 / (base.width * base.height))) });         // ~300 dpi for an A4 page
    const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
    unline(ctx, canvas.width, canvas.height);
    imgs.push(canvas.toBuffer('image/png'));
    page.cleanup();
    await new Promise(r => setImmediate(r));
  }
  await doc.destroy();
  const ocrPagesOut = await ocrImages(imgs, ocrMs);
  if (doc.numPages > ocrPages) notes.push(`Only the first ${ocrPages} pages of the scan were read`);
  notes.push('Read from a scan (OCR): figures marked "check" were read with low confidence');
  return { method: 'ocr', sheets: [linesToSheet(ocrPagesOut, `Scanned PDF (${M} page${M === 1 ? '' : 's'}, OCR)`)], pages: doc.numPages, notes };
}

/**
 * A scanned table's ruled lines confuse OCR: the page is turned black-and-white and every long horizontal or vertical run of dark
 * pixels (a cell border, longer than any character) is wiped before reading.
 */
function unline(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = (d[4 * i] * 0.299 + d[4 * i + 1] * 0.587 + d[4 * i + 2] * 0.114) < 150 ? 1 : 0;
  const kill = new Uint8Array(w * h);
  const minH = Math.round(w * 0.06), minV = Math.round(h * 0.03);
  for (let y = 0; y < h; y++) { let run = 0; for (let x = 0; x <= w; x++) { if (x < w && g[y * w + x]) run += 1; else { if (run >= minH) kill.fill(1, y * w + x - run, y * w + x); run = 0; } } }
  for (let x = 0; x < w; x++) { let run = 0; for (let y = 0; y <= h; y++) { if (y < h && g[y * w + x]) run += 1; else { if (run >= minV) for (let k = y - run; k < y; k++) kill[k * w + x] = 1; run = 0; } } }
  for (let i = 0; i < w * h; i++) { const v = kill[i] || !g[i] ? 255 : 0; d[4 * i] = v; d[4 * i + 1] = v; d[4 * i + 2] = v; d[4 * i + 3] = 255; }
  ctx.putImageData(img, 0, 0);
}
/** OCR of page images (tesseract.js; the English data is downloaded once per server, or read from the working folder) → lines per page */
async function ocrImages(images, maxMs = OCR_MAX_MS) {
  const { createWorker } = require('tesseract.js');
  let worker = null, timer = null, timedOut = false;
  const work = (async () => {
    worker = await createWorker('eng', 1, { logger: () => {}, errorHandler: () => {}, ...(process.env.VERCEL ? { cachePath: require('os').tmpdir() } : {}) });
    await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' });
    const pages = [];
    for (const img of images) {
      if (timedOut) break;
      const { data } = await worker.recognize(img, {}, { blocks: true, text: false });
      const words = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) {
        const text = String(w.text || '').replace(/^[^A-Za-z0-9(₹#-]+|[^A-Za-z0-9).%]+$/g, '');      // stray marks around a word (© “ | ')
        if (!/[A-Za-z0-9]/.test(text)) continue;
        words.push({ t: text, x0: w.bbox.x0, x1: w.bbox.x1, yc: -(w.bbox.y0 + w.bbox.y1) / 2, h: Math.max(4, w.bbox.y1 - w.bbox.y0), c: w.confidence });
      }
      pages.push(groupLines(words));
    }
    return pages;
  })();
  const limit = new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(Object.assign(new Error(`Reading the scan (OCR) did not finish within ${Math.round(maxMs / 1000)} seconds — enter the schedule manually or upload the lender's Excel / PDF`), { status: 422 })); }, maxMs); });
  try { return await Promise.race([work, limit]); }
  finally {
    clearTimeout(timer);
    work.catch(() => {});
    if (worker) worker.terminate().catch(() => {});
    else if (timedOut) work.then(() => worker && worker.terminate().catch(() => {}), () => {});
  }
}

// ── Entry ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** type: lib/extract.js sniff() type (pdf, xlsx, xls, csv, docx, doc) */
async function readGrids(buf, type, opts = {}) {
  if (type === 'xlsx' || type === 'xls' || type === 'csv') return excelGrids(buf, type);
  if (type === 'docx') return docxGrids(buf);
  if (type === 'doc') return docGrids(buf);
  if (type === 'pdf') return pdfGrids(buf, opts);
  throw Object.assign(new Error('A repayment schedule can be imported from Excel (.xlsx, .xls), CSV, Word (.docx, .doc) or PDF'), { status: 415 });
}

/** The sheets of a read file, best first: [{ index, name, rows, score, instalments }] */
function rankSheets(g) {
  return g.sheets.map((s, index) => {
    const d = detect(s);
    const ex = d.score ? extract(s, d.mapping, d.data_start) : { rows: [] };
    return { index, name: s.name, rows: s.rows.length, score: d.score, inferred: d.inferred, instalments: ex.rows.length };
  }).sort((a, b) => (b.instalments >= 2) - (a.instalments >= 2) || b.score - a.score || b.instalments - a.instalments);
}

/** A small text view of a read file (the first rows of each sheet / table) for "Preview File" */
const previewOf = (g, rows = 60) => ({ method: g.method, notes: g.notes || [], sheets: g.sheets.slice(0, 12).map(s => ({ name: s.name, rows: s.rows.slice(0, rows).map(r => r.slice(0, 16).map(c => clean(c && (c.t ?? c.v)))), more: Math.max(0, s.rows.length - rows) })) });

module.exports = { FIELDS, AMOUNT_FIELDS, fieldOf, mapRow, detect, extract, readGrids, rankSheets, previewOf, excelGrids, docxGrids, docGrids, docText, pdfGrids, groupLines, linesToSheet, inferMapping, combineTables };
