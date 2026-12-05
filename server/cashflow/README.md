# Management Cash Flow

The monthly management cash flow in the user's own format (the workbook "Cashflow Format.xlsx"), and — for the outflow categories built so far — what we planned to pay each month, which bills came, whether payment was initiated on time, what was actually paid, and what still needs action. Every figure opens what is behind it. In the sidebar it sits under **Finance Overview → Management Cash Flow**. The page is `client/src/pages/CashFlow.js`, and its parts are in `client/src/pages/cashflow/` (inflow screens in `cashflow/inflow/`).

The page opens on the **Cashflow Summary**. Tabs:
- **Inflow:** Cashflow Summary, Bank Balances, Client Receivables, Other Inflows (below).
- **Outflow, Phase 1:** Overview, Brokerage Charges, Rent Expense, Electricity Charges (the rest of this file). The outflow rows of the summary follow once the user shares the Outflow format.

## Inflow (the "Cashflow Format" workbook)

Code: `lib/inflow.js` (calculations), `lib/inflowSync.js` (reading Zoho), `lib/inflowImport.js` (Excel import), `lib/inflowConfig.js` (the workbook's accounts and groups), `inflowRoutes.js` (`/api/cashflow/inflow/*`).

| Summary row (sheet "Cashflow Summery") | Where it comes from |
|---|---|
| Bank Balance in Current Accounts / in ESCROW Accounts | Sheet "Bank Balances": its 2 current and 8 escrow accounts, names and order as in the workbook. Each is matched to the Zoho bank account of the same name (else the only one carrying its identifier), or to the account the team chose. Balance = Zoho's balance sheet at the day **before** the opening month (= the opening balance), `show_rows=all` so a real ₹0 is a ₹0. Shown once, in the opening month. An unmatched or unread account is named and its subtotal marked incomplete. |
| Client Receivables, (Inter Company), (Other) | The **Outstanding Amount** of every client of the group, for the invoices dated in that month (the workbook's Q6 / X6 / AE6 … links, made group totals). An invoice stays in its own month until it is paid, so it is counted once. |
| Other Inflows | Lines the team adds (name, amounts per month). The heading row carries no amount while open. |
| Total Inflow | Bank balances (opening month) + the three groups + each other-inflow line — the workbook's `SUM(B2:B12)`, every amount once. It includes opening balances and money still due, not cash received (tooltip on the page). |

**One invoice's seven columns (sheet "Client Receivables"), as at a date** (the page's "Receivables as of"; empty = everything Zoho holds now):

| Column | Rule |
|---|---|
| Invoice Amt. | Zoho total + TDS booked on the invoice (Zoho's total is already net of it) = Basic + GST |
| Basic Amount | Invoice Amt. − GST |
| TDS | TDS on the invoice + TDS withheld on the customer payments applied to it up to the date (each once; Zoho sometimes holds both, e.g. a TDS-only payment after a full payment) |
| Receivable Amount | Invoice Amt. − TDS |
| Payment Received Date / Amount | The payments applied to the invoice up to the date (`/invoices/{id}/payments`). A payment dated before the invoice (an advance) counts from the invoice date. |
| Outstanding Amount | Receivable − payments − credit notes applied up to the date (`/invoices/{id}/creditsapplied`) − write-off (taken on the last payment date). With no date it equals Zoho's balance; any difference is listed. |

Each invoice in a drill-down also shows its **Invoice Category** (first column, before the invoice number; asked for on 1 Dec 2026): Zoho's invoice custom field `cf_invoice_category` (Managed Space, Co-working Space, Internet Charges …), trimmed, taken from the invoice list (no extra call). Invoices read before it was kept get it from the latest list row; the reader lists the whole window once more for that (`invi_<co>.rows_v`).

Example (the brief's): ₹1,18,000 invoice with ₹2,000 TDS, ₹70,000 paid in November → receivable ₹1,16,000, outstanding ₹46,000 at 30 November. Settled in December → zero from the settlement date, both dates in its history; the 30-November view still shows ₹46,000.

**Clients.** A row per Zoho customer and branch (from the invoices), in "Client Receivables" unless the name matches a group company (Neddle And Thread, Dev Accelerator → Inter Company). The team can move a client to another group, correct the names shown (Zoho keeps its own), link more Zoho customers / branches to one client, add a client (from Zoho, or "not in Zoho yet") and keep the hand-kept columns: Agreement Start, End, Lock-in End, Escalation Date, Escalation %, Client Sec. Deposit (kept apart from receipts, in no total). Future months show the Zoho columns empty until Zoho has invoices.

**Branches.** In each of the three tables the clients are grouped by branch: a branch row (click to expand or collapse; "Expand all branches" per table; a client search opens the branches it finds) carries that branch's own totals in every column, and "Total — all branches" at the bottom equals the Cashflow Summary row. Branch figures open that branch's invoices.

**Company.** The whole module reads Zoho organisation **60027116474 (Dev Accelerator Ltd) only** (the user, 30 Nov 2026). Entries kept earlier for another company stay stored but are not read or shown.

**Monthly Billing / Contract Amount / Budgeted Amount** is the first column of every month block (the user moved it there from column D on 30 Nov 2026), and — since 5 Dec 2026 — also a client column before Agreement Start Date: the client's contract amount, **the amount before the Escalation Date**, typed in place or imported, with branch totals and the all-branches total. It covers invoices of the Zoho Invoice Categories Managed Space, Co-working Space and Flexi Desk only (`inflowConfig.DEFAULTS.space_categories`); Internet, Parking and Electricity clients get the agreement dates but no amount.

Each month's Monthly Billing (rules the user chose on 5 Dec 2026; `contractMonth` in `lib/inflow.js`):
- a month's own amount (typed in the cell, or in the client's details; 0 allowed) wins;
- otherwise it is worked out from the contract amount — only the days inside Agreement Start … End count, **pro-rata by days** of the month (start 15-Nov → 16/30 of November; end 10-Mar → 10/31);
- from the Escalation Date the amount rises by Escalation %, and again **every 12 months** after it, each time on the latest amount (**compounding**: ₹1,00,000 → ₹1,05,000 → ₹1,10,250 at 5 %); a month with an escalation inside it is split by days at the old and the new amount; Escalation % without a date is not applied (the tooltip says so).

The worked-out amount shows in grey with its working in the tooltip and in the client's pop-up. Next to it each month shows the **Basic Amount of the Managed Space / Co-working / Flexi Desk invoices** (like for like; clicking it lists those invoices) and the difference. Section totals add both per month; neither is in Total Inflow. Stored as `monthly_by_month` (per month) and `monthly_amount` + the agreement fields on the client row.

**Download client list** (Client Receivables): every client as an Excel sheet in the import's layout — a section per group, Branch Name, Client Name (Zoho's names), the seven hand-kept columns (real dates, Escalation % as a percentage), the client's invoice categories and **Client ID (do not change)**. Filled in and imported back, each row lands on its client by its Client ID (no name matching); rows with nothing filled in are left alone, and a row in its usual section changes no group.

**Import** (Client Receivables → Import from Excel): the populated sheet, found by its headings. A "Monthly Billing …" heading inside a month block (the screen's layout) fills that month; a single Monthly Billing column before the months (the workbook's layout) is the every-month amount. Check first (nothing saved), then import. A row lands on its Zoho customer + branch's row (so importing twice adds nothing); an unmatched row becomes a client "not linked to Zoho", found again by its name and branch. A field changed in the app is never overwritten by an import (reported as kept); a field from an earlier import follows the file.

**Reading Zoho.** `GET /invoices` ignores date filters (checked 30 Nov 2026), so it is read newest first and stops below the opening month: the whole window once a day, otherwise only invoices changed since the last reading. Each invoice: `GET /invoices/{id}`, plus `/payments` when it has payments or TDS withheld, plus `/creditsapplied` when it has credits — again only when it changes in Zoho, or daily while money is due. Invoices gone from the whole list are confirmed (404) before they leave. Older invoices still unpaid (`Status.Unpaid`) are shown as a notice, not in the format. Bank: `GET /bankaccounts` daily, `GET /reports/balancesheet` per date (kept 6 hours).

**Kept per company:** `inflow_<co>` (clients, other inflows, bank mappings, imports — manual, never touched by a refresh), `inv_<co>_<YYYY-MM>`, `invi_<co>`, `istatus_<co>`, `bacc_<co>`, `bal_<co>`, `cust_<co>`, `br_<co>`; settings in `config.inflow` (opening month). Rights: the module tick shows everything; **Plan** adds / edits clients, imports and other inflows; **Configure** maps bank accounts, sets the opening month and refreshes.

## Outflow, Phase 1

Phase 1 covers three outflow categories, each with its own tab: **Brokerage Charges**, **Rent Expense** and **Electricity Charges**, plus the monthly overview. The other outflow categories follow once the user shares the Outflow format.

## Where the figures come from

Zoho Books is only **read**: there is a GET client and nothing else.

| What | Source |
|---|---|
| Bill, payment, vendor and customer lists | The dashboard's central sync: `bills_fy` (and its future bills), `bills_open`, `bills_overdue`, `vendor_payments_fy`, `vendors_all` and `invoices_fy`. These cost no Zoho call here. |
| A bill's lines, payments, credits and TDS | `GET /bills/{id}`, paced at about 50 a minute, and only for bills that may belong to a category. A bill is read again only when Zoho changes its last-modified time, balance, status or total. |
| Category of a bill line | Its expense account. "Office Rent", "Brokerage Charges", "Electricity Expense" or **any account under them** in Zoho's chart of accounts (read daily, active and inactive accounts). Settings → Categories changes the root accounts. |
| Which bills are read in detail | The bill's "Vendor Category" (Landlord, Electricity, Brokrage), the vendor master's category (Rent/Maint. Vendors, Brokers), words in the vendor name (electricity providers), or a vendor that had a bill of the category before. |
| Payment initiation | Records the team enters (date, amount, reference, status), plus **Finance Portal "vendor payment" requests raised against the bill**. A request that is pending or in progress counts as initiated, completed counts as settled, and rejected counts as cancelled. |

A bill with lines of two categories (a landlord bill with rent and an electricity recharge) gives one part per category. Each part carries its share of the bill: its lines with GST over all lines. That share also splits the payments, credits and Zoho's balance. Maintenance and other lines stay out.

## Calculation rules

| Figure | Rule |
|---|---|
| Outstanding before advance adjustment | Net payable (after TDS) − direct payments − credit notes applied. Each deduction is counted once. |
| Final bill outstanding | Outstanding before advance − advances applied to this bill. A payment made **before the bill's date** is an advance. Its cash counts on the day it was paid; applying it (Zoho's apply date) only lowers the bill. |
| Initiated and pending | Initiations not yet settled by a Zoho payment made on or after them, first in first out. Failed or cancelled ones never count. It is at most the final outstanding. |
| Still to initiate | min(scheduled amount not yet paid, final outstanding) − initiated and pending. Without a schedule, the whole net payable is scheduled on the due date (or the bill date). |
| Remaining monthly budget | Finalised budget − cash payments allocated to it (bill payments, advances applied, and advances linked to the line). Negative means exceeded, and it is flagged. |
| Awaiting bill | The whole budget while no bill is linked. Once a bill is linked, only when **more bills are expected**. Otherwise the difference stays visible as "budget not billed (review)". |
| Cash outflow of a month | Payments by their payment date, whatever month they were planned for. Advance money not yet applied counts once, as the advance. |
| Month-end vs current | Month-end shows everything as it stood on the month's last day. Current shows it as it stands today. A November bill paid on 3 December is outstanding at 30 November, "paid after month-end" today, and its cash is December's. It is also one of December's opening dues. |

**Planned payment month of a bill:** the month the team set, else its linked budget line's month, else the due-date month (or the bill month). Earlier bills still unpaid at the start of the month come in as **opening dues** (tagged with the month they were planned for).

**Linking bills to budget lines:**
- A link the team chose is kept, and so is "no budget".
- Otherwise the best fit of the same company and category wins: same vendor, client, branch and month.
- Rent and electricity link only within the bill's own month.
- A brokerage commitment naming the broker or client reaches two months either way.
- A commitment for one bill takes one bill, unless more bills are expected.
- Bills without a link stay visible as "received without a linked budget".

## Manual entries

They are kept per company in `plan_<company>`: budgets with their original figure, links, planned months, client names, meters, instalments, initiations, remarks, advance links and payment advice slips. A refresh from Zoho never touches them, and Zoho records are keyed by Zoho's ids, so nothing is duplicated. Every change goes to the module's activity log (`audit_<YYYY-MM>`).

## Rights (User Settings → Management Cash Flow)

| Right | Allows |
|---|---|
| Module ticked | Seeing the overview, the tabs, the drill-downs and the financial-year grid |
| Plan | Budgets and commitments, Pay On date and amount (instalments), links, planned month, client, meter, remarks, advance links |
| Payments | Initiation records and their status, payment advice slips |
| Configure | Category accounts and rules, refresh from Zoho |

Admins have every right. The module is shown only to admins and to users ticked for it.

## Data and schedule

- **Office PC:** `server/cashflow/data/*.json` and `server/cashflow/files/<sha256>` (slips). Both are git-ignored. The scheduler runs every 30 minutes, starting about 3 minutes after the server starts.
- **Vercel:** Neon `kv_store` keys `cf_*`, and private Blob `cashflow/<sha256>`. `/api/cron/cashflow` runs every 15 minutes (`vercel.json`, Bearer `CRON_SECRET`), each step about 230 s. The first full read of a year takes several steps (about 3,000 bills for DevX at about 50 a minute).

## Tests

`npm run test:cashflow` runs:
- the calculation rules, with the brief's example and the four cases (missing bill, partial payment, advance adjustment, payment settled in a later month);
- the classifier;
- reading Zoho through a stand-in;
- the API;
- the inflow side (`inflow.test.js`, `inflow_api.test.js`): the ₹1,18,000 / ₹2,000 / ₹70,000 / ₹46,000 example, TDS on payments, advances, credit notes, write-offs, groups = summary, bank mapping / real zero / incomplete, other inflows add and move, months past March 2027, reading Zoho, rights, edits kept across refreshes, the Excel import.
