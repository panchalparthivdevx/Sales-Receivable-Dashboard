/**
 * Loans → a loan's details page (21 Dec 2026): repayment schedule calculations checked against independent examples (reducing balance,
 * flat, floating revisions, zero interest, rounding, moratorium, broken period, actual days, leap years), imports from Excel, CSV,
 * Word (.docx and .doc), digital PDF and scanned PDF (OCR), versions, fixed deposits, loan documents, Documents Management → Loans,
 * rights and live / demo separation. Every file used here is built by the test from SYNTHETIC figures.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const H = require('./helpers');
const LS = require('../lib/loanSchedule');
const LI = require('../lib/loanImport');
const LF = require('../lib/loanFd');
const LDOC = require('../lib/loanDocs');
const EX = require('../lib/extract');

const { call, fileForm } = H;
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body).slice(0, 600)}`); return r.body; };
const USERS_JSON = path.join(__dirname, '..', '..', 'users.json');
const md5 = f => (fs.existsSync(f) ? crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex') : 'absent');
const USERS_MD5 = md5(USERS_JSON);

// ── Independent reference calculations (written here, not taken from the engine) ──────────────────────────────────
/** A lender's reducing-balance schedule in whole rupees: EMI and interest rounded to the rupee, the last instalment clears the balance */
function lenderSchedule(P, annual, n, first = '2026-04-10') {
  const r = annual / 1200;
  const emi = Math.round(P * r * (1 + r) ** n / ((1 + r) ** n - 1));
  let bal = P;
  const rows = [];
  for (let i = 1; i <= n; i++) {
    const interest = Math.round(bal * r);
    const principal = i === n ? bal : emi - interest;
    bal -= principal;
    const [y, m] = [+first.slice(0, 4), +first.slice(5, 7) + i - 1];
    const date = `${y + Math.floor((m - 1) / 12)}-${String(((m - 1) % 12) + 1).padStart(2, '0')}-${first.slice(8, 10)}`;
    rows.push({ no: i, date, principal, interest, emi: principal + interest, closing: bal });
  }
  return { emi, rows };
}
const emiOf = (P, r, n) => P * r * (1 + r) ** n / ((1 + r) ** n - 1);
const dmy = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const inrText = v => { const [i, d] = Math.abs(v).toFixed(2).split('.'); const last3 = i.slice(-3), rest = i.slice(0, -3); return `${v < 0 ? '-' : ''}${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${last3}.${d}`; };

const LOAN = { disbursed_paise: 100000000, rate_pct: 12, tenure_months: 12, start_date: '2026-03-10', end_date: '2027-03-09', instalment_day: 10, interest_method: 'Reducing', rate_type: 'Floating' };

test('reducing balance: EMI = P·r·(1+r)^n / ((1+r)^n − 1); interest on the opening balance; the balance carries forward to zero', () => {
  const g = LS.generate(LOAN, LS.defaults(LOAN));
  assert.ok(!g.errors, JSON.stringify(g.errors));
  assert.equal(g.rows.length, 12);
  assert.equal(g.emi, Math.round(emiOf(100000000, 0.01, 12)));             // ₹88,848.79
  assert.equal(g.emi, 8884879);
  assert.equal(g.rows[0].date, '2026-04-10');
  assert.equal(g.rows[0].interest, 1000000);                                // ₹10,000 on ₹10,00,000 at 1 % a month
  assert.equal(g.rows[0].principal, 8884879 - 1000000);
  assert.equal(g.rows[0].closing, 100000000 - (8884879 - 1000000));
  let bal = 100000000;
  for (const r of g.rows) {
    assert.equal(r.interest, Math.round(bal * 0.01), `interest of ${r.no}`);
    assert.equal(r.emi, r.principal + r.interest);
    bal -= r.principal;
    assert.equal(r.closing, bal);
  }
  assert.equal(bal, 0);
  assert.equal(g.totals.principal, 100000000);
  // the final instalment's difference is shown, never hidden: a paisa-level rounding adjustment
  const last = g.rows[11];
  assert.ok(Math.abs(last.emi - g.emi) <= 12, `final difference ${last.emi - g.emi}`);
  if (last.emi !== g.emi) assert.equal(g.adjustments.length, 1);
});

test('nearest rupee: the same figures as an independent lender schedule (₹1 Cr, 12 %, 36 months)', () => {
  const loan = { ...LOAN, disbursed_paise: 1000000000, tenure_months: 36, end_date: '2029-03-09' };
  const g = LS.generate(loan, { ...LS.defaults(loan), rounding: 'Nearest Rupee' });
  const ref = lenderSchedule(10000000, 12, 36);
  assert.equal(g.emi, ref.emi * 100);                                       // ₹3,32,143
  assert.deepEqual(g.rows.map(r => [r.date, r.principal, r.interest, r.emi, r.closing]), ref.rows.map(r => [r.date, r.principal * 100, r.interest * 100, r.emi * 100, r.closing * 100]));
  assert.equal(g.rows[35].emi, 33214600);                                   // the last one ₹3 higher — shown as an adjustment
  assert.equal(g.adjustments[0].amount, 300);
  assert.ok(g.rows.every(r => r.interest % 100 === 0 && r.principal % 100 === 0));
});

test('flat interest: Total Interest = Disbursed × rate × years; instalment = (P + TI) / n', () => {
  const loan = { ...LOAN, disbursed_paise: 50000000, rate_pct: 10, tenure_months: 24, end_date: '2028-03-09', interest_method: 'Fixed' };
  const g = LS.generate(loan, LS.defaults(loan));
  assert.equal(g.rows.length, 24);
  assert.equal(g.totals.interest, 10000000);                                // ₹5,00,000 × 10 % × 2 = ₹1,00,000
  assert.equal(g.totals.principal, 50000000);
  assert.ok(g.rows.every(r => r.emi === 2500000), 'every instalment ₹25,000');
  assert.equal(g.rows[23].closing, 0);
});

test('zero interest, moratorium, broken period, actual days, leap years', () => {
  const zero = LS.generate({ ...LOAN, disbursed_paise: 120000000, rate_pct: 0 }, LS.defaults(LOAN));
  assert.ok(zero.rows.every(r => r.interest === 0 && r.emi === 10000000));
  // 3 months' moratorium with interest paid, then 12 EMIs on the full balance
  const mor = LS.generate({ ...LOAN, tenure_months: 15 }, { ...LS.defaults(LOAN), moratorium_months: '3', first_emi_date: '2026-07-10', moratorium_treatment: 'pay' });
  assert.ok(!mor.errors, JSON.stringify(mor.errors));
  assert.deepEqual(mor.rows.slice(0, 3).map(r => [r.date, r.kind, r.principal, r.interest]), [['2026-04-10', 'moratorium', 0, 1000000], ['2026-05-10', 'moratorium', 0, 1000000], ['2026-06-10', 'moratorium', 0, 1000000]]);
  assert.equal(mor.rows.length, 15);
  assert.equal(mor.rows[3].emi, 8884879);
  // capitalised: the interest is added to the balance (shown as negative principal) and the EMIs are on the larger balance
  const cap = LS.generate({ ...LOAN, tenure_months: 15 }, { ...LS.defaults(LOAN), moratorium_months: '3', first_emi_date: '2026-07-10', moratorium_treatment: 'capitalise' });
  assert.equal(cap.rows[2].closing, Math.round(100000000 * 1.01 ** 3));
  assert.ok(cap.rows.slice(0, 3).every(r => r.emi === 0 && r.principal === -r.interest));
  // broken period: disbursed 5 days before the first cycle starts → 5 days' interest added to instalment 1
  const bp = LS.generate(LOAN, { ...LS.defaults(LOAN), disbursement_date: '2026-03-10', first_emi_date: '2026-04-15' });
  assert.equal(bp.rows[0].interest - 1000000, Math.round(100000000 * 0.12 * 5 / 365));    // ₹1,643.84
  assert.ok(bp.warnings.some(w => w.code === 'broken_period'));
  // actual days: 31 days of March–April at Actual/365
  const ad = LS.generate(LOAN, { ...LS.defaults(LOAN), interest_basis: 'Actual Days', day_count: 'Actual/365' });
  assert.equal(ad.rows[0].interest, Math.round(100000000 * 0.12 * 31 / 365));              // ₹10,191.78
  // leap year: February 2028 has 29 days
  assert.equal(LS.yearFrac('2028-02-10', '2028-03-10', 'Actual/365'), 29 / 365);
  assert.equal(LS.yearFrac('2028-02-10', '2028-03-10', 'Actual/360'), 29 / 360);
  assert.equal(LS.yearFrac('2028-02-10', '2028-03-10', 'Actual/Actual'), 29 / 366);
  assert.equal(LS.yearFrac('2027-12-15', '2028-01-15', 'Actual/Actual'), 17 / 365 + 14 / 366);
  // the 31st in a 30-day month and in February: the month's last day
  assert.equal(LS.shiftMonths('2026-01-31', 1, 31), '2026-02-28');
  assert.equal(LS.shiftMonths('2028-01-31', 1, 31), '2028-02-29');
});

test('a lender EMI typed in that does not repay the loan: the balance left is shown, never forced to zero', () => {
  const g = LS.generate(LOAN, { ...LS.defaults(LOAN), emi_mode: 'manual', emi_amount: '80,000' });
  const last = g.rows[g.rows.length - 1];
  assert.ok(last.closing > 0, 'a balance remains');
  assert.ok(g.warnings.some(w => w.level === 'error' && /not_repaid/.test(w.code)), JSON.stringify(g.warnings));
  const ok2 = LS.generate(LOAN, { ...LS.defaults(LOAN), emi_mode: 'manual', emi_amount: '88,849' });   // the lender's rounded EMI: final row absorbs it
  assert.equal(ok2.rows[11].closing, 0);
  assert.ok(!ok2.warnings.some(w => w.level === 'error'));
});

test('floating rate: only instalments after the effective date change; keep tenure (EMI revised) and keep EMI (tenure revised)', () => {
  const base = LS.generate(LOAN, LS.defaults(LOAN));
  const B6 = base.rows[5].closing;                                          // balance after the 6th EMI (10/09/2026)
  const r2 = 0.13 / 12;
  const kt = LS.revise({ rows: base.rows, settings: base.settings }, LOAN, { rate: '13', effective_date: '10/09/2026', mode: 'keep_tenure' });
  assert.ok(!kt.errors, JSON.stringify(kt.errors));
  assert.equal(kt.kept, 6);
  assert.deepEqual(kt.rows.slice(0, 6), base.rows.slice(0, 6));             // history preserved exactly
  assert.equal(kt.emi, Math.round(emiOf(B6, r2, 6)));
  assert.equal(kt.rows[6].interest, Math.round(B6 * r2));
  assert.equal(kt.rows.length, 12);
  assert.equal(kt.rows[11].closing, 0);
  assert.ok(kt.rows.slice(6).every(r => r.rate === 13));
  const ke = LS.revise({ rows: base.rows, settings: base.settings }, LOAN, { rate: '13', effective_date: '10/09/2026', mode: 'keep_emi' });
  const nper = Math.ceil(-Math.log(1 - r2 * B6 / base.emi) / Math.log(1 + r2));
  assert.equal(ke.rows.length - 6, nper);
  assert.ok(ke.rows.slice(6, -1).every(r => r.emi === base.emi));
  assert.equal(ke.rows[ke.rows.length - 1].closing, 0);
  // effective in the middle of a period: that instalment's interest is split by days (old rate before, new from the date)
  const mid = LS.revise({ rows: base.rows, settings: base.settings }, LOAN, { rate: '13', effective_date: '25/09/2026', mode: 'keep_tenure' });
  const days = 30, before = 15;
  assert.equal(mid.rows[6].interest, Math.round(B6 / 100 / 12 * (12 * before / days + 13 * (days - before) / days)));
  assert.match(mid.rows[6].rate_note, /12% up to 24\/09\/2026, 13% from 25\/09\/2026/);
  // a flat loan is refused (the lender's revised schedule is imported instead)
  assert.ok(LS.revise({ rows: base.rows }, { ...LOAN, interest_method: 'Fixed' }, { rate: '13', effective_date: '10/09/2026', mode: 'keep_tenure' }).errors.rate);
});

test('reading figures and dates as lenders write them', () => {
  assert.equal(LS.parseAmount('1,23,456.78'), 123456.78);
  assert.equal(LS.parseAmount('123,456.78'), 123456.78);
  assert.equal(LS.parseAmount('1.234.567,89'), 1234567.89);
  assert.equal(LS.parseAmount('(1,000)'), -1000);
  assert.equal(LS.parseAmount('₹ 5,000'), 5000);
  assert.equal(LS.parseAmount('Rs. 5,000/-'), 5000);
  assert.equal(LS.parseAmount('-'), 0);
  assert.ok(Number.isNaN(LS.parseAmount('abc')));
  assert.equal(LS.parseAmount(''), null);
  for (const v of ['10/04/2026', '10-04-2026', '10.04.2026', '2026-04-10', '10-Apr-2026', '10 April 2026', 'Apr 10, 2026', 46122, '10th April 2026']) assert.equal(LS.parseDate(v).iso, '2026-04-10', String(v));
  assert.deepEqual(LS.parseDate('Apr-2026'), { iso: '2026-04-01', month_only: true });
  assert.equal(LS.parseDate('31/02/2026'), null);
});

test('checks of typed rows: differences flagged, never corrected; calculated fills marked; duplicates and order', () => {
  const ref = lenderSchedule(1000000, 12, 12);
  const rows = ref.rows.map(r => ({ no: String(r.no), date: dmy(r.date), principal: inrText(r.principal), interest: inrText(r.interest), emi: inrText(r.emi), closing: inrText(r.closing) }));
  const clean = LS.checkRows(rows, { opening: 100000000, instalmentDay: 10 });
  assert.equal(clean.can_save, true);
  assert.deepEqual(clean.counts, { missing: 0, unreadable: 0, mismatch: 0, rounding: 0, duplicates: 0, order: 0, verify: 0, calc: 0 });
  const bad = rows.map(r => ({ ...r }));
  bad[2].interest = '9,000.00';                                             // P + I ≠ EMI
  bad[3].emi = '';                                                           // filled: P + I, marked calculated
  bad[4].date = bad[3].date;                                                 // duplicate date
  bad[6].closing = 'abc';
  const ck = LS.checkRows(bad, { opening: 100000000, instalmentDay: 10 });
  assert.equal(ck.rows[2].interest, 900000);                                // kept as entered
  assert.ok(ck.rows[2].flags.some(f => f.code === 'emi_mismatch'));
  assert.equal(ck.rows[3].src.emi, 'calc');
  assert.equal(ck.rows[3].emi, ck.rows[3].principal + ck.rows[3].interest);
  assert.ok(ck.rows[4].flags.some(f => f.code === 'duplicate_date'));
  assert.ok(ck.rows[6].flags.some(f => f.code === 'unreadable'));
  assert.equal(ck.can_save, false);
  // the reconciliation with the Loan Master
  const rec = LS.reconcile({ ...LOAN }, clean.rows, {});
  assert.equal(rec.find(x => x.key === 'principal').status, 'matched');
  assert.equal(rec.find(x => x.key === 'tenure').status, 'matched');
  assert.equal(rec.find(x => x.key === 'first').status, 'matched');
  assert.equal(rec.find(x => x.key === 'closing').status, 'matched');
});

// ── Synthetic files of the ₹1 Cr schedule in every format ────────────────────────────────────────────────────────
const REF = lenderSchedule(10000000, 12, 36);
const HEAD6 = ['Sr. No.', 'Date of EMI', 'Principal Amount', 'Interest Amount', 'EMI Amount', 'Closing Balance'];
const cells6 = r => [String(r.no), dmy(r.date), inrText(r.principal), inrText(r.interest), inrText(r.emi), inrText(r.closing)];

function xlsxFile() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Synthetic Lender Ltd'], ['Loan account: TEST-0001']]), 'Cover');
  const aoa = [['Synthetic Lender Ltd — Repayment Schedule'], ['Borrower: Synthetic Borrower Ltd', '', 'Loan amount', 10000000], [],
    ['Instalment No.', 'Due Date', 'Opening Balance', 'EMI', 'Principal Component', 'Interest Component', 'Balance Principal']];
  let open = 10000000, fyP = 0, fyI = 0, fy = '2026-27';
  const fyOf = d => (+d.slice(5, 7) >= 4 ? `${d.slice(0, 4)}-${String(+d.slice(2, 4) + 1)}` : `${+d.slice(0, 4) - 1}-${d.slice(2, 4)}`);
  REF.rows.forEach((r, i) => {
    if (fyOf(r.date) !== fy) { aoa.push(['', `Total FY ${fy}`, '', fyP + fyI, fyP, fyI, '']); fy = fyOf(r.date); fyP = 0; fyI = 0; }
    if (i === 20) aoa.push(['Instalment No.', 'Due Date', 'Opening Balance', 'EMI', 'Principal Component', 'Interest Component', 'Balance Principal']);
    aoa.push([r.no, new Date(`${r.date}T00:00:00Z`), open, r.emi, r.principal, r.interest, r.closing]);
    open = r.closing; fyP += r.principal; fyI += r.interest;
  });
  aoa.push(['', `Total FY ${fy}`, '', fyP + fyI, fyP, fyI, '']);
  aoa.push(['', 'Grand Total', '', REF.rows.reduce((a, r) => a + r.emi, 0), 10000000, REF.rows.reduce((a, r) => a + r.interest, 0), '']);
  aoa.push(['Note: this schedule is subject to the loan agreement.']);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa, { cellDates: true }), 'Repayment Schedule');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
function csvFile() {
  return Buffer.from([['Inst', 'Due Dt', 'EMI (Rs.)', 'Principal (Rs.)', 'Interest (Rs.)', 'Outstanding (Rs.)'].join(','),
    ...REF.rows.map(r => [r.no, `${r.date.slice(8)}-${['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+r.date.slice(5, 7)]}-${r.date.slice(0, 4)}`, `"${inrText(r.emi)}"`, `"${inrText(r.principal)}"`, `"${inrText(r.interest)}"`, `"${inrText(r.closing)}"`].join(',')),
    `Total,,"${inrText(REF.rows.reduce((a, r) => a + r.emi, 0))}","1,00,00,000.00",,`].join('\r\n'));
}
function docxFile() {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const tc = t => `<w:tc><w:p><w:r><w:t>${esc(t)}</w:t></w:r></w:p></w:tc>`;
  const tr = cells => `<w:tr>${cells.map(tc).join('')}</w:tr>`;
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
    + '<w:p><w:r><w:t>Repayment Schedule</w:t></w:r></w:p>'
    + `<w:tbl>${tr(HEAD6)}${REF.rows.map(r => tr(cells6(r))).join('')}${tr(['', 'Total', '1,00,00,000.00', inrText(REF.rows.reduce((a, r) => a + r.interest, 0)), '', ''])}</w:tbl>`
    + '<w:p><w:r><w:t>Figures in rupees.</w:t></w:r></w:p></w:body></w:document>';
  const z = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(z, '[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  XLSX.CFB.utils.cfb_add(z, 'word/document.xml', Buffer.from(xml));
  return Buffer.from(XLSX.CFB.write(z, { fileType: 'zip', type: 'buffer' }));
}
/** A Word 97–2003 file built to the published format (FIB + piece table, 8-bit text): cells end with \x07, a row with one more */
function docFile() {
  const text = `Repayment Schedule\r${[HEAD6, ...REF.rows.map(cells6)].map(c => `${c.join('\x07')}\x07\x07`).join('')}Figures in rupees.\r`;
  const w = Buffer.alloc(0x800 + text.length + 16);
  w.writeUInt16LE(0xA5EC, 0);
  w.writeUInt16LE(0x0200, 0x0A);                                           // fWhichTblStm: 1Table
  w.writeUInt32LE(text.length, 0x4C);                                       // ccpText
  w.writeUInt32LE(0, 0x01A2);                                               // fcClx
  w.writeUInt32LE(21, 0x01A6);                                              // lcbClx
  Buffer.from(text, 'latin1').copy(w, 0x800);
  const t = Buffer.alloc(21);
  t[0] = 0x02; t.writeUInt32LE(16, 1); t.writeUInt32LE(0, 5); t.writeUInt32LE(text.length, 9);
  t.writeUInt16LE(0, 13); t.writeUInt32LE(((0x800 * 2) | 0x40000000) >>> 0, 15);
  const z = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(z, 'WordDocument', w);
  XLSX.CFB.utils.cfb_add(z, '1Table', t);
  return Buffer.from(XLSX.CFB.write(z, { type: 'buffer' }));
}
/** A small PDF: pages of text items (digital) or one JPEG per page (a scan) */
function pdfFile(pages) {
  const objs = [null, null];
  const add = o => { objs.push(o); return objs.length; };
  const font = add('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
  const kids = [];
  for (const p of pages) {
    let content, res;
    if (p.jpeg) {
      const img = add({ dict: `<</Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${p.jpeg.length}>>`, stream: p.jpeg });
      content = 'q 595 0 0 842 0 0 cm /Im1 Do Q'; res = `<</XObject<</Im1 ${img} 0 R>>>>`;
    } else {
      content = p.texts.map(t => `BT /F1 ${t.size || 8} Tf 1 0 0 1 ${t.x} ${t.y} Tm (${String(t.s).replace(/[()\\]/g, m => `\\${m}`)}) Tj ET`).join('\n'); res = `<</Font<</F1 ${font} 0 R>>>>`;
    }
    const c = add({ dict: `<</Length ${Buffer.byteLength(content, 'latin1')}>>`, stream: Buffer.from(content, 'latin1') });
    kids.push(add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources ${res}/Contents ${c} 0 R>>`));
  }
  objs[0] = '<</Type/Catalog/Pages 2 0 R>>';
  objs[1] = `<</Type/Pages/Kids[${kids.map(k => `${k} 0 R`).join(' ')}]/Count ${kids.length}>>`;
  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offs = [];
  let len = parts[0].length;
  objs.forEach((o, i) => {
    offs.push(len);
    const b = typeof o === 'string' ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1') : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(b); len += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${len}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref, 'latin1')]);
}
const COLS = [40, 90, 170, 260, 340, 430];
function pageTexts(rows, { title, top = 790 } = {}) {
  const t = [];
  let y = top;
  if (title) { t.push({ x: 40, y, s: title, size: 11 }); y -= 26; }
  HEAD6.forEach((h, i) => t.push({ x: COLS[i], y, s: h, size: 8 }));
  y -= 18;
  for (const r of rows) { cells6(r).forEach((s, i) => t.push({ x: COLS[i], y, s, size: 8 })); y -= 16; }
  return { texts: t, y };
}
function digitalPdf() {
  const p1 = pageTexts(REF.rows.slice(0, 20), { title: 'Repayment Schedule' });
  const p2 = pageTexts(REF.rows.slice(20));
  p2.texts.push({ x: 90, y: p2.y, s: 'Total', size: 8 }, { x: 170, y: p2.y, s: '1,00,00,000.00', size: 8 });
  p2.texts.push({ x: 40, y: p2.y - 30, s: 'Note: figures in rupees. This schedule is subject to the loan agreement.', size: 8 });
  return pdfFile([p1, p2]);
}
/** A scan: each page drawn as a picture (grid lines included, as in a photocopy), no text layer */
function scannedPdf() {
  const { createCanvas } = require('@napi-rs/canvas');
  const pages = [];
  for (const [rows, title] of [[REF.rows.slice(0, 20), 'Repayment Schedule'], [REF.rows.slice(20), '']]) {
    const k = 3.5, W = Math.round(595 * k), Hh = Math.round(842 * k);
    const cv = createCanvas(W, Hh);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, Hh);
    g.fillStyle = '#111'; g.strokeStyle = '#333'; g.lineWidth = 2;
    const { texts } = pageTexts(rows, { title });
    for (const t of texts) { g.font = `${Math.round((t.size || 8) * k)}px sans-serif`; g.fillText(t.s, t.x * k, (842 - t.y) * k); }
    const ys = [...new Set(texts.filter(t => t.size === 8).map(t => t.y))].sort((a, b) => b - a);
    for (const y of [...ys.map(v => v + 11), ys[ys.length - 1] - 6]) { g.beginPath(); g.moveTo(35 * k, (842 - y) * k); g.lineTo(530 * k, (842 - y) * k); g.stroke(); }
    for (const x of [...COLS.map(c => c - 9), 530]) { g.beginPath(); g.moveTo(x * k, (842 - ys[0] - 11) * k); g.lineTo(x * k, (842 - ys[ys.length - 1] + 5) * k); g.stroke(); }
    pages.push({ jpeg: cv.toBuffer('image/jpeg', 90), w: W, h: Hh });
  }
  return pdfFile(pages);
}

async function readAll(buf, name) {
  const s = EX.sniff(buf, name, { allowDoc: true });
  assert.ok(s.ok, s.error);
  const g = await LI.readGrids(buf, s.type);
  const best = g.sheets[LI.rankSheets(g)[0].index];
  const d = LI.detect(best);
  const ex = LI.extract(best, d.mapping, d.data_start);
  return { g, d, ex, ck: LS.checkRows(ex.rows, { opening: 1000000000, instalmentDay: 10 }) };
}
const exact = ck => ck.rows.reduce((bad, r, i) => { const t = REF.rows[i]; if (!t) return bad + 1; return bad + ['principal', 'interest', 'emi', 'closing'].filter(k => r[k] !== t[k] * 100).length + (r.date === t.date ? 0 : 1); }, 0);

test('import: Excel, CSV, Word (.docx, .doc) and digital PDF give the lender\'s 36 instalments exactly; totals and headings skipped', async () => {
  for (const [name, buf] of [['schedule.xlsx', xlsxFile()], ['schedule.csv', csvFile()], ['schedule.docx', docxFile()], ['schedule.doc', docFile()], ['schedule.pdf', digitalPdf()]]) {
    const { ex, ck, g } = await readAll(buf, name);
    assert.equal(ck.rows.length, 36, `${name}: ${ck.rows.length} rows (${g.method})`);
    assert.equal(exact(ck), 0, `${name}: wrong values`);
    assert.equal(ck.can_save, true, name);
    assert.equal(ck.counts.mismatch + ck.counts.missing + ck.counts.unreadable, 0, name);
    if (name.endsWith('.xlsx')) { assert.equal(ex.skipped.headers, 1); assert.ok(ex.skipped.totals >= 4); }
  }
  // .doc only where asked for: everywhere else the module still refuses it
  assert.equal(EX.sniff(docFile(), 'x.doc').ok, false);
  assert.equal(EX.sniff(docFile(), 'x.doc', { allowDoc: true }).type, 'doc');
  assert.equal(EX.sniff(xlsxFile(), 'x.doc', { allowDoc: true }).ok, false);
});

test('import: a scanned PDF is read by OCR — every value that is not exactly right is flagged for checking', { timeout: 240000 }, async () => {
  const { ck, g } = await readAll(scannedPdf(), 'scan.pdf');
  assert.equal(g.method, 'ocr');
  assert.ok(ck.rows.length >= 34, `${ck.rows.length} rows`);
  let cells = 0, right = 0, silent = 0;
  ck.rows.forEach((r, i) => {
    const t = REF.rows[i];
    for (const k of ['principal', 'interest', 'emi', 'closing', 'date']) {
      cells += 1;
      const want = t ? (k === 'date' ? t.date : t[k] * 100) : undefined;
      if (r[k] === want) right += 1;
      else if (!r.flags.length) silent += 1;
    }
  });
  assert.equal(silent, 0, 'a misread value without any flag on its row');
  assert.ok(right / cells >= 0.5, `only ${right} of ${cells} values read exactly`);              // a rough synthetic scan; a clean one reads ~95 %
});

// ── Fixed deposits and documents: pure rules ─────────────────────────────────────────────────────────────────
test('fixed deposits: maturity from the tenure, warnings, cards; lien apart from the status', () => {
  assert.equal(LF.maturityOf('2026-04-01', 12, 'Months'), '2027-04-01');
  assert.equal(LF.maturityOf('2026-01-31', 1, 'Months'), '2026-02-28');
  assert.equal(LF.maturityOf('2026-04-01', 400, 'Days'), '2027-05-06');
  assert.equal(LF.suggestMaturity(10000000, 7, '2026-04-01', '2027-04-01', 'Quarterly'), 10000000);
  assert.equal(LF.suggestMaturity(10000000, 8, '2026-04-01', '2027-04-01', 'On Maturity'), Math.round(10000000 * 1.02 ** 4));
  const loan = { end_date: '2028-03-31', disbursed_paise: 100000000 };
  const fds = [
    { fd_no: 'A', amount_paise: 25000000, rate_pct: 7, status: 'Active', lien: 'Yes', maturity_date: '2027-03-31', maturity_paise: 26750000, auto_renewal: 'No' },
    { fd_no: 'B', amount_paise: 15000000, rate_pct: 8, status: 'Active', lien: 'No', maturity_date: '2028-06-30', maturity_paise: null, auto_renewal: 'Yes' },
    { fd_no: 'C', amount_paise: 50000000, rate_pct: 6, status: 'Released', lien: 'Yes', maturity_date: '2029-01-01', maturity_paise: 50000000 },
  ];
  const s = LF.summary(fds, loan, '2026-11-14');
  assert.deepEqual([s.total_amount, s.active_count, s.lien_amount, s.coverage_pct, s.upcoming_fd], [400000, 2, 250000, 40, 'A']);
  assert.equal(s.weighted_rate, (25 * 7 + 15 * 8) / 40);
  assert.equal(s.maturity_missing, 1);
  assert.deepEqual(s.warnings.map(w => `${w.code}:${w.fd_no}`), ['matures_before_loan:A']);
});

test('Fixed Deposit % on Loan (30 Dec 2026): optional, above 0 and up to 100; kept when a body leaves it out; added up on the active FDs', () => {
  const base = { amount: '1,50,00,000', date: '01/04/2026', rate: '6.45', fd_no: 'fd9', tenure_value: '12', tenure_unit: 'Months', maturity_date: '01/04/2027', maturity: '', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No', bank: { bank: 'HDFC Bank' } };
  const cl = (b, extra) => LF.clean(b, { loan: {}, otherNos: [], ...extra });
  assert.deepEqual(cl({ ...base, loan_pct: '16.67' }).errors, {});
  assert.equal(cl({ ...base, loan_pct: '16.67' }).fd.loan_pct, 16.67);
  assert.equal(cl({ ...base, loan_pct: '10 %' }).fd.loan_pct, 10);
  assert.equal(cl({ ...base, loan_pct: '100' }).fd.loan_pct, 100);
  assert.equal(cl({ ...base, loan_pct: '33.3333' }).fd.loan_pct, 33.3333);
  assert.equal(cl({ ...base, loan_pct: '' }).fd.loan_pct, null);                       // optional
  for (const bad of ['0', '0.00', '100.01', '150', 'ten', '-5', '12.34567', '1e1']) {
    const c = cl({ ...base, loan_pct: bad });
    assert.ok(c.errors.loan_pct, `refused: ${bad}`);
    assert.equal(c.fd.loan_pct, null, bad);
  }
  // a body without the field (an older open screen) keeps the saved figure; sent blank, it is cleared
  assert.equal(cl(base, { savedLoanPct: 12.5 }).fd.loan_pct, 12.5);
  assert.equal(cl(base).fd.loan_pct, null);
  assert.equal(cl({ ...base, loan_pct: '' }, { savedLoanPct: 12.5 }).fd.loan_pct, null);
  // the cards: the active FDs' figures added up; a released FD is not counted; an active FD without it is counted as missing
  const loan = { end_date: '2026-12-31', disbursed_paise: 100000000 };
  const fd = (fd_no, amount_paise, loan_pct, status = 'Active') => ({ fd_no, amount_paise, loan_pct, rate_pct: 7, status, status_date: status === 'Active' ? '' : '2026-10-01', lien: 'Yes', maturity_date: '2027-03-31', date: '2026-04-01' });
  const s1 = LF.summary([fd('A', 25000000, 10), fd('B', 15000000, 5.5), fd('C', 50000000, 50, 'Released')], loan, '2026-11-14');
  assert.deepEqual([s1.loan_pct, s1.loan_pct_missing, s1.coverage_pct], [15.5, 0, 40]);   // the typed % is kept apart from FDs ÷ disbursed (40%)
  const s2 = LF.summary([fd('A', 25000000, 10), fd('B', 15000000, null)], loan, '2026-11-14');
  assert.deepEqual([s2.loan_pct, s2.loan_pct_missing], [10, 1]);
  const s3 = LF.summary([fd('A', 25000000, undefined)], loan, '2026-11-14');            // an FD saved before the field existed
  assert.deepEqual([s3.loan_pct, s3.loan_pct_missing], [null, 1]);
  // shown on the FD, kept in the change history (financial), and in the audit line
  assert.equal(LF.fdView(fd('A', 25000000, 10), loan).loan_pct, 10);
  assert.equal(LF.fdView(fd('A', 25000000, undefined), loan).loan_pct, null);
  const ch = LF.diff({ ...fd('A', 25000000, undefined), id: 'x', bank: {} }, { ...fd('A', 25000000, 12.5), id: 'x', bank: {} });
  assert.deepEqual(ch.map(c => [c.label, c.kind, c.from, c.to]), [['FD No. A · FD % on Loan', 'financial', '', '12.5%']]);
  assert.deepEqual(LF.diff({ ...fd('A', 25000000, undefined), id: 'x', bank: {} }, { ...fd('A', 25000000, null), id: 'x', bank: {} }), []);   // not entered either way: no change
  assert.match(LF.fdLine(fd('A', 25000000, 10)), /^A · ₹2,50,000 \(10% of the loan\) · 7%/);
  assert.doesNotMatch(LF.fdLine(fd('A', 25000000, null)), /of the loan/);
});

test('document types: Sanction Letter and Repayment Schedule built in; added types never duplicated', () => {
  const doc = { types: [] };
  assert.deepEqual(LDOC.typesOf(doc).map(t => t.name), ['Sanction Letter', 'Repayment Schedule']);
  const t = LDOC.addType(doc, '  Loan   Agreement ', '', { id: 'u', name: 'U' });
  assert.equal(t.name, 'Loan Agreement');
  assert.equal(LDOC.typeFolder(t.id, doc), '03_Loan_Agreement');
  assert.throws(() => LDOC.addType(doc, 'loan agreement', '', { id: 'u', name: 'U' }), e => e.status === 409);
  assert.throws(() => LDOC.addType(doc, 'sanction letter', '', { id: 'u', name: 'U' }), e => e.status === 409);
});

test('OneDrive status of a loan document: "In OneDrive" only once the copy was actually uploaded', () => {
  const ready = { connected: true, ready: true };
  assert.equal(LDOC.placeOf({ id: 'f' }, ready).status, 'waiting');                                       // connected, not copied yet
  assert.equal(LDOC.placeOf({ id: 'f', remote: { status: 'pending' } }, ready).status, 'waiting');
  assert.equal(LDOC.placeOf({ id: 'f', remote: { status: 'failed', error: 'x' } }, ready).status, 'failed');
  assert.equal(LDOC.placeOf({ id: 'f', remote: { status: 'unrouted', reason: 'x' } }, ready).status, 'unrouted');
  assert.equal(LDOC.placeOf({ id: 'f', remote: { status: 'simulated', path: 'p' } }, ready).status, 'simulated');
  assert.equal(LDOC.placeOf({ id: 'f' }, { connected: false, ready: false }).status, 'not_connected');
  assert.equal(LDOC.placeOf({ id: 'f' }, { connected: true, ready: false }).status, 'not_connected');
  const up = LDOC.placeOf({ id: 'f', remote: { status: 'uploaded', web_url: 'https://example.invalid/x', path: 'A/B' } }, ready);
  assert.deepEqual([up.status, up.path], ['in_onedrive', 'A/B']);
});

// ── Routes ─────────────────────────────────────────────────────────────────────────────────────────────────────
const S = {};
const loanBody = over => ({
  mode: 'final',
  loan: { entity_id: S.E.id, lender_id: S.lender.id, category_id: 'bank', loan_type: 'Secured', sanction: '10,00,000', disbursed: '10,00,000', rate: '12', rate_type: 'Floating', interest_method: 'Reducing',
    tenure_value: '12', tenure_unit: 'Months', start_date: '10/03/2026', end_date: '09/03/2027', instalment_day: '10', escrow: 'No', ...(over && over.loan) },
  ...Object.fromEntries(Object.entries(over || {}).filter(([k]) => k !== 'loan')),
});
const storeText = () => fs.readdirSync(H.dataDir).map(f => fs.readFileSync(path.join(H.dataDir, f), 'utf8')).join('\n');
const arrRows = rows => rows.map(r => [r.no, r.date, r.principal === null ? '' : r.principal / 100, r.interest === null ? '' : r.interest / 100, r.emi === null ? '' : r.emi / 100, r.closing === null ? '' : r.closing / 100]);

test('routes: details page, schedules, imports, versions, rate revision, fixed deposits, documents, rights, live / demo', { timeout: 300000 }, async t => {
  await H.start();
  t.after(H.stop);
  S.E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Borrower Limited', short_code: 'SYNBR', type: 'PUBLIC', pan: 'ZZZCL7911K', cin: 'U74999GJ2020PLC790021', listed: false })).record;
  S.lender = ok(await call('m', 'POST', '/loans/lenders', { name: 'Synthetic Bank Ltd.' })).lender;
  S.loan = ok(await call('m', 'POST', '/loans', loanBody())).loan;
  S.big = ok(await call('m', 'POST', '/loans', loanBody({ loan: { sanction: '1,00,00,000', disbursed: '1,00,00,000', rate_type: 'Fixed', tenure_value: '36', end_date: '09/03/2029', escrow: 'Yes' },
    escrow: { holder: 'Synthetic Borrower ESCROW', bank: 'HDFC Bank', account: '000987654321', ifsc: 'hdfc0001234', branch: 'Navrangpura' } }))).loan;
  const before = ok(await call('m', 'GET', `/loans/${S.loan.id}`)).loan;

  await t.test('details page: cards say Not Available where data is missing — never zero, never "paid"', async () => {
    const d = ok(await call('c', 'GET', `/loans/${S.loan.id}/details`));
    assert.equal(d.cards.lender, 'Synthetic Bank Ltd.');
    assert.equal(d.cards.disbursed, 1000000);
    assert.equal(d.cards.rate, 12);
    assert.equal(d.cards.outstanding, null);
    assert.equal(d.cards.emi, null);
    assert.equal(d.cards.next_date, null);
    assert.equal(d.cards.fd, null);
    assert.equal(d.cards.end_date, '2027-03-09');
    assert.match(d.cards.remaining, /^3 months/);                          // 14/11/2026 → 09/03/2027, from the End Date
    assert.equal(d.schedule, null);
    assert.equal(d.can_edit, false);                                        // reviewer only looks
    assert.equal((await call('n', 'GET', `/loans/${S.loan.id}/details`)).status, 403);
    assert.equal((await call('m', 'GET', `/loans/${S.loan.id}/details`, undefined, { space: 'demo' })).status, 404);   // live loans are not in the demo
  });

  await t.test('auto: calculate (nothing saved), save Version 1, the cards follow the schedule (scheduled, not actual)', async () => {
    const s0 = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.equal(s0.active, null);
    assert.deepEqual(s0.gaps, []);
    assert.equal(s0.defaults.first_emi_date, '2026-04-10');
    const calc = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule/calculate`, { settings: s0.defaults }));
    assert.equal(calc.emi, 8884879);
    assert.equal(ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`)).active, null);
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: s0.defaults, rev: s0.rev })).status, 403);
    assert.equal((await call('aud', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: s0.defaults, rev: s0.rev })).status, 403);
    // the browser's figures are never trusted: the server calculates again
    const v1 = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: s0.defaults, rev: s0.rev, rows: [[1, '2026-04-10', 1, 1, 2, 0]] }));
    assert.equal(v1.version.v, 1);
    assert.equal(v1.version.source_label, 'Auto Generated');
    const s1 = ok(await call('c', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.equal(s1.active.rows.length, 12);
    assert.equal(s1.active.rows[0].emi, 8884879);
    const d = ok(await call('m', 'GET', `/loans/${S.loan.id}/details`));
    assert.equal(d.cards.emi, 88848.79);
    assert.equal(d.cards.next_date, '2026-12-10');                          // today 14/11/2026
    assert.equal(d.cards.remaining, '4 instalments');
    assert.equal(d.cards.outstanding, null);                                // actual: not recorded yet
    assert.ok(d.cards.scheduled_outstanding > 0);
    assert.match(d.cards.outstanding_note, /scheduled, not actual/);
    S.rev = s1.rev;
  });

  await t.test('versions: a revision needs a reason; the same figures are not a new version; the old one stays', async () => {
    const s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    const set2 = { ...s.active.settings_form, rounding: 'Nearest Rupee' };
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: set2, rev: s.rev })).status, 400);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: s.active.settings_form, rev: s.rev, reason: 'Again' })).status, 409);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: set2, rev: s.rev - 1, reason: 'Stale' })).status, 409);
    ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: set2, rev: s.rev, reason: 'Lender rounds to the rupee' }));
    const s2 = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.deepEqual(s2.versions.map(v => [v.v, v.status]), [[2, 'active'], [1, 'superseded']]);
    assert.equal(s2.versions[0].reason, 'Lender rounds to the rupee');
    assert.equal(ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule/versions/1`)).version.rows[0].emi, 8884879);
  });

  await t.test('manual entry: differences need confirmation, missing values block; drafts kept apart from the active schedule', async () => {
    const ref = lenderSchedule(1000000, 12, 12);
    const rows = ref.rows.map(r => [String(r.no), dmy(r.date), inrText(r.principal), inrText(r.interest), inrText(r.emi), inrText(r.closing)]);
    let s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    const draft = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'manual', mode: 'draft', rows: rows.slice(0, 5), rev: s.rev }));
    s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.equal(s.draft.rows.length, 5);
    assert.equal(s.active.v, 2);                                             // the draft changes nothing active
    assert.equal(draft.rev, s.rev);
    const bad = rows.map(r => [...r]);
    bad[3][3] = '7,000.00';
    const chk = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule/check`, { rows: bad }));
    assert.ok(chk.rows[3].flags.some(f => f.code === 'emi_mismatch'));
    assert.equal(chk.rows[3].interest, 700000);
    const r409 = await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'manual', rows: bad, rev: s.rev, reason: 'Typed from the lender\'s letter' });
    assert.equal(r409.status, 409);
    const missing = bad.map(r => [...r]); missing[5][2] = ''; missing[5][4] = '';
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'manual', rows: missing, rev: s.rev, reason: 'x', confirm: true })).status, 400);
    const v3 = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'manual', rows: bad, rev: s.rev, reason: 'Typed from the lender\'s letter', confirm: true }));
    assert.equal(v3.version.source_label, 'Manually Entered');
    s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.equal(s.active.rows[3].interest, 700000);                        // kept as typed, never corrected
    assert.equal(s.draft, null);
    assert.ok(s.active.confirm && /confirmed/.test(s.active.confirm.note));
  });

  await t.test('rate revision (floating): preview, then a new version — earlier instalments kept, later ones projected; the Loan Master is untouched', async () => {
    // back to an auto schedule at 12 % first
    let s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'auto', settings: s.defaults, rev: s.rev, reason: 'Auto again' }));
    s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    const pv = ok(await call('c', 'POST', `/loans/${S.loan.id}/schedule/revise-rate`, { rate: '13', effective_date: '10/09/2026', mode: 'keep_tenure' }));
    assert.equal(pv.revision.kept, 6);
    assert.ok(pv.rows.slice(6).every(r => r.projected));
    // the instalments up to the effective date are exactly the saved ones — not marked projected, their sources unchanged
    assert.deepEqual(pv.rows.slice(0, 6), s.active.rows.slice(0, 6));
    assert.ok(pv.rows.slice(0, 6).every(r => !r.projected));
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/schedule/revise-rate`, { rate: '13', effective_date: '10/09/2026', mode: 'keep_tenure', preview: false, rev: s.rev })).status, 403);
    const sv = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule/revise-rate`, { rate: '13', effective_date: '10/09/2026', mode: 'keep_tenure', preview: false, rev: s.rev, reason: 'Repo rate change' }));
    assert.match(sv.message, /6 instalment\(s\) recalculated/);
    s = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`));
    assert.equal(s.revisions.length, 1);
    assert.equal(s.revisions[0].old_rate, 12);
    assert.equal(s.loan.rate_now.rate, 13);
    const d = ok(await call('m', 'GET', `/loans/${S.loan.id}/details`));
    assert.equal(d.cards.rate, 13);
    assert.match(d.cards.rate_note, /Revised from 12% with effect from 10\/09\/2026/);
    // a Fixed-rate loan asks first
    const sb = ok(await call('m', 'GET', `/loans/${S.big.id}/schedule`));
    ok(await call('m', 'POST', `/loans/${S.big.id}/schedule`, { source: 'auto', settings: sb.defaults, rev: sb.rev }));
    assert.equal((await call('m', 'POST', `/loans/${S.big.id}/schedule/revise-rate`, { rate: '11', effective_date: '10/09/2026', mode: 'keep_tenure' })).status, 409);
    ok(await call('m', 'POST', `/loans/${S.big.id}/schedule/revise-rate`, { rate: '11', effective_date: '10/09/2026', mode: 'keep_tenure', confirm_fixed: true }));
  });

  await t.test('import: the lender\'s Excel read, reconciled with the Loan Master, saved once with its file under Documents → Repayment Schedule', async () => {
    const im = ok(await call('m', 'POST', `/loans/${S.big.id}/schedule/import`, undefined, { form: fileForm(xlsxFile(), 'Lender schedule.xlsx') }));
    assert.equal(im.rows.length, 36);
    assert.equal(im.can_save, true);
    assert.equal(im.sheets.find(x => x.index === im.sheet).name, 'Repayment Schedule');
    const rec = Object.fromEntries(im.reconciliation.map(x => [x.key, x.status]));
    assert.equal(rec.principal, 'matched');
    assert.equal(rec.tenure, 'matched');
    assert.equal(rec.first, 'matched');
    assert.equal(rec.closing, 'matched');
    assert.notEqual(rec.interest, 'mismatch');
    assert.equal(im.totals.principal, 1000000000);
    // choose columns by hand: map Principal to the Interest column → the checks show the differences
    const wrong = ok(await call('m', 'POST', `/loans/${S.big.id}/schedule/import/${im.import.id}/extract`, { sheet: im.sheet, mapping: { ...im.detected.mapping, principal: im.detected.mapping.interest, interest: im.detected.mapping.principal } }));
    assert.ok(wrong.counts.mismatch > 0);
    const back = ok(await call('m', 'POST', `/loans/${S.big.id}/schedule/import/${im.import.id}/extract`, { sheet: im.sheet, mapping: im.detected.mapping }));
    assert.equal(back.counts.mismatch, 0);
    const prev = ok(await call('m', 'GET', `/loans/${S.big.id}/schedule/import/${im.import.id}/preview`));
    assert.ok(prev.sheets.some(x => x.name === 'Repayment Schedule'));
    // correct one figure before confirming: marked "edited", the rest stay the lender's
    const rows = arrRows(back.rows);
    rows[9][3] = rows[9][3] + 1000;
    const s = ok(await call('m', 'GET', `/loans/${S.big.id}/schedule`));
    assert.equal((await call('m', 'POST', `/loans/${S.big.id}/schedule`, { source: 'import', import_id: im.import.id, rows, rev: s.rev, reason: 'Lender schedule' })).status, 409);
    const v = ok(await call('m', 'POST', `/loans/${S.big.id}/schedule`, { source: 'import', import_id: im.import.id, rows, rev: s.rev, reason: 'Lender schedule', confirm: true }));
    assert.equal(v.version.source_label, 'Imported from Lender');
    assert.equal(v.version.import.edited, 1);
    const s2 = ok(await call('m', 'GET', `/loans/${S.big.id}/schedule`));
    assert.equal(s2.active.rows[0].src.principal, 'lender');
    assert.equal(s2.active.rows[9].src.interest, 'edited');
    // the original file: one document, type Repayment Schedule
    const docs = ok(await call('m', 'GET', `/loans/${S.big.id}/documents`)).documents;
    assert.equal(docs.length, 1);
    assert.equal(docs[0].type, 'Repayment Schedule');
    assert.equal(docs[0].source, 'import');
    assert.notEqual(docs[0].current.onedrive.status, 'in_onedrive');       // OneDrive is not connected in the test: never shown as copied
    // the same file again: refused
    assert.equal((await call('m', 'POST', `/loans/${S.big.id}/schedule/import`, undefined, { form: fileForm(xlsxFile(), 'Lender schedule.xlsx') })).status, 409);
    const list = ok(await call('c', 'GET', `/loans/${S.big.id}/schedule/imports`)).imports;
    assert.ok(list.some(x => x.status === 'confirmed'));
    S.bigRev = s2.rev;
  });

  await t.test('import from a saved document; other formats; discard keeps the history; wrong files refused', async () => {
    const up = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(docxFile(), 'Schedule.docx', { type_id: 'schedule', name: 'Revised schedule', date: '01/10/2026' }) }));
    const im = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents/${up.document.id}/import`, {}));
    assert.equal(im.rows.length, 36);
    assert.equal(im.import.origin.kind, 'document');
    ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule/import/${im.import.id}/discard`, {}));
    const list = ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule/imports`)).imports;
    assert.equal(list[0].status, 'discarded');
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule`, { source: 'import', import_id: im.import.id, rows: arrRows(im.rows), reason: 'x' })).status, 409);
    for (const [buf, name] of [[csvFile(), 'schedule.csv'], [docFile(), 'schedule.doc'], [digitalPdf(), 'schedule.pdf']]) {
      const r = ok(await call('m', 'POST', `/loans/${S.big.id}/schedule/import`, undefined, { form: fileForm(buf, name) }));     // the ₹1 Cr loan
      assert.equal(r.rows.length, 36, name);
      assert.equal(r.counts.mismatch + r.counts.missing, 0, name);
      const wrongLoan = ok(await call('m', 'POST', `/loans/${S.loan.id}/schedule/import`, undefined, { form: fileForm(buf, name) }));   // ₹10 L: the first closing balance cannot follow
      assert.ok(wrongLoan.rows[0].flags.some(f => f.code === 'closing_mismatch'), name);
      assert.equal(wrongLoan.reconciliation.find(x => x.key === 'principal').status, 'mismatch');
    }
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule/import`, undefined, { form: fileForm(Buffer.from('hello'), 'notes.txt') })).status, 415);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/schedule/import`, undefined, { form: fileForm(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'x.png') })).status, 415);
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/schedule/import`, undefined, { form: fileForm(csvFile(), 'a.csv') })).status, 403);
  });

  await t.test('fixed deposits: applicable, several FDs, account kept encrypted with leading zeros, warnings, status apart from lien', async () => {
    const f0 = ok(await call('m', 'GET', `/loans/${S.loan.id}/fds`));
    assert.equal(f0.applicable, '');
    assert.deepEqual(f0.fds, []);
    ok(await call('m', 'POST', `/loans/${S.loan.id}/fds/applicable`, { applicable: 'Yes', rev: f0.rev }));
    const body = { amount: '2,50,000', date: '01/04/2026', rate: '7.25', fd_no: 'fd/001', tenure_value: '12', tenure_unit: 'Months', maturity_date: '01/04/2027', maturity: '2,68,700', payout: 'On Maturity', lien: 'Yes', auto_renewal: 'No',
      bank: { bank: 'HDFC Bank', holder: 'Synthetic Borrower Ltd', account: '000123456789', ifsc: 'hdfc0001234', branch: 'Navrangpura' } };
    const a = ok(await call('m', 'POST', `/loans/${S.loan.id}/fds`, body));
    assert.equal(a.fd.fd_no, 'FD/001');
    assert.equal(a.fd.bank.account_masked, '••••••••6789');
    assert.equal(a.fd.bank.ifsc, 'HDFC0001234');
    assert.deepEqual(a.warnings, []);
    assert.ok(!storeText().includes('000123456789'), 'the account number is never stored in clear');
    const dupe = await call('m', 'POST', `/loans/${S.loan.id}/fds`, { ...body, fd_no: 'FD/001' });
    assert.equal(dupe.status, 400);
    assert.ok(dupe.body.errors.fd_no);
    const b = ok(await call('m', 'POST', `/loans/${S.loan.id}/fds`, { ...body, fd_no: 'FD/002', amount: '1,00,000', rate: '8', maturity_date: '01/01/2027', tenure_value: '8', maturity: '', lien: 'No', bank: { bank: 'ICICI Bank', account: '', ifsc: '' } }));
    assert.ok(b.warnings.some(w => w.code === 'matures_before_loan'));
    assert.ok(b.warnings.some(w => w.code === 'maturity_tenure'));
    const f1 = ok(await call('c', 'GET', `/loans/${S.loan.id}/fds`));
    assert.deepEqual([f1.summary.total_amount, f1.summary.active_count, f1.summary.lien_amount, f1.summary.coverage_pct], [350000, 2, 250000, 35]);
    assert.equal(f1.can_edit, false);
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/fds/${a.fd.id}/reveal`, {})).status, 403);
    assert.equal(ok(await call('m', 'POST', `/loans/${S.loan.id}/fds/${a.fd.id}/reveal`, {})).account_no, '000123456789');
    // released: the status changes, the lien stays as recorded; dates checked
    assert.equal((await call('m', 'PUT', `/loans/${S.loan.id}/fds/${b.fd.id}`, { ...body, fd_no: 'FD/002', amount: '1,00,000', rate: '8', maturity_date: '01/01/2027', tenure_value: '9', maturity: '', lien: 'No', status: 'Released', rev: b.fd.rev, bank: { bank: 'ICICI Bank' } })).status, 400);
    const rel = ok(await call('m', 'PUT', `/loans/${S.loan.id}/fds/${b.fd.id}`, { ...body, fd_no: 'FD/002', amount: '1,00,000', rate: '8', maturity_date: '01/01/2027', tenure_value: '9', maturity: '', lien: 'No', status: 'Released', status_date: '01/11/2026', rev: b.fd.rev, bank: { bank: 'ICICI Bank' } }));
    assert.equal(rel.fd.status, 'Released');
    assert.equal(rel.summary.active_count, 1);
    assert.equal(rel.fd.status_log.length, 2);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/fds/applicable`, { applicable: 'No' })).status, 400);   // an active FD is recorded
    // edit without typing the number again keeps the saved one
    const kept = ok(await call('m', 'PUT', `/loans/${S.loan.id}/fds/${a.fd.id}`, { ...body, remarks: 'Lien letter received', rev: a.fd.rev, bank: { ...body.bank, account: '', account_keep: true } }));
    assert.equal(kept.fd.bank.account_masked, '••••••••6789');
    // copy the ESCROW account of another loan of the company (its number stays encrypted)
    const f2 = ok(await call('m', 'GET', `/loans/${S.big.id}/fds`));
    const esc = f2.bank_choices.find(c => c.source === 'escrow');
    assert.ok(esc && esc.account_masked.endsWith('4321'));
    const cp = ok(await call('m', 'POST', `/loans/${S.big.id}/fds`, { ...body, fd_no: 'FD/100', bank: { copy_ref: esc.ref, bank: esc.bank, holder: esc.holder, ifsc: esc.ifsc, branch: esc.branch } }));
    assert.equal(cp.fd.bank.source, 'escrow');
    assert.equal(ok(await call('m', 'POST', `/loans/${S.big.id}/fds/${cp.fd.id}/reveal`, {})).account_no, '000987654321');
    const d = ok(await call('m', 'GET', `/loans/${S.loan.id}/details`));
    assert.equal(d.cards.fd, 250000);
  });

  await t.test('documents: types, upload, versions, duplicates, preview, download, Word .doc, refused files', async () => {
    const t0 = ok(await call('c', 'GET', '/loan-docs/types'));
    assert.deepEqual(t0.types.map(x => x.name), ['Sanction Letter', 'Repayment Schedule']);
    assert.ok(t0.suggested.includes('Loan Agreement'));
    assert.equal((await call('c', 'POST', '/loan-docs/types', { name: 'Loan Agreement' })).status, 403);
    const ta = ok(await call('m', 'POST', '/loan-docs/types', { name: 'Loan Agreement', description: 'Signed agreement' }));
    assert.equal((await call('ini', 'POST', '/loan-docs/types', { name: ' loan  AGREEMENT ' })).status, 409);
    const pdf = pdfFile([pageTexts(REF.rows.slice(0, 3), { title: 'Sanction letter (synthetic)' })]);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(pdf, 'Sanction.pdf', { type_id: 'sanction', name: '', date: '01/03/2026' }) })).status, 400);
    const d1 = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(pdf, 'Sanction.pdf', { type_id: 'sanction', name: 'Sanction letter', date: '01/03/2026', remarks: 'Original' }) }));
    assert.equal(d1.document.version_label, 'V1.0');
    assert.equal(d1.document.current.by, 'Maker');
    assert.equal(d1.document.current.onedrive.status, 'not_connected');
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(pdf, 'Copy.pdf', { type_id: ta.type.id, name: 'Same file', date: '' }) })).status, 409);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('synthetic picture bytes')]);
    const v2 = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents/${d1.document.id}/version`, undefined, { form: fileForm(png, 'Sanction signed.png', { remarks: 'Signed copy' }) }));
    assert.equal(v2.document.version_label, 'V2.0');
    assert.deepEqual(v2.document.versions.map(v => v.label), ['V1.0', 'V2.0']);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents/${d1.document.id}/version`, undefined, { form: fileForm(pdf, 'again.pdf') })).status, 409);   // an earlier version
    // preview V1 (PDF) in the app; a table preview for a spreadsheet; download the original through a signed link
    const inl = await call('c', 'GET', `/loans/${S.loan.id}/documents/${d1.document.id}/v/1/inline`);
    assert.equal(inl.status, 200);
    assert.equal(inl.headers.get('content-type'), 'application/pdf');
    assert.match(inl.headers.get('content-security-policy'), /sandbox/);
    assert.ok(inl.raw.equals(pdf));
    // the browser fetches the preview in pieces (lib/parts.js, 28 Dec 2026): one piece here, with the real type for the viewer
    const inp = await call('c', 'GET', `/loans/${S.loan.id}/documents/${d1.document.id}/v/1/inline?part=0`);
    assert.deepEqual([inp.status, inp.headers.get('x-c2-parts'), inp.headers.get('x-c2-type')], [200, '1', 'application/pdf']);
    assert.ok(inp.raw.equals(pdf));
    const link = ok(await call('c', 'POST', `/loans/${S.loan.id}/documents/${d1.document.id}/link-url`, { v: 2 }));
    const got = await call(null, 'GET', link.url.replace('/api/compliance2', ''));
    assert.equal(got.status, 200);
    assert.ok(got.raw.equals(png));
    const xl = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(xlsxFile(), 'Agreement annex.xlsx', { type_id: ta.type.id, name: 'Annexure', date: '' }) }));
    assert.equal((await call('m', 'GET', `/loans/${S.loan.id}/documents/${xl.document.id}/v/1/inline`)).status, 415);
    const tbl = ok(await call('m', 'GET', `/loans/${S.loan.id}/documents/${xl.document.id}/v/1/table`));
    assert.ok(tbl.sheets.some(x => x.name === 'Repayment Schedule'));
    const wd = ok(await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(docFile(), 'Old letter.doc', { type_id: ta.type.id, name: 'Word 97 letter', date: '' }) }));
    assert.equal(wd.document.current.type, 'doc');
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(Buffer.from('a,b\n1,2'), 'x.txt', { type_id: 'sanction', name: 'Text', date: '' }) })).status, 415);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(Buffer.from('PK\u0003\u0004 zip'), 'x.zip', { type_id: 'sanction', name: 'Zip', date: '' }) })).status, 415);
    assert.equal((await call('m', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(Buffer.from('%PDF-1.4 X5O!P%@AP-TEST-SIGNATURE'), 'v.pdf', { type_id: 'sanction', name: 'Virus', date: '' }) })).status, 422);
    assert.equal((await call('c', 'POST', `/loans/${S.loan.id}/documents`, undefined, { form: fileForm(pdf, 'c.pdf', { type_id: 'sanction', name: 'Reviewer', date: '' }) })).status, 403);
    // nothing is deleted
    assert.equal((await call('m', 'DELETE', `/loans/${S.loan.id}/documents/${d1.document.id}`)).status, 403);
    const list = ok(await call('c', 'GET', `/loans/${S.loan.id}/documents`));
    assert.equal(list.documents.length, 4);                                 // docx (import test), sanction, annexure, .doc
    assert.equal(list.can_upload, false);
  });

  await t.test('Documents Management → Loans and the documents index: the same records and files, no second copy', async () => {
    const tree = ok(await call('c', 'GET', '/loan-docs/tree'));
    assert.equal(tree.loans.length, 2);
    assert.ok(tree.documents.length >= 5);
    assert.ok(tree.documents.every(d => tree.loans.some(l => l.id === d.loan_id)));
    const idx = ok(await call('1', 'GET', '/documents-index'));
    const rows = (idx.rows || idx.documents || idx.files || []).filter(r => /Loans · /.test(JSON.stringify(r)));
    assert.ok(rows.length >= 5, `index rows for loans: ${rows.length}`);
    const { files } = JSON.parse(fs.readFileSync(path.join(H.dataDir, 'live_files.json'), 'utf8'));
    const loanFiles = files.filter(f => f.kind === 'loan_doc');
    assert.equal(new Set(loanFiles.map(f => f.id)).size, loanFiles.length);
    assert.ok(loanFiles.every(f => f.links.length === 1 && f.links[0].module === 'loan_doc'));
  });

  await t.test('the Loan Master record is not changed by schedules, FDs or documents; the change history records them', async () => {
    const after = ok(await call('m', 'GET', `/loans/${S.loan.id}`)).loan;
    assert.equal(after.rev, before.rev);
    assert.equal(after.modified_at, before.modified_at);
    assert.equal(after.rate, 12);
    const hist = ok(await call('c', 'GET', `/loans/${S.loan.id}/history`)).entries.map(e => e.action);
    for (const a of ['schedule_saved', 'schedule_draft', 'schedule_rate', 'schedule_import', 'fd', 'document']) assert.ok(hist.includes(a), a);
  });

  await t.test('demo: its own loans and stores; reset clears the details too; live untouched', async () => {
    const demo = ok(await call('1', 'GET', '/loans', undefined, { space: 'demo' })).loans;
    const dl = demo.find(l => l.status === 'Active');
    const ds = ok(await call('1', 'GET', `/loans/${dl.id}/schedule`, undefined, { space: 'demo' }));
    assert.equal(ds.active, null);
    if (!ds.gaps.length) ok(await call('1', 'POST', `/loans/${dl.id}/schedule`, { source: 'auto', settings: ds.defaults, rev: ds.rev }, { space: 'demo' }));
    ok(await call('1', 'POST', `/loans/${dl.id}/fds/applicable`, { applicable: 'No' }, { space: 'demo' }));
    ok(await call('1', 'POST', '/demo/reset', {}, { space: 'demo' }));
    const left = fs.readdirSync(H.dataDir).filter(f => /^demo_loan_(sched_|fds|import|rates|doc)/.test(f)).filter(f => fs.readFileSync(path.join(H.dataDir, f), 'utf8').trim() !== 'null');
    assert.deepEqual(left, []);
    assert.equal(ok(await call('m', 'GET', `/loans/${S.loan.id}/schedule`)).active.v >= 5, true);
    assert.ok(!fs.readdirSync(H.dataDir).some(f => /^live_loan/.test(f) && /illustrative/i.test(fs.readFileSync(path.join(H.dataDir, f), 'utf8'))));
  });

  await t.test('the PC\'s users.json is untouched', async () => {
    assert.equal(md5(USERS_JSON), USERS_MD5);
  });
});
