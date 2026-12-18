/**
 * Documents Management → 1. Company Master Documents (18 Dec 2026, at the user's request — the first category, the others follow it).
 * For one company (no financial year: these documents belong to the company), one document per item:
 *
 *    1 Certificate of Incorporation (COI)   2 Permanent Account No. (PAN)   3 MOA & AOA
 *    4 GST Certificate — not uploaded here: "fetch straight away from Companies & GSTINs" (each GSTIN's certificate, read from there)
 *    5 TAN   6 IEC Code   7 LEI   8 LUT   9 Provident Fund   10 ESIC   11 Professional Tax   12 Shop & Establishment   13 MSME
 *    14, 15 … documents added later ("+ Add Document": a name and the file — for this company)
 *
 * An item that matches a registration type of Companies & GSTINs (TAN, IEC, PF, ESIC, PT, Shops & Establishment) is kept PER
 * REGISTRATION once the company has one recorded (two PF codes = two documents, each with its own versions) — same idea as Payroll's
 * Provident Fund per PF code. None recorded: one document for the company as a whole.
 *
 * VERSIONS. Uploading where a document already is asks (the user's words) "want to replace the current document or to add updated
 * document?":
 *   • "Add Updated Document" — the new file is the next version (Version 2.0, 3.0 …); the earlier ones stay (older versions, vault,
 *     OneDrive);
 *   • "Replace Current Document" — the current file is DELETED (record, vault copy when nothing else uses the same content, its
 *     OneDrive copy — OneDrive keeps it in its recycle bin) and the new file takes its version number. This is the one place in the
 *     module where a file is deleted (the user asked for it on 18 Dec 2026; elsewhere the 3 Dec rule "nothing is deleted" stands);
 *     the audit trail keeps what was deleted, by whom and when.
 * A wrong file can still be WITHDRAWN (with a reason): kept, greyed; the version before it becomes current again.
 *
 * Store (space-prefixed, one per company): <sp>_docmaster_<entity id> = {
 *   uploads: [{ id, item, version, file_id, original_name, size, mime, sha256, scan, reg_id?, reg_number?, reg_label?, reg_folder?,
 *              reg_token?, replaced?: { name, by, at }, by, by_id, at, status 'active' | 'withdrawn', withdrawn? }],
 *   added: [{ id, name, by, by_id, at }] }
 *
 * OneDrive (lib/folders.js): <Company> / 00_Company_Documents / 04_Company_Master_Documents / 01_Certificate_of_Incorporation …
 * 13_MSME [/ <registration>] / <SC>_<item>_Version-2.0_<name>_<id>.pdf — the item folders (and one per registration) made up front;
 * an added document's folder (14_<Name> …) when it is added. GST certificates stay where Companies & GSTINs files them
 * (00_Company_Documents / 01_Registrations / GST_<State>_<GSTIN>).
 */

'use strict';

const U = require('./util');
const V = require('./validate');
const DS = require('./docSet');

const KEY = (sp, entityId) => `${sp}_docmaster_${entityId}`;
const EMPTY = () => ({ uploads: [], added: [] });
const MODULE = 'cm_doc';
const MAX_ADDED = 40;

// [id, label, folder, token, registration types it is kept by]
const ITEMS = [
  ['coi', 'Certificate of Incorporation (COI)', '01_Certificate_of_Incorporation', 'COI'],
  ['pan', 'Permanent Account No. (PAN)', '02_PAN', 'PAN'],
  ['moa_aoa', 'MOA & AOA', '03_MOA_and_AOA', 'MOA-AOA'],
  ['gst', 'GST Certificate', null, 'GST'],
  ['tan', 'TAN', '05_TAN', 'TAN', ['TAN']],
  ['iec', 'IEC Code', '06_IEC_Code', 'IEC', ['IEC']],
  ['lei', 'LEI', '07_LEI', 'LEI'],
  ['lut', 'LUT', '08_LUT', 'LUT'],
  ['pf', 'Provident Fund', '09_Provident_Fund', 'PF', ['PF']],
  ['esic', 'ESIC', '10_ESIC', 'ESIC', ['ESIC']],
  ['pt', 'Professional Tax', '11_Professional_Tax', 'PT', ['PT_PTRC', 'PT_PTEC']],
  ['shops', 'Shop & Establishment', '12_Shop_and_Establishment', 'ShopEst', ['SHOPS_EST']],
  ['msme', 'MSME', '13_MSME', 'MSME'],
].map(([id, label, folder, token, splitBy], i) => ({ id, no: i + 1, label, folder, token, kind: `cm_${id}`, ...(splitBy ? { splitBy } : {}), ...(id === 'gst' ? { fetched: true } : {}) }));
const FIXED = ITEMS.length;
const GST_TYPES = ['GST_REGULAR', 'GST_COMPOSITION', 'GST_ISD', 'GST_TDS', 'GST_TCS', 'GST_NRTP', 'GST_OIDAR', 'GST_CASUAL'];
/** The certificate / letter a registration keeps in Companies & GSTINs (lib/org.js DOC_SLOTS) */
const LETTER = { TAN: ['tan_letter', 'TAN letter'], PF: ['pf_letter', 'PF letter'], ESIC: ['esic_letter', 'ESIC letter'], PT_PTRC: ['prc_letter', 'PRC letter'], PT_PTEC: ['pec_letter', 'PEC letter'] };
const PT_KIND = { PT_PTRC: 'PTRC', PT_PTEC: 'PTEC' };

const fileSafe = s => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
const compact = s => String(s || '').replace(/[^A-Za-z0-9]/g, '');
const extOf = name => (String(name || '').match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0];
const vLabel = v => `Version ${v}.0`;

/** Every item of a company in screen order: the thirteen, then the ones added for it (14, 15 …) */
function items(doc) {
  const added = ((doc && doc.added) || []).map((a, i) => {
    const no = FIXED + i + 1;
    return { id: a.id, no, label: a.name, folder: `${no}_${fileSafe(a.name).replace(/\s+/g, '_')}`, token: compact(a.name).slice(0, 30) || 'Document', kind: 'cm_other', added: true, by: a.by, at: a.at };
  });
  return [...ITEMS, ...added];
}
const itemOf = (doc, id) => items(doc).find(x => x.id === String(id || '')) || null;

/** A registration as an item shows it: { id, type, number, label, folder, token } — PF "Ahmedabad (GJAHD…)", PT "Maharashtra · PTRC (…)" */
function regInfo(r) {
  if (PT_KIND[r.type]) {
    const st = V.stateOf(r.state)?.name || r.state || '';
    return { id: r.id, type: r.type, number: r.number || '', label: `${st} · ${PT_KIND[r.type]} (${r.number})`, folder: fileSafe(`${st}_${PT_KIND[r.type]}_${r.number}`).replace(/\s+/g, '_'), token: `${PT_KIND[r.type]}-${r.state || ''}` };
  }
  return { ...DS.regInfo(r), type: r.type };
}
/** An upload's registration (its snapshot), or null */
const regOf = u => (u && u.reg_id ? { id: u.reg_id, number: u.reg_number || '', label: u.reg_label || u.reg_number || u.reg_id, folder: u.reg_folder || u.reg_number || u.reg_id, token: u.reg_token || u.reg_number || '' } : null);

/** "Provident Fund › Ahmedabad (GJAHD…)", "MOA & AOA" */
const labelOf = (item, reg) => `${item.label}${reg ? ` › ${reg.label}` : ''}`;
/** File-name token: "PF-Ahmedabad", "COI" */
const tokenOf = (item, reg) => [item.token, reg && reg.token ? compact(reg.token) || reg.token : ''].filter(Boolean).join('-');

/** A name for "+ Add Document": 2–60 characters of letters, digits, spaces and & ( ) - . , ' (it names a OneDrive folder too) */
function cleanName(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length < 2) throw U.httpError(400, 'Type the document name (at least 2 characters)');
  if (s.length > 60) throw U.httpError(400, 'A document name can be at most 60 characters');
  if (!/^[\p{L}\p{N} &()\-.,']+$/u.test(s)) throw U.httpError(400, 'Use letters, numbers, spaces and & ( ) - . , \' only');
  return s;
}
/** Adds a document item for the company ("+ Add Document"); the name of an item already there (any case) is refused */
function addItem(doc, rawName, actor) {
  const name = cleanName(rawName);
  const clash = items(doc).find(x => x.label.toLowerCase() === name.toLowerCase());
  if (clash) throw U.httpError(409, `"${clash.label}" is already item ${clash.no} — upload there`);
  doc.added = Array.isArray(doc.added) ? doc.added : [];
  if (doc.added.length >= MAX_ADDED) throw U.httpError(400, `At most ${MAX_ADDED} documents can be added for a company`);
  const a = { id: U.uid('cmx_'), name, by: actor.name, by_id: actor.id, at: U.nowIso() };
  doc.added.push(a);
  return itemOf(doc, a.id);
}

/** The uploads of one place (item + registration), newest version first */
const versionsOf = (doc, itemId, regId = '') => (doc.uploads || []).filter(u => u.item === itemId && (u.reg_id || '') === (regId || '')).sort((a, b) => b.version - a.version || String(b.at).localeCompare(String(a.at)));
/** The current document of a place: the active upload with the highest version, or null */
const currentOf = (doc, itemId, regId = '') => versionsOf(doc, itemId, regId).find(u => u.status === 'active') || null;

/** Where a current document is and no choice was made: the question ("Replace Current Document" or "Add Updated Document") as a 409 */
function checkChoice(doc, item, reg, mode) {
  const cur = currentOf(doc, item.id, reg ? reg.id : '');
  if (cur && !['replace', 'version'].includes(mode)) {
    throw U.httpError(409, `${labelOf(item, reg)} already has a document (${cur.original_name}, ${vLabel(cur.version)}) — choose "Replace Current Document" or "Add Updated Document"`, { ask: true, current: { id: cur.id, version: cur.version, original_name: cur.original_name, by: cur.by, at: cur.at } });
  }
  return cur;
}

/**
 * Records an upload whose file is already stored (attachments.add). Where a current document is, `mode` must say what to do:
 * 'version' (Add Updated Document → next version) or 'replace' (Replace Current Document → the current upload is taken out of the
 * store and returned as `removed`, the new one takes its version number). The same content as the current document is refused.
 * → { upload, removed }
 */
function add(doc, { item, reg = null, file, actor, mode = '' }) {
  doc.uploads = Array.isArray(doc.uploads) ? doc.uploads : [];
  const regId = reg ? reg.id : '';
  const cur = currentOf(doc, item.id, regId);
  if (cur && cur.sha256 === file.sha256) throw U.httpError(409, `This exact file is already the current document (${vLabel(cur.version)}, uploaded by ${cur.by})`);
  checkChoice(doc, item, reg, mode);
  let version;
  let removed = null;
  if (cur && mode === 'replace') {
    version = cur.version;
    removed = cur;
    doc.uploads = doc.uploads.filter(x => x.id !== cur.id);
  } else version = versionsOf(doc, item.id, regId).reduce((m, u) => Math.max(m, u.version || 0), 0) + 1;
  const u = { id: U.uid('CMU-'), item: item.id, version, file_id: file.id, original_name: file.original_name, size: file.size, mime: file.mime, sha256: file.sha256, scan: file.scan?.status || '',
    ...(reg ? { reg_id: reg.id, reg_number: reg.number, reg_label: reg.label, reg_folder: reg.folder, reg_token: reg.token } : {}),
    ...(removed ? { replaced: { name: removed.original_name, by: removed.by, at: removed.at } } : {}),
    by: actor.name, by_id: actor.id, at: U.nowIso(), status: 'active' };
  doc.uploads.push(u);
  return { upload: u, removed };
}

/** Withdraws an upload (kept, greyed, left out of bundles; the version before it is current again) — a reason is required */
function withdraw(doc, id, reason, actor) {
  const u = (doc.uploads || []).find(x => x.id === id);
  if (!u) throw U.httpError(404, 'Upload not found');
  if (u.status !== 'active') throw U.httpError(400, 'Already withdrawn');
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (why.length < 5) throw U.httpError(400, 'Give the reason (at least 5 characters)');
  u.status = 'withdrawn';
  u.withdrawn = { by: actor.name, by_id: actor.id, at: U.nowIso(), reason: why.slice(0, 500) };
  return u;
}

/** Current documents: per item, per "<item>@<registration id>", and in all ({ all, coi: 1, pf: 2, 'pf@R-…': 1 }) */
function counts(doc) {
  const out = { all: 0 };
  const seen = new Set();
  for (const u of doc.uploads || []) {
    const k = `${u.item}@${u.reg_id || ''}`;
    if (u.status !== 'active' || seen.has(k)) continue;
    seen.add(k);
    out.all += 1;
    out[u.item] = (out[u.item] || 0) + 1;
    if (u.reg_id) out[`${u.item}@${u.reg_id}`] = 1;
  }
  return out;
}

/** A download choice: 'all', an item id, "<item>@<registration id>", or 'gst' */
function checkScope(doc, scope) {
  if (!scope || scope === 'all') return 'all';
  const [id, reg, extra] = String(scope).split('@');
  const it = itemOf(doc, id);
  if (!it || extra !== undefined) throw U.httpError(400, 'Unknown download choice');
  if (reg !== undefined && (!it.splitBy || !/^[A-Za-z0-9_-]{1,40}$/.test(reg))) throw U.httpError(400, 'Unknown download choice');
  return String(scope);
}

/**
 * The files of a download bundle (current versions only), in item order: [{ upload, item, reg, path }] — folders as in OneDrive,
 * each file named after its item: "Provident Fund - Ahmedabad (GJAHD…) - Version 2.0.pdf". regNow(u): the registration as recorded
 * today, else the upload's snapshot.
 */
function bundle(doc, scope, regNow = () => null) {
  const all = items(doc);
  const order = new Map(all.map((x, i) => [x.id, i]));
  const [sid, sreg] = scope === 'all' ? [] : String(scope).split('@');
  const out = [];
  const seen = new Set();
  const list = (doc.uploads || []).filter(u => u.status === 'active' && (!sid || u.item === sid) && (!sreg || u.reg_id === sreg))
    .sort((a, b) => order.get(a.item) - order.get(b.item) || String(a.reg_folder || '').localeCompare(String(b.reg_folder || '')) || b.version - a.version);
  for (const u of list) {
    const k = `${u.item}@${u.reg_id || ''}`;
    if (seen.has(k) || !order.has(u.item)) continue;                    // the highest active version of each place only
    seen.add(k);
    const it = all[order.get(u.item)];
    const reg = u.reg_id ? regNow(u) || regOf(u) : null;
    const name = fileSafe(`${it.label}${reg ? ` - ${reg.label}` : ''} - ${vLabel(u.version)}${extOf(u.original_name)}`);
    out.push({ upload: u, item: it, reg, path: [it.folder, reg ? reg.folder : null, name].filter(Boolean).join('/') });
  }
  return out;
}

const publicItems = doc => items(doc).map(x => ({ id: x.id, no: x.no, label: x.label, folder: x.folder, ...(x.splitBy ? { split_by: x.splitBy } : {}), ...(x.fetched ? { fetched: true } : {}), ...(x.added ? { added: true, by: x.by, at: x.at } : {}) }));

module.exports = { KEY, EMPTY, MODULE, MAX_ADDED, ITEMS, FIXED, GST_TYPES, LETTER, items, itemOf, regInfo, regOf, labelOf, tokenOf, vLabel, cleanName, addItem, versionsOf, currentOf, checkChoice, add, withdraw, counts, checkScope, bundle, publicItems };
