import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { S, C, Btn, Note, Modal, Empty, dt, dtm } from './ui';
import { Panel, Notice, Toolbar, PrintBtn, Badge, downloadCsv, monthName } from './ui2';
import { amt, oneCompany, fyMonthList } from './TdsShared';

// GST workspace → GSTR-1 — server/compliance2/gstr1.js + lib/gstr1.js. Sales invoices and credit notes read from Zoho Books (read only)
// for one company, the GSTINs of the Registration filter (none = every GSTIN), the financial year and a reporting period (a month or a
// date range inside the year). Three sections: Format A (invoices by invoice date), Format B (credit notes by credit note date) and the
// Net Sales Summary (A − B for the amounts, A + B for the count). A GST No. opens the documents behind it. Void, cancelled and draft
// documents are left out everywhere and counted apart.

const KIND = {
  invoice: { one: 'invoice', many: 'invoices', Many: 'Invoices', title: 'Sales Invoice Summary — Format A', count: 'No. of Invoices (Count)', date: 'Invoice Date', no: 'Invoice No.', amount: 'Invoice Amount', category: 'Invoice Category' },
  creditnote: { one: 'credit note', many: 'credit notes', Many: 'Credit notes', title: 'Credit Note Summary — Format B', count: 'No. of Credit Notes (Count)', date: 'Credit Note Date', no: 'Credit Note No.', amount: 'Credit Note Amount', category: 'Credit Note Category' },
};
const EXCL = { draft: 'Draft', void: 'Void', cancelled: 'Cancelled', irn_cancelled: 'E-invoice (IRN) cancelled' };
const COLS = ['basic', 'igst', 'cgst', 'sgst'];
const PAGE = 100;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const close = (a, b) => Math.abs(r2(a) - r2(b)) < 0.005;

const fyBounds = fy => { const s = parseInt(String(fy).slice(0, 4), 10); return s ? { start: `${s}-04-01`, end: `${s + 1}-03-31` } : null; };
const monthEndOf = ym => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
const longMonth = ym => (ym ? new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '');
/** The month GSTR-1 is usually prepared for: the previous month, when it is inside the financial year */
function defaultMonth(fy, today) {
  const months = fyMonthList(fy);
  if (!months.length) return '';
  const t = String(today || '').slice(0, 7);
  const [y, m] = t.split('-').map(Number);
  const prev = y ? `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}` : '';
  if (months.includes(prev)) return prev;
  if (months.includes(t)) return t;
  return t > months[11] ? months[11] : months[0];
}
const readPer = () => { try { return { kind: 'month', month: '', from: '', to: '', ...JSON.parse(sessionStorage.getItem('c2_gstr1_period') || '{}') }; } catch (_) { return { kind: 'month', month: '', from: '', to: '' }; } };

/** The reporting period: a month, or a date range inside the financial year (kept while the page is open) */
function usePeriod(fy, today) {
  const [per, setPer] = useState(readPer);
  useEffect(() => { try { sessionStorage.setItem('c2_gstr1_period', JSON.stringify(per)); } catch (_) { /* optional */ } }, [per]);
  const months = fyMonthList(fy);
  const b = fyBounds(fy);
  const month = months.includes(per.month) ? per.month : defaultMonth(fy, today);
  const from = per.kind === 'range' ? per.from : month ? `${month}-01` : '';
  const to = per.kind === 'range' ? per.to : month ? monthEndOf(month) : '';
  const inFy = d => !!(b && /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d >= b.start && d <= b.end);
  const error = per.kind === 'range' && from && to ? (!inFy(from) || !inFy(to) ? `Both dates must be inside FY ${fy} (${dt(b.start)} to ${dt(b.end)})` : from > to ? '"From" is after "To"' : '') : '';
  const text = per.kind === 'range' ? (from && to ? `${dt(from)} to ${dt(to)}` : '') : longMonth(month);
  return { per, setPer, months, month, from, to, bounds: b, text, error, complete: !!(fy && inFy(from) && inFy(to) && from <= to) };
}

const th = (h, right) => ({ ...S.th, background: '#F8F9FD', color: '#7C87A0', fontSize: 10, letterSpacing: 0.7, padding: '11px 10px', textAlign: right ? 'right' : 'left', whiteSpace: 'nowrap' });
const tdN = { ...S.td, ...S.num };
const link = { background: 'none', border: 'none', padding: 0, color: C.lav, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textDecoration: 'underline', textUnderlineOffset: 3, textAlign: 'left' };

export default function Gstr1Tab({ org, params, meta: c2meta }) {
  const fy = params.fy || '';
  const entityId = oneCompany(org, params);
  const entity = org.entities.find(e => e.id === entityId);
  const regIds = params.registration_ids || '';
  const P = usePeriod(fy, c2meta?.today);
  const [m, setM] = useState(null);
  const [rep, setRep] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(null);                                 // { kind, gstin } — the documents behind a GST No.
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const stop = useRef(false);
  const ready = !!(entityId && P.complete);
  const q = useMemo(() => ({ entity_id: entityId, fy, from: P.from, to: P.to, registration_ids: regIds }), [entityId, fy, P.from, P.to, regIds]);

  const loadMeta = useCallback(() => { if (!entityId) { setM(null); return Promise.resolve(); } return api.gstr1Meta(entityId).then(setM).catch(e => setErr(errMsg(e))); }, [entityId]);
  const loadReport = useCallback(() => {
    if (!ready) { setRep(null); return Promise.resolve(); }
    setErr(''); setRep(null);
    return api.gstr1Report(q).then(setRep).catch(e => { setRep(null); setErr(errMsg(e)); });
  }, [ready, q]);
  useEffect(() => { setM(null); loadMeta(); }, [loadMeta]);
  useEffect(() => { setOpen(null); loadReport(); }, [loadReport]);

  const fetchZoho = async mode => {
    setErr(''); setMsg(''); stop.current = false;
    setBusy({ phase: 'setup' });
    try {
      let r = await api.gstr1Sync({ entity_id: entityId, fy, from: P.from, to: P.to, mode });
      while (r.more && !stop.current) { setBusy(r); r = await api.gstr1Sync({ entity_id: entityId }); }
      if (r.busy) setErr(r.message);
      else if (r.error) setErr(r.error);
      else if (!stop.current) setMsg(`Read from Zoho Books for ${P.text} (FY ${fy}).`);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(null);
    await loadMeta(); await loadReport();
  };
  const stopFetch = async () => { stop.current = true; try { await api.gstr1Stop(entityId); } catch (e) { setErr(errMsg(e)); } };

  const filters = (
    <Panel title="Filters">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 170px) 1fr', gap: '12px 18px', alignItems: 'center', fontSize: 13 }}>
        <b>Company *</b>
        <span>{entity ? <><b>{entity.short_code}</b> — {entity.legal_name} <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Choose one company in the Company filter above (compulsory)</span>}</span>
        <b>Registration</b>
        <span>{regIds ? <>{org.registrations.filter(r => regIds.split(',').includes(r.id)).map(r => r.number).join(', ') || 'Chosen in the filter bar'} <span style={S.muted}>— only {regIds.includes(',') ? 'these GSTINs' : 'this GSTIN'}</span></> : <>All GSTINs of the company <span style={S.muted}>— one row per GSTIN; choose a registration in the filter bar to see only that GSTIN</span></>}</span>
        <b>Financial Year *</b>
        <span>{fy ? <><b>{fy}</b> <span style={S.muted}>— from the filter bar above</span></> : <span style={{ color: C.red }}>Select the financial year in the filter bar above (compulsory)</span>}</span>
        <b>Reporting Period *</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div role="radiogroup" aria-label="Reporting period type" style={{ display: 'flex', gap: 6 }}>
            {[['month', 'Month'], ['range', 'Date range']].map(([k, l]) => <Btn key={k} small kind={P.per.kind === k ? 'primary' : 'ghost'} role="radio" aria-checked={P.per.kind === k}
              onClick={() => P.setPer(x => (k === 'range' ? { ...x, kind: k, from: x.from || P.from, to: x.to || P.to } : { ...x, kind: k }))}>{l}</Btn>)}
          </div>
          {P.per.kind === 'month' && <label style={{ fontSize: 12, color: '#738097' }}>Month<select aria-label="Reporting month" value={P.month} onChange={e => { const v = e.target.value; P.setPer(x => ({ ...x, month: v })); }} style={{ ...S.input, width: 170, display: 'block', marginTop: 4 }}>
            {P.months.map(x => <option key={x} value={x}>{longMonth(x)}</option>)}</select></label>}
          {P.per.kind === 'range' && <>
            <label style={{ fontSize: 12, color: '#738097' }}>From<input type="date" aria-label="Reporting period from" value={P.per.from} min={P.bounds?.start} max={P.bounds?.end} onChange={e => { const v = e.target.value; P.setPer(x => ({ ...x, from: v })); }} style={{ ...S.input, width: 160, display: 'block', marginTop: 4 }} /></label>
            <label style={{ fontSize: 12, color: '#738097' }}>To<input type="date" aria-label="Reporting period to" value={P.per.to} min={P.per.from || P.bounds?.start} max={P.bounds?.end} onChange={e => { const v = e.target.value; P.setPer(x => ({ ...x, to: v })); }} style={{ ...S.input, width: 160, display: 'block', marginTop: 4 }} /></label>
          </>}
          {P.error && <span style={{ color: C.red, fontSize: 12 }}>{P.error}</span>}
          {P.per.kind === 'range' && !P.error && !P.complete && <span style={{ color: C.red, fontSize: 12 }}>Choose both dates inside FY {fy || '—'} (compulsory)</span>}
        </div>
      </div>
      <p style={{ ...S.small, marginBottom: 0 }}>Invoices are taken by their invoice date and credit notes by their credit note date — a credit note counts in this period even when its invoice belongs to an earlier one. Void, cancelled and draft documents are left out of every summary and detail view.</p>
    </Panel>
  );

  if (!entityId) return <>{filters}<Note tone="info">Choose <b>one company</b> in the Company filter above — GSTR-1 is read per company (one Zoho Books organisation).</Note></>;
  if (!m) return <>{filters}{err ? <Note tone="error">{err}</Note> : <Empty>Loading…</Empty>}</>;
  if (!m.live) return <>{filters}<Note tone="info">GSTR-1 reads Zoho Books, so it works in the <b>Live</b> space only — the Demo space has no Zoho data.</Note></>;
  if (!m.entity.zoho_org_id) return <>{filters}<Note tone="error"><b>{m.entity.short_code}</b> has no Zoho Books organisation id. Add it in Companies &amp; GSTINs (edit the company), then come back.</Note></>;

  const st = m.status;
  const ex = rep?.excluded;
  const pendingN = ex ? ex.pending.invoice + ex.pending.creditnote : 0;
  const exclText = k => Object.entries(ex?.[k] || {}).map(([s, n]) => `${EXCL[s] || s} ${n}`).join(', ');
  const anyExcl = ex && (Object.keys(ex.invoice).length || Object.keys(ex.creditnote).length);
  const noGstin = ex ? ex.no_gstin.invoice + ex.no_gstin.creditnote : 0;
  const hasData = rep && (rep.invoices.summary.length || rep.credit_notes.summary.length);
  const cur = rep?.currency || 'INR';
  const csv = () => downloadCsv(`GSTR-1_${entity?.short_code || ''}_${P.from}_${P.to}.csv`, {
    Report: 'GSTR-1 — Sales Invoice Summary (Format A), Credit Note Summary (Format B), Net Sales Summary', Company: entity ? `${entity.short_code} — ${entity.legal_name}` : '', 'Financial year': fy,
    'Reporting period': `${P.text} (${P.from} to ${P.to})`, Registration: regIds ? (rep?.registration?.chosen || []).join('; ') : 'All GSTINs', Currency: `${cur} (company's base currency)`,
    'Left out': 'Void, cancelled and draft documents', Net: 'Amounts = invoices less credit notes; Net Count = invoices + credit notes', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  }, ['Section', 'GST No.', 'State', 'Basic Amount', 'IGST', 'CGST', 'SGST', 'Count'], [
    ...[['Format A — Sales invoices', rep.invoices], ['Format B — Credit notes', rep.credit_notes], ['Net Sales Summary', rep.net]].flatMap(([label, part]) => [
      ...part.summary.map(s => [label, s.gstin || 'GSTIN not known', s.state || '', ...COLS.map(c => s[c]), s.count]),
      [label, 'Total', '', ...COLS.map(c => part.total?.[c] ?? 0), part.total?.count ?? 0],
    ]),
  ]);
  const pick = (kind, gstin) => { setOpen(o => (o && o.kind === kind && o.gstin === gstin ? null : { kind, gstin })); };
  return (
    <div>
      {filters}
      {err && <Note tone="error">{err}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      <Toolbar>
        {m.can.fetch && !busy && <Btn kind="primary" disabled={!ready} title={!ready ? 'Choose the reporting period first' : ''} onClick={() => fetchZoho('changes')}>Fetch from Zoho Books</Btn>}
        {m.can.fetch && !busy && <Btn kind="ghost" disabled={!ready} onClick={() => { if (window.confirm('Read every invoice and credit note of this period again from Zoho Books? This takes longer than a normal fetch.')) fetchZoho('full'); }}>Fetch everything again</Btn>}
        {busy && <Btn kind="danger" onClick={stopFetch}>Stop</Btn>}
        <Btn kind="ghost" onClick={() => setFieldsOpen(true)}>Field mapping</Btn>
        <Btn kind="ghost" disabled={!hasData} onClick={csv}>Export · CSV</Btn><PrintBtn />
      </Toolbar>
      {busy && <Note tone="info" style={{ marginBottom: 12 }}><b>Reading Zoho Books…</b> {progressText(busy)} Keep this page open — the fetch continues step by step (about {m.pace.per_minute} Zoho calls a minute; a month of about 450 invoices takes 6–7 minutes the first time, later fetches read only new and changed documents).</Note>}
      <p style={{ ...S.muted, margin: '0 0 12px' }}>
        {st.last_ok_at ? <>Last fetched {dtm(st.last_ok_at)} IST{st.last_period ? ` (${dt(st.last_period.from)}${st.last_period.to ? ` to ${dt(st.last_period.to)}` : ''})` : ''}</> : st.run ? 'The first fetch from Zoho Books is not finished yet.' : 'Not fetched from Zoho Books yet.'}
        {st.run && !busy && <> · <Badge tone="amber">A fetch is unfinished ({st.run.phase}) — click Fetch to continue</Badge></>}
        {st.blocked_until && <> · <Badge tone="red">Zoho paused requests until {dtm(st.blocked_until)}</Badge></>}
      </p>
      {!m.can.fetch && <p style={S.small}>Fetching from Zoho Books needs the Initiator (prepare / file) or Master data right; everyone with this module can see what was fetched.</p>}
      {rep && rep.not_gst && <Notice tone="red">The registration chosen in the filter bar ({(rep.registration.not_gst || []).join(', ') || 'not a GST registration'}) is not a GST registration. Choose a GSTIN there, or clear the Registration filter to see every GSTIN of the company.</Notice>}
      {rep && rep.missing?.length > 0 && !rep.not_gst && <Notice>Not fetched yet for this period: <b>{rep.missing.map(longMonth).join(', ')}</b> — click <b>Fetch from Zoho Books</b>.</Notice>}
      {pendingN > 0 && <Notice tone="red"><b>{pendingN} document(s) were listed but not read in detail yet</b>, so they are not in the figures below: {Object.entries(ex.pending_months || {}).sort().map(([ym, p]) => `${monthName(ym)} — ${[p.invoice && `${p.invoice} invoice(s)`, p.creditnote && `${p.creditnote} credit note(s)`].filter(Boolean).join(', ')}`).join('; ')}. Click <b>Fetch from Zoho Books</b> and keep the page open until it finishes.</Notice>}
      {(rep?.coverage || []).some(c => c.complete === false) && <Notice>Zoho's list for {rep.coverage.filter(c => c.complete === false).map(c => longMonth(c.month)).join(', ')} was shorter than Zoho's own count — fetch again later.</Notice>}
      {anyExcl ? <p style={S.small}>Left out (not in any summary or detail): {[exclText('invoice') && `invoices — ${exclText('invoice')}`, exclText('creditnote') && `credit notes — ${exclText('creditnote')}`].filter(Boolean).join('; ')}.</p> : null}
      {noGstin > 0 && <Notice tone="red">{noGstin} document(s) could not be placed under a company GSTIN (their branch in Zoho Books has no GSTIN{rep.branches_error ? `; Zoho's branch list could not be read: ${rep.branches_error}` : ''}). {regIds ? 'They are not in a GSTIN chosen in the filter.' : 'They are shown as "GSTIN not known".'} Add the GSTIN to the branch in Zoho Books → Settings → Branches, then fetch again.</Notice>}
      {rep?.gstins?.not_recorded?.length > 0 && <Notice>GSTIN(s) found in Zoho Books but not recorded in Companies &amp; GSTINs: <b>{rep.gstins.not_recorded.join(', ')}</b>. They are shown here; add them in Companies &amp; GSTINs to be able to choose them in the Registration filter.</Notice>}
      {rep?.gstins?.without_documents?.length > 0 && <p style={S.small}>No sales invoices or credit notes in this period for: {rep.gstins.without_documents.join(', ')}.</p>}
      {rep && !rep.not_gst && <Flags f={rep.flags || {}} dupes={ex?.duplicates || []} cur={cur} />}

      {rep && !rep.not_gst && <>
        <SummaryPanel kind="invoice" part={rep.invoices} cur={cur} period={P.text} open={open} onPick={pick} q={q} />
        <SummaryPanel kind="creditnote" part={rep.credit_notes} cur={cur} period={P.text} open={open} onPick={pick} q={q} />
        <NetPanel rep={rep} cur={cur} period={P.text} />
        <CheckPanel rep={rep} />
        <FieldsPanel fields={rep.fields} canEdit={m.can.fields} onEdit={() => setFieldsOpen(true)} />
      </>}
      {ready && !rep && !err && <Empty>Loading…</Empty>}
      {!ready && <Empty>Choose the reporting period above.</Empty>}
      {fieldsOpen && <FieldsModal m={m} onClose={() => setFieldsOpen(false)} onSaved={async () => { setFieldsOpen(false); await loadMeta(); await loadReport(); }} />}
    </div>
  );
}

function progressText(b) {
  if (!b || b.phase === 'setup') return 'Reading the organisation and its branches (GSTINs)…';
  if (b.phase === 'lists') return `Listing invoices and credit notes month by month — ${b.months_done || 0} month(s) done, ${b.months_left || 0} to go.`;
  if (b.phase === 'details') return `Reading documents in detail — ${b.details_left ?? '…'} left.`;
  if (b.phase === 'links') return `Looking up the invoices the credit notes name — ${b.links_left ?? '…'} left.`;
  return '';
}

function Flags({ f = {}, dupes = [], cur }) {
  const items = [];
  if (f.tax_mismatch_count) items.push(`${f.tax_mismatch_count} document(s) whose tax lines do not add up to Zoho's tax total: ${f.tax_mismatch.join(', ')}`);
  if (f.total_mismatch_count) items.push(`${f.total_mismatch_count} document(s) whose Basic + GST + adjustment does not equal Zoho's amount: ${f.total_mismatch.join(', ')}`);
  if (f.taxable_vs_zoho_count) items.push(`${f.taxable_vs_zoho_count} document(s) whose Basic Amount differs from Zoho's taxable amount: ${f.taxable_vs_zoho.join(', ')}`);
  if (f.other_tax?.length) items.push(`Tax that is not IGST / CGST / SGST / cess on: ${f.other_tax.join(', ')} — it is in the document amount, not in a tax column`);
  if (f.lines_vs_doc?.length) items.push(`The line breakdown of ${f.lines_vs_doc.join(', ')} differs from the document by more than ₹1 (rounding in Zoho)`);
  if (dupes.length) items.push(`Kept once although found in two months (re-dated in Zoho between fetches): ${dupes.join(', ')}`);
  return <>
    {f.no_gst?.count > 0 && <p style={S.small}>No GST charged: {f.no_gst.count} document(s) have lines without any GST ({amt(f.no_gst.amount)}, e.g. {f.no_gst.docs.slice(0, 3).join(', ')}) — they are in the Basic Amount (Item Tax shows "No GST charged"); in the GSTR-1 return such supplies are reported as nil-rated / exempt / non-GST, not as taxable supplies.</p>}
    {f.cess?.count > 0 && <p style={S.small}>Cess: {amt(f.cess.amount)} on {f.cess.count} document(s) — not in the four tax columns, but included in the invoice / credit note amount ({cur}).</p>}
    {items.length > 0 && <Notice><b>Checks against Zoho's own figures:</b><ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{items.map(t => <li key={t}>{t}</li>)}</ul></Notice>}
  </>;
}

function StateCell({ s }) {
  return <>{s.gstin || <span style={{ color: C.red }}>GSTIN not known</span>}{s.state && <div style={S.small}>{s.state}</div>}</>;
}

function SummaryPanel({ kind, part, cur, period, open, onPick, q }) {
  const K = KIND[kind];
  const heads = ['GST No.', 'Basic Amount (Total)', 'IGST (Total)', 'CGST (Total)', 'SGST (Total)', K.count];
  const isOpen = open && open.kind === kind;
  return (
    <>
      <Panel title={K.title} right={<span style={S.muted}>{period} · amounts in {cur}</span>}>
        <SummaryTable heads={heads} rows={part.summary} total={part.total} empty={`No ${K.many} in this period.`}
          gst={s => <><button type="button" style={link} onClick={() => onPick(kind, s.gstin)} aria-expanded={!!(isOpen && open.gstin === s.gstin)} title={`Show the ${K.many} of this GSTIN`}>{s.gstin || 'GSTIN not known'}</button>{s.state && <div style={S.small}>{s.state}</div>}</>} />
        <p style={{ ...S.small, marginBottom: 0 }}>Click a GST No. to see its {K.many}. {kind === 'invoice' ? 'By invoice date.' : 'By credit note date — amounts as Zoho stores them (positive); the Net Sales Summary subtracts them.'} Each Zoho document counts once.</p>
      </Panel>
      {isOpen && <DocsPanel key={`${kind}:${open.gstin}`} q={q} kind={kind} gstin={open.gstin} row={part.summary.find(s => s.gstin === open.gstin)} period={period} cur={cur} onClose={() => onPick(kind, open.gstin)} />}
    </>
  );
}

function SummaryTable({ heads, rows, total, gst, empty, countTitle }) {
  return (
    <div className="c2-scroll" style={{ overflow: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead><tr>{heads.map((h, i) => <th key={h} scope="col" style={th(h, i > 0)}>{h}</th>)}</tr></thead>
        <tbody>
          {!rows.length && <tr><td colSpan={heads.length} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.2rem' }}>{empty}</td></tr>}
          {rows.map(s => (
            <tr key={s.gstin || 'none'}>
              <td style={S.td}>{gst ? gst(s) : <StateCell s={s} />}</td>
              {COLS.map(c => <td key={c} style={{ ...tdN, color: s[c] < 0 ? C.red : undefined }}>{amt(s[c])}</td>)}
              <td style={tdN} title={countTitle ? countTitle(s) : undefined}>{s.count.toLocaleString('en-IN')}</td>
            </tr>
          ))}
          {rows.length > 0 && total && <tr style={{ background: '#F8F9FD' }}>
            <td style={{ ...S.td, fontWeight: 700 }}>Total</td>
            {COLS.map(c => <td key={c} style={{ ...tdN, fontWeight: 700, color: total[c] < 0 ? C.red : undefined }}>{amt(total[c])}</td>)}
            <td style={{ ...tdN, fontWeight: 700 }}>{total.count.toLocaleString('en-IN')}</td>
          </tr>}
        </tbody>
      </table>
    </div>
  );
}

function NetPanel({ rep, cur, period }) {
  return (
    <Panel title="Net Sales Summary" right={<span style={S.muted}>{period} · amounts in {cur}</span>}>
      <SummaryTable heads={['GST No.', 'Basic Amount (Diff.)', 'IGST (Diff.)', 'CGST (Diff.)', 'SGST (Diff.)', 'Net Count']} rows={rep.net.summary} total={rep.net.total} empty="No sales invoices or credit notes in this period."
        countTitle={s => `${s.invoices} invoice(s) + ${s.credit_notes} credit note(s)`} />
      <p style={{ ...S.small, marginBottom: 0 }}>Amounts = Format A less Format B for the same GSTIN (negative when credit notes are more than invoices). <b>Net Count</b> = the number of sales documents: each invoice counts 1 and each credit note counts 1 (hover a count to see the split). A GSTIN with documents on one side only shows zero for the other.</p>
    </Panel>
  );
}

/** Acceptance check: the server's (A, B = their detail rows; Net = A − B; Net Count = A + B) and the same checked again here from the three tables */
function CheckPanel({ rep }) {
  const A = rep.invoices.summary, B = rep.credit_notes.summary, Nn = rep.net.summary;
  const zero = { basic: 0, igst: 0, cgst: 0, sgst: 0, count: 0 };
  const here = [...new Set([...A, ...B, ...Nn].map(s => s.gstin))].map(g => {
    const a = A.find(s => s.gstin === g) || zero, b = B.find(s => s.gstin === g) || zero, n = Nn.find(s => s.gstin === g);
    return { g, ok: !!n && COLS.every(c => close(n[c], a[c] - b[c])) && n.count === a.count + b.count };
  });
  const totalsOk = ['invoices', 'credit_notes', 'net'].every(k => { const p = rep[k]; return !p.total || (COLS.every(c => close(p.total[c], p.summary.reduce((s, x) => s + x[c], 0))) && p.total.count === p.summary.reduce((s, x) => s + x.count, 0)); });
  const items = rep.check.items || [];
  const ok = rep.check.ok && here.every(x => x.ok) && totalsOk;
  if (!items.length) return null;
  return (
    <Panel title="Acceptance check" right={ok ? <Badge tone="green">Passed for {items.length} GSTIN{items.length === 1 ? '' : 's'}</Badge> : <Badge tone="red">Differences found</Badge>}>
      <div className="c2-scroll" style={{ overflow: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>{['GST No.', 'Format A = its invoices', 'Format B = its credit notes', 'Net = A − B (4 amounts)', 'Net Count = A + B', 'Result'].map(h => <th key={h} scope="col" style={th(h)}>{h}</th>)}</tr></thead>
          <tbody>{items.map(i => {
            const p = i.problems.join(' ');
            const mark = bad => (bad ? <span style={{ color: C.red }}>✗</span> : <span style={{ color: C.green }}>✓</span>);
            const h = here.find(x => x.g === i.gstin);
            return (
              <tr key={i.gstin || 'none'}>
                <td style={S.td}>{i.gstin || 'GSTIN not known'}</td>
                <td style={S.td}>{mark(/Format A/.test(p))} {i.invoices} invoice(s)</td>
                <td style={S.td}>{mark(/Format B/.test(p))} {i.credit_notes} credit note(s)</td>
                <td style={S.td}>{mark(/Net (basic|igst|cgst|sgst)|missing/.test(p) || (h && !h.ok))}</td>
                <td style={S.td}>{mark(/Net Count/.test(p))} {i.invoices} + {i.credit_notes} = {i.invoices + i.credit_notes}</td>
                <td style={S.td}>{i.ok && (!h || h.ok) ? <Badge tone="green">Passed</Badge> : <><Badge tone="red">Check</Badge> <span style={S.small}>{p || 'Net row differs from the tables above'}</span></>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p style={{ ...S.small, marginBottom: 0 }}>Worked out again on the server from the document rows (not from the summary code) and checked once more in this page from the three tables above{totalsOk ? '' : ' — a Total row does not equal the sum of its GSTIN rows'}. Opening a GST No. also checks that its documents add up to its row.</p>
    </Panel>
  );
}

function DocsPanel({ q, kind, gstin, row, period, cur, onClose }) {
  const K = KIND[kind];
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const ref = useRef(null);
  useEffect(() => {
    let live = true;
    api.gstr1Docs({ ...q, kind, gstin }).then(x => { if (live) setD(x); }).catch(e => { if (live) setErr(errMsg(e)); });
    return () => { live = false; };
  }, [q, kind, gstin]);
  useEffect(() => { if (ref.current && ref.current.scrollIntoView) ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, []);
  const docs = d?.docs || [];
  const s = search.trim().toLowerCase();
  const shownAll = s ? docs.filter(x => [x.client, x.no, x.client_gstin, x.category, x.head, x.supply, ...(x.assoc || []).map(a => a.no)].some(v => String(v || '').toLowerCase().includes(s))) : docs;
  const pages = Math.max(1, Math.ceil(shownAll.length / PAGE));
  const shown = shownAll.slice((page - 1) * PAGE, page * PAGE);
  const tot = { count: new Set(docs.map(x => x.id)).size, amount: r2(docs.reduce((t, x) => t + x.amount, 0)) };
  for (const c of COLS) tot[c] = r2(docs.reduce((t, x) => t + x[c], 0));
  const matches = d && row && COLS.every(c => close(tot[c], row[c])) && tot.count === row.count;
  const isCn = kind === 'creditnote';
  const heads = ['GSTIN No.', 'Client Name', K.date, K.no, ...(isCn ? ['Associated Invoice No.', 'Associated Invoice Date'] : []), `Basic Amount (${cur})`, 'Item Tax', `IGST Amount (${cur})`, `CGST Amount (${cur})`, `SGST Amount (${cur})`, `${K.amount} (${cur})`, 'Place of Supply', 'E-Invoice Status', 'Currency Code', 'Supply Type', 'P&L Head Name', K.category];
  const numeric = new Set([`Basic Amount (${cur})`, `IGST Amount (${cur})`, `CGST Amount (${cur})`, `SGST Amount (${cur})`, `${K.amount} (${cur})`]);
  const foreign = docs.filter(x => x.cur && x.cur !== cur).length;
  const csv = () => downloadCsv(`GSTR-1_${K.Many.replace(' ', '_')}_${gstin || 'no_GSTIN'}_${q.from}_${q.to}.csv`, {
    Report: `GSTR-1 — ${K.Many} of ${gstin || 'GSTIN not known'}`, 'Reporting period': `${period} (${q.from} to ${q.to})`, Currency: `Amounts in ${cur} (company's base currency); foreign-currency documents converted at their own exchange rate`,
    'Line rows': 'Rows marked "Line" break down documents whose item tax or P&L head differ between lines; they are not counted again', Exported: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  }, ['Row', ...heads, 'Customer GSTIN', 'Amount in document currency', 'Exchange rate', 'TDS deducted by the customer (in Zoho)'], docs.flatMap(x => [
    ['Document', x.gstin, x.client, x.date, x.no, ...(isCn ? [(x.assoc || []).map(a => a.no).join('; '), (x.assoc || []).map(a => a.date).join('; ')] : []), x.basic, x.item_tax, x.igst, x.cgst, x.sgst, x.amount, `${x.pos}${x.pos_name ? ` — ${x.pos_name}` : ''}`, x.einv, x.cur, x.supply, x.head, x.category, x.client_gstin, x.amount_doc, x.rate, x.tds],
    ...(x.lines || []).map(l => ['Line', x.gstin, l.name, '', x.no, ...(isCn ? ['', ''] : []), l.basic, l.item_tax, l.igst, l.cgst, l.sgst, '', '', '', '', '', l.account, '', '', '', '', '']),
  ]));
  return (
    <div ref={ref}>
      <Panel title={`${K.Many} — ${gstin || 'GSTIN not known'}`} right={<span style={{ ...S.row, gap: 8 }}><span style={S.muted}>{period}</span><Btn small kind="ghost" disabled={!docs.length} onClick={csv}>Export · CSV</Btn><Btn small kind="ghost" onClick={onClose}>Close</Btn></span>}>
        {err && <Note tone="error">{err}</Note>}
        {!d && !err && <Empty>Loading…</Empty>}
        {d && <>
          <div className="c2-noprint" style={{ ...S.row, marginBottom: 10, justifyContent: 'space-between' }}>
            <input aria-label={`Search ${K.many}`} placeholder={`Search client, ${K.one} no., category…`} value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} style={{ ...S.input, width: 280 }} />
            {shownAll.length > PAGE && <span style={S.muted}>Rows {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, shownAll.length)} of {shownAll.length} <Btn small kind="ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>‹ Previous</Btn><Btn small kind="ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next ›</Btn></span>}
          </div>
          <p style={{ ...S.small, marginTop: 0 }}>Amounts in {cur} (the company's base currency){foreign ? ` — ${foreign} document(s) in another currency are converted at their own exchange rate; the original amount is shown under the ${K.amount.toLowerCase()} and the currency in Currency Code` : ''}. {K.amount} = the full document amount (before any TDS the customer deducts). Documents whose item tax or P&L head differ between lines show their lines below them (not counted again).</p>
          <div className="c2-scroll" style={{ overflow: 'auto', maxHeight: 640 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead><tr>{heads.map(h => <th key={h} scope="col" style={th(h, numeric.has(h))}>{h}</th>)}</tr></thead>
              <tbody>
                {!shownAll.length && <tr><td colSpan={heads.length} style={{ ...S.td, textAlign: 'center', color: C.muted, padding: '1.2rem' }}>{s ? `No ${K.many} match the search.` : `No ${K.many} for this GSTIN in this period.`}</td></tr>}
                {shown.map(x => (
                  <React.Fragment key={x.id}>
                    <tr>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{x.gstin || '—'}</td>
                      <td style={S.td}>{x.client}{x.client_gstin && <div style={S.small}>{x.client_gstin}</div>}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{dt(x.date)}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{x.no}</td>
                      {isCn && <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{(x.assoc || []).length ? x.assoc.map((a, i) => <div key={i}>{a.no || '—'}</div>) : <span style={{ color: C.muted }}>—</span>}</td>}
                      {isCn && <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{(x.assoc || []).map((a, i) => <div key={i}>{a.date ? dt(a.date) : <span style={{ color: C.muted }}>not known</span>}</div>)}</td>}
                      <td style={tdN}>{amt(x.basic)}</td>
                      <td style={S.td}>{x.item_tax || <span style={{ color: C.amber }}>—</span>}</td>
                      <td style={tdN}>{amt(x.igst)}</td>
                      <td style={tdN}>{amt(x.cgst)}</td>
                      <td style={tdN}>{amt(x.sgst)}</td>
                      <td style={tdN}>{amt(x.amount)}{x.cur && x.cur !== cur && <div style={S.small}>{x.cur} {Number(x.amount_doc).toLocaleString('en-IN', { maximumFractionDigits: 2 })} @ {x.rate}</div>}{x.tds ? <div style={S.small} title="TDS the customer deducted, recorded on the document in Zoho">TDS {amt(x.tds)}</div> : null}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{x.pos ? `${x.pos}${x.pos_name ? ` — ${x.pos_name}` : ''}` : <span style={{ color: C.amber }}>—</span>}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>{x.einv}</td>
                      <td style={S.td}>{x.cur}</td>
                      <td style={{ ...S.td, minWidth: 110 }}>{x.supply}</td>
                      <td style={{ ...S.td, minWidth: 160 }}>{x.head || <span style={{ color: C.amber }}>No account</span>}</td>
                      <td style={S.td}>{x.category || <span style={{ color: C.amber }}>Not filled</span>}</td>
                    </tr>
                    {(x.lines || []).map((l, i) => (
                      <tr key={`${x.id}:${i}`} style={{ background: '#FBFBFE', color: C.muted }}>
                        <td style={S.td} />
                        <td style={{ ...S.td, paddingLeft: 22, fontSize: 12 }} colSpan={isCn ? 5 : 3}>↳ Line {i + 1}: {l.name || '—'}{l.hsn ? <span style={S.small}> · HSN/SAC {l.hsn}</span> : null}</td>
                        <td style={{ ...tdN, fontSize: 12 }}>{amt(l.basic)}</td>
                        <td style={{ ...S.td, fontSize: 12 }}>{l.item_tax}</td>
                        <td style={{ ...tdN, fontSize: 12 }}>{amt(l.igst)}</td>
                        <td style={{ ...tdN, fontSize: 12 }}>{amt(l.cgst)}</td>
                        <td style={{ ...tdN, fontSize: 12 }}>{amt(l.sgst)}</td>
                        <td style={S.td} colSpan={5} />
                        <td style={{ ...S.td, fontSize: 12 }}>{l.account || '—'}</td>
                        <td style={S.td} />
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
                {docs.length > 0 && <tr style={{ background: '#F8F9FD' }}>
                  <td style={{ ...S.td, fontWeight: 700 }} colSpan={isCn ? 6 : 4}>Total — {tot.count.toLocaleString('en-IN')} {tot.count === 1 ? K.one : K.many}{s ? ' (all, not only the search)' : ''}</td>
                  <td style={{ ...tdN, fontWeight: 700 }}>{amt(tot.basic)}</td>
                  <td style={S.td} />
                  <td style={{ ...tdN, fontWeight: 700 }}>{amt(tot.igst)}</td>
                  <td style={{ ...tdN, fontWeight: 700 }}>{amt(tot.cgst)}</td>
                  <td style={{ ...tdN, fontWeight: 700 }}>{amt(tot.sgst)}</td>
                  <td style={{ ...tdN, fontWeight: 700 }}>{amt(tot.amount)}</td>
                  <td style={S.td} colSpan={6} />
                </tr>}
              </tbody>
            </table>
          </div>
          {row && <p style={{ ...S.small, marginBottom: 0, color: matches ? C.green : C.red }}>{matches ? `✓ ${tot.count === 1 ? `This ${K.one} adds` : `These ${tot.count} ${K.many} add`} up to the ${gstin || 'GSTIN not known'} row of ${K.title.split(' — ')[1]} (Basic, IGST, CGST, SGST and the count).` : `✗ These ${K.many} do not add up to the ${K.title.split(' — ')[1]} row — fetch again; if it stays, tell the dashboard team.`}</p>}
        </>}
      </Panel>
    </div>
  );
}

const FIELD_TONE = { ok: ['green', 'From Zoho'], derived: ['lav', 'Worked out'], gaps: ['amber', 'Some values missing'], missing: ['red', 'Mapping needed'] };
function FieldsPanel({ fields, canEdit, onEdit }) {
  if (!fields || !fields.length) return null;
  return (
    <Panel title="Field mapping" right={canEdit ? <Btn small kind="ghost" onClick={onEdit}>Change category fields</Btn> : null}>
      <div className="c2-scroll" style={{ overflow: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>{['Column', 'Where it comes from', 'Status'].map(h => <th key={h} scope="col" style={th(h)}>{h}</th>)}</tr></thead>
          <tbody>{fields.map(f => {
            const [tone, label] = FIELD_TONE[f.status] || ['grey', f.status];
            return (
              <tr key={f.column}>
                <td style={{ ...S.td, fontWeight: 600, whiteSpace: 'nowrap' }}>{f.column}</td>
                <td style={S.td}>{f.source}</td>
                <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                  <Badge tone={f.info ? 'grey' : tone}>{f.info ? 'From Zoho' : label}</Badge>
                  {f.missing > 0 && <div style={S.small}>{f.info ? `${f.missing} of ${f.of} ${f.unit}(s) have no e-invoice ("Not generated")` : f.status === 'missing' && f.key ? (f.of ? `None of the ${f.of} ${f.unit}s has a value — choose the right field` : 'Choose the field') : `${f.missing} of ${f.of} ${f.unit}(s) without a value`}</div>}
                  {f.status === 'missing' && !f.missing && f.key && <div style={S.small}>Not mapped — {canEdit ? 'choose the field' : 'ask someone with the Master data right to choose the field'}</div>}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </Panel>
  );
}

function FieldsModal({ m, onClose, onSaved }) {
  const [v, setV] = useState({ invoice_category: m.fields.invoice_category || '', creditnote_category: m.fields.creditnote_category || '' });
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const opts = kind => Object.entries((m.custom_fields || {})[kind] || {}).sort((a, b) => a[1].localeCompare(b[1]));
  const save = async () => {
    setErr(''); setSaving(true);
    try { await api.gstr1Fields({ entity_id: m.entity.id, ...v }); await onSaved(); } catch (e) { setErr(errMsg(e)); }
    setSaving(false);
  };
  const sel = (key, kind, label) => (
    <label style={{ display: 'block', fontSize: 13, marginBottom: 14 }}><b>{label}</b>
      <select aria-label={label} value={v[key]} disabled={!m.can.fields} onChange={e => { const x = e.target.value; setV(o => ({ ...o, [key]: x })); }} style={{ ...S.input, display: 'block', marginTop: 6 }}>
        <option value="">— Not mapped —</option>
        {v[key] && !opts(kind).some(o => o[0] === v[key]) && <option value={v[key]}>{v[key]} (not seen on the documents read)</option>}
        {opts(kind).map(([api, l]) => <option key={api} value={api}>{l} ({api})</option>)}
      </select>
    </label>
  );
  return (
    <Modal title="GSTR-1 field mapping" onClose={onClose} width={560}>
      <p style={{ ...S.muted, marginTop: 0 }}>Item Tax, E-Invoice Status, Place of Supply and P&amp;L Head Name (each line's income account) come straight from Zoho Books; Supply Type is worked out from the customer's GST treatment. The two category columns come from a Zoho custom field — choose which one for <b>{m.entity.short_code}</b>.</p>
      {!opts('invoice').length && !opts('creditnote').length && <Note tone="info">No custom fields seen yet — fetch a period first; the list then shows the custom fields on this company's invoices and credit notes.</Note>}
      {sel('invoice_category', 'invoice', 'Invoice Category')}
      {sel('creditnote_category', 'creditnote', 'Credit Note Category')}
      {err && <Note tone="error">{err}</Note>}
      <div style={{ ...S.row, justifyContent: 'flex-end' }}>
        <Btn kind="ghost" onClick={onClose}>{m.can.fields ? 'Cancel' : 'Close'}</Btn>
        {m.can.fields && <Btn kind="primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</Btn>}
      </div>
      {!m.can.fields && <p style={S.small}>Changing these needs the Master data right.</p>}
    </Modal>
  );
}
