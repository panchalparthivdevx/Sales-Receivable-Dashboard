import axios from 'axios';

// Payment Request — server routes in server/payment-request/index.js
const B = '/api/payment-request';
const d = r => {
  if (!r.data || typeof r.data !== 'object') throw new Error('The dashboard server is running an older version — restart it to use Payment Request.');
  return r.data;
};
export const errMsg = e => e?.response?.data?.error || e?.message || 'Something went wrong';

const fd = (fields, files, field = 'files') => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields || {})) f.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  for (const file of files || []) f.append(field, file);
  return f;
};

/** A stored file as a blob URL (the login travels in the header, so links cannot be used directly) */
export async function fileBlobUrl(id) {
  const r = await axios.get(`${B}/file/${id}`, { params: { inline: 1 }, responseType: 'blob', timeout: 120000 });
  return URL.createObjectURL(r.data);
}
export async function downloadFile(id, name) {
  const r = await axios.get(`${B}/file/${id}`, { responseType: 'blob', timeout: 120000 });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.data); a.download = name || 'file';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export const pr = {
  meta: () => axios.get(`${B}/meta`).then(d),
  // Tab 1
  mbRows: view => axios.get(`${B}/mb/rows`, { params: { view }, timeout: 180000 }).then(d),
  mbDetail: key => axios.get(`${B}/mb/detail`, { params: { key } }).then(d),
  mbAttach: (key, files) => axios.post(`${B}/mb/attach`, fd({ key }, files), { timeout: 300000 }).then(d),
  mbReplace: (key, att_id, file, reason) => axios.post(`${B}/mb/replace`, fd({ key, att_id, reason }, [file]), { timeout: 300000 }).then(d),
  mbRemove: (key, att_id, reason) => axios.post(`${B}/mb/remove`, { key, att_id, reason }).then(d),
  mbRemarks: (key, team, text) => axios.put(`${B}/mb/remarks`, { key, team, text }).then(d),
  mbBooked: (key, value, reason) => axios.put(`${B}/mb/booked`, { key, value, reason }).then(d),
  mbVendorMap: (company, gstin, vendor_id) => axios.put(`${B}/mb/vendor-map`, { company, gstin, vendor_id }).then(d),
  // GST
  gst: gstin => axios.get(`${B}/gst/${gstin}`, { timeout: 120000 }).then(d),
  gstRegistration: (gstin, data, files) => axios.post(`${B}/gst/${gstin}/registration`, fd({ data }, files, 'evidence'), { timeout: 300000 }).then(d),
  gstReturns: (gstin, data, files) => axios.post(`${B}/gst/${gstin}/returns`, fd({ data }, files, 'evidence'), { timeout: 300000 }).then(d),
  gstSchedule: (gstin, segments) => axios.post(`${B}/gst/${gstin}/schedule`, { segments }).then(d),
  // Tab 2 pickers
  branches: company => axios.get(`${B}/setup/branches`, { params: { company }, timeout: 300000 }).then(d),
  projects: (company, branch) => axios.get(`${B}/setup/projects`, { params: { company, branch }, timeout: 300000 }).then(d),
  vendors: (company, branch, project, all) => axios.get(`${B}/setup/vendors`, { params: { company, branch, project, all: all ? 1 : undefined }, timeout: 300000 }).then(d),
  vendor: params => axios.get(`${B}/vendor`, { params, timeout: 300000 }).then(d),
  // Tab 2 requests
  requests: () => axios.get(`${B}/requests`, { timeout: 120000 }).then(d),
  request: id => axios.get(`${B}/requests/${id}`).then(d),
  create: body => axios.post(`${B}/requests`, body, { timeout: 300000 }).then(d),
  update: (id, body) => axios.put(`${B}/requests/${id}`, body, { timeout: 300000 }).then(d),
  validate: id => axios.post(`${B}/requests/${id}/validate`, {}, { timeout: 300000 }).then(d),
  submit: id => axios.post(`${B}/requests/${id}/submit`, {}, { timeout: 300000, validateStatus: s => s === 200 || s === 409 }).then(d),
  cancel: (id, remarks) => axios.post(`${B}/requests/${id}/cancel`, { remarks }).then(d),
  action: (id, body) => axios.post(`${B}/requests/${id}/action`, body, { timeout: 300000 }).then(d),
  addDocs: (id, files) => axios.post(`${B}/requests/${id}/docs`, fd({}, files), { timeout: 300000 }).then(d),
  removeDoc: (id, file_id, reason) => axios.post(`${B}/requests/${id}/docs/remove`, { file_id, reason }).then(d),
  compliance: id => axios.get(`${B}/requests/${id}/compliance`, { timeout: 300000 }).then(d),
  // settings
  saveSettings: body => axios.put(`${B}/settings`, body).then(d),
  audit: month => axios.get(`${B}/audit`, { params: { month } }).then(d),
};
