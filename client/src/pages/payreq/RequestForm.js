import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { pr, errMsg } from './api';
import { S, Field, Badge, rs, d8, dt8, toInput, fromInput, SearchSelect } from './ui';
import ValidationModal from './ValidationModal';

// Create / edit a payment request: Company → Branch → Project → Vendor, then the vendor's approved POs of that branch and
// project with "Amount to be Paid". TDS is entered later by Accounts. Every amount is checked again on the server.

const FLAG_SHORT = { po_tds: 'TDS applied on the PO', tds_unknown: 'Bill TDS not known', shared_bill: 'Bill shared with another PO', over_settled: 'More settled than the PO value', fully_billed: 'Fully billed / closed in Zoho' };
const OVER = 'The requested payment amount exceeds the available outstanding balance against this Purchase Order. Please revise the amount.';

export default function RequestForm({ meta, existing, onDone, onCancel, onGoToMissingBills }) {
  const names = meta.settings.names;
  const [company, setCompany] = useState(existing ? existing.company : (meta.companies.length === 1 ? meta.companies[0].id : ''));
  const [branches, setBranches] = useState(null);
  const [branch, setBranch] = useState(existing ? existing.branch : null);
  const [projects, setProjects] = useState(null);
  const [project, setProject] = useState(existing ? existing.project : null);
  const [vendors, setVendors] = useState(null);
  const [allVendors, setAllVendors] = useState(false);
  const [vendorId, setVendorId] = useState(existing ? existing.vendor.id : '');
  const [vp, setVp] = useState(null);                      // vendor panel + POs
  const [sel, setSel] = useState(() => { const m = {}; for (const l of (existing ? existing.lines : [])) m[l.po_id] = toInput(l.requested); return m; });
  const [remarks, setRemarks] = useState(existing ? existing.remarks || '' : '');
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(existing || null);
  const [check, setCheck] = useState(null);                 // { compliance, busy, error }
  const locked = !!existing;

  const guard = async (label, fn) => { setLoading(label); setError(''); try { return await fn(); } catch (e) { setError(errMsg(e)); return null; } finally { setLoading(''); } };

  useEffect(() => { if (!company) return; setBranches(null); guard('Reading branches and approved purchase orders from Zoho Books… (the first time for a company this can take a few minutes)', () => pr.branches(company)).then(x => x && setBranches(x)); }, [company]);
  useEffect(() => { if (!company || !branch) { setProjects(null); return; } guard('Reading projects…', () => pr.projects(company, branch.id)).then(x => x && setProjects(x.projects)); }, [company, branch]);
  useEffect(() => { if (!company || !branch || !project) { setVendors(null); return; } guard('Reading vendors…', () => pr.vendors(company, branch.id, project.key, allVendors)).then(x => x && setVendors(x.vendors)); }, [company, branch, project, allVendors]);
  const loadVendor = useCallback(fresh => {
    if (!company || !vendorId || !branch || !project) { setVp(null); return; }
    guard('Reading the vendor\'s purchase orders, bills and payments from Zoho Books…', () => pr.vendor({ company, vendor: vendorId, branch: branch.id, project: project.key, exclude: saved ? saved.id : undefined, fresh: fresh ? 1 : undefined })).then(x => x && setVp(x));
  }, [company, vendorId, branch, project, saved]);
  useEffect(() => { loadVendor(false); }, [company, vendorId, branch, project]); // eslint-disable-line react-hooks/exhaustive-deps

  const lineErr = po => {
    const v = sel[po.id];
    if (v === undefined) return '';
    const p = fromInput(v);
    if (p === null) return 'Enter the amount to be paid';
    if (Number.isNaN(p)) return 'Enter a valid amount';
    if (p <= 0) return 'The amount must be more than zero';
    if (!/^\d*(\.\d{0,2})?$/.test(String(v).replace(/[₹,\s]/g, ''))) return 'At most two decimals';
    if (p > po.available) return OVER;
    return '';
  };
  const chosen = useMemo(() => (vp ? vp.pos.filter(p => sel[p.id] !== undefined) : []), [vp, sel]);
  const anyErr = chosen.some(p => lineErr(p));
  const totalReq = chosen.reduce((a, p) => a + (fromInput(sel[p.id]) || 0), 0);
  const grand = useMemo(() => {
    const g = { basic: 0, gst: 0, total: 0, settled: 0, outstanding: 0, available: 0 };
    for (const p of (vp ? vp.pos : [])) for (const k of Object.keys(g)) g[k] += p[k] || 0;
    return g;
  }, [vp]);

  const body = () => ({ company, branch, project, vendor_id: vendorId, remarks, lines: chosen.map(p => ({ po_id: p.id, po_no: p.no, requested: String(sel[p.id]).replace(/[₹,\s]/g, '') })) });
  const save = async () => {
    const r = await guard('Checking the PO balances in Zoho Books and saving…', async () => (saved ? pr.update(saved.id, body()) : pr.create(body()))).catch(() => null);
    if (r && r.request) { setSaved(r.request); return r.request; }
    return null;
  };
  const saveDraft = async () => { const r = await save(); if (r) onDone(`Saved as draft: ${r.number}`, r); };
  const validate = async (req) => {
    setCheck(c => ({ ...(c || {}), busy: true, error: '' }));
    try { const out = await pr.validate(req.id); setSaved(out.request); setCheck({ compliance: out.compliance, busy: false }); }
    catch (e) { setCheck({ compliance: null, busy: false, error: errMsg(e) }); }
  };
  const submitForApproval = async () => { const r = await save(); if (r) { setCheck({ compliance: null, busy: true }); await validate(r); } };
  const confirmSubmit = async () => {
    setCheck(c => ({ ...c, busy: true, error: '' }));
    try {
      const out = await pr.submit(saved.id);
      if (out.submitted) { setCheck(null); onDone(`${out.request.number} submitted for ${names.level2}'s approval`, out.request); return; }
      setSaved(out.request); setCheck({ compliance: out.compliance, busy: false, error: out.error });
    } catch (e) { setCheck(c => ({ ...c, busy: false, error: errMsg(e) })); }
  };

  const co = meta.companies.find(c => c.id === company);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <div><div style={{ fontWeight: 700, fontSize: '1rem' }}>{existing ? `Edit ${existing.number}` : 'Create Payment Request'}</div>
          <div style={S.muted}>Only approved purchase orders of the chosen vendor, branch and project are listed. Amounts cannot exceed what is still available on each PO.</div></div>
        <button style={S.ghost} onClick={onCancel}>← Back to the list</button>
      </div>
      {existing && existing.status === 'returned' && existing.returned && <div style={S.notice}><b>Returned for correction</b> by {existing.returned.by.name} on {dt8(existing.returned.at)}: {existing.returned.remarks}</div>}
      {error && <div style={{ ...S.error, whiteSpace: 'pre-wrap' }}>{error}<button onClick={() => setError('')} style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}>✕</button></div>}

      <div style={{ ...S.card, padding: '0.9rem 1.1rem' }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="Company"><select style={{ ...S.select, width: 240 }} disabled={locked} value={company} onChange={e => { setCompany(e.target.value); setBranch(null); setProject(null); setVendorId(''); setSel({}); }}>
            <option value="">Choose the company…</option>{meta.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Branch"><SearchSelect width={240} disabled={!branches} placeholder={company ? 'Search branch…' : 'Choose the company first'}
            options={(branches ? branches.branches : []).map(b => ({ value: b.id, label: b.name, sub: b.approved_pos ? `${b.approved_pos} approved PO(s)` : 'no approved PO' }))}
            value={branch ? branch.id : ''} onChange={id => { const b = branches.branches.find(x => x.id === id); setBranch({ id: b.id, name: b.name }); setProject(null); setVendorId(locked ? vendorId : ''); setSel(locked ? sel : {}); }} /></Field>
          <Field label="Project"><SearchSelect width={260} disabled={!projects} placeholder={branch ? 'Search project…' : 'Choose the branch first'} empty="No approved PO in this branch"
            options={(projects || []).map(p => ({ value: p.key, label: p.name, sub: `${p.approved_pos} approved PO(s) · ${p.vendors} vendor(s)` }))}
            value={project ? project.key : ''} onChange={k => { const p = projects.find(x => x.key === k); setProject({ key: p.key, id: p.id || '', name: p.name }); if (!locked) { setVendorId(''); setSel({}); } }} /></Field>
          <Field label="Vendor"><SearchSelect width={300} disabled={!vendors || locked} placeholder={project ? 'Search by name or GSTIN…' : 'Choose the project first'} empty="No vendor with an approved PO here"
            options={(vendors || []).map(v => ({ value: v.id, label: v.name, sub: `${v.gstin || 'no GSTIN'}${v.approved_pos ? ` · ${v.approved_pos} approved PO(s)` : ''}` }))}
            value={vendorId} onChange={id => { setVendorId(id); setSel({}); }} /></Field>
          {!locked && project && <label style={{ ...S.small, display: 'flex', gap: 4, alignItems: 'center', paddingBottom: 6 }}><input type="checkbox" checked={allVendors} onChange={e => setAllVendors(e.target.checked)} />show all vendors</label>}
        </div>
        {branches && branches.index && !branches.index.complete && <div style={{ ...S.notice, marginTop: 10, marginBottom: 0 }}>The list of purchase orders from Zoho Books is still being read ({branches.index.pages_read || 0} page(s) so far{branches.index.error ? `; ${branches.index.error}` : ''}). Branch counts may be incomplete — choose the company again in a minute to continue.</div>}
        {co && co.registrations && <div style={{ ...S.small, marginTop: 6 }}>Company GSTIN(s): {co.registrations.filter(r => r.active !== false).map(r => r.gstin).join(', ')}</div>}
      </div>

      {loading && <div style={S.info}>{loading}</div>}

      {vp && (<>
        <div style={S.card}>
          <div style={S.cardHead}><span style={S.cardTitle}>Vendor — {vp.vendor.name}</span><span style={S.small}>Read from Zoho Books {dt8(vp.read_at)} <button style={{ ...S.ghost, padding: '0.1rem 0.5rem', marginLeft: 6 }} onClick={() => loadVendor(true)}>Refresh from Zoho</button></span></div>
          <div style={{ ...S.cardBody, ...S.grid(175) }}>
            {[
              ['Vendor Name', vp.vendor.name], ['Vendor GSTIN', vp.vendor.gstin || '— not in Zoho'], ['Vendor Category', vp.vendor.category],
              ['GST Registration Status', <Badge key="r" color={vp.gst.registration.result === 'pass' ? 'green' : vp.gst.registration.result === 'fail' ? 'red' : 'orange'} label={vp.gst.registration.status} title={vp.gst.registration.text} />],
              ['GST Return Filing Status', <Badge key="f" color={vp.gst.returns.result === 'pass' ? 'green' : vp.gst.returns.result === 'fail' ? 'red' : 'orange'} label={vp.gst.returns.result === 'pass' ? 'All applicable returns filed' : vp.gst.returns.code === 'pending' ? 'Returns pending' : vp.gst.returns.code === 'incomplete' ? 'Verification Incomplete' : 'Not verified'} title={vp.gst.returns.text} />],
              ['GSTR-2B Missing Bills', <span key="m" style={{ color: vp.missing_bills.pending ? '#B91C1C' : '#15803D', fontWeight: 700 }}>{vp.missing_bills.count} · {rs(vp.missing_bills.amount)}{vp.missing_bills.pending ? ` (${vp.missing_bills.pending} not uploaded)` : ''}</span>],
              ['Total Approved PO Amount', rs(vp.totals.approved_po)], ['Total Paid Amount', rs(vp.totals.paid)], ['Total Outstanding PO Amount', rs(vp.totals.outstanding)],
            ].map(([k, v]) => <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.84rem', fontWeight: 600 }}>{v}</div></div>)}
          </div>
        </div>

        <div style={S.card}>
          <div style={S.cardHead}><span style={S.cardTitle}>Approved Purchase Orders ({vp.pos.length})</span>
            <span style={S.small}>Paid = bills paid against the PO (TDS included) + advances against the PO. Outstanding = PO total − paid. Tick a PO to request a payment.</span></div>
          <div style={{ overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1250 }}>
              <thead><tr>
                <th style={S.th} />{['Sr. No.', 'PO Date', 'PO Number'].map(h => <th key={h} style={S.th}>{h}</th>)}
                {['PO Basic Amount', 'PO GST Amount', 'Total PO Amount', 'Amount Already Paid', 'Outstanding Amount', 'Amount to be Paid', 'TDS Amount', 'Final Amount'].map(h => <th key={h} style={{ ...S.th, ...S.thR }}>{h}</th>)}
              </tr></thead>
              <tbody>
                {vp.pos.map((p, i) => {
                  const on = sel[p.id] !== undefined, e = on ? lineErr(p) : '';
                  const exhausted = p.available <= 0;
                  return (
                    <tr key={p.id} style={{ background: on ? '#F4FAF7' : undefined }}>
                      <td style={S.td}><input type="checkbox" checked={on} disabled={exhausted && !on} onChange={ev => setSel(x => { const y = { ...x }; if (ev.target.checked) y[p.id] = ''; else delete y[p.id]; return y; })} /></td>
                      <td style={S.td}>{i + 1}</td><td style={S.td}>{d8(p.date)}</td>
                      <td style={S.td}><b>{p.no}</b><div style={S.small}>{p.status.replace(/_/g, ' ')}</div>
                        {p.flags.map((f, k) => <div key={k} style={{ fontSize: '0.66rem', color: '#B45309', cursor: 'help' }} title={f.text}>⚠ {FLAG_SHORT[f.code] || f.text}</div>)}</td>
                      <td style={{ ...S.td, ...S.num }}>{rs(p.basic)}</td><td style={{ ...S.td, ...S.num }}>{rs(p.gst)}</td><td style={{ ...S.td, ...S.num, fontWeight: 600 }}>{rs(p.total)}</td>
                      <td style={{ ...S.td, ...S.num }} title={`Bills: ${rs(p.billed)} · advances: ${rs(p.advances)}`}>{rs(p.settled)}</td>
                      <td style={{ ...S.td, ...S.num, fontWeight: 600 }}>{rs(p.outstanding)}{p.reserved > 0 && <div style={{ fontSize: '0.66rem', color: '#B45309', fontWeight: 400 }} title={(p.reserved_by || []).map(r => `${r.number}: ${rs(r.amount)}`).join(', ')}>{rs(p.reserved)} in other requests · available {rs(p.available)}</div>}</td>
                      <td style={{ ...S.td, ...S.num, minWidth: 170 }}>
                        {on ? <input autoFocus={sel[p.id] === ''} inputMode="decimal" value={sel[p.id]} onChange={ev => setSel(x => ({ ...x, [p.id]: ev.target.value }))} placeholder={`max ${toInput(p.available)}`}
                          style={{ ...S.input, width: 150, textAlign: 'right', borderColor: e ? '#FCA5A5' : '#DFE7E3' }} /> : exhausted ? <span style={S.small}>nothing available</span> : <span style={S.small}>—</span>}
                        {e && <div style={{ color: '#B91C1C', fontSize: '0.66rem', whiteSpace: 'normal', textAlign: 'left', maxWidth: 220 }}>{e}</div>}
                      </td>
                      <td style={{ ...S.td, ...S.num, color: '#9BA8B0' }} title="Entered by Accounts during verification">by Accounts</td>
                      <td style={{ ...S.td, ...S.num, color: '#9BA8B0' }}>{on && !e ? rs(fromInput(sel[p.id])) : '—'}</td>
                    </tr>
                  );
                })}
                <tr style={{ background: '#F4F8F6', fontWeight: 700 }}>
                  <td style={S.td} colSpan={4}>Grand Total</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(grand.basic)}</td><td style={{ ...S.td, ...S.num }}>{rs(grand.gst)}</td><td style={{ ...S.td, ...S.num }}>{rs(grand.total)}</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(grand.settled)}</td><td style={{ ...S.td, ...S.num }}>{rs(grand.outstanding)}</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(totalReq)}</td><td style={{ ...S.td, ...S.num }}>—</td><td style={{ ...S.td, ...S.num }}>{anyErr ? '—' : rs(totalReq)}</td>
                </tr>
              </tbody>
            </table>
            {!vp.pos.length && <div style={S.center}>This vendor has no approved purchase order with a balance in this branch and project.</div>}
          </div>
          {vp.excluded.length > 0 && <details style={{ padding: '0.5rem 1.1rem' }}><summary style={{ ...S.small, cursor: 'pointer' }}>{vp.excluded.length} other PO(s) of this vendor in this branch and project are not approved (draft, pending approval, cancelled, rejected) and are not listed</summary>
            <div style={{ ...S.small, marginTop: 4 }}>{vp.excluded.map(p => `${p.no} — ${p.reason}`).join(' · ')}</div></details>}
        </div>

        <div style={{ ...S.card, padding: '0.9rem 1.1rem' }}>
          <Field label="Procurement remarks"><textarea rows={2} style={{ ...S.input, width: '100%' }} value={remarks} onChange={e => setRemarks(e.target.value)} placeholder="Purpose of the payment, RA bill reference, …" /></Field>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.86rem' }}>Total amount to be paid: <b>{rs(totalReq)}</b> on {chosen.length} PO(s)</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button style={S.ghost} onClick={onCancel}>Cancel</button>
              <button style={S.btn} disabled={!chosen.length || anyErr || !!loading} onClick={saveDraft}>Save as Draft</button>
              <button style={S.primary} disabled={!chosen.length || anyErr || !!loading} onClick={submitForApproval}>Submit for {names.level2}'s Approval</button>
            </span>
          </div>
        </div>
      </>)}

      {check && saved && (
        <ValidationModal request={saved} compliance={check.compliance} meta={meta} busy={check.busy} submitError={check.error}
          onClose={msg => { setCheck(null); if (msg) onDone(msg, saved); }}
          onRevalidate={() => validate(saved)} onSubmit={confirmSubmit}
          onGoToMissingBills={x => { setCheck(null); onGoToMissingBills(x); }} />
      )}
    </div>
  );
}
