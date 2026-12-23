import React, { useEffect, useState } from 'react';
import { nm } from './api';
import { C, Btn } from './ui';
import { Confirm } from './loanUi';
import { useNm, rs, d8, ist, FormModal, TextF, AreaF, SelF, DateF, MoneyF, Grid, KV, Sec, Empty, errorsOf } from './nmUi';
import { Pill } from './nmProceed';
import { Attach } from './nmDocs';

// Notice Management → workspace tabs: Orders (each order moves the demand: dropped / additional, or the confirmed demand typed),
// Appeals (any number of levels, linked to the order), Financial Demand & Payments (the reconciliation from the original demand to
// the outstanding balance, the dated financial exposure, payments with reversal and pre-deposit adjustment). The server works every
// figure out; nothing is added up twice, a pre-deposit reduces the outstanding demand only when adjusted, and a stay never does.

const P = p => (p === null || p === undefined ? '' : String(p / 100));
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? 0 : Number(v));

// ── Orders ────────────────────────────────────────────────────────────────────
function OrderForm({ d, o, onClose, run, onAppeal }) {
  const { meta } = useNm();
  const n = d.notice;
  const base = o ? (o.base_paise || 0) / 100 : d.derived.demand.current || 0;
  const [v, setV] = useState(o ? { order_no: o.order_no, order_date: o.order_date, received_date: o.received_date || '', type: o.type, authority: o.authority || '', summary: o.summary || '', dropped: P(o.dropped_paise), additional: P(o.additional_paise),
    use_confirmed: o.confirmed_typed !== null && o.confirmed_typed !== undefined, confirmed: P(o.confirmed_typed), payment_due: o.payment_due || '', appeal_due: o.appeal_due || '', intends_appeal: o.intends_appeal || 'undecided', remarks: o.remarks || '' }
    : { order_no: '', order_date: '', received_date: '', type: '', authority: n.authority || '', summary: '', dropped: '', additional: '', use_confirmed: false, confirmed: '', payment_due: '', appeal_due: '', intends_appeal: 'undecided', remarks: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const after = v.use_confirmed ? num(v.confirmed) : Math.max(0, base - Math.min(num(v.dropped), base) + num(v.additional));
  return (
    <FormModal title={o ? `Order ${o.order_no}` : 'Add Order'} onClose={onClose} saving={busy} width={920}
      onSave={async () => { setBusy(true); try { const x = await run(() => nm.sub(n.id, o ? `orders/${o.id}` : 'orders', { ...v, rev: n.rev })); onClose(); if (!o && v.intends_appeal === 'yes' && onAppeal) onAppeal(x.sub_id); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="The demand is never counted twice: an order changes the demand that was in force before it (dropped / additional), it is not added on top of the notice.">
      <Grid>
        <TextF label="Order Number" required value={v.order_no} onChange={set('order_no')} error={errs.order_no} />
        <DateF label="Order Date" required value={v.order_date} onChange={set('order_date')} error={errs.order_date} />
        <DateF label="Order Received Date" value={v.received_date} onChange={set('received_date')} error={errs.received_date} />
        <SelF label="Order Type" required value={v.type} onChange={set('type')} options={meta.constants.order_types} error={errs.type} />
        <TextF label="Issuing Authority" value={v.authority} onChange={set('authority')} style={{ gridColumn: 'span 2' }} />
      </Grid>
      <Grid cols={1} style={{ marginTop: 14 }}><AreaF label="Order Summary" value={v.summary} onChange={set('summary')} rows={3} /></Grid>
      <Sec>Demand under this order</Sec>
      <Grid>
        <KV k="Demand before this order (original / revised)" v={rs(base)} />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, gridColumn: 'span 3' }}><input type="checkbox" checked={v.use_confirmed} onChange={e => set('use_confirmed')(e.target.checked)} /> Enter the Confirmed Demand instead (dropped / additional follow from it)</label>
        {v.use_confirmed ? <MoneyF label="Confirmed Demand" required value={v.confirmed} onChange={set('confirmed')} error={errs.confirmed} />
          : <><MoneyF label="Demand Dropped" value={v.dropped} onChange={set('dropped')} error={errs.dropped} /><MoneyF label="Additional Demand" value={v.additional} onChange={set('additional')} error={errs.additional} /></>}
        <KV k="Confirmed demand after this order" v={<b>{rs(after)}</b>} />
        {v.use_confirmed && <KV k="Works out as" v={after < base ? `dropped ${rs(base - after)}` : after > base ? `additional ${rs(after - base)}` : 'no change'} />}
      </Grid>
      <Grid style={{ marginTop: 14 }}>
        <DateF label="Payment Due Date" value={v.payment_due} onChange={set('payment_due')} error={errs.payment_due} hint="As stated in the order" />
        <DateF label="Appeal Due Date" value={v.appeal_due} onChange={set('appeal_due')} error={errs.appeal_due} hint="As stated / as decided by you — not calculated" />
        <SelF label="Does the company intend to file an appeal?" value={v.intends_appeal} onChange={set('intends_appeal')} options={[['undecided', 'Not decided yet'], ['yes', 'Yes'], ['no', 'No']]} placeholder={null} style={{ gridColumn: 'span 2' }} />
      </Grid>
      <Grid cols={1} style={{ marginTop: 14 }}><TextF label="Remarks" value={v.remarks} onChange={set('remarks')} /></Grid>
    </FormModal>
  );
}
export function OrdersTab({ d, run, docs, loadDocs, add, setAdd, setTab, can }) {
  const n = d.notice;
  const [form, setForm] = useState(add === 'add' ? { o: null } : null);
  useEffect(() => { if (add === 'add') { setForm({ o: null }); setAdd(''); } }, [add, setAdd]);
  const appealFor = id => { setAdd(`order:${id}`); setTab('appeals'); };
  const list = [...n.orders].sort((a, b) => b.order_date.localeCompare(a.order_date) || b.no - a.no);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0 }}>Orders apply in date order: each one starts from the demand left by the one before (or the notice's original demand).</div>
        {can.edit && <Btn kind="primary" onClick={() => setForm({ o: null })}>+ Add Order</Btn>}
      </div>
      {list.length === 0 && <Empty>No order yet.</Empty>}
      {list.map(o => {
        const appeals = n.appeals.filter(a => a.order_id === o.id);
        return (
          <div key={o.id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4>Order {o.order_no} — {o.type}</h4>
              <Pill tone={o.intends_appeal === 'yes' ? ['#9E2A6B', '#FCE7F3'] : o.intends_appeal === 'no' ? ['#475467', '#F2F4F7'] : ['#B54708', '#FFFAEB']}>{o.intends_appeal === 'yes' ? 'Appeal intended' : o.intends_appeal === 'no' ? 'No appeal' : 'Appeal: not decided'}</Pill>
            </div>
            <div className="nm-sum" style={{ marginTop: 10 }}>
              <KV k="Order Date" v={d8(o.order_date)} /><KV k="Received" v={d8(o.received_date)} /><KV k="Issuing Authority" v={o.authority} />
              <KV k="Demand before" v={rs((o.base_paise || 0) / 100)} /><KV k="Confirmed Demand" v={<b>{rs((o.confirmed_paise || 0) / 100)}</b>} />
              <KV k="Dropped" v={o.confirmed_typed !== null && o.confirmed_typed !== undefined ? rs(Math.max(0, (o.base_paise - o.confirmed_paise) / 100)) : rs(o.dropped_paise / 100)} />
              <KV k="Additional" v={o.confirmed_typed !== null && o.confirmed_typed !== undefined ? rs(Math.max(0, (o.confirmed_paise - o.base_paise) / 100)) : rs(o.additional_paise / 100)} />
              <KV k="Payment Due" v={d8(o.payment_due)} /><KV k="Appeal Due" v={d8(o.appeal_due)} /><KV k="Appeals" v={appeals.length ? appeals.map(a => `#${a.no} ${a.level} (${a.status})`).join('; ') : 'None'} />
            </div>
            {o.summary && <div style={{ fontSize: 12.5, marginTop: 8, whiteSpace: 'pre-wrap' }}>{o.summary}</div>}
            {o.remarks && <div className="nm-sub">Remarks: {o.remarks}</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              {can.edit && <Btn small kind="soft" onClick={() => setForm({ o })}>Edit</Btn>}
              {can.edit && o.intends_appeal !== 'no' && <Btn small kind="primary" onClick={() => appealFor(o.id)}>{appeals.length ? 'Next appeal level' : 'Initiate Appeal'}</Btn>}
            </div>
            <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'order', id: o.id }} category="d10" choices={[['d10', 'Order copy'], ['d02', 'Supporting document']]} />
          </div>
        );
      })}
      {form && <OrderForm d={d} o={form.o} run={run} onClose={() => setForm(null)} onAppeal={appealFor} />}
    </div>
  );
}

// ── Appeals ───────────────────────────────────────────────────────────────────
function AppealForm({ d, a, orderId, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const dept = meta.settings.masters.departments.find(x => x.id === n.dept_id) || {};
  const order = n.orders.find(o => o.id === (a ? a.order_id : orderId));
  const prev = order ? n.appeals.filter(x => x.order_id === order.id) : [];
  const levels = dept.appeal_levels || [];
  const blank = { order_id: order ? order.id : '', level: levels[prev.length] || levels[0] || '', authority: '', ref_no: '', due_date: order && !prev.length ? order.appeal_due || '' : '', filing_date: '', disputed: order ? P(order.confirmed_paise) : '', predeposit_required: '', stay_status: 'Not applied',
    stay_amount: '', status: 'Under Preparation', consultant: n.people.consultant_yes ? [n.people.consultant.name, n.people.consultant.firm].filter(Boolean).join(', ') : '', grounds: '', ack_no: '', hearing_details: '', outcome: '', outcome_date: '', relief: '', remarks: '' };
  const [v, setV] = useState(a ? { ...blank, ...a, disputed: P(a.disputed_paise), predeposit_required: P(a.predeposit_required_paise), stay_amount: P(a.stay_amount_paise), relief: P(a.relief_paise) } : blank);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const paid = a ? n.payments.filter(p => !p.reversed && p.type === 'predeposit' && p.appeal_id === a.id).reduce((s, p) => s + p.amount_paise, 0) / 100 : 0;
  const body = () => { const b = { ...v, rev: n.rev }; for (const k of ['id', 'no', 'created_at', 'created_by', 'created_by_id', 'modified_at', 'modified_by', 'modified_by_id', 'disputed_paise', 'predeposit_required_paise', 'stay_amount_paise', 'relief_paise']) delete b[k]; return b; };
  return (
    <FormModal title={a ? `Appeal #${a.no} — ${a.level}` : 'Initiate Appeal'} onClose={onClose} saving={busy} width={960}
      onSave={async () => { setBusy(true); try { await run(() => nm.sub(n.id, a ? `appeals/${a.id}` : 'appeals', body())); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="Pre-deposits are recorded as payments (Financial Demand & Payments → + Add Payment → Pre-deposit for appeal); they reduce the outstanding demand only when adjusted against it. A stay does not reduce the outstanding demand.">
      <Grid>
        <SelF label="Against Order" value={v.order_id} onChange={set('order_id')} options={n.orders.map(o => [o.id, `${o.order_no} — ${d8(o.order_date)}`])} placeholder="Not against a recorded order" error={errs.order_id} />
        <Fld2 label="Appeal Level" required error={errs.level}><input className="ln-input" list="nm-levels" value={v.level} onChange={e => set('level')(e.target.value)} aria-invalid={errs.level ? 'true' : undefined} /><datalist id="nm-levels">{levels.map(l => <option key={l} value={l} />)}</datalist></Fld2>
        <TextF label="Appellate Authority" value={v.authority} onChange={set('authority')} />
        <TextF label="Appeal Reference Number" value={v.ref_no} onChange={set('ref_no')} />
        <DateF label="Appeal Due Date" value={v.due_date} onChange={set('due_date')} error={errs.due_date} hint="As decided from the order — not calculated" />
        <DateF label="Appeal Filing Date" value={v.filing_date} onChange={set('filing_date')} error={errs.filing_date} />
        <SelF label="Appeal Status" required value={v.status} onChange={set('status')} options={meta.constants.appeal_statuses} error={errs.status} placeholder={null} />
        <TextF label="Acknowledgement Number" value={v.ack_no} onChange={set('ack_no')} />
        <MoneyF label="Amount Disputed" value={v.disputed} onChange={set('disputed')} error={errs.disputed} />
        <MoneyF label="Pre-deposit Required" value={v.predeposit_required} onChange={set('predeposit_required')} error={errs.predeposit_required} />
        <KV k="Pre-deposit Paid" v={a ? rs(paid) : 'Recorded as payments'} />
        <SelF label="Stay Application Status" value={v.stay_status} onChange={set('stay_status')} options={meta.constants.stay_statuses} placeholder={null} />
        {['Granted', 'Partly granted'].includes(v.stay_status) && <MoneyF label="Stay Granted Amount" required value={v.stay_amount} onChange={set('stay_amount')} error={errs.stay_amount} />}
        <TextF label="Consultant Details" value={v.consultant} onChange={set('consultant')} style={{ gridColumn: 'span 2' }} />
      </Grid>
      <Grid cols={1} style={{ marginTop: 14 }}>
        <AreaF label="Grounds of Appeal" value={v.grounds} onChange={set('grounds')} rows={4} />
        <AreaF label="Hearing Details" value={v.hearing_details} onChange={set('hearing_details')} rows={2} />
      </Grid>
      <Sec>Final outcome</Sec>
      <Grid>
        <SelF label="Final Outcome" value={v.outcome} onChange={set('outcome')} options={meta.constants.appeal_outcomes.filter(Boolean)} placeholder="Not decided" error={errs.outcome} />
        <DateF label="Outcome Date" value={v.outcome_date} onChange={set('outcome_date')} error={errs.outcome_date} />
        {['Allowed', 'Partly allowed'].includes(v.outcome) && <MoneyF label="Relief granted (demand dropped)" value={v.relief} onChange={set('relief')} error={errs.relief} hint="Reduces the demand from the Outcome Date" />}
        <TextF label="Remarks" value={v.remarks} onChange={set('remarks')} />
      </Grid>
    </FormModal>
  );
}
const Fld2 = ({ label, required, error, children }) => <div style={{ minWidth: 0 }}><span className="ln-label">{label}{required && <span className="ln-req">*</span>}</span>{children}{error && <div className="ln-err" role="alert">{error}</div>}</div>;
const AP_TONE = { 'Under Preparation': ['#B54708', '#FFFAEB'], Filed: ['#6656D6', '#EEEBFD'], 'Hearing Scheduled': ['#175CD3', '#EFF8FF'], Decided: ['#067647', '#ECFDF3'], Withdrawn: ['#475467', '#F2F4F7'] };
export function AppealsTab({ d, run, docs, loadDocs, add, setAdd, setTab, can }) {
  const n = d.notice;
  const [form, setForm] = useState(add ? { a: null, order: add.startsWith('order:') ? add.slice(6) : '' } : null);
  useEffect(() => { if (add) { setForm({ a: null, order: add.startsWith('order:') ? add.slice(6) : '' }); setAdd(''); } }, [add, setAdd]);
  const list = [...n.appeals].sort((a, b) => b.no - a.no);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="nm-sub" style={{ marginTop: 0 }}>Every level of appeal stays linked to this notice and to its order.</div>
        {can.edit && <Btn kind="primary" onClick={() => setForm({ a: null, order: '' })}>+ Initiate Appeal</Btn>}
      </div>
      {list.length === 0 && <Empty>No appeal yet.</Empty>}
      {list.map(a => {
        const order = n.orders.find(o => o.id === a.order_id);
        const paid = n.payments.filter(p => !p.reversed && p.type === 'predeposit' && p.appeal_id === a.id).reduce((s, p) => s + p.amount_paise, 0) / 100;
        return (
          <div key={a.id} className="nm-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4>Appeal #{a.no} — {a.level}{order ? <span style={{ fontWeight: 400, color: C.muted, fontSize: 12.5 }}> · against order {order.order_no}</span> : null}</h4>
              <Pill tone={AP_TONE[a.status]}>{a.status}{a.outcome ? ` — ${a.outcome}` : ''}</Pill>
            </div>
            <div className="nm-sum" style={{ marginTop: 10 }}>
              <KV k="Appellate Authority" v={a.authority} /><KV k="Reference No." v={a.ref_no} /><KV k="Due Date" v={d8(a.due_date)} /><KV k="Filed On" v={d8(a.filing_date)} /><KV k="Acknowledgement" v={a.ack_no} />
              <KV k="Amount Disputed" v={rs((a.disputed_paise || 0) / 100)} /><KV k="Pre-deposit Required" v={rs((a.predeposit_required_paise || 0) / 100)} /><KV k="Pre-deposit Paid" v={rs(paid)} />
              <KV k="Stay" v={`${a.stay_status}${a.stay_amount_paise ? ` — ${rs(a.stay_amount_paise / 100)}` : ''}`} /><KV k="Consultant" v={a.consultant} />
              <KV k="Outcome" v={a.outcome ? `${a.outcome} on ${d8(a.outcome_date)}` : ''} /><KV k="Relief" v={a.relief_paise ? rs(a.relief_paise / 100) : ''} />
            </div>
            {a.grounds && <details style={{ marginTop: 8 }}><summary style={{ cursor: 'pointer', fontSize: 12.5, color: C.muted }}>Grounds of appeal</summary><div style={{ whiteSpace: 'pre-wrap', fontSize: 12.5, marginTop: 6 }}>{a.grounds}</div></details>}
            {a.hearing_details && <div style={{ fontSize: 12.5, marginTop: 6 }}><span style={{ color: C.muted }}>Hearings:</span> {a.hearing_details}</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
              {can.edit && <Btn small kind="soft" onClick={() => setForm({ a, order: a.order_id })}>Update</Btn>}
              {can.record_payment && <Btn small kind="ghost" onClick={() => { setAdd(`predeposit:${a.id}`); setTab('finance'); }}>Record pre-deposit</Btn>}
              {can.edit && a.status === 'Decided' && <Btn small kind="ghost" onClick={() => setForm({ a: null, order: a.order_id })}>Next appeal level</Btn>}
            </div>
            <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'appeal', id: a.id }} category="d11" choices={[['d11', 'Appeal document'], ['d02', 'Supporting document'], ['d12', 'Pre-deposit challan']]} />
          </div>
        );
      })}
      {form && <AppealForm d={d} a={form.a} orderId={form.order} run={run} onClose={() => setForm(null)} />}
    </div>
  );
}

// ── Financial demand & payments ───────────────────────────────────────────────
function PaymentForm({ d, preset, onClose, run }) {
  const { meta } = useNm();
  const n = d.notice;
  const [v, setV] = useState({ date: meta.today, amount: '', type: preset && preset.appeal ? 'predeposit' : 'against_demand', appeal_id: (preset && preset.appeal) || '', bank: '', challan_no: '', cin_utr: '', reference: '', remarks: '', zoho_ref: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  const T = meta.constants.payment_types;
  async function go(confirm) {
    setBusy(true);
    try { await run(() => nm.sub(n.id, 'payments', { ...v, confirm, rev: n.rev })); onClose(); }
    catch (e) { const r = e.response && e.response.data; if (e.response && e.response.status === 409 && r && r.ask) setAsk(r.error); else setErrs(errorsOf(e)); }
    setBusy(false);
  }
  return (
    <>
      <FormModal title="Add Payment" onClose={onClose} saving={busy} width={860} onSave={() => go(false)}
        note="Upload the payment challan / advice on the payment once it is saved. The outstanding demand is worked out again after every payment.">
        <Grid>
          <DateF label="Payment Date" required value={v.date} onChange={set('date')} error={errs.date} />
          <MoneyF label="Payment Amount" required value={v.amount} onChange={set('amount')} error={errs.amount} />
          <SelF label="Payment Type" required value={v.type} onChange={set('type')} options={Object.entries(T).map(([k, x]) => [k, x.label])} error={errs.type} placeholder={null} style={{ gridColumn: 'span 2' }} />
          {(v.type === 'predeposit' || n.appeals.length > 0) && <SelF label="For appeal" required={v.type === 'predeposit' && n.appeals.length > 0} value={v.appeal_id} onChange={set('appeal_id')} options={n.appeals.map(a => [a.id, `#${a.no} ${a.level}`])} placeholder="—" error={errs.appeal_id} />}
          <TextF label="Bank Account" value={v.bank} onChange={set('bank')} />
          <TextF label="Challan Number" value={v.challan_no} onChange={set('challan_no')} error={errs.challan_no} />
          <TextF label="CIN / UTR Number" value={v.cin_utr} onChange={x => set('cin_utr')(x.toUpperCase())} />
          <TextF label="Payment Reference" value={v.reference} onChange={set('reference')} />
          <TextF label="Zoho Books transaction (reference)" value={v.zoho_ref} onChange={set('zoho_ref')} hint="Kept as a reference — nothing is read from or written to Zoho" />
          <TextF label="Payment Remarks" value={v.remarks} onChange={set('remarks')} style={{ gridColumn: 'span 2' }} />
        </Grid>
        <div className="ln-hint" style={{ marginTop: 10 }}>{T[v.type] ? (T[v.type].reduces ? 'This type reduces the outstanding demand.' : v.type === 'predeposit' ? 'A pre-deposit is kept separately; it reduces the outstanding demand only when it is formally adjusted (Adjust on the payment).' : 'This type does not reduce the demand.') : ''}</div>
      </FormModal>
      {ask && <Confirm title="Same challan again?" yes="Record it again" onNo={() => setAsk(null)} busy={busy} onYes={() => { setAsk(null); go(true); }}>{ask}</Confirm>}
    </>
  );
}
function PayAction({ d, p, kind, onClose, run }) {
  const { meta } = useNm();
  const left = p.amount_paise - (p.adjusted || []).filter(a => !a.reversed).reduce((s, a) => s + a.amount_paise, 0);
  const [v, setV] = useState({ reason: '', date: meta.today, amount: P(left), note: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  return (
    <FormModal title={`Payment #${p.no} — ${kind === 'reverse' ? 'reverse' : 'adjust against the demand'}`} danger={kind === 'reverse'} saveText={kind === 'reverse' ? 'Reverse payment' : 'Adjust'} onClose={onClose} saving={busy} width={600}
      onSave={async () => { setBusy(true); try { await run(() => nm.sub(d.notice.id, `payments/${p.id}/${kind}`, { ...v, rev: d.notice.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note={kind === 'reverse' ? 'The payment stays in the list marked as reversed (with your reason); it no longer counts.' : `Not adjusted yet: ${rs(left / 100)}. From the adjustment date the amount reduces the outstanding demand.`}>
      {kind === 'reverse' ? <TextF label="Reason" required value={v.reason} onChange={set('reason')} error={errs.reason} />
        : <Grid cols={2}><DateF label="Adjustment date" required value={v.date} onChange={set('date')} error={errs.date} /><MoneyF label="Amount adjusted" required value={v.amount} onChange={set('amount')} error={errs.amount} /><TextF label="Note (e.g. order giving effect)" value={v.note} onChange={set('note')} style={{ gridColumn: '1 / -1' }} /></Grid>}
    </FormModal>
  );
}
function ExposureForm({ d, onClose, run }) {
  const { meta } = useNm();
  const dm = d.derived.demand;
  const [v, setV] = useState({ date: meta.today, accepted: dm.accepted === null ? '' : String(dm.accepted), provision: dm.provision === null ? '' : String(dm.provision), estimated: dm.estimated === null ? '' : String(dm.estimated), contingent: dm.contingent === null ? '' : String(dm.contingent), remarks: dm.remarks || '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = k => x => setV(y => ({ ...y, [k]: x }));
  return (
    <FormModal title="Financial exposure" onClose={onClose} saving={busy} width={760} onSave={async () => { setBusy(true); try { await run(() => nm.op(d.notice.id, 'exposure', { ...v, rev: d.notice.rev })); onClose(); } catch (e) { setErrs(errorsOf(e)); } setBusy(false); }}
      note="Each save is dated and kept: reports for an earlier date use the figures in force on that date. Leave a box empty when it is not assessed.">
      <Grid cols={2}>
        <DateF label="Effective from" required value={v.date} onChange={set('date')} error={errs.date} />
        <div />
        {meta.constants.exposure_fields.map(([f, l]) => <MoneyF key={f} label={l} value={v[f]} onChange={set(f)} error={errs[f]} />)}
        <AreaF label="Management Remarks" value={v.remarks} onChange={set('remarks')} rows={2} style={{ gridColumn: '1 / -1' }} />
      </Grid>
    </FormModal>
  );
}
export function FinanceTab({ d, run, docs, loadDocs, add, setAdd, can }) {
  const { meta } = useNm();
  const n = d.notice, dm = d.derived.demand;
  const [pay, setPay] = useState(add ? { appeal: add.startsWith('predeposit:') ? add.slice(11) : '' } : null);
  const [act, setAct] = useState(null);
  const [exp, setExp] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (add) { setPay({ appeal: add.startsWith('predeposit:') ? add.slice(11) : '' }); setAdd(''); } }, [add, setAdd]);
  const heads = meta.settings.masters.demand_heads;
  const T = meta.constants.payment_types;
  const lines = (n.demand && n.demand.lines) || [];
  const gst = n.demand && n.demand.format === 'gst';
  const rows = [
    ['Original Demand', dm.original, 'As in the notice'], ['Additional Demand', dm.additional, 'Added by orders'], ['Total Raised', dm.raised, 'Original + Additional', true], ['Demand Dropped / Reduced', dm.dropped, 'By orders and appeal relief'],
    ['Revised (Current) Demand', dm.current, 'Raised − Dropped', true], ['Demand Accepted', dm.accepted, 'From the financial exposure'], ['Demand Disputed', dm.disputed, 'Current − Accepted'],
    ['Amount Paid against the demand', dm.paid_against, 'Against demand, under protest, voluntary'], ['Pre-deposit Paid', dm.predeposit, 'Kept separately'], ['Pre-deposit Adjusted', dm.predeposit_adjusted, 'Formally adjusted against the demand'],
    ['Pre-deposit not yet adjusted', dm.predeposit_open, 'Does not reduce the outstanding demand'], ['Amount Adjusted Against Refund', dm.refund_adjusted, ''],
    ['Outstanding Demand', dm.outstanding, 'Current − Paid − Pre-deposit adjusted − Refund adjusted', true], ...(dm.excess ? [['Paid in excess', dm.excess, '']] : []),
    ['Stay Granted Amount', dm.stay, 'A stay does not reduce the outstanding demand'], ['Provision Created in Books', dm.provision, ''], ['Estimated Financial Exposure', dm.estimated, ''], ['Contingent Liability Amount', dm.contingent, ''],
  ];
  return (
    <div>
      {err && <div className="ln-err" role="alert">{err}</div>}
      <div className="nm-two">
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}><h3 className="nm-h">Demand reconciliation</h3>{can.edit && <Btn small kind="soft" onClick={() => setExp(true)}>Update exposure</Btn>}</div>
          <table className="nm-table">
            <tbody>{rows.map(([l, val, note, bold]) => <tr key={l}><td style={{ fontWeight: bold ? 750 : 500 }}>{l}{note && <div style={{ fontSize: 11, color: C.faint }}>{note}</div>}</td><td className="num" style={{ fontWeight: bold ? 800 : 500 }}>{val === null || val === undefined ? <span style={{ color: C.faint }}>Not entered</span> : rs(val)}</td></tr>)}</tbody>
          </table>
          {dm.remarks && <div className="nm-sub">Management remarks{dm.exposure_date ? ` (from ${d8(dm.exposure_date)})` : ''}: {dm.remarks}</div>}
          {n.demand_flag !== 'yes' && <div className="ln-hint">{n.demand_flag === 'unquantified' ? 'The demand is not quantified yet — enter it in Edit Notice when known, or record the order.' : 'The notice was saved with no financial demand.'}</div>}
        </section>
        <section>
          <h3 className="nm-h" style={{ marginBottom: 8 }}>Demand in the notice</h3>
          {lines.length === 0 ? <Empty pad={16}>No amounts in the notice.</Empty> : (
            <table className="nm-table">
              <thead><tr><th>Particulars</th>{gst ? meta.constants.gst_cols.map(([c, l]) => <th key={c} className="num">{l}</th>) : null}<th className="num">Total</th></tr></thead>
              <tbody>{lines.map(l => <tr key={l.head}><td>{(heads.find(h => h.id === l.head) || {}).name || l.head}</td>{gst ? meta.constants.gst_cols.map(([c]) => <td key={c} className="num">{rs((l[c] || 0) / 100)}</td>) : null}<td className="num">{rs(((l.amount !== undefined ? l.amount : (l.igst || 0) + (l.cgst || 0) + (l.sgst || 0) + (l.cess || 0))) / 100)}</td></tr>)}</tbody>
            </table>
          )}
          <h3 className="nm-h" style={{ margin: '16px 0 8px' }}>Orders and appeal relief (in date order)</h3>
          {dm.steps.length === 0 ? <Empty pad={16}>No order has changed the demand.</Empty> : (
            <table className="nm-table"><thead><tr><th>Date</th><th>By</th><th className="num">Before</th><th className="num">Dropped</th><th className="num">Additional</th><th className="num">After</th></tr></thead>
              <tbody>{dm.steps.map((s, i) => <tr key={i}><td>{d8(s.date)}</td><td>{s.what}</td><td className="num">{rs(s.base / 100)}</td><td className="num">{s.dropped ? rs(s.dropped / 100) : '—'}</td><td className="num">{s.additional ? rs(s.additional / 100) : '—'}</td><td className="num"><b>{rs(s.after / 100)}</b></td></tr>)}</tbody></table>
          )}
          {(n.exposure || []).length > 0 && <details style={{ marginTop: 12 }}><summary style={{ cursor: 'pointer', fontSize: 12.5, color: C.muted }}>Exposure history ({n.exposure.length})</summary>
            <table className="nm-table" style={{ marginTop: 6 }}><thead><tr><th>From</th><th className="num">Accepted</th><th className="num">Provision</th><th className="num">Estimated</th><th className="num">Contingent</th><th>By</th></tr></thead>
              <tbody>{[...n.exposure].reverse().map((e, i) => <tr key={i}><td>{d8(e.date)}</td><td className="num">{e.accepted === null ? '—' : rs(e.accepted / 100)}</td><td className="num">{e.provision === null ? '—' : rs(e.provision / 100)}</td><td className="num">{e.estimated === null ? '—' : rs(e.estimated / 100)}</td><td className="num">{e.contingent === null ? '—' : rs(e.contingent / 100)}</td><td>{e.by} · {ist(e.at)}</td></tr>)}</tbody></table></details>}
        </section>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, margin: '20px 0 8px' }}>
        <h3 className="nm-h">Payments ({n.payments.length})</h3>
        {can.record_payment && <Btn kind="primary" onClick={() => setPay({ appeal: '' })}>+ Add Payment</Btn>}
      </div>
      {n.payments.length === 0 && <Empty pad={16}>No payment recorded.</Empty>}
      {[...n.payments].sort((a, b) => b.date.localeCompare(a.date) || b.no - a.no).map(p => {
        const adj = (p.adjusted || []).filter(a => !a.reversed);
        const left = p.amount_paise - adj.reduce((s, a) => s + a.amount_paise, 0);
        const ap = n.appeals.find(a => a.id === p.appeal_id);
        return (
          <div key={p.id} className="nm-rec" style={{ opacity: p.reversed ? 0.65 : 1 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4>Payment #{p.no} — {rs(p.amount_paise / 100)} on {d8(p.date)} <span style={{ fontWeight: 400, color: C.muted, fontSize: 12.5 }}>· {(T[p.type] || {}).label}{ap ? ` · appeal #${ap.no}` : ''}</span></h4>
              {p.reversed ? <Pill tone={['#B42318', '#FEF3F2']}>Reversed</Pill> : p.type === 'predeposit' ? <Pill tone={left ? ['#B54708', '#FFFAEB'] : ['#067647', '#ECFDF3']}>{left ? `Not adjusted ${rs(left / 100)}` : 'Fully adjusted'}</Pill> : null}
            </div>
            <div className="nm-sum" style={{ marginTop: 8 }}>
              <KV k="Bank Account" v={p.bank} /><KV k="Challan No." v={p.challan_no} /><KV k="CIN / UTR" v={p.cin_utr} /><KV k="Reference" v={p.reference} /><KV k="Zoho Books ref." v={p.zoho_ref} /><KV k="Recorded" v={`${p.created_by} · ${ist(p.created_at)}`} />
            </div>
            {p.remarks && <div className="nm-sub">Remarks: {p.remarks}</div>}
            {adj.length > 0 && <div style={{ fontSize: 12.5, marginTop: 6 }}>Adjusted: {adj.map(a => `${rs(a.amount_paise / 100)} on ${d8(a.date)}${a.note ? ` (${a.note})` : ''}`).join('; ')}</div>}
            {p.reversed && <div className="ln-err">Reversed by {p.reversed.by} on {ist(p.reversed.at)} — {p.reversed.reason}</div>}
            {!p.reversed && can.record_payment && <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              {p.type === 'predeposit' && left > 0 && <Btn small kind="soft" onClick={() => setAct({ p, kind: 'adjust' })}>Adjust against the demand</Btn>}
              <Btn small kind="ghost" onClick={() => setAct({ p, kind: 'reverse' })}>Reverse</Btn>
            </div>}
            <Attach d={d} docs={docs} loadDocs={loadDocs} link={{ kind: 'payment', id: p.id }} category="d12" choices={[['d12', 'Payment challan / advice']]} onError={setErr} />
          </div>
        );
      })}
      {pay && <PaymentForm d={d} preset={pay} run={run} onClose={() => setPay(null)} />}
      {act && <PayAction d={d} p={act.p} kind={act.kind} run={run} onClose={() => setAct(null)} />}
      {exp && <ExposureForm d={d} run={run} onClose={() => setExp(false)} />}
    </div>
  );
}

