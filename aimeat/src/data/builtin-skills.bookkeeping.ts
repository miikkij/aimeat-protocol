/**
 * @file src/data/builtin-skills.bookkeeping.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-bookkeeping` built-in skill: how an AI helps a person run the books of a
 *   small business on their node. Invoices from draft to paid, the voucher journal, VAT and profit
 *   reports, exports for an accountant, the company the invoices are sent as, and the open data
 *   feeds (data packages and their OData address).
 *
 *   WHY IT EXISTS. Invoices, the voucher journal and the OData feed appeared in no document, prompt or
 *   skill at all (docs audit 2026-10-11, gap 4: group 15 of the feature list, MISSING). An AI that
 *   read the feature list knew the feature existed and had nothing to act on.
 *
 *   WHAT IS TRUE TODAY, AND SAID SO. Invoices and the reports are MCP tools since 2026-12-05
 *   (aimeat_finance_invoice, aimeat_finance_report, aimeat_finance_voucher; tool-catalog/definitions/finance.ts).
 *   Fiscal years, the exports and the accountant grant are still REST only, and the skill says which
 *   is which. Currency is euro only and the VAT codes are Finland's,
 *   both from the code. The Maventa adapter has not been tried against the real service, and the skill
 *   does not promise an operator: the node's operator sets one.
 *
 *   WHAT IT MUST AGREE WITH. routes/finance.ts and services/finance/invoice-service.ts (invoice body,
 *   statuses, numbering, sending, mark paid, credit note), routes/finance-ledger.ts and
 *   services/finance/vouchers.ts (vouchers, reversal, fiscal years, reports, exports, accountants),
 *   services/finance/vat-codes.ts (the VAT codes), services/finance/finvoice-operator.ts (e-invoice
 *   delivery), services/finance/invoice-requests.ts and buyer-lookup.ts (the draft body, buyer_name,
 *   delivery), tool-catalog/definitions/finance.ts (the tools' actions), routes/outbound.ts (emailing an invoice), routes/commerce-webhooks.ts (Stripe marks an
 *   invoice paid), tool-catalog/definitions/companies.ts, routes/odata.ts and
 *   services/datapackage-record/odata.ts (the feed and its query options).
 * @structure BOOKKEEPING_SKILL_ENTRY
 * @usage import { BOOKKEEPING_SKILL_ENTRY } from './builtin-skills.bookkeeping.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-24 — An approval covers the way of sending that was approved; another way waits again (Jouni, 2026-12-24).
 *   2026-12-23 — A send names the draft that was shown (content_hash), a second e-invoice only with \`again\`,
 *     credit notes in parts, a sum for each currency (security review portion 44).
 *   2026-12-22 — A sale on the node books its income once, with or without a Stripe webhook; a payment of another
 *     sum leaves the invoice open (security review portion 34, F-6169e0f1d7).
 *   2026-12-23 — vat_status: a company outside the VAT register invoices without VAT.
 *   2026-12-23 — Every company keeps its own books, with or without an organism; the page that shows them.
 *   2026-12-23 — A receipt is booked, attached and reversed with aimeat_finance_voucher: the opening
 *     section and section 3 (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-22 — Section 2: attaching an invoice to a mail needs finance:read beside outbound:send
 *     (security review portion 37, F-b866d463c9).
 *   2026-12-06 — The finance settings also hold the payment reminder choices (one record, GET and PUT
 *     /v1/finance/settings); the P&L counts income and expenses without VAT.
 *   2026-12-06 — A send by an agent goes out at once unless the person chose to approve each send
 *     (send_waits_for_owner, off by default); the setting was agent_may_send, which held every send.
 *   2026-12-06 — A send by an agent waits for the owner (waiting_for_owner, GET /v1/finance/settings), mailing an
 *     invoice over REST, a company's own e-invoice account, and quotes and reminders on aimeat_finance_invoice.
 *   2026-12-05 — Invoices and the reports are reached with aimeat_finance_invoice and aimeat_finance_report:
 *     the opening section and sections 1, 2 and 4 name the tools, the buyer found by name, the Peppol
 *     id, what `delivery` says, and that an e-invoice that cannot be delivered stays a draft
 *     (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 *   2026-11-19 — Section 3: a voucher takes payment_method, and a cash payment over 10 000 euros is named (AMLR art. 80).
 *   2026-11-01 — Section 5: a package offered to a data space over the Dataspace Protocol, the requests
 *     and agreements through aimeat_dataspace (plan D8; routes/odata.ts reads the transfer token).
 *   2026-11-01 — Section 5: a package sold on EXCHANGE, the feed metered against the buyer's contract (plan D5; routes/odata.ts).
 *   2026-11-01 — Section 5: a package shared by name with an outside reader through aimeat_party, who
 *     signs in to the feed with HTTP Basic (plan doc-mvwxcas3dom3, D3; routes/odata.ts).
 *   2026-11-01 — Section 5: the ODPS sheet's address (odps_url) and aimeat_datapackage_withdraw, after
 *     which the feed answers 410 (plan doc-mvwxcas3dom3, D0.1 and D0.3; routes/odata.ts).
 *   2026-10-21 — Section 5: only a PRIVATE package needs storage:read for the person's agent or app,
 *     not every non-public one (the restore round of secaudit 2026-10 v41).
 *   2026-10-21 — Section 5: the person's agent or app reads a non-public package only with
 *     storage:read, and a pinned earlier version keeps the level it was published at (secaudit 2026-10
 *     v41 and v42, routes/odata.ts, services/datapackage/store.ts).
 *   v1.0.1 — 2026-10-15 — Fiscal years: the overlap check is per company (feature-list audit #148).
 *   2026-10-15 — The OData passage says a table over 5 000 rows is paged with @odata.nextLink (feature-list audit #151, #193).
 *   v1.0.0 — 2026-10-12 — Initial (docs audit phase 5a).
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const BOOKKEEPING_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-bookkeeping',
  visibility: 'public',
  skillMd: `---
name: aimeat-bookkeeping
description: How to help a person keep the books of a small business on their AIMEAT node. Invoices from draft to sent to paid with aimeat_finance_invoice (finding the buyer by name, numbering, the payment reference, e-invoice and Peppol, PDF, email, credit notes), the VAT report, profit and loss and the voucher journal with aimeat_finance_report, booking a receipt and correcting it by reversal with aimeat_finance_voucher, fiscal years and locking, exports for an accountant and giving an accountant read access, the company an invoice is sent as, Stripe payments marking an invoice paid, and publishing open data as a data package with an OData feed. Says which parts are tools and which are REST only. Use when a person says "invoice Virtanen for 12 hours", "send an invoice", "has Virtanen paid", "book this receipt", "what is my VAT for the quarter", "give my accountant access", "export the books", or "publish this data so Excel can read it".
license: MIT
metadata:
  audience: agent
---

# Keeping the books on the node

**What the person gets.** Their invoices, receipts and reports are stored next to the rest of their work,
owned by them: an invoice is numbered and its totals computed by the node, every booking is kept and
corrected only by a counter-booking, their accountant reads the books with their own account, and the
exports are files any bookkeeping program reads.

## Before you start: can you reach it?

- **Invoices are a tool: \`aimeat_finance_invoice\`.** Its actions are \`buyers\`, \`draft\`, \`update\`,
  \`delete\`, \`send\`, \`deliver\`, \`delivery_status\`, \`mark_paid\`, \`credit_note\`, \`list\` and \`get\`.
  Reading needs \`finance:read\`, everything else \`finance:write\`. The same tool carries quotes
  (\`kind: "quote"\` and \`to_invoice\`) and payment reminders (\`reminders\`, \`remind\`,
  \`send_reminder\`); sending a quote or a reminder needs \`outbound:send\` as well. The skill
  \`aimeat-quote-to-payment\` takes a sale through those steps.
- **The reports are a tool: \`aimeat_finance_report\`** (\`finance:read\`): \`vat\`, \`pnl\`, \`vouchers\`,
  \`voucher\` and \`vat_codes\`.
- **Receipts are a tool: \`aimeat_finance_voucher\`** (\`finance:write\`): \`book\`, \`attach\` and
  \`reverse\` (section 3).
- **Still REST only**, under \`/v1/finance/\`: fiscal
  years and locking, the file exports and the accountant grant. An agent that holds a token and can
  make HTTP calls uses them as below. An AI connected only over MCP cannot: say so plainly, and tell
  the person where they do it (the P&L page, \`/v1/profile?tab=pnl\`).
- **Companies** (\`aimeat_company_*\`) and **data packages** (\`aimeat_datapackage_*\`) are MCP tools.
- When a tool answers that a permission is missing, give the person the address in the answer; they
  allow it with one press.
- The books belong to the person behind the session: the person, their agents and their apps with a
  finance grant see the same books, and nobody else does. An invoice that is not theirs answers 404.
- **Euro only.** Another currency is refused (422 \`UNSUPPORTED_CURRENCY\`). The VAT codes are
  Finland's: read them with \`aimeat_finance_report\` report \`vat_codes\` (\`date\` gives the codes
  valid that day).

## 1. The company an invoice is sent as

A person who sends invoices as a company registers it once: \`aimeat_company_create\` with \`name\` and
the legal identity (\`business_id\`, \`vat_id\`, \`vat_status\`, address, \`email\`, \`iban\`, \`bic\`,
\`einvoice_address\`, \`einvoice_operator\`, and \`peppol_id\`: the company's Peppol id, for a Finnish
company \`0216:\` and its OVT code, e.g. \`0216:003712345671\`). \`aimeat_company_update\` changes it,
\`aimeat_company_list\` lists them. An invoice drafted with \`company_id\` takes the seller's details
from that record; a \`seller\` block in the draft wins over it. Write only details the person stated:
these are printed on every invoice.

**Is the company in the VAT register?** Ask before its first invoice, and write the answer to
\`vat_status\`: \`registered\` or \`not_registered\`. A small business can be outside the register. Its
invoices and quotes may then show no VAT rate and no VAT amount, and the node leaves both out of the
PDF and the e-invoice. Give every line the code \`fi-exempt\`: a line with a rate is refused (422
\`SELLER_NOT_VAT_REGISTERED\`). When the company joins the register, change \`vat_status\`; a draft
made before that is refused at the send (409 \`SELLER_VAT_STATUS_CHANGED\`) until its lines get their
VAT codes again. An empty \`vat_status\` means nobody has said, and invoices show VAT as before.

**A company's own e-invoice account.** By default every company's e-invoices go out through the
server's account at the e-invoice operator. With Maventa a company can send from its own account:
\`PUT /v1/companies/{id}/einvoice-account\` with \`account_id\` and \`key\` (REST only; the key is stored
encrypted and no read returns it), \`GET\` to read it and \`DELETE\` to remove it. The answer's
\`sends_from\` says which account this company's e-invoices go out from now: \`company\`, \`node\` or
\`none\`, and \`own_account_possible\` whether this server allows one.

## 2. An invoice, from draft to paid

All of this is \`aimeat_finance_invoice\`; the action is named at each step.

1. **Find the buyer.** When the person names the buyer ("invoice Virtanen"), \`buyers\` with \`q\`
   looks among their earlier invoices, and among their contacts when you may read contacts. One
   match: use its \`party\`, or pass \`buyer_name\` to the draft. Several (\`BUYER_AMBIGUOUS\`): ask
   which one. None (\`BUYER_NOT_FOUND\`): ask for the buyer's details and send them as \`buyer\`.
   \`has_einvoice_address: false\` means the buyer cannot get an e-invoice yet: say so, and ask for
   their e-invoice address and operator, or their Peppol id (\`peppolId\`).
2. **Draft:** action \`draft\` with \`company_id\` (or \`seller\`), \`buyer\` or \`buyer_name\`, and
   \`lines\` (each: \`description\`, \`quantityMilli\` in thousandths, so 12 hours is 12000, \`unit\`,
   \`unitPriceMinor\` in cents without VAT, \`vatCodeId\`), and optionally \`payment_terms_days\` and
   \`notes\`. **The node computes every amount**; never send totals. \`update\` changes the fields you
   send on a draft and \`delete\` removes one; nothing after the draft can be changed.
3. **Check the draft** and the totals the node computed. When the person's request or your task covers
   sending this invoice, go on to step 4; otherwise show it to them and ask first. The
   answer's \`delivery\` says which ways of sending would work now and why one would not: tell the
   person when the e-invoice is not possible, in their words, before they choose. The PDF of a draft
   (\`GET /v1/finance/invoices/{id}/pdf\`, "Preview as PDF" on the page) is a preview marked LUONNOS: it
   has no number and no due date, and it is not for the buyer.
4. **Send:** action \`send\` with \`content_hash\`, the one the answer that you read or showed had: a draft that
   changed since answers \`INVOICE_CHANGED\` and nothing goes out, so show the draft again. And
   \`delivery_method\`:
   - \`finvoice\`: delivered as an e-invoice through the node's e-invoice operator, over the Peppol
     network when the buyer has a Peppol id. When it cannot be delivered the send is refused and
     the invoice stays a draft: \`FINVOICE_OPERATOR_NOT_CONFIGURED\` means this server has no
     e-invoice operator, which the person who runs the server sets, so offer email instead;
     \`MISSING_EINVOICE_ADDRESS\` means the buyer's address is missing, so add it with \`update\`;
     \`EINVOICE_SELLER_NOT_CONFIRMED\` and \`EINVOICE_SENDER_NOT_SIGNATORY\` mean this server sends
     e-invoices from its own account only for a company a public register confirms and for its
     confirmed signatories: the message says what the person can do, and email works as before.
     When the operator refuses a submission the invoice is already sent: \`deliver\` submits it
     again, and \`delivery_status\` asks the operator how the delivery went. An invoice the operator
     has, or may have (\`ALREADY_SUBMITTED\`, \`DELIVERY_UNKNOWN\`), goes a second time only with
     \`again: true\`: send it when the person's request covers a second sending, otherwise ask first, because the buyer could pay it twice.
   - \`email\`: records the method; the mail itself is sent with \`aimeat_mail_send\` and the
     \`invoice_id\` (needs \`outbound:send\`, and \`finance:read\` for the invoice), which attaches the PDF and the e-invoice file. Over REST,
     \`POST /v1/finance/invoices/{id}/mail\` (\`finance:write\` and \`outbound:send\`) mails a numbered
     invoice to the buyer's email address with both files, as the company it was made as.
   - \`manual\`: the person delivers it themselves (\`GET /v1/finance/invoices/{id}/pdf\` is the PDF).
   Sending gives the invoice its number and payment reference (\`reference_style\`: \`fi\`, the
   default, or \`rf\` for the international form), takes the VAT rates valid on the invoice date, and
   fixes the due date from the payment terms. A sent invoice never changes.
   Only when the person asked to send without looking first: \`draft\` with \`send_now: true\` and
   \`delivery_method\` does both in one call.
   **A send by you goes out at once** unless the person chose to approve each send their agents ask
   for. Then the answer has \`waiting_for_owner\` (over REST, 202 with \`sent: false\`), nothing was
   sent and the invoice stays a draft. The person was told; say that it waits for them on the Profit &
   loss page under Invoices (\`/v1/profile?tab=pnl#pnl-invoices\`), where they send or decline it.
   Their yes covers the way they approved. When they approved an email, \`deliver\` waits for them too,
   and when they approved an e-invoice, a mail of the invoice does: \`aimeat_mail_send\` with that
   \`invoice_id\` answers \`INVOICE_APPROVAL_REQUIRED\` and nothing is sent. A new try the same way does
   not wait.
   \`GET /v1/finance/settings\` says whether a send waits (\`send_waits_for_owner\`) and holds the
   payment reminder choices (\`reminders_propose\`, \`reminders_after_days\`, \`reminders_auto_send\`);
   only the person, signed in themselves, changes them.
5. **Paid:** action \`mark_paid\` (optionally \`paid_at\`). It books the income voucher into the books of the company the invoice was sent as, and a second
   call changes nothing. When the person takes payment with their own Stripe account and the payment
   includes the invoice's reference, the node marks it paid by itself when the sum and the currency are
   the invoice's own. Another sum is booked as income, the invoice stays open and the person is told.
   The first payment Stripe reports for an invoice the person had marked paid is taken as the same
   payment when its sum and currency are the invoice's own. Any other payment for a paid invoice is
   booked as income of its own. The person is told in both cases, in case the customer paid twice.
6. **Correct a sent invoice** with a credit note: action \`credit_note\`, then \`send\` the credit note
   like an invoice. The draft credits the whole invoice; \`update\` its lines to credit a part, and
   the buyer owes the rest. The original reads \`credited\` when nothing of it is left. A credit note
   over what is left is refused (\`CREDIT_TOO_LARGE\`).

Action \`list\` answers one line per invoice (filters \`status\`, \`type\`, \`from\`, \`to\`,
\`company_id\`); \`get\` answers one in full. An unpaid invoice past its due date reads \`overdue\`: say
those first when the person asks how things stand. Action \`reminders\` lists the overdue invoices
with the payment reminder the node proposed once an invoice was late enough; the skill \`aimeat-quote-to-payment\` says how
one is written and sent.

An agent with an HTTP client reaches the same operations under \`/v1/finance/invoices\` and
\`GET /v1/finance/buyers\`.

## 3. The voucher journal

Every booking is a voucher: one gross amount, \`income\` or \`expense\`, with its VAT broken down by
code. Paid invoices, sales made on the node and Stripe payments book their own vouchers, one income per
payment, so do not book them again by hand. Read the journal with
\`aimeat_finance_report\` report \`vouchers\` (and \`voucher\` for one).

**"Book this receipt"**, with \`aimeat_finance_voucher\`:

1. Store the receipt's picture or PDF with \`aimeat_storage_upload\` and keep its key.
2. Read the receipt: the date, the seller, the total, how it was paid, and the gross amount per VAT
   rate. Take the VAT code ids from \`aimeat_finance_report\` report \`vat_codes\` with the receipt's
   date. Ask for what the receipt does not show; never guess an amount or a rate.
3. Call \`book\` with \`dry_run: true\`: \`date\`, \`description\`, \`direction\` (\`expense\` for a
   purchase), \`amount_minor\`, \`vat\` (one \`{ vatCodeId, grossMinor, vatMinor }\` per rate, with
   \`vatMinor\` when the receipt prints it; leave out of an expense the VAT that is not deductible), \`counterparty\`, \`payment_method\` (\`cash\`, \`card\`,
   \`transfer\` or \`other\`), \`attachments\` with the key, and \`company_id\` when the entry belongs to
   a company of theirs. Nothing is stored. \`VAT_TOTAL_MISMATCH\`, \`VAT_AMOUNT_MISMATCH\` and \`INVALID_VAT_BREAKDOWN\` mean the
   receipt was read wrong: read it again.
4. Show the person the entry in their words, with whose books it goes into (\`books\`). When the answer
   has \`companies_to_choose\`, ask which company paid and send its \`company_id\`: a receipt seldom names
   the buyer, and an entry with no company is in no company's reports. Every company keeps its own
   books, with its own voucher numbers and fiscal years. When the answer has \`possible_duplicates\`, ask whether
   this receipt is already in the books. \`files_not_found\` means the picture was not stored.
5. When their request or your task covers the entry and nothing in it is unclear, or after their yes,
   call \`book\` again without \`dry_run\` and give them the voucher number.

A file that arrives later goes on the voucher with \`attach\` (\`id\`, \`files\`). Over REST the same is
\`POST /v1/finance/vouchers\` (with \`source\`: \`receipt\` or \`manual\`) and \`POST .../attachments\`.

- **Say when a payment was cash.** The EU anti-money-laundering regulation (2024/1624, art. 80) forbids
  a business to take or make a cash payment of more than 10 000 euros, also in linked payments to one
  party. A cash voucher over that is listed for the operator on the Compliance page (section 13); tell
  the person before booking one.

- **A voucher is never edited or deleted.** A mistake is corrected with action \`reverse\` (\`id\` and a
  \`reason\`), which books the counter-voucher, and then the right voucher is booked. A voucher is
  reversed once (409 \`ALREADY_REVERSED\`).
- **Fiscal years.** The first booking of a day that no year holds makes one: the calendar year when the
  books have no year yet, otherwise the twelve months that follow the books' own rhythm. Others are made
  with \`POST /v1/finance/fiscal-years\` (\`company_id\` names the company). A year belongs to one company: two companies may have years for
  the same days, and one company's years may not overlap (409 \`FISCAL_YEAR_OVERLAP\`). When the accounts for a year are closed, the person locks it
  (\`POST /v1/finance/fiscal-years/{id}/lock\`, the person in their own session): after that nothing
  is booked or sent into it (409 \`FISCAL_YEAR_LOCKED\`). This is how the books stop changing.
- There is no chart of accounts and no double-entry journal here. An accountant who keeps one imports
  the export.

## 4. Reports and the accountant

- \`aimeat_finance_report\` report \`vat\` with \`from\` and \`to\` as months (YYYY-MM): VAT for the
  period, by code, and the VAT payable.
- \`aimeat_finance_report\` report \`pnl\`: profit and loss for the period, with income and expenses counted
  without VAT (the VAT is in the VAT report). The person sees it on the
  profile's P&L tab (\`/v1/profile?tab=pnl\`).
- Both take \`company_id\` for one company's books, and \`company_id: "own"\` for the entries of no
  company. The law keeps the books of a company the person deleted: its id still reads them. The person sees the same on the Profit & loss page (\`/v1/profile?tab=pnl\`), where they
  choose the company and open an entry to see the picture of its receipt. The AI cost in \`pnl\` is still the whole
  account's. Amounts are cents of the report's \`currency\`: say them in euros. When the period has more
  than one currency, \`byCurrency\` has a set of figures for each: say each one, and never add them.
- Exports (REST only): \`GET /v1/finance/export/vouchers.csv\`, \`/export/invoices.csv\` and \`/export/finvoice.zip\`.
- **An accountant reads the books with their own account** on the same node:
  \`POST /v1/finance/accountants\` (the person in their own session) gives read access, and
  \`DELETE /v1/finance/accountants/{name}\` takes it away. The accountant sees the clients who gave
  them access with \`GET /v1/finance/clients\` and reads each one's books with \`?owner=\`, or with
  \`owner\` on the reading actions of the two tools. An accountant never writes a client's books.

## 5. Open data: a data package and its OData feed

When the person wants to publish a table (a price list, opening hours, open statistics) so that other
programs read it:

- \`aimeat_datapackage_publish\` with a \`name\` and \`resources\` (each a table: \`name\`, \`rows\`,
  optionally \`schema\`), plus \`title\`, \`description\`, \`license\` and \`sources\`. Each publish is a
  new version with a permanent address; an ODPS description of the product goes with it (\`odps_url\`
  in the answer), and it says who may read the package.
- \`aimeat_datapackage_export\` reads a package back as CSV, JSON or an address.
- \`aimeat_datapackage_withdraw\` takes a package back: the feed, the files and the export answer that
  it was withdrawn (410), and it leaves the catalogue. Publishing a version again restores it.
- **The OData feed** is \`/v1/odata/{owner}/{name}\`: one entity set per table, with \`$metadata\`, and
  \`$select\`, \`$top\`, \`$skip\`, \`$filter\`, \`$orderby\`, \`$count\` and \`$format\`. Excel, Power BI
  and other OData clients read it directly. A table over 5 000 rows comes in pages: each answer
  has \`@odata.nextLink\` to the next one, and the clients follow it by themselves.
  **It needs no sign-in**: it is as open as the package.
  Never publish anything private there, and tell the person that before you publish.
- A package that is not public is read with a sign-in. A PRIVATE package, the person's own and
  published for nobody else, is read by an agent or an app of the person, through the feed or
  \`aimeat_datapackage_export\`, only with \`storage:read\` (an app can hold the permission for that
  package alone instead, \`datapackage:read:<name>\`); without it the feed
  answers 403 naming that permission, and you ask the person for it. An earlier version named with
  \`?version=\` opens only at the level it was published at: a version published for members before
  the package went public stays for members.
- **To give one outside reader the package** (an accountant's Power BI, a partner's program, someone
  with no account here), share it by name: \`aimeat_party\` action \`share\` with the reader's name, the
  package, the purpose and \`days\`. The reader gets a key and a connection file, and signs in to the
  feed with HTTP Basic (user \`<owner>/<name>\`, password the key). Tell the person until when, that
  ending the share stops the next read, and that copies already taken stay with the reader.
- **To sell the package** (by the month, or by the read), \`aimeat_datapackage_sell\` with the money
  price and the usage terms lists it on EXCHANGE. A buyer with an account reads the feed with their own
  token and pays each read or month through their contract; a buyer with no account buys on the
  provider's card page and gets a key for HTTP Basic, as an outside reader does. A reader the package's
  own audience already admits reads free, so a package for sale is one that is not public.
- **To offer the package to a data space** (a partner's Catena-X or Gaia-X connector, any Eclipse
  Dataspace Protocol 2025-1 participant): the operator turns the Dataspace Protocol on for the
  server, and the person gives the partner the server's address. The partner's connector reads the
  catalogue (public packages, packages shared with that participant, packages for sale), asks for one,
  and the request waits for the person: \`aimeat_dataspace\` action \`list\` with \`waiting\` true shows
  who asks for what, \`approve\` agrees, \`decline\` refuses or ends an agreement in force. To let one
  package agree on its own to offers within its published terms, \`settings\` with the package and
  \`auto_agree\` true; a package for sale always waits, because its price is invoiced outside the
  server. After the agreement the partner pulls the rows over the feed with a token that reads that one
  package and stops when the agreement ends. Tell the person that copies already taken stay with the
  partner.

## How it goes stale

The books are meant to stay: vouchers are kept, corrected by reversal, and closed by locking the
year. What goes stale is the work around them: drafts never sent, invoices overdue, a year left
unlocked after the accounts were closed. When the person asks how the business is doing, name those.
`,
};
