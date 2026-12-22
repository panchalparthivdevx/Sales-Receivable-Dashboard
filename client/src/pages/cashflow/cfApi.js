import axios from 'axios';
import { withToken } from '../../utils/api';
import { serverErrorText } from '../../utils/serverError';

// Management Cash Flow — server routes in server/cashflow/index.js
const B = '/api/cashflow';
const d = r => {
  if (!r.data || typeof r.data !== 'object') throw new Error('The dashboard server is running an older version — restart it to use Management Cash Flow.');
  return r.data;
};
export const errMsg = e => serverErrorText(e);

export const cf = {
  meta:        ()                 => axios.get(`${B}/meta`).then(d),
  view:        (params)           => axios.get(`${B}/view`, { params }).then(d),
  fyGrid:      (params)           => axios.get(`${B}/fy-grid`, { params }).then(d),
  budgets:     (params)           => axios.get(`${B}/budgets`, { params }).then(d),
  vendors:     (company, q)       => axios.get(`${B}/vendors`, { params: { company, q } }).then(d),
  addBudget:   (body)             => axios.post(`${B}/budgets`, body).then(d),
  saveBudget:  (id, body)         => axios.put(`${B}/budgets/${id}`, body).then(d),
  delBudget:   (id, company)      => axios.delete(`${B}/budgets/${id}`, { params: { company } }).then(d),
  copyBudgets: (body)             => axios.post(`${B}/budgets/copy`, body).then(d),
  savePart:    (key, body)        => axios.put(`${B}/parts/${key}`, body).then(d),
  addInit:     (key, body)        => axios.post(`${B}/parts/${key}/initiations`, body).then(d),
  saveInit:    (key, id, body)    => axios.put(`${B}/parts/${key}/initiations/${id}`, body).then(d),
  delInit:     (key, id, company) => axios.delete(`${B}/parts/${key}/initiations/${id}`, { params: { company } }).then(d),
  saveAdvance: (pid, body)        => axios.put(`${B}/advances/${pid}`, body).then(d),
  addSlip:     (pid, company, file) => { const f = new FormData(); f.append('company', company); f.append('file', file); return axios.post(`${B}/slips/${pid}`, f).then(d); },
  delSlip:     (pid, sha, company) => axios.delete(`${B}/slips/${pid}/${sha}`, { params: { company } }).then(d),
  slipUrl:     (company, pid, sha) => withToken(`${B}/file/${company}/${pid}/${sha}`),
  status:      ()                 => axios.get(`${B}/status`).then(d),
  refresh:     (body)             => axios.post(`${B}/refresh`, body).then(d),
  saveConfig:  (categories)       => axios.put(`${B}/config`, { categories }).then(d),
  accounts:    (company)          => axios.get(`${B}/accounts`, { params: { company } }).then(d),
  audit:       (month)            => axios.get(`${B}/audit`, { params: { month } }).then(d),
  // Cashflow Summary in the user's format (server/cashflow/summaryRoutes.js, 21 Dec 2026): the view; a typed amount
  // ({ company, row, month, field: 'a'|'b'|'c', amount | '' }); outflow lines added to it
  summaryView:   (params)              => axios.get(`${B}/summary/view`, { params }).then(d),
  summarySet:    (body)                => axios.put(`${B}/summary/cells`, body).then(d),
  summaryAddRow: (body)                => axios.post(`${B}/summary/rows`, body).then(d),
  summaryRenameRow: (id, body)         => axios.put(`${B}/summary/rows/${encodeURIComponent(id)}`, body).then(d),
  summaryDelRow: (id, company)         => axios.delete(`${B}/summary/rows/${encodeURIComponent(id)}`, { params: { company } }).then(d),
  // Inflow: Bank Balances, Client Receivables, Other Inflows (server/cashflow/inflowRoutes.js)
  inflowView:    (params)              => axios.get(`${B}/inflow/view`, { params }).then(d),
  // the invoices behind a figure of the combined months (not in the view, to keep it small) — { keys: ['devx:<id>'], as_of } → { invoices }
  inflowInvoices: (body)               => axios.post(`${B}/inflow/invoices`, body).then(d),
  customers:     (company, q)          => axios.get(`${B}/inflow/customers`, { params: { company, q } }).then(d),
  branches:      (company, cust)       => axios.get(`${B}/inflow/branches`, { params: { company, cust } }).then(d),
  bankAccounts:  (company)             => axios.get(`${B}/inflow/bank-accounts`, { params: { company } }).then(d),
  // Item lines (contracts) of a client: Zoho items, add / change (effective from a date, or a correction) / remove, take back a change
  items:         (company, client, q)  => axios.get(`${B}/inflow/items`, { params: { company, client, q } }).then(d),
  addContract:   (id, body)            => axios.post(`${B}/inflow/clients/${encodeURIComponent(id)}/contracts`, body).then(d),
  saveContract:  (id, cid, body)       => axios.put(`${B}/inflow/clients/${encodeURIComponent(id)}/contracts/${cid}`, body).then(d),
  delContract:   (id, cid, company)    => axios.delete(`${B}/inflow/clients/${encodeURIComponent(id)}/contracts/${cid}`, { params: { company } }).then(d),
  // a comment on a month's Difference (client row, or an item line's row when contract is given; empty text removes it)
  saveDiffNote:  (id, body)            => axios.put(`${B}/inflow/clients/${encodeURIComponent(id)}/diff-notes`, body).then(d),
  delVersion:    (id, cid, from, company) => axios.delete(`${B}/inflow/clients/${encodeURIComponent(id)}/contracts/${cid}/versions/${from}`, { params: { company } }).then(d),
  // Download client list (Excel to fill in and import back) → { blob, name }
  clientList:    (company)             => axios.get(`${B}/inflow/client-list`, { params: { company }, responseType: 'blob' })
    .then(r => ({ blob: r.data, name: (/filename="([^"]+)"/.exec(r.headers['content-disposition'] || '') || [])[1] || 'Client list.xlsx' }))
    .catch(async e => { const b = e.response && e.response.data; if (b && typeof b.text === 'function') { try { e.response.data = JSON.parse(await b.text()); } catch { /* not JSON */ } } throw e; }),
  // Rent Expense (the Client Receivables layout for rent and CAM bills — server/cashflow/rentRoutes.js)
  rentView:      (params)              => axios.get(`${B}/rent/view`, { params }).then(d),
  rentSave:      (id, body)            => axios.put(`${B}/rent/rows/${id}`, body).then(d),
  rentDelVersion: (id, from, company)  => axios.delete(`${B}/rent/rows/${id}/versions/${from}`, { params: { company } }).then(d),
  rentImport:    (company, file, dry)  => { const f = new FormData(); f.append('company', company); if (dry) f.append('dry_run', '1'); f.append('file', file); return axios.post(`${B}/rent/import`, f).then(d); },
  rentList:      (company)             => axios.get(`${B}/rent/list`, { params: { company }, responseType: 'blob' })
    .then(r => ({ blob: r.data, name: (/filename="([^"]+)"/.exec(r.headers['content-disposition'] || '') || [])[1] || 'Rent Expense owner list.xlsx' }))
    .catch(async e => { const b = e.response && e.response.data; if (b && typeof b.text === 'function') { try { e.response.data = JSON.parse(await b.text()); } catch { /* not JSON */ } } throw e; }),
  addClient:     (body)                => axios.post(`${B}/inflow/clients`, body).then(d),
  saveClient:    (id, body)            => axios.put(`${B}/inflow/clients/${encodeURIComponent(id)}`, body).then(d),
  delClient:     (id, company)         => axios.delete(`${B}/inflow/clients/${encodeURIComponent(id)}`, { params: { company } }).then(d),
  importClients: (company, file, dry)  => { const f = new FormData(); f.append('company', company); if (dry) f.append('dry_run', '1'); f.append('file', file); return axios.post(`${B}/inflow/import`, f).then(d); },
  addOther:      (body)                => axios.post(`${B}/inflow/others`, body).then(d),
  saveOther:     (id, body)            => axios.put(`${B}/inflow/others/${id}`, body).then(d),
  delOther:      (id, company)         => axios.delete(`${B}/inflow/others/${id}`, { params: { company } }).then(d),
  mapBank:       (rowId, company, zoho_account_id) => axios.put(`${B}/inflow/bank/${rowId}`, { company, zoho_account_id }).then(d),
  inflowConfig:  (body)                => axios.put(`${B}/inflow/config`, body).then(d),
  inflowRefresh: (body)                => axios.post(`${B}/inflow/refresh`, body).then(d),
};

/**
 * The vendor registers in the Client Receivables layout, a line per vendor per branch (server/cashflow/rentRoutes.js SPECS):
 * Electricity Charges (/elec, 18 Dec 2026), Recurring Expense (/recur) and Recurring AMC Expense (/amc) (21 Dec 2026)
 */
const regApi = (path, listName) => ({
  view:       (params)             => axios.get(`${B}/${path}/view`, { params }).then(d),
  save:       (id, body)           => axios.put(`${B}/${path}/rows/${id}`, body).then(d),
  delVersion: (id, from, company)  => axios.delete(`${B}/${path}/rows/${id}/versions/${from}`, { params: { company } }).then(d),
  import:     (company, file, dry) => { const f = new FormData(); f.append('company', company); if (dry) f.append('dry_run', '1'); f.append('file', file); return axios.post(`${B}/${path}/import`, f).then(d); },
  list:       (company)            => axios.get(`${B}/${path}/list`, { params: { company }, responseType: 'blob' })
    .then(r => ({ blob: r.data, name: (/filename="([^"]+)"/.exec(r.headers['content-disposition'] || '') || [])[1] || `${listName}.xlsx` }))
    .catch(async e => { const b = e.response && e.response.data; if (b && typeof b.text === 'function') { try { e.response.data = JSON.parse(await b.text()); } catch { /* not JSON */ } } throw e; }),
});
export const REG_API = {
  electricity: regApi('elec', 'Electricity Charges vendor list'),
  recurring: regApi('recur', 'Recurring Expense vendor list'),
  amc: regApi('amc', 'Recurring AMC Expense vendor list'),
};

// ── Formatting ────────────────────────────────────────────────────────────────
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** ₹ in Indian grouping, whole rupees (tables) */
export const inr = n => {
  if (n == null || n === '' || Number.isNaN(Number(n))) return '—';
  const v = Math.round(Number(n));
  return `${v < 0 ? '−' : ''}₹${Math.abs(v).toLocaleString('en-IN')}`;
};
/** ₹ with paise (details) */
export const inr2 = n => (n == null || n === '' ? '—' : `${Number(n) < 0 ? '−' : ''}₹${Math.abs(Number(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
// The combined months before the opening month (22 Dec 2026): a block keyed "2026-04..2026-10" stands where a month would
const PERIOD_RE = /^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/;
/** "2026-04..2026-10" → { from, to }; a month (or anything else) → null */
export const periodOf = k => { const p = PERIOD_RE.exec(String(k || '')); return p ? { from: p[1], to: p[2] } : null; };
export const isPeriod = k => !!periodOf(k);
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11" → "Nov-26"; a block → "Apr-26 to Oct-26" */
export const monthLabel = m => { const p = periodOf(m); if (p) return `${monthLabel(p.from)} to ${monthLabel(p.to)}`; return m ? `${MON[Number(m.slice(5)) - 1]}-${m.slice(2, 4)}` : '—'; };
/** "2026-11" → "November 2026"; a block → "April 2026 to October 2026" */
export const longMonth = m => { const p = periodOf(m); if (p) return `${longMonth(p.from)} to ${longMonth(p.to)}`; return m ? `${LONG[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}` : ''; };
/** The columns of a tab: the combined months first (view.prior, when the opening month is not April), then the months */
export const columnsOf = view => (view.prior ? [view.prior.key, ...view.months] : view.months);
/** The heading of a column: a month as "Nov-26", the block as "Apr-26 to Oct-26 (Combined Months)" */
export const columnLabel = k => (isPeriod(k) ? `${monthLabel(k)} (Combined Months)` : monthLabel(k));
export const dmy = s => (s ? `${s.slice(8, 10)}-${MON[Number(s.slice(5, 7)) - 1]}-${s.slice(2, 4)}` : '—');
export const fyMonths = fy => { const y = Number(fy.slice(0, 4)); return Array.from({ length: 12 }, (_, i) => { const t = y * 12 + 3 + i; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; }); };
export const fyOfMonth = m => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5)); const s = mo >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
export const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); const t = y * 12 + (mo - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };

export const STATE = {
  paid:         { label: 'Paid',                  tone: 'green' },
  initiated:    { label: 'Initiated — pending',   tone: 'blue' },
  part_paid:    { label: 'Part paid',             tone: 'amber' },
  to_initiate:  { label: 'To initiate',           tone: 'grey' },
  unconfirmed:  { label: 'Initiation unconfirmed', tone: 'amber' },
  not_received: { label: 'Not received',          tone: 'grey' },
};
export const LINK_LABEL = { team: 'linked by team', auto: 'linked automatically', none: 'no budget', missing: 'budget removed' };
