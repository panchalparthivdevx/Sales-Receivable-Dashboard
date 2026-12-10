/**
 * TDS → Workings routes ("TDS Transaction Wise Detailed Working" from Zoho Books) — mounted on the Compliance v2 router by index.js
 * (same login, rights, spaces and audit). The logic and the Zoho reading are in lib/tdsWorking.js; Zoho is only READ. TDS Reports
 * (lib/tdsReports.js) are worked out from the working and the challans: /tdsw/summary and /tdsw/report-rows.
 *
 * Rights: everyone with the module sees the working of the companies they may see; mapping the TDS accounts = master (or admin);
 * fetching from Zoho = prepare, file or master; typing a remark = prepare, file, review or approve; recording a challan (Returns and
 * Challans, lib/tdsChallans.js) or adjusting transactions against its excess = prepare or file; cancelling one or undoing an
 * adjustment = file or approve. Auditors read only.
 * Live space only: the demo space has no Zoho organisation behind it.
 */

'use strict';

const U = require('./lib/util');
const S = require('./lib/service');
const AC = require('./lib/access');
const TW = require('./lib/tdsWorking');
const TC = require('./lib/tdsChallans');
const TR = require('./lib/tdsReports');
const AT = require('./lib/attachments');

function mount(router, h) {
  const { gate, wrap, audit, store, isVercel } = h;
  let engine = null, engineOpts = null;
  const eng = () => {
    const o = h.tdswOptions || {};
    if (!engine || engineOpts !== o) { engine = TW.create({ zr: () => h.zr, readSynced: (...a) => h.readSynced(...a), store, log: console, ...o }); engineOpts = o; }
    return engine;
  };
  const writer = req => { if (!AC.canWrite(req.c2.actor)) throw U.httpError(403, 'Read-only (auditor) access'); };
  const liveOnly = req => { if (req.c2.sp !== 'live') throw U.httpError(400, 'The TDS working reads Zoho Books, so it works in the Live space only — the Demo space has no Zoho data.'); };
  async function entityOf(req, id) {
    const { org } = await S.load(store, req.c2.sp, ['org']);
    const e = org.entities.find(x => x.id === id);
    if (!e || !AC.canSeeEntity(req.c2.actor, id)) throw U.httpError(404, 'Company not found — choose one company in the filter bar');
    return e;
  }
  const withZoho = e => {
    if (!/^\d{6,20}$/.test(String(e.zoho_org_id || ''))) throw U.httpError(400, `${e.short_code} has no Zoho Books organisation id — add it in Companies & GSTINs (edit the company).`);
    return e;
  };
  const mappingOf = async (sp, entityId) => (await store.read(TW.K.map(sp), { entities: {} })).entities?.[entityId] || { accounts: [] };
  const zohoErr = x => (x.status ? x : U.httpError(502, `Zoho Books did not answer as expected: ${h.zr && h.zr.errText ? h.zr.errText(x) : x.message}`));
  const period = q => TW.periodMonths(String(q.fy || ''), String(q.period || ''), String(q.from || ''), String(q.to || ''));

  router.get('/tdsw/meta', gate(), wrap(async (req, res) => {
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const r = req.c2.actor.rights;
    res.json({
      entity: { id: e.id, short_code: e.short_code, legal_name: e.legal_name, zoho_org_id: e.zoho_org_id || '' }, live: req.c2.sp === 'live',
      mapping: await mappingOf(req.c2.sp, e.id), status: await eng().status(req.c2.sp, e.id),
      can: { map: !!(r.master || r.admin) && AC.canWrite(req.c2.actor), fetch: !!(r.prepare || r.file || r.master) && AC.canWrite(req.c2.actor), remark: !!(r.prepare || r.file || r.review || r.approve) && AC.canWrite(req.c2.actor),
        challan: !!(r.prepare || r.file) && AC.canWrite(req.c2.actor), cancel: !!(r.file || r.approve) && AC.canWrite(req.c2.actor),
        pan: !!(r.prepare || r.file || r.master) && AC.canWrite(req.c2.actor) },
      pace: { per_minute: TW.RATE_PER_MIN, daily: TW.DAILY_BUDGET },
    });
  }));

  // The mapping editor's account list (reads Zoho's chart of accounts and TDS taxes; kept for a day)
  router.get('/tdsw/accounts', gate(['master', 'admin']), wrap(async (req, res) => {
    liveOnly(req);
    const e = withZoho(await entityOf(req, String(req.query.entity_id || '')));
    try { res.json({ ...(await eng().accounts(req.c2.sp, e, { refresh: req.query.refresh === '1', by: req.c2.actor.name })), mapping: await mappingOf(req.c2.sp, e.id) }); }
    catch (x) { throw zohoErr(x); }
  }));

  router.put('/tdsw/mapping', gate(['master', 'admin']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    const z = await store.read(TW.K.zoho(sp, e.id), {});
    if (!z.coa) throw U.httpError(400, 'Load the accounts from Zoho Books first');
    const accounts = TW.cleanMapping(req.body?.accounts, z.coa);
    const saved = await store.transaction(async t => {
      const d = await t.get(TW.K.map(sp), { entities: {} });
      d.entities = d.entities || {};
      const before = d.entities[e.id] || null;
      d.entities[e.id] = { accounts, updated_by: actor.name, updated_by_id: actor.id, updated_at: U.nowIso() };
      t.set(TW.K.map(sp), d);
      await audit(t, req, { action: 'tds_working_mapping_saved', object_type: 'tds_working_mapping', object_id: e.id, entity_id: e.id, before, after: d.entities[e.id],
        summary: `${e.short_code}: ${accounts.length} TDS account(s) mapped${accounts.length ? ` — ${accounts.map(a => `${a.name}${a.section ? ` (${a.section})` : ''}`).join(', ')}` : ''}`.slice(0, 600) });
      return d.entities[e.id];
    });
    res.json({ mapping: saved });
  }));

  // One step of a fetch from Zoho. With fy + period + from + to it starts one; with only entity_id it continues the running one.
  router.post('/tdsw/sync', gate(['prepare', 'file', 'master']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const e = withZoho(await entityOf(req, String(b.entity_id || '')));
    const months = b.fy ? period(b) : null;
    const map = await mappingOf(sp, e.id);
    const mode = b.mode === 'full' ? 'full' : 'changes';
    const r = await eng().step({ sp, entity: e, months, mode, by: actor.name, maxMs: isVercel ? 110000 : 120000, mapping: map.accounts });
    if (months && !r.busy && !(r.error && !r.calls)) {
      await store.transaction(async t => { await audit(t, req, { action: 'tds_working_fetch_started', object_type: 'tds_working', object_id: e.id, entity_id: e.id, summary: `${e.short_code}: TDS working read from Zoho Books for ${months[0]} … ${months[months.length - 1]} (${mode === 'full' ? 'every document again' : 'new and changed documents'})` }); });
    }
    res.json(r);
  }));
  router.post('/tdsw/sync/stop', gate(['prepare', 'file', 'master']), wrap(async (req, res) => {
    writer(req);
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    res.json(await eng().cancel(req.c2.sp, e.id));
  }));

  /**
   * The working with each row's challan (when paid) and its interest for late payment (lib/tdsChallans.js); paid rows that are no
   * longer in Zoho's documents are listed apart
   */
  async function workingWithChallans(sp, e, months, map) {
    const w = await eng().working(sp, e, months, map.accounts);
    const doc = await store.read(TC.KEY(sp, e.id), TC.EMPTY());
    const idx = TC.index(doc), iidx = TC.interestIndex(doc);
    const today = U.todayIST();
    const keys = new Set();
    for (const r of w.rows) {
      keys.add(r.key);
      const p = idx.get(r.key);
      if (p) { r.challan = TC.view(p.challan); r.paid_tds = p.paid.tds; r.paid_changed = Math.abs(p.paid.tds - r.tds) > 0.005; if (p.paid.adjustment_id) r.challan_adjusted = true; }
      r.interest = TC.rowInterest(r, idx, iidx, today);
    }
    const inPeriod = d => months.includes(String(d).slice(0, 7));
    const orphans = [...idx.values()].filter(p => inPeriod(p.paid.date) && !keys.has(p.paid.key)).map(p => ({ ...p.paid, challan: TC.view(p.challan) }));
    return { ...w, orphans, has_challans: doc.challans.some(c => c.status === 'active'), today, interest_rule: { rate: TC.RATE } };
  }

  router.get('/tdsw/working', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const months = period(req.query);
    const map = await mappingOf(sp, e.id);
    const status = await eng().status(sp, e.id);
    if (sp !== 'live') return res.json({ demo: true, rows: [], months, mapping: map, status, coverage: [], missing: months, totals: { count: 0, tds: 0, basic: 0, basic_missing: 0, by_section: [] }, excluded: null, orphans: [], has_challans: false });
    if (!map.accounts.length) return res.json({ no_mapping: true, rows: [], months, mapping: map, status, coverage: [], missing: months, totals: { count: 0, tds: 0, basic: 0, basic_missing: 0, by_section: [] }, excluded: null, orphans: [], has_challans: false });
    res.json({ ...(await workingWithChallans(sp, e, months, map)), months, mapping: map, status });
  }));

  // ── TDS Reports (lib/tdsReports.js): month × section figures of a financial year, and the transactions behind a comparison ──
  router.get('/tdsw/summary', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const fy = String(req.query.fy || '');
    if (!U.validFy(fy)) throw U.httpError(400, 'Select the financial year (compulsory)');
    const months = TW.fyMonths(fy);
    const map = await mappingOf(sp, e.id);
    const today = U.todayIST();
    if (sp !== 'live' || !map.accounts.length) {
      return res.json({ fy, months, today, demo: sp !== 'live', no_mapping: sp === 'live', ...TR.summarize([], months, { today }), coverage: [], missing: months, excluded: null, orphans: [] });
    }
    const w = await workingWithChallans(sp, e, months, map);
    const ex = w.excluded;
    res.json({ fy, months, today, ...TR.summarize(w.rows, months, { today, coverage: w.coverage, pending: ex.pending_months }), coverage: w.coverage, missing: w.missing,
      excluded: { unmapped: ex.unmapped, unknown_tax: ex.unknown_tax, pending: ex.pending, pending_months: ex.pending_months },
      orphans: w.orphans.map(o => ({ number: o.number, type: o.type, date: o.date, tds: o.tds, challan_no: o.challan.challan_no })), status: await eng().status(sp, e.id) });
  }));

  router.get('/tdsw/report-rows', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const months = TR.cleanMonths(req.query.months);
    const section = String(req.query.section || '').slice(0, 40);
    const map = await mappingOf(sp, e.id);
    if (sp !== 'live' || !map.accounts.length) return res.json({ months, rows: [], coverage: [], missing: months, bill_total_missing: 0 });
    const w = await eng().working(sp, e, months, map.accounts);
    const rows = w.rows.filter(r => !section || (r.section || '—') === section).map(TR.reportRow);
    res.json({ months, rows, coverage: w.coverage, missing: w.missing, bill_total_missing: rows.filter(r => r.kind !== 'journal' && r.bill_total === null).length });
  }));

  // ── Returns and Challans: challans paid against transactions of the working ──
  router.get('/tdsw/challans', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const fy = String(req.query.fy || '');
    const doc = await store.read(TC.KEY(sp, e.id), TC.EMPTY());
    const { files } = await S.load(store, sp, ['files']);
    const list = doc.challans.filter(c => !fy || c.fy === fy).sort((a, b) => (a.deposit_date < b.deposit_date ? 1 : a.deposit_date > b.deposit_date ? -1 : String(b.created_at).localeCompare(String(a.created_at))))
      .map(c => ({ ...c, rows: undefined, ...TC.summary(c), file: AT.summary(files.files.find(f => f.id === c.file_id)) }));
    res.json({ challans: list });
  }));

  router.post('/tdsw/challans', gate(['prepare', 'file']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const e = await entityOf(req, String(b.entity_id || ''));
    const months = period(b);
    const map = await mappingOf(sp, e.id);
    if (!map.accounts.length) throw U.httpError(400, 'Map the TDS accounts first (Workings → Account mapping)');
    const { rows } = await eng().working(sp, e, months, map.accounts);
    const c = await store.transaction(async t => {
      const doc = await t.get(TC.KEY(sp, e.id), TC.EMPTY());
      const x = TC.create(doc, { ...b, period: { kind: b.period, from: b.from, to: b.to } }, { rows, entityId: e.id, actor, today: U.todayIST() });
      const { files } = await S.load(t, sp, ['files']);
      AT.linkAll(files, [x.file_id], e.id, { module: 'tdsw_challan', id: x.id });
      S.set(t, sp, 'files', files);
      t.set(TC.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'tds_challan_submitted', object_type: 'tdsw_challan', object_id: x.id, entity_id: e.id, after: { ...x, rows: x.rows.length },
        summary: `${e.short_code}: challan ${x.challan_no} (BSR ${x.bsr_code}, ${x.deposit_date}) ₹${x.amount} for ${x.rows.length} transaction(s), TDS ₹${x.selected_total}${x.interest_total ? `, interest ₹${x.interest_total} (calculated ₹${x.interest_calc_total})` : ''} — ${x.sections.map(s => `${s.section} ₹${s.tds}${s.interest ? ` + interest ₹${s.interest}` : s.interest_mode === 'later' ? ` (interest ₹${s.interest_calc} to be paid later)` : ''}`).join(', ')}`.slice(0, 600) });
      return x;
    });
    h.autoCopyFiles?.(sp, [c.file_id]);                               // the challan copy goes to its OneDrive folder
    res.json({ challan: { ...c, rows: undefined, transactions: c.rows.length } });
  }));

  router.post('/tdsw/challans/:id/cancel', gate(['file', 'approve']), wrap(async (req, res) => {
    writer(req);
    const { sp, actor } = req.c2;
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    const c = await store.transaction(async t => {
      const doc = await t.get(TC.KEY(sp, e.id), TC.EMPTY());
      const x = TC.cancel(doc, req.params.id, req.body?.reason, actor);
      t.set(TC.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'tds_challan_cancelled', object_type: 'tdsw_challan', object_id: x.id, entity_id: e.id, reason: x.cancel_reason, summary: `${e.short_code}: challan ${x.challan_no} (BSR ${x.bsr_code}, ${x.deposit_date}) cancelled — its ${x.rows.length} transaction(s) are payable again` });
      return x;
    });
    res.json({ challan: { ...c, rows: undefined, transactions: c.rows.length } });
  }));

  // Excess on a TDS challan: adjust transactions not paid yet against it (instead of a new challan), or undo an adjustment
  router.post('/tdsw/challans/:id/adjust', gate(['prepare', 'file']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const e = await entityOf(req, String(b.entity_id || ''));
    const months = period(b);
    const map = await mappingOf(sp, e.id);
    if (!map.accounts.length) throw U.httpError(400, 'Map the TDS accounts first (Workings → Account mapping)');
    const { rows } = await eng().working(sp, e, months, map.accounts);
    const out = await store.transaction(async t => {
      const doc = await t.get(TC.KEY(sp, e.id), TC.EMPTY());
      const x = TC.adjust(doc, req.params.id, b, { rows, actor });
      t.set(TC.KEY(sp, e.id), doc);
      const c = x.challan, a = x.adjustment;
      await audit(t, req, { action: 'tds_challan_adjusted', object_type: 'tdsw_challan', object_id: c.id, entity_id: e.id, after: { adjustment: a.id, tds: a.tds, transactions: a.rows.length, excess_before: a.excess_before, excess_after: TC.excessOf(c) },
        summary: `${e.short_code}: ${a.rows.length} transaction(s), TDS ₹${a.tds} adjusted against the excess of challan ${c.challan_no} (BSR ${c.bsr_code}, ${c.deposit_date}) — excess ₹${a.excess_before} → ₹${TC.excessOf(c)}; ${a.sections.map(s => `${s.section} ₹${s.tds}`).join(', ')}`.slice(0, 600) });
      return x;
    });
    res.json({ challan: { ...out.challan, rows: undefined, adjustments: undefined, ...TC.summary(out.challan) }, adjustment: { ...out.adjustment, rows: undefined, count: out.adjustment.rows.length } });
  }));

  router.post('/tdsw/challans/:id/adjustments/:aid/cancel', gate(['file', 'approve']), wrap(async (req, res) => {
    writer(req);
    const { sp, actor } = req.c2;
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    const out = await store.transaction(async t => {
      const doc = await t.get(TC.KEY(sp, e.id), TC.EMPTY());
      const x = TC.cancelAdjustment(doc, req.params.id, req.params.aid, req.body?.reason, actor);
      t.set(TC.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'tds_challan_adjustment_undone', object_type: 'tdsw_challan', object_id: x.challan.id, entity_id: e.id, reason: x.adjustment.cancel_reason,
        summary: `${e.short_code}: adjustment of ${x.adjustment.rows.length} transaction(s), TDS ₹${x.adjustment.tds} against challan ${x.challan.challan_no} undone — they are payable again; excess left ₹${TC.excessOf(x.challan)}` });
      return x;
    });
    res.json({ challan: { ...out.challan, rows: undefined, adjustments: undefined, ...TC.summary(out.challan) } });
  }));

  // A PAN typed for a party whose PAN Zoho does not have — applied to all its transactions, later months included
  router.put('/tdsw/pan', gate(['prepare', 'file', 'master']), wrap(async (req, res) => {
    writer(req);
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    const b = req.body || {};
    const saved = await TW.savePan(store, req.c2.sp, e.id, b.party_key, b.pan, b.label, req.c2.actor);
    await store.transaction(async t => { await audit(t, req, { action: 'tds_working_pan_saved', object_type: 'tds_working_pan', object_id: String(b.party_key).slice(0, 80), entity_id: e.id, after: { pan: saved.pan, label: saved.label }, summary: `${e.short_code}: PAN ${saved.pan} typed for ${saved.label || b.party_key} (used for its transactions, later months too)` }); });
    res.json({ pan: saved });
  }));

  router.put('/tdsw/remark', gate(['prepare', 'file', 'review', 'approve']), wrap(async (req, res) => {
    writer(req);
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    res.json({ remark: await TW.saveRemark(store, req.c2.sp, e.id, req.body?.key, req.body?.text, req.c2.actor) });
  }));
}

module.exports = { mount };
