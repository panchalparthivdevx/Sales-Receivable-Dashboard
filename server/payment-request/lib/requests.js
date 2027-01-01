/**
 * Payment Request → payment requests: creation, numbering, the approval workflow and every check, enforced HERE (the screens only
 * show what the server decides).
 *
 *   Procurement creates a request against approved Zoho POs of one vendor (company → branch → project → vendor) and submits it.
 *   Submission runs the checks — approved POs, amounts within the available PO balance, no GSTR-2B missing bill of the vendor
 *   without an uploaded bill (all periods), GST registration Active, all due GST returns filed — and only then moves it to
 *   Level-2 (Anurag). Then Accounts verification (Sameer, TDS per PO), then Final Accounts approval → Approved – Ready for Payment.
 *   Nothing is paid and nothing is written to Zoho Books.
 *
 * Every change runs in one store transaction that also writes "guard", so two changes made at the same moment — even on two
 * server instances — are applied one after the other, each against fresh data: two requests can never together take more than a
 * PO's available balance. PO balances are read from Zoho again before submission and before each approval.
 */

'use strict';

const store = require('./store');
const files = require('./files');
const PC = require('./poCalc');
const { nowIso, uid, httpError, todayIST, fyOf, daysBetween, s } = require('./util');

const COLOR = { draft: 'grey', missing_bills: 'red', gst_reg_issue: 'red', gst_returns_pending: 'red', gst_verification_pending: 'orange', pending_l2: 'orange', pending_l3: 'blue', pending_l4: 'purple', returned: 'amber', rejected: 'red', approved: 'green', cancelled: 'grey' };
const STATUS_KEYS = Object.keys(COLOR);
const statusLabels = n => ({
  draft: 'Draft', missing_bills: 'Missing Bills Pending', gst_reg_issue: 'GST Registration Issue', gst_returns_pending: 'GST Returns Pending', gst_verification_pending: 'GST Verification Pending',
  pending_l2: `Pending ${n.level2} Approval`, pending_l3: `Pending ${n.accounts} Verification`, pending_l4: 'Pending Final Accounts Approval', returned: 'Returned for Correction', rejected: 'Rejected',
  approved: 'Approved – Ready for Payment', cancelled: 'Cancelled',
});
const EDITABLE = new Set(['draft', 'missing_bills', 'gst_reg_issue', 'gst_returns_pending', 'gst_verification_pending', 'returned']);
const HOLD = new Set(['missing_bills', 'gst_reg_issue', 'gst_returns_pending', 'gst_verification_pending']);
const LEVEL_OF_STATUS = { pending_l2: 'l2', pending_l3: 'l3', pending_l4: 'l4' };
const slimUser = u => ({ id: String(u.id), name: u.name || u.username || 'unknown' });
const numberOf = (fy, n) => `PR/${fy}/${String(n).padStart(5, '0')}`;

function create({ zd, mb, gstr, companies, settingsNow, log = console }) {

  // ── loading ──
  async function requestKeys() { return (await store.list('requests_')).filter(k => /^requests_\d{4}-\d{2}$/.test(k)); }
  async function loadAll() {
    const out = [];
    for (const k of await requestKeys()) for (const r of Object.values((await store.read(k, { items: {} })).items || {})) out.push(r);
    return out;
  }
  async function getOne(id) { const r = (await loadAll()).find(x => x.id === id); if (!r) throw httpError(404, 'Payment request not found'); return r; }
  async function txDocs(tx, extraKey) {
    const keys = new Set(await requestKeys());
    if (extraKey) keys.add(extraKey);
    const docs = {};
    for (const k of keys) docs[k] = await tx.get(k, { items: {} });
    return docs;
  }
  const allIn = docs => Object.values(docs).flatMap(d => Object.values(d.items || {}));
  const keyOfReq = r => `requests_${r.fy}`;

  async function companyOf(id, rights) {
    const co = (await companies()).find(c => c.id === id);
    if (!co) throw httpError(404, 'Company not found in the company master (GSTR-2B Reco → Settings → Companies & GSTINs)');
    if (rights && rights.companies && !rights.companies.has(co.id)) throw httpError(403, 'You do not have access to this company in Payment Request');
    return co;
  }
  async function vendorOf(co, vendorId) {
    const v = (await zd.vendors(co)).list.find(x => x.id === String(vendorId));
    if (!v) throw httpError(404, 'The vendor is not in the company\'s Zoho Books vendor master');
    return v;
  }

  // ── PO lines: live figures, reservations, the amount rules ──
  /**
   * Lines as entered → checked lines with the PO figures from Zoho. `others` = every other request (for reservations).
   * Returns { lines, problems[] } — a problem is a plain message; amounts are never silently changed.
   */
  function checkLines(entered, livePos, others, req) {
    const byId = new Map(livePos.map(p => [p.id, p]));
    const problems = [], seen = new Set(), lines = [];
    for (const l of entered) {
      const id = String(l.po_id || '');
      if (seen.has(id)) { problems.push(`PO ${l.po_no || id} is selected twice`); continue; }
      seen.add(id);
      const po = byId.get(id);
      const prev = (req && (req.lines || []).find(x => x.po_id === id)) || {};
      if (!po) { problems.push(`PO ${l.po_no || prev.po_no || id} is no longer an approved purchase order of this vendor in Zoho Books`); lines.push({ ...prev, po_id: id, po_no: l.po_no || prev.po_no || id, requested: Number.isInteger(l.requested_p) ? l.requested_p : (PC.parseAmount(l.requested).p ?? prev.requested ?? 0), problem: 'not_found' }); continue; }
      if (!po.eligible) problems.push(`PO ${po.no} is ${po.status} in Zoho Books — only approved POs can be paid`);
      if (req && req.branch && po.branch_id && po.branch_id !== req.branch.id) problems.push(`PO ${po.no} now belongs to branch "${po.branch_name}" in Zoho, not "${req.branch.name}"`);
      if (req && req.project && po.project_key !== req.project.key) problems.push(`PO ${po.no} is now tagged to project "${po.project}" in Zoho, not "${req.project.name}"`);
      const amt = Number.isInteger(l.requested_p) ? { p: l.requested_p } : PC.parseAmount(l.requested, `Amount to be paid for ${po.no}`);
      const res = PC.reservations(po.id, others, po.settled, req ? req.id : null);
      const available = po.outstanding - res.reserved;
      let requested = amt.p;
      if (amt.error) { problems.push(amt.error); requested = 0; }
      else if (requested <= 0) problems.push(`The amount to be paid for ${po.no} must be more than zero`);
      else if (requested > available) problems.push(`${po.no}: The requested payment amount exceeds the available outstanding balance against this Purchase Order. Please revise the amount. (Available ₹${(available / 100).toFixed(2)}${res.reserved ? ` after ₹${(res.reserved / 100).toFixed(2)} held by other payment requests` : ''})`);
      const tds = prev.po_id && prev.requested === requested ? (prev.tds ?? null) : null;
      lines.push({
        po_id: po.id, po_no: po.no, po_date: po.date, basic: po.basic, gst: po.gst, total: po.total, paid: po.settled, outstanding: po.outstanding, reserved_by_others: res.reserved, available,
        requested, tds, final: tds === null ? null : requested - tds, flags: po.flags.map(f => f.text), settled_at_approval: prev.settled_at_approval,
      });
    }
    if (!lines.length) problems.push('Select at least one purchase order');
    return { lines, problems };
  }

  /** The three mandatory compliance checks + the PO checks → { checks, overall, hold } */
  async function complianceOf(co, vendor, lines, lineProblems, settings) {
    const cos = await companies();
    await mb.refresh(cos);
    const bills = await mb.blockingFor(co, vendor.gstin, settings);
    const g = await gstr.evaluate(vendor.gstin, settings);
    const checks = [];
    const notApproved = lineProblems.filter(p => /no longer an approved|only approved POs|now belongs to branch|now tagged to project/.test(p));
    checks.push({ id: 'po_approved', label: 'Approved Purchase Orders', result: notApproved.length ? 'fail' : 'pass', value: notApproved.length ? `${notApproved.length} problem(s)` : `${lines.length} Approved PO${lines.length === 1 ? '' : 's'}`, text: notApproved.join(' · ') });
    const amountProblems = lineProblems.filter(p => !notApproved.includes(p));
    checks.push({ id: 'balance', label: 'Available Outstanding Balance', result: amountProblems.length ? 'fail' : 'pass', value: amountProblems.length ? 'Exceeds available balance' : 'Within Available Balance', text: amountProblems.join(' · ') });
    const pendingBills = bills.blocking;
    checks.push({
      id: 'missing_bills', label: 'GSTR-2B Missing Bills', result: pendingBills.length ? 'fail' : 'pass',
      value: pendingBills.length ? `${pendingBills.length} Bill${pendingBills.length === 1 ? '' : 's'} Pending` : (bills.all.length ? `All ${bills.all.length} missing bill(s) uploaded` : 'No missing bills'),
      text: pendingBills.length ? 'Bills reflecting in GSTR-2B but not recorded in Zoho Books have not been uploaded yet.' : '',
      data: { bills: pendingBills.map(b => ({ key: b.key, vendor_name: b.vendor_name, gstin: b.gstin, no: b.no, date: b.date, period: b.period, doc_type_text: b.doc_type_text, sign: b.sign, taxable: b.taxable, gst: b.gst, total: b.total, status_label: b.status_label })), uploaded_not_booked: bills.all.filter(b => b.status === 'received').length },
    });
    const reg = g.registration;
    const regRec = g.records.registration;
    const regText = reg.result === 'pass' && regRec ? `Checked on the GST portal on ${String(regRec.verified_at).slice(8, 10)}-${String(regRec.verified_at).slice(5, 7)}-${String(regRec.verified_at).slice(0, 4)} by ${(regRec.verified_by && regRec.verified_by.name) || 'the verifier'}` : reg.text;
    checks.push({ id: 'gst_reg', label: 'GST Registration', result: reg.result, value: reg.status, text: regText, data: { record: regRec } });
    const ret = g.returns;
    const types = Object.keys(ret.by_type || {});
    if (types.length) for (const t of types) checks.push({ id: `returns_${t}`, label: `${t} Filing`, result: ret.by_type[t].result, value: ret.by_type[t].text, text: ret.by_type[t].pending.length ? `Pending: ${ret.by_type[t].pending.join(', ')}` : '', group: 'returns' });
    else checks.push({ id: 'returns', label: 'GST Return Filing', result: ret.result, value: ret.result === 'pass' ? 'All applicable returns filed' : ret.code === 'incomplete' ? 'Verification Incomplete' : 'Not verified', text: ret.text, group: 'returns' });
    if (types.length && ret.result !== 'pass') checks.push({ id: 'returns_overall', label: 'GST Return Filing — overall', result: ret.result, value: ret.result === 'fail' ? 'Returns pending' : 'Verification Incomplete', text: ret.text, group: 'returns' });
    const failed = id => checks.some(c => (c.id === id || (id === 'returns' && c.group === 'returns')) && c.result === 'fail');
    const pend = id => checks.some(c => (c.id === id || (id === 'returns' && c.group === 'returns')) && c.result === 'pending');
    const overall = checks.every(c => c.result === 'pass') ? 'pass' : 'fail';
    const hold = failed('missing_bills') ? 'missing_bills' : failed('gst_reg') ? 'gst_reg_issue' : failed('returns') ? 'gst_returns_pending' : (pend('gst_reg') || pend('returns')) ? 'gst_verification_pending' : null;
    return { at: nowIso(), vendor: { id: vendor.id, name: vendor.name, gstin: vendor.gstin, category: vendor.category }, checks, overall, hold, returns_rows: ret.rows || [], gst_registration: reg, gst_returns: { result: ret.result, code: ret.code, text: ret.text } };
  }

  // ── segregation of duties ──
  function assertSeparate(req, user, level, settings) {
    if (!settings.segregation) return;
    const me = String(user.id), a = req.actors || {};
    if (a.creator === me) throw httpError(403, 'You created this payment request, so you cannot approve it (segregation of duties — Settings).');
    for (const l of ['l2', 'l3', 'l4']) if (l !== level && a[l] === me) throw httpError(403, `You already acted on this request at another approval level, so you cannot act at this one too (segregation of duties).`);
  }

  function pushHistory(req, user, action, extra = {}) {
    req.history = [...(req.history || []), { at: nowIso(), by: slimUser(user), action, ...extra }];
  }
  function setStatus(req, to, user, action, extra = {}) {
    const from = req.status;
    req.status = to;
    if (from !== to) req.stage_since = nowIso();
    req.updated_at = nowIso();
    pushHistory(req, user, action, { from, to, ...extra });
  }

  const canEdit = (req, rights) => EDITABLE.has(req.status) && (rights.admin || (rights.procurement && req.created_by.id === String(rights.user.id)));

  // ── create / update ──
  function cleanHeader(body) {
    const b = body || {};
    if (!s(b.company)) throw httpError(400, 'Choose the company');
    if (!b.branch || !s(b.branch.id)) throw httpError(400, 'Choose the branch');
    if (!b.project || !s(b.project.key)) throw httpError(400, 'Choose the project');
    if (!s(b.vendor_id)) throw httpError(400, 'Choose the vendor');
    if (!Array.isArray(b.lines) || !b.lines.length) throw httpError(400, 'Select at least one purchase order');
    if (b.lines.length > 100) throw httpError(400, 'Too many purchase orders in one request');
    return {
      company: s(b.company), branch: { id: s(b.branch.id), name: s(b.branch.name).slice(0, 120) }, project: { key: s(b.project.key), id: s(b.project.id), name: s(b.project.name).slice(0, 160) },
      vendor_id: s(b.vendor_id), lines: b.lines.map(l => ({ po_id: s(l.po_id), po_no: s(l.po_no), requested: l.requested })), remarks: s(b.remarks).slice(0, 2000),
    };
  }

  async function save(body, rights, id = null) {
    const h = cleanHeader(body);
    const co = await companyOf(h.company, rights);
    const vendor = await vendorOf(co, h.vendor_id);
    let existing = null;
    if (id) { existing = await getOne(id); if (!canEdit(existing, rights)) throw httpError(403, 'This request cannot be changed now (only its creator can change it while it is a draft, on hold or returned for correction)'); if (existing.company !== co.id || existing.vendor.id !== vendor.id) throw httpError(400, 'The company and vendor of a saved request cannot be changed — cancel it and create a new one'); }
    let live;
    try { live = await zd.vendorPos(co, vendor.id, { poIds: h.lines.map(l => l.po_id) }); }
    catch (e) { throw httpError(502, `Zoho Books could not be reached to check the PO balances (${zd.errText(e)}). Nothing was saved — try again.`); }
    const user = rights.user;
    const out = await store.transaction(async tx => {
      const fy = existing ? existing.fy : fyOf(todayIST());
      const docs = await txDocs(tx, `requests_${fy}`);
      const all = allIn(docs);
      const cur = existing ? all.find(r => r.id === existing.id) : null;
      if (existing && (!cur || !canEdit(cur, rights))) throw httpError(409, 'The request was changed meanwhile — reload it');
      const draft = cur || { id: uid('r'), fy, company: co.id };
      const base = { ...draft, branch: h.branch, project: h.project };
      const { lines, problems } = checkLines(h.lines, live.pos, all, base);
      if (problems.length) throw httpError(400, problems.join('\n'), { problems });
      const guard = await tx.get('guard', { seq: 0 });
      tx.set('guard', { seq: guard.seq + 1, at: nowIso() });
      if (!cur) {
        const counter = await tx.get('counter', {});
        const used = new Set(all.map(r => r.number));
        let n = (counter[fy] || 0) + 1;
        while (used.has(numberOf(fy, n))) n++;
        counter[fy] = n;
        tx.set('counter', counter);
        Object.assign(draft, {
          number: numberOf(fy, n), company_name: co.name, created_by: slimUser(user), created_at: nowIso(), status: 'draft', stage_since: nowIso(),
          actors: { creator: String(user.id) }, approvals: {}, docs: [], history: [],
        });
        pushHistory(draft, user, 'created', { to: 'draft', text: `Created with ${lines.length} PO(s), amount ₹${(lines.reduce((a, l) => a + l.requested, 0) / 100).toFixed(2)}` });
      } else {
        const changes = [];
        const before = new Map((cur.lines || []).map(l => [l.po_id, l.requested]));
        for (const l of lines) if (before.get(l.po_id) !== l.requested) changes.push({ field: `Amount to be paid – ${l.po_no}`, before: before.has(l.po_id) ? before.get(l.po_id) : null, after: l.requested, money: true });
        for (const [po, v] of before) if (!lines.some(l => l.po_id === po)) changes.push({ field: `PO removed – ${(cur.lines.find(l => l.po_id === po) || {}).po_no || po}`, before: v, after: null, money: true });
        if ((cur.remarks || '') !== h.remarks) changes.push({ field: 'Procurement remarks', before: cur.remarks || '', after: h.remarks });
        if (cur.branch.id !== h.branch.id) changes.push({ field: 'Branch', before: cur.branch.name, after: h.branch.name });
        if (cur.project.key !== h.project.key) changes.push({ field: 'Project', before: cur.project.name, after: h.project.name });
        pushHistory(draft, user, 'updated', { changes });
        draft.updated_at = nowIso();
      }
      Object.assign(draft, { branch: h.branch, project: h.project, vendor: { id: vendor.id, name: vendor.name, gstin: vendor.gstin, category: vendor.category }, lines, remarks: h.remarks, po_read_at: live.read_at, updated_at: nowIso() });
      const doc = docs[`requests_${fy}`];
      doc.items[draft.id] = draft;
      tx.set(`requests_${fy}`, doc);
      return draft;
    });
    return out;
  }

  /** Live checks of a request (Zoho + compliance), without changing it */
  async function liveCheck(req, settings, { fresh = true } = {}) {
    const co = await companyOf(req.company);
    const vendor = await vendorOf(co, req.vendor.id);
    let live;
    try { live = await zd.vendorPos(co, vendor.id, { poIds: req.lines.map(l => l.po_id), fresh }); }
    catch (e) { throw httpError(502, `Zoho Books could not be reached to re-check the PO balances (${zd.errText(e)}). Try again in a minute.`); }
    return { co, vendor, live };
  }

  /**
   * "Submit for Level-2 approval": mode 'validate' only checks (a failed check puts the request on hold with its reason, so the
   * hold shows in the lists); mode 'submit' checks again and moves it on when everything passes.
   */
  async function submit(id, rights, mode) {
    const settings = await settingsNow();
    const req0 = await getOne(id);
    if (!canEdit(req0, rights)) throw httpError(403, 'Only the creator can submit this request while it is a draft, on hold or returned for correction');
    const { co, vendor, live } = await liveCheck(req0, settings);
    const pre = checkLines(req0.lines.map(l => ({ po_id: l.po_id, po_no: l.po_no, requested_p: l.requested })), live.pos, await loadAll(), req0);
    const comp = await complianceOf(co, vendor, pre.lines, pre.problems, settings);
    const user = rights.user;
    return store.transaction(async tx => {
      const docs = await txDocs(tx);
      const all = allIn(docs);
      const req = all.find(r => r.id === id);
      if (!req || !canEdit(req, rights)) throw httpError(409, 'The request was changed meanwhile — reload it');
      // amounts once more against requests saved meanwhile (same Zoho figures)
      const again = checkLines(req.lines.map(l => ({ po_id: l.po_id, po_no: l.po_no, requested_p: l.requested })), live.pos, all, req);
      const result = JSON.parse(JSON.stringify(comp));          // never call complianceOf here: it has its own store transaction
      if (again.problems.length) {
        const b = result.checks.find(c => c.id === 'balance');
        b.result = 'fail'; b.value = 'Exceeds available balance'; b.text = again.problems.join(' · '); result.overall = 'fail';
      }
      req.lines = again.lines;
      req.vendor = { id: vendor.id, name: vendor.name, gstin: vendor.gstin, category: vendor.category };
      req.compliance = result;
      req.po_read_at = live.read_at;
      const guard = await tx.get('guard', { seq: 0 });
      tx.set('guard', { seq: guard.seq + 1, at: nowIso() });
      if (result.overall !== 'pass') {
        const to = result.hold || (HOLD.has(req.status) ? 'draft' : req.status);
        setStatus(req, to, user, 'validation_failed', { text: result.checks.filter(c => c.result !== 'pass').map(c => `${c.label}: ${c.value}`).join('; ') });
      } else if (mode === 'submit') {
        const resubmit = req.history.some(h => h.action === 'submitted');
        req.approvals = {};
        req.actors = { creator: req.actors.creator };
        req.lines = req.lines.map(l => ({ ...l, tds: null, final: null, settled_at_approval: undefined }));
        req.submitted_at = nowIso();
        setStatus(req, 'pending_l2', user, resubmit ? 'resubmitted' : 'submitted', { text: `All mandatory validations passed. Amount ₹${(req.lines.reduce((a, l) => a + l.requested, 0) / 100).toFixed(2)}` });
      } else if (HOLD.has(req.status)) {
        setStatus(req, 'draft', user, 'validation_passed', { text: 'All mandatory validations passed — ready to submit' });
      } else pushHistory(req, user, 'validation_passed', { text: 'All mandatory validations passed' });
      docs[keyOfReq(req)].items[req.id] = req;
      tx.set(keyOfReq(req), docs[keyOfReq(req)]);
      return { request: req, compliance: result, submitted: mode === 'submit' && result.overall === 'pass' };
    });
  }

  // ── approvals ──
  const ACTIONS = {
    l2_approve: { from: 'pending_l2', right: 'level2', level: 'l2', to: 'pending_l3', label: 'Approved' },
    l2_return: { from: 'pending_l2', right: 'level2', level: 'l2', to: 'returned', label: 'Returned for correction', remarks: true },
    l2_reject: { from: 'pending_l2', right: 'level2', level: 'l2', to: 'rejected', label: 'Rejected', remarks: true },
    l3_save: { from: 'pending_l3', right: 'accounts', level: 'l3', to: null, label: 'Verification saved' },
    l3_approve: { from: 'pending_l3', right: 'accounts', level: 'l3', to: 'pending_l4', label: 'Approved & forwarded' },
    l3_return: { from: 'pending_l3', right: 'accounts', level: 'l3', to: 'returned', label: 'Returned for correction', remarks: true },
    l3_reject: { from: 'pending_l3', right: 'accounts', level: 'l3', to: 'rejected', label: 'Rejected', remarks: true },
    l4_approve: { from: 'pending_l4', right: 'final', level: 'l4', to: 'approved', label: 'Final approved' },
    l4_return: { from: 'pending_l4', right: 'final', level: 'l4', to: 'pending_l3', label: 'Returned to Accounts verification', remarks: true },
    l4_reject: { from: 'pending_l4', right: 'final', level: 'l4', to: 'rejected', label: 'Rejected', remarks: true },
  };

  async function act(id, action, body, rights) {
    const A = ACTIONS[action];
    if (!A) throw httpError(400, 'Unknown action');
    if (!rights[A.right]) throw httpError(403, 'You do not have the right for this approval level (User Settings → Payment Request)');
    const settings = await settingsNow();
    const remarks = s(body && body.remarks).trim().slice(0, 2000);
    if (A.remarks && !remarks) throw httpError(400, 'Remarks are required to return or reject a request');
    const req0 = await getOne(id);
    if (rights.companies && !rights.companies.has(req0.company)) throw httpError(403, 'You do not have access to this company');
    if (req0.status !== A.from) throw httpError(409, `This request is "${statusLabels(settings.names)[req0.status]}" now — reload it`);
    assertSeparate(req0, rights.user, A.level, settings);

    // TDS (Accounts verification)
    let tdsMap = null;
    if (action === 'l3_save' || action === 'l3_approve') {
      tdsMap = {};
      for (const l of req0.lines) {
        const raw = body && body.tds ? body.tds[l.po_id] : undefined;
        if (raw === undefined || raw === null || raw === '') { if (action === 'l3_approve') throw httpError(400, `Enter the TDS amount for ${l.po_no} (enter 0 where TDS is not applicable)`); tdsMap[l.po_id] = l.tds ?? null; continue; }
        const t = PC.parseAmount(raw, `TDS for ${l.po_no}`);
        if (t.error) throw httpError(400, t.error);
        if (t.p > l.requested) throw httpError(400, `TDS for ${l.po_no} cannot be more than the amount to be paid`);
        tdsMap[l.po_id] = t.p;
      }
    }
    // PO balances from Zoho again before every approval (not for saving a verification, returning or rejecting)
    let live = null, comp = null;
    if (/_approve$/.test(action)) {
      const lc = await liveCheck(req0, settings);
      live = lc.live;
      if (action === 'l4_approve') {
        const pre = checkLines(req0.lines.map(l => ({ po_id: l.po_id, po_no: l.po_no, requested_p: l.requested })), live.pos, await loadAll(), req0);
        comp = await complianceOf(lc.co, lc.vendor, pre.lines, pre.problems, settings);
      }
    }
    const user = rights.user;
    return store.transaction(async tx => {
      const docs = await txDocs(tx);
      const all = allIn(docs);
      const req = all.find(r => r.id === id);
      if (!req || req.status !== A.from) throw httpError(409, 'The request was changed meanwhile — reload it');
      assertSeparate(req, user, A.level, settings);
      const changes = [];
      if (live) {
        const chk = checkLines(req.lines.map(l => ({ po_id: l.po_id, po_no: l.po_no, requested_p: l.requested })), live.pos, all, req);
        if (chk.problems.length) throw httpError(409, `The PO balances in Zoho no longer allow this request:\n${chk.problems.join('\n')}\nReturn it for correction instead.`, { problems: chk.problems });
        req.lines = chk.lines.map((l, i) => ({ ...l, tds: req.lines[i].tds ?? null, final: req.lines[i].tds === null || req.lines[i].tds === undefined ? null : l.requested - req.lines[i].tds, settled_at_approval: req.lines[i].settled_at_approval }));
        req.po_read_at = live.read_at;
      }
      if (comp) {
        req.compliance_final = comp;
        const bad = comp.checks.filter(c => c.result !== 'pass' && !['po_approved', 'balance'].includes(c.id));
        if (bad.length) throw httpError(409, `Final approval is blocked — the vendor's compliance checks no longer pass: ${bad.map(c => `${c.label}: ${c.value}`).join('; ')}. Return the request or have the checks brought up to date.`, { compliance: comp });
      }
      if (tdsMap) {
        req.lines = req.lines.map(l => {
          const t = tdsMap[l.po_id];
          if ((l.tds ?? null) !== (t ?? null)) changes.push({ field: `TDS – ${l.po_no}`, before: l.tds ?? null, after: t ?? null, money: true });
          return { ...l, tds: t ?? null, final: t === null || t === undefined ? null : l.requested - t };
        });
        const ar = s(body && body.accounts_remarks).trim().slice(0, 2000);
        if (body && body.accounts_remarks !== undefined && ar !== (req.accounts_remarks || '')) { changes.push({ field: 'Accounts remarks', before: req.accounts_remarks || '', after: ar }); req.accounts_remarks = ar; }
      } else if (body && body.accounts_remarks !== undefined && (A.level === 'l4')) {
        const ar = s(body.accounts_remarks).trim().slice(0, 2000);
        if (ar !== (req.accounts_remarks || '')) { changes.push({ field: 'Accounts remarks', before: req.accounts_remarks || '', after: ar }); req.accounts_remarks = ar; }
      }
      if (action === 'l3_approve' && req.lines.some(l => l.tds === null || l.tds === undefined)) throw httpError(400, 'Enter the TDS amount for every purchase order (0 where not applicable)');
      if (action === 'l4_approve') req.lines = req.lines.map(l => ({ ...l, settled_at_approval: l.paid }));
      req.actors = { ...(req.actors || {}), [A.level]: String(user.id) };
      if (/_approve$/.test(action)) req.approvals = { ...(req.approvals || {}), [A.level]: { by: slimUser(user), at: nowIso(), remarks, action } };
      if (action === 'l4_return') req.approvals = { ...(req.approvals || {}), l4_returned: { by: slimUser(user), at: nowIso(), remarks } };
      if (A.to === 'returned') req.returned = { by: slimUser(user), at: nowIso(), remarks, level: A.level };
      if (A.to === 'rejected') req.rejected = { by: slimUser(user), at: nowIso(), remarks, level: A.level };
      const guard = await tx.get('guard', { seq: 0 });
      tx.set('guard', { seq: guard.seq + 1, at: nowIso() });
      if (A.to) setStatus(req, A.to, user, action, { remarks, changes, text: A.label });
      else { pushHistory(req, user, action, { remarks, changes, text: A.label }); req.updated_at = nowIso(); }
      docs[keyOfReq(req)].items[req.id] = req;
      tx.set(keyOfReq(req), docs[keyOfReq(req)]);
      return req;
    });
  }

  async function cancel(id, rights, reason) {
    const r = s(reason).trim();
    if (!r) throw httpError(400, 'Give a reason for cancelling the request');
    return store.transaction(async tx => {
      const docs = await txDocs(tx);
      const req = allIn(docs).find(x => x.id === id);
      if (!req) throw httpError(404, 'Payment request not found');
      if (!canEdit(req, rights)) throw httpError(403, 'Only the creator can cancel a request while it is a draft, on hold or returned for correction');
      const guard = await tx.get('guard', { seq: 0 });
      tx.set('guard', { seq: guard.seq + 1, at: nowIso() });
      req.cancelled = { by: slimUser(rights.user), at: nowIso(), remarks: r };
      setStatus(req, 'cancelled', rights.user, 'cancelled', { remarks: r, text: 'Cancelled — the PO balance it held is released' });
      docs[keyOfReq(req)].items[req.id] = req;
      tx.set(keyOfReq(req), docs[keyOfReq(req)]);
      return req;
    });
  }

  // ── supporting documents ──
  async function addDocs(id, uploads, rights) {
    const req0 = await getOne(id);
    if (!canEdit(req0, rights)) throw httpError(403, 'Supporting documents can be added by the creator while the request is a draft, on hold or returned for correction');
    if (!uploads.length) throw httpError(400, 'Choose at least one file');
    const saved = [];
    for (const f of uploads) {
      const name = files.fixName(f.originalname);
      const chk = files.check(name, f.buffer);
      if (chk.error) throw httpError(400, chk.error);
      saved.push({ id: uid('f'), name, size: f.size, type: chk.type, buffer: f.buffer });
    }
    for (const f of saved) { await files.save(f.id, f.buffer, f.type); delete f.buffer; }
    return store.transaction(async tx => {
      const docs = await txDocs(tx);
      const req = allIn(docs).find(x => x.id === id);
      if (!req || !canEdit(req, rights)) throw httpError(409, 'The request was changed meanwhile — reload it');
      for (const f of saved) req.docs.push({ ...f, by: slimUser(rights.user), at: nowIso(), status: 'current' });
      pushHistory(req, rights.user, 'document.add', { text: `Supporting document(s): ${saved.map(f => f.name).join(', ')}` });
      req.updated_at = nowIso();
      docs[keyOfReq(req)].items[req.id] = req;
      tx.set(keyOfReq(req), docs[keyOfReq(req)]);
      return req;
    });
  }
  async function removeDoc(id, fileId, reason, rights) {
    if (!s(reason).trim()) throw httpError(400, 'Give a reason for removing the document');
    return store.transaction(async tx => {
      const docs = await txDocs(tx);
      const req = allIn(docs).find(x => x.id === id);
      if (!req) throw httpError(404, 'Payment request not found');
      if (!canEdit(req, rights)) throw httpError(403, 'Documents can be removed by the creator while the request can be edited');
      const d = req.docs.find(x => x.id === fileId && x.status === 'current');
      if (!d) throw httpError(404, 'Document not found');
      d.status = 'removed'; d.removed = { by: slimUser(rights.user), at: nowIso(), reason: s(reason).trim() };
      pushHistory(req, rights.user, 'document.remove', { text: `Removed ${d.name} — ${s(reason).trim()}` });
      docs[keyOfReq(req)].items[req.id] = req;
      tx.set(keyOfReq(req), docs[keyOfReq(req)]);
      return req;
    });
  }

  // ── what a user sees ──
  function visible(req, rights) {
    if (rights.companies && !rights.companies.has(req.company)) return false;
    if (rights.admin || rights.view_all || rights.level2 || rights.accounts || rights.final) return true;
    const me = String(rights.user.id);
    return req.created_by.id === me || Object.values(req.actors || {}).includes(me);
  }

  function view(req, settings, users = []) {
    const L = statusLabels(settings.names);
    const sum = f => req.lines.reduce((a, l) => a + (f(l) || 0), 0);
    const tdsAll = req.lines.every(l => l.tds !== null && l.tds !== undefined);
    const holdersOf = right => users.filter(u => u.active !== false && (u.role === 'admin' ? false : u.permissions?.payment_request?.enabled === true && u.permissions.payment_request.sections?.[right] === true)).map(u => u.name || u.username);
    // the people holding a stage's right, without repeating the stage name itself ("Sameer (Sameer)")
    const stage = (name, right) => { const h = holdersOf(right).filter(n => n.trim().toLowerCase() !== String(name).trim().toLowerCase()); return h.length ? `${name} (${h.join(', ')})` : name; };
    const pendingWith = {
      pending_l2: stage(settings.names.level2, 'pr_level2'),
      pending_l3: stage(settings.names.accounts, 'pr_accounts'),
      pending_l4: stage(settings.names.final, 'pr_final'),
      draft: `Procurement (${req.created_by.name})`, returned: `Procurement (${req.created_by.name})`,
    }[req.status] || (HOLD.has(req.status) ? `Procurement (${req.created_by.name})` : req.status === 'approved' ? 'Payment execution (later phase)' : '—');
    const open = !['rejected', 'cancelled', 'approved'].includes(req.status);
    const c = req.compliance || null;
    const chk = id => c && c.checks.find(x => x.id === id);
    const mbc = chk('missing_bills'), regc = chk('gst_reg');
    const retc = c ? c.checks.filter(x => x.group === 'returns') : [];
    return {
      ...req, status_label: L[req.status], status_color: COLOR[req.status], editable: EDITABLE.has(req.status),
      totals: { po_total: sum(l => l.total), paid: sum(l => l.paid), outstanding: sum(l => l.outstanding), requested: sum(l => l.requested), tds: sum(l => l.tds), final: tdsAll ? sum(l => l.final) : null },
      pending_with: pendingWith, pending_since: open ? req.stage_since : null, pending_days: open ? daysBetween(req.stage_since, todayIST()) : null,
      mb_status: mbc ? mbc.value : 'Not checked yet', gst_reg_status: regc ? regc.value : 'Not checked yet',
      gst_filing_status: retc.length ? (retc.every(x => x.result === 'pass') ? 'All applicable returns filed' : retc.filter(x => x.result !== 'pass').map(x => `${x.label}: ${x.value}`).join('; ')) : 'Not checked yet',
      l2_at: req.approvals?.l2?.at || null, l3_at: req.approvals?.l3?.at || null, l4_at: req.approvals?.l4?.at || null,
    };
  }

  return { save, submit, act, cancel, addDocs, removeDoc, loadAll, getOne, visible, view, canEdit, checkLines, complianceOf, statusLabels, ACTIONS };
}

module.exports = { create, COLOR, STATUS_KEYS, statusLabels, EDITABLE, HOLD, LEVEL_OF_STATUS, numberOf };
