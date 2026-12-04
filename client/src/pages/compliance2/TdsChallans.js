import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errMsg, openFile } from './api';
import { S, C, Btn, Note, Modal, Empty, dt, dtm } from './ui';
import { Panel, Notice, Stats, Toolbar, Badge, monthName } from './ui2';
import { TaskBlock } from './WorkspaceTabs';
import { amt, periodText, oneCompany, usePeriod, PeriodFilters, interestCalc, interestValue, isLate, pct, HoverTip, InterestTip, InterestGroupTip, INTEREST_RATE } from './TdsShared';

// TDS → Returns and Challans — server: tdsWorking.js (/tdsw/challans) + lib/tdsChallans.js.
// The working's transactions (Workings tab) grouped by section. The team ticks whole sections (pay in full) or opens a section and ticks
// single transactions (pay partly), clicks Submit, fills Challan Amount, Date of Deposit, BSR Code, Challan No. and attaches the challan,
// then Final Submit. The paid transactions then show those four values in the Workings tab. A transaction can be on one challan only;
// a wrong challan is cancelled with a reason (kept) and its transactions become payable again.
// Interest for late payment: 1.5% per month or part of a month, from the month of deduction to the month of payment, when the TDS is paid
// after the 7th of the next month (30 April for March). Each row carries its interest from the server (row.interest); hovering an interest
// amount shows the working. On the challan, each section's interest is entered as the Income Tax portal shows it (default: calculated),
// or left to be paid later — such transactions can be ticked again to pay just their interest.

const payable = r => !r.challan || (r.interest && r.interest.status === 'due');

export default function TdsChallans({ meta, org, params, stamp, onOpenTask, onGotoWorkings }) {
  const fy = params.fy || '';
  const entityId = oneCompany(org, params);
  const entity = org.entities.find(e => e.id === entityId);
  const P = usePeriod(fy);
  const { per } = P;
  const ready = !!(entityId && P.complete);
  const q = useMemo(() => ({ entity_id: entityId, fy, period: per.period, from: per.from, to: per.to }), [entityId, fy, per]);
  const [m, setM] = useState(null);
  const [w, setW] = useState(null);
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(() => new Set());
  const [open, setOpen] = useState({});
  const [form, setForm] = useState(false);                     // false | 'adjust' | 'tds' | 'interest'
  const [flowRows, setFlowRows] = useState([]);                 // the TDS rows of the running "Submit TDS challan" (after adjustments)
  const [flowNote, setFlowNote] = useState('');                 // adjustments made in it so far
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const loadMeta = useCallback(() => { if (!entityId) { setM(null); return Promise.resolve(); } return api.tdswMeta(entityId).then(setM).catch(e => setErr(errMsg(e))); }, [entityId]);
  const loadWorking = useCallback(() => {
    setSel(new Set());
    if (!ready) { setW(null); return Promise.resolve(); }
    return api.tdswWorking(q).then(setW).catch(e => { setW(null); setErr(errMsg(e)); });
  }, [ready, q]);
  const loadList = useCallback(() => { if (!entityId || !fy) { setList(null); return Promise.resolve(); } return api.tdswChallans({ entity_id: entityId, fy }).then(x => setList(x.challans)).catch(e => setErr(errMsg(e))); }, [entityId, fy]);
  useEffect(() => { setM(null); loadMeta(); }, [loadMeta]);
  useEffect(() => { loadWorking(); }, [loadWorking]);
  useEffect(() => { loadList(); }, [loadList]);

  const rows = useMemo(() => (w && w.rows) || [], [w]);
  const sections = useMemo(() => {
    const g = new Map();
    for (const r of rows) { const k = r.section || '—'; if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([section, list]) => ({
      section, rows: list, total: sum(list.map(r => r.tds)), paid: sum(list.filter(r => r.challan).map(r => r.paid_tds)), unpaidRows: list.filter(r => !r.challan),
      payRows: list.filter(payable), interest: sum(list.map(r => interestValue(r.interest))), rates: list.filter(r => isLate(r.interest)).map(r => r.interest.rate),
    }));
  }, [rows]);
  // TDS challans of the year with excess left (Challan Amount − TDS − interest − earlier adjustments): offered before a new TDS challan
  const excessList = useMemo(() => (list || []).filter(c => c.status === 'active' && c.excess_usable && c.excess > 0.005), [list]);
  useEffect(() => { if (form === 'adjust' && list && !excessList.length) setForm(flowRows.length ? 'tds' : false); }, [form, list, excessList, flowRows]);
  const chosen = rows.filter(r => sel.has(r.key));
  const chosenTds = chosen.filter(r => !r.challan);
  const chosenInt = chosen.filter(r => r.challan);
  const chosenTotal = sum(chosenTds.map(r => r.tds));
  const chosenIntTotal = sum(chosenInt.map(r => r.interest.amount));
  const chosenSections = new Set(chosenTds.map(r => r.section || '—'));
  const toggle = keys => setSel(s => { const n = new Set(s); const all = keys.every(k => n.has(k)); for (const k of keys) { if (all) n.delete(k); else n.add(k); } return n; });

  const filters = <PeriodFilters fy={fy} entity={entity} p={P} note="Tick a section to pay it in full, or open a section and tick single transactions to pay partly — then Submit TDS challan. Interest on late payments is paid afterwards on its own challan (Submit Interest challan). The transactions come from the Workings tab." />;
  if (!entityId) return <>{filters}<Note tone="info">Choose <b>one company</b> in the Company filter above.</Note>{tasks()}</>;
  if (!m) return <>{filters}{err ? <Note tone="error">{err}</Note> : <Empty>Loading…</Empty>}</>;
  if (!m.live) return <>{filters}<Note tone="info">Challans are paid against the Zoho working, so this works in the <b>Live</b> space only.</Note>{tasks()}</>;

  const ex = w && w.excluded;
  const pending = ex ? ex.pending.bill + ex.pending.vendor_credit + ex.pending.journal : 0;
  const unpaidTotal = sum(rows.filter(r => !r.challan).map(r => r.tds));
  const paidTotal = sum(rows.filter(r => r.challan).map(r => r.paid_tds));
  const intPaid = sum(rows.filter(r => r.interest && r.interest.status === 'paid').map(r => r.interest.paid));
  const intOpen = sum(rows.filter(r => r.interest && (r.interest.status === 'due' || r.interest.status === 'accruing')).map(r => r.interest.amount));
  const accruing = rows.some(r => r.interest && r.interest.status === 'accruing');
  const can = m.can.challan;
  const rateText = rates => { if (!rates.length) return '—'; const lo = Math.min(...rates), hi = Math.max(...rates); return lo === hi ? pct(lo) : `${pct(lo)} – ${pct(hi)}`; };
  return (
    <div>
      {filters}
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      {!m.mapping.accounts.length && <Notice tone="red">No TDS accounts are mapped for {m.entity.short_code} yet — do that in <b>Workings → Account mapping</b> and fetch the period first. <Btn small kind="ghost" onClick={onGotoWorkings}>Go to Workings</Btn></Notice>}
      {w && (w.missing.length > 0 || pending > 0) && m.mapping.accounts.length > 0 && <Notice>{w.missing.length > 0 && <>Not fetched from Zoho yet: <b>{w.missing.map(monthName).join(', ')}</b>. </>}{pending > 0 && <>{pending} document(s) are not read in detail yet ({Object.entries(ex.pending_months || {}).sort().map(([ym, p]) => `${monthName(ym)}: ${p.journal ? `${p.journal} journal(s)` : ''}${p.journal && (p.bill || p.vendor_credit) ? ', ' : ''}${p.bill ? `${p.bill} bill(s)` : ''}${p.bill && p.vendor_credit ? ', ' : ''}${p.vendor_credit ? `${p.vendor_credit} vendor credit(s)` : ''}`).join('; ')}). </>}Their transactions are not listed here until the fetch in Workings is complete. <Btn small kind="ghost" onClick={onGotoWorkings}>Go to Workings</Btn></Notice>}
      {w && (w.orphans || []).length > 0 && <Notice tone="red">{w.orphans.length} paid transaction(s) are no longer in Zoho's documents for this period: {w.orphans.slice(0, 6).map(o => `${o.type} ${o.number} ${amt(o.tds)} (challan ${o.challan.challan_no})`).join('; ')}. Check them in Zoho; cancel the challan below if it was recorded wrongly.</Notice>}
      {ready && w && rows.length > 0 && <Stats min={175} valueSize={24} items={[
        { label: 'TDS in the period', value: amt(w.totals.tds), sub: `${periodText(per)} · FY ${fy}` },
        { label: 'Interest in the Period', color: '#C58C2B',
          value: <HoverTip tip={<InterestGroupTip items={rows.map(r => r.interest)} title={`Interest working — ${periodText(per)}`} />} width={460}>{amt(sum([intPaid, intOpen]))}</HoverTip>,
          sub: <>Paid {amt(intPaid)} · not paid {amt(intOpen)}{accruing && <><br />Unpaid TDS is counted till today, {dt(w.today)}</>}</> },
        { label: 'Paid by challans', value: amt(paidTotal), sub: `${rows.filter(r => r.challan).length} transaction(s)`, color: '#249D98' },
        { label: 'Not paid yet', value: amt(unpaidTotal), sub: `${rows.filter(r => !r.challan).length} transaction(s)`, color: '#D85D70' },
        { label: 'Selected now', value: amt(chosenTotal), sub: <>TDS of {chosenTds.length} transaction(s) in {chosenSections.size} section(s){chosenInt.length > 0 && <><br />Interest due of {chosenInt.length}: {amt(chosenIntTotal)}</>}</>, color: '#6554C5' },
      ]} />}
      <Toolbar>
        <Btn kind="ghost" disabled={!rows.some(payable)} onClick={() => setSel(new Set(rows.filter(payable).map(r => r.key)))}>Select all sections (full payment)</Btn>
        <Btn kind="ghost" disabled={!rows.some(r => r.interest && r.interest.status === 'due')} onClick={() => setSel(new Set(rows.filter(r => r.interest && r.interest.status === 'due').map(r => r.key)))}>Select all interest due</Btn>
        <Btn kind="ghost" disabled={!sel.size} onClick={() => setSel(new Set())}>Clear selection</Btn>
        {can ? <>
          <Btn kind="primary" disabled={!chosenTds.length || chosenTotal <= 0} title={chosenTds.length && chosenTotal <= 0 ? 'The selection adds up to no TDS' : chosenTds.length ? '' : 'Tick transactions whose TDS is not paid'} onClick={() => { setErr(''); setMsg(''); setFlowRows(chosenTds); setFlowNote(''); setForm(excessList.length ? 'adjust' : 'tds'); }}>Submit TDS challan{chosenTds.length ? ` — ${amt(chosenTotal)}` : ''}</Btn>
          <Btn kind="primary" disabled={!chosenInt.length} title={chosenInt.length ? '' : 'Tick transactions marked "interest not paid" (their TDS is paid)'} onClick={() => { setErr(''); setMsg(''); setForm('interest'); }} style={chosenInt.length ? { background: '#C58C2B', borderColor: '#C58C2B' } : undefined}>Submit Interest challan{chosenInt.length ? ` — ${amt(chosenIntTotal)}` : ''}</Btn>
        </> : <span style={S.muted}>Recording a challan needs the Prepare or File right.</span>}
      </Toolbar>
      <Panel title="Section wise transactions" note={<>TDS and interest are paid on <b>separate challans</b>: <b>Submit TDS challan</b> pays the TDS of the ticked transactions; the late ones then show <b>interest not paid</b> — tick them (or <b>Select all interest due</b>) and use <b>Submit Interest challan</b> with the interest as per the Income Tax portal. Paid transactions cannot be selected again. Vendor credits (negative) reduce the TDS of their section. Interest: {pct(INTEREST_RATE)} per month or part of a month from the month of deduction to the month of payment, when TDS is paid after the 7th of the next month (30 April for March); unpaid TDS is counted till today. Hover an interest amount for its working.</>}>
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: '#485570' }}>
            <thead><tr>{['', 'Section', 'Transactions', 'TDS Amount', 'Interest %', 'Interest Amount', 'Paid', 'Not paid', 'Selected', ''].map((h, i) => <th key={i} style={{ ...th, textAlign: i >= 3 && i <= 8 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
            <tbody>
              {!ready && <tr><td colSpan={10} style={empty}>Select the company, financial year and period above.</td></tr>}
              {ready && !w && !err && <tr><td colSpan={10} style={empty}>Loading…</td></tr>}
              {ready && w && !rows.length && <tr><td colSpan={10} style={empty}>{m.mapping.accounts.length ? 'No TDS transactions in this period (fetch it in Workings first).' : 'Map the TDS accounts in Workings first.'}</td></tr>}
              {sections.map(s => {
                const keys = s.payRows.map(r => r.key);
                const nSel = keys.filter(k => sel.has(k)).length;
                const selInt = s.payRows.filter(r => r.challan && sel.has(r.key)).length;
                const isOpen = !!open[s.section];
                return (
                  <React.Fragment key={s.section}>
                    <tr style={{ background: nSel ? '#F7F5FE' : undefined }}>
                      <td style={{ ...td, width: 34 }}><input type="checkbox" aria-label={`Pay section ${s.section}`} disabled={!keys.length} checked={!!keys.length && nSel === keys.length} ref={el => { if (el) el.indeterminate = nSel > 0 && nSel < keys.length; }} onChange={() => toggle(keys)} /></td>
                      <td style={td}><b>{s.section}</b> {!keys.length ? <Badge tone="green">Paid</Badge> : !s.unpaidRows.length ? <Badge tone="amber">Interest due</Badge> : null}</td>
                      <td style={td}>{s.rows.length}{s.unpaidRows.length !== s.rows.length && <small style={{ color: C.muted }}> ({s.unpaidRows.length} not paid)</small>}</td>
                      <td style={{ ...td, ...S.num }}>{amt(s.total)}</td>
                      <td style={{ ...td, ...S.num }}>{rateText(s.rates)}</td>
                      <td style={{ ...td, ...S.num }}><HoverTip tip={<InterestGroupTip items={s.rows.map(r => r.interest)} title={`Interest working — ${s.section}`} />} width={460}>{s.interest ? amt(s.interest) : '—'}</HoverTip></td>
                      <td style={{ ...td, ...S.num }}>{s.paid ? amt(s.paid) : '—'}</td>
                      <td style={{ ...td, ...S.num }}>{amt(sum(s.unpaidRows.map(r => r.tds)))}</td>
                      <td style={{ ...td, ...S.num, fontWeight: nSel ? 700 : 400 }}>{nSel - selInt ? amt(sum(s.unpaidRows.filter(r => sel.has(r.key)).map(r => r.tds))) : nSel ? '' : '—'}{selInt > 0 && <small style={{ display: 'block', fontWeight: 400, color: C.muted }}>+ interest of {selInt}</small>}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}><Btn small kind="ghost" aria-expanded={isOpen} onClick={() => setOpen(o => ({ ...o, [s.section]: !o[s.section] }))}>{isOpen ? 'Hide transactions ▴' : 'Transactions ▾'}</Btn></td>
                    </tr>
                    {isOpen && <tr><td colSpan={10} style={{ ...td, background: '#FAFBFE', padding: '6px 10px 12px 34px' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                        <thead><tr>{['', 'Date', 'Vendor Name', 'PAN of Vendor', 'Transaction Type', 'Bill Number', 'Basic Amount', 'TDS Amount', 'Interest %', 'Interest Amount', 'Challan'].map((h, i) => <th key={i} style={{ ...th, background: 'transparent', textAlign: i >= 6 && i <= 9 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
                        <tbody>{s.rows.map(r => {
                          const it = r.interest;
                          const can2 = payable(r);
                          return (
                            <tr key={r.key} style={{ background: sel.has(r.key) ? '#F1EEFD' : undefined, color: r.challan && !can2 ? C.muted : undefined }}>
                              <td style={{ ...td, width: 30 }}><input type="checkbox" aria-label={r.challan ? `Pay the interest of ${r.type} ${r.number}` : `Pay ${r.type} ${r.number}`} disabled={!can2} checked={sel.has(r.key)} onChange={() => toggle([r.key])} /></td>
                              <td style={{ ...td, whiteSpace: 'nowrap' }}>{dt(r.date)}</td><td style={td}>{r.vendor_name || (r.party_label ? <span style={{ color: C.muted }}>{r.party_label}</span> : '—')}</td><td style={td}>{r.pan || '—'}</td><td style={td}>{r.type}</td><td style={td}>{r.number}</td>
                              <td style={{ ...td, ...S.num }}>{r.basic === null ? '—' : amt(r.basic)}</td>
                              <td style={{ ...td, ...S.num, color: r.tds < 0 ? C.red : undefined }}>{amt(r.tds)}{r.paid_changed && <small style={{ display: 'block', color: C.red }}>paid {amt(r.paid_tds)}</small>}</td>
                              <td style={{ ...td, ...S.num }}>{isLate(it) ? pct(it.rate) : '—'}</td>
                              <td style={{ ...td, ...S.num }}>
                                <HoverTip tip={<InterestTip i={it} challan={r.challan} />}>{isLate(it) ? amt(interestValue(it)) : '—'}</HoverTip>
                                {it && it.status === 'accruing' && <small style={{ display: 'block', color: '#C58C2B' }}>till today</small>}
                                {it && it.status === 'due' && <small style={{ display: 'block', color: C.red }}>not paid</small>}
                                {it && it.status === 'paid' && <small style={{ display: 'block', color: '#27846B' }}>paid{Math.abs(it.paid - it.amount) > 0.004 ? ` · calc. ${amt(it.amount)}` : ''}</small>}
                              </td>
                              <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.challan ? <>No. {r.challan.challan_no} · {dt(r.challan.deposit_date)}{r.challan_adjusted && <small style={{ display: 'block', color: '#6554C5' }}>adjusted from its excess</small>}</> : <span style={{ color: C.muted }}>Not paid</span>}
                                {it && it.status === 'paid' && it.paid_on && it.paid_on.id !== (r.challan && r.challan.id) && <small style={{ display: 'block', color: C.muted }}>interest: No. {it.paid_on.challan_no} · {dt(it.paid_on.deposit_date)}</small>}</td>
                            </tr>
                          );
                        })}</tbody>
                      </table>
                    </td></tr>}
                  </React.Fragment>
                );
              })}
              {sections.length > 0 && <tr style={{ background: '#F8F9FD', fontWeight: 700 }}>
                <td style={td} /><td style={td}>Total</td><td style={td}>{rows.length}</td><td style={{ ...td, ...S.num }}>{amt(w.totals.tds)}</td>
                <td style={{ ...td, ...S.num }}>{rateText(sections.flatMap(s => s.rates))}</td>
                <td style={{ ...td, ...S.num }}><HoverTip tip={<InterestGroupTip items={rows.map(r => r.interest)} title="Interest working — all sections" />} width={460}>{amt(sum([intPaid, intOpen]))}</HoverTip></td>
                <td style={{ ...td, ...S.num }}>{amt(paidTotal)}</td><td style={{ ...td, ...S.num }}>{amt(unpaidTotal)}</td><td style={{ ...td, ...S.num }}>{chosen.length ? amt(chosenTotal) : '—'}</td><td style={td} />
              </tr>}
            </tbody>
          </table>
        </div>
      </Panel>
      <ChallanList list={list} fy={fy} entity={m.entity} canCancel={m.can.cancel} onErr={setErr} onChanged={t => { setMsg(t); loadWorking(); loadList(); }} />
      {tasks()}
      {form === 'adjust' && <AdjustModal fy={fy} per={per} q={q} entity={m.entity} rows={flowRows} challans={excessList} note={flowNote}
        onClose={closeFlow} onSkip={() => setForm('tds')}
        onAdjusted={async (rest, text) => {
          const note = `${flowNote ? `${flowNote} ` : ''}${text}`;
          setFlowNote(note); setFlowRows(rest);
          await Promise.all([loadList(), loadWorking()]);
          if (!rest.length) { setForm(false); setFlowNote(''); setMsg(`${note} No new challan is needed.`); }
        }} />}
      {(form === 'tds' || form === 'interest') && <SubmitModal kind={form} meta={meta} fy={fy} per={per} q={q} entity={m.entity} rows={form === 'interest' ? chosenInt : flowRows} note={form === 'tds' ? flowNote : ''} onClose={closeFlow}
        onDone={c => {
          setForm(false);
          const later = (c.sections || []).filter(s => s.interest_mode === 'later');
          setMsg(c.kind === 'interest'
            ? `Interest challan ${c.challan_no} submitted: interest ${amt(c.interest_total)} (as per the Income Tax portal; calculated ${amt(c.interest_calc_total)}) for ${c.transactions} transaction(s).`
            : `${flowNote ? `${flowNote} ` : ''}TDS challan ${c.challan_no} submitted for ${c.transactions} transaction(s), TDS ${amt(c.selected_total)}. The Workings tab now shows its Challan Amount, Date of Deposit, BSR Code and Challan No. on those transactions.${later.length ? ` Paid late: interest ${amt(sum(later.map(s => s.interest_calc)))} (calculated) is now "interest not paid" — tick those transactions (or Select all interest due) and use Submit Interest challan.` : ''}`);
          setFlowNote('');
          loadWorking(); loadList();
        }} />}
    </div>
  );

  function closeFlow() {
    setForm(false);
    if (flowNote) { setMsg(`${flowNote} The other selected transactions are not paid yet.`); setFlowNote(''); }
  }
  function tasks() {
    return <TaskBlock title="Monthly TDS deposit and statement tasks" params={params} categories={['TDS/TCS']} stamp={stamp} onOpenTask={onOpenTask} note="A monthly TDS deposit task can be closed once a challan with its copy is submitted here for transactions of that month. Owner, Approver, Status and Flags in the filter bar apply to this list." />;
  }
}

const sum = a => Math.round(a.reduce((s, x) => s + (Number(x) || 0), 0) * 100) / 100;
const th = { ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '10px', whiteSpace: 'nowrap' };
const td = { ...S.td, padding: '8px 10px', borderColor: '#EDF0F6', verticalAlign: 'middle' };
const empty = { ...S.td, textAlign: 'center', color: C.muted, padding: '1.4rem' };
const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const twoDp = v => Math.abs(Number(v) * 100 - Math.round(Number(v) * 100)) < 1e-6;

/**
 * Submit → the challan's details and copy → Final Submit. Two kinds, paid separately:
 *   kind 'tds'      — the TDS of transactions not paid yet; the interest of late ones is shown for information and stays "not paid"
 *   kind 'interest' — the interest of transactions whose TDS is paid, as the Income Tax portal shows it (default: calculated)
 */
function SubmitModal({ kind, meta, fy, per, q, entity, rows, note, onClose, onDone }) {
  const isInt = kind === 'interest';
  const [f, setF] = useState({ amount: '', deposit_date: '', bsr_code: '', challan_no: '' });
  const [amountTyped, setAmountTyped] = useState(false);
  const [portal, setPortal] = useState({});                   // section → typed interest (interest challan)
  const [file, setFile] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const dep = isYmd(f.deposit_date) ? f.deposit_date : '';
  const minDate = isInt ? rows.reduce((mx, r) => (r.interest.upto > mx ? r.interest.upto : mx), '') : '';
  const bySection = useMemo(() => {
    const g = new Map();
    for (const r of rows) {
      const k = r.section || '—';
      const x = g.get(k) || { section: k, count: 0, tds: 0, items: [], paidOn: new Set() };
      x.count++;
      if (isInt) { x.items.push(r.interest); x.paidOn.add(r.interest.upto); }      // fixed by the TDS challan's Date of Deposit
      else {
        x.tds = sum([x.tds, r.tds]);
        const i = dep ? interestCalc(r.date, r.tds, dep) : null;
        x.items.push(i && { base: r.tds, from: r.date, due: i.due, upto: dep, basis: 'deposit', months: i.months, rate: i.rate, amount: i.amount, status: i.months ? 'due' : 'none' });
      }
      g.set(k, x);
    }
    return [...g.values()].sort((a, b) => a.section.localeCompare(b.section)).map(x => {
      const known = x.items.every(Boolean);
      return { ...x, known, calc: known ? sum(x.items.map(i => i.amount)) : null };
    });
  }, [rows, dep, isInt]);
  const tdsTotal = sum(bySection.map(s => s.tds));
  const calcTotal = bySection.every(s => s.known) ? sum(bySection.map(s => s.calc)) : null;
  const portalOf = s => (!(s.calc > 0) ? '' : portal[s.section] !== undefined ? portal[s.section] : String(s.calc));
  const interestTotal = isInt ? sum(bySection.map(s => Number(portalOf(s)) || 0)) : 0;
  const due = isInt ? interestTotal : tdsTotal;
  const amountText = amountTyped ? f.amount : String(due);
  const amount = Number(amountText);
  const diff = amountText !== '' && Number.isFinite(amount) ? sum([amount, -due]) : null;
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const today = meta.today_ist || meta.today;
  const paidOnText = s => { const d = [...s.paidOn].sort(); return d.length ? (d.length === 1 ? dt(d[0]) : `${dt(d[0])} – ${dt(d[d.length - 1])}`) : '—'; };
  const submit = async () => {
    setErr('');
    const miss = [];
    if (!(amount > 0)) miss.push('Challan Amount');
    if (!f.deposit_date) miss.push('Date of Deposit');
    if (!f.bsr_code.trim()) miss.push('BSR Code');
    if (!f.challan_no.trim()) miss.push('Challan No.');
    if (!file) miss.push('Challan Attachment');
    if (miss.length) { setErr(`Fill in: ${miss.join(', ')} (all compulsory)`); return; }
    if (!/^\d{7}$/.test(f.bsr_code.trim())) { setErr('BSR Code must be 7 digits'); return; }
    if (!/^\d{1,5}$/.test(f.challan_no.trim())) { setErr('Challan No. (challan serial number) must be up to 5 digits'); return; }
    const interest = {};
    if (isInt) {
      if (minDate && f.deposit_date < minDate) { setErr(`The interest challan cannot be dated before the TDS was paid (${dt(minDate)})`); return; }
      for (const s of bySection) {
        if (!(s.calc > 0)) continue;
        const raw = portalOf(s), v = Number(raw);
        if (raw === '' || !Number.isFinite(v) || v < 0) { setErr(`${s.section}: enter the interest as per the Income Tax portal (₹0 or more)`); return; }
        if (!twoDp(v)) { setErr(`${s.section}: the interest can have at most 2 decimals`); return; }
        interest[s.section] = { mode: 'now', amount: v };
      }
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('entity_id', entity.id); form.append('kind', 'challan'); form.append('file', file);
      const up = await api.uploadFile(form);
      const { challan } = await api.tdswChallan({ ...q, kind, keys: rows.map(r => r.key), amount, deposit_date: f.deposit_date, bsr_code: f.bsr_code.trim(), challan_no: f.challan_no.trim(), file_id: up.file.id, ...(isInt ? { interest } : {}) });
      onDone(challan);
    } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };
  const heads = isInt ? ['Section', 'Transactions', 'TDS paid on', 'Interest calculated', 'Interest as per Income Tax portal'] : ['Section', 'Transactions', 'TDS Amount', 'Interest at this Date of Deposit (separate challan)'];
  return (
    <Modal title={`${isInt ? 'Interest challan' : 'TDS challan'} · ${entity.short_code} · FY ${fy}`} onClose={busy ? () => {} : onClose} width={isInt ? 900 : 780}>
      {note && <Note tone="ok" style={{ marginTop: 0 }}>{note} A new challan is needed for the rest:</Note>}
      <p style={{ ...S.muted, marginTop: 0 }}>{periodText(per)} — {isInt ? `interest of ${rows.length} transaction(s) whose TDS is paid` : `TDS of ${rows.length} transaction(s)`}:</p>
      <div className="c2-scroll" style={{ overflow: 'auto', marginBottom: 10 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>{heads.map((h, i) => <th key={h} style={{ ...th, textAlign: i >= 2 && (isInt ? i >= 3 : true) ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>
            {bySection.map(s => (
              <tr key={s.section}>
                <td style={td}><b>{s.section}</b></td>
                <td style={td}>{s.count}</td>
                {isInt ? <td style={{ ...td, whiteSpace: 'nowrap' }}>{paidOnText(s)}</td> : <td style={{ ...td, ...S.num }}>{amt(s.tds)}</td>}
                <td style={{ ...td, ...S.num }}>{s.known ? <HoverTip tip={<InterestGroupTip items={s.items} title={`Interest working — ${s.section}`} />} width={460}>{s.calc ? amt(s.calc) : '₹0'}</HoverTip> : <span style={{ color: C.muted, fontSize: 12 }}>enter the Date of Deposit</span>}</td>
                {isInt && <td style={{ ...td, textAlign: 'right' }}>
                  <input type="number" min="0" step="0.01" aria-label={`Interest for ${s.section} as per the Income Tax portal`} disabled={!(s.calc > 0)} value={portalOf(s)} placeholder={s.calc > 0 ? '' : 'no interest'}
                    onChange={e => { const v = e.target.value; setPortal(x => ({ ...x, [s.section]: v })); }} style={{ ...S.input, width: 140, textAlign: 'right' }} />
                  {s.calc > 0 && portalOf(s) !== '' && Math.abs(Number(portalOf(s)) - s.calc) > 0.004 && <small style={{ display: 'block', color: Number(portalOf(s)) < s.calc ? '#947029' : C.red }}>{Number(portalOf(s)) < s.calc ? `${amt(sum([s.calc, -Number(portalOf(s))]))} less than calculated` : `${amt(sum([Number(portalOf(s)), -s.calc]))} more than calculated`}</small>}
                </td>}
              </tr>
            ))}
            <tr style={{ fontWeight: 700, background: '#F8F9FD' }}>
              <td style={td}>Total</td><td style={td}>{rows.length}</td>
              {isInt ? <td style={td} /> : <td style={{ ...td, ...S.num }}>{amt(tdsTotal)}</td>}
              <td style={{ ...td, ...S.num }}>{calcTotal === null ? '—' : amt(calcTotal)}</td>
              {isInt && <td style={{ ...td, ...S.num }}>{amt(interestTotal)}</td>}
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ ...S.small, marginTop: 0 }}>{isInt
        ? <>Interest is {pct(INTEREST_RATE)} per month or part of a month, from the month of deduction to the month the TDS was paid (30 April is the due date for March). Enter the interest <b>as the Income Tax portal shows it</b> — it is sometimes lower than calculated. This challan pays only interest.</>
        : <>This challan pays only the <b>TDS</b>. If it is deposited after the 7th of the next month (30 April for March), the interest shown above is left <b>not paid</b> on those transactions — pay it afterwards with <b>Submit Interest challan</b>.</>}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, background: '#FAFBFE', border: '1px solid #EDF0F6', borderRadius: 12, padding: 14 }}>
        <label><span style={S.label}>Date of Deposit *</span><input type="date" min={minDate || undefined} max={today} value={f.deposit_date} onChange={e => set('deposit_date', e.target.value)} style={S.input} /></label>
        <label><span style={S.label}>Challan Amount (₹) *</span><input type="number" min="0" step="0.01" value={amountText} onChange={e => { setAmountTyped(true); set('amount', e.target.value); }} style={S.input} /></label>
        <label><span style={S.label}>BSR Code *</span><input inputMode="numeric" maxLength={7} placeholder="7 digits" value={f.bsr_code} onChange={e => set('bsr_code', e.target.value.replace(/\D/g, ''))} style={S.input} /></label>
        <label><span style={S.label}>Challan No. *</span><input inputMode="numeric" maxLength={5} placeholder="Challan serial no." value={f.challan_no} onChange={e => set('challan_no', e.target.value.replace(/\D/g, ''))} style={S.input} /></label>
        <label style={{ gridColumn: '1 / -1' }}><span style={S.label}>Challan Attachment *</span><input type="file" accept=".pdf,.png,.jpg,.jpeg" aria-label="Challan Attachment" onChange={e => setFile(e.target.files[0] || null)} style={{ fontSize: 13 }} /></label>
      </div>
      {amountTyped && amountText !== String(due) && <p style={{ ...S.small, marginBottom: 0 }}><button type="button" onClick={() => { setAmountTyped(false); set('amount', ''); }} style={{ background: 'none', border: 0, padding: 0, color: C.lav, cursor: 'pointer', textDecoration: 'underline', fontSize: 'inherit' }}>Use {amt(due)} ({isInt ? 'the interest' : 'the TDS'}) as the Challan Amount</button></p>}
      {diff !== null && diff !== 0 && <p style={{ ...S.small, color: diff < 0 ? C.red : C.muted }}>{diff > 0 ? `The challan is ${amt(diff)} more than the ${isInt ? 'interest' : 'TDS'} selected (late fee / other).` : `The challan is ${amt(-diff)} less than the ${isInt ? 'interest' : 'TDS'} selected — allowed only for rounding (up to ₹1 per section).`}</p>}
      {err && <Note tone="error" style={{ marginTop: 10 }}>{err}</Note>}
      <div style={{ ...S.row, marginTop: 12 }}>
        <Btn kind="primary" disabled={busy} onClick={submit}>{busy ? 'Submitting…' : 'Final Submit'}</Btn>
        <Btn kind="ghost" disabled={busy} onClick={onClose}>Back</Btn>
      </div>
    </Modal>
  );
}

/**
 * Before a new TDS challan: TDS challans of the year that were paid for more than their TDS. The selected transactions (or some of them)
 * can be adjusted against that excess — they become paid by that challan — and only the rest needs a new challan.
 */
function AdjustModal({ fy, per, q, entity, rows, challans, note, onClose, onSkip, onAdjusted }) {
  const [cid, setCid] = useState(challans[0] ? challans[0].id : '');
  const c = challans.find(x => x.id === cid) || challans[0];
  const order = useMemo(() => [...rows].sort((a, b) => (b.tds < 0) - (a.tds < 0) || String(a.date).localeCompare(String(b.date)) || a.tds - b.tds), [rows]);
  const fit = ch => { const s = new Set(); let tot = 0; if (!ch) return s; for (const r of order) { if (sum([tot, r.tds]) <= ch.excess + 0.001) { s.add(r.key); tot = sum([tot, r.tds]); } } return s; };
  const [tick, setTick] = useState(() => fit(c));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!challans.some(x => x.id === cid) && challans[0]) setCid(challans[0].id); }, [challans, cid]);
  const choose = id => { setCid(id); setTick(fit(challans.find(x => x.id === id))); setErr(''); };
  // when the rows change (after an adjustment), tick again what fits
  const rowKeys = rows.map(r => r.key).join('|');
  useEffect(() => { setTick(fit(c)); }, [rowKeys, c && c.id, c && c.excess]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return null;
  const picked = order.filter(r => tick.has(r.key));
  const total = sum(picked.map(r => r.tds));
  const left = sum([c.excess, -total]);
  const over = sum([total, -c.excess]) > 1;
  const rest = rows.filter(r => !tick.has(r.key));
  const toggle = k => setTick(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      await api.tdswAdjust(c.id, { ...q, keys: picked.map(r => r.key) });
      onAdjusted(rest, `${amt(total)} TDS of ${picked.length} transaction(s) adjusted against the excess of challan ${c.challan_no} (${dt(c.deposit_date)}) — ${amt(Math.max(0, left))} excess left on it.`);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };
  return (
    <Modal title={`Excess on earlier TDS challans · ${entity.short_code} · FY ${fy}`} onClose={busy ? () => {} : onClose} width={980}>
      {note && <Note tone="ok" style={{ marginTop: 0 }}>{note}</Note>}
      <p style={{ marginTop: 0, fontSize: 13 }}>These TDS challans were paid for <b>more than their TDS</b>. You can adjust the selected transactions against that excess — they are then paid by that challan (its Date of Deposit, BSR Code and Challan No.) — and prepare a new challan only for the rest.</p>
      <div className="c2-scroll" style={{ overflow: 'auto', marginBottom: 12 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>{['', 'Challan No.', 'BSR Code', 'Date of Deposit', 'Challan Amount', 'TDS paid', 'Interest paid', 'Adjusted earlier', 'Excess available'].map((h, i) => <th key={i} style={{ ...th, textAlign: i >= 4 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>{challans.map(x => (
            <tr key={x.id} style={{ background: x.id === c.id ? '#F7F5FE' : undefined, cursor: 'pointer' }} onClick={() => choose(x.id)}>
              <td style={{ ...td, width: 30 }}><input type="radio" name="excess-challan" aria-label={`Use the excess of challan ${x.challan_no}`} checked={x.id === c.id} onChange={() => choose(x.id)} /></td>
              <td style={td}><b>{x.challan_no}</b></td><td style={td}>{x.bsr_code}</td><td style={{ ...td, whiteSpace: 'nowrap' }}>{dt(x.deposit_date)}</td>
              <td style={{ ...td, ...S.num }}>{amt(x.amount)}</td><td style={{ ...td, ...S.num }}>{amt(sum([x.tds_paid, -x.adjusted_total]))}</td><td style={{ ...td, ...S.num }}>{x.interest_total ? amt(x.interest_total) : '—'}</td>
              <td style={{ ...td, ...S.num }}>{x.adjusted_total ? amt(x.adjusted_total) : '—'}</td><td style={{ ...td, ...S.num, fontWeight: 700, color: '#249D98' }}>{amt(x.excess)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <b style={{ fontSize: 13 }}>Selected transactions — tick the ones to adjust against challan {c.challan_no}</b>
      <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: 300, margin: '6px 0 10px', border: '1px solid #EDF0F6', borderRadius: 10 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr>{['', 'Date', 'Vendor Name', 'Section', 'Transaction Type', 'Bill Number', 'TDS Amount', `Interest at ${dt(c.deposit_date)}`].map((h, i) => <th key={i} style={{ ...th, position: 'sticky', top: 0, textAlign: i >= 6 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>{order.map(r => {
            const i = interestCalc(r.date, r.tds, c.deposit_date);
            return (
              <tr key={r.key} style={{ background: tick.has(r.key) ? '#F1EEFD' : undefined }}>
                <td style={{ ...td, width: 30 }}><input type="checkbox" aria-label={`Adjust ${r.type} ${r.number}`} checked={tick.has(r.key)} onChange={() => toggle(r.key)} /></td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{dt(r.date)}{r.date > c.deposit_date && <small style={{ display: 'block', color: '#947029' }} title="Deducted after this challan was deposited — the TDS is paid in advance">after the deposit date</small>}</td><td style={td}>{r.vendor_name || r.party_label || '—'}</td><td style={td}>{r.section}</td><td style={td}>{r.type}</td><td style={td}>{r.number}</td>
                <td style={{ ...td, ...S.num, color: r.tds < 0 ? C.red : undefined }}>{amt(r.tds)}</td>
                <td style={{ ...td, ...S.num }}>{i.months ? <>{pct(i.rate)} = {amt(i.amount)}</> : '—'}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p style={{ fontSize: 13, margin: '0 0 6px' }}>
        Adjust <b>{amt(total)}</b> ({picked.length} transaction(s)) against challan <b>{c.challan_no}</b> — excess {amt(c.excess)} → <b style={{ color: over ? C.red : '#249D98' }}>{amt(left)}</b> left.
        {rest.length > 0 && <> The other {rest.length} transaction(s) ({amt(sum(rest.map(r => r.tds)))}) go on a new challan.</>}
      </p>
      {over && <Note tone="error">The ticked TDS is {amt(sum([total, -c.excess]))} more than the excess — untick some transactions.</Note>}
      <p style={{ ...S.small, marginTop: 0 }}>Interest: a transaction adjusted here counts as paid on {dt(c.deposit_date)}. If that is after the 7th of the next month (30 April for March), its interest stays <b>not paid</b> — pay it with <b>Submit Interest challan</b>. An adjustment can be undone from the challan list (Adjustments).</p>
      {err && <Note tone="error">{err}</Note>}
      <div style={{ ...S.row, marginTop: 10 }}>
        <Btn kind="primary" disabled={busy || !picked.length || total <= 0 || over} onClick={go}>{busy ? 'Adjusting…' : `Adjust against challan ${c.challan_no}`}</Btn>
        <Btn kind="ghost" disabled={busy} onClick={onSkip}>{note ? 'Prepare a new challan for the rest' : 'Skip — prepare a new challan'}</Btn>
        <Btn kind="ghost" disabled={busy} onClick={onClose}>Back</Btn>
      </div>
    </Modal>
  );
}

/** Adjustments made against a challan's excess — undo one (file or approve, with a reason): its transactions are payable again */
function AdjustmentsModal({ c, entity, canUndo, onClose, onErr, onChanged }) {
  const undo = async a => {
    const why = window.prompt(`Why is this adjustment undone? Its ${a.count} transaction(s) (${amt(a.tds)}) become not paid again and the excess of challan ${c.challan_no} goes back up.`);
    if (!why) return;
    try { await api.tdswAdjustCancel(c.id, a.id, { entity_id: entity.id, reason: why }); onChanged(`Adjustment of ${amt(a.tds)} against challan ${c.challan_no} undone — its ${a.count} transaction(s) are payable again.`); }
    catch (e) { onErr(errMsg(e)); }
  };
  return (
    <Modal title={`Adjustments against challan ${c.challan_no} · ${dt(c.deposit_date)}`} onClose={onClose} width={820}>
      <p style={{ marginTop: 0, fontSize: 13 }}>Challan {amt(c.amount)} · TDS paid with it {amt(sum([c.tds_paid, -c.adjusted_total]))} · interest {amt(c.interest_total || 0)} · adjusted {amt(c.adjusted_total)} · <b>excess left {amt(c.excess)}</b></p>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead><tr>{['Adjusted on', 'By', 'Transactions', 'Months', 'Sections', 'TDS', ''].map((h, i) => <th key={i} style={{ ...th, textAlign: i === 5 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
        <tbody>{c.adjustments.map(a => (
          <tr key={a.id} style={{ color: a.status === 'cancelled' ? C.muted : undefined, textDecoration: a.status === 'cancelled' ? 'line-through' : undefined }}>
            <td style={{ ...td, whiteSpace: 'nowrap' }}>{dtm(a.at)}</td><td style={td}>{a.by}</td><td style={td}>{a.count}</td><td style={td}>{a.months.map(monthName).join(', ')}</td>
            <td style={td}>{a.sections.map(s => `${s.section} ${amt(s.tds)}`).join(', ')}</td><td style={{ ...td, ...S.num }}>{amt(a.tds)}</td>
            <td style={{ ...td, textDecoration: 'none' }}>{a.status === 'cancelled' ? <span title={`${a.cancel_reason} — ${a.cancelled_by}, ${dtm(a.cancelled_at)}`}><Badge tone="grey">Undone</Badge></span> : canUndo && c.status === 'active' ? <Btn small kind="danger" onClick={() => undo(a)}>Undo</Btn> : null}</td>
          </tr>
        ))}</tbody>
      </table>
    </Modal>
  );
}

/** Challans submitted in the financial year (newest deposit first); cancelled ones stay listed */
function ChallanList({ list, fy, entity, canCancel, onErr, onChanged }) {
  const cancel = async c => {
    const why = window.prompt(`Why is challan ${c.challan_no} cancelled? Its ${c.transactions} transaction(s) become payable again; the record is kept.`);
    if (!why) return;
    try { await api.tdswCancel(c.id, { entity_id: entity.id, reason: why }); onChanged(`Challan ${c.challan_no} cancelled — its transactions can be paid again.`); }
    catch (e) { onErr(errMsg(e)); }
  };
  const [adjOf, setAdjOf] = useState(null);
  const intTip = c => (
    <span style={{ display: 'grid', gap: 4 }}>
      <b>Interest on challan {c.challan_no}</b>
      {c.sections.map(s => <span key={s.section}><b>{s.section}</b>: {s.interest_mode === 'later' ? `calculated ${amt(s.interest_calc)} — left to be paid on a separate challan` : s.interest_calc || s.interest ? `calculated ${amt(s.interest_calc || 0)} · paid as per Income Tax portal ${amt(s.interest || 0)}${s.interest_only_count ? ` (interest only for ${s.interest_only_count})` : ''}` : 'no interest (paid in time)'}</span>)}
    </span>
  );
  return (
    <Panel title={`Challans submitted — FY ${fy || '…'}`}>
      {!list ? <Empty>Loading…</Empty> : !list.length ? <span style={S.muted}>No challan submitted for {entity.short_code} in FY {fy} yet.</span> : (
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: '#485570' }}>
            <thead><tr>{['Date of Deposit', 'Challan No.', 'BSR Code', 'Challan Amount', 'TDS paid', 'Interest paid', 'Excess left', 'Sections', 'Transactions', 'Months', 'Challan', 'Submitted by', ''].map((h, i) => <th key={h || i} style={{ ...th, textAlign: i >= 3 && i <= 6 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
            <tbody>{list.map(c => (
              <tr key={c.id} style={{ color: c.status === 'cancelled' ? C.muted : undefined, textDecoration: c.status === 'cancelled' ? 'line-through' : undefined }}>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{dt(c.deposit_date)}</td><td style={td}><b>{c.challan_no}</b>{" "}{(c.kind || (c.interest_only ? 'interest' : 'tds')) === 'interest' ? <Badge tone="amber">Interest</Badge> : c.kind === 'tds_and_interest' ? <Badge>TDS + interest</Badge> : <Badge>TDS</Badge>}</td><td style={td}>{c.bsr_code}</td>
                <td style={{ ...td, ...S.num }}>{amt(c.amount)}</td><td style={{ ...td, ...S.num }}>{amt(c.tds_paid ?? c.selected_total)}{c.adjusted_total > 0 && <small style={{ display: 'block', color: '#6554C5' }}>incl. {amt(c.adjusted_total)} adjusted</small>}</td>
                <td style={{ ...td, ...S.num }}>{c.interest_total === undefined ? '—' : <HoverTip tip={intTip(c)} width={420}>{c.interest_total ? amt(c.interest_total) : '₹0'}</HoverTip>}</td>
                <td style={{ ...td, ...S.num, textDecoration: 'none' }}>{c.excess_usable === false ? (c.difference ? <span title="An interest challan's excess cannot pay TDS">{amt(c.difference)} <small style={{ color: C.muted }}>(other)</small></span> : '—') : c.status === 'active' && c.excess ? <b style={{ color: c.excess > 0 ? '#249D98' : C.red }}>{amt(c.excess)}</b> : '—'}
                  {(c.adjustments || []).length > 0 && <button type="button" onClick={() => setAdjOf(c.id)} style={{ display: 'block', marginLeft: 'auto', background: 'none', border: 0, padding: 0, color: C.lav, cursor: 'pointer', textDecoration: 'underline', fontSize: 11 }}>Adjustments ({c.adjustments.filter(a => a.status === 'active').length})</button>}</td>
                <td style={td}>{c.sections.map(s => (s.count ? `${s.section} ${amt(s.tds)}${s.interest ? ` + int. ${amt(s.interest)}` : ''}` : `${s.section} interest ${amt(s.interest || 0)}`)).join(', ')}</td><td style={td}>{c.transactions}</td><td style={td}>{c.months.map(monthName).join(', ')}</td>
                <td style={{ ...td, textDecoration: 'none' }}>{c.file ? <Btn small kind="ghost" onClick={() => openFile(c.file.id).catch(e => onErr(errMsg(e)))}>Open</Btn> : '—'}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{c.created_by}<small style={{ display: 'block', color: C.muted }}>{dtm(c.created_at)}</small></td>
                <td style={{ ...td, textDecoration: 'none' }}>{c.status === 'cancelled' ? <span title={`${c.cancel_reason} — ${c.cancelled_by}, ${dtm(c.cancelled_at)}`}><Badge tone="grey">Cancelled</Badge></span> : canCancel ? <Btn small kind="danger" onClick={() => cancel(c)}>Cancel</Btn> : null}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {adjOf && list && list.find(c => c.id === adjOf) && <AdjustmentsModal c={list.find(c => c.id === adjOf)} entity={entity} canUndo={canCancel} onClose={() => setAdjOf(null)} onErr={t => { setAdjOf(null); onErr(t); }} onChanged={t => { setAdjOf(null); onChanged(t); }} />}
    </Panel>
  );
}
