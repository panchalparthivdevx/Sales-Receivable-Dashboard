import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Plus, X } from 'lucide-react';
import { S, Msg, dtm } from './billbooking/ui';
import { cf, REG_API, errMsg, monthLabel, longMonth, fyMonths, fyOfMonth, addMonths } from './cashflow/cfApi';
import { C } from './cashflow/cfUi';
import Overview from './cashflow/Overview';
import CategoryTab from './cashflow/CategoryTab';
import BudgetForm from './cashflow/BudgetForm';
import SettingsTab from './cashflow/SettingsTab';
import { PartDrawer, BudgetDrawer, AdvanceDrawer } from './cashflow/RowDrawer';
import SummaryTab from './cashflow/SummaryTab';
import BankTab from './cashflow/inflow/BankTab';
import ReceivablesTab from './cashflow/inflow/ReceivablesTab';
import OtherInflowsTab from './cashflow/inflow/OtherInflowsTab';
import RentTab from './cashflow/RentTab';
import ElectricityTab from './cashflow/ElectricityTab';

// ─── Management Cash Flow ───
// Cashflow Summary (default) — the user's "Cashflow Summery.xlsx" (21 Dec 2026): inflow and outflow rows × Budget / Actual / Paid / balances (SummaryTab).
// Inflow (the user's "Cashflow Format" workbook): Bank Balances, Client Receivables, Other Inflows.
// Outflow, Phase 1: Overview, Brokerage Charges, Rent Expense (the Client Receivables layout since 14 Dec 2026 — RentTab), Electricity Charges
// (the same layout, a line per vendor per branch, since 18 Dec 2026 — ElectricityTab); Recurring Expense (between Rent and Electricity) and
// Recurring AMC Expense (after Electricity) in that layout with the Vendor Category first (21 Dec 2026 — ElectricityTab, register prop).
// Server: server/cashflow (reads Zoho Books only). Every figure opens what is behind it.

const SUMMARY_TAB = ['summary', 'Cashflow Summary'];
const INFLOW_TABS = [['bank', 'Bank Balances'], ['receivables', 'Client Receivables'], ['others', 'Other Inflows']];
const OUTFLOW_KEYS = ['overview', 'brokerage', 'rent', 'recurring', 'electricity', 'amc'];
// the registers in the Client Receivables layout: their own view, with the inflow tabs' filters (opening month, up to, as of)
const REG_TABS = ['rent', 'recurring', 'electricity', 'amc'];

export default function CashFlow() {
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [tab, setTab] = useState('summary');
  const [filters, setFilters] = useState(null);
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(false);
  const [iview, setIview] = useState(null);
  const [iloading, setIloading] = useState(false);
  const [addInflow, setAddInflow] = useState(false);
  const [sview, setSview] = useState(null);       // the Cashflow Summary
  const [sloading, setSloading] = useState(false);
  const [sbranch, setSbranch] = useState('');
  const [open, setOpen] = useState(null);         // { type: 'part'|'budget'|'advance', key|id|pid, obj }
  const [form, setForm] = useState(null);         // budget being added / edited
  const [audit, setAudit] = useState(null);

  const isInflow = INFLOW_TABS.some(([k]) => k === tab);
  const isSummary = tab === 'summary';
  const isRent = REG_TABS.includes(tab);         // Rent Expense, Recurring Expense, Electricity Charges, Recurring AMC Expense: own view, the inflow tabs' filters
  const isOutflow = OUTFLOW_KEYS.includes(tab) && !isRent;
  const [reg, setReg] = useState({});             // tab → its view (each shown only on its own tab)
  const rview = reg[tab] || null;
  const [rloading, setRloading] = useState(false);

  const loadMeta = useCallback(() => cf.meta().then(m => {
    setMeta(m);
    setFilters(f => f || { company: 'all', fy: m.current_fy, month: m.current_month, branch: '', vendor: '', mode: 'current', from: m.inflow?.start_month || m.current_month, to: '', asOf: '' });
    return m;
  }).catch(e => setError(errMsg(e))), []);
  useEffect(() => { loadMeta(); }, [loadMeta]);

  // the outflow figures (bills) are read only when an outflow tab is open
  const loadView = useCallback(async () => {
    if (!filters) return;
    setLoading(true);
    try { setView(await cf.view({ company: filters.company, month: filters.month, mode: filters.mode, branch: filters.branch, vendor: filters.vendor })); setError(''); }
    catch (e) { setError(errMsg(e)); }
    finally { setLoading(false); }
  }, [filters]);
  useEffect(() => { if (isOutflow) loadView(); }, [loadView, isOutflow]);

  const loadInflow = useCallback(async () => {
    if (!filters) return;
    setIloading(true);
    try { setIview(await cf.inflowView({ company: filters.company, from: filters.from, to: filters.to || undefined, as_of: filters.asOf || undefined })); setError(''); }
    catch (e) { setError(errMsg(e)); }
    finally { setIloading(false); }
  }, [filters]);
  const inflowKey = filters ? `${filters.company}|${filters.from}|${filters.to}|${filters.asOf}` : '';
  useEffect(() => { if (isInflow) loadInflow(); }, [inflowKey, isInflow]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadRent = useCallback(async () => {
    if (!filters || !REG_TABS.includes(tab)) return;
    const which = tab;
    setRloading(true);
    try {
      const params = { company: filters.company === 'all' ? undefined : filters.company, from: filters.from, to: filters.to || undefined, as_of: filters.asOf || undefined };
      const v = await (REG_API[which] ? REG_API[which].view(params) : cf.rentView(params));
      setReg(r => ({ ...r, [which]: v })); setError('');
    }
    catch (e) { setError(errMsg(e)); }
    finally { setRloading(false); }
  }, [filters, tab]);
  useEffect(() => { if (isRent) loadRent(); }, [inflowKey, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadSummary = useCallback(async () => {
    if (!filters) return;
    setSloading(true);
    try { setSview(await cf.summaryView({ company: filters.company === 'all' ? undefined : filters.company, from: filters.from, to: filters.to || undefined, as_of: filters.asOf || undefined, branch: sbranch || undefined })); setError(''); }
    catch (e) { setError(errMsg(e)); }
    finally { setSloading(false); }
  }, [filters, sbranch]);
  useEffect(() => { if (isSummary) loadSummary(); }, [inflowKey, sbranch, isSummary]); // eslint-disable-line react-hooks/exhaustive-deps

  // keep the open drawer on the fresh figures after a change
  const openObj = useMemo(() => {
    if (!open || !view) return open?.obj || null;
    if (open.type === 'part') return view.rows.parts.find(p => p.key === open.key && p.company === open.company) || open.obj;
    if (open.type === 'budget') return view.rows.budgets.find(b => b.id === open.id) || open.obj;
    if (open.type === 'advance') return view.rows.advances.find(a => a.pid === open.pid) || open.obj;
    return null;
  }, [open, view]);

  if (error && !meta) return <div style={S.page}><div style={S.error}>{error}</div></div>;
  if (!meta || !filters) return <div style={S.page}><div style={S.center}>Loading…</div></div>;

  const rights = meta.rights;
  const catLabel = k => meta.categories.find(c => c.key === k)?.label || k;
  const setF = patch => setFilters(f => ({ ...f, ...patch }));
  const months = fyMonths(filters.fy);
  const statuses = (isRent ? rview?.statuses : view?.statuses) || meta.status || {};
  const istatuses = (isSummary ? sview?.statuses : iview?.statuses) || meta.inflow?.status || {};
  const waiting = Object.values(statuses).reduce((s, x) => s + (x?.remaining || 0), 0);
  const iwaiting = Object.values(istatuses).reduce((s, x) => s + (x?.remaining || 0), 0);
  const lastStep = Object.values(isInflow || isSummary ? istatuses : statuses).map(x => x?.last_step_at).filter(Boolean).sort().pop();
  const running = Object.values(isInflow || isSummary ? istatuses : statuses).some(x => x?.running_until && Date.parse(x.running_until) > Date.now());
  const openPart = p => setOpen({ type: 'part', key: p.key, company: p.company, obj: p });
  const openBudget = b => (b.advance ? setOpen({ type: 'advance', pid: b.advance.pid, obj: b.advance }) : setOpen({ type: 'budget', id: b.id, obj: b }));
  const changed = async () => { await loadView(); };
  const inflowChanged = async msg => { if (msg) setOk(msg); await loadInflow(); };
  const rentChanged = async msg => { if (msg) setOk(msg); await loadRent(); };
  const summaryChanged = async (msg, err) => { if (err) setError(err); else if (msg) setOk(msg); await loadSummary(); };

  // opening month: from the reading window's first month up to the current month; last month: up to three years on
  const startM = meta.inflow?.start_month || meta.current_month;
  const fromOptions = []; for (let m = startM; m <= meta.current_month && fromOptions.length < 60; m = addMonths(m, 1)) fromOptions.push(m);
  const toOptions = Array.from({ length: 36 }, (_, i) => addMonths(filters.from, i));

  async function refresh(company = filters.company, reloadAccounts = false) {
    setError(''); setOk('');
    try {
      const r = await cf.refresh({ company, reload_accounts: reloadAccounts });
      setOk(`Reading Zoho for about ${Math.round(r.seconds / 60)} minute(s) in the background (bills, then invoices and bank balances) — the figures update as they come in. Press Reload in a minute.`);
      setTimeout(() => { loadMeta(); if (isInflow) loadInflow(); if (isOutflow) loadView(); if (isRent) loadRent(); if (isSummary) loadSummary(); }, 15000);
    } catch (e) { setError(errMsg(e)); }
  }
  async function copyBudgets(cat) {
    const from = addMonths(filters.month, -1);
    const company = meta.companies.length === 1 ? meta.companies[0].id : filters.company === 'all' ? (window.prompt(`Copy for which company? (${meta.companies.map(c => c.id).join(' / ')})`, meta.companies[0].id) || '').trim() : filters.company;
    if (!company) return;
    if (!window.confirm(`Copy ${monthLabel(from)}'s ${catLabel(cat)} budget lines to ${monthLabel(filters.month)}? Lines already there are not copied again.`)) return;
    try { const r = await cf.copyBudgets({ company, from_month: from, to_month: filters.month, category: cat }); setOk(`${r.added} budget line(s) copied to ${longMonth(filters.month)}.`); loadView(); }
    catch (e) { setError(errMsg(e)); }
  }

  const OUT_TABS = [['overview', 'Overview'], ...meta.categories.map(c => [c.key, c.label])];
  const TOOLS = [...(rights.config ? [['settings', 'Settings']] : []), ['activity', 'Activity log']];
  const tabBtn = ([k, l]) => <button key={k} type="button" style={S.tab(tab === k)} onClick={() => { setTab(k); if (k === 'activity') cf.audit(meta.current_month).then(setAudit).catch(e => setError(errMsg(e))); }}>{l}</button>;
  const groupLabel = t => <span style={{ alignSelf: 'center', fontSize: '0.64rem', fontWeight: 700, color: '#9BA8B0', textTransform: 'uppercase', letterSpacing: '0.05em', padding: '0 4px 0 10px' }}>{t}</span>;

  return (
    <div style={S.page}>
      <div style={S.topBar}>
        <div>
          <h1 style={S.pageTitle}>Management Cash Flow</h1>
          <p style={S.pageSub}>Monthly management cash flow · Cashflow Summary: inflow and outflow, budget against actual · Inflow: bank balances, client receivables, other inflows · Outflow (Phase 1): Brokerage, Rent, Recurring, Electricity, AMC · data from Zoho Books (read only)</p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={S.small}>{running ? 'Reading Zoho…' : lastStep ? `Zoho read ${dtm(lastStep)}` : 'Zoho not read yet'}{isInflow || isSummary ? (iwaiting ? ` · ${iwaiting} invoice(s) waiting` : '') : (waiting ? ` · ${waiting} bill(s) waiting` : '')}</span>
          <button type="button" style={S.ghost} onClick={() => { loadMeta(); if (isInflow) loadInflow(); if (isOutflow) loadView(); if (isRent) loadRent(); if (isSummary) loadSummary(); }}><RefreshCw size={12} /> Reload</button>
          {rights.config && <button type="button" style={S.btn} onClick={() => refresh()}><RefreshCw size={12} /> Refresh from Zoho</button>}
          {rights.plan && isOutflow && <button type="button" style={S.primary} onClick={() => setForm({ category: ['brokerage', 'rent', 'electricity'].includes(tab) ? tab : 'rent', planned_month: filters.month, company: filters.company === 'all' ? meta.companies[0].id : filters.company })}><Plus size={13} /> Budget line</button>}
        </div>
      </div>

      <div style={{ ...S.card, padding: '0.6rem 0.9rem', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        {meta.companies.length > 1 ? (
          <label><span style={S.label}>Company</span>
            <select style={S.select} value={filters.company} onChange={e => setF({ company: e.target.value, branch: '' })}>
              <option value="all">All companies</option>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select></label>
        ) : (
          <div><span style={S.label}>Company</span><div style={{ ...S.input, background: '#F9F9F9', color: '#5D6C7B' }} title={`Zoho organisation ${meta.companies[0].org_id}`}>{meta.companies[0].name}</div></div>
        )}
        {(isInflow || isRent || isSummary) && <>
          <label><span style={S.label}>Opening month</span>
            <select style={S.select} value={filters.from} title="Bank balances are the opening balances of this month (Zoho closing balance of the day before)" onChange={e => setF({ from: e.target.value, to: filters.to && filters.to < e.target.value ? '' : filters.to })}>
              {fromOptions.map(m => <option key={m} value={m}>{monthLabel(m)}{m === meta.current_month ? ' (this month)' : ''}</option>)}
            </select></label>
          <label><span style={S.label}>Up to</span>
            <select style={S.select} value={filters.to} onChange={e => setF({ to: e.target.value })}>
              <option value="">12 months on (automatic)</option>
              {toOptions.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select></label>
          <div><span style={S.label}>{isSummary ? 'Figures as of' : isRent ? 'Payables as of' : 'Receivables as of'}</span>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <input type="date" aria-label={isSummary ? 'Figures as of date' : isRent ? 'Payables as of date' : 'Receivables as of date'} style={S.input} value={filters.asOf} max={meta.today} onChange={e => setF({ asOf: e.target.value })} />
              {filters.asOf ? <button type="button" style={{ ...S.ghost, padding: '0.3rem 0.45rem' }} title="Back to today" onClick={() => setF({ asOf: '' })}><X size={12} /> today</button> : <span style={S.small}>today (all Zoho records)</span>}
            </div></div>
          {(isSummary ? sloading : isRent ? rloading : iloading) && <span style={S.small}>Loading…</span>}
        </>}
        {isOutflow && <>
          <label><span style={S.label}>Financial year</span>
            <select style={S.select} value={filters.fy} onChange={e => { const fy = e.target.value; const m = fyMonths(fy).includes(meta.current_month) ? meta.current_month : fyMonths(fy)[0]; setF({ fy, month: m }); }}>
              {meta.fys.map(f => <option key={f} value={f}>FY {f}</option>)}
            </select></label>
          <label><span style={S.label}>Month (planned payment)</span>
            <select style={S.select} value={filters.month} onChange={e => setF({ month: e.target.value, fy: fyOfMonth(e.target.value) })}>
              {months.map(m => <option key={m} value={m}>{monthLabel(m)}{m === meta.current_month ? ' (this month)' : ''}</option>)}
            </select></label>
          <label><span style={S.label}>Branch</span>
            <select style={S.select} value={filters.branch} onChange={e => setF({ branch: e.target.value })}>
              <option value="">All branches</option>{(view?.branches || []).map(b => <option key={b} value={b}>{b}</option>)}
            </select></label>
          <label><span style={S.label}>Vendor</span>
            <input style={{ ...S.input, width: 170 }} defaultValue={filters.vendor} placeholder="Name contains…" onKeyDown={e => { if (e.key === 'Enter') setF({ vendor: e.target.value.trim() }); }} onBlur={e => { if (e.target.value.trim() !== filters.vendor) setF({ vendor: e.target.value.trim() }); }} /></label>
          <div><span style={S.label}>Status</span>
            <div style={{ display: 'flex' }}>
              {[['current', 'Current status'], ['month_end', 'Month-end status']].map(([k, l], i) => (
                <button key={k} type="button" title={k === 'month_end' ? 'Everything as it stood on the last day of the month' : 'As it stands today (payments made after the month show as paid later)'}
                  style={{ ...C.pill(filters.mode === k), borderRadius: i ? '0 6px 6px 0' : '6px 0 0 6px', marginLeft: i ? -1 : 0 }} onClick={() => setF({ mode: k })}>{l}</button>
              ))}
            </div>
          </div>
          {loading && <span style={S.small}>Loading…</span>}
        </>}
      </div>

      <Msg error={error} ok={ok} onClose={() => { setError(''); setOk(''); }} />
      {isOutflow && view && !view.coa_ready && <div style={S.notice}>Zoho has not been read yet for {(view.coa_missing || []).join(', ') || 'a company'}, so its bills are not in these figures yet. {meta.vercel ? 'Reading starts by itself every 15 minutes; the first full read of the year takes a few hours.' : 'Reading starts by itself every 30 minutes.'}{rights.config ? ' Press Refresh from Zoho to start now.' : ''}</div>}
      {isOutflow && view && view.coa_ready && waiting > 0 && <div style={S.notice}>{waiting} bill(s) are still being read from Zoho; the figures fill in as they arrive{meta.vercel ? ' (every 15 minutes, or press Refresh from Zoho)' : ''}.</div>}

      <div style={S.tabs}>
        {tabBtn(SUMMARY_TAB)}
        <span style={{ borderLeft: '1px solid #DFE7E3', margin: '6px 4px' }} />
        {groupLabel('Inflow')}{INFLOW_TABS.map(tabBtn)}
        <span style={{ borderLeft: '1px solid #DFE7E3', margin: '6px 4px' }} />
        {groupLabel('Outflow · Phase 1')}{OUT_TABS.map(tabBtn)}
        <span style={{ borderLeft: '1px solid #DFE7E3', margin: '6px 4px' }} />
        {TOOLS.map(tabBtn)}
      </div>

      {isInflow && !iview && <div style={S.center}>{iloading ? 'Loading…' : 'No data.'}</div>}
      {isSummary && !sview && <div style={S.center}>{sloading ? 'Loading…' : 'No data.'}</div>}
      {isSummary && sview && <SummaryTab view={sview} rights={rights} branch={sbranch} setBranch={setSbranch} onTab={setTab} onChanged={summaryChanged}
        onAddInflow={() => { setTab('others'); setAddInflow(true); }} />}
      {iview && tab === 'bank' && <BankTab view={iview} rights={rights} onChanged={inflowChanged} />}
      {iview && tab === 'receivables' && <ReceivablesTab view={iview} meta={meta} rights={rights} filters={filters} onChanged={inflowChanged} onTab={setTab} />}
      {iview && tab === 'others' && <OtherInflowsTab view={iview} meta={meta} rights={rights} filters={filters} onChanged={inflowChanged} addOpen={addInflow} setAddOpen={setAddInflow} />}

      {isOutflow && !view && <div style={S.center}>{loading ? 'Loading…' : 'No data.'}</div>}
      {view && tab === 'overview' && <Overview view={view} categories={meta.categories} onOpenPart={openPart} onOpenBudget={openBudget} onTab={setTab} />}
      {isRent && !rview && <div style={S.center}>{rloading ? 'Loading…' : 'No data.'}</div>}
      {rview && tab === 'rent' && <RentTab view={rview} meta={meta} rights={rights} filters={filters} onChanged={rentChanged} />}
      {rview && ['recurring', 'electricity', 'amc'].includes(tab) && <ElectricityTab key={tab} register={tab} view={rview} meta={meta} rights={rights} filters={filters} onChanged={rentChanged} />}
      {view && !isRent && meta.categories.some(c => c.key === tab) && (
        <CategoryTab key={tab} cat={tab} catLabel={catLabel(tab)} view={view} meta={meta} filters={filters} rights={rights}
          onOpenPart={openPart} onOpenBudget={openBudget} copyBudgets={copyBudgets}
          onAddBudget={cat => setForm({ category: cat, planned_month: filters.month, company: filters.company === 'all' ? meta.companies[0].id : filters.company })} />
      )}
      {tab === 'settings' && rights.config && <SettingsTab meta={meta} onRefresh={refresh} reloadMeta={loadMeta} onOk={setOk} />}
      {tab === 'activity' && (
        <div style={S.card}>
          <div style={S.cardHead}><span style={S.cardTitle}>Activity log — {audit ? longMonth(audit.month) : ''}</span></div>
          <div style={{ ...S.cardBody, maxHeight: 520, overflow: 'auto' }}>
            {!audit && <div style={S.center}>Loading…</div>}
            {audit && !audit.entries.length && <div style={S.muted}>Nothing recorded this month.</div>}
            {audit?.entries.map((a, i) => <div key={i} style={{ fontSize: '0.76rem', borderBottom: '1px solid #F2F2F2', padding: '3px 0' }}><span style={S.small}>{dtm(a.at)}</span> · <b>{a.by}</b> · {a.action.replace(/_/g, ' ')} — {a.detail}</div>)}
          </div>
        </div>
      )}

      {open?.type === 'part' && openObj && <PartDrawer key={open.key} part={openObj} meta={meta} rights={rights} catLabel={catLabel(openObj.category)} onClose={() => setOpen(null)} onChanged={changed} />}
      {open?.type === 'budget' && openObj && view && <BudgetDrawer key={open.id} budget={openObj} view={view} meta={meta} rights={rights} catLabel={catLabel(openObj.category)} onClose={() => setOpen(null)} onChanged={changed} onOpenPart={openPart} onEdit={b => setForm(b)} />}
      {open?.type === 'advance' && openObj && <AdvanceDrawer key={open.pid} advance={openObj} rights={rights} categories={meta.categories} onClose={() => setOpen(null)} onChanged={changed} />}
      {form && <BudgetForm meta={meta} initial={form} branches={view?.branches} onClose={() => setForm(null)} onSaved={() => { setForm(null); setOk('Budget line saved.'); loadView(); }} />}
    </div>
  );
}
