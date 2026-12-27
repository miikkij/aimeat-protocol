/**
 * @file src/data/builtin-skills.app-payments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How an app on an AIMEAT node takes money: the text of the Atelier platform section
 *   `payments` (services/builder/atelier-platform.ts) and the built-in skill `aimeat-app-payments`,
 *   which is the same text with the steps the person's own AI runs.
 *
 *   It exists because on 2026-12-01 nothing an app builder reads said how. The platform index named
 *   payments in one line and had no section; the app templates had no payment pattern; the calls
 *   were described only in a library registry entry. The first app that sold one thing once built a
 *   payment link whose return address could not be the app, a payment check and a signing key in an
 *   extension, and a test that accepted the owner's own demo path on the live address.
 *
 *   The facts come from services/app-record/products.ts and commerce/product-sale.ts (one thing sold once),
 *   services/app/internal/sale-readiness.ts (the check), commerce/membership-sale.ts and
 *   static/sdk-libs/iam/membership.js (a membership), commerce/subscriptions.ts (a plan of the app's
 *   extension) and static/sdk-libs/commerce/ (the calls). test/unit/app-payments-guide.test.ts holds
 *   every AIMEAT.commerce and AIMEAT.iam.membership call named here to the libraries' own source.
 * @structure PAYMENTS_SECTION · APP_PAYMENTS_SKILL_ENTRY
 * @usage import { PAYMENTS_SECTION, APP_PAYMENTS_SKILL_ENTRY } from './builtin-skills.app-payments.js';
 * @version-history
 *   2026-12-25 — ACCOUNT_GONE: the seller deleted their account during the payment (security review portion 58).
 *   2026-12-22 — A test payment for a membership or a plan stops opening it on a live key too; what a refund
 *     does to each kind, a hidden app's plan, a closed account, and a guest sale without mail or a free seat
 *     (security review portion 34).
 *   2026-12-26 — The same 404 for an app only its owner opens.
 *   2026-12-16 — The 404 a hidden app's product list and new purchases answer (security review portion 22, C2).
 *   v1.1.0 — 2026-12-08 — APP_IN_CUSTODY, and a purchase still opens an app that moved to another owner
 *     (services/app-rights/former-names.ts).
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */

/** The Atelier platform section `payments`. Headed `##`, because the Atelier text is cut at `## `. */
export const PAYMENTS_SECTION = `## Payments: what the app sells, and the path that already exists

The node already takes the money: Stripe's own card page on the app OWNER's Stripe account, a return
to the page that opened it, the payment read back from Stripe, a refund that ends what was bought.
Your work is to say what is sold and to ask the node whether it is paid. Never build a payment link,
a payment check, a signing key, a return page on another app, or a demo unlock of your own: each of
those has already cost a build here.

**Settle four things with the owner before any code.** (1) What is sold, in the words the buyer reads
on the card page. (2) The price and the currency (EUR or USD). (3) Which app sells it: the card page
comes back to the page that opened it, so the sale is in the app that shows the paid thing. (4) Who
buys: somebody with no account, or a signed-in person.

**Then one row is yours:**

| The app sells | The owner declares | The page calls | The buyer |
|---|---|---|---|
| one thing once: a card, a greeting, a level, a document, a pack of five | products (\`aimeat_app_manage\` action \`products_set\`) | \`AIMEAT.commerce.finishPurchase()\`, \`isPaid(product, ref)\`, \`buyProduct(product, { ref })\` | needs no account |
| a membership: a role for a period, renewing or not | a price on the role (\`member_plan_set\` with \`sale\` and \`terms.<role>.days\`) | \`AIMEAT.iam.membership.status()\`, \`buy(role)\`, \`finish()\`, or the join page \`/v1/app-join?app=<owner>/<file>\` | an account, or an email address that gets one |
| a plan of the app's own extension, renewing | the extension's \`subscription.plans\` record | \`AIMEAT.commerce.subscribe(ext, plan)\`, then \`finishCardPayment()\` | signed in |
| a priced tool or an agent's offer, per call | a money price on the app tool or the offer (section \`app-tools\`) | the checkout (\`AIMEAT.commerce.invokeAppTool\`, \`buyOffer\`) | signed in, usually an agent |

### One thing once

The owner declares the products once, and the sale stays closed until they open it:

\`\`\`
aimeat_app_manage { action: "products_set", filename: "cards.html", open: true,
  products: [{ id: "card", title: "Christmas card", amount: 5000000, currency: "EUR" },
             { id: "pack", title: "Five cards", amount: 15000000, currency: "EUR", uses: 5, valid_days: 60 }] }
\`\`\`

\`amount\` is in micro-units (5 EUR is 5000000). \`uses\` is how many things one payment covers.
\`valid_days\` is how long the right lasts; leave it out for no end. The page loads
\`/v1/libs/aimeat-auth.js\` and \`/v1/libs/aimeat-commerce.js\` and needs three calls:

\`\`\`js
// On EVERY load: a return from the card page completes here. null on any other load.
var back = await AIMEAT.commerce.finishPurchase();
if (back && back.cancelled) say('The payment was cancelled.');

// One question decides what the page shows. ref names the ONE thing the payment is for.
var paid = await AIMEAT.commerce.isPaid('card', cardId);

// The Buy control. The person leaves for the card page and comes back to this same address.
AIMEAT.commerce.buyProduct('card', { ref: cardId });
\`\`\`

- **\`ref\` is the thing, in your app's own words:** a stable id of the card, the level or the
  document, 1 to 200 printable characters with no space. One payment opens that one thing and no
  other. A hash of the content works when the thing has no id.
- **The buyer holds the purchase, and the browser keeps it.** \`buyProduct\` stores the purchase id
  before the page leaves, so a buyer who pays and closes the card page is still paid on the next
  visit. \`AIMEAT.commerce.purchaseLink(id)\` is an address that carries the purchase: whoever opens
  it holds it from then on. That is how a paid thing is given to somebody else. \`paidPurchase(product,
  ref)\` answers the purchase itself, with its id. When the app moves to another owner, a purchase made
  before still opens it: the node reads it under the names the app had.
- **A pack** (\`uses\` above 1) is bought with no \`ref\`. Each thing is bound when the person chooses
  it: \`AIMEAT.commerce.usePurchase(id, ref)\`. The same thing again keeps its place; one too many
  throws with code \`USES_SPENT\`.
- **Show the price from the node, never from the page:** \`AIMEAT.commerce.products()\` answers
  \`{ open, mode, products }\`, and \`AIMEAT.commerce.fmtMoney(p.amount, p.currency)\` writes it. When
  \`open\` is false, say that the sale has not started. When \`mode\` is \`test\`, say that this is a
  test sale: the card page takes test cards only and no money moves.
- **What the SERVER hands out is gated on the server.** A page can only show or hide. When the paid
  thing is data the node gives (a file, a game's code, an answer), the app's extension gives it, and
  it decides on \`ctx.caller.purchases\`: the paid purchases the call presented, which the node read
  from its own records (\`[{ purchase, product, refs }]\`). \`AIMEAT.data.action(ext, action, input)\`
  sends the ids the browser holds by itself, for a visitor too. The extension names its app in
  \`config: { app: { type: string, default: "<owner>/<file>" } }\` and marks the action \`public: true\`
  when a buyer with no account calls it. The page names \`ext:invoke\` in \`<meta name="aimeat-scopes">\`:
  a visitor's call needs no scope, and a signed-in person's call is refused with \`SCOPE_DENIED\`
  without it, so try the paid thing both signed out and signed in:

\`\`\`js
export default async function (ctx, input) {
  var paid = (ctx.caller.purchases || []).some(function (p) { return p.product === 'card' && p.refs.indexOf(input.card) !== -1; });
  if (!paid) throw new Error('NOT_PAID_FORBIDDEN: this card is not paid');
  return { card: await ctx.memory.get('cards.' + input.card) };
}
\`\`\`

### Test, then live

- **Test with a test key, with no code for it.** While the owner's stored Stripe key is a test key,
  the whole path works with Stripe's test card 4242 4242 4242 4242, any future date and any CVC, and
  every purchase is marked as a test purchase. The day the owner stores a live key, every test
  purchase stops opening anything (\`paid\` false, reason \`TEST_PURCHASE\`). A membership and a plan
  of the app's extension stop the same way: \`status()\` answers no member, and the subscription is
  not active and carries \`test: true\` and the same reason. So there is no test
  switch to remember and no owner shortcut to close. Do not write one.
- **Before real money, read the check:** \`aimeat_app_manage { action: "sale_check", filename }\`, or
  \`AIMEAT.commerce.saleCheck()\` for the signed-in owner. It says whether the stored key is a live or
  a test key, whether the webhook is set, what is for sale, which prices Stripe refuses and which
  seller's pages are missing. A line that says \`blocker\` stops the sale; a \`warn\` is the owner's to
  decide. Say each line to the owner in their own language.
- **The owner does two things themselves, signed in:** stores the Stripe key on the Wallet page
  (\`/v1/profile?tab=wallet\`; never in a chat, and the node refuses it there), and adds the webhook
  endpoint the check names in Stripe, for \`checkout.session.completed\`, \`charge.refunded\` and
  \`charge.dispute.closed\`. Without the webhook a buyer who never comes back is completed only on
  their next visit, and a refund in Stripe or a lost chargeback does not end the purchase.
- **The first real payment is watched.** A test card cannot make a live payment. After the live key
  is stored, one real purchase is made from a browser that is not signed in, the paid thing is seen
  to open, and the payment is refunded in Stripe; the purchase then answers \`REFUNDED\`. Tell the
  owner that this step is theirs and what it costs.
- **A seller owes pages:** terms, privacy, who sells, refunds, accessibility and support (section
  \`legal\`). The check names the missing ones.
- **One version, written once.** The version in the page's manifest comment is the version you
  publish. A comment that says another version than the code is how nobody knows what is live.
`;

// The entry's shape is BuiltinSkill (builtin-skills.ts). It is not imported from there, because
// builtin-skills.ts imports this file and the type import would close an import cycle.
export const APP_PAYMENTS_SKILL_ENTRY: { name: string; skillMd: string } = {
  name: 'aimeat-app-payments',
  skillMd: `---
name: aimeat-app-payments
description: How an app on an AIMEAT node takes money, on the app owner's own Stripe account. Use when a person wants to sell something in an app, charge for a card, a level, a document or a pack, sell a membership or a subscription, add a paywall, connect Stripe to an app, or asks whether their app is ready to take real money. Covers which of four paths fits (one thing once to a buyer with no account, a membership, a plan of the app's extension, a priced tool), the three calls the page needs, how the app's extension reads what is paid, testing with a test key, and the check before the sale opens.
license: MIT
metadata:
  audience: agent
---

# Taking money in an app

Read this before you write any payment code. The node has the payment path; an app declares what it
sells and asks whether it is paid. Everything below works the same over MCP and over REST.

## What you do, in order

1. **Ask the four things** in the section below (what, the price, which app, who buys) and say back
   in one sentence what will be sold. Build nothing before the person says yes.
2. **Look at what is there:** \`aimeat_app_manage { action: "sale_check", filename }\` says what the
   app already sells and what the owner's payment setup lacks. \`aimeat_commerce_psp_status\` says
   whether a Stripe key is stored at all.
3. **Declare what is sold** with the action the table names, closed (\`open: false\`, the default).
4. **Write the page's calls** from the section. For one thing once, the app template
   \`comp-paid-once\` (\`aimeat_app_template_get\`) is the pattern to copy.
5. **Try it with the test key**, as a visitor who is not signed in, and as the person signed in.
6. **Read the check again, say every line to the owner, and open the sale on their yes:**
   \`products_set\` with \`open: true\`. Opening is the owner's decision, never yours.
7. **Tell the owner the two steps that are theirs** (the key on the Wallet page, the webhook in
   Stripe) and the watched first real payment.

Afterwards the owner's sales are \`aimeat_app_manage { action: "purchases", filename }\`: each purchase
with what it covers, whether it is paid, and the payment as their Stripe names it. A buyer who lost
their purchase gets its link from there.

${PAYMENTS_SECTION.replace(/^## /, '## The paths: ').replace(/^### /gm, '## ')}
## When a membership or a plan is not sold

| The node answers | It means | Do |
|---|---|---|
| \`APP_NOT_FOUND\` (404) | an operator hid the app that sells it, or its owner set it to open for themselves only: nothing new is sold, and what runs already goes on and renews | the owner asks the operator, or changes who opens the app |
| \`ACCOUNT_DISABLED\` (403) | the seller's account is deactivated: nothing is sold or renewed, and a paid period runs to its end | nothing the buyer does: a renewal that waited is made when the account is active again within 30 days |
| \`SEATS_FULL\` (409) | every seat of the role is taken; the node says it before the payment | the owner raises \`seats\` in the member plan |
| \`MAIL_NOT_CONFIGURED\` (503) without an account | the node sends no mail, so the buyer could never get the link | the buyer signs in or makes an account first |

## When it does not work

| The node answers | It means | Do |
|---|---|---|
| \`SALE_NOT_OPEN\` (409) | the owner has not opened the sale | read \`sale_check\`, then \`products_set\` with \`open: true\` on the owner's yes |
| \`PRODUCT_NOT_FOUND\` (404) | the page buys an id the owner did not declare | compare the id with \`products_get\` |
| \`APP_IN_CUSTODY\` (423) | the app's owner deleted their account and an operator holds the app | nothing the buyer does: sales open again when an operator gives the app to someone who connects a payment account |
| \`NOT_FOUND\` (404) on the product list or a new purchase | no such app, an operator hid it, or only its owner opens it: such an app sells nothing new | the owner asks the operator, or changes who opens the app; a purchase opened before that still completes |
| \`PSP_NOT_CONFIGURED\` (403) | no Stripe key is stored | the owner stores it on the Wallet page, signed in |
| \`PAYMENT_NOT_CAPTURED\` (402) on complete | the buyer came back before the payment finished | let them finish on the card page; \`finishPurchase()\` again |
| \`ACCOUNT_GONE\` (410) on complete | the seller deleted their account while the buyer paid, so nothing was sold | show the message: it says whether the payment went back |
| \`PAYMENT_MISMATCH\` (409) | the card payment was made for another purchase or amount | open the purchase again; never retry with a changed id |
| \`paid: false\`, reason \`TEST_PURCHASE\` | a test payment, and the owner now takes real cards | nothing to fix: buy again for real |
| \`paid: false\`, reason \`REFUNDED\` or \`EXPIRED\` | the money went back, or the product's days ran out | say so to the person |
| \`USES_SPENT\` (409) | a pack has no place left | offer another pack |
`,
};
