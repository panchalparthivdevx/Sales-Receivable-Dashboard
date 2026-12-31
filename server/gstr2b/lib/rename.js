/**
 * GSTR-2B Reco — "Update number in Zoho": which rows qualify (pure functions, no I/O). User's choices, 31 Dec 2026:
 *   - a reviewer clicks and confirms (never automatic), one row or the ticked rows
 *   - only a SUGGESTED match (rule R4) of one Zoho bill and one GSTR-2B document whose supplier GSTIN, document type and supplier
 *     invoice date are the same and whose taxes (IGST, CGST, SGST, cess) are each within tolerance (±₹3) — only the number differs
 *   - only users with the "update document numbers in Zoho" tick (g2b_rename)
 * After the change the pair is kept as a reviewer's link marked `renamed`; the matcher shows it as
 * "Matched after Updation of Document Number" while Zoho still carries the GSTR-2B number (lib/match.js, rule UPD).
 */

'use strict';

const N = require('./normalize');
const { TAX_COMPONENTS } = require('./money');

/** { ok, why, from, to } for one reconciliation row (as stored: status, rule, flags, within, b[], p[]) */
function check(row) {
  const no = (ok, why) => ({ ok, why, from: row.b && row.b[0] ? row.b[0].no : '', to: row.p && row.p[0] ? row.p[0].no : '' });
  if (row.status !== 'suggested') return no(false, 'Only a suggested match can have its number updated in Zoho.');
  if (row.rule === 'X1') return no(false, 'The supplier GSTIN is not the same in Zoho and GSTR-2B — correct the vendor\'s GSTIN in Zoho first.');
  if (row.rule === 'R6') return no(false, 'Several documents are grouped together — this needs a manual check.');
  if (row.rule !== 'R4') return no(false, 'Only a suggested match of one bill and one GSTR-2B document can be updated.');
  if ((row.b || []).length !== 1 || (row.p || []).length !== 1) return no(false, 'Only a pair of one bill and one GSTR-2B document can be updated.');
  const b = row.b[0], p = row.p[0];
  if (b.kind !== 'bill') return no(false, b.kind === 'vendor_credit' ? 'Vendor credits are not updated from here — change the number in Zoho.' : 'Only bills are updated from here — change this document in Zoho.');
  if (row.doc_type !== 'INV') return no(false, 'Only invoices (bills) are updated from here.');
  if (!b.gstin || b.gstin !== p.gstin) return no(false, 'The supplier GSTIN is not the same in Zoho and GSTR-2B.');
  if (b.date_assumed) return no(false, 'The bill has no supplier invoice date in Zoho (the posting date is shown) — the dates cannot be compared.');
  if (!b.date || b.date !== p.date) return no(false, `The invoice dates differ (Zoho ${b.date || '—'}, GSTR-2B ${p.date || '—'}).`);
  if ((row.flags || []).includes('tax_type_mismatch')) return no(false, 'IGST and CGST/SGST are not charged the same way on both sides.');
  if ((row.flags || []).includes('ambiguous')) return no(false, 'More than one document could be the match — this needs a manual check.');
  if (!row.within || TAX_COMPONENTS.some(c => !row.within[c])) return no(false, 'A tax amount differs by more than the tolerance (±₹3).');
  const to = String(p.no || '').trim(), from = String(b.no || '').trim();
  if (!to) return no(false, 'GSTR-2B carries no document number.');
  if (to === from) return no(false, 'The numbers are already the same.');
  return { ok: true, why: '', from, to };
}

/** Another bill of the same vendor (or supplier GSTIN) already carrying the new number — Zoho would then hold two bills with one number */
function duplicateOf(target, rows) {
  const b = target.b[0], want = N.normDocNo(target.p[0].no);
  for (const r of rows) for (const v of r.b || []) {
    if (v.id === b.id || v.kind !== 'bill') continue;
    const sameVendor = (b.vendor_id && v.vendor_id === b.vendor_id) || (b.gstin && v.gstin === b.gstin);
    if (sameVendor && N.normDocNo(v.no) === want) return v;
  }
  return null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-05" → "May 2026" */
const periodText = p => (/^\d{4}-\d{2}$/.test(p || '') ? `${MONTHS[+p.slice(5, 7) - 1]} ${p.slice(0, 4)}` : '');

/** The comment written on the bill in Zoho */
const commentText = ({ from, to, period, gstin, by }) =>
  `Bill number changed from "${from}" to "${to}" to match the supplier's GSTR-2B${period ? ` (${period})` : ''}${gstin ? ` for GSTIN ${gstin}` : ''}. Done by ${by} in Finance Suite → GSTR-2B Reco.`;

module.exports = { check, duplicateOf, commentText, periodText };
