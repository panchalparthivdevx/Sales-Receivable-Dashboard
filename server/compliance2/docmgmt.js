/**
 * Documents Management routes (the Documents Management tab's left side bar) — mounted on the Compliance v2 router by index.js. The
 * document index itself stays at /documents-index (index.js). Logic: lib/docCategories.js, lib/docFinancials.js.
 *
 * Rights: everyone with the module sees the categories; adding one = master or admin (it becomes a category for every company and,
 * once documents are kept in it, a OneDrive folder). Auditors read only. Categories are never deleted (module rule).
 *
 * 1. Financial Statements (12 Dec 2026): for a company and a financial year, files are uploaded into the options of
 * lib/docFinancials.js (Financials Q-1 … Q-4 & H-2 standalone / consolidated, Tax Audit Report, ITR Acknowledgement and STI, 3CA & 3CD,
 * Other Supporting Documents), copied to the company's OneDrive folder, and downloaded as a ZIP bundle — everything or one option.
 * Uploading / withdrawing = Initiator (prepare / file), Master data or Administer; everyone in scope views and downloads.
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
const DF = require('./lib/docFinancials');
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

  // ── 1. Financial Statements ─────────────────────────────────────────────────
  /** The company (visible to the user) and year of a request */
  const companyOf = async (src, req, entityId) => {
    const { org } = await S.load(src, req.c2.sp, ['org']);
    const e = org.entities.find(x => x.id === String(entityId || ''));
    if (!e || !AC.canSeeEntity(req.c2.actor, e.id)) throw U.httpError(400, 'Choose the company');
    return e;
  };
  const yearOf = (req, fy) => DF.checkFy(String(fy || ''), S.todayFor(req.c2.sp, {}));
  /** Where a stored file stands in OneDrive (its copy record, written by index.js copyFile) */
  const placeOf = (f, od) => {
    const r = f?.remote;
    if (r && ['uploaded', 'simulated'].includes(r.status)) return { status: 'in_onedrive', web_url: r.web_url || '', path: r.path || '' };
    if (r?.status === 'failed') return { status: 'failed', reason: r.error || '' };
    if (r?.status === 'unrouted') return { status: 'unrouted', reason: r.reason || '' };
    if (!od.ready) return { status: 'not_connected', reason: od.connected ? 'Choose the OneDrive folder in Document Folders' : 'OneDrive is not connected yet (Document Folders)' };
    return { status: 'waiting', reason: r?.reason || 'Not copied yet' };
  };

  router.get('/docmgmt/fs/meta', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { org } = await S.load(store, sp, ['org']);
    const companies = S.visibleEntities(org, actor).map(e => ({ id: e.id, short_code: e.short_code, legal_name: e.legal_name, inactive: e.status === 'inactive' }))
      .sort((a, b) => Number(a.inactive) - Number(b.inactive) || String(a.short_code).localeCompare(String(b.short_code)));
    res.json({ companies, fys: DF.fyList(S.todayFor(sp, {})), tree: DF.publicTree(), can_upload: canUpload(actor), max_upload_mb: h.maxMb(req.c2.settings) });
  }));

  router.get('/docmgmt/fs', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await companyOf(store, req, req.query.entity_id);
    const fy = yearOf(req, req.query.fy);
    const doc = await store.read(DF.KEY(sp, e.id), DF.EMPTY());
    const { files } = await S.load(store, sp, ['files']);
    const od = await h.oneDrive(sp);
    const byId = new Map(files.files.map(f => [f.id, f]));
    // a first-version Other Supporting Documents option is shown under its period (DF.legacy)
    const uploads = doc.uploads.filter(u => u.fy === fy).map(u => ({ ...u, slot: DF.legacy(u.slot), slot_label: DF.labelOf(u.slot), onedrive: placeOf(byId.get(u.file_id), od) }))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    res.json({ entity: { id: e.id, short_code: e.short_code, legal_name: e.legal_name }, fy, uploads, counts: DF.counts(doc, fy), onedrive: od });
  }));

  router.post('/docmgmt/fs/upload', gate(UPLOADERS), upload.single('file'), wrap(async (req, res) => {
    writer(req);
    const { sp, actor, settings } = req.c2;
    const b = req.body || {};
    const e = await companyOf(store, req, b.entity_id);
    const fy = yearOf(req, b.fy);
    const slot = DF.checkSlot(b.slot);
    const title = DF.titleFor(slot, b.title);                          // Other Supporting Documents: the typed file name (required)
    const prepared = await DOC.prepare(sp, req.file, { maxMb: h.maxMb(settings) });
    const out = await store.transaction(async t => {
      const { files } = await S.load(t, sp, ['files']);
      const doc = await t.get(DF.KEY(sp, e.id), DF.EMPTY());
      // each upload is a file record of its own (copied into its own option's folder), even when the same content is stored already
      const f = AT.add(files, { prepared, entity_id: e.id, kind: DF.kindOf(slot), actor, sample: sp === 'demo', separate: true });
      const u = DF.add(doc, { fy, slot, file: f, actor, title });
      AT.addLink(f, { module: 'fs_doc', id: u.id });
      S.set(t, sp, 'files', files);
      t.set(DF.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'docmgmt_fs_uploaded', object_type: 'fs_doc', object_id: u.id, entity_id: e.id,
        summary: `Financial Statements FY ${fy} › ${DF.labelOf(slot)}: ${title ? `"${title}" — file ` : ''}"${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { u, f, counts: DF.counts(doc, fy) };
    });
    h.autoCopyFiles(sp, [out.f.id]);                                    // copied to the company's OneDrive folder (live: when copying is on)
    res.json({ upload: { ...out.u, slot_label: DF.labelOf(out.u.slot) }, counts: out.counts });
  }));

  router.post('/docmgmt/fs/:id/withdraw', gate(UPLOADERS), wrap(async (req, res) => {
    writer(req);
    const { sp, actor } = req.c2;
    const e = await companyOf(store, req, req.body?.entity_id);
    const out = await store.transaction(async t => {
      const doc = await t.get(DF.KEY(sp, e.id), DF.EMPTY());
      const u = DF.withdraw(doc, String(req.params.id), req.body?.reason, actor);
      t.set(DF.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'docmgmt_fs_withdrawn', object_type: 'fs_doc', object_id: u.id, entity_id: e.id, reason: u.withdrawn.reason,
        summary: `Financial Statements FY ${u.fy} › ${DF.labelOf(u.slot)}: "${u.original_name}" withdrawn — ${u.withdrawn.reason}` });
      return { u, counts: DF.counts(doc, u.fy) };
    });
    res.json({ upload: out.u, counts: out.counts });
  }));

  /** The download bundle: a ZIP written as it is read (streamed — large bundles are not capped online), with 00_Index.csv */
  router.get('/docmgmt/fs/bundle', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await companyOf(store, req, req.query.entity_id);
    const fy = yearOf(req, req.query.fy);
    const scope = DF.checkScope(req.query.scope);
    const doc = await store.read(DF.KEY(sp, e.id), DF.EMPTY());
    const list = DF.bundle(doc, fy, scope);
    const what = scope === 'all' ? 'all documents' : DF.labelOf(scope);
    if (!list.length) throw U.httpError(404, `Nothing is uploaded under ${what} for FY ${fy}`);
    const root = `${EXP.safeName(e.short_code || 'COMPANY').replace(/\s+/g, '_')}_FY${fy}_Financial_Statements`;
    const name = `${root}${scope === 'all' ? '' : `_${DF.tokenOf(scope)}`}.zip`.replace(/[^A-Za-z0-9_.&-]/g, '_');
    await store.transaction(t => audit(t, req, { action: 'docmgmt_fs_bundle', object_type: 'fs_doc', object_id: `${e.id}:${fy}:${scope}`, entity_id: e.id,
      summary: `Financial Statements FY ${fy} — ${what}: bundle of ${list.length} file(s) downloaded` }));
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
      const cols = [['Upload option', r => DF.labelOf(r.u.slot)], ['File name (as typed)', r => r.u.title || ''], ['File in this bundle', r => r.path], ['Original file name', r => r.u.original_name], ['Uploaded by', r => r.u.by], ['Uploaded at', r => r.u.at],
        ['Bytes', r => r.u.size], ['SHA-256', r => r.u.sha256], ['Malware scan', r => r.u.scan]].map(([label, get]) => ({ label, get }));
      const context = { Company: `${e.short_code} — ${e.legal_name}`, 'Financial year': `FY ${fy}`, Bundle: what, Files: rows.filter(r => !/^\(/.test(r.path)).length, Downloaded: `${U.todayIST()} by ${req.c2.actor.name}` };
      await put(z.entry(`${root}/00_Index.csv`, EXP.csv(cols, rows, context)));
      res.end(z.finish());
    } catch (err) {
      console.error('[compliance2] bundle:', err.message);
      res.destroy(err);                                                 // headers are sent: the browser sees a failed download
    }
  }));
}

module.exports = { mount };
