// Builds the copy of an Excel workbook that is actually uploaded online (Sync Monitor →
// Excel Files). The server sends a plan per workbook:
//   { sheets: [{ sheet, header?, columns? }] }
// Only the listed sheets are kept. For a sheet with `columns`, the row holding `header`
// is found (within its first 10 rows); every row above it is kept whole, and below it
// only the cells under a header in `columns` (headers compared trimmed). Cell positions
// do not move, so the server reads the copy exactly as it reads the full file. Every
// cell is kept as its value only (no formulas or formatting).
// Returns { wb, kept: [sheet names], missing: [sheet names] }.
export function slimWorkbook(XLSX, wb, plan) {
  const out = XLSX.utils.book_new();
  const kept = [];
  const missing = [];
  const valueOnly = c => (c.t === 'z' ? null : { t: c.t, v: c.v });

  for (const p of plan.sheets || []) {
    const ws = wb.Sheets[p.sheet];
    if (!ws || !ws['!ref']) { missing.push(p.sheet); continue; }

    let keepCell = () => true;
    if (Array.isArray(p.columns) && p.header) {
      const range = XLSX.utils.decode_range(ws['!ref']);
      let headerRow = -1;
      for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 9) && headerRow < 0; r++) {
        for (let c = range.s.c; c <= range.e.c; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          if (cell && String(cell.v ?? '').trim() === p.header) { headerRow = r; break; }
        }
      }
      if (headerRow >= 0) {
        const wanted = new Set(p.columns.map(h => String(h).trim()));
        const cols = new Set();
        for (let c = range.s.c; c <= range.e.c; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r: headerRow, c })];
          if (cell && wanted.has(String(cell.v ?? '').trim())) cols.add(c);
        }
        keepCell = addr => { const { r, c } = XLSX.utils.decode_cell(addr); return r < headerRow || cols.has(c); };
      }
    }

    const slim = { '!ref': ws['!ref'] };
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!' || !keepCell(addr)) continue;
      const v = valueOnly(ws[addr]);
      if (v) slim[addr] = v;
    }
    XLSX.utils.book_append_sheet(out, slim, p.sheet);
    kept.push(p.sheet);
  }
  return { wb: out, kept, missing };
}
