import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { pr, errMsg } from './api';
import { S, Card, Field, Msg, Badge, rs, d8, MultiSelect, Pager, Th, sortRows, exportXlsx } from './ui';
import RequestForm from './RequestForm';
import RequestDetail from './RequestDetail';

// ─── Payment Request → Payment Request ─────────────────────────────────────────
// Views by stage, the summary cards, the consolidated report (26 columns) and Excel exports. Creating and editing open the
// form in place of the list; a PR number opens the full request.

const HOLDS = ['missing_bills', 'gst_reg_issue', 'gst_returns_pending', 'gst_verification_pending'];
const EMPTY = { company: 'all', branch: 'all', project: 'all', vendors: [], status: 'all', from: '', to: '', q: '' };

export default function RequestsTab({ meta, onGoToMissingBills }) {
  const names = meta.settings.names, R = meta.rights, me = meta.me.id;
  const VIEWS = useMemo(() => [
    ['mine', 'My Requests', r => r.created_by.id === me],
    ['l2', `Pending ${names.level2} Approval`, r => r.status === 'pending_l2'],
    ['l3', `Accounts Verification (${names.accounts})`, r => r.status === 'pending_l3'],
    ['l4', 'Final Accounts Approval', r => r.status === 'pending_l4'],
    ['approved', 'Approved', r => r.status === 'approved'],
    ['returned', 'Returned / Rejected', r => ['returned', 'rejected'].includes(r.status)],
    ['all', 'All Requests', () => true],
  ], [names, me]);
  const defaultView = R.level2 && !R.procurement ? 'l2' : R.accounts && !R.procurement ? 'l3' : R.final && !R.procurement ? 'l4' : R.procurement && !R.admin ? 'mine' : 'all';
  const [view, setView] = useState(defaultView);
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null);                  // null | { existing }
  const [open, setOpen] = useState(null);
  const [f, setF] = useState(EMPTY);
  const [card, setCard] = useState(null);
  const [sort, setSort] = useState({ k: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);

  const load = useCallback(async () => { setBusy(true); setErr(''); try { setList((await pr.requests()).requests); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }, []);
  useEffect(() => { load(); }, [load]);
  const set = p => { setF(x => ({ ...x, ...p })); setPage(1); };

  const all = useMemo(() => list || [], [list]);
  const filtered = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return all.filter(r => {
      if (f.company !== 'all' && r.company !== f.company) return false;
      if (f.branch !== 'all' && r.branch.name !== f.branch) return false;
      if (f.project !== 'all' && r.project.name !== f.project) return false;
      if (f.vendors.length && !f.vendors.includes(r.vendor.id)) return false;
      if (f.status !== 'all' && r.status !== f.status) return false;
      const d = String(r.created_at).slice(0, 10);
      if (f.from && d < f.from) return false;
      if (f.to && d > f.to) return false;
      if (q && !`${r.number} ${r.vendor.name} ${r.vendor.gstin || ''} ${r.branch.name} ${r.project.name} ${r.created_by.name} ${r.lines.map(l => l.po_no).join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [all, f]);
  const sumOf = (rows, k) => rows.reduce((a, r) => a + (r.totals[k] || 0), 0);
  const cards = useMemo(() => {
    const by = fn => { const rows = filtered.filter(fn); return { n: rows.length, amt: sumOf(rows, 'requested') }; };
    const live = filtered.filter(r => r.status !== 'cancelled');
    return {
      total: { n: live.length, amt: sumOf(live, 'requested') }, draft: by(r => r.status === 'draft'), l2: by(r => r.status === 'pending_l2'), l3: by(r => r.status === 'pending_l3'), l4: by(r => r.status === 'pending_l4'),
      mb: by(r => r.status === 'missing_bills'), gst: by(r => ['gst_reg_issue', 'gst_returns_pending', 'gst_verification_pending'].includes(r.status)), returned: by(r => r.status === 'returned'), rejected: by(r => r.status === 'rejected'),
      approved: by(r => r.status === 'approved'), tds: sumOf(live.filter(r => r.status !== 'rejected'), 'tds'), final: live.filter(r => r.status === 'approved').reduce((a, r) => a + (r.totals.final || 0), 0),
    };
  }, [filtered]);
  const CARD_FN = { total: r => r.status !== 'cancelled', draft: r => r.status === 'draft', l2: r => r.status === 'pending_l2', l3: r => r.status === 'pending_l3', l4: r => r.status === 'pending_l4', mb: r => r.status === 'missing_bills', gst: r => HOLDS.slice(1).includes(r.status), returned: r => r.status === 'returned', rejected: r => r.status === 'rejected', approved: r => r.status === 'approved' };
  const vfn = (VIEWS.find(v => v[0] === view) || VIEWS[6])[2];
  const shownAll = useMemo(() => filtered.filter(r => (card ? CARD_FN[card](r) : vfn(r))), [filtered, card, vfn]); // eslint-disable-line react-hooks/exhaustive-deps
  const get = (r, k) => ({ no: r.number, date: r.created_at, company: r.company_name, branch: r.branch.name, project: r.project.name, vendor: r.vendor.name, po: r.totals.po_total, paid: r.totals.paid, out: r.totals.outstanding, req: r.totals.requested, tds: r.totals.tds, final: r.totals.final, status: r.status_label, days: r.pending_days, by: r.created_by.name }[k]);
  const sorted = useMemo(() => sortRows(shownAll, sort, get), [shownAll, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const shown = sorted.slice((page - 1) * size, page * size);
  const viewCount = id => filtered.filter((VIEWS.find(v => v[0] === id) || VIEWS[6])[2]).length;

  const opt = useMemo(() => {
    const u = fn => [...new Set(all.map(fn).filter(Boolean))].sort();
    const vend = new Map(); for (const r of all) vend.set(r.vendor.id, { value: r.vendor.id, label: r.vendor.name, sub: r.vendor.gstin });
    return { branches: u(r => r.branch.name), projects: u(r => r.project.name), vendors: [...vend.values()].sort((a, b) => a.label.localeCompare(b.label)) };
  }, [all]);

  const COLS = [
    ['PR Number', r => r.number], ['Request Date', r => d8(r.created_at)], ['Company', r => r.company_name], ['Branch', r => r.branch.name], ['Project', r => r.project.name], ['Vendor Name', r => r.vendor.name],
    ['Vendor GSTIN', r => r.vendor.gstin || ''], ['Vendor Category', r => r.vendor.category || 'Category Not Defined'], ['Total PO Amount', r => r.totals.po_total, 'money'], ['Amount Already Paid', r => r.totals.paid, 'money'],
    ['Outstanding Amount', r => r.totals.outstanding, 'money'], ['Requested Amount', r => r.totals.requested, 'money'], ['TDS Amount', r => (r.lines.some(l => l.tds !== null && l.tds !== undefined) ? r.totals.tds : null), 'money'], ['Final Amount', r => r.totals.final, 'money'],
    ['Missing Bills Status', r => r.mb_status], ['GST Registration Status', r => r.gst_reg_status], ['GST Return Filing Status', r => r.gst_filing_status], ['Requested By', r => r.created_by.name],
    [`${names.level2} Approval Date`, r => (r.l2_at ? d8(r.l2_at) : '')], [`${names.accounts} Approval Date`, r => (r.l3_at ? d8(r.l3_at) : '')], ['Final Approval Date', r => (r.l4_at ? d8(r.l4_at) : '')],
    ['Currently Pending With', r => r.pending_with], ['Pending Since', r => (r.pending_since ? d8(r.pending_since) : '')], ['Pending Days', r => (r.pending_days ?? '')], ['Current Status', r => r.status_label],
  ];
  const exportSummary = () => exportXlsx(`Payment_Requests_${new Date().toISOString().slice(0, 10)}.xlsx`, [{ name: 'Payment requests', rows: sorted, cols: COLS }]).catch(e => setErr(errMsg(e)));
  const exportPo = () => {
    const rows = sorted.flatMap(r => r.lines.map((l, i) => ({ r, l, i })));
    return exportXlsx(`Payment_Requests_PO_level_${new Date().toISOString().slice(0, 10)}.xlsx`, [{ name: 'PO level', rows, cols: [
      ['PR Number', x => x.r.number], ['Request Date', x => d8(x.r.created_at)], ['Company', x => x.r.company_name], ['Branch', x => x.r.branch.name], ['Project', x => x.r.project.name], ['Vendor Name', x => x.r.vendor.name], ['Vendor GSTIN', x => x.r.vendor.gstin || ''],
      ['Sr. No.', x => x.i + 1], ['PO Date', x => d8(x.l.po_date)], ['PO Number', x => x.l.po_no], ['PO Basic Amount', x => x.l.basic, 'money'], ['PO GST Amount', x => x.l.gst, 'money'], ['Total PO Amount', x => x.l.total, 'money'],
      ['Amount Already Paid', x => x.l.paid, 'money'], ['Outstanding Amount', x => x.l.outstanding, 'money'], ['Amount to be Paid', x => x.l.requested, 'money'], ['TDS Amount', x => x.l.tds, 'money'], ['Final Amount', x => x.l.final, 'money'],
      ['Current Status', x => x.r.status_label], ['Currently Pending With', x => x.r.pending_with],
    ] }]).catch(e => setErr(errMsg(e)));
  };
  const totalRow = useMemo(() => ({ po: sorted.reduce((a, r) => a + r.totals.po_total, 0), paid: sorted.reduce((a, r) => a + r.totals.paid, 0), out: sorted.reduce((a, r) => a + r.totals.outstanding, 0), req: sorted.reduce((a, r) => a + r.totals.requested, 0), tds: sorted.reduce((a, r) => a + (r.totals.tds || 0), 0), final: sorted.reduce((a, r) => a + (r.totals.final || 0), 0) }), [sorted]);

  if (form) return (
    <RequestForm meta={meta} existing={form.existing} onCancel={() => setForm(null)} onGoToMissingBills={onGoToMissingBills}
      onDone={(msg, r) => { setForm(null); setOk(msg); load(); if (r && r.id) setOpen(r.id); }} />
  );

  const cardOf = (k, title, v, tone, def) => <Card key={k} title={title} value={v.n} sub={rs(v.amt)} tone={tone} def={def} active={card === k} onDrill={() => { setCard(card === k ? null : k); setPage(1); }} drill={card === k ? 'Showing — click to clear' : 'Show →'} />;
  return (
    <div>
      <Msg error={err} ok={ok} onClose={() => { setErr(''); setOk(''); }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={S.muted}>Payment requests against approved Zoho Books purchase orders: Procurement → {names.level2} → {names.accounts} (TDS) → {names.final}. Nothing is paid or posted in Zoho from here.</div>
        {R.procurement && <button style={{ ...S.primary, fontSize: '0.9rem', padding: '0.55rem 1.1rem' }} onClick={() => setForm({ existing: null })}>+ Create Payment Request</button>}
      </div>

      <div style={{ ...S.grid(170), marginBottom: '1rem' }}>
        {cardOf('total', 'Total Payment Requests', cards.total, undefined, 'All requests in the filters except cancelled ones; amount = requested')}
        {cardOf('draft', 'Draft Requests', cards.draft)}
        {cardOf('l2', `Pending ${names.level2} Approval`, cards.l2, cards.l2.n ? 'warn' : undefined)}
        {cardOf('l3', `Pending ${names.accounts} Verification`, cards.l3)}
        {cardOf('l4', 'Pending Final Accounts Approval', cards.l4)}
        {cardOf('mb', 'Missing Bills Hold', cards.mb, cards.mb.n ? 'bad' : undefined, 'Stopped because GSTR-2B missing bills of the vendor are not uploaded')}
        {cardOf('gst', 'GST Compliance Hold', cards.gst, cards.gst.n ? 'bad' : undefined, 'Stopped by the GST registration or return-filing check (or waiting for verification)')}
        {cardOf('returned', 'Returned Requests', cards.returned, cards.returned.n ? 'warn' : undefined)}
        {cardOf('rejected', 'Rejected Requests', cards.rejected)}
        {cardOf('approved', 'Approved Requests', cards.approved, 'good')}
        <Card title="Total TDS Amount" value={rs(cards.tds)} sub="entered by Accounts" />
        <Card title="Final Payable Amount" value={rs(cards.final)} sub="approved – ready for payment" tone="good" />
      </div>

      <div style={S.tabs}>
        {VIEWS.map(([id, label]) => <button key={id} style={S.tab(view === id && !card)} onClick={() => { setView(id); setCard(null); setPage(1); }}>{label} <span style={{ ...S.small, marginLeft: 3 }}>{viewCount(id)}</span></button>)}
      </div>

      <div style={{ ...S.card, padding: '0.8rem 1rem' }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="Company"><select style={S.select} value={f.company} onChange={e => set({ company: e.target.value })}><option value="all">All companies</option>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Branch"><select style={S.select} value={f.branch} onChange={e => set({ branch: e.target.value })}><option value="all">All</option>{opt.branches.map(b => <option key={b}>{b}</option>)}</select></Field>
          <Field label="Project"><select style={S.select} value={f.project} onChange={e => set({ project: e.target.value })}><option value="all">All</option>{opt.projects.map(b => <option key={b}>{b}</option>)}</select></Field>
          <Field label="Vendor"><MultiSelect options={opt.vendors} value={f.vendors} onChange={v => set({ vendors: v })} placeholder="All vendors" /></Field>
          <Field label="Status"><select style={S.select} value={f.status} onChange={e => set({ status: e.target.value })}><option value="all">All</option>{Object.entries(meta.statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Request date from"><input type="date" style={S.input} value={f.from} onChange={e => set({ from: e.target.value })} /></Field>
          <Field label="to"><input type="date" style={S.input} value={f.to} onChange={e => set({ to: e.target.value })} /></Field>
          <Field label="Search"><input style={{ ...S.input, width: 200 }} value={f.q} onChange={e => set({ q: e.target.value })} placeholder="PR no, vendor, PO no…" /></Field>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <button style={S.ghost} onClick={() => { setF(EMPTY); setCard(null); setPage(1); }}>Clear filters</button>
          <button style={S.primary} onClick={exportSummary}>Export summary (Excel)</button>
          <button style={S.btn} onClick={exportPo}>Export PO level (Excel)</button>
          <button style={S.btn} disabled={busy} onClick={load}>{busy ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>{card ? 'Card selection' : (VIEWS.find(v => v[0] === view) || VIEWS[6])[1]} ({sorted.length})</span><span style={S.small}>Click a PR number to open the request</span></div>
        <div style={{ overflow: 'auto', maxHeight: '66vh' }}>
          <table style={{ borderCollapse: 'collapse', minWidth: 3000 }}>
            <thead><tr>
              <Th k="no" sort={sort} setSort={setSort}>PR Number</Th><Th k="date" sort={sort} setSort={setSort}>Request Date</Th><Th k="company" sort={sort} setSort={setSort}>Company</Th><Th k="branch" sort={sort} setSort={setSort}>Branch</Th>
              <Th k="project" sort={sort} setSort={setSort}>Project</Th><Th k="vendor" sort={sort} setSort={setSort}>Vendor Name</Th><th style={S.th}>Vendor GSTIN</th><th style={S.th}>Vendor Category</th>
              <Th k="po" sort={sort} setSort={setSort} right>Total PO Amount</Th><Th k="paid" sort={sort} setSort={setSort} right>Amount Already Paid</Th><Th k="out" sort={sort} setSort={setSort} right>Outstanding Amount</Th>
              <Th k="req" sort={sort} setSort={setSort} right>Requested Amount</Th><Th k="tds" sort={sort} setSort={setSort} right>TDS Amount</Th><Th k="final" sort={sort} setSort={setSort} right>Final Amount</Th>
              <th style={S.th}>Missing Bills Status</th><th style={S.th}>GST Registration Status</th><th style={S.th}>GST Return Filing Status</th><Th k="by" sort={sort} setSort={setSort}>Requested By</Th>
              <th style={S.th}>{names.level2} Approval Date</th><th style={S.th}>{names.accounts} Approval Date</th><th style={S.th}>Final Approval Date</th><th style={S.th}>Currently Pending With</th>
              <th style={S.th}>Pending Since</th><Th k="days" sort={sort} setSort={setSort} right>Pending Days</Th><Th k="status" sort={sort} setSort={setSort}>Current Status</Th><th style={S.th}>Action</th>
            </tr></thead>
            <tbody>
              {shown.map(r => {
                const actionText = r.status === 'pending_l2' && R.level2 ? 'Review' : r.status === 'pending_l3' && R.accounts ? 'Verify' : r.status === 'pending_l4' && R.final ? 'Approve' : r.editable && r.created_by.id === me ? 'Continue' : 'View';
                return (
                  <tr key={r.id}>
                    <td style={S.td}><button onClick={() => setOpen(r.id)} style={{ background: 'none', border: 'none', padding: 0, color: '#1C4942', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', whiteSpace: 'nowrap' }}>{r.number}</button></td>
                    <td style={S.td}>{d8(r.created_at)}</td><td style={S.td}>{r.company_name}</td><td style={S.td}>{r.branch.name}</td><td style={S.td}>{r.project.name}</td><td style={{ ...S.td, fontWeight: 600 }}>{r.vendor.name}</td>
                    <td style={S.td}>{r.vendor.gstin || '—'}</td><td style={S.td}>{r.vendor.category || 'Category Not Defined'}</td>
                    <td style={{ ...S.td, ...S.num }}>{rs(r.totals.po_total)}</td><td style={{ ...S.td, ...S.num }}>{rs(r.totals.paid)}</td><td style={{ ...S.td, ...S.num }}>{rs(r.totals.outstanding)}</td>
                    <td style={{ ...S.td, ...S.num, fontWeight: 700 }}>{rs(r.totals.requested)}</td><td style={{ ...S.td, ...S.num }}>{r.lines.some(l => l.tds !== null && l.tds !== undefined) ? rs(r.totals.tds) : '—'}</td><td style={{ ...S.td, ...S.num, fontWeight: 700 }}>{rs(r.totals.final)}</td>
                    <td style={S.td}>{r.mb_status}</td><td style={S.td}>{r.gst_reg_status}</td><td style={{ ...S.td, maxWidth: 220 }}>{r.gst_filing_status}</td><td style={S.td}>{r.created_by.name}</td>
                    <td style={S.td}>{r.l2_at ? d8(r.l2_at) : '—'}</td><td style={S.td}>{r.l3_at ? d8(r.l3_at) : '—'}</td><td style={S.td}>{r.l4_at ? d8(r.l4_at) : '—'}</td><td style={S.td}>{r.pending_with}</td>
                    <td style={S.td}>{r.pending_since ? d8(r.pending_since) : '—'}</td><td style={{ ...S.td, ...S.num, color: r.pending_days > 3 ? '#B91C1C' : undefined }}>{r.pending_days ?? '—'}</td>
                    <td style={S.td}><Badge label={r.status_label} color={r.status_color} /></td>
                    <td style={S.td}><button style={actionText === 'View' ? S.ghost : S.btn} onClick={() => setOpen(r.id)}>{actionText}</button></td>
                  </tr>
                );
              })}
              {sorted.length > 0 && (
                <tr style={{ background: '#F4F8F6', fontWeight: 700 }}>
                  <td style={S.td} colSpan={8}>Total of {sorted.length} request(s)</td>
                  {['po', 'paid', 'out', 'req', 'tds', 'final'].map(k => <td key={k} style={{ ...S.td, ...S.num }}>{rs(totalRow[k])}</td>)}
                  <td style={S.td} colSpan={12} />
                </tr>
              )}
            </tbody>
          </table>
          {!sorted.length && <div style={S.center}>{list === null ? (busy ? 'Loading…' : '') : 'No payment request in this view.'}</div>}
        </div>
        <Pager page={page} pages={pages} total={sorted.length} size={size} setPage={setPage} setSize={setSize} />
      </div>

      {open && <RequestDetail id={open} meta={meta} onClose={() => setOpen(null)} onChanged={load}
        onEdit={r => { setOpen(null); setForm({ existing: r }); }} onGoToMissingBills={x => { setOpen(null); onGoToMissingBills(x); }} />}
    </div>
  );
}
