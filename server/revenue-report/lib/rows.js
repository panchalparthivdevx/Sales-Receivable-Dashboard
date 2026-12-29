/**
 * Revenue Report — building the report's rows (pure functions: no Zoho, no store).
 *
 * One row per invoice line. A credit note line counts against the invoice line it names (invoice_item_id); when it names none,
 * against the only line of its invoice with the same item; otherwise — e.g. a credit note of this year against last year's invoice —
 * it is a row of its own (Invoice Item Total 0, Net = − credit note total). Revenue journals: one row per journal line on an income or
 * other-income account (compact.js revenueAccountIds), amount = credit − debit. Accounts the user left out (config.js EXCLUDED_ACCOUNTS)
 * show nothing: no journal, invoice or credit note line booked to them. Draft and void credit notes do not count. Void invoices and invoices whose detail is still being
 * read show as one row without lines.
 *
 * Discount and TDS of a line: a line's own discount / TDS when Zoho has one; otherwise the invoice's discount (entity level) or the TDS
 * the customer withheld (recorded with the payment) shared over the lines in proportion to their item totals. A credit note line counts
 * before its note's discount (as printed and as in Zoho's ledger); that discount comes off the Discount column.
 * State Wise Revenue: no organisation has such a field, so it is the branch's state (Zoho branches), else the invoice's place of supply.
 *
 * Edits kept in the dashboard (overrides, key → column → {value, by, at}): invoice custom fields at document level ("inv:<id>"),
 * everything else at line level ("inv:<id>:<line>", "cn:<id>:<line>", "jr:<id>:<line>").
 *
 * The part of the year the user uploads as an Excel (config.js UPLOADED_PERIODS; FY 2026-27: April–September) shows the file's rows
 * (lib/upload.js, kind 'up', not editable) and nothing from Zoho.
 */

'use strict';

const C = require('./config');
const K = require('./compact');

const STATUS = { paid: 'Paid', overdue: 'Overdue', sent: 'Sent', partially_paid: 'Partially Paid', draft: 'Draft', void: 'Void', unpaid: 'Unpaid', viewed: 'Viewed',
  open: 'Open', closed: 'Closed', published: 'Published', pending_approval: 'Pending Approval', approved: 'Approved' };
const pretty = s => STATUS[s] || String(s || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const DEFAULT_CF_API = { invoice_category: 'cf_invoice_category', sector: 'cf_sector', model: 'cf_model_wise_revenue', tier: 'cf_tier_wise_revenue',
  state: 'cf_state_wise_revenue', city: 'cf_city_wise_revenue', broker: 'cf_broker_non_broker' };
const CF_COLS = Object.keys(C.CF_LABELS);
const EDIT_COLS = C.COLUMNS.filter(c => c.edit).map(c => c.key);
const COUNTED_CN = s => !['void', 'draft'].includes(String(s || ''));

/** Split `total` over `weights` (the last share takes the rounding remainder) */
function allocate(total, weights) {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!total || !sum) return weights.map(() => 0);
  let left = K.r2(total);
  return weights.map((w, i) => {
    if (i === weights.length - 1) return K.r2(left);
    const v = K.r2(total * w / sum); left -= v; return v;
  });
}

const monthTagOf = tags => { const t = (tags || []).find(x => C.norm(x.tag) === C.LINE_MONTH_TAG); return t ? t.option : ''; };

/** What the stored documents tell about the organisation's ids: the Line Item Month tag's options, No of Seat field ids */
function observed(data) {
  const out = { month_tag: null, seat_cf: { inv: '', cn: '' } };
  const seeTags = tags => {
    for (const t of tags || []) {
      if (C.norm(t.tag) !== C.LINE_MONTH_TAG || !t.tag_id) continue;
      if (!out.month_tag) out.month_tag = { tag_id: t.tag_id, options: {} };
      if (t.option && t.option_id) out.month_tag.options[t.option] = t.option_id;
    }
  };
  for (const inv of Object.values(data.invoices || {})) for (const l of inv.lines || []) { seeTags(l.tags); if (!out.seat_cf.inv && l.seat_cf) out.seat_cf.inv = l.seat_cf; }
  for (const cn of Object.values(data.creditnotes || {})) for (const l of cn.lines || []) { seeTags(l.tags); if (!out.seat_cf.cn && l.seat_cf) out.seat_cf.cn = l.seat_cf; }
  return out;
}

/** Credit note lines → the invoice line each reduces; the rest stand alone */
function linkCreditNotes(invoices, creditnotes) {
  const lineOwner = new Map();                    // invoice line id → invoice id
  for (const inv of Object.values(invoices)) for (const l of inv.lines || []) lineOwner.set(l.id, inv.id);
  const links = new Map();                        // invoice line id → [{cn_id, cn_number, line_id, item_total, seats, seat_cf}]
  const orphans = [];                             // [{cn, line}]
  for (const cn of Object.values(creditnotes)) {
    if (!COUNTED_CN(cn.status)) continue;
    for (const l of cn.lines || []) {
      let target = l.invoice_item_id && lineOwner.has(l.invoice_item_id) ? l.invoice_item_id : '';
      if (!target) {
        const invId = l.invoice_id || cn.invoice_id || (cn.invoices && cn.invoices.length === 1 ? cn.invoices[0] : '');
        const inv = invId && invoices[invId];
        if (inv && l.item_id) { const same = (inv.lines || []).filter(x => x.item_id === l.item_id); if (same.length === 1) target = same[0].id; }
      }
      const ref = { cn_id: cn.id, cn_number: cn.number, line_id: l.id, item_total: l.item_total, discount: l.discount || 0, seats: l.seats, seat_cf: l.seat_cf };
      if (target) { if (!links.has(target)) links.set(target, []); links.get(target).push(ref); }
      else orphans.push({ cn, line: l });
    }
  }
  return { links, orphans };
}

/**
 * Rows of one company. `data` = sync.loadCompany(); `overrides` = ov_<company>. Every row carries:
 *   key, kind ('inv' | 'cn' | 'jr' | 'inv_void' | 'inv_pending'), co (company id), doc_id, line_id, the columns' values,
 *   _zoho: columns whose edit is written to Zoho for this row, _ov: columns showing a dashboard edit, _derived: columns filled by rule.
 */
function buildCompanyRows(company, data, overrides = {}) {
  const co = typeof company === 'string' ? C.companyById(company) : company;
  const meta = data.meta || {};
  const invoices = data.invoices || {};
  const idxInv = (data.idx && data.idx.inv) || {};
  const excluded = C.excludedOf(co.id);                                   // left out at the user's request
  const accountsIncome = K.revenueAccountIds(meta.accounts, excluded);   // journals: income and other-income accounts only
  const cfCols = meta.cf_cols || {};
  const cfApi = col => (cfCols[col] && cfCols[col].api) || (meta.cf_cols ? '' : DEFAULT_CF_API[col]);
  const master = meta.item_master || {};
  const branches = meta.branches || {};
  const obs = observed(data);
  // Zoho from data.zoho_from only (the user's Excel has the days before — config.js UPLOADED_PERIODS). A credit note of these months against
  // an invoice of the Excel's months stands alone, as one against last year's invoice does.
  const zFrom = data.zoho_from || '';
  const early = d => !!zFrom && String(d || '') < zFrom;
  const inWin = docs => (zFrom ? Object.fromEntries(Object.entries(docs).filter(([, d]) => !early(d.date))) : docs);
  const { links, orphans } = linkCreditNotes(inWin(invoices), inWin(data.creditnotes || {}));
  const rows = [];

  const zohoColsInv = (inv, l) => {
    const z = ['account'];
    if (obs.seat_cf.inv || (l && l.seat_cf)) z.push('seats_a');
    if (obs.month_tag) z.push('line_month');
    for (const col of CF_COLS) if (cfCols[col]) z.push(col);
    const ls = links.get(l.id) || [];
    if (ls.length === 1 && (ls[0].seat_cf || obs.seat_cf.cn)) z.push('cn_seats_b');
    return z;
  };
  const stateOf = (inv) => {
    const b = branches[inv.branch_id];
    if (b && b.state) return b.state;
    return C.STATE_CODES[String(inv.pos || '').toUpperCase()] || '';
  };
  const base = (o) => ({ company: co.name, co: co.id, elimination: C.isGroupCustomer(o.customer) ? 'YES' : 'NO', category: '', ...o });

  // invoices
  for (const [id, r] of Object.entries(idxInv)) {
    const inv = invoices[id];
    if (early(r.date) || (inv && early(inv.date))) continue;
    if (!inv) {
      const kind = r.status === 'void' ? 'inv_void' : 'inv_pending';
      rows.push(base({ key: `inv:${id}`, kind, doc_id: id, line_id: '', status: pretty(r.status) + (kind === 'inv_pending' ? ' (reading details…)' : ''), status_code: r.status,
        date: r.date, number: r.number, customer: r.customer, branch: r.branch, total: r.inr_total === undefined ? r.total : r.inr_total, sub_total: null, item_total_c: null, net_total: null, cn_total_d: null,
        _zoho: [], _ov: [], _derived: [], _ro: true }));
      continue;
    }
    const lines = inv.lines || [];
    const weights = lines.map(l => Math.max(0, l.item_total));
    const lineHasDiscount = lines.some(l => l.discount > 0);
    const discShares = !lineHasDiscount && inv.discount_type !== 'item_level' && inv.discount_total > 0 ? allocate(inv.discount_total, weights) : null;
    const lineHasTds = lines.some(l => l.tds > 0);
    const tdsShares = !lineHasTds && inv.tds_withheld > 0 ? allocate(inv.tds_withheld, weights) : null;
    const cf = col => { const a = cfApi(col); return a && inv.cf && inv.cf[a] ? inv.cf[a].value : ''; };
    lines.forEach((l, i) => {
      if (excluded.has(l.account_id)) return;
      const ls = links.get(l.id) || [];
      const b = ls.length ? ls.reduce((s, x) => s + (x.seats === null || x.seats === undefined ? 0 : Number(x.seats)), 0) : null;
      const bKnown = ls.some(x => x.seats !== null && x.seats !== undefined);
      const d = K.r2(ls.reduce((s, x) => s + x.item_total, 0));
      const cnDisc = K.r2(ls.reduce((s, x) => s + (x.discount || 0), 0));   // a credit note's discount gives the invoice's discount back
      const im = master[l.item_id] || {};
      const derived = [];
      let state = cf('state');
      if (!state && !cfCols.state) { state = stateOf(inv); if (state) derived.push('state'); }
      const row = base({
        key: `inv:${id}:${l.id}`, kind: 'inv', doc_id: id, line_id: l.id, status: pretty(inv.status), status_code: inv.status, date: inv.date, number: inv.number,
        account: l.account, account_id: l.account_id, cn_numbers: [...new Set(ls.map(x => x.cn_number))].sort().join(', '), customer: inv.customer, branch: inv.branch, item: l.name,
        seat_billed: im.seat_billed === undefined ? null : im.seat_billed, seats_a: l.seats, sqft: im.sqft === undefined ? null : im.sqft,
        cn_seats_b: bKnown ? b : null, cn_total_d: d, quantity: l.qty, item_total_c: l.item_total, sub_total: inv.sub_total, total: inv.total,
        invoice_category: cf('invoice_category'), sector: cf('sector'), model: cf('model'), tier: cf('tier'), state, city: cf('city'), broker: cf('broker'),
        line_month: monthTagOf(l.tags), discount: K.r2((l.discount > 0 ? l.discount : (discShares ? discShares[i] : 0)) - cnDisc), tds: l.tds > 0 ? l.tds : (tdsShares ? tdsShares[i] : 0),
        einvoice: inv.einvoice, currency: inv.currency && inv.currency !== 'INR' ? inv.currency : '', fcy_item_total: inv.currency && inv.currency !== 'INR' ? l.fcy_item_total : null, _cn_links: ls.map(x => ({ cn_id: x.cn_id, line_id: x.line_id, cn_number: x.cn_number })),
        _zoho: zohoColsInv(inv, l), _ov: [], _derived: derived,
      });
      rows.push(row);
    });
  }
  // credit notes that stand alone
  for (const { cn, line: l } of orphans) {
    if (excluded.has(l.account_id)) continue;
    const cf = col => { const a = cfApi(col); return a && cn.cf && cn.cf[a] ? cn.cf[a].value : ''; };
    rows.push(base({
      key: `cn:${cn.id}:${l.id}`, kind: 'cn', doc_id: cn.id, line_id: l.id, status: `Credit Note – ${pretty(cn.status)}`, status_code: `cn_${cn.status}`, date: cn.date,
      number: cn.invoice_number || '', account: l.account, account_id: l.account_id, cn_numbers: cn.number, customer: cn.customer, branch: cn.branch, item: l.name,
      seat_billed: null, seats_a: null, sqft: null, cn_seats_b: l.seats, cn_total_d: l.item_total, quantity: l.qty, item_total_c: 0, sub_total: null, total: null,
      invoice_category: cf('invoice_category'), sector: cf('sector'), model: cf('model'), tier: cf('tier'), state: cf('state'), city: cf('city'), broker: cf('broker'),
      line_month: monthTagOf(l.tags), discount: l.discount ? K.r2(-l.discount) : null, tds: null,
      _zoho: (l.seat_cf || obs.seat_cf.cn) ? ['cn_seats_b'] : [], _ov: [], _derived: [], _cn_links: [{ cn_id: cn.id, line_id: l.id, cn_number: cn.number }],
    }));
  }
  // revenue journals
  for (const j of Object.values(data.journals || {})) {
    if (early(j.date)) continue;
    for (const l of j.lines || []) {
      if (accountsIncome.size && !accountsIncome.has(l.account_id)) continue;
      const amt = K.r2(l.dc === 'credit' ? l.amount : -l.amount);
      rows.push(base({
        key: `jr:${j.id}:${l.id}`, kind: 'jr', doc_id: j.id, line_id: l.id, status: `Journal – ${pretty(j.status)}`, status_code: `jr_${j.status}`, date: j.date, number: j.number,
        account: l.account, account_id: l.account_id, cn_numbers: '', customer: l.customer, branch: j.branch, item: `Journal: ${l.description || j.notes || j.reference || ''}`.trim(),
        seat_billed: null, seats_a: null, sqft: null, cn_seats_b: null, cn_total_d: 0, quantity: null, item_total_c: amt, sub_total: null, total: null,
        invoice_category: '', sector: '', model: '', tier: '', state: '', city: '', broker: '', line_month: monthTagOf(l.tags), discount: null, tds: null,
        _zoho: [], _ov: [], _derived: [],
      }));
    }
  }
  // dashboard edits, then the computed columns
  for (const row of rows) {
    const docKey = row.key.split(':').slice(0, 2).join(':');
    const lineOv = overrides[row.key] || {}, docOv = overrides[docKey] || {};
    for (const col of EDIT_COLS) {
      const o = CF_COLS.includes(col) && row.kind !== 'jr' ? (lineOv[col] || docOv[col]) : lineOv[col];
      if (o && !row._ro) { row[col] = o.value; row._ov.push(col); row._derived = row._derived.filter(x => x !== col); }
    }
    if (row._ro) continue;
    if (!row._ov.includes('final_seats')) {
      const a = row.seats_a, b = row.cn_seats_b;
      row.final_seats = a === null && b === null ? null : K.r2((Number(a) || 0) - (Number(b) || 0));
    }
    row.net_total = K.r2((Number(row.item_total_c) || 0) - (Number(row.cn_total_d) || 0));
  }
  return rows;
}

// ── Filtering, sorting, totals ───────────────────────────────────────────────
const DEFAULT_HIDDEN_STATUS = new Set(['draft', 'void']);
const statusGroup = code => String(code || '').replace(/^(cn|jr)_/, '');
/** The status chip a row counts under: an invoice's status, 'cn', 'jr'; an uploaded row by its Invoice Status text (upload.js) */
const groupOf = r => (r.kind === 'up' ? r.status_group : r.kind.startsWith('inv') ? statusGroup(r.status_code) : r.kind);
const typeOf = r => (r.kind === 'up' ? (['cn', 'jr'].includes(r.status_group) ? r.status_group : 'inv') : r.kind.startsWith('inv') ? 'inv' : r.kind);

/**
 * params: from, to (dates), status (codes, comma list; default: all but draft and void), types (inv,cn,jr), elim (YES/NO),
 * source (zoho / file: the uploaded Excel), q (text in number / customer / item / branch / account / credit note), sort (column key),
 * dir (asc/desc), page, size
 */
function query(rows, p = {}) {
  const from = p.from || '', to = p.to || '';
  const statuses = p.status ? new Set(String(p.status).split(',').filter(Boolean)) : null;
  const types = p.types ? new Set(String(p.types).split(',').filter(Boolean)) : null;
  const q = String(p.q || '').trim().toLowerCase();
  const elim = p.elim === 'YES' || p.elim === 'NO' ? p.elim : '';
  const source = p.source === 'zoho' || p.source === 'file' ? p.source : '';
  const inPeriod = rows.filter(r => (!from || r.date >= from) && (!to || r.date <= to));
  const statusCounts = {};
  for (const r of inPeriod) { const s = groupOf(r); statusCounts[s] = (statusCounts[s] || 0) + 1; }
  const out = inPeriod.filter(r => {
    const s = groupOf(r);
    if (statuses ? !statuses.has(s) : DEFAULT_HIDDEN_STATUS.has(s)) return false;
    if (types && !types.has(typeOf(r))) return false;
    if (source && (r.kind === 'up') !== (source === 'file')) return false;
    if (elim && r.elimination !== elim) return false;
    if (q && ![r.number, r.customer, r.item, r.branch, r.account, r.cn_numbers, r.invoice_category, r.company].some(v => String(v || '').toLowerCase().includes(q))) return false;
    return true;
  });
  const col = C.COLUMN[p.sort] ? p.sort : 'date';
  const dir = p.dir === 'asc' ? 1 : -1;
  const numeric = ['num', 'amt'].includes((C.COLUMN[col] || {}).type);
  out.sort((a, b) => {
    const x = a[col], y = b[col];
    let c;
    if (numeric) c = (Number(x) || 0) - (Number(y) || 0);
    else c = String(x === null || x === undefined ? '' : x).localeCompare(String(y === null || y === undefined ? '' : y));
    if (!c) c = String(a.number).localeCompare(String(b.number)) || String(a.key).localeCompare(String(b.key));
    return c * dir;
  });
  const totals = {};
  const docSeen = new Set();
  const perDocSeen = {};                     // per-invoice columns: the first line that has a value (an Excel may fill only one line)
  for (const c of C.COLUMNS) if (c.type === 'amt' || c.type === 'num') { totals[c.key] = 0; if (c.per === 'doc') perDocSeen[c.key] = new Set(); }
  for (const r of out) {
    const docKey = `${r.co}:${r.doc_id}`;
    docSeen.add(docKey);
    for (const c of C.COLUMNS) {
      if (!(c.key in totals)) continue;
      const v = r[c.key];
      if (c.per === 'doc') {
        if (v === null || v === undefined || v === '' || perDocSeen[c.key].has(docKey)) continue;
        perDocSeen[c.key].add(docKey);
      }
      totals[c.key] += Number(v) || 0;
    }
  }
  for (const k of Object.keys(totals)) totals[k] = K.r2(totals[k]);
  const size = Math.min(500, Math.max(10, Number(p.size) || 100));
  const pages = Math.max(1, Math.ceil(out.length / size));
  const page = Math.min(pages, Math.max(1, Number(p.page) || 1));
  return { total: out.length, documents: docSeen.size, page, pages, size, rows: out.slice((page - 1) * size, page * size), all: out, totals, status_counts: statusCounts };
}

module.exports = { buildCompanyRows, query, observed, linkCreditNotes, allocate, pretty, groupOf, CF_COLS, EDIT_COLS, DEFAULT_CF_API, STATUS };
