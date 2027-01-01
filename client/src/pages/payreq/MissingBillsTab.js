import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { pr, errMsg } from './api';
import { S, Card, Drawer, Field, Msg, ReasonModal, Modal, Badge, rs, d8, dt8, periodLabel, fyOf, quarterOf, halfOf, MultiSelect, FilePreview, Pager, Th, sortRows, exportXlsx } from './ui';

// ─── Payment Request → GSTR-2B Missing Bills ───────────────────────────────────
// Documents GSTR-2B Reco shows as "GSTR-2B only" (reported by the supplier, no bill in Zoho Books). The Procurement Team collects
// and uploads the bill, Accounts books it; once GSTR-2B Reco matches it, it moves to the history. Server: /api/payment-request/mb/*.

const STATUS_COLOR = { pending: 'red', received: 'orange', booked: 'green', reconciled: 'darkgreen', in_books_review: 'teal', excluded: 'grey', gone: 'grey' };
const EMPTY = { company: 'all', gstin: 'all', fy: 'all', quarter: 'all', half: 'all', month: 'all', basis: 'period', from: '', to: '', vendors: [], vgstin: '', category: 'all', doctype: 'all', attach: 'all', booking: 'all', status: 'all', q: '' };
const CARD_FILTER = { pending: { status: 'pending' }, received: { attach: 'yes' }, booking: { status: 'received' }, booked: { status: 'booked' }, notfound: { category: 'Vendor Not Found' } };
const sumP = (rows, f) => rows.reduce((a, r) => a + r.sign * (f(r) || 0), 0);

function dateOf(r, basis) { return basis === 'invoice' ? r.date : (r.period ? `${r.period}-01` : ''); }

export default function MissingBillsTab({ meta, preset, onPresetUsed }) {
  const rights = meta.rights;
  const [view, setView] = useState('active');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [sort, setSort] = useState({ k: 'period', dir: 'asc' });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  const [mode, setMode] = useState('rows');                 // rows | vendors
  const [preview, setPreview] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [edit, setEdit] = useState(null);                   // { key, team, text }
  const [unbook, setUnbook] = useState(null);
  const [replace, setReplace] = useState(null);             // { key, att }
  const [removeAtt, setRemoveAtt] = useState(null);

  const load = useCallback(async (v = view) => {
    setBusy(true); setError('');
    try { setData(await pr.mbRows(v)); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }, [view]);
  useEffect(() => { load(view); }, [view, load]);
  // "Go to Missing Bills" from a restricted payment request: company + vendor applied
  useEffect(() => {
    if (!preset) return;
    setF({ ...EMPTY, company: preset.company || 'all', vgstin: preset.vendor_gstin || '' });
    setView('active'); setMode('rows'); setPage(1);
    onPresetUsed && onPresetUsed();
  }, [preset, onPresetUsed]);

  const rows = useMemo(() => (data ? data.rows : []), [data]);
  const set = patch => { setF(x => ({ ...x, ...patch })); setPage(1); };

  const filtered = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return rows.filter(r => {
      if (f.company !== 'all' && r.company !== f.company) return false;
      if (f.gstin !== 'all' && r.gstin !== f.gstin) return false;
      const dd = dateOf(r, f.basis);
      if (f.fy !== 'all' && fyOf(dd) !== f.fy) return false;
      if (f.quarter !== 'all' && quarterOf(dd) !== f.quarter) return false;
      if (f.half !== 'all' && halfOf(dd) !== f.half) return false;
      if (f.month !== 'all' && String(dd).slice(5, 7) !== f.month) return false;
      if (f.from && (!r.date || r.date < f.from)) return false;
      if (f.to && (!r.date || r.date > f.to)) return false;
      if (f.vendors.length && !f.vendors.includes(r.vendor_gstin)) return false;
      if (f.vgstin && !r.vendor_gstin.includes(f.vgstin.trim().toUpperCase())) return false;
      if (f.category !== 'all' && r.vendor_category !== f.category) return false;
      if (f.doctype !== 'all' && r.doc_type !== f.doctype) return false;
      if (f.attach === 'yes' && !r.attachments.length) return false;
      if (f.attach === 'no' && r.attachments.length) return false;
      if (f.booking === 'yes' && !r.booked.value) return false;
      if (f.booking === 'no' && r.booked.value) return false;
      if (f.status !== 'all' && r.status !== f.status) return false;
      if (q && !`${r.vendor_name} ${r.vendor_gstin} ${r.no} ${r.company_name} ${r.gstin} ${r.vendor_category} ${(r.proc_remarks || {}).text || ''} ${(r.acc_remarks || {}).text || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, f]);

  const cards = useMemo(() => {
    const act = filtered.filter(r => r.active);
    const by = st => act.filter(r => r.status === st);
    const withAtt = act.filter(r => r.attachments.length);
    const vendorsNf = new Set(act.filter(r => r.vendor_state === 'not_found').map(r => r.vendor_gstin));
    return {
      total: { n: act.length, amt: sumP(act, r => r.total) }, gst: sumP(act, r => r.gst), vendors: new Set(act.map(r => `${r.company}|${r.vendor_gstin}`)).size,
      pending: { n: by('pending').length, amt: sumP(by('pending'), r => r.total) }, received: { n: withAtt.length, amt: sumP(withAtt, r => r.total) },
      booking: { n: by('received').length, amt: sumP(by('received'), r => r.total) }, booked: { n: by('booked').length, amt: sumP(by('booked'), r => r.total) },
      notfound: { vendors: vendorsNf.size, n: act.filter(r => r.vendor_state === 'not_found').length, amt: sumP(act.filter(r => r.vendor_state === 'not_found'), r => r.total) },
    };
  }, [filtered]);

  const get = (r, k) => ({ company: r.company_name, gstin: r.gstin, vendor: r.vendor_name, vgstin: r.vendor_gstin, category: r.vendor_category, type: r.doc_type_text, no: r.no, date: r.date, period: r.period, taxable: r.sign * r.taxable, igst: r.sign * r.igst, cgst: r.sign * r.cgst, sgst: r.sign * r.sgst, cess: r.sign * r.cess, gst: r.sign * r.gst, total: r.sign * r.total, attach: r.attachments.length, status: r.status_label, booked: r.booked.value ? 1 : 0 }[k]);
  const sorted = useMemo(() => sortRows(filtered, sort, get), [filtered, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const shown = sorted.slice((page - 1) * size, page * size);

  const vendorRows = useMemo(() => {
    const m = new Map();
    for (const r of filtered) {
      const k = `${r.company}|${r.vendor_gstin}`;
      const e = m.get(k) || { key: k, company: r.company_name, vendor: r.vendor_name, vgstin: r.vendor_gstin, category: r.vendor_category, n: 0, pending: 0, received: 0, booked: 0, taxable: 0, gst: 0, total: 0 };
      e.n++; if (r.status === 'pending') e.pending++; if (r.attachments.length) e.received++; if (r.status === 'booked') e.booked++;
      e.taxable += r.sign * r.taxable; e.gst += r.sign * r.gst; e.total += r.sign * r.total;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.pending - a.pending || b.total - a.total);
  }, [filtered]);

  // options
  const opt = useMemo(() => {
    const u = fn => [...new Set(rows.map(fn).filter(Boolean))].sort();
    const vendors = new Map();
    for (const r of rows) if (!vendors.has(r.vendor_gstin)) vendors.set(r.vendor_gstin, { value: r.vendor_gstin, label: r.vendor_name || r.vendor_gstin, sub: r.vendor_gstin });
    return { gstins: u(r => r.gstin), fys: u(r => fyOf(dateOf(r, f.basis))).reverse(), categories: u(r => r.vendor_category), vendors: [...vendors.values()].sort((a, b) => a.label.localeCompare(b.label)) };
  }, [rows, f.basis]);

  const run = async (fn, okText) => { setError(''); setOk(''); try { await fn(); if (okText) setOk(okText); await load(); } catch (e) { setError(errMsg(e)); } };
  const fileInputs = useRef({});

  const exportNow = () => exportXlsx(`GSTR2B_Missing_Bills_${new Date().toISOString().slice(0, 10)}.xlsx`, [
    { name: 'Missing bills', rows: sorted, cols: [
      ['Sr. No.', r => sorted.indexOf(r) + 1], ['Company Name', r => r.company_name], ['Recipient GSTIN', r => r.gstin], ['Vendor Name', r => r.vendor_name], ['Vendor GSTIN', r => r.vendor_gstin],
      ['Vendor Category', r => r.vendor_category], ['Document Type', r => r.doc_type_text], ['Invoice Number', r => r.no], ['Invoice Date', r => d8(r.date)], ['GSTR-2B Period', r => periodLabel(r.period)],
      ['Taxable Amount', r => r.sign * r.taxable, 'money'], ['IGST', r => r.sign * r.igst, 'money'], ['CGST', r => r.sign * r.cgst, 'money'], ['SGST', r => r.sign * r.sgst, 'money'], ['Cess', r => r.sign * r.cess, 'money'],
      ['Total GST Amount', r => r.sign * r.gst, 'money'], ['Total Invoice Amount', r => r.sign * r.total, 'money'],
      ['Bill Attachment', r => r.attachments.map(a => `${a.name} (${a.by.name}, ${dt8(a.at)})`).join('; ')], ['Procurement Remarks', r => (r.proc_remarks || {}).text || ''], ['Accounts Remarks', r => (r.acc_remarks || {}).text || ''],
      ['Bill Booked', r => (r.booked.value ? `Yes — ${r.booked.by.name}, ${dt8(r.booked.at)}` : 'No')], ['Current Status', r => r.status_label],
    ] },
    { name: 'Vendor summary', rows: vendorRows, cols: [['Company', r => r.company], ['Vendor Name', r => r.vendor], ['Vendor GSTIN', r => r.vgstin], ['Vendor Category', r => r.category], ['Documents', r => r.n], ['Bill Pending', r => r.pending], ['Bill Uploaded', r => r.received], ['Booked', r => r.booked], ['Taxable', r => r.taxable, 'money'], ['GST', r => r.gst, 'money'], ['Total', r => r.total, 'money']] },
  ]).catch(e => setError(errMsg(e)));

  const totalsRow = useMemo(() => ({ taxable: sumP(filtered, r => r.taxable), igst: sumP(filtered, r => r.igst), cgst: sumP(filtered, r => r.cgst), sgst: sumP(filtered, r => r.sgst), cess: sumP(filtered, r => r.cess), gst: sumP(filtered, r => r.gst), total: sumP(filtered, r => r.total) }), [filtered]);
  const cardClick = k => { setF({ ...EMPTY, company: f.company, gstin: f.gstin, ...CARD_FILTER[k] }); setView('active'); setMode('rows'); setPage(1); };

  if (!data && busy) return <div style={S.center}>Reading GSTR-2B Reco results…</div>;
  return (
    <div>
      <Msg error={error} ok={ok} onClose={() => { setError(''); setOk(''); }} />
      {data && data.refresh && data.refresh.error && <div style={S.notice}>The list could not be brought up to date with GSTR-2B Reco just now ({data.refresh.error}); showing what was last read.</div>}
      {data && Object.values(data.vendors || {}).some(v => v.error) && <div style={S.notice}>The Zoho vendor master could not be read for every company, so some Vendor Categories show as "Vendor Not Found". Try Refresh.</div>}

      <div style={{ ...S.grid(185), marginBottom: '1rem' }}>
        <Card title="Total Missing Bills" value={cards.total.n} sub={rs(cards.total.amt)} onDrill={() => cardClick('all')} def="GSTR-2B-only documents in the current filters (credit notes subtract in amounts)" />
        <Card title="Total Missing Bill Amount" value={rs(cards.total.amt)} sub={`${cards.total.n} document(s)`} onDrill={() => cardClick('all')} def="Total invoice value of the missing documents" />
        <Card title="Total GST Amount" value={rs(cards.gst)} sub="IGST + CGST + SGST + cess" def="GST on the missing documents" />
        <Card title="Total Unique Vendors" value={cards.vendors} sub="by company and GSTIN" onDrill={() => { setMode('vendors'); setView('active'); }} def="Distinct supplier GSTINs" />
        <Card title="Bills Pending Collection" value={cards.pending.n} sub={rs(cards.pending.amt)} tone={cards.pending.n ? 'bad' : 'good'} onDrill={() => cardClick('pending')} def="No bill uploaded yet — these stop the vendor's payment requests" />
        <Card title="Bills Received" value={cards.received.n} sub={rs(cards.received.amt)} onDrill={() => cardClick('received')} def="At least one bill uploaded" />
        <Card title="Bills Pending Booking" value={cards.booking.n} sub={rs(cards.booking.amt)} tone={cards.booking.n ? 'warn' : undefined} onDrill={() => cardClick('booking')} def="Bill uploaded, not yet marked as booked by Accounts" />
        <Card title="Bills Booked" value={cards.booked.n} sub={rs(cards.booked.amt)} tone="good" onDrill={() => cardClick('booked')} def="Marked as booked by Accounts (until GSTR-2B Reco matches them)" />
        <Card title="Vendors Not Found in Zoho Books" value={cards.notfound.vendors} sub={`${cards.notfound.n} document(s) · ${rs(cards.notfound.amt)}`} tone={cards.notfound.vendors ? 'warn' : undefined} onDrill={() => cardClick('notfound')} def="Supplier GSTIN not in the company's Zoho vendor master" />
      </div>

      <div style={{ ...S.card, padding: '0.8rem 1rem' }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="Company"><select style={S.select} value={f.company} onChange={e => set({ company: e.target.value, gstin: 'all' })}><option value="all">All companies</option>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Recipient GSTIN"><select style={S.select} value={f.gstin} onChange={e => set({ gstin: e.target.value })}><option value="all">All GSTINs</option>{opt.gstins.filter(g => f.company === 'all' || rows.some(r => r.company === f.company && r.gstin === g)).map(g => <option key={g}>{g}</option>)}</select></Field>
          <Field label="Period basis"><select style={S.select} value={f.basis} onChange={e => set({ basis: e.target.value, fy: 'all' })}><option value="period">GSTR-2B period</option><option value="invoice">Invoice date</option></select></Field>
          <Field label="Financial year"><select style={S.select} value={f.fy} onChange={e => set({ fy: e.target.value })}><option value="all">All</option>{opt.fys.map(y => <option key={y}>{y}</option>)}</select></Field>
          <Field label="Quarter"><select style={S.select} value={f.quarter} onChange={e => set({ quarter: e.target.value })}><option value="all">All</option>{['Q1', 'Q2', 'Q3', 'Q4'].map(q => <option key={q}>{q}</option>)}</select></Field>
          <Field label="Half"><select style={S.select} value={f.half} onChange={e => set({ half: e.target.value })}><option value="all">All</option><option>H1</option><option>H2</option></select></Field>
          <Field label="Month"><select style={S.select} value={f.month} onChange={e => set({ month: e.target.value })}><option value="all">All</option>{['04', '05', '06', '07', '08', '09', '10', '11', '12', '01', '02', '03'].map(m => <option key={m} value={m}>{periodLabel(`2026-${m}`).slice(0, 3)}</option>)}</select></Field>
          <Field label="Invoice date from"><input type="date" style={S.input} value={f.from} onChange={e => set({ from: e.target.value })} /></Field>
          <Field label="to"><input type="date" style={S.input} value={f.to} onChange={e => set({ to: e.target.value })} /></Field>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 8 }}>
          <Field label="Vendor name"><MultiSelect options={opt.vendors} value={f.vendors} onChange={v => set({ vendors: v })} placeholder="All vendors" /></Field>
          <Field label="Vendor GSTIN"><input style={{ ...S.input, width: 170 }} value={f.vgstin} onChange={e => set({ vgstin: e.target.value })} placeholder="contains…" /></Field>
          <Field label="Vendor category"><select style={S.select} value={f.category} onChange={e => set({ category: e.target.value })}><option value="all">All</option>{opt.categories.map(c => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Document type"><select style={S.select} value={f.doctype} onChange={e => set({ doctype: e.target.value })}><option value="all">All</option><option value="INV">Invoice</option><option value="DBN">Debit Note</option><option value="CRN">Credit Note</option></select></Field>
          <Field label="Bill attachment"><select style={S.select} value={f.attach} onChange={e => set({ attach: e.target.value })}><option value="all">All</option><option value="yes">Uploaded</option><option value="no">Not uploaded</option></select></Field>
          <Field label="Bill booking"><select style={S.select} value={f.booking} onChange={e => set({ booking: e.target.value })}><option value="all">All</option><option value="yes">Booked</option><option value="no">Not booked</option></select></Field>
          <Field label="Current status"><select style={S.select} value={f.status} onChange={e => set({ status: e.target.value })}><option value="all">All</option>{Object.entries(meta.mb_statuses).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
          <Field label="Search"><input style={{ ...S.input, width: 200 }} value={f.q} onChange={e => set({ q: e.target.value })} placeholder="Vendor, GSTIN, invoice no, remarks…" /></Field>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
          <span style={{ display: 'inline-flex', border: '1px solid #DFE7E3', borderRadius: 6, overflow: 'hidden' }}>
            {[['active', 'Active missing bills'], ['history', 'Reconciled & history'], ['all', 'All']].map(([k, l]) => <button key={k} onClick={() => { setView(k); setPage(1); }} style={{ ...S.ghost, border: 'none', borderRadius: 0, background: view === k ? '#1C4942' : '#fff', color: view === k ? '#fff' : '#5D6C7B' }}>{l}</button>)}
          </span>
          <span style={{ display: 'inline-flex', border: '1px solid #DFE7E3', borderRadius: 6, overflow: 'hidden' }}>
            {[['rows', 'Transactions'], ['vendors', 'Vendor-wise summary']].map(([k, l]) => <button key={k} onClick={() => setMode(k)} style={{ ...S.ghost, border: 'none', borderRadius: 0, background: mode === k ? '#EAF4EF' : '#fff', color: mode === k ? '#1C4942' : '#5D6C7B', fontWeight: mode === k ? 700 : 400 }}>{l}</button>)}
          </span>
          <button style={S.ghost} onClick={() => { setF(EMPTY); setPage(1); }}>Clear filters</button>
          <button style={S.primary} onClick={exportNow}>Export to Excel</button>
          <button style={S.btn} onClick={() => load()} disabled={busy}>{busy ? 'Refreshing…' : 'Refresh data'}</button>
          <span style={S.small}>Follows GSTR-2B Reco → Reconciliation workbench → GSTR-2B only{data && data.updated_at ? ` · last change seen ${dt8(data.updated_at)}` : ''}. Credit notes subtract in totals.</span>
        </div>
      </div>

      {mode === 'vendors' ? (
        <div style={S.card}>
          <div style={S.cardHead}><span style={S.cardTitle}>Vendor-wise summary ({vendorRows.length})</span><span style={S.small}>Click a vendor to see its documents</span></div>
          <div style={{ overflow: 'auto', maxHeight: '65vh' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Company', 'Vendor', 'Vendor GSTIN', 'Vendor Category', 'Documents', 'Bill Pending', 'Uploaded', 'Booked', 'Taxable', 'GST', 'Total'].map((h, i) => <th key={h} style={{ ...S.th, ...(i >= 4 ? S.thR : {}) }}>{h}</th>)}</tr></thead>
              <tbody>{vendorRows.map(v => (
                <tr key={v.key} style={{ cursor: 'pointer' }} onClick={() => { set({ vendors: [v.vgstin] }); setMode('rows'); }}>
                  <td style={S.td}>{v.company}</td><td style={{ ...S.td, fontWeight: 600, color: '#1C4942' }}>{v.vendor}</td><td style={S.td}>{v.vgstin}</td><td style={S.td}>{v.category}</td>
                  <td style={{ ...S.td, ...S.num }}>{v.n}</td><td style={{ ...S.td, ...S.num, color: v.pending ? '#B91C1C' : undefined, fontWeight: v.pending ? 700 : 400 }}>{v.pending}</td><td style={{ ...S.td, ...S.num }}>{v.received}</td><td style={{ ...S.td, ...S.num }}>{v.booked}</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(v.taxable)}</td><td style={{ ...S.td, ...S.num }}>{rs(v.gst)}</td><td style={{ ...S.td, ...S.num, fontWeight: 600 }}>{rs(v.total)}</td>
                </tr>
              ))}</tbody>
            </table>
            {!vendorRows.length && <div style={S.center}>No missing bills in these filters.</div>}
          </div>
        </div>
      ) : (
        <div style={S.card}>
          <div style={S.cardHead}><span style={S.cardTitle}>{view === 'active' ? 'Active missing bills' : view === 'history' ? 'Reconciled & history' : 'All documents'} ({filtered.length})</span>
            <span style={S.small}>{rights.procurement ? 'Upload bills in the Bill Attachment column (PDF, JPG, JPEG, PNG; several per document).' : 'View only for your role.'}</span></div>
          <div style={{ overflow: 'auto', maxHeight: '68vh' }}>
            <table style={{ borderCollapse: 'collapse', minWidth: 2600 }}>
              <thead><tr>
                <th style={S.th}>Sr. No.</th>
                <Th k="company" sort={sort} setSort={setSort}>Company Name</Th><Th k="gstin" sort={sort} setSort={setSort}>Recipient GSTIN</Th><Th k="vendor" sort={sort} setSort={setSort}>Vendor Name</Th>
                <Th k="vgstin" sort={sort} setSort={setSort}>Vendor GSTIN</Th><Th k="category" sort={sort} setSort={setSort}>Vendor Category</Th><Th k="type" sort={sort} setSort={setSort}>Document Type</Th>
                <Th k="no" sort={sort} setSort={setSort}>Invoice Number</Th><Th k="date" sort={sort} setSort={setSort}>Invoice Date</Th><Th k="period" sort={sort} setSort={setSort}>GSTR-2B Period</Th>
                <Th k="taxable" sort={sort} setSort={setSort} right>Taxable Amount</Th><Th k="igst" sort={sort} setSort={setSort} right>IGST</Th><Th k="cgst" sort={sort} setSort={setSort} right>CGST</Th>
                <Th k="sgst" sort={sort} setSort={setSort} right>SGST</Th><Th k="cess" sort={sort} setSort={setSort} right>Cess</Th><Th k="gst" sort={sort} setSort={setSort} right>Total GST Amount</Th>
                <Th k="total" sort={sort} setSort={setSort} right>Total Invoice Amount</Th><Th k="attach" sort={sort} setSort={setSort}>Bill Attachment</Th>
                <th style={S.th}>Procurement Remarks</th><th style={S.th}>Accounts Remarks</th><Th k="booked" sort={sort} setSort={setSort}>Bill Booked</Th><Th k="status" sort={sort} setSort={setSort}>Current Status</Th>
              </tr></thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={r.key}>
                    <td style={S.td}>{(page - 1) * size + i + 1}</td>
                    <td style={S.td}>{r.company_name}</td>
                    <td style={S.td}>{r.gstin}</td>
                    <td style={{ ...S.td, fontWeight: 600, minWidth: 160 }}>{r.vendor_name}<div><button style={{ ...S.ghost, padding: '0 0.4rem', fontSize: '0.66rem', marginTop: 2 }} onClick={() => setDrawer(r)}>History</button></div></td>
                    <td style={S.td}>{r.vendor_gstin}</td>
                    <td style={{ ...S.td, minWidth: 140 }}>
                      {r.vendor_state === 'mapped' ? r.vendor_category : <Badge small color={r.vendor_state === 'not_found' ? 'red' : 'amber'} label={r.vendor_category} title={r.zoho_vendor ? `Zoho vendor: ${r.zoho_vendor.name}` : ''} />}
                      {r.vendor_state === 'review' && rights.config && <select style={{ ...S.select, fontSize: '0.68rem', marginTop: 3, maxWidth: 170 }} value="" onChange={e => e.target.value && run(() => pr.mbVendorMap(r.company, r.vendor_gstin, e.target.value), 'Vendor chosen for this GSTIN')}><option value="">Choose the vendor…</option>{r.vendor_candidates.map(c => <option key={c.id} value={c.id}>{c.name}{c.category ? ` — ${c.category}` : ''}</option>)}</select>}
                      {r.zoho_vendor && r.vendor_state === 'mapped' && <div style={S.small}>{r.zoho_vendor.name}</div>}
                    </td>
                    <td style={S.td}>{r.doc_type_text}{r.amendment && <div style={S.small}>amended</div>}</td>
                    <td style={S.td}>{r.no}</td>
                    <td style={S.td}>{d8(r.date)}</td>
                    <td style={S.td}>{periodLabel(r.period)}</td>
                    {['taxable', 'igst', 'cgst', 'sgst', 'cess', 'gst'].map(k => <td key={k} style={{ ...S.td, ...S.num, color: r.sign < 0 ? '#B91C1C' : undefined }}>{rs(r.sign * r[k])}</td>)}
                    <td style={{ ...S.td, ...S.num, fontWeight: 600, color: r.sign < 0 ? '#B91C1C' : undefined }} title={r.total_computed ? 'Taxable + GST (the statement gives no invoice value)' : 'Invoice value from GSTR-2B'}>{rs(r.sign * r.total)}</td>
                    <td style={{ ...S.td, minWidth: 210 }}>
                      {r.attachments.map(a => (
                        <div key={a.id} style={{ marginBottom: 4 }}>
                          <button onClick={() => setPreview(a)} style={{ background: 'none', border: 'none', padding: 0, color: '#1C4942', cursor: 'pointer', textDecoration: 'underline', fontSize: '0.74rem', textAlign: 'left' }}>{a.name}</button>
                          {a.version > 1 && <span style={S.small}> v{a.version}</span>}
                          <div style={S.small}>{a.by.name} · {dt8(a.at)}</div>
                          {rights.procurement && <span><button style={{ ...S.ghost, padding: '0 0.35rem', fontSize: '0.64rem' }} onClick={() => setReplace({ key: r.key, att: a })}>Replace</button> <button style={{ ...S.ghost, padding: '0 0.35rem', fontSize: '0.64rem' }} onClick={() => setRemoveAtt({ key: r.key, att: a })}>Remove</button></span>}
                        </div>
                      ))}
                      {rights.procurement && r.state !== 'gone' && (<>
                        <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} ref={el => { fileInputs.current[r.key] = el; }} onChange={e => { const fl = [...e.target.files]; e.target.value = ''; if (fl.length) run(() => pr.mbAttach(r.key, fl), `Uploaded ${fl.length} file(s)`); }} />
                        <button style={{ ...S.btn, padding: '0.15rem 0.5rem', fontSize: '0.7rem' }} onClick={() => fileInputs.current[r.key] && fileInputs.current[r.key].click()}>⬆ Upload bill</button>
                      </>)}
                      {!r.attachments.length && !rights.procurement && <span style={S.small}>Not uploaded</span>}
                    </td>
                    <RemarkCell r={r} team="procurement" can={rights.procurement} onEdit={setEdit} />
                    <RemarkCell r={r} team="accounts" can={rights.accounts || rights.final} onEdit={setEdit} />
                    <td style={{ ...S.td, minWidth: 130 }}>
                      <input type="checkbox" checked={!!r.booked.value} disabled={!(rights.accounts || rights.final) || !r.active}
                        onChange={e => (e.target.checked ? run(() => pr.mbBooked(r.key, true), 'Marked as booked') : setUnbook(r))} />
                      {r.booked.value && <div style={S.small}>{r.booked.by.name}<br />{dt8(r.booked.at)}</div>}
                      {!r.booked.value && r.booked.reason && <div style={S.small} title={r.booked.reason}>corrected by {r.booked.by.name}</div>}
                    </td>
                    <td style={S.td}><Badge label={r.status_label} color={STATUS_COLOR[r.status]} />{r.matched && <div style={S.small}>{r.matched.no ? `Zoho bill ${r.matched.no}` : ''} {r.matched.status_text}</div>}</td>
                  </tr>
                ))}
                {filtered.length > 0 && (
                  <tr style={{ background: '#F4F8F6', fontWeight: 700 }}>
                    <td style={S.td} colSpan={10}>Total of {filtered.length} document(s) in the filters</td>
                    {['taxable', 'igst', 'cgst', 'sgst', 'cess', 'gst', 'total'].map(k => <td key={k} style={{ ...S.td, ...S.num }}>{rs(totalsRow[k])}</td>)}
                    <td style={S.td} colSpan={5} />
                  </tr>
                )}
              </tbody>
            </table>
            {!filtered.length && <div style={S.center}>{rows.length ? 'No document matches these filters.' : view === 'active' ? 'No GSTR-2B-only documents — nothing is missing in Zoho Books.' : 'Nothing here yet.'}</div>}
          </div>
          <Pager page={page} pages={pages} total={sorted.length} size={size} setPage={setPage} setSize={setSize} />
        </div>
      )}

      {preview && <FilePreview file={preview} onClose={() => setPreview(null)} />}
      {drawer && <HistoryDrawer row={drawer} onClose={() => setDrawer(null)} onPreview={setPreview} />}
      {edit && (
        <Modal title={`${edit.team === 'procurement' ? 'Procurement' : 'Accounts'} Remarks — ${edit.row.vendor_name} ${edit.row.no}`} onClose={() => setEdit(null)}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {(edit.team === 'procurement' ? ['Bill requested from vendor.', 'Follow-up taken with vendor.', 'Vendor will share the bill shortly.', 'Bill received and uploaded.', 'Discrepancy identified in the invoice.'] : ['Bill under verification.', 'Incorrect GST amount.', 'Purchase order details required.', 'Revised invoice required.', 'Bill booked in Zoho Books.'])
              .map(t => <button key={t} style={{ ...S.ghost, padding: '0.15rem 0.5rem', fontSize: '0.7rem' }} onClick={() => setEdit(x => ({ ...x, text: t }))}>{t}</button>)}
          </div>
          <textarea autoFocus rows={4} style={{ ...S.input, width: '100%' }} value={edit.text} onChange={e => setEdit(x => ({ ...x, text: e.target.value }))} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <button style={S.ghost} onClick={() => setEdit(null)}>Cancel</button>
            <button style={S.primary} onClick={() => { const e = edit; setEdit(null); run(() => pr.mbRemarks(e.row.key, e.team, e.text), 'Remarks saved'); }}>Save</button>
          </div>
        </Modal>
      )}
      {unbook && <ReasonModal title="Correct the booking confirmation" text={`Untick "Bill booked" for ${unbook.vendor_name} ${unbook.no}. The earlier confirmation stays in the audit trail.`} confirm="Untick" danger onCancel={() => setUnbook(null)} onConfirm={async reason => { const r = unbook; setUnbook(null); await run(() => pr.mbBooked(r.key, false, reason), 'Booking confirmation corrected'); }} />}
      {removeAtt && <ReasonModal title={`Remove ${removeAtt.att.name}`} text="The file stays in the history; it no longer counts as the uploaded bill." confirm="Remove" danger onCancel={() => setRemoveAtt(null)} onConfirm={async reason => { const x = removeAtt; setRemoveAtt(null); await run(() => pr.mbRemove(x.key, x.att.id, reason), 'Attachment removed'); }} />}
      {replace && <ReplaceModal x={replace} onClose={() => setReplace(null)} onDone={async (file, reason) => { const x = replace; setReplace(null); await run(() => pr.mbReplace(x.key, x.att.id, file, reason), 'Attachment replaced — the earlier version is kept in the history'); }} />}
    </div>
  );
}

function RemarkCell({ r, team, can, onEdit }) {
  const v = team === 'procurement' ? r.proc_remarks : r.acc_remarks;
  return (
    <td style={{ ...S.td, minWidth: 190, maxWidth: 260 }}>
      {v && v.text ? <div style={{ whiteSpace: 'pre-wrap' }}>{v.text}<div style={S.small}>{v.by.name} · {dt8(v.at)}</div></div> : <span style={S.small}>—</span>}
      {can && <button style={{ ...S.ghost, padding: '0 0.4rem', fontSize: '0.66rem', marginTop: 3 }} onClick={() => onEdit({ row: r, team, text: (v && v.text) || '' })}>{v && v.text ? 'Edit' : 'Add'}</button>}
    </td>
  );
}

function ReplaceModal({ x, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [reason, setReason] = useState('');
  return (
    <Modal title={`Replace ${x.att.name}`} onClose={onClose}>
      <p style={{ ...S.muted, marginTop: 0 }}>The new file becomes version {(x.att.version || 1) + 1}; the current one stays in the history and can still be opened.</p>
      <Field label="New file (PDF, JPG, JPEG, PNG)"><input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e => setFile(e.target.files[0] || null)} /></Field>
      <Field label="Reason (optional)" style={{ marginTop: 8 }}><input style={{ ...S.input, width: '100%' }} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><button style={S.ghost} onClick={onClose}>Cancel</button><button style={S.primary} disabled={!file} onClick={() => onDone(file, reason)}>Replace</button></div>
    </Modal>
  );
}

function HistoryDrawer({ row, onClose, onPreview }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { pr.mbDetail(row.key).then(setD).catch(e => setErr(errMsg(e))); }, [row.key]);
  return (
    <Drawer title={`${row.vendor_name} — ${row.doc_type_text} ${row.no}`} onClose={onClose}>
      {err && <div style={S.error}>{err}</div>}
      <div style={{ ...S.card, padding: '0.8rem 1rem' }}>
        <div style={S.grid(170)}>
          {[['Company', row.company_name], ['Recipient GSTIN', row.gstin], ['Vendor GSTIN', row.vendor_gstin], ['Invoice date', d8(row.date)], ['GSTR-2B period', periodLabel(row.period)], ['Total', rs(row.sign * row.total)], ['Status', row.status_label], ['First seen', dt8(row.first_seen)], ['Supplier filing', row.filing_date ? `${row.filing_period} on ${d8(row.filing_date)}` : '—']].map(([k, v]) => <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.8rem' }}>{v}</div></div>)}
        </div>
      </div>
      {d && (<>
        <div style={S.card}><div style={S.cardHead}><span style={S.cardTitle}>Attachments — every version</span></div>
          <div style={S.cardBody}>{d.attachments.length ? d.attachments.map(a => (
            <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '0.3rem 0', borderBottom: '1px solid #F0F2F1' }}>
              <span><button onClick={() => onPreview(a)} style={{ background: 'none', border: 'none', padding: 0, color: '#1C4942', cursor: 'pointer', textDecoration: 'underline' }}>{a.name}</button> <span style={S.small}>v{a.version} · {a.by.name} · {dt8(a.at)}</span></span>
              <Badge small label={a.status === 'current' ? 'Current' : a.status === 'replaced' ? 'Replaced' : `Removed: ${a.removed && a.removed.reason}`} color={a.status === 'current' ? 'green' : 'grey'} />
            </div>)) : <span style={S.muted}>No attachment yet.</span>}</div></div>
        <div style={S.card}><div style={S.cardHead}><span style={S.cardTitle}>Activity</span></div>
          <div style={S.cardBody}>
            {[...d.events.map(e => ({ at: e.at, who: 'GSTR-2B Reco', text: e.text })), ...d.history.map(h => ({ at: h.at, who: h.by.name, text: h.text, before: h.before, after: h.after }))].sort((a, b) => String(b.at).localeCompare(String(a.at))).map((e, i) => (
              <div key={i} style={{ padding: '0.35rem 0', borderBottom: '1px solid #F0F2F1' }}>
                <div style={{ fontSize: '0.78rem' }}>{e.text}</div>
                <div style={S.small}>{e.who} · {dt8(e.at)}{e.before !== undefined && e.before !== '' ? ` · before: ${e.before}` : ''}</div>
              </div>))}
          </div></div>
      </>)}
    </Drawer>
  );
}
