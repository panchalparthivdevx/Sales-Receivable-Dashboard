/**
 * Loans → a loan's details page (21 Dec 2026): Loan Overview | Repayment Schedule | Fixed Deposit | Documents. Mounted by loans.js
 * (its helpers passed in); the loan register, the Add New Loans form and the loan records themselves are not changed by anything here —
 * a rate revision is kept in its own store, never written into the Loan Master.
 *
 * Repayment Schedule — one ACTIVE schedule per loan, every earlier one kept (version, date, user, reason). Three sources:
 *   Auto Generated        lib/loanSchedule.js generate() on the Loan Master's terms + the settings asked for (never trusted from the browser:
 *                         the server calculates again on save)
 *   Imported from Lender  Excel / CSV / Word / PDF (scans by OCR) read by lib/loanImport.js; the lender's figures are kept as read (or as
 *                         the user corrected them, marked "edited"); calculated fills are marked "calc"; the original file is saved once,
 *                         under Documents → Repayment Schedule
 *   Manually Entered      typed / pasted in the grid; checked the same way
 * Floating rates: "Revise Interest Rate" recalculates the instalments after the effective date only (the rest kept as they were); the new
 * rows are marked projected; the revision is recorded in <sp>_loan_rates.
 *
 * Stores (per space; live and demo never share anything; nothing is illustrative in live):
 *   <sp>_loan_sched_<loan id>  { rev, active, versions: [...], draft, old_drafts }      <sp>_loan_rates  { <loan id>: [revision] }
 *   <sp>_loan_imports          { imports: [...] } (history: uploaded / read / confirmed / discarded / failed)
 *   <sp>_loan_import_<id>      the read sheets of one import (to choose another sheet or map columns again)
 *   <sp>_loan_fds              lib/loanFd.js          <sp>_loan_doc_types, <sp>_loan_documents   lib/loanDocs.js
 * Files: the module's encrypted store (lib/blobs.js) and <sp>_files (kind loan_doc), copied to OneDrive like every other document.
 *
 * Rights: everyone with the module sees the loans of the companies in their scope; schedules, FDs, documents and document types are
 * changed by Initiator (prepare / file), Master data or Administer (loans.js WRITERS); read-only auditors only look. Nothing is deleted.
 * Kept ready, not built: EMI payment tracking, actual outstanding, reconciliation with Zoho Books (the "actual" side of the cards says
 * "Not Available" until then).
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const S = require('./lib/service');
const DOC = require('./lib/documents');
const AT = require('./lib/attachments');
const BL = require('./lib/blobs');
const PT = require('./lib/parts');
const EXP = require('./lib/exporter');
const LN = require('./lib/loans');
const LS = require('./lib/loanSchedule');
const LI = require('./lib/loanImport');
const LF = require('./lib/loanFd');
const LDOC = require('./lib/loanDocs');
const LT = require('./lib/loanTerms');

const schedKey = (sp, id) => `${sp}_loan_sched_${id}`;
const importsKey = sp => `${sp}_loan_imports`;
const importKey = (sp, id) => `${sp}_loan_import_${id}`;
const ratesKey = sp => `${sp}_loan_rates`;
/** Keys of the details page that are not per loan (index.js resetDemo clears them in the demo) */
const FIXED_KEYS = sp => [importsKey(sp), ratesKey(sp), LF.KEY(sp), LDOC.KEYS(sp).types, LDOC.KEYS(sp).docs, `${sp}_loan_emi_paid`];   // the last: Reports → EMI payments (lib/loanReports.js PAID_KEY)
const EMPTY_SCHED = () => ({ rev: 0, active: null, versions: [], draft: null, old_drafts: [] });
const MAX_VERSIONS = 300, MAX_IMPORTS = 5000;
const SETTING_KEYS = ['disbursement_date', 'first_emi_date', 'emi_mode', 'emi_amount', 'frequency', 'repayment_type', 'moratorium_months', 'moratorium_treatment', 'interest_basis', 'day_count', 'rounding', 'balloon', 'instalments', 'broken_period'];
const SRC_LABEL = { auto: LS.SOURCES.auto, import: LS.SOURCES.import, manual: LS.SOURCES.manual };
const NA = 'Not Available';

const tidyStr = (v, n = 60) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
// settings of a schedule with different principal and interest dates (22 Dec 2026) — kept only when sent, so earlier forms stay as they were
const SPLIT_KEYS = ['structure', 'principal_method'];
const settingsForm = raw => {
  const out = Object.fromEntries(SETTING_KEYS.map(k => [k, tidyStr(raw && raw[k], 40)]));
  for (const k of SPLIT_KEYS) if (raw && raw[k] !== undefined && raw[k] !== null) out[k] = tidyStr(raw[k], 40);
  if (raw && raw.principal_amounts !== undefined && raw.principal_amounts !== null) {
    const list = Array.isArray(raw.principal_amounts) ? raw.principal_amounts : String(raw.principal_amounts).split(/\r?\n/);
    out.principal_amounts = list.slice(0, LS.MAX_ROWS + 1).map(x => tidyStr(x, 24)).join('\n');
  }
  return out;
};
/** The loan's repayment terms for the screen; a carried-over loan takes its first date from the saved schedule (and is checked against it) */
function termsOf(loan, act) {
  const T = LT.repaymentOf(loan);
  if (!T) return { T, view: LT.view(null, loan), dates: { interest: [], principal: [], all: [] }, changed: [] };
  const pay = act ? act.rows.filter(x => (x.emi || 0) > 0) : [];
  const first = T.migrated && pay[0] ? pay[0].date : T.migrated && loan.start_date ? LS.firstDue(loan.start_date, loan.instalment_day, 1) : '';
  const review = T.migrated ? LT.conflictsOf(act ? act.rows : [], T) : [];
  const dates = LT.termDates(T, loan, { first });
  // a saved schedule made on other terms: the terms were changed after it was calculated, or its dates are not due under them
  const changed = [];
  if (act && !T.migrated) {
    const sig = LT.signature(T, loan);
    if (act.source === 'auto' && act.settings && act.settings.terms_sig !== undefined) { if (act.settings.terms_sig !== sig) changed.push('The repayment terms were changed after this schedule was calculated'); }
    else if (act.source === 'auto' && act.settings && !act.settings.terms_sig) changed.push('This schedule was calculated before the repayment terms were recorded');
    const due = new Set(dates.all.map(x => x.date));
    const off = act.rows.filter(x => x.date && !due.has(x.date)).length;
    if (off && !changed.length) changed.push(`${off} date(s) of this schedule are not due under the repayment terms`);
  }
  return { T, view: LT.view(T, loan, { first: T.migrated ? first : '', review, assumed: !pay[0] }), dates, changed, first_assumed: T.migrated && !pay[0] };
}
/** Rows from the browser: [[no, date, principal, interest, emi, closing], …] or [{ no, date, … }] → objects of text */
function rowsIn(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, LS.MAX_ROWS + 1).map(r => {
    const a = Array.isArray(r) ? r : [r && r.no, r && r.date, r && r.principal, r && r.interest, r && r.emi, r && r.closing];
    const o = {};
    ['no', 'date', 'principal', 'interest', 'emi', 'closing'].forEach((k, i) => { const v = a[i]; o[k] = v === null || v === undefined ? '' : typeof v === 'number' ? v : tidyStr(v, 40); });
    return o;
  });
}
const rowsArr = rows => rows.map(r => [r.no ?? '', r.date ?? '', r.principal ?? '', r.interest ?? '', r.emi ?? '', r.closing ?? '']);

function versionMeta(v) {
  return {
    v: v.v, status: v.status, source: v.source, source_label: SRC_LABEL[v.source] || v.source, reason: v.reason || '', by: v.by, at: v.at, superseded_at: v.superseded_at || '', superseded_by: v.superseded_by || '',
    totals: v.totals, rows_count: v.rows.length, emi: v.emi ?? null, rate: v.rate ?? null, method: v.method || '', revision: v.revision || null, edited_from: v.edited_from || null,
    import: v.import ? { id: v.import.id, original_name: v.import.original_name, doc_id: v.import.doc_id || '', method: v.import.method || '', edited: v.import.edited || 0, calc: v.import.calc || 0 } : null,
    confirm: v.confirm || null, first_date: v.rows[0] ? v.rows[0].date : '', last_date: v.rows.length ? v.rows[v.rows.length - 1].date : '',
  };
}
const versionFull = v => ({ ...versionMeta(v), rows: v.rows, settings_form: v.settings_form || null, adjustments: v.adjustments || [], warnings: v.warnings || [] });
const activeOf = sched => (sched && sched.active ? sched.versions.find(x => x.v === sched.active) || null : null);

/** Whole months and days from a to b (a ≤ b), for "Remaining Tenure" when no schedule is saved */
function monthsTo(a, b) {
  const [y1, m1, d1] = [+a.slice(0, 4), +a.slice(5, 7), +a.slice(8, 10)], [y2, m2, d2] = [+b.slice(0, 4), +b.slice(5, 7), +b.slice(8, 10)];
  let m = (y2 - y1) * 12 + (m2 - m1);
  if (d2 < d1) m -= 1;
  const [ay, am] = U.addMonths(y1, m1, m);
  const days = U.daysBetween(U.ymd(ay, am, Math.min(d1, U.daysInMonth(ay, am))), b);
  return { months: m, days, text: `${m} month${m === 1 ? '' : 's'}${days ? ` ${days} day${days === 1 ? '' : 's'}` : ''}` };
}
/** The rate in force on a date: the latest revision effective by then, else the Loan Master's rate */
function rateOn(loan, revisions, on) {
  const past = (revisions || []).filter(r => r.effective_date <= on).sort((a, b) => a.effective_date.localeCompare(b.effective_date) || a.at.localeCompare(b.at));
  const r = past[past.length - 1];
  return r ? { rate: r.rate, from: r.effective_date, revised: true, master: loan.rate_pct } : { rate: loan.rate_pct, from: loan.start_date || '', revised: false, master: loan.rate_pct };
}

function mount(router, h, L) {
  const { gate, wrap, audit, store, upload } = h;
  const { loadAll, findLoan, viewOf, addHistory, canEdit, mustWrite, namesOf, WRITERS } = L;
  const maxMb = req => (h.maxMb ? h.maxMb(req.c2.settings) : 25);
  const stamp = loan => ({ ...loan, modified_at: U.nowIso() });          // a history entry's time without touching the loan record
  const today = async (src, sp) => { const { meta } = await S.load(src, sp, ['meta']); return S.todayFor(sp, meta); };
  const loanOf = async (src, req) => { const all = await loadAll(src, req.c2.sp); return { all, loan: findLoan(all, req, req.params.id) }; };
  const checkRev = (have, want, who) => { if (want !== undefined && want !== null && want !== '' && Number(want) !== have) throw U.httpError(409, `This was changed${who ? ` by ${who}` : ''} after you opened it — open it again, then make your change`, { current_rev: have }); };
  const odState = sp => (h.oneDrive ? h.oneDrive(sp) : Promise.resolve({ connected: false, ready: false }));

  // ── The details page ─────────────────────────────────────────────────────────
  router.get('/loans/:id/details', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { all, loan } = await loanOf(store, req);
    const { org } = await S.load(store, sp, ['org']);
    const t = await today(store, sp);
    const sched = (await store.read(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
    const fdAll = (await store.read(LF.KEY(sp), null)) || LF.EMPTY();
    const revisions = ((await store.read(ratesKey(sp), null)) || {})[loan.id] || [];
    const docs = ((await store.read(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs()).docs.filter(d => d.loan_id === loan.id);
    const act = activeOf(sched);
    const k = act ? LS.kpis(act.rows, { today: t, opening: loan.disbursed_paise }) : null;
    const fdEntry = fdAll[loan.id] || null;
    const fdSum = fdEntry ? LF.summary(fdEntry.fds || [], loan, t) : null;
    const rate = rateOn(loan, revisions, t);
    const left = loan.end_date && loan.end_date >= t ? monthsTo(t, loan.end_date) : null;
    const freq = act && act.settings && act.settings.frequency ? act.settings.frequency : 'Monthly';
    const tm = termsOf(loan, act);
    const legNext = (dates, kpiDate, kpiAmt, remaining) => {
      const fromTerms = dates.filter(x => x >= t);
      return { next_date: k ? kpiDate || null : fromTerms[0] || null, next_amount: k && kpiAmt !== null && kpiAmt !== undefined ? LN.rupees(kpiAmt) : null,
        remaining: k ? remaining : fromTerms.length, source: k ? 'schedule' : fromTerms.length ? 'terms' : '' };
    };
    const cards = {
      lender: namesOf(org, all).lender[loan.lender_id] || '',
      sanction: LN.rupees(loan.sanction_paise ?? null), disbursed: LN.rupees(loan.disbursed_paise ?? null),
      rate: rate.rate, rate_note: rate.revised ? `Revised from ${rate.master}% with effect from ${LN.dmy(rate.from)}` : '', rate_type: loan.rate_type || '',
      // actual repayments are not recorded yet (EMI tracking is a later phase): the actual outstanding is never guessed from the schedule
      outstanding: null, outstanding_note: act ? `Repayments are not recorded yet. As per the repayment schedule: ${LN.inr(k.scheduled_outstanding ?? 0)} on ${LN.dmy(t)} (scheduled, not actual)` : 'Repayments are not recorded yet and no repayment schedule is saved',
      scheduled_outstanding: k ? LN.rupees(k.scheduled_outstanding ?? null) : null,
      emi: k && k.regular_emi !== null ? LN.rupees(k.regular_emi) : null, emi_label: freq === 'Monthly' ? 'Monthly EMI' : `EMI (${freq})`, emi_note: k ? (k.emi_equal ? 'As per the repayment schedule' : 'Instalments differ — the most common one') : 'No repayment schedule saved',
      remaining: k ? `${k.remaining} instalment${k.remaining === 1 ? '' : 's'}` : left ? left.text : null,
      remaining_note: k ? `As scheduled, from ${LN.dmy(t)} — not based on payments` : left ? 'To the Loan End Date (no schedule saved)' : '',
      next_date: k ? k.next_date || null : null, next_emi: k && k.next_emi !== null ? LN.rupees(k.next_emi) : null,
      end_date: loan.end_date || null, last_emi_date: k ? k.last_date : null,
      fd: fdEntry && fdEntry.applicable === 'No' ? 'not_applicable' : fdSum && fdSum.active_count ? fdSum.total_amount : null,
      fd_note: fdEntry && fdEntry.applicable === 'No' ? 'No fixed deposit for this loan' : fdSum && fdSum.active_count ? `${fdSum.active_count} active FD${fdSum.active_count === 1 ? '' : 's'}${fdSum.loan_pct !== null && !fdSum.loan_pct_missing ? ` · FD % on Loan ${fdSum.loan_pct}%` : ''}${fdSum.coverage_pct !== null ? ` · ${fdSum.coverage_pct}% of the disbursed amount` : ''}` : 'No fixed deposit recorded',
    };
    const legs = {
      interest: legNext(tm.dates.interest, k && k.next_interest_date, k && k.next_interest, k && k.remaining_interest),
      principal: legNext(tm.dates.principal, k && k.next_principal_date, k && k.next_principal, k && k.remaining_principal),
    };
    res.json({
      today: t, loan: viewOf(loan, all, org, actor), cards, can_edit: canEdit(actor), terms: tm.view, terms_changed: tm.changed, legs,
      schedule: act ? { ...versionMeta(act), kpis: k } : null, has_draft: !!sched.draft, versions: sched.versions.length,
      fd_applicable: fdEntry ? fdEntry.applicable || '' : '', fd_count: fdEntry ? (fdEntry.fds || []).length : 0, docs_count: docs.length, revisions: revisions.length,
    });
  }));

  // ── Repayment schedule ───────────────────────────────────────────────────────
  router.get('/loans/:id/schedule', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { loan } = await loanOf(store, req);
    const t = await today(store, sp);
    const sched = (await store.read(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
    const revisions = ((await store.read(ratesKey(sp), null)) || {})[loan.id] || [];
    const act = activeOf(sched);
    const d0 = LS.defaults(loan);
    const tm = termsOf(loan, act);
    res.json({
      today: t, rev: sched.rev, can_edit: canEdit(actor) && loan.status !== 'Cancelled',
      loan: { id: loan.id, loan_no: loan.loan_no, status: loan.status, disbursed: LN.rupees(loan.disbursed_paise ?? null), sanction: LN.rupees(loan.sanction_paise ?? null), rate: loan.rate_pct, rate_type: loan.rate_type, method: loan.interest_method,
        tenure_months: loan.tenure_months, start_date: loan.start_date, end_date: loan.end_date, instalment_day: loan.instalment_day, rate_now: rateOn(loan, revisions, t) },
      terms: tm.view, term_dates: tm.dates.all, terms_changed: tm.changed, structure: LS.structureOf(loan).kind,
      gaps: LS.loanGaps(loan), defaults: { ...d0, emi_amount: '', balloon: '' },
      active: act ? versionFull(act) : null, versions: [...sched.versions].reverse().map(versionMeta), revisions: [...revisions].reverse(),
      draft: sched.draft ? { source: sched.draft.source, rows: sched.draft.rows, settings_form: sched.draft.settings_form || null, import_id: sched.draft.import_id || '', saved_by: sched.draft.saved_by, saved_at: sched.draft.saved_at, note: sched.draft.note || '' } : null,
      constants: { frequencies: Object.keys(LS.FREQ), types: LS.TYPES, bases: LS.BASES, day_counts: LS.DAY_COUNTS, roundings: LS.ROUNDINGS, moratorium: LS.MORATORIUM, broken: LS.BROKEN, max_rows: LS.MAX_ROWS, tolerance: LS.TOL, sources: SRC_LABEL, split_methods: LS.SPLIT_METHODS },
    });
  }));

  router.get('/loans/:id/schedule/versions/:v', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const sched = (await store.read(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
    const v = sched.versions.find(x => x.v === Number(req.params.v));
    if (!v) throw U.httpError(404, 'Version not found');
    res.json({ version: versionFull(v) });
  }));

  /** Auto Prepare → Calculate / Preview (nothing saved) */
  router.post('/loans/:id/schedule/calculate', gate(), wrap(async (req, res) => {
    const { loan } = await loanOf(store, req);
    const g = LS.generate(loan, settingsForm(req.body && req.body.settings));
    if (g.errors) throw U.httpError(400, `Check the highlighted fields: ${Object.values(g.errors).slice(0, 3).join('; ')}`, { errors: g.errors });
    res.json({ rows: g.rows, totals: g.totals, emi: g.emi, adjustments: g.adjustments, warnings: g.warnings, rate: g.rate, method: g.method, settings: { ...g.settings } });
  }));

  /** Checks rows (typed, pasted or imported and corrected): flags, calculated fills, totals, reconciliation with the Loan Master */
  function checked(loan, rawRows, ext) {
    const input = rawRows.map((r, i) => {
      const x = ext && ext.rows[i];
      if (!x) return { ...r };
      // an imported row: where the value is still the one read from the file, its source (lender / ocr) and confidence stay;
      // a value the user changed is marked "edited"
      const src = {}, conf = {};
      for (const k of ['no', 'date', 'principal', 'interest', 'emi', 'closing']) {
        const same = k === 'date' ? sameDate(r[k], x[k]) : k === 'no' ? String(r[k]).trim() === String(x[k] ?? '').trim() : sameAmount(r[k], x[k]);
        if (same) { if (x.src && x.src[k]) src[k] = x.src[k]; if (x.conf && x.conf[k] !== undefined) conf[k] = x.conf[k]; } else if (String(r[k] ?? '').trim() !== '') src[k] = 'edited';
      }
      return { ...r, src, conf, repaired: (x.repaired || []).filter(k => src[k] === 'ocr') };
    });
    const opening = ext && ext.opening ? ext.opening : loan.disbursed_paise ?? null;
    const T = LT.repaymentOf(loan);
    const termDates = T && !T.migrated ? new Set(LT.termDates(T, loan).all.map(x => x.date)) : null;
    const ck = LS.checkRows(input, { opening, instalmentDay: loan.instalment_day || null, termDates: termDates && termDates.size ? termDates : null });
    const sys = LS.loanGaps(loan).length ? null : LS.generate(loan, LS.defaults(loan));
    const verify = ck.counts.verify, missing = ck.counts.missing + ck.counts.unreadable;
    const reconciliation = LS.reconcile(loan, ck.rows, { system: sys && !sys.errors ? sys : null, verify, missing });
    const t = LS.totalsOf(ck.rows);
    const paid = ck.rows.filter(x => (x.emi || 0) > 0);
    return { ...ck, reconciliation, totals: { ...t, first_date: paid[0] ? paid[0].date : '', last_date: ck.rows.length ? ck.rows[ck.rows.length - 1].date : '', closing: ck.rows.length ? ck.rows[ck.rows.length - 1].closing : null } };
  }
  const sameAmount = (a, b) => { const x = LS.parseAmount(a), y = LS.parseAmount(b); return x !== null && y !== null && !Number.isNaN(x) && !Number.isNaN(y) && Math.round(x * 100) === Math.round(y * 100) || (x === null && y === null); };
  const sameDate = (a, b) => { const x = LS.parseDate(a), y = LS.parseDate(b); return !!(x && y && x.iso === y.iso) || String(a ?? '').trim() === String(b ?? '').trim(); };   // as read (a month-first file's dates too)

  async function importExt(sp, loanId, importId) {
    if (!importId) return null;
    const list = (await store.read(importsKey(sp), null)) || { imports: [] };
    const im = list.imports.find(x => x.id === String(importId) && x.loan_id === loanId);
    if (!im) throw U.httpError(404, 'Import not found');
    const g = await store.read(importKey(sp, im.id), null);
    return { im, ext: g && g.extracted ? g.extracted : null };
  }

  router.post('/loans/:id/schedule/check', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const rows = rowsIn(req.body && req.body.rows);
    if (rows.length > LS.MAX_ROWS) throw U.httpError(400, `At most ${LS.MAX_ROWS} instalments`);
    const x = await importExt(sp, loan.id, req.body && req.body.import_id);
    res.json(checked(loan, rows, x && x.ext));
  }));

  /** Save: a draft (anything, kept until replaced) or a final schedule (a new version, the active one from now) */
  router.post('/loans/:id/schedule', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const source = ['auto', 'manual', 'import'].includes(b.source) ? b.source : null;
    if (!source) throw U.httpError(400, 'Auto Generated, Imported or Manually Entered?');
    const mode = b.mode === 'draft' ? 'draft' : 'final';
    const reason = tidyStr(b.reason, 500);
    const pre = await loanOf(store, req);
    if (pre.loan.status === 'Cancelled') throw U.httpError(400, 'This loan is cancelled — re-open it before changing its schedule');
    const x = source === 'import' ? await importExt(sp, pre.loan.id, b.import_id) : null;
    if (source === 'import' && !x) throw U.httpError(400, 'Which import is this? Upload the lender\'s file again');
    if (x && ['confirmed', 'discarded'].includes(x.im.status)) throw U.httpError(409, x.im.status === 'confirmed' ? `This import was already saved as Version ${x.im.version}` : 'This import was discarded — upload the file again');
    // the figures: calculated again here for Auto (never taken from the browser), checked for typed / imported rows
    let rows, extra = {};
    if (mode === 'draft') {
      const raw = rowsIn(b.rows);
      if (raw.length > LS.MAX_ROWS) throw U.httpError(400, `At most ${LS.MAX_ROWS} instalments`);
      const out = await store.transaction(async tx => {
        const sched = (await tx.get(schedKey(sp, pre.loan.id), null)) || EMPTY_SCHED();
        checkRev(sched.rev, b.rev);
        if (sched.draft) sched.old_drafts = [...(sched.old_drafts || []), { ...sched.draft, replaced_at: U.nowIso(), replaced_by: actor.name }].slice(-10);
        sched.draft = { source, rows: rowsArr(raw), settings_form: source === 'auto' ? settingsForm(b.settings) : null, import_id: x ? x.im.id : '', saved_by: actor.name, saved_by_id: actor.id, saved_at: U.nowIso(), note: tidyStr(b.note, 300) };
        sched.rev += 1;
        tx.set(schedKey(sp, pre.loan.id), sched);
        await addHistory(tx, sp, stamp(pre.loan), actor, 'schedule_draft', [{ section: 'schedule', field: 'draft', label: 'Repayment Schedule · draft', kind: 'financial', from: '', to: `${SRC_LABEL[source]} · ${raw.length} row(s) saved as draft` }]);
        await audit(tx, req, { action: 'loan_schedule_draft', object_type: 'loan', object_id: pre.loan.id, entity_id: pre.loan.entity_id, summary: `Loan ${pre.loan.loan_no}: repayment schedule saved as draft (${SRC_LABEL[source]}, ${raw.length} row(s))` });
        return { rev: sched.rev };
      });
      return res.json({ ...out, message: 'Saved as draft — the active schedule is unchanged' });
    }
    if (source === 'auto') {
      const g = LS.generate(pre.loan, settingsForm(b.settings));
      if (g.errors) throw U.httpError(400, `Check the highlighted fields: ${Object.values(g.errors).slice(0, 3).join('; ')}`, { errors: g.errors });
      const serious = g.warnings.filter(w => w.level === 'error');
      if (serious.length && b.confirm !== true) throw U.httpError(409, `${serious.map(w => w.message).join('; ')}. Save anyway?`, { warnings: g.warnings });
      rows = g.rows.map(r => ({ ...r, src: { date: 'calc', principal: 'calc', interest: 'calc', emi: 'calc', closing: 'calc' } }));
      extra = { settings: g.settings, settings_form: settingsForm(b.settings), rate: g.rate, method: g.method, emi: g.emi, adjustments: g.adjustments, warnings: g.warnings, confirm: serious.length ? { note: serious.map(w => w.message).join('; '), by: actor.name } : null };
    } else {
      const raw = rowsIn(b.rows);
      if (!raw.length) throw U.httpError(400, 'The schedule has no instalments');
      if (raw.length > LS.MAX_ROWS) throw U.httpError(400, `At most ${LS.MAX_ROWS} instalments`);
      const ck = checked(pre.loan, raw, x && x.ext);
      if (!ck.can_save) throw U.httpError(400, `Correct the marked values first: ${[ck.counts.missing && `${ck.counts.missing} missing`, ck.counts.unreadable && `${ck.counts.unreadable} unreadable`, ck.counts.duplicates && `${ck.counts.duplicates} duplicate(s)`, ck.counts.order && `${ck.counts.order} date(s) out of order`, ck.issues.some(i => i.code === 'empty' || i.code === 'too_many') && ck.issues.map(i => i.text).join(', ')].filter(Boolean).join(', ')}`, { results: ck.rows.map(r => r.flags), counts: ck.counts });
      if (ck.needs_confirm && b.confirm !== true) {
        throw U.httpError(409, `${ck.counts.mismatch ? `${ck.counts.mismatch} difference(s) between the figures (shown in red)` : ''}${ck.counts.mismatch && ck.issues.some(i => i.code === 'final_balance') ? '; ' : ''}${ck.issues.filter(i => i.code === 'final_balance').map(i => i.text).join('')}. The figures are kept as entered — save anyway?`, { warnings: ck.issues });
      }
      rows = LS.storeRows(ck);
      const edited = rows.reduce((a, r) => a + Object.values(r.src).filter(v => v === 'edited').length, 0);
      const calc = rows.reduce((a, r) => a + Object.values(r.src).filter(v => v === 'calc').length, 0);
      const reg = LS.regularEmi(rows);
      extra = { emi: reg.emi, rate: null, method: pre.loan.interest_method || '', warnings: ck.issues, confirm: ck.needs_confirm ? { note: `${ck.counts.mismatch} difference(s)${ck.issues.some(i => i.code === 'final_balance') ? `; ${ck.issues.find(i => i.code === 'final_balance').text}` : ''} — confirmed by the user`, by: actor.name } : null };
      if (x) extra.import = { id: x.im.id, original_name: x.im.original_name, method: x.im.method, sheet: x.im.sheet_name || '', mapping: x.im.mapping || null, edited, calc, counts: ck.counts, reconciliation: ck.reconciliation, doc_id: x.im.doc_id || '', sha256: x.im.sha256 };
    }
    const hash = LS.rowsHash(rows);
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, req.params.id);
      const sched = (await tx.get(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
      checkRev(sched.rev, b.rev);
      const cur = activeOf(sched);
      if (cur && !reason) throw U.httpError(400, `Give the reason for revising the schedule (Version ${cur.v} stays in the history)`, { errors: { reason: 'Reason for the revision is required' } });
      if (cur && cur.hash === hash) throw U.httpError(409, `These figures are the same as the active schedule (Version ${cur.v}) — nothing to save`);
      if (sched.versions.length >= MAX_VERSIONS) throw U.httpError(400, 'Too many versions of this schedule');
      const now = U.nowIso();
      const v = { v: sched.versions.length + 1, status: 'active', source, reason: reason || (cur ? '' : 'First schedule'), by: actor.name, by_id: actor.id, at: now, rows, totals: LS.totalsOf(rows), hash, ...extra };
      if (b.edited_from && sched.versions.some(z => z.v === Number(b.edited_from))) v.edited_from = Number(b.edited_from);
      // the original file of an import: saved once, under Documents → Repayment Schedule (an import from a saved document links it)
      let fileId = null;
      if (x) {
        const list = (await tx.get(importsKey(sp), null)) || { imports: [] };
        const im = list.imports.find(z => z.id === x.im.id);
        if (!im || ['confirmed', 'discarded'].includes(im.status)) throw U.httpError(409, 'This import was already saved or discarded — open the schedule again');
        const docsStore = (await tx.get(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs();
        const types = (await tx.get(LDOC.KEYS(sp).types, null)) || LDOC.EMPTY.types();
        let doc = im.doc_id ? docsStore.docs.find(d => d.id === im.doc_id) : docsStore.docs.find(d => d.loan_id === loan.id && d.versions.some(z => z.sha256 === im.sha256));
        if (!doc) {
          const { files } = await S.load(tx, sp, ['files']);
          const f = AT.add(files, { prepared: { sha: im.sha256, size: im.size, type: im.type, mime: im.mime, original_name: im.original_name, scan: im.scan }, entity_id: loan.entity_id, kind: LDOC.KIND, actor, sample: sp === 'demo', separate: true });
          doc = LDOC.addDoc(docsStore, { loan, typeId: 'schedule', types, meta: { name: `Repayment schedule — ${im.original_name.replace(/\.[A-Za-z0-9]{1,6}$/, '')}`.slice(0, 150), date: '', remarks: `Imported into the Repayment Schedule as Version ${v.v}` }, file: f, actor, source: 'import' });
          AT.addLink(f, { module: LDOC.MODULE, id: `${doc.id}@1` });
          S.set(tx, sp, 'files', files);
          fileId = f.id;
        } else doc.history.push({ at: now, by: actor.name, action: 'imported', note: `Imported into the Repayment Schedule as Version ${v.v}` });
        tx.set(LDOC.KEYS(sp).docs, docsStore);
        v.import.doc_id = doc.id;
        Object.assign(im, { status: 'confirmed', version: v.v, doc_id: doc.id, confirmed_by: actor.name, confirmed_at: now });
        tx.set(importsKey(sp), list);
      }
      if (cur) Object.assign(cur, { status: 'superseded', superseded_at: now, superseded_by: actor.name });
      sched.versions.push(v);
      sched.active = v.v;
      if (sched.draft && b.keep_draft !== true) { sched.old_drafts = [...(sched.old_drafts || []), { ...sched.draft, replaced_at: now, replaced_by: actor.name, note: `Version ${v.v} saved` }].slice(-10); sched.draft = null; }
      sched.rev += 1;
      tx.set(schedKey(sp, loan.id), sched);
      const what = `${cur ? `revised: Version ${cur.v} → Version ${v.v}` : `Version ${v.v} saved`} (${SRC_LABEL[source]}, ${rows.length} row(s), total repayment ${LN.inr(v.totals.emi)})`;
      await addHistory(tx, sp, stamp(loan), actor, 'schedule_saved', [{ section: 'schedule', field: 'version', label: 'Repayment Schedule', kind: 'financial', from: cur ? `Version ${cur.v} (${SRC_LABEL[cur.source]})` : '', to: `Version ${v.v} (${SRC_LABEL[source]})` }], { reason: v.reason });
      await audit(tx, req, { action: 'loan_schedule_saved', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, after: { v: v.v, source, rows: rows.length, totals: v.totals, reason: v.reason }, summary: `Loan ${loan.loan_no}: repayment schedule ${what}${v.reason ? ` — ${v.reason}` : ''}` });
      return { v, fileId };
    });
    if (out.fileId && h.autoCopyFiles) h.autoCopyFiles(sp, [out.fileId]);
    res.json({ version: versionMeta(out.v), message: `Repayment schedule saved as Version ${out.v.v} (${SRC_LABEL[source]})` });
  }));

  router.post('/loans/:id/schedule/draft/discard', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const out = await store.transaction(async tx => {
      const { loan } = await loanOf(tx, req);
      const sched = (await tx.get(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
      checkRev(sched.rev, req.body && req.body.rev);
      if (!sched.draft) throw U.httpError(404, 'No draft');
      sched.old_drafts = [...(sched.old_drafts || []), { ...sched.draft, replaced_at: U.nowIso(), replaced_by: actor.name, note: 'Draft set aside' }].slice(-10);   // kept, not deleted
      sched.draft = null;
      sched.rev += 1;
      tx.set(schedKey(sp, loan.id), sched);
      await audit(tx, req, { action: 'loan_schedule_draft_set_aside', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: repayment schedule draft set aside` });
      return { rev: sched.rev };
    });
    res.json(out);
  }));

  /** Floating rate: Revise Interest Rate — preview, or save as a new version (only the instalments after the effective date change) */
  router.post('/loans/:id/schedule/revise-rate', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const preview = b.preview !== false;
    if (!preview) mustWrite(req);
    const { loan } = await loanOf(store, req);
    const sched = (await store.read(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
    const cur = activeOf(sched);
    if (!cur) throw U.httpError(400, 'Save a repayment schedule first');
    if (loan.rate_type !== 'Floating' && b.confirm_fixed !== true) throw U.httpError(409, `This loan is recorded with a Fixed rate (Loan Master). Revise the rate anyway?`, { warnings: [{ code: 'fixed_rate', message: 'Type of Rate is Fixed' }] });
    const revisions = ((await store.read(ratesKey(sp), null)) || {})[loan.id] || [];
    const r = LS.revise({ rows: cur.rows, settings: cur.settings || null }, loan, { rate: b.rate, effective_date: b.effective_date, mode: b.mode }, { oldRate: rateOn(loan, revisions, LN.toDate(b.effective_date) || '9999-12-31').rate });
    if (r.errors) throw U.httpError(400, `Check: ${Object.values(r.errors).join('; ')}`, { errors: r.errors });
    // kept instalments exactly as they were; the recalculated ones marked projected (a date already in the schedule keeps its source)
    const rows = r.rows.map((x, i) => {
      if (i < r.kept) return x;
      const old = cur.rows[i];
      const keepP = r.mode === 'keep_principal' && old;            // a split schedule's principal and balance stay as they were
      return { ...x, projected: true, src: { date: old && old.date === x.date ? (old.src || {}).date || 'calc' : 'calc', principal: keepP ? (old.src || {}).principal || 'calc' : 'calc', interest: 'calc', emi: 'calc', closing: keepP ? (old.src || {}).closing || 'calc' : 'calc' } };
    });
    const info = { old_rate: r.old_rate, rate: r.rate, effective_date: r.effective_date, mode: r.mode, kept: r.kept, changed: r.changed, emi: r.emi, from_version: cur.v };
    if (preview) return res.json({ rows, totals: LS.totalsOf(rows), revision: info, adjustments: r.adjustments, warnings: r.warnings, base_totals: cur.totals });
    const reason = tidyStr(b.reason, 500) || `Rate revised from ${r.old_rate}% to ${r.rate}% w.e.f. ${LN.dmy(r.effective_date)}`;
    const out = await store.transaction(async tx => {
      const s2 = (await tx.get(schedKey(sp, loan.id), null)) || EMPTY_SCHED();
      checkRev(s2.rev, b.rev);
      const c2 = activeOf(s2);
      if (!c2 || c2.v !== cur.v) throw U.httpError(409, 'The schedule was changed after you opened it — open it again');
      const now = U.nowIso();
      const v = { v: s2.versions.length + 1, status: 'active', source: c2.source, reason, by: actor.name, by_id: actor.id, at: now, rows, totals: LS.totalsOf(rows), hash: LS.rowsHash(rows),
        settings: r.settings && !r.settings.inferred ? r.settings : c2.settings || null, settings_form: c2.settings_form || null, rate: r.rate, method: c2.method, emi: r.emi ?? c2.emi, adjustments: r.adjustments, warnings: r.warnings, revision: info, import: c2.import || null };
      Object.assign(c2, { status: 'superseded', superseded_at: now, superseded_by: actor.name });
      s2.versions.push(v);
      s2.active = v.v;
      s2.rev += 1;
      tx.set(schedKey(sp, loan.id), s2);
      const allRates = (await tx.get(ratesKey(sp), null)) || {};
      allRates[loan.id] = [...(allRates[loan.id] || []), { id: U.uid('LRR'), loan_id: loan.id, entity_id: loan.entity_id, ...info, version_to: v.v, reason, by: actor.name, by_id: actor.id, at: now }];
      tx.set(ratesKey(sp), allRates);
      await addHistory(tx, sp, stamp(loan), actor, 'schedule_rate', [{ section: 'schedule', field: 'rate', label: 'Rate of Interest (revision)', kind: 'financial', from: `${r.old_rate}%`, to: `${r.rate}% w.e.f. ${LN.dmy(r.effective_date)} (${r.mode === 'keep_emi' ? 'EMI kept, tenure revised' : r.mode === 'keep_principal' ? 'principal kept, interest recalculated' : 'tenure kept, EMI revised'})` },
        { section: 'schedule', field: 'version', label: 'Repayment Schedule', kind: 'financial', from: `Version ${c2.v}`, to: `Version ${v.v}` }], { reason });
      await audit(tx, req, { action: 'loan_rate_revised', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, after: info, summary: `Loan ${loan.loan_no}: rate ${r.old_rate}% → ${r.rate}% w.e.f. ${LN.dmy(r.effective_date)}; schedule Version ${c2.v} → ${v.v} (${r.changed} instalment(s) recalculated, ${r.kept} kept)` });
      return v;
    });
    res.json({ version: versionMeta(out), message: `Rate revised — schedule Version ${out.v} is active (${r.changed} instalment(s) recalculated, marked projected)` });
  }));

  // ── Import (Excel / CSV / Word / PDF, scans by OCR) ──────────────────────────
  const ocrOpts = () => (h.isVercel ? { ocrMs: 120000, ocrPages: 6 } : {});
  function extractView(g, loan, { sheet, mapping, dataStart }) {
    const s = g.sheets[sheet];
    if (!s) throw U.httpError(400, 'That sheet / table was not found in the file');
    const d = LI.detect(s);
    const map = mapping || d.mapping;
    const ds = Number.isInteger(dataStart) ? dataStart : d.data_start;
    const ex = map && Object.keys(map).length ? LI.extract(s, map, ds) : { rows: [], skipped: {}, opening: null };
    const opening = ex.opening !== null && ex.opening !== undefined && !Number.isNaN(Number(ex.opening)) ? Math.round(Number(ex.opening) * 100) : null;
    return { detected: { ...d, mapping: map, data_start: ds, user_mapping: !!mapping }, ext: { rows: ex.rows, opening: opening ?? loan.disbursed_paise ?? null, opening_from_file: opening !== null }, skipped: ex.skipped };
  }
  function cleanMapping(m, width) {
    if (!m || typeof m !== 'object') return null;
    const out = {};
    for (const f of LI.FIELDS) { const v = m[f]; if (v === '' || v === null || v === undefined) continue; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n >= Math.max(width, 1)) throw U.httpError(400, `Column for ${LS.FIELD_LABEL[f] || f} is not in the sheet`); out[f] = n; }
    const used = Object.values(out);
    if (new Set(used).size !== used.length) throw U.httpError(400, 'Each column can be used for one field only');
    return out;
  }
  const importView = im => ({ id: im.id, original_name: im.original_name, type: im.type, size: im.size, status: im.status, method: im.method || '', at: im.at, by: im.by, origin: im.origin, doc_id: im.doc_id || '', version: im.version || null, error: im.error || '', sheet_name: im.sheet_name || '', counts: im.counts || null });

  async function respondExtract(loan, im, g, sel) {
    const ev = extractView(g, loan, sel);
    const ck = checked(loan, ev.ext.rows.map(r => ({ no: r.no ?? '', date: r.date ?? '', principal: r.principal ?? '', interest: r.interest ?? '', emi: r.emi ?? '', closing: r.closing ?? '' })), ev.ext);
    const s = g.sheets[sel.sheet];
    return {
      import: importView(im), sheets: LI.rankSheets(g).sort((a, b) => a.index - b.index), sheet: sel.sheet, notes: g.notes || [],
      detected: { mapping: ev.detected.mapping, labels: ev.detected.labels, columns: ev.detected.columns, data_start: ev.detected.data_start, header: ev.detected.header, inferred: ev.detected.inferred, user_mapping: ev.detected.user_mapping },
      columns: Array.from({ length: Math.min(40, Math.max(...s.rows.slice(0, 200).map(r => r.length), 0)) }, (_, i) => ({ index: i, label: (ev.detected.labels && ev.detected.labels[i]) || `Column ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`, sample: s.rows.slice(ev.detected.data_start, ev.detected.data_start + 3).map(r => (r[i] ? String(r[i].t ?? r[i].v ?? '').slice(0, 20) : '')).filter(Boolean) })),
      rows: ck.rows, counts: ck.counts, issues: ck.issues, can_save: ck.can_save, needs_confirm: ck.needs_confirm, reconciliation: ck.reconciliation, totals: ck.totals,
      skipped: ev.skipped, opening: ev.ext.opening, opening_from_file: ev.ext.opening_from_file, ext: ev.ext,
    };
  }

  /** One import: the file read now; the record and the read sheets kept (history; another sheet / mapping later) */
  async function startImport(req, loan, file, origin) {
    const { sp, actor } = req.c2;
    // the same file already confirmed into this loan's schedule is not imported twice
    const list0 = (await store.read(importsKey(sp), null)) || { imports: [] };
    const dup = list0.imports.find(z => z.loan_id === loan.id && z.sha256 === file.sha && z.status === 'confirmed');
    if (dup) throw U.httpError(409, `This file was already imported into the schedule as Version ${dup.version} (${U.istText ? U.istText(dup.confirmed_at) : dup.confirmed_at} IST by ${dup.confirmed_by}) — it is not imported twice`);
    const buf = file.buffer || (await BL.read(sp, file.sha));
    if (!buf) throw U.httpError(404, 'The stored file is missing — restore it from the backup');
    let g = null, error = '';
    try { g = await LI.readGrids(buf, file.type, ocrOpts()); } catch (e) { error = String(e.message || e).slice(0, 300); }
    const ranked = g ? LI.rankSheets(g) : [];
    const best = ranked[0];
    const im = { id: U.uid('LI'), loan_id: loan.id, entity_id: loan.entity_id, sha256: file.sha, size: file.size, type: file.type, mime: file.mime, original_name: file.original_name, scan: file.scan,
      origin, doc_id: origin.doc_id || '', status: error ? 'failed' : best && best.instalments ? 'read' : 'no_table', method: g ? g.method : '', error, by: actor.name, by_id: actor.id, at: U.nowIso(), sheet: best ? best.index : 0, sheet_name: best ? best.name : '' };
    let out = null;
    if (g) {
      out = await respondExtract(loan, im, g, { sheet: im.sheet });
      im.counts = out.counts;
      im.mapping = out.detected.mapping;
    }
    await store.transaction(async tx => {
      const list = (await tx.get(importsKey(sp), null)) || { imports: [] };
      list.imports.push(im);
      if (list.imports.length > MAX_IMPORTS) list.imports = list.imports.slice(-MAX_IMPORTS);
      tx.set(importsKey(sp), list);
      if (g) tx.set(importKey(sp, im.id), { sheets: g.sheets, method: g.method, notes: g.notes || [], extracted: out.ext });
      await addHistory(tx, sp, stamp(loan), actor, 'schedule_import', [{ section: 'schedule', field: 'import', label: 'Repayment Schedule · import', kind: 'financial', from: '', to: `${im.original_name} — ${error ? `could not be read (${error})` : out ? `${out.rows.length} instalment(s) read` : 'read'}` }]);
      await audit(tx, req, { action: 'loan_schedule_import', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: "${im.original_name}" uploaded for the repayment schedule (${im.method || im.type}; ${error ? `not read: ${error}` : `${out ? out.rows.length : 0} instalment(s) read`}; sha256 ${String(im.sha256).slice(0, 12)}…)` });
    });
    if (error) throw U.httpError(422, error, { preview: { import: importView(im) } });
    if (!out.rows.length) return { ...out, import: importView(im), message: 'No repayment table was found automatically — choose the sheet and map the columns' };
    return out;
  }

  router.post('/loans/:id/schedule/import', gate(WRITERS), upload.single('file'), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    if (loan.status === 'Cancelled') throw U.httpError(400, 'This loan is cancelled');
    const prepared = await DOC.prepare(sp, req.file, { maxMb: maxMb(req), allowDoc: true, only: LDOC.IMPORTABLE });
    const out = await startImport(req, loan, { ...prepared, buffer: req.file.buffer }, { kind: 'upload' });
    res.json(out);
  }));

  router.post('/loans/:id/documents/:docId/import', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const docs = (await store.read(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs();
    const d = docs.docs.find(x => x.id === req.params.docId && x.loan_id === loan.id);
    if (!d) throw U.httpError(404, 'Document not found');
    const v = d.versions.find(x => x.v === Number((req.body && req.body.v) || d.versions.length)) || d.versions[d.versions.length - 1];
    if (!LDOC.IMPORTABLE.includes(LDOC.fileType(v))) throw U.httpError(415, 'Only Excel, CSV, Word or PDF files can be imported into the repayment schedule');
    if (v.scan === 'infected') throw U.httpError(403, 'This file failed the malware scan');
    const out = await startImport(req, loan, { sha: v.sha256, size: v.size, type: LDOC.fileType(v), mime: v.mime, original_name: v.original_name, scan: { status: v.scan } }, { kind: 'document', doc_id: d.id, v: v.v });
    res.json(out);
  }));

  async function loadImport(req, loan) {
    const { sp } = req.c2;
    const list = (await store.read(importsKey(sp), null)) || { imports: [] };
    const im = list.imports.find(x => x.id === req.params.importId && x.loan_id === loan.id);
    if (!im) throw U.httpError(404, 'Import not found');
    const g = await store.read(importKey(sp, im.id), null);
    return { im, g };
  }
  /** Another sheet / table, or columns mapped by the user → read again */
  router.post('/loans/:id/schedule/import/:importId/extract', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const { im, g } = await loadImport(req, loan);
    if (!g || !g.sheets) throw U.httpError(400, 'This file could not be read — upload it again');
    if (['confirmed', 'discarded'].includes(im.status)) throw U.httpError(409, `This import was already ${im.status}`);
    const b = req.body || {};
    const sheet = Number.isInteger(Number(b.sheet)) ? Number(b.sheet) : im.sheet;
    const s = g.sheets[sheet];
    if (!s) throw U.httpError(400, 'That sheet / table was not found in the file');
    const width = Math.max(...s.rows.map(r => r.length), 0);
    const mapping = cleanMapping(b.mapping, width);
    const dataStart = b.data_start === undefined || b.data_start === '' ? undefined : Math.max(0, Math.min(s.rows.length, Number(b.data_start) || 0));
    const out = await respondExtract(loan, im, g, { sheet, mapping, dataStart });
    await store.transaction(async tx => {
      const list = (await tx.get(importsKey(sp), null)) || { imports: [] };
      const x = list.imports.find(z => z.id === im.id);
      Object.assign(x, { sheet, sheet_name: s.name, mapping: out.detected.mapping, counts: out.counts, status: out.rows.length ? 'read' : 'no_table' });
      tx.set(importsKey(sp), list);
      tx.set(importKey(sp, im.id), { ...g, extracted: out.ext });
    });
    res.json(out);
  }));

  router.get('/loans/:id/schedule/import/:importId/preview', gate(), wrap(async (req, res) => {
    const { loan } = await loanOf(store, req);
    const { g } = await loadImport(req, loan);
    if (!g || !g.sheets) throw U.httpError(400, 'This file could not be read');
    res.json(LI.previewOf(g, 80));
  }));

  router.post('/loans/:id/schedule/import/:importId/discard', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const { loan } = await loanOf(store, req);
    await store.transaction(async tx => {
      const list = (await tx.get(importsKey(sp), null)) || { imports: [] };
      const x = list.imports.find(z => z.id === req.params.importId && z.loan_id === loan.id);
      if (!x) throw U.httpError(404, 'Import not found');
      if (x.status === 'confirmed') throw U.httpError(409, 'This import is saved in the schedule');
      Object.assign(x, { status: 'discarded', discarded_by: actor.name, discarded_at: U.nowIso() });   // kept in the import history
      tx.set(importsKey(sp), list);
      await audit(tx, req, { action: 'loan_schedule_import_discarded', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: import of "${x.original_name}" discarded (not saved in the schedule)` });
    });
    res.json({ ok: true });
  }));

  router.get('/loans/:id/schedule/imports', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const list = (await store.read(importsKey(sp), null)) || { imports: [] };
    res.json({ imports: list.imports.filter(x => x.loan_id === loan.id).reverse().slice(0, 200).map(importView) });
  }));

  // ── Fixed deposits ───────────────────────────────────────────────────────────
  /** Bank accounts already recorded for the company (ESCROW of its loans, FDs) — offered to copy; numbers stay encrypted */
  function bankChoices(all, fdAll, entityId, skipFd) {
    const out = [];
    for (const l of all.loans.loans.filter(x => x.entity_id === entityId)) {
      const e = all.escrow[l.id];
      if (e && e.active && e.bank) out.push({ ref: `escrow:${l.id}`, source: 'escrow', label: `ESCROW · ${l.loan_no} · ${e.bank}${e.account_last4 ? ` ${LN.mask(e.account_last4, e.account_len)}` : ''}`, holder: e.holder || '', bank: e.bank, ifsc: e.ifsc || '', branch: e.branch || '', has_account: !!e.account, account_masked: LN.mask(e.account_last4, e.account_len), fp: e.account_fp || '' });
      for (const f of ((fdAll[l.id] || {}).fds || [])) {
        for (const w of (f.withdrawals || [])) {
          const b = w.bank;
          if (!b || !b.bank || w.status === 'reversed') continue;
          out.push({ ref: `wd:${l.id}:${f.id}:${w.id}`, source: 'recorded', label: `Credited earlier · ${b.holder ? `${b.holder} · ` : ''}${b.bank}${b.account_last4 ? ` ${LN.mask(b.account_last4, b.account_len)}` : ''}`, holder: b.holder || '', bank: b.bank, ifsc: b.ifsc || '', branch: b.branch || '', has_account: !!b.account, account_masked: LN.mask(b.account_last4, b.account_len), fp: b.account_fp || '' });
        }
        if (f.id === skipFd || !f.bank || !f.bank.bank) continue;
        out.push({ ref: `fd:${l.id}:${f.id}`, source: 'recorded', label: `FD No. ${f.fd_no} · ${l.loan_no} · ${f.bank.bank}${f.bank.account_last4 ? ` ${LN.mask(f.bank.account_last4, f.bank.account_len)}` : ''}`, holder: f.bank.holder || '', bank: f.bank.bank, ifsc: f.bank.ifsc || '', branch: f.bank.branch || '', has_account: !!f.bank.account, account_masked: LN.mask(f.bank.account_last4, f.bank.account_len), fp: f.bank.account_fp || '' });
      }
    }
    // the same account twice (same bank and number) is offered once
    const seen = new Set();
    return out.filter(c => { const k = `${LN.nameKey(c.bank)}|${c.fp || c.ref}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  function copiedOf(all, fdAll, entityId, ref) {
    if (!ref) return null;
    const [kind, a, b] = String(ref).split(':');
    if (kind === 'escrow') { const l = all.loans.loans.find(x => x.id === a && x.entity_id === entityId); const e = l && all.escrow[l.id]; return e && e.active && e.account ? { account: e.account, account_last4: e.account_last4, account_len: e.account_len, account_fp: e.account_fp || '', from: `ESCROW of ${l.loan_no}` } : null; }
    if (kind === 'fd') { const l = all.loans.loans.find(x => x.id === a && x.entity_id === entityId); const f = l && ((fdAll[l.id] || {}).fds || []).find(x => x.id === b); return f && f.bank && f.bank.account ? { account: f.bank.account, account_last4: f.bank.account_last4, account_len: f.bank.account_len, account_fp: f.bank.account_fp || '', from: `FD No. ${f.fd_no} of ${l.loan_no}` } : null; }
    if (kind === 'wd') {
      const wid = String(ref).split(':')[3];
      const l = all.loans.loans.find(x => x.id === a && x.entity_id === entityId); const f = l && ((fdAll[l.id] || {}).fds || []).find(x => x.id === b); const w = f && (f.withdrawals || []).find(x => x.id === wid);
      return w && w.bank && w.bank.account ? { account: w.bank.account, account_last4: w.bank.account_last4, account_len: w.bank.account_len, account_fp: w.bank.account_fp || '', from: `a withdrawal of FD No. ${f.fd_no} (${l.loan_no})` } : null;
    }
    return null;
  }
  const fdNosOf = (all, fdAll, entityId, skipId) => all.loans.loans.filter(l => l.entity_id === entityId).flatMap(l => ((fdAll[l.id] || {}).fds || []).filter(f => f.id !== skipId).map(f => ({ no: f.fd_no, where: `loan ${l.loan_no}` })));

  router.get('/loans/:id/fds', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { all, loan } = await loanOf(store, req);
    const t = await today(store, sp);
    const fdAll = (await store.read(LF.KEY(sp), null)) || LF.EMPTY();
    const e = fdAll[loan.id] || { applicable: '', fds: [], rev: 0 };
    const asOf = U.isDate(String(req.query.as_on || '')) ? String(req.query.as_on) : t;
    res.json({
      today: t, as_on: asOf, applicable: e.applicable || '', rev: e.rev || 0, fds: (e.fds || []).map(f => LF.fdView(f, loan, asOf)), summary: LF.summary(e.fds || [], loan, t, asOf), can_edit: canEdit(actor) && loan.status !== 'Cancelled', can_reveal: canEdit(actor),
      loan: { id: loan.id, loan_no: loan.loan_no, end_date: loan.end_date, disbursed: LN.rupees(loan.disbursed_paise ?? null) },
      bank_choices: canEdit(actor) ? bankChoices(all, fdAll, loan.entity_id).map(({ fp, ...c }) => c) : [],
      constants: { statuses: LF.STATUSES, payouts: LF.PAYOUTS, units: LF.UNITS, banks: LN.BANKS, wd_types: LF.WD_TYPES, wd_doc_types: LF.WD_DOC_TYPES, master_note: 'No company bank account master is kept in this module yet — accounts already recorded for this company (ESCROW, other FDs) can be copied, or type the details' },
    });
  }));

  router.post('/loans/:id/fds/applicable', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const want = req.body && req.body.applicable;
    if (!['Yes', 'No'].includes(want)) throw U.httpError(400, 'Fixed Deposit Applicable: Yes or No?');
    const out = await store.transaction(async tx => {
      const { loan } = await loanOf(tx, req);
      const fdAll = (await tx.get(LF.KEY(sp), null)) || LF.EMPTY();
      const e = fdAll[loan.id] || { applicable: '', fds: [], rev: 0 };
      checkRev(e.rev || 0, req.body.rev, e.updated_by);
      if (want === 'No' && (e.fds || []).some(f => f.status === 'Active')) throw U.httpError(400, 'Active fixed deposits are recorded for this loan — change their status (Matured / Released …) first');
      const from = e.applicable || '';
      if (from === want) return { rev: e.rev || 0, applicable: want };
      Object.assign(e, { applicable: want, rev: (e.rev || 0) + 1, updated_at: U.nowIso(), updated_by: actor.name });
      fdAll[loan.id] = e;
      tx.set(LF.KEY(sp), fdAll);
      await addHistory(tx, sp, stamp(loan), actor, 'fd', [{ section: 'fd', field: 'applicable', label: 'Fixed Deposit Applicable', kind: 'general', from, to: want }]);
      await audit(tx, req, { action: 'loan_fd_applicable', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: Fixed Deposit Applicable ${from || '(not set)'} → ${want}` });
      return { rev: e.rev, applicable: want };
    });
    res.json(out);
  }));

  async function saveFd(req, res, fdId) {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const body = req.body || {};
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, req.params.id);
      if (loan.status === 'Cancelled') throw U.httpError(400, 'This loan is cancelled');
      const { meta } = await S.load(tx, sp, ['meta']);
      const t = S.todayFor(sp, meta);
      const fdAll = (await tx.get(LF.KEY(sp), null)) || LF.EMPTY();
      const e = fdAll[loan.id] || { applicable: '', fds: [], rev: 0 };
      if (e.applicable === 'No') throw U.httpError(400, 'Fixed Deposit Applicable is No for this loan — set it to Yes first');
      const existing = fdId ? (e.fds || []).find(f => f.id === fdId) : null;
      if (fdId && !existing) throw U.httpError(404, 'Fixed deposit not found');
      if (existing) checkRev(existing.rev || 1, body.rev, existing.modified_by);
      if (!existing && (e.fds || []).length >= LF.MAX_FDS) throw U.httpError(400, `At most ${LF.MAX_FDS} fixed deposits per loan`);
      const copied = body.bank && body.bank.copy_ref ? copiedOf(all, fdAll, loan.entity_id, body.bank.copy_ref) : null;
      if (body.bank && body.bank.copy_ref && !copied && !LN.cleanAccount(body.bank.account)) throw U.httpError(400, 'The bank account chosen to copy was not found — choose it again or type the details');
      const c = LF.clean(body, { loan, otherNos: fdNosOf(all, fdAll, loan.entity_id, fdId), savedAccount: !!(existing && existing.bank && existing.bank.account), copied, today: t, savedLoanPct: existing ? existing.loan_pct ?? null : null });
      const wds = existing ? LF.validWd(existing) : [];
      if (wds.length) {
        const out = wds.reduce((a, w) => a + w.amount_paise, 0);
        if (c.fd.amount_paise && c.fd.amount_paise < out) c.errors.amount = `${LN.inr(out)} of this FD is already withdrawn — the Fixed Deposit Amount cannot be less`;
        else if (c.fd.amount_paise && c.fd.amount_paise !== existing.amount_paise && LF.ledger({ ...existing, amount_paise: c.fd.amount_paise }, wds).problems.length) c.errors.amount = 'With this amount a recorded withdrawal would take the balance below zero';
        if (c.fd.date && c.fd.date > wds[0].date) c.errors.date = `A withdrawal is recorded on ${LN.dmy(wds[0].date)} — the Fixed Deposit Date cannot be after it`;
      }
      const errs = Object.values(c.errors);
      if (errs.length) throw U.httpError(400, `Check the highlighted fields: ${errs.slice(0, 3).join('; ')}${errs.length > 3 ? ` (and ${errs.length - 3} more)` : ''}`, { errors: c.errors });
      const now = U.nowIso();
      const B = c.bank;
      let acc = { account: null, account_last4: '', account_len: 0, account_fp: '' };
      if (B.account) acc = { account: LN.seal(B.account, h.env || process.env), account_last4: B.account.slice(-4), account_len: B.account.length, account_fp: LN.fingerprint(B.account, h.env || process.env) };
      else if (B.copied) acc = { account: B.copied.account, account_last4: B.copied.account_last4, account_len: B.copied.account_len, account_fp: B.copied.account_fp };
      else if (B.keep && existing && existing.bank) acc = { account: existing.bank.account, account_last4: existing.bank.account_last4, account_len: existing.bank.account_len, account_fp: existing.bank.account_fp || '' };
      const bank = { source: B.copied ? (String(body.bank.copy_ref).startsWith('escrow:') ? 'escrow' : 'recorded') : B.source, holder: B.holder, bank: B.bank, ifsc: B.ifsc, branch: B.branch, ...acc, copied_from: B.copied ? B.copied.from : '' };
      const before = existing ? JSON.parse(JSON.stringify(existing)) : null;
      let fd = existing;
      if (!fd) {
        fd = { id: U.uid('FD'), created_by: actor.name, created_by_id: actor.id, created_at: now, rev: 0, status_log: [] };
        e.fds = [...(e.fds || []), fd];
      }
      const fromStatus = existing ? existing.status : '';
      Object.assign(fd, c.fd, { bank, modified_by: actor.name, modified_by_id: actor.id, modified_at: now, rev: (fd.rev || 0) + 1 });
      if (fromStatus !== fd.status) fd.status_log = [...(fd.status_log || []), { from: fromStatus, to: fd.status, date: fd.status_date || '', at: now, by: actor.name }];
      if ((fd.withdrawals || []).length) LF.settle(fd);
      if (!e.applicable) e.applicable = 'Yes';
      Object.assign(e, { rev: (e.rev || 0) + 1, updated_at: now, updated_by: actor.name });
      fdAll[loan.id] = e;
      tx.set(LF.KEY(sp), fdAll);
      const changes = LF.diff(before, fd);
      await addHistory(tx, sp, stamp(loan), actor, 'fd', changes);
      await audit(tx, req, { action: existing ? 'loan_fd_updated' : 'loan_fd_added', object_type: 'loan_fd', object_id: fd.id, entity_id: loan.entity_id, after: { fd_no: fd.fd_no, changes: changes.slice(0, 40) },
        summary: `Loan ${loan.loan_no}: fixed deposit ${existing ? `changed (${changes.length} change${changes.length === 1 ? '' : 's'})` : 'added'} — ${LF.fdLine(fd)}` });
      return { fd: LF.fdView(fd, loan), warnings: c.warnings, summary: LF.summary(e.fds, loan, t), rev: e.rev };
    });
    res.json({ ...out, message: `Fixed deposit ${out.fd.fd_no} ${fdId ? 'saved' : 'added'}` });
  }
  router.post('/loans/:id/fds', gate(WRITERS), wrap((req, res) => saveFd(req, res, null)));
  router.put('/loans/:id/fds/:fdId', gate(WRITERS), wrap((req, res) => saveFd(req, res, req.params.fdId)));

  router.post('/loans/:id/fds/:fdId/reveal', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const fdAll = (await store.read(LF.KEY(sp), null)) || LF.EMPTY();
    const f = ((fdAll[loan.id] || {}).fds || []).find(x => x.id === req.params.fdId);
    if (!f || !f.bank || !f.bank.account) throw U.httpError(404, 'No bank account number is kept for this fixed deposit');
    const number = LN.open(f.bank.account, h.env || process.env);
    if (!number) throw U.httpError(500, 'The account number could not be read: the encryption key on the server is not the one it was saved with');
    await store.transaction(tx => audit(tx, req, { action: 'loan_fd_account_viewed', object_type: 'loan_fd', object_id: f.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: FD ${f.fd_no} bank account number (${LN.mask(f.bank.account_last4, f.bank.account_len)}) shown in full` }));
    res.json({ account_no: number });
  }));

  // ── FD withdrawals (22 Dec 2026): record, correct, reverse — never removed; balances worked again in date order every time ──
  const sealBank = (B, existing) => {
    let acc = { account: null, account_last4: '', account_len: 0, account_fp: '' };
    if (B.account) acc = { account: LN.seal(B.account, h.env || process.env), account_last4: B.account.slice(-4), account_len: B.account.length, account_fp: LN.fingerprint(B.account, h.env || process.env) };
    else if (B.copied) acc = { account: B.copied.account, account_last4: B.copied.account_last4, account_len: B.copied.account_len, account_fp: B.copied.account_fp };
    else if (B.keep && existing) acc = { account: existing.account, account_last4: existing.account_last4, account_len: existing.account_len, account_fp: existing.account_fp || '' };
    return { holder: B.holder, bank: B.bank, ifsc: B.ifsc, branch: B.branch, ...acc };
  };
  /** One change to the withdrawals of an FD, in a transaction: fn(ctx) changes them; the balances are then checked from the start */
  async function withdrawalTx(req, fn) {
    mustWrite(req);
    const { sp, actor } = req.c2;
    return store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, req.params.id);
      if (loan.status === 'Cancelled') throw U.httpError(400, 'This loan is cancelled');
      const { meta } = await S.load(tx, sp, ['meta']);
      const t = S.todayFor(sp, meta);
      const fdAll = (await tx.get(LF.KEY(sp), null)) || LF.EMPTY();
      const e = fdAll[loan.id] || { applicable: '', fds: [], rev: 0 };
      const fd = (e.fds || []).find(f => f.id === req.params.fdId);
      if (!fd) throw U.httpError(404, 'Fixed deposit not found');
      fd.withdrawals = Array.isArray(fd.withdrawals) ? fd.withdrawals : [];
      const before = JSON.parse(JSON.stringify(fd.withdrawals));
      const r = await fn({ all, loan, fd, fdAll, today: t, actor, now: U.nowIso() });
      const L = LF.settle(fd);
      if (L.problems.length) throw U.httpError(400, L.problems[0].text, { errors: { amount: L.problems[0].text } });
      Object.assign(fd, { modified_by: actor.name, modified_by_id: actor.id, modified_at: U.nowIso(), rev: (fd.rev || 0) + 1 });
      Object.assign(e, { rev: (e.rev || 0) + 1, updated_at: U.nowIso(), updated_by: actor.name });
      fdAll[loan.id] = e;
      tx.set(LF.KEY(sp), fdAll);
      const w = fd.withdrawals.find(x => x.id === r.id);
      const changes = r.changes.map(c => ({ section: 'fd', field: `${fd.id}.wd.${w.id}.${c.field}`, label: `FD No. ${fd.fd_no} · withdrawal of ${LN.dmy(w.date)} · ${c.label}`, kind: 'financial', from: c.from, to: c.to }));
      // a correction or reversal moves the balances of later withdrawals: shown too
      for (const x of fd.withdrawals) {
        const o = before.find(y => y.id === x.id);
        if (x.id !== w.id && o && (o.closing_paise !== x.closing_paise || o.type !== x.type)) changes.push({ section: 'fd', field: `${fd.id}.wd.${x.id}.closing`, label: `FD No. ${fd.fd_no} · withdrawal of ${LN.dmy(x.date)} · Closing FD Balance (worked again)`, kind: 'financial', from: o.closing_paise === null ? '' : LN.inr(o.closing_paise), to: x.closing_paise === null ? '' : `${LN.inr(x.closing_paise)} (${x.type})` });
      }
      await addHistory(tx, sp, stamp(loan), actor, 'fd_withdrawal', changes, r.reason ? { reason: r.reason } : {});
      await audit(tx, req, { action: r.action, object_type: 'loan_fd_withdrawal', object_id: w.id, entity_id: loan.entity_id, after: { fd_no: fd.fd_no, changes: changes.slice(0, 40) }, summary: `Loan ${loan.loan_no}: FD ${fd.fd_no} — ${r.summary}` });
      return { withdrawal: LF.wdView(w), fd: LF.fdView(fd, loan, t), summary: LF.summary(e.fds, loan, t), rev: e.rev, message: r.message };
    });
  }
  const reasonOf = b => { const r = LN.tidy(b && b.reason).slice(0, 500); if (r.length < 5) throw U.httpError(400, 'Give the reason (at least 5 characters)', { errors: { reason: 'Reason is required' } }); return r; };

  router.post('/loans/:id/fds/:fdId/withdrawals', gate(WRITERS), wrap(async (req, res) => {
    const b = req.body || {};
    const ref = /^[A-Za-z0-9_-]{8,64}$/.test(String(b.client_ref || '')) ? String(b.client_ref) : '';
    res.json(await withdrawalTx(req, async ({ all, loan, fd, fdAll, today: t, actor, now }) => {
      // the same form sent twice (a double click, a retry) is recorded once
      if (ref && fd.withdrawals.some(x => x.client_ref === ref)) throw U.httpError(409, 'This withdrawal is already recorded (the same form was sent twice)');
      if (fd.withdrawals.length >= LF.MAX_WD) throw U.httpError(400, `At most ${LF.MAX_WD} withdrawals per FD`);
      if (fd.status !== 'Active') throw U.httpError(400, `FD No. ${fd.fd_no} is ${fd.status} — only an Active FD can be withdrawn from`);
      const copied = b.bank && b.bank.copy_ref ? copiedOf(all, fdAll, loan.entity_id, b.bank.copy_ref) : null;
      const c = LF.cleanWithdrawal(b, { fd, today: t, copied });
      const errs = Object.values(c.errors);
      if (errs.length) throw U.httpError(400, `Check the highlighted fields: ${errs.slice(0, 3).join('; ')}`, { errors: c.errors });
      // the balance available on that date (withdrawals before it) — and the whole history after it stays above zero (checked after)
      const avail = fd.amount_paise - LF.validWd(fd).filter(x => x.date <= c.w.date).reduce((a, x) => a + x.amount_paise, 0);
      if (c.w.amount_paise > avail) throw U.httpError(400, `Only ${LN.inr(avail)} of FD No. ${fd.fd_no} is available on ${LN.dmy(c.w.date)} — the withdrawal cannot be more`, { errors: { amount: `At most ${LN.inr(avail)}` } });
      if (c.w.type_chosen === 'Full' && c.w.amount_paise !== avail) throw U.httpError(400, `A full withdrawal takes the whole available balance (${LN.inr(avail)} on ${LN.dmy(c.w.date)})`, { errors: { amount: `Full withdrawal: ${LN.inr(avail)}` } });
      const w = { id: U.uid('FW'), entity_id: loan.entity_id, loan_id: loan.id, fd_id: fd.id, ...c.w, bank: { source: c.bank.copied ? 'recorded' : c.bank.source, ...sealBank(c.bank), copied_from: c.bank.copied ? c.bank.copied.from : '' },
        docs: [], status: 'valid', client_ref: ref, created_by: actor.name, created_by_id: actor.id, created_at: now, rev: 1, history: [] };
      fd.withdrawals.push(w);
      const changes = LF.wdDiff(null, w);
      w.history.push({ at: now, by: actor.name, action: 'recorded', reason: '', changes });
      const left = avail - w.amount_paise;
      return { id: w.id, changes, action: 'loan_fd_withdrawal_recorded', summary: `withdrawal recorded: ${LF.wdLine(w)}`, message: `Withdrawal of ${LN.inr(w.amount_paise)} recorded — ${left === 0 ? `FD No. ${fd.fd_no} is fully withdrawn` : `${LN.inr(left)} left in FD No. ${fd.fd_no}`}` };
    }));
  }));

  router.put('/loans/:id/fds/:fdId/withdrawals/:wid', gate(WRITERS), wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await withdrawalTx(req, async ({ all, loan, fd, fdAll, today: t, actor, now }) => {
      const w = fd.withdrawals.find(x => x.id === req.params.wid);
      if (!w) throw U.httpError(404, 'Withdrawal not found');
      if (w.status === 'reversed') throw U.httpError(400, 'This withdrawal was reversed — record a new one instead');
      checkRev(w.rev || 1, b.rev, w.modified_by || w.created_by);
      const reason = reasonOf(b);
      const copied = b.bank && b.bank.copy_ref ? copiedOf(all, fdAll, loan.entity_id, b.bank.copy_ref) : null;
      const c = LF.cleanWithdrawal(b, { fd, today: t, copied, savedAccount: !!(w.bank && w.bank.account) });
      const errs = Object.values(c.errors);
      if (errs.length) throw U.httpError(400, `Check the highlighted fields: ${errs.slice(0, 3).join('; ')}`, { errors: c.errors });
      const avail = fd.amount_paise - LF.validWd(fd).filter(x => x.id !== w.id && x.date <= c.w.date).reduce((a, x) => a + x.amount_paise, 0);
      if (c.w.amount_paise > avail) throw U.httpError(400, `Only ${LN.inr(avail)} of FD No. ${fd.fd_no} is available on ${LN.dmy(c.w.date)}`, { errors: { amount: `At most ${LN.inr(avail)}` } });
      if (c.w.type_chosen === 'Full' && c.w.amount_paise !== avail) throw U.httpError(400, `A full withdrawal takes the whole available balance (${LN.inr(avail)} on ${LN.dmy(c.w.date)})`, { errors: { amount: `Full withdrawal: ${LN.inr(avail)}` } });
      const before = JSON.parse(JSON.stringify(w));
      Object.assign(w, c.w, { bank: { source: c.bank.copied ? 'recorded' : c.bank.source, ...sealBank(c.bank, w.bank), copied_from: c.bank.copied ? c.bank.copied.from : (c.bank.keep ? (w.bank && w.bank.copied_from) || '' : '') },
        modified_by: actor.name, modified_by_id: actor.id, modified_at: now, rev: (w.rev || 1) + 1 });
      const changes = LF.wdDiff(before, w);
      if (!changes.length) throw U.httpError(409, 'Nothing was changed');
      w.history = [...(w.history || []), { at: now, by: actor.name, action: 'corrected', reason, changes }];
      return { id: w.id, changes, reason, action: 'loan_fd_withdrawal_corrected', summary: `withdrawal of ${LN.dmy(before.date)} corrected (${changes.map(x => x.label).join(', ')}) — ${reason}`, message: 'Withdrawal corrected — later balances worked again' };
    }));
  }));

  router.post('/loans/:id/fds/:fdId/withdrawals/:wid/reverse', gate(WRITERS), wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await withdrawalTx(req, async ({ fd, actor, now }) => {
      const w = fd.withdrawals.find(x => x.id === req.params.wid);
      if (!w) throw U.httpError(404, 'Withdrawal not found');
      if (w.status === 'reversed') throw U.httpError(409, 'This withdrawal is already reversed');
      checkRev(w.rev || 1, b.rev, w.modified_by || w.created_by);
      const reason = reasonOf(b);
      Object.assign(w, { status: 'reversed', reversed_by: actor.name, reversed_at: now, reverse_reason: reason, modified_by: actor.name, modified_by_id: actor.id, modified_at: now, rev: (w.rev || 1) + 1 });
      const changes = [{ field: 'status', label: 'Status', from: `Recorded (${LN.inr(w.amount_paise)})`, to: 'Reversed — not counted' }];
      w.history = [...(w.history || []), { at: now, by: actor.name, action: 'reversed', reason, changes }];
      return { id: w.id, changes, reason, action: 'loan_fd_withdrawal_reversed', summary: `withdrawal of ${LN.dmy(w.date)} (${LN.inr(w.amount_paise)}) reversed — ${reason}`, message: 'Withdrawal reversed (kept in the history, no longer counted) — later balances worked again' };
    }));
  }));

  router.post('/loans/:id/fds/:fdId/withdrawals/:wid/reveal', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const fdAll = (await store.read(LF.KEY(sp), null)) || LF.EMPTY();
    const f = ((fdAll[loan.id] || {}).fds || []).find(x => x.id === req.params.fdId);
    const w = f && (f.withdrawals || []).find(x => x.id === req.params.wid);
    if (!w || !w.bank || !w.bank.account) throw U.httpError(404, 'No bank account number is kept for this withdrawal');
    const number = LN.open(w.bank.account, h.env || process.env);
    if (!number) throw U.httpError(500, 'The account number could not be read: the encryption key on the server is not the one it was saved with');
    await store.transaction(tx => audit(tx, req, { action: 'loan_fd_withdrawal_account_viewed', object_type: 'loan_fd_withdrawal', object_id: w.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: FD ${f.fd_no} withdrawal of ${LN.dmy(w.date)} — credited account number (${LN.mask(w.bank.account_last4, w.bank.account_len)}) shown in full` }));
    res.json({ account_no: number });
  }));

  // ── Documents ────────────────────────────────────────────────────────────────
  router.get('/loan-docs/types', gate(), wrap(async (req, res) => {
    const types = (await store.read(LDOC.KEYS(req.c2.sp).types, null)) || LDOC.EMPTY.types();
    res.json({ types: LDOC.typesOf(types), suggested: LDOC.SUGGESTED.filter(n => !LDOC.typesOf(types).some(t => LN.nameKey(t.name) === LN.nameKey(n))), can_add: canEdit(req.c2.actor) });
  }));
  router.post('/loan-docs/types', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const out = await store.transaction(async tx => {
      const doc = (await tx.get(LDOC.KEYS(sp).types, null)) || LDOC.EMPTY.types();
      const t = LDOC.addType(doc, req.body && req.body.name, req.body && req.body.description, actor);
      tx.set(LDOC.KEYS(sp).types, doc);
      await audit(tx, req, { action: 'loan_doc_type_added', object_type: 'loan_doc_type', object_id: t.id, after: t, summary: `Loans → Documents: document type "${t.name}" added` });
      return { type: t, types: LDOC.typesOf(doc) };
    });
    res.json(out);
  }));

  async function docsContext(sp) {
    const docs = (await store.read(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs();
    const types = (await store.read(LDOC.KEYS(sp).types, null)) || LDOC.EMPTY.types();
    const { files } = await S.load(store, sp, ['files']);
    const od = await odState(sp);
    return { docs, types, filesById: new Map(files.files.map(f => [f.id, f])), od };
  }
  router.get('/loans/:id/documents', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const { loan } = await loanOf(store, req);
    const c = await docsContext(sp);
    const list = c.docs.docs.filter(d => d.loan_id === loan.id).map(d => LDOC.view(d, c)).sort((a, b) => String(b.current.at).localeCompare(String(a.current.at)));
    res.json({ documents: list, types: LDOC.typesOf(c.types), suggested: LDOC.SUGGESTED, onedrive: c.od, can_upload: canEdit(actor) && AC.canWrite(actor), max_upload_mb: maxMb(req), allowed: LDOC.ALLOWED, importable: LDOC.IMPORTABLE });
  }));

  /** "+ Upload": a new document (Version 1.0) */
  router.post('/loans/:id/documents', gate(WRITERS), upload.single('file'), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const b = req.body || {};
    const meta = LDOC.cleanMeta(b);
    const pre = await loanOf(store, req);
    const types0 = (await store.read(LDOC.KEYS(sp).types, null)) || LDOC.EMPTY.types();
    // a supporting document of an FD withdrawal: one of the withdrawal document types (made the first time it is used)
    const wdLink = b.link_fd && b.link_wd ? { fd_id: String(b.link_fd), withdrawal_id: String(b.link_wd) } : null;
    const wdType = wdLink ? LF.WD_DOC_TYPES.find(n => LN.nameKey(n) === LN.nameKey(b.type_name)) : null;
    if (wdLink && !wdType) throw U.httpError(400, 'Choose the document: ' + LF.WD_DOC_TYPES.join(', '), { errors: { type_id: 'Choose the document' } });
    if (!wdLink && !LDOC.typesOf(types0).some(t => t.id === String(b.type_id || ''))) throw U.httpError(400, 'Choose the Document Type', { errors: { type_id: 'Choose the Document Type' } });
    const prepared = await DOC.prepare(sp, req.file, { maxMb: maxMb(req), allowDoc: true, only: LDOC.ALLOWED });
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, pre.loan.id);
      const docsStore = (await tx.get(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs();
      const types = (await tx.get(LDOC.KEYS(sp).types, null)) || LDOC.EMPTY.types();
      const dup = docsStore.docs.find(d => d.loan_id === loan.id && d.versions.some(v => v.sha256 === prepared.sha));
      if (dup) { const t = LDOC.typesOf(types).find(x => x.id === dup.type_id); throw U.httpError(409, `This file is already saved for this loan: ${t ? t.name : 'document'} · "${dup.name}" (${LDOC.vLabel(dup.versions.find(v => v.sha256 === prepared.sha).v)}) — it is not stored twice`); }
      let typeId = String(b.type_id || ''), wd = null, fdAll = null;
      if (wdLink) {
        fdAll = (await tx.get(LF.KEY(sp), null)) || LF.EMPTY();
        const fd = ((fdAll[loan.id] || {}).fds || []).find(x => x.id === wdLink.fd_id);
        wd = fd && (fd.withdrawals || []).find(x => x.id === wdLink.withdrawal_id);
        if (!wd) throw U.httpError(404, 'Withdrawal not found');
        let t = LDOC.typesOf(types).find(x => LN.nameKey(x.name) === LN.nameKey(wdType));
        if (!t) { t = LDOC.addType(types, wdType, 'Supporting document of a fixed deposit withdrawal', actor); tx.set(LDOC.KEYS(sp).types, types); }
        typeId = t.id;
        wdLink.fd_no = fd.fd_no; wdLink.date = wd.date;
      }
      const { files } = await S.load(tx, sp, ['files']);
      const f = AT.add(files, { prepared, entity_id: loan.entity_id, kind: LDOC.KIND, actor, sample: sp === 'demo', separate: true });
      const d = LDOC.addDoc(docsStore, { loan, typeId, types, meta, file: f, actor });
      if (wdLink) { d.link = { kind: 'fd_withdrawal', ...wdLink }; wd.docs = [...(wd.docs || []), d.id]; tx.set(LF.KEY(sp), fdAll); }
      AT.addLink(f, { module: LDOC.MODULE, id: `${d.id}@1` });
      S.set(tx, sp, 'files', files);
      tx.set(LDOC.KEYS(sp).docs, docsStore);
      const tName = LDOC.typesOf(types).find(t => t.id === d.type_id).name;
      await addHistory(tx, sp, stamp(loan), actor, 'document', [{ section: 'documents', field: d.id, label: `Document · ${tName}`, kind: 'general', from: '', to: `"${d.name}" ${LDOC.vLabel(1)} (${prepared.original_name})` }]);
      await audit(tx, req, { action: 'loan_document_uploaded', object_type: 'loan_doc', object_id: d.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no} › ${tName}: "${d.name}" ${LDOC.vLabel(1)} — file "${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { d, f, types };
    });
    if (h.autoCopyFiles) h.autoCopyFiles(sp, [out.f.id]);
    const c = await docsContext(sp);
    res.json({ document: LDOC.view(c.docs.docs.find(x => x.id === out.d.id), c), message: `"${out.d.name}" uploaded (${LDOC.vLabel(1)})` });
  }));

  /** Replace with a revised file: the next version; every earlier one stays */
  router.post('/loans/:id/documents/:docId/version', gate(WRITERS), upload.single('file'), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const remarks = String((req.body && req.body.remarks) || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 500);
    const pre = await loanOf(store, req);
    const prepared = await DOC.prepare(sp, req.file, { maxMb: maxMb(req), allowDoc: true, only: LDOC.ALLOWED });
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, pre.loan.id);
      const docsStore = (await tx.get(LDOC.KEYS(sp).docs, null)) || LDOC.EMPTY.docs();
      const d = docsStore.docs.find(x => x.id === req.params.docId && x.loan_id === loan.id);
      if (!d) throw U.httpError(404, 'Document not found');
      const other = docsStore.docs.find(x => x.loan_id === loan.id && x.id !== d.id && x.versions.some(v => v.sha256 === prepared.sha));
      if (other) throw U.httpError(409, `This file is already saved for this loan as "${other.name}" — it is not stored twice`);
      if (d.versions.some(v => v.sha256 === prepared.sha) && d.versions[d.versions.length - 1].sha256 !== prepared.sha) throw U.httpError(409, `This file is an earlier version of "${d.name}" (${LDOC.vLabel(d.versions.find(v => v.sha256 === prepared.sha).v)})`);
      const { files } = await S.load(tx, sp, ['files']);
      const f = AT.add(files, { prepared, entity_id: loan.entity_id, kind: LDOC.KIND, actor, sample: sp === 'demo', separate: true });
      const v = LDOC.addVersion(d, { file: f, actor, remarks });
      AT.addLink(f, { module: LDOC.MODULE, id: `${d.id}@${v.v}` });
      S.set(tx, sp, 'files', files);
      tx.set(LDOC.KEYS(sp).docs, docsStore);
      await addHistory(tx, sp, stamp(loan), actor, 'document', [{ section: 'documents', field: d.id, label: `Document · "${d.name}"`, kind: 'general', from: LDOC.vLabel(v.v - 1), to: `${LDOC.vLabel(v.v)} (${prepared.original_name})` }], { reason: remarks });
      await audit(tx, req, { action: 'loan_document_version', object_type: 'loan_doc', object_id: d.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: "${d.name}" ${LDOC.vLabel(v.v)} uploaded — file "${prepared.original_name}"${remarks ? ` — ${remarks}` : ''} (earlier versions kept)` });
      return { d, f, v };
    });
    if (h.autoCopyFiles) h.autoCopyFiles(sp, [out.f.id]);
    const c = await docsContext(sp);
    res.json({ document: LDOC.view(c.docs.docs.find(x => x.id === out.d.id), c), message: `"${out.d.name}" ${LDOC.vLabel(out.v.v)} uploaded — earlier versions kept` });
  }));

  async function docVersion(req, loan) {
    const docs = (await store.read(LDOC.KEYS(req.c2.sp).docs, null)) || LDOC.EMPTY.docs();
    const d = docs.docs.find(x => x.id === req.params.docId && x.loan_id === loan.id);
    if (!d) throw U.httpError(404, 'Document not found');
    const want = Number(req.params.v || (req.body && req.body.v) || req.query.v || d.versions.length);
    const v = d.versions.find(x => x.v === want);
    if (!v) throw U.httpError(404, 'Version not found');
    if (v.scan === 'infected') throw U.httpError(403, 'This file failed the malware scan');
    return { d, v };
  }
  /** Download: a short-lived signed link to the original file (the module's /dl route; every download audited) */
  router.post('/loans/:id/documents/:docId/link-url', gate(), wrap(async (req, res) => {
    const { loan } = await loanOf(store, req);
    const { d, v } = await docVersion(req, loan);
    const ttl = Math.min(600, Math.max(30, Number(req.c2.settings.link_ttl_seconds) || 120));
    const token = DOC.signLink({ space: req.c2.sp, doc_id: `F:${v.file_id}`, v: 0, user_id: req.c2.actor.user_id }, ttl * 1000);
    await store.transaction(tx => audit(tx, req, { action: 'loan_document_link_issued', object_type: 'loan_doc', object_id: d.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: download link for "${d.name}" ${LDOC.vLabel(v.v)} (valid ${ttl} s)` }));
    res.json({ url: `/api/compliance2/dl/${token}`, expires_in: ttl });
  }));
  /** In-app preview: PDFs and pictures as they are (sandboxed); spreadsheets, Word and CSV as a table */
  router.get('/loans/:id/documents/:docId/v/:v/inline', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const { d, v } = await docVersion(req, loan);
    const type = LDOC.fileType(v);
    if (!['pdf', 'png', 'jpeg'].includes(type)) throw U.httpError(415, 'This file is shown as a table — use the table preview');
    const buf = await BL.read(sp, v.sha256);
    if (!buf) throw U.httpError(404, 'The stored file is missing — restore it from the backup');
    if (PT.firstPart(req)) await store.transaction(tx => audit(tx, req, { action: 'loan_document_viewed', object_type: 'loan_doc', object_id: d.id, entity_id: loan.entity_id, summary: `Loan ${loan.loan_no}: "${d.name}" ${LDOC.vLabel(v.v)} previewed` }));
    res.setHeader('Content-Type', { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' }[type]);
    res.setHeader('Content-Disposition', `inline; filename="${EXP.safeName(v.original_name).replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox");
    PT.send(req, res, buf);
  }));
  router.get('/loans/:id/documents/:docId/v/:v/table', gate(), wrap(async (req, res) => {
    const { sp } = req.c2;
    const { loan } = await loanOf(store, req);
    const { v } = await docVersion(req, loan);
    const type = LDOC.fileType(v);
    if (!LDOC.IMPORTABLE.includes(type)) throw U.httpError(415, 'This file has no table to show');
    const buf = await BL.read(sp, v.sha256);
    if (!buf) throw U.httpError(404, 'The stored file is missing — restore it from the backup');
    const g = await LI.readGrids(buf, type, { ocr: false });
    res.json(LI.previewOf(g, 120));
  }));

  /** Documents Management → Loans: Company → Lender → Loan ID → document type (the same records and files as the loan's Documents tab) */
  router.get('/loan-docs/tree', gate(), wrap(async (req, res) => {
    const { sp, actor } = req.c2;
    const all = await loadAll(store, sp);
    const { org } = await S.load(store, sp, ['org']);
    const names = namesOf(org, all);
    const c = await docsContext(sp);
    const loans = all.loans.loans.filter(l => AC.canSeeEntity(actor, l.entity_id));
    const ids = new Set(loans.map(l => l.id));
    res.json({
      companies: S.visibleEntities(org, actor).map(e => ({ id: e.id, legal_name: e.legal_name, short_code: e.short_code })),
      loans: loans.map(l => ({ id: l.id, loan_no: l.loan_no, entity_id: l.entity_id, lender_id: l.lender_id || '', lender: names.lender[l.lender_id] || 'Lender not chosen', status: l.status })),
      documents: c.docs.docs.filter(d => ids.has(d.loan_id)).map(d => LDOC.view(d, c)), types: LDOC.typesOf(c.types), onedrive: c.od, can_upload: canEdit(actor),
    });
  }));
}

module.exports = { mount, FIXED_KEYS, schedKey, importsKey, importKey, ratesKey, rateOn };
