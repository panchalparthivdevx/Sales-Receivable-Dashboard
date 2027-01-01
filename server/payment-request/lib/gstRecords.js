/**
 * Payment Request — stored vendor GST verifications (document "gst", one entry per GSTIN, shared by all companies).
 *
 *   registration  { current, history[] }   what the GST portal's Search Taxpayer page showed, with evidence, verifier and time
 *   returns       { current, history[] }   filing frequency, last periods filed / per-return marks, with evidence, verifier and time
 *
 * A new record never overwrites the old one: the previous record moves to the history.
 */

'use strict';

const store = require('./store');
const files = require('./files');
const G = require('./gstCheck');
const N = require('../../gstr2b/lib/normalize');
const { nowIso, uid, httpError, todayIST } = require('./util');

const slimUser = u => ({ id: String(u.id), name: u.name || u.username || 'unknown' });

function create({ audit = async () => {} } = {}) {
  async function saveEvidence(uploads) {
    const out = [];
    for (const f of uploads || []) {
      const name = files.fixName(f.originalname);
      const chk = files.check(name, f.buffer);
      if (chk.error) throw httpError(400, chk.error);
      const id = uid('f');
      await files.save(id, f.buffer, chk.type);
      out.push({ id, name, size: f.size, type: chk.type });
    }
    return out;
  }

  async function save(kind, gstinRaw, rec, uploads, user) {
    const gstin = N.normGstin(gstinRaw);
    if (!N.gstinInfo(gstin).format_ok) throw httpError(400, 'Not a GSTIN');
    const evidence = await saveEvidence(uploads);
    if (!evidence.length && rec.status !== 'GSTIN Not Available') throw httpError(400, 'Attach the evidence: a screenshot or PDF of what the GST portal shows');
    const full = { ...rec, gstin, evidence, verified_by: slimUser(user), verified_at: nowIso(), source: 'manual' };
    await store.transaction(async tx => {
      const all = await tx.get('gst', {});
      const e = all[gstin] || { registration: { current: null, history: [] }, returns: { current: null, history: [] } };
      if (e[kind].current) e[kind].history = [e[kind].current, ...(e[kind].history || [])].slice(0, 50);
      e[kind].current = full;
      all[gstin] = e;
      tx.set('gst', all);
    });
    await audit({ by: slimUser(user), area: 'gst', key: gstin, action: `gst.${kind}`, detail: kind === 'registration' ? `Registration recorded: ${full.status}${full.taxpayer_type ? ` (${full.taxpayer_type})` : ''}` : `Return filing recorded (${Object.entries(full.upto || {}).map(([k, v]) => `${k} up to ${v}`).join(', ') || `${Object.keys(full.entries || {}).length} marks`})` });
    return full;
  }

  const saveRegistration = (gstin, body, uploads, user) => save('registration', gstin, G.cleanRegistration(body), uploads, user);
  async function saveReturns(gstin, body, uploads, user) {
    const e = (await store.read('gst', {}))[N.normGstin(gstin)];
    const reg = e && e.registration && e.registration.current;
    return save('returns', gstin, G.cleanReturns(body, reg), uploads, user);
  }

  /** Both checks of a GSTIN, evaluated today */
  async function evaluate(gstinRaw, settings, today = todayIST()) {
    const gstin = N.normGstin(gstinRaw);
    const e = (gstin && (await store.read('gst', {}))[gstin]) || { registration: { current: null, history: [] }, returns: { current: null, history: [] } };
    const reg = e.registration.current, ret = e.returns.current;
    return {
      gstin, registration: G.evalRegistration(gstin, reg, settings, today), returns: G.evalReturns(gstin, reg, ret, settings, today),
      records: { registration: reg, returns: ret }, history: { registration: e.registration.history || [], returns: e.returns.history || [] },
    };
  }

  async function fileOwner(fileId) {
    const all = await store.read('gst', {});
    for (const [gstin, e] of Object.entries(all)) for (const kind of ['registration', 'returns']) {
      for (const r of [e[kind].current, ...(e[kind].history || [])]) if (r && (r.evidence || []).some(f => f.id === fileId)) return { gstin, file: r.evidence.find(f => f.id === fileId) };
    }
    return null;
  }

  return { saveRegistration, saveReturns, evaluate, fileOwner };
}

module.exports = { create };
