/**
 * Documents Management → 1. Financial Statements (12 Dec 2026, at the user's request). For one company and one financial year:
 *
 *   1. Financials                    Q-1 · Q-2 & H-1 · Q-3 · Q-4 & H-2 — each: Standalone, Consolidated
 *   2. Tax Audit Report
 *   3. ITR Acknowledgement and STI
 *   4. 3CA & 3CD
 *   5. Other Supporting Documents    Documents Submitted to Auditor · Misc. Documents — each: the four periods of 1, each Standalone / Consolidated
 *
 * (The user's list was numbered 1, 3, 4, 5, 6 — shown here as 1–5.) Every end point of the tree ("slot") takes any number of files.
 * A file goes through the module's evidence pipeline (type check, malware scan, SHA-256, encrypted vault, one stored copy per content:
 * lib/documents.js prepare + lib/attachments.js) and is copied to the company's OneDrive folder like every other document:
 *
 *   <Company> / FY 2026-27 / 01_Financials / 03_Quarterly_Financials / 02_Q-2_and_H-1 / 01_Standalone / <file>
 *                                          / 04_Tax_Audit_Report · 05_ITR_Acknowledgement_and_STI · 06_Form_3CA_and_3CD
 *                                          / 07_Other_Supporting_Documents / 01_Documents_Submitted_to_Auditor / 01_Q-1 / 02_Consolidated
 *
 * (03–07 follow the 01_Standalone / 02_Consolidated folders the approved structure already plans inside 01_Financials.) The download
 * bundle (a ZIP) uses the same folders.
 *
 * Store (space-prefixed, one per company): <sp>_docfs_<entity id> = { uploads: [{ id, fy, slot, file_id, original_name, size, mime,
 *   sha256, scan, by, by_id, at, status 'active' | 'withdrawn', withdrawn: { by, by_id, at, reason } }] }
 * Nothing is deleted: a wrong file is WITHDRAWN with a reason — it stays listed (greyed) and in the vault and OneDrive, and is left
 * out of the download bundles.
 */

'use strict';

const U = require('./util');

const KEY = (sp, entityId) => `${sp}_docfs_${entityId}`;
const EMPTY = () => ({ uploads: [] });
const FIRST_FY = '2015-16';

const PERIODS = [['q1', 'Q-1 Financials', '01_Q-1', 'Q1'], ['q2h1', 'Q-2 & H-1 Financials', '02_Q-2_and_H-1', 'Q2-H1'], ['q3', 'Q-3 Financials', '03_Q-3', 'Q3'], ['q4h2', 'Q-4 & H-2 Financials', '04_Q-4_and_H-2', 'Q4-H2']];
const BASES = [['standalone', 'Standalone Financials', '01_Standalone', 'Standalone'], ['consolidated', 'Consolidated Financials', '02_Consolidated', 'Consolidated']];
const periodNodes = prefix => PERIODS.map(([p, label, folder, token]) => ({
  id: `${prefix}.${p}`, label, folder, token, children: BASES.map(([b, bl, bf, bt]) => ({ id: `${prefix}.${p}.${b}`, label: bl, folder: bf, token: bt })),
}));

/** The upload options, in screen order. A node without children is a slot (files are uploaded there). */
const TREE = [
  { id: 'financials', no: 1, label: 'Financials', folder: '03_Quarterly_Financials', token: 'Financials', kind: 'fs_financials', children: periodNodes('financials') },
  { id: 'tax_audit', no: 2, label: 'Tax Audit Report', folder: '04_Tax_Audit_Report', token: 'TaxAuditReport', kind: 'fs_tax_audit' },
  { id: 'itr', no: 3, label: 'ITR Acknowledgement and STI', folder: '05_ITR_Acknowledgement_and_STI', token: 'ITR-Ack-STI', kind: 'fs_itr' },
  { id: 'form_3ca_3cd', no: 4, label: '3CA & 3CD', folder: '06_Form_3CA_and_3CD', token: 'Form3CA-3CD', kind: 'fs_3ca_3cd' },
  { id: 'other', no: 5, label: 'Other Supporting Documents', folder: '07_Other_Supporting_Documents', token: 'Supporting', kind: 'fs_support', children: [
    { id: 'other.auditor', label: 'Documents Submitted to Auditor', folder: '01_Documents_Submitted_to_Auditor', token: 'AuditorDocs', children: periodNodes('other.auditor') },
    { id: 'other.misc', label: 'Misc. Documents', folder: '02_Misc_Documents', token: 'MiscDocs', children: periodNodes('other.misc') },
  ] },
];

// id → { node, chain (section … node) }
const NODES = new Map();
(function index(list, up) { for (const n of list) { const chain = [...up, n]; NODES.set(n.id, { node: n, chain }); if (n.children) index(n.children, chain); } })(TREE, []);
const isSlot = id => !!(NODES.get(String(id)) && !NODES.get(String(id)).node.children);
const SLOTS = [...NODES.keys()].filter(isSlot);

/** Section → … → slot, each with its folder name */
const chain = id => (NODES.get(String(id))?.chain || []).map(n => ({ id: n.id, label: n.label, folder: n.folder }));
/** "Financials › Q-2 & H-1 Financials › Standalone Financials" */
const labelOf = id => (NODES.get(String(id))?.chain || []).map(n => n.label).join(' › ');
/** Short token for file names: "Financials-Q2-H1-Standalone", "TaxAuditReport", "AuditorDocs-Q1-Consolidated" */
const tokenOf = id => { const c = NODES.get(String(id))?.chain || []; return (c[0]?.id === 'other' && c.length > 1 ? c.slice(1) : c).map(n => n.token).join('-'); };
/** The evidence-file kind (lib/attachments.js KINDS) of a slot */
const kindOf = id => NODES.get(String(id))?.chain[0]?.kind || 'other';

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
function checkSlot(slot) {
  if (!isSlot(slot)) throw U.httpError(400, 'Choose where the file goes (an upload option of Financial Statements)');
  return String(slot);
}

/** Records an upload whose file is already stored (attachments.add). The same file twice in one slot is refused. */
function add(doc, { fy, slot, file, actor }) {
  doc.uploads = Array.isArray(doc.uploads) ? doc.uploads : [];
  const same = doc.uploads.find(u => u.status === 'active' && u.fy === fy && u.slot === slot && u.sha256 === file.sha256);
  if (same) throw U.httpError(409, `This exact file is already uploaded here (${same.original_name}, by ${same.by})`);
  const u = { id: U.uid('FSU-'), fy, slot, file_id: file.id, original_name: file.original_name, size: file.size, mime: file.mime, sha256: file.sha256, scan: file.scan?.status || '',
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

const inScope = (slot, scope) => !scope || scope === 'all' || slot === scope || slot.startsWith(`${scope}.`);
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
    for (const n of NODES.get(u.slot)?.chain || []) out[n.id] = (out[n.id] || 0) + 1;
  }
  return out;
}

/**
 * The files of a download bundle, in screen order: [{ upload, path: 'folder/…/name.ext' }] (active uploads only; names made unique
 * inside each folder; the folders are those of OneDrive).
 */
function bundle(doc, fy, scope) {
  const order = new Map(SLOTS.map((s, i) => [s, i]));
  const list = (doc.uploads || []).filter(u => u.fy === fy && u.status === 'active' && inScope(u.slot, scope))
    .sort((a, b) => order.get(a.slot) - order.get(b.slot) || String(a.at).localeCompare(String(b.at)));
  const used = new Set();
  return list.map(u => {
    const dir = chain(u.slot).map(n => n.folder).join('/');
    const clean = String(u.original_name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim() || 'file';
    const m = clean.match(/^(.*?)(\.[A-Za-z0-9]{1,6})?$/);
    let name = clean, i = 1;
    while (used.has(`${dir}/${name}`.toLowerCase())) name = `${m[1]} (${++i})${m[2] || ''}`;
    used.add(`${dir}/${name}`.toLowerCase());
    return { upload: u, path: `${dir}/${name}` };
  });
}

/** The tree for the screen (no internal fields) */
const publicTree = (list = TREE) => list.map(n => ({ id: n.id, no: n.no, label: n.label, folder: n.folder, ...(n.children ? { children: publicTree(n.children) } : {}) }));

module.exports = { KEY, EMPTY, TREE, SLOTS, FIRST_FY, isSlot, chain, labelOf, tokenOf, kindOf, fyList, checkFy, checkSlot, checkScope, add, withdraw, counts, bundle, inScope, publicTree };
