# Gating a node to approved organisations

*How to run one AIMEAT node for your company and the partner companies you approve, with Microsoft
Entra ID as the sign-in method.*

**Version:** 1.7. The whole guide was read against the code of node 5.0.1; the steps in Microsoft Entra ID were not run for that review.
**Date:** 2027-01-02
**License:** MIT

---

## 1. Two gates, and why one is not enough

A node shared by a few named organisations needs two questions answered separately.

**Who may sign in?** For Entra, the answer is the tenant allowlist: the node compares the `tid`
claim of the verified ID token against a list of Directory (tenant) GUIDs and refuses everything
else, including personal Microsoft accounts.

**Who may get an account here?** That is the registration mode. It is a different question, because
the node also has endpoints that never touch Entra: the API registration endpoint, the web registration
form, the self-service invitation request, and member-minted invitations.

Setting only the first leaves those endpoints open to the public internet. Setting only the second
leaves Entra sign-in open to every Microsoft account in the world. The combination below is what an
organisation node wants.

| `AIMEAT_REGISTRATION_MODE` | Password registration | First sign-in through a provider | Invitation |
|---|---|---|---|
| `open` (default) | yes | yes | yes |
| `oauth` | no | yes | yes |
| `invite` | no | no | yes |
| `provisioned` | no | no | no (only SCIM or an install set makes accounts) |
| `closed` | no | no | no |

Existing accounts sign in under every mode. The mode decides account CREATION only.

The mode also holds for the first account of a new node: under `invite` the registration form refuses
it. Make that account in the setup wizard at `/v1/setup/wizard`, with the setup code the node prints in its
start log while it has no operator. It becomes the operator, and it can then invite the others.
`aimeat init` has a choice "organisation" that writes `invite` and the other settings of section 6b
that fit every organisation.

An invitation is accepted in one of two ways. With a password, the invited person chooses a name and
a password; this is refused with 403 `PASSWORD_SIGN_IN_OFF` while password sign-in is `operators` or
`off` (section 5a), and the invitation stays unused. An invitation sent to an email address can also
be accepted with a six-digit code the node mails to that address: the account then has no password,
its address counts as verified, and the person signs in with a link sent by email or adds another way
in later (`aimeat/src/routes/invite-accept.ts`, `aimeat/src/services/invitation/code.ts`).

For "our staff and the partners we approved, nobody else", use `oauth` plus the tenant allowlist.
Use `invite` when you want to name every person yourself and Entra to be only the way they
authenticate.

## 2. Register the app in Entra

At [entra.microsoft.com](https://entra.microsoft.com) → App registrations → New registration:

- **Supported account types:** *Accounts in any organizational directory (multitenant)*. A
  single-tenant registration cannot sign anyone in from a partner's directory, whatever the
  allowlist says.
- **Redirect URI:** platform *Web*, value `https://<your-node>/v1/ghii/login/entra/callback`.
- **Certificates & secrets** → New client secret. Copy the *value*, not the secret ID.

Note the **Application (client) ID** and your own **Directory (tenant) ID** from the Overview page.

Each partner organisation gives you their Directory (tenant) ID. It is a GUID, visible on any
Entra Overview page in their tenant, and it is not a secret. Do not accept an email domain instead:
a domain is whatever a tenant admin added to a directory, while `tid` is which directory issued the
token.

## 3. Each organisation approves the app once

A multi-tenant app does not work in an organisation until an administrator of THAT organisation has
approved it. Most companies switch off a user's ability to consent to apps themselves, so the first
person to try signing in sees "Approval required" and gets no further. This is Entra working as
designed, and it is the partner organisation's half of the agreement: they approve the app, you add
their tenant GUID to the allowlist. Neither half admits anyone on its own.

An administrator grants it either way:

- Sign in to the node with an administrator account. The consent screen then offers *Consent on
  behalf of your organization*.
- Or in Entra: Enterprise applications → the app → Permissions → Grant admin consent.

What they are approving is `openid`, `profile` and `email`: the name and address needed to sign in.
No Microsoft Graph permissions, no mailbox, no offline tokens, and nothing that reads anything in
their tenant. Say so when you ask, because the consent screen also says the publisher is unverified
and that is what an administrator reacts to.

Publisher verification removes that warning. It needs a Microsoft Partner Network account with the
app registration linked to it. Sign-in works without it, but some tenants are configured to refuse
unverified publishers outright, and then verification is the only way to sign in.

## 4. Configure the node

```bash
AIMEAT_ENTRA_OAUTH_ENABLED=true
AIMEAT_ENTRA_OAUTH_TENANT=organizations
AIMEAT_ENTRA_ALLOWED_TENANTS=<your-tenant-guid>,<partner-1-guid>,<partner-2-guid>
AIMEAT_ENTRA_OAUTH_CLIENT_ID=<application-client-id>
AIMEAT_ENTRA_OAUTH_CLIENT_SECRET=<client-secret-value>
AIMEAT_REGISTRATION_MODE=oauth
```

The allowlist is the gate. Leaving it empty falls back to `AIMEAT_ENTRA_OAUTH_TENANT` alone: a GUID
there admits that one tenant (single-tenant app registration, the older setup), and
`common` / `organizations` / `consumers` admit anyone.

Restart the node after changing any of the Entra settings: the Config tab saves them, and they take
effect at the next start. The registration mode takes effect at once. The allowlist is deliberately environment-only: the
admin Config tab shows the value and marks it as not editable, and a PUT naming its path is refused,
because widening who may sign in should take a deploy rather than one call from an operator session.

`AIMEAT_REGISTRATION_MODE` is the exception. It is live-editable by an operator through
`PUT /v1/admin/config` with `registration.mode`, which is how you open a node for an afternoon and
close it again.

## 5. Check that it works

Boot the node and read the log. Two misconfigurations are silent at runtime, so they are named at
startup: a value in the allowlist that is not a GUID, and a pinned tenant GUID that contradicts the
list. Both produce a node where every sign-in is refused and nothing explains why.

Then:

- `GET /v1/auth/providers` lists `entra` once it is enabled and the client id and secret are set.
- `GET /` reports the current `registration_mode`.
- Sign in with an account from an allowed tenant. It should reach the username-choice step and
  create an account.
- Sign in with a personal Microsoft account. The browser lands back on the node with
  `?auth_error=ENTRA_WRONG_TENANT` and no account is created.
- `POST /v1/owners` and `POST /v1/ghii` answer `403 REGISTRATION_CLOSED` under mode `oauth`.

A gated sign-in also lets the node vouch for the email address, which is what makes an invited
account link to its Entra identity on the first sign-in instead of dead-ending at "username taken".
Ungated Entra sign-in (`common` or `organizations` with no allowlist) does not vouch for it.

Which domains it vouches for is `AIMEAT_ENTRA_LINK_DOMAINS` (`auth.entra_link_domains`, settable on
the Config tab and through `PUT /v1/admin/config`; `*` means every domain). Left empty, a gate of
exactly one tenant vouches for every domain of the tenant's members, as before, and an allowlist of
several tenants vouches for none: the admin of each partner tenant sets its own users' addresses, so
a partner admin could otherwise give one of them the address of an account in your company. On a
partner node, list the domains each approved organisation owns. Left empty, it never vouches for a
guest of the tenant (Entra B2B: the `acct` claim is 1, or `upn` or `preferred_username` contains
`#EXT#`), whose address the tenant did not issue: the guest signs in by its own Entra identity as a
new account. `acct` and `upn` are optional claims, so add `acct` to the ID token under Token
configuration in the app registration for the node to recognise guests. A domain you list, or `*`,
counts for guests too. A token whose `email_verified` or `xms_edov` claim says
false is never vouched for. Outside the listed domains the person still signs in; they choose a
username, and the address is confirmed here like any other. Casdoor has the same setting,
`AIMEAT_CASDOOR_LINK_DOMAINS`, which vouches for no domain while it is empty.

## 5a. Which sign-in methods the node accepts

The registration mode decides who gets an account. Three more settings decide how an existing account
signs in. All three default to how a node behaved before they existed, so on a new node nothing is
required and every password account signs in with its password, Entra or not. Each one changes on the
admin Config tab, with `PUT /v1/admin/config` or with `aimeat_admin_config_set`, without a restart
(`aimeat/src/services/sign-in/sign-in-policy.ts`, `aimeat/src/services/config/internal/schema-access.ts`).

| Setting | Values | What it does |
|---|---|---|
| `AIMEAT_TWO_STEP_REQUIRED` (`auth.two_step_required`) | `off` (default), `operators`, `everyone` | Who must use two-step sign-in: nobody, accounts with the operator role, or every account |
| `AIMEAT_PASSWORD_SIGN_IN` (`auth.password_sign_in`) | `on` (default), `operators`, `off` | Who may sign in with a password: everyone, operator accounts only, or nobody |
| `AIMEAT_SIGN_IN_LOCKOUT` (`auth.sign_in_lockout`) | `off` (default), `on` | Whether wrong attempts lock an account |

**Required two-step sign-in.** A covered account that has no authenticator app and signs in with a
password or an emailed link gets no session: it is taken to enrol one first (403
`TWO_STEP_SETUP_REQUIRED` on the password route). A passkey and a sign-in through Entra, another OIDC
provider or SAML satisfy the rule; there the factor is the device or the identity provider's own MFA,
which the node does not check. Agents, ecosystem apps and visitors from another node are not covered.
The rule needs `AIMEAT_TOTP_ENABLED`: saving both so that two-step sign-in is required and TOTP is off
is refused with 409 `TWO_STEP_NEEDS_TOTP`.

**Password sign-in.** `off` refuses with 403 `PASSWORD_SIGN_IN_OFF` every password sign-in, password
registration, invitation accepted with a password, organism code key, password reset and password
change, and the sign-in dialog shows no password form. `operators` keeps the password for operator
accounts as the sign-in method left when the others fail; the node checks the password before the role, so a
refusal does not tell whether an account is an operator. Saving `off` is refused with 409
`OPERATOR_LOCKOUT` while no operator account has a passkey or an identity provider link.

**Lockout.** With `on`, `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` (5) wrong passwords lock the account for
`AIMEAT_PASSWORD_LOCKOUT_MINUTES` (15), and `AIMEAT_TOTP_MAX_FAILED` (5) wrong codes lock it for
`AIMEAT_TOTP_LOCKOUT_SECONDS` (300); the answer is 429 `PASSWORD_LOCKED` or `TOTP_LOCKED`. With `off`,
password guessing is limited per network address by a growing delay and the sign-in rate limit, not per
account. After twenty wrong codes in a row the next code waits `AIMEAT_TOTP_LOCKOUT_SECONDS`, also with
`off`: a code is asked for only after the right password or another first step.

**What these settings do not turn off.** The sign-in link sent by email has no node-wide switch: an
account whose holder confirmed an email address on the node can sign in with it while the node sends
mail. Passkeys have their own switch (`AIMEAT_PASSKEY_ENABLED`, on by default), and so do Google and
Casdoor (section 6).

**Who changes them.** The operator, or an operator's agent holding `operator:admin`. Every change is on
the operator trail under the name of whoever made it.

For a company node: `AIMEAT_TWO_STEP_REQUIRED=operators` (or `everyone`), `AIMEAT_PASSWORD_SIGN_IN=operators`
once every operator has a passkey or signs in through Entra, and `AIMEAT_SIGN_IN_LOCKOUT=on` where your
policy requires a lockout. More detail is on [04 Identity and access](it-adoption/04-identity-access.md#requiring-two-step-sign-in-limiting-password-sign-in).

## 6. What the gate does not cover

- **Other sign-in providers.** The tenant allowlist gates Entra only. If Google or Casdoor is also
  enabled, that is a second sign-in method with its own answer to "who may sign in", and under mode
  `oauth` it creates accounts too. Turn them off on an organisation node.
- **Guest accounts in your own directory.** A guest invited into your tenant has YOUR `tid`, so
  they pass the gate. Anyone your Entra admins invite as a guest can sign in here. That is often
  what you want, and it should be a decision rather than a surprise.
- **Invitations.** Under `oauth` and `invite`, any member of the node can mint an invitation, and the
  invited person gets an account from any tenant or none: with a password while password sign-in is
  `on`, and, for an invitation sent to an email address, with the code mailed there whatever the
  password setting says (section 1). Members who should
  not be giving out accounts are an organism-role question, not a sign-in question.
- **The sign-in modal.** It does not read the registration mode: it shows the registration form
  under every mode, and the endpoint behind the form answers 403. The form is gone only when password
  sign-in is `operators` or `off` (section 5a).
- **Removing a tenant from the list locks out its people.** The `tid` check runs on every sign-in,
  not only the first, so people from a removed tenant can no longer get in. Their accounts, memory
  and workspace access all remain. Removing an organisation is therefore reversible, and it is not
  the same thing as deleting anyone.
- **What a stranger can READ.** The two gates above decide who gets in. They do not decide what the
  node shows to someone who is not in: published apps, public files and shared pages are still
  served to anyone. Section 6a closes that.

## 6a. Show the content to signed-in accounts only

`AIMEAT_CONTENT_ACCESS=signed-in` (also on the admin Config tab, visibility.content_access) makes
the node serve nothing to anyone who is not signed in to one of its own accounts:

- Every route outside a short list answers 401 `SIGN_IN_REQUIRED`. The list is what signing in,
  registering, invitations, MCP and OAuth, device authorization and the app-grant steps need, plus
  routes that use a credential of their own (download tokens, a computer approved to back up
  its owner's account, unsubscribe links, signed
  federation messages) and the node's own description for machines. It is `OPEN_ROUTES` in
  `aimeat/src/middleware/content-access-gate.ts`, each entry with its reason, and
  `test/e2e-content-access-gate.ts` calls every route the code declares to prove the rest refuse.
- The pages still load (a browser keeps its session in its own storage, so a page load sends no
  credential), but they show no content: the shell drops the node's apps, members and portfolios,
  and the API calls behind the page are refused until the person signs in.
- Apps open only after a sign-in. A browser that opens an app without a session is sent to
  `/v1/app-open`, signs in there, and comes back to the app. An owner can narrow an app further to
  one organism's members (`open_to` on the app's settings).
- A person's welcome page and a company's front page take the same three choices as an app, on any
  node: anyone, signed-in, or one organism's members (`access` on `PUT /v1/portfolio/config` and
  `PUT /v1/companies/:id/front-page`, or `aimeat_portfolio_publish` and `aimeat_company_front_page`).
  A browser without a sign-in goes through the same `/v1/app-open` page and comes back to the page.
- Portfolio and company addresses answer 404, robots.txt disallows everything, the sitemaps and
  the public feeds answer 401, and an anonymous visitor to a realtime room is refused.
- A visitor signed in on another node is not an account here and gets the same 401.
- Something made public from now on is saved for the signed-in accounts instead. A memory record,
  a stored file, a user skill, a package, a knowledge package or one of its entries and a data
  package are saved at `members`, and a workspace link at `account`. The answer contains one
  warning, `PUBLIC_IS_SIGNED_IN_HERE`, in `warnings` (on MCP in the result text, not as an error).
  This also applies to a starting level of public (`AIMEAT_DEFAULT_APP_UPLOAD_VISIBILITY`,
  `AIMEAT_DEFAULT_SHARE_ACCESS`, `AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY`). No publish request is
  filed for it, because nothing became public. The stored value then says what the node really
  serves, apps that read at that level keep working, and opening the node later exposes nothing new
  by accident.
- An organism, a board, an app's listing, a cortex library, a welcome page and a company front page
  have no signed-in level of their own and keep the value they are given. The gate above hides them
  from everyone without an account.
- Content that was public before the node was closed keeps its own setting underneath, so switching
  back to `open` restores what was public.

For a company node, use it together with `AIMEAT_REGISTRATION_MODE=oauth` (or `invite`) and the
tenant allowlist: then the people who can sign in are your staff and the partners you approved,
and only they see anything.

Two settings shape how a new app starts on any node: `AIMEAT_APP_DEFAULT_LISTING` (listed,
community or unlisted) and `AIMEAT_APP_DEFAULT_ACCESS` (anyone or signed-in), with
`AIMEAT_APP_DEFAULT_ACCESS_CODE=true` giving each new app a code the publisher is told.

## 6b. A company node, step by step

The whole recipe for a node that one company and its approved partners use, and nobody else. Every
setting below is shown on the admin Config tab. Most change there without a restart; the tenant
allowlist (`AIMEAT_ENTRA_ALLOWED_TENANTS`) cannot be changed there and takes effect only after a
restart (section 4).

**1. Run a version that has all of it.** The content gate, the publish gate and the starting levels
arrived on 2026-10-17 and 2026-10-18, the sign-in policy of section 5a on 2026-11-02, and the SCIM
agent list and MCP Enterprise-Managed Authorization of section 7 on 2026-12-05.
`curl https://<node>/v1/build` gives the commit that runs.

**2. Who can sign in** (sections 2 to 4): `AIMEAT_REGISTRATION_MODE=oauth` (or `invite`) and
`AIMEAT_ENTRA_ALLOWED_TENANTS=<company tenant>,<partner tenant>,...`. Then how they sign in (section
5a): `AIMEAT_TWO_STEP_REQUIRED=operators` or `everyone`, and `AIMEAT_PASSWORD_SIGN_IN=operators` once
every operator has a passkey or an Entra link.

**3. Who sees anything:** `AIMEAT_CONTENT_ACCESS=signed-in` (section 6a). On this node "signed-in"
means the company's people and the approved partners.

**4. Nothing becomes public without the owner:** `AIMEAT_PUBLISH_GATE=agents-and-apps`. An agent
needs the `publish:public` permission, which the owner ticks separately and "Full access" does not
include; an app needs it on its consent screen. Without it, the change is saved at the level it had
and the owner gets a notification with Approve and Decline (`/v1/publish-requests`,
`aimeat_publish_requests`). On a closed node this matters when the node is opened later.

**5. Where new things start** when nobody names a level:

```
AIMEAT_APP_DEFAULT_ACCESS=signed-in          # a new app opens for signed-in accounts only
AIMEAT_APP_DEFAULT_LISTING=community         # and is listed for signed-in accounts only
AIMEAT_DEFAULT_ORGANISM_VISIBILITY=private
AIMEAT_DEFAULT_BOARD_VISIBILITY=private
AIMEAT_DEFAULT_SHARE_ACCESS=organism         # a first workspace share: the organism's members
AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY=private
AIMEAT_DEFAULT_APP_UPLOAD_VISIBILITY=members # what an app's upload gets when it names no level
AIMEAT_DEFAULT_AGENT_LISTED=false            # a new agent is not in the agent directory
AIMEAT_HIDE_UNLISTED_AGENTS=true             # and its address answers a stranger as a missing one
```

Memory records and stored files start private on every node. `aimeat init` writes five of these for a
new node: `AIMEAT_DEFAULT_BOARD_VISIBILITY=private`, `AIMEAT_DEFAULT_ORGANISM_VISIBILITY=private`,
`AIMEAT_DEFAULT_SHARE_ACCESS=account` (not `organism`: a first workspace share opens to signed-in
accounts), `AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY=private` and `AIMEAT_DEFAULT_AGENT_LISTED=false`
(`aimeat/src/cli/init-wizard/presets.ts`). Set the others yourself.

A node set up without `aimeat init`, and a running node until the operator sets them, has the code
defaults, which are open (`aimeat/src/config/content-defaults.ts`): an app's upload with no level
`public`, a new board `public`, a new organism `public`, a first workspace share `open` (anyone with
the link), a data package `public`, a new agent listed in the agent directory, and a message shape (CSM)
registered without a level readable by anyone (`AIMEAT_CSM_DEFAULT_VISIBILITY=public`). With
`AIMEAT_CONTENT_ACCESS=signed-in` (step 3) the node still serves none of it to a visitor without an
account; the values matter when the node is opened later.

**6. Two levels inside the company.** "Signed-in" is everyone who can sign in, partners included.
For what only the company's own staff may read, make one organism for the company (for example
"Example Medical") with the staff as members, and use its level: `organism:<id>` on records, files,
boards, skills and packages, `open_to: organism:<id>` on an app, `access: organism:<id>` on a
welcome page or company page, and access `organism` on a workspace share. A team app whose people
share one data set keeps that data in the organism's workspace, not in each person's own memory;
the app-building interview asks this before it builds (its data map step).

**7. Check what is open.** After the settings, the operator reads `GET /v1/admin/exposure` (the
node-wide numbers) and each person reads their own "What others can see" list
(`GET /v1/exposure/mine`, `aimeat_exposure_report`). Close what was not meant for everyone who can
sign in.

**8. Classification: how sensitive content is, and who may see it.** A classification says how
sensitive a piece of content is. On a company node it also limits who may see the content.

1. *Switch it on for everyone.* `AIMEAT_CLASSIFICATION=all` (Config tab: `classification.mode`).
   With `all`, every owner's content is classified and no owner can switch it off. `owner` lets each
   owner decide, and `off` (the default) changes nothing.
2. *Know the four classifications.* Public (`julkinen`), Internal (`sisainen`), Confidential
   (`luottamuksellinen`) and Highly confidential (`erittain-luottamuksellinen`). Content that nobody
   classified is Internal. Detection rules raise a record that holds a personal identity code, a key,
   a password, an IBAN or an e-mail address. You change the classifications and the rules on the
   admin Security page, with `GET` and `PUT /v1/classification/policy` and `level: "node"`, or with
   `aimeat_classification` (`policy_get`, `policy_set`).
3. *Classify the containers.* An organism, a workspace, a board and an app can have a
   classification, and everything inside it is classified at least that high. The organism's creator
   or an admin sets it on an organism or a workspace, and the owner sets it on a board or an app:
   `PUT /v1/classification/label` with `kind` `organism`, `workspace`, `board` or `app` (and
   `organism_id`, `ws`, `board_id` or `app`), or `aimeat_classification`. For example, classify the
   company organism Confidential, and every document in its workspaces is Confidential or higher.
4. *Know what the limits refuse.* Each classification has a limit, `maxAudience`: the widest
   audience its content may be given (`public`, `link`, `signed-in`, `organism` or `private`). A new
   node starts with these limits: Public none, Internal `signed-in`, Confidential and Highly
   confidential `organism`. A change that would show content wider than its limit is refused with
   409 `LABEL_CAPS_AUDIENCE`, and nothing is stored: a record or a file made public, a workspace
   shared by link (each published page of a space shared whole is checked too), a board made public,
   an app listed or opened to anyone, an organism made public. When the classification of content
   rises, content already shown wider is narrowed at once, and the owner gets a notification.
   Content that was already wider when a limit was first set is not changed: each person's "What
   others can see" list shows it, and the owner narrows it.
5. *A node that ran before.* It keeps its classifications as they were. When classification is on
   (or the moment you switch it on; nothing is offered while it is off), its Security page holds one
   incident, type `classification_default_caps`, that offers each limit. Press Apply or Keep as it
   is beside each classification on that page, or decide each one with
   `POST /v1/admin/security/incidents/{id}/resolve` and `{ "name": "<classification id>",
   "resolution": "apply" }` (or `"keep"`), or with `aimeat_admin_incident_resolve`. A decision
   changes the policy only; no content changes.
6. *The owner's written exception.* The owner may allow a wider audience for
   one item, with a written reason: `POST /v1/classification/exceptions` with `action: "audience"`,
   or Make an exception in the Data Wallet. An agent makes it only when the owner gave it the
   permission `classification:decide`, and an app never does. The exception is on
   the exceptions list and in the audit log.
7. *Agents' clearance.* `AIMEAT_AGENT_CLEARANCE_DEFAULT=sisainen` (Config tab:
   `classification.agent_clearance_default`) gives each new agent a clearance: the highest
   classification it may read. Content classified higher is hidden from the agent and counted.
   Agents that exist keep what they have. The owner changes it on the agent's card ("May read at
   most") or with `PATCH /v1/agents/{name}/clearance`; another agent lowers it with
   `agent:permissions`, and raises it with `agent:permissions-add`, at most up to its own
   (`aimeat_operator_agent_configure` with `clearance`). Empty means no limit.

**9. Everyone sees each other.** `AIMEAT_MEMBERS_SEE_EACH_OTHER=true` (Config tab:
`registration.members_see_each_other`, applies at once). Every person with an active account on the
node is in every other person's address book as a colleague, without anyone saving them: on the
Contacts page, in the person picker of every form (who may build an app, organism and workspace
members, app grants), and in what an AI reads with `aimeat_contact_list` or `GET /v1/contacts`. The
member directory (`GET /v1/ghii/list`) lists everyone, without each person's opt-in. A colleague's
first message goes to the inbox instead of the requests, and a colleague added to a group chat
joins at once. What stays: an agent or an app still asks first, a person someone blocked stays
blocked, a disabled account is not shown, and a person signed in from another node sees the opt-in
directory only. At most 2000 colleagues are listed in one address book; the answer says
`truncated` when there are more. Leave it off on any node whose accounts do not all belong to the
same organisation: it shows every account to everybody.

## 7. SAML and SCIM: the organisation's own identity provider

Entra OIDC above answers "our staff sign in with Microsoft". SAML and SCIM answer the two questions
an enterprise buyer asks next: *can our people sign in through whatever identity provider we run*,
and *when someone leaves, does their access end without anyone remembering to click*. Both arrive
as an **SSO connection**: a record an operator manages at runtime, in the admin dashboard's
Organisation sign-in tab, over `/v1/admin/sso/connections`, or through the `aimeat_admin_sso_*`
tools from a chat.

One connection is for one organisation: its email domains, an optional organism its people join
on arrival, the SAML half (read from the IdP's metadata, by URL or pasted XML) and the SCIM half
(a provisioning token shown once, hash stored). A node for one company creates one connection;
a shared node creates one per customer, and marks them `hidden` so the public sign-in modal does
not publish the customer list.

When the operator binds a connection to an organism the operator neither owns nor administers, the
organism's owners are told, and an owner removes the binding (`detach_connection` on
`PATCH /v1/organisms/{id}/groups`, or `aimeat_organism_groups_settings`). A connection's id names
its accounts: after a delete, a new connection under the same id is refused with
`RESTORE_REQUIRED` unless the request says `restore: true`, so another organisation takes another id.

The setup itself is a five-step playbook in the admin tab, and every step shows what the node has
actually SEEN (metadata read, a real sign-in through, the directory calling the SCIM endpoint)
rather than what was configured. The tab also has Entra and Okta walkthroughs and a copyable
brief for the operator's own AI. Two runtime switches govern the endpoints:

- `sso.enabled` (`AIMEAT_SSO_ENABLED`, default false): the public endpoints (SAML login, ACS, SCIM,
  SP metadata) answer 503 until it is on. Management works either way: configure first, enable second.
- `sso.connections_locked` (`AIMEAT_SSO_CONNECTIONS_LOCKED`, default false): freezes every
  connection write with 403. A host who wants "who may sign in" to take a deploy SEALS this key
  (`AIMEAT_SEALED_CONFIG_KEYS=sso.enabled,sso.connections_locked`), the same mechanism as every
  other sealed setting, deliberately not a new immutable flag.

What deprovisioning actually does: `active: false` (or DELETE) **deactivates** the account. The
person's knowledge, memberships and history remain; every credential acting in their name
(sessions, their agents' 90-day tokens, personal access tokens, app grants, live connect tunnels)
ends within the request, and nothing new can be minted. The account's background work waits: its
schedules, its workflow triggers and its extensions' unattended runs are skipped with a log line
that names the deactivation, and none of them is deleted. The keys the person gave outside programs
and parties wait the same way: an incoming webhook's API key, an outside party's key or token, a share link and an
app party's sign-in answer 403 `ACCOUNT_DISABLED`, and no webhook goes to their agents. Reactivation lets the person back in
without resurrecting the old credentials, and the waiting work runs again at its next time. The same state is behind the operator's manual
Deactivate button on the Owners tab. `active: true` reactivates only an account the directory itself
deactivated: one the operator deactivated, or the person's home node closed, stays deactivated
(the SCIM answer says `active: false`) until the operator reactivates it. A connection may only touch accounts it manages
(`managedBy`), it can never deactivate an operator-role account, and it may ADOPT an existing
account only when that account's locally verified email is in the connection's own domains. When
an adopted account has two-step sign-in, the person's first SAML sign-in into it asks their code
once; the sign-ins after that open the account without it. The
same rule holds for an account the connection creates, by SCIM or at a first SAML sign-in: its
address is recorded as verified only when it is in the connection's domains. A guest whose address
is elsewhere gets an account without a verified address, and confirms the address later the way any
member does.

Entra specifics worth knowing before the console: the SAML app is an *Enterprise application*
(Identifier and Reply URL come from the connection's SP details), and the provisioning Tenant URL
must end with `?aadOptscim062020`: without it Entra's SCIM client departs from RFC 7644 (the node
tolerates its capitalised op verbs and string booleans either way). Okta: a SAML 2.0 app
integration, same two values, metadata address from the Sign On tab.

The node reads the identity provider's entity ID from the metadata and accepts a sign-in answer only
from that issuer. An answer from another one is refused with `SAML_WRONG_ISSUER`, and the admin
Security page names the identifier received and the one stored. When the organisation changes its
identity provider or its entity ID, import the metadata again.

### The read-only agent list for a security tool

Off by default. With `AIMEAT_SSO_SCIM_AGENT_LIST=true` (`sso.scim_agent_list`) and `sso.enabled` on,
a tool that holds a connection's SCIM token reads `GET /v1/scim/v2/{connection}/Agents` and
`/Agents/{agent}`: every agent of the accounts that connection manages, and no other account's, with
its identifier, display name, account, permission words, mode, the AI program it last spoke from,
and whether it is stopped. It holds no description, key, webhook address or anything an agent
stored. Every method but GET answers 501, and a caller without this connection's token gets the
node's 404 whether the list is on or off. A leaked SCIM token then also shows that list. More detail
is on [04 Identity and access](it-adoption/04-identity-access.md#scim-20)
(`aimeat/src/routes/scim/scim-agents.ts`, `aimeat/src/services/sso/scim-agents.ts`).

### MCP Enterprise-Managed Authorization: the identity provider connects an AI

Off by default (`AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH=false`, `mcp.enterprise_managed_auth`), and it
works only while `sso.enabled` is on too. With it on, an AI program asks the organisation's identity
provider for a short signed statement about a person (the IETF draft "Identity Assertion JWT
Authorization Grant") and presents it at `POST /v1/mcp/token`; the node answers with an MCP access
token for that person's account, and the person is not asked to approve. Per SSO connection the
operator sets the issuer, the address of its signing keys and which permission set each of the
identity provider's groups gives; a person in no listed group gets no token, and the token holds at
most what the person's groups give. Only an account the connection already knows is matched (by its
SAML NameID or SCIM identity, never by email address), and no account is created. The first exchange
makes an agent under the person's account, marked as managed by the organisation, and tells the
person; the person can narrow or delete it but not widen it. The operator switches it on, or an
operator's agent holding `operator:admin`, which also sets and changes the connection's MCP fields,
while the setting is on too, and the change applies at once. Whoever controls the identity provider, or its
signing keys, can then connect an AI to every account of that connection in a listed group. The node
has not been tested against a real identity provider. Every check is listed on
[04 Identity and access](it-adoption/04-identity-access.md#mcp-enterprise-managed-authorization-the-identity-provider-decides-who-connects-an-ai)
(`aimeat/src/services/sso/ema/grant.ts`, `aimeat/src/services/sso-record/scopes.ts`).

## 8. Where this is in the code

| What | Where |
|---|---|
| Tenant gate, claim mapping, provider registry | `aimeat/src/services/sign-in/oidc-providers.ts` |
| Sign-in callback and the account-mapping decisions | `aimeat/src/routes/oauth-login.ts` |
| Registration-mode rule table | `aimeat/src/services/owner/provisioning.ts` |
| Config keys and defaults | `aimeat/src/config.ts`, `aimeat/src/config/types-social-login.ts` |
| Tests | `aimeat/test/unit/registration-gate.test.ts`, `aimeat/test/e2e-registration-mode.ts` |
| Shared account-mapping tree (OIDC + SAML) | `aimeat/src/services/sso/external-login.ts` |
| SAML SP wrapper + IdP metadata parsing | `aimeat/src/services/sso/saml-sp.ts` |
| SAML login routes (authorize/ACS/finalize) | `aimeat/src/routes/saml-login.ts` |
| SSO connection management (one implementation) | `aimeat/src/services/sso/connections.ts`, routes `aimeat/src/routes/admin/sso.ts`, MCP `aimeat/src/mcp/admin-sso.ts` |
| SCIM endpoint + resource handlers | `aimeat/src/routes/scim.ts`, `aimeat/src/services/sso/scim-users.ts` |
| Account deactivation (one implementation) | `aimeat/src/services/owner/lifecycle.ts` |
| Sign-in policy: required two-step sign-in, password sign-in, lockout | `aimeat/src/services/sign-in/sign-in-policy.ts`, `aimeat/src/services/sign-in/password-check.ts`, `aimeat/src/config/types-account-security.ts` |
| Invitations accepted with a password or a mailed code | `aimeat/src/routes/invite-accept.ts`, `aimeat/src/services/invitation/code.ts` |
| SCIM agent list | `aimeat/src/routes/scim/scim-agents.ts`, `aimeat/src/services/sso/scim-agents.ts` |
| MCP Enterprise-Managed Authorization | `aimeat/src/services/sso/ema/`, test `aimeat/test/e2e-mcp-ema.ts` |
| SAML, SCIM and deactivation tests | `aimeat/test/unit/saml-assertion.test.ts`, `aimeat/test/unit/scim-entra-compat.test.ts`, `aimeat/test/e2e-owner-deactivation.ts`, `aimeat/test/e2e-saml-login.ts`, `aimeat/test/e2e-scim-users.ts` |

One implementation detail worth recording, because it looks like it should be a problem. A
multi-tenant Entra app discovers its metadata at the `organizations` authority, whose discovery
document contains the literal issuer `https://login.microsoftonline.com/{tenantid}/v2.0`. The token's
own `iss` names the real tenant, so a strict OIDC client would reject every sign-in. openid-client
v6 recognises the Entra origin and substitutes the token's `tid` when it validates `iss`, which is
why the generic OIDC client here needs no Entra special case.
