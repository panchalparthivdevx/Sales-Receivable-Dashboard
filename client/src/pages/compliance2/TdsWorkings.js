import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { S, C, Btn, Note, Modal, Empty, dt, dtm } from './ui';
import { Panel, Notice, Stats, Toolbar, PrintBtn, Badge, downloadCsv, money, monthName } from './ui2';

// TDS → Workings: "TDS Transaction Wise Detailed Working" read from Zoho Books — server/compliance2/tdsWorking.js + lib/tdsWorking.js.
// Bills, journals and vendor credits whose TDS posts to the company's mapped TDS accounts. Financial year (filter bar) and period are
// compulsory. Zoho is only read; the fetch runs in steps (the page asks for the next one) and only new / changed documents are read again.

/** The twelve months (YYYY-MM) of a financial year "2026-27" */
export const fyMonthList = fy => {
  const s = parseInt(String(fy || '').slice(0, 4), 10);
  if (!s) return [];
  return Array.from({ length: 12 }, (_, i) => { const m = ((3 + i) % 12) + 1; return `${i < 9 ? s : s + 1}-${String(m).padStart(2, '0')}`; });
};
const PERIODS = [['month', 'Month'], ['quarter', 'Quarter'], ['half', 'Half Year']];
const QUARTERS = [['Q1', 'Q1 (Apr–Jun)'], ['Q2', 'Q2 (Jul–Sep)'], ['Q3', 'Q3 (Oct–Dec)'], ['Q4', 'Q4 (Jan–Mar)']];
const HALVES = [['H1', 'H1 (Apr–Sep)'], ['H2', 'H2 (Oct–Mar)']];
const HEADERS = ['Date', 'Section', 'Vendor Name', 'PAN of Vendor', 'Transaction Type', 'Bill Number', 'Basic Amount', 'TDS Amount', 'Remarks (If any)'];
const PAGE = 200;
/** ₹ amount with a proper minus sign in front (vendor credits, reversals): −₹5,000 */
const amt = v => (v === null || v === undefined ? '—' : Number(v) < 0 ? `−${money(-Number(v))}` : money(v));
const readPer = () => { try { return { period: '', from: '', to: '', ...JSON.parse(sessionStorage.getItem('c2_tdsw_period') || '{}') }; } catch (_) { return { period: '', from: '', to: '' }; } };

export default function TdsWorkings({ org, params }) {
  const fy = params.fy || '';
  const chosen = String(params.entity_ids || '').split(',').filter(Boolean);
  const entityId = chosen.length === 1 ? chosen[0] : (!chosen.length && org.entities.length === 1 ? org.entities[0].id : '');
  const [per, setPer] = useState(readPer);
  const [m, setM] = useState(null);
  const [w, setW] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [page, setPage] = useState(1);
  const stop = useRef(false);
  useEffect(() => { try { sessionStorage.setItem('c2_tdsw_period', JSON.stringify(per)); } catch (_) { /* optional */ } }, [per]);

  const months = fyMonthList(fy);
  const opts = per.period === 'month' ? months.map(x => [x, monthName(x)]) : per.period === 'quarter' ? QUARTERS : per.period === 'half' ? HALVES : [];
  const valid = v => opts.some(o => o[0] === v);
  const ready = !!(entityId && fy && per.period && valid(per.from) && valid(per.to));
  const q = useMemo(() => ({ entity_id: entityId, fy, period: per.period, from: per.from, to: per.to }), [entityId, fy, per]);

  const loadMeta = useCallback(() => { if (!entityId) { setM(null); return Promise.resolve(); } return api.tdswMeta(entityId).then(setM).catch(e => setErr(errMsg(e))); }, [entityId]);
  const loadWorking = useCallback(() => {
    if (!ready) { setW(null); return Promise.resolve(); }
    setErr('');
    return api.tdswWorking(q).then(x => { setW(x); setPage(1); }).catch(e => { setW(null); setErr(errMsg(e)); });
  }, [ready, q]);
  useEffect(() => { setM(null); loadMeta(); }, [loadMeta]);
  useEffect(() => { loadWorking(); }, [loadWorking]);

  const entity = org.entities.find(e => e.id === entityId);
  const fetchZoho = async mode => {
    setErr(''); setMsg(''); stop.current = false;
    setBusy({ phase: 'setup' });
    try {
      let r = await api.tdswSync({ ...q, mode });
      while (r.more && !stop.current) { setBusy(r); r = await api.tdswSync({ entity_id: entityId }); }
      if (r.busy) setErr(r.message);
      else if (r.error) setErr(r.error);
      else if (!stop.current) setMsg(`Fetched from Zoho Books for ${periodText(per)} — FY ${fy}.`);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(null);
    await loadMeta(); await loadWorking();
  };
  const stopFetch = async () => { stop.current = true; try { await api.tdswStop(entityId); } catch (e) { setErr(errMsg(e)); } };

  const csv = () => downloadCsv(`TDS_working_${entity?.short_code || ''}_${fy}_${per.from}_${per.to}.csv`, {
    Report: 'TDS Transaction Wise Detailed Working', Company: entity ? `${entity.short_code} — ${entity.legal_name}` : '', 'Financial year': fy, Period: periodText(per),
    Considered: 'Bills, Journals and Vendor credits whose TDS posts to the mapped TDS accounts (read from Zoho Books)', 'Mapped accounts': (w?.mapping?.accounts || []).map(a => `${a.name}${a.section ? ` (${a.section})` : ''}`).join('; '),
    'Vendor credits': 'shown negative (TDS reversed)', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  }, [...HEADERS, 'TDS rate %', 'Reference', 'Zoho TDS account', 'PAN source'],
  (w?.rows || []).map(r => [r.date, r.section, r.vendor_name, r.pan, r.type, r.number, r.basic ?? '', r.tds, r.remark, r.rate ?? '', r.ref, r.account, r.pan_source === 'gstin' ? 'From GSTIN' : r.pan ? 'Zoho vendor' : '']));

  // ── what cannot be shown yet ────────────────────────────────────────────────
  const periodPanel = (
    <Panel title="Filters">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 170px) 1fr', gap: '12px 18px', alignItems: 'center', fontSize: 13 }}>
        <b>Financial Year *</b>
        <span>{fy ? <><b>{fy}</b> <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Select the financial year in the filter bar above (compulsory)</span>}</span>
        <b>Period *</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div role="radiogroup" aria-label="Period type" style={{ display: 'flex', gap: 6 }}>
            {PERIODS.map(([k, l]) => <Btn key={k} small kind={per.period === k ? 'primary' : 'ghost'} aria-checked={per.period === k} role="radio" onClick={() => setPer({ period: k, from: '', to: '' })}>{l}</Btn>)}
          </div>
          {per.period && <>
            <label style={{ fontSize: 12, color: '#738097' }}>From<select aria-label="Period from" value={valid(per.from) ? per.from : ''} onChange={e => setPer(p => ({ ...p, from: e.target.value, to: p.to && opts.findIndex(o => o[0] === p.to) >= opts.findIndex(o => o[0] === e.target.value) ? p.to : e.target.value }))} style={{ ...S.input, width: 150, display: 'block', marginTop: 4 }}><option value="">Choose…</option>{opts.map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select></label>
            <label style={{ fontSize: 12, color: '#738097' }}>To<select aria-label="Period to" value={valid(per.to) ? per.to : ''} onChange={e => setPer(p => ({ ...p, to: e.target.value }))} style={{ ...S.input, width: 150, display: 'block', marginTop: 4 }}><option value="">Choose…</option>{opts.filter(o => !per.from || opts.findIndex(x => x[0] === o[0]) >= opts.findIndex(x => x[0] === per.from)).map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select></label>
          </>}
          {!per.period && <span style={{ color: C.red, fontSize: 12 }}>Choose Month, Quarter or Half Year (compulsory)</span>}
        </div>
      </div>
      <p style={{ ...S.small, marginBottom: 0 }}>Owner, Approver, Status and Flags in the filter bar apply to the TDS tasks (Returns and Challans); this working is read from Zoho Books.</p>
    </Panel>
  );
  if (!entityId) return <>{periodPanel}<Note tone="info">Choose <b>one company</b> in the Company filter above — the working is made per company (one Zoho Books organisation).</Note></>;
  if (!m) return <>{periodPanel}{err ? <Note tone="error">{err}</Note> : <Empty>Loading…</Empty>}</>;
  if (!m.live) return <>{periodPanel}<Note tone="info">The TDS working reads Zoho Books, so it works in the <b>Live</b> space only — the Demo space has no Zoho data.</Note></>;
  if (!m.entity.zoho_org_id) return <>{periodPanel}<Note tone="error"><b>{m.entity.short_code}</b> has no Zoho Books organisation id. Add it in Companies &amp; GSTINs (edit the company), then come back.</Note></>;

  const mapped = m.mapping.accounts || [];
  const st = m.status;
  const rows = w?.rows || [];
  const shown = rows.slice((page - 1) * PAGE, page * PAGE);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const ex = w?.excluded;
  const pendingDocs = ex ? ex.pending.bill + ex.pending.vendor_credit + ex.pending.journal : 0;
  return (
    <div>
      {periodPanel}
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      <Toolbar>
        {m.can.fetch && !busy && <Btn kind="primary" disabled={!ready || !mapped.length} title={!mapped.length ? 'Map the TDS accounts first' : !ready ? 'Choose the period first' : ''} onClick={() => fetchZoho('changes')}>Fetch from Zoho Books</Btn>}
        {m.can.fetch && !busy && <Btn kind="ghost" disabled={!ready || !mapped.length} onClick={() => { if (window.confirm('Read every document of this period again from Zoho Books? This takes longer than a normal fetch.')) fetchZoho('full'); }}>Fetch everything again</Btn>}
        {busy && <Btn kind="danger" onClick={stopFetch}>Stop</Btn>}
        <Btn kind="ghost" onClick={() => setMapOpen(true)}>Account mapping{mapped.length ? ` (${mapped.length})` : ''}</Btn>
        <Btn kind="ghost" disabled={!rows.length} onClick={csv}>Export · CSV</Btn><PrintBtn />
      </Toolbar>
      {busy && <Note tone="info" style={{ marginBottom: 12 }}><b>Reading Zoho Books…</b> {progressText(busy)} Keep this page open — the fetch continues step by step (about 80 Zoho calls a minute).</Note>}
      <p style={{ ...S.muted, margin: '0 0 12px' }}>
        {st.last_ok_at ? <>Last fetched {dtm(st.last_ok_at)} IST ({st.last_period ? `${monthName(st.last_period.from)} – ${monthName(st.last_period.to)}` : ''})</> : 'Not fetched from Zoho Books yet.'}
        {st.run && !busy && <> · <Badge tone="amber">A fetch is unfinished ({st.run.phase}) — click Fetch to continue</Badge></>}
        {st.blocked_until && <> · <Badge tone="red">Zoho paused requests until {dtm(st.blocked_until)}</Badge></>}
      </p>
      {!mapped.length && <Notice tone="red"><b>No TDS accounts are mapped for {m.entity.short_code}.</b> {m.can.map ? <>Open <b>Account mapping</b>, tick the TDS payable accounts (e.g. TDS 194C, TDS 194J) and save — only transactions posting to those accounts are fetched.</> : 'Ask someone with the Master data right to map the TDS payable accounts.'}</Notice>}
      {mapped.length > 0 && <Notice tone="lav"><b>Considered:</b> all Bills, Journals and Vendor credits whose TDS posts to the mapped account{mapped.length === 1 ? '' : 's'} — {mapped.map(a => `${a.name}${a.section ? ` (${a.section})` : ''}`).join(', ')}. Vendor credits reduce TDS and show as negative amounts; TDS deposit journals (paid from bank) are not deductions and are left out.</Notice>}
      {w && w.missing?.length > 0 && mapped.length > 0 && <Notice>Not fetched yet for this period: <b>{w.missing.map(monthName).join(', ')}</b> — click <b>Fetch from Zoho Books</b>.</Notice>}
      {pendingDocs > 0 && <Notice>{pendingDocs} document(s) were listed but not read in detail yet — click <b>Fetch from Zoho Books</b> to finish; they are not in the table until then.</Notice>}
      {ex && ex.unmapped.length > 0 && <Notice>TDS that posts to accounts <b>not in the mapping</b> is not in the table: {ex.unmapped.map(u => `${u.account || u.account_id} — ${u.count} document(s), ${amt(u.tds)}`).join('; ')}. Add the account in Account mapping if it belongs here.</Notice>}
      {ex && ex.unknown_tax.count > 0 && <Notice tone="red">{ex.unknown_tax.count} TDS amount(s) ({amt(ex.unknown_tax.tds)}) use a TDS rate whose account Zoho did not tell{ex.unknown_tax.names.length ? `: ${ex.unknown_tax.names.join(', ')}` : ''} — they are not in the table. Fetch everything again; if it stays, check the rate in Zoho Books → Settings → Taxes.</Notice>}
      {ex && ex.deposits.count > 0 && <p style={S.small}>Left out as TDS deposits (journal with only bank / cash on the other side): {ex.deposits.count} journal(s), {amt(Math.abs(ex.deposits.tds))}{ex.deposits.numbers.length ? ` — ${ex.deposits.numbers.join(', ')}` : ''}.</p>}
      {(st.warnings || []).length > 0 && <Notice>{st.warnings.slice(0, 5).join(' · ')}</Notice>}
      {st.last_error && !busy && <Note tone="error">Last fetch: {st.last_error}</Note>}
      {w && rows.length > 0 && <Stats items={[
        { label: 'TDS amount', value: amt(w.totals.tds), sub: `${periodText(per)} · FY ${fy}` },
        { label: 'Basic amount', value: amt(w.totals.basic), sub: w.totals.basic_missing ? `${w.totals.basic_missing} row(s) without a basic amount (not split by Zoho)` : 'Every row has a basic amount' },
        { label: 'Transactions', value: w.totals.count, sub: 'One row per document and TDS rate' },
        { label: 'Sections', value: w.totals.by_section.length, sub: w.totals.by_section.map(s => `${s.section || '—'}: ${amt(s.tds)}`).join(' · ') },
      ]} />}
      <Panel title="TDS Transaction Wise Detailed Working" right={rows.length > PAGE ? <span style={S.muted}>Rows {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, rows.length)} of {rows.length} <Btn small kind="ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>‹ Previous</Btn><Btn small kind="ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next ›</Btn></span> : null}>
        <div className="c2-scroll" style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', color: '#485570', lineHeight: 1.45, fontSize: 13 }}>
            <thead><tr>{HEADERS.map((h, i) => <th key={h} scope="col" style={{ ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '11px 10px', textAlign: i === 6 || i === 7 ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>)}</tr></thead>
            <tbody>
              {!ready && <tr><td colSpan={9} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.4rem' }}>Select the financial year and the period above.</td></tr>}
              {ready && !w && !err && <tr><td colSpan={9} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.4rem' }}>Loading…</td></tr>}
              {ready && w && !rows.length && <tr><td colSpan={9} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.4rem' }}>{!mapped.length ? 'Map the TDS accounts first.' : w.missing?.length === w.months?.length ? 'Nothing fetched for this period yet — click "Fetch from Zoho Books".' : 'No TDS transactions on the mapped accounts in this period.'}</td></tr>}
              {shown.map(r => (
                <tr key={r.key}>
                  <td style={td}>{dt(r.date)}</td>
                  <td style={td}><b>{r.section || '—'}</b>{r.rate !== null && r.rate !== undefined && <small style={{ display: 'block', color: C.muted }}>{r.rate}%</small>}</td>
                  <td style={td}>{r.vendor_name || <span style={{ color: C.muted }}>—</span>}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.pan || <Badge tone="red">PAN missing</Badge>}{r.pan_source === 'gstin' && <small style={{ display: 'block', color: C.muted }} title="The vendor has no PAN in Zoho Books; read from characters 3–12 of the GSTIN">from GSTIN</small>}</td>
                  <td style={td}>{r.type}</td>
                  <td style={td}>{r.number}{r.ref && <small style={{ display: 'block', color: C.muted }}>{r.ref}</small>}</td>
                  <td style={{ ...td, ...S.num }} title={r.basic === null ? (r.several_tds_lines ? 'The journal has several TDS lines — the basic amount is not split' : 'Zoho does not tell the basic amount for this TDS rate separately') : ''}>{r.basic === null ? '—' : amt(r.basic)}</td>
                  <td style={{ ...td, ...S.num, color: r.tds < 0 ? C.red : undefined }}>{amt(r.tds)}</td>
                  <td style={{ ...td, minWidth: 200 }}><RemarkCell key={r.key} row={r} entityId={entityId} can={m.can.remark} onErr={setErr} /></td>
                </tr>
              ))}
              {rows.length > 0 && <tr style={{ background: '#F8F9FD', fontWeight: 700 }}>
                <td style={td} colSpan={6}>Total ({rows.length} transaction{rows.length === 1 ? '' : 's'})</td>
                <td style={{ ...td, ...S.num }}>{amt(w.totals.basic)}</td><td style={{ ...td, ...S.num }}>{amt(w.totals.tds)}</td><td style={td} />
              </tr>}
            </tbody>
          </table>
        </div>
      </Panel>
      {mapOpen && <MappingModal entity={m.entity} canMap={m.can.map} onClose={() => setMapOpen(false)} onSaved={() => { setMapOpen(false); setMsg('Account mapping saved. Fetch from Zoho Books to read the period.'); loadMeta(); loadWorking(); }} />}
    </div>
  );
}

const td = { ...S.td, padding: '9px 10px', borderColor: '#EDF0F6', verticalAlign: 'top' };
const periodText = p => {
  const lab = v => (p.period === 'month' ? monthName(v) : v);
  if (!p.period || !p.from) return '';
  return `${PERIODS.find(x => x[0] === p.period)[1]}: ${lab(p.from)}${p.to && p.to !== p.from ? ` to ${lab(p.to)}` : ''}`;
};
function progressText(b) {
  if (b.phase === 'setup') return 'Reading the TDS rates, accounts and vendors…';
  if (b.phase === 'lists') return `Listing bills, vendor credits and journals — ${b.months_done || 0} of ${(b.months_done || 0) + (b.months_left || 0)} month(s) done.`;
  if (b.phase === 'details') return `Reading document details — ${b.details_left ?? '…'} left.`;
  return '';
}

/** "Remarks (If any)": a text box saved when it loses focus (or on Enter) */
function RemarkCell({ row, entityId, can, onErr }) {
  const [v, setV] = useState(row.remark || '');
  const [saved, setSaved] = useState(row.remark || '');
  const [state, setState] = useState('');
  const save = async () => {
    if (v.trim() === saved.trim()) return;
    setState('saving');
    try { const { remark } = await api.tdswRemark({ entity_id: entityId, key: row.key, text: v }); setSaved(remark.text || ''); setV(remark.text || ''); setState('saved'); setTimeout(() => setState(''), 1500); }
    catch (e) { setState(''); onErr(errMsg(e)); }
  };
  if (!can) return <span>{saved || <span style={{ color: C.muted }}>—</span>}</span>;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <input value={v} maxLength={500} onChange={e => setV(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} aria-label={`Remarks for ${row.type} ${row.number}`} placeholder="Remarks…" style={{ ...S.input, padding: '6px 8px', fontSize: 12 }} />
      {state && <small style={{ color: state === 'saved' ? '#27846B' : C.muted, whiteSpace: 'nowrap' }}>{state === 'saved' ? 'Saved' : 'Saving…'}</small>}
    </div>
  );
}

/** Account mapping: which Zoho accounts are TDS payable accounts (only transactions posting to them are fetched), and their section */
function MappingModal({ entity, canMap, onClose, onSaved }) {
  const [list, setList] = useState(null);
  const [sel, setSel] = useState({});
  const [showAll, setShowAll] = useState(false);
  const [first, setFirst] = useState(false);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const load = useCallback(refresh => {
    setErr(''); setList(null);
    api.tdswAccounts(entity.id, refresh).then(x => {
      setList(x);
      const mapped = x.mapping.accounts || [];
      setFirst(!mapped.length);
      setSel(Object.fromEntries((mapped.length ? mapped : x.accounts.filter(a => a.suggested)).map(a => [a.account_id, a.section || ''])));
    }).catch(e => setErr(errMsg(e)));
  }, [entity.id]);
  useEffect(() => { if (canMap) load(false); }, [canMap, load]);
  const save = async () => {
    setSaving(true); setErr('');
    try { await api.tdswMapping({ entity_id: entity.id, accounts: Object.entries(sel).map(([account_id, section]) => ({ account_id, section })) }); onSaved(); }
    catch (e) { setErr(errMsg(e)); setSaving(false); }
  };
  const rows = list ? list.accounts.filter(a => showAll || a.suggested || sel[a.account_id] !== undefined) : [];
  return (
    <Modal title={`TDS account mapping · ${entity.short_code}`} onClose={onClose} width={920}>
      {!canMap ? <Note tone="info">Mapping the TDS accounts needs the Master data right.</Note> : <>
        <p style={{ ...S.muted, marginTop: 0 }}>Tick the Zoho Books accounts your TDS is credited to (TDS payable). Only bills, journals and vendor credits whose TDS posts to a ticked account are fetched into the working. The section is read from the account name — change it if needed.</p>
        {err && <Note tone="error">{err}</Note>}
        {!list && !err && <Empty>Reading the chart of accounts and TDS rates from Zoho Books… this can take half a minute.</Empty>}
        {list && <>
          {first && <Notice tone="lav">Nothing is mapped yet — the suggested TDS accounts are ticked. Check them, then save.</Notice>}
          <div style={{ ...S.row, justifyContent: 'space-between', marginBottom: 8 }}>
            <label style={{ fontSize: 12, display: 'inline-flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> Show all liability accounts ({list.accounts.length})</label>
            <span style={S.small}>Read from Zoho {dtm(list.coa_at)} · <button type="button" onClick={() => load(true)} style={{ border: 'none', background: 'none', color: C.lav, cursor: 'pointer', padding: 0, font: 'inherit' }}>read again</button></span>
          </div>
          <div className="c2-scroll" style={{ maxHeight: '52vh', overflow: 'auto', border: `1px solid ${C.border}`, borderRadius: 10 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr>{['', 'Account', 'Zoho TDS rates posting here', 'Section'].map((h, i) => <th key={i} style={{ ...S.th, background: '#F8F9FD', fontSize: 10, padding: '9px 10px', position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
              <tbody>
                {!rows.length && <tr><td colSpan={4} style={{ ...S.td, textAlign: 'center', color: C.muted }}>No TDS-looking liability account — tick “Show all liability accounts”.</td></tr>}
                {rows.map(a => {
                  const on = sel[a.account_id] !== undefined;
                  return (
                    <tr key={a.account_id} style={{ background: on ? '#F7F5FE' : undefined }}>
                      <td style={{ ...S.td, width: 34 }}><input type="checkbox" aria-label={`Map ${a.name}`} checked={on} onChange={e => setSel(s => { const n = { ...s }; if (e.target.checked) n[a.account_id] = a.section || ''; else delete n[a.account_id]; return n; })} /></td>
                      <td style={S.td}>{a.parent && <span style={{ color: C.muted }}>{a.parent} › </span>}<b>{a.name}</b>{!a.active && <Badge tone="grey">inactive</Badge>}{a.suggested && <Badge tone="lav">suggested</Badge>}<small style={{ display: 'block', color: C.muted }}>{a.type.replace(/_/g, ' ')}</small></td>
                      <td style={S.td}>{a.rates.length ? a.rates.join(', ') : <span style={{ color: C.muted }}>—</span>}</td>
                      <td style={{ ...S.td, width: 130 }}><input value={on ? sel[a.account_id] : a.section} disabled={!on} aria-label={`Section for ${a.name}`} onChange={e => setSel(s => ({ ...s, [a.account_id]: e.target.value }))} style={{ ...S.input, padding: '5px 8px' }} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ ...S.row, marginTop: 12 }}>
            <Btn kind="primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : `Save mapping (${Object.keys(sel).length} account${Object.keys(sel).length === 1 ? '' : 's'})`}</Btn>
            <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
          </div>
        </>}
      </>}
    </Modal>
  );
}
