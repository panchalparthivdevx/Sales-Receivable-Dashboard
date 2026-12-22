import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { S, Field, Tag, dtm } from '../billbooking/ui';
import { cf, errMsg, longMonth } from './cfApi';
import { Section } from './cfUi';

// ─── Settings: which Zoho accounts make each category, which bills are read, refresh status per company ───

function InflowSettings({ meta, reloadMeta, setErr, setOk }) {
  const inf = meta.inflow || {};
  const [start, setStart] = useState(inf.start_month || meta.current_month);
  const opts = [];
  for (let y = 2025; y <= Number(meta.current_month.slice(0, 4)); y++) for (let m = 1; m <= 12; m++) { const k = `${y}-${String(m).padStart(2, '0')}`; if (k <= meta.current_month) opts.push(k); }
  async function readAgain() {
    setErr(''); setOk('');
    try { const r = await cf.inflowRefresh({ company: 'all', force: true }); setOk(`Reading bank balances and the whole invoice list again for about ${Math.round(r.seconds / 60)} minute(s) in the background.`); } catch (e) { setErr(errMsg(e)); }
  }
  return (
    <Section title="Inflow — Cashflow Summary" right={<button type="button" style={S.btn} onClick={readAgain}><RefreshCw size={12} /> Read invoices and bank balances again</button>}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', marginBottom: 10, flexWrap: 'wrap' }}>
        <Field label="Opening month (the report and the Zoho reading start here)">
          <select style={S.select} value={start} onChange={e => setStart(e.target.value)}>{opts.map(m => <option key={m} value={m}>{m}</option>)}</select>
        </Field>
        {start !== inf.start_month && <button type="button" style={S.primary} onClick={async () => { setErr(''); setOk(''); try { await cf.inflowConfig({ start_month: start }); setOk('Saved — the next refresh reads the invoices from the new opening month.'); await reloadMeta(); } catch (e) { setErr(errMsg(e)); } }}>Save</button>}
        <span style={S.small}>The workbook starts with November 2026. Bank balances are taken at the day before the opening month chosen on the page. The months of its financial year before it (from April) show first as one block, "Combined Months"{inf.read_from ? ` — invoices are read from ${longMonth(inf.read_from)}` : ''}.</span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Company', 'Invoices read', 'Waiting to be read', 'Last reading', 'Whole list read', 'Complete as of', 'Notes'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
        <tbody>
          {meta.companies.map(c => {
            const st = inf.status?.[c.id] || {};
            return (
              <tr key={c.id}>
                <td style={S.td}><b>{c.name}</b></td>
                <td style={S.td}>{st.invoices ?? '—'}</td>
                <td style={S.td}>{st.remaining ? <Tag tone="amber">{st.remaining}</Tag> : st.last_step_at ? <Tag tone="green">0</Tag> : '—'}</td>
                <td style={S.td}>{st.last_step_at ? `${dtm(st.last_step_at)} (${st.last_step_by || ''})` : 'never'}</td>
                <td style={S.td}>{st.full_at ? dtm(st.full_at) : '—'}</td>
                <td style={S.td}>{st.last_complete_at ? dtm(st.last_complete_at) : '—'}</td>
                <td style={S.td}>{(st.errors || []).slice(0, 3).map((e, i) => <div key={i} style={{ ...S.small, color: '#B91C1C' }}>{e}</div>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ ...S.small, marginTop: 6 }}>Invoices dated from April of the opening month's financial year are read with their payments and credit notes; an invoice is read again when it changes in Zoho, and once a day while money is still due. Bank balances come from Zoho's balance sheet. {meta.vercel ? 'Online this continues every 15 minutes by itself.' : 'On this PC it continues every 30 minutes by itself.'}</div>
    </Section>
  );
}

export default function SettingsTab({ meta, onRefresh, reloadMeta }) {
  const [cats, setCats] = useState(meta.category_config || {});
  const [accounts, setAccounts] = useState({});
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  useEffect(() => setCats(meta.category_config || {}), [meta]);
  useEffect(() => {
    meta.companies.forEach(c => cf.accounts(c.id).then(d => setAccounts(a => ({ ...a, [c.id]: d }))).catch(() => {}));
  }, [meta.companies]);
  const field = (k, f) => (Array.isArray(cats[k]?.[f]) ? cats[k][f].join(', ') : '');
  const setField = (k, f, v) => setCats(c => ({ ...c, [k]: { ...c[k], [f]: v.split(',') } }));
  const dirty = JSON.stringify(cats) !== JSON.stringify(meta.category_config || {});

  return (
    <div style={{ maxWidth: 1150 }}>
      {err && <div style={S.error}>{err}</div>}
      {ok && <div style={S.ok}>{ok}</div>}
      <InflowSettings meta={meta} reloadMeta={reloadMeta} setErr={setErr} setOk={setOk} />
      <Section title="Zoho data (outflow bills)" right={<button type="button" style={S.btn} onClick={() => onRefresh('all', true)}><RefreshCw size={12} /> Refresh now (and reload accounts)</button>}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Company', 'Bills listed', 'Read in detail (candidates)', 'Waiting to be read', 'Last refresh', 'Complete as of', 'Notes'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
          <tbody>
            {meta.companies.map(c => {
              const st = meta.status?.[c.id] || {};
              return (
                <tr key={c.id}>
                  <td style={S.td}><b>{c.name}</b><div style={S.small}>{c.org_id}</div></td>
                  <td style={S.td}>{st.listed ?? '—'}</td><td style={S.td}>{st.candidates ?? '—'}</td>
                  <td style={S.td}>{st.remaining ? <Tag tone="amber">{st.remaining}</Tag> : st.last_step_at ? <Tag tone="green">0</Tag> : '—'}</td>
                  <td style={S.td}>{st.last_step_at ? `${dtm(st.last_step_at)} (${st.last_step_by || ''})` : 'never'}</td>
                  <td style={S.td}>{st.last_complete_at ? dtm(st.last_complete_at) : '—'}</td>
                  <td style={S.td}>{(st.errors || []).slice(0, 3).map((e, i) => <div key={i} style={{ ...S.small, color: '#B91C1C' }}>{e}</div>)}{st.coa_accounts ? <div style={S.small}>{st.coa_accounts} accounts read {dtm(st.coa_at)}</div> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ ...S.small, marginTop: 6 }}>Bill and payment lists come from the dashboard's Zoho sync (Sync Monitor). Only bills that may belong to a category are read in detail, once each, and again only when they change in Zoho. {meta.vercel ? 'Online the reading continues every 15 minutes by itself.' : 'On this PC it continues every 30 minutes by itself.'}</div>
      </Section>

      <Section title="Categories" right={dirty && <button type="button" style={S.primary} onClick={async () => { setErr(''); setOk(''); try { await cf.saveConfig(cats); setOk('Saved — the tabs use the new accounts at once; a refresh reads any newly matching bills.'); await reloadMeta(); } catch (e) { setErr(errMsg(e)); } }}>Save</button>}>
        {meta.categories.map(c => (
          <div key={c.key} style={{ borderBottom: '1px solid #F0F2F1', paddingBottom: 10, marginBottom: 10 }}>
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: 6 }}>{c.label}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Zoho accounts (with every account under them)"><input style={{ ...S.input, width: '100%' }} value={field(c.key, 'account_roots')} onChange={e => setField(c.key, 'account_roots', e.target.value)} /></Field>
              <Field label="Bill 'Vendor Category' values to read"><input style={{ ...S.input, width: '100%' }} value={field(c.key, 'bill_vendor_categories')} onChange={e => setField(c.key, 'bill_vendor_categories', e.target.value)} /></Field>
              <Field label="Vendor master categories to read"><input style={{ ...S.input, width: '100%' }} value={field(c.key, 'vendor_master_categories')} onChange={e => setField(c.key, 'vendor_master_categories', e.target.value)} /></Field>
              <Field label="Words in the vendor name to read"><input style={{ ...S.input, width: '100%' }} value={field(c.key, 'name_hints')} onChange={e => setField(c.key, 'name_hints', e.target.value)} /></Field>
              {Array.isArray(cats[c.key]?.claim_bill_vendor_categories) && (
                <Field label="Bill 'Vendor Category' that brings in the bill's other lines (booked to an account of no other tab)"><input style={{ ...S.input, width: '100%' }} aria-label={`${c.label} tag`} value={field(c.key, 'claim_bill_vendor_categories')} onChange={e => setField(c.key, 'claim_bill_vendor_categories', e.target.value)} /></Field>
              )}
            </div>
            <div style={{ marginTop: 6 }}>
              {meta.companies.map(co => {
                const list = accounts[co.id]?.accounts?.[c.key] || [];
                return <details key={co.id} style={{ fontSize: '0.76rem' }}><summary>{co.name}: {list.length} account(s) in this category</summary>
                  <div style={{ columns: 2, padding: '4px 0 0 14px' }}>{list.map(a => <div key={a.id}>{a.name}{a.active === false ? <span style={S.small}> (inactive)</span> : null}</div>)}</div></details>;
              })}
            </div>
          </div>
        ))}
        <div style={S.small}>A bill line is in a category when its expense account is one of these accounts or under one of them in Zoho's chart of accounts. The bill / vendor master / name rules only decide which bills are worth reading in detail. Recurring AMC Expense also takes a bill tagged "AMC (Annual Main. Contract)" in Zoho: its lines booked to an account of no other tab (Rent, CAM, Electricity, Recurring keep theirs).</div>
      </Section>
    </div>
  );
}
