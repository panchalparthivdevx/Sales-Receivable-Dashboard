# Payment Request module

Sidebar: **Payment Request** (after TDS Dashboard). Screens: `client/src/pages/PaymentRequest.js` and `client/src/pages/payreq/`. Server: this folder, mounted at `/api/payment-request` in `server/index.js`.

Tabs: **GSTR-2B Missing Bills**, **Payment Request**, **Advance Payment** (shows "Coming Soon", not built), and **Settings** (Configure right only).

## What it reads and what it writes

| Source | How | Written? |
|---|---|---|
| GSTR-2B Reco results (`recon_<company>_<GSTIN>`, `config`) | read through `lib/g2bSource.js` | never |
| Zoho Books: branches, vendors, purchase orders, bills, vendor payments | read-only calls (`lib/zohoData.js`, through the GSTR-2B module's Zoho reader) | never |
| Central vendor copy (`vendors_all`) | used when the company's sync engine has it, else the module's own 6-hour copy | never |
| Its own records (`pr_*` keys: requests, missing-bill notes, GST checks, settings, audit) | `lib/store.js` — JSON files on the PC (`server/payment-request/data`), Neon online | yes, only these |
| Uploaded files | `lib/files.js` — `server/payment-request/files` on the PC, private Blob online | yes |

No payment is made and nothing is posted in Zoho Books.

## Rights (User Settings → Payment Request)

`pr_procurement` (create requests, upload missing bills, Procurement Remarks) · `pr_level2` (Anurag) · `pr_accounts` (Sameer: TDS, Accounts Remarks, Bill Booked) · `pr_final` (final approval, Accounts Remarks, Bill Booked) · `pr_gst_verify` (record GST checks) · `pr_view_all` · `pr_config`. Admins have every right. Company-wise access is set in the module's Settings.

## Key rules

- **Missing bills:** every GSTR-2B "GSTR-2B only" row of every company and GSTIN, one entry per portal document (`company|GSTIN|P:<lineage>`). When GSTR-2B Reco matches, excludes or drops a document, it moves to history with its files and remarks. Vendor = Zoho vendor with the same GSTIN (never by name). Uploading is enough to lift the block; booking is not required.
- **Paid on a PO** = for each linked bill (not draft or void): (bill total − balance + TDS on the bill) × the PO's share of the bill, plus unused advances linked to the PO. A bill shared by several POs is split by its line items; if the split is unknown, the full amount is counted and the PO is flagged.
- **Available** = outstanding − amounts held by other requests. Pending and returned requests hold their amount. Approved requests hold it until Zoho shows the payment. Drafts, holds, rejected and cancelled requests hold nothing. Amounts are re-checked against Zoho on save, submit and every approval, and once more inside the saving transaction, so two simultaneous requests cannot exceed a PO.
- **Submission** needs every check to pass: approved POs, balance, all missing bills uploaded, GST registration Active (checked within 30 days), and every return filed whose due date has passed. Final approval re-checks the same.
- **Segregation of duties** (on by default, admins included): the creator cannot approve, and one person cannot act at two levels.

## Dependencies still open

1. **No live GST portal connection.** The portal's public search has a CAPTCHA and is not automated. An API needs a licensed GSP subscription (see `lib/gstProvider.js`: env `GST_GSP_PROVIDER`, `GST_GSP_CLIENT_ID`, `GST_GSP_CLIENT_SECRET`). Until then, a person with `pr_gst_verify` checks the portal and records the result with a screenshot or PDF. A vendor is never marked compliant without such a record.
2. **Final approver's name** is a setting ("Final Accounts Approver" until confirmed).
3. **Project** comes from the PO's *Project_Details* field (`cf_project_test`). POs without it appear under "Not tagged to a project".

## Tests

`npm run test:payment-request`: calculations, the whole workflow over HTTP with a fake Zoho and temporary stores, concurrency, rights, audit, isolation from GSTR-2B Reco, and ESLint over the screens. The tests never touch the real data folders.
