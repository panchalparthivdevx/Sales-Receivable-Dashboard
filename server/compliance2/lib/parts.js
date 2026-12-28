/**
 * Files larger than one request may carry online (28 Dec 2026). Vercel refuses request and response bodies over about
 * 4.5 MB, so up to now uploads were capped at 4 MB online. Now a file travels in pieces of PART bytes:
 *
 *   upload    POST /upload-parts { name, size, type }   → { upload_id, part_size, parts } (size checked against the limit)
 *             POST /upload-parts/<id>/<n>  (field "part") → one piece, kept encrypted as a temporary piece (blobs.js tmp*)
 *             then the real upload route as before, with the field upload_ref = <id> in place of the file: joinParts()
 *             puts the joined file where multer would have put it (req.file), so every route checks, scans and stores it
 *             exactly as it did an ordinary upload. The pieces are deleted as soon as they are joined; pieces of an upload
 *             that was never finished are deleted after a day.
 *   download  GET <file route>?part=<n>  → one piece (headers X-C2-Parts, X-C2-Size, X-C2-Type; the browser joins them)
 *             GET <file route>           → the whole file as before (a large one written in slices)
 *
 * The browser does the same on the office PC (where one request could carry the whole file): one way for both.
 * An upload belongs to the user who started it; nobody else can send pieces to it or use it.
 */

'use strict';

const crypto = require('crypto');
const U = require('./util');
const BL = require('./blobs');

const PART = 3 * 1024 * 1024;              // 3 MiB: a piece plus the form's own bytes stays well under Vercel's 4.5 MB
const MAX_PARTS = 9;                       // 25 MB (the office PC's limit) needs 9 pieces at most
const KEEP_MS = 24 * 3600 * 1000;          // an unfinished upload's pieces are deleted after a day
const SWEEP_EVERY_MS = 6 * 3600 * 1000;
const SLICE = 1024 * 1024;                 // a whole-file download larger than this is written in slices (a streamed response)

const userOf = actor => String(actor.user_id || actor.id || '');
const idOk = id => /^[a-f0-9]{32}$/.test(String(id || ''));

let lastSweep = 0;
function sweepLater(space) {
  const now = U.clock.now();
  if (now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  BL.tmpSweep(space, KEEP_MS, now).catch(e => console.warn('[compliance2] clearing unfinished upload pieces:', e.message));
}

/** Starts an upload in pieces → { upload_id, part_size, parts } */
async function start(space, actor, { name, size, type } = {}, maxMb) {
  const n = Number(size);
  if (!Number.isInteger(n) || n <= 0) throw U.httpError(400, 'No file received');
  if (n > maxMb * 1024 * 1024) throw U.httpError(413, `The file is larger than ${maxMb} MB`);
  const parts = Math.ceil(n / PART);
  if (parts > MAX_PARTS) throw U.httpError(413, 'The file is too large');
  const id = crypto.randomBytes(16).toString('hex');
  const m = { u: userOf(actor), name: String(name || 'file').slice(0, 200), size: n, type: String(type || '').slice(0, 120), parts, at: U.clock.now() };
  await BL.tmpSave(space, `${id}/manifest`, Buffer.from(JSON.stringify(m)));
  sweepLater(space);
  return { upload_id: id, part_size: PART, parts };
}

async function manifestOf(space, actor, id) {
  if (!idOk(id)) throw U.httpError(400, 'Unknown upload — choose the file again');
  const raw = await BL.tmpRead(space, `${id}/manifest`);
  if (!raw) throw U.httpError(410, 'This upload is no longer available — choose the file again');
  const m = JSON.parse(raw.toString('utf8'));
  if (m.u !== userOf(actor)) throw U.httpError(403, 'This upload was started by another user');
  if (U.clock.now() - m.at > KEEP_MS) throw U.httpError(410, 'This upload is too old — choose the file again');
  return m;
}

/** Stores piece n (0-based) of an upload → { received, parts } */
async function savePart(space, actor, id, n, buf) {
  const m = await manifestOf(space, actor, id);
  const i = Number(n);
  if (!Number.isInteger(i) || i < 0 || i >= m.parts) throw U.httpError(400, 'Unknown piece of the upload');
  const want = i < m.parts - 1 ? PART : m.size - PART * (m.parts - 1);
  if (!buf || buf.length !== want) throw U.httpError(400, `Piece ${i + 1} of ${m.parts} arrived incomplete — try the upload again`);
  await BL.tmpSave(space, `${id}/${i}`, buf);
  return { received: i + 1, parts: m.parts };
}

/** Joins the pieces into the file multer would have given (and deletes the pieces) */
async function join(space, actor, id, field = 'file') {
  const m = await manifestOf(space, actor, id);
  const bufs = await Promise.all(Array.from({ length: m.parts }, (_, i) => BL.tmpRead(space, `${id}/${i}`)));
  const lost = bufs.findIndex(b => !b);
  if (lost >= 0) throw U.httpError(400, `Piece ${lost + 1} of ${m.parts} did not arrive — upload the file again`);
  const buffer = Buffer.concat(bufs);
  if (buffer.length !== m.size) throw U.httpError(400, 'The file did not arrive complete — upload it again');
  await BL.tmpRemove(space, id, m.parts);
  return { fieldname: field, originalname: m.name, encoding: '7bit', mimetype: m.type || 'application/octet-stream', buffer, size: buffer.length };
}

/** Middleware after multer's single(field): a request that names an upload (upload_ref) gets the joined file as req.file */
const joinParts = field => (req, res, next) => {
  const ref = req.body?.upload_ref;
  if (req.file || !ref) return next();
  join(req.c2.sp, req.c2.actor, String(ref), field).then(f => { req.file = f; next(); }, next);
};

/** True for a whole-file request and for the first piece: the download is recorded once, not once per piece */
const firstPart = req => req.query.part === undefined || String(req.query.part) === '0';

/**
 * Sends a stored file's bytes; the route has set its headers (Content-Type, Content-Disposition, …).
 * ?part=n → that piece only, as application/octet-stream, with X-C2-Parts / X-C2-Size / X-C2-Type for the browser.
 */
function send(req, res, buf) {
  if (req.query.part !== undefined) {
    const parts = Math.max(1, Math.ceil(buf.length / PART));
    const i = Number(req.query.part);
    if (!Number.isInteger(i) || i < 0 || i >= parts) { res.removeHeader('Content-Disposition'); return res.status(416).json({ error: 'No such piece of the file' }); }
    res.setHeader('X-C2-Type', String(res.getHeader('Content-Type') || 'application/octet-stream'));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-C2-Parts', String(parts));
    res.setHeader('X-C2-Size', String(buf.length));
    return res.end(buf.subarray(i * PART, (i + 1) * PART));
  }
  if (buf.length <= SLICE) return res.end(buf);
  res.status(200);
  for (let i = 0; i < buf.length; i += SLICE) res.write(buf.subarray(i, i + SLICE));
  return res.end();
}

module.exports = { PART, MAX_PARTS, KEEP_MS, start, savePart, join, joinParts, firstPart, send, _resetSweep: () => { lastSweep = 0; } };
