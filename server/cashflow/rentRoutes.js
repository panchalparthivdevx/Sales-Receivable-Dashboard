/**
 * Management Cash Flow — Rent Expense routes (/api/cashflow/rent/*), the Client Receivables layout for rent and maintenance (CAM)
 * bills (14 Dec 2026; lib/rent.js). Mounted by index.js with its gate / audit / company helpers.
 *   module ticked   the tables, the owner pop-up, the drill-downs, the owner list download
 *   cf_plan         change a line's terms (from a date, or a correction), its office number, a month's own amount; import
 * Zoho Books is only read (the bills are the ones the outflow reading already keeps). Manual entries live in rent_<company>.
 *
 * Electricity Charges (/api/cashflow/elec/*, 18 Dec 2026, the user's format) are mounted from the same code: one table, a line per
 * vendor per branch, the monthly amount the only hand-kept column, entries in elec_<company>. SPECS below holds what differs.
 * Recurring Expense (/recur/*, entries in recur_<company>) and Recurring AMC Expense (/amc/*, amc_<company>) — 21 Dec 2026 — are
 * Electricity's layout with the Vendor Category and the expense heads; AMC also takes the lines of bills tagged AMC in Zoho.
 */

'use strict';

const store = require('./lib/store');
const M = require('./lib/months');
const IN = require('./lib/inflow');
const K = require('./lib/contracts');
const CL = require('./lib/classify');
const CFG = require('./lib/config');
const R = require('./lib/rent');
const RL = require('./lib/rentList');

const docDef = () => ({ rows: {}, imports: [] });
const fail = (status, message) => Object.assign(new Error(message), { status });
const CAM_ROOTS = CFG.CAM_ROOTS;
const rootsOf = (cfg, k, def) => (cfg.categories[k] && cfg.categories[k].account_roots && cfg.categories[k].account_roots.length ? cfg.categories[k].account_roots : def);
const defRoots = k => CFG.DEFAULTS.categories[k].account_roots;

/** What differs between the registers mounted here */
const SPECS = {
  rent: {
    path: 'rent', doc: 'rent', register: 'rent', offices: true, fields: null, name: 'Rent Expense',
    roots: cfg => ({ rent: rootsOf(cfg, 'rent', ['Office Rent']), cam: CAM_ROOTS }),
    list: RL.listWorkbook, listName: 'Rent Expense owner list', changed: 'rent_line_changed', imported: 'rent_import',
  },
  electricity: {
    path: 'elec', doc: 'elec', register: 'electricity', offices: false, fields: ['monthly_amount'], name: 'Electricity Charges',
    roots: cfg => ({ electricity: rootsOf(cfg, 'electricity', ['Electricity Expense']) }),
    list: RL.elecWorkbook, listName: 'Electricity Charges vendor list', changed: 'electricity_line_changed', imported: 'electricity_import',
  },
  recurring: {
    path: 'recur', doc: 'recur', register: 'recurring', offices: false, fields: ['monthly_amount'], name: 'Recurring Expense', heads: true,
    roots: cfg => ({ recurring: rootsOf(cfg, 'recurring', defRoots('recurring')) }),
    list: RL.vendorWorkbook, listName: 'Recurring Expense vendor list', changed: 'recurring_line_changed', imported: 'recurring_import',
  },
  amc: {
    path: 'amc', doc: 'amc', register: 'amc', offices: false, fields: ['monthly_amount'], name: 'Recurring AMC Expense', heads: true, claim: true,
    roots: cfg => ({ amc: rootsOf(cfg, 'amc', defRoots('amc')) }),
    list: RL.vendorWorkbook, listName: 'Recurring AMC Expense vendor list', changed: 'amc_line_changed', imported: 'amc_import',
  },
};

/** Brokerage Charges: no tab in this layout (its tab is the Phase 1 budget tab) — only the Cashflow Summary's monthly totals by bill date */
const BROKERAGE = { doc: 'brok', register: 'brokerage', offices: false, roots: cfg => ({ brokerage: rootsOf(cfg, 'brokerage', defRoots('brokerage')) }) };

/** → { view(register, req, q, pre) } — the Cashflow Summary (summaryRoutes.js) reads every register's view through it */
function mount(router, h) {
  const views = {};
  for (const [k, spec] of Object.entries(SPECS)) views[k] = mountRegister(router, h, spec);
  views.brokerage = makeView(h, BROKERAGE);
  return { view: (register, req, q, pre) => views[register](req, q, pre) };
}

/**
 * The register's view of one company: its bills (as the outflow reading keeps them), the chart of accounts, the team's entries.
 * pre: { bills, coaDoc } already loaded (the Cashflow Summary reads them once for all five registers).
 */
function makeView(h, spec) {
  const { companyOf, need, today } = h;
  const docKey = co => `${spec.doc}_${co.id}`;
  return async function viewOf(req, q, pre = null) {
    const co = companyOf(req, q.company && q.company !== 'all' ? q.company : req.cfg.companies[0].id);
    const icfg = await need().inflow.inflowCfg();
    const t = today();
    const rg = IN.rangeOf({ from: q.from, to: q.to, start: icfg.start_month, today: t });
    const asOf = M.isDate(q.as_of) ? q.as_of : IN.FAR;
    const [bills, coaDoc, doc, status] = await Promise.all([pre ? pre.bills : need().sync.loadBills(co.id), pre ? pre.coaDoc : store.read(`coa_${co.id}`, null),
      store.read(docKey(co), docDef()), store.read(`status_${co.id}`, {})]);
    const rootList = spec.roots(req.cfg);
    const roots = Object.fromEntries(Object.entries(rootList).map(([k, r]) => [k, { account_roots: r }]));
    const coa = (coaDoc && coaDoc.rows) || [];
    const accKind = CL.accountCategories(coa, roots);
    // the expense head of an account: the root it is under ("Housekeeping Service" for "Housekeeping Service_Amd_Binori-3")
    const heads = spec.heads ? CL.accountCategories(coa, Object.fromEntries(Object.values(rootList).flat().map(r => [r, { account_roots: [r] }]))) : null;
    // AMC: a bill tagged so in Zoho brings in its lines booked outside every tab (the user's choice, 21 Dec 2026)
    const claim = spec.claim ? { kind: spec.register, test: b => CL.claimOf(b.vc, req.cfg.categories) === spec.register, taken: CL.takenAccounts(coa, req.cfg.categories, CAM_ROOTS) } : null;
    // prior: the months of the year before the opening month, as one combined block before it (22 Dec 2026)
    const v = R.buildRent({ bills, accKind, doc, months: rg.months, from: rg.from, asOf, today: t, company: co, register: spec.register, heads, claim, prior: rg.prior });
    return { co, doc, view: { ...v, branches: branchesOf(bills), months: rg.months, from: rg.from, to: rg.to, first_month: v.prior ? v.prior.from : rg.from, as_of: asOf === IN.FAR ? '' : asOf, today: t, coa_ready: !!coaDoc, statuses: { [co.id]: status },
      roots: rootList, fields: K.LABEL } };
  };
}
/** The branches a line can be moved to: those of the company's bills in Zoho */
const branchesOf = bills => [...new Set(bills.map(b => b.br).filter(Boolean))].sort();

function mountRegister(router, h, spec) {
  const { gate, wrap, bad, byName, audit, companyOf, need, today } = h;
  const now = () => new Date().toISOString();
  const P = `/${spec.path}`;
  const docKey = co => `${spec.doc}_${co.id}`;
  const kinds = R.REGISTERS[spec.register].kinds;
  const viewOf = makeView(h, spec);
  router.get(`${P}/view`, gate(), wrap(async (req, res) => { res.json((await viewOf(req, req.query)).view); }));

  /** The saved row of a line (made from what the screen sends, checked against its id) */
  function rowFor(doc, id, body) {
    const row = doc.rows[id];
    if (row && !row.deleted) return row;
    const b = body.line || {};
    const kind = kinds.includes(b.kind) ? b.kind : '';
    const vid = String(b.vid || ''), branch = String(b.branch || ''), office = String(b.office_auto || '');
    if (!kind || !/^\d{1,25}$/.test(vid) || R.rowId(kind, vid, branch, office) !== id) throw fail(400, 'Unknown line');
    return { id, kind, vid, owner: String(b.owner || '').slice(0, 200), branch, office_auto: office, office_label: '', branch_label: '', src: {}, history: [],
      contract: { versions: [], by_month: {}, src_by_month: {} }, created_at: now() };
  }
  const ROW_ID = /^r[0-9a-f]{18}$/;

  async function saveLine(req, co, id, fn) {
    if (!ROW_ID.test(id)) throw fail(400, 'Unknown line');
    const out = await store.update(docKey(co), docDef(), doc => {
      doc.rows = doc.rows || {};
      const row = rowFor(doc, id, req.body || {});
      row.contract = row.contract || { versions: [], by_month: {}, src_by_month: {} };
      const changes = fn(row) || [];
      if (!changes.length) return { out: { row, changed: [] }, doc };
      row.history = [...(row.history || []), ...changes].slice(-60);
      row.updated_by = byName(req); row.updated_at = now();
      if (!row.created_by) row.created_by = byName(req);
      doc.rows[id] = row;
      return { out: { row, changed: changes.map(c => c.field) }, doc };
    });
    if (out.changed.length) await audit(byName(req), spec.changed, `${co.name} · ${R.KIND_LABEL[out.row.kind]} · ${out.row.owner} · ${out.row.branch_label || out.row.branch}${spec.offices ? ` ${out.row.office_label || out.row.office_auto || '(office not stated)'}` : ''}: ${out.changed.join(', ')}`, co.id);
    return out;
  }

  // a line's terms (from a date, or a correction), a month's own amount, its office number, its branch (when Zoho's is wrong)
  router.put(`${P}/rows/:id`, gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const body = req.body || {};
    const terms = cleanTerms(body.fields || {});
    const other = spec.fields ? Object.keys(terms).filter(f => !spec.fields.includes(f)) : [];
    if (other.length) throw fail(400, `${spec.name} keeps only ${spec.fields.map(f => K.LABEL[f] || f).join(', ')} — not ${other.map(f => K.LABEL[f] || f).join(', ')}`);
    if (!spec.offices && body.office_label !== undefined) throw fail(400, `${spec.name} lines have no office number`);
    const byMonth = cleanByMonth(body.by_month);
    const from = M.isDate(body.from) ? body.from : '';
    if (body.from && !from) throw fail(400, 'The effective date is not a date');
    const office = body.office_label !== undefined ? String(body.office_label || '').trim().slice(0, 60) : undefined;
    let branch;
    if (body.branch_label !== undefined) {
      branch = String(body.branch_label || '').trim();
      if (branch && !branchesOf(await need().sync.loadBills(co.id)).includes(branch)) throw fail(400, `"${branch.slice(0, 80)}" is not a branch of the bills in Zoho`);
    }
    const out = await saveLine(req, co, String(req.params.id), row => {
      const ch = [], at = now(), by = byName(req);
      if (branch !== undefined) {
        const to = branch === row.branch ? '' : branch;          // Zoho's own branch = no correction
        if (to !== (row.branch_label || '')) {
          ch.push({ at, by, field: 'Branch', from: row.branch_label || row.branch || null, to: to || `(as in Zoho: ${row.branch})` });
          row.branch_label = to; row.src = { ...(row.src || {}), branch_label: 'manual' };
        }
      }
      if (office !== undefined && office !== (row.office_label || '')) {
        ch.push({ at, by, field: 'Office No.', from: row.office_label || row.office_auto || null, to: office || `(as read: ${row.office_auto || 'not stated'})` });
        row.office_label = office; row.src = { ...(row.src || {}), office_label: 'manual' };
      }
      for (const x of K.applyTerms(row.contract, terms, { from, correction: !!body.correction, by, at }).changes) {
        ch.push({ at, by, field: K.LABEL[x.field] || x.field, from: x.from_value, to: x.to, effective: x.effective || 'from the beginning' });
      }
      if (byMonth) {
        const c = row.contract;
        c.by_month = { ...(c.by_month || {}) }; c.src_by_month = { ...(c.src_by_month || {}) };
        for (const [m, v] of Object.entries(byMonth)) {
          const cur = c.by_month[m] === undefined ? null : c.by_month[m];
          if (cur === v) continue;
          ch.push({ at, by, field: `Monthly amount ${M.label(m)}`, from: cur, to: v === null ? '(worked out from the terms)' : v });
          if (v === null) delete c.by_month[m]; else c.by_month[m] = v;
          c.src_by_month[m] = 'manual';
        }
      }
      return ch;
    });
    res.json({ row: out.row, changed: out.changed });
  }));

  // a dated change taken back
  router.delete(`${P}/rows/:id/versions/:from`, gate('plan'), wrap(async (req, res) => {
    const co = companyOf(req);
    const from = String(req.params.from);
    if (!M.isDate(from)) throw fail(400, 'Only a dated change can be taken back');
    const out = await saveLine(req, co, String(req.params.id), row => {
      const v = (row.contract.versions || []).find(x => x.from === from);
      if (!v) throw fail(404, 'No change from that date');
      row.contract.versions = row.contract.versions.filter(x => x !== v);
      K.check(row.contract);
      return [{ at: now(), by: byName(req), field: `Change from ${from} taken back`, from: Object.entries(v.fields).map(([k, x]) => `${K.LABEL[k] || k} ${x}`).join(', '), to: null }];
    });
    res.json({ ok: true, changed: out.changed });
  }));

  // the owner / vendor list (Excel) to fill in and import back
  router.get(`${P}/list`, gate(), wrap(async (req, res) => {
    const { co, view } = await viewOf(req, { company: req.query.company });
    const t = today();
    const buf = spec.list({ view, company: co, today: t });
    const name = `${spec.listName} - ${co.name} - ${t}.xlsx`.replace(/[^\w .()-]/g, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(buf);
  }));

  router.post(`${P}/import`, gate('plan'), h.upload.single('file'), wrap(async (req, res) => {
    const co = companyOf(req);
    if (!req.file) return bad(res, 400, 'Choose the Excel file');
    if (!/\.(xlsx|xlsm|xls)$/i.test(req.file.originalname || '')) return bad(res, 400, 'An Excel workbook (.xlsx) is needed');
    const dry = String(req.body.dry_run || req.query.dry_run || '') === '1';
    const parsed = RL.parseList(req.file.buffer, { register: spec.register });
    const { view } = await viewOf(req, { company: co.id });
    const file = Buffer.from(req.file.originalname || 'file', 'latin1').toString('utf8').slice(0, 120);
    let report;
    await store.update(docKey(co), docDef(), doc => {
      report = RL.applyList(doc, parsed, { view, by: byName(req), at: now(), file, fields: spec.fields, offices: spec.offices });
      if (dry) return store.update.SKIP;
      doc.imports = [...(doc.imports || []), { at: now(), by: byName(req), file, counts: report.counts }].slice(-20);
      return doc;
    });
    if (!dry) await audit(byName(req), spec.imported, `${co.name} · ${file}: ${Object.entries(report.counts).map(([k, v]) => `${k} ${v}`).join(', ')}`, co.id);
    res.json({ dry_run: dry, sheet: parsed.sheet, rows: parsed.rows.length, warnings: parsed.warnings, ...report });
  }));
  return viewOf;
}

/** Contract fields of a line (the same checks as a client's) */
function cleanTerms(body) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  for (const f of ['monthly_amount', 'security_deposit']) if (has(f)) {
    if (body[f] === '' || body[f] === null) out[f] = '';
    else { const n = Number(String(body[f]).replace(/[₹,\s]/g, '')); if (!Number.isFinite(n) || n < 0) throw fail(400, `${K.LABEL[f]} must be an amount (0 or more)`); out[f] = Math.round(n * 100) / 100; }
  }
  for (const f of ['agreement_start', 'agreement_end', 'lockin_end', 'escalation_date']) if (has(f)) {
    if (body[f] === '' || body[f] === null) out[f] = '';
    else { if (!M.isDate(body[f])) throw fail(400, `${K.LABEL[f]} must be a date`); out[f] = body[f]; }
  }
  if (has('escalation_pct')) {
    if (body.escalation_pct === '' || body.escalation_pct === null) out.escalation_pct = '';
    else { const n = Number(body.escalation_pct); if (!Number.isFinite(n) || n < 0 || n > 100) throw fail(400, 'Escalation % must be between 0 and 100'); out.escalation_pct = Math.round(n * 100) / 100; }
  }
  return out;
}
function cleanByMonth(obj) {
  if (obj === undefined) return undefined;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw fail(400, 'The amount must be given per month');
  const out = {};
  for (const [m, v] of Object.entries(obj).slice(0, 120)) {
    if (!M.isMonth(m)) throw fail(400, `"${m}" is not a month`);
    if (v === '' || v === null) { out[m] = null; continue; }
    const n = Number(String(v).replace(/[₹,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) throw fail(400, `The amount for ${M.label(m)} must be an amount (0 or more)`);
    out[m] = Math.round(n * 100) / 100;
  }
  return out;
}

module.exports = { mount, cleanTerms, SPECS };
