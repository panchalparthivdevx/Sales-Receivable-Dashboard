/**
 * Payment Request — document store (same two modes and the same safety rules as Compliance Vr.2.0's store).
 *
 *   office PC (no DATABASE_URL)  JSON files in server/payment-request/data (or PR_DATA_DIR), each written atomically
 *   Vercel + Neon                rows in kv_store, keys prefixed "pr_"
 *
 * Keys
 *   settings              stage names, company access, validity, due-date extensions, vendor mapping decisions
 *   guard                 a counter every payment-request change writes, so two changes made at the same moment (even on two
 *                         server instances) can never both pass the PO-balance check: the second is re-run on fresh data
 *   counter               last Payment Request number per financial year
 *   requests_<FY>         payment requests created in that financial year (lines, approvals, remarks, history)
 *   mb_track              GSTR-2B-only documents seen in GSTR-2B Reco: active now, or what became of them (history)
 *   mb_notes              bill attachments, Procurement / Accounts remarks and "Bill booked" per missing bill
 *   gst                   vendor GST registration and return-filing verifications (per GSTIN, with history and evidence)
 *   po_index_<company>    a slim list of the company's Zoho purchase orders (branch, project, vendor, status) for the pickers
 *   vendors_<company>     vendor master copy, only for a company without central sync data
 *   audit_<YYYY_MM>       module audit trail (missing-bill changes, GST verifications, settings)
 *
 * Every change goes through transaction(): one at a time inside this process, and on Neon all documents a change touched are
 * written in one database transaction that succeeds only if none of them was changed by another instance meanwhile (otherwise
 * the change is re-run on fresh data, up to 3 times). A throw writes nothing. A failed read throws — never taken for "empty".
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { clone, httpError } = require('./util');

const PREFIX = 'pr_';
let opts = { dir: process.env.PR_DATA_DIR || path.join(__dirname, '..', 'data'), useDb: null, db: null };
let _db = null;
const db = () => opts.db || _db || (_db = require('../../db'));
const useDb = () => (opts.useDb === null ? db().USE_DB : opts.useDb);
const textCache = new Map();

function configure(o) { opts = { ...opts, ...o }; textCache.clear(); }
const safeKey = k => { if (!/^[A-Za-z0-9_.-]+$/.test(k)) throw new Error(`Invalid store key "${k}"`); return k; };
const fileOf = k => path.join(opts.dir, `${safeKey(k)}.json`);
const isAudit = k => (/^audit_/.test(k) ? 1 : 0);

function readLocalText(key) {
  if (textCache.has(key)) return textCache.get(key);
  let text;
  try { text = fs.readFileSync(fileOf(key), 'utf8').replace(/^﻿/, ''); }
  catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`Payment Request store file ${key}.json could not be read: ${e.message}`); }
  textCache.set(key, text);
  return text;
}

async function readStamped(key) {
  safeKey(key);
  if (useDb()) return db().readJSONStamped(`${PREFIX}${key}`);
  const text = readLocalText(key);
  return { value: text === null ? undefined : JSON.parse(text), at: text === null ? null : 'local' };
}

/** A document (a fresh copy), or `def` when it does not exist */
async function read(key, def = null) {
  const { value } = await readStamped(key);
  return value === undefined || value === null ? clone(def) : value;
}

function writeLocal(key, value) {
  fs.mkdirSync(opts.dir, { recursive: true });
  const file = fileOf(key);
  const text = JSON.stringify(value);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  textCache.set(key, text);
}

let chain = Promise.resolve();
function withLock(fn) {
  const run = chain.then(() => fn());
  chain = run.catch(() => {});
  return run;
}

/**
 * Run `fn(tx)` exclusively. tx.get(key, def) loads a document once per transaction (a private copy); tx.set(key, value) marks
 * it to be written after fn resolves. Keep slow work (Zoho calls) OUTSIDE: fn may be re-run when another instance wrote first.
 */
function transaction(fn, { retries = 3 } = {}) {
  return withLock(async () => {
    for (let attempt = 0; ; attempt++) {
      const loaded = new Map(), stamps = new Map(), dirty = new Set();
      const tx = {
        async get(key, def) {
          safeKey(key);
          if (!loaded.has(key)) {
            const { value, at } = await readStamped(key);
            loaded.set(key, value === undefined || value === null ? clone(def) : value);
            stamps.set(key, at);
          }
          return loaded.get(key);
        },
        set(key, value) { safeKey(key); if (!stamps.has(key)) stamps.set(key, undefined); loaded.set(key, value); dirty.add(key); },
        attempt,
      };
      const result = await fn(tx);
      if (!dirty.size) return result;
      const keys = [...dirty].sort((a, b) => isAudit(a) - isAudit(b));
      if (!useDb()) { for (const k of keys) writeLocal(k, loaded.get(k)); return result; }
      for (const k of keys) if (stamps.get(k) === undefined) stamps.set(k, (await db().readJSONStamped(`${PREFIX}${k}`)).at);
      const ok = await db().writeJSONManyIfUnchanged(keys.map(k => ({ key: `${PREFIX}${k}`, value: loaded.get(k), at: stamps.get(k) })));
      if (ok) return result;
      if (attempt >= retries) throw httpError(409, 'Someone else saved a change at the same moment, so nothing was saved. Please try again.');
    }
  });
}

/** Keys beginning with a prefix (without the database prefix) */
async function list(prefix = '') {
  if (useDb()) return (await db().listKeys(`${PREFIX}${prefix}`)).map(r => r.key.slice(PREFIX.length));
  try { return fs.readdirSync(opts.dir).filter(f => f.endsWith('.json') && f.startsWith(prefix)).map(f => f.slice(0, -5)); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

module.exports = { configure, read, transaction, list, useDb, safeKey, dataDir: () => opts.dir };
