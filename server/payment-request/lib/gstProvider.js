/**
 * Payment Request — where live GST verification would plug in. NOT CONNECTED.
 *
 * GSTN gives API access only through licensed GST Suvidha Providers (GSPs). Their "public" taxpayer APIs (search a GSTIN,
 * track a taxpayer's return filing) do not need the vendor's OTP, but they do need a GSP subscription and API keys, which the
 * dashboard does not have (no GSP is set up for GSTR-2B Reco either — server/gstr2b/DESIGN.md §4.3). The GST portal's own
 * "Search Taxpayer" page is protected by a CAPTCHA, which this module does not try to get around.
 *
 * To connect a provider later: choose a GSP, put its keys in the environment (Vercel project settings — never in the code or
 * the repository, which is public), and implement the two functions below so they return the same shapes as a manual record
 * (see lib/gstCheck.js cleanRegistration / cleanReturns). Until then every check is the manual, evidence-backed record.
 */

'use strict';

const REQUIRED_ENV = ['GST_GSP_PROVIDER', 'GST_GSP_CLIENT_ID', 'GST_GSP_CLIENT_SECRET'];

const available = () => false;

function describe() {
  return {
    connected: false,
    text: 'Live GST portal verification is not connected: it needs a licensed GST Suvidha Provider (GSP) subscription with API keys. Until then, GST checks are recorded manually with evidence.',
    needs: ['A GSP subscription that includes the taxpayer search and return-filing-status APIs', `Keys in the Vercel environment: ${REQUIRED_ENV.join(', ')}`, 'A go-ahead to build the connection'],
  };
}

async function lookupRegistration() { throw Object.assign(new Error(describe().text), { status: 501 }); }
async function filingHistory() { throw Object.assign(new Error(describe().text), { status: 501 }); }

module.exports = { available, describe, lookupRegistration, filingHistory, REQUIRED_ENV };
