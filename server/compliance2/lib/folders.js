/**
 * The approved OneDrive folder structure (V4) — planned from the masters, and where each uploaded document belongs.
 *
 *   Finance & Compliance / <Company legal name> / FY 2026-27 / <category> / <registration> / <period> / <document type>
 *
 * Extended on 4 Dec 2026 at the user's request ("in your way"), for every document the module keeps:
 *   • the top folder can be the chosen OneDrive folder itself (provision: settings.root_mode 'base') and a company folder the
 *     user already made there is linked to its entity (e.g. "DevX Group Documents / DevX");
 *   • <Company> / 00_Company_Documents / 01_Registrations / <TYPE_number> — certificates and letters of each registration
 *     (not per year), 02_Incorporation_and_Constitution, 03_Licences_and_Approvals;
 *   • FY categories 10_Income_Tax … 16_Internal_Controls for the module's other categories (sub-folders made as documents arrive);
 *   • routeFile(): where an evidence file goes (registration certificate, TDS challan from TDS → Returns and Challans, payment
 *     register, reconciliation, payroll import, tax-audit payment).
 * 12 Dec 2026: Documents Management → Financial Statements files go to FY / 01_Financials / 03_Quarterly_Financials … 07_Other_Supporting_
 *   Documents (after the planned 01_Standalone / 02_Consolidated; lib/docFinancials.js). Later the same day ("all the documents in all
 *   the categories will be saved in the folders & after that in the OneDrive"; the user chose "existing + new", "create now"): every
 *   Documents Management category has its FY folder (lib/docCategories.js FOLDER_CODE — 17_Banking … 21_Audit new, added categories
 *   22, 23 …) and the Financial Statements option folders are planned, so the folder run makes them before any document arrives.
 * 18 Dec 2026: Documents Management → 1. Company Master Documents (not per year): <Company> / 00_Company_Documents /
 *   04_Company_Master_Documents / 01_Certificate_of_Incorporation … 13_MSME [/ <registration>] (lib/docMaster.js).
 *
 * Categories (inside every financial year): 01_Financials … 09_Notices_and_Correspondence, exactly as approved. GST has a
 * folder per GSTIN (State_GSTIN), TDS per TAN, PF per establishment code, ESIC per employer code, PT per state and
 * registration. Payment / challan folders are created only when a real payment document is uploaded. Consolidated
 * financials only where the entity is marked as preparing them.
 *
 * Every folder has a KEY built from immutable ids ("E:<entity id>|FY:2026-27|C:gst|R:<registration id>|P:M:2026-04|D:04_GSTR-3B").
 * The key is the folder's identity; its name is only a label — a renamed company keeps its folder (and its mapping).
 *
 * A document is filed by its COMPLIANCE period (a March 2027 TDS deposit paid in April 2027 stays in FY 2026-27 / 2027-03_March).
 */

'use strict';

const U = require('./util');
const V = require('./validate');
const DE = require('./dueEngine');
const DSETS = require('./docSets');
const DS = require('./docSet');
const DC = require('./docCategories');
const DM = require('./docMaster');

const ROOT_NAME = 'Finance & Compliance';
const CATS = {
  financials: '01_Financials', gst: '02_GST', tds: '03_TDS', pf: '04_Provident_Fund', esic: '05_ESIC', pt: '06_Professional_Tax',
  other_pay: '07_Other_Payment_Advice', register: '08_Compliance_Register', notices: '09_Notices_and_Correspondence',
  income_tax: '10_Income_Tax', roc: '11_ROC_and_LLP', sebi: '12_SEBI_and_Exchange', fema: '13_FEMA_and_RBI', state: '14_State_Laws_and_Licences',
  labour: '15_Labour_and_Payroll', internal: '16_Internal_Controls',
  // Documents Management categories without a folder of their own before (12 Dec 2026; lib/docCategories.js FOLDER_CODE)
  banking: '17_Banking', insurance: '18_Insurance', agreements: '19_Agreements', loans: '20_Loans', audit: '21_Audit',
};
const MORE_CATS = ['income_tax', 'roc', 'sebi', 'fema', 'state', 'labour', 'internal'];
const DM_CATS = ['banking', 'insurance', 'agreements', 'loans', 'audit'];
/** The FY folder name of a Documents Management category (built in: its CATS folder; added: 22_<Name>, …) */
function dmFolderName(catId, dmDoc) {
  if (catId === 'company_master') return `${COMPANY_DOCS.root} / ${COMPANY_DOCS.master}`;          // per company, not per year
  if (DC.FOLDER_CODE[catId]) return CATS[DC.FOLDER_CODE[catId]];
  const a = DC.addedFolders(dmDoc).find(x => x.id === catId);
  return a ? safeName(a.name) : '';
}
const COMPANY_DOCS = { root: '00_Company_Documents', regs: '01_Registrations', constitution: '02_Incorporation_and_Constitution', licences: '03_Licences_and_Approvals',
  master: '04_Company_Master_Documents' };                              // Documents Management → 1. Company Master Documents (18 Dec 2026)
const GST_DOCS = ['01_GSTR-1', '02_GSTR-1A', '03_GSTR-2B', '04_GSTR-3B', '05_GST_Payments', '06_Supporting_Documents'];
const FIN_DOCS = ['01_Source_Data', '02_Workings', '03_Review_Drafts', '04_Final_Approved', '05_Signed_and_Audit_Reports'];
const FIN_PERIODS = [['monthly', '01_Monthly'], ['quarterly', '02_Quarterly'], ['half_yearly', '03_Half_Yearly'], ['annual', '04_Annual']];
const OTHER_PAY = ['01_Vendors', '02_Rent_and_Landlords', '03_Salary_and_Reimbursements', '04_Loans_and_Interest', '05_Other_Payments'];
const TDS_PARTS = { monthly: '01_Monthly_Payments', quarterly: '02_Quarterly_Returns', certificates: '03_TDS_Certificates', reco: '04_Reconciliations' };
const GST_REG_TYPES = ['GST_REGULAR', 'GST_COMPOSITION', 'GST_ISD', 'GST_TDS', 'GST_TCS', 'GST_NRTP', 'GST_OIDAR', 'GST_CASUAL'];

// ── Names ─────────────────────────────────────────────────────────────────────
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
/** A folder / file name OneDrive accepts: no " * : < > ? / \ |, no leading / trailing spaces or dots, no reserved names */
function safeName(raw, max = 120) {
  let s = String(raw ?? '').replace(/[\u0000-\u001f"*:<>?/\\|]/g, '_').replace(/_vti_/gi, '_vti').replace(/\s+/g, ' ').trim();
  s = s.replace(/^~\$/, '_').replace(/[. ]+$/g, '').replace(/^[. ]+/, '');
  if (!s) s = '_';
  if (RESERVED.test(s.split('.')[0])) s = `${s}_`;
  return s.slice(0, max).replace(/[. ]+$/g, '') || '_';
}
const stateName = abbr => (V.stateOf(abbr)?.name || abbr || 'Unknown_State').replace(/\s+/g, '_');
const fyName = fy => `FY ${fy}`;
function periodName(p) {
  if (p.kind === 'month') return `${p.start.slice(0, 7)}_${U.MONTHS_LONG[+p.start.slice(5, 7) - 1]}`;
  if (p.kind === 'quarter') return { Q1: 'Q1_Apr-Jun', Q2: 'Q2_Jul-Sep', Q3: 'Q3_Oct-Dec', Q4: 'Q4_Jan-Mar' }[p.quarter];
  if (p.kind === 'half') return p.half === 'H1' ? 'H1_Apr-Sep' : 'H2_Oct-Mar';
  if (p.kind === 'year') return `FY_${p.fy}`;
  return safeName(p.label || p.key);
}
/** A registration's folder among the company documents: GST_Gujarat_24AAHCD…, TAN_AHMD…, PF_…, PT_Maharashtra_PTRC_… */
const regDocFolder = r => (GST_REG_TYPES.includes(r.type) ? `GST_${stateName(r.state)}_${r.number}` : ['PT_PTRC', 'PT_PTEC'].includes(r.type) ? `PT_${stateName(r.state)}_${r.type.slice(3)}_${r.number}` : `${r.type}_${r.number}`);
const regFolder = r => (GST_REG_TYPES.includes(r.type) ? `${stateName(r.state)}_${r.number}` : r.type === 'PT_PTEC' ? `Entity_Enrolment_${r.number}` : r.type === 'PT_PTRC' ? `Employer_Deduction_${r.number}` : r.number);

// ── Plan ──────────────────────────────────────────────────────────────────────
/**
 * Folders that should exist. opts: { fys, entityIds, trigger: 'saved' | 'approved', live }.
 * Returns { nodes: [{ key, parent, name, kind, entity_id }], pending: [{ key?, entity_id, text }] } — parents before children.
 */
function plan(org, { fys = [], entityIds, trigger = 'saved', live = true, hold = null, dmAdded = [], notices = [] } = {}) {
  const nodes = [{ key: 'ROOT', parent: null, name: ROOT_NAME, kind: 'root' }];
  const pending = [];
  const add = (key, parent, name, kind, entity_id, extra) => { nodes.push({ key, parent, name: safeName(name), kind, entity_id, ...(extra || {}) }); return key; };
  // live: real master data only, as soon as it is saved or only once approved (setting); demo: illustrative, simulated folders
  const ok = rec => {
    if (rec.status === 'inactive') return false;
    if (!live) return true;
    if (rec.data_status === 'illustrative') return false;
    return trigger === 'saved' || rec.data_status === 'approved';
  };
  for (const e of org.entities) {
    if (entityIds && !entityIds.includes(e.id)) continue;
    if (!ok(e)) { if (e.status !== 'inactive') pending.push({ entity_id: e.id, text: `${e.legal_name}: not approved yet — folders are created on approval (setting)` }); continue; }
    // company folders found in OneDrive wait for a person: link one to this company, or mark them "not a company folder"
    if (hold && hold.has(e.id)) { pending.push({ entity_id: e.id, text: `${e.legal_name}: link its company folder (found in OneDrive) — or mark the found folders "not a company folder" to let a new one be made` }); continue; }
    const E = add(`E:${e.id}`, 'ROOT', e.legal_name, 'company', e.id, { label: e.legal_name });
    // 00 company documents (not per year): one folder per registration for its certificates / letters
    const CD = add(`${E}|DOCS`, E, COMPANY_DOCS.root, 'folder', e.id);
    const RG = add(`${CD}|REGS`, CD, COMPANY_DOCS.regs, 'folder', e.id);
    for (const r of org.registrations.filter(x => x.entity_id === e.id && ok(x))) add(`${RG}|R:${r.id}`, RG, regDocFolder(r), 'registration', e.id);
    add(`${CD}|CONST`, CD, COMPANY_DOCS.constitution, 'folder', e.id);
    add(`${CD}|LIC`, CD, COMPANY_DOCS.licences, 'folder', e.id);
    // Documents Management → 1. Company Master Documents (lib/docMaster.js): a folder per item (GST certificates stay in 01_Registrations),
    // and below an item kept per registration (TAN, PF, ESIC, PT …) one per registration of the company — made up front with the keys
    // routeFile gives an upload. A document added for one company ("+ Add Document", 14_<Name> …) gets its folder when it is added.
    // Notice Management (22 Dec 2026): Notice_Management / <Department> / FY / <Notice ID> / 01_Original_Notice … 14_Closure_Documents for
    // every notice of the company (lib/noticeDocs.js folderSpecs — the same keys routeFile gives its documents)
    const seen = new Set();
    for (const s of notices) if (s.entity_id === e.id) for (const n of s.nodes) if (!seen.has(n.key)) { seen.add(n.key); add(n.key, n.parent, n.name, 'folder', e.id); }
    const MD = add(`${CD}|MASTER`, CD, COMPANY_DOCS.master, 'folder', e.id);
    for (const it of DM.ITEMS.filter(x => x.folder)) {
      const k = add(`${MD}|DM:${it.id}`, MD, it.folder, 'folder', e.id);
      for (const r of it.splitBy ? org.registrations.filter(x => x.entity_id === e.id && ok(x) && it.splitBy.includes(x.type)) : []) add(`${k}|DM:reg-${r.id}`, k, DM.regInfo(r).folder, 'folder', e.id);
    }
    for (const fy of fys) {
      const { start, end } = U.fyBounds(fy);
      const F = add(`${E}|FY:${fy}`, E, fyName(fy), 'fy', e.id);
      const months = DE.periodsOf('monthly', fy), quarters = DE.periodsOf('quarterly', fy), halves = DE.periodsOf('half_yearly', fy), years = DE.periodsOf('annual', fy);
      const byFreq = { monthly: months, quarterly: quarters, half_yearly: halves, annual: years };
      const cat = c => add(`${F}|C:${c}`, F, CATS[c], 'category', e.id);
      // 01 Financials
      const fin = cat('financials');
      for (const [basis, label] of [['standalone', '01_Standalone'], ['consolidated', '02_Consolidated']]) {
        if (basis === 'consolidated' && e.flags?.consolidated_financials !== true) continue;
        const B = add(`${fin}|B:${basis}`, fin, label, 'folder', e.id);
        for (const [freq, flabel] of FIN_PERIODS) {
          const PR = add(`${B}|PR:${freq}`, B, flabel, 'folder', e.id);
          for (const p of byFreq[freq]) { const P = add(`${PR}|P:${p.key}`, PR, periodName(p), 'period', e.id); for (const d of FIN_DOCS) add(`${P}|D:${d}`, P, d, 'doc', e.id); }
        }
      }
      const regs = org.registrations.filter(r => r.entity_id === e.id && ok(r) && (!r.active_from || r.active_from <= end) && (!r.active_to || r.active_to >= start));
      // 02 GST — one folder per GSTIN (several in one state are separate)
      const gst = cat('gst');
      for (const r of regs.filter(x => GST_REG_TYPES.includes(x.type))) {
        const R = add(`${gst}|R:${r.id}`, gst, regFolder(r), 'registration', e.id);
        for (const p of months) { const P = add(`${R}|P:${p.key}`, R, periodName(p), 'period', e.id); for (const d of GST_DOCS) add(`${P}|D:${d}`, P, d, 'doc', e.id); }
        add(`${R}|ANNUAL`, R, 'Annual_Returns', 'folder', e.id);
      }
      // 03 TDS — one folder per TAN
      const tds = cat('tds');
      for (const r of regs.filter(x => x.type === 'TAN')) {
        const R = add(`${tds}|R:${r.id}`, tds, regFolder(r), 'registration', e.id);
        const M = add(`${R}|T:monthly`, R, TDS_PARTS.monthly, 'folder', e.id);
        for (const p of months) add(`${M}|P:${p.key}`, M, periodName(p), 'period', e.id);
        const Q = add(`${R}|T:quarterly`, R, TDS_PARTS.quarterly, 'folder', e.id);
        for (const p of quarters) add(`${Q}|P:${p.key}`, Q, periodName(p), 'period', e.id);
        add(`${R}|T:certificates`, R, TDS_PARTS.certificates, 'folder', e.id);
        const RC = add(`${R}|T:reco`, R, TDS_PARTS.reco, 'folder', e.id);
        for (const p of [...quarters, ...years]) add(`${RC}|P:${p.key}`, RC, p.kind === 'year' ? 'Annual' : periodName(p), 'period', e.id);
      }
      // 04 PF, 05 ESIC — per code, monthly
      for (const [c, type] of [['pf', 'PF'], ['esic', 'ESIC']]) {
        const C = cat(c);
        for (const r of regs.filter(x => x.type === type)) {
          const R = add(`${C}|R:${r.id}`, C, regFolder(r), 'registration', e.id);
          for (const p of months) add(`${R}|P:${p.key}`, R, periodName(p), 'period', e.id);
        }
      }
      // 06 PT — state → registration → its own periodicity (missing periodicity = pending, never guessed)
      const pt = cat('pt');
      for (const st of U.uniq(regs.filter(x => ['PT_PTRC', 'PT_PTEC'].includes(x.type)).map(x => x.state))) {
        const S = add(`${pt}|S:${st}`, pt, stateName(st), 'folder', e.id);
        for (const r of regs.filter(x => ['PT_PTRC', 'PT_PTEC'].includes(x.type) && x.state === st)) {
          const R = add(`${S}|R:${r.id}`, S, regFolder(r), 'registration', e.id);
          if (!byFreq[r.filing_frequency]) { pending.push({ key: R, entity_id: e.id, text: `${e.short_code} PT ${r.number} (${st}): periodicity not recorded — period folders wait for it` }); continue; }
          for (const p of byFreq[r.filing_frequency]) add(`${R}|P:${p.key}`, R, periodName(p), 'period', e.id);
        }
      }
      // 07 other payment advice — month → payment category
      const op = cat('other_pay');
      for (const p of months) { const P = add(`${op}|P:${p.key}`, op, periodName(p), 'period', e.id); for (const d of OTHER_PAY) add(`${P}|D:${d}`, P, d, 'doc', e.id); }
      cat('register');
      cat('notices');
      for (const c of MORE_CATS) cat(c);                                  // their sub-folders are made as documents arrive
      for (const c of DM_CATS) cat(c);                                    // Documents Management: 17_Banking … 21_Audit
      for (const a of dmAdded) add(`${F}|C:${a.code}`, F, a.name, 'category', e.id);   // categories added by users: 22, 23 …
      // Documents Management categories built so far (Financial Statements, Payroll …; lib/docSets.js): a folder for every option that
      // has one, made up front (12 Dec 2026, the user's choice). The keys are those routeFile gives an upload, so the first file lands in
      // the folder already made. Options without a folder of their own (Payroll's "ECR Copy" …) keep their files in their parent's.
      // A node kept per registration (Payroll → Provident Fund: per PF code, 18 Dec 2026) gets a folder for each of the company's
      // registrations of that type active in the year ("Ahmedabad_GJAHD0075001000"); its children go inside each.
      const dmTree = (list, parent) => {
        for (const n of list) {
          if (!n.folder) continue;
          const k = add(`${parent}|DM:${n.id.split('.').pop()}`, parent, n.folder, 'folder', e.id);
          const own = n.splitBy ? regs.filter(r => r.type === n.splitBy) : [];
          const under = own.length ? own.map(r => add(`${k}|DM:reg-${r.id}`, k, DS.regFolder(r), 'folder', e.id)) : [k];
          if (n.children) for (const u of under) dmTree(n.children, u);
        }
      };
      for (const set of DSETS.SETS) dmTree(set.TREE, `${F}|C:${set.catCode}`);
    }
    for (const r of org.registrations.filter(x => x.entity_id === e.id && x.status !== 'inactive' && !ok(x))) pending.push({ entity_id: e.id, text: `${e.short_code} ${r.type} ${r.number}: not approved yet — its folders follow approval` });
  }
  return { nodes, pending };
}

// ── Where a document goes ─────────────────────────────────────────────────────
const CAT_OF = { GST: 'gst', 'TDS/TCS': 'tds', 'Provident Fund': 'pf', ESIC: 'esic', 'Professional Tax': 'pt', 'Notices & Litigation': 'notices',
  'Income Tax': 'income_tax', 'ROC/LLP': 'roc', 'SEBI/Exchange': 'sebi', 'FEMA/RBI': 'fema', 'State & Licences': 'state', 'Labour & Payroll': 'labour', 'Internal Controls': 'internal' };
const TOKEN = { gst: 'GST', tds: 'TDS', pf: 'PF', esic: 'ESIC', pt: 'PT' };
const compact = s => String(s || '').replace(/[^A-Za-z0-9]/g, '');

/** The period folder of a task (QRMP quarters go in the quarter's last month, as the GST structure is monthly) */
function taskPeriod(t, registration) {
  const p = DE.periodFromKey(t.period_key);
  if (p) {
    if (p.kind === 'quarter' && registration && GST_REG_TYPES.includes(registration.type)) return DE.monthPeriod(+p.end.slice(0, 4), +p.end.slice(5, 7));
    return p;
  }
  return DE.monthPeriod(+t.period_start.slice(0, 4), +t.period_start.slice(5, 7));      // events / renewals: their month
}

/**
 * Folder chain (after the category folder) and file name for one document version.
 * → { keys: [{ key, parent, name }], file_name } or { unrouted: reason }
 */
function route({ task, doc, version, entity, registration, event }) {
  const c = CAT_OF[task.category];
  if (!c) return { unrouted: `The approved folder structure has no folder for ${task.category} documents yet` };
  const F = `E:${task.entity_id}|FY:${task.fy}`;
  const C = `${F}|C:${c}`;
  const chain = [];
  const push = (key, name) => { chain.push({ key, parent: chain.length ? chain[chain.length - 1].key : C, name: safeName(name) }); return key; };
  const pay = task.filing?.payment;
  const challan = pay?.reference ? safeName(`${pay.date || 'undated'}_${pay.reference}`) : null;
  const isPay = ['payment_proof', 'bank_advice'].includes(doc.doc_type);
  if (['gst', 'tds', 'pf', 'esic', 'pt'].includes(c) && !registration) return { unrouted: 'The task has no registration (GSTIN / TAN / code) to file it under' };
  if (c === 'gst') {
    const R = push(`${C}|R:${registration.id}`, regFolder(registration));
    const annual = DE.periodFromKey(task.period_key)?.kind === 'year';
    if (annual) push(`${R}|ANNUAL`, 'Annual_Returns');
    else {
      const p = taskPeriod(task, registration);
      const P = push(`${R}|P:${p.key}`, periodName(p));
      const sub = isPay || task.rule_id === 'GST-PMT06' ? '05_GST_Payments' : ['reconciliation', 'approval', 'source_data', 'other'].includes(doc.doc_type) && !/^GST-2B/.test(task.rule_id) ? '06_Supporting_Documents'
        : /^GST-(R1|IFF)/.test(task.rule_id) ? '01_GSTR-1' : /^GST-2B/.test(task.rule_id) ? '03_GSTR-2B' : /^GST-3B/.test(task.rule_id) ? '04_GSTR-3B' : '06_Supporting_Documents';
      const D = push(`${P}|D:${sub}`, sub);
      if (sub === '05_GST_Payments' && isPay && challan) push(`${D}|X:${challan}`, challan);
    }
  } else if (c === 'tds') {
    const R = push(`${C}|R:${registration.id}`, regFolder(registration));
    const p = taskPeriod(task, registration);
    if (task.rule_id === 'TDS-DEP') {
      const M = push(`${R}|T:monthly`, TDS_PARTS.monthly);
      const P = push(`${M}|P:${p.key}`, periodName(p));
      if (challan) push(`${P}|X:${challan}`, challan);
    } else if (task.rule_id === 'TDS-CERT') {
      const T = push(`${R}|T:certificates`, TDS_PARTS.certificates);
      const K = push(`${T}|K:${compact(task.form) || 'Certificates'}`, task.form || 'Certificates');
      push(`${K}|P:${p.key}`, periodName(p));
    } else if (doc.doc_type === 'reconciliation') {
      const T = push(`${R}|T:reco`, TDS_PARTS.reco);
      push(`${T}|P:${p.key}`, p.kind === 'year' ? 'Annual' : periodName(p));
    } else {
      const T = push(`${R}|T:quarterly`, TDS_PARTS.quarterly);
      const P = push(`${T}|P:${p.key}`, periodName(p));
      push(`${P}|K:${compact(task.form) || task.rule_id}`, task.form || task.rule_name);
    }
  } else if (c === 'pf' || c === 'esic') {
    const R = push(`${C}|R:${registration.id}`, regFolder(registration));
    const p = taskPeriod(task, registration);
    push(`${R}|P:${p.key}`, periodName(p));
  } else if (c === 'pt') {
    const S = push(`${C}|S:${registration.state}`, stateName(registration.state));
    const R = push(`${S}|R:${registration.id}`, regFolder(registration));
    const p = taskPeriod(task, registration);
    push(`${R}|P:${p.key}`, periodName(p));
  } else if (c === 'notices') {
    const label = event ? `${event.event_date}_${event.reference || event.title || event.type}` : `${task.period_start}_${task.rule_name}`;
    push(`${C}|V:${task.event_id || task.id}`, label);
  } else {
    // 10–16: <form / obligation> / <period> (registration-specific ones under the registration first)
    let parent = C;
    if (registration) parent = push(`${C}|R:${registration.id}`, regFolder(registration));
    const K = push(`${parent}|K:${compact(task.form) || task.rule_id}`, task.form || task.rule_name);
    const p = taskPeriod(task, registration);
    push(`${K}|P:${p.key}`, periodName(p));
  }
  return { keys: chain, category_key: C, fy_key: F, file_name: fileName({ task, doc, version, entity, registration, c }) };
}

/** CompanyCode_Registration_DocumentType_Period_Reference_Status.ext (the approved naming standard) */
function fileName({ task, doc, version, entity, registration, c }) {
  const ext = (String(version.original_name).match(/\.([A-Za-z0-9]{1,6})$/) || [, 'bin'])[1].toLowerCase();
  const p = DE.periodFromKey(task.period_key);
  const period = p?.kind === 'month' ? p.start.slice(0, 7) : p ? compact(p.label.replace(/^FY /, 'FY')) : task.period_start.slice(0, 7);
  const form = compact(task.form || task.rule_id);
  const kind = {
    filed_return: [form, 'Filed'], acknowledgement: [`${form}Ack`, 'Ack'], payment_proof: [`${TOKEN[c] || ''}Challan`, 'Paid'], bank_advice: [`${TOKEN[c] || ''}Advice`, ''],
    working: [`${form}Working`, 'Working'], reconciliation: [`${form}Reconciliation`, ''], approval: [`${form}Approval`, ''], certificate: [`${form}Certificate`, ''],
    notice: ['Notice', ''], reply: ['Reply', 'Submitted'], source_data: [`${form}SourceData`, ''], other: [`${form}Document`, ''],
  }[doc.doc_type] || [form, ''];
  const ref = doc.doc_type === 'payment_proof' || doc.doc_type === 'bank_advice' ? task.filing?.payment?.reference : ['filed_return', 'acknowledgement'].includes(doc.doc_type) ? task.filing?.ack_no : '';
  const parts = [entity?.short_code || 'ENTITY', registration?.number || 'ENTITY', kind[0], period, ref || doc.id, kind[1], version.v > 1 ? `v${version.v}` : ''].filter(Boolean).map(x => compact(x) === x ? x : safeName(x).replace(/\s+/g, '-'));
  return safeName(`${parts.join('_')}.${ext}`, 200);
}

// ── Where an evidence file goes (files kept outside tasks) ────────────────────
const SECTION_CAT = { GST: 'gst', 'Provident Fund': 'pf', ESIC: 'esic', 'Professional Tax': 'pt', 'Income Tax': 'income_tax', 'ROC / LLP': 'roc', 'SEBI / exchange': 'sebi', 'FEMA / RBI': 'fema', 'Other statutory': 'other_pay', TDS: 'tds' };
const SLOT_LABEL = { gst_certificate: 'GSTCertificate', tan_letter: 'TANLetter', pf_letter: 'PFLetter', esic_letter: 'ESICLetter', prc_letter: 'PRCLetter', pec_letter: 'PECLetter' };
const MODULE_LABEL = { registration: 'Registration certificate / letter', tdsw_challan: 'TDS challan (Returns and Challans)', tds_challan: 'TDS challan (section-wise register)', payment: 'Payment register', recon: 'Reconciliation', import_batch: 'Payroll import', taxaudit_payment: 'Tax-audit payment',
  fs_doc: 'Documents Management → Financial Statements', pay_doc: 'Documents Management → Payroll', cm_doc: 'Documents Management → Company Master Documents',
  loan_doc: 'Loans → Documents', nm_doc: 'Notice Management → Documents' };
const isYm = s => /^\d{4}-\d{2}$/.test(String(s || ''));
const monthOf = ym => DE.monthPeriod(+String(ym).slice(0, 4), +String(ym).slice(5, 7));
const extOf = name => (String(name || '').match(/\.([A-Za-z0-9]{1,6})$/) || [null, 'bin'])[1].toLowerCase();
const nameOf = (parts, ext) => safeName(`${parts.filter(Boolean).map(x => (compact(x) === x ? x : safeName(x).replace(/\s+/g, '-'))).join('_')}.${ext}`, 200);

/**
 * Folder chain (below the company folder) and file name for an evidence file, from the record it is attached to.
 * link: { module, id }; record: that record (an old-register TDS challan also carries `months`, a tax-audit payment `fy`).
 * → { path: [{ key, parent, name }], file_name, fy, category } or { unrouted }
 */
function routeFile({ file, link, record, entity, org }) {
  if (!link) return { unrouted: 'Not attached to a record yet' };
  if (!record) return { unrouted: `Its ${MODULE_LABEL[link.module] || link.module} record was not found` };
  const E = `E:${entity.id}`;
  const path = [];
  const add = (key, parent, name) => { path.push({ key, parent, name: safeName(name) }); return key; };
  const ext = extOf(file.original_name);
  const reg = id => (id ? org.registrations.find(r => r.id === id) || null : null);
  const yearCat = (fy, c) => { const F = add(`${E}|FY:${fy}`, E, fyName(fy)); return add(`${F}|C:${c}`, F, CATS[c]); };
  const regPeriod = (C, c, r, p) => {                                   // the registration's period folder, as for tasks
    if (c === 'pt') { const S = add(`${C}|S:${r.state}`, C, stateName(r.state)); const R = add(`${S}|R:${r.id}`, S, regFolder(r)); return add(`${R}|P:${p.key}`, R, periodName(p)); }
    const R = add(`${C}|R:${r.id}`, C, regFolder(r));
    return add(`${R}|P:${p.key}`, R, periodName(p));
  };
  const sc = entity.short_code || 'ENTITY';
  if (link.module === 'registration') {
    const r = record;
    const D = add(`${E}|DOCS`, E, COMPANY_DOCS.root);
    const RG = add(`${D}|REGS`, D, COMPANY_DOCS.regs);
    add(`${RG}|R:${r.id}`, RG, regDocFolder(r));
    const slot = Object.entries(r.documents || {}).find(([, id]) => id === file.id)?.[0];
    return { path, fy: null, category: 'Company documents', file_name: nameOf([sc, r.type, r.number, SLOT_LABEL[slot] || 'Document'], ext) };
  }
  if (link.module === 'tdsw_challan' || link.module === 'tds_challan') {
    const c = record;
    const months = (link.module === 'tdsw_challan' ? (c.rows || []).map(x => String(x.date).slice(0, 7)) : c.months || []).filter(isYm).sort();
    const month = months[months.length - 1] || String(c.deposit_date || c.paid_date || '').slice(0, 7);
    if (!isYm(month)) return { unrouted: 'The challan has no month' };
    const fy = U.fyOf(`${month}-01`);
    const C = yearCat(fy, 'tds');
    const tans = link.module === 'tds_challan' ? [reg(c.registration_id)].filter(Boolean) : org.registrations.filter(r => r.entity_id === entity.id && r.type === 'TAN' && r.status !== 'inactive');
    const R = tans.length === 1 ? add(`${C}|R:${tans[0].id}`, C, regFolder(tans[0])) : add(`${C}|R:none`, C, '00_TDS_Challans_TAN_not_chosen');
    const M = add(`${R}|T:monthly`, R, TDS_PARTS.monthly);
    const p = monthOf(month);
    const P = add(`${M}|P:${p.key}`, M, periodName(p));
    const no = c.challan_no || c.challan_serial || '';
    const date = c.deposit_date || c.paid_date || 'undated';
    add(`${P}|X:${safeName(`${date}_${no}`)}`, P, `${date}_Challan-${no}`);
    return { path, fy, category: 'TDS/TCS', file_name: nameOf([sc, tans.length === 1 ? tans[0].number : 'TDS', 'TDSChallan', month, no, 'Paid'], ext) };
  }
  if (link.module === 'payment') {
    const p0 = record;
    const c = SECTION_CAT[p0.section] || 'other_pay';
    if (!isYm(p0.liability_month)) return { unrouted: 'The payment has no liability month' };
    const fy = U.fyOf(`${p0.liability_month}-01`), p = monthOf(p0.liability_month), r = reg(p0.registration_id);
    const C = yearCat(fy, c);
    const ref = safeName(`${p0.paid_date || 'undated'}_${p0.reference || p0.id}`);
    if (c === 'gst' && r) { const P = regPeriod(C, c, r, p); const D = add(`${P}|D:05_GST_Payments`, P, '05_GST_Payments'); add(`${D}|X:${ref}`, D, ref); }
    else if (['pf', 'esic', 'pt'].includes(c) && r) regPeriod(C, c, r, p);
    else if (c === 'other_pay') { const P = add(`${C}|P:${p.key}`, C, periodName(p)); add(`${P}|D:05_Other_Payments`, P, '05_Other_Payments'); }
    else { const PY = add(`${C}|PAY`, C, '01_Payments'); add(`${PY}|P:${p.key}`, PY, periodName(p)); }
    return { path, fy, category: p0.section, file_name: nameOf([sc, r?.number || compact(p0.section), 'Challan', p0.liability_month, p0.reference, 'Paid'], ext) };
  }
  if (link.module === 'recon' || link.module === 'import_batch') {
    const x = record;
    const kind = link.module === 'recon' ? x.type : x.fund;
    const c = { GST: 'gst', VENDOR: 'gst', TDS: 'tds', PF: 'pf', ESIC: 'esic', PT: 'pt' }[kind];
    const r = reg(x.registration_id);
    if (!c || !r) return { unrouted: 'The record has no registration to file it under' };
    if (!isYm(x.month)) return { unrouted: 'The record has no month' };
    const fy = U.fyOf(`${x.month}-01`), p = monthOf(x.month);
    const C = yearCat(fy, c);
    if (c === 'gst') { const P = regPeriod(C, c, r, p); add(`${P}|D:06_Supporting_Documents`, P, '06_Supporting_Documents'); }
    else if (c === 'tds') { const R = add(`${C}|R:${r.id}`, C, regFolder(r)); const T = add(`${R}|T:reco`, R, TDS_PARTS.reco); add(`${T}|P:${p.key}`, T, periodName(p)); }
    else regPeriod(C, c, r, p);
    const what = link.module === 'recon' ? `${kind}Reconciliation` : `${kind}SourceFile${x.kind === 'supplementary' ? 'Supplementary' : ''}`;
    return { path, fy, category: { gst: 'GST', tds: 'TDS/TCS', pf: 'Provident Fund', esic: 'ESIC', pt: 'Professional Tax' }[c], file_name: nameOf([sc, r.number, what, x.month], ext) };
  }
  if (link.module === 'taxaudit_payment') {
    const x = record;
    const fy = x.fy || (U.isDate(x.paid_date) ? U.fyOf(x.paid_date) : null);
    if (!fy) return { unrouted: 'The payment has no year' };
    const C = yearCat(fy, 'income_tax');
    const TA = add(`${C}|TA`, C, '01_Tax_Audit');
    add(`${TA}|PAY`, TA, 'Payments_Clause_20b_26');
    return { path, fy, category: 'Income Tax', file_name: nameOf([sc, 'TaxAuditPayment', x.paid_date, x.reference], ext) };
  }
  if (link.module === DM.MODULE) {
    // Documents Management → Company Master Documents: 00_Company_Documents / 04_Company_Master_Documents / <item> [/ <registration>]
    // (record = the upload with its item, from index.js recordLookup; the registration named as it is recorded today)
    const x = record;
    const it = x.item_def;
    if (!it || !it.folder) return { unrouted: 'The upload has no document item' };
    const D = add(`${E}|DOCS`, E, COMPANY_DOCS.root);
    const M = add(`${D}|MASTER`, D, COMPANY_DOCS.master);
    let parent = add(`${M}|DM:${it.id}`, M, it.folder);
    const r = x.reg_id ? org.registrations.find(q => q.id === x.reg_id) : null;
    const rg = x.reg_id ? (r ? DM.regInfo(r) : DM.regOf(x)) : null;
    if (rg) parent = add(`${parent}|DM:reg-${x.reg_id}`, parent, rg.folder);
    const base = String(file.original_name || 'file').replace(/\.[A-Za-z0-9]{1,6}$/, '').slice(0, 60);
    return { path, fy: null, category: 'Company documents', file_name: nameOf([sc, DM.tokenOf(it, rg), DM.vLabel(x.version || 1).replace(' ', '-'), base, String(file.id).slice(-6)], ext) };
  }
  if (link.module === 'loan_doc') {
    // Loans → a loan → Documents (21 Dec 2026): FY <year of the Loan ID> / 20_Loans / <Lender> / <Loan ID> / <NN_Document type>
    // (record from index.js recordLookup → lib/loanDocs.js lookupIn; keys from the lender, loan and type ids, names only labels)
    const x = record;
    if (!U.validFy(x.fy) || !x.loan_id) return { unrouted: 'The loan document has no loan or year' };
    const C = yearCat(x.fy, 'loans');
    const L = add(`${C}|LL:${x.lender_id || 'none'}`, C, x.lender || 'Lender not chosen');
    const N = add(`${L}|LN:${x.loan_id}`, L, String(x.loan_no || x.loan_id).replace(/\//g, '-'));
    add(`${N}|LT:${x.type_id}`, N, x.type_folder);
    const base = String(x.name || file.original_name || 'file').replace(/\.[A-Za-z0-9]{1,6}$/, '').slice(0, 60);
    return { path, fy: x.fy, category: 'Loans', file_name: nameOf([sc, String(x.loan_no || '').replace(/\//g, '-'), x.type_name, base, `V${x.v || 1}`, String(file.id).slice(-6)], ext) };
  }
  if (link.module === 'nm_doc') {
    // Notice Management → a notice → Documents (22 Dec 2026): Notice_Management / <Department> / FY <year of the Notice ID> / <Notice ID> /
    // <NN_Document category> (record from index.js recordLookup → lib/noticeDocs.js lookupIn, which gives the folder chain; keys from ids)
    const x = record;
    if (!x.chain || !x.chain.length || x.chain[0].parent !== E) return { unrouted: 'The notice of this document was not found' };
    for (const c of x.chain) add(c.key, c.parent, c.name);
    const base = String(x.name || file.original_name || 'file').replace(/\.[A-Za-z0-9]{1,6}$/, '').slice(0, 60);
    return { path, fy: x.fy || null, category: 'Notice Management', file_name: nameOf([sc, String(x.notice_no || '').replace(/\//g, '-'), x.category_name, base, `V${x.v || 1}`, String(file.id).slice(-6)], ext) };
  }
  const set = DSETS.byModule(link.module);
  if (set) {
    // Documents Management (Financial Statements, Payroll …): FY / <category folder> / <option folders> (lib/docSets.js)
    // (a folder's key is its parent's key + one step — provision.js finds the parent from the key)
    const x = record;
    if (!U.validFy(x.fy) || !set.isSlot(set.legacy(x.slot))) return { unrouted: 'The upload has no financial year or upload option' };
    const C = yearCat(x.fy, set.catCode);
    let parent = C;
    // an upload made for a registration (a PF code): its folder below the split node, named as the registration is recorded today
    const rg = x.reg_id ? (org.registrations.find(r => r.id === x.reg_id) ? DS.regInfo(org.registrations.find(r => r.id === x.reg_id)) : set.regOf(x)) : null;
    for (const n of set.chain(x.slot, rg)) parent = add(`${parent}|DM:${n.id.split('.').pop()}`, parent, n.folder);
    // "+ Add Document" options: the file name typed by the user; elsewhere the uploaded file's own name
    const base = (x.title || String(file.original_name || 'file').replace(/\.[A-Za-z0-9]{1,6}$/, '')).slice(0, 60);
    return { path, fy: x.fy, category: set.name, file_name: nameOf([sc, `FY${x.fy}`, set.tokenOf(x.slot, rg), base, String(file.id).slice(-6)], ext) };
  }
  return { unrouted: `The folder structure has no place for ${MODULE_LABEL[link.module] || link.module} files` };
}

module.exports = { ROOT_NAME, CATS, MORE_CATS, DM_CATS, dmFolderName, COMPANY_DOCS, MODULE_LABEL, CAT_OF, GST_DOCS, FIN_DOCS, OTHER_PAY, TDS_PARTS, safeName, stateName, periodName, regFolder, regDocFolder, plan, route, routeFile, fileName, taskPeriod };
