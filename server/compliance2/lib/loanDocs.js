/**
 * Loans → a loan → Documents (21 Dec 2026): the documents of each loan — Sanction Letter and Repayment Schedule built in, more types
 * added by users ("+ Add Document Type"; suggestions offered) — each document with its versions (V1.0, V2.0 …; an earlier version is
 * never removed). Also shown in Documents Management → Loans (Company → Lender → Loan ID → type).
 *
 * Stores (per space):
 *   <sp>_loan_doc_types   { types: [{ id, name, description, by, by_id, at }] } — group-wide, in the order added
 *   <sp>_loan_documents   { docs: [{ id, loan_id, entity_id, loan_no, type_id, name, date, remarks, source, created_*, versions: [{ v, file_id, sha256,
 *                           original_name, size, mime, type, scan, by, by_id, at, remarks, source }], history: [{ at, by, action, note }] }] }
 * The file itself is a record of <sp>_files (lib/attachments.js; kind 'loan_doc', linked { module: 'loan_doc', id: '<doc id>@<v>' }) — stored once,
 * encrypted (lib/blobs.js), listed in Documents → All documents and copied to the company's OneDrive folder:
 *   <Company> / FY <year of the Loan ID> / 20_Loans / <Lender> / <Loan ID> / <NN_Document type> / <file>
 */

'use strict';

const U = require('./util');
const LN = require('./loans');

const MODULE = 'loan_doc';
const KIND = 'loan_doc';
const KEYS = sp => ({ types: `${sp}_loan_doc_types`, docs: `${sp}_loan_documents` });
const EMPTY = { types: () => ({ types: [] }), docs: () => ({ docs: [] }) };
const BUILTIN = [['sanction', 'Sanction Letter', 'The lender\'s sanction letter'], ['schedule', 'Repayment Schedule', 'Repayment schedules received from the lender or prepared here']];
const SUGGESTED = ['Loan Agreement', 'Fixed Deposit Receipt', 'ESCROW Agreement', 'Hypothecation Agreement', 'Personal Guarantee', 'Corporate Guarantee', 'Security Documents',
  'Disbursement Letter', 'Interest Certificate', 'Loan Account Statement', 'Interest Rate Revision Letter', 'Foreclosure Letter', 'No Dues Certificate', 'NOC', 'Other Documents'];
const ALLOWED = ['pdf', 'xlsx', 'xls', 'docx', 'doc', 'jpeg', 'png', 'csv'];          // PDF, Excel, Word, JPG / JPEG, PNG (CSV: a schedule)
const IMPORTABLE = ['pdf', 'xlsx', 'xls', 'docx', 'doc', 'csv'];
const MAX_TYPES = 100, MAX_DOCS = 20000;
const vLabel = v => `V${v}.0`;

function typesOf(doc) {
  return [...BUILTIN.map(([id, name, description], i) => ({ id, name, description, builtin: true, no: i + 1 })),
    ...((doc && doc.types) || []).map((t, i) => ({ id: t.id, name: t.name, description: t.description || '', builtin: false, by: t.by, at: t.at, no: BUILTIN.length + i + 1 }))];
}
/** "+ Add Document Type": a name not used yet (any capitals / spacing) */
function addType(doc, rawName, rawDesc, actor) {
  const name = LN.checkName(rawName, 'Document Type Name', 60);
  const same = typesOf(doc).find(t => LN.nameKey(t.name) === LN.nameKey(name));
  if (same) throw U.httpError(409, `The document type "${same.name}" already exists — choose it from the list`);
  doc.types = Array.isArray(doc.types) ? doc.types : [];
  if (doc.types.length >= MAX_TYPES) throw U.httpError(400, `At most ${MAX_TYPES} document types can be added`);
  const description = LN.tidy(rawDesc).replace(/[<>]/g, '').slice(0, 300);
  const t = { id: U.uid('LDT'), name, description, by: actor.name, by_id: actor.id, at: U.nowIso() };
  doc.types.push(t);
  return typesOf(doc).find(x => x.id === t.id);
}
/** The OneDrive folder of a document type: 01_Sanction_Letter, 02_Repayment_Schedule, 03_<added> … (fixed by the order of adding) */
const typeFolder = (typeId, doc) => { const t = typesOf(doc).find(x => x.id === typeId); return t ? `${String(t.no).padStart(2, '0')}_${t.name.replace(/[^\p{L}\p{N}&()\-.,' ]/gu, ' ').replace(/\s+/g, '_')}` : '00_Other'; };

/** The fields of an upload → { name, date, remarks } or throws 400 with { errors } */
function cleanMeta(body, { requireName = true } = {}) {
  const b = body || {};
  const errors = {};
  const name = LN.tidy(b.name).replace(/[<>]/g, '').slice(0, 150);
  if (requireName && name.length < 2) errors.name = 'Document Name is required (at least 2 characters)';
  const date = LN.toDate(b.date);
  if (date === undefined) errors.date = 'Document Date must be a date (DD/MM/YYYY)';
  const remarks = String(b.remarks ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 500);
  if (Object.keys(errors).length) throw U.httpError(400, Object.values(errors).join('; '), { errors });
  return { name, date: date || '', remarks };
}

function versionOf(f, actor, remarks, source) {
  return { file_id: f.id, sha256: f.sha256, original_name: f.original_name, size: f.size, mime: f.mime, type: f.type, scan: f.scan?.status || '', by: actor.name, by_id: actor.id, at: U.nowIso(), remarks: remarks || '', source: source || 'upload' };
}
/** A new document (Version 1.0) of a loan */
function addDoc(store, { loan, typeId, types, meta, file, actor, source = 'upload' }) {
  if (!typesOf(types).some(t => t.id === typeId)) throw U.httpError(400, 'Choose the Document Type');
  store.docs = Array.isArray(store.docs) ? store.docs : [];
  if (store.docs.length >= MAX_DOCS) throw U.httpError(400, 'Too many documents');
  const d = { id: U.uid('LD'), loan_id: loan.id, entity_id: loan.entity_id, loan_no: loan.loan_no, type_id: typeId, name: meta.name, date: meta.date, remarks: meta.remarks, source,
    created_by: actor.name, created_by_id: actor.id, created_at: U.nowIso(), versions: [{ v: 1, ...versionOf(file, actor, meta.remarks, source) }], history: [] };
  d.history.push({ at: d.created_at, by: actor.name, action: 'uploaded', note: `${vLabel(1)}: ${file.original_name}${source === 'import' ? ' (imported into the Repayment Schedule)' : ''}` });
  store.docs.push(d);
  return d;
}
/** A revised document: the next version; the earlier ones stay */
function addVersion(d, { file, actor, remarks }) {
  const cur = d.versions[d.versions.length - 1];
  if (cur && cur.sha256 === file.sha256) throw U.httpError(409, `This is the same file as the current version (${vLabel(cur.v)})`);
  const v = { v: d.versions.length + 1, ...versionOf(file, actor, remarks, 'upload') };
  d.versions.push(v);
  d.history.push({ at: v.at, by: actor.name, action: 'version', note: `${vLabel(v.v)}: ${file.original_name}${remarks ? ` — ${remarks}` : ''}` });
  return v;
}
const ext = name => (String(name || '').match(/\.([A-Za-z0-9]{1,6})$/) || [null, ''])[1].toLowerCase();
/** The type a stored file was sniffed as (pdf, xlsx …) */
const fileType = v => v.type || ext(v.original_name);

/** Where a stored file stands in OneDrive (its copy record) */
function placeOf(f, od) {
  const r = f && f.remote;
  if (r && r.status === 'uploaded') return { status: 'in_onedrive', web_url: r.web_url || '', path: r.path || '' };
  if (r && r.status === 'simulated') return { status: 'simulated', web_url: '', path: r.path || '' };
  if (r && r.status === 'failed') return { status: 'failed', reason: r.error || '' };
  if (r && r.status === 'unrouted') return { status: 'unrouted', reason: r.reason || '' };
  if (!od || !od.ready) return { status: 'not_connected', reason: od && od.connected ? 'Choose the OneDrive folder in Document Folders' : 'OneDrive is not connected yet (Document Folders) — kept in the encrypted vault' };
  return { status: 'waiting', reason: (r && r.reason) || 'Not copied yet' };
}

/** A document for the screen: its current version, every version, the upload / OneDrive status of each */
function view(d, { types, filesById, od }) {
  const t = typesOf(types).find(x => x.id === d.type_id);
  const vs = d.versions.map(v => ({ ...v, label: vLabel(v.v), onedrive: placeOf(filesById.get(v.file_id), od), importable: IMPORTABLE.includes(fileType(v)), infected: v.scan === 'infected' }));
  const cur = vs[vs.length - 1];
  return { id: d.id, loan_id: d.loan_id, entity_id: d.entity_id, loan_no: d.loan_no, type_id: d.type_id, type: t ? t.name : '(type not found)', name: d.name, date: d.date, remarks: d.remarks, source: d.source,
    created_by: d.created_by, created_at: d.created_at, version: cur.v, version_label: cur.label, current: cur, versions: vs, history: d.history || [], link: d.link || null };
}

/** For the documents index / OneDrive copy: what a file linked '<doc id>@<v>' belongs to */
function lookupIn({ docs, types, loans, lenders }, linkId) {
  const [id, vs] = String(linkId).split('@');
  const d = (docs.docs || []).find(x => x.id === id);
  if (!d) return null;
  const v = d.versions.find(x => x.v === Number(vs)) || d.versions[d.versions.length - 1];
  const loan = (loans.loans || []).find(l => l.id === d.loan_id) || { loan_no: d.loan_no };
  const lender = ((lenders.lenders || []).find(l => l.id === loan.lender_id) || {}).name || 'Lender not chosen';
  const t = typesOf(types).find(x => x.id === d.type_id);
  const fyM = /\/(\d{4}-\d{2})\//.exec(String(loan.loan_no || d.loan_no || ''));
  const fy = fyM ? fyM[1] : U.fyOf(String(d.created_at).slice(0, 10));
  return {
    record: { doc_id: d.id, v: v.v, loan_id: d.loan_id, loan_no: loan.loan_no || d.loan_no, lender_id: loan.lender_id || '', lender, fy, type_id: d.type_id, type_name: t ? t.name : 'Other', type_folder: typeFolder(d.type_id, types), name: d.name },
    label: `Loans · ${loan.loan_no || d.loan_no} · ${t ? t.name : 'Document'} · ${d.name} · ${vLabel(v.v)}`, period: `Loan ${loan.loan_no || d.loan_no}`,
  };
}

module.exports = { MODULE, KIND, KEYS, EMPTY, BUILTIN, SUGGESTED, ALLOWED, IMPORTABLE, vLabel, typesOf, addType, typeFolder, cleanMeta, addDoc, addVersion, fileType, placeOf, view, lookupIn };
