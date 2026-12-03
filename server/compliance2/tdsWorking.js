/**
 * TDS → Workings routes ("TDS Transaction Wise Detailed Working" from Zoho Books) — mounted on the Compliance v2 router by index.js
 * (same login, rights, spaces and audit). The logic and the Zoho reading are in lib/tdsWorking.js; Zoho is only READ.
 *
 * Rights: everyone with the module sees the working of the companies they may see; mapping the TDS accounts = master (or admin);
 * fetching from Zoho = prepare, file or master; typing a remark = prepare, file, review or approve. Auditors read only.
 * Live space only: the demo space has no Zoho organisation behind it.
 */

'use strict';

const U = require('./lib/util');
const S = require('./lib/service');
const AC = require('./lib/access');
const TW = require('./lib/tdsWorking');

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
      can: { map: !!(r.master || r.admin) && AC.canWrite(req.c2.actor), fetch: !!(r.prepare || r.file || r.master) && AC.canWrite(req.c2.actor), remark: !!(r.prepare || r.file || r.review || r.approve) && AC.canWrite(req.c2.actor) },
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

  router.get('/tdsw/working', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await entityOf(req, String(req.query.entity_id || ''));
    const months = period(req.query);
    const map = await mappingOf(sp, e.id);
    const status = await eng().status(sp, e.id);
    if (sp !== 'live') return res.json({ demo: true, rows: [], months, mapping: map, status, coverage: [], missing: months, totals: { count: 0, tds: 0, basic: 0, basic_missing: 0, by_section: [] }, excluded: null });
    if (!map.accounts.length) return res.json({ no_mapping: true, rows: [], months, mapping: map, status, coverage: [], missing: months, totals: { count: 0, tds: 0, basic: 0, basic_missing: 0, by_section: [] }, excluded: null });
    res.json({ ...(await eng().working(sp, e, months, map.accounts)), months, mapping: map, status });
  }));

  router.put('/tdsw/remark', gate(['prepare', 'file', 'review', 'approve']), wrap(async (req, res) => {
    writer(req);
    const e = await entityOf(req, String(req.body?.entity_id || ''));
    res.json({ remark: await TW.saveRemark(store, req.c2.sp, e.id, req.body?.key, req.body?.text, req.c2.actor) });
  }));
}

module.exports = { mount };
