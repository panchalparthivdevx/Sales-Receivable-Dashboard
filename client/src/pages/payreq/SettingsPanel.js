import React, { useState, useEffect } from 'react';
import { pr, errMsg } from './api';
import { S, Field, Msg, dt8 } from './ui';

// Module settings (Configure right). Who may do what is ticked in User Settings → Payment Request; this screen shows it.

const RIGHT_SHORT = { pr_procurement: 'Procurement', pr_level2: 'Level 2', pr_accounts: 'Accounts', pr_final: 'Final', pr_gst_verify: 'GST verify', pr_view_all: 'View all', pr_config: 'Configure' };

export default function SettingsPanel({ meta, onSaved }) {
  const st = meta.settings;
  const [names, setNames] = useState(st.names);
  const [days, setDays] = useState(String(st.gst_registration_valid_days));
  const [from, setFrom] = useState(st.returns_check_from || '');
  const [ext, setExt] = useState((st.due_date_extensions || []).map(e => ({ ...e, states: (e.states || []).join(', ') })));
  const [blocking, setBlocking] = useState(st.blocking_doc_types || []);
  const [seg, setSeg] = useState(st.segregation !== false);
  const [access, setAccess] = useState(st.access || {});
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [audit, setAudit] = useState(null);
  useEffect(() => { pr.audit(month).then(setAudit).catch(e => setErr(errMsg(e))); }, [month]);

  const save = async body => {
    setBusy(true); setErr(''); setOk('');
    try { await pr.saveSettings(body); setOk('Settings saved'); onSaved && onSaved(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const people = (meta.people || []).filter(p => p.module);

  return (
    <div>
      <Msg error={err} ok={ok} onClose={() => { setErr(''); setOk(''); }} />
      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Approval stages</span></div>
        <div style={S.cardBody}>
          <p style={{ ...S.muted, marginTop: 0 }}>These names appear in statuses, views and buttons. Who can approve at each stage is ticked in <b>User Settings → Payment Request</b>. The final approver's name is still to be confirmed.</p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Field label="Level 2 approver"><input style={S.input} value={names.level2} onChange={e => setNames(n => ({ ...n, level2: e.target.value }))} /></Field>
            <Field label="Accounts verification"><input style={S.input} value={names.accounts} onChange={e => setNames(n => ({ ...n, accounts: e.target.value }))} /></Field>
            <Field label="Final Accounts approval"><input style={S.input} value={names.final} onChange={e => setNames(n => ({ ...n, final: e.target.value }))} /></Field>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: '0.8rem' }}><input type="checkbox" checked={seg} onChange={e => setSeg(e.target.checked)} />Segregation of duties — the creator cannot approve, and one person cannot act at two approval levels of the same request (applies to admins too)</label>
          <button style={{ ...S.primary, marginTop: 10 }} disabled={busy} onClick={() => save({ names, segregation: seg })}>Save</button>
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Who has which right</span><span style={S.small}>Change in User Settings → Payment Request</span></div>
        <div style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={S.th}>User</th>{Object.keys(RIGHT_SHORT).map(k => <th key={k} style={{ ...S.th, textAlign: 'center' }} title={meta.sections[k]}>{RIGHT_SHORT[k]}</th>)}<th style={S.th}>Companies</th></tr></thead>
            <tbody>{people.map(p => {
              const a = access[p.id];
              return (
                <tr key={p.id}>
                  <td style={S.td}>{p.name}{p.role === 'admin' && <span style={S.small}> (admin)</span>}</td>
                  {Object.keys(RIGHT_SHORT).map(k => <td key={k} style={{ ...S.td, textAlign: 'center', color: p.rights.includes(k) ? '#15803D' : '#CBD5E1' }}>{p.rights.includes(k) ? '✓' : '·'}</td>)}
                  <td style={S.td}>
                    <label style={{ fontSize: '0.72rem', marginRight: 8 }}><input type="checkbox" checked={!a} onChange={e => setAccess(x => { const y = { ...x }; if (e.target.checked) delete y[p.id]; else y[p.id] = { companies: meta.companies.map(c => c.id) }; return y; })} /> all</label>
                    {a && meta.companies.map(c => <label key={c.id} style={{ fontSize: '0.72rem', marginRight: 8 }}><input type="checkbox" checked={a.companies.includes(c.id)} onChange={e => setAccess(x => ({ ...x, [p.id]: { companies: e.target.checked ? [...a.companies, c.id] : a.companies.filter(z => z !== c.id) } }))} /> {c.short || c.name}</label>)}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
          {!people.length && <div style={S.center}>Nobody has the Payment Request module ticked yet.</div>}
        </div>
        <div style={{ padding: '0.7rem 1.1rem' }}><button style={S.primary} disabled={busy} onClick={() => save({ access })}>Save company access</button> <span style={S.small}>Company-wise access limits what a user sees in both tabs.</span></div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Checks</span></div>
        <div style={S.cardBody}>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label="A registration check counts for (days)"><input style={{ ...S.input, width: 90 }} value={days} onChange={e => setDays(e.target.value)} /></Field>
            <Field label="Check returns from (month; empty = from registration)" hint="Returns before this month are not asked for"><input type="month" style={S.input} value={from} onChange={e => setFrom(e.target.value)} /></Field>
            <div><div style={S.label}>Missing GSTR-2B documents that stop a request</div>
              {[['INV', 'Invoices'], ['DBN', 'Debit notes'], ['CRN', 'Credit notes']].map(([k, l]) => <label key={k} style={{ fontSize: '0.78rem', marginRight: 10 }}><input type="checkbox" checked={blocking.includes(k)} onChange={e => setBlocking(b => (e.target.checked ? [...b, k] : b.filter(x => x !== k)))} /> {l}</label>)}</div>
          </div>
          <div style={{ ...S.label, marginTop: 14 }}>Due-date extensions notified by the government</div>
          <table style={{ borderCollapse: 'collapse' }}>
            <thead><tr>{['Return', 'Period (YYYY-MM; quarter = last month)', 'Extended due date', 'States (codes; empty = all)', 'Note', ''].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{ext.map((e, i) => (
              <tr key={i}>
                <td style={S.td}><select style={S.select} value={e.return_type} onChange={v => setExt(x => x.map((y, j) => (j === i ? { ...y, return_type: v.target.value } : y)))}>{['GSTR-1', 'GSTR-3B', 'CMP-08', 'GSTR-4'].map(t => <option key={t}>{t}</option>)}</select></td>
                <td style={S.td}><input type="month" style={S.input} value={e.period} onChange={v => setExt(x => x.map((y, j) => (j === i ? { ...y, period: v.target.value } : y)))} /></td>
                <td style={S.td}><input type="date" style={S.input} value={e.due} onChange={v => setExt(x => x.map((y, j) => (j === i ? { ...y, due: v.target.value } : y)))} /></td>
                <td style={S.td}><input style={{ ...S.input, width: 140 }} value={e.states} onChange={v => setExt(x => x.map((y, j) => (j === i ? { ...y, states: v.target.value } : y)))} placeholder="e.g. 24, 27" /></td>
                <td style={S.td}><input style={{ ...S.input, width: 200 }} value={e.note || ''} onChange={v => setExt(x => x.map((y, j) => (j === i ? { ...y, note: v.target.value } : y)))} placeholder="Notification no." /></td>
                <td style={S.td}><button style={S.ghost} onClick={() => setExt(x => x.filter((_, j) => j !== i))}>Remove</button></td>
              </tr>))}</tbody>
          </table>
          <button style={{ ...S.ghost, marginTop: 6 }} onClick={() => setExt(x => [...x, { return_type: 'GSTR-3B', period: '', due: '', states: '', note: '' }])}>+ Extension</button>
          <div><button style={{ ...S.primary, marginTop: 12 }} disabled={busy} onClick={() => save({ gst_registration_valid_days: Number(days), returns_check_from: from, blocking_doc_types: blocking, due_date_extensions: ext })}>Save checks</button></div>
        </div>
      </div>

      <div style={S.card}>
        <div style={S.cardHead}><span style={S.cardTitle}>Audit log</span><input type="month" style={S.input} value={month} onChange={e => setMonth(e.target.value)} /></div>
        <div style={{ overflow: 'auto', maxHeight: 420 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Date & time', 'User', 'Area', 'Action', 'Details'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{(audit ? audit.entries : []).map((e, i) => <tr key={i}><td style={S.td}>{dt8(e.at)}</td><td style={S.td}>{e.by?.name}</td><td style={S.td}>{e.area}</td><td style={S.td}>{e.action}</td><td style={{ ...S.td, color: '#5D6C7B' }}>{e.detail}{e.number ? ` · ${e.number}` : ''}</td></tr>)}</tbody>
          </table>
          {audit && !audit.entries.length && <div style={S.center}>Nothing recorded in this month.</div>}
        </div>
      </div>
    </div>
  );
}
