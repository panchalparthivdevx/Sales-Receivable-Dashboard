/**
 * Notice Management → documents of a notice (section 17 of the user's brief, 22 Dec 2026).
 *
 * Store <sp>_nm_docs = { docs: [{ id, notice_id, entity_id, notice_no, category (d01 … d14), name, date, remarks, link: { kind, id } | null,
 *   share_consultant, source ('upload' | 'linked'), created_*, versions: [{ v, file_id, sha256, original_name, size, mime, type, scan, by, by_id, at, remarks }],
 *   history: [{ at, by, action, note }] }] }
 * The file itself is a record of <sp>_files (lib/attachments.js; kind 'nm_doc', link { module: 'nm_doc', id: '<doc id>@<v>' }), stored once and
 * encrypted. "Link existing document" points a notice document at a file already kept elsewhere in the module (no second copy).
 *
 * OneDrive (made when the notice is added, then each file copied in):
 *   <Company> / Notice_Management / <Department> / FY <year of the Notice ID> / <Notice ID> / 01_Original_Notice … 14_Closure_Documents
 * Folder keys come from ids (company, department, year, notice, category) — names are only labels.
 */

'use strict';

const U = require('./util');
const NM = require('./noticeMasters');

const MODULE = 'nm_doc';
const KIND = 'nm_doc';
const ALLOWED = ['pdf', 'xlsx', 'xls', 'docx', 'doc', 'jpeg', 'png', 'csv', 'zip', 'txt'];
const MAX_DOCS = 50000;
const vLabel = v => `V${v}.0`;
const LINK_KINDS = ['reply', 'extension', 'hearing', 'order', 'appeal', 'payment', 'comment', 'task', 'closure'];
const fsName = s => String(s || '').replace(/[^\p{L}\p{N}&()\-.,' ]/gu, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || '_';

/** The category folder name: 01_Original_Notice … (the number is the category's place in the master) */
function categoryFolder(settings, id) {
  const all = [...settings.masters.doc_categories].sort((a, b) => (a.order || 0) - (b.order || 0));
  const i = all.findIndex(c => c.id === id);
  return i < 0 ? '00_Other' : `${String(i + 1).padStart(2, '0')}_${fsName(all[i].name)}`;
}
/** The department folder: GST, Income_Tax … ; "Other" with its category: Other_-_Professional_Tax */
function deptFolder(settings, n) {
  const d = NM.byId(settings.masters.departments, n.dept_id);
  const s = n.subdept_id ? NM.byId(settings.masters.subdepts, n.subdept_id) : null;
  if (n.dept_id === 'other' && s) return { key: `other-${s.id}`, name: fsName(`Other - ${s.name}`) };
  return { key: n.dept_id, name: fsName(d ? d.name : n.dept_id) };
}
const noticeFy = n => { const m = /(\d{4}-\d{2})/.exec(String(n.notice_no || '')); return m ? m[1] : U.fyOf(n.received_date || String(n.created_at).slice(0, 10)); };
const noticeFolder = n => fsName(String(n.notice_no || n.id).replace(/\//g, '-'));

/** Folder keys of a notice (parents first): what lib/folders.js plans and routeFile uses */
function chainOf(settings, n, categoryId) {
  const E = `E:${n.entity_id}`;
  const NMK = `${E}|NM`;
  const d = deptFolder(settings, n);
  const D = `${NMK}|ND:${d.key}`;
  const F = `${D}|NF:${noticeFy(n)}`;
  const X = `${F}|NN:${n.id}`;
  const chain = [{ key: NMK, parent: E, name: 'Notice_Management' }, { key: D, parent: NMK, name: d.name }, { key: F, parent: D, name: `FY ${noticeFy(n)}` }, { key: X, parent: F, name: noticeFolder(n) }];
  if (categoryId) chain.push({ key: `${X}|NS:${categoryId}`, parent: X, name: categoryFolder(settings, categoryId) });
  return chain;
}
/** Every notice's folders (all 14 categories) for the folder plan — deleted notices left out */
function folderSpecs(noticesDoc, settings) {
  const out = [];
  for (const n of (noticesDoc && noticesDoc.notices) || []) {
    if (n.deleted) continue;
    const base = chainOf(settings, n, null);
    const subs = NM.active(settings.masters.doc_categories).map(c => ({ key: `${base[3].key}|NS:${c.id}`, parent: base[3].key, name: categoryFolder(settings, c.id) }));
    out.push({ entity_id: n.entity_id, nodes: [...base, ...subs] });
  }
  return out;
}

function versionOf(f, actor, remarks) {
  return { file_id: f.id, sha256: f.sha256, original_name: f.original_name, size: f.size, mime: f.mime, type: f.type, scan: (f.scan && f.scan.status) || '', by: actor.name, by_id: NM.meId(actor), at: U.nowIso(), remarks: remarks || '' };
}
function cleanMeta(b, settings) {
  const errors = {};
  const category = String(b.category || '');
  if (!NM.byId(settings.masters.doc_categories, category)) errors.category = 'Choose the document category (folder)';
  const name = String(b.name || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
  const date = b.date ? String(b.date).slice(0, 10) : '';
  if (date && !U.isDate(date)) errors.date = 'Document Date must be a date';
  const link = b.link_kind && LINK_KINDS.includes(b.link_kind) && b.link_id ? { kind: b.link_kind, id: String(b.link_id).slice(0, 40) } : null;
  if (Object.keys(errors).length) throw U.httpError(400, Object.values(errors).join('; '), { errors });
  return { category, name, date, link, remarks: String(b.remarks || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 500), share_consultant: b.share_consultant === true || b.share_consultant === 'true' };
}
function addDoc(store, { n, meta, file, actor, source = 'upload', consultant }) {
  store.docs = Array.isArray(store.docs) ? store.docs : [];
  if (store.docs.length >= MAX_DOCS) throw U.httpError(400, 'Too many documents');
  const at = U.nowIso();
  const d = { id: U.uid('ND'), notice_id: n.id, entity_id: n.entity_id, notice_no: n.notice_no, category: meta.category, name: meta.name || file.original_name, date: meta.date, remarks: meta.remarks, link: meta.link,
    share_consultant: consultant ? true : meta.share_consultant, source, created_by: actor.name, created_by_id: NM.meId(actor), created_at: at, versions: [{ v: 1, ...versionOf(file, actor, meta.remarks) }], history: [] };
  d.history.push({ at, by: actor.name, action: source === 'linked' ? 'linked' : 'uploaded', note: `${vLabel(1)}: ${file.original_name}${source === 'linked' ? ' (an existing file — not stored twice)' : ''}` });
  store.docs.push(d);
  return d;
}
function addVersion(d, { file, actor, remarks }) {
  const cur = d.versions[d.versions.length - 1];
  if (cur && cur.sha256 === file.sha256) throw U.httpError(409, `This is the same file as the current version (${vLabel(cur.v)})`);
  const v = { v: d.versions.length + 1, ...versionOf(file, actor, remarks) };
  d.versions.push(v);
  d.history.push({ at: v.at, by: actor.name, action: 'version', note: `${vLabel(v.v)}: ${file.original_name}${remarks ? ` — ${remarks}` : ''}` });
  return v;
}
const ext = name => (String(name || '').match(/\.([A-Za-z0-9]{1,6})$/) || [null, ''])[1].toLowerCase();
const fileType = v => v.type || ext(v.original_name);
function placeOf(f, od) {
  const r = f && f.remote;
  if (r && r.status === 'uploaded') return { status: 'in_onedrive', web_url: r.web_url || '', path: r.path || '' };
  if (r && r.status === 'simulated') return { status: 'simulated', web_url: '', path: r.path || '' };
  if (r && r.status === 'failed') return { status: 'failed', reason: r.error || '' };
  if (r && r.status === 'unrouted') return { status: 'unrouted', reason: r.reason || '' };
  if (!od || !od.ready) return { status: 'not_connected', reason: od && od.connected ? 'Choose the OneDrive folder in Document Folders' : 'OneDrive is not connected yet (Document Folders) — kept in the encrypted vault' };
  return { status: 'waiting', reason: (r && r.reason) || 'Not copied yet' };
}
function view(d, { settings, filesById, od }) {
  const vs = d.versions.map(v => ({ ...v, label: vLabel(v.v), onedrive: placeOf(filesById.get(v.file_id), od), infected: v.scan === 'infected', previewable: ['pdf', 'png', 'jpeg'].includes(fileType(v)) }));
  const cur = vs[vs.length - 1];
  return { id: d.id, notice_id: d.notice_id, entity_id: d.entity_id, notice_no: d.notice_no, category: d.category, category_name: NM.nameOf(settings.masters.doc_categories, d.category, 'Other'),
    folder: categoryFolder(settings, d.category), name: d.name, date: d.date, remarks: d.remarks, link: d.link, share_consultant: !!d.share_consultant, source: d.source,
    created_by: d.created_by, created_by_id: d.created_by_id, created_at: d.created_at, version: cur.v, version_label: cur.label, current: cur, versions: vs, history: d.history || [] };
}
/** For the documents index / OneDrive copy: what a file linked '<doc id>@<v>' belongs to */
function lookupIn({ docs, notices, settings }, linkId) {
  const [id, vs] = String(linkId).split('@');
  const d = ((docs && docs.docs) || []).find(x => x.id === id);
  if (!d) return null;
  const n = ((notices && notices.notices) || []).find(x => x.id === d.notice_id);
  const v = d.versions.find(x => x.v === Number(vs)) || d.versions[d.versions.length - 1];
  const cat = NM.nameOf(settings.masters.doc_categories, d.category, 'Document');
  return {
    record: { doc_id: d.id, v: v.v, notice_id: d.notice_id, notice_no: d.notice_no, category: d.category, category_name: cat, name: d.name, fy: n ? noticeFy(n) : '',
      chain: n ? chainOf(settings, n, d.category) : null },
    label: `Notice Management · ${d.notice_no} · ${cat} · ${d.name} · ${vLabel(v.v)}${n ? '' : ' (notice deleted)'}`, period: d.notice_no,
  };
}

module.exports = { MODULE, KIND, ALLOWED, LINK_KINDS, vLabel, fsName, categoryFolder, deptFolder, noticeFy, noticeFolder, chainOf, folderSpecs, cleanMeta, addDoc, addVersion, fileType, placeOf, view, lookupIn };
