import React, { useEffect, useState } from 'react';
import { S, Btn } from './ui';
import { Hero, Pills, Panel } from './ui2';
import TdsWorkings from './TdsWorkings';
import TdsChallans from './TdsChallans';

// TDS tab: three sections — TDS Reports, Workings (TdsWorkings.js: the transaction-wise working read from Zoho Books) and Returns and
// Challans (TdsChallans.js: challans paid against the working's transactions). The tab shows only the Company, Registration, Financial
// year, Owner, Approver, Status and Flags filters (Compliance2.js). The earlier section-wise challan screens are kept in
// TdsLegacyRegister.js (not shown).

const SUBS = [['reports', 'TDS Reports'], ['workings', 'Workings'], ['returns', 'Returns and Challans']];
const readSub = () => { try { const v = sessionStorage.getItem('c2_tds_sub'); return SUBS.some(s => s[0] === v) ? v : 'workings'; } catch (_) { return 'workings'; } };

export default function TdsTab(props) {
  const [sub, setSub] = useState(readSub);
  useEffect(() => { try { sessionStorage.setItem('c2_tds_sub', sub); } catch (_) { /* optional */ } }, [sub]);
  return (
    <div>
      <Hero eyebrow="TDS" title="TDS" sub="Workings read from Zoho Books, returns and challans, and TDS reports — for each company and financial year." tag="ITNS 281 / 281N" tagSub="Liability month ≠ payment month" />
      <Pills items={SUBS} value={sub} onChange={setSub} label="TDS sections" />
      {sub === 'workings' && <TdsWorkings {...props} />}
      {sub === 'returns' && <TdsChallans {...props} onGotoWorkings={() => setSub('workings')} />}
      {sub === 'reports' && <Panel title="TDS Reports" note="The TDS liability vs deposit reconciliation already in Reports stays available meanwhile.">
        <p style={{ ...S.muted, marginTop: 0 }}>The TDS reports will be added here.</p>
        <Btn kind="ghost" onClick={() => props.onGotoReport('tdsliab')}>Open the TDS liability vs deposits report ↗</Btn>
      </Panel>}
    </div>
  );
}
