/**
 * Evidence files at rest: encrypted (AES-256-GCM), stored once per content (named by the SHA-256 of the original bytes),
 * never overwritten. Deleted only by remove(): Company Master Documents → "Replace Current Document" (18 Dec 2026), and only when
 * no record of the space still uses the content (index.js purgeReplaced checks).
 *
 *   office PC   server/compliance2/files/<space>/<sha256>.c2e  (or C2_FILES_DIR)
 *   Vercel      private Blob "compliance2/<space>/<sha256>.c2e" (server/file-store.js) — readable only through the module
 *
 * Key: C2_FILE_KEY (64 hex characters, i.e. 32 random bytes) — REQUIRED for the live space; keep a copy of it apart from
 * the data backups (without it the files cannot be read). The demo space, which holds sample files only, uses a key derived
 * from JWT_SECRET when C2_FILE_KEY is not set.
 * File layout: "C2E1" · key id (1 byte) · IV (12) · tag (16) · ciphertext.
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const U = require('./util');

let opts = { dir: process.env.C2_FILES_DIR || path.join(__dirname, '..', 'files'), blob: undefined, env: process.env };
let _blob = null;
const blob = () => {
  if (opts.blob !== undefined) return opts.blob;
  if (!_blob) _blob = require('../../file-store');
  return _blob.enabled ? _blob : null;
};
const configure = o => { opts = { ...opts, ...o }; };
const MAGIC = Buffer.from('C2E1');

function keyFor(space) {
  const k = opts.env.C2_FILE_KEY;
  if (k && /^[0-9a-f]{64}$/i.test(k)) return { id: 1, key: Buffer.from(k, 'hex') };
  if (space === 'demo' && opts.env.JWT_SECRET) return { id: 2, key: Buffer.from(crypto.hkdfSync('sha256', opts.env.JWT_SECRET, 'compliance2', 'demo-file-key', 32)) };
  throw U.httpError(503, k ? 'C2_FILE_KEY must be 64 hexadecimal characters' : 'Documents cannot be stored yet: the encryption key C2_FILE_KEY is not set on the server (see the module README, "Setup").');
}
function keyById(id, space) {
  if (id === 1) return keyFor('live').key;
  if (id === 2 && space === 'demo') return keyFor('demo').key;
  throw U.httpError(500, 'This file was encrypted with a key that is not available');
}
const status = () => ({ live_key: /^[0-9a-f]{64}$/i.test(opts.env.C2_FILE_KEY || ''), store: blob() ? 'vercel-blob' : 'local-disk' });

function encrypt(space, plain) {
  const { id, key } = keyFor(space);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, Buffer.from([id]), iv, c.getAuthTag(), body]);
}
function decrypt(space, packed) {
  if (!packed || packed.length < 33 || !packed.subarray(0, 4).equals(MAGIC)) throw U.httpError(500, 'The stored file is not in the expected format');
  const d = crypto.createDecipheriv('aes-256-gcm', keyById(packed[4], space), packed.subarray(5, 17));
  d.setAuthTag(packed.subarray(17, 33));
  return Buffer.concat([d.update(packed.subarray(33)), d.final()]);
}

const safeSpace = s => { if (!['live', 'demo'].includes(s)) throw new Error('Invalid space'); return s; };
const safeSha = h => { if (!/^[a-f0-9]{64}$/.test(h)) throw new Error('Invalid file reference'); return h; };
const nameOf = (space, sha) => `compliance2/${safeSpace(space)}/${safeSha(sha)}.c2e`;
const fileOf = (space, sha) => path.join(opts.dir, safeSpace(space), `${safeSha(sha)}.c2e`);

async function exists(space, sha) {
  const b = blob();
  return b ? b.exists(nameOf(space, sha)) : fs.existsSync(fileOf(space, sha));
}

/** Store the original bytes (encrypted). Identical content already stored → nothing is written. */
async function save(space, sha, plain) {
  if (U.sha256(plain) !== sha) throw new Error('Content hash mismatch');
  if (await exists(space, sha)) return { stored: false };
  const packed = encrypt(space, plain);
  const b = blob();
  if (b) { await b.save(nameOf(space, sha), packed, 'application/octet-stream'); return { stored: true }; }
  const file = fileOf(space, sha);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, packed);
  fs.renameSync(tmp, file);
  return { stored: true };
}

/** The original bytes, checked against their hash (a changed or damaged file is refused) */
async function read(space, sha) {
  const b = blob();
  let packed;
  if (b) packed = await b.read(nameOf(space, sha));
  else { try { packed = fs.readFileSync(fileOf(space, sha)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  if (!packed) return null;
  const plain = decrypt(space, packed);
  if (U.sha256(plain) !== sha) throw U.httpError(500, 'The stored file does not match its recorded hash');
  return plain;
}

/** Deletes the stored copy of one content (the caller has checked that nothing uses it) → true when something was deleted */
async function remove(space, sha) {
  const b = blob();
  if (b) { if (!(await b.exists(nameOf(space, sha)))) return false; await b.remove(nameOf(space, sha)); return true; }
  try { fs.unlinkSync(fileOf(space, sha)); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

// ── Temporary pieces of a large upload (lib/parts.js; 28 Dec 2026) ─────────────────────────────────────────────────
// Encrypted like the evidence files, kept apart from them, and deleted once joined (or after a day when abandoned):
//   office PC   <files>/tmp/<space>/<upload id>/<piece | manifest>.c2p
//   Vercel      private Blob "compliance2/tmp/<space>/<upload id>/<piece | manifest>.c2p"
// They are never part of a backup (backup.js copies only the files the documents name by their hash).
const safeTmp = t => { if (!/^[a-f0-9]{32}\/(?:manifest|\d{1,2})$/.test(t)) throw new Error('Invalid upload piece'); return t; };
const tmpPrefix = space => `compliance2/tmp/${safeSpace(space)}/`;
const tmpName = (space, t) => `${tmpPrefix(space)}${safeTmp(t)}.c2p`;
const tmpDir = space => path.join(opts.dir, 'tmp', safeSpace(space));
const tmpFile = (space, t) => path.join(tmpDir(space), `${safeTmp(t)}.c2p`);

async function tmpSave(space, t, plain) {
  const packed = encrypt(space, plain);
  const b = blob();
  if (b) { await b.save(tmpName(space, t), packed, 'application/octet-stream'); return; }
  const file = tmpFile(space, t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, packed);
}
async function tmpRead(space, t) {
  const b = blob();
  let packed;
  if (b) packed = await b.read(tmpName(space, t));
  else { try { packed = fs.readFileSync(tmpFile(space, t)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  return packed ? decrypt(space, packed) : null;
}
/** Deletes the pieces (and manifest) of one upload; a piece already gone is no error */
async function tmpRemove(space, id, parts) {
  const names = ['manifest', ...Array.from({ length: parts }, (_, i) => String(i))].map(p => `${id}/${p}`);
  const b = blob();
  if (b) { await Promise.all(names.map(t => b.remove(tmpName(space, t)).catch(() => null))); return; }
  for (const t of names) { try { fs.unlinkSync(tmpFile(space, t)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  try { fs.rmdirSync(path.join(tmpDir(space), id)); } catch (_) { /* not empty or already gone */ }
}
/** Deletes pieces older than olderThanMs (uploads that were never finished) → how many were deleted */
async function tmpSweep(space, olderThanMs, nowMs = Date.now()) {
  let n = 0;
  const b = blob();
  if (b) {
    if (typeof b.list !== 'function') return 0;
    for (const x of await b.list(tmpPrefix(space))) {
      if (nowMs - new Date(x.uploadedAt).getTime() > olderThanMs) { await b.remove(x.pathname).catch(() => null); n++; }
    }
    return n;
  }
  const root = tmpDir(space);
  if (!fs.existsSync(root)) return 0;
  for (const id of fs.readdirSync(root)) {
    if (!/^[a-f0-9]{32}$/.test(id)) continue;
    const dir = path.join(root, id);
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (nowMs - fs.statSync(file).mtimeMs > olderThanMs) { fs.unlinkSync(file); n++; }
    }
    try { fs.rmdirSync(dir); } catch (_) { /* still has newer pieces */ }
  }
  return n;
}

const options = () => ({ ...opts });

module.exports = { configure, options, save, read, exists, remove, status, encrypt, decrypt, tmpSave, tmpRead, tmpRemove, tmpSweep };
