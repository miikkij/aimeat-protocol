# Bookkeeping: what the operator sets

Invoices, the voucher journal, VAT and profit reports work on every node without any setting. A
person's AI learns to use them from the built-in skill `aimeat-bookkeeping`
(`GET /v1/skills/aimeat-bookkeeping?scope=node`). This page is what an operator sets around them.

## E-invoice delivery

An invoice sent with `delivery_method: "finvoice"` goes to an e-invoice operator. The node needs one:

| Setting | What it is |
|---|---|
| `AIMEAT_FINVOICE_OPERATOR` | `maventa` for Maventa, `rest` for a gateway of your own, `mock` for testing; unset means no e-invoice delivery |
| `AIMEAT_FINVOICE_OPERATOR_URL` | `rest`: the gateway's address. `maventa`: leave unset for production, or `https://ax-stage.maventa.com` for Maventa's test environment |
| `AIMEAT_FINVOICE_OPERATOR_KEY` | `rest`: the gateway's key. `maventa`: the user API key of your Maventa account |
| `AIMEAT_FINVOICE_MAVENTA_COMPANY_ID` | `maventa`: the company id (UUID) of your Maventa account |
| `AIMEAT_FINVOICE_MAVENTA_VENDOR_KEY` | `maventa`: the vendor API key Maventa issues to a software partner |
| `AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY` | whose invoices the node's own account carries: `false` (default) every seller's, `true` only confirmed companies', see below |

They are also on the admin Config page (`commerce.finvoice_*`). There the operator, the key, the
Maventa company id and the vendor key can be changed; a new operator takes effect after a restart.
The gateway address is set in the environment only, because the key is sent there
(`aimeat/src/services/config/internal/schema-features.ts`). Without an operator, sending as an e-invoice
answers 503 `FINVOICE_OPERATOR_NOT_CONFIGURED`, and the person can still send by email or by hand.
Formats and the adapter: `aimeat/src/services/finance/finvoice-operator.ts`.

**Maventa.** The node sends the Finvoice document to Maventa's API (`https://ax.maventa.com`), which
delivers it to the buyer's e-invoice operator, or over the Peppol network when the buyer has a Peppol
id. Paper and email delivery by Maventa are switched off in every call, so an e-invoice either goes
as an e-invoice or is reported as failed. You need a Maventa account for your company and a vendor
API key, which Maventa gives to a software partner on request. A company without an account of its
own sends from the node's account, so on a node with several companies set each company's own
Maventa account (this works with `maventa` and the vendor key set, not with `rest`): on the company's page, section E-invoice address, or with
`PUT /v1/companies/{id}/einvoice-account` (`account_id` and `key`; `GET` answers which account the
company sends from, `DELETE` removes it). The company's key is stored encrypted and no read returns
it; the node refuses to store it without an encryption key. The vendor key stays the node's
(`aimeat/src/services/company/company-einvoice-account.ts`). **The adapter was written from Maventa's public documentation and has not been tried with a
Maventa account**: try it against the test environment before production use, and check the first
invoices in Maventa's own view. The account's keys stay in the node's configuration; Maventa's
answers go to the node log with key-shaped text removed, and the person who sends an invoice gets a
fixed sentence.

**Whose invoices the node's own account carries.** By default it carries the invoice of every seller on
the node who has no account of its own, and the name on the invoice is the one the seller gave. Set
`AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY=true`, or switch it on on the admin Config page
(`commerce.finvoice_shared_account_confirmed_only`, takes effect at once), and the account carries an
invoice only when both of these hold: a public register (YTJ or VIES) has confirmed the seller with the
name and the ids that are on the invoice, and the account it is sent for is on that company's confirmed
list of signatories. An agent sends in the name of its owner, so the owner is the one who must be on the
list. A refusal is 403 `EINVOICE_SELLER_NOT_CONFIRMED` or `EINVOICE_SENDER_NOT_SIGNATORY`, comes before the
invoice gets its number, and says what the person can do: check the company or confirm the signatories on
the Companies page, send by email, or set the company's own e-invoice account, which this setting never
limits. The check needs `AIMEAT_COMPANY_REGISTRY_LOOKUP`. Two limits: the signatories are confirmed by the
company's own account from the extract it added, and the node does not verify that extract with the
register; and the bank account number on the invoice is not checked
(`aimeat/src/services/finance/internal/shared-einvoice-account.ts`).

An e-invoice that cannot be delivered (no operator, no e-invoice address or Peppol id for the buyer,
no bank account for the seller) is refused before the invoice gets its number, so it stays a draft
that can still be changed.

## Email delivery

An invoice sent by email goes through the node's outgoing mail (`POST /v1/outbound/send` with the
invoice), so the node's mail settings (an SMTP server, or a Microsoft 365 mailbox with
`AIMEAT_EMAIL_TRANSPORT=graph`), or the sending company's own SMTP settings
(`/v1/companies/{id}/smtp`), must work. The node's own are on the admin Email tab.

## Payments that mark an invoice paid

A seller who takes payments with their own Stripe account sets their payment provider credentials
(`aimeat_commerce_psp_set`), and points their Stripe webhook at `POST /v1/commerce/webhooks/stripe/{owner}`. A payment that
includes the invoice's reference marks the invoice paid and books the voucher. The node needs no Stripe
setting of its own for this; it uses each seller's own keys.

## Company addresses

A person registers their company once, and its invoices take the seller's details from it. When the
node gives companies a public front page of their own (`<company>.co.<your domain>`), the operator sets
the company host: `AIMEAT_CO_HOST` and `AIMEAT_CO_ORIGIN_ENABLED`, with the wildcard name and
certificate described in [production deployment](production-deployment.md#names-and-certificates).

## The open data feed

A published data package answers as an OData feed at `/v1/odata/{owner}/{name}`. **The feed needs no
sign-in** and allows any origin to read it, because a package is published to be read. It reads at
most a fixed number of rows per request. Nothing to set; know that it is public when you decide what
your node offers.

## What the operator does not set

There is no node-wide company identity, VAT setting, currency or numbering: identity comes from each
company record, the currency is euro, the VAT codes are Finland's (dated, so a rate change takes effect
on its day), and numbering is per owner and per company.
