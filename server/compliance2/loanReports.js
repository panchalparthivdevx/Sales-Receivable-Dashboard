/**
 * Loans → Reports routes (30 Dec 2026): /loan-reports/* — the three reports of the user's "Loan Report Format.xlsx" (lib/loanReports.js)
 * and the one thing they keep: the EMI Paid Date / EMI Paid Amount of an instalment (Report 3). Mounted by loans.js with its helpers.
 * Their own prefix (like /loan-docs) so they never meet /loans/:id.
 *
 * Rights: everyone with the module sees the reports, for the companies in their scope; EMI payments are entered by the users who may
 * change loans (Initiator, Master data, Administer — loans.js WRITERS); read-only auditors only look. Every payment entered or changed
 * goes to the loan's change history and the module's audit trail.
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const S = require('./lib/service');
const LN = require('./lib/loans');
const LF = require('./lib/loanFd');
const LR = require('./lib/loanReports');

const schedKey = (sp, id) => `${sp}_loan_sched_${id}`;
const ratesKey = sp => `${sp}_loan_rates`;
const str = v => String(v ?? '').trim().slice(0, 60);

function mount(router, h, L) {
  const { gate, wrap, audit, store } = h;
  const { loadAll, findLoan, addHistory, canEdit, mustWrite, namesOf, WRITERS } = L;
  const todayOf = async sp => { const { meta } = await S.load(store, sp, ['meta']); return S.todayFor(sp, meta); };
  const filters = q => ({ entity: str(q.entity), category: str(q.category), type: str(q.type), lender: str(q.lender) });

  /** The loans the user may see, their names and their active schedules (one read per loan shown) */
  async function base(req) {
    const { sp, actor } = req.c2;
    const all = await loadAll(store, sp);
    const { org } = await S.load(store, sp, ['org']);
    const mine = all.loans.loans.filter(l => AC.canSeeEntity(actor, l.entity_id) && LR.SHOWN.includes(l.status));
    const scheds = {};
    await Promise.all(mine.map(async l => { scheds[l.id] = await store.read(schedKey(sp, l.id), null); }));
    return { sp, actor, loans: mine, scheds, names: namesOf(org, all), categories: LN.categoriesOf(all.categories), today: await todayOf(sp) };
  }

  router.get('/loan-reports/emi-monthly', gate(), wrap(async (req, res) => {
    const b = await base(req);
    const q = { ...filters(req.query), fy: str(req.query.fy), from: str(req.query.from), to: str(req.query.to) };
    res.json({ today: b.today, ...LR.monthlyEmi(b.loans, b.scheds, { names: b.names, categories: b.categories, today: b.today, q }) });
  }));

  router.get('/loan-reports/details', gate(), wrap(async (req, res) => {
    const b = await base(req);
    const q = { ...filters(req.query), period: str(req.query.period), month: str(req.query.month) };
    const fds = (await store.read(LF.KEY(b.sp), null)) || LF.EMPTY();
    const rates = (await store.read(ratesKey(b.sp), null)) || {};
    res.json({ today: b.today, ...LR.loanDetails(b.loans, b.scheds, { names: b.names, categories: b.categories, today: b.today, q, fds, rates }) });
  }));

  router.get('/loan-reports/emi-tds', gate(), wrap(async (req, res) => {
    const b = await base(req);
    const q = { ...filters(req.query), period: str(req.query.period), month: str(req.query.month) };
    const paid = (await store.read(LR.PAID_KEY(b.sp), null)) || LR.EMPTY_PAID();
    res.json({ today: b.today, can_edit: canEdit(b.actor), ...LR.emiTds(b.loans, b.scheds, { names: b.names, categories: b.categories, today: b.today, q, paid }) });
  }));

  /** EMI Paid Date / EMI Paid Amount of one instalment: { loan_id, due_date, paid_date, amount, remarks, rev } (both blank = clear) */
  router.put('/loan-reports/emi-paid', gate(WRITERS), wrap(async (req, res) => {
    mustWrite(req);
    const { sp, actor } = req.c2;
    const body = req.body || {};
    const due = str(body.due_date);
    if (!U.isDate(due)) throw U.httpError(400, 'Which instalment? The due date is missing');
    const out = await store.transaction(async tx => {
      const all = await loadAll(tx, sp);
      const loan = findLoan(all, req, body.loan_id);
      if (!LR.SHOWN.includes(loan.status)) throw U.httpError(400, `A ${loan.status.toLowerCase()} loan has no instalments to mark as paid`);
      const doc = (await tx.get(LR.PAID_KEY(sp), null)) || LR.EMPTY_PAID();
      const old = ((doc.loans || {})[loan.id] || {})[due] || null;
      const have = old ? old.rev || 0 : 0;
      if (Number(body.rev || 0) !== have) throw U.httpError(409, `This payment was changed${old ? ` by ${old.by} on ${U.istText(old.at)} IST` : ''} after you opened it — open the report again, then make your change`, { current_rev: have });
      const rows = LR.rowsOf(loan, await tx.get(schedKey(sp, loan.id), null)) || [];
      if (!old && !rows.some(r => r.date === due)) throw U.httpError(400, `No instalment of loan ${loan.loan_no} is due on ${LN.dmy(due)} in its repayment schedule`);
      const { meta } = await S.load(tx, sp, ['meta']);
      const c = LR.cleanPaid(body, { loan, today: S.todayFor(sp, meta) });
      if (c.clear && !LR.paidView(old)) throw U.httpError(400, 'Enter the EMI Paid Date and the EMI Paid Amount');
      const r = LR.applyPaid(doc, loan.id, due, c, actor);
      if (!r.changes) return { paid: LR.paidView(r.entry), rev: have, message: 'Nothing changed' };
      tx.set(LR.PAID_KEY(sp), doc);
      await addHistory(tx, sp, { ...loan, modified_at: r.entry.at }, actor, 'emi_paid', r.changes, c.remarks && r.changes.every(x => !x.field.endsWith('.remarks')) ? { reason: c.remarks } : {});
      const what = c.clear ? 'payment cleared' : old && LR.paidView(old) ? `payment changed to ${LN.inr(c.amount_paise)} paid ${LN.dmy(c.paid_date)}` : `paid ${LN.inr(c.amount_paise)} on ${LN.dmy(c.paid_date)}`;
      await audit(tx, req, { action: 'loan_emi_paid', object_type: 'loan', object_id: loan.id, entity_id: loan.entity_id, before: old ? { paid_date: old.paid_date, amount_paise: old.amount_paise } : null,
        after: { due_date: due, paid_date: r.entry.paid_date, amount_paise: r.entry.amount_paise }, summary: `Loan ${loan.loan_no}: EMI due ${LN.dmy(due)} — ${what}` });
      return { paid: LR.paidView(r.entry), rev: r.entry.rev, message: `Loan ${loan.loan_no}: EMI due ${LN.dmy(due)} — ${what}` };
    });
    res.json(out);
  }));
}

module.exports = { mount };
