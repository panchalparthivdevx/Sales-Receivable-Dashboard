/**
 * GST workspace → GSTR-1 routes — mounted on the Compliance v2 router by index.js (same login, rights, spaces and audit). The logic and
 * the Zoho reading are in lib/gstr1.js; Zoho is only READ.
 *
 * Rights: everyone with the module sees the GSTR-1 of the companies they may see; fetching from Zoho = prepare, file or master;
 * choosing which Zoho custom field is the Invoice / Credit Note Category = master (or admin). Auditors read only.
 * Filters: one company, Registration (GST registrations of Companies & GSTINs — none chosen = every GSTIN of the company), financial
 * year and the reporting period (a month or a date range inside the year).
 * Live space only: the demo space has no Zoho organisation behind it.
 */

'use strict';

const U = require('./lib/util');
const S = require('./lib/service');
const AC = require('./lib/access');
const G = require('./lib/gstr1');
const N = require('../gstr2b/lib/normalize');

const isGst = r => String(r.type || '').startsWith('GST_');

function mount(router, h) {
  const { gate, wrap, audit, store, isVercel } = h;
  let engine = null, engineOpts = null;
  const eng = () => {
    const o = h.gstr1Options || {};
    if (!engine || engineOpts !== o) { engine = G.create({ zr: () => h.zr, store, log: console, ...o }); engineOpts = o; }
    return engine;
  };
  const writer = req => { if (!AC.canWrite(req.c2.actor)) throw U.httpError(403, 'Read-only (auditor) access'); };
  const liveOnly = req => { if (req.c2.sp !== 'live') throw U.httpError(400, 'GSTR-1 reads Zoho Books, so it works in the Live space only — the Demo space has no Zoho data.'); };
  async function context(req, id) {
    const { org } = await S.load(store, req.c2.sp, ['org']);
    const e = org.entities.find(x => x.id === id);
    if (!e || !AC.canSeeEntity(req.c2.actor, id)) throw U.httpError(404, 'Company not found — choose one company in the filter bar');
    const regs = (org.registrations || []).filter(r => r.entity_id === e.id);
    return { e, regs, gstins: [...new Set(regs.filter(isGst).map(r => String(r.number || '').toUpperCase().trim()).filter(Boolean))] };
  }
  const withZoho = e => {
    if (!/^\d{6,20}$/.test(String(e.zoho_org_id || ''))) throw U.httpError(400, `${e.short_code} has no Zoho Books organisation id — add it in Companies & GSTINs (edit the company).`);
    return e;
  };
  /** The Registration filter: the GSTINs of the chosen GST registrations, or null (all GSTINs); a chosen registration that is not a GST one is said so */
  function regFilter(ctx, raw) {
    const ids = String(raw || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!ids.length) return { filter: null, chosen: [] };
    const chosen = ctx.regs.filter(r => ids.includes(r.id));
    const gst = chosen.filter(isGst);
    return { filter: new Set(gst.map(r => String(r.number || '').toUpperCase().trim())), chosen: gst.map(r => r.number), not_gst: chosen.filter(r => !isGst(r)).map(r => `${r.type} ${r.number}`) };
  }
  const range = q => G.periodRange(String(q.fy || ''), String(q.from || ''), String(q.to || ''));
  const can = req => {
    const r = req.c2.actor.rights;
    return { fetch: !!(r.prepare || r.file || r.master) && AC.canWrite(req.c2.actor), fields: !!(r.master || r.admin) && AC.canWrite(req.c2.actor) };
  };

  router.get('/gstr1/meta', gate(), wrap(async (req, res) => {
    const ctx = await context(req, String(req.query.entity_id || ''));
    const { sp } = req.c2;
    const z = await store.read(G.K.zoho(sp, ctx.e.id), {});
    res.json({
      entity: { id: ctx.e.id, short_code: ctx.e.short_code, legal_name: ctx.e.legal_name, zoho_org_id: ctx.e.zoho_org_id || '' }, live: sp === 'live',
      status: await eng().status(sp, ctx.e.id), can: can(req), fields: await G.fieldsOf(store, sp, ctx.e.id), custom_fields: (z && z.cfs) || { invoice: {}, creditnote: {} },
      gstins: ctx.gstins, pace: { per_minute: G.RATE_PER_MIN, daily: G.DAILY_BUDGET },
    });
  }));

  // One step of a fetch from Zoho. With fy + from + to it starts one; with only entity_id it continues the running one.
  router.post('/gstr1/sync', gate(['prepare', 'file', 'master']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const { e } = await context(req, String(b.entity_id || ''));
    withZoho(e);
    const rg = b.fy ? range(b) : null;
    const mode = b.mode === 'full' ? 'full' : 'changes';
    const r = await eng().step({ sp, entity: e, months: rg ? rg.months : null, from: rg && rg.from, to: rg && rg.to, mode, by: actor.name, maxMs: isVercel ? 110000 : 120000 });
    if (rg && !r.busy && !(r.error && !r.calls)) {
      await store.transaction(async t => { await audit(t, req, { action: 'gstr1_fetch_started', object_type: 'gstr1', object_id: e.id, entity_id: e.id, summary: `${e.short_code}: GSTR-1 sales invoices and credit notes read from Zoho Books for ${rg.from} … ${rg.to} (${mode === 'full' ? 'every document again' : 'new and changed documents'})` }); });
    }
    res.json(r);
  }));
  router.post('/gstr1/sync/stop', gate(['prepare', 'file', 'master']), wrap(async (req, res) => {
    writer(req);
    const { e } = await context(req, String(req.body?.entity_id || ''));
    res.json(await eng().cancel(req.c2.sp, e.id));
  }));

  // the same shape as a real report (lib/gstr1.js buildReport) — the screen reads flags / excluded / gstins of every answer (18 Dec 2026:
  // a missing `flags` made the GSTR-1 tab, and with it the dashboard, fail when a non-GST registration was in the filter)
  const EMPTY_REPORT = { invoices: { summary: [], total: null, docs: [] }, credit_notes: { summary: [], total: null, docs: [] }, net: { summary: [], total: null }, check: { ok: true, items: [] }, coverage: [], fields: [],
    excluded: { invoice: {}, creditnote: {}, pending: { invoice: 0, creditnote: 0 }, pending_months: {}, no_gstin: [], outside_filter: 0, duplicates: [] },
    flags: { tax_mismatch: [], tax_mismatch_count: 0, total_mismatch: [], total_mismatch_count: 0, taxable_vs_zoho: [], taxable_vs_zoho_count: 0, other_tax: [], cess: { count: 0, amount: 0 }, lines_vs_doc: [], no_gst: { docs: [], count: 0, amount: 0 } },
    gstins: { recorded: [], without_documents: [], not_recorded: [] } };
  async function reportOf(req) {
    const { sp } = req.c2;
    const ctx = await context(req, String(req.query.entity_id || ''));
    const rg = range(req.query);
    const rf = regFilter(ctx, req.query.registration_ids);
    const status = await eng().status(sp, ctx.e.id);
    const base = { range: { from: rg.from, to: rg.to, months: rg.months }, status, registration: { chosen: rf.chosen, not_gst: rf.not_gst || [] }, gstins_recorded: ctx.gstins };
    if (sp !== 'live') return { ...EMPTY_REPORT, ...base, demo: true, missing: rg.months };
    if (rf.filter && !rf.filter.size) return { ...EMPTY_REPORT, ...base, not_gst: true, missing: [] };
    return { ...(await eng().report(sp, ctx.e, rg, { filter: rf.filter, companyGstins: ctx.gstins })), ...base };
  }

  // The three summaries (Format A, Format B, Net) + the acceptance check, without the document rows
  router.get('/gstr1/report', gate(), wrap(async (req, res) => {
    const r = await reportOf(req);
    const named = list => list.map(s => ({ ...s, state: s.gstin ? (N.stateInfo(s.gstin.slice(0, 2)) || {}).name || '' : '' }));
    res.json({ ...r, invoices: { ...r.invoices, summary: named(r.invoices.summary), docs: undefined, doc_count: r.invoices.docs.length },
      credit_notes: { ...r.credit_notes, summary: named(r.credit_notes.summary), docs: undefined, doc_count: r.credit_notes.docs.length }, net: { ...r.net, summary: named(r.net.summary) } });
  }));
  // The documents behind one GST No. of Format A (kind=invoice) or Format B (kind=creditnote); gstin='' = documents whose GSTIN is not known
  router.get('/gstr1/docs', gate(), wrap(async (req, res) => {
    const kind = req.query.kind === 'creditnote' ? 'creditnote' : 'invoice';
    const gstin = String(req.query.gstin || '').toUpperCase();
    const r = await reportOf(req);
    const part = kind === 'invoice' ? r.invoices : r.credit_notes;
    const docs = part.docs.filter(d => d.gstin === gstin);
    res.json({ kind, gstin, docs, summary: part.summary.find(s => s.gstin === gstin) || null, currency: r.currency || 'INR', range: r.range });
  }));

  router.put('/gstr1/fields', gate(['master', 'admin']), wrap(async (req, res) => {
    writer(req); liveOnly(req);
    const { sp, actor } = req.c2;
    const { e } = await context(req, String(req.body?.entity_id || ''));
    const z = await store.read(G.K.zoho(sp, e.id), {});
    const fields = G.cleanFields(req.body || {}, z && z.cfs);
    const saved = await store.transaction(async t => {
      const d = await t.get(G.K.fields(sp), { entities: {} });
      d.entities = d.entities || {};
      const before = d.entities[e.id] || null;
      d.entities[e.id] = { ...fields, updated_by: actor.name, updated_by_id: actor.id, updated_at: U.nowIso() };
      t.set(G.K.fields(sp), d);
      await audit(t, req, { action: 'gstr1_fields_saved', object_type: 'gstr1_fields', object_id: e.id, entity_id: e.id, before, after: d.entities[e.id],
        summary: `${e.short_code}: GSTR-1 Invoice Category = ${fields.invoice_category || 'not mapped'}, Credit Note Category = ${fields.creditnote_category || 'not mapped'}` });
      return d.entities[e.id];
    });
    res.json({ fields: { ...G.DEFAULT_FIELDS, ...saved } });
  }));
}

module.exports = { mount };
