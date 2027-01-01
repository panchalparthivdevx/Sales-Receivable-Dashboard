import React, { useState } from 'react';
import { S, Badge, ResultIcon, rs, d8, dt8, periodLabel, Modal } from './ui';
import GstPanel from './GstPanel';

// The consolidated verification window shown before a request goes to Level-2 approval, with the restriction pop-ups
// (missing bills / GST registration / GST returns). The server checks the same things again when the request is submitted.

const ORDER = ['po_approved', 'balance', 'missing_bills', 'gst_reg'];

export default function ValidationModal({ request, compliance, meta, busy, onClose, onRevalidate, onSubmit, onGoToMissingBills, submitError }) {
  const [gstView, setGstView] = useState(null);             // 'details' | 'returns'
  const names = meta.settings.names;
  const c = compliance;
  const checks = c ? [...c.checks].sort((a, b) => (ORDER.indexOf(a.id) + 1 || 9) - (ORDER.indexOf(b.id) + 1 || 9)) : [];
  const failing = id => c && c.checks.some(x => (x.id === id || (id === 'returns' && x.group === 'returns')) && x.result !== 'pass');
  const passed = c && c.overall === 'pass';
  const mb = c && c.checks.find(x => x.id === 'missing_bills');
  const reg = c && c.checks.find(x => x.id === 'gst_reg');
  const regRec = (reg && reg.data && reg.data.record) || null;
  const pendingReturns = c ? (c.returns_rows || []).filter(r => r.status !== 'Filed') : [];
  const saveDraft = () => onClose(`Saved. The request stays with you as "${request.status_label}" until every check passes.`);

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, width: 'min(980px, 96vw)', maxHeight: '94vh' }}>
        <div style={{ ...S.cardHead, position: 'sticky', top: 0, background: '#fff', zIndex: 2 }}>
          <span style={S.cardTitle}>Payment Request Verification — {request.number}</span>
          <button style={S.ghost} onClick={() => onClose()}>✕</button>
        </div>
        <div style={{ padding: '0.9rem 1.1rem' }}>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
            {[['Vendor', request.vendor.name], ['GSTIN', request.vendor.gstin || '— not in Zoho'], ['Requested Amount', rs(request.totals.requested)], ['Purchase Orders', request.lines.length]].map(([k, v]) => (
              <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.9rem', fontWeight: 700 }}>{v}</div></div>))}
          </div>
          {submitError && <div style={S.error}>{submitError}</div>}
          {!c ? <div style={S.center}>{busy ? 'Checking Zoho Books, the missing bills and the GST records…' : 'Not checked yet.'}</div> : (<>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
              <thead><tr><th style={S.th}>Validation</th><th style={S.th}>Result</th><th style={S.th}>Status</th><th style={S.th}>Details</th></tr></thead>
              <tbody>{checks.map(x => (
                <tr key={x.id} style={{ background: x.result === 'fail' ? '#FFF7F7' : x.result === 'pending' ? '#FFFBF3' : undefined }}>
                  <td style={{ ...S.td, fontWeight: 600 }}>{x.label}</td><td style={S.td}><ResultIcon result={x.result} /></td><td style={S.td}>{x.value}</td><td style={{ ...S.td, color: '#5D6C7B', whiteSpace: 'pre-wrap' }}>{x.text}</td>
                </tr>))}</tbody>
            </table>
            <div style={{ ...(passed ? S.ok : S.error), fontWeight: 700, fontSize: '0.86rem' }}>
              Overall Status: {passed ? `All mandatory validations have been completed successfully. You can now submit the payment request for ${names.level2}'s approval.` : 'Payment Request Restricted'}
            </div>
            <div style={S.small}>Checked {dt8(c.at)}</div>

            {failing('missing_bills') && mb && (
              <Section title="⚠️ Payment Request Restricted – Missing Bills Identified">
                <p style={{ ...S.muted, marginTop: 0 }}>Payment request submission is not allowed because bills reflecting in GSTR-2B for this vendor have not been recorded in Zoho Books and have not been uploaded. Upload every pending bill in the GSTR-2B Missing Bills tab (all periods count), then revalidate. Booking in Zoho Books is not required for this check.</p>
                <div style={{ overflow: 'auto', maxHeight: 240 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead><tr>{['Sr. No.', 'Recipient GSTIN', 'Document Type', 'Invoice Number', 'Invoice Date', 'GSTR-2B Period', 'Taxable', 'GST', 'Total', 'Status'].map((h, i) => <th key={h} style={{ ...S.th, ...(i >= 6 && i <= 8 ? S.thR : {}) }}>{h}</th>)}</tr></thead>
                    <tbody>{mb.data.bills.map((b, i) => (
                      <tr key={b.key}><td style={S.td}>{i + 1}</td><td style={S.td}>{b.gstin}</td><td style={S.td}>{b.doc_type_text}</td><td style={S.td}>{b.no}</td><td style={S.td}>{d8(b.date)}</td><td style={S.td}>{periodLabel(b.period)}</td>
                        <td style={{ ...S.td, ...S.num }}>{rs((b.sign || 1) * b.taxable)}</td><td style={{ ...S.td, ...S.num }}>{rs((b.sign || 1) * b.gst)}</td><td style={{ ...S.td, ...S.num, fontWeight: 600 }}>{rs((b.sign || 1) * b.total)}</td><td style={S.td}><Badge small color="red" label={b.status_label} /></td></tr>))}</tbody>
                  </table>
                </div>
                <Buttons>
                  <button style={S.primary} onClick={() => onGoToMissingBills({ company: request.company, vendor_gstin: request.vendor.gstin })}>Go to Missing Bills</button>
                  <button style={S.btn} onClick={saveDraft}>Save as Draft</button>
                  <button style={S.btn} disabled={busy} onClick={onRevalidate}>{busy ? 'Checking…' : 'Revalidate'}</button>
                  <button style={S.ghost} onClick={() => onClose()}>Close</button>
                </Buttons>
              </Section>
            )}

            {failing('gst_reg') && reg && (
              <Section title="Payment Request Restricted – GST Registration Issue">
                <p style={{ ...S.muted, marginTop: 0 }}>{reg.result === 'fail' ? 'The vendor\'s GST registration is not active, so a payment request cannot be raised.' : 'The vendor\'s GST registration has not been verified (or the last check has expired). A person with the GST verification right must check the GST portal and record the result.'} {reg.text}</p>
                <div style={S.grid(170)}>
                  {[['GSTIN', request.vendor.gstin], ['Legal Name', regRec?.legal_name], ['Trade Name', regRec?.trade_name], ['Registration Date', regRec?.reg_date ? d8(regRec.reg_date) : ''], ['Taxpayer Type', regRec?.taxpayer_type], ['Registration Status', reg.value],
                    ['Cancellation Date', regRec?.cancel_date ? d8(regRec.cancel_date) : ''], ['Last Verification', regRec ? dt8(regRec.verified_at) : 'Never']].map(([k, v]) => <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.8rem' }}>{v || '—'}</div></div>)}
                </div>
                <Buttons>
                  <button style={S.primary} onClick={() => setGstView('details')}>View GST Details</button>
                  <button style={S.btn} onClick={() => (meta.rights.gst_verify ? setGstView('details') : onRevalidate())}>Reverify GSTIN</button>
                  <button style={S.btn} onClick={saveDraft}>Save as Draft</button>
                  <button style={S.ghost} onClick={() => onClose()}>Close</button>
                </Buttons>
              </Section>
            )}

            {!failing('gst_reg') && failing('returns') && (
              <Section title="Payment Request Restricted – GST Returns Pending">
                <p style={{ ...S.muted, marginTop: 0 }}>{c.gst_returns.text}</p>
                {pendingReturns.length > 0 && (
                  <div style={{ overflow: 'auto', maxHeight: 220 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead><tr>{['Financial Year', 'Return Period', 'Return Type', 'Filing Frequency', 'Due Date', 'Actual Filing Date', 'Status'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
                      <tbody>{pendingReturns.map(r => <tr key={r.key}><td style={S.td}>{r.fy}</td><td style={S.td}>{r.label}</td><td style={S.td}>{r.return_type}</td><td style={S.td}>{r.frequency}</td><td style={S.td}>{d8(r.due)}</td><td style={S.td}>{r.filed_on ? d8(r.filed_on) : '—'}</td><td style={S.td}><Badge small color={r.status === 'Pending' ? 'red' : 'orange'} label={r.status} /></td></tr>)}</tbody>
                    </table>
                  </div>
                )}
                <Buttons>
                  <button style={S.primary} onClick={() => setGstView('returns')}>View Pending Returns</button>
                  <button style={S.btn} onClick={() => (meta.rights.gst_verify ? setGstView('returns') : onRevalidate())}>Reverify Filing Status</button>
                  <button style={S.btn} onClick={saveDraft}>Save as Draft</button>
                  <button style={S.ghost} onClick={() => onClose()}>Close</button>
                </Buttons>
              </Section>
            )}
          </>)}
        </div>
        <div style={{ padding: '0.7rem 1.1rem', borderTop: '1px solid #DFE7E3', display: 'flex', justifyContent: 'space-between', gap: 8, position: 'sticky', bottom: 0, background: '#fff' }}>
          <span style={S.small}>{meta.rights.gst_verify ? '' : 'GST checks are recorded by a person with the GST verification right.'}</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button style={S.ghost} onClick={() => onClose()}>Close</button>
            <button style={S.btn} disabled={busy} onClick={onRevalidate}>{busy ? 'Checking…' : 'Revalidate'}</button>
            <button style={{ ...S.primary, opacity: passed && !busy ? 1 : 0.45, cursor: passed && !busy ? 'pointer' : 'not-allowed' }} disabled={!passed || busy} onClick={onSubmit} title={passed ? '' : 'Every validation must pass first'}>Confirm &amp; Submit</button>
          </span>
        </div>
      </div>
      {gstView && (
        <Modal title={`GST details — ${request.vendor.name}`} width={1000} onClose={() => { setGstView(null); onRevalidate(); }}>
          <GstPanel gstin={request.vendor.gstin} meta={meta} />
        </Modal>
      )}
    </div>
  );
}

const Section = ({ title, children }) => (
  <div style={{ border: '1px solid #FECACA', background: '#FFFFFF', borderRadius: 10, marginTop: 14 }}>
    <div style={{ padding: '0.6rem 0.9rem', background: '#FEF2F2', borderBottom: '1px solid #FECACA', borderRadius: '10px 10px 0 0', fontWeight: 700, color: '#B91C1C', fontSize: '0.86rem' }}>{title}</div>
    <div style={{ padding: '0.8rem 0.9rem' }}>{children}</div>
  </div>
);
const Buttons = ({ children }) => <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>{children}</div>;
