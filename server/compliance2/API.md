# Compliance Vr.2.0 — API contract

**Base path:** `/api/compliance2`.

**Login:** every route needs the dashboard login (`Authorization: Bearer <JWT>`), except `GET /dl/:token`.

**Space:** `?space=live|demo` or the header `X-C2-Space` (default `live`). The header `X-C2-Persona: maker|checker|filer|verifier|approver|auditor`
is honoured in the demo space only.

**Request bodies** are JSON unless stated.

**Errors** come back as `{ error, errors?, warnings?, missing?, current_rev?, preview? }` with these codes:

| Code | Meaning |
|---|---|
| 400 | Invalid input. |
| 401 | Not logged in. |
| 403 | Not allowed: a missing right, separation of duties, or an auditor. |
| 404 | Not found, including records outside the user's entity scope. |
| 409 | Stale update, conflict or duplicate. |
| 413 / 415 / 422 | File too large / file type refused / malware detected. |
| 503 | Encryption key missing. |

**Rights:** "view" means the module is ticked; the others are the ticks under it.

**Lists:** list filters are comma-separated: `fy`, `entity_ids`, `registration_ids`, `states`, `months` (YYYY-MM), `quarters`,
`categories`, `owners`, `checkers`, `priorities`, `statuses`, `flags` (`overdue`, `due_soon`, `review`,
`evidence_missing`, `no_due_date`, `missing_rule`, `filed_late`, `rule_unverified`, `document_flags`, `open`), `rule_ids`,
`natures`, `search`, `due_from`, `due_to`, `internal=include|exclude|only`, `revisions=include|exclude`.

## Meta and masters

| Method and path | Right | Purpose |
|---|---|---|
| GET `/meta` | view | Your identity and rights, the space, the demo snapshot, financial years with tasks, storage / scanner status, and constants. |
| GET `/users` | view | Users who have the module (for assignments). |
| GET `/org` | view | Masters you may see (DINs are masked). |
| POST `/org/:kind` | entity / registration: any module user except auditors (since 3 Dec 2026); establishment / person: master | Create an `entity`, `registration`, `establishment` or `person`. Only an unscoped user may create an entity. |
| PUT `/org/:kind/:id` | same as POST | Update. The body carries `rev`; returns 409 if stale. A registration's saved places of business (`apob`) can be corrected, not removed (400); `apob` not sent = kept; a saved certificate can be replaced, not removed. |
| POST `/org/registration-file`, POST `/org/pt` | any module user except auditors | Registration certificate / letter upload; Professional Tax (PTRC + PTEC). |
| DELETE (any path) | — | Always 403 "Deleting is not allowed" for every user, administrators included; the attempt is audited (`delete_refused`). Nothing is deleted in this module. |
| POST `/org/:kind/:id/approve` | approve | Approve an entity or registration. PAN and CIN / LLPIN are required. |

## Rules, extensions, applicability

| Method and path | Right | Purpose |
|---|---|---|
| GET `/rules` | view | Rules with their versions (`due_text`, `due_problems`) and extensions. |
| POST `/rules/:id/versions` | rules | New draft `{ from_version?, effective_from? }`. |
| PUT `/rules/:id/versions/:v` | rules | Edit a draft `{ patch }`. A verified version goes back to draft. |
| POST `/rules/:id/versions/:v/verify` | rules | Body: `{ law, provision, form, authority, source_url, notification_no / standing_provision, notification_date, retrieved_at, verification_note }`. |
| GET `/rules/:id/versions/:v/preview` | approve or rules | Impact on existing tasks, with `?entity_ids&registration_ids&period_from&period_to`. Returns `{ rows, counts, hash }`. |
| POST `/rules/:id/versions/:v/approve` | approve | `{ preview_hash, note, scope }`. The approver ≠ the verifier. Returns 409 if the impact changed since the preview. Updates open tasks in scope. |
| POST `/rules/:id/versions/:v/withdraw` | rules | `{ reason }`. Draft or verified versions only. |
| POST `/extensions` | rules | Draft `{ rule_id, kind, period_keys, new_due_date (extension only), waiver_note, scope, issuer, notification_no, notification_date, source_url, retrieved_at }`. |
| POST `/extensions/:id/approve` | approve | Approver ≠ creator; re-applies to tasks. |
| POST `/extensions/:id/archive` and `/extensions/:id/withdraw` | approve | `{ reason }`; re-applies to tasks. |
| GET `/coverage?fy&entity_ids` | view | `{ rows, missing_rules, registration_checks, summary, gap_labels }`. |
| POST `/applicability` | rules | `{ rule_id, scope_type, scope_id, status, reason, evidence, effective_from, effective_to }`. |
| POST `/applicability/accept` | rules | `{ fy, items:[{ rule_id, scope_id }] }`. Only where the facts settle the answer; returns `{ accepted, skipped }`. |

## Events and tasks

| Method and path | Right | Purpose |
|---|---|---|
| GET `/events` | view | List events. |
| POST `/events`, PUT `/events/:id` | master | Save an event, then create its tasks and recompute dependent dates. Returns `{ event, created, blocked, recomputed }`. |
| POST `/tasks/generate` | master | `{ fy, entity_ids?, rule_ids?, commit }`. Without `commit` it is only a preview. Returns created / existing / not_applicable / blocked (with codes and reasons). |
| GET `/tasks` | view | Filtered tasks with derived flags. |
| GET `/overview` | view | CFO figures for the filter (see metrics.js), plus the queue tasks. |
| GET `/workload` | view | Open tasks per person. |
| GET `/tasks/:id` | view | `{ task, documents, actions, event, rule, audit, extensions }`. |
| POST `/tasks/:id/action` | by action | See below. Body: `{ action, rev, note, filing?, ack_verified?, decision?, kind? }`. |
| PATCH `/tasks/:id` | master, or prepare as owner | `{ rev, owner_id, backup_owner_id, checker_id, priority, remarks, internal_target_override, manual_due + reason }`. |

**Task actions:**

| Action | Right |
|---|---|
| `start`, `submit` | prepare |
| `request_changes`, `approve_filing` | review |
| `record_filing` | file |
| `return_to_filer`, `verify_close` | verify |
| `request_exception` | prepare or file |
| `decide_exception` | approve |
| `reopen` | approve |

## Documents

| Method and path | Right | Purpose |
|---|---|---|
| POST `/tasks/:id/documents` | prepare or file | Multipart: `file`, `doc_type`, `replace_doc_id?`. Returns `{ document, linked_existing, flags }`. |
| POST `/tasks/:id/documents/link` | prepare or file | `{ doc_id }`. Same entity only. |
| GET `/documents?doc_type&flag&status&search&entity_ids` | view | Evidence vault. |
| POST `/documents/:id/link-url` | view | `{ version? }`. Returns `{ url, expires_in }`; the link is signed, for this user only, and valid for 30–600 seconds. |
| GET `/dl/:token` | (signed link) | The file, after checking the signature, the expiry and the user's current access. Every download is audited. `?part=n` → piece n only (3 MB; headers `X-C2-Parts`, `X-C2-Size`, `X-C2-Type`), audited once (piece 0). The loan and notice `…/inline` previews take `?part=n` the same way. |
| POST `/upload-parts` | view, not auditor | `{ name, size, type }` → `{ upload_id, part_size, parts }`: a file larger than one request sent in pieces (`lib/parts.js`). Size checked against the upload limit (10 MB online, 25 MB on the PC, or lower in Settings). |
| POST `/upload-parts/:id/:n` | the same user | Piece n (0-based, field `part`, exactly `part_size` bytes except the last). Then call the real upload route with the field `upload_ref = <upload_id>` in place of `file`: the pieces are joined, checked and stored as an ordinary upload, and deleted. |
| POST `/documents/:id/restore` | prepare or file | `{ version }`. Adds the old version as a new version. |
| POST `/documents/:id/withdraw` | prepare or file | `{ reason }`. Not under legal hold, and not on a closed task. |
| POST `/documents/:id/hold` | approve | `{ on, reason }`. |

## Document folders and OneDrive

| Method and path | Right | Purpose |
|---|---|---|
| GET `/folders?entity_id&fy` | view | Connection status, the chosen folder, settings, counts, the folder tree of one company and FY (with status), pending items, folders found in OneDrive, and the log. |
| POST `/folders/preview` | view | `{ entity_ids?, fys? }`. What would be created. **No call to Microsoft.** |
| POST `/folders/provision` | master | `{ entity_ids?, fys?, force? }`. Creates what is missing, reuses what exists, retries failures (`force` = retry now). |
| POST `/folders/scan` | master (unscoped) | Finds company folders created directly in Finance & Compliance (an exact legal name is linked), then provisions. |
| POST `/folders/found/:itemId/link` | master (unscoped) | `{ entity_id }`. Links a found folder to its entity and provisions it. |
| POST `/folders/found/:itemId/ignore` | master (unscoped) | Marks a found folder "not a company folder". |
| PUT `/folders/settings` | admin | `{ fys[], trigger: saved\|approved, copy_documents }`. |
| GET `/folders/preview-company?name&fy` | view | The folders a new company would get (nothing is created). |
| POST `/onedrive/connect-url` | admin (live) | Returns `{ url }` for the Microsoft sign-in. Gives 400 with the missing setting names if the app registration is not configured. |
| GET `/onedrive/callback` | (signed state) | Microsoft returns here. Stores the encrypted refresh token and shows a page. |
| POST `/onedrive/base` | admin (live) | `{ url }`. Microsoft resolves the folder; it must be in the signed-in person's OneDrive; it can't change after set-up. |
| POST `/onedrive/disconnect` | admin | Stops the engine; folders and mapping stay. |
| POST `/documents/:id/onedrive` | prepare or file | `{ version? }`. Copies (again) to the document's OneDrive folder. Returns `{ remote }`. |
| GET `/documents-index` | view | Documents tab: every task document and evidence file the user may see → `{ rows: [{ source task|file, company, fy, category, type, name, file_name, folder, linked, period, registration, uploaded_by, at, size, version, status, onedrive { status in_onedrive|waiting|not_connected|unrouted|failed, web_url, reason }, open }], ready, connected, top, base, copy_documents }`. |
| POST `/documents-index/copy` | master or admin | Copies every waiting / failed document into its folder, in steps (`more` → call again). Audited. |

Since 4 Dec 2026: choosing the folder (`POST /onedrive/base`) makes it the TOP folder (`settings.root_mode: 'base'`; no "Finance & Compliance" inside it) and looks at the folders already in it — one named exactly like a company's legal name or short code is linked to it; others are offered (with a suggestion) in `found`. While a found folder is undecided, a company without a folder waits (`pending`). Company folders the user made keep their names. Evidence files are copied when attached to their record (registration certificate on save, TDS challan on Final Submit, payment / challan / import / tax-audit evidence); folder rules: `lib/folders.js` `routeFile`.

## Workspace (workspace.js)

Datasets: in the demo space `?dataset=illustrative` (default) or `recorded`; the live space has recorded data only.

| Method and path | Right | Purpose |
|---|---|---|
| GET `/ws/meta` | view | Constants for the screens (sections, recon grids and fields, TDS, imports, tax audit, updates). |
| GET `/ws/prompt`, PUT `/ws/prompt` | view / admin | The build prompt (plain text). PUT takes multipart `file` (.txt). |
| POST `/files` | prepare or file | Multipart `file`, `entity_id`, `kind`, optional `module` (`payment`, `tds_challan`, `recon`, `taxaudit_payment`, `import_batch`) + `record_id`. Same pipeline as task documents; the same content is stored once. |
| GET `/files?ids&entity_id`, POST `/files/:id/link-url` | view | Evidence file list; signed download link (`/dl/<token>`). |
| GET `/payments`, POST `/payments` | view / prepare or file | Payment register (not TDS). 409 on a duplicate reference. |
| POST `/payments/:id/reverse` | file or approve | `{ reason }` — reversal record, original kept. |
| GET `/tds?entity_ids&registration_ids&months&payment_months&section` | view | `{ sections, challans (+ balance), allocations, queue, rows, pivot, tans }`. |
| POST `/tds/sections`, POST `/tds/sections/:id/verify` | rules / rules or approve | Section master; verification by another person quoting the source. |
| POST `/tds/challans`, POST `/tds/challans/:id/reverse` | prepare or file / file or approve | Challan header; reversal also reverses its allocations. |
| POST `/tds/challans/:id/review` | submit: prepare or file; approve / return: review or approve | `{ action, note }`. |
| POST `/tds/allocations`, PUT `/tds/allocations/:id`, POST `/tds/allocations/:id/reverse` | prepare or file | Section allocation lines. |
| GET `/recon?types`, GET `/recon/:id` | view | Records with `missing` and `calc`. |
| POST `/recon`, PUT `/recon/:id` | prepare | Save as draft (`rev` checked). |
| POST `/recon/:id/submit\|review\|return` | prepare / review or approve | Maker / checker transitions. |
| GET `/recon-template/:type.csv`, POST `/recon-import/:type` | view / prepare | Strict-header grid template and import (multipart `file`). |
| POST `/imports/parse` | prepare | Multipart `file`, `entity_id`, `side`, `fund` → stored file + ECR rows or sheet previews. |
| POST `/imports/map` | prepare | `{ entity_id, file_id, sheet, header_row, mapping }` → mapped rows (preview). |
| POST `/imports/batches`, GET `/imports/batches` | prepare / view | Rows are re-read from the stored files; summary with matches and exceptions. |
| POST `/imports/batches/:id/to-recon`, POST `/imports/batches/:id/withdraw` | prepare | Send to the PF / ESIC reconciliation (draft); withdraw (files kept). |
| GET `/taxaudit?fy&entity_ids&registration_ids&as_of` | view | Schedules (20(b), 26(A), 26(B)), lots, payments with allocations, cut-offs. |
| POST `/taxaudit/lots`, PUT `/taxaudit/lots/:id`, POST `/taxaudit/lots/:id/approve` | prepare / review or approve | Liability lots; classification approved by another person. |
| POST `/taxaudit/payments`, PUT `/taxaudit/payments/:id`, POST `.../verify`, POST `.../reverse` | prepare or file / review, verify or approve | Paid challans with allocations; verification by another person. |
| PUT `/taxaudit/settings` | prepare, review or approve | `{ entity_id, fy, cutoff, source, confirmed? }` — confirmation by another person. |
| GET `/updates?topic&state&impact&status&kind&entity_id&unread&saved&from&to&search` | view | Updates for the user (+ sources, runs, settings, counts). |
| POST `/updates`, PUT `/updates/:id` | rules | Record / correct (a corrected verified item goes back to review). |
| POST `/updates/:id/decide` | approve or rules | `{ action: verify\|reject\|supersede, note, superseded_by }`. |
| POST `/updates/:id/note`, POST `/updates/:id/mark` | view (not auditors for notes) | Note; per-user `{ what: read\|saved, on }`. |
| POST `/updates/actions`, POST `/updates/actions/:id` | prepare, rules or approve / view | Assignable action (duplicates refused); status. |
| POST `/updates/:id/propose-rule` | rules | `{ rule_id, effective_from? }` — creates a DRAFT rule version from a verified update. |
| PUT `/updates/settings`, POST `/updates/sources`, PUT `/updates/sources/:id`, POST `/updates/run` | admin | Monitor on / off, time, extra official domains, sources, check now (live only). |
| GET `/reports/payments`, `/reports/trends`, `/reports/tasks`, `/reports/recon/:page` | view | Report data (`fy`, `basis`, `entity_ids`, `registration_ids`, `section`, `month`, `status`, `metric`, `period`). |

## TDS → Workings (tdsWorking.js, lib/tdsWorking.js)

"TDS Transaction Wise Detailed Working" read from Zoho Books (GET only). Live space only; one company (its `zoho_org_id`) at a time.
Bills, vendor credits and manual journals whose TDS posts to a mapped account: a bill's / vendor credit's TDS rate → `GET /settings/taxes/{id}` →
`tds_payable_account_id` — every rate is listed with `filter_by=Taxes.All` (inactive and expired rates still sit on this year's bills); a journal's lines on a mapped account. A mapped account without a section (e.g. the parent TDS Payable) takes the rate's section. The account-transactions report is not used (empty answers on 3 Dec 2026).
Period = `fy` + `period` (`month` from/to `YYYY-MM`, `quarter` Q1–Q4, `half` H1/H2), all compulsory.
Since 4 Dec 2026 a document belongs to the month of Zoho's POSTING date (`txn_value_date`), as Zoho's TDS ledger does: a bill entered after its month was closed is booked later than its bill date (rows carry `bill_date` when it differs). A fetch therefore also lists bills and vendor credits dated up to 6 months before the period (details only for those booked inside it). Verified on DevX October 2026: module = Zoho ledgers for every TDS account (597 postings, ₹1,29,74,262.10).

| Method and path | Right | Purpose |
|---|---|---|
| GET `/tdsw/meta?entity_id` | view | Company, mapping, fetch status, what the user may do. |
| GET `/tdsw/accounts?entity_id&refresh=1` | master or admin | Liability accounts from Zoho's chart of accounts (TDS ones suggested) with the TDS rates posting to each; kept a day. |
| PUT `/tdsw/mapping` | master or admin | `{ entity_id, accounts: [{ account_id, section }] }` — audited. |
| POST `/tdsw/sync` | prepare, file or master | Starts a fetch (`{ entity_id, fy, period, from, to, mode: changes | full }`) or continues it (`{ entity_id }`); repeat while `more`. Audited. |
| POST `/tdsw/sync/stop` | prepare, file or master | Stops the running fetch. |
| GET `/tdsw/working?entity_id&fy&period&from&to` | view | `{ rows, totals, excluded (unmapped, unknown_tax, deposits, pending, pending_months {YYYY-MM: {bill, vendor_credit, journal}}, journals {read, on_mapped}), coverage, missing, orphans, has_challans, today, mapping, status }`; each row carries `interest` `{ base, from, due, upto, basis: deposit|today, months, rate, amount, status: not_due|accruing|none|due|paid, paid, paid_on }`. |
| PUT `/tdsw/remark` | prepare, file, review or approve | `{ entity_id, key, text }` — the row's "Remarks (if any)"; last 5 versions kept. |
| PUT `/tdsw/pan` | prepare, file or master | `{ entity_id, party_key, pan, label }` — a PAN typed for a party Zoho has none for (`V:<vendor id>`, or `A:<account id>` for a journal without a contact: its expense line). Used for every transaction of that party, later months too; order: Zoho vendor PAN → typed → from GSTIN. Audited; last 5 values kept. |
| GET `/tdsw/summary?entity_id&fy` | view | TDS Reports (lib/tdsReports.js; client TdsReports.js): the year's figures from the working + challans — `cells { YYYY-MM: { <section>: { liability, paid, on_time, late, count, paid_count } } }` (liability = TDS of the transactions booked that month; paid = TDS of those transactions paid by an active challan, whenever deposited; on_time = deposited by the 7th of the next month, 30 April for March), `tracker [{ month, due, liability, on_time, late, paid, balance, count, challans [{ id, challan_no, bsr_code, deposit_date, tds, count, on_time }], fetched, pending, statuses [{ code: complied, non_complied, overdue, due, excess, nil, not_fetched, future; label, amount, note }] }]`, `sections` (194I, 194C, 194J, 194H, 192B, 194Q, 193, 194A first, then others, "—" last), `coverage`, `missing`, `excluded`, `orphans`. Demo: `demo: true`; nothing mapped: `no_mapping: true`. |
| GET `/tdsw/report-rows?entity_id&months=YYYY-MM,…&section` | view | The Comparison report's drill-down: the working's rows of 1–24 months (one section, or all) as `{ key, month, date, bill_date, section, type, kind, number, vendor_name, vendor_category, basic, rate, tds, bill_total, doc_id }` + `coverage`, `missing`, `bill_total_missing`. `vendor_category` = the bill's own cf_vendor_category, else the vendor master's; `bill_total` = the document total as Zoho shows it (after TDS; vendor credits negative; journals null). Documents read before 10 Dec 2026 get the total and the bill category from the list at the next normal fetch (no detail read again). |
| GET `/tdsw/challans?entity_id&fy` | view | Challans of the year (newest deposit first; cancelled kept) with sections (TDS, interest calculated / paid / mode), interest totals, months, transaction count and the copy. |
| POST `/tdsw/challans` | prepare or file | Returns and Challans (lib/tdsChallans.js): `{ entity_id, fy, period, from, to, keys, amount, deposit_date, bsr_code, challan_no, file_id, kind?, interest? }` — all compulsory except `kind` and `interest`. `kind`: `tds` = TDS only (interest of late rows left due, any `interest` ignored; keys whose TDS is paid → 400) or `interest` = interest only (keys must have TDS paid and interest due, else 400; always paid). The page always sends a kind (two buttons: Submit TDS challan / Submit Interest challan); without one (older clients) one challan may carry both. Stored as `kind`: tds | interest | tds_and_interest. `interest` (`{ <section>: { mode: now|later, amount } }`: the interest as per the Income Tax portal, default the calculated amount; `later` leaves it due); `file_id` from POST `/files` (kind `challan`). Amounts are re-read from the working; a transaction is on one active challan only (409); the amount must cover TDS + interest, may exceed it (late fee / other = `difference`) and fall short only by ₹1 per section for TDS and ₹1 per section for interest. A key whose TDS is paid but whose interest is due (left for later, or an older challan paid late) is an interest-only row (tds 0); its interest stays as worked out at its TDS deposit date and the interest challan cannot be dated before that. The working then carries `challan` on the paid rows. Audited. |
| POST `/tdsw/challans/:id/adjust` | prepare or file | Excess on a TDS challan (Challan Amount − TDS − interest − earlier adjustments; `excessOf`): `{ entity_id, fy, period, from, to, keys }` — transactions whose TDS is not paid become paid by THIS challan (its deposit date, BSR, No.; interest worked out to its deposit date, left due for an interest challan). Same FY only; not an interest challan; total ≤ excess + ₹1. Stored in `challan.adjustments[]` (`{ id, status, tds, excess_before, sections, rows, by, at }`). Audited (`tds_challan_adjusted`). GET `/tdsw/challans` then gives `tds_paid`, `adjusted_total`, `excess`, `excess_usable`, `adjustments` (without rows). The page offers this first when "Submit TDS challan" is clicked and a challan of the year has excess. |
| POST `/tdsw/challans/:id/adjustments/:aid/cancel` | file or approve | `{ entity_id, reason }` — undo an adjustment (kept as cancelled); its transactions are payable again and the excess goes back up. Refused (409) while an interest challan pays interest of its transactions. Audited. |
| POST `/tdsw/challans/:id/cancel` | file or approve | `{ entity_id, reason }` — kept as cancelled; its transactions are payable again. A TDS challan whose interest another active challan paid cannot be cancelled before that one (409). Audited. |

Interest for late payment (section 201(1A), `lib/tdsChallans.js` `interest`; the client mirrors it in `TdsShared.js` `interestCalc`): TDS deducted in a month is due by the 7th of the next month (March: 30 April). Paid later, interest is 1.5% per month or part of a month from the month of deduction to the month of payment, both counted in full (April paid 8 June = 3 months = 4.5%; May = 2 months = 3%). The date of deduction is the working's date (Zoho's booking date). Unpaid TDS counts till today (IST). The portal amount entered for a section is spread over its rows in proportion to their calculated interest, to the paisa. Only 1.5% (late payment) is applied, not the 1% for late deduction.

A monthly TDS deposit task (TDS-DEP) also closes when an active challan with its copy pays the TDS (not an interest-only row) of a transaction dated in the task's month (besides the section-wise allocation register of `/tds`).

## Documents Management → categories (docmgmt.js, lib/docCategories.js)

The tab formerly called "Documents": a left side bar with "All documents" (the index of `/documents-index`, unchanged) and the categories. Built in, in this order: Company Master Documents (put first on 18 Dec 2026), Financial Statements, GST, TDS, Payroll, Banking, Insurance, Agreements, Loans, Letters, Audit; then the added ones. What each category holds is built later, one at a time; its documents go to OneDrive like every other document of the module.

| Route | Right | Notes |
|---|---|---|
| GET `/docmgmt/categories` | view | `{ categories: [{ id, no, name, builtin, folder, by?, at? }], can_add }` — `folder` = the FY folder its documents go to. |
| POST `/docmgmt/categories` | master or admin | `{ name }` — 2–60 letters, digits, spaces, & ( ) - . , '; a name already used (any case, built-in too) = 409. Never deleted. Audited `docmgmt_category_added`. Store `<sp>_docmgmt`. Live: starts a folder run so its folder is made for every company at once. |

Folders (12 Dec 2026, the user's choice "existing + new", made up front): every category's documents are saved in the folder structure, then copied to OneDrive — `<Company> / FY / <folder>`: Financial Statements `01_Financials` (with its option folders), GST `02_GST`, TDS `03_TDS`, Payroll `15_Labour_and_Payroll`, Letters `09_Notices_and_Correspondence`, new `17_Banking`, `18_Insurance`, `19_Agreements`, `20_Loans`, `21_Audit`; added categories `22_<Name>`, `23_…` in the order they were added (`DC.FOLDER_CODE`, `DC.addedFolders`, `FO.dmFolderName`). They are part of `FO.plan` (option `dmAdded`), so "Create folders now" / the office PC's 15-minute run makes them and the Document Folders tree shows them.

### 1. Company Master Documents (lib/docMaster.js, 18 Dec 2026)

Per company — no financial year. One document per item, in the user's order: `coi` Certificate of Incorporation (COI), `pan` Permanent Account No. (PAN), `moa_aoa` MOA & AOA, `gst` GST Certificate (NOT uploaded here — each GSTIN of the company with the certificate attached to it in Companies & GSTINs, read-only), `tan` TAN, `iec` IEC Code, `lei` LEI, `lut` LUT, `pf` Provident Fund, `esic` ESIC, `pt` Professional Tax, `shops` Shop & Establishment, `msme` MSME; then documents added for the company ("+ Add Document": items 14, 15 …, store `added`). Items matching a registration type (TAN, IEC, PF, ESIC, PT_PTRC / PT_PTEC, SHOPS_EST) are kept PER REGISTRATION once the company has one recorded (two PF codes = two documents); none recorded = one document for the company. Their certificate / letter in Companies & GSTINs is shown alongside (read-only).

Versions: an upload where a current document is must say `mode`: `version` ("Add Updated Document" → next version, Version 2.0 …; the earlier ones stay) or `replace` ("Replace Current Document" → the current upload and its file record are deleted, the new file takes its version number; then, in the background, its OneDrive copy is deleted — OneDrive keeps it in its recycle bin; `PV.removeDocument` refuses anything that is not a file inside a mapped folder of the structure — and its vault copy is deleted when no file record or task document of the space uses the same content). This is the ONE deletion in the module (asked for by the user on 18 Dec 2026); the audit trail keeps what was deleted (`docmgmt_master_replaced` with `before`, `docmgmt_master_purged` with what happened to the OneDrive and vault copies). A file replaced while it was being copied has its new OneDrive copy removed again (index.js copyFile). Withdraw (reason ≥ 5) still exists: the version before becomes current again; version numbers are never reused.

OneDrive: `<Company> / 00_Company_Documents / 04_Company_Master_Documents / 01_Certificate_of_Incorporation … 13_MSME [/ <registration>]` (item folders and one per registration made up front by `FO.plan`, keys `E:<id>|DOCS|MASTER|DM:<item>|DM:reg-<registration id>`); an added document's folder `14_<Name>` when it is added. File name `<SC>_<item token>[-<registration token>]_Version-2.0_<original>_<last 6 of file id>.<ext>`. GST certificates stay in `01_Registrations`. Store `<sp>_docmaster_<entity id>` = `{ uploads: [{ id, item, version, file_id, original_name, size, mime, sha256, scan, reg_id?, reg_number?, reg_label?, reg_folder?, reg_token?, replaced?: { name, by, at }, by, by_id, at, status, withdrawn? }], added: [{ id, name, by, by_id, at }] }`; link module `cm_doc`, kinds `cm_<item>` / `cm_other`; All documents: category "Company documents", with the version.

| Route | Right | Notes |
|---|---|---|
| GET `/docmgmt/master/meta` | view | `{ companies (visible), items, can_upload, max_upload_mb }`. |
| GET `/docmgmt/master?entity_id` | view (company in scope) | `{ entity, items, uploads (+ onedrive), regs { <item>: [{ id, type, number, label, folder, token, inactive?, letter? }] }, gst [{ id, number, state_name, type_label, inactive, certificate? }], counts { all, gst, <item>, <item>@<registration id> }, onedrive }` — counts are current documents (+ GST certificates). |
| POST `/docmgmt/master/upload` | prepare, file or master (not auditors) | multipart `entity_id, item, reg?, mode?, file`. A current document and no `mode` = 409 `{ ask: true, current }` — checked BEFORE the file is stored; the same content as the current document = 409; `gst` = 400; `reg` required once the item's registrations are recorded, refused for another company's or a non-matching one. Answer `{ upload, counts, replaced }`. Audited `docmgmt_master_uploaded` / `docmgmt_master_replaced`. |
| POST `/docmgmt/master/add` | prepare, file or master | multipart `entity_id, name, file` — name 2–60 characters, an item's name already there (any case) = 409 (checked before the file is stored). The new item and its Version 1.0. Audited `docmgmt_master_added`. |
| POST `/docmgmt/master/:id/withdraw` | prepare, file or master | `{ entity_id, reason }`. Audited `docmgmt_master_withdrawn`. |
| GET `/docmgmt/master/bundle?entity_id&scope` | view (company in scope) | ZIP (streamed) of the CURRENT version of each document: `scope` = `all`, an item id, `<item>@<registration id>` or `gst`; with `all` / `gst` the GST certificates of Companies & GSTINs as `04_GST_Certificate/GST Certificate - <State> (<GSTIN>).<ext>`. Files named `<Item> [- <registration>] - Version N.0.<ext>` in the OneDrive folders under `<SC>_Company_Master_Documents/`, plus `00_Index.csv`. Audited `docmgmt_master_bundle`. |

### 2. Financial Statements (lib/docFinancials.js, 12 Dec 2026)

For one company and one financial year (FY 2015-16 to the current year), files go into upload options ("slots"): `financials.<q1|q2h1|q3|q4h2>.<standalone|consolidated>`, `tax_audit`, `itr`, `form_3ca_3cd`, `other.<auditor|misc>.<q1|q2h1|q3|q4h2>` (19 slots; any number of files each). Other Supporting Documents (12 Dec, second request): no standalone / consolidated — "+ Add Document", one document at a time with a typed **file name** (`title`, 2–120 characters, required there, `DF.titled`), which names the file in OneDrive and the ZIP. Uploads made under the first version's `other.<sub>.<period>.<standalone|consolidated>` options read as their period (`DF.legacy`); no new upload goes there. A file goes through the evidence pipeline (`DOC.prepare`: type check, malware scan, SHA-256, encrypted vault) and gets a file record of its own in `<sp>_files` (kind `fs_*`, link `{ module: 'fs_doc', id }`, `AT.add(..., { separate: true })` — bytes still stored once), so it is listed under All documents and copied to OneDrive: `<Company> / FY / 01_Financials / 03_Quarterly_Financials / 02_Q-2_and_H-1 / 01_Standalone`, `04_Tax_Audit_Report`, `05_ITR_Acknowledgement_and_STI`, `06_Form_3CA_and_3CD`, `07_Other_Supporting_Documents / 01_Documents_Submitted_to_Auditor | 02_Misc_Documents / <period> / <basis>` (`FO.routeFile`, keys `…|C:financials|DM:<step>|DM:<step>`). File name `<SC>_FY<fy>_<token>_<original>_<last 6 of file id>.<ext>`. Store `<sp>_docfs_<entity id>` = `{ uploads: [{ id, fy, slot, file_id, original_name, size, mime, sha256, scan, by, by_id, at, status, withdrawn? }] }`.

Routes for every set (`<set>` = `fs` Financial Statements, `payroll` Payroll — lib/docSets.js; one engine lib/docSet.js since 18 Dec 2026):

| Route | Right | Notes |
|---|---|---|
| GET `/docmgmt/<set>/meta` | view | `{ set: { id, name, pick }, companies (visible), fys, tree, can_upload, max_upload_mb }`. |
| GET `/docmgmt/<set>?entity_id&fy` | view (company in scope) | `{ entity, fy, uploads (+ slot_label, onedrive { status, web_url, path, reason }), counts { all, <node id>: n }, onedrive }` — counts are active uploads, a node counting everything below it. |
| POST `/docmgmt/<set>/upload` | prepare, file or master (not auditors) | multipart `entity_id, fy, slot, file` (+ `title` for Other Supporting Documents — missing = 400). The same file twice in one slot (while active) = 409. Copied to OneDrive in the background. Audited `docmgmt_<set>_uploaded`. |
| POST `/docmgmt/<set>/:id/withdraw` | prepare, file or master | `{ entity_id, reason }` (≥ 5 characters). Kept, listed greyed, left out of counts and bundles; stays in the vault and OneDrive. Audited `docmgmt_<set>_withdrawn`. |
| GET `/docmgmt/<set>/bundle?entity_id&fy&scope` | view (company in scope) | ZIP (streamed — not capped online) of the active files: `scope` = `all` or any node id (section, sub-category, period, slot). Folders as in OneDrive under `<SC>_FY<fy>_<Financial_Statements | Payroll>/`, plus `00_Index.csv`; a slot without a folder of its own (Payroll's fields) puts its label in front of the file name. Nothing in the scope = 404. Audited `docmgmt_<set>_bundle`. |

### 5. Payroll (lib/docPayroll.js, 18 Dec 2026)

Company + financial year, then the month (`pick: 'month'`: the twelve top-level nodes `apr` … `mar`). Each month: `<m>.salary` (Salary Sheet) and `<m>.compliance` → `pf` (`ecr`, `challan`, `receipt`, `other`), `esic`, `pt`, `lwf` (`challan`, `receipt`, `other`) — 168 slots. PT and LWF fields were not given by the user: the ESIC list is used. OneDrive: `<Company> / FY / 15_Labour_and_Payroll / 01_April … 12_March / 01_Salary_Sheet | 02_Compliance / 01_Provident_Fund … 04_Labour_Welfare_Fund` (84 folders per company and year, made up front); the fields have no folder of their own — the field is in the file name (`<SC>_FY<fy>_Jan-PF-ECR_<name>_<id6>`). Store `<sp>_docpay_<entity id>`, link module `pay_doc`, kinds `pay_salary`, `pay_pf`, `pay_esic`, `pay_pt`, `pay_lwf`. Provident Fund is kept PER PF CODE (18 Dec, later; `splitBy: 'PF'`): the company's PF registrations in Companies & GSTINs (not inactive) are listed as `regs.PF` by GET `/docmgmt/payroll`; an upload into a PF option sends `reg` (registration id) — required once the company has a PF code, refused for another company's or an inactive code and for options not kept per code; the upload keeps `reg_id`, `reg_number`, `reg_label`, `reg_folder`, `reg_token`. Folder `… / 01_Provident_Fund / Ahmedabad_GJAHD0075001000` (city + code, made up front for every code active in the year); file token `Jan-PF-Ahmedabad-ECR`; counts also under `<node>@<registration id>`; download scope `<node>@<registration id>` gives one code. Files uploaded before a code was recorded stay in `01_Provident_Fund` (shown as "code not chosen").

## GST workspace → GSTR-1 (gstr1.js, lib/gstr1.js)

Sales invoices and credit notes read from Zoho Books (GET only) for one company. Live space only. Period = `fy` + `from` + `to` (YYYY-MM-DD, a month or a date range inside the year); `registration_ids` (comma list of GST registrations; none = every GSTIN of the company; a non-GST registration answers `not_gst: true`).

| Route | Right | Notes |
|---|---|---|
| GET `/gstr1/meta?entity_id` | view | Fetch status, `can` (fetch, fields), category field mapping, custom fields seen on the documents, GSTINs recorded in Companies & GSTINs. |
| POST `/gstr1/sync` | prepare, file or master | `{ entity_id, fy, from, to, mode: 'changes' \| 'full' }` starts a fetch; `{ entity_id }` continues it. Steps: organisation + branches, month lists (count-checked), details of new / changed documents, dates of the invoices credit notes name. 80 calls a minute per organisation, shared with the TDS working (`lib/zohoPace.js`). Audited `gstr1_fetch_started`. |
| POST `/gstr1/sync/stop` | prepare, file or master | Stops the running fetch. |
| GET `/gstr1/report` | view | Format A (invoices by invoice date), Format B (credit notes by credit note date, positive as Zoho stores them), Net (A − B; Net Count = A + B), per company GSTIN; the acceptance check; left-out (void / draft / cancelled / e-invoice cancelled) and unread counts; checks against Zoho's own figures; field mapping status. No document rows. |
| GET `/gstr1/docs?...&kind=invoice\|creditnote&gstin` | view | The documents behind one GST No. (`gstin=` empty = GSTIN not known), amounts in the base currency, lines when item tax / P&L head differ, associated invoices with their dates. |
| PUT `/gstr1/fields` | master or admin | `{ entity_id, invoice_category, creditnote_category }` — Zoho custom field api names seen on the documents (default `cf_invoice_category` for both); blank = not mapped. Audited `gstr1_fields_saved`. |

Company GSTIN of a document = its branch's GSTIN (`/branches` tax_reg_no); no branch → the primary branch; an organisation without branches → the company's only GST registration; otherwise "GSTIN not known" (flagged). Basic Amount = sub-total less a discount given before tax (+ shipping), never from the total (Zoho's total is after the customer's TDS); Invoice / Credit Note Amount = total + that TDS. Supply Type is worked out from the GST treatment and the tax charged (B2B, B2CS / B2CL above ₹1 lakh inter-state, EXPWP / EXPWOP, SEZWP / SEZWOP, DE; credit notes CDNR / CDNUR). Store: `<sp>_gstr1_<entity>_<YYYY_MM>`, `<sp>_gstr1_sync_<entity>`, `<sp>_gstr1_zoho_<entity>`, `<sp>_gstr1_fields`.

## Loans → Add New Loans (loans.js, lib/loans.js, 19 Dec 2026)

The register of the group companies' loans and borrowing facilities. Sub-tabs Dashboard and Reports are placeholders ("coming soon") until their requirements are given. Writers = users with the prepare, file or master right (Initiator, Master data) and admins, not auditors; everyone else in the module reads, with the ESCROW account number masked. Company scope applies to every route. Nothing is deleted (the global DELETE refusal applies): a loan ends Closed, Foreclosed or Cancelled.

| Route | Right | Notes |
|---|---|---|
| GET `/loans/meta` | view | Companies the user may see, lenders, categories (built-in Bank, NBFC, NCD, ICD, Sale & Lease Back + those added), option lists (loan types, rate types, methods, units, statuses, instalment days 1st–31st + Last Day of the Month, banks), limits (5 contacts, 200 clients), `can_edit`, `can_reveal`, today and the FY. |
| POST `/loans/categories` | writers | `{ name }` → added for every company and chosen; the same name in any capitals / spacing (built-in ones included) is refused with 409. At most 100. Audited `loan_category_added`. |
| POST `/loans/lenders` | writers | `{ name }` → the lender kept under that name (any capitals / spacing) or a new one; `existed` says which. Audited `loan_lender_added` when new. |
| GET `/loans/directory?entity_id[&refresh=1]` | view | Branches and clients for Client Details. Live: from Management Cash Flow → Client Receivables of the matching company (by Zoho organisation id, else by name), only for users who also have Cash Flow access; read only, no Zoho call; terms in force today (monthly amount = sum of the contract's items; lock-in and agreement end of the largest contract); cached 5 minutes. Demo: an illustrative list. |
| GET `/loans` | view | Register rows (companies in scope), newest first: Loan ID, company, lender, category, type, sanction, disbursed, ROI, rate type, tenure, start, end (with a tenure-mismatch flag), instalment date, ESCROW, status, client risk count. |
| GET `/loans/:id` | view | The whole loan: details, undisbursed, ESCROW details (account masked), clients with totals and risk indicators, contacts, status moves, `can_edit` / `can_change` / `can_reveal`. |
| GET `/loans/:id/history` | view | Change history, newest first: `{ action: created\|updated\|status, at, by, status, reason, changes: [{ section, field, label, kind: general\|financial\|banking, from, to }] }`. Account numbers appear masked. |
| POST `/loans/:id/reveal` | writers | `{ account_no }` — the full ESCROW account number; 404 when ESCROW is No. Every look is audited `loan_escrow_viewed`. |
| POST `/loans` | writers | New loan. Body `{ mode: 'draft'\|'final', confirm_over, loan: { entity_id, lender_id, category_id, loan_type, sanction, disbursed, rate, rate_type, interest_method, tenure_value, tenure_unit, start_date, end_date, instalment_day, escrow }, escrow: { holder, bank, account, account_keep, ifsc, branch }, clients: [{ id, branch, client, source, ref, monthly_revenue, lockin_end, agreement_end, fetched }], contacts: [{ id, name, email, mobile, primary }] }`. Draft needs only the company; final (Save Loan) needs every starred field, makes the loan Active. Formats are checked in both. Errors → 400 `{ errors: { field: message } }`; Disbursed above Sanction → 409 `{ warnings }` until sent again with `confirm_over: true`. The Loan ID `<company short code>/LN/<FY of registration>/<001>` is given at the first save (drafts included) and never given again. Audited `loan_created`. |
| PUT `/loans/:id` | writers | Same body plus `rev` (409 with `current_rev` when someone saved in between). A saved account number is kept when `account_keep` is sent; ESCROW = No makes the details inactive (kept on record). An Active loan cannot go back to Draft; a Cancelled loan cannot be changed (re-open it first); only a draft may move to another company (new number, the old one kept in `former_nos`). Audited `loan_updated` with the changed fields. |
| POST `/loans/:id/status` | writers | `{ status, reason (5+ characters), date (Closed / Foreclosed: DD/MM/YYYY, not in the future, not before the start), rev }`. Moves: Draft → Cancelled; Active → Closed, Foreclosed, Cancelled; an ended loan → re-opened to what it was. Audited `loan_status_changed`. |

Rules kept on the server as well as the screen: amounts in exact paise (up to ₹1 lakh crore, two decimals); ROI from 0 to 100% p.a. (four decimals; 0 allowed, e.g. an interest-free ICD); tenure in months or years → months; suggested End Date = Start + tenure − 1 day (a missing day rolls to the 1st of the next month first), a different End Date is a warning, before the Start Date an error; instalment day 1–31 or `last` (a missing day = the month's last day); IFSC `AAAA0XXXXXX` upper-cased; account number 6–20 letters / digits with leading zeros kept; contacts up to five, Mail ID or mobile required on Save Loan, no duplicate name / Mail ID / mobile, exactly one primary; clients need branch and client, the same branch + client + agreement end twice is refused. Demo: three illustrative loans made when the demo's loans are first opened (and again after a demo reset); the live space never gets sample loans.

## Notice Management (notices.js, lib/notice*.js, 22–23 Dec 2026)

All paths start with `/nm`. Every request is checked against the person's company scope and their Notice Management role
(Settings → Roles & Permissions; by default taken from their ticks). Mutations take an optional `rev`; a stale one answers
409 with `current_rev`. Errors answer `{ error, errors?, warnings?, duplicates?, ask?, current_rev? }`; when `ask` is
set the screen asks the person and sends the request again with the confirmation. Demo only: header `X-NM-As`
(`initiator`, `approver`, `cfo`, `consultant`, `auditor`) tries the module as that role. Nothing is sent to a portal,
by email or by Teams, and nothing is written to Zoho.

| Method and path | Right | Purpose |
|---|---|---|
| GET `/meta` | view | Masters, constants, users with their roles, the person's permissions, `today` (IST), space. |
| GET `/notices` | view | Register rows with derived fields (effective due, overdue, demand totals, pending actions). |
| POST `/check` | view | `{ entity_id, dept_id, ref_no?, din?, id? }` → `{ next_no, duplicates[] }`. |
| GET `/notices/:id`, GET `/notices/:id/history` | view | One notice with `derived` and `can`; its activity history. |
| POST `/notices`, PUT `/notices/:id` | create / edit | Add or change a notice (duplicates asked, `allow_duplicate` + reason). |
| POST `/notices/:id/assign`, `/status`, `/close`, `/closure-decide`, `/reopen`, `/archive`, `/exposure` | assign / edit / close / approve / reopen / archive | Lifecycle steps; close needs the final outcome. |
| POST `/notices/:id/delete` | delete (Administrator) | Permanent delete with a reason; the whole record is kept in the audit trail. |
| POST `/notices/:id/replies`, `/replies/:rid`, `/replies/:rid/do/:action` | edit / approve | Replies: save, new draft version, submit for review, approve, return, record submission and acknowledgement, skip approval (admin). |
| GET `/notices/:id/replies/:rid/drafts` | view | Draft versions of one reply. |
| POST `/notices/:id/extensions`, `/extensions/:xid/decide` | edit / approve | Extension request and decision. |
| POST `/notices/:id/hearings[/:hid]`, `/orders[/:oid]`, `/appeals[/:aid]` | edit | Hearings, orders (dropped / additional / confirmed demand), appeals (level, stay, outcome, relief). |
| POST `/notices/:id/payments`, `/payments/:pid/reverse`, `/payments/:pid/adjust` | edit | Payments; the same challan twice is asked first. |
| GET, POST `/notices/:id/comments` | view / edit | Internal discussion (consultants see only consultant comments). |
| GET `/tasks`, POST `/notices/:id/tasks`, POST `/tasks/:tid` | view / edit | Internal tasks: add, done, cancel, reopen. |
| GET `/approvals` | view | Replies waiting for review or approval, extension and closure requests. |
| GET `/dashboard`, GET `/events`, GET `/reports/:key` | view | Dashboard, deadlines (`from`, `to`), the 20 reports (global filters + `from`, `to`, `basis`, `archived`). |
| GET `/notifications`, POST `/notifications/read`, GET `/reminders` | view | In-app reminders and the reminder history (`delivered` / `not_sent`). |
| GET, POST `/notices/:id/documents`; POST `.../:docId/version`, `.../:docId/share`, `.../:docId/link-url`; POST `/notices/:id/documents/link`; GET `/notices/:id/linkable` | view / upload / download | Documents of a notice (multipart `file`, category d01–d14), new versions, consultant sharing, links to files already in the module. |
| GET `/notices/:id/documents/:docId/v/:v/inline`, GET `/notices/:id/documents.zip` | download | Preview one version; all documents as a ZIP. |
| GET `/documents` | view | Document Repository (company, department, FY, folder, search). |
| POST `/import` | create | `{ rows[], commit, allow_duplicates?, reason? }` — `commit: false` checks only; at most 1,000 rows. |
| PUT `/settings/master/:name`, PUT `/settings/config`, PUT `/settings/roles` | Administrator | Masters (records are deactivated, never deleted), approval / reminders / escalation / numbering, roles and permissions. |
| POST `/ai/:what` | — | Always 501: Phase 4 is not built; nothing is read or generated. |

## Team, settings, audit, exports, import, demo

| Method and path | Right | Purpose |
|---|---|---|
| GET `/team`, PUT `/team` | view / master | `{ rows:[{ entity_id\|*, category\|*, registration_id, owner_id, backup_owner_id, checker_id }] }`. |
| GET `/settings`, PUT `/settings` | admin | Settings `soon_days`, `retention_years`, `max_upload_mb`, `link_ttl_seconds`. |
| PUT `/settings/access` | admin | `{ user_id, entities[], period_from?, period_to? }`. |
| GET `/audit?object_id&from&to&limit` | view | Scoped to the user's entities. |
| GET `/audit/verify` | view | `{ ok, checked, at_seq?, reason? }`. |
| GET `/export/register.csv` or `/export/register.xlsx` | view | Filtered register. |
| GET `/export/calendar.ics` | view | Filtered calendar. |
| GET `/export/exceptions.csv` | view | Filtered exception log. |
| GET `/export/coverage.csv?fy` | view | Coverage report. |
| GET `/export/audit.zip` | view | README, register, evidence manifest with SHA-256, the files and the audit entries. At most 5,000 tasks / 150 MB. |
| GET `/import/template.xlsx` | view | Master-data template. |
| POST `/import/preview` and `/import/commit` | master | Multipart `file`. All-or-nothing. |
| POST `/import-v1/preview` and `/import-v1/commit` | master | Compliance v1 companies become draft entities (live only). |
| POST `/demo/reset` | admin | Rebuild the demo space (demo only). |
