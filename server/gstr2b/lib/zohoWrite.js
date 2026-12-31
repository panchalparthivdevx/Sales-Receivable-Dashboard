/**
 * GSTR-2B Reco — the ONE change this module makes in Zoho Books (user's request, 31 Dec 2026): the supplier's invoice number on a
 * BILL is set to the number the supplier reported on GSTR-2B, so Books and GSTR-2B carry the same document number.
 *
 * Everything else stays read-only (lib/zohoRead.js has no write method). This file has exactly two writes — PUT the bill's number
 * and POST a comment on that bill — and nothing for vendor credits, expenses, payments, journals or any other document.
 *
 * One update, step by step (4 Zoho calls):
 *   1. GET the bill — its number must still be the one the reconciliation showed (someone may have edited it since the last sync)
 *   2. PUT only { vendor_id, bill_number } — nothing else is sent, so lines, taxes, TDS, dates and custom fields are not touched
 *   3. GET the bill again — the number must be the new one and every other field the same as in step 1; a difference is reported
 *   4. POST a comment on the bill: old → new number, why, and which dashboard user did it (the shared Zoho login hides the person)
 * Writes always use the dashboard's shared Zoho token: a dedicated GSTR2B_ZOHO_REFRESH_TOKEN is meant to be read-only.
 */

'use strict';

const axios = require('axios');
const { sleep } = require('./util');

// Fields Zoho changes by itself on any save, or that only describe the answer — not a change made by this update
const VOLATILE = new Set(['bill_number', 'last_modified_time', 'last_modified_by_id', 'comments', 'documents', 'html_string', 'page_width', 'page_height', 'orientation',
  'template_id', 'template_name', 'template_type', 'can_send_in_mail', 'is_viewed_by_client', 'unprocessed_payment_amount', 'last_modified_by']);

/** Top-level fields whose values differ between two copies of a document (deep, order-sensitive JSON comparison) */
function changedFields(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const out = [];
  for (const k of keys) {
    if (VOLATILE.has(k)) continue;
    if (JSON.stringify((before || {})[k] ?? null) !== JSON.stringify((after || {})[k] ?? null)) out.push(k);
  }
  return out.sort();
}

function create(deps = {}) {
  const http = deps.http || axios;
  const env = deps.env || process.env;
  const zoho = deps.zoho || (() => require('../../zoho'));
  const zr = deps.zr;                                               // the module's paced reader (lib/zohoRead.js) for the two GETs
  const wait = deps.sleep || sleep;
  if (!zr) throw new Error('zohoWrite needs the Zoho reader');

  async function send(method, org, path, data) {
    if (!org) throw new Error('A Zoho organisation id is required');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const token = await (typeof zoho === 'function' ? zoho() : zoho).getAccessToken();
        const res = await http.request({ method, url: `${env.ZOHO_API_DOMAIN}/books/v3${path}`, params: { organization_id: org }, data: JSON.stringify(data),
          headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' }, timeout: 45000 });
        if (res.data && res.data.code !== undefined && res.data.code !== 0) throw Object.assign(new Error(res.data.message || 'Zoho refused the change'), { response: { status: res.status, data: res.data } });
        return res.data;
      } catch (e) {
        const st = e.response && e.response.status;
        if (st === 429 && attempt < 2) { await wait(Math.min(parseInt((e.response.headers || {})['retry-after'] || '20', 10), 60) * 1000); continue; }
        throw e;
      }
    }
  }

  /**
   * Set a bill's number to the GSTR-2B number. Resolves to { before, after, changed_other, comment_ok, comment_error }; throws with a
   * plain message when the bill cannot be changed (and then nothing was changed, except where the message says otherwise).
   */
  async function updateBillNumber(org, billId, { from, to, comment }) {
    const want = String(to || '').trim(), was = String(from ?? '').trim();
    if (!want) throw new Error('The GSTR-2B document number is empty');
    if (want.length > 100) throw new Error('The GSTR-2B document number is longer than Zoho allows (100 characters)');
    const copy = x => (x ? JSON.parse(JSON.stringify(x)) : x);                     // our own copies: a client that hands out one object cannot hide a change
    const before = copy((await zr.get(org, `/bills/${billId}`, {}, { paceMs: 300 })).bill);
    if (!before) throw new Error('Zoho did not return the bill');
    const now = String(before.bill_number ?? '').trim();
    if (now === want) return { before, after: before, changed_other: [], already: true, comment_ok: false };
    if (now !== was) throw new Error(`The bill number in Zoho is now "${now}", not "${was}" — it was changed after the last sync. Nothing was changed; refresh the row and look again.`);
    if (before.status === 'void') throw new Error('The bill is void in Zoho — nothing was changed');
    await send('put', org, `/bills/${billId}`, { vendor_id: before.vendor_id, bill_number: want });
    const after = copy((await zr.get(org, `/bills/${billId}`, {}, { paceMs: 300 })).bill);
    if (!after || String(after.bill_number ?? '').trim() !== want) throw new Error(`Zoho accepted the change but the bill still shows "${after ? after.bill_number : '?'}" — check the bill in Zoho`);
    const changed_other = changedFields(before, after);
    let comment_ok = false, comment_error = '';
    if (comment) {
      try { await send('post', org, `/bills/${billId}/comments`, { description: String(comment).slice(0, 2000) }); comment_ok = true; }
      catch (e) { comment_error = errText(e); }
    }
    return { before, after, changed_other, comment_ok, comment_error };
  }

  return { updateBillNumber };
}

const errText = e => {
  const d = e && e.response && e.response.data;
  return d && d.message ? `Zoho: ${d.message}${d.code ? ` (code ${d.code})` : ''}` : (e && e.message) || 'Zoho request failed';
};

module.exports = { create, changedFields, errText, VOLATILE };
