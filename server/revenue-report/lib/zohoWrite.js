/**
 * Revenue Report — writing the user's label edits to Zoho Books (the user's decision, 25 Dec 2026: labels only; Discount and TDS stay in
 * the dashboard, so no edit here may change an invoice's amounts).
 *
 *   invoice custom field   PUT /invoice/{id}/customfields  { custom_fields: [ {customfield_id, value} ] }  (Zoho's "Update custom field in
 *                          existing invoices"; live 26 Dec 2026: PUT /invoices/{id}/customfields = "method not allowed" (37), a bare array =
 *                          "JSON is not well formed" (1038)). When Zoho does not take it, or takes it without changing the field, the
 *                          documented whole-invoice update below is used with the invoice's custom_fields.
 *   invoice line           PUT /invoices/{id} with every line copied from a fresh GET (line_item_id kept) and only the one field changed:
 *                          account_id, the No of Seat item custom field, or the Line Item Month reporting tag
 *   credit note line       PUT /creditnotes/{id} the same way (No of Seat)
 *
 * Every write reads the document again afterwards and checks: the field holds the new value, the line ids are the same, and the
 * sub total, tax, total and each line's item total did not move. A change in money is reported loudly (it should never happen).
 */

'use strict';

const axios = require('axios');

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const same = (a, b) => Math.abs(num(a) - num(b)) < 0.005;

class WriteError extends Error { constructor(m, extra = {}) { super(m); this.name = 'WriteError'; Object.assign(this, extra); } }

function create(deps = {}) {
  const http = deps.http || axios;
  const env = deps.env || process.env;
  const zoho = deps.zoho || (() => require('../../zoho'));

  async function call(method, org, path, { params = {}, data } = {}) {
    const token = await (typeof zoho === 'function' ? zoho() : zoho).getAccessToken();
    const res = await http.request({
      method, url: `${env.ZOHO_API_DOMAIN}/books/v3${path}`, params: { ...params, organization_id: org }, timeout: 45000,
      headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
      ...(data === undefined ? {} : { data: JSON.stringify(data) }),
    });
    return res.data;
  }
  const errText = e => { const d = e.response && e.response.data; return d && d.message ? `Zoho: ${d.message}${d.code ? ` (code ${d.code})` : ''}` : `Zoho request failed: ${e.message}`; };
  // Zoho does not know this way of asking: no such address (5), "method not allowed" (37), or a body shape it does not read (1038)
  const isNoSuchUrl = e => !!e.response && (e.response.status === 404 || e.response.status === 405
    || (e.response.data && ([5, 37, 1038].includes(e.response.data.code) || /invalid url|method .* is not allowed|not well formed/i.test(e.response.data.message || ''))));

  const getInvoice = async (org, id) => (await call('get', org, `/invoices/${id}`)).invoice;
  const getCreditNote = async (org, id) => (await call('get', org, `/creditnotes/${id}`)).creditnote;

  /** A line as Zoho's update takes it, copied from the document's own detail */
  function copyLine(l) {
    const o = { line_item_id: l.line_item_id, name: l.name, description: l.description, item_order: l.item_order, rate: l.rate, quantity: l.quantity, discount: l.discount,
      account_id: l.account_id };
    if (l.item_id) o.item_id = l.item_id;
    if (l.unit) o.unit = l.unit;
    if (l.hsn_or_sac) o.hsn_or_sac = l.hsn_or_sac;
    if (l.product_type) o.product_type = l.product_type;
    if (l.tax_id) o.tax_id = l.tax_id;
    if (l.tax_exemption_id) o.tax_exemption_id = l.tax_exemption_id;
    if (l.tds_tax_id) o.tds_tax_id = l.tds_tax_id;
    if (l.project_id) o.project_id = l.project_id;
    if (l.reverse_charge_tax_id) o.reverse_charge_tax_id = l.reverse_charge_tax_id;
    if (l.location_id) o.location_id = l.location_id;
    if (l.gst_treatment_code) o.gst_treatment_code = l.gst_treatment_code;
    if (l.invoice_id) o.invoice_id = l.invoice_id;
    if (l.invoice_item_id) o.invoice_item_id = l.invoice_item_id;
    o.item_custom_fields = (l.item_custom_fields || []).filter(c => c.customfield_id).map(c => ({ customfield_id: c.customfield_id, value: c.value }));
    o.tags = (l.tags || []).filter(t => t.tag_id).map(t => ({ tag_id: t.tag_id, tag_option_id: t.tag_option_id }));
    return o;
  }
  /** The document-level settings that decide money, sent back exactly as they are */
  function moneySettings(d) {
    const out = {};
    // not tax_treatment: Zoho reads it back with the GST treatment's value but an Indian organisation's update refuses it
    // ("Invalid value passed for tax_treatment", live 26 Dec 2026); gst_treatment carries it
    for (const k of ['discount', 'is_discount_before_tax', 'discount_type', 'is_inclusive_tax', 'adjustment', 'adjustment_description', 'place_of_supply', 'gst_treatment', 'gst_no']) {
      if (d[k] !== undefined && d[k] !== null && d[k] !== '') out[k] = d[k];
    }
    if (num(d.shipping_charge)) out.shipping_charge = d.shipping_charge;
    if (d.location_id) out.location_id = d.location_id;
    return out;
  }
  function body(doc, kind, lineId, change) {
    const lines = (doc.line_items || []).map(copyLine);
    if (lineId) {
      const l = lines.find(x => String(x.line_item_id) === String(lineId));
      if (!l) throw new WriteError('That line is no longer on the document in Zoho — refresh the report and try again.');
      change(l);
    }
    const b = { customer_id: doc.customer_id, line_items: lines, ...moneySettings(doc) };
    b.custom_fields = (doc.custom_fields || []).filter(c => c.customfield_id).map(c => ({ customfield_id: c.customfield_id, value: c.value }));
    if (kind === 'cn') { b.creditnote_number = doc.creditnote_number; b.date = doc.date; }
    return b;
  }

  /** Did anything that is money move, or did a line get a new id? */
  function moneyCheck(before, after) {
    const problems = [];
    for (const k of ['sub_total', 'tax_total', 'total']) if (!same(before[k], after[k])) problems.push(`${k.replace('_', ' ')} ${num(before[k])} → ${num(after[k])}`);
    const bl = before.line_items || [], al = after.line_items || [];
    if (bl.length !== al.length) problems.push(`number of lines ${bl.length} → ${al.length}`);
    const aById = new Map(al.map(l => [String(l.line_item_id), l]));
    for (const l of bl) {
      const a = aById.get(String(l.line_item_id));
      if (!a) { problems.push(`line "${l.name}" has a new id in Zoho`); continue; }
      if (!same(l.item_total, a.item_total)) problems.push(`line "${l.name}" total ${num(l.item_total)} → ${num(a.item_total)}`);
    }
    return problems;
  }

  async function updateDoc(org, kind, id, before, b) {
    const path = kind === 'cn' ? `/creditnotes/${id}` : `/invoices/${id}`;
    const params = kind === 'cn' ? { ignore_auto_number_generation: true } : {};
    try { await call('put', org, path, { params, data: b }); }
    catch (e) { throw new WriteError(errText(e), { zoho: true }); }
    const after = kind === 'cn' ? await getCreditNote(org, id) : await getInvoice(org, id);
    return { after, problems: moneyCheck(before, after) };
  }

  /** Invoice custom field (dropdown / text) */
  async function setInvoiceCustomField(org, id, field, value) {
    const before = await getInvoice(org, id);
    if (!before) throw new WriteError('Zoho returned no invoice');
    const valueOf = inv => { const c = (inv.custom_fields || []).find(x => String(x.customfield_id || x.field_id) === String(field.id) || x.api_name === field.api); return String(c ? c.value : '').trim(); };
    let method = '', after, problems;
    try {
      await call('put', org, `/invoice/${id}/customfields`, { data: { custom_fields: [{ customfield_id: field.id, value }] } });
      after = await getInvoice(org, id);
      if (valueOf(after) === String(value).trim()) { method = '/invoice/{id}/customfields'; problems = moneyCheck(before, after); }
    } catch (e) { if (!isNoSuchUrl(e)) throw new WriteError(errText(e), { zoho: true }); }
    if (!method) {
      const b = body(before, 'inv', null);
      const cf = b.custom_fields.find(c => String(c.customfield_id) === String(field.id));
      if (cf) cf.value = value; else b.custom_fields.push({ customfield_id: field.id, value });
      ({ after, problems } = await updateDoc(org, 'inv', id, before, b));
      method = 'PUT /invoices/{id}';
    }
    const now = (after.custom_fields || []).find(c => String(c.customfield_id || c.field_id) === String(field.id) || c.api_name === field.api);
    const ok = String(now ? now.value : '').trim() === String(value).trim();
    return { ok, method, after, problems, message: ok ? '' : `Zoho accepted the change but the field now reads "${now ? now.value : ''}"` };
  }

  /** One field of one invoice line: { account_id } | { seat: {cf_id, value} } | { tag: {tag_id, option_id} } */
  async function setInvoiceLine(org, id, lineId, change) {
    const before = await getInvoice(org, id);
    if (!before) throw new WriteError('Zoho returned no invoice');
    const b = body(before, 'inv', lineId, l => applyChange(l, change));
    const { after, problems } = await updateDoc(org, 'inv', id, before, b);
    return { ok: lineHas(after, lineId, change), method: 'PUT /invoices/{id}', after, problems };
  }
  async function setCreditNoteLine(org, id, lineId, change) {
    const before = await getCreditNote(org, id);
    if (!before) throw new WriteError('Zoho returned no credit note');
    const b = body(before, 'cn', lineId, l => applyChange(l, change));
    const { after, problems } = await updateDoc(org, 'cn', id, before, b);
    return { ok: lineHas(after, lineId, change), method: 'PUT /creditnotes/{id}', after, problems };
  }

  function applyChange(l, change) {
    if (change.account_id) l.account_id = change.account_id;
    if (change.seat) {
      const f = l.item_custom_fields.find(c => String(c.customfield_id) === String(change.seat.cf_id));
      if (f) f.value = change.seat.value; else l.item_custom_fields.push({ customfield_id: change.seat.cf_id, value: change.seat.value });
    }
    if (change.tag) {
      const t = l.tags.find(x => String(x.tag_id) === String(change.tag.tag_id));
      if (t) t.tag_option_id = change.tag.option_id; else l.tags.push({ tag_id: change.tag.tag_id, tag_option_id: change.tag.option_id });
    }
  }
  function lineHas(doc, lineId, change) {
    const l = (doc.line_items || []).find(x => String(x.line_item_id) === String(lineId));
    if (!l) return false;
    if (change.account_id && String(l.account_id) !== String(change.account_id)) return false;
    if (change.seat) { const f = (l.item_custom_fields || []).find(c => String(c.customfield_id) === String(change.seat.cf_id)); if (!f || num(f.value) !== num(change.seat.value)) return false; }
    if (change.tag) { const t = (l.tags || []).find(x => String(x.tag_id) === String(change.tag.tag_id)); if (!t || String(t.tag_option_id) !== String(change.tag.option_id)) return false; }
    return true;
  }

  return Object.freeze({ setInvoiceCustomField, setInvoiceLine, setCreditNoteLine, getInvoice, getCreditNote, copyLine, moneyCheck, errText });
}

module.exports = { create, WriteError };
