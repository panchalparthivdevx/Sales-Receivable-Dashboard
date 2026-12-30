import axios from 'axios';

// Compliance Dashboard Vr.2.0 — server routes in server/compliance2/index.js
const B = '/api/compliance2';
let ctx = { space: 'live', persona: '' };
export const setContext = c => { ctx = { ...ctx, ...c }; };
const cfg = (extra = {}) => ({ ...extra, headers: { 'X-C2-Space': ctx.space, ...(ctx.space === 'demo' && ctx.persona ? { 'X-C2-Persona': ctx.persona } : {}), ...(extra.headers || {}) } });
const d = r => {
  if (!r.data || typeof r.data !== 'object') throw new Error('The dashboard server is running an older version — restart it to use Compliance Dashboard Vr.2.0.');
  return r.data;
};
// arrays → comma lists, empty values dropped
export const clean = p => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v !== undefined && v !== null && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v]));
export const errMsg = e => e?.response?.data?.error || e?.message || 'Something went wrong';

// ── Large files (server/compliance2/lib/parts.js; 28 Dec 2026) ────────────────
// Online one request or answer carries about 4.5 MB at most (Vercel), so a file larger than PART goes up in pieces and the
// upload route gets the joined file exactly as an ordinary upload; stored files come down in pieces too. The same on the office PC.
const PART = 3 * 1024 * 1024;
async function inParts(form, mkCfg, onUploadProgress) {
  if (typeof FormData === 'undefined' || !(form instanceof FormData)) return form;
  const big = [...form.entries()].filter(([, v]) => v instanceof Blob && v.size > PART);
  if (big.length !== 1) return form;                                  // every upload of this module carries one file
  const [key, file] = big[0];
  const s = d(await axios.post(`${B}/upload-parts`, { name: file.name || 'file', size: file.size, type: file.type || '' }, mkCfg()));
  for (let i = 0; i < s.parts; i++) {
    const piece = new FormData();
    piece.append('part', file.slice(i * s.part_size, (i + 1) * s.part_size), 'part');
    const done = i * s.part_size;
    await axios.post(`${B}/upload-parts/${s.upload_id}/${i}`, piece, mkCfg({ timeout: 300000,
      onUploadProgress: onUploadProgress && (e => { const loaded = Math.min(file.size, done + Math.min(e.loaded || 0, s.part_size)); onUploadProgress({ loaded, total: file.size, progress: loaded / file.size }); }) }));
  }
  const out = new FormData();
  for (const [k, v] of form.entries()) if (k !== key) out.append(k, v);
  out.append('upload_ref', s.upload_id);
  return out;
}
// the final request names the pieces — its own (tiny) progress would make the bar jump back
const send = async (method, url, body, extra, mkCfg) => {
  const b = await inParts(body, mkCfg, extra?.onUploadProgress);
  return axios[method](url, b, mkCfg(b !== body ? { ...extra, onUploadProgress: undefined } : extra)).then(d);
};
const readError = async (e, fallback) => {
  if (e?.response?.data instanceof Blob) { let msg; try { msg = JSON.parse(await e.response.data.text()).error; } catch (_) { /* not JSON */ } throw new Error(msg || fallback); }
  throw e;
};
/** A stored file fetched in pieces (?part=n) and joined → { blob, name } */
async function fetchFile(url, mkCfg, fallback) {
  try {
    const one = i => axios.get(url, mkCfg({ params: { part: i }, responseType: 'blob', timeout: 300000 }));
    const first = await one(0);
    const parts = Number(first.headers['x-c2-parts']) || 1;
    const bits = [first.data];
    for (let i = 1; i < parts; i++) bits.push((await one(i)).data);
    const m = (first.headers['content-disposition'] || '').match(/filename="([^"]+)"/);
    return { blob: new Blob(bits, { type: first.headers['x-c2-type'] || first.data.type || 'application/octet-stream' }), name: m ? m[1] : 'file' };
  } catch (e) { return readError(e, fallback); }
}
/** Saves a stored file reached through a signed link (/dl/<token>) */
async function saveFromLink(url) {
  const { blob, name } = await fetchFile(url, cfg, 'The download failed');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

const get = (p, params) => axios.get(`${B}${p}`, cfg({ params: clean(params) })).then(d);
const post = (p, body, extra) => send('post', `${B}${p}`, body, extra, cfg);
const put = (p, body) => axios.put(`${B}${p}`, body, cfg()).then(d);

export const api = {
  meta: () => get('/meta'), users: () => get('/users'), org: () => get('/org'),
  saveOrg: (kind, body, id) => (id ? put(`/org/${kind}/${id}`, body) : post(`/org/${kind}`, body)),
  approveOrg: (kind, id) => post(`/org/${kind}/${id}/approve`, {}),
  regFile: form => post('/org/registration-file', form, { timeout: 300000 }), savePt: body => post('/org/pt', body),
  // TDS → Workings (server/compliance2/tdsWorking.js): a fetch step can take ~2 minutes
  tdswMeta: entity_id => get('/tdsw/meta', { entity_id }), tdswAccounts: (entity_id, refresh) => axios.get(`${B}/tdsw/accounts`, cfg({ params: clean({ entity_id, refresh: refresh ? '1' : '' }), timeout: 300000 })).then(d),
  tdswMapping: body => put('/tdsw/mapping', body), tdswSync: body => post('/tdsw/sync', body, { timeout: 300000 }), tdswStop: entity_id => post('/tdsw/sync/stop', { entity_id }),
  tdswWorking: params => get('/tdsw/working', params), tdswRemark: body => put('/tdsw/remark', body), tdswPan: body => put('/tdsw/pan', body),
  tdswSummary: params => get('/tdsw/summary', params), tdswReportRows: params => get('/tdsw/report-rows', params),
  tdswChallans: params => get('/tdsw/challans', params), tdswChallan: body => post('/tdsw/challans', body), tdswCancel: (id, body) => post(`/tdsw/challans/${id}/cancel`, body),
  tdswAdjust: (id, body) => post(`/tdsw/challans/${id}/adjust`, body), tdswAdjustCancel: (id, aid, body) => post(`/tdsw/challans/${id}/adjustments/${aid}/cancel`, body),
  // GST workspace → GSTR-1 (server/compliance2/gstr1.js): sales invoices and credit notes read from Zoho Books
  gstr1Meta: entity_id => get('/gstr1/meta', { entity_id }), gstr1Sync: body => post('/gstr1/sync', body, { timeout: 300000 }), gstr1Stop: entity_id => post('/gstr1/sync/stop', { entity_id }),
  gstr1Report: params => get('/gstr1/report', params), gstr1Docs: params => get('/gstr1/docs', params), gstr1Fields: body => put('/gstr1/fields', body),
  rules: () => get('/rules'),
  newDraft: (id, body) => post(`/rules/${id}/versions`, body),
  editDraft: (id, v, patch) => put(`/rules/${id}/versions/${v}`, { patch }),
  verifyRule: (id, v, body) => post(`/rules/${id}/versions/${v}/verify`, body),
  preview: (id, v, scope) => get(`/rules/${id}/versions/${v}/preview`, scope),
  approveRule: (id, v, body) => post(`/rules/${id}/versions/${v}/approve`, body),
  withdrawRule: (id, v, reason) => post(`/rules/${id}/versions/${v}/withdraw`, { reason }),
  createExt: body => post('/extensions', body),
  extAction: (id, action, body) => post(`/extensions/${id}/${action}`, body || {}),
  coverage: params => get('/coverage', params),
  decide: body => post('/applicability', body),
  accept: body => post('/applicability/accept', body),
  events: () => get('/events'),
  saveEvent: (body, id) => (id ? put(`/events/${id}`, body) : post('/events', body)),
  generate: body => post('/tasks/generate', body, { timeout: 300000 }),
  tasks: params => get('/tasks', params), overview: params => get('/overview', params), workload: params => get('/workload', params),
  task: id => get(`/tasks/${id}`),
  act: (id, body) => post(`/tasks/${id}/action`, body),
  edit: (id, body) => axios.patch(`${B}/tasks/${id}`, body, cfg()).then(d),
  upload: (id, form, onUploadProgress) => post(`/tasks/${id}/documents`, form, { timeout: 300000, onUploadProgress }),
  linkDoc: (id, doc_id) => post(`/tasks/${id}/documents/link`, { doc_id }),
  documents: params => get('/documents', params),
  linkUrl: (id, version) => post(`/documents/${id}/link-url`, { version }),
  docAction: (id, action, body) => post(`/documents/${id}/${action}`, body),
  team: () => get('/team'), saveTeam: rows => put('/team', { rows }),
  settings: () => get('/settings'), saveSettings: body => put('/settings', body), saveAccess: body => put('/settings/access', body),
  audit: params => get('/audit', params), verifyAudit: () => get('/audit/verify'),
  importStep: (step, form) => post(`/import/${step}`, form, { timeout: 300000 }),
  importV1: step => post(`/import-v1/${step}`, {}),
  demoReset: () => post('/demo/reset', {}, { timeout: 300000 }),
  // Document folders (OneDrive) — server/compliance2/lib/provision.js
  folders: params => get('/folders', params),
  foldersPreview: body => post('/folders/preview', body),
  foldersProvision: body => post('/folders/provision', body, { timeout: 900000 }),
  foldersScan: () => post('/folders/scan', {}, { timeout: 900000 }),
  foundAction: (itemId, action, body) => post(`/folders/found/${encodeURIComponent(itemId)}/${action}`, body || {}, { timeout: 900000 }),
  saveFolderSettings: body => put('/folders/settings', body),
  previewCompany: (name, fy) => get('/folders/preview-company', { name, fy }),
  connectUrl: () => post('/onedrive/connect-url', {}),
  setBase: url => post('/onedrive/base', { url }),
  disconnectOneDrive: () => post('/onedrive/disconnect', {}),
  docToOneDrive: (id, version) => post(`/documents/${id}/onedrive`, { version }, { timeout: 300000 }),
  // Documents tab — the index of every document (server: index.js documentsIndex)
  docIndex: () => get('/documents-index'), docIndexCopy: () => post('/documents-index/copy', {}, { timeout: 300000 }),
  // Documents Management → the categories of the left side bar (server/compliance2/docmgmt.js)
  docCategories: () => get('/docmgmt/categories'), docCategoryAdd: body => post('/docmgmt/categories', body),
  // Documents Management categories by company and year — set 'fs' (1. Financial Statements), 'payroll' (4. Payroll)
  // (bundle: download(`/docmgmt/${set}/bundle`, { entity_id, fy, scope }))
  dmMeta: set => get(`/docmgmt/${set}/meta`), dmList: (set, params) => get(`/docmgmt/${set}`, params),
  dmUpload: (set, form, onUploadProgress) => post(`/docmgmt/${set}/upload`, form, { timeout: 300000, onUploadProgress }), dmWithdraw: (set, id, body) => post(`/docmgmt/${set}/${id}/withdraw`, body),
  // Documents Management → 1. Company Master Documents (server/compliance2/docmgmt.js)
  cmMeta: () => get('/docmgmt/master/meta'), cmList: params => get('/docmgmt/master', params), cmUpload: (form, onUploadProgress) => post('/docmgmt/master/upload', form, { timeout: 300000, onUploadProgress }),
  cmAdd: (form, onUploadProgress) => post('/docmgmt/master/add', form, { timeout: 300000, onUploadProgress }), cmWithdraw: (id, body) => post(`/docmgmt/master/${id}/withdraw`, body),
  // Workspace — server/compliance2/workspace.js
  ws: () => get('/ws/meta'), prompt: () => get('/ws/prompt'), savePrompt: form => axios.put(`${B}/ws/prompt`, form, cfg()).then(d),
  uploadFile: (form, onUploadProgress) => post('/files', form, { timeout: 300000, onUploadProgress }), files: params => get('/files', params), fileUrl: id => post(`/files/${id}/link-url`, {}),
  payments: params => get('/payments', params), addPayment: body => post('/payments', body), reversePayment: (id, reason) => post(`/payments/${id}/reverse`, { reason }),
  tds: params => get('/tds', params), addSection: body => post('/tds/sections', body), verifySection: (id, source) => post(`/tds/sections/${id}/verify`, { source }),
  addChallan: body => post('/tds/challans', body), reverseChallan: (id, reason) => post(`/tds/challans/${id}/reverse`, { reason }), reviewChallan: (id, action, note) => post(`/tds/challans/${id}/review`, { action, note }),
  allocate: (body, id) => (id ? put(`/tds/allocations/${id}`, body) : post('/tds/allocations', body)), reverseAllocation: (id, reason) => post(`/tds/allocations/${id}/reverse`, { reason }),
  recon: params => get('/recon', params), reconOne: id => get(`/recon/${id}`), saveRecon: (body, id) => (id ? put(`/recon/${id}`, body) : post('/recon', body)), reconAct: (id, action, body) => post(`/recon/${id}/${action}`, body || {}),
  reconImport: (type, form) => post(`/recon-import/${type}`, form),
  importParse: form => post('/imports/parse', form, { timeout: 300000 }), importMap: body => post('/imports/map', body), importSave: body => post('/imports/batches', body, { timeout: 300000 }),
  importBatches: params => get('/imports/batches', params), importToRecon: id => post(`/imports/batches/${id}/to-recon`, {}), importWithdraw: (id, reason) => post(`/imports/batches/${id}/withdraw`, { reason }),
  taxaudit: params => get('/taxaudit', params), saveLot: (body, id) => (id ? put(`/taxaudit/lots/${id}`, body) : post('/taxaudit/lots', body)), approveLot: id => post(`/taxaudit/lots/${id}/approve`, {}),
  saveTaPayment: (body, id) => (id ? put(`/taxaudit/payments/${id}`, body) : post('/taxaudit/payments', body)), verifyTaPayment: (id, verified) => post(`/taxaudit/payments/${id}/verify`, { verified }),
  reverseTaPayment: (id, reason) => post(`/taxaudit/payments/${id}/reverse`, { reason }), saveCutoff: body => put('/taxaudit/settings', body),
  updates: params => get('/updates', params), addUpdate: body => post('/updates', body), editUpdate: (id, body) => put(`/updates/${id}`, body), decideUpdate: (id, body) => post(`/updates/${id}/decide`, body),
  noteUpdate: (id, text) => post(`/updates/${id}/note`, { text }), markUpdate: (id, what, on) => post(`/updates/${id}/mark`, { what, on }), addAction: body => post('/updates/actions', body),
  setAction: (id, status) => post(`/updates/actions/${id}`, { status }), proposeRule: (id, body) => post(`/updates/${id}/propose-rule`, body), updateSettings: body => put('/updates/settings', body),
  addSource: body => post('/updates/sources', body), setSource: (id, body) => put(`/updates/sources/${id}`, body), runMonitor: () => post('/updates/run', {}, { timeout: 600000 }),
  // Loans → Add New Loans (server/compliance2/loans.js)
  loansMeta: () => get('/loans/meta'), loans: () => get('/loans'), loan: id => get(`/loans/${id}`), loanHistory: id => get(`/loans/${id}/history`),
  loanDirectory: (entity_id, refresh) => get('/loans/directory', { entity_id, refresh: refresh ? '1' : '' }),
  loanSave: (body, id) => (id ? put(`/loans/${id}`, body) : post('/loans', body)), loanStatus: (id, body) => post(`/loans/${id}/status`, body),
  loanReveal: id => post(`/loans/${id}/reveal`, {}), loanAddCategory: name => post('/loans/categories', { name }), loanAddLender: name => post('/loans/lenders', { name }),
  // Loans → a loan's details page: schedule, fixed deposits, documents (server/compliance2/loanDetails.js, 21 Dec 2026)
  loanDetails: id => get(`/loans/${id}/details`), loanSchedule: id => get(`/loans/${id}/schedule`), loanScheduleVersion: (id, v) => get(`/loans/${id}/schedule/versions/${v}`),
  loanScheduleCalc: (id, settings) => post(`/loans/${id}/schedule/calculate`, { settings }), loanScheduleCheck: (id, rows, importId) => post(`/loans/${id}/schedule/check`, { rows, import_id: importId || '' }),
  loanScheduleSave: (id, body) => post(`/loans/${id}/schedule`, body), loanScheduleDraftDiscard: (id, rev) => post(`/loans/${id}/schedule/draft/discard`, { rev }),
  loanReviseRate: (id, body) => post(`/loans/${id}/schedule/revise-rate`, body),
  loanImport: (id, form, onUploadProgress) => post(`/loans/${id}/schedule/import`, form, { timeout: 300000, onUploadProgress }), loanImportDoc: (id, docId, v) => post(`/loans/${id}/documents/${docId}/import`, { v }, { timeout: 300000 }),
  loanImportExtract: (id, importId, body) => post(`/loans/${id}/schedule/import/${importId}/extract`, body), loanImportPreview: (id, importId) => get(`/loans/${id}/schedule/import/${importId}/preview`),
  loanImportDiscard: (id, importId) => post(`/loans/${id}/schedule/import/${importId}/discard`, {}), loanImports: id => get(`/loans/${id}/schedule/imports`),
  loanFds: (id, asOn) => get(`/loans/${id}/fds${asOn ? `?as_on=${encodeURIComponent(asOn)}` : ''}`),
  loanWdRecord: (id, fdId, body) => post(`/loans/${id}/fds/${fdId}/withdrawals`, body), loanWdCorrect: (id, fdId, wid, body) => put(`/loans/${id}/fds/${fdId}/withdrawals/${wid}`, body),
  loanWdReverse: (id, fdId, wid, body) => post(`/loans/${id}/fds/${fdId}/withdrawals/${wid}/reverse`, body), loanWdReveal: (id, fdId, wid) => post(`/loans/${id}/fds/${fdId}/withdrawals/${wid}/reveal`, {}),
  loanFdApplicable: (id, applicable, rev) => post(`/loans/${id}/fds/applicable`, { applicable, rev }),
  loanFdSave: (id, body, fdId) => (fdId ? put(`/loans/${id}/fds/${fdId}`, body) : post(`/loans/${id}/fds`, body)), loanFdReveal: (id, fdId) => post(`/loans/${id}/fds/${fdId}/reveal`, {}),
  loanDocTypes: () => get('/loan-docs/types'), loanDocTypeAdd: (name, description) => post('/loan-docs/types', { name, description }), loanDocTree: () => get('/loan-docs/tree'),
  loanDocs: id => get(`/loans/${id}/documents`), loanDocUpload: (id, form, onUploadProgress) => post(`/loans/${id}/documents`, form, { timeout: 300000, onUploadProgress }),
  loanDocVersion: (id, docId, form, onUploadProgress) => post(`/loans/${id}/documents/${docId}/version`, form, { timeout: 300000, onUploadProgress }), loanDocLink: (id, docId, v) => post(`/loans/${id}/documents/${docId}/link-url`, { v }),
  loanDocTable: (id, docId, v) => get(`/loans/${id}/documents/${docId}/v/${v}/table`),
  // Loans → Reports (server/compliance2/loanReports.js, 30 Dec 2026)
  loanReportEmi: params => get('/loan-reports/emi-monthly', params), loanReportDetails: params => get('/loan-reports/details', params),
  loanReportTds: params => get('/loan-reports/emi-tds', params), loanEmiPaid: body => put('/loan-reports/emi-paid', body),
  reportPayments: params => get('/reports/payments', params), reportTrends: params => get('/reports/trends', params), reportTasks: params => get('/reports/tasks', params), reportRecon: (page, params) => get(`/reports/recon/${page}`, params),
};

/** Opens a workspace evidence file through a short-lived signed link */
export async function openFile(fileId) {
  const { url } = await api.fileUrl(fileId);
  await saveFromLink(url);
}

/** Download from an authenticated route (the login token travels in the header) */
export async function download(path, params, fallbackName) {
  try {
    const r = await axios.get(`${B}${path}`, cfg({ params: clean(params), responseType: 'blob', timeout: 300000 }));
    const m = (r.headers['content-disposition'] || '').match(/filename="([^"]+)"/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.data); a.download = m ? m[1] : fallbackName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    if (e?.response?.data instanceof Blob) { let msg; try { msg = JSON.parse(await e.response.data.text()).error; } catch (_) { /* not JSON */ } throw new Error(msg || 'The download failed'); }
    throw e;
  }
}

/** A loan document as a blob (PDF / picture) for the in-app preview — the login token travels in the header; the caller revokes the URL */
export async function loanDocBlobUrl(loanId, docId, v) {
  const { blob } = await fetchFile(`${B}/loans/${loanId}/documents/${docId}/v/${v}/inline`, cfg, 'The preview could not be opened');
  return URL.createObjectURL(blob);
}
/** Opens a loan document's file through a short-lived signed link (the original, as uploaded) */
export async function openLoanDoc(loanId, docId, v) {
  const { url } = await api.loanDocLink(loanId, docId, v);
  await saveFromLink(url);
}

/** Opens a document through a short-lived signed link (valid ~2 minutes, for this user only) */
export async function openDocument(docId, version) {
  const { url } = await api.linkUrl(docId, version);
  await saveFromLink(url);
}

// ── Notice Management (server/compliance2/notices.js, routes /nm/*) ───────────
// In the demo space only, X-NM-As lets one person try the module as another role (Accounts Executive, Finance Manager, CFO, consultant, auditor)
let nmAs = '';
export const setNmAs = v => { nmAs = v || ''; };
export const getNmAs = () => nmAs;
const nmCfg = (extra = {}) => { const c = cfg(extra); if (ctx.space === 'demo' && nmAs) c.headers['X-NM-As'] = nmAs; return c; };
const nget = (p, params) => axios.get(`${B}/nm${p}`, nmCfg({ params: clean(params) })).then(d);
const npost = (p, body, extra) => send('post', `${B}/nm${p}`, body, extra, nmCfg);
const nput = (p, body) => axios.put(`${B}/nm${p}`, body, nmCfg()).then(d);
const nid = id => encodeURIComponent(id);
export const nm = {
  meta: () => nget('/meta'), notices: () => nget('/notices'), check: body => npost('/check', body), notice: id => nget(`/notices/${nid(id)}`), history: id => nget(`/notices/${nid(id)}/history`),
  create: body => npost('/notices', body), update: (id, body) => nput(`/notices/${nid(id)}`, body),
  // assign | status | close | closure-decide | reopen | archive | exposure
  op: (id, op, body) => npost(`/notices/${nid(id)}/${op}`, body || {}), remove: (id, body) => npost(`/notices/${nid(id)}/delete`, body),
  // replies, replies/:rid, replies/:rid/do/:action, extensions, extensions/:xid/decide, hearings[/:hid], orders[/:oid], appeals[/:aid], payments, payments/:pid/reverse|adjust
  sub: (id, path, body) => npost(`/notices/${nid(id)}/${path}`, body || {}), drafts: (id, rid) => nget(`/notices/${nid(id)}/replies/${rid}/drafts`),
  comments: id => nget(`/notices/${nid(id)}/comments`), comment: (id, body) => npost(`/notices/${nid(id)}/comments`, body),
  tasks: () => nget('/tasks'), addTask: (id, body) => npost(`/notices/${nid(id)}/tasks`, body), setTask: (tid, body) => npost(`/tasks/${tid}`, body), approvals: () => nget('/approvals'),
  dashboard: params => nget('/dashboard', params), events: params => nget('/events', params), report: (key, params) => nget(`/reports/${key}`, params),
  notifications: () => nget('/notifications'), readAll: () => npost('/notifications/read', {}), reminders: () => nget('/reminders'),
  docs: id => nget(`/notices/${nid(id)}/documents`), upload: (id, form, onUploadProgress) => npost(`/notices/${nid(id)}/documents`, form, { timeout: 300000, onUploadProgress }),
  version: (id, docId, form, onUploadProgress) => npost(`/notices/${nid(id)}/documents/${docId}/version`, form, { timeout: 300000, onUploadProgress }),
  linkable: id => nget(`/notices/${nid(id)}/linkable`), link: (id, body) => npost(`/notices/${nid(id)}/documents/link`, body), share: (id, docId, share) => npost(`/notices/${nid(id)}/documents/${docId}/share`, { share }),
  linkUrl: (id, docId, v) => npost(`/notices/${nid(id)}/documents/${docId}/link-url`, { v }), repository: () => nget('/documents'),
  importRows: body => npost('/import', body, { timeout: 300000 }),
  saveMaster: (name, records) => nput(`/settings/master/${name}`, { records }), saveConfig: body => nput('/settings/config', body), saveRoles: body => nput('/settings/roles', body),
  ai: (what, body) => npost(`/ai/${what}`, body || {}),
};
const blobError = readError;
/** A notice document as a blob (PDF / picture) for the in-app preview; the caller revokes the URL */
export async function nmDocBlobUrl(id, docId, v) {
  const { blob } = await fetchFile(`${B}/nm/notices/${nid(id)}/documents/${docId}/v/${v}/inline`, nmCfg, 'The preview could not be opened');
  return URL.createObjectURL(blob);
}
/** Opens a notice document (the original file) through a short-lived signed link */
export async function nmOpenDoc(id, docId, v) {
  const { url } = await nm.linkUrl(id, docId, v);
  await saveFromLink(url);
}
/** Every current document of a notice as one ZIP */
export async function nmZip(id, fallbackName) {
  try {
    const r = await axios.get(`${B}/nm/notices/${nid(id)}/documents.zip`, nmCfg({ responseType: 'blob', timeout: 300000 }));
    const m = (r.headers['content-disposition'] || '').match(/filename="([^"]+)"/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.data); a.download = m ? m[1] : fallbackName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) { await blobError(e, 'The download failed'); }
}
