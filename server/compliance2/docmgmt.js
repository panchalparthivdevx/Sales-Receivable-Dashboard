/**
 * Documents Management routes (the Documents Management tab's left side bar) — mounted on the Compliance v2 router by index.js. The
 * document index itself stays at /documents-index (index.js). Logic: lib/docCategories.js, lib/docFinancials.js.
 *
 * Rights: everyone with the module sees the categories; adding one = master or admin (it becomes a category for every company and,
 * once documents are kept in it, a OneDrive folder). Auditors read only. Categories are never deleted (module rule).
 *
 * 1. Financial Statements (12 Dec 2026) and 4. Payroll (18 Dec 2026): for a company and a financial year, files are uploaded into the
 * options of lib/docFinancials.js / lib/docPayroll.js (one engine: lib/docSet.js; the list: lib/docSets.js), copied to the company's
 * OneDrive folder, and downloaded as a ZIP bundle — everything or one part. Uploading / withdrawing = Initiator (prepare / file), Master
 * data or Administer; everyone in scope views and downloads.
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const S = require('./lib/service');
const DOC = require('./lib/documents');
const AT = require('./lib/attachments');
const BL = require('./lib/blobs');
const EXP = require('./lib/exporter');
const DC = require('./lib/docCategories');
const DS = require('./lib/docSet');
const DSETS = require('./lib/docSets');
const FO = require('./lib/folders');

const UPLOADERS = ['prepare', 'file', 'master'];

function mount(router, h) {
  const { gate, wrap, audit, store, upload } = h;
  const canAdd = req => !!(req.c2.actor.rights.master || req.c2.actor.rights.admin) && AC.canWrite(req.c2.actor);
  const canUpload = actor => UPLOADERS.some(r => actor.rights[r]) && AC.canWrite(actor);
  const writer = req => { if (!AC.canWrite(req.c2.actor)) throw U.httpError(403, 'Read-only (auditor) access'); };

  // each category with the FY folder its documents are filed in (02_GST, 17_Banking, 22_<added> …: lib/folders.js dmFolderName)
  const withFolders = doc => DC.list(doc).map(c => ({ ...c, folder: FO.dmFolderName(c.id, doc) }));

  router.get('/docmgmt/categories', gate(), wrap(async (req, res) => {
    const doc = await store.read(DC.KEY(req.c2.sp), DC.EMPTY());
    res.json({ categories: withFolders(doc), can_add: canAdd(req) });
  }));

  router.post('/docmgmt/categories', gate(['master', 'admin']), wrap(async (req, res) => {
    if (!AC.canWrite(req.c2.actor)) throw U.httpError(403, 'Read-only (auditor) access');
    const { sp, actor } = req.c2;
    const out = await store.transaction(async t => {
      const doc = await t.get(DC.KEY(sp), DC.EMPTY());
      const c = DC.add(doc, req.body && req.body.name, actor);
      t.set(DC.KEY(sp), doc);
      const list = withFolders(doc);
      const added = list.find(x => x.id === c.id);
      await audit(t, req, { action: 'docmgmt_category_added', object_type: 'docmgmt_category', object_id: c.id, after: { ...c, folder: added.folder }, summary: `Documents Management: category "${c.name}" added (folder ${added.folder} in every financial year)` });
      return { category: added, categories: list };
    });
    if (h.categoryFolders) h.categoryFolders(sp, actor);              // its folder is made for every company now (live, OneDrive set up)
    res.json(out);
  }));

  // ── Categories with documents by company and year: 1. Financial Statements, 4. Payroll (lib/docSets.js) ──
  // /docmgmt/fs/… and /docmgmt/payroll/… — the same routes for every set (Financial Statements kept its URLs of 12 Dec).
  const SET = `:set(${DSETS.SETS.map(x => x.id).join('|')})`;
  const setOf = req => DSETS.byId(req.params.set);
  /** The company (visible to the user) and year of a request */
  const companyOf = async (src, req, entityId) => {
    const { org } = await S.load(src, req.c2.sp, ['org']);
    const e = org.entities.find(x => x.id === String(entityId || ''));
    if (!e || !AC.canSeeEntity(req.c2.actor, e.id)) throw U.httpError(400, 'Choose the company');
    return e;
  };
  const yearOf = (req, fy) => DS.checkFy(String(fy || ''), S.todayFor(req.c2.sp, {}));
  /** Where a stored file stands in OneDrive (its copy record, written by index.js copyFile) */
  const placeOf = (f, od) => {
    const r = f?.remote;
    if (r && ['uploaded', 'simulated'].includes(r.status)) return { status: 'in_onedrive', web_url: r.web_url || '', path: r.path || '' };
    if (r?.status === 'failed') return { status: 'failed', reason: r.error || '' };
    if (r?.status === 'unrouted') return { status: 'unrouted', reason: r.reason || '' };
    if (!od.ready) return { status: 'not_connected', reason: od.connected ? 'Choose the OneDrive folder in Document Folders' : 'OneDrive is not connected yet (Document Folders)' };
    return { status: 'waiting', reason: r?.reason || 'Not copied yet' };
  };

  /**
   * The registrations a set's split nodes are kept by, for one company (Payroll → Provident Fund: its PF codes), as { PF: [regInfo] }:
   * the codes recorded in Companies & GSTINs (not inactive), plus a code marked inactive since that still has files this year.
   */
  const regsFor = (set, org, e, uploads) => Object.fromEntries(set.SPLIT_TYPES.map(type => {
    const list = org.registrations.filter(r => r.entity_id === e.id && r.type === type && r.status !== 'inactive').map(DS.regInfo);
    for (const u of uploads) {
      const old = u.reg_id && !list.some(r => r.id === u.reg_id) ? org.registrations.find(r => r.id === u.reg_id) : null;
      if (old && old.type === type) list.push({ ...DS.regInfo(old), inactive: true });
    }
    return [type, list];
  }));
  /** An upload's registration as recorded today (its city may have been corrected), else null */
  const regNow = org => u => { const r = u && u.reg_id ? org.registrations.find(x => x.id === u.reg_id) : null; return r ? DS.regInfo(r) : null; };

  router.get(`/docmgmt/${SET}/meta`, gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const set = setOf(req);
    const { org } = await S.load(store, sp, ['org']);
    const companies = S.visibleEntities(org, actor).map(e => ({ id: e.id, short_code: e.short_code, legal_name: e.legal_name, inactive: e.status === 'inactive' }))
      .sort((a, b) => Number(a.inactive) - Number(b.inactive) || String(a.short_code).localeCompare(String(b.short_code)));
    res.json({ set: { id: set.id, name: set.name, pick: set.pick }, companies, fys: DS.fyList(S.todayFor(sp, {})), tree: set.publicTree(), can_upload: canUpload(actor), max_upload_mb: h.maxMb(req.c2.settings) });
  }));

  router.get(`/docmgmt/${SET}`, gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const set = setOf(req);
    const e = await companyOf(store, req, req.query.entity_id);
    const fy = yearOf(req, req.query.fy);
    const doc = await store.read(set.KEY(sp, e.id), set.EMPTY());
    const { files, org } = await S.load(store, sp, ['files', 'org']);
    const od = await h.oneDrive(sp);
    const byId = new Map(files.files.map(f => [f.id, f]));
    // an upload under an option of an earlier version is shown where it belongs now (set.legacy)
    const uploads = doc.uploads.filter(u => u.fy === fy).map(u => ({ ...u, slot: set.legacy(u.slot), slot_label: set.labelOf(u.slot, regNow(org)(u) || set.regOf(u)), onedrive: placeOf(byId.get(u.file_id), od) }))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    res.json({ entity: { id: e.id, short_code: e.short_code, legal_name: e.legal_name }, fy, uploads, counts: set.counts(doc, fy), regs: regsFor(set, org, e, uploads), onedrive: od });
  }));

  router.post(`/docmgmt/${SET}/upload`, gate(UPLOADERS), upload.single('file'), wrap(async (req, res) => {
    writer(req);
    const { sp, actor, settings } = req.c2;
    const set = setOf(req);
    const b = req.body || {};
    const e = await companyOf(store, req, b.entity_id);
    const fy = yearOf(req, b.fy);
    const slot = set.checkSlot(b.slot);
    const title = set.titleFor(slot, b.title);                         // "+ Add Document" options: the typed file name (required)
    // Payroll → Provident Fund: the PF code the file is for (one of the company's PF registrations); required once the company has one
    const split = set.splitOf(slot);
    let reg = null;
    if (split) {
      const { org } = await S.load(store, sp, ['org']);
      const own = org.registrations.filter(r => r.entity_id === e.id && r.type === split.splitBy && r.status !== 'inactive');
      const want = String(b.reg || '');
      if (want) {
        const r = own.find(x => x.id === want);
        if (!r) throw U.httpError(400, `Choose one of the company's ${split.label} codes recorded in Companies & GSTINs`);
        reg = DS.regInfo(r);
      } else if (own.length) throw U.httpError(400, `Choose the ${split.label} code: ${own.map(r => DS.regInfo(r).label).join(', ')}`);
    } else if (b.reg) throw U.httpError(400, 'This upload option is not kept per registration');
    const prepared = await DOC.prepare(sp, req.file, { maxMb: h.maxMb(settings) });
    const out = await store.transaction(async t => {
      const { files } = await S.load(t, sp, ['files']);
      const doc = await t.get(set.KEY(sp, e.id), set.EMPTY());
      // each upload is a file record of its own (copied into its own option's folder), even when the same content is stored already
      const f = AT.add(files, { prepared, entity_id: e.id, kind: set.kindOf(slot), actor, sample: sp === 'demo', separate: true });
      const u = set.add(doc, { fy, slot, file: f, actor, title, reg });
      AT.addLink(f, { module: set.module, id: u.id });
      S.set(t, sp, 'files', files);
      t.set(set.KEY(sp, e.id), doc);
      await audit(t, req, { action: `docmgmt_${set.id}_uploaded`, object_type: set.module, object_id: u.id, entity_id: e.id,
        summary: `${set.name} FY ${fy} › ${set.labelOf(slot, reg)}: ${title ? `"${title}" — file ` : ''}"${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { u, f, counts: set.counts(doc, fy) };
    });
    h.autoCopyFiles(sp, [out.f.id]);                                    // copied to the company's OneDrive folder (live: when copying is on)
    res.json({ upload: { ...out.u, slot_label: set.labelOf(out.u.slot, reg) }, counts: out.counts });
  }));

  router.post(`/docmgmt/${SET}/:id/withdraw`, gate(UPLOADERS), wrap(async (req, res) => {
    writer(req);
    const { sp, actor } = req.c2;
    const set = setOf(req);
    const e = await companyOf(store, req, req.body?.entity_id);
    const out = await store.transaction(async t => {
      const doc = await t.get(set.KEY(sp, e.id), set.EMPTY());
      const u = set.withdraw(doc, String(req.params.id), req.body?.reason, actor);
      t.set(set.KEY(sp, e.id), doc);
      await audit(t, req, { action: `docmgmt_${set.id}_withdrawn`, object_type: set.module, object_id: u.id, entity_id: e.id, reason: u.withdrawn.reason,
        summary: `${set.name} FY ${u.fy} › ${set.labelOf(u.slot, set.regOf(u))}: "${u.title || u.original_name}" withdrawn — ${u.withdrawn.reason}` });
      return { u, counts: set.counts(doc, u.fy) };
    });
    res.json({ upload: out.u, counts: out.counts });
  }));

  /** The download bundle: a ZIP written as it is read (streamed — large bundles are not capped online), with 00_Index.csv */
  router.get(`/docmgmt/${SET}/bundle`, gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const set = setOf(req);
    const e = await companyOf(store, req, req.query.entity_id);
    const fy = yearOf(req, req.query.fy);
    const scope = set.checkScope(req.query.scope);
    const doc = await store.read(set.KEY(sp, e.id), set.EMPTY());
    const { org } = await S.load(store, sp, ['org']);
    const now = regNow(org);
    const list = set.bundle(doc, fy, scope, now);
    // a choice for one PF code ("jan.compliance.pf@R-…"): named with the code
    const [sid, sreg] = scope.split('@');
    const sr = sreg ? now({ reg_id: sreg }) || set.regOf(doc.uploads.find(u => u.reg_id === sreg)) || { id: sreg, label: sreg, folder: sreg, token: sreg } : null;
    const what = scope === 'all' ? 'all documents' : set.labelOf(sid, sr);
    if (!list.length) throw U.httpError(404, `Nothing is uploaded under ${what} for FY ${fy}`);
    const root = `${EXP.safeName(e.short_code || 'COMPANY').replace(/\s+/g, '_')}_FY${fy}_${set.zipName}`;
    const name = `${root}${scope === 'all' ? '' : `_${set.tokenOf(sid, sr)}`}.zip`.replace(/[^A-Za-z0-9_.&-]/g, '_');
    await store.transaction(t => audit(t, req, { action: `docmgmt_${set.id}_bundle`, object_type: set.module, object_id: `${e.id}:${fy}:${scope}`, entity_id: e.id,
      summary: `${set.name} FY ${fy} — ${what}: bundle of ${list.length} file(s) downloaded` }));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const put = b => (res.write(b) ? null : new Promise(r => res.once('drain', r)));
    const z = EXP.zipWriter();
    const rows = [];
    try {
      for (const x of list) {
        if (res.destroyed) return;
        const u = x.upload;
        const buf = u.scan === 'infected' ? null : await BL.read(sp, u.sha256);
        if (buf) await put(z.entry(`${root}/${x.path}`, buf));
        rows.push({ u, path: buf ? x.path : u.scan === 'infected' ? '(left out: failed the malware scan)' : '(missing from storage — restore it from the backup)' });
      }
      const cols = [['Upload option', r => set.labelOf(r.u.slot, now(r.u) || set.regOf(r.u))], ['File name (as typed)', r => r.u.title || ''], ['File in this bundle', r => r.path], ['Original file name', r => r.u.original_name], ['Uploaded by', r => r.u.by], ['Uploaded at', r => r.u.at],
        ['Bytes', r => r.u.size], ['SHA-256', r => r.u.sha256], ['Malware scan', r => r.u.scan]].map(([label, get]) => ({ label, get }));
      const context = { Company: `${e.short_code} — ${e.legal_name}`, 'Financial year': `FY ${fy}`, Category: set.name, Bundle: what, Files: rows.filter(r => !/^\(/.test(r.path)).length, Downloaded: `${U.todayIST()} by ${req.c2.actor.name}` };
      await put(z.entry(`${root}/00_Index.csv`, EXP.csv(cols, rows, context)));
      res.end(z.finish());
    } catch (err) {
      console.error('[compliance2] bundle:', err.message);
      res.destroy(err);                                                 // headers are sent: the browser sees a failed download
    }
  }));
}

module.exports = { mount };
