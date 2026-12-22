/**
 * Management Cash Flow — Rent Expense in the Client Receivables layout (asked for on 14 Dec 2026; replaces the Phase 1 rent tab).
 *
 * Two tables: Rent ("Office Rent" account tree) and, below it, Maintenance (CAM) ("Property Maintenance" tree) — never mixed. In each:
 * Branch → Office No. → Owner (the Zoho vendor). An office with several owners gets an office total; every branch gets a total.
 * An owner who leases several offices appears under each office (never combined); a click on the owner lists all their offices.
 *
 * A row = kind (rent / cam) × owner × branch × office. Its office number is read from the bill line ("BINORI B SQUARE III Office No.
 * 1001") or the owner's name ("Chudasama Viraj Ruturaj (1001)", "… 206 & 207"); else "Office not stated" until the team sets it.
 * One bill can carry lines of both kinds or of two offices: each (kind, office) gets its share of the bill — its lines with their GST
 * over all lines — and that share also splits the TDS, payments, credits and Zoho's balance.
 *
 * Per month (the bill's date): Monthly Rent (the row's contract terms — lib/contracts.js, the same dated changes, pro-rata and
 * escalation as Client Receivables — or a month's own amount), Basic Amount, Bill Amt. (Basic + GST), TDS, Payable Amount (Zoho's net),
 * Payment Date, Payment Amount and Outstanding as of a date. A payment made before the bill's date (an advance) counts from the day
 * Zoho applied it.
 *
 * Electricity Charges in the same layout (18 Dec 2026, the user's format): one table, Branch → Vendor (one row per vendor per branch;
 * no office numbers — the meter / consumer numbers read from the bill lines are shown under the vendor). Its hand-kept column is the
 * monthly amount only. register: 'rent' (the default) or 'electricity' picks the kinds and whether lines are split per office.
 *
 * Recurring Expense and Recurring AMC Expense (21 Dec 2026, the user's format = Electricity's with "Vendor Category" in front): the
 * same one-table layout. Each line also carries its Vendor Category (the vendor master's, else its latest bill's — both from the
 * synced Zoho lists) and its expense heads (the account roots its lines are booked to: Housekeeping Service, Security Services …).
 * AMC: a bill tagged "AMC (Annual Main. Contract)" in Zoho brings in its lines booked outside every tab (opts.claim) — such a
 * line is marked `tagged`.
 */

'use strict';

const crypto = require('crypto');
const M = require('./months');
const K = require('./contracts');
const IN = require('./inflow');
const CL = require('./classify');
const PD = require('./period');

const { r2, num, norm, FAR } = IN;
const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const KINDS = ['rent', 'cam'];
const KIND_LABEL = { rent: 'Rent', cam: 'Maintenance (CAM)', electricity: 'Electricity Charges', recurring: 'Recurring Expense', amc: 'Recurring AMC Expense', brokerage: 'Brokerage Charges' };
/** The registers in this layout: the kinds (tables) of each, whether its lines are split per office, and what a line shows.
 *  brokerage has no screen of its own in this layout — the Cashflow Summary (21 Dec 2026) takes its monthly totals by bill date. */
const REGISTERS = {
  rent: { kinds: KINDS, offices: true },
  electricity: { kinds: ['electricity'], offices: false, meters: true },
  recurring: { kinds: ['recurring'], offices: false, category: true },
  amc: { kinds: ['amc'], offices: false, category: true },
  brokerage: { kinds: ['brokerage'], offices: false },
};
const registerOf = r => REGISTERS[r] || REGISTERS.rent;
const NOT_STATED = '';

// ── Office numbers ────────────────────────────────────────────────────────────

// one office: 1001, 305-B, A-1002, A -203 (never 1st / 11th, never a 5-digit number)
const TK = '(?:[A-Z]{1,2}\\s*-\\s*)?\\d{2,4}(?!\\d)(?!\\s*(?:st|nd|rd|th)\\b)(?:\\s*-\\s*[A-Z](?![A-Za-z]))?';
const LIST = `${TK}(?:\\s*(?:&|,|and|\\/)\\s*${TK})*`;
const TOKEN_RE = new RegExp(TK, 'gi');
const DESC_RE = new RegExp(`\\b(?:office|unit|shop)s?\\s*(?:no|nos|number|numbers)?\\.?\\s*[:#-]?\\s*(${LIST})`, 'i');
const TAIL_RE = new RegExp(`(${LIST})\\s*$`, 'i');
const normToken = t => t.toUpperCase().replace(/\s+/g, '');
const tokens = s => [...new Set([...String(s || '').matchAll(TOKEN_RE)].map(m => normToken(m[0])))];
/** Offices in a bill line's text ("Office No. 1001", "Office Nos. 206 & 207") */
const descOffices = d => { const m = DESC_RE.exec(String(d || '')); return m ? tokens(m[1]) : []; };
/** Offices in the owner's name: its last bracket with a number ("(1001)", "(SURAT 301 & 302)", "(1012 New)"), else numbers at the end ("… 206 & 207") */
function nameOffices(vn) {
  const s = String(vn || '');
  const par = [...s.matchAll(/\(([^)]*)\)/g)].map(m => m[1]).filter(x => /\d{2}/.test(x)).pop();
  if (par) return tokens(par);
  const t = TAIL_RE.exec(s);
  return t ? tokens(t[1]) : [];
}
const officeText = list => list.join(' & ');

// ── Meter / consumer numbers (electricity) ───────────────────────────────────

// a bare consumer number on a bill line ("15127003589", "Customer ID : 100674234") — 9 to 12 digits, not part of an amount or a date
const BARE_NO = /(?<![\d.,/-])\d{9,12}(?![\d.,/-])/g;
/** Meter / consumer numbers in the lines of an electricity bill: "CONSUMER NO.-4000857" (classify.connectionOf), else a bare 9–12 digit number */
function metersOf(vn, texts) {
  const out = new Set();
  for (const d of texts) {
    const t = String(d || '');
    const m = CL.connectionOf(vn, t).meter;
    if (m) out.add(m.toUpperCase()); else for (const x of t.match(BARE_NO) || []) out.add(x);
  }
  return [...out].sort();
}

/** Row id: kind × owner × branch × office as read (stable — the team's own office number is kept on the row, not in its id) */
const rowId = (kind, vid, branch, office) => `r${crypto.createHash('sha1').update([kind, vid, branch, office].join('\u0001')).digest('hex').slice(0, 18)}`;

// ── Bills → parts (one per kind and office) ───────────────────────────────────

/**
 * bills: compact bills (lib/classify.compactBill); accKind: Map account id → 'rent' | 'cam'.
 * opts: offices (split per office), meters (read meter numbers; default when not split per office), heads (Map account id → the
 * expense head it is under), claim ({ kind, test: bill → bool, taken: Map of the accounts of every tab } — a tagged bill's lines
 * booked outside every tab are of that kind).
 * → parts [{ key, kind, office, bill fields, basic, gst, gross, tds, net, bal, pays, creds, lines, heads, tagged }]
 */
function partsOf(bills, accKind, { offices = true, meters = !offices, heads = null, claim = null } = {}) {
  // offices named on a line, per owner × branch × kind — a line without one takes the owner's only one (an owner billing "405"
  // on some lines and nothing on others is office 405, even when the name says "404 & 405")
  const seen = new Map();
  if (offices) for (const b of bills) for (const l of b.lines || []) {
    const kind = accKind.get(l.acc);
    if (!kind) continue;
    const d = descOffices(l.d);
    if (!d.length) continue;
    const k = `${kind}|${b.vid}|${b.br}`;
    if (!seen.has(k)) seen.set(k, new Set());
    seen.get(k).add(officeText(d));
  }
  const parts = [];
  for (const b of bills) {
    let allBasic = 0, allGross = 0, lineTds = 0;
    const groups = new Map();
    const nameOff = offices ? nameOffices(b.vn) : [];
    const claims = !!(claim && claim.test(b));
    for (const l of b.lines || []) {
      allBasic += l.amt; allGross += l.amt + l.tax; lineTds += l.tds || 0;
      let kind = accKind.get(l.acc), tagged = false;
      if (!kind && claims && !(claim.taken && claim.taken.has(l.acc))) { kind = claim.kind; tagged = true; }
      if (!kind) continue;
      let off = offices ? descOffices(l.d) : [];
      if (offices && !off.length) {
        const s = seen.get(`${kind}|${b.vid}|${b.br}`);
        off = s && s.size === 1 ? [...s][0].split(' & ') : nameOff;
      }
      const office = officeText(off);
      const gk = `${kind}|${office}`;
      if (!groups.has(gk)) groups.set(gk, { kind, office, basic: 0, gst: 0, tds: 0, lines: [], tagged: false });
      const g = groups.get(gk);
      g.basic += l.amt; g.gst += l.tax; g.tds += l.tds || 0; g.lines.push(l);
      if (tagged) g.tagged = true;
    }
    const out = [];
    for (const g of groups.values()) {
      const w = allGross > 0 ? (g.basic + g.gst) / allGross : (allBasic > 0 ? g.basic / allBasic : 1);
      const tds = lineTds > 0 ? g.tds : (allBasic > 0 ? b.tds * g.basic / allBasic : 0);
      out.push({
        key: `${b.id}:${g.kind}:${g.office}`, kind: g.kind, office: g.office, w, meters: meters ? metersOf(b.vn, g.lines.map(l => l.d)) : [],
        heads: [...new Set(g.lines.map(l => (heads && heads.get(l.acc)) || l.an).filter(Boolean))], tagged: g.tagged, vc: b.vc || '', vm: b.vm || '',
        bill_id: b.id, no: b.no, date: b.date, due: b.due, status: b.status, vid: b.vid, vn: b.vn, branch: b.br, ref: b.ref,
        basic: r2(g.basic), gst: r2(g.gst), gross: r2(g.basic + g.gst), tds: r2(tds), net: r2(b.total * w), bal: r2(b.bal * w),
        lines: g.lines.map(l => ({ desc: l.d, account: l.an, amount: l.amt, tax: r2(l.tax) })),
        pays: (b.pays || []).map(p => {
          const advance = !!(p.date && b.date && p.date < b.date);
          return { pid: p.pid, no: p.no, date: p.date, eff: advance ? (p.apply || p.date) : p.date, advance, amt: r2(p.amt * w), ref: p.ref, mode: p.mode };
        }),
        creds: (b.creds || []).map(c => ({ no: c.no, date: c.date || b.date, amt: r2(c.amt * w) })),
      });
    }
    // the shares of one bill add up to its total exactly: the rounding difference goes to the largest part
    if (out.length > 1 && Math.abs(sum(out, p => p.w) - 1) < 1e-9) {
      const diff = r2(b.total - sum(out, p => p.net));
      if (diff) { const big = out.sort((a, c) => c.net - a.net)[0]; big.net = r2(big.net + diff); }
    }
    parts.push(...out);
  }
  return parts;
}

/** A part as at date A (FAR = everything Zoho holds now); null when the bill did not exist yet */
function partAt(p, asOf = FAR) {
  if (!p.date || p.date > asOf) return null;
  const P = p.pays.filter(x => (x.eff || x.date) <= asOf);
  const N = p.creds.filter(x => x.date <= asOf);
  const received = r2(sum(P, x => x.amt)), credits = r2(sum(N, x => x.amt));
  return { basic: p.basic, inv: p.gross, gst: p.gst, tds: p.tds, rec: p.net, received, credits, out: r2(p.net - received - credits), pays: P, creds: N };
}

// ── The view ──────────────────────────────────────────────────────────────────

const CELL_NUM = ['basic', 'gst', 'inv', 'tds', 'rec', 'received', 'credits', 'out'];
const blankCell = () => ({ basic: 0, gst: 0, inv: 0, tds: 0, rec: 0, received: 0, credits: 0, out: 0, n: 0, dates: [], bills: [] });
const naturalOffice = (a, b) => (a === NOT_STATED) - (b === NOT_STATED) || String(a).localeCompare(String(b), undefined, { numeric: true });

/**
 * bills, accKind, doc (rent_<co> / elec_<co>: { rows: { id → saved row } }), months, from (first month shown), asOf, today, company,
 * register ('rent' | 'electricity' | 'recurring' | 'amc'), heads / claim (see partsOf), prior (the combined months before the opening
 * month, 22 Dec 2026 — worked out month by month, then added into one cell under its key)
 * → { tables: [{ kind, label, rows, totals }], bills (drill-downs), owners (vid → all their lines), notices, prior }
 */
function buildRent({ bills, accKind, doc = {}, months, from, asOf = FAR, today = M.todayIST(), company = { id: 'devx', name: '' }, register = 'rent', heads = null, claim = null, prior = null }) {
  const reg = registerOf(register);
  const span = PD.spanOf(months, prior), keys = PD.keysOf(months, prior);
  const inRange = new Set(span);
  const first = prior ? prior.from : from;
  const saved = Object.values(doc.rows || {}).filter(r => r && !r.deleted && reg.kinds.includes(r.kind));
  const byId = new Map();
  const earlier = { rows: [] };
  for (const k of reg.kinds) earlier[k] = { count: 0, out: 0 };
  const notices = { earlier, mismatches: [], not_stated: 0 };
  const billsOut = {};
  const contractOf = s => (s && s.contract) || { versions: [], by_month: {} };
  const view = (id, base, s) => {
    if (byId.has(id)) return byId.get(id);
    const c = contractOf(s);
    const v = {
      // branch: the team's branch for the line when Zoho's is wrong (office 317 billed under "Support Branch" but at Binori — the
      // user, 14 Dec 2026), else the bill's; the line's id keeps the branch as read, so its terms and history stay with it
      key: `${company.id}:${id}`, id, company: company.id, kind: base.kind, vid: base.vid, owner: (s && s.owner) || base.owner,
      branch_auto: base.branch, branch_label: (s && s.branch_label) || '', branch: (s && s.branch_label) || base.branch,
      office_auto: base.office_auto, office_label: (s && s.office_label) || '', saved: !!s,
      contract: { now: K.termsAt(c, today), upcoming: K.nextChange(c, today), by_month: { ...(c.by_month || {}) },
        versions: [...(c.versions || [])].sort((a, b) => (a.from || '').localeCompare(b.from || '')).map(x => ({ from: x.from || '', fields: { ...x.fields }, at: x.at || '', by: x.by || '', via: x.via || '' })), budget: {} },
      budget: {}, cells: {}, out_all: 0, n_all: 0, meters: [], history: ((s && s.history) || []).slice(-30), updated_by: (s && s.updated_by) || '', updated_at: (s && s.updated_at) || '',
      category: '', heads: [], tagged: false,
      _c: c, _meters: new Set(), _heads: new Set(), _vm: '', _vc: '', _vcAt: '',
    };
    byId.set(id, v);
    return v;
  };
  for (const s of saved) view(s.id, { kind: s.kind, vid: s.vid, owner: s.owner, branch: s.branch, office_auto: s.office_auto || '' }, s);
  const savedById = new Map(saved.map(s => [s.id, s]));

  for (const p of partsOf(bills, accKind, { offices: reg.offices, meters: !!reg.meters, heads, claim })) {
    if (p.status === 'void' || p.status === 'draft' || !reg.kinds.includes(p.kind)) continue;
    const id = rowId(p.kind, p.vid, p.branch, p.office);
    const v = view(id, { kind: p.kind, vid: p.vid, owner: p.vn, branch: p.branch, office_auto: p.office }, savedById.get(id));
    if (p.vn) v.owner = (savedById.get(id) && savedById.get(id).owner) || p.vn;
    for (const x of p.meters || []) v._meters.add(x);
    // Vendor Category: the vendor master's, else the line's latest bill's own (as Zoho's lists show them)
    if (reg.category) {
      for (const x of p.heads || []) v._heads.add(x);
      if (p.tagged) v.tagged = true;
      if (p.vm) v._vm = p.vm;
      if (p.vc && p.date >= v._vcAt) { v._vc = p.vc; v._vcAt = p.date; }
    }
    const at = partAt(p, asOf);
    if (asOf === FAR) { const now = partAt(p, FAR); if (now && Math.abs(now.out - p.bal) > 1) notices.mismatches.push({ key: p.key, no: p.no, owner: p.vn, ours: now.out, zoho: p.bal }); }
    if (!at) continue;
    v.out_all = r2(v.out_all + at.out); v.n_all++;
    const m = p.date.slice(0, 7);
    const key = `${company.id}:${p.key}`;
    billsOut[key] = { key, id: p.bill_id, no: p.no, date: p.date, due: p.due, status: p.status, kind: p.kind, office: p.office, owner: p.vn, branch: p.branch, row: v.key,
      lines: p.lines, meters: p.meters || [], zoho_balance: p.bal, share: r2(p.w * 10000) / 10000, at,
      ...(reg.category ? { category: p.vc, heads: p.heads || [], tagged: !!p.tagged } : {}) };
    if (m < first) {
      if (at.out > 0.5) { const e = notices.earlier[p.kind]; e.count++; e.out = r2(e.out + at.out); notices.earlier.rows.push({ key, kind: p.kind, no: p.no, date: p.date, owner: p.vn, branch: p.branch, office: p.office, out: at.out }); }
      continue;
    }
    if (!inRange.has(m)) continue;
    const cell = v.cells[m] || (v.cells[m] = blankCell());
    for (const k of CELL_NUM) cell[k] = r2(cell[k] + at[k]);
    cell.n++;
    for (const x of at.pays) if (x.amt > 0) cell.dates.push(x.eff || x.date);
    cell.bills.push(key);
  }

  const owners = {};
  const tables = reg.kinds.map(kind => ({ kind, label: KIND_LABEL[kind], rows: [], totals: {} }));
  for (const v of byId.values()) {
    v.office = reg.offices ? (v.office_label || v.office_auto || NOT_STATED) : '';
    v.meters = [...v._meters].sort(); delete v._meters;
    v.heads = [...v._heads].sort(); v.category = v._vm || v._vc || '';
    delete v._heads; delete v._vm; delete v._vc; delete v._vcAt;
    for (const m of Object.keys(v.cells)) v.cells[m].dates = [...new Set(v.cells[m].dates)].sort();
    for (const m of span) {
      const b = K.contractMonth({ versions: v._c.versions || [], by_month: v._c.by_month || {} }, m);
      if (b) { v.contract.budget[m] = b; v.budget[m] = b; }
    }
    delete v._c;
    if (prior) { PD.foldInto(v.cells, prior); PD.foldBudgetInto(v.budget, prior); v.contract.budget = { ...v.budget }; }
    (owners[v.vid] = owners[v.vid] || []).push({ key: v.key, id: v.id, kind: v.kind, branch: v.branch, office: v.office, out: v.out_all, bills: v.n_all, monthly: v.contract.now.monthly_amount, meters: v.meters,
      ...(reg.category ? { heads: v.heads, category: v.category } : {}) });
    // a line is shown while it has bills in the months shown or the team has kept details for it
    if (!(v.saved || Object.keys(v.cells).length)) continue;
    if (reg.offices && v.office === NOT_STATED) notices.not_stated++;
    tables[reg.kinds.indexOf(v.kind)].rows.push(v);
  }
  for (const t of tables) {
    t.rows.sort((a, b) => a.branch.localeCompare(b.branch) || naturalOffice(a.office, b.office) || a.owner.localeCompare(b.owner));
    for (const m of keys) {
      const x = blankCell();
      for (const v of t.rows) { const c = v.cells[m]; if (!c) continue; for (const k of CELL_NUM) x[k] = r2(x[k] + c[k]); x.n += c.n; x.bills.push(...c.bills); }
      t.totals[m] = { ...x, dates: [], budget: r2(sum(t.rows, v => (v.budget[m] ? v.budget[m].amount : 0))) };
    }
  }
  for (const list of Object.values(owners)) list.sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.branch.localeCompare(b.branch) || naturalOffice(a.office, b.office));
  notices.earlier.rows.sort((a, b) => b.out - a.out);
  return { tables, bills: billsOut, owners, notices, prior: PD.viewOf(prior) };
}

module.exports = { KINDS, KIND_LABEL, REGISTERS, NOT_STATED, descOffices, nameOffices, metersOf, rowId, partsOf, partAt, buildRent };
