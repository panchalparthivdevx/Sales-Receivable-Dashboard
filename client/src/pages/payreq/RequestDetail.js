import React, { useState, useEffect, useCallback, useRef } from 'react';
import { pr, errMsg } from './api';
import { S, Drawer, Field, Msg, Badge, ResultIcon, ReasonModal, rs, d8, dt8, toInput, fromInput, FilePreview } from './ui';
import ValidationModal from './ValidationModal';
import GstPanel from './GstPanel';

// One payment request: header, PO lines (Accounts enters TDS here), compliance, supporting documents, approvals,
// the complete history, and the buttons the signed-in user may use at the request's current stage.

const money = v => (v === null || v === undefined ? '—' : rs(v));

export default function RequestDetail({ id, meta, onClose, onChanged, onEdit, onGoToMissingBills }) {
  const names = meta.settings.names, R = meta.rights, me = meta.me.id;
  const [req, setReq] = useState(null);
  const [canEdit, setCanEdit] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [tds, setTds] = useState({});
  const [accRemarks, setAccRemarks] = useState('');
  const [approveRemarks, setApproveRemarks] = useState('');
  const [ask, setAsk] = useState(null);                     // { action, title, danger }
  const [check, setCheck] = useState(null);
  const [live, setLive] = useState(null);                   // compliance re-read now
  const [preview, setPreview] = useState(null);
  const [gst, setGst] = useState(false);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const x = await pr.request(id);
      setReq(x.request); setCanEdit(x.can_edit);
      const t = {}; for (const l of x.request.lines) t[l.po_id] = l.tds === null || l.tds === undefined ? '' : toInput(l.tds);
      setTds(t); setAccRemarks(x.request.accounts_remarks || '');
    } catch (e) { setErr(errMsg(e)); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn, okText) => {
    setBusy(true); setErr(''); setOk('');
    try { const x = await fn(); if (x && x.request) setReq(x.request); setOk(okText); await load(); onChanged && onChanged(); return true; }
    catch (e) { setErr(errMsg(e)); return false; } finally { setBusy(false); }
  };
  const act = (action, extra = {}, okText) => run(() => pr.action(id, { action, ...extra }), okText);
  const tdsBody = () => { const t = {}; for (const [k, v] of Object.entries(tds)) if (String(v).trim() !== '') t[k] = String(v).replace(/[₹,\s]/g, ''); return t; };

  if (!req) return <Drawer title="Payment request" onClose={onClose}>{err ? <div style={S.error}>{err}</div> : <div style={S.center}>Loading…</div>}</Drawer>;

  const at = req.status;
  const mayL2 = at === 'pending_l2' && R.level2, mayL3 = at === 'pending_l3' && R.accounts, mayL4 = at === 'pending_l4' && R.final;
  const tdsLocal = req.lines.map(l => { const p = fromInput(tds[l.po_id]); return { l, p, bad: tds[l.po_id] !== '' && tds[l.po_id] !== undefined && (p === null || Number.isNaN(p) || p < 0 || p > l.requested) }; });
  const tdsMissing = tdsLocal.some(x => tds[x.l.po_id] === '' || tds[x.l.po_id] === undefined);
  const tdsBad = tdsLocal.some(x => x.bad);
  const segNote = level => (meta.settings.segregation && ((req.actors || {}).creator === me || ['l2', 'l3', 'l4'].some(l => l !== level && (req.actors || {})[l] === me)) ? 'You created this request or acted on it at another level, so you cannot act at this level (segregation of duties).' : '');
  const comp = live || req.compliance_final || req.compliance;

  const validate = async () => {
    setCheck({ compliance: null, busy: true });
    try { const out = await pr.validate(id); setReq(out.request); setCheck({ compliance: out.compliance, busy: false }); onChanged && onChanged(); }
    catch (e) { setCheck({ compliance: null, busy: false, error: errMsg(e) }); }
  };
  const confirmSubmit = async () => {
    setCheck(c => ({ ...c, busy: true, error: '' }));
    try {
      const out = await pr.submit(id);
      if (out.submitted) { setCheck(null); setOk(`Submitted for ${names.level2}'s approval`); await load(); onChanged && onChanged(); return; }
      setReq(out.request); setCheck({ compliance: out.compliance, busy: false, error: out.error });
    } catch (e) { setCheck(c => ({ ...c, busy: false, error: errMsg(e) })); }
  };

  return (
    <Drawer title={`${req.number} — ${req.vendor.name}`} onClose={onClose} width={1180}>
      <Msg error={err} ok={ok} onClose={() => { setErr(''); setOk(''); }} />
      <div style={{ ...S.card, padding: '0.9rem 1.1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <span><Badge label={req.status_label} color={req.status_color} /> <span style={S.muted}>· Pending with: <b>{req.pending_with}</b>{req.pending_days !== null ? ` · ${req.pending_days} day(s) since ${d8(req.pending_since)}` : ''}</span></span>
          <span style={S.small}>POs last read from Zoho {dt8(req.po_read_at)}</span>
        </div>
        <div style={S.grid(170)}>
          {[['PR Number', req.number], ['Request Date', d8(req.created_at)], ['Company', req.company_name], ['Branch', req.branch.name], ['Project', req.project.name], ['Vendor', req.vendor.name], ['Vendor GSTIN', req.vendor.gstin || '—'], ['Vendor Category', req.vendor.category || 'Category Not Defined'], ['Requested By', req.created_by.name]]
            .map(([k, v]) => <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.82rem' }}>{v}</div></div>)}
        </div>
        {req.remarks && <div style={{ ...S.muted, marginTop: 8 }}><b>Procurement remarks:</b> {req.remarks}</div>}
        {req.returned && at === 'returned' && <div style={{ ...S.notice, marginTop: 8, marginBottom: 0 }}><b>Returned for correction</b> by {req.returned.by.name} on {dt8(req.returned.at)}: {req.returned.remarks}</div>}
        {req.rejected && at === 'rejected' && <div style={{ ...S.error, marginTop: 8, marginBottom: 0 }}><b>Rejected</b> by {req.rejected.by.name} on {dt8(req.rejected.at)}: {req.rejected.remarks}</div>}
        {req.cancelled && at === 'cancelled' && <div style={{ ...S.notice, marginTop: 8, marginBottom: 0 }}><b>Cancelled</b> by {req.cancelled.by.name} on {dt8(req.cancelled.at)}: {req.cancelled.remarks}</div>}
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Purchase orders</span>{mayL3 && <span style={{ ...S.small, color: '#1D4ED8' }}>Enter TDS for every PO (0 where not applicable).</span>}</div>
        <div style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1050 }}>
            <thead><tr>{['Sr. No.', 'PO Date', 'PO Number'].map(h => <th key={h} style={S.th}>{h}</th>)}{['PO Basic Amount', 'PO GST Amount', 'Total PO Amount', 'Amount Already Paid', 'Outstanding Amount', 'Amount to be Paid', 'TDS Amount', 'Final Amount'].map(h => <th key={h} style={{ ...S.th, ...S.thR }}>{h}</th>)}</tr></thead>
            <tbody>
              {tdsLocal.map(({ l, p, bad }, i) => (
                <tr key={l.po_id}>
                  <td style={S.td}>{i + 1}</td><td style={S.td}>{d8(l.po_date)}</td><td style={S.td}><b>{l.po_no}</b>{(l.flags || []).map((f, k) => <div key={k} style={{ fontSize: '0.64rem', color: '#B45309' }} title={f}>⚠ {f.length > 60 ? `${f.slice(0, 60)}…` : f}</div>)}</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(l.basic)}</td><td style={{ ...S.td, ...S.num }}>{rs(l.gst)}</td><td style={{ ...S.td, ...S.num }}>{rs(l.total)}</td>
                  <td style={{ ...S.td, ...S.num }}>{rs(l.paid)}</td><td style={{ ...S.td, ...S.num }}>{rs(l.outstanding)}</td><td style={{ ...S.td, ...S.num, fontWeight: 700 }}>{rs(l.requested)}</td>
                  <td style={{ ...S.td, ...S.num, minWidth: 140 }}>{mayL3 ? (<>
                    <input inputMode="decimal" value={tds[l.po_id] ?? ''} onChange={e => setTds(x => ({ ...x, [l.po_id]: e.target.value }))} placeholder="TDS" style={{ ...S.input, width: 120, textAlign: 'right', borderColor: bad ? '#FCA5A5' : '#BFDBFE' }} />
                    {bad && <div style={{ color: '#B91C1C', fontSize: '0.64rem' }}>0 up to the amount to be paid</div>}</>) : money(l.tds)}</td>
                  <td style={{ ...S.td, ...S.num, fontWeight: 700 }}>{mayL3 ? (p !== null && !bad && !Number.isNaN(p) ? rs(l.requested - p) : '—') : money(l.final)}</td>
                </tr>))}
              <tr style={{ background: '#F4F8F6', fontWeight: 700 }}>
                <td style={S.td} colSpan={5}>Grand Total</td><td style={{ ...S.td, ...S.num }}>{rs(req.totals.po_total)}</td><td style={{ ...S.td, ...S.num }}>{rs(req.totals.paid)}</td><td style={{ ...S.td, ...S.num }}>{rs(req.totals.outstanding)}</td>
                <td style={{ ...S.td, ...S.num }}>{rs(req.totals.requested)}</td>
                <td style={{ ...S.td, ...S.num }}>{mayL3 ? rs(tdsLocal.reduce((a, x) => a + (x.p && !x.bad ? x.p : 0), 0)) : rs(req.totals.tds)}</td>
                <td style={{ ...S.td, ...S.num }}>{mayL3 ? (tdsMissing || tdsBad ? '—' : rs(tdsLocal.reduce((a, x) => a + x.l.requested - x.p, 0))) : money(req.totals.final)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {(req.accounts_remarks || mayL3 || mayL4) && (
          <div style={{ padding: '0.7rem 1.1rem' }}>
            {(mayL3 || mayL4) ? <Field label="Accounts remarks"><textarea rows={2} style={{ ...S.input, width: '100%' }} value={accRemarks} onChange={e => setAccRemarks(e.target.value)} /></Field>
              : <div style={S.muted}><b>Accounts remarks:</b> {req.accounts_remarks}</div>}
          </div>
        )}
      </div>

      {(mayL2 || mayL3 || mayL4 || (canEdit && req.editable)) && (
        <div style={{ ...S.card, padding: '0.9rem 1.1rem', borderColor: '#A7C4BC' }}>
          <div style={{ ...S.cardTitle, marginBottom: 8 }}>Your action</div>
          {(mayL2 || mayL3 || mayL4) && segNote(mayL2 ? 'l2' : mayL3 ? 'l3' : 'l4') && <div style={S.notice}>{segNote(mayL2 ? 'l2' : mayL3 ? 'l3' : 'l4')}</div>}
          {(mayL2 || mayL3 || mayL4) && <Field label="Approval remarks (optional; required to return or reject — asked separately)"><input style={{ ...S.input, width: '100%' }} value={approveRemarks} onChange={e => setApproveRemarks(e.target.value)} /></Field>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            {canEdit && req.editable && (<>
              <button style={S.primary} disabled={busy} onClick={validate}>Validate &amp; Submit for {names.level2}'s Approval</button>
              <button style={S.btn} disabled={busy} onClick={() => onEdit(req)}>Edit request</button>
              <button style={S.danger} disabled={busy} onClick={() => setAsk({ action: 'cancel', title: 'Cancel this payment request', danger: true })}>Cancel request</button>
            </>)}
            {mayL2 && (<>
              <button style={S.primary} disabled={busy} onClick={() => act('l2_approve', { remarks: approveRemarks }, `Approved — forwarded to ${names.accounts} for verification`)}>Approve</button>
              <button style={S.btn} disabled={busy} onClick={() => setAsk({ action: 'l2_return', title: 'Return for correction' })}>Return for Correction</button>
              <button style={S.danger} disabled={busy} onClick={() => setAsk({ action: 'l2_reject', title: 'Reject the request', danger: true })}>Reject</button>
            </>)}
            {mayL3 && (<>
              <button style={S.btn} disabled={busy || tdsBad} onClick={() => act('l3_save', { tds: tdsBody(), accounts_remarks: accRemarks }, 'Verification saved')}>Save Verification</button>
              <button style={S.primary} disabled={busy || tdsBad || tdsMissing} title={tdsMissing ? 'Enter TDS for every PO first' : ''} onClick={() => act('l3_approve', { tds: tdsBody(), accounts_remarks: accRemarks, remarks: approveRemarks }, 'Approved & forwarded for final approval')}>Approve &amp; Forward</button>
              <button style={S.btn} disabled={busy} onClick={() => setAsk({ action: 'l3_return', title: 'Return for correction' })}>Return</button>
              <button style={S.danger} disabled={busy} onClick={() => setAsk({ action: 'l3_reject', title: 'Reject the request', danger: true })}>Reject</button>
            </>)}
            {mayL4 && (<>
              <button style={S.primary} disabled={busy} onClick={() => act('l4_approve', { remarks: approveRemarks, accounts_remarks: accRemarks }, 'Final approved — Approved – Ready for Payment')}>Final Approve</button>
              <button style={S.btn} disabled={busy} onClick={() => setAsk({ action: 'l4_return', title: `Return to ${names.accounts}` })}>Return to {names.accounts}</button>
              <button style={S.danger} disabled={busy} onClick={() => setAsk({ action: 'l4_reject', title: 'Reject the request', danger: true })}>Reject</button>
            </>)}
          </div>
          {busy && <div style={{ ...S.small, marginTop: 6 }}>Re-checking the PO balances in Zoho Books…</div>}
        </div>
      )}

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Mandatory validations {comp ? <span style={S.small}>· checked {dt8(comp.at)}{req.compliance_final && !live ? ' (at final approval)' : ''}</span> : ''}</span>
          <span style={{ display: 'flex', gap: 6 }}>
            <button style={S.ghost} disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { setLive(await pr.compliance(id)); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>Re-check now</button>
            <button style={S.ghost} onClick={() => setGst(true)}>View GST details</button>
          </span></div>
        {comp ? (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>{comp.checks.map(c => <tr key={c.id}><td style={{ ...S.td, fontWeight: 600, width: 230 }}>{c.label}</td><td style={{ ...S.td, width: 110 }}><ResultIcon result={c.result} /></td><td style={S.td}>{c.value}</td><td style={{ ...S.td, color: '#5D6C7B' }}>{c.text}</td></tr>)}</tbody>
          </table>
        ) : <div style={S.center}>Not validated yet.</div>}
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Supporting documents</span>
          {canEdit && req.editable && (<><input ref={fileRef} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} onChange={e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) run(() => pr.addDocs(id, f), 'Document(s) added'); }} />
            <button style={S.btn} onClick={() => fileRef.current && fileRef.current.click()}>⬆ Add document</button></>)}</div>
        <div style={S.cardBody}>
          {(req.docs || []).filter(d => !d.removed).length ? (req.docs || []).filter(d => !d.removed).map(d => (
            <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.3rem 0', borderBottom: '1px solid #F0F2F1' }}>
              <span><button onClick={() => setPreview(d)} style={{ background: 'none', border: 'none', padding: 0, color: '#1C4942', textDecoration: 'underline', cursor: 'pointer' }}>{d.name}</button> <span style={S.small}>{d.by.name} · {dt8(d.at)}</span></span>
              {canEdit && req.editable && <button style={{ ...S.ghost, padding: '0 0.4rem', fontSize: '0.66rem' }} onClick={() => setAsk({ action: 'remove_doc', doc: d, title: `Remove ${d.name}`, danger: true })}>Remove</button>}
            </div>)) : <span style={S.muted}>No supporting document attached (optional).</span>}
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Approvals</span></div>
        <div style={{ ...S.cardBody, ...S.grid(240) }}>
          {[['l2', `Level 2 — ${names.level2}`], ['l3', `Accounts verification — ${names.accounts}`], ['l4', `Final — ${names.final}`]].map(([k, label]) => {
            const a = (req.approvals || {})[k];
            return <div key={k}><div style={S.label}>{label}</div>{a ? <div style={{ fontSize: '0.8rem' }}><span style={{ color: '#15803D', fontWeight: 700 }}>✓ {a.by.name}</span><div style={S.small}>{dt8(a.at)}{a.remarks ? ` · ${a.remarks}` : ''}</div></div> : <span style={S.small}>Not yet</span>}</div>;
          })}
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Complete history</span><span style={S.small}>Every change, with who and when</span></div>
        <div style={S.cardBody}>
          {[...(req.history || [])].reverse().map((h, i) => (
            <div key={i} style={{ display: 'flex', gap: 12, padding: '0.45rem 0', borderBottom: '1px solid #F0F2F1' }}>
              <div style={{ minWidth: 118, ...S.small }}>{dt8(h.at)}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '0.8rem' }}><b>{h.by.name}</b> — {h.text || h.action.replace(/_/g, ' ')}{h.from && h.to && h.from !== h.to ? <span style={S.small}> ({(meta.statuses[h.from] || h.from)} → {(meta.statuses[h.to] || h.to)})</span> : ''}</div>
                {h.remarks && <div style={S.muted}>Remarks: {h.remarks}</div>}
                {(h.changes || []).map((c, k) => <div key={k} style={S.small}>{c.field}: {c.money ? money(c.before) : (c.before || '—')} → {c.money ? money(c.after) : (c.after || '—')}</div>)}
              </div>
            </div>))}
        </div>
      </div>

      {ask && ask.action !== 'remove_doc' && (
        <ReasonModal title={ask.title} danger={ask.danger} confirm={ask.title.split(' ')[0] === 'Cancel' ? 'Cancel request' : ask.title}
          text={ask.action === 'cancel' ? 'Cancelling releases the amounts this request holds on the purchase orders. The request stays in the history.' : 'The remarks are shown to the requester and kept in the history.'}
          onCancel={() => setAsk(null)}
          onConfirm={async reason => { const a = ask; setAsk(null); if (a.action === 'cancel') await run(() => pr.cancel(id, reason), 'Request cancelled'); else await act(a.action, { remarks: reason, ...(a.action.startsWith('l3') ? { accounts_remarks: accRemarks } : {}) }, a.action.endsWith('reject') ? 'Request rejected' : 'Request returned'); }} />
      )}
      {ask && ask.action === 'remove_doc' && <ReasonModal title={ask.title} danger confirm="Remove" onCancel={() => setAsk(null)} onConfirm={async reason => { const a = ask; setAsk(null); await run(() => pr.removeDoc(id, a.doc.id, reason), 'Document removed'); }} />}
      {check && <ValidationModal request={req} compliance={check.compliance} meta={meta} busy={check.busy} submitError={check.error} onClose={msg => { setCheck(null); if (msg) setOk(msg); }} onRevalidate={validate} onSubmit={confirmSubmit} onGoToMissingBills={x => { setCheck(null); onGoToMissingBills(x); }} />}
      {gst && <Drawer title={`GST details — ${req.vendor.name}`} onClose={() => setGst(false)} width={1000}><GstPanel gstin={req.vendor.gstin} meta={meta} /></Drawer>}
      {preview && <FilePreview file={preview} onClose={() => setPreview(null)} />}
    </Drawer>
  );
}
