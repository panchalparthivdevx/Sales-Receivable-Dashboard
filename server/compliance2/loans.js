/**
 * Loans routes (/loans/*) — the Loans tab, between Provident Fund & PT and Payroll imports. Mounted on the Compliance v2 router by
 * index.js. Logic and the stores: lib/loans.js. Sub-tab Dashboard is "coming soon"; Add New Loans is built (19 Dec 2026); Reports (30 Dec 2026)
 * are served by loanReports.js.
 *
 * Rights (the module's existing ones):
 *   everyone with the module         sees the loans of the companies in their scope; bank account numbers only masked
 *   Initiator (prepare / file),      register and change loans, change their status, add lenders and categories, see an ESCROW
 *   Master data, Administer          bank account number in full (each time recorded in the audit trail)
 *   read-only auditors               see, never change
 * Branches and clients come from Management Cash Flow → Client Receivables (read only, via the clientDirectory hook from
 * server/index.js), shown to users who also have Management Cash Flow. Live and demo never share data; only the demo gets
 * illustrative loans (lib/loansDemo.js). Nothing is deleted.
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const S = require('./lib/service');
const LN = require('./lib/loans');
const LD = require('./lib/loansDemo');
const LT = require('./lib/loanTerms');
const LSC = require('./lib/loanSchedule');

const WRITERS = ['prepare', 'file', 'master'];
const NO_RIGHT = 'Registering and changing loans needs the Initiator or Master data right (User Settings → Compliance Dashboard Vr.2.0)';
const DIR_TTL_MS = 5 * 60000;

function mount(router, h) {
  const { gate, wrap, audit, store } = h;
  const env = () => h.env || process.env;
  const canEdit = actor => AC.canWrite(actor) && (actor.admin || WRITERS.some(r => actor.rights[r]));
  const mustWrite = req => { if (!canEdit(req.c2.actor)) throw U.httpError(403, NO_RIGHT); };

  // ── The stores ──────────────────────────────────────────────────────────────
  async function loadAll(src, sp) {
    const k = LN.KEYS(sp);
    const all = {};
    for (const n of Object.keys(k)) all[n] = (await S.get(src, k[n], null)) || LN.EMPTY[n]();
    return all;
  }
  const writeAll = (tx, sp, all) => { const k = LN.KEYS(sp); for (const n of Object.keys(k)) tx.set(k[n], all[n]); };
  const namesOf = (org, all) => ({
    entity: Object.fromEntries(org.entities.map(e => [e.id, { legal_name: e.legal_name, short_code: e.short_code }])),
    lender: Object.fromEntries(all.lenders.lenders.map(l => [l.id, l.name])),
    category: Object.fromEntries(LN.categoriesOf(all.categories).map(c => [c.id, c.name])),
  });
  const partsOf = (all, org, id, hints) => ({ names: namesOf(org, all), escrow: all.escrow[id] || null, clients: all.clients[id] || [], contacts: all.contacts[id] || [], ...((hints && hints[id]) || {}) });
  /**
   * Loans saved before the Repayment Terms & Frequency (only a Monthly Instalment Date): the first date is taken from the saved schedule
   * (else suggested from the Start Date), and a schedule whose dates do not follow Monthly on that day marks the loan for review.
   */
  async function termHints(src, sp, loans) {
    const out = {};
    await Promise.all(loans.map(async l => {
      const T = LT.repaymentOf(l);
      if (!T || !T.migrated) return;
      const sc = await src.read(`${sp}_loan_sched_${l.id}`, null);
      const act = sc && sc.active ? (sc.versions || []).find(v => v.v === sc.active) : null;
      const pay = act ? act.rows.filter(x => (x.emi || 0) > 0) : [];
      out[l.id] = { firstGuess: pay[0] ? pay[0].date : l.start_date ? LSC.firstDue(l.start_date, l.instalment_day, 1) : '', firstAssumed: !pay[0], review: act ? LT.conflictsOf(act.rows, T) : [] };
    }));
    return out;
  }
  const viewOf = (loan, all, org, actor, hints) => ({ ...LN.fullOf(loan, partsOf(all, org, loan.id, hints)), can_edit: canEdit(actor) && loan.status !== 'Cancelled', can_change: canEdit(actor), can_reveal: canEdit(actor) });
  const findLoan = (all, req, id) => {
    const l = all.loans.loans.find(x => x.id === String(id || ''));
    if (!l || !AC.canSeeEntity(req.c2.actor, l.entity_id)) throw U.httpError(404, 'Loan not found');
    return l;
  };
  const todayOf = async (src, sp) => { const { meta } = await S.load(src, sp, ['meta']); return S.todayFor(sp, meta); };

  /**
   * One save of the loan form (new or existing loan) into `all` → { loan, changes, warnings, created }. Throws 400 with { errors } per
   * field, 409 with { warnings } when the user must confirm (Disbursed Amount above the Sanction Amount).
   */
  function applySave(all, org, body, { mode, existing, actor, today }) {
    const visible = org.entities.filter(e => AC.canSeeEntity(actor, e.id));
    const entityIds = visible.filter(e => e.status !== 'inactive' || (existing && e.id === existing.entity_id)).map(e => e.id);
    const savedEsc = existing ? all.escrow[existing.id] : null;
    const c = LN.clean(body, { mode, entityIds, lenders: all.lenders.lenders, categories: LN.categoriesOf(all.categories), savedAccount: !!(savedEsc && savedEsc.active && savedEsc.account) });
    const errs = Object.values(c.errors);
    if (errs.length) throw U.httpError(400, `Check the highlighted fields: ${errs.slice(0, 3).join('; ')}${errs.length > 3 ? ` (and ${errs.length - 3} more)` : ''}`, { errors: c.errors });
    const confirm = c.warnings.filter(w => w.confirm);
    if (confirm.length && body.confirm_over !== true) throw U.httpError(409, `${confirm.map(w => w.message).join('; ')}. Save anyway?`, { warnings: c.warnings });

    const now = U.nowIso();
    const entity = org.entities.find(e => e.id === c.loan.entity_id);
    const before = existing ? LN.snapshot(existing, partsOf(all, org, existing.id)) : null;
    let loan = existing;
    if (existing) {
      if (existing.status === 'Cancelled') throw U.httpError(400, 'This loan is cancelled — re-open it before changing it');
      if (mode === 'draft' && existing.status !== 'Draft') throw U.httpError(400, `A ${existing.status.toLowerCase()} loan cannot go back to Draft — use Save Loan`);
      if (existing.entity_id !== c.loan.entity_id) {
        if (existing.status !== 'Draft') throw U.httpError(400, 'The company of a saved loan cannot be changed. Cancel this loan and register it again under the right company.');
        loan.former_nos = [...(loan.former_nos || []), loan.loan_no];               // a draft moved to another company gets that company's number
        loan.loan_no = LN.nextLoanNo(all.loans, entity, U.fyOf(today));
      }
    } else {
      loan = { id: U.uid('LN'), loan_no: LN.nextLoanNo(all.loans, entity, U.fyOf(today)), former_nos: [], status: 'Draft', status_log: [], created_by: actor.name, created_by_id: actor.id, created_at: now, rev: 0, schema: 1 };
      all.loans.loans.push(loan);
    }
    Object.assign(loan, c.loan);
    if (mode === 'final' && loan.status === 'Draft') loan.status_log.push({ from: existing ? 'Draft' : '', to: 'Active', at: now, by: actor.name, by_id: actor.id, reason: 'Saved with Save Loan', date: '' });
    else if (!existing) loan.status_log.push({ from: '', to: 'Draft', at: now, by: actor.name, by_id: actor.id, reason: 'Saved as draft', date: '' });
    if (mode === 'final' && loan.status === 'Draft') loan.status = 'Active';
    // the rate in force from the Start Date; later rate revisions (a future phase) add entries after it
    const first = loan.rate_pct === null ? null : { from: loan.start_date || '', rate_pct: loan.rate_pct, rate_type: loan.rate_type || '', note: 'Rate at sanction' };
    loan.rate_history = [first, ...((loan.rate_history || []).slice(1))].filter(Boolean);
    Object.assign(loan, { modified_by: actor.name, modified_by_id: actor.id, modified_at: now, rev: (loan.rev || 0) + 1 });

    // ESCROW details: kept only with ESCROW Mechanism = Yes. With No, earlier details stay on record but are no longer active.
    const old = all.escrow[loan.id] || null;
    if (c.escrow) {
      const E = c.escrow;
      let acc = { account: null, account_last4: '', account_len: 0, account_fp: '' };
      if (E.account) acc = { account: LN.seal(E.account, env()), account_last4: E.account.slice(-4), account_len: E.account.length, account_fp: LN.fingerprint(E.account, env()) };
      else if (E.keep && old && old.active && old.account) acc = { account: old.account, account_last4: old.account_last4, account_len: old.account_len, account_fp: old.account_fp || '' };
      const past = [...((old && old.past) || [])];
      if (old && old.account && old.account !== acc.account) past.push({ holder: old.holder, bank: old.bank, account: old.account, account_last4: old.account_last4, account_len: old.account_len, account_fp: old.account_fp || '', ifsc: old.ifsc, branch: old.branch, until: now, by: actor.name });
      all.escrow[loan.id] = { active: true, holder: E.holder, bank: E.bank, ...acc, ifsc: E.ifsc, branch: E.branch, updated_at: now, updated_by: actor.name, past: past.slice(-20) };
    } else if (old && old.active) {
      all.escrow[loan.id] = { ...old, active: false, inactive_since: now, inactive_by: actor.name };
    }
    const stamp = (list, prev) => { const m = new Map((prev || []).map(r => [r.id, r])); return list.map(r => { const o = m.get(r.id); return { ...r, added_by: o ? o.added_by : actor.name, added_at: o ? o.added_at : now }; }); };
    all.clients[loan.id] = stamp(c.clients, all.clients[loan.id]);
    all.contacts[loan.id] = stamp(c.contacts, all.contacts[loan.id]);
    const changes = LN.diff(before, LN.snapshot(loan, partsOf(all, org, loan.id)));
    return { loan, changes, warnings: c.warnings, created: !existing };
  }

  /** One history entry of a loan (its own document) */
  async function addHistory(tx, sp, loan, actor, action, changes, extra = {}) {
    const k = LN.histKey(sp, loan.id);
    const list = (await tx.get(k, null)) || [];
    list.push({ at: loan.modified_at, by: actor.name, by_id: actor.id, action, loan_no: loan.loan_no, status: loan.status, changes, ...extra });
    tx.set(k, list);
  }

  // ── Demo: illustrative loans, made the first time the demo's Loans tab is opened (live: never) ──
  const SEED = { id: 'demo-seed', name: 'Demo seed (illustrative data)', rights: { master: true }, entities: null, admin: true };
  async function ensureDemo(sp) {
    if (sp !== 'demo' || (await store.read(LN.KEYS(sp).loans, null)) !== null) return;
    await store.transaction(async tx => {
      if ((await tx.get(LN.KEYS(sp).loans, null)) !== null) return;
      const all = await loadAll(tx, sp);
      const { org, meta } = await S.load(tx, sp, ['org', 'meta']);
      const today = S.todayFor(sp, meta);
      const made = [];
      for (const b of LD.seedLoans(org.entities.filter(e => e.status !== 'inactive'))) {
        const { lender } = LN.addLender(all.lenders, b.lender, SEED);
        const r = applySave(all, org, { ...b, confirm_over: true, loan: { ...b.loan, lender_id: lender.id, category_id: b.category_id } }, { mode: b.mode, existing: null, actor: SEED, today });
        await addHistory(tx, sp, r.loan, SEED, 'created', r.changes, { note: 'Illustrative demo loan' });
        made.push(r.loan.loan_no);
      }
      writeAll(tx, sp, all);
      await audit(tx, { c2: { sp, actor: SEED } }, { action: 'loans_demo_seeded', object_type: 'loan', object_id: 'demo', summary: `Loans: ${made.length} ILLUSTRATIVE demo loan(s) added (${made.join(', ')})` });
    });
  }

  // ── Masters and constants ───────────────────────────────────────────────────
  router.get('/loans/meta', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    await ensureDemo(sp);
    const all = await loadAll(store, sp);
    const { org } = await S.load(store, sp, ['org']);
    const today = await todayOf(store, sp);
    const usedBanks = Object.values(all.escrow).filter(e => e && e.bank).map(e => e.bank);
    res.json({
      today, fy: U.fyOf(today), can_edit: canEdit(actor), can_reveal: canEdit(actor),
      entities: S.visibleEntities(org, actor).map(e => ({ id: e.id, legal_name: e.legal_name, short_code: e.short_code, inactive: e.status === 'inactive' })),
      lenders: [...all.lenders.lenders].sort((a, b) => a.name.localeCompare(b.name)).map(l => ({ id: l.id, name: l.name })),
      categories: LN.categoriesOf(all.categories),
      constants: {
        loan_types: LN.LOAN_TYPES, rate_types: LN.RATE_TYPES, methods: Object.entries(LN.METHODS).map(([value, description]) => ({ value, description })), units: LN.UNITS,
        statuses: LN.STATUSES, instalment_days: LN.INSTALMENT_DAYS, tds_modes: LN.TDS_MODES, max_contacts: LN.MAX_CONTACTS, max_clients: LN.MAX_CLIENTS,
        terms: { freqs: LT.FREQS.map(v => ({ value: v, label: LT.FREQ_LABEL[v], interest: v === 'bullet' ? LT.BULLET_LABEL.interest : LT.FREQ_LABEL[v], principal: v === 'bullet' ? LT.BULLET_LABEL.principal : LT.FREQ_LABEL[v], due_label: LT.DUE_LABEL[v] })),
          cycles: LT.CYCLES, months: LT.MONTH_NAMES, max_dates: LT.MAX_DATES },
        banks: [...new Set([...LN.BANKS, ...usedBanks])].sort((a, b) => a.localeCompare(b)),
      },
    });
  }));

  router.post('/loans/categories', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const out = await store.transaction(async tx => {
      const k = LN.KEYS(sp).categories;
      const doc = (await tx.get(k, null)) || LN.EMPTY.categories();
      const c = LN.addCategory(doc, req.body && req.body.name, req.c2.actor);
      tx.set(k, doc);
      await audit(tx, req, { action: 'loan_category_added', object_type: 'loan_category', object_id: c.id, after: c, summary: `Loans: category "${c.name}" added` });
      return { category: c, categories: LN.categoriesOf(doc) };
    });
    res.json(out);
  }));

  router.post('/loans/lenders', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const out = await store.transaction(async tx => {
      const k = LN.KEYS(sp).lenders;
      const doc = (await tx.get(k, null)) || LN.EMPTY.lenders();
      const r = LN.addLender(doc, req.body && req.body.name, req.c2.actor);
      if (!r.existed) {
        tx.set(k, doc);
        await audit(tx, req, { action: 'loan_lender_added', object_type: 'loan_lender', object_id: r.lender.id, after: { id: r.lender.id, name: r.lender.name }, summary: `Loans: lender "${r.lender.name}" added` });
      }
      return { lender: { id: r.lender.id, name: r.lender.name }, existed: r.existed, lenders: [...doc.lenders].sort((a, b) => a.name.localeCompare(b.name)).map(l => ({ id: l.id, name: l.name })) };
    });
    res.json(out);
  }));

  // ── Branches and clients of a company (Management Cash Flow → Client Receivables) ──
  const dirCache = new Map();
  router.get('/loans/directory', gate(), wrap(async (req, res) => {
    const { sp, actor, users } = req.c2;
    const { org } = await S.load(store, sp, ['org']);
    const e = org.entities.find(x => x.id === String(req.query.entity_id || ''));
    if (!e || !AC.canSeeEntity(actor, e.id)) throw U.httpError(400, 'Choose the company');
    const none = note => res.json({ source: '', company: e.legal_name, as_of: '', branches: [], rows: [], note });
    if (sp === 'demo') return res.json(LD.directory(e));
    const u = users.find(x => x.id === actor.user_id);
    if (!u || !(u.role === 'admin' || (u.permissions && u.permissions.cashflow && u.permissions.cashflow.enabled === true))) {
      return none('The client list comes from Management Cash Flow, which you do not have access to — type the branch and client details.');
    }
    if (!h.clientDirectory) return none('No client list is connected — type the branch and client details.');
    const key = `${e.zoho_org_id || ''}|${e.legal_name}`;
    let data;
    const hit = dirCache.get(key);
    if (hit && Date.now() - hit.at < DIR_TTL_MS && req.query.refresh !== '1') data = hit.data;
    else {
      try { data = await h.clientDirectory({ orgId: e.zoho_org_id || '', name: e.legal_name }); }
      catch (err) { return none(`The client list of Management Cash Flow could not be read (${String(err.message).slice(0, 200)}) — type the branch and client details.`); }
      dirCache.set(key, { at: Date.now(), data });
    }
    if (!data) return none(`Management Cash Flow keeps no client list for ${e.legal_name} — type the branch and client details.`);
    const rows = (data.rows || []).filter(r => r.client);
    res.json({ source: `Management Cash Flow → Client Receivables (${data.company})`, company: data.company, as_of: data.as_of, rows,
      branches: [...new Set(rows.map(r => r.branch).filter(Boolean))].sort((a, b) => a.localeCompare(b)), note: rows.length ? '' : 'Client Receivables has no clients for this company yet — type the branch and client details.' });
  }));

  // ── The register ────────────────────────────────────────────────────────────
  router.get('/loans', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    await ensureDemo(sp);
    const all = await loadAll(store, sp);
    const { org } = await S.load(store, sp, ['org']);
    const mine = all.loans.loans.filter(l => AC.canSeeEntity(actor, l.entity_id));
    const hints = await termHints(store, sp, mine);
    const rows = mine.map(l => LN.rowOf(l, partsOf(all, org, l.id, hints)))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    res.json({ loans: rows, can_edit: canEdit(actor) });
  }));

  router.get('/loans/:id', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const all = await loadAll(store, sp);
    const { org } = await S.load(store, sp, ['org']);
    const loan = findLoan(all, req, req.params.id);
    res.json({ loan: viewOf(loan, all, org, actor, await termHints(store, sp, [loan])) });
  }));

  router.get('/loans/:id/history', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const all = await loadAll(store, sp);
    const loan = findLoan(all, req, req.params.id);
    const list = (await store.read(LN.histKey(sp, loan.id), null)) || [];
    res.json({ loan_no: loan.loan_no, entries: [...list].reverse() });
  }));

  /** The ESCROW bank account number in full — for the people who may change it; every look is recorded in the audit trail */
  router.post('/loans/:id/reveal', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const all = await loadAll(store, sp);
    const loan = findLoan(all, req, req.params.id);
    const e = all.escrow[loan.id];
    if (!e || !e.active || !e.account) throw U.httpError(404, 'No ESCROW bank account number is kept for this loan');
    const number = LN.open(e.account, env());
    if (!number) throw U.httpError(500, 'The account number could not be read: the encryption key on the server is not the one it was saved with');
    await store.transaction(tx => audit(tx, req, { action: 'loan_escrow_viewed', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: ESCROW bank account number (${LN.mask(e.account_last4, e.account_len)}) shown in full` }));
    res.json({ account_no: number });
  }));

  // ── Save (Save as Draft / Save Loan / Save & Add Another) ───────────────────
  async function save(req, res, id) {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const body = req.body || {};
    const mode = ['draft', 'final'].includes(body.mode) ? body.mode : null;
    if (!mode) throw U.httpError(400, 'Save as Draft or Save Loan?');
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const { org, meta } = await S.load(tx, sp, ['org', 'meta']);
      const today = S.todayFor(sp, meta);
      let existing = null;
      if (id) {
        existing = findLoan(all, req, id);
        if (Number(body.rev) !== existing.rev) throw U.httpError(409, `This loan was changed by ${existing.modified_by} on ${U.istText(existing.modified_at)} IST after you opened it — open it again, then make your change`, { current_rev: existing.rev });
      }
      const wasStatus = existing ? existing.status : '';
      const r = applySave(all, org, body, { mode, existing, actor, today });
      writeAll(tx, sp, all);
      await addHistory(tx, sp, r.loan, actor, r.created ? 'created' : 'updated', r.changes);
      const what = r.created ? (r.loan.status === 'Draft' ? 'saved as draft' : 'registered') : wasStatus === 'Draft' && r.loan.status === 'Active' ? 'completed and registered (now Active)' : `changed (${r.changes.length} change${r.changes.length === 1 ? '' : 's'})`;
      const ent = org.entities.find(e => e.id === r.loan.entity_id) || {};
      await audit(tx, req, { action: r.created ? 'loan_created' : 'loan_updated', object_type: 'loan', object_id: r.loan.id, entity_id: r.loan.entity_id,
        after: { loan_no: r.loan.loan_no, status: r.loan.status, changes: r.changes.slice(0, 60) }, summary: `Loan ${r.loan.loan_no} (${ent.short_code || ''} · ${namesOf(org, all).lender[r.loan.lender_id] || 'lender not chosen'}) ${what}` });
      return { loan: viewOf(r.loan, all, org, actor), warnings: r.warnings.filter(w => !w.confirm), changes: r.changes.length, message: `Loan ${r.loan.loan_no} ${what}` };
    });
    res.json(out);
  }
  router.post('/loans', gate(WRITERS), wrap((req, res) => save(req, res, null)));
  router.put('/loans/:id', gate(WRITERS), wrap((req, res) => save(req, res, req.params.id)));

  router.post('/loans/:id/status', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const body = req.body || {};
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const { org, meta } = await S.load(tx, sp, ['org', 'meta']);
      const loan = findLoan(all, req, req.params.id);
      if (body.rev !== undefined && Number(body.rev) !== loan.rev) throw U.httpError(409, `This loan was changed by ${loan.modified_by} after you opened it — open it again`, { current_rev: loan.rev });
      const m = LN.changeStatus(loan, String(body.status || ''), { reason: body.reason, date: body.date, today: S.todayFor(sp, meta), actor });
      Object.assign(loan, { modified_by: actor.name, modified_by_id: actor.id, modified_at: U.nowIso(), rev: (loan.rev || 0) + 1 });
      writeAll(tx, sp, all);
      const changes = [{ section: 'loan', field: 'status', label: 'Status', kind: 'general', from: m.from, to: m.to }];
      if (m.on) changes.push({ section: 'loan', field: 'closed_on', label: `${m.to} on`, kind: 'general', from: '', to: LN.dmy(m.on) });
      const reason = LN.tidy(body.reason).slice(0, 500);
      await addHistory(tx, sp, loan, actor, 'status', changes, { reason });
      await audit(tx, req, { action: 'loan_status_changed', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, before: { status: m.from }, after: { status: m.to, date: m.on, reason },
        summary: `Loan ${loan.loan_no}: ${m.from} → ${m.to}${m.on ? ` on ${LN.dmy(m.on)}` : ''} — ${reason}` });
      return { loan: viewOf(loan, all, org, actor), message: `Loan ${loan.loan_no} is now ${m.to}` };
    });
    res.json(out);
  }));

  // ── A loan's details page: repayment schedule, fixed deposits, documents (21 Dec 2026 — loanDetails.js) ──
  require('./loanDetails').mount(router, h, { loadAll, findLoan, viewOf, addHistory, canEdit, mustWrite, namesOf, WRITERS });
  // ── Reports: Monthly EMI, Loan Details, EMI & TDS (30 Dec 2026 — loanReports.js) ──
  require('./loanReports').mount(router, h, { loadAll, findLoan, addHistory, canEdit, mustWrite, namesOf, WRITERS });
}

module.exports = { mount, WRITERS };
