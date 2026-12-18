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
 * Documents", Payroll's "Compliance"). `splitBy` = a registration type (Payroll's Provident Fund: 'PF'): the node's files are kept per
 * registration of the company — the upload carries the registration (reg_id + a snapshot), which gets a folder of its own right below
 * the node (regFolder: "Ahmedabad_GJAHD0075001000") and is counted under "<node id>@<registration id>".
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
  /** The node (in the slot's chain) whose files are kept per registration (Payroll → Provident Fund: per PF code), or null */
  const splitOf = id => (look(id)?.chain || []).find(n => n.splitBy) || null;

  // The chain of a slot, with the registration of an upload placed right after its split node ("Provident Fund › Ahmedabad …")
  const withReg = (id, reg) => {
    const c = look(id)?.chain || [];
    const at = reg ? c.findIndex(n => n.splitBy) : -1;
    if (at < 0) return c;
    return [...c.slice(0, at + 1), { id: `reg-${reg.id}`, label: reg.label, folder: reg.folder, token: reg.token }, ...c.slice(at + 1)];
  };
  /** The folders from the set's category folder down to the slot's (a slot without a folder of its own: its parent's) */
  const chain = (id, reg = null) => withReg(id, reg).filter(n => n.folder).map(n => ({ id: n.id, label: n.label, folder: n.folder }));
  /** "Financials › Q-2 & H-1 Financials › Standalone Financials", "April › Compliance › Provident Fund › Ahmedabad (GJAHD…) › ECR Copy" */
  const labelOf = (id, reg = null) => withReg(id, reg).map(n => n.label).join(' › ');
  /** Short token for file names: "Financials-Q2-H1-Standalone", "AuditorDocs-Q1", "Apr-PF-Ahmedabad-ECR" */
  const tokenOf = (id, reg = null) => { const c = withReg(id, reg); return c.filter((n, i) => !(n.skipToken && i < c.length - 1)).map(n => n.token).join('-'); };
  /** The registration an upload was made for (its snapshot), or null */
  const regOf = u => (u && u.reg_id ? { id: u.reg_id, number: u.reg_number || '', label: u.reg_label || u.reg_number || u.reg_id, folder: u.reg_folder || u.reg_number || u.reg_id, token: u.reg_token || u.reg_number || '' } : null);
  /** The evidence-file kind (lib/attachments.js KINDS) of a slot: the nearest one up the tree */
  const kindOf = id => [...(look(id)?.chain || [])].reverse().find(n => n.kind)?.kind || 'other';

  function checkSlot(slot) {
    if (!isSlot(slot)) throw U.httpError(400, `Choose where the file goes (an upload option of ${def.name})`);
    return String(slot);
  }
  /** The file name an option needs ("+ Add Document") — checked before the file is stored; '' where none is asked */
  const titleFor = (slot, raw) => (titled(slot) ? cleanTitle(raw) : '');

  /**
   * Records an upload whose file is already stored (attachments.add). The same file twice in one slot (and registration) is refused.
   * reg: the registration of a split slot (regInfo), kept on the upload as a snapshot (reg_id, reg_number, reg_label, reg_folder, reg_token).
   */
  function add(doc, { fy, slot, file, actor, title = '', reg = null }) {
    doc.uploads = Array.isArray(doc.uploads) ? doc.uploads : [];
    const same = doc.uploads.find(u => u.status === 'active' && u.fy === fy && legacy(u.slot) === slot && (u.reg_id || '') === (reg ? reg.id : '') && u.sha256 === file.sha256);
    if (same) throw U.httpError(409, `This exact file is already uploaded here (${same.title || same.original_name}, by ${same.by})`);
    const u = { id: U.uid(def.uidPrefix), fy, slot, file_id: file.id, original_name: file.original_name, size: file.size, mime: file.mime, sha256: file.sha256, scan: file.scan?.status || '',
      ...(title ? { title } : {}), ...(reg ? { reg_id: reg.id, reg_number: reg.number, reg_label: reg.label, reg_folder: reg.folder, reg_token: reg.token } : {}),
      by: actor.name, by_id: actor.id, at: U.nowIso(), status: 'active' };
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

  /** Is an upload (slot, registration) inside a download choice: 'all', a node id, or "<node id>@<registration id>" (one PF code) */
  const inScope = (raw, scope, regId = '') => {
    if (!scope || scope === 'all') return true;
    const [id, reg] = String(scope).split('@');
    const slot = legacy(raw);
    return (slot === id || slot.startsWith(`${id}.`)) && (!reg || reg === regId);
  };
  function checkScope(scope) {
    if (!scope || scope === 'all') return 'all';
    const [id, reg, extra] = String(scope).split('@');
    if (!NODES.has(id) || extra !== undefined) throw U.httpError(400, 'Unknown download choice');
    if (reg !== undefined && (!/^[A-Za-z0-9_-]{1,40}$/.test(reg) || !NODES.get(id).chain.some(n => n.splitBy))) throw U.httpError(400, 'Unknown download choice');
    return String(scope);
  }

  /**
   * Active uploads per node (a node counts the uploads of everything below it) and in total, for one year. Below a split node the
   * uploads of each registration are counted as well, under "<node id>@<registration id>" (e.g. "jan.compliance.pf@R-…").
   */
  function counts(doc, fy) {
    const out = { all: 0 };
    for (const u of doc.uploads || []) {
      if (u.fy !== fy || u.status !== 'active') continue;
      out.all += 1;
      let split = false;
      for (const n of look(u.slot)?.chain || []) {
        out[n.id] = (out[n.id] || 0) + 1;
        if (n.splitBy) split = true;
        if (split && u.reg_id) out[`${n.id}@${u.reg_id}`] = (out[`${n.id}@${u.reg_id}`] || 0) + 1;
      }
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
   * inside each folder; the folders are those of OneDrive). regNow(u): the registration as recorded today (its folder name may have
   * changed since the upload), else the upload's own snapshot.
   */
  function bundle(doc, fy, scope, regNow = () => null) {
    const order = new Map(SLOTS.map((s, i) => [s, i]));
    const regFor = u => (u.reg_id ? regNow(u) || regOf(u) : null);
    const list = (doc.uploads || []).filter(u => u.fy === fy && u.status === 'active' && inScope(u.slot, scope, u.reg_id || ''))
      .sort((a, b) => order.get(legacy(a.slot)) - order.get(legacy(b.slot)) || String(regFor(a)?.folder || '').localeCompare(String(regFor(b)?.folder || '')) || String(a.at).localeCompare(String(b.at)));
    const used = new Set();
    return list.map(u => {
      const dir = chain(u.slot, regFor(u)).map(n => n.folder).join('/');
      const clean = nameIn(u);
      const m = clean.match(/^(.*?)(\.[A-Za-z0-9]{1,6})?$/);
      let name = clean, i = 1;
      while (used.has(`${dir}/${name}`.toLowerCase())) name = `${m[1]} (${++i})${m[2] || ''}`;
      used.add(`${dir}/${name}`.toLowerCase());
      return { upload: u, path: `${dir}/${name}` };
    });
  }

  /** The tree for the screen (no internal fields) */
  const publicTree = (list = TREE) => list.map(n => ({ id: n.id, no: n.no, label: n.label, folder: n.folder, ...(n.titled ? { titled: true } : {}), ...(n.splitBy ? { split_by: n.splitBy } : {}),
    ...(n.children ? { children: publicTree(n.children) } : {}) }));
  /** The registration types the set splits by (Payroll: ['PF']) */
  const SPLIT_TYPES = [...new Set([...NODES.values()].map(x => x.node.splitBy).filter(Boolean))];

  return {
    id: def.id, name: def.name, module: def.module, catCode: def.catCode, zipName: def.zipName, pick: def.pick || null, SPLIT_TYPES,
    KEY, EMPTY, TREE, SLOTS, FIRST_FY, isSlot, legacy, titled, cleanTitle, titleFor, splitOf, regOf, chain, labelOf, tokenOf, kindOf, fyList, checkFy, checkSlot, checkScope,
    add, withdraw, counts, bundle, nameIn, inScope, publicTree,
  };
}

/** A registration's folder in a split node: "Ahmedabad_GJAHD0075001000" (city + code; the code alone when no city is recorded) */
const regFolder = r => fileSafe(`${r.city ? `${String(r.city).trim()}_` : ''}${r.number || r.id}`).replace(/\s+/g, '_');
/** What an upload keeps of its registration (and what the screen shows): { id, number, city, label, folder, token } */
const regInfo = r => ({ id: r.id, number: r.number || '', city: r.city || '', label: r.city ? `${String(r.city).trim()} (${r.number})` : (r.number || r.id), folder: regFolder(r), token: String(r.city || r.number || '').trim() });

module.exports = { create, FIRST_FY, fyList, checkFy, cleanTitle, regFolder, regInfo };
