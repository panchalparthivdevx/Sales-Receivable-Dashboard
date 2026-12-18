/**
 * Documents Management: one engine for every category that keeps documents by company and financial year (18 Dec 2026 — made
 * from the Financial Statements logic of 12 Dec when Payroll was asked for; lib/docFinancials.js and lib/docPayroll.js define a
 * set each: its tree of upload options, its store, its OneDrive category folder).
 *
 * The tree: nodes { id, label, folder?, token, no?, kind?, titled?, skipToken?, children? }. A node without children is a SLOT (files
 * are uploaded there, any number). A node with a folder has a folder in OneDrive and in the ZIP; a slot without one (Payroll's
 * "ECR Copy", "Challan Copy" …) keeps its files in its parent's folder, its label in front of the file's name. `kind` (nearest one up
 * the tree) = the evidence-file kind (lib/attachments.js KINDS). `titled` = the user types a file name for each document ("+ Add
 * Document"). `skipToken` = left out of file-name tokens when something below it is named (Financial Statements' "Other Supporting
 * Documents", Payroll's "Compliance").
 *
 * Store (space-prefixed, one per company): <sp>_<keyPrefix>_<entity id> = { uploads: [{ id, fy, slot, file_id, original_name, size,
 *   mime, sha256, scan, title?, by, by_id, at, status 'active' | 'withdrawn', withdrawn: { by, by_id, at, reason } }] }
 * Nothing is deleted: a wrong file is WITHDRAWN with a reason — it stays listed (greyed) and in the vault and OneDrive, and is left
 * out of counts and download bundles.
 */

'use strict';

const U = require('./util');

const FIRST_FY = '2015-16';

/** Financial years offered: the current one (IST) back to FY 2015-16 */
function fyList(today = U.todayIST()) {
  const out = [];
  for (let fy = U.fyOf(today); U.fyStartYear(fy) >= U.fyStartYear(FIRST_FY); ) { out.push(fy); const s = U.fyStartYear(fy) - 1; fy = `${s}-${String((s + 1) % 100).padStart(2, '0')}`; }
  return out;
}
function checkFy(fy, today) {
  if (!U.validFy(fy)) throw U.httpError(400, 'Choose the financial year');
  if (!fyList(today).includes(fy)) throw U.httpError(400, `FY ${fy} is outside the years offered (FY ${FIRST_FY} to the current year)`);
  return fy;
}

/** The typed file name: 2–120 characters, control characters dropped, spaces tidied (it names the file in OneDrive and the ZIP) */
function cleanTitle(raw) {
  const t = String(raw === undefined || raw === null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length < 2) throw U.httpError(400, 'Type the file name (at least 2 characters)');
  if (t.length > 120) throw U.httpError(400, 'A file name can be at most 120 characters');
  return t;
}

const extOf = name => (String(name || '').match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0];
const fileSafe = s => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');

/**
 * def: { id ('fs' | 'payroll'), name ('Financial Statements'), keyPrefix ('docfs'), module (attachments link module, 'fs_doc'),
 *        catCode (lib/folders.js CATS code of its FY folder), uidPrefix, zipName, tree, legacy? (old slot id → current), pick? (screen:
 *        choose one top-level node — Payroll's month — before its options show) }
 */
function create(def) {
  const { tree: TREE } = def;
  const legacy = def.legacy || (id => String(id || ''));
  const KEY = (sp, entityId) => `${sp}_${def.keyPrefix}_${entityId}`;
  const EMPTY = () => ({ uploads: [] });

  // id → { node, chain (top … node) }
  const NODES = new Map();
  (function index(list, up) { for (const n of list) { const chain = [...up, n]; NODES.set(n.id, { node: n, chain }); if (n.children) index(n.children, chain); } })(TREE, []);
  const isSlot = id => !!(NODES.get(String(id)) && !NODES.get(String(id)).node.children);
  const SLOTS = [...NODES.keys()].filter(isSlot);
  const look = id => NODES.get(legacy(id));
  /** Does the option ask for a file name? */
  const titled = id => !!look(id)?.node.titled;

  /** The folders from the set's category folder down to the slot's (a slot without a folder of its own: its parent's) */
  const chain = id => (look(id)?.chain || []).filter(n => n.folder).map(n => ({ id: n.id, label: n.label, folder: n.folder }));
  /** "Financials › Q-2 & H-1 Financials › Standalone Financials", "April › Compliance › Provident Fund › ECR Copy" */
  const labelOf = id => (look(id)?.chain || []).map(n => n.label).join(' › ');
  /** Short token for file names: "Financials-Q2-H1-Standalone", "AuditorDocs-Q1", "Apr-PF-ECR" */
  const tokenOf = id => { const c = look(id)?.chain || []; return c.filter((n, i) => !(n.skipToken && i < c.length - 1)).map(n => n.token).join('-'); };
  /** The evidence-file kind (lib/attachments.js KINDS) of a slot: the nearest one up the tree */
  const kindOf = id => [...(look(id)?.chain || [])].reverse().find(n => n.kind)?.kind || 'other';

  function checkSlot(slot) {
    if (!isSlot(slot)) throw U.httpError(400, `Choose where the file goes (an upload option of ${def.name})`);
    return String(slot);
  }
  /** The file name an option needs ("+ Add Document") — checked before the file is stored; '' where none is asked */
  const titleFor = (slot, raw) => (titled(slot) ? cleanTitle(raw) : '');

  /** Records an upload whose file is already stored (attachments.add). The same file twice in one slot is refused. */
  function add(doc, { fy, slot, file, actor, title = '' }) {
    doc.uploads = Array.isArray(doc.uploads) ? doc.uploads : [];
    const same = doc.uploads.find(u => u.status === 'active' && u.fy === fy && legacy(u.slot) === slot && u.sha256 === file.sha256);
    if (same) throw U.httpError(409, `This exact file is already uploaded here (${same.title || same.original_name}, by ${same.by})`);
    const u = { id: U.uid(def.uidPrefix), fy, slot, file_id: file.id, original_name: file.original_name, size: file.size, mime: file.mime, sha256: file.sha256, scan: file.scan?.status || '',
      ...(title ? { title } : {}), by: actor.name, by_id: actor.id, at: U.nowIso(), status: 'active' };
    doc.uploads.push(u);
    return u;
  }

  /** Withdraws an upload (kept, greyed, left out of bundles) — a reason is required */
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

  const inScope = (raw, scope) => { const slot = legacy(raw); return !scope || scope === 'all' || slot === scope || slot.startsWith(`${scope}.`); };
  function checkScope(scope) {
    if (!scope || scope === 'all') return 'all';
    if (!NODES.has(String(scope))) throw U.httpError(400, 'Unknown download choice');
    return String(scope);
  }

  /** Active uploads per node (a node counts the uploads of everything below it) and in total, for one year */
  function counts(doc, fy) {
    const out = { all: 0 };
    for (const u of doc.uploads || []) {
      if (u.fy !== fy || u.status !== 'active') continue;
      out.all += 1;
      for (const n of look(u.slot)?.chain || []) out[n.id] = (out[n.id] || 0) + 1;
    }
    return out;
  }

  /** The name a file gets in the bundle: the typed name (+ the file's extension) or the uploaded name; a slot without a folder of its
   *  own puts its label in front ("ECR Copy - ecr.txt") */
  function nameIn(u) {
    const raw = u.title ? (u.title.toLowerCase().endsWith(extOf(u.original_name).toLowerCase()) ? u.title : `${u.title}${extOf(u.original_name)}`) : u.original_name;
    const node = look(u.slot)?.node;
    const name = fileSafe(raw) || 'file';
    return node && !node.folder ? fileSafe(`${node.label} - ${name}`) : name;
  }

  /**
   * The files of a download bundle, in screen order: [{ upload, path: 'folder/…/name.ext' }] (active uploads only; names made unique
   * inside each folder; the folders are those of OneDrive).
   */
  function bundle(doc, fy, scope) {
    const order = new Map(SLOTS.map((s, i) => [s, i]));
    const list = (doc.uploads || []).filter(u => u.fy === fy && u.status === 'active' && inScope(u.slot, scope))
      .sort((a, b) => order.get(legacy(a.slot)) - order.get(legacy(b.slot)) || String(a.at).localeCompare(String(b.at)));
    const used = new Set();
    return list.map(u => {
      const dir = chain(u.slot).map(n => n.folder).join('/');
      const clean = nameIn(u);
      const m = clean.match(/^(.*?)(\.[A-Za-z0-9]{1,6})?$/);
      let name = clean, i = 1;
      while (used.has(`${dir}/${name}`.toLowerCase())) name = `${m[1]} (${++i})${m[2] || ''}`;
      used.add(`${dir}/${name}`.toLowerCase());
      return { upload: u, path: `${dir}/${name}` };
    });
  }

  /** The tree for the screen (no internal fields) */
  const publicTree = (list = TREE) => list.map(n => ({ id: n.id, no: n.no, label: n.label, folder: n.folder, ...(n.titled ? { titled: true } : {}), ...(n.children ? { children: publicTree(n.children) } : {}) }));

  return {
    id: def.id, name: def.name, module: def.module, catCode: def.catCode, zipName: def.zipName, pick: def.pick || null,
    KEY, EMPTY, TREE, SLOTS, FIRST_FY, isSlot, legacy, titled, cleanTitle, titleFor, chain, labelOf, tokenOf, kindOf, fyList, checkFy, checkSlot, checkScope,
    add, withdraw, counts, bundle, nameIn, inScope, publicTree,
  };
}

module.exports = { create, FIRST_FY, fyList, checkFy, cleanTitle };
