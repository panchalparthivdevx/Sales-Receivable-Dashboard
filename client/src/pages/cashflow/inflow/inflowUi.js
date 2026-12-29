import React, { useEffect, useState } from 'react';
import { S, Tag, dtm } from '../../billbooking/ui';
import { cf, errMsg, inr, inr2, dmy, monthLabel, longMonth, columnsOf, isPeriod } from '../cfApi';
import { C, Modal } from '../cfUi';

// Shared pieces of the Inflow tabs (Cashflow Summary, Bank Balances, Client Receivables, Other Inflows)

export const STATUS_TEXT = { ok: 'Read from Zoho', unmapped: 'Needs mapping', missing: 'Not on Zoho\'s balance sheet', error: 'Could not be read', not_read: 'Not read yet' };
export const asOfText = v => (v.as_of ? `as of ${dmy(v.as_of)}` : `as of today (${dmy(v.today)}), everything recorded in Zoho`);

/**
 * The Difference column of Client Receivables: a month's Monthly Billing less its Basic Amount (the month's first column less its
 * third; a blank counts as 0). null = the month has neither, so the cell stays empty.
 */
export const diffOf = (budget, basic) => {
  const b = Number(budget) || 0, a = Number(basic) || 0;
  return Math.abs(b) >= 0.5 || Math.abs(a) >= 0.5 ? Math.round((b - a) * 100) / 100 : null;
};

/** How a month's Monthly Billing was found: set for the month, or worked out from the contract (pro-rata days, escalations) */
export function budgetHow(b) {
  if (!b) return [];
  // the combined months (22 Dec 2026): each month's own Monthly Billing, added up
  if (b.src === 'period') return ['The months added up:', ...(b.months || []).map(x => `${monthLabel(x.month)}: ${inr2(x.amount)}${x.src === 'month' ? ' (set for the month)' : ''}`), `Total ${inr2(b.amount)}`];
  if (b.src === 'month') return ['Set for this month.'];
  if (b.src === 'items') return [`All ${b.n} item lines added up.`];
  const lines = ['Worked out from the item line\'s terms:'];
  for (const p of b.parts || []) lines.push(`${dmy(p.from)} to ${dmy(p.to)}: ${inr2(p.rate)}${p.steps ? ` (after ${p.steps} escalation${p.steps > 1 ? 's' : ''})` : ''} × ${p.days}/${b.days} days`);
  if (b.note) lines.push(b.note);
  return lines;
}

/** The team's comment on a month's Difference (19 Dec 2026), in the client's month pop-up */
function DiffNote({ note }) {
  if (!note) return null;
  return <div data-diff-note-drill="1" style={{ margin: '2px 0 2px 10px', paddingLeft: 6, borderLeft: '2px solid #A7C4BC', whiteSpace: 'pre-line', color: '#18191B' }}>
    Comment: {note.text}<span style={{ color: '#9BA8B0' }}> — {note.by}, {dtm(note.at)}</span></div>;
}

/** Sticky first columns for wide month tables */
export const stick = (left, extra = {}) => ({ position: 'sticky', left, zIndex: 2, background: '#FFFFFF', ...extra });
export const stickHead = (left, extra = {}) => ({ position: 'sticky', left, top: 0, zIndex: 4, background: '#F9F9F9', ...extra });

/**
 * Invoices behind a figure, with their seven columns, payments and credit notes. Invoices of the combined months are not in the view
 * (22 Dec 2026 — several thousand would make it too large): they are asked for from the server when the table opens.
 */
export function InvoiceTable({ keys, view, showClient = true }) {
  const missing = keys.filter(k => !view.invoices[k]);
  const want = missing.join('|');
  const [more, setMore] = useState({ want: '', invoices: {}, error: '' });
  useEffect(() => {
    if (!want) return undefined;
    let live = true;
    cf.inflowInvoices({ keys: want.split('|'), as_of: view.as_of || undefined })
      .then(r => { if (live) setMore({ want, invoices: r.invoices || {}, error: '' }); })
      .catch(e => { if (live) setMore({ want, invoices: {}, error: errMsg(e) }); });
    return () => { live = false; };
  }, [want, view.as_of]);
  if (want && more.want !== want) return <div style={S.center}>Loading {missing.length} invoice{missing.length === 1 ? '' : 's'}…</div>;
  if (want && more.error) return <div style={S.error}>{more.error}</div>;
  const list = keys.map(k => view.invoices[k] || more.invoices[k]).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  if (!list.length) return <div style={S.center}>No invoices.</div>;
  const tot = f => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  const H = [...(showClient ? ['Client', 'Branch'] : []), 'Invoice Category', 'Invoice', 'Invoice date', 'Basic Amount', 'Invoice Amt.', 'TDS', 'Receivable Amount', 'Payments received (date · amount)', 'Credit notes / write-off', 'Outstanding Amount'];
  const numCols = new Set(['Basic Amount', 'Invoice Amt.', 'TDS', 'Receivable Amount', 'Outstanding Amount']);
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{H.map(h => <th key={h} style={{ ...S.th, ...(numCols.has(h) ? C.num : {}), whiteSpace: 'normal' }}>{h}</th>)}</tr></thead>
        <tbody>
          {list.map(x => (
            <tr key={x.key}>
              {showClient && <td style={S.td}>{x.cname}</td>}
              {showClient && <td style={S.td}>{x.bname || '—'}</td>}
              <td style={S.td} data-col="category">{x.cat || <span style={S.small} title="No Invoice Category is set on this invoice in Zoho">not set</span>}
                {(x.lines || []).map((l, i) => <div key={i} style={{ ...S.small, whiteSpace: 'nowrap' }} data-line={l.name}>{l.name} {inr2(l.amt)}</div>)}</td>
              <td style={S.td}>{x.no}{x.status === 'overdue' && x.at.out > 0.5 ? <div><Tag tone="red">overdue</Tag></div> : null}{x.diff && Math.abs(x.diff) > 1 ? <div><Tag tone="amber" title={`Zoho's balance ${inr2(x.zoho_balance)}`}>differs from Zoho by {inr2(x.diff)}</Tag></div> : null}</td>
              <td style={S.td}>{dmy(x.date)}{x.due ? <div style={S.small}>due {dmy(x.due)}</div> : null}</td>
              <td style={{ ...S.td, ...C.num }}>{inr2(x.at.basic)}</td>
              <td style={{ ...S.td, ...C.num }}>{inr2(x.at.inv)}<div style={S.small}>GST {inr2(x.at.gst)}</div></td>
              <td style={{ ...S.td, ...C.num }}>{inr2(x.at.tds)}{x.at.tds_pay > 0 ? <div style={S.small}>{x.at.tds_inv > 0 ? `${inr2(x.at.tds_inv)} on invoice + ` : ''}{inr2(x.at.tds_pay)} on payment</div> : x.at.tds > 0 ? <div style={S.small}>on the invoice</div> : null}</td>
              <td style={{ ...S.td, ...C.num }}>{inr2(x.at.rec)}</td>
              <td style={S.td}>
                {x.at.pays.length ? x.at.pays.map((p, i) => (
                  <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(p.eff)} · {inr2(p.amt)}{p.wh > 0 ? ` + TDS ${inr2(p.wh)}` : ''} <span style={S.small}>{p.no}{p.eff !== p.date ? ` (paid ${dmy(p.date)}, advance)` : ''}</span></div>
                )) : <span style={S.small}>none yet</span>}
                {x.at.pays.length > 1 && <div style={{ ...S.small, fontWeight: 600 }}>Total {inr2(x.at.received)}</div>}
              </td>
              <td style={S.td}>
                {x.at.cns.map((c, i) => <div key={i} style={{ whiteSpace: 'nowrap' }}>{dmy(c.eff)} · {inr2(c.amt)} <span style={S.small}>{c.no}</span></div>)}
                {x.at.wo > 0 && <div>Write-off {inr2(x.at.wo)}</div>}
                {!x.at.cns.length && !x.at.wo && <span style={S.small}>—</span>}
              </td>
              <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{inr2(x.at.out)}</td>
            </tr>
          ))}
          <tr style={C.groupRow}>
            <td style={{ ...S.td, fontWeight: 700 }} colSpan={showClient ? 5 : 3}>Total ({list.length} invoice{list.length === 1 ? '' : 's'})</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.basic))}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.inv))}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.tds))}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.rec))}</td>
            <td style={{ ...S.td, fontWeight: 700 }}>{inr2(tot(x => x.at.received))}</td>
            <td style={{ ...S.td, fontWeight: 700 }}>{inr2(tot(x => x.at.credits + x.at.wo))}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(tot(x => x.at.out))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Bank account rows behind a subtotal */
export function BankRowsTable({ view, group }) {
  const rows = view.bank.companies.flatMap(b => b.rows.filter(r => !group || r.group === group).map(r => ({ ...r, company_name: b.company_name, read_at: b.read_at })));
  if (!rows.length) return <div style={S.center}>No accounts are listed for this group.</div>;
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead><tr>{['Account (workbook)', 'Zoho account', 'Status', 'Balance'].map(h => <th key={h} style={{ ...S.th, ...(h === 'Balance' ? C.num : {}) }}>{h}</th>)}</tr></thead>
      <tbody>
        {rows.map(r => (
          <tr key={`${r.company_name}-${r.id}`}>
            <td style={S.td}>{r.label}{view.bank.companies.length > 1 ? <div style={S.small}>{r.company_name}</div> : null}</td>
            <td style={S.td}>{r.zoho_name || '—'}{r.zoho_account_id ? <div style={S.small}>Zoho id {r.zoho_account_id}{r.mapped_by === 'team' ? ' · chosen by the team' : r.mapped_by === 'auto' ? ' · matched by name' : ''}</div> : null}</td>
            <td style={S.td}>{r.status === 'ok' ? <Tag tone="green">{STATUS_TEXT.ok}</Tag> : <><Tag tone={r.status === 'error' ? 'red' : 'amber'}>{STATUS_TEXT[r.status]}</Tag><div style={S.small}>{r.message}</div></>}</td>
            <td style={{ ...S.td, ...C.num, fontWeight: 600 }}>{r.status === 'ok' ? inr2(r.balance) : '—'}</td>
          </tr>
        ))}
        <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }} colSpan={3}>Total of the accounts read</td>
          <td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(rows.filter(r => r.status === 'ok').reduce((s, r) => s + r.balance, 0))}</td></tr>
      </tbody>
    </table>
  );
}

/** The figures behind any summary cell */
export function InflowDrill({ drill, view, onClose, onTab }) {
  if (!drill) return null;
  const { kind, month } = drill;
  const sub = `${month ? `${longMonth(month)} · ` : ''}receivables ${asOfText(view)} · bank balances at ${dmy(view.bank_as_of)}`;
  let title = '', body = null;
  if (kind === 'bank') {
    const g = view.bank_groups.find(x => x.key === drill.group);
    title = g ? g.summary : 'Bank balances';
    const tot = view.bank[drill.group];
    body = (<>
      {tot.incomplete && <div style={S.notice}>Incomplete: {tot.attention.join('; ')} {tot.attention.length === 1 ? 'needs' : 'need'} attention — the subtotal leaves {tot.attention.length === 1 ? 'it' : 'them'} out.</div>}
      <div style={{ ...S.small, marginBottom: 6 }}>Closing balance in Zoho Books at {dmy(view.bank_as_of)}, i.e. the opening balance of {longMonth(view.from)} (Zoho's balance sheet, all accounts including zero ones).</div>
      <BankRowsTable view={view} group={drill.group} />
      <div style={{ marginTop: 8 }}><button type="button" style={S.btn} onClick={() => { onClose(); onTab('bank'); }}>Open Bank Balances</button></div>
    </>);
  } else if (kind === 'group') {
    const g = view.groups.find(x => x.key === drill.group);
    title = `${g.summary_label} — Outstanding Amount`;
    const keys = month ? g.totals[month].invoices : columnsOf(view).flatMap(m => (g.totals[m] || {}).invoices || []);
    body = (<>
      <div style={{ ...S.small, marginBottom: 6 }}>Invoices dated in {month ? longMonth(month) : 'the months shown'} of every client in this group. An invoice stays in its own month until paid, so it is counted once.</div>
      <InvoiceTable keys={keys} view={view} />
    </>);
  } else if (kind === 'client') {
    const c = drill.client;
    const b = c.budget && c.budget[month];
    title = `${c.client}${c.branch ? ` — ${c.branch}` : ''}`;
    // the combined months block (29 Dec 2026) has no Monthly Billing or Difference: only its invoices
    body = (<>
      {!isPeriod(month) && <div style={{ ...S.small, marginBottom: 6 }}>
        <div>Monthly Billing / Contract Amount / Budgeted Amount for {longMonth(month)}: <b>{b ? inr2(b.amount) : 'not entered'}</b></div>
        {(() => { const basic = (c.cells[month] && c.cells[month].basic) || 0, d = diffOf(b && b.amount, basic);
          return d === null ? null : <div data-diff="client">Difference: Monthly Billing {inr2(b ? b.amount : 0)} less Basic Amount {inr2(basic)} = <b style={d < -0.5 ? { color: '#B91C1C' } : {}}>{inr2(d)}</b></div>; })()}
        <DiffNote note={(c.diff_notes || {})[month]} />

        {(c.contracts || []).map(k => {
          const kb = k.budget[month], kc = k.cells[month];
          const diff = kb || kc ? diffOf(kb && kb.amount, kc && kc.amt) : null;
          return (
            <div key={k.id} style={{ paddingLeft: 10, marginTop: 3 }} data-item-line={k.item_name}>
              <div><b>{k.item_name || '(item not chosen)'}</b>: {kb ? inr2(kb.amount) : 'no amount this month'} · invoiced {kc ? inr2(kc.amt) : inr2(0)}{diff !== null ? <span style={{ color: diff < -0.5 ? '#B91C1C' : undefined }}> · Difference {inr2(diff)}</span> : null}</div>
              {budgetHow(kb).map((l, i) => <div key={i} style={{ paddingLeft: 10 }}>{l}</div>)}
              <DiffNote note={(k.diff_notes || {})[month]} />
            </div>
          );
        })}
      </div>}
      <InvoiceTable keys={(c.cells[month] && c.cells[month].invoices) || []} view={view} showClient={false} />
    </>);
  } else if (kind === 'list') {
    title = drill.title || 'Invoices';
    body = <InvoiceTable keys={drill.keys || []} view={view} />;
  } else if (kind === 'other') {
    const o = view.others.find(x => x.key === drill.other);
    title = o ? o.label : 'Other inflow';
    body = o ? (<>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Month', 'Amount'].map(h => <th key={h} style={{ ...S.th, ...(h === 'Amount' ? C.num : {}) }}>{h}</th>)}</tr></thead>
        <tbody>
          {Object.entries(o.amounts).sort().map(([m, a]) => <tr key={m} style={m === month ? { background: '#F6FAF8' } : {}}><td style={S.td}>{longMonth(m)}{!view.months.includes(m) ? <span style={S.small}> (outside the months shown)</span> : null}</td><td style={{ ...S.td, ...C.num }}>{inr2(a)}</td></tr>)}
        </tbody>
      </table>
      {o.notes && <div style={{ ...S.muted, marginTop: 8 }}>Notes: {o.notes}</div>}
      <div style={{ ...S.small, marginTop: 8 }}>Entered by {o.created_by || '—'} {o.created_at ? dtm(o.created_at) : ''}{o.updated_by ? ` · last changed by ${o.updated_by} ${dtm(o.updated_at)}` : ''}</div>
      {o.history.length > 0 && <details style={{ marginTop: 6, fontSize: '0.76rem' }}><summary>Changes ({o.history.length})</summary>{o.history.slice().reverse().map((h, i) => <div key={i} style={S.small}>{dtm(h.at)} · {h.by}: {h.field} {h.from ?? '—'} → {h.to ?? '—'}</div>)}</details>}
      <div style={{ marginTop: 8 }}><button type="button" style={S.btn} onClick={() => { onClose(); onTab('others'); }}>Open Other Inflows</button></div>
    </>) : <div style={S.center}>Not found.</div>;
  } else if (kind === 'total') {
    title = month ? `Total Inflow — ${monthLabel(month)}` : 'Total Inflow';
    const rows = [...view.summary.rows, ...view.summary.others];
    const val = r => (month ? r.cells[month] || 0 : r.total);
    body = (<>
      <div style={{ ...S.small, marginBottom: 6 }}>Opening bank balances (in the first month only) + outstanding client receivables + other inflows. Receivables are amounts still due on invoices, not cash already received.</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {rows.map(r => <tr key={r.key}><td style={S.td}>{r.label}{r.incomplete ? <> <Tag tone="amber">incomplete</Tag></> : null}</td><td style={{ ...S.td, ...C.num }}>{inr(val(r))}</td></tr>)}
          <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }}>Total Inflow</td><td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr(month ? view.summary.total.cells[month] : view.summary.total.total)}</td></tr>
        </tbody>
      </table>
    </>);
  } else if (kind === 'row') {
    const r = drill.row;
    title = `${r.label} — by month`;
    body = (
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {view.months.map(m => <tr key={m}><td style={S.td}>{longMonth(m)}</td><td style={{ ...S.td, ...C.num }}>{r.cells[m] !== undefined ? inr(r.cells[m]) : '—'}</td></tr>)}
          <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }}>Total</td><td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr(r.total)}</td></tr>
        </tbody>
      </table>
    );
  } else if (kind === 'earlier') {
    const firstM = view.first_month || view.from;
    title = `Invoices dated before ${monthLabel(firstM)} still outstanding`;
    const rows = view.notices.earlier.rows;
    body = (<>
      <div style={{ ...S.small, marginBottom: 6 }}>Not part of the workbook's format (it starts with {longMonth(firstM)}), so not in Total Inflow. Invoices before {monthLabel(view.window_start)} show Zoho's balance today.</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Client', 'Branch', 'Invoice', 'Date', 'Outstanding'].map(h => <th key={h} style={{ ...S.th, ...(h === 'Outstanding' ? C.num : {}) }}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i}><td style={S.td}>{r.cname}</td><td style={S.td}>{r.bname || '—'}</td><td style={S.td}>{r.no}</td><td style={S.td}>{dmy(r.date)}</td><td style={{ ...S.td, ...C.num }}>{inr2(r.out)}</td></tr>)}
          <tr style={C.groupRow}><td style={{ ...S.td, fontWeight: 700 }} colSpan={4}>Total ({rows.length})</td><td style={{ ...S.td, ...C.num, fontWeight: 700 }}>{inr2(view.notices.earlier.out)}</td></tr>
        </tbody>
      </table>
    </>);
  } else if (kind === 'mismatch') {
    title = 'Invoices whose figures differ from Zoho\'s balance';
    body = (
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Invoice', 'Client', 'Outstanding here', 'Zoho balance'].map(h => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
        <tbody>{view.notices.mismatches.map(m => <tr key={m.key}><td style={S.td}>{m.no}</td><td style={S.td}>{m.cname}</td><td style={S.td}>{inr2(m.ours)}</td><td style={S.td}>{inr2(m.zoho)}</td></tr>)}</tbody>
      </table>
    );
  }
  return <Modal title={title} sub={sub} onClose={onClose} wide>{body}</Modal>;
}
