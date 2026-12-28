/**
 * Notice Management routes (/nm/*) — the "Notice Management" tab after Loans (22 Dec 2026). Mounted on the Compliance v2 router by
 * index.js. Rules: lib/notices.js (notices and proceedings), lib/noticeMasters.js (masters, roles), lib/noticeReports.js (dashboard,
 * reports, reminders), lib/noticeDocs.js (documents and OneDrive folders), lib/noticeDemo.js (the demo space's illustrative notices).
 *
 * Rights: the module's own (Compliance Dashboard Vr.2.0 access, company scope from Settings & audit → Access, read-only auditors) plus a
 * Notice Management role per person (Settings → Roles & Permissions; by default taken from their existing ticks) whose permissions —
 * view, create, edit, assign, approve, upload, download, export, close, reopen, archive, delete — are checked here on every request.
 * External consultants see only the notices they are named on, and only the documents shared with them.
 *
 * Nothing is sent to a government portal, no email or Teams message is sent, nothing is written to Zoho. Every change is in the notice's
 * activity history and the module's audit trail. Only an Administrator may delete a notice permanently (with a reason; its full record
 * stays in the audit trail); everyone else closes or archives.
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const S = require('./lib/service');
const V = require('./lib/validate');
const NM = require('./lib/noticeMasters');
const N = require('./lib/notices');
const NR = require('./lib/noticeReports');
const ND = require('./lib/noticeDocs');
const NDEMO = require('./lib/noticeDemo');
const DOC = require('./lib/documents');
const AT = require('./lib/attachments');
const BL = require('./lib/blobs');
const PT = require('./lib/parts');
const EXP = require('./lib/exporter');
const LN = require('./lib/loans');

const DEMO_AS = { initiator: 'Accounts Executive', approver: 'Finance Manager', cfo: 'CFO', consultant: 'External Consultant', auditor: 'Internal Auditor' };
const DEMO_PEOPLE = [['demo:initiator', 'Initiator (demo)'], ['demo:approver', 'Approver (demo)'], ['demo:cfo', 'CFO (demo)'], ['demo:consultant', 'Consultant (demo)']];
const PERM_TEXT = { view: 'view notices', create: 'add notices', edit: 'change notices and record proceedings', assign: 'assign or reassign notices', approve: 'approve replies',
  upload: 'upload documents', download: 'download documents', export: 'export', close: 'close notices', reopen: 'reopen notices', archive: 'archive notices', delete: 'delete notices permanently' };
const IMPORT_COLS = [
  ['company', 'Company (short code)', true], ['dept', 'Department', true], ['subdept', 'Sub-Department'], ['reg_number', 'Registration Number'], ['state', 'State'], ['branch', 'Branch'],
  ['fys', 'Financial Year(s) e.g. 2025-26', true], ['ays', 'Assessment Year(s)'], ['period_from', 'Tax Period From (MM/YYYY)'], ['period_to', 'Tax Period To (MM/YYYY)'],
  ['ref_no', 'Notice Reference Number', true], ['din', 'DIN'], ['arn', 'ARN / RFN'], ['type', 'Notice Type', true], ['form_no', 'Notice Form Number'], ['act', 'Applicable Act'], ['section', 'Section / Rule'],
  ['subject', 'Subject of Notice', true], ['description', 'Detailed Description'], ['authority', 'Issuing Authority'], ['officer_designation', 'Designation of Officer'], ['jurisdiction', 'Jurisdiction'],
  ['officer_email', 'Officer Email ID'], ['officer_phone', 'Officer Contact Number'], ['issue_date', 'Notice Issue Date (DD/MM/YYYY)', true], ['received_date', 'Notice Received Date (DD/MM/YYYY)', true],
  ['reply_due', 'Reply Due Date (DD/MM/YYYY)'], ['internal_target', 'Internal Target Date (DD/MM/YYYY)'], ['mode', 'Mode of Receipt', true], ['priority', 'Priority', true], ['risk', 'Risk Classification'],
  ['demand_flag', 'Financial Demand (Yes / No / Not Yet Quantified)', true], ['gst_split', 'GST Tax Head (IGST or CGST+SGST)'], ['d_tax', 'Demand - Tax / Principal'], ['d_interest', 'Demand - Interest'],
  ['d_penalty', 'Demand - Penalty'], ['d_late_fee', 'Demand - Late Fees'], ['d_damages', 'Demand - Damages (not GST)'], ['d_other', 'Demand - Other Charges'],
  ['assigned_to', 'Assigned To', true], ['reviewer', 'Reviewer'], ['approver', 'Final Approver'], ['remarks', 'Remarks'],
];

function mount(router, h) {
  const { gate, wrap, audit, store, upload } = h;
  const K = N.KEYS;
  const maxMb = req => (h.maxMb ? h.maxMb(req.c2.settings) : 25);
  // every Notice Management request: the module's own gate, then (demo only) the illustrative notices made on first use
  const G = [gate(), wrap(async (req, res, next) => { await ensureDemo(req); next(); })];

  // ── Context of a request ─────────────────────────────────────────────────────
  function moduleUsers(req) {
    const list = req.c2.users.filter(u => u.active !== false && (u.role === 'admin' || (u.permissions && u.permissions.compliance_v2 && u.permissions.compliance_v2.enabled === true)))
      .map(u => ({ id: u.id, name: u.name || u.username, username: u.username, user: u }));
    if (req.c2.sp === 'demo') for (const [id, name] of DEMO_PEOPLE) list.push({ id, name, demo: true });
    return list;
  }
  async function ctxOf(src, req) {
    const { sp } = req.c2;
    let actor = req.c2.actor;
    const settings = NM.complete(await S.get(src, K(sp).settings, null));
    const { org, meta } = await S.load(src, sp, ['org', 'meta']);
    const today = S.todayFor(sp, meta);
    // demo only: try the module as another role (the demo's illustrative people)
    const as = sp === 'demo' ? String(req.get('x-nm-as') || '') : '';
    if (as && DEMO_AS[as]) actor = { ...actor, persona: as, admin: false, id: `demo-${as}-${actor.user_id}`, name: `${DEMO_AS[as]} (demo persona of ${String(req.c2.actor.name).replace(/ \(demo persona of .*\)$/, '')})`, auditor: as === 'auditor', entities: null };
    const perm = NM.permsOf(actor, settings, null);
    const users = moduleUsers(req);
    const name = id => { if (!id) return ''; const u = users.find(x => x.id === id); return u ? u.name : id; };
    return { sp, req, actor, me: NM.meId(actor), settings, org, meta, today, users, userIds: users.map(u => u.id), name, perm, demo: sp === 'demo' };
  }
  const need = (c, p) => { if (!c.perm.perms[p]) throw U.httpError(403, `Your Notice Management role (${c.perm.label}) does not allow you to ${PERM_TEXT[p]}. An administrator can change roles in Notice Management → Settings → Roles & Permissions.`); };
  const involved = (n, me) => [n.people.assigned_to, n.people.reviewer, n.people.approver, n.people.consultant_user_id, ...(n.people.supporting || [])].includes(me);
  const canSee = (c, n) => !n.deleted && AC.canSeeEntity(c.actor, n.entity_id) && (!c.perm.consultant || involved(n, c.me));
  const namesOf = c => ({
    entity: Object.fromEntries(c.org.entities.map(e => [e.id, e.short_code || e.legal_name])), entityLong: Object.fromEntries(c.org.entities.map(e => [e.id, e.legal_name])),
    dept: Object.fromEntries(c.settings.masters.departments.map(d => [d.id, d.name])), sub: Object.fromEntries(c.settings.masters.subdepts.map(d => [d.id, d.name])),
    priority: Object.fromEntries(c.settings.masters.priorities.map(d => [d.id, d.name])), risk: Object.fromEntries(c.settings.masters.risks.map(d => [d.id, d.name])), user: c.name,
  });
  const loadNotices = async (src, sp) => (await S.get(src, K(sp).notices, null)) || N.EMPTY.notices();
  const loadTasks = async (src, sp) => (await S.get(src, K(sp).tasks, null)) || N.EMPTY.tasks();
  const loadDocs = async (src, sp) => (await S.get(src, K(sp).docs, null)) || N.EMPTY.docs();
  function findNotice(c, doc, id) {
    const n = doc.notices.find(x => x.id === String(id || ''));
    if (!n || !canSee(c, n)) throw U.httpError(404, 'Notice not found');
    return n;
  }
  const rowsOf = (c, notices, tasks, asOf) => { const names = namesOf(c); return notices.filter(n => canSee(c, n)).map(n => N.rowOf(n, N.derive(n, { settings: c.settings, today: c.today, asOf, tasks }), names)); };
  const bump = (n, c) => Object.assign(n, { modified_by: c.actor.name, modified_by_id: c.me, modified_at: U.nowIso(), rev: (n.rev || 0) + 1 });
  async function addHist(tx, sp, n, c, action, changes, extra = {}) {
    const k = N.histKey(sp, n.id);
    const list = (await tx.get(k, null)) || [];
    list.push({ at: U.nowIso(), date: c.today, by: c.actor.name, by_id: c.me, action, notice_no: n.notice_no, status: n.status, changes: changes || [], ...extra });
    tx.set(k, list.slice(-5000));
  }
  const notify = (rem, c, n, ids, kind, label) => {
    rem.log = Array.isArray(rem.log) ? rem.log : [];
    for (const id of [...new Set(ids.filter(Boolean))]) if (id !== c.me) rem.log.push({ id: U.uid('RM'), at: U.nowIso(), date: c.today, key: `${kind}|${n.id}|${U.uid('')}`, notice_id: n.id, notice_no: n.notice_no, kind, label, due: '', days: null, recipient_id: id, recipient_name: c.name(id), role: kind, channel: 'in_app', status: 'delivered', reason: '' });
  };

  // ── Demo: illustrative notices, made the first time the demo's Notice Management is opened (live: never) ──
  async function ensureDemo(req) {
    const sp = req.c2.sp;
    if (sp !== 'demo' || (await store.read(K(sp).notices, null)) !== null) return;
    await store.transaction(async tx => {
      if ((await tx.get(K(sp).notices, null)) !== null) return;
      const c = await ctxOf(tx, req);
      const seedActor = { id: 'demo-seed', user_id: 'demo-seed', name: 'Demo seed (illustrative data)', rights: { master: true }, entities: null, admin: true, persona: null };
      const cs = { ...c, actor: seedActor, me: 'demo-seed', perm: NM.permsOf(seedActor, c.settings, 'administrator') };
      const settings = NDEMO.settings(c.settings);
      cs.settings = settings;
      const out = NDEMO.seed({ ops: OPS, c: cs, today: c.today });
      tx.set(K(sp).settings, settings);
      tx.set(K(sp).notices, out.doc);
      tx.set(K(sp).tasks, out.tasks);
      for (const [id, list] of Object.entries(out.hist)) tx.set(N.histKey(sp, id), list);
      for (const [id, talk] of Object.entries(out.talk)) tx.set(N.talkKey(sp, id), talk);
      await audit(tx, { c2: { sp, actor: seedActor } }, { action: 'nm_demo_seeded', object_type: 'notice', object_id: 'demo', summary: `Notice Management: ${out.doc.notices.length} ILLUSTRATIVE demo notices added (${out.doc.notices.map(n => n.notice_no).join(', ')})` });
    });
  }

  // ── Operations on one notice (used by the routes and by the demo seed) ───────
  // each → { action, changes: [{ field, label, kind, from, to }], note, summary, notify?: [[ids, kind, label]] }
  const ch = (field, label, kind, from, to) => ({ field, label, kind, from: from === null || from === undefined ? '' : String(from), to: to === null || to === undefined ? '' : String(to) });
  const dueText = d => (d ? N.dmy(d) : '');
  const findSub = (list, id, what) => { const x = (list || []).find(r => r.id === String(id || '')); if (!x) throw U.httpError(404, `${what} not found`); return x; };
  const notClosed = n => { if (N.closedOn(n, null)) throw U.httpError(400, 'This notice is closed — reopen it first'); if (n.archived) throw U.httpError(400, 'This notice is archived'); };
  const entityIdsFor = (c, existing) => S.visibleEntities(c.org, c.actor).filter(e => e.status !== 'inactive' || (existing && e.id === existing.entity_id)).map(e => e.id);
  const statusMove = (n, c, event, date) => { const m = N.autoStatus(n, event, c.settings, c.actor, date || c.today); return m ? [ch('status', 'Case status', 'status', NM.nameOf(c.settings.masters.statuses, m.from, m.from), NM.nameOf(c.settings.masters.statuses, m.to, m.to))] : []; };
  const needsFinal = (n, c) => !!(c.settings.approval.final_when_named && n.people.approver && N.demandOf(n, null).raised >= (Number(c.settings.approval.final_from_paise) || 0));
  const pushExposure = (n, c, e) => {
    const cur = N.exposureOn(n, null);
    const changed = N.EXPOSURE_FIELDS.some(([f]) => (e[f] ?? null) !== (cur[f] ?? null)) || (e.remarks || '') !== (cur.remarks || '');
    if (!changed) return [];
    n.exposure = [...(n.exposure || []), { ...e, at: U.nowIso(), by: c.actor.name, by_id: c.me }];
    return N.EXPOSURE_FIELDS.filter(([f]) => (e[f] ?? null) !== (cur[f] ?? null)).map(([f, label]) => ch(`exposure.${f}`, label, 'financial', cur[f] === null ? '' : N.inr(cur[f]), e[f] === null ? '' : `${N.inr(e[f])} (from ${N.dmy(e.date)})`));
  };

  const OPS = {
    create(all, b, c) {
      const { notice: f, warnings } = N.clean(b, { org: c.org, settings: c.settings, entityIds: entityIdsFor(c, null), userIds: c.userIds, today: c.today, existing: null });
      const dups = N.duplicatesOf(all.notices, f, null);
      if (dups.length && b.confirm_duplicate !== true) throw U.httpError(409, `This looks like a notice already registered: ${dups.map(d => `${d.notice_no} (${d.why})`).join('; ')}. Save it anyway?`, { duplicates: dups, ask: true });
      if (dups.length && N.tidy(b.duplicate_reason).length < 5) throw U.httpError(400, 'Give the reason for saving a possible duplicate (at least 5 characters)', { errors: { duplicate_reason: 'Reason required' } });
      if (all.notices.length >= N.MAX_NOTICES) throw U.httpError(400, 'Too many notices');
      const entity = c.org.entities.find(e => e.id === f.entity_id);
      const fy = U.fyOf(f.received_date);
      const now = U.nowIso();
      const n = { id: U.uid('NM'), notice_no: N.nextNoticeNo(all, c.settings, entity, f.dept_id, f.subdept_id, fy), ...f, status: NM.SYSTEM_STATUS.new,
        status_log: [{ at: now, date: f.received_date, from: '', to: NM.SYSTEM_STATUS.new, by: c.actor.name, by_id: c.me, reason: 'Notice added', auto: true }], lifecycle: [],
        replies: [], extensions: [], hearings: [], orders: [], appeals: [], payments: [], exposure: [], closure: null, closure_request: null,
        assign_log: [{ at: now, by: c.actor.name, by_id: c.me, from: {}, to: { assigned_to: f.people.assigned_to, reviewer: f.people.reviewer, approver: f.people.approver }, reason: 'Assigned when the notice was added' }],
        duplicate_ack: dups.length ? { reason: N.tidy(b.duplicate_reason).slice(0, 500), of: dups.map(d => d.notice_no), by: c.actor.name, at: now } : null,
        archived: null, sample: c.demo, ...N.created(c.actor, now), modified_by: c.actor.name, modified_by_id: c.me, modified_at: now, rev: 1, schema: 1 };
      const changes = N.diff(null, N.snapshot(n, labeler(c)));
      if (b.exposure) changes.push(...pushExposure(n, c, N.cleanExposure({ ...b.exposure, date: b.exposure.date || c.today }, c.today)));
      all.notices.push(n);
      return { n, action: 'created', changes, warnings, summary: `${n.notice_no} added (${n.type_name} · ${n.ref_no})${dups.length ? ` — saved although it may duplicate ${dups.map(d => d.notice_no).join(', ')}: ${n.duplicate_ack.reason}` : ''}`,
        notify: [[[n.people.assigned_to], 'assignment', `Notice ${n.notice_no} assigned to you`]] };
    },
    update(n, b, c, x) {
      notClosed(n);
      const { notice: f, warnings } = N.clean(b, { org: c.org, settings: c.settings, entityIds: entityIdsFor(c, n), userIds: c.userIds, today: c.today, existing: n });
      // a possible duplicate already saved with a reason (either way round) is not asked about again
      const acked = (a, b) => !!(a && a.duplicate_ack && a.duplicate_ack.of.includes(b.notice_no));
      const dups = N.duplicatesOf(x.all.notices, f, n.id).filter(d => { const o = x.all.notices.find(y => y.id === d.id); return !(acked(o, n) || acked(n, o)); });
      if (dups.length && b.confirm_duplicate !== true) throw U.httpError(409, `After this change it looks like ${dups.map(d => `${d.notice_no} (${d.why})`).join('; ')}. Save anyway?`, { duplicates: dups, ask: true });
      const L = labeler(c);
      const before = N.snapshot(n, L);
      const wasPeople = { ...n.people };
      Object.assign(n, f);
      const changes = N.diff(before, N.snapshot(n, L));
      if (b.exposure) changes.push(...pushExposure(n, c, N.cleanExposure({ ...b.exposure, date: b.exposure.date || c.today }, c.today)));
      const moved = ['assigned_to', 'reviewer', 'approver'].some(k => wasPeople[k] !== n.people[k]);
      if (moved) n.assign_log = [...(n.assign_log || []), { at: U.nowIso(), by: c.actor.name, by_id: c.me, from: { assigned_to: wasPeople.assigned_to, reviewer: wasPeople.reviewer, approver: wasPeople.approver }, to: { assigned_to: n.people.assigned_to, reviewer: n.people.reviewer, approver: n.people.approver }, reason: N.tidy(b.change_reason) || 'Changed in Edit Notice' }];
      return { action: 'updated', changes, warnings, summary: `${n.notice_no} changed (${changes.length} field${changes.length === 1 ? '' : 's'})`, notify: wasPeople.assigned_to !== n.people.assigned_to ? [[[n.people.assigned_to], 'assignment', `Notice ${n.notice_no} assigned to you`]] : [] };
    },
    assign(n, b, c) {
      need(c, 'assign');
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      const errors = {};
      const ids = new Set(c.userIds);
      const pick = (f, label) => { const v = String(b[f] ?? n.people[f] ?? ''); if (v && !ids.has(v)) errors[f] = `${label}: choose a user of this module`; return v; };
      const to = { assigned_to: pick('assigned_to', 'Assigned To'), reviewer: pick('reviewer', 'Reviewer'), approver: pick('approver', 'Final Approver'),
        supporting: Array.isArray(b.supporting) ? [...new Set(b.supporting.map(String).filter(v => ids.has(v)))].slice(0, 20) : n.people.supporting };
      if (!to.assigned_to) errors.assigned_to = 'Assigned To is required';
      const reason = N.tidy(b.reason).slice(0, 500);
      if (reason.length < 3) errors.reason = 'Give the reason for the (re)assignment';
      N.fail(errors);
      const L = labeler(c);
      const changes = [];
      for (const [k, label] of [['assigned_to', 'Assigned To'], ['reviewer', 'Reviewer'], ['approver', 'Final Approver']]) if (n.people[k] !== to[k]) changes.push(ch(`people.${k}`, label, 'assignment', L(n.people[k]), L(to[k])));
      if (JSON.stringify(n.people.supporting) !== JSON.stringify(to.supporting)) changes.push(ch('people.supporting', 'Supporting Team', 'assignment', n.people.supporting.map(L).join(', '), to.supporting.map(L).join(', ')));
      if (!changes.length) throw U.httpError(400, 'Nothing changed');
      n.assign_log = [...(n.assign_log || []), { at: U.nowIso(), by: c.actor.name, by_id: c.me, from: { assigned_to: n.people.assigned_to, reviewer: n.people.reviewer, approver: n.people.approver }, to: { assigned_to: to.assigned_to, reviewer: to.reviewer, approver: to.approver }, reason }];
      const was = n.people.assigned_to;
      Object.assign(n.people, to);
      return { action: 'assigned', changes, note: reason, summary: `${n.notice_no} reassigned — ${changes.map(x => `${x.label}: ${x.from || '—'} → ${x.to || '—'}`).join('; ')}`,
        notify: was !== to.assigned_to ? [[[to.assigned_to], 'assignment', `Notice ${n.notice_no} assigned to you`]] : [] };
    },
    status(n, b, c) {
      notClosed(n);
      const st = NM.byId(c.settings.masters.statuses, String(b.status || ''));
      if (!st || st.active === false) throw U.httpError(400, 'Choose a status from the list');
      if (['closed', 'reopened'].includes(st.stage)) throw U.httpError(400, st.stage === 'closed' ? 'Use Close Notice to close it (the final outcome is required)' : 'Use Reopen Notice');
      if (n.status === st.id) throw U.httpError(400, 'The notice already has this status');
      const m = N.setStatus(n, st.id, c.actor, { date: c.today, reason: N.tidy(b.reason).slice(0, 500) });
      return { action: 'status', changes: [ch('status', 'Case status', 'status', NM.nameOf(c.settings.masters.statuses, m.from, m.from), st.name)], note: N.tidy(b.reason), summary: `${n.notice_no}: status → ${st.name}` };
    },
    close(n, b, c) {
      if (N.closedOn(n, null)) throw U.httpError(400, 'The notice is already closed');
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      const errors = {};
      const R = N.reader(b, errors);
      const date = R.date('date', 'Closure Date', { required: true });
      const reason_id = String(b.reason_id || '');
      if (!NM.byId(c.settings.masters.closure_reasons, reason_id)) errors.reason_id = 'Choose the Closure Reason';
      const outcome = N.long(b.outcome, 3000);
      if (outcome.length < 5) errors.outcome = 'Record the final outcome (at least 5 characters)';
      if (date && date > c.today) errors.date = 'The closure date cannot be in the future';
      if (date && n.received_date && date < n.received_date) errors.date = 'The notice cannot close before it was received';
      const last = (n.lifecycle || []).filter(e => e.type === 'reopened').map(e => e.date).sort().pop();
      if (date && last && date < last) errors.date = `It was reopened on ${N.dmy(last)} — the closure date cannot be earlier`;
      N.fail(errors);
      const open = N.pendingActions(n, { asOf: c.today, tasks: [] });
      const d = N.demandOf(n, null);
      const warn = [...(open.length ? [`${open.length} action${open.length === 1 ? ' is' : 's are'} still open (${open.slice(0, 3).map(a => a.label).join('; ')})`] : []), ...(d.outstanding ? [`demand of ${N.inr(d.outstanding)} is still outstanding`] : [])];
      if (warn.length && b.confirm !== true) throw U.httpError(409, `Close anyway? ${warn.join(' and ')}.`, { warnings: warn, ask: true });
      if (!c.perm.perms.close) {
        need(c, 'edit');
        if (n.closure_request && n.closure_request.state === 'pending') throw U.httpError(409, `Closure was already requested by ${n.closure_request.by} — it waits for approval`);
        n.closure_request = { id: U.uid('CR'), date, reason_id, outcome, remarks: N.long(b.remarks, 1000), warnings: warn, by: c.actor.name, by_id: c.me, at: U.nowIso(), state: 'pending' };
        return { action: 'closure_requested', changes: [ch('closure_request', 'Closure requested', 'status', '', `${N.dmy(date)} — ${NM.nameOf(c.settings.masters.closure_reasons, reason_id)}`)], note: outcome,
          summary: `${n.notice_no}: closure requested (waits for someone allowed to close notices)`, requested: true };
      }
      return OPS._close(n, { date, reason_id, outcome, remarks: N.long(b.remarks, 1000), warnings: warn }, c);
    },
    _close(n, x, c) {
      const at = U.nowIso();
      n.lifecycle = [...(n.lifecycle || []), { type: 'closed', date: x.date, at, by: c.actor.name, by_id: c.me, reason_id: x.reason_id, outcome: x.outcome, remarks: x.remarks || '', warnings: x.warnings || [], requested_by: x.requested_by || '' }];
      n.closure = { date: x.date, reason_id: x.reason_id, outcome: x.outcome, by: c.actor.name, at };
      if (n.closure_request && n.closure_request.state === 'pending') Object.assign(n.closure_request, { state: 'approved', decided_by: c.actor.name, decided_at: at });
      const m = N.setStatus(n, NM.SYSTEM_STATUS.closed, c.actor, { date: x.date, reason: NM.nameOf(c.settings.masters.closure_reasons, x.reason_id) });
      return { action: 'closed', changes: [ch('status', 'Case status', 'status', NM.nameOf(c.settings.masters.statuses, m.from, m.from), 'Closed'), ch('closure', 'Closed on', 'status', '', `${N.dmy(x.date)} — ${NM.nameOf(c.settings.masters.closure_reasons, x.reason_id)}`)],
        note: x.outcome, summary: `${n.notice_no} CLOSED on ${N.dmy(x.date)} — ${NM.nameOf(c.settings.masters.closure_reasons, x.reason_id)}${x.warnings && x.warnings.length ? ` (confirmed although ${x.warnings.join(' and ')})` : ''}` };
    },
    closure_decide(n, b, c) {
      need(c, 'close');
      const r = n.closure_request;
      if (!r || r.state !== 'pending') throw U.httpError(400, 'No closure request is waiting');
      if (r.by_id === c.me && c.settings.approval.separation) throw U.httpError(403, 'You asked for this closure — someone else must decide it');
      if (b.decision === 'approve') return OPS._close(n, { ...r, requested_by: r.by }, c);
      const note = N.tidy(b.note).slice(0, 500);
      if (note.length < 3) throw U.httpError(400, 'Give the reason for rejecting the closure');
      Object.assign(r, { state: 'rejected', decided_by: c.actor.name, decided_at: U.nowIso(), note });
      return { action: 'closure_rejected', changes: [ch('closure_request', 'Closure request', 'status', 'Pending', 'Rejected')], note, summary: `${n.notice_no}: closure request rejected — ${note}`, notify: [[[r.by_id], 'closure', `Closure of ${n.notice_no} was rejected`]] };
    },
    reopen(n, b, c) {
      need(c, 'reopen');
      const cl = N.closedOn(n, null);
      if (!cl) throw U.httpError(400, 'The notice is not closed');
      if (n.archived) throw U.httpError(400, 'Unarchive the notice first');
      const errors = {};
      const date = N.reader(b, errors).date('date', 'Reopening Date', { required: true });
      const reason = N.long(b.reason, 1000);
      if (reason.length < 5) errors.reason = 'Give the reason for reopening (at least 5 characters)';
      if (date && date < cl.date) errors.date = `It was closed on ${N.dmy(cl.date)} — reopening cannot be earlier`;
      if (date && date > c.today) errors.date = 'The reopening date cannot be in the future';
      N.fail(errors);
      n.lifecycle = [...n.lifecycle, { type: 'reopened', date, at: U.nowIso(), by: c.actor.name, by_id: c.me, reason }];
      n.closure = null;
      N.setStatus(n, NM.SYSTEM_STATUS.reopened, c.actor, { date, reason });
      return { action: 'reopened', changes: [ch('status', 'Case status', 'status', 'Closed', 'Reopened')], note: reason, summary: `${n.notice_no} REOPENED on ${N.dmy(date)} — ${reason}` };
    },
    archive(n, b, c) {
      need(c, 'archive');
      const reason = N.tidy(b.reason).slice(0, 500);
      if (b.archive === false) {
        if (!n.archived) throw U.httpError(400, 'The notice is not archived');
        const was = n.archived; n.archived = null;
        return { action: 'unarchived', changes: [ch('archived', 'Archived', 'status', `Yes (${was.reason})`, 'No')], note: reason, summary: `${n.notice_no} taken out of the archive` };
      }
      if (n.archived) throw U.httpError(400, 'Already archived');
      if (!N.closedOn(n, null)) throw U.httpError(400, 'Only a closed notice can be archived — close it first');
      if (reason.length < 3) throw U.httpError(400, 'Give the reason for archiving');
      n.archived = { at: U.nowIso(), by: c.actor.name, by_id: c.me, reason };
      return { action: 'archived', changes: [ch('archived', 'Archived', 'status', 'No', 'Yes')], note: reason, summary: `${n.notice_no} archived — ${reason}` };
    },
    exposure(n, b, c) {
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      const e = N.cleanExposure(b, c.today);
      const changes = pushExposure(n, c, e);
      if (!changes.length) throw U.httpError(400, 'Nothing changed');
      return { action: 'financial', changes, note: e.remarks, summary: `${n.notice_no}: financial exposure updated (from ${N.dmy(e.date)})` };
    },
    // replies
    reply_add(n, b, c, x) {
      notClosed(n); N.cap(n.replies, 'replies');
      const r0 = N.cleanReply(b, n, null);
      if (r0.against === 'notice') {
        const open = n.replies.find(r => r.against === 'notice' && !['submitted', 'not_required'].includes(r.state));
        if (open) throw U.httpError(409, `Reply #${open.no} to the notice is already in progress — continue it, or add this as an additional submission`);
      }
      const r = { id: U.uid('RP'), no: N.nextNo(n.replies), ...r0, due_date: r0.against === 'notice' ? '' : r0.due_date, state: 'draft', prepared_by: c.me, prepared_name: c.actor.name, review_level: 0,
        reviewed_by: '', reviewed_name: '', reviewed_at: '', approved_by: '', approved_name: '', approval_date: '', draft_v: 0, draft_preview: '', submitted_date: '', mode: '', ack_no: '', arn: '', log: [], ...N.created(c.actor) };
      r.log.push({ at: r.created_at, by: c.actor.name, action: 'created' });
      n.replies.push(r);
      const changes = [ch(`reply.${r.id}`, `Reply #${r.no}`, 'general', '', `${r.type} — Draft`)];
      if (N.long(b.draft, 100000)) changes.push(...x.draft(r, N.long(b.draft, 100000), 'First draft'));
      changes.push(...statusMove(n, c, 'reply_prep'));
      return { action: 'reply', changes, summary: `${n.notice_no}: reply #${r.no} started (${r.type})`, sub: r };
    },
    reply_edit(n, b, c, x) {
      notClosed(n);
      const r = findSub(n.replies, b.rid, 'Reply');
      if (!['draft', 'returned'].includes(r.state)) throw U.httpError(400, `Reply #${r.no} is ${N.REPLY_STATES[r.state].toLowerCase()} — it can no longer be edited`);
      const r0 = N.cleanReply({ ...b, against: r.against }, n, r);
      const changes = [];
      if (r0.type !== r.type) changes.push(ch(`reply.${r.id}.type`, `Reply #${r.no} type`, 'general', r.type, r0.type));
      if (r.against !== 'notice' && r0.due_date !== r.due_date) changes.push(ch(`reply.${r.id}.due`, `Reply #${r.no} due date`, 'due', dueText(r.due_date), dueText(r0.due_date)));
      Object.assign(r, { type: r0.type, due_date: r.against === 'notice' ? '' : r0.due_date, remarks: r0.remarks });
      if (b.draft !== undefined) changes.push(...x.draft(r, N.long(b.draft, 100000), N.tidy(b.note).slice(0, 200) || 'Draft revised'));
      if (!changes.length) throw U.httpError(400, 'Nothing changed');
      N.stamp(r, c.actor);
      return { action: 'reply', changes, summary: `${n.notice_no}: reply #${r.no} edited`, sub: r };
    },
    reply_action(n, b, c, x) {
      notClosed(n);
      const r = findSub(n.replies, b.rid, 'Reply');
      const at = U.nowIso();
      const log = (action, note) => r.log.push({ at, by: c.actor.name, action, note: note || '' });
      const sep = c.settings.approval.separation;
      const action = String(b.action || '');
      if (action === 'submit_review') {
        need(c, 'edit');
        if (!['draft', 'returned'].includes(r.state)) throw U.httpError(400, 'Only a draft can be submitted for review');
        if (!r.draft_v && !x.hasDraftDoc(r)) throw U.httpError(400, 'Write the draft reply (or upload it under Draft Replies) before submitting it for review');
        const level = n.people.reviewer ? 1 : needsFinal(n, c) ? 2 : 0;
        if (!level) throw U.httpError(400, 'No Reviewer (or Final Approver) is named on this notice — assign one first (Assign / Reassign)');
        Object.assign(r, { state: 'in_review', review_level: level, submitted_review_at: at, submitted_review_by: c.actor.name });
        log('submitted for review', N.tidy(b.note));
        const who = level === 1 ? n.people.reviewer : n.people.approver;
        return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', 'Draft', `Submitted for review (${level === 1 ? 'Reviewer' : 'Final Approver'}: ${c.name(who)})`), ...statusMove(n, c, 'in_review')],
          summary: `${n.notice_no}: reply #${r.no} submitted for review`, notify: [[[who], 'approval', `Reply #${r.no} of ${n.notice_no} is waiting for your approval`]] };
      }
      if (action === 'withdraw_review') {
        if (r.state !== 'in_review') throw U.httpError(400, 'The reply is not in review');
        if (r.prepared_by !== c.me && !c.perm.perms.approve) throw U.httpError(403, 'Only the person who prepared it can take it back');
        Object.assign(r, { state: 'draft', review_level: 0 }); log('taken back from review', N.tidy(b.note));
        return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', 'In review', 'Draft')], summary: `${n.notice_no}: reply #${r.no} taken back from review` };
      }
      if (action === 'approve' || action === 'return') {
        need(c, 'approve');
        if (r.state !== 'in_review') throw U.httpError(400, 'The reply is not waiting for approval');
        const named = r.review_level === 2 ? n.people.approver : n.people.reviewer;
        if (named !== c.me && !['administrator', 'cfo'].includes(c.perm.role)) throw U.httpError(403, `This step is for the ${r.review_level === 2 ? 'Final Approver' : 'Reviewer'} named on the notice (${c.name(named) || 'nobody named'})`);
        if (sep && r.prepared_by === c.me) throw U.httpError(403, 'You prepared this reply — someone else must review and approve it');
        if (sep && r.review_level === 2 && r.reviewed_by === c.me) throw U.httpError(403, 'You reviewed this reply — the final approval must come from someone else');
        if (action === 'return') {
          const note = N.long(b.note, 1000);
          if (note.length < 5) throw U.httpError(400, 'Say what needs correcting (at least 5 characters)');
          Object.assign(r, { state: 'returned', review_level: 0 }); log('returned for correction', note);
          return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', 'In review', 'Returned for correction')], note, summary: `${n.notice_no}: reply #${r.no} returned — ${note}`, notify: [[[r.prepared_by], 'approval', `Reply #${r.no} of ${n.notice_no} was returned for correction`]] };
        }
        if (r.review_level === 1 && needsFinal(n, c) && n.people.approver && n.people.approver !== c.me) {
          Object.assign(r, { review_level: 2, reviewed_by: c.me, reviewed_name: c.actor.name, reviewed_at: at }); log('reviewed — sent for final approval', N.tidy(b.note));
          return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', 'Review', `Reviewed by ${c.actor.name} — waiting for the Final Approver (${c.name(n.people.approver)})`)], summary: `${n.notice_no}: reply #${r.no} reviewed`, notify: [[[n.people.approver], 'approval', `Reply #${r.no} of ${n.notice_no} is waiting for your final approval`]] };
        }
        const date = b.date && U.isDate(b.date) && b.date <= c.today ? b.date : c.today;
        Object.assign(r, { state: 'approved', approved_by: c.me, approved_name: c.actor.name, approval_date: date, ...(r.review_level === 1 ? { reviewed_by: c.me, reviewed_name: c.actor.name, reviewed_at: at } : {}) });
        log('approved', N.tidy(b.note));
        return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', 'In review', `Approved by ${c.actor.name} on ${N.dmy(date)}`), ...statusMove(n, c, 'approved')], summary: `${n.notice_no}: reply #${r.no} approved for submission`,
          notify: [[[r.prepared_by, n.people.assigned_to], 'approval', `Reply #${r.no} of ${n.notice_no} is approved — record the submission`]] };
      }
      if (action === 'submit') {
        need(c, 'edit');
        if (r.state === 'submitted') throw U.httpError(400, 'Already submitted');
        const skip = N.tidy(b.skip_approval_reason);
        if (r.state !== 'approved') {
          if (!['administrator', 'cfo'].includes(c.perm.role) || skip.length < 5) throw U.httpError(400, 'Only an approved reply can be submitted (an Administrator or CFO may record a submission made without internal approval, giving the reason)');
        }
        const s = N.cleanSubmission(b, n, r, c.today);
        const was = N.REPLY_STATES[r.state];
        Object.assign(r, s, { state: 'submitted', submitted_by: c.me, submitted_name: c.actor.name, approval_skipped: r.state !== 'approved' ? skip : '' });
        log('submitted to the authority', `${N.dmy(s.submitted_date)} · ${s.mode}${s.ack_no ? ` · Ack ${s.ack_no}` : ''}${skip && r.approval_skipped ? ` · without internal approval: ${skip}` : ''}`);
        return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', was, `Submitted on ${N.dmy(s.submitted_date)} (${s.mode})${s.ack_no ? ` · Ack ${s.ack_no}` : ''}`), ...statusMove(n, c, 'submitted', s.submitted_date)],
          summary: `${n.notice_no}: reply #${r.no} submitted to the authority on ${N.dmy(s.submitted_date)}${r.approval_skipped ? ` WITHOUT internal approval (${r.approval_skipped})` : ''}` };
      }
      if (action === 'ack') {
        need(c, 'edit');
        if (r.state !== 'submitted') throw U.httpError(400, 'Record the submission first');
        const ack = N.tidy(b.ack_no).slice(0, 80), arn = N.tidy(b.arn).toUpperCase().slice(0, 80);
        if (!ack && !arn) throw U.httpError(400, 'Give the Acknowledgement Number or ARN');
        const changes = [ch(`reply.${r.id}.ack`, `Reply #${r.no} acknowledgement`, 'general', [r.ack_no, r.arn].filter(Boolean).join(' / '), [ack || r.ack_no, arn || r.arn].filter(Boolean).join(' / '))];
        Object.assign(r, { ack_no: ack || r.ack_no, arn: arn || r.arn }); log('acknowledgement recorded', `${ack} ${arn}`.trim());
        return { action: 'reply', changes, summary: `${n.notice_no}: reply #${r.no} acknowledgement recorded` };
      }
      if (action === 'not_required') {
        need(c, 'edit');
        if (!['draft', 'returned'].includes(r.state)) throw U.httpError(400, 'Only a draft can be marked as not required');
        const note = N.long(b.note, 1000);
        if (note.length < 5) throw U.httpError(400, 'Say why no reply is needed (at least 5 characters)');
        const was = N.REPLY_STATES[r.state];
        r.state = 'not_required'; log('marked not required', note); N.stamp(r, c.actor);
        return { action: 'reply', changes: [ch(`reply.${r.id}.state`, `Reply #${r.no}`, 'approval', was, 'Not required')], note, summary: `${n.notice_no}: reply #${r.no} marked not required — ${note}` };
      }
      throw U.httpError(400, 'Unknown reply action');
    },
    // extensions
    ext_add(n, b, c) {
      notClosed(n); N.cap(n.extensions, 'extensions');
      const e = N.cleanExtension(b, n, c.today);
      const pending = n.extensions.find(x => x.against === e.against && x.status === 'requested');
      if (pending) throw U.httpError(409, `Extension request #${pending.no} for this is still waiting for the department's decision`);
      const x = { id: U.uid('EX'), no: N.nextNo(n.extensions), ...e, status: 'requested', approved_date: '', decided_on: '', approval_ref: '', log: [], ...N.created(c.actor) };
      x.log.push({ at: x.created_at, by: c.actor.name, action: 'requested', note: e.reason });
      n.extensions.push(x);
      return { action: 'extension', changes: [ch(`ext.${x.id}`, `Extension #${x.no}`, 'due', '', `Requested on ${N.dmy(e.request_date)} — to ${N.dmy(e.requested_date)} (original ${N.dmy(e.original_due)})`), ...statusMove(n, c, 'ext_requested')],
        summary: `${n.notice_no}: extension #${x.no} requested to ${N.dmy(e.requested_date)}`, sub: x };
    },
    ext_decide(n, b, c) {
      notClosed(n);
      const x = findSub(n.extensions, b.xid, 'Extension');
      if (x.status !== 'requested') throw U.httpError(400, `Extension #${x.no} is already ${N.EXT_STATUSES[x.status].toLowerCase()}`);
      const before = N.effectiveDue(n, x.against, null);
      const d = N.decideExtension(x, b, c.today);
      Object.assign(x, d);
      x.log.push({ at: U.nowIso(), by: c.actor.name, action: d.status, note: d.remarks || d.approval_ref });
      const after = N.effectiveDue(n, x.against, null);
      const changes = [ch(`ext.${x.id}`, `Extension #${x.no}`, 'status', 'Requested', `${N.EXT_STATUSES[d.status]}${d.status === 'approved' ? ` — to ${N.dmy(d.approved_date)}` : ''} (decided ${N.dmy(d.decided_on)})`)];
      if (before !== after) changes.push(ch(`due.${x.against}`, x.against === 'notice' ? 'Effective reply due date' : `Effective due date (${x.against})`, 'due', dueText(before), dueText(after)));
      if (d.status === 'approved') changes.push(...statusMove(n, c, 'ext_granted', d.decided_on));
      return { action: 'extension', changes, summary: `${n.notice_no}: extension #${x.no} ${N.EXT_STATUSES[d.status].toLowerCase()}${d.status === 'approved' ? ` — reply now due ${N.dmy(after)}` : ''}` };
    },
    // hearings
    hearing_save(n, b, c) {
      notClosed(n);
      const prev = b.hid ? findSub(n.hearings, b.hid, 'Hearing') : null;
      if (!prev) N.cap(n.hearings, 'hearings');
      const hh = N.cleanHearing(b, n);
      if (['Completed', 'Adjourned', 'Missed'].includes(hh.status) && hh.date > c.today) throw U.httpError(400, `A hearing dated ${N.dmy(hh.date)} cannot be ${hh.status.toLowerCase()} yet`, { errors: { status: 'Future hearing' } });
      const changes = [];
      let rec = prev;
      if (prev) {
        for (const [f, label, kind] of [['date', 'date', 'due'], ['time', 'time'], ['status', 'status', 'status'], ['outcome', 'outcome'], ['next_date', 'next hearing', 'due'], ['next_action_due', 'next action due', 'due'], ['mode', 'mode']]) {
          if ((prev[f] || '') !== (hh[f] || '')) changes.push(ch(`hearing.${prev.id}.${f}`, `Hearing #${prev.no} ${label}`, kind || 'general', f.endsWith('date') || f.endsWith('_due') ? dueText(prev[f]) : prev[f], f.endsWith('date') || f.endsWith('_due') ? dueText(hh[f]) : hh[f]));
        }
        Object.assign(prev, hh); N.stamp(prev, c.actor);
      } else {
        rec = { id: U.uid('HR'), no: N.nextNo(n.hearings), ...hh, created_from: '', ...N.created(c.actor) };
        n.hearings.push(rec);
        changes.push(ch(`hearing.${rec.id}`, `Hearing #${rec.no}`, 'due', '', `${N.dmy(rec.date)}${rec.time ? ` ${rec.time}` : ''} · ${rec.mode} · ${rec.status}`));
      }
      // the next hearing date makes the next hearing (once)
      if (rec.next_date && ['Completed', 'Adjourned', 'Rescheduled'].includes(rec.status) && !n.hearings.some(x => x.date === rec.next_date && x.status === 'Scheduled')) {
        const nx = { id: U.uid('HR'), no: N.nextNo(n.hearings), date: rec.next_date, time: rec.next_time || rec.time, mode: rec.mode, location: rec.location, link: rec.link, officer: rec.officer, attendee: rec.attendee, consultant: rec.consultant,
          docs_required: '', status: 'Scheduled', proceedings: '', outcome: '', next_date: '', next_time: '', next_action: '', next_action_due: '', next_action_done: false, created_from: rec.id, ...N.created(c.actor) };
        n.hearings.push(nx);
        changes.push(ch(`hearing.${nx.id}`, `Hearing #${nx.no}`, 'due', '', `${N.dmy(nx.date)} — scheduled from hearing #${rec.no}`));
      }
      if (n.hearings.some(x => x.status === 'Scheduled' && x.date >= c.today)) changes.push(...statusMove(n, c, 'hearing'));
      return { action: 'hearing', changes, summary: `${n.notice_no}: hearing #${rec.no} ${prev ? 'updated' : 'added'} (${N.dmy(rec.date)}, ${rec.status})`, sub: rec };
    },
    // orders
    order_save(n, b, c) {
      notClosed(n);
      const prev = b.oid ? findSub(n.orders, b.oid, 'Order') : null;
      if (!prev) N.cap(n.orders, 'orders');
      const o = N.cleanOrder(b, n);
      if (o.order_date > c.today) throw U.httpError(400, 'The order date cannot be in the future', { errors: { order_date: 'In the future' } });
      const backup = prev ? { ...prev } : null;
      let rec = prev;
      if (prev) Object.assign(prev, o);
      else { rec = { id: U.uid('OR'), no: N.nextNo(n.orders), ...o, ...N.created(c.actor) }; n.orders.push(rec); }
      const step = N.demandOf(n, null).steps.find(s => s.ref === `order:${rec.id}`);
      if (step && o.confirmed_typed === null && (o.dropped_paise || 0) > step.base) {
        if (backup) Object.assign(prev, backup); else n.orders.pop();
        throw U.httpError(400, `Demand Dropped (${N.inr(o.dropped_paise)}) is more than the demand before this order (${N.inr(step.base)})`, { errors: { dropped: 'More than the demand before this order' } });
      }
      rec.base_paise = step ? step.base : 0;
      rec.confirmed_paise = step ? step.after : 0;
      if (prev) N.stamp(prev, c.actor);
      const changes = [ch(`order.${rec.id}`, `Order ${rec.order_no}`, 'financial', backup ? `${N.inr(backup.confirmed_paise)} confirmed` : '', `${N.dmy(rec.order_date)} · ${rec.type} · demand ${N.inr(rec.base_paise)} → ${N.inr(rec.confirmed_paise)}${step && step.dropped ? ` (dropped ${N.inr(step.dropped)})` : ''}${step && step.additional ? ` (additional ${N.inr(step.additional)})` : ''}`)];
      if (rec.payment_due && (!backup || backup.payment_due !== rec.payment_due)) changes.push(ch(`order.${rec.id}.payment_due`, 'Payment due date', 'due', dueText(backup && backup.payment_due), dueText(rec.payment_due)));
      if (rec.appeal_due && (!backup || backup.appeal_due !== rec.appeal_due)) changes.push(ch(`order.${rec.id}.appeal_due`, 'Appeal due date', 'due', dueText(backup && backup.appeal_due), dueText(rec.appeal_due)));
      if (!prev) changes.push(...statusMove(n, c, 'order', rec.order_date));
      if (rec.intends_appeal === 'yes') changes.push(...statusMove(n, c, 'appeal_prep'));
      return { action: 'order', changes, summary: `${n.notice_no}: order ${rec.order_no} ${prev ? 'updated' : 'recorded'} — demand now ${N.inr(N.demandOf(n, null).current)}`, sub: rec };
    },
    // appeals
    appeal_save(n, b, c) {
      notClosed(n);
      const prev = b.aid ? findSub(n.appeals, b.aid, 'Appeal') : null;
      if (!prev) N.cap(n.appeals, 'appeals');
      const a = N.cleanAppeal(b, n, c.today);
      if (a.outcome_date && a.outcome_date > c.today) throw U.httpError(400, 'The outcome date cannot be in the future', { errors: { outcome_date: 'In the future' } });
      const backup = prev ? { ...prev } : null;
      let rec = prev;
      if (prev) { Object.assign(prev, a); N.stamp(prev, c.actor); }
      else { rec = { id: U.uid('AP'), no: N.nextNo(n.appeals), ...a, ...N.created(c.actor) }; n.appeals.push(rec); }
      const changes = [ch(`appeal.${rec.id}`, `Appeal #${rec.no} (${rec.level})`, 'status', backup ? `${backup.status}${backup.outcome ? ` — ${backup.outcome}` : ''}` : '', `${rec.status}${rec.filing_date ? ` · filed ${N.dmy(rec.filing_date)}` : ''}${rec.outcome ? ` — ${rec.outcome}` : ''}${rec.relief_paise ? ` · relief ${N.inr(rec.relief_paise)}` : ''}`)];
      if (rec.due_date && (!backup || backup.due_date !== rec.due_date)) changes.push(ch(`appeal.${rec.id}.due`, 'Appeal due date', 'due', dueText(backup && backup.due_date), dueText(rec.due_date)));
      if (rec.filing_date) changes.push(...statusMove(n, c, 'appeal_filed', rec.filing_date));
      else changes.push(...statusMove(n, c, 'appeal_prep'));
      if (['Granted', 'Partly granted'].includes(rec.stay_status)) changes.push(...statusMove(n, c, 'stay'));
      return { action: 'appeal', changes, summary: `${n.notice_no}: appeal #${rec.no} ${prev ? 'updated' : 'added'} (${rec.level} · ${rec.status})`, sub: rec };
    },
    // payments
    payment_add(n, b, c) {
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      N.cap(n.payments, 'payments');
      const p = N.cleanPayment(b, n, c.today);
      if (p.challan_no && n.payments.some(x => !x.reversed && x.challan_no && N.norm(x.challan_no) === N.norm(p.challan_no) && x.date === p.date && b.confirm !== true)) throw U.httpError(409, `Challan ${p.challan_no} of ${N.dmy(p.date)} is already recorded — record it again?`, { ask: true });
      const before = N.demandOf(n, null).outstanding;
      const rec = { id: U.uid('PY'), no: N.nextNo(n.payments), ...p, adjusted: [], reversed: null, ...N.created(c.actor) };
      n.payments.push(rec);
      const after = N.demandOf(n, null).outstanding;
      return { action: 'payment', changes: [ch(`payment.${rec.id}`, `Payment #${rec.no}`, 'financial', '', `${N.inr(rec.amount_paise)} on ${N.dmy(rec.date)} · ${N.PAYMENT_TYPES[rec.type].label}${rec.challan_no ? ` · challan ${rec.challan_no}` : ''}`),
        ...(before !== after ? [ch('outstanding', 'Outstanding demand', 'financial', N.inr(before), N.inr(after))] : [])], summary: `${n.notice_no}: payment ${N.inr(rec.amount_paise)} recorded (${N.PAYMENT_TYPES[rec.type].label}) — outstanding ${N.inr(after)}`, sub: rec };
    },
    payment_reverse(n, b, c) {
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      const p = findSub(n.payments, b.pid, 'Payment');
      if (p.reversed) throw U.httpError(400, 'Already reversed');
      const reason = N.tidy(b.reason).slice(0, 500);
      if (reason.length < 5) throw U.httpError(400, 'Give the reason for reversing the payment (at least 5 characters)');
      const before = N.demandOf(n, null).outstanding;
      p.reversed = { at: U.nowIso(), by: c.actor.name, by_id: c.me, reason };
      const after = N.demandOf(n, null).outstanding;
      return { action: 'payment', changes: [ch(`payment.${p.id}`, `Payment #${p.no}`, 'financial', N.inr(p.amount_paise), `Reversed — ${reason}`), ...(before !== after ? [ch('outstanding', 'Outstanding demand', 'financial', N.inr(before), N.inr(after))] : [])],
        note: reason, summary: `${n.notice_no}: payment #${p.no} (${N.inr(p.amount_paise)}) reversed — ${reason}` };
    },
    payment_adjust(n, b, c) {
      const p = findSub(n.payments, b.pid, 'Payment');
      if (p.type !== 'predeposit' || p.reversed) throw U.httpError(400, 'Only a pre-deposit can be adjusted against the demand');
      const a = N.cleanAdjust(b, p, c.today);
      const before = N.demandOf(n, null).outstanding;
      p.adjusted = [...(p.adjusted || []), { id: U.uid('AJ'), ...a, at: U.nowIso(), by: c.actor.name }];
      const after = N.demandOf(n, null).outstanding;
      return { action: 'payment', changes: [ch(`payment.${p.id}.adjusted`, `Pre-deposit #${p.no} adjusted`, 'financial', '', `${N.inr(a.amount_paise)} on ${N.dmy(a.date)}`), ch('outstanding', 'Outstanding demand', 'financial', N.inr(before), N.inr(after))],
        summary: `${n.notice_no}: pre-deposit #${p.no} — ${N.inr(a.amount_paise)} adjusted against the demand on ${N.dmy(a.date)}` };
    },
  };
  const labeler = c => v => {
    if (!v) return '';
    const s = String(v);
    if (s.startsWith('priority_id:')) return NM.nameOf(c.settings.masters.priorities, s.slice(12), s.slice(12));
    if (s.startsWith('risk_id:')) return NM.nameOf(c.settings.masters.risks, s.slice(8), s.slice(8));
    return c.name(s);
  };
  const PERM_OF = { update: 'edit', assign: 'assign', status: 'edit', close: null, closure_decide: 'close', reopen: 'reopen', archive: 'archive', exposure: 'edit', reply_add: 'edit', reply_edit: 'edit', reply_action: null,
    ext_add: 'edit', ext_decide: 'edit', hearing_save: 'edit', order_save: 'edit', appeal_save: 'edit', payment_add: 'edit', payment_reverse: 'edit', payment_adjust: 'edit' };

  /** One change of one notice, in one transaction: rule → notice saved → history → in-app notices → audit */
  async function mutate(req, id, op, body) {
    const sp = req.c2.sp;
    return store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      if (PERM_OF[op]) need(c, PERM_OF[op]);
      const all = await loadNotices(tx, sp);
      const n = findNotice(c, all, id);
      if (body.rev !== undefined && body.rev !== null && body.rev !== '' && Number(body.rev) !== n.rev) throw U.httpError(409, `This notice was changed by ${n.modified_by} on ${U.istText(n.modified_at)} IST after you opened it — open it again, then make your change`, { current_rev: n.rev });
      const docs = await loadDocs(tx, sp);
      const x = {
        all,
        _drafts: [],
        // a new version of a reply's draft text (kept in the notice's talk document; every version stays)
        draft: (r, txt, note) => {
          if (!txt || txt.length < 2) return [];
          r.draft_v = (r.draft_v || 0) + 1;
          r.draft_preview = txt.slice(0, 280);
          x._drafts.push({ rid: r.id, v: r.draft_v, text: txt, note });
          return [ch(`reply.${r.id}.draft`, `Reply #${r.no} draft`, 'general', r.draft_v > 1 ? `Version ${r.draft_v - 1}` : '', `Version ${r.draft_v} — ${note}`)];
        },
        hasDraftDoc: r => docs.docs.some(d => d.notice_id === n.id && d.link && d.link.kind === 'reply' && d.link.id === r.id),
      };
      const r = OPS[op](n, body, c, x);
      if (x._drafts.length) {
        const k = N.talkKey(sp, n.id);
        const talk = (await tx.get(k, null)) || N.EMPTY.talk();
        for (const d of x._drafts) talk.drafts[d.rid] = [...(talk.drafts[d.rid] || []), { v: d.v, text: d.text, note: d.note, by: c.actor.name, by_id: c.me, at: U.nowIso() }];
        tx.set(k, talk);
      }
      bump(n, c);
      tx.set(K(sp).notices, all);
      await addHist(tx, sp, n, c, r.action, r.changes, { note: r.note || '' });
      if (r.notify && r.notify.length) {
        const rem = (await tx.get(K(sp).rem, null)) || N.EMPTY.rem();
        for (const [ids, kind, label] of r.notify) notify(rem, c, n, ids, kind, label);
        tx.set(K(sp).rem, rem);
      }
      await audit(tx, req, { action: `nm_${r.action}`, object_type: 'notice', object_id: n.id, entity_id: n.entity_id, after: { notice_no: n.notice_no, changes: (r.changes || []).slice(0, 40) }, summary: `Notice Management: ${r.summary}` });
      return { n, r, c };
    });
  }
  async function detail(req, id, extra = {}) {
    const sp = req.c2.sp;
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, sp);
    const n = findNotice(c, all, id);
    const tasks = await loadTasks(store, sp);
    const docs = await loadDocs(store, sp);
    const x = N.derive(n, { settings: c.settings, today: c.today, tasks: tasks.tasks });
    const row = N.rowOf(n, x, namesOf(c));
    const closed = !!N.closedOn(n, null);
    const P = c.perm.perms;
    const writable = AC.canWrite(c.actor);
    return {
      notice: n, row, derived: { actions: x.actions, demand: Object.fromEntries(Object.entries(x.demand).map(([k, v]) => [k, typeof v === 'number' ? v / 100 : v])), demand_paise: x.demand, track: x.track, flags: x.flags, age_days: x.age_days },
      docs_count: docs.docs.filter(d => d.notice_id === n.id).length, tasks_open: tasks.tasks.filter(t => t.notice_id === n.id && t.status === 'open').length,
      people: Object.fromEntries([n.people.assigned_to, n.people.reviewer, n.people.approver, n.people.consultant_user_id, ...(n.people.supporting || [])].filter(Boolean).map(id2 => [id2, c.name(id2)])),
      can: { edit: writable && P.edit && !closed && !n.archived, assign: writable && P.assign && !n.archived, approve: writable && P.approve, upload: writable && P.upload && !n.archived, download: P.download, export: P.export,
        close: writable && (P.close || P.edit) && !closed && !n.archived, close_direct: writable && P.close, reopen: writable && P.reopen && closed && !n.archived, archive: writable && P.archive && closed, delete: writable && P.delete,
        comment: writable && !['internal_auditor', 'view_only'].includes(c.perm.role), record_payment: writable && P.edit && !n.archived },
      me: c.me, role: c.perm.role, ...extra,
    };
  }
  const send = (res, req, id, message, extra) => detail(req, id, { message, ...(extra || {}) }).then(d => res.json(d));

  // ── Meta ─────────────────────────────────────────────────────────────────────
  router.get('/nm/meta', G, wrap(async (req, res) => {
    await ensureDemo(req);
    const c = await ctxOf(store, req);
    const vis = S.visibleEntities(c.org, c.actor);
    const ids = new Set(vis.map(e => e.id));
    const pseudo = u => (u.demo ? { persona: u.id.slice(5), rights: {}, user_id: u.id } : { admin: u.user.role === 'admin', auditor: u.user.role !== 'admin' && !!(u.user.permissions && u.user.permissions.compliance_v2 && u.user.permissions.compliance_v2.sections && u.user.permissions.compliance_v2.sections.c2_auditor),
      rights: Object.fromEntries(AC.RIGHTS.map(r => [r, AC.rightsOf(u.user).includes(r)])), persona: null, user_id: u.id });
    const users = c.users.map(u => { const role = NM.roleOf(pseudo(u), c.settings, null); return { id: u.id, name: u.name, demo: !!u.demo, role, role_label: NM.ROLES[role], given: !!c.settings.roles.users[u.id] }; });
    res.json({
      today: c.today, fy: U.fyOf(c.today), demo: c.demo, me: c.me, my_name: c.actor.name, perm: c.perm, writable: AC.canWrite(c.actor), demo_as: c.demo ? DEMO_AS : null, acting_as: c.demo ? String(req.get('x-nm-as') || '') : '',
      settings: { ...c.settings, roles: { matrix: c.settings.roles.matrix, users: c.perm.settings_admin ? c.settings.roles.users : {} } },
      entities: vis.map(e => ({ id: e.id, legal_name: e.legal_name, short_code: e.short_code, pan: e.pan || '', cin: e.cin || e.llpin || '', inactive: e.status === 'inactive' })),
      registrations: c.org.registrations.filter(r => ids.has(r.entity_id)).map(r => ({ id: r.id, entity_id: r.entity_id, type: r.type, number: r.number, state: r.state || '', city: r.city || '', inactive: r.status === 'inactive' })),
      establishments: c.org.establishments.filter(b => ids.has(b.entity_id)).map(b => ({ id: b.id, entity_id: b.entity_id, name: b.name, state: b.state || '', city: b.city || '' })),
      users, states: V.STATES.map(s => ({ code: s.code, abbr: s.abbr, name: s.name })),
      constants: { modes: N.MODES, demand_flags: N.DEMAND_FLAGS, reply_types: N.REPLY_TYPES, reply_states: N.REPLY_STATES, submission_modes: N.SUBMISSION_MODES, ext_statuses: N.EXT_STATUSES, hearing_statuses: N.HEARING_STATUSES,
        hearing_modes: N.HEARING_MODES, order_types: N.ORDER_TYPES, appeal_statuses: N.APPEAL_STATUSES, stay_statuses: N.STAY_STATUSES, appeal_outcomes: N.APPEAL_OUTCOMES, payment_types: N.PAYMENT_TYPES, task_kinds: N.TASK_KINDS,
        extra_fields: N.EXTRA_FIELDS, exposure_fields: N.EXPOSURE_FIELDS, gst_cols: NM.GST_COLS, perms: NM.PERMS, perm_text: PERM_TEXT, roles: NM.ROLES, recipients: NM.RECIPIENTS, reminder_kinds: NM.REMINDER_KINDS,
        reports: NR.REPORTS, age: NR.AGE.map(a => a[2]), link_kinds: ND.LINK_KINDS, import_columns: IMPORT_COLS, allowed: ND.ALLOWED, max_upload_mb: maxMb(req), master_fields: NM.FIELDS, master_names: NM.MASTER_NAMES },
      integrations: { email: false, teams: false, ai: { configured: !!process.env.ANTHROPIC_API_KEY, built: false }, zoho_link: 'reference', onedrive: h.oneDrive ? await h.oneDrive(c.sp) : null },
    });
  }));

  // ── Register ─────────────────────────────────────────────────────────────────
  router.get('/nm/notices', G, wrap(async (req, res) => {
    await ensureDemo(req);
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, c.sp);
    const tasks = await loadTasks(store, c.sp);
    const rows = rowsOf(c, all.notices, tasks.tasks, null).sort((a, b) => String(b.received_date).localeCompare(String(a.received_date)) || String(b.notice_no).localeCompare(String(a.notice_no)));
    res.json({ rows, today: c.today });
  }));
  router.post('/nm/check', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, c.sp);
    const b = req.body || {};
    const dups = N.duplicatesOf(all.notices.filter(n => AC.canSeeEntity(c.actor, n.entity_id)), { entity_id: String(b.entity_id || ''), dept_id: String(b.dept_id || ''), reg_number: String(b.reg_number || ''), ref_no: String(b.ref_no || ''), din: String(b.din || '') }, String(b.id || ''));
    const entity = c.org.entities.find(e => e.id === String(b.entity_id || '') && AC.canSeeEntity(c.actor, e.id));
    const fy = U.isDate(b.received_date) ? U.fyOf(b.received_date) : U.fyOf(c.today);
    const preview = entity && b.dept_id ? N.nextNoticeNo({ notices: all.notices, counters: { ...(all.counters || {}) } }, c.settings, entity, String(b.dept_id), String(b.subdept_id || ''), fy) : '';
    res.json({ duplicates: dups, next_no: b.id ? '' : preview });
  }));
  router.get('/nm/notices/:id', G, wrap(async (req, res) => res.json(await detail(req, req.params.id))));
  router.get('/nm/notices/:id/history', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const list = (await store.read(N.histKey(c.sp, n.id), null)) || [];
    res.json({ notice_no: n.notice_no, entries: [...list].reverse(), assign_log: [...(n.assign_log || [])].reverse(), status_log: [...(n.status_log || [])].reverse(), lifecycle: n.lifecycle || [] });
  }));

  router.post('/nm/notices', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      need(c, 'create');
      const all = await loadNotices(tx, sp);
      const r = OPS.create(all, req.body || {}, c);
      tx.set(K(sp).notices, all);
      await addHist(tx, sp, r.n, c, 'created', r.changes);
      if (r.notify) { const rem = (await tx.get(K(sp).rem, null)) || N.EMPTY.rem(); for (const [ids, kind, label] of r.notify) notify(rem, c, r.n, ids, kind, label); tx.set(K(sp).rem, rem); }
      await audit(tx, req, { action: 'nm_created', object_type: 'notice', object_id: r.n.id, entity_id: r.n.entity_id, after: { notice_no: r.n.notice_no, ref_no: r.n.ref_no, dept: r.n.dept_id }, summary: `Notice Management: ${r.summary}` });
      return r;
    });
    if (h.noticeFolders) h.noticeFolders(sp, out.n.entity_id, req.c2.actor);
    send(res, req, out.n.id, `Notice ${out.n.notice_no} added`, { warnings: out.warnings });
  }));
  router.put('/nm/notices/:id', G, wrap(async (req, res) => {
    const out = await mutate(req, req.params.id, 'update', req.body || {});
    send(res, req, req.params.id, `Notice ${out.n.notice_no} saved (${out.r.changes.length} change${out.r.changes.length === 1 ? '' : 's'})`, { warnings: out.r.warnings });
  }));
  for (const op of ['assign', 'status', 'close', 'closure_decide', 'reopen', 'archive', 'exposure']) {
    router.post(`/nm/notices/:id/${op.replace('_', '-')}`, G, wrap(async (req, res) => {
      const out = await mutate(req, req.params.id, op, req.body || {});
      send(res, req, req.params.id, out.r.summary);
    }));
  }
  /** Permanent deletion — Administrator only, with the Notice ID typed again and a reason; the whole record is kept in the audit trail */
  router.post('/nm/notices/:id/delete', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      need(c, 'delete');
      const all = await loadNotices(tx, sp);
      const n = findNotice(c, all, req.params.id);
      const b = req.body || {};
      if (String(b.confirm_no || '').trim() !== n.notice_no) throw U.httpError(400, `Type the Notice ID (${n.notice_no}) to confirm`);
      const reason = N.tidy(b.reason).slice(0, 500);
      if (reason.length < 10) throw U.httpError(400, 'Give the reason for deleting (at least 10 characters)');
      all.notices = all.notices.filter(x => x.id !== n.id);
      tx.set(K(sp).notices, all);
      const tasks = await loadTasks(tx, sp);
      tasks.tasks = tasks.tasks.map(t => (t.notice_id === n.id && t.status === 'open' ? { ...t, status: 'cancelled', cancelled_reason: 'Notice deleted' } : t));
      tx.set(K(sp).tasks, tasks);
      await addHist(tx, sp, n, c, 'deleted', [], { note: reason });
      await audit(tx, req, { action: 'nm_deleted', object_type: 'notice', object_id: n.id, entity_id: n.entity_id, before: n, summary: `Notice Management: ${n.notice_no} DELETED permanently by ${c.actor.name} — ${reason} (the full record is kept in this audit entry; its documents stay in the vault)` });
      return n;
    });
    res.json({ deleted: out.notice_no, message: `${out.notice_no} deleted — the full record is kept in the audit trail` });
  }));

  // ── Proceedings ──────────────────────────────────────────────────────────────
  const sub = (path, op, key) => router.post(path, G, wrap(async (req, res) => {
    const body = { ...(req.body || {}), ...(key ? { [key]: req.params[key] } : {}), ...(req.params.action ? { action: req.params.action } : {}) };
    const out = await mutate(req, req.params.id, op, body);
    send(res, req, req.params.id, out.r.summary, { sub_id: out.r.sub ? out.r.sub.id : '' });
  }));
  sub('/nm/notices/:id/replies', 'reply_add');
  sub('/nm/notices/:id/replies/:rid', 'reply_edit', 'rid');
  sub('/nm/notices/:id/replies/:rid/do/:action', 'reply_action', 'rid');
  sub('/nm/notices/:id/extensions', 'ext_add');
  sub('/nm/notices/:id/extensions/:xid/decide', 'ext_decide', 'xid');
  sub('/nm/notices/:id/hearings', 'hearing_save');
  sub('/nm/notices/:id/hearings/:hid', 'hearing_save', 'hid');
  sub('/nm/notices/:id/orders', 'order_save');
  sub('/nm/notices/:id/orders/:oid', 'order_save', 'oid');
  sub('/nm/notices/:id/appeals', 'appeal_save');
  sub('/nm/notices/:id/appeals/:aid', 'appeal_save', 'aid');
  sub('/nm/notices/:id/payments', 'payment_add');
  sub('/nm/notices/:id/payments/:pid/reverse', 'payment_reverse', 'pid');
  sub('/nm/notices/:id/payments/:pid/adjust', 'payment_adjust', 'pid');
  router.get('/nm/notices/:id/replies/:rid/drafts', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const r = findSub(n.replies, req.params.rid, 'Reply');
    const talk = (await store.read(N.talkKey(c.sp, n.id), null)) || N.EMPTY.talk();
    res.json({ reply_no: r.no, versions: [...(talk.drafts[r.id] || [])].reverse() });
  }));

  // ── Internal discussion ──────────────────────────────────────────────────────
  const COMMENT_KINDS = { comment: 'Comment', instruction: 'Internal instruction', info_request: 'Request for information', consultant: 'Consultant discussion' };
  router.get('/nm/notices/:id/comments', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const talk = (await store.read(N.talkKey(c.sp, n.id), null)) || N.EMPTY.talk();
    const list = talk.comments.filter(x => !c.perm.consultant || x.kind === 'consultant' || x.by_id === c.me || (x.mentions || []).includes(c.me));
    res.json({ comments: [...list].reverse(), kinds: COMMENT_KINDS });
  }));
  router.post('/nm/notices/:id/comments', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor) || ['internal_auditor', 'view_only'].includes(c.perm.role)) throw U.httpError(403, 'Your role can read the discussion but not add to it');
      const all = await loadNotices(tx, sp);
      const n = findNotice(c, all, req.params.id);
      const b = req.body || {};
      const textv = N.long(b.text, 5000);
      if (textv.length < 2) throw U.httpError(400, 'Write the comment');
      const kind = COMMENT_KINDS[b.kind] ? b.kind : c.perm.consultant ? 'consultant' : 'comment';
      const mentions = [...new Set((Array.isArray(b.mentions) ? b.mentions : []).map(String).filter(id => c.userIds.includes(id)))].slice(0, 20);
      const talk = (await tx.get(N.talkKey(sp, n.id), null)) || N.EMPTY.talk();
      const cm = { id: U.uid('CM'), kind, text: textv, mentions, doc_ids: (Array.isArray(b.doc_ids) ? b.doc_ids : []).map(String).slice(0, 10), by: c.actor.name, by_id: c.me, at: U.nowIso() };
      talk.comments.push(cm);
      if (talk.comments.length > 5000) talk.comments = talk.comments.slice(-5000);
      tx.set(N.talkKey(sp, n.id), talk);
      if (mentions.length) { const rem = (await tx.get(K(sp).rem, null)) || N.EMPTY.rem(); notify(rem, c, n, mentions, 'mention', `${c.actor.name} mentioned you on ${n.notice_no}: "${textv.slice(0, 80)}"`); tx.set(K(sp).rem, rem); }
      await addHist(tx, sp, n, c, 'comment', [ch(`comment.${cm.id}`, COMMENT_KINDS[kind], 'general', '', textv.slice(0, 200))]);
      await audit(tx, req, { action: 'nm_comment', object_type: 'notice', object_id: n.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — ${COMMENT_KINDS[kind].toLowerCase()} added${mentions.length ? ` (mentions ${mentions.map(c.name).join(', ')})` : ''}` });
      return cm;
    });
    res.json({ comment: out });
  }));

  // ── Internal tasks ───────────────────────────────────────────────────────────
  router.get('/nm/tasks', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, c.sp);
    const vis = new Map(all.notices.filter(n => canSee(c, n)).map(n => [n.id, n]));
    const tasks = (await loadTasks(store, c.sp)).tasks.filter(t => vis.has(t.notice_id)).map(t => ({ ...t, notice_no: vis.get(t.notice_id).notice_no, company: namesOf(c).entity[vis.get(t.notice_id).entity_id], assignee_name: c.name(t.assignee), days: t.due_date ? U.daysBetween(c.today, t.due_date) : null }));
    res.json({ tasks: tasks.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'))), me: c.me });
  }));
  router.post('/nm/notices/:id/tasks', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor) || !(c.perm.perms.edit || c.perm.consultant)) throw U.httpError(403, 'Your role cannot add tasks');
      const all = await loadNotices(tx, sp);
      const n = findNotice(c, all, req.params.id);
      notClosed(n);
      const b = req.body || {};
      const errors = {};
      const R = N.reader(b, errors);
      const t = { id: U.uid('TK'), notice_id: n.id, kind: N.TASK_KINDS[b.kind] ? b.kind : 'task', title: R.text('title', 'Task', 200, { required: true, min: 3 }), details: N.long(b.details, 3000),
        assignee: String(b.assignee || ''), due_date: R.date('due_date', 'Deadline'), status: 'open', ...N.created(c.actor) };
      if (!c.userIds.includes(t.assignee)) errors.assignee = 'Choose who does it';
      N.fail(errors);
      const tasks = await loadTasks(tx, sp);
      tasks.tasks.push(t);
      tx.set(K(sp).tasks, tasks);
      const rem = (await tx.get(K(sp).rem, null)) || N.EMPTY.rem(); notify(rem, c, n, [t.assignee], 'task', `${N.TASK_KINDS[t.kind]} on ${n.notice_no}: ${t.title}${t.due_date ? ` (by ${N.dmy(t.due_date)})` : ''}`); tx.set(K(sp).rem, rem);
      await addHist(tx, sp, n, c, 'task', [ch(`task.${t.id}`, N.TASK_KINDS[t.kind], 'general', '', `${t.title} → ${c.name(t.assignee)}${t.due_date ? ` by ${N.dmy(t.due_date)}` : ''}`)]);
      await audit(tx, req, { action: 'nm_task_added', object_type: 'notice', object_id: n.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — ${N.TASK_KINDS[t.kind].toLowerCase()} "${t.title}" for ${c.name(t.assignee)}` });
      return t;
    });
    res.json({ task: out });
  }));
  router.post('/nm/tasks/:tid', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      const tasks = await loadTasks(tx, sp);
      const t = tasks.tasks.find(x => x.id === req.params.tid);
      const all = await loadNotices(tx, sp);
      if (!t) throw U.httpError(404, 'Task not found');
      const n = findNotice(c, all, t.notice_id);
      const b = req.body || {};
      if (!['done', 'open', 'cancelled'].includes(b.status)) throw U.httpError(400, 'Status is done, open or cancelled');
      if (t.assignee !== c.me && t.created_by_id !== c.me && !c.perm.perms.edit) throw U.httpError(403, 'Only the person it is for, its author or an editor can change this task');
      const from = t.status;
      Object.assign(t, { status: b.status, note: N.long(b.note, 1000), [`${b.status}_by`]: c.actor.name, [`${b.status}_at`]: U.nowIso() });
      tx.set(K(sp).tasks, tasks);
      await addHist(tx, sp, n, c, 'task', [ch(`task.${t.id}`, `${N.TASK_KINDS[t.kind]}: ${t.title}`, 'general', from, b.status)]);
      await audit(tx, req, { action: 'nm_task_changed', object_type: 'notice', object_id: n.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — task "${t.title}" ${from} → ${b.status}` });
      return t;
    });
    res.json({ task: out });
  }));
  /** Tasks & Approvals: replies waiting on me, closure requests I may decide, my open tasks */
  router.get('/nm/approvals', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, c.sp);
    const names = namesOf(c);
    const mine = c.perm.perms.approve || ['administrator', 'cfo'].includes(c.perm.role);
    const replies = [], closures = [];
    for (const n of all.notices.filter(x => canSee(c, x) && !x.archived)) {
      for (const r of n.replies.filter(x => x.state === 'in_review')) {
        const who = r.review_level === 2 ? n.people.approver : n.people.reviewer;
        replies.push({ notice_id: n.id, notice_no: n.notice_no, company: names.entity[n.entity_id], dept: names.dept[n.dept_id], reply_id: r.id, reply_no: r.no, type: r.type, level: r.review_level === 2 ? 'Final approval' : 'Review',
          waiting_on: who, waiting_on_name: c.name(who), prepared_name: r.prepared_name, since: r.submitted_review_at, due: r.against === 'notice' ? N.effectiveDue(n, 'notice', null) : N.effectiveDue(n, `reply:${r.id}`, null),
          mine: who === c.me, can_decide: mine && (who === c.me || ['administrator', 'cfo'].includes(c.perm.role)) && r.prepared_by !== c.me });
      }
      if (n.closure_request && n.closure_request.state === 'pending') closures.push({ notice_id: n.id, notice_no: n.notice_no, company: names.entity[n.entity_id], dept: names.dept[n.dept_id], ...n.closure_request,
        reason: NM.nameOf(c.settings.masters.closure_reasons, n.closure_request.reason_id), can_decide: c.perm.perms.close && n.closure_request.by_id !== c.me });
    }
    res.json({ replies: replies.sort((a, b) => String(a.due).localeCompare(String(b.due))), closures, me: c.me });
  }));

  // ── Dashboard, calendar events, reports ──────────────────────────────────────
  async function runRemindersFor(req, c) {
    const sp = c.sp;
    const all = await loadNotices(store, sp);
    const tasks = await loadTasks(store, sp);
    const items = all.notices.filter(n => !n.deleted && !n.archived && !N.closedOn(n, null)).map(n => ({ n, actions: N.pendingActions(n, { asOf: c.today, tasks: tasks.tasks }) }));
    const due = NR.dueReminders(items, c.settings, c.today);
    if (!due.length) return 0;
    return store.transaction(async tx => {
      const rem = (await tx.get(K(sp).rem, null)) || N.EMPTY.rem();
      const added = NR.runReminders(rem, due, { settings: c.settings, today: c.today, demo: c.demo, userName: c.name });
      if (added) { tx.set(K(sp).rem, rem); await audit(tx, req, { action: 'nm_reminders', object_type: 'notice', object_id: 'reminders', summary: `Notice Management: ${added} reminder entr${added === 1 ? 'y' : 'ies'} recorded for ${c.today} (in-app; email / Teams are not connected — nothing sent)` }); }
      return added;
    });
  }
  router.get('/nm/dashboard', G, wrap(async (req, res) => {
    await ensureDemo(req);
    const c = await ctxOf(store, req);
    await runRemindersFor(req, c).catch(e => console.error('[compliance2] notice reminders:', e.message));
    const all = await loadNotices(store, c.sp);
    const tasks = await loadTasks(store, c.sp);
    const f = NR.parseFilters(req.query);
    const rows = NR.applyFilters(rowsOf(c, all.notices, tasks.tasks, null), f);
    res.json({ ...NR.dashboard(rows, { today: c.today, notices: all.notices }), count: rows.length, filtered: NR.isFiltered(f), today: c.today });
  }));
  router.get('/nm/events', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const from = U.isDate(req.query.from) ? req.query.from : U.addDays(c.today, -120), to = U.isDate(req.query.to) ? req.query.to : U.addDays(c.today, 240);
    const all = await loadNotices(store, c.sp);
    const tasks = await loadTasks(store, c.sp);
    const names = namesOf(c);
    const events = [];
    for (const n of all.notices.filter(x => canSee(c, x) && !x.archived)) {
      const base = { notice_id: n.id, notice_no: n.notice_no, company: names.entity[n.entity_id], dept: names.dept[n.dept_id], dept_id: n.dept_id, entity_id: n.entity_id, assigned_to: n.people.assigned_to, assigned_name: c.name(n.people.assigned_to) };
      const closed = !!N.closedOn(n, null);
      for (const a of N.pendingActions(n, { asOf: c.today, tasks: tasks.tasks })) if (a.due >= from && a.due <= to) events.push({ ...base, id: `${n.id}|${a.key}`, date: a.due, kind: a.kind, label: a.label, urgency: a.urgency, days: a.days, done: false });
      for (const hh of n.hearings.filter(x => x.status !== 'Scheduled' && x.date >= from && x.date <= to)) events.push({ ...base, id: `${n.id}|h|${hh.id}`, date: hh.date, kind: 'hearing', label: `Hearing #${hh.no} — ${hh.status}`, urgency: closed ? 'closed' : 'done', done: true });
      for (const r of n.replies.filter(x => x.state === 'submitted' && x.submitted_date >= from && x.submitted_date <= to)) events.push({ ...base, id: `${n.id}|r|${r.id}`, date: r.submitted_date, kind: 'reply', label: `Reply #${r.no} submitted`, urgency: closed ? 'closed' : 'done', done: true });
      if (closed && n.closure && n.closure.date >= from && n.closure.date <= to) events.push({ ...base, id: `${n.id}|closed`, date: n.closure.date, kind: 'closed', label: 'Notice closed', urgency: 'closed', done: true });
    }
    res.json({ events: events.sort((a, b) => a.date.localeCompare(b.date)), from, to, today: c.today });
  }));
  router.get('/nm/reports/:key', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    if (!NR.REPORTS.some(r => r[0] === req.params.key)) throw U.httpError(404, 'Unknown report');
    const all = await loadNotices(store, c.sp);
    const tasks = await loadTasks(store, c.sp);
    const fy = U.fyOf(c.today);
    const from = U.isDate(req.query.from) ? req.query.from : U.fyBounds(fy).start;
    const to = U.isDate(req.query.to) ? req.query.to : c.today;
    if (from > to) throw U.httpError(400, 'The period starts after it ends');
    // reports look back in time: an archived notice still counts in the periods it was open (unless the user leaves archived ones out)
    const f = { ...NR.parseFilters({ archived: 'include', ...req.query }), from: '', to: '' };
    const visible = all.notices.filter(n => canSee(c, n));
    const todayRows = NR.applyFilters(rowsOf(c, visible, tasks.tasks, null), f);
    const ids = new Set(todayRows.map(r => r.id));
    const ctx = { notices: visible.filter(n => ids.has(n.id)), settings: c.settings, tasks: tasks.tasks, names: namesOf(c), today: c.today, from, to, basis: req.query.basis === 'cumulative' ? 'cumulative' : 'period',
      rowsOn: d => NR.applyFilters(rowsOf(c, visible.filter(n => ids.has(n.id)), tasks.tasks, d), { ...f, statuses: d < c.today ? [] : f.statuses }).filter(r => r.flags.exists),
      filteredNotices: () => visible.filter(n => ids.has(n.id)) };
    res.json(NR.report(req.params.key, ctx));
  }));

  // ── Notifications and reminder history ──────────────────────────────────────
  router.get('/nm/notifications', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    await runRemindersFor(req, c).catch(e => console.error('[compliance2] notice reminders:', e.message));
    const rem = (await store.read(K(c.sp).rem, null)) || N.EMPTY.rem();
    const read = (rem.reads || {})[c.me] || '';
    const mine = rem.log.filter(x => x.recipient_id === c.me && x.channel === 'in_app').slice(-200).reverse();
    res.json({ items: mine.slice(0, 80).map(x => ({ ...x, unread: x.at > read })), unread: mine.filter(x => x.at > read).length });
  }));
  router.post('/nm/notifications/read', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    await store.transaction(async tx => { const rem = (await tx.get(K(c.sp).rem, null)) || N.EMPTY.rem(); rem.reads = { ...(rem.reads || {}), [c.me]: U.nowIso() }; tx.set(K(c.sp).rem, rem); });
    res.json({ ok: true });
  }));
  router.get('/nm/reminders', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const rem = (await store.read(K(c.sp).rem, null)) || N.EMPTY.rem();
    const all = await loadNotices(store, c.sp);
    const vis = new Set(all.notices.filter(n => canSee(c, n)).map(n => n.id));
    const wide = ['administrator', 'cfo', 'finance_manager', 'internal_auditor'].includes(c.perm.role);
    const list = rem.log.filter(x => vis.has(x.notice_id) && (wide || x.recipient_id === c.me)).slice(-2000).reverse();
    res.json({ items: list, all_people: wide });
  }));

  // ── Documents ───────────────────────────────────────────────────────────────
  async function docsContext(sp) {
    const docs = await loadDocs(store, sp);
    const { files } = await S.load(store, sp, ['files']);
    const od = h.oneDrive ? await h.oneDrive(sp) : null;
    return { docs, filesById: new Map(files.files.map(f => [f.id, f])), od };
  }
  const docVisible = (c, d) => !c.perm.consultant || d.share_consultant || d.created_by_id === c.me;
  router.get('/nm/notices/:id/documents', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const x = await docsContext(c.sp);
    const list = x.docs.docs.filter(d => d.notice_id === n.id && docVisible(c, d)).map(d => ND.view(d, { ...x, settings: c.settings })).sort((a, b) => a.folder.localeCompare(b.folder) || String(b.current.at).localeCompare(String(a.current.at)));
    res.json({ documents: list, categories: NM.active(c.settings.masters.doc_categories).map(cat => ({ id: cat.id, name: cat.name, folder: ND.categoryFolder(c.settings, cat.id) })), folder_path: ND.chainOf(c.settings, n, null).map(f => f.name).join(' / '),
      onedrive: x.od, can_upload: AC.canWrite(c.actor) && c.perm.perms.upload && !n.archived, can_download: c.perm.perms.download, can_share: AC.canWrite(c.actor) && c.perm.perms.edit, max_upload_mb: maxMb(req), allowed: ND.ALLOWED });
  }));
  /** Upload (one file per request; the page sends several one after another) */
  router.post('/nm/notices/:id/documents', G, upload.single('file'), wrap(async (req, res) => {
    const sp = req.c2.sp;
    const c0 = await ctxOf(store, req);
    need(c0, 'upload');
    if (!AC.canWrite(c0.actor)) throw U.httpError(403, 'Read-only access');
    const meta = ND.cleanMeta(req.body || {}, c0.settings);
    findNotice(c0, await loadNotices(store, sp), req.params.id);
    const prepared = await DOC.prepare(sp, req.file, { maxMb: maxMb(req), allowDoc: true, only: ND.ALLOWED });
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      const all = await loadNotices(tx, sp);
      const n = findNotice(c, all, req.params.id);
      if (n.archived) throw U.httpError(400, 'This notice is archived');
      const docs = await loadDocs(tx, sp);
      const dup = docs.docs.find(d => d.notice_id === n.id && d.versions.some(v => v.sha256 === prepared.sha));
      if (dup) throw U.httpError(409, `This file is already saved on this notice: "${dup.name}" (${NM.nameOf(c.settings.masters.doc_categories, dup.category)}) — it is not stored twice`);
      const { files } = await S.load(tx, sp, ['files']);
      const f = AT.add(files, { prepared, entity_id: n.entity_id, kind: ND.KIND, actor: c.actor, sample: c.demo, separate: true });
      const d = ND.addDoc(docs, { n, meta, file: f, actor: c.actor, consultant: c.perm.consultant });
      AT.addLink(f, { module: ND.MODULE, id: `${d.id}@1` });
      S.set(tx, sp, 'files', files);
      tx.set(K(sp).docs, docs);
      const cat = NM.nameOf(c.settings.masters.doc_categories, d.category);
      await addHist(tx, sp, n, c, 'document', [ch(`doc.${d.id}`, `Document · ${cat}`, 'document', '', `"${d.name}" ${ND.vLabel(1)} (${prepared.original_name})`)]);
      await audit(tx, req, { action: 'nm_document_uploaded', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} › ${cat}: "${d.name}" — file "${prepared.original_name}" (sha256 ${prepared.sha.slice(0, 12)}…, scan ${prepared.scan.status})` });
      return { d, f };
    });
    if (h.autoCopyFiles) h.autoCopyFiles(sp, [out.f.id]);
    res.json({ document_id: out.d.id, message: `"${out.d.name}" uploaded` });
  }));
  router.post('/nm/notices/:id/documents/:docId/version', G, upload.single('file'), wrap(async (req, res) => {
    const sp = req.c2.sp;
    const c0 = await ctxOf(store, req);
    need(c0, 'upload');
    if (!AC.canWrite(c0.actor)) throw U.httpError(403, 'Read-only access');
    const remarks = String((req.body && req.body.remarks) || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 500);
    const prepared = await DOC.prepare(sp, req.file, { maxMb: maxMb(req), allowDoc: true, only: ND.ALLOWED });
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      const n = findNotice(c, await loadNotices(tx, sp), req.params.id);
      const docs = await loadDocs(tx, sp);
      const d = docs.docs.find(x => x.id === req.params.docId && x.notice_id === n.id && docVisible(c, x));
      if (!d) throw U.httpError(404, 'Document not found');
      if (docs.docs.some(x => x.notice_id === n.id && x.id !== d.id && x.versions.some(v => v.sha256 === prepared.sha))) throw U.httpError(409, 'This file is already saved on this notice as another document');
      const { files } = await S.load(tx, sp, ['files']);
      const f = AT.add(files, { prepared, entity_id: n.entity_id, kind: ND.KIND, actor: c.actor, sample: c.demo, separate: true });
      const v = ND.addVersion(d, { file: f, actor: c.actor, remarks });
      AT.addLink(f, { module: ND.MODULE, id: `${d.id}@${v.v}` });
      S.set(tx, sp, 'files', files);
      tx.set(K(sp).docs, docs);
      await addHist(tx, sp, n, c, 'document', [ch(`doc.${d.id}`, `Document "${d.name}"`, 'document', ND.vLabel(v.v - 1), `${ND.vLabel(v.v)} (${prepared.original_name})`)], { note: remarks });
      await audit(tx, req, { action: 'nm_document_version', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — "${d.name}" ${ND.vLabel(v.v)} uploaded (earlier versions kept)` });
      return { d, f, v };
    });
    if (h.autoCopyFiles) h.autoCopyFiles(sp, [out.f.id]);
    res.json({ message: `"${out.d.name}" ${ND.vLabel(out.v.v)} uploaded — earlier versions kept` });
  }));
  /** Files already kept in this module for the notice's company (evidence vault, loans, documents …) — to link instead of uploading again */
  router.get('/nm/notices/:id/linkable', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const { files } = await S.load(store, c.sp, ['files']);
    const docs = await loadDocs(store, c.sp);
    const here = new Set(docs.docs.filter(d => d.notice_id === n.id).flatMap(d => d.versions.map(v => v.file_id)));
    res.json({ files: files.files.filter(f => f.entity_id === n.entity_id && !here.has(f.id) && (!c.demo ? !f.sample : true) && (f.scan && f.scan.status) !== 'infected')
      .map(f => ({ id: f.id, name: f.original_name, kind: AT.KINDS[f.kind] || f.kind, at: f.at, size: f.size, uploaded_by: f.uploaded_by })).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500) });
  }));
  router.post('/nm/notices/:id/documents/link', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      need(c, 'upload');
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      const n = findNotice(c, await loadNotices(tx, sp), req.params.id);
      const meta = ND.cleanMeta(req.body || {}, c.settings);
      const { files } = await S.load(tx, sp, ['files']);
      const f = files.files.find(x => x.id === String((req.body || {}).file_id || '') && x.entity_id === n.entity_id);
      if (!f) throw U.httpError(404, 'That file is not one of this company\'s files');
      const docs = await loadDocs(tx, sp);
      if (docs.docs.some(d => d.notice_id === n.id && d.versions.some(v => v.file_id === f.id))) throw U.httpError(409, 'This file is already on this notice');
      const d = ND.addDoc(docs, { n, meta: { ...meta, name: meta.name || f.original_name }, file: f, actor: c.actor, source: 'linked', consultant: c.perm.consultant });
      AT.addLink(f, { module: ND.MODULE, id: `${d.id}@1` });
      S.set(tx, sp, 'files', files);
      tx.set(K(sp).docs, docs);
      await addHist(tx, sp, n, c, 'document', [ch(`doc.${d.id}`, `Document · ${NM.nameOf(c.settings.masters.doc_categories, d.category)}`, 'document', '', `"${d.name}" linked (existing file, not stored twice)`)]);
      await audit(tx, req, { action: 'nm_document_linked', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — existing file "${f.original_name}" linked as "${d.name}"` });
      return d;
    });
    res.json({ document_id: out.id, message: `"${out.name}" linked to the notice` });
  }));
  router.post('/nm/notices/:id/documents/:docId/share', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      need(c, 'edit');
      const n = findNotice(c, await loadNotices(tx, sp), req.params.id);
      const docs = await loadDocs(tx, sp);
      const d = docs.docs.find(x => x.id === req.params.docId && x.notice_id === n.id);
      if (!d) throw U.httpError(404, 'Document not found');
      d.share_consultant = req.body && req.body.share === true;
      d.history.push({ at: U.nowIso(), by: c.actor.name, action: d.share_consultant ? 'shared with the consultant' : 'no longer shared with the consultant', note: '' });
      tx.set(K(sp).docs, docs);
      await audit(tx, req, { action: 'nm_document_shared', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — "${d.name}" ${d.share_consultant ? 'shared with' : 'hidden from'} the external consultant` });
    });
    res.json({ ok: true });
  }));
  async function docVersion(req, c, n) {
    const docs = await loadDocs(store, c.sp);
    const d = docs.docs.find(x => x.id === req.params.docId && x.notice_id === n.id && docVisible(c, x));
    if (!d) throw U.httpError(404, 'Document not found');
    const want = Number(req.params.v || (req.body && req.body.v) || d.versions.length);
    const v = d.versions.find(x => x.v === want);
    if (!v) throw U.httpError(404, 'Version not found');
    if (v.scan === 'infected') throw U.httpError(403, 'This file failed the malware scan');
    return { d, v };
  }
  router.post('/nm/notices/:id/documents/:docId/link-url', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    need(c, 'download');
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const { d, v } = await docVersion(req, c, n);
    const ttl = Math.min(600, Math.max(30, Number(req.c2.settings.link_ttl_seconds) || 120));
    const token = DOC.signLink({ space: c.sp, doc_id: `F:${v.file_id}`, v: 0, user_id: req.c2.actor.user_id }, ttl * 1000);
    await store.transaction(tx => audit(tx, req, { action: 'nm_document_link_issued', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — download link for "${d.name}" ${ND.vLabel(v.v)} (valid ${ttl} s)` }));
    res.json({ url: `/api/compliance2/dl/${token}`, expires_in: ttl });
  }));
  router.get('/nm/notices/:id/documents/:docId/v/:v/inline', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    need(c, 'download');
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const { d, v } = await docVersion(req, c, n);
    const type = ND.fileType(v);
    if (!['pdf', 'png', 'jpeg'].includes(type)) throw U.httpError(415, 'Only PDF and pictures can be previewed — download the file instead');
    const buf = await BL.read(c.sp, v.sha256);
    if (!buf) throw U.httpError(404, 'The stored file is missing — restore it from the backup');
    if (PT.firstPart(req)) await store.transaction(tx => audit(tx, req, { action: 'nm_document_viewed', object_type: 'nm_doc', object_id: d.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — "${d.name}" ${ND.vLabel(v.v)} previewed` }));
    res.setHeader('Content-Type', { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' }[type]);
    res.setHeader('Content-Disposition', `inline; filename="${EXP.safeName(v.original_name).replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox");
    PT.send(req, res, buf);
  }));
  /** Every current document of a notice as one ZIP, in its folders (streamed) */
  router.get('/nm/notices/:id/documents.zip', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    need(c, 'download');
    const n = findNotice(c, await loadNotices(store, c.sp), req.params.id);
    const docs = (await loadDocs(store, c.sp)).docs.filter(d => d.notice_id === n.id && docVisible(c, d));
    if (!docs.length) throw U.httpError(404, 'This notice has no documents yet');
    await store.transaction(tx => audit(tx, req, { action: 'nm_documents_zip', object_type: 'notice', object_id: n.id, entity_id: n.entity_id, summary: `Notice Management: ${n.notice_no} — all ${docs.length} document(s) downloaded as ZIP` }));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${ND.noticeFolder(n)}_documents.zip"`);
    res.setHeader('Cache-Control', 'private, no-store');
    const z = EXP.zipWriter();
    const used = new Set();
    for (const d of docs) {
      const v = d.versions[d.versions.length - 1];
      if (v.scan === 'infected') continue;
      const buf = await BL.read(c.sp, v.sha256);
      if (!buf) continue;
      const extn = (String(v.original_name).match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0];
      let name = `${ND.categoryFolder(c.settings, d.category)}/${EXP.safeName(d.name).replace(/\.[A-Za-z0-9]{1,6}$/, '')}${extn}`;
      for (let i = 2; used.has(name); i++) name = name.replace(/(\.[A-Za-z0-9]{1,6})?$/, ` (${i})$1`);
      used.add(name);
      res.write(z.entry(name, buf));
    }
    res.end(z.finish());
  }));
  /** Document Repository: every document of the notices the user may see */
  router.get('/nm/documents', G, wrap(async (req, res) => {
    const c = await ctxOf(store, req);
    const all = await loadNotices(store, c.sp);
    const vis = new Map(all.notices.filter(n => canSee(c, n)).map(n => [n.id, n]));
    const x = await docsContext(c.sp);
    const names = namesOf(c);
    const list = x.docs.docs.filter(d => vis.has(d.notice_id) && docVisible(c, d)).map(d => { const n = vis.get(d.notice_id); return { ...ND.view(d, { ...x, settings: c.settings }), company: names.entity[n.entity_id], dept: names.dept[n.dept_id], dept_id: n.dept_id, fy: ND.noticeFy(n), entity_id: n.entity_id }; })
      .sort((a, b) => String(b.current.at).localeCompare(String(a.current.at)));
    res.json({ documents: list, onedrive: x.od, categories: NM.active(c.settings.masters.doc_categories).map(cat => ({ id: cat.id, name: cat.name })), can_download: c.perm.perms.download });
  }));

  // ── Excel import ────────────────────────────────────────────────────────────
  const findBy = (list, v, ...keys) => { const t = N.tidy(v).toLowerCase(); if (!t) return null; return list.find(x => keys.some(k => N.tidy(x[k]).toLowerCase() === t)) || null; };
  function fromTemplate(row, c) {
    const errors = {};
    const ents = S.visibleEntities(c.org, c.actor);
    const e = findBy(ents, row.company, 'short_code', 'legal_name');
    if (!e) errors.company = `Company "${row.company || ''}" not found (use its short code)`;
    const d = findBy(c.settings.masters.departments, row.dept, 'name', 'code', 'id');
    if (!d) errors.dept = `Department "${row.dept || ''}" not found`;
    const sd = d ? findBy(c.settings.masters.subdepts.filter(s => s.dept === d.id), row.subdept, 'name', 'code') : null;
    if (row.subdept && !sd) errors.subdept = `Sub-Department "${row.subdept}" not found`;
    const t = d ? findBy(c.settings.masters.notice_types.filter(x => x.dept === d.id), row.type, 'name', 'form_no') : null;
    if (d && !t) errors.type = `Notice Type "${row.type || ''}" is not one of ${d.name}'s types`;
    const userOf = v => { if (!N.tidy(v)) return ''; const u = c.users.find(x => [x.name, x.username, x.id].some(k => N.tidy(k).toLowerCase() === N.tidy(v).toLowerCase())); if (!u) errors[`user:${v}`] = `User "${v}" not found`; return u ? u.id : ''; };
    const reg = e && d ? N.regOptions(c.org, e, c.settings, d.id, sd ? sd.id : '').options.find(o => N.norm(o.number) === N.norm(row.reg_number)) : null;
    const st = N.tidy(row.state) ? (V.stateOf(row.state) || V.STATES.find(s => s.name.toLowerCase() === N.tidy(row.state).toLowerCase())) : null;
    if (N.tidy(row.state) && !st) errors.state = `State "${row.state}" not found`;
    const ym = v => { const m = /^(\d{1,2})[/-](\d{4})$/.exec(N.tidy(v)); return m ? `${m[2]}-${m[1].padStart(2, '0')}` : N.tidy(v); };
    const fys = String(row.fys || '').split(/[,;]/).map(s => s.replace(/^\s*FY\s*/i, '').trim()).filter(Boolean);
    const flag = { yes: 'yes', no: 'no', 'not yet quantified': 'unquantified', unquantified: 'unquantified' }[N.tidy(row.demand_flag).toLowerCase()] || '';
    const gst = d && d.demand_format === 'gst';
    const split = /cgst/i.test(String(row.gst_split || '')) ? 'cs' : 'i';
    const amount = v => { const p = N.tidy(v) ? LN.toPaise(v) : 0; if (p === undefined) { errors.amount = `"${v}" is not an amount`; return 0; } return p || 0; };
    const heads = [['tax', 'principal', row.d_tax], ['interest', 'interest', row.d_interest], ['penalty', 'penalty', row.d_penalty], ['late_fee', 'late_fee', row.d_late_fee], [null, 'damages', row.d_damages], ['other', 'other', row.d_other]];
    const lines = [];
    for (const [g, o, v] of heads) {
      const p = amount(v);
      if (!p) continue;
      if (gst) {
        if (!g) { errors.d_damages = 'Damages are not a GST head'; continue; }
        const half = Math.floor(p / 2);
        lines.push(split === 'cs' ? { head: `gst_${g}`, igst: 0, cgst: (p - half) / 100, sgst: half / 100, cess: 0 } : { head: `gst_${g}`, igst: p / 100, cgst: 0, sgst: 0, cess: 0 });
      } else lines.push({ head: `oth_${o}`, amount: p / 100 });
    }
    const body = {
      entity_id: e ? e.id : '', dept_id: d ? d.id : '', subdept_id: sd ? sd.id : '', reg_id: reg ? reg.id : '', reg_number: reg ? '' : N.tidy(row.reg_number), state: st ? st.abbr : '', branch: N.tidy(row.branch),
      fys, ays: String(row.ays || '').split(/[,;]/).map(s => s.replace(/^\s*AY\s*/i, '').trim()).filter(Boolean), period_from: N.tidy(row.period_from) ? ym(row.period_from) : '', period_to: N.tidy(row.period_to) ? ym(row.period_to) : '',
      ref_no: row.ref_no, din: row.din, arn: row.arn, type_id: t ? t.id : '', form_no: row.form_no, act_id: (findBy(c.settings.masters.acts, row.act, 'name') || {}).id || '', act: row.act, section: row.section, subject: row.subject, description: row.description,
      authority: row.authority, officer_designation: row.officer_designation, jurisdiction: row.jurisdiction, officer_email: row.officer_email, officer_phone: row.officer_phone, issue_date: row.issue_date, received_date: row.received_date,
      reply_due: row.reply_due, internal_target: row.internal_target, mode: (N.MODES.find(m => m.toLowerCase() === N.tidy(row.mode).toLowerCase()) || N.tidy(row.mode)), priority_id: (findBy(c.settings.masters.priorities, row.priority, 'name', 'id') || {}).id || '',
      risk_id: (findBy(c.settings.masters.risks, row.risk, 'name', 'id') || {}).id || '', remarks: row.remarks, demand_flag: flag, demand: { lines },
      people: { assigned_to: userOf(row.assigned_to), reviewer: userOf(row.reviewer), approver: userOf(row.approver), supporting: [], consultant_yes: false },
    };
    if (!body.priority_id && N.tidy(row.priority)) errors.priority = `Priority "${row.priority}" not found`;
    return { body, errors };
  }
  router.post('/nm/import', G, wrap(async (req, res) => {
    const sp = req.c2.sp;
    const b = req.body || {};
    if (!Array.isArray(b.rows) || !b.rows.length) throw U.httpError(400, 'No rows to import');
    if (b.rows.length > 1000) throw U.httpError(400, 'At most 1,000 rows at a time');
    const out = await store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      need(c, 'create');
      const all = await loadNotices(tx, sp);
      const results = [];
      for (let i = 0; i < b.rows.length; i++) {
        const row = b.rows[i] || {};
        const { body, errors } = fromTemplate(row, c);
        const r = { row: i + 2, ref_no: N.tidy(row.ref_no), company: N.tidy(row.company), ok: false, errors: Object.values(errors), warnings: [], duplicates: [], notice_no: '' };
        if (!r.errors.length) {
          try {
            const made = OPS.create(all, { ...body, confirm_duplicate: !!b.import_duplicates, duplicate_reason: b.import_duplicates ? `Imported from Excel although it may be a duplicate (${N.tidy(b.duplicate_reason) || 'bulk import'})` : '' }, c);
            r.ok = true; r.notice_no = made.n.notice_no; r.warnings = made.warnings; r.id = made.n.id;
            if (b.commit) await addHist(tx, sp, made.n, c, 'created', made.changes, { note: 'Imported from Excel' });
          } catch (e) { r.errors = e.errors ? Object.values(e.errors) : [e.message]; r.duplicates = e.duplicates || []; }
        }
        results.push(r);
      }
      const ok = results.filter(r => r.ok);
      if (b.commit && ok.length) {
        tx.set(K(sp).notices, all);
        await audit(tx, req, { action: 'nm_imported', object_type: 'notice', object_id: 'import', summary: `Notice Management: ${ok.length} notice(s) imported from Excel (${ok.map(r => r.notice_no).join(', ').slice(0, 1500)}); ${results.length - ok.length} row(s) not imported` });
      }
      return { results: b.commit ? results : results.map(r => ({ ...r, notice_no: r.ok ? '(given on import)' : '' })), committed: !!b.commit, ok: ok.length, failed: results.length - ok.length };
    });
    if (out.committed && out.ok && h.noticeFolders) h.noticeFolders(sp, null, req.c2.actor);
    res.json(out);
  }));

  // ── Settings ────────────────────────────────────────────────────────────────
  async function saveSettings(req, fn, summary) {
    const sp = req.c2.sp;
    return store.transaction(async tx => {
      const c = await ctxOf(tx, req);
      if (!AC.canWrite(c.actor)) throw U.httpError(403, 'Read-only access');
      const s = U.clone(c.settings);
      const what = fn(s, c);
      tx.set(K(sp).settings, s);
      await audit(tx, req, { action: 'nm_settings', object_type: 'nm_settings', object_id: what.object || 'settings', after: what.after || null, summary: `Notice Management → Settings: ${summary(what)}` });
      return what;
    });
  }
  const mustAdmin = c => { if (!c.perm.settings_admin) throw U.httpError(403, 'Only a Notice Management Administrator can change this setting'); };
  router.put('/nm/settings/master/:name', G, wrap(async (req, res) => {
    const name = req.params.name;
    const out = await saveSettings(req, (s, c) => {
      if (name === 'consultants' ? !(c.perm.settings_admin || c.perm.perms.assign) : !c.perm.settings_admin) throw U.httpError(403, name === 'consultants' ? 'Adding consultants needs the Assign permission' : 'Only a Notice Management Administrator can change masters');
      const r = NM.editMaster(name, s.masters[name], (req.body || {}).records, c.actor);
      s.masters[name] = r.list;
      return { object: name, after: r.changes, changes: r.changes };
    }, w => `${name} — ${w.changes.length ? w.changes.map(x => `${x.name} ${x.what}`).join('; ').slice(0, 1500) : 'no change'}`);
    res.json({ changes: out.changes, message: out.changes.length ? `${out.changes.length} change(s) saved` : 'Nothing changed' });
  }));
  router.put('/nm/settings/config', G, wrap(async (req, res) => {
    const b = req.body || {};
    const out = await saveSettings(req, (s, c) => {
      mustAdmin(c);
      const done = [];
      if (b.approval) {
        const p = LN.toPaise(b.approval.final_from);
        if (p === undefined) throw U.httpError(400, 'The final-approval threshold must be an amount');
        s.approval = { final_from_paise: p || 0, final_when_named: b.approval.final_when_named !== false, separation: b.approval.separation !== false };
        done.push('approval hierarchy');
      }
      if (b.reminders) {
        const r = b.reminders;
        const tok = l => (Array.isArray(l) ? l.filter(t => NM.RECIPIENTS[t]) : []);
        const out2 = { channels: { in_app: r.channels ? r.channels.in_app !== false : true, email: !!(r.channels && r.channels.email), teams: !!(r.channels && r.channels.teams) } };
        for (const k of Object.keys(NM.REMINDER_KINDS)) {
          const x = r[k] || {};
          const schedule = (Array.isArray(x.schedule) ? x.schedule : []).map(sv => ({ days: Number(sv.days), to: tok(sv.to) })).filter(sv => Number.isInteger(sv.days) && sv.days >= 0 && sv.days <= 365 && sv.to.length);
          const af = x.after || {};
          out2[k] = { enabled: x.enabled !== false, schedule: [...new Map(schedule.map(sv => [sv.days, sv])).values()].sort((a, b2) => b2.days - a.days),
            after: { enabled: af.enabled !== false, every_days: Math.min(30, Math.max(1, Number(af.every_days) || 1)), max_days: Math.min(365, Math.max(1, Number(af.max_days) || 30)), to: tok(af.to) } };
        }
        s.reminders = out2;
        done.push('reminder configuration');
      }
      if (b.escalation) {
        const ok = l => (Array.isArray(l) ? l.map(String).filter(id => c.userIds.includes(id)) : []);
        const by = {};
        for (const [eid, v] of Object.entries(b.escalation.by_company || {})) if (c.org.entities.some(e => e.id === eid)) by[eid] = { finance_head: ok(v && v.finance_head), cfo: ok(v && v.cfo) };
        s.escalation = { finance_head: ok(b.escalation.finance_head), cfo: ok(b.escalation.cfo), by_company: by };
        done.push('escalation matrix');
      }
      if (b.numbering) {
        const pat = N.tidy(b.numbering.pattern);
        if (!pat.includes('{SEQ}') || !pat.includes('{CO}') || !pat.includes('{DEPT}') || !pat.includes('{FY}')) throw U.httpError(400, 'The Notice ID pattern must contain {CO}, {DEPT}, {FY} and {SEQ}');
        if (/[^A-Za-z0-9{}/\-_.]/.test(pat)) throw U.httpError(400, 'The pattern may hold letters, numbers, / - _ . and the {…} parts only');
        s.numbering = { pattern: pat, pad: Math.min(6, Math.max(2, Number(b.numbering.pad) || 3)), other_code: b.numbering.other_code === 'dept' ? 'dept' : 'sub' };
        done.push('notice numbering (existing Notice IDs never change)');
      }
      if (!done.length) throw U.httpError(400, 'Nothing to save');
      return { object: 'config', done };
    }, w => `${w.done.join(', ')} changed`);
    res.json({ message: `Saved: ${out.done.join(', ')}` });
  }));
  router.put('/nm/settings/roles', G, wrap(async (req, res) => {
    const b = req.body || {};
    const out = await saveSettings(req, (s, c) => {
      mustAdmin(c);
      const done = [];
      if (b.matrix) { s.roles.matrix = NM.cleanMatrix(b.matrix); done.push('role permissions'); }
      if (b.users) {
        const users = {};
        for (const [id, role] of Object.entries(b.users)) if (c.userIds.includes(id) && NM.ROLES[role]) users[id] = role;
        if (c.me && s.roles.users[c.me] === 'administrator' && users[c.me] !== 'administrator' && !c.actor.admin) throw U.httpError(400, 'You cannot take the Administrator role away from yourself');
        s.roles.users = users;
        done.push('user roles');
      }
      if (!done.length) throw U.httpError(400, 'Nothing to save');
      return { object: 'roles', done, after: { users: s.roles.users, matrix: s.roles.matrix } };
    }, w => `${w.done.join(', ')} changed`);
    res.json({ message: `Saved: ${out.done.join(', ')}` });
  }));

  // ── AI (Phase 4 — not built yet) ────────────────────────────────────────────
  router.post('/nm/ai/:what', G, wrap(async () => {
    throw U.httpError(501, `AI notice reading, summaries and draft replies are Phase 4 and are not built yet. ${process.env.ANTHROPIC_API_KEY ? 'An Anthropic API key is set on this server, so they can be built on it.' : 'An Anthropic API key also needs to be configured on the server.'} Nothing was read or generated.`);
  }));
}

module.exports = { mount, IMPORT_COLS, DEMO_AS };
