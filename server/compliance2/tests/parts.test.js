/**
 * Large files in pieces (lib/parts.js, 28 Dec 2026): uploads over 3 MB travel in pieces and are joined before the upload route
 * sees them; stored files come down in pieces (?part=n). ALL data here is SYNTHETIC.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const H = require('./helpers');
const U = require('../lib/util');
const BL = require('../lib/blobs');
const PT = require('../lib/parts');

const { call } = H;
const ok = (r, msg) => { assert.ok(r.status < 300, `${msg || ''} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const MB = 1024 * 1024;
// a synthetic text file of n bytes (no zero bytes, so it is accepted as .txt)
const textOf = n => { const line = Buffer.from('synthetic large working line 0123456789 abcdefghijklmnopqrstuvwxyz\n'); const b = Buffer.alloc(n); for (let i = 0; i < n; i += line.length) line.copy(b, i, 0, Math.min(line.length, n - i)); return b; };
const pieceForm = buf => { const f = new FormData(); f.append('part', new Blob([buf]), 'part'); return f; };
const tmpDirOf = (space, id) => path.join(H.filesDir, 'tmp', space, id);

/** What the browser does (client/src/pages/compliance2/api.js inParts): start, every piece, then the real route with upload_ref */
async function sendInPieces(user, buf, name, type = 'text/plain') {
  const s = ok(await call(user, 'POST', '/upload-parts', { name, size: buf.length, type }));
  for (let i = 0; i < s.parts; i++) ok(await call(user, 'POST', `/upload-parts/${s.upload_id}/${i}`, undefined, { form: pieceForm(buf.subarray(i * s.part_size, (i + 1) * s.part_size)) }), `piece ${i}`);
  return s;
}
const fileFields = (E, extra = {}) => { const f = new FormData(); f.append('entity_id', E.id); f.append('kind', 'working'); for (const [k, v] of Object.entries(extra)) f.append(k, v); return f; };

const W = {};
test.before(async () => {
  await H.start();
  W.E = ok(await call('1', 'POST', '/org/entity', { legal_name: 'Synthetic Pieces Pvt Ltd', short_code: 'SYNP', type: 'PRIVATE', pan: 'ZZZCP8301K', cin: 'U74999GJ2019PTC830001', listed: false })).record;
});
test.after(() => H.stop());

test('a 7.5 MB file goes up in 3 pieces, is stored like an ordinary upload, and the pieces are deleted', async () => {
  const big = textOf(7.5 * MB);
  const s = await sendInPieces('ini', big, 'big-working.txt');
  assert.equal(s.parts, 3);
  assert.equal(s.part_size, 3 * MB);
  assert.equal(fs.readdirSync(tmpDirOf('live', s.upload_id)).length, 4, 'manifest + 3 pieces kept until joined');
  assert.ok(!fs.readFileSync(path.join(tmpDirOf('live', s.upload_id), '0.c2p')).includes(big.subarray(0, 64)), 'pieces are kept encrypted');
  const out = ok(await call('ini', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) }));
  assert.equal(out.file.size, big.length);
  assert.equal(out.file.sha256, U.sha256(big), 'the joined file is exactly the original');
  assert.equal(out.file.name, 'big-working.txt');
  assert.ok(!fs.existsSync(tmpDirOf('live', s.upload_id)), 'the pieces are deleted once joined');
  assert.equal((await call('ini', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) })).status, 410, 'an upload is used once');
  W.big = big; W.file = out.file;
});

test('the stored file comes down in pieces (audited once) and whole (written in slices) — both equal the original', async () => {
  const link = ok(await call('ini', 'POST', `/files/${W.file.id}/link-url`));
  const url = link.url.replace('/api/compliance2', '');
  const p0 = await call(null, 'GET', `${url}?part=0`);
  assert.equal(p0.status, 200);
  assert.equal(p0.headers.get('x-c2-parts'), '3');
  assert.equal(p0.headers.get('x-c2-size'), String(W.big.length));
  assert.match(p0.headers.get('x-c2-type'), /^text\/plain/);
  assert.equal(p0.headers.get('content-type'), 'application/octet-stream');
  assert.match(p0.headers.get('content-disposition'), /filename="big-working\.txt"/);
  const rest = [];
  for (let i = 1; i < 3; i++) rest.push((await call(null, 'GET', `${url}?part=${i}`)).raw);
  assert.ok(Buffer.concat([p0.raw, ...rest]).equals(W.big), 'the pieces join to the original');
  assert.equal((await call(null, 'GET', `${url}?part=3`)).status, 416);
  assert.equal((await call(null, 'GET', `${url}?part=x`)).status, 416);
  const whole = await call(null, 'GET', url);
  assert.equal(whole.status, 200);
  assert.ok(whole.raw.equals(W.big), 'the whole file, as before');
  const entries = ok(await call('1', 'GET', `/audit?object_id=${W.file.id}&limit=50`)).entries.filter(e => e.action === 'evidence_downloaded');
  assert.equal(entries.length, 2, 'one download in pieces + one whole download = 2 entries (not one per piece)');
  // a small file: one piece, the same bytes
  const small = ok(await call('ini', 'POST', '/files', undefined, { form: H.fileForm(Buffer.from('synthetic small working'), 'small.txt', { entity_id: W.E.id, kind: 'working' }) }));
  const l2 = ok(await call('ini', 'POST', `/files/${small.file.id}/link-url`));
  const s0 = await call(null, 'GET', `${l2.url.replace('/api/compliance2', '')}?part=0`);
  assert.equal(s0.headers.get('x-c2-parts'), '1');
  assert.equal(s0.raw.toString(), 'synthetic small working');
});

test('refused: another user, an auditor, a wrong-size piece, a missing piece, the size limit', async () => {
  const big = textOf(4 * MB);
  const s = ok(await call('ini', 'POST', '/upload-parts', { name: 'x.txt', size: big.length, type: 'text/plain' }));
  assert.equal(s.parts, 2);
  assert.equal((await call('aud', 'POST', '/upload-parts', { name: 'x.txt', size: big.length })).status, 403, 'read-only auditor');
  assert.equal((await call('1', 'POST', `/upload-parts/${s.upload_id}/0`, undefined, { form: pieceForm(big.subarray(0, 3 * MB)) })).status, 403, 'another user cannot add pieces');
  assert.equal((await call('ini', 'POST', `/upload-parts/${s.upload_id}/0`, undefined, { form: pieceForm(big.subarray(0, 100)) })).status, 400, 'a short piece');
  assert.equal((await call('ini', 'POST', `/upload-parts/${s.upload_id}/2`, undefined, { form: pieceForm(big.subarray(0, 100)) })).status, 400, 'no such piece');
  assert.equal((await call('ini', 'POST', `/upload-parts/${'0'.repeat(32)}/0`, undefined, { form: pieceForm(big.subarray(0, 100)) })).status, 410, 'unknown upload');
  assert.equal((await call('ini', 'POST', '/upload-parts/not-an-id/0', undefined, { form: pieceForm(big.subarray(0, 100)) })).status, 400);
  ok(await call('ini', 'POST', `/upload-parts/${s.upload_id}/0`, undefined, { form: pieceForm(big.subarray(0, 3 * MB)) }));
  const missing = await call('ini', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /Piece 2 of 2 did not arrive/);
  ok(await call('ini', 'POST', `/upload-parts/${s.upload_id}/1`, undefined, { form: pieceForm(big.subarray(3 * MB)) }));
  assert.equal((await call('1', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) })).status, 403, 'another user cannot use it');
  ok(await call('ini', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) }), 'the owner still can');
  // the limit: 25 MB on the office PC, lower when Settings say so
  assert.equal((await call('ini', 'POST', '/upload-parts', { name: 'y.txt', size: 25 * MB + 1 })).status, 413);
  assert.equal((await call('ini', 'POST', '/upload-parts', { name: 'y.txt', size: 0 })).status, 400);
  ok(await call('1', 'PUT', '/settings', { max_upload_mb: 5 }));
  const over = await call('ini', 'POST', '/upload-parts', { name: 'y.txt', size: 6 * MB });
  assert.equal(over.status, 413);
  assert.match(over.body.error, /larger than 5 MB/);
  ok(await call('1', 'PUT', '/settings', { max_upload_mb: 25 }));
  // an ordinary (small) upload is untouched by all this
  ok(await call('ini', 'POST', '/files', undefined, { form: H.fileForm(Buffer.from('synthetic ordinary'), 'ordinary.txt', { entity_id: W.E.id, kind: 'working' }) }));
});

test('every upload route takes the joined file: task evidence, Company Master Documents, loans, notices use the same middleware', async () => {
  // the routes are given multer's single() followed by joinParts — checked on the shared upload object they all receive
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /const upload = \{ single: field => \[multerUpload\.single\(field\), PT\.joinParts\(field\)\] \};/);
  assert.equal((src.match(/multerUpload\.single/g) || []).length, 1, 'no route reaches multer without joinParts');
  for (const f of ['docmgmt.js', 'loanDetails.js', 'notices.js', 'workspace.js']) {
    const s = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(!/require\('multer'\)/.test(s), `${f} uses the shared upload`);
  }
  // registration certificate (index.js route) in pieces
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), textOf(3.2 * MB)]);
  const s = await sendInPieces('1', pdf, 'gst-certificate.pdf', 'application/pdf');
  const f = new FormData(); f.append('entity_id', W.E.id); f.append('upload_ref', s.upload_id);
  const out = ok(await call('1', 'POST', '/org/registration-file', undefined, { form: f }));
  assert.equal(out.file.size, pdf.length);
});

test('abandoned pieces are deleted after a day', async () => {
  const s = ok(await call('ini', 'POST', '/upload-parts', { name: 'left.txt', size: 4 * MB }));
  ok(await call('ini', 'POST', `/upload-parts/${s.upload_id}/0`, undefined, { form: pieceForm(textOf(3 * MB)) }));
  assert.equal(await BL.tmpSweep('live', PT.KEEP_MS, Date.now() + 3600 * 1000), 0, 'an hour later they stay');
  assert.equal(await BL.tmpSweep('live', PT.KEEP_MS, Date.now() + PT.KEEP_MS + 60000), 2, 'a day later manifest + piece go');
  assert.ok(!fs.existsSync(tmpDirOf('live', s.upload_id)));
  // the manifest's own age is checked too (an old upload cannot be finished)
  const s2 = ok(await call('ini', 'POST', '/upload-parts', { name: 'old.txt', size: 4 * MB }));
  const was = U.clock.now();
  U.clock.set(() => was + PT.KEEP_MS + 60000);
  try { assert.equal((await call('ini', 'POST', `/upload-parts/${s2.upload_id}/0`, undefined, { form: pieceForm(textOf(3 * MB)) })).status, 410); } finally { U.clock.set(() => was); }
});

test('online store (private Blob): pieces under compliance2/tmp/<space>/<id>/, deleted when joined, swept by date', async () => {
  const mem = new Map();
  const fake = {
    async save(name, buf) { mem.set(name, { buf: Buffer.from(buf), at: new Date().toISOString() }); },
    async read(name) { return mem.has(name) ? mem.get(name).buf : null; },
    async exists(name) { return mem.has(name); },
    async remove(name) { mem.delete(name); },
    async list(prefix) { return [...mem.entries()].filter(([k]) => k.startsWith(prefix)).map(([pathname, v]) => ({ pathname, uploadedAt: v.at })); },
  };
  const prev = BL.options().blob;
  BL.configure({ blob: fake });
  try {
    const big = textOf(6.5 * MB);
    const s = await sendInPieces('ini', big, 'online.txt');
    const names = [...mem.keys()].filter(k => k.startsWith(`compliance2/tmp/live/${s.upload_id}/`)).sort();
    assert.deepEqual(names, ['0', '1', '2', 'manifest'].map(p => `compliance2/tmp/live/${s.upload_id}/${p}.c2p`));
    const out = ok(await call('ini', 'POST', '/files', undefined, { form: fileFields(W.E, { upload_ref: s.upload_id }) }));
    assert.equal(out.file.sha256, U.sha256(big));
    assert.ok(mem.has(`compliance2/live/${U.sha256(big)}.c2e`), 'stored like every evidence file');
    assert.equal([...mem.keys()].filter(k => k.startsWith('compliance2/tmp/')).length, 0, 'pieces deleted');
    const left = ok(await call('ini', 'POST', '/upload-parts', { name: 'left.txt', size: 4 * MB }));
    assert.equal(await BL.tmpSweep('live', PT.KEEP_MS, Date.now() + PT.KEEP_MS + 60000), 1);
    assert.ok(!mem.has(`compliance2/tmp/live/${left.upload_id}/manifest.c2p`));
  } finally { BL.configure({ blob: prev }); }
});

test('online (VERCEL set) the limit is 10 MB: meta says so and an 11 MB file is refused before any piece is sent', () => {
  const script = `
    process.env.VERCEL = '1';
    const H = require(${JSON.stringify(path.join(__dirname, 'helpers.js'))});
    const BL = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'blobs.js'))});
    BL.configure({ blob: null });
    (async () => {
      await H.start();
      const meta = await H.call('1', 'GET', '/meta');
      const big = await H.call('ini', 'POST', '/upload-parts', { name: 'a.txt', size: 11 * 1024 * 1024 });
      const fits = await H.call('ini', 'POST', '/upload-parts', { name: 'a.txt', size: 10 * 1024 * 1024 });
      console.log(JSON.stringify({ mb: meta.body.storage.max_upload_mb, big: big.status, fits: fits.status, parts: fits.body.parts }));
      await H.stop();
      setTimeout(() => process.exit(0), 200).unref();               // the module's timers must not keep this child alive
    })().catch(e => { console.error(e); process.exitCode = 1; });`;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, VERCEL: '1' }, timeout: 60000 });
  const last = String(r.stdout || '').trim().split('\n').pop();
  assert.ok(last && last.startsWith('{'), `no result from the child: ${r.stderr}`);
  const out = JSON.parse(last);
  assert.deepEqual(out, { mb: 10, big: 413, fits: 200, parts: 4 });
});
