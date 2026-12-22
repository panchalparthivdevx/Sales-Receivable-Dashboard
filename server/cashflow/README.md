# Management Cash Flow

The monthly management cash flow in the user's own format (the workbook "Cashflow Format.xlsx"), and — for the outflow categories built so far — what we planned to pay each month, which bills came, whether payment was initiated on time, what was actually paid, and what still needs action. Every figure opens what is behind it. In the sidebar it sits under **Finance Overview → Management Cash Flow**. The page is `client/src/pages/CashFlow.js`, and its parts are in `client/src/pages/cashflow/` (inflow screens in `cashflow/inflow/`).

The page opens on the **Cashflow Summary** (its own tab, before the groups — below). Tabs:
- **Cashflow Summary** — the user's "Cashflow Summery.xlsx" (since 21 Dec 2026).
- **Inflow:** Bank Balances, Client Receivables, Other Inflows (below).
- **Outflow, Phase 1:** Overview, Brokerage Charges, Rent Expense (the Client Receivables layout since 14 Dec 2026 — below), Recurring Expense, Electricity Charges (the same layout since 18 Dec 2026 — below; the rest of this file still drives the Overview and Brokerage), Recurring AMC Expense.

## Cashflow Summary — the user's "Cashflow Summery.xlsx" (since 21 Dec 2026)

Code: `lib/summary.js` (rows and the pure builder), `summaryRoutes.js` (`/api/cashflow/summary/*`), client `cashflow/SummaryTab.js`. It replaced the old inflow-only summary (`inflow/InflowSummary.js`, deleted). The format workbook itself stays out of git (company layout; the repo is public).

**Layout.** One block per month (the page's Opening month … Up to, 12 months by default), each with five columns: **Budget Amt. (A)**, **Actual Amt. (B)**, **Paid Amount (C)**, **Bal. Amt. (A) − (C)**, **Bal. Amt. (B) − (C)**. Rows in the format's order: 5 inflow rows, then 20 outflow rows, then Total Inflow, Total Outflow and Net (Total Inflow − Total Outflow) — the three totals are ours, the format has none. Filters: **Branch** and **Select Period** (all months / Month / Quarter / Half Year — FY quarters Apr–Jun … Jan–Mar, halves Apr–Sep and Oct–Mar). A chosen month shows that block; a quarter or half year shows its months plus a **Total** block (amounts added up; a bank row shows the opening of the first month, not a sum).

| Row | Actual (B) / Paid (C) |
|---|---|
| Bank Balance in Current Accounts / in ESCROW Accounts | The Bank Balances tab's subtotal for each month begun: Zoho's balance sheet at the last day of the month before (`bankFor`, cached 6 h). C = 0 and **both** balance columns = the bank balance (the format's remark). Months not begun are blank; a month with an unread account is marked incomplete. All branches only. |
| Client Receivables, (Inter Company), (Other) | The Client Receivables tab, per month: B = invoices less TDS, credit notes and write-offs; C = received; so (B) − (C) = the tab's Outstanding. |
| Rent, Electricity, Brokerage Charges, Recurring Expenses, Recurring AMC Payables | Their tabs (`rentRoutes.js` `view(register, …)`), bills dated in the month: B = bills less TDS less vendor credits, C = paid; (B) − (C) = the tab's Outstanding. Rent includes the CAM table; Brokerage is by bill date (register `brokerage` in `lib/rent.js`, view only). |
| Other Inflows lines | Shown under the inflow rows: B = the line's amount on the Other Inflows tab; C typed here. |
| Salary & Wages … Security Deposit Payable to Developer (no tab yet) | Blank — Budget only. The label says which tab is not built yet. |
| "+ Add Outflow" lines | The team's own lines: A, B and C typed. Rename or remove (kept, marked deleted). |

**Budget (A)** is typed on every row, for the whole company only (with a branch chosen the Budget columns, bank rows and typed lines are blank, and a note says why). A changed amount keeps the earlier ones: the cell shows "was ₹X · changed dd-Mon-yy" and the editor lists every amount with who and when (the last 10). Only the columns a row allows can be typed (`typedOf`); the server refuses the rest and names the tab the figure comes from. Store: `csum_<co>` = `{ cells: { row → { month → { a|b|c → { amount, by, at, earlier[] } } } }, rows: { id → { name, created_by, created_at, deleted? } } }`. Audit: `summary_amount_changed`, `summary_line_added / _renamed / _removed`. Typing needs the Plan right.

**Notices** under the table: unpaid invoices / bills dated before the first month (not in this format), documents whose figure differs from Zoho's balance, bank months not fully read.

**Routes:** `GET /summary/view` (company, from, to, as_of, branch, no_fetch=1 to skip the bank read) · `PUT /summary/cells` {row, month, field a|b|c, amount; '' clears; "1,20,000" accepted} · `POST /summary/rows` · `PUT /summary/rows/:id` · `DELETE /summary/rows/:id`.

## Inflow (the "Cashflow Format" workbook)

Code: `lib/inflow.js` (calculations), `lib/inflowSync.js` (reading Zoho), `lib/inflowImport.js` (Excel import), `lib/inflowConfig.js` (the workbook's accounts and groups), `inflowRoutes.js` (`/api/cashflow/inflow/*`).

The table below describes the figures of the first inflow summary (before 21 Dec 2026); the rows' sources are unchanged in the new Cashflow Summary above.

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

**Clients.** A row per Zoho customer and branch (from the invoices), in "Client Receivables" unless the name matches a group company (Neddle And Thread, Dev Accelerator → Inter Company). The team can move a client to another group, correct the names shown (Zoho keeps its own), link more Zoho customers / branches to one client, add a client (from Zoho, or "not in Zoho yet") and keep the hand-kept item lines below (the Client Sec. Deposit is kept apart from receipts, in no total). Future months show the Zoho columns empty until Zoho has invoices.

**Branches.** In each of the three tables the clients are grouped by branch: a branch row (click to expand or collapse; "Expand all branches" per table; a client search opens the branches it finds) carries that branch's own totals in every column, and "Total — all branches" at the bottom equals the Cashflow Summary row. Branch figures open that branch's invoices.

**Company.** The whole module reads Zoho organisation **60027116474 (Dev Accelerator Ltd) only** (the user, 30 Nov 2026). Entries kept earlier for another company stay stored but are not read or shown.

**Item lines (contracts) — since 10 Dec 2026** (`lib/contracts.js`; replacing the invoice-category rule of 5 Dec). A client has one line per **Zoho item** it is billed for (an invoice can carry several, e.g. "Managed office Space" and "Facility Management Services"). Each line has the hand-kept columns, in the table's order: **Monthly Billing/ Contract Amount/ Budgeted Amount**, **Item Name**, Agreement Start Date, Agreement End Date, Lock-in End Date, Escalation Date, Escalation %, Client Sec. Deposit. A one-line client shows its line on the client row; a client with 2+ lines shows "N items" there (amounts added up) and a row per item under it. Every value is changed in place (click it — or in the client's details, "Item lines").

**Changes from a date.** A line keeps its terms as versions: the first terms (from the beginning) and changes, each from a date, holding only the fields they change (so a change carries forward). Changing a value that already had one needs the **effective date** (nothing is preselected — the user, 10 Dec 2026) or "**Correction**" (the first value is replaced; later dated changes stay); a first entry needs no date. Months before the date keep the earlier terms; a month with the change inside it is split by days. The column shows the value in force today and any coming change ("from 01-Jan-27: ₹80,000"); a dated change can be taken back in the client's details. History keeps each change with its effective date.

**Each month's Monthly Billing** of a line (`contractMonth`): a month's own amount (typed in its cell; 0 allowed) wins; otherwise the amount in force on each day of the month, inside that day's agreement period, **pro-rata by days** (start 15-Nov → 16/30 of November). The amount in force starts as the first Monthly Billing (the amount **before** the Escalation Date), rises by Escalation % on the Escalation Date and every **12 months** after it on the latest amount (**compounding**: ₹1,00,000 → ₹1,05,000 → ₹1,10,250 at 5 %), and is replaced by a Monthly Billing changed from a date (the amount in force from that day; later escalations apply to it; an escalation on that same day counts as included). Escalation % without a date is not applied (the tooltip says so). **Agreement Start / End Date entered "from" a date** (23 Dec 2026): on a day with no start (or end) date in force, the next one entered on the line applies — so "Agreement Start 01-Dec-26 from 01-Dec-26" bills nothing before December, exactly as if entered from the beginning (before, the days before such a change had no start date and were billed: EDME, Kashvi Soni, LINKMD). A start or end date in force is kept (a renewal with a new start keeps the earlier period); an end date cleared later bills again. Same for Rent, Electricity and Recurring lines. The client's Monthly Billing = its lines added up. The working shows in the tooltip and in the client's pop-up (per item).

**Difference (16 Dec 2026, replacing "Basic Amount — contracted items").** Next to Monthly Billing each month shows **"Difference — Monthly Billing less Basic Amount"**: the month's Monthly Billing less its Basic Amount (the month's first column less its third, as the user asked; a blank counts as 0, so a month with Basic Amount but no Monthly Billing shows minus the Basic Amount; empty when the month has neither). Negative (billed more than Monthly Billing) in red. Branch and section totals = total Monthly Billing less total Basic Amount. On an item's own row (a client with 2+ lines), which has no Basic Amount column, the Basic Amount is that item's invoice lines (before tax; by Zoho item id, a line kept by name only matches by name). The tooltip shows the working; on a branch or section total a click shows the invoices. The client's month pop-up shows the same Difference for the client and per item. Items without a contract (e.g. electricity re-billing) count in the client row's Basic Amount, so the client row's Difference includes them. Neither column is in Total Inflow.

**Comments on a Difference (19 Dec 2026).** A click on a client row's or an item row's Difference opens its comment box: the working, the comment (up to 500 characters), who wrote it and when, earlier comments, and "Show the invoices". **Plan** adds, changes or removes it; everyone who sees the module reads it. It shows below the Difference amount (three lines; the whole text on hover, in the box and in the client's month pop-up). Stored per month on the client row (`inflow_<co>.clients[id].diff_notes["YYYY-MM"] = { text, by, at, earlier }`) or, for an item row, on its item line (`contracts[].diff_notes`); the comment it replaces is kept under `earlier` (last 5) and every change goes to the client's history and the activity log. A Zoho refresh and the client list import leave comments alone. Route: `PUT /api/cashflow/inflow/clients/:id/diff-notes` `{ company, month, contract?, text }` (empty text removes it). Branch and section totals have no comments.

Stored on the client row as `contracts: [{ id, item_id, item_name, versions: [{ from: '' | date, fields, src, at, by, via }], by_month, src_by_month }]`. A row kept before 10 Dec 2026 (terms on the row itself) reads as one line without an item (`c0`) and is moved onto `contracts` when it is next saved. Routes: `GET /inflow/items` (Zoho items, the client's own first), `POST /inflow/clients/:id/contracts`, `PUT …/contracts/:cid` (`fields` + `from` or `correction`, `item_id`/`item_name`, `by_month`), `DELETE …/contracts/:cid`, `DELETE …/contracts/:cid/versions/:from`; the client's own `PUT` still takes the fields for a one-line client.

**Download client list** (Client Receivables): one row per **client × item** in the import's layout — a section per group; Branch Name, Client Name (Zoho's names), Monthly Billing, **Item Name**, the dates, Escalation % (a percentage), Client Sec. Deposit, **Effective From** (the date the terms shown took effect; blank = from the beginning), the last invoiced amount of the item, **Client ID** and **Item ID** (do not change). Rows: each line the client has (terms in force today), each other item on its invoices (blank), or one blank row.

**Import** (Client Receivables → Import from Excel): the client list or the populated sheet, found by its headings. A row lands on its client (Client ID; else Zoho customer + branch by name) and its item (Item ID while the Item Name still names it; else the Item Name among Zoho's items — a row copied with only the name changed adds that item); a row with nothing filled in is left alone; a section the same as the client's group changes no group. **Effective From** blank = the row's values are the first terms; a date = the changed values apply from that date. A value changed in the app is never overwritten (reported as kept); one from an earlier import follows the file. Check first (nothing saved), then import. A "Monthly Billing …" heading inside a month block (the screen's layout) fills that month's own amount.

**Reading Zoho.** `GET /invoices` ignores date filters (checked 30 Nov 2026), so it is read newest first and stops below the opening month: the whole window once a day, otherwise only invoices changed since the last reading. Each invoice: `GET /invoices/{id}` (amounts, category and its line items — Zoho item id, name, line amount), plus `/payments` when it has payments or TDS withheld, plus `/creditsapplied` when it has credits — again only when it changes in Zoho, or daily while money is due. Invoices gone from the whole list are confirmed (404) before they leave. Invoices read before line items were kept (10 Dec 2026) are read once more, the detail only (payments kept). Older invoices still unpaid (`Status.Unpaid`) are shown as a notice, not in the format. Zoho items: `GET /items` daily (`items_<co>`). Bank: `GET /bankaccounts` daily, `GET /reports/balancesheet` per date (kept 6 hours).

**Kept per company:** `inflow_<co>` (clients, other inflows, bank mappings, imports — manual, never touched by a refresh), `inv_<co>_<YYYY-MM>`, `invi_<co>`, `istatus_<co>`, `bacc_<co>`, `bal_<co>`, `cust_<co>`, `br_<co>`, `items_<co>`; settings in `config.inflow` (opening month). Rights: the module tick shows everything; **Plan** adds / edits clients, imports and other inflows; **Configure** maps bank accounts, sets the opening month and refreshes.

## Rent Expense — the Client Receivables layout (since 14 Dec 2026)

The **Rent Expense** tab was rebuilt in the Client Receivables layout at the user's request and **replaces** the Phase 1 rent tab (its budgets, initiations and stored entries are kept, no longer shown on that tab; the Overview still counts rent). Code: `lib/rent.js` (engine), `lib/rentList.js` (owner list download / import), `rentRoutes.js` (`/api/cashflow/rent/*`), client `cashflow/RentTab.js`. It reads no Zoho of its own: the bills are the ones the outflow reading keeps (`bd_<co>_<YYYY-MM>`), the chart of accounts `coa_<co>`.

- **Two tables, never mixed:** **Rent** (bill lines on the "Office Rent" account tree — Settings → Categories) first, **Maintenance (CAM)** ("Property Maintenance" tree) below.
- **Branch → Office No. → Owner.** A line = kind × owner (Zoho vendor) × branch × office. An office with several owners has an **office total** row; every branch a **branch total** row (collapsed by default, "Expand all branches"); "Total — all branches" at the bottom. An owner leasing several offices has a line under each office (never combined).
- **Office number**: from the bill line ("BINORI B SQUARE III Office No. 1001"), else the owner's name ("… (1001)", "… 206 & 207", "(SURAT 301 & 302)"); a line without one takes the owner's only office named on their other lines (KUNAL … (404 & 405) billing "405" → 405). Floors ("11th"), years and 5-digit numbers are never office numbers. Else **"Office not stated"** until the team sets it (click the office cell, or "Office No." in the owner list) — kept as `office_label`, Zoho unchanged. Checked 14 Dec on the PC's bills: Rent 233 lines, 30 branches, 122 offices, 45 with several owners; CAM 37 lines; ~100 lines without an office number (whole-floor landlords, co-owner groups at Notus / Ishan / The First C 2nd Floor).
- **Branch of a line**: the bill's branch in Zoho, unless the team moves the line (a click on the branch, "Move to another branch" in the owner pop-up, or Branch Name changed in the owner list — e.g. office 317 billed under "Support Branch" but at Binori, the user, 14 Dec 2026). Kept as `branch_label` (one of the branches of the bills; Zoho's own branch clears it); the line's id keeps the branch as read, so its terms, history and bills stay with it; tagged "moved" (Zoho's branch in the tooltip). Correcting the branch on the bills in Zoho moves it too.
- **One bill, several parts**: each (kind, office) gets its share — its lines with their GST over all lines — which also splits the bill's TDS (line TDS, else by Basic), payments, vendor credits and Zoho's balance; the shares add up to the bill.
- **Per month** (the bill's date): Monthly Rent / CAM (the line's terms — the same `lib/contracts.js` dated changes, pro-rata and compounding escalation as Client Receivables — or a month's own amount typed in its cell), Basic Amount, Bill Amt. (Basic + GST), TDS, Payable Amount (Zoho's net), Payment Date, Payment Amount, Outstanding **as of** the "Payables as of" date. A payment made before the bill's date (an advance) counts from the day Zoho applied it. Any bill whose outstanding differs from Zoho's balance is listed; bills dated before the opening month still unpaid are a notice (Rent / CAM), not in the months.
- **Difference — Monthly Rent (CAM) less Basic Amount** (asked 22 Dec 2026): each month's second column, client-side in `RentTab.js` with the same `diffOf` as Client Receivables — the month's amount less the bills' Basic Amount; red when the bills are more; a month with an amount and no bill shows the whole amount, a bill with no amount minus its Basic Amount; branch, office and total rows take their own totals (not a sum of rounded cells). Hover shows the working, a click the bills. No comments on it (Client Receivables has them).
- **Terms of a line** (Monthly amount, Agreement Start / End, Lock-in End, Escalation Date / %, Security Deposit): click to change — a value that already had one needs its **effective date** or "Correction", a first entry does not; a dated change can be taken back in the owner pop-up. Stored per line in `rent_<co>.rows[id].contract`; the line id is a hash of kind × owner × branch × office as read (`r` + 18 hex).
- **Owner pop-up** (click the owner): how many offices they lease, each line (branch, office, Rent / CAM) with its monthly amount and its **outstanding on every bill read** (also before the opening month), totals per kind, the terms and their changes.
- **Download owner list / Import from Excel**: one sheet "Rent Expense" — a "Rent" section then a "Maintenance (CAM)" section; Branch Name, Office No., Owner, the terms, Effective From (blank = from the beginning), the last billed amount, **Row ID (do not change)**. A row lands on its line by Row ID (else kind + branch + owner + office); an Office No. typed there becomes the line's office number; untouched rows change nothing; values changed in the app are never overwritten (reported as kept).
- Rights: the module tick sees everything and downloads the list; **Plan** changes terms, office numbers, a month's amount, and imports.

## Electricity Charges — the same layout, in the user's format (since 18 Dec 2026)

The **Electricity Charges** tab follows the user's Excel format and **replaces** the Phase 1 electricity tab (its budgets, initiations and stored entries are kept, no longer shown on that tab; the Overview still counts electricity). Same code as Rent Expense with `register: 'electricity'`: `lib/rent.js` (`buildRent`, `partsOf(…, { offices: false })`, `metersOf`), `lib/rentList.js` (`elecWorkbook`, `parseList(…, { register })`, `applyList(…, { fields, offices })`), `rentRoutes.js` (`SPECS.electricity` → `/api/cashflow/elec/*`), client `cashflow/ElectricityTab.js`. Entries live in `elec_<co>` (never in `rent_<co>`).

- **One table, Branch → Vendor:** a line per vendor per branch (never per office or meter). Bill lines on the "Electricity Expense" account tree (Settings → Categories), also on a landlord's bill — the electricity share of that bill only.
- **Meters:** the meter / consumer numbers read from the bill lines ("CONSUMER NO.-4000857", or a bare 9–12 digit number such as "15127003589") show under the vendor; GIFT Power's two Gift City meters are one line. Most vendors carry their connection in the vendor name instead.
- **Fixed columns:** Branch Name, Vendor Name, **Monthly Billing/ Contract Amount/ Budgeted Amount** — the only hand-kept field (first entry, a change from a date, or a correction; taken back in the vendor pop-up). Other contract fields and office numbers are refused here.
- **Per month:** **(A)** the monthly amount (or a month's own amount typed in its cell), **Difference Amount (C) = (A) − (B)** (blank counts as 0; empty when neither; red when negative), **Basic Amount (B)**, **GST**, **Bill Amount** (B + GST), **Payment Processed Date**, **Payment Processed Amount** and **Outstanding Amount** as of the "Payables as of" date (Zoho's net less payments and credits — a bill with TDS shows "after TDS" under it). Branch and grand totals; bills before the opening month still unpaid are a notice.
- **Vendor pop-up** (click the vendor): its branches, meters, monthly amount and outstanding on every bill read; **Download vendor list / Import from Excel**: sheet "Electricity Charges" — Branch Name, Vendor Name, Meter / Consumer No., the monthly amount, Effective From, last billed, Row ID; only the amount, Effective From and a changed Branch Name are taken back.
- Checked 18 Dec 2026 on a copy of the PC's bills (from Nov-26): 32 vendor lines in 20 branches; 2 lines with two meters (GIFT Power at Gift City, Maharashtra State Electricity at MCCIA 6th Floor); 37 earlier bills still unpaid.

## Recurring Expense and Recurring AMC Expense — the same layout (since 21 Dec 2026)

Two more tabs in the user's format: Electricity's columns with **Vendor Category** in front (Vendor Category, Branch Name, Vendor Name, the monthly amount; per month (A), Difference (C) = (A) − (B), Basic Amount (B), GST, Bill Amount, Payment Processed Date / Amount, Outstanding Amount). **Recurring Expense** sits between Rent Expense and Electricity Charges, **Recurring AMC Expense** after Electricity Charges (`CATEGORY_ORDER`). Both are categories like the others (so the Overview counts them and their bills are read) and registers like Electricity: `REGISTERS.recurring / .amc` in `lib/rent.js`, `SPECS.recurring` (`/api/cashflow/recur/*`, entries in `recur_<co>`) and `SPECS.amc` (`/api/cashflow/amc/*`, `amc_<co>`) in `rentRoutes.js`, `vendorWorkbook` in `lib/rentList.js`, client `ElectricityTab.js` with `register="recurring" | "amc"`.

- **Which lines (the user's choices, 21 Dec 2026):** *Recurring* = lines booked to Housekeeping Service, Housekeeping Material Expense, Security Services, Internet Connect. Charges, Tea_Coffee & Milk Expense, Tea & Coffee Machine Maint. Charges, Vending Machine Exp, Office Parking Expense, or any account under them (the Recurring Exps. Report's heads, electricity apart). Zoho's "Recurring" Vendor Category was **not** used to pick lines: it also covers Torrent Power / GIFT Power electricity and some landlords. *AMC* = lines booked to "Repairs and Maintenance Expense (AMC)" or "AMC Contract Charges", **plus** every line of a bill tagged "AMC (Annual Main. Contract)" in Zoho whose account belongs to no tab (Daikin's AMC bills are booked to the general Repairs account) — such a line is marked "AMC tag in Zoho". A line on another tab's account (Rent, CAM, Electricity, Recurring) always stays in that tab, so nothing is counted twice; untagged one-off repairs stay out. The tag rule is `claim_bill_vendor_categories` (Settings → Categories), applied the same way by the reading (`lib/sync.js`), the Overview (`lib/engine.js`) and the tab (`claimOf`, `takenAccounts` in `lib/classify.js`).
- **Vendor Category** (first column; also a filter): the vendor master's category in Zoho (e.g. "Recurring Vendors"), else the line's latest bill's own Vendor Category. Both come from the synced lists — the reading keeps them in its index (`bdi_<co>.vc` per bill, `.vm` per vendor; no Zoho call) and `loadBills` hands them on as `b.vc` / `b.vm`.
- **Expense heads** under the vendor's name: the root accounts its lines are booked to ("Housekeeping Service, Security Services") — a branch sub-account shows as its head.
- **Reading:** bills are read in detail when their Vendor Category is Recurring / AMC / "Maintanance Vendor", the vendor master's is "Recurring Vendors" / "Repairs & Maint. Vendors", the vendor's name has a hint (housekeeping, security, broadband, Daikin, Carrier, pest control …), or the vendor had a bill of the category before. Checked 21 Dec 2026 against Zoho's account ledgers (P&L cache): every bill booked to these accounts since 1 Oct 2026 (860 recurring and 16 AMC ledger entries) is caught by these rules. A read-only rehearsal on a copy of the PC store (November–December bills, 607 read in 12 minutes) matched the ledgers bill for bill and rupee for rupee on every head for both months; the only difference was one bill entered in Zoho after the ledger was cached. Turning the categories on reads the matching bills in detail once — on the PC 6,460 candidates, about 240 per scheduler step every 30 minutes, so the first reading took the evening of 21 Dec 2026 (from the 16:44 server restart; 1,592 left at 19:53); online a few hours of the 15-minute runs. After that only changed bills.
- **Vendor list** (Download vendor list / Import from Excel): sheet "Recurring Expense" / "Recurring AMC Expense" — Vendor Category, Branch Name, Vendor Name, Expense heads, the monthly amount, Effective From, last billed, Row ID; only the amount, Effective From and a changed Branch Name are taken back. Another tab's vendor list (same columns) is refused, not matched by vendor and branch.

## Outflow, Phase 1

Phase 1 covers the outflow categories, each with its own tab: **Brokerage Charges**, **Rent Expense**, **Recurring Expense**, **Electricity Charges** and **Recurring AMC Expense**, plus the monthly overview. The other outflow categories follow once the user shares the Outflow format. (Since 14 Dec 2026 the Rent Expense tab, since 18 Dec 2026 the Electricity Charges tab and since 21 Dec 2026 the two recurring tabs show the layout above; the rules below still drive the Overview and the Brokerage tab.)

## Where the figures come from

Zoho Books is only **read**: there is a GET client and nothing else.

| What | Source |
|---|---|
| Bill, payment, vendor and customer lists | The dashboard's central sync: `bills_fy` (and its future bills), `bills_open`, `bills_overdue`, `vendor_payments_fy`, `vendors_all` and `invoices_fy`. These cost no Zoho call here. |
| Bills changed since the last reading (18 Dec 2026) | `GET /bills` newest change first (`sort_column=last_modified_time`), back to 15 minutes before the newest change seen last time — usually one call per reading; the first reading goes back 7 days before the central list was made (at most 25 pages). These rows are laid over the central list (a newer copy wins). Why: the central list is refreshed only a few times a day on the PC and **once a day online (8 AM IST), whose recheck run can outlast Vercel's 300 s** — online, bills paid on 16 Dec still showed as outstanding on 17 Dec. A bill is read again only when Zoho changed it after the copy read here (`idx.lmt`, its change time), so the central list's older copy does not make it read again; and a bill read here after the central list was made is not taken for deleted while that list lacks it. Status: `changes_read_at`, `changes_found`. Rehearsed live 18 Dec 2026 on a copy in the online state: one reading (20 s, 17 calls) found the 986 bills changed since 13 Dec, read 12, and Savitri Leasing's four bills became paid; the next reading read none. |
| A bill's lines, payments, credits and TDS | `GET /bills/{id}`, paced at about 50 a minute, and only for bills that may belong to a category. A bill is read again only when Zoho changes its last-modified time, balance, status or total. |
| Category of a bill line | Its expense account. "Office Rent", "Brokerage Charges", "Electricity Expense", the recurring heads, the AMC accounts or **any account under them** in Zoho's chart of accounts (read daily, active and inactive accounts). Settings → Categories changes the root accounts. A bill tagged "AMC (Annual Main. Contract)" also brings its lines booked outside every tab into AMC (since 21 Dec 2026). |
| Which bills are read in detail | The bill's "Vendor Category" (Landlord, Electricity, Brokrage, Recurring, AMC, Maintanance Vendor), the vendor master's category (Rent/Maint. Vendors, Brokers, Recurring Vendors, Repairs & Maint. Vendors), words in the vendor name, or a vendor that had a bill of the category before. |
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
- the inflow side (`inflow.test.js`, `inflow_api.test.js`): the ₹1,18,000 / ₹2,000 / ₹70,000 / ₹46,000 example, TDS on payments, advances, credit notes, write-offs, groups = summary, bank mapping / real zero / incomplete, other inflows add and move, months past March 2027, reading Zoho (line items read once more without payment calls), rights, edits kept across refreshes, item lines (changes from a date, corrections, the amount in force escalating, like for like per item), the client list download and the Excel import with Effective From;
- Rent Expense (`rent.test.js`) and Electricity Charges (`elec.test.js`): office numbers vs a line per vendor per branch, meter numbers, the bill shares (GST, TDS, payments), the monthly amount and a month's own amount, rights, the two stores kept apart, the owner / vendor list download → fill → import.
- Recurring Expense and Recurring AMC Expense (`recur.test.js`): the tab order, lines by account, the AMC tag taking only lines booked outside every tab, Vendor Category (master, else the latest bill's) and expense heads, the reading's index of tags (no Zoho call, a removed tag), the Overview's split of a tagged bill, rights and stores, the vendor list round trip and another tab's list refused.
- the Cashflow Summary (`summary.test.js`): the format's rows in order, bank rows (all branches only, C = 0, both balances = the balance, a month not fully read), receivables and the registers = each tab's Outstanding (Rent with CAM), no-tab rows Budget only, Other Inflows and added lines, totals and net, one branch (no Budget), Budget history, columns that cannot be typed, rights, add / rename / remove lines, the audit.
