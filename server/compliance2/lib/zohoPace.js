/**
 * One calls-per-minute queue per Zoho Books organisation, shared by every reader in this module (TDS → Workings, GST → GSTR-1), so
 * that two fetches for the same organisation running at the same time still keep to the module's pace together (Zoho allows 150
 * calls a minute per organisation, shared with the rest of the dashboard).
 */

'use strict';

const last = new Map();                                            // organisation id → time (ms) of the latest call given a turn
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Waits for this organisation's next turn: at least `gapMs` after the previous call given a turn (by any reader) */
async function turn(org, gapMs) {
  const k = String(org || '');
  const target = Math.max(Date.now(), (last.get(k) || 0) + Math.max(0, gapMs));
  last.set(k, target);
  while (Date.now() < target) await sleep(target - Date.now());
}

module.exports = { turn };
