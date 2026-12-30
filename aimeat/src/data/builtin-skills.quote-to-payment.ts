/**
 * @file src/data/builtin-skills.quote-to-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-quote-to-payment` built-in skill: how an AI takes one request ("make Bob
 *   a quote for the kitchen renovation") through the whole chain: the quote, the customer's
 *   acceptance through an emailed link, the invoice made from the accepted quote, its sending, the
 *   payment, and the reminder when the invoice goes unpaid.
 *
 *   WHY IT EXISTS. Each step is an action of aimeat_finance_invoice, and a tool description says
 *   what an action does, never which one comes next or where the person has to say yes. This skill
 *   is the order of the steps and the three places the chain stops for the person.
 *
 *   WHAT IT MUST AGREE WITH. tool-catalog/definitions/finance.ts (the actions and their inputs),
 *   services/quotes/quote-service.ts and quote-requests.ts (states, numbering, the send, the mail,
 *   acceptance, the invoice draft), services/docsign/email-link.ts (what the acceptance is and is
 *   not, the link's rules), services/payment-reminders/reminders.ts (when a reminder is proposed,
 *   the gap, the rounds, who sends), services/finance/send-approval.ts (a send waits for the owner),
 *   and builtin-skills.bookkeeping.ts (the invoice steps it points to).
 * @structure QUOTE_TO_PAYMENT_SKILL_ENTRY
 * @usage import { QUOTE_TO_PAYMENT_SKILL_ENTRY } from './builtin-skills.quote-to-payment.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — A reminder's text written without outbound:send waits for the person (security review portion 73).
 *   2026-12-24 — A reminder written before a credit note is approved again with the new sum (Jouni, 2026-12-24).
 *   2026-12-23 — A quote's send names the draft that was shown (content_hash), and the customer's link works
 *     until the next mail has left (security review portion 44).
 *   2026-12-23 — The reminder's send names the text the person read (text_hash), and a reminder that did not
 *     go out says why.
 *   2026-12-23 — A company outside the VAT register quotes without VAT.
 *   2026-12-23 — The language of a quote and its mail: the seller's country.
 *   2026-12-06 — A quote by an agent goes out at once unless the person chose to approve each send.
 *   2026-12-06 — Read against the code: MISSING_EMAIL names the refusal, a quote goes out at once when the owner allowed agents
 *     to send, a new link ends the earlier one, and the link is used up by the acceptance, not by reading.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const QUOTE_TO_PAYMENT_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-quote-to-payment',
  visibility: 'public',
  skillMd: `---
name: aimeat-quote-to-payment
description: How to take a sale from a quote to the payment for a person who runs a small business on their AIMEAT node, from one request. Make the quote with aimeat_finance_invoice (kind "quote"), send it to the customer by email with a link they accept through without an account, turn the accepted quote into an invoice, send the invoice, see whether it is paid, and write the payment reminder when it is not. Says where the chain stops for the person's yes and what the customer's acceptance is. Use when a person says "make Bob a quote for the kitchen renovation", "send a quote", "has Bob accepted the quote", "invoice the accepted quote", "who has not paid", "write a payment reminder", or "remind Bob about the invoice".
license: MIT
metadata:
  audience: agent
---

# From a quote to the payment

**What the person gets.** They say one sentence, and the sale moves on its own as far as it can: the
customer gets the quote by email and accepts it with one press, the invoice is ready the moment they
accept, and an unpaid invoice comes back with a reminder already written. Three things go
to the customer: the quote, the invoice and a reminder. Send each when the person's request or your task
covers it; otherwise show it and ask first.

Everything here is one tool, \`aimeat_finance_invoice\`. Invoices themselves (the buyer lookup, the
ways of sending, credit notes, the books) are in the skill \`aimeat-bookkeeping\`: load it for step 4.

## The chain

1. **The quote draft.** Action \`draft\` with \`kind: "quote"\`: \`title\` (what the work is, "Kitchen
   renovation"), \`company_id\` (the company it is made as, \`aimeat_company_list\`) or \`seller\`,
   \`buyer\` or \`buyer_name\` (looked up among earlier invoices and contacts, as for an invoice), and
   \`lines\` exactly as on an invoice (\`description\`, \`quantityMilli\` in thousandths,
   \`unit\`, \`unitPriceMinor\` in cents without VAT, \`vatCodeId\`). Optional \`valid_days\` (default
   14) and \`payment_terms_days\` for the invoice that follows. The node computes every sum. The
   buyer needs an **email address**: without one the send is refused (\`MISSING_EMAIL\`), so ask for
   it now. A company outside the VAT register (\`vat_status: "not_registered"\` on its record) quotes
   and invoices with \`vatCodeId: "fi-exempt"\`, and its documents show no VAT; when the record does
   not say, ask, and write the answer with \`aimeat_company_update\`.
   Ask the person for what you do not know (hours, prices, materials); never invent a price.
2. **Check the quote.** When their request or your task does not cover sending it, show it and wait for the person's yes. Give the lines, the total (with VAT, when there is any) and
   how long it is valid. \`update\` (kind "quote") changes a draft; a sent quote never changes.
3. **Send:** action \`send\` with \`kind: "quote"\` and \`content_hash\`, the one the draft you showed had:
   a draft that changed since answers \`QUOTE_CHANGED\` and nothing goes out, so show it again. The quote gets its number (T-0001, its own series),
   and the customer gets a mail with the PDF and a personal link. The PDF and the mail are in the
   language of the seller's country: Finnish in Finland, Spanish in a Spanish-speaking country,
   English elsewhere. A quote keeps the language it was sent in. When the answer has
   \`waiting_for_owner\`, nothing was sent: the person chose to approve each send themselves, so tell
   them the quote waits on the Profit & loss page under Quotes (\`/v1/profile?tab=pnl#pnl-quotes\`).
   Without that choice it goes out at once; it is the same setting as for invoices (under Invoices
   on that page). When
   \`mail.sent\` is false the quote has its number and the mail did not leave: say why
   (\`mail.message\`), and \`deliver\` with kind "quote" mails it again with a new link; the earlier
   link stops working when the new mail has left, and works until then.
4. **The customer accepts.** They open the link, read the quote and press one button; no account. The
   node then makes the **invoice draft by itself** and tells the person. \`list\` with kind "quote"
   shows where each quote stands: \`sent\`, \`accepted\` (with \`invoice\`), \`expired\`. \`to_invoice\`
   with the quote's id answers the invoice draft of an accepted quote, and makes it when it is
   missing. From here it is an ordinary invoice draft: when their request or your task covers sending it, or
   after they saw it and said yes, \`send\` it as the skill \`aimeat-bookkeeping\` says (e-invoice, email or by hand).
5. **Paid or not.** \`list\` shows each invoice's status; an unpaid one past its due date reads
   \`overdue\`. \`mark_paid\` books a payment the person tells you about.
6. **The reminder.** \`reminders\` lists the overdue invoices with how many days late each is and its
   reminder. The node proposes one from a plain template when an invoice is late enough (the person
   sets the days; 7 by default). Write it properly with \`remind\` (the invoice's id, \`message\`,
   optional \`subject\`): the person's own tone and the customer's language, polite, the invoice
   number, the sum, the due date, how to pay, and that the message can be ignored if the payment is
   already on its way. No threats and no fees the person did not ask for. **Show the text when
   their request or your task does not cover sending it, and wait for the person's yes.** They send it on the Profit & loss page under Payment reminders
   (\`/v1/profile?tab=pnl#pnl-reminders\`); \`send_reminder\` sends it for you only when they allowed
   reminders to go out without approval, and otherwise answers \`waiting_for_owner\`. Send it with
   \`text_hash\`, the \`textHash\` of the reminder you showed: a text that changed since answers
   \`REMINDER_CHANGED\` and nothing is mailed. When \`creditedAfterText\` is set, a part of the invoice
   was credited after the text was written, and the text may name the old sum (\`beforeMinor\`; the
   customer now owes \`nowMinor\`): write it again with the new sum and show it, because the old text
   does not leave until the person has approved it with the new sum. A reminder with \`failed\` did
   not go out; tell the person why (\`failed.message\`), and with \`SEND_UNKNOWN\` ask them to look in their Sent folder first.

## What the customer's acceptance is

Say it as it is, to the person and in anything you write for the customer. The node records that the
quote was **accepted through the link sent to the customer's email address**: the address and the
time, sealed by the node. Whoever can read that mailbox can accept. It is an electronic acceptance and
enough for ordinary sales between parties who know each other. It is **not a qualified electronic
signature**, and never call it a signature that proves who pressed the button. When the person needs
that, the customer signs with an account and a passkey or with an EU Digital Identity Wallet
(\`aimeat_docsign_request_create\`).

## Rules the node holds, so you do not trip on them

- The link accepts **once** (the customer may open and read the quote before that), stops working
  when the quote's last valid day ends, and opens that one quote. A wrong, used or expired link all answer the same refusal; the customer asks the person
  for a new one, and \`deliver\` with kind "quote" mails it.
- An expired quote cannot be accepted. Make a new quote; the old one stays as a record.
- An invoice gets one reminder proposal at a time, the next one 14 days after the last was sent or
  dismissed, and three at most. After the third, the person decides what happens with the customer.
- A quote is not part of the books: it is in no VAT report and no accountant's export. The invoice
  made from it is.
- A quote or an invoice that is not the person's answers \`NOT_FOUND\`. The customer's email address
  is shown to the person only.
- Sending a quote or a reminder needs \`outbound:send\` beside \`finance:write\`. When a tool answers
  that a permission is missing, give the person the address in the answer. A reminder whose text you
  write without \`outbound:send\` waits for the person, also when they let reminders go out without approval.

## Report to the person

One or two sentences, in their language, with what happens next: "The quote for Bob is ready:
8 400 € with VAT, valid 14 days. Shall I send it?" Then: "Sent. Bob has the quote in his email; when
he accepts, the invoice is ready for you to send." Ids and action names stay out of what you say.
`,
};
