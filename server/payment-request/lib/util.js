/**
 * Payment Request — small shared helpers: ids, India-time dates, financial years, money in paise, errors.
 *
 * Every amount inside this module is an INTEGER NUMBER OF PAISE (₹1 = 100), parsed from its decimal text by the GSTR-2B
 * module's money helpers (reused, not changed), so sums and comparisons are exact.
 */

'use strict';

const crypto = require('crypto');
const MONEY = require('../../gstr2b/lib/money');

const uid = (prefix = '') => `${prefix}${Date.now().toString(36)}${crypto.randomBytes(5).toString('hex')}`;
const nowIso = () => new Date().toISOString();
const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** 'YYYY-MM-DD' in India time */
const todayIST = (now = Date.now()) => new Date(now + 330 * 60000).toISOString().slice(0, 10);
/** Indian financial year of a date: '2026-11-03' → '2026-27' */
function fyOf(iso) {
  const y = +String(iso).slice(0, 4), m = +String(iso).slice(5, 7);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
/** Whole days from a (ISO date or time) to b, India time */
function daysBetween(a, b) {
  const d = s => Date.parse(`${String(s).slice(0, 10)}T00:00:00Z`);
  return Math.round((d(b) - d(a)) / 86400000);
}
const istDate = iso => (iso ? todayIST(Date.parse(iso)) : '');

// ── money ──
/** Zoho number / typed text → paise (null when there is no value) */
const toP = v => MONEY.toPaise(v);
const p0 = v => MONEY.toPaise(v) ?? 0;
const rupees = p => (p === null || p === undefined ? null : Math.round(p) / 100);
const fmtINR = p => `₹${MONEY.fmtINR(p)}`;
const taxOf = MONEY.taxOf;

// ── errors ──
function httpError(status, message, extra = {}) { const e = new Error(message); e.status = status; Object.assign(e, extra); return e; }

const uniq = arr => [...new Set(arr)];
const groupBy = (arr, f) => { const m = new Map(); for (const x of arr) { const k = f(x); (m.get(k) || m.set(k, []).get(k)).push(x); } return m; };
const s = v => (v === undefined || v === null ? '' : String(v));

module.exports = { uid, nowIso, clone, todayIST, fyOf, daysBetween, istDate, toP, p0, rupees, fmtINR, taxOf, httpError, uniq, groupBy, s };
