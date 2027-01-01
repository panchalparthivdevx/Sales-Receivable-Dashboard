/**
 * Payment Request → GSTR-2B Missing Bills.
 *
 * Source: GSTR-2B Reco's saved reconciliation results, status "GSTR-2B only" (portal_only) — documents the supplier reported in
 * GSTR-2B that have no bill in Zoho Books. Read only; GSTR-2B Reco's matching and statuses are never changed from here.
 *
 * mb_track remembers every such document by its stable GSTR-2B identity (company | recipient GSTIN | GSTR-2B document id,
 * which stays the same across statement versions and amendments), so there are no duplicates. Each time a reconciliation has
 * been re-run (its version changed) the list is brought up to date:
 *   still GSTR-2B only                         → active (amounts refreshed from the latest statement)
 *   now matched (exact / tolerance / updated)  → Reconciled (history)
 *   now suggested or mismatched                → In Zoho — review pending in GSTR-2B Reco (history)
 *   now excluded in GSTR-2B Reco               → Excluded in GSTR-2B Reco (history)
 *   no longer in any current statement         → No longer in GSTR-2B (history)
 * Attachments, remarks and "Bill booked" live in mb_notes under the same key, so they stay with the document in the history.
 */

'use strict';

const store = require('./store');
const files = require('./files');
const src = require('./g2bSource');
const { nowIso, uid, httpError, s } = require('./util');

const MATCHED = src.MATCHED;
const DOC_TYPE_TEXT = { INV: 'Invoice', CRN: 'Credit Note', DBN: 'Debit Note' };
const STATUS = {
  pending: { label: 'Bill Pending', color: 'red' },
  received: { label: 'Bill Received – Booking Pending', color: 'orange' },
  booked: { label: 'Bill Booked', color: 'green' },
  reconciled: { label: 'Reconciled', color: 'darkgreen' },
  in_books_review: { label: 'In Zoho – review pending in GSTR-2B Reco', color: 'teal' },
  excluded: { label: 'Excluded in GSTR-2B Reco', color: 'grey' },
  gone: { label: 'No longer in GSTR-2B', color: 'grey' },
};
const VENDOR_STATE_TEXT = { not_found: 'Vendor Not Found', review: 'Mapping Review Required', no_category: 'Category Not Defined' };
const EMPTY_TRACK = { versions: {}, items: {}, updated_at: null };
const keyOf = (co, gstin, pid) => `${co}|${gstin}|${pid}`;
const slimUser = u => ({ id: String(u.id), name: u.name || u.username || 'unknown' });

function snapOf(r) {
  const p = r.p[0] || {};
  return {
    supplier: p.supplier || r.supplier_name || '', sgstin: p.gstin || r.supplier_gstin || '', doc_type: r.doc_type || 'INV', section: p.section || '', inv_type: p.inv_type || '',
    no: p.no || '', date: p.date || '', period: p.period || '', amounts: p.amounts || { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 }, value: p.value ?? null, itc: p.itc || '',
    rcm: !!p.rcm, filing_period: p.filing_period || '', filing_date: p.filing_date || '', is_amendment: !!p.is_amendment,
  };
}

function create({ vendorsOf, audit = async () => {}, log = console } = {}) {

  /** Bring mb_track up to date with every saved reconciliation. Writes only when a reconciliation changed. */
  async function refresh(cos) {
    const docs = await src.reconDocs(cos);
    const at = nowIso();
    return store.transaction(async tx => {
      const t = await tx.get('mb_track', EMPTY_TRACK);
      let changed = false;
      for (const { company, gstin, doc } of docs) {
        const vk = `${company.id}|${gstin}`;
        const stamp = `${doc.version}|${doc.ran_at}`;
        if (t.versions[vk] === stamp) continue;
        changed = true;
        const byPid = new Map();
        for (const r of doc.rows) for (const pid of r.portal_ids || []) byPid.set(pid, r);
        for (const r of doc.rows) {
          if (r.status !== 'portal_only' || !r.portal_ids || !r.portal_ids.length) continue;
          const pid = r.portal_ids[0], key = keyOf(company.id, gstin, pid);
          const it = t.items[key];
          if (!it) {
            t.items[key] = { key, company: company.id, company_name: company.name, gstin, pid, state: 'active', g2b_status: 'portal_only', first_seen: at, last_seen: at, left_at: null, matched: null, snap: snapOf(r),
              events: [{ at, to: 'active', text: `Found as GSTR-2B only (reconciliation v${doc.version})` }] };
          } else {
            it.snap = snapOf(r); it.last_seen = at; it.company_name = company.name;
            if (it.state !== 'active') {
              it.events = [...(it.events || []), { at, from: it.state, to: 'active', text: `GSTR-2B only again (reconciliation v${doc.version})` }].slice(-30);
              Object.assign(it, { state: 'active', g2b_status: 'portal_only', left_at: null, matched: null });
            }
          }
        }
        for (const it of Object.values(t.items)) {
          if (it.company !== company.id || it.gstin !== gstin) continue;
          const r = byPid.get(it.pid);
          if (r && r.status === 'portal_only') continue;
          const next = !r ? 'gone' : MATCHED.has(r.status) ? 'reconciled' : r.status === 'excluded' ? 'excluded' : 'in_books_review';
          const b = r && r.b && r.b[0];
          const matched = b ? { no: b.no || '', date: b.date || '', url: b.url || '', status_text: src.STATUS_TEXT[r.status] || r.status } : (r && r.exclusion ? { status_text: `Excluded: ${r.exclusion.text}` } : null);
          if (it.state === next && it.g2b_status === (r ? r.status : null)) continue;
          it.events = [...(it.events || []), { at, from: it.state, to: next, text: r ? `${src.STATUS_TEXT[r.status] || r.status} in GSTR-2B Reco (v${doc.version})` : `Not in the current GSTR-2B statements (v${doc.version})` }].slice(-30);
          if (it.state === 'active') it.left_at = at;
          Object.assign(it, { state: next, g2b_status: r ? r.status : null, matched });
        }
        t.versions[vk] = stamp;
      }
      if (changed) { t.updated_at = at; tx.set('mb_track', t); }
      return { updated_at: t.updated_at, changed };
    });
  }

  /** Which Zoho vendor a supplier GSTIN belongs to, and what to show as its category */
  function vendorFor(coId, gstin, idx, vendorMap) {
    const list = idx.get(gstin) || [];
    const chosen = vendorMap[`${coId}|${gstin}`];
    const pick = chosen && list.find(v => v.id === chosen);
    if (!list.length) return { state: 'not_found', display: VENDOR_STATE_TEXT.not_found, vendor: null, candidates: [] };
    const active = list.filter(v => v.status !== 'inactive');
    const cands = pick ? [pick] : (active.length ? active : list);
    if (cands.length > 1) return { state: 'review', display: VENDOR_STATE_TEXT.review, vendor: null, candidates: cands.map(v => ({ id: v.id, name: v.name, status: v.status, category: v.category })) };
    const v = cands[0];
    if (!v.category) return { state: 'no_category', display: VENDOR_STATE_TEXT.no_category, vendor: { id: v.id, name: v.name }, candidates: [], chosen: !!pick };
    return { state: 'mapped', display: v.category, vendor: { id: v.id, name: v.name }, candidates: [], chosen: !!pick };
  }

  async function vendorIndexes(cos) {
    const out = new Map();
    for (const co of cos) {
      const idx = new Map();
      try {
        const v = await vendorsOf(co);
        for (const x of v.list) if (x.gstin) (idx.get(x.gstin) || idx.set(x.gstin, []).get(x.gstin)).push(x);
        out.set(co.id, { idx, at: v.at, source: v.source });
      } catch (e) { log.warn && log.warn('[payment-request] vendors:', e.message); out.set(co.id, { idx, error: e.message }); }
    }
    return out;
  }

  const attView = a => ({ id: a.id, name: a.name, size: a.size, type: a.type, by: a.by, at: a.at, version: a.version, chain: a.chain, status: a.status, replaced_by: a.replaced_by || null, removed: a.removed || null });

  /** One document as the table shows it */
  function rowOf(it, note, vend, blocking) {
    const a = it.snap.amounts || {};
    const gst = (a.igst || 0) + (a.cgst || 0) + (a.sgst || 0) + (a.cess || 0);
    const atts = (note.attachments || []).filter(x => x.status === 'current');
    const booked = !!(note.booked && note.booked.value);
    const status = it.state !== 'active' ? it.state : booked ? 'booked' : atts.length ? 'received' : 'pending';
    return {
      key: it.key, company: it.company, company_name: it.company_name, gstin: it.gstin, vendor_name: it.snap.supplier, vendor_gstin: it.snap.sgstin,
      vendor_category: vend.display, vendor_state: vend.state, zoho_vendor: vend.vendor, vendor_candidates: vend.candidates,
      doc_type: it.snap.doc_type, doc_type_text: DOC_TYPE_TEXT[it.snap.doc_type] || it.snap.doc_type, section: it.snap.section, amendment: it.snap.is_amendment,
      no: it.snap.no, date: it.snap.date, period: it.snap.period, taxable: a.taxable || 0, igst: a.igst || 0, cgst: a.cgst || 0, sgst: a.sgst || 0, cess: a.cess || 0,
      gst, total: it.snap.value !== null && it.snap.value !== undefined ? it.snap.value : (a.taxable || 0) + gst, total_computed: it.snap.value === null || it.snap.value === undefined,
      sign: it.snap.doc_type === 'CRN' ? -1 : 1, itc: it.snap.itc, rcm: it.snap.rcm, filing_period: it.snap.filing_period, filing_date: it.snap.filing_date,
      attachments: atts.map(attView), versions: (note.attachments || []).length,
      proc_remarks: note.proc_remarks || null, acc_remarks: note.acc_remarks || null, booked: note.booked || { value: false },
      status, status_label: STATUS[status].label, state: it.state, active: it.state === 'active', g2b_status: it.g2b_status, matched: it.matched,
      first_seen: it.first_seen, left_at: it.left_at, blocks_payment: it.state === 'active' && status === 'pending' && blocking.includes(it.snap.doc_type),
    };
  }

  /** Rows of the given companies. view: 'active' | 'history' | 'all' */
  async function rows(cos, settings, { view = 'active' } = {}) {
    const ids = new Set(cos.map(c => c.id));
    const [t, notes, vidx] = [await store.read('mb_track', EMPTY_TRACK), await store.read('mb_notes', {}), await vendorIndexes(cos)];
    const out = [];
    for (const it of Object.values(t.items)) {
      if (!ids.has(it.company)) continue;
      if (view === 'active' && it.state !== 'active') continue;
      if (view === 'history' && it.state === 'active') continue;
      const vi = vidx.get(it.company) || { idx: new Map() };
      out.push(rowOf(it, notes[it.key] || {}, vendorFor(it.company, it.snap.sgstin, vi.idx, settings.vendor_map || {}), settings.blocking_doc_types || []));
    }
    out.sort((a, b) => String(a.period).localeCompare(String(b.period)) || String(a.vendor_name).localeCompare(String(b.vendor_name)) || String(a.no).localeCompare(String(b.no)));
    const vendorsInfo = {};
    for (const [id, v] of vidx) vendorsInfo[id] = { at: v.at || null, source: v.source || null, error: v.error || null };
    return { rows: out, updated_at: t.updated_at, vendors: vendorsInfo };
  }

  /** Active missing bills of one supplier GSTIN in one company that stop a payment request (all periods) */
  async function blockingFor(co, supplierGstin, settings) {
    const t = await store.read('mb_track', EMPTY_TRACK), notes = await store.read('mb_notes', {});
    const out = [];
    for (const it of Object.values(t.items)) {
      if (it.company !== co.id || it.state !== 'active' || it.snap.sgstin !== supplierGstin) continue;
      const r = rowOf(it, notes[it.key] || {}, { display: '', state: '' }, settings.blocking_doc_types || []);
      out.push(r);
    }
    return { all: out, blocking: out.filter(r => r.blocks_payment) };
  }

  // ── changes to one document's notes ──
  async function changeNote(key, user, fn) {
    const t = await store.read('mb_track', EMPTY_TRACK);
    const it = t.items[key];
    if (!it) throw httpError(404, 'This GSTR-2B document is not in the missing-bills list');
    return store.transaction(async tx => {
      const notes = await tx.get('mb_notes', {});
      const n = notes[key] || { key, attachments: [], history: [] };
      const entry = await fn(n, it);
      n.history = [...(n.history || []), { at: nowIso(), by: slimUser(user), ...entry }].slice(-200);
      notes[key] = n;
      tx.set('mb_notes', notes);
      return { note: n, item: it, entry };
    }).then(async r => { await audit({ by: slimUser(user), area: 'missing_bills', key, action: r.entry.action, detail: r.entry.text || '' }); return r; });
  }

  /** Save uploaded files first (outside the transaction), then record them */
  async function storeUploads(uploads) {
    const saved = [];
    for (const f of uploads) {
      const name = files.fixName(f.originalname);
      const chk = files.check(name, f.buffer);
      if (chk.error) throw httpError(400, chk.error);
      saved.push({ name, size: f.size, type: chk.type, buffer: f.buffer });
    }
    for (const f of saved) { f.id = uid('f'); await files.save(f.id, f.buffer, f.type); delete f.buffer; }
    return saved;
  }

  async function attach(key, uploads, user) {
    if (!uploads.length) throw httpError(400, 'Choose at least one file');
    const saved = await storeUploads(uploads);
    return changeNote(key, user, n => {
      for (const f of saved) n.attachments.push({ id: f.id, name: f.name, size: f.size, type: f.type, by: slimUser(user), at: nowIso(), version: 1, chain: f.id, status: 'current' });
      return { action: 'attachment.add', text: `Uploaded ${saved.map(f => f.name).join(', ')}`, after: saved.map(f => f.name).join(', ') };
    });
  }

  async function replace(key, attId, upload, user, reason) {
    if (!upload) throw httpError(400, 'Choose the new file');
    const [f] = await storeUploads([upload]);
    return changeNote(key, user, n => {
      const old = n.attachments.find(a => a.id === attId && a.status === 'current');
      if (!old) throw httpError(404, 'That attachment is not current any more — reload the list');
      old.status = 'replaced'; old.replaced_by = f.id; old.replaced_at = nowIso();
      n.attachments.push({ id: f.id, name: f.name, size: f.size, type: f.type, by: slimUser(user), at: nowIso(), version: (old.version || 1) + 1, chain: old.chain || old.id, status: 'current', replaces: old.id });
      return { action: 'attachment.replace', text: `Replaced ${old.name} (version ${old.version || 1}) with ${f.name}${reason ? ` — ${reason}` : ''}`, before: old.name, after: f.name, remarks: s(reason) };
    });
  }

  async function removeAttachment(key, attId, user, reason) {
    if (!s(reason).trim()) throw httpError(400, 'Give a reason for removing the attachment');
    return changeNote(key, user, n => {
      const old = n.attachments.find(a => a.id === attId && a.status === 'current');
      if (!old) throw httpError(404, 'That attachment is not current any more — reload the list');
      old.status = 'removed'; old.removed = { by: slimUser(user), at: nowIso(), reason: s(reason).trim() };
      return { action: 'attachment.remove', text: `Removed ${old.name} — ${s(reason).trim()}`, before: old.name, remarks: s(reason).trim() };
    });
  }

  async function setRemarks(key, team, text, user) {
    const field = team === 'procurement' ? 'proc_remarks' : team === 'accounts' ? 'acc_remarks' : null;
    if (!field) throw httpError(400, 'Unknown remarks field');
    const v = s(text).trim().slice(0, 2000);
    return changeNote(key, user, n => {
      const before = (n[field] && n[field].text) || '';
      if (before === v) throw httpError(400, 'Nothing changed');
      n[field] = { text: v, by: slimUser(user), at: nowIso() };
      return { action: `remarks.${team}`, text: `${team === 'procurement' ? 'Procurement' : 'Accounts'} Remarks: "${v}"`, before, after: v };
    });
  }

  async function setBooked(key, value, user, reason) {
    const want = value === true;
    return changeNote(key, user, n => {
      const was = !!(n.booked && n.booked.value);
      if (was === want) throw httpError(400, want ? 'Already marked as booked' : 'Not marked as booked');
      if (!want && !s(reason).trim()) throw httpError(400, 'Give a reason for correcting the booking confirmation');
      n.booked = { value: want, by: slimUser(user), at: nowIso(), reason: s(reason).trim() };
      return { action: want ? 'booked.set' : 'booked.clear', text: want ? 'Marked as booked in Zoho Books' : `Booking confirmation corrected (unticked) — ${s(reason).trim()}`, before: was ? 'Booked' : 'Not booked', after: want ? 'Booked' : 'Not booked', remarks: s(reason).trim() };
    });
  }

  async function detail(key) {
    const t = await store.read('mb_track', EMPTY_TRACK), notes = await store.read('mb_notes', {});
    const it = t.items[key];
    if (!it) throw httpError(404, 'Not found');
    const n = notes[key] || {};
    return { item: it, attachments: (n.attachments || []).map(attView), history: n.history || [], events: it.events || [] };
  }

  /** Every file id a note refers to, with its document (to check access before sending a file) */
  async function fileOwner(fileId) {
    const notes = await store.read('mb_notes', {});
    for (const n of Object.values(notes)) { const a = (n.attachments || []).find(x => x.id === fileId); if (a) return { key: n.key, att: a }; }
    return null;
  }

  return { refresh, rows, blockingFor, attach, replace, removeAttachment, setRemarks, setBooked, detail, fileOwner, vendorFor, vendorIndexes };
}

module.exports = { create, STATUS, DOC_TYPE_TEXT, VENDOR_STATE_TEXT, keyOf };
