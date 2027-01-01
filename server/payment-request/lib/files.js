/**
 * Payment Request — uploaded files (bill attachments, supporting documents, GST verification evidence).
 *
 * Office PC: server/payment-request/files/<id>  ·  Vercel: private Blob "payment-request/<id>" (server/file-store.js)
 * A file is written once under a new random id and never overwritten or deleted: "replace" and "remove" only change the
 * records that point at it, so every earlier version can still be opened from the history.
 */

'use strict';

const fs   = require('fs');
const path = require('path');

let opts = { dir: process.env.PR_FILES_DIR || path.join(__dirname, '..', 'files'), blob: undefined };
let _blob = null;
const blob = () => {
  if (opts.blob !== undefined) return opts.blob;
  if (!_blob) _blob = require('../../file-store');
  return _blob.enabled ? _blob : null;
};
const configure = o => { opts = { ...opts, ...o }; };
const safe = id => { if (!/^[a-z0-9]{8,40}$/.test(String(id))) throw new Error('Invalid file reference'); return id; };

// What may be uploaded: PDF, JPG / JPEG and PNG, checked by extension, declared type AND the file's first bytes
const KINDS = {
  pdf: { type: 'application/pdf', magic: b => b.slice(0, 5).toString('latin1') === '%PDF-' },
  jpg: { type: 'image/jpeg', magic: b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  jpeg: { type: 'image/jpeg', magic: b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  png: { type: 'image/png', magic: b => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) },
};
/** The stored content type, or an error text for a file that is not an allowed PDF / image */
function check(name, buffer) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const k = KINDS[ext];
  if (!k) return { error: `"${name}" is not a PDF, JPG, JPEG or PNG file` };
  if (!buffer || !buffer.length) return { error: `"${name}" is empty` };
  if (!k.magic(buffer)) return { error: `"${name}" does not look like a real ${ext.toUpperCase()} file` };
  return { type: k.type };
}
/** multer reads the file name as latin1; browsers send UTF-8 */
const fixName = n => { try { const u = Buffer.from(String(n || 'file'), 'latin1').toString('utf8'); return u.includes('�') ? String(n) : u; } catch (_) { return String(n || 'file'); } };

async function save(id, buffer, contentType) {
  safe(id);
  const b = blob();
  if (b) { await b.save(`payment-request/${id}`, buffer, contentType); return; }
  fs.mkdirSync(opts.dir, { recursive: true });
  const file = path.join(opts.dir, id);
  if (fs.existsSync(file)) throw new Error('A file with this id already exists');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, file);
}

async function read(id) {
  safe(id);
  const b = blob();
  if (b) return b.read(`payment-request/${id}`);
  try { return fs.readFileSync(path.join(opts.dir, id)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

module.exports = { configure, check, fixName, save, read, KINDS };
