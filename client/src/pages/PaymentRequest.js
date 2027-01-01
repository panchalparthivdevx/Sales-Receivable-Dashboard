import React, { useState, useEffect, useCallback } from 'react';
import { pr, errMsg } from './payreq/api';
import { S } from './payreq/ui';
import MissingBillsTab from './payreq/MissingBillsTab';
import RequestsTab from './payreq/RequestsTab';
import SettingsPanel from './payreq/SettingsPanel';

// Payment Request module (sidebar, after TDS Dashboard). Tabs: GSTR-2B Missing Bills, Payment Request, Advance Payment (later phase).
// Server: /api/payment-request (server/payment-request). Reads GSTR-2B Reco and Zoho Books; writes only its own records.

export default function PaymentRequest() {
  const [meta, setMeta] = useState(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('missing');
  const [preset, setPreset] = useState(null);
  const load = useCallback(() => pr.meta().then(m => { setMeta(m); setErr(''); }).catch(e => setErr(errMsg(e))), []);
  useEffect(() => { load(); }, [load]);
  const goToMissing = useCallback(x => { setPreset(x); setTab('missing'); }, []);
  const clearPreset = useCallback(() => setPreset(null), []);

  if (err) return <div style={S.page}><h1 style={S.pageTitle}>Payment Request</h1><div style={{ ...S.error, marginTop: 12 }}>{err}</div></div>;
  if (!meta) return <div style={S.page}><div style={S.center}>Loading…</div></div>;
  const tabs = [['missing', 'GSTR-2B Missing Bills'], ['requests', 'Payment Request'], ['advance', 'Advance Payment'], ...(meta.rights.config ? [['settings', 'Settings']] : [])];
  return (
    <div style={S.page}>
      <div style={S.topBar}>
        <div>
          <h1 style={S.pageTitle}>Payment Request</h1>
          <p style={S.pageSub}>GSTR-2B missing bills and purchase-order payment requests with {meta.settings.names.level2}, {meta.settings.names.accounts} and final Accounts approval · all group companies</p>
        </div>
      </div>
      {!meta.companies.length && <div style={S.notice}>No company is available to you. Companies come from GSTR-2B Reco → Settings, and an administrator can limit access per company in Payment Request → Settings.</div>}
      <div style={S.tabs}>
        {tabs.map(([id, label]) => (
          <button key={id} style={S.tab(tab === id)} onClick={() => setTab(id)}>
            {label}{id === 'advance' && <span style={{ marginLeft: 6, fontSize: '0.62rem', fontWeight: 700, padding: '1px 6px', borderRadius: 8, background: '#F1F5F9', color: '#64748B', border: '1px solid #CBD5E1' }}>Coming Soon</span>}
          </button>
        ))}
      </div>
      {tab === 'missing' && <MissingBillsTab meta={meta} preset={preset} onPresetUsed={clearPreset} />}
      {tab === 'requests' && <RequestsTab meta={meta} onGoToMissingBills={goToMissing} />}
      {tab === 'advance' && (
        <div style={{ ...S.card, padding: '3rem 1rem', textAlign: 'center' }}>
          <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#18191B' }}>Advance Payment</div>
          <div style={{ ...S.muted, marginTop: 6 }}>Coming Soon — this tab will be built in a later phase.</div>
        </div>
      )}
      {tab === 'settings' && meta.rights.config && <SettingsPanel meta={meta} onSaved={load} />}
    </div>
  );
}
