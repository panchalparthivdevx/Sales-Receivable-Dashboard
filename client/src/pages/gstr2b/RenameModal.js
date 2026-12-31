import React, { useEffect, useState } from 'react';
import { g, errMsg } from './gApi';
import { S, Modal, Tag, Field, dt } from './ui';

/**
 * "Update number in Zoho": shows Zoho number → GSTR-2B number for the chosen rows (no Zoho call), and only after the user confirms
 * changes the bill numbers in Zoho (server: POST /recon/rename, at most `max` rows a request — larger selections go in turns).
 */
export default function RenameModal({ keys, onCancel, onDone }) {
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState(null);

  useEffect(() => { g.renamePreview({ keys }).then(setPlan).catch(e => setError(errMsg(e))); }, [keys]);

  const ok = plan ? plan.rows.filter(r => r.ok) : [];
  const confirm = async () => {
    setBusy(true); setError('');
    const out = [];
    try {
      for (let i = 0; i < ok.length; i += plan.max) {
        const chunk = ok.slice(i, i + plan.max);
        setProgress(`Updating in Zoho… ${i} of ${ok.length} done`);
        const r = await g.rename({ keys: chunk.map(x => x.key), confirm: true, reason });
        out.push(...r.results);
      }
    } catch (e) { setError(`${errMsg(e)}${out.length ? ` — ${out.filter(x => x.result === 'updated').length} bill(s) were already updated before this.` : ''}`); }
    setProgress(''); setBusy(false);
    setResults(out);
  };

  if (results) {
    const upd = results.filter(r => r.result === 'updated'), failed = results.filter(r => r.result !== 'updated');
    return (
      <Modal title="Update number in Zoho — result" onClose={() => onDone(`${upd.length} bill number(s) updated in Zoho${failed.length ? `, ${failed.length} not updated` : ''}.`)} width={760}>
        {error && <div style={S.error}>{error}</div>}
        <p style={{ marginTop: 0, fontSize: '0.82rem' }}><b>{upd.length}</b> bill number(s) changed in Zoho{failed.length ? <> · <b>{failed.length}</b> not changed</> : ''}. Updated rows now show "Matched after Updation of Document Number".</p>
        <Rows rows={results} result />
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><button style={S.primary} onClick={() => onDone(`${upd.length} bill number(s) updated in Zoho${failed.length ? `, ${failed.length} not updated` : ''}.`)}>Close</button></div>
      </Modal>
    );
  }

  return (
    <Modal title="Update number in Zoho" onClose={busy ? () => {} : onCancel} width={760}>
      {error && <div style={S.error}>{error}</div>}
      {!plan && !error && <div style={S.center}>Checking the rows…</div>}
      {plan && (
        <>
          <p style={{ marginTop: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
            The bill number in <b>Zoho Books</b> is changed to the number the supplier reported on GSTR-2B. Nothing else on the bill is changed;
            a comment with your name is added to each bill. To undo, change the number back in Zoho.
          </p>
          <Rows rows={plan.rows} />
          <Field label="Reason (optional — kept in the audit trail)"><input value={reason} onChange={e => setReason(e.target.value)} style={{ ...S.input, width: '100%' }} placeholder="e.g. supplier's number as per GSTR-2B" /></Field>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', marginTop: 12 }}>
            {progress && <span style={S.small}>{progress}</span>}
            <button style={S.ghost} disabled={busy} onClick={onCancel}>Cancel</button>
            <button style={S.primary} disabled={busy || !ok.length} onClick={confirm}>{busy ? 'Updating…' : `Update ${ok.length} bill number${ok.length === 1 ? '' : 's'} in Zoho`}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function Rows({ rows, result }) {
  return (
    <div style={{ overflowX: 'auto', marginBottom: 10 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={S.th}>Supplier</th><th style={S.th}>Invoice date</th><th style={S.th}>Zoho number now</th><th style={S.th} /><th style={S.th}>GSTR-2B number</th><th style={S.th}>{result ? 'Result' : 'Will it be updated?'}</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <td style={S.td}><div style={{ fontWeight: 600 }}>{r.supplier}</div><div style={S.small}>{r.supplier_gstin}</div></td>
              <td style={S.td}>{dt(r.date)}</td>
              <td style={{ ...S.td, fontFamily: 'monospace' }}>{r.from || '—'}</td>
              <td style={S.td}>→</td>
              <td style={{ ...S.td, fontFamily: 'monospace', fontWeight: 700 }}>{r.to || '—'}</td>
              <td style={{ ...S.td, maxWidth: 260 }}>
                {result
                  ? (r.result === 'updated'
                    ? <><Tag tone="green">Updated{r.already ? ' (Zoho already had it)' : ''}</Tag>
                        {(r.other_changes || []).length > 0 && <div style={{ ...S.small, color: '#B91C1C' }}>Zoho also shows a change in: {r.other_changes.join(', ')} — please check the bill.</div>}
                        {r.comment_error && <div style={S.small}>Comment not added: {r.comment_error}</div>}
                        {r.note && <div style={S.small}>{r.note}</div>}</>
                    : <><Tag tone={r.result === 'failed' ? 'red' : 'grey'}>{r.result === 'failed' ? 'Not updated' : 'Skipped'}</Tag><div style={S.small}>{r.why}</div></>)
                  : (r.ok ? <Tag tone="green">Yes</Tag> : <><Tag tone="grey">No</Tag><div style={S.small}>{r.why}</div></>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
