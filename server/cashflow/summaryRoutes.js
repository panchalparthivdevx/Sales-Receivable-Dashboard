/**
 * Management Cash Flow — Cashflow Summary routes (/api/cashflow/summary/*): the user's "Cashflow Summery.xlsx" (21 Dec 2026; lib/summary.js).
 * Mounted by index.js with its gate / audit / company helpers and the inflow and register views it reads.
 *   module ticked   the view
 *   cf_plan         type a Budget Amt. (A) — and on added lines their (B) / (C); add, rename and remove an added outflow line
 * Zoho Books is only read: the bank balances (Zoho's balance sheet on the day before each month begun, kept a few hours, as the Bank
 * Balances tab does), and the invoices and bills the other tabs already keep. Typed amounts live in csum_<company>.
 */

'use strict';

const store = require('./lib/store');
const M = require('./lib/months');
const IN = require('./lib/inflow');
const R = require('./lib/rent');
const SU = require('./lib/summary');

const docDef = () => ({ cells: {}, rows: {} });
const fail = (status, message) => Object.assign(new Error(message), { status });
const FIELD_LABEL = { a: 'Budget Amt. (A)', b: 'Actual Amt. (B)', c: 'Paid Amount (C)' };

function cleanAmount(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw fail(400, 'The amount must be 0 or more');
  if (n > 1e12) throw fail(400, 'The amount is too large');
  return Math.round(n * 100) / 100;
}
const cleanName = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 120);

/** src: { inflowView(req, q, opts), registerView(register, req, q, pre) } */
function mount(router, h, src) {
  const { gate, wrap, byName, newId, audit, companyOf, need, today } = h;
  const now = () => new Date().toISOString();
  const docKey = co => `csum_${co.id}`;

  async function viewOf(req, q) {
    const co = companyOf(req, q.company && q.company !== 'all' ? q.company : req.cfg.companies[0].id);
    const qq = { company: co.id, from: q.from, to: q.to, as_of: q.as_of, no_fetch: q.no_fetch };
    const iv = await src.inflowView(req, qq, { fetchBank: false });
    const t = today();
    // the columns: the combined months before the opening month (22 Dec 2026, "Apr-26 to Oct-26"), then the months
    const prior = iv.prior;
    const keys = prior ? [prior.key, ...iv.months] : iv.months;
    // bank balances: the opening of every month begun (Zoho's closing of the day before); of the block, the opening of its first month
    const bank = {}, bankAsOf = {};
    for (const m of keys) {
      const first = prior && m === prior.key ? prior.from : m;
      if (M.monthStart(first) > t) break;
      const asOf = M.monthEnd(M.addMonths(first, -1));
      bankAsOf[m] = asOf;
      try { bank[m] = await need().inflow.bankFor(co.id, asOf, { fetch: q.no_fetch !== '1' }); }
      catch (e) { bank[m] = IN.bankView({ rows: [], asOf, accounts: { rows: [] }, bs: { error: e.message } }); }
    }
    // the five registers read the stored bills once
    const pre = { bills: await need().sync.loadBills(co.id), coaDoc: await store.read(`coa_${co.id}`, null) };
    const registers = {}, earlier = [], mismatches = [];
    let billsWaiting = 0;
    for (const k of SU.REGISTER_KEYS) {
      const { view } = await src.registerView(k, req, qq, pre);
      registers[k] = view.tables;
      const row = SU.OUT_ROWS.find(r => r.register === k);
      const e = R.REGISTERS[k].kinds.reduce((s, kind) => ({ count: s.count + view.notices.earlier[kind].count, out: IN.r2(s.out + view.notices.earlier[kind].out) }), { count: 0, out: 0 });
      if (e.count) earlier.push({ row: row.key, label: row.label, tab: row.tab, ...e });
      if (view.notices.mismatches.length) mismatches.push({ row: row.key, label: row.label, tab: row.tab, count: view.notices.mismatches.length });
      billsWaiting = Math.max(billsWaiting, ...Object.values(view.statuses || {}).map(s => (s && s.remaining) || 0));
    }
    if (iv.notices.earlier.count) earlier.unshift({ row: 'rec_regular', label: 'Client Receivables', tab: 'receivables', count: iv.notices.earlier.count, out: iv.notices.earlier.out });
    if (iv.notices.mismatches.length) mismatches.unshift({ row: 'rec_regular', label: 'Client Receivables', tab: 'receivables', count: iv.notices.mismatches.length });
    const doc = await store.read(docKey(co), docDef());
    const branch = String(q.branch || '').slice(0, 200);
    const v = SU.buildSummary({ months: keys, branch, bank, groups: iv.groups, others: iv.others, registers, doc });
    const bankIssues = Object.entries(bank).filter(([, b]) => b.incomplete).map(([m, b]) => ({ month: m, as_of: b.as_of, attention: [...b.current.attention, ...b.escrow.attention] }));
    return { ...v, months: iv.months, prior, first_month: prior ? prior.from : iv.from, from: iv.from, to: iv.to, as_of: iv.as_of, today: t, branch, company: { id: co.id, name: co.name }, bank_as_of: bankAsOf,
      notices: { earlier, mismatches, bank: bankIssues, invoices_waiting: iv.notices.pending || 0, bills_waiting: billsWaiting },
      statuses: iv.statuses, coa_ready: !!pre.coaDoc, field_labels: FIELD_LABEL };
  }
  router.get('/summary/view', gate(), wrap(async (req, res) => { res.json(await viewOf(req, req.query)); }));

  // a typed amount: (A) on every row; (C) on an Other Inflows line; (A), (B) and (C) on an added outflow line
  router.put('/summary/cells', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const row = String(body.row || ''), month = String(body.month || ''), field = String(body.field || '');
    // a month, or the combined months before the opening month ("2026-04..2026-10", 22 Dec 2026) typed as a whole
    if (!M.isMonth(month) && !M.isPeriod(month)) throw fail(400, 'Choose a month');
    const typed = SU.typedOf(row);
    if (!typed.length) throw fail(400, 'Unknown row');
    if (!typed.includes(field)) {
      const def = SU.FIXED.get(row);
      throw fail(400, `${FIELD_LABEL[field] || 'That column'} is not typed on this row${def && def.from ? ` — it comes from the ${def.from} tab` : ''}; only ${typed.map(f => FIELD_LABEL[f]).join(', ')}`);
    }
    const amount = cleanAmount(body.amount);
    let label = (SU.FIXED.get(row) || {}).label;
    if (row.startsWith('other:')) {
      const o = ((await store.read(`inflow_${co.id}`, {})).others || []).find(x => x.id === row.slice(6) && !x.deleted);
      if (!o) throw fail(404, 'Inflow line not found');
      label = o.name;
    }
    const by = byName(req), at = now();
    const out = await store.update(docKey(co), docDef(), doc => {
      if (row.startsWith('custom:')) {
        const r = (doc.rows || {})[row.slice(7)];
        if (!r || r.deleted) throw fail(404, 'Line not found');
        label = r.name;
      }
      const cur = (((doc.cells || {})[row] || {})[month] || {})[field];
      const next = SU.setTyped(cur, amount, by, at);
      if (!next) return store.update.SKIP;
      doc.cells = doc.cells || {};
      doc.cells[row] = doc.cells[row] || {};
      doc.cells[row][month] = { ...(doc.cells[row][month] || {}), [field]: next };
      return { out: { entry: next, from: cur ? cur.amount : null }, doc };
    });
    if (out) await audit(by, 'summary_amount_changed', `${co.name} · ${label} · ${M.label(month)} · ${FIELD_LABEL[field]}: ${out.from ?? '—'} → ${amount ?? '(cleared)'}`, co.id);
    res.json({ changed: !!out, entry: out ? out.entry : null });
  }));

  // outflow lines added to the summary ("Option to add more Outflow"); inflow lines are added on the Other Inflows tab
  router.post('/summary/rows', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const name = cleanName((req.body || {}).name);
    if (!name) throw fail(400, 'Give the outflow a name (e.g. Office Furniture Payables)');
    const taken = new Set([...SU.OUT_ROWS.map(r => r.label.toLowerCase())]);
    const r = { id: newId('co'), side: 'out', name, notes: String((req.body || {}).notes || '').slice(0, 500), created_by: byName(req), created_at: now() };
    await store.update(docKey(co), docDef(), doc => {
      for (const x of Object.values(doc.rows || {})) if (x && !x.deleted) taken.add(x.name.toLowerCase());
      if (taken.has(name.toLowerCase())) throw fail(400, `"${name}" is already a row of the summary`);
      doc.rows = { ...(doc.rows || {}), [r.id]: r };
    });
    await audit(byName(req), 'summary_line_added', `${co.name} · outflow line "${name}"`, co.id);
    res.json({ row: r });
  }));
  router.put('/summary/rows/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const name = cleanName((req.body || {}).name);
    if (!name) throw fail(400, 'The line needs a name');
    const out = await store.update(docKey(co), docDef(), doc => {
      const r = (doc.rows || {})[req.params.id];
      if (!r || r.deleted) throw fail(404, 'Line not found');
      if (r.name === name) return store.update.SKIP;
      if (SU.OUT_ROWS.some(x => x.label.toLowerCase() === name.toLowerCase()) || Object.values(doc.rows).some(x => x !== r && !x.deleted && x.name.toLowerCase() === name.toLowerCase())) throw fail(400, `"${name}" is already a row of the summary`);
      const from = r.name;
      r.name = name; r.updated_by = byName(req); r.updated_at = now();
      return { out: { from }, doc };
    });
    if (out) await audit(byName(req), 'summary_line_renamed', `${co.name} · "${out.from}" → "${name}"`, co.id);
    res.json({ ok: true });
  }));
  // removed lines stay stored (with their amounts) but are no longer shown
  router.delete('/summary/rows/:id', gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const out = await store.update(docKey(co), docDef(), doc => {
      const r = (doc.rows || {})[req.params.id];
      if (!r || r.deleted) throw fail(404, 'Line not found');
      r.deleted = true; r.deleted_by = byName(req); r.deleted_at = now();
      return { out: r.name, doc };
    });
    await audit(byName(req), 'summary_line_removed', `${co.name} · outflow line "${out}"`, co.id);
    res.json({ ok: true });
  }));
}

module.exports = { mount, cleanAmount };
