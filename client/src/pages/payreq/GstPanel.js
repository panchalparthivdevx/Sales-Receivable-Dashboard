import React, { useState, useEffect, useCallback } from 'react';
import { pr, errMsg } from './api';
import { S, Field, Msg, Badge, ResultIcon, d8, dt8, periodLabel, FilePreview } from './ui';

// GST registration + return-filing verification of one supplier GSTIN.
// No GSP (licensed GST Suvidha Provider) is connected, so a person with the "GST verification" right checks the GST portal
// themselves and records what it shows, with a screenshot / PDF as evidence. Nothing here reads the portal automatically.

const PORTAL = 'https://services.gst.gov.in/services/searchtp';
const RT_OF = { Regular: ['GSTR-1', 'GSTR-3B'], Composition: ['CMP-08', 'GSTR-4'] };
const STATUS_COLOR = { Filed: 'green', Pending: 'red', 'Not verified': 'orange' };

export default function GstPanel({ gstin, meta, onChanged, compact }) {
  const can = meta.rights.gst_verify;
  const [g, setG] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [form, setForm] = useState(null);                  // 'registration' | 'returns'
  const [preview, setPreview] = useState(null);
  const load = useCallback(() => { setErr(''); return pr.gst(gstin).then(setG).catch(e => setErr(errMsg(e))); }, [gstin]);
  useEffect(() => { if (gstin) load(); }, [gstin, load]);
  if (!gstin) return <div style={S.notice}>This vendor has no GSTIN in the Zoho Books vendor master, so GST registration and returns cannot be verified. Add the GSTIN in Zoho Books first.</div>;
  if (!g) return <div style={S.center}>{err || 'Reading the verification records…'}</div>;
  const reg = g.records.registration, ret = g.records.returns;
  const saved = async text => { setForm(null); setOk(text); await load(); onChanged && onChanged(); };

  return (
    <div>
      <Msg error={err} ok={ok} onClose={() => { setErr(''); setOk(''); }} />
      {!compact && (
        <div style={{ ...S.notice, background: '#F8FAFC', borderColor: '#CBD5E1', color: '#334155' }}>
          <b>Live GST portal verification is not connected.</b> The GST portal's public search is protected by a CAPTCHA and is not read automatically; an API needs a licensed GST Suvidha Provider (GSP) subscription.
          A person with the <i>GST verification</i> right checks <a href={PORTAL} target="_blank" rel="noreferrer">the GST portal search</a> and records what it shows here with a screenshot or PDF.
          A vendor is never treated as compliant without such a record.
        </div>
      )}

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>GST Registration — {gstin}</span>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><ResultIcon result={g.registration.result} />{can && <button style={S.btn} onClick={() => setForm('registration')}>{reg ? 'Reverify GSTIN' : 'Record verification'}</button>}</span></div>
        <div style={S.cardBody}>
          <div style={{ fontSize: '0.78rem', marginBottom: 8, color: g.registration.result === 'pass' ? '#15803D' : '#B91C1C' }}>{g.registration.text}</div>
          <div style={S.grid(180)}>
            {[['GSTIN', gstin], ['Legal Name', reg?.legal_name], ['Trade Name', reg?.trade_name], ['Registration Date', reg?.reg_date ? d8(reg.reg_date) : ''], ['Taxpayer Type', reg?.taxpayer_type], ['Registration Status', reg?.status],
              ['Cancellation Date', reg?.cancel_date ? d8(reg.cancel_date) : ''], ['Last Verification', reg ? dt8(reg.verified_at) : ''], ['Verified By', reg?.verified_by?.name]].map(([k, v]) => (
              <div key={k}><div style={S.label}>{k}</div><div style={{ fontSize: '0.8rem' }}>{v || '—'}</div></div>))}
          </div>
          {reg && reg.evidence && reg.evidence.length > 0 && <div style={{ marginTop: 8 }}><span style={S.label}>Evidence: </span>{reg.evidence.map(f => <button key={f.id} onClick={() => setPreview(f)} style={{ background: 'none', border: 'none', color: '#1C4942', textDecoration: 'underline', cursor: 'pointer', fontSize: '0.74rem' }}>{f.name}</button>)}</div>}
          {reg && reg.remarks && <div style={{ ...S.small, marginTop: 4 }}>Remarks: {reg.remarks}</div>}
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>GST Return Filing</span>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><ResultIcon result={g.returns.result} />{can && reg && reg.taxpayer_type && <button style={S.btn} onClick={() => setForm('returns')}>{ret ? 'Reverify Filing Status' : 'Record filing status'}</button>}</span></div>
        <div style={S.cardBody}>
          <div style={{ fontSize: '0.78rem', marginBottom: 8, color: g.returns.result === 'pass' ? '#15803D' : g.returns.result === 'fail' ? '#B91C1C' : '#C2410C' }}>{g.returns.text}</div>
          {ret && <div style={{ ...S.small, marginBottom: 6 }}>Last checked {dt8(ret.verified_at)} by {ret.verified_by?.name}{ret.evidence && ret.evidence.length ? ' · evidence: ' : ''}{(ret.evidence || []).map(f => <button key={f.id} onClick={() => setPreview(f)} style={{ background: 'none', border: 'none', color: '#1C4942', textDecoration: 'underline', cursor: 'pointer', fontSize: '0.7rem' }}>{f.name}</button>)}</div>}
          {g.hint_2b && <div style={{ ...S.small, marginBottom: 6 }}>For reference only: the latest GSTR-2B statement shows this supplier's GSTR-1/IFF for {periodLabel(g.hint_2b.filing_period)} filed on {d8(g.hint_2b.filing_date)}. This is not a clearance for GSTR-3B.</div>}
          {g.returns.rows && g.returns.rows.length > 0 ? (
            <div style={{ overflow: 'auto', maxHeight: compact ? 260 : 420 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>{['Financial Year', 'Return Period', 'Return Type', 'Filing Frequency', 'Due Date', 'Actual Filing Date', 'Status'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
                <tbody>{[...g.returns.rows].sort((a, b) => String(b.period).localeCompare(String(a.period)) || a.return_type.localeCompare(b.return_type)).map(r => (
                  <tr key={r.key}><td style={S.td}>{r.fy}</td><td style={S.td}>{r.label}</td><td style={S.td}>{r.return_type}</td><td style={S.td}>{r.frequency}</td>
                    <td style={S.td} title={r.due_note || ''}>{d8(r.due)}{r.due_note ? ' *' : ''}</td><td style={S.td}>{r.filed_on ? d8(r.filed_on) : '—'}</td><td style={S.td}><Badge small label={r.status} color={STATUS_COLOR[r.status]} /></td></tr>
                ))}</tbody>
              </table>
            </div>
          ) : <div style={S.muted}>{reg ? 'No return has fallen due since the registration date, or the taxpayer type needs a declaration.' : 'Record the registration check first — the due returns are worked out from the registration date and taxpayer type.'}</div>}
        </div>
      </div>

      {!compact && (g.history.registration.length > 0 || g.history.returns.length > 0) && (
        <div style={S.card}><div style={S.cardHead}><span style={S.cardTitle}>Earlier verifications</span></div>
          <div style={S.cardBody}>{[...g.history.registration.map(h => ({ ...h, kind: 'Registration' })), ...g.history.returns.map(h => ({ ...h, kind: 'Returns' }))].sort((a, b) => String(b.verified_at).localeCompare(String(a.verified_at))).map((h, i) => (
            <div key={i} style={{ padding: '0.3rem 0', borderBottom: '1px solid #F0F2F1', fontSize: '0.74rem' }}>{h.kind}: {h.status || (h.upto ? Object.entries(h.upto).map(([k, v]) => `${k} up to ${periodLabel(v)}`).join(', ') : h.declared_all_filed ? 'declared all filed' : 'recorded')} <span style={S.small}>· {h.verified_by?.name} · {dt8(h.verified_at)}</span></div>))}</div></div>
      )}

      {form === 'registration' && <RegistrationForm gstin={gstin} meta={meta} cur={reg} onClose={() => setForm(null)} onSaved={() => saved('Registration verification recorded')} />}
      {form === 'returns' && <ReturnsForm gstin={gstin} reg={reg} cur={ret} onClose={() => setForm(null)} onSaved={() => saved('Return filing verification recorded')} />}
      {preview && <FilePreview file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

function Shell({ title, onClose, children, footer }) {
  return (
    <div style={S.overlay} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ ...S.modal, width: 'min(860px, 96vw)', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ ...S.cardHead, position: 'sticky', top: 0, background: '#fff' }}><span style={S.cardTitle}>{title}</span><button style={S.ghost} onClick={onClose}>✕</button></div>
        <div style={{ padding: '0.9rem 1rem', overflowY: 'auto' }}>{children}</div>
        <div style={{ padding: '0.7rem 1rem', borderTop: '1px solid #DFE7E3', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>{footer}</div>
      </div>
    </div>
  );
}

function RegistrationForm({ gstin, meta, cur, onClose, onSaved }) {
  const [v, setV] = useState({ status: cur?.status || 'Active', taxpayer_type: cur?.taxpayer_type || 'Regular', reg_date: cur?.reg_date || '', legal_name: cur?.legal_name || '', trade_name: cur?.trade_name || '', cancel_date: cur?.cancel_date || '', remarks: '' });
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = p => setV(x => ({ ...x, ...p }));
  const needEvidence = v.status !== 'GSTIN Not Available';
  const save = async () => {
    setBusy(true); setErr('');
    try { await pr.gstRegistration(gstin, v, files); onSaved(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Shell title={`Record GST registration check — ${gstin}`} onClose={onClose} footer={<><button style={S.ghost} onClick={onClose}>Cancel</button><button style={S.primary} disabled={busy || (needEvidence && !files.length)} onClick={save}>{busy ? 'Saving…' : 'Save verification'}</button></>}>
      <p style={{ ...S.muted, marginTop: 0 }}>Open <a href={PORTAL} target="_blank" rel="noreferrer">services.gst.gov.in → Search Taxpayer</a>, search GSTIN <b>{gstin}</b>, and copy what the portal shows. Attach a screenshot or PDF of the result. Your name and the time are recorded.</p>
      {err && <div style={S.error}>{err}</div>}
      <div style={S.grid(230)}>
        <Field label="GSTIN / UIN Status"><select style={S.select} value={v.status} onChange={e => set({ status: e.target.value })}>{meta.gst.reg_statuses.map(x => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Taxpayer Type"><select style={S.select} value={v.taxpayer_type} onChange={e => set({ taxpayer_type: e.target.value })}><option value="">—</option>{meta.gst.taxpayer_types.map(x => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Effective Date of Registration"><input type="date" style={S.input} value={v.reg_date} onChange={e => set({ reg_date: e.target.value })} /></Field>
        <Field label="Legal Name of Business"><input style={{ ...S.input, width: '100%' }} value={v.legal_name} onChange={e => set({ legal_name: e.target.value })} /></Field>
        <Field label="Trade Name"><input style={{ ...S.input, width: '100%' }} value={v.trade_name} onChange={e => set({ trade_name: e.target.value })} /></Field>
        <Field label="Effective Date of Cancellation"><input type="date" style={S.input} value={v.cancel_date} onChange={e => set({ cancel_date: e.target.value })} /></Field>
      </div>
      <Field label="Remarks" style={{ marginTop: 10 }}><input style={{ ...S.input, width: '100%' }} value={v.remarks} onChange={e => set({ remarks: e.target.value })} /></Field>
      <Field label={`Evidence — screenshot or PDF of the portal result${needEvidence ? ' (required)' : ''}`} style={{ marginTop: 10 }}><input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" onChange={e => setFiles([...e.target.files])} /></Field>
      {v.status !== 'Active' && <div style={{ ...S.notice, marginTop: 10 }}>Any status other than Active stops payment requests for this vendor.</div>}
    </Shell>
  );
}

function ReturnsForm({ gstin, reg, cur, onClose, onSaved }) {
  const types = RT_OF[reg.taxpayer_type] || [];
  const [segments, setSegments] = useState(cur?.segments || []);
  const [upto, setUpto] = useState(cur?.upto || {});
  const [entries, setEntries] = useState(cur?.entries || {});
  const [declared, setDeclared] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [files, setFiles] = useState([]);
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { pr.gstSchedule(gstin, segments.filter(s => /^\d{4}-\d{2}$/.test(s.from))).then(x => setRows(x.rows)).catch(e => setErr(errMsg(e))); }, [gstin, segments]);
  const filedByUpto = r => upto[r.return_type] && r.period <= upto[r.return_type];
  const save = async () => {
    setBusy(true); setErr('');
    try { await pr.gstReturns(gstin, { segments, upto, entries, declared_all_filed: declared, remarks }, files); onSaved(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Shell title={`Record return filing check — ${gstin}`} onClose={onClose} footer={<><button style={S.ghost} onClick={onClose}>Cancel</button><button style={S.primary} disabled={busy || !files.length} onClick={save}>{busy ? 'Saving…' : 'Save verification'}</button></>}>
      <p style={{ ...S.muted, marginTop: 0 }}>On the GST portal's search result, open <b>Show Filing Table</b> and compare it with the due returns below (counted from the registration date {d8(reg.reg_date)}; only returns whose due date has passed). Attach a screenshot or PDF of the filing table.</p>
      {err && <div style={S.error}>{err}</div>}
      {!types.length ? (
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '0.8rem' }}><input type="checkbox" checked={declared} onChange={e => setDeclared(e.target.checked)} />
          For a {reg.taxpayer_type}, the return types depend on the registration. I checked the portal and every return that has fallen due is filed. (Counts for 31 days.)</label>
      ) : (<>
        {reg.taxpayer_type === 'Regular' && (
          <div style={{ marginBottom: 10 }}>
            <div style={S.label}>Filing frequency — monthly unless the supplier moved to quarterly (QRMP) or back</div>
            {segments.map((sg, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                <span style={S.small}>From</span><input type="month" style={S.input} value={sg.from} onChange={e => setSegments(x => x.map((y, j) => (j === i ? { ...y, from: e.target.value } : y)))} />
                <select style={S.select} value={sg.freq} onChange={e => setSegments(x => x.map((y, j) => (j === i ? { ...y, freq: e.target.value } : y)))}><option value="monthly">Monthly</option><option value="quarterly">Quarterly (QRMP)</option></select>
                <button style={S.ghost} onClick={() => setSegments(x => x.filter((_, j) => j !== i))}>Remove</button>
              </div>))}
            <button style={{ ...S.ghost, marginTop: 4 }} onClick={() => setSegments(x => [...x, { from: '', freq: 'quarterly' }])}>+ Frequency change</button>
          </div>
        )}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
          {types.map(t => <Field key={t} label={`${t}: filed up to (period)`}><input type="month" style={S.input} value={upto[t] || ''} onChange={e => setUpto(x => ({ ...x, [t]: e.target.value }))} /></Field>)}
        </div>
        <div style={S.label}>Due returns — mark an exception where a return inside the "filed up to" range is not filed, or add the filing date</div>
        <div style={{ overflow: 'auto', maxHeight: 300, border: '1px solid #DFE7E3', borderRadius: 6, marginTop: 4 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Financial Year', 'Return Period', 'Return Type', 'Frequency', 'Due Date', 'Portal shows', 'Filing Date'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{(rows || []).slice().reverse().map(r => {
              const e = entries[r.key];
              const st = e ? e.status : filedByUpto(r) ? 'filed' : '';
              return (
                <tr key={r.key}><td style={S.td}>{r.fy}</td><td style={S.td}>{r.label}</td><td style={S.td}>{r.return_type}</td><td style={S.td}>{r.frequency}</td><td style={S.td}>{d8(r.due)}</td>
                  <td style={S.td}><select style={S.select} value={e ? e.status : ''} onChange={ev => setEntries(x => { const y = { ...x }; if (!ev.target.value) delete y[r.key]; else y[r.key] = { status: ev.target.value, date: (x[r.key] || {}).date || '' }; return y; })}>
                    <option value="">{filedByUpto(r) ? 'Filed (by "filed up to")' : 'Not covered'}</option><option value="filed">Filed</option><option value="pending">Not filed</option></select></td>
                  <td style={S.td}>{st === 'filed' ? <input type="date" style={S.input} value={(e && e.date) || ''} onChange={ev => setEntries(x => ({ ...x, [r.key]: { status: 'filed', date: ev.target.value } }))} /> : '—'}</td></tr>
              );
            })}</tbody>
          </table>
          {rows && !rows.length && <div style={S.center}>No return has fallen due yet.</div>}
        </div>
      </>)}
      <Field label="Remarks" style={{ marginTop: 10 }}><input style={{ ...S.input, width: '100%' }} value={remarks} onChange={e => setRemarks(e.target.value)} /></Field>
      <Field label="Evidence — screenshot or PDF of the filing table (required)" style={{ marginTop: 10 }}><input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" onChange={e => setFiles([...e.target.files])} /></Field>
    </Shell>
  );
}
