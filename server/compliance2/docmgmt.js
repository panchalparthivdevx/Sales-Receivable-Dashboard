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
 *
 * 1. Company Master Documents (18 Dec 2026, put first): per company, one document per item (COI, PAN, MOA & AOA, TAN … MSME, and
 * documents added for the company), each with versions — a second upload asks "Replace Current Document" (the current file is
 * deleted: the one deletion in this module, asked for by the user) or "Add Updated Document" (Version 2.0 …). GST certificates are
 * read from Companies & GSTINs. Logic: lib/docMaster.js.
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
const DM = require('./lib/docMaster');
const CAT = require('./lib/catalogue');
const V = require('./lib/validate');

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

  // ── 1. Company Master Documents (18 Dec 2026; lib/docMaster.js): per company (no year), one document per item, with versions ──
  /** The certificate / letter a registration keeps in Companies & GSTINs, for the screen (read-only here) */
  const letterOf = (r, byId, od) => {
    const L = DM.LETTER[r.type];
    const f = L && r.documents?.[L[0]] ? byId.get(r.documents[L[0]]) : null;
    return f ? { file_id: f.id, label: L[1], name: f.original_name, onedrive: placeOf(f, od) } : null;
  };
  /** Per item kept by registration: the company's registrations of its types (not inactive, or inactive with files here), with their letter */
  const masterRegs = (org, e, doc, byId, od) => Object.fromEntries(DM.items(doc).filter(it => it.splitBy).map(it => {
    const has = new Set(doc.uploads.filter(u => u.item === it.id && u.reg_id).map(u => u.reg_id));
    const list = org.registrations.filter(r => r.entity_id === e.id && it.splitBy.includes(r.type) && (r.status !== 'inactive' || has.has(r.id)))
      .map(r => ({ ...DM.regInfo(r), ...(r.status === 'inactive' ? { inactive: true } : {}), letter: letterOf(r, byId, od) }))
      .sort((a, b) => Number(!!a.inactive) - Number(!!b.inactive) || a.label.localeCompare(b.label));
    return [it.id, list];
  }));
  /** The registration an upload is for: required (one of the company's) once the item is kept per registration and one is recorded */
  const masterReg = (org, e, item, want, doc) => {
    if (!item.splitBy) { if (want) throw U.httpError(400, `${item.label} is not kept per registration`); return null; }
    const own = org.registrations.filter(r => r.entity_id === e.id && item.splitBy.includes(r.type));
    if (want) {
      const r = own.find(x => x.id === String(want));
      if (!r || (r.status === 'inactive' && !doc.uploads.some(u => u.item === item.id && u.reg_id === r.id))) throw U.httpError(400, `Choose one of the company's ${item.label} registrations recorded in Companies & GSTINs`);
      return DM.regInfo(r);
    }
    const active = own.filter(r => r.status !== 'inactive');
    if (active.length) throw U.httpError(400, `Choose the ${item.label} registration: ${active.map(r => DM.regInfo(r).label).join(', ')}`);
    return null;
  };
  /** The GSTINs of the company with the certificate attached to each in Companies & GSTINs ("fetch straight away") */
  const gstOf = (org, e, byId, od) => org.registrations.filter(r => r.entity_id === e.id && DM.GST_TYPES.includes(r.type))
    .sort((a, b) => Number(a.status === 'inactive') - Number(b.status === 'inactive') || String(a.state).localeCompare(String(b.state)) || String(a.number).localeCompare(String(b.number)))
    .map(r => {
      const f = r.documents?.gst_certificate ? byId.get(r.documents.gst_certificate) : null;
      return { id: r.id, type: r.type, type_label: CAT.REG_TYPES[r.type] || r.type, number: r.number, state: r.state, state_name: V.stateOf(r.state)?.name || r.state || '', inactive: r.status === 'inactive',
        certificate: f ? { file_id: f.id, name: f.original_name, size: f.size, by: f.uploaded_by, at: f.at, infected: f.scan?.status === 'infected', sha256: f.sha256, onedrive: placeOf(f, od) } : null };
    });
  const companiesFor = (org, actor) => S.visibleEntities(org, actor).map(e => ({ id: e.id, short_code: e.short_code, legal_name: e.legal_name, inactive: e.status === 'inactive' }))
    .sort((a, b) => Number(a.inactive) - Number(b.inactive) || String(a.short_code).localeCompare(String(b.short_code)));

  router.get('/docmgmt/master/meta', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { org } = await S.load(store, sp, ['org']);
    res.json({ companies: companiesFor(org, actor), items: DM.publicItems(DM.EMPTY()), can_upload: canUpload(actor), max_upload_mb: h.maxMb(req.c2.settings) });
  }));

  router.get('/docmgmt/master', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await companyOf(store, req, req.query.entity_id);
    const doc = await store.read(DM.KEY(sp, e.id), DM.EMPTY());
    const { files, org } = await S.load(store, sp, ['files', 'org']);
    const od = await h.oneDrive(sp);
    const byId = new Map(files.files.map(f => [f.id, f]));
    const uploads = doc.uploads.map(u => ({ ...u, onedrive: placeOf(byId.get(u.file_id), od) })).sort((a, b) => b.version - a.version || String(b.at).localeCompare(String(a.at)));
    const gst = gstOf(org, e, byId, od);
    const c = DM.counts(doc);
    const nGst = gst.filter(g => g.certificate && !g.certificate.infected).length;
    res.json({ entity: { id: e.id, short_code: e.short_code, legal_name: e.legal_name }, items: DM.publicItems(doc), uploads, regs: masterRegs(org, e, doc, byId, od), gst,
      counts: { ...c, gst: nGst, all: c.all + nGst }, onedrive: od });
  }));

  /** Upload to an item. Where a document already is, `mode` must be 'replace' (Replace Current Document) or 'version' (Add Updated Document) */
  router.post('/docmgmt/master/upload', gate(UPLOADERS), upload.single('file'), wrap(async (req, res) => {
    writer(req);
    const { sp, actor, settings } = req.c2;
    const b = req.body || {};
    const e = await companyOf(store, req, b.entity_id);
    const mode = ['replace', 'version'].includes(b.mode) ? b.mode : '';
    const pre = await store.read(DM.KEY(sp, e.id), DM.EMPTY());
    const item = DM.itemOf(pre, b.item);
    if (!item) throw U.httpError(400, 'Choose the document (an item of Company Master Documents)');
    if (item.fetched) throw U.httpError(400, 'GST certificates are read from Companies & GSTINs — attach the certificate to the GSTIN there');
    const { org } = await S.load(store, sp, ['org']);
    const reg = masterReg(org, e, item, b.reg, pre);
    // the question is asked before the file is stored (the screen asks it first; this is the server's guard)
    DM.checkChoice(pre, item, reg, mode);
    const prepared = await DOC.prepare(sp, req.file, { maxMb: h.maxMb(settings) });
    const label = `Company Master Documents › ${e.short_code} › ${item.no}. ${DM.labelOf(item, reg)}`;
    const out = await store.transaction(async t => {
      const { files } = await S.load(t, sp, ['files']);
      const doc = await t.get(DM.KEY(sp, e.id), DM.EMPTY());
      const f = AT.add(files, { prepared, entity_id: e.id, kind: item.kind, actor, sample: sp === 'demo', separate: true });
      const { upload: u, removed } = DM.add(doc, { item, reg, file: f, actor, mode });
      AT.addLink(f, { module: DM.MODULE, id: u.id });
      // Replace Current Document: the replaced upload's own file record goes as well (its OneDrive and vault copies: index.js purgeReplaced)
      let gone = null;
      if (removed) {
        const i = files.files.findIndex(x => x.id === removed.file_id);
        if (i >= 0 && (files.files[i].links || []).every(l => l.module === DM.MODULE && l.id === removed.id)) gone = files.files.splice(i, 1)[0];
      }
      S.set(t, sp, 'files', files);
      t.set(DM.KEY(sp, e.id), doc);
      await audit(t, req, { action: removed ? 'docmgmt_master_replaced' : 'docmgmt_master_uploaded', object_type: DM.MODULE, object_id: u.id, entity_id: e.id,
        ...(removed ? { before: { id: removed.id, version: removed.version, original_name: removed.original_name, size: removed.size, sha256: removed.sha256, uploaded_by: removed.by, uploaded_at: removed.at, file_id: removed.file_id } } : {}),
        summary: removed
          ? `${label}: ${DM.vLabel(u.version)} REPLACED — "${removed.original_name}" (uploaded by ${removed.by} on ${String(removed.at).slice(0, 10)}, sha256 ${String(removed.sha256).slice(0, 12)}…) deleted, "${prepared.original_name}" in its place (scan ${prepared.scan.status})`
          : `${label}: ${DM.vLabel(u.version)}${mode === 'version' ? ' (updated document)' : ''} — "${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { u, f, gone, counts: DM.counts(doc) };
    });
    h.autoCopyFiles(sp, [out.f.id]);                                    // copied to the company's OneDrive folder (live: when copying is on)
    if (out.gone && h.purgeReplaced) h.purgeReplaced(sp, out.gone, actor, label);
    res.json({ upload: out.u, counts: out.counts, replaced: !!out.gone });
  }));

  /** "+ Add Document": a document the thirteen do not cover — its name and its first file (Version 1.0), for this company */
  router.post('/docmgmt/master/add', gate(UPLOADERS), upload.single('file'), wrap(async (req, res) => {
    writer(req);
    const { sp, actor, settings } = req.c2;
    const b = req.body || {};
    const e = await companyOf(store, req, b.entity_id);
    DM.addItem(U.clone(await store.read(DM.KEY(sp, e.id), DM.EMPTY())), b.name, actor);    // the name is checked before the file is stored
    const prepared = await DOC.prepare(sp, req.file, { maxMb: h.maxMb(settings) });
    const out = await store.transaction(async t => {
      const { files } = await S.load(t, sp, ['files']);
      const doc = await t.get(DM.KEY(sp, e.id), DM.EMPTY());
      const item = DM.addItem(doc, b.name, actor);
      const f = AT.add(files, { prepared, entity_id: e.id, kind: item.kind, actor, sample: sp === 'demo', separate: true });
      const { upload: u } = DM.add(doc, { item, file: f, actor });
      AT.addLink(f, { module: DM.MODULE, id: u.id });
      S.set(t, sp, 'files', files);
      t.set(DM.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'docmgmt_master_added', object_type: DM.MODULE, object_id: u.id, entity_id: e.id, after: { item: item.id, name: item.label, no: item.no, folder: item.folder },
        summary: `Company Master Documents › ${e.short_code}: document ${item.no}. "${item.label}" added (folder ${item.folder}) — ${DM.vLabel(1)} "${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { item, u, f, counts: DM.counts(doc) };
    });
    h.autoCopyFiles(sp, [out.f.id]);
    res.json({ item: out.item, upload: out.u, counts: out.counts });
  }));

  router.post('/docmgmt/master/:id/withdraw', gate(UPLOADERS), wrap(async (req, res) => {
    writer(req);
    const { sp, actor } = req.c2;
    const e = await companyOf(store, req, req.body?.entity_id);
    const out = await store.transaction(async t => {
      const doc = await t.get(DM.KEY(sp, e.id), DM.EMPTY());
      const u = DM.withdraw(doc, String(req.params.id), req.body?.reason, actor);
      const it = DM.itemOf(doc, u.item);
      t.set(DM.KEY(sp, e.id), doc);
      await audit(t, req, { action: 'docmgmt_master_withdrawn', object_type: DM.MODULE, object_id: u.id, entity_id: e.id, reason: u.withdrawn.reason,
        summary: `Company Master Documents › ${e.short_code} › ${it ? `${it.no}. ${DM.labelOf(it, DM.regOf(u))}` : u.item}: ${DM.vLabel(u.version)} "${u.original_name}" withdrawn — ${u.withdrawn.reason}` });
      return { u, counts: DM.counts(doc) };
    });
    res.json({ upload: out.u, counts: out.counts });
  }));

  /** ZIP of the current versions (everything, one item, or one registration of an item) + the GST certificates from Companies & GSTINs */
  router.get('/docmgmt/master/bundle', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const e = await companyOf(store, req, req.query.entity_id);
    const doc = await store.read(DM.KEY(sp, e.id), DM.EMPTY());
    const scope = DM.checkScope(doc, req.query.scope);
    const { files, org } = await S.load(store, sp, ['files', 'org']);
    const byId = new Map(files.files.map(f => [f.id, f]));
    const now = u => { const r = u && u.reg_id ? org.registrations.find(x => x.id === u.reg_id) : null; return r ? DM.regInfo(r) : null; };
    const list = DM.bundle(doc, scope, now).map(x => ({ ...x, source: 'Company Master Documents' }));
    const gstItem = DM.itemOf(doc, 'gst');
    if (scope === 'all' || scope === 'gst') {
      for (const g of gstOf(org, e, byId, { ready: false })) {
        if (!g.certificate || g.certificate.infected) continue;
        const ext = (String(g.certificate.name).match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0];
        list.push({ upload: { original_name: g.certificate.name, by: g.certificate.by, at: g.certificate.at, size: g.certificate.size, sha256: g.certificate.sha256, scan: 'clean', version: null }, item: gstItem,
          reg: { label: `${g.state_name} (${g.number})${g.inactive ? ' — inactive' : ''}` }, path: `04_GST_Certificate/${EXP.safeName(`GST Certificate - ${g.state_name} (${g.number})`)}${ext}`, source: 'Companies & GSTINs' });
      }
    }
    const [sid, sreg] = scope === 'all' ? [] : scope.split('@');
    const sitem = sid ? DM.itemOf(doc, sid) : null;
    const sr = sreg ? now({ reg_id: sreg }) || DM.regOf(doc.uploads.find(u => u.reg_id === sreg)) || { label: sreg, token: sreg } : null;
    const what = scope === 'all' ? 'all documents' : DM.labelOf(sitem, sr);
    if (!list.length) throw U.httpError(404, `Nothing is uploaded under ${what} for ${e.short_code}`);
    const root = `${EXP.safeName(e.short_code || 'COMPANY').replace(/\s+/g, '_')}_Company_Master_Documents`;
    const name = `${root}${scope === 'all' ? '' : `_${DM.tokenOf(sitem, sr)}`}.zip`.replace(/[^A-Za-z0-9_.&-]/g, '_');
    await store.transaction(t => audit(t, req, { action: 'docmgmt_master_bundle', object_type: DM.MODULE, object_id: `${e.id}:${scope}`, entity_id: e.id,
      summary: `Company Master Documents › ${e.short_code} — ${what}: bundle of ${list.length} file(s) downloaded` }));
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
        rows.push({ ...x, path: buf ? x.path : u.scan === 'infected' ? '(left out: failed the malware scan)' : '(missing from storage — restore it from the backup)' });
      }
      const cols = [['Document', r => `${r.item.no}. ${r.item.label}`], ['Registration', r => (r.reg ? r.reg.label : '')], ['Version', r => (r.upload.version ? DM.vLabel(r.upload.version) : '')], ['From', r => r.source],
        ['File in this bundle', r => r.path], ['Original file name', r => r.upload.original_name], ['Uploaded by', r => r.upload.by], ['Uploaded at', r => r.upload.at], ['Bytes', r => r.upload.size],
        ['SHA-256', r => r.upload.sha256], ['Malware scan', r => r.upload.scan]].map(([l, get]) => ({ label: l, get }));
      const context = { Company: `${e.short_code} — ${e.legal_name}`, Category: 'Company Master Documents', Bundle: what, 'Versions': 'Current version of each document only', Files: rows.filter(r => !/^\(/.test(r.path)).length, Downloaded: `${U.todayIST()} by ${req.c2.actor.name}` };
      await put(z.entry(`${root}/00_Index.csv`, EXP.csv(cols, rows, context)));
      res.end(z.finish());
    } catch (err) {
      console.error('[compliance2] master bundle:', err.message);
      res.destroy(err);
    }
  }));
}

module.exports = { mount };
