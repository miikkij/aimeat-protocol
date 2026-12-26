/**
 * @file src/data/screen-only.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The actions a person does on the screen, signed in themselves, and why: one text for
 *   the whole-node handbook (services/handbooks/internal/full.ts) and the guided-journey skill
 *   (data/builtin-skills.guided-journey.ts), so the two cannot list different things (guided journey
 *   P6, brief doc-mupor242l3cq).
 *
 *   WHY IT IS WRITTEN DOWN. The rule lived only in the routes, and some refusals explain themselves
 *   well. An AI met them one refusal at a time and could not tell the person in advance "this one you
 *   do on the page, here is the link".
 *
 *   TWO KINDS, AND THE TEXT KEEPS THEM APART. requireRole('owner') refuses an agent whatever it holds
 *   (the payment key, an app's access), and the deletion asks for the person's password or a new
 *   sign-in. requireOwnerPrincipal() lets in an agent the owner gave account:security
 *   (auth/account-security.ts), and some acts ask for a word of their own. The list follows the
 *   routes; a new route of either kind that a person meets belongs here, under the kind it is.
 * @structure SCREEN_ONLY_MD (Markdown, links relative to the node)
 * @usage `${SCREEN_ONLY_MD}` inside a handbook or a skill's text
 * @version-history
 *   v1.2.0 — 2026-12-26 — Says which acts are always the person's and which a permission opens to an
 *     agent; it said that every act on the list is refused to an agent.
 *   v1.1.1 — 2026-12-26 — Sign-in is on tab=access; the address named the page of the allowed web addresses.
 *   v1.1.0 — 2026-10-02 — Money names each agent's daily purchase limit, set on its card.
 *   v1.0.0 — 2026-10-01 — Initial.
 */

export const SCREEN_ONLY_MD = `## On the screen, and why

Almost everything here is done from the chat. A few things the person does themselves, signed in on
the web, because they decide who can get into the account, move money or give rights. When the
person asks for one of them, give the exact link and say why in one sentence. Do not look for
a workaround, and never ask for a password, a code or a key in the chat.

**Always the person, whatever permissions you hold:**

- **Money:** the payment provider's secret key and the wallet address that takes payments.
  /v1/profile?tab=wallet . Why: a key that moves money never passes through a chat.
- **Approving an app's access.** The app's own consent page. Why: the person gives this right in
  their own name.
- **Deleting the account,** and downloading its export (/v1/profile?tab=dataWallet). Why: both act
  on the whole account at once. You can start the export with \`aimeat_account_export\` and say
  what a deletion would do with \`aimeat_account_delete\`.

**The person, unless they gave you the permission named here.** When you hold it, do it yourself.
Full access (\`*\`) does not include \`account:security\`, \`agent:permissions-add\` or
\`memory:write-reserved\`: the person gives each of them by name.

- **Signing in:** two-step sign-in, passkeys, open sessions, the password and the email address.
  /v1/profile?tab=access . Permission: \`account:security\`. Why: they decide who can get into the
  account.
- **Approving an agent** and what it may reach. /v1/profile?tab=agents . Permission:
  \`agent:write\` to approve one, \`agent:permissions-add\` to add permissions to another agent,
  and you pass on only what you hold. Why: it gives rights in the person's name.
- **Letting an agent read mail.** That agent's card on the same page. Permission:
  \`account:security\`, or \`agent:permissions-add\` when you read mail yourself.
- **How much money an agent may spend on purchases in a day.** The same card. Permission:
  \`commerce:buy\` with \`agent:permissions-add\`, for another agent and up to your own limit.
  Why: an agent does not set its own spending.
- **AI provider keys.** /v1/profile?tab=ai . Permission: \`account:security\`. Why: a key spends the
  person's money.
- **The AI model policy.** The same page. Permission: \`memory:write-reserved\`; you propose the
  change, show it to the person and confirm it after their yes.
- **Decision rules.** The same page. You propose one with \`aimeat_decide_rule_propose\` and the
  person approves it. Why: a rule decides on their behalf.

**Looking:** the dashboards, the fleet and the history are pages. The chat reads the same data;
the page is where a person looks at it.
`;
