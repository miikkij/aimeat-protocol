# 04 Identity and access

> Checked against AIMEAT node 4.4.0 (commit b7e9752f1) on 2026-12-03. Maintained with the code: see the README for how.

This page answers how people, AI agents and apps sign in to a node, who may get an account, what each role may do, and what happens when a person leaves. It is for the identity and access management owner and the security officer. The setup steps for Entra, SAML and SCIM stay in [Organisation node sign-in](../organisation-node-sign-in.md); this page says what to decide and what the code does.

## Principal types

| Principal | Identity form | How it authenticates | Source |
|---|---|---|---|
| Person (GHII, a human identity) | `alice@node-id` | Password, passkey, sign-in link, an outside identity provider (OIDC or SAML) | [Identity model](../coding-guidelines/identity-model.md) |
| AI agent (GAII) | `claude#alice@node-id` | Device authorization (RFC 8628) or MCP OAuth 2.1, approved by its owner, or approved at once for an operator service the operator switched on for every account (see Agent identities) | `aimeat/src/routes/agents/device-auth.ts`, `aimeat/src/mcp/oauth.ts` |
| Ecosystem app (GEAI) | `eco:app#alice@node-id` | Hello, owner approval, token, with its key pinned at first contact | [Building an ecosystem app](../building-an-aimeat-compatible-ecosystem-app.md) |
| Hosted app | an app on `<app>.apps.<host>` | A scoped app grant the owner approves (PKCE code flow) | `aimeat/src/routes/app-grants.ts` |
| Visitor from another node | `alice@home-node`, role `federated` | Signed in on its home node; off by default (`AIMEAT_FEDERATION_AUTH_POLICY=disabled`) | `.claude/rules/security.md` |
| Outside party | `party:alice/name@node-id` | A key or short party token; reads only the data packages shared with it by name | [Identity model](../coding-guidelines/identity-model.md) |
| Incoming webhook (an outside program writing in) | `receiver:alice/name@node-id` | Its own API key (a random value with the prefix that marks an incoming webhook's API key) on `/v1/receive/alice/name` only; writes into exactly one key, key prefix or row space of its owner; refused 401 on every other route | `aimeat/src/services/receivers/verify.ts`, `aimeat/src/auth/middleware.ts` |

## Sign-in methods

| Method | Default | Settings | What IT decides | Source |
|---|---|---|---|---|
| Password | On for everyone (`AIMEAT_PASSWORD_SIGN_IN=on`) | `AIMEAT_PASSWORD_SIGN_IN` (`on`, `operators`, `off`), `AIMEAT_SIGN_IN_LOCKOUT` (`off`), `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` (5) and `AIMEAT_PASSWORD_LOCKOUT_MINUTES` (15) when the lockout is on, `AIMEAT_LOGIN_RATE_LIMIT_MAX` | Whether people sign in locally at all: `operators` keeps the password for operator accounts only, `off` for nobody (see below). Whether wrong attempts lock an account: no by default (see below). | `aimeat/src/utils/password-validation.ts`, `aimeat/src/services/password.ts`, `aimeat/src/services/sign-in-policy.ts` |
| Passkey (WebAuthn) | On | `AIMEAT_PASSKEY_ENABLED`, `AIMEAT_PASSKEY_RP_ID`, `AIMEAT_PASSKEY_EXTRA_ORIGINS` | The domain, before the first passkey (see below). | `aimeat/src/routes/passkeys.ts`, `aimeat/src/config/types-account-security.ts` |
| Two-step sign-in (TOTP) | Available, armed by each person; required for nobody (`AIMEAT_TWO_STEP_REQUIRED=off`) | `AIMEAT_TWO_STEP_REQUIRED` (`off`, `operators`, `everyone`), `AIMEAT_TOTP_ENABLED`, `AIMEAT_TOTP_MAX_FAILED` (5) and `AIMEAT_TOTP_LOCKOUT_SECONDS` (300) when the lockout is on, `AIMEAT_TOTP_BACKUP_CODE_COUNT` (10) | Who must use it: operator accounts or every account (see below). | `aimeat/src/config/types-account-security.ts`, `aimeat/src/services/sign-in-policy.ts` |
| Sign-in link by email | Per account: on once the person has proved an address through email verification or attach-email, off for accounts created by SCIM, SAML or OIDC; no node-wide switch | Rate limit 5 requests per IP address per 10 minutes. Opening the emailed address checks the link and spends nothing; the person's press on the node's own sign-in dialog (a form post) spends it and opens the session, so a mail filter that fetches links neither signs in nor uses the link up. A press posted from another origin is refused | Whether email delivery is configured. | `aimeat/src/services/login-link.ts`, `aimeat/src/routes/ghii/web-verify.ts`, `aimeat/src/routes/ghii/login-link-open.ts`, `aimeat/src/routes/ghii/login-link-second-factor.ts` |
| Microsoft Entra ID (OIDC) | Off | `AIMEAT_ENTRA_OAUTH_ENABLED`, `AIMEAT_ENTRA_OAUTH_TENANT`, `AIMEAT_ENTRA_ALLOWED_TENANTS`, `AIMEAT_ENTRA_LINK_DOMAINS` | Tenants allowed, domains whose addresses count as verified. | `aimeat/src/services/oidc-providers.ts` |
| Google (OIDC) | Off | `AIMEAT_GOOGLE_OAUTH_ENABLED` and client settings | Whether any Google account may sign in (there is no domain gate). | `aimeat/src/services/oidc-providers.ts` |
| Casdoor (OIDC) | Off | `AIMEAT_CASDOOR_OAUTH_ENABLED`, `AIMEAT_CASDOOR_LINK_DOMAINS` | Only when the organisation runs Casdoor. | `aimeat/src/services/oidc-providers.ts` |
| SAML 2.0 | Off | `AIMEAT_SSO_ENABLED`, connections managed at runtime | The IdP, the email domains of each connection. | `aimeat/src/routes/saml-login.ts`, `aimeat/src/services/saml-sp.ts` |
| SCIM 2.0 provisioning | Off | Same switch; a token per connection | Whether the directory pushes joiners and leavers. | `aimeat/src/routes/scim.ts`, `aimeat/src/services/scim-users.ts` |

## Who may get an account: registration modes

`AIMEAT_REGISTRATION_MODE` decides account creation only. Existing accounts sign in under every mode ([Organisation node sign-in](../organisation-node-sign-in.md), section 1).

| Mode | Password registration | First sign-in through a provider | Invitation |
|---|---|---|---|
| `open` (default) | yes | yes | yes |
| `oauth` | no | yes | yes |
| `invite` | no | no | yes |
| `closed` | no | no | no |

- An invalid value stops the node from starting, because the default is not a safe fallback (`aimeat/.env.example`).
- An operator can change the mode at runtime with `PUT /v1/admin/config` and `registration.mode` ([Organisation node sign-in](../organisation-node-sign-in.md), section 4).
- Under `oauth` and `invite`, any member can create an invitation, and the invited person gets an account with a password ([Organisation node sign-in](../organisation-node-sign-in.md), section 6), unless `AIMEAT_PASSWORD_SIGN_IN` is `operators` or `off`: then an invitation that sets a password is refused (403 `PASSWORD_SIGN_IN_OFF`, `aimeat/src/routes/invite-accept.ts`).
- The node makes no account of its own for testing. From 2026-11-26 to 2026-11-28 a signed-in app playtest made a throwaway account named `playtest` followed by twelve hexadecimal characters; the playtest is removed, and an account a run left behind is erased with the account erasure at the next start (`aimeat/src/services/app/retired-playtest-members.ts`).
- For an organisation node: `oauth` plus the Entra tenant allowlist, or `invite` when every person is named by hand. Pair it with `AIMEAT_CONTENT_ACCESS=signed-in` so that a visitor without an account sees nothing ([Organisation node sign-in](../organisation-node-sign-in.md), section 6b).

## Organisation sign-in: OIDC, SAML and SCIM

### Microsoft Entra ID (OIDC)

- The node checks the `tid` claim of the verified ID token against `AIMEAT_ENTRA_ALLOWED_TENANTS` on every sign-in, not only the first. Removing a tenant locks its people out and keeps their data (`aimeat/src/services/oidc-providers.ts`, [Organisation node sign-in](../organisation-node-sign-in.md), section 6).
- The node asks for `openid`, `profile` and `email` only: no Microsoft Graph permission ([Organisation node sign-in](../organisation-node-sign-in.md), section 3).
- `AIMEAT_ENTRA_ALLOWED_TENANTS` is environment-only. The tenant (`AIMEAT_ENTRA_OAUTH_TENANT`) and the Entra switch can be changed on the Config page and take effect at restart (`aimeat/src/services/config/schema-access.ts`). Without an allowlist, the tenant alone is the gate, so an operator can widen Entra sign-in without a deploy; set the allowlist, or seal those settings (below), when that must take a deploy ([Organisation node sign-in](../organisation-node-sign-in.md), section 4).
- A guest in the organisation's own tenant has that tenant's `tid` and passes the gate ([Organisation node sign-in](../organisation-node-sign-in.md), section 6).

### Google (OIDC)

- The node maps `sub`, `email` and `email_verified`. It has no setting to restrict sign-in to one Google Workspace domain (`aimeat/src/services/oidc-providers.ts`). On an organisation node, leave it off, or use `invite` mode so that only invited people get accounts.

### SAML 2.0

| Property | Behaviour | Source |
|---|---|---|
| Library | `@node-saml/node-saml`; the node does no XML signature work of its own | `aimeat/src/services/saml-sp.ts` |
| Signature | A signed assertion is required; the outer Response need not be signed | `aimeat/src/services/saml-sp.ts` |
| Checks before any account is read | Signature, Audience, InResponseTo, validity window | `aimeat/src/routes/saml-login.ts` |
| Browser binding | An SP-initiated round finishes only in the browser that started it | `aimeat/src/routes/saml-login.ts` |
| IdP-initiated sign-in | Refused unless the connection allows it (`allow_idp_initiated`) | `aimeat/src/services/sso/connections.ts` |
| Account mapping | NameID, then a SCIM `externalId`, then a verified email inside the connection's own domains, then a new account under the registration mode | `aimeat/src/routes/saml-login.ts` |
| Hidden connections | A connection can be hidden from the public sign-in dialog | `aimeat/src/services/sso/connections.ts` |
| AuthnRequest signing, encrypted assertions | Not supported: the SP metadata contains no signing or decryption certificate | `aimeat/src/services/saml-sp.ts` |
| Single Logout | Not found in the code | `aimeat/src/routes/saml-login.ts` |

### SCIM 2.0

- One bearer token per SSO connection, shown once; only its SHA-256 hash is stored. The token works only on its own connection's path; a JWT or personal access token on the SCIM endpoint answers 401 (`aimeat/src/routes/scim.ts`).
- Users only. Groups are not declared, so group-based role mapping is not available (`aimeat/src/services/scim-users.ts`).
- A connection reads and writes only the accounts it manages (`managedBy`). It adopts an existing account only when that account's locally verified email is in the connection's domains (`aimeat/src/services/scim-users.ts`).
- `active: false` and DELETE deactivate the account; they never erase it. A connection can never deactivate an operator account (`aimeat/src/services/scim-users.ts`).
- Entra's provisioning URL needs the `?aadOptscim062020` flag ([Organisation node sign-in](../organisation-node-sign-in.md), section 7).

### Who changes the SSO setup

- Connections are managed by an operator on the admin Organisation sign-in tab, over `/v1/admin/sso/connections`, or with `aimeat_admin_sso_list`, `aimeat_admin_sso_get`, `aimeat_admin_sso_create`, `aimeat_admin_sso_update`, `aimeat_admin_sso_delete`, `aimeat_admin_sso_idp_metadata` and `aimeat_admin_sso_scim_token` (`aimeat/src/mcp/admin-sso.ts`).
- `AIMEAT_SSO_CONNECTIONS_LOCKED=true` refuses every connection write with 403. Sealing `AIMEAT_SEALED_CONFIG_KEYS=sso.enabled,sso.connections_locked` freezes the SAML and SCIM setup only (`aimeat/.env.example`). To make "who may sign in" a deploy decision, also seal `registration.mode`, `auth.google_enabled`, `auth.entra_enabled`, `auth.entra_tenant` and `auth.entra_link_domains`.

## Leavers: deactivation and erasure

```mermaid
flowchart LR
  idp["Directory: user disabled or deleted"] -->|SCIM active:false or DELETE| deact
  op["Operator: Deactivate on the Owners tab, or aimeat_admin_owner_disable"] --> deact
  deact["Account deactivated<br/>flag written first"] --> creds["Every credential ends in the same request"]
  deact --> bg["Schedules, workflow triggers, unattended extension runs, queued AI jobs wait"]
  deact --> data["Data, memberships and history stay"]
  data -->|operator or the person, in person| erase["Erasure: DELETE /v1/owners/:name"]
  deact -->|aimeat_admin_owner_enable| react["Reactivated: the person signs in again, old sessions and tokens stay dead"]
```

Incoming webhook API keys and outside party keys are not revoked: they are refused while the account is deactivated and work again on reactivation, as schedules do. To end one for good, delete the incoming webhook or the party, or have the operator stop the incoming webhook.

| What | On deactivation | Source |
|---|---|---|
| Browser sessions, agents' device tokens, ecosystem app tokens | Revoked | `aimeat/src/services/owner/lifecycle.ts` |
| Personal access tokens | Revoked | `aimeat/src/services/owner/lifecycle.ts` |
| App grants | Revoked | `aimeat/src/services/owner/lifecycle.ts` |
| MCP OAuth tokens | Refused at every request; refresh tokens deleted | `aimeat/src/services/owner/lifecycle.ts` |
| Live connector tunnels | Closed, on every process of the node | `aimeat/src/services/owner/lifecycle.ts`, `aimeat/src/services/connect-tunnel/cross-process.ts` |
| New sign-in | 403 `ACCOUNT_DISABLED` on every method, SAML included | `aimeat/test/e2e-owner-deactivation.ts`, `aimeat/src/routes/saml-login.ts` |
| Schedules, workflow triggers, unattended extension runs | Skipped with a log line, kept | `aimeat/src/services/owner/lifecycle.ts` |
| AI jobs already queued, and jobs a restart or another process takes up | Wait in the queue with a sentence that names the deactivation; nothing is paid or written; they run after reactivation | `aimeat/src/services/ai-jobs/run-gate.ts` |
| Incoming webhook API keys | Refused with 403 `ACCOUNT_DISABLED` on every call; nothing is written, read or deleted. The incoming webhook is kept and the API key works again on reactivation | `aimeat/src/services/receivers/verify.ts` |
| Outside party keys and tokens, share links, app party sign-ins | Refused with 403 `ACCOUNT_DISABLED`; nothing shared can be read. The party is kept and its key works again on reactivation | `aimeat/src/services/parties/verify.ts`, `aimeat/src/services/parties/invite.ts`, `aimeat/src/services/app-parties/service.ts` |
| Webhooks to the person's agents | Not sent, nothing counted against the webhook; delivery resumes on reactivation | `aimeat/src/services/webhook-dispatcher.ts` |
| Data, organism memberships, history | Kept | [Organisation node sign-in](../organisation-node-sign-in.md), section 7 |
| Other federated nodes | The federation attestation refuses the account | `aimeat/test/e2e-owner-deactivation.ts` |

- Each deactivation and reactivation by an operator writes an operator trail: a usage row, a log line and a line on the person's feed (`aimeat/src/services/owner/lifecycle.ts`).
- Erasure is a separate, final act. The person, or an operator, both in person, call `DELETE /v1/owners/:name` (`aimeat/src/routes/owners.ts`). An organism the person owned passes to an admin or member, or is left without a seated owner when there is nobody (`aimeat/src/services/owner/erasure.ts`).
- AI jobs of the person and their agents that are still queued, running, or waiting for a deactivated account stop at the erasure. Nothing more is paid for them, and no job record, answer or job log is written for the erased account, so a later account with the same name finds none (`aimeat/src/services/ai-jobs/service.ts`, `aimeat/src/services/ai-jobs/run-gate.ts`).

## Organism code keys

- An owner of an organism can make a code key: the node makes an account whose password is the code that owner chose, so that owner knows it until the holder signs in. The holder's first sign-in replaces the code with a new password, whichever method it is: password, passkey, sign-in link by email, or an identity provider (`aimeat/src/services/owner/session.ts`, `aimeat/src/services/key-credentials.ts`).
- The new password is shown to the browser that completed the first sign-in. After a password or passkey sign-in it is in the sign-in answer, and the node does not mail it at that sign-in. An address that was verified before the first sign-in never gets it, because the person who minted the key could have verified an address of their own. When the account had no verified address, the node keeps the password sealed and mails it once to the address the holder verifies later, with a code asked for after the first sign-in, unless the password has changed by then (`aimeat/src/services/key-credentials.ts`). After a sign-in link or an identity provider, the code stops working at once and the new password is shown once to that browser session, never mailed (`aimeat/src/routes/ghii/key-credentials-screen.ts`). On the same screen the holder can add a passkey and confirm an email address of their own (`aimeat/src/static/sdk-libs/auth/modal-key-credentials.js`).
- Confirming an email address with the code before the first sign-in (`POST /v1/ghii/verify-email`, or `GET /v1/ghii/magic-link/verify` after it) gives out the account's app agent key without counting as the first sign-in. The first sign-in, by any method, rekeys that agent: the key and every token issued with it before stop working, and the screen and the sign-in answer say so (`agent_keys_ended`). The agent and its permissions stay (`aimeat/src/services/key-credentials.ts`).
- A code key acts only on the account it made. Erasing that account closes the key, and an account registered later with the same name is not listed, cancelled or given a new password by the old key (`aimeat/src/services/owner/erasure.ts`, `aimeat/src/routes/organisms/workspace-access.ts`).

## Passkeys and the domain

- The relying party ID (RP ID) is the host of `AIMEAT_BASE_URL` unless `AIMEAT_PASSKEY_RP_ID` names another (`aimeat/src/config/types-account-security.ts`).
- The RP ID is immutable at runtime (`immutable: true` in `aimeat/src/services/config/schema.ts`). A passkey is bound to its RP ID for good: changing the node's domain makes every registered passkey unusable ([WebAuthn Level 3, RP ID](https://www.w3.org/TR/webauthn-3/#rp-id)).
- Decide the node's final domain before the first person registers a passkey. Set `AIMEAT_PASSKEY_RP_ID` to a parent domain only when keys must also work on other subdomains of it.
- A passkey is a sign-in method of its own, not a second factor after the password; the node asks no TOTP code after a passkey (`aimeat/src/routes/passkeys.ts`).

## Two-step sign-in (TOTP): where it is asked

| Sign-in path | Is the TOTP code asked when the account has armed it? | Source |
|---|---|---|
| Password | Yes | `aimeat/src/services/password-check.ts` |
| Sign-in link by email | Yes | `aimeat/src/routes/ghii/login-link-second-factor.ts` |
| First OIDC or SAML sign-in that matches the account by email | Yes, once; the provider identity is linked only after a correct code | `aimeat/src/routes/ghii/login-link-second-factor.ts` |
| Later OIDC or SAML sign-ins | No: the identity provider is the factor | [Organisation node sign-in](../organisation-node-sign-in.md), section 7 |
| Passkey | No: the device is the factor | `aimeat/src/routes/passkeys.ts` |
| Admin key sign-in on `/v1/admin` | Removed in 4.0.0: refused (410) for every account | `aimeat/src/routes/admin.ts` |

- The secret is encrypted with `AIMEAT_ENCRYPTION_KEY` (or `AIMEAT_TOTP_ENCRYPTION_KEY`, or `AIMEAT_ENCRYPTION_KEY_1` when the data key is being replaced and the second key is current); with none, nobody can arm TOTP (`aimeat/.env.example`, [Key rotation](../operations/key-rotation.md)).
- **Recovery.** A person removes their own factor with a current code or a backup code. An operator can remove another person's factor without a code (`DELETE /v1/admin/owners/:name/totp`, `aimeat_admin_totp_reset`); the password still stands, the person gets an account event naming the operator, and the node logs a warning. An operator cannot reset their own factor: another operator or a backup code does it (`aimeat/src/services/totp-recovery.ts`).

## Requiring two-step sign-in, limiting password sign-in

Two settings decide the sign-in policy. Both can be changed while the node runs: on the admin Config page, with `PUT /v1/admin/config` or with `aimeat_admin_config_set` (`aimeat/.env.example`, `aimeat/src/services/config/schema-access.ts`).

| Setting | Values | What it does | Source |
|---|---|---|---|
| `AIMEAT_TWO_STEP_REQUIRED` (Config `auth.two_step_required`) | `off` (default), `operators`, `everyone` | Who must use two-step sign-in: nobody, accounts with the operator role, or every account | `aimeat/src/services/sign-in-policy.ts` |
| `AIMEAT_PASSWORD_SIGN_IN` (Config `auth.password_sign_in`) | `on` (default), `operators`, `off` | Who may sign in with a password: everyone, operator accounts only, or nobody | `aimeat/src/services/sign-in-policy.ts` |

The sign-in dialog's headline and the line under it can be the operator's own words per language (`AIMEAT_SIGN_IN_TITLE_EN|FI|ES` and `AIMEAT_SIGN_IN_LINE_EN|FI|ES`, Config `auth.sign_in_title_*` and `auth.sign_in_line_*`; empty by default). They are display text only: plain text of one line, at most 200 characters, escaped before display, and they change no sign-in rule (`aimeat/src/services/config/schema-access.ts`, `aimeat/src/static/sdk-libs/auth/modal.js`). The same holds for the band at the dialog's left that names the server (`AIMEAT_SIGN_IN_BAND`, at most 24 characters; `AIMEAT_SIGN_IN_BAND_BACKGROUND` and `_TEXT_COLOR`, `#RRGGBB` only; `AIMEAT_SIGN_IN_BAND_IMAGE`, a path on the node itself and never another host, so the dialog loads no outside address; Config `auth.sign_in_band*`; no word and no picture by default, which shows no band): display only, escaped, changing no sign-in rule (`aimeat/src/static/sdk-libs/auth/modal-band.js`).

**Required two-step sign-in.**

- A covered account without TOTP that signs in with a password or an emailed link gets no session. The password route answers 403 `TWO_STEP_SETUP_REQUIRED` with a setup token; the emailed link opens the enrolment step of the sign-in dialog. The token lasts 10 minutes, is bound to one account and works once; only its SHA-256 hash is stored (`aimeat/src/services/two-step-setup.ts`).
- The person enrols at `POST /v1/ghii/login/two-step/start` and `POST /v1/ghii/login/two-step/finish`. Finish checks the first code, arms TOTP, gives the backup codes once and signs the person in (`aimeat/src/routes/ghii/login-two-step.ts`).
- A passkey sign-in and an identity provider sign-in (OIDC or SAML) satisfy the rule; on those paths the factor is the device or the identity provider's MFA (`aimeat/src/services/sign-in-policy.ts`).
- A session refresh of a covered account with no TOTP, no passkey and no identity provider link is refused, so the person signs in again and enrols (`aimeat/src/services/owner/session.ts`).
- Agents, ecosystem apps and visitors from another node are not covered (`aimeat/src/services/sign-in-policy.ts`). When this node is the home node of a federated sign-in, it refuses a covered account without TOTP (`aimeat/src/routes/federation-auth.ts`).
- The rule needs TOTP on: a save that leaves it required while `AIMEAT_TOTP_ENABLED` is false is refused with 409 `TWO_STEP_NEEDS_TOTP`, whichever of the two settings the save changes. Set that way from the environment, the node starts and logs a `SECURITY` warning (`aimeat/src/services/config/admin-view.ts`, `aimeat/src/index-start.ts`).

**Password sign-in.**

- `off` refuses with 403 `PASSWORD_SIGN_IN_OFF` every local password sign-in, password registration, invitation with a password, organism code key, password reset and password change. The sign-in dialog then shows no password form (`aimeat/src/services/sign-in-policy.ts`, `aimeat/src/routes/ghii/recovery.ts`, `aimeat/src/static/sdk-libs/auth/modal.js`).
- `operators` keeps the password for operator accounts, as the fallback when the other methods fail. The node checks the password first and the role after, and a non-operator gets the same `PASSWORD_SIGN_IN_OFF`, so the answer does not tell the role (`aimeat/src/services/sign-in-policy.ts`).
- The first operator still gets a password, through the setup wizard or `POST /v1/admin/setup/register` (`aimeat/src/services/sign-in-policy.ts`, `aimeat/src/routes/admin/setup-register.ts`).
- Saving `off` is refused with 409 `OPERATOR_LOCKOUT` while no operator account has a passkey or an identity provider link. Set that way from the environment, the node starts and logs a `SECURITY` warning (`aimeat/src/services/sign-in-policy.ts`, `aimeat/src/index-start.ts`).

**Lockout after wrong attempts.** `AIMEAT_SIGN_IN_LOCKOUT` (Config `auth.sign_in_lockout`) is `off` by default.

- `off`: wrong passwords and wrong two-step codes are not counted and lock no account, and a lock stored while it was on no longer holds. A person cannot be kept out by someone guessing at their username. Guessing is bounded per address by the growing delay and the login rate limit (`aimeat/src/middleware/login-tarpit.ts`, `AIMEAT_LOGIN_RATE_LIMIT_MAX`), not per account: guesses from many addresses at one account are not stopped by a count.
- `on`: `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` wrong passwords lock the account for `AIMEAT_PASSWORD_LOCKOUT_MINUTES` (429 `PASSWORD_LOCKED`), and `AIMEAT_TOTP_MAX_FAILED` wrong codes for `AIMEAT_TOTP_LOCKOUT_SECONDS` (429 `TOTP_LOCKED`) (`aimeat/src/services/password-check.ts`).
- An organisation whose policy requires an account lockout sets it `on`.

**Who changes them.** A change that weakens any of these settings is refused to an AI credential with 403 `PERSON_REQUIRED`; the operator makes it signed in in person. A change that tightens works from an AI too, for example with `aimeat_admin_config_set`. The same rule refuses an AI the removal of a saved value of these settings (`DELETE /v1/admin/config/:path`). Each setting's row in the Config schema contains the rule. The admin Config API, its MCP tool and the reset apply it. The Consul import (`POST /v1/admin/consul/import`) applies it to an AI credential too: a Consul value that would weaken one of these settings is not imported, and the answer names it in `held_back`; the operator in person imports every value. An import with `aimeat config import` at the server does not apply it, because the values come from the operator's own configuration and no AI credential runs it (`aimeat/src/services/config/strictness.ts`, `aimeat/src/services/config/admin-view.ts`, `aimeat/src/services/sign-in-policy.ts`, `aimeat/src/services/consul-config.ts`).

## First-run setup

- While the node has no operator, it prints a one-time setup code in its start log. Every route that would create the first operator asks for it, unless the base URL is loopback and the request comes from this machine with no forwarding header (`aimeat/src/services/setup-code.ts`): the setup wizard, self-registration, an identity provider's first sign-in, and `POST /v1/admin/setup/register`, which asks for the admin password and the code (`aimeat/src/routes/admin/setup-register.ts`).
- The code has 60 bits of randomness; only its SHA-256 digest is kept in memory; it is used once; a restart issues a new one while the node still has no operator (`aimeat/src/services/setup-code.ts`).
- `AIMEAT_SETUP_ALLOWED_IPS` can also limit the setup to named addresses (`aimeat/.env.example`).
- The admin setup page `/v1/admin/setup` is opened with `AIMEAT_ADMIN_PASSWORD`, or with a random secret the node writes to a file (mode 0600) while it has no owner and deletes after. It answers 410 once an operator exists, unless `AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR=true`, which is for test nodes only (`aimeat/.env.example`).

## Roles and what they may do

The node has one account role above a person, `operator`. There is no separate `admin` role on the node. Inside an organism the roles are creator, admin and member, and on a workspace `viewer` or `contributor`.

| Action | Operator | Owner (person) | Organism creator or admin | Organism member | Agent (GAII) | Ecosystem app (GEAI) | Hosted app grant |
|---|---|---|---|---|---|---|---|
| Change node configuration, SSO, sealed keys excepted | yes | no | no | no | only with `operator:admin` ticked by an operator | no | no |
| Deactivate, reactivate, reset TOTP of another account | yes | no | no | no | only with `operator:admin` | no | no |
| Grant or revoke the operator role | yes (not the last operator, not self) | no | no | no | only with `operator:admin` | no | no |
| Read and write own memory, files, apps | yes | yes | yes | yes | within its scopes | within its scopes and data areas | within the granted scopes |
| Change password, recovery address, second factor, passkeys | own account | own account | own account | own account | only with `account:security`, an exact tick | no | never |
| List and remove the ecosystem apps connected to the account | own account | own account | own account | own account | only with `account:security`, an exact tick | no | no |
| Invite and remove organism members, grant workspace roles | as owner of the organism | as owner of the organism | yes | no | with `organism:invite`, where its owner may | no | no |
| Read a workspace | as granted | as granted | yes | as granted (`viewer`, `contributor`) | its owner's grants, within its scopes and clearance | as scoped | as scoped |
| Write a workspace space whose `writeRole` is `owner` or `admin` | as their organism role | as their organism role | yes | only the workspace's creator, and only on `owner` | its owner's standing, within its scopes | its owner's standing, within its scopes | its person's standing |
| Publish an app | yes | yes | yes | yes | with `app:write` | within its scopes | not with `app:write`, which an app cannot ask |
| Approve an agent | own agents; through `agents.operator_services`, an operator service's agent in every account | own agents | own agents | own agents | a sibling, never with more scopes than its own | no | no |

Sources: `aimeat/src/auth/middleware.ts` (role order operator, owner, agent or ecosystem), `aimeat/src/routes/admin/monitoring.ts` (operator grant and revoke), `aimeat/src/auth/account-security.ts` (account security endpoints), `aimeat/src/routes/ecosystem-apps.ts` (listing and removing ecosystem apps), `aimeat/src/services/workspace/roles.ts` (workspace roles go to the person and their agents), `aimeat/src/services/organism/write-role.ts` (a space's `writeRole` on every write path, memory and row spaces alike; a server that ran before 2026-11-21 keeps the spaces members already wrote in as they were until the operator decides on the Security page, `aimeat/src/services/workspace/write-role-hold.ts`), `aimeat/src/services/app/grant-vocabulary.ts` (what an app may ask), `aimeat/src/utils/scope-coverage.ts` (words outside every wildcard).

## Agent identities

```mermaid
sequenceDiagram
  participant A as Agent (AI client)
  participant N as Node
  participant O as Owner (browser)
  A->>N: POST /v1/agents/device-authorize (asked scopes)
  N-->>A: user code and verification address
  O->>N: opens the address, signs in on the front page if needed, returns, picks the scopes
  O->>N: POST /v1/agents/verify (approve)
  A->>N: POST /v1/agents/device-token (polls)
  N-->>A: agent JWT with the approved scopes
```

- **Approval.** The owner approves each agent and picks its scopes ([Identity model](../coding-guidelines/identity-model.md)), with one exception the operator switches on: an operator service (next point). With `AIMEAT_SAME_OWNER_AUTO_APPROVE=true` (the default), a request made by the same owner's own session or one of their agents is approved without a second press; never across owners and never with more scopes than the approver holds (`aimeat/.env.example`).
- **Operator services: an agent in every account with no approval by the person.** `AIMEAT_OPERATOR_SERVICES` (`agents.operator_services`) is a JSON list of at most 8 outside services; it is empty, so off, by default. Each entry must carry a `description` of 20 to 300 characters, the operator's own sentence on what the service does for a person and why it is on; it is what each person reads in the notice, on the agent's mark and card, and in their AI's list of agents. An operator switches it on: on the Config tab, through their own agent holding `operator:admin` (`aimeat_admin_config_set`), or in the environment. An entry's `audience` is `"all"` (the default) or `{ "accounts": [...] }`, up to 500 named local accounts. A service then asks for an agent for each active local account in its audience through `POST /v1/agents/device-authorize`, and the node approves it at once when the caller is an agent of an operator account holding `operator:service-provision` (outside every wildcard), its name is the entry's `credential_agent`, the person has not turned the service off, and every asked word is inside the entry (`aimeat/src/services/operator-services/eligibility.ts`). When the entry's own credential agent asks for its entry's name and the node refuses (an account outside the audience, a person who turned the service off, an entry that is off or unusable, a word outside the entry), the answer is 403 `OPERATOR_SERVICE_REFUSED` and nothing is stored: no pending request is written for the person to approve. While an entry exists, enabled or not, its id is reserved for its service: a request from anyone else for a new agent under that name (another service's credential agent, the person, their agents) on device authorization, `POST /v1/agents`, an agent proposal or its approval, or `POST /v1/agents/import` is refused with 403 `OPERATOR_SERVICE_KEY`, and nothing is stored (`aimeat/src/services/operator-services/service-key.ts`). A person's own agent that already had the name before the entry keeps working and reconnects by the ordinary rules; the service then gets no agent for that person. When no entry has the id, the name is free again, so an operator chooses an id nobody uses. A pending request whose agent name is an entry id, such as one stored before the entry, is never shown to a person: not in their pending list, the home feed's count or their list of what waits for them (`aimeat/src/services/operator-services/pending.ts`). So a service can never put a request in front of a person it does not cover, or one who turned it off. An operator's agent holding only `operator:admin` does not make that approval. Who reads what (`aimeat/src/services/operator-services/listing.ts`): the operator in person, and an operator's agent holding `operator:admin` (`aimeat_admin_service_access`, the word of the other operator read tools), read every entry with its counts and the accounts any entry covers; the credential agent reads only its own entry's accounts; a person and their agents read only their own state with each service. Both words are checked against the account as well, so a non-operator's agent holding either word is refused. A disabled account, the anonymous account and a person of another node are never covered. The validator refuses an entry that names `*` or a domain wildcard, a word outside the wildcard other than `memory:read-as-owner`, a word the node does not know, or a word that makes or changes agents, credentials, consents, shares, receivers, packages or secrets (`NEVER_IN_OPERATOR_SERVICE`); the node's agent ceiling (`AIMEAT_MAX_AGENT_SCOPES`) is checked again whenever the setting is read (`aimeat/src/config/operator-services.ts`). An entry that names `memory:write-as-owner` must name `write_prefixes`, and the service's agent then writes, patches, deletes and restores as the person only under those key prefixes (`aimeat/src/services/operator-services/write-fence.ts`). The one exception to the rule that a person gives a word outside the wildcard only themselves is `memory:read-as-owner`: an entry may name it only with `private_read_reason` (20 to 300 characters, refused without the word), and the service's agent then reads every covered person's private records with no approval by them; each person is told in the notice, on the agent's mark and card and in the list of services, apart from the other permissions, with the operator's reason, and the approval's operator action and trail line name the private read. Each person sees the agent marked as set by the operator, gets one notice in their language, and can turn a service that is not required off for themselves at any time, by removing the agent or with `DELETE /v1/operator-services/{id}/me`; that choice is kept and only the person turns it on again (`aimeat/src/services/operator-services/person-switch.ts`). An entry with `required: true` takes that choice away: the person and the person's other agents cannot remove or stop the agent, narrow the words the entry gave, change its mode, run mode, task-start setting or clearance, or set its webhook (403 `OPERATOR_SERVICE_REQUIRED`, `aimeat/src/services/operator-services/required.ts`); they can still see it, read its activity, give it instructions and material and add words of their own, and erasure of the account still removes it. A person who had turned a service off gets its agent again at the next request after it becomes required, with a notice that says so. The operator turns a service off or on for one account with `PUT /v1/operator-services/{id}/accounts/{account}` (`aimeat_admin_service_access` `account_off` and `account_on`, or the Config tab's Agents group), with an optional reason of at most 300 characters; the person reads the reason on their Agents page (`operator_off_reason`), and the operator's account list shows it with who switched and when (`reason`, `by`, `at`, `aimeat/src/services/operator-services/listing.ts`); while it is off the service gets no agent for that account, and each switch is an operator action and an `operator-services` event (`aimeat/src/services/operator-services/operator-switch.ts`). Each approval is an operator action (a row in the operator's usage stream, a SIEM event and an `operator_acted` line on the person's account feed, `aimeat/src/services/operator/access-audit.ts`), a trail event (`agent.approved`), and the person's notice. Removing an entry, setting it to `enabled: false` or switching the setting off ends every agent the entry made, sessions and MCP sessions included, and deletes it; what the agents wrote stays with each person (`aimeat/src/services/operator-services/sweep.ts`). The risk: the service holds the credential agent's token and every per-person agent's token, so one leak at the service reaches every covered account, inside the entry's words and write prefixes, and with the private read every covered person's private records. What limits it: the entry's own list, the words it may never name, the write prefixes, the audience, each person's off switch where the entry is not required, and the operator's switches. Taking `operator:service-provision` from the credential agent, or removing it, stops new agents; setting the entry to `enabled: false` ends the agents already made.
- **Operator services: one credential path, and what still binds a service.**
  - *One credential path.* Only the service gets a credential for its agent, and only through its own device-authorization request. Nobody else can get one or change its key, the person and the person's other agents included, whether the entry is required or not. A device-authorization request for that agent's name from anyone else is refused with 403 `OPERATOR_SERVICE_KEY`, and no pending request is kept. The MCP OAuth consent, the code exchange and the refresh for that agent are refused, and the consent page does not offer it. A rekey, a move to another server, a migration and a v2 enrolment are refused too (`aimeat/src/services/operator-services/service-key.ts`, `aimeat/src/mcp/oauth.ts`, `aimeat/src/routes/agents/device-auth.ts`).
  - *The private read ends at once.* `memory:read-as-owner` counts only while the present setting grants it: the entry exists, is on, names the word with its reason, the account is in its audience, and the operator has not switched the service off for that account. When any of these stops being true, the agent loses the private read at its next request, before any sweep runs (`aimeat/src/services/operator-services/private-read.ts`).
  - *Reserved names.* An entry id or a `credential_agent` that is a name the node uses for its own agents is refused with the reason: `app`, `chat`, `shared`, `concierge`, `workflow-manager`, `workflow-inspector`, and any name that starts with `apptester-` (`aimeat/src/config/operator-services.ts`).
  - *A service does not change its own entry.* An agent that is the `credential_agent` of any entry, in the stored value or in the value being saved, cannot save or reset `agents.operator_services`, even with `operator:admin`, on the Config tab's routes and through `aimeat_admin_config_set`. The operator in person, or another operator agent, can (`aimeat/src/services/operator-services/config-write.ts`).
  - *"Allow always" does not touch a service's agent.* The person's setting that gives a word to all of their agents neither gives a word to a service's agent nor takes away a word the entry gave.
  - *A wider entry applies at once.* When the operator adds a word to an entry, the service's agent gets it at its next request, and loses it again when the entry narrows.
  - *A required entry and the person's earlier choices.* A person's own off is kept while an entry is required, and holds again when the entry stops being required. When an entry is or becomes required, a stop, a lower clearance and budget limits that the person set before are put back as the approval set them, and the person cannot change the agent's runtime source (`aimeat/src/services/operator-services/required-restore.ts`).
  - *What still binds a service.* Classification labels, consents and organism rules keep binding a service's agent, required or not, with the private read or not: they are the data owner's and the organisation's rules. So a service sees only what the person's clearance rules and consents let it see, and content above its clearance stays closed to it. An organisation that needs a service to see everything sets its classification policy for that: the clearance it gives new agents, and the labels on its content.
- **Scopes.** Defaults come from `AIMEAT_DEFAULT_AGENT_SCOPES` and the ceiling from `AIMEAT_MAX_AGENT_SCOPES` (`aimeat/.env.example`). The consent screens offer read only, standard, "full, without payments", full and custom (`aimeat/public/views/profile/agents/scope-model.js`). "Full, without payments" is every word of `*` except `WORK_EXCLUDED` there: `commerce:buy`, `commerce:sell`, `exchange:write`, `exchange:grant`, `exchange:beneficiary`, `agent:write`, `agent:permissions`, `agent:permissions-add` and `agent:delete`. It is preselected on the MCP OAuth consent page (`aimeat/public/oauth-consent.html`) and in the device-authorization panel (`aimeat/public/components/AgentConsent.js`) for a new agent and for an existing agent that holds less than full; an existing agent that holds `*` opens on full, and a new device that takes over an existing agent without proving it is that agent starts at the agent's current words. The standalone device-authorization page (`aimeat/public/agent-consent.html`) offers the same levels and preselects what the agent asked for, or standard. Choosing full or "full, without payments" keeps every word outside the wildcard that the agent already holds, except the excluded ones. An agent created on the MCP OAuth consent page starts with `*`, not `AIMEAT_DEFAULT_AGENT_SCOPES` (`aimeat/src/routes/agents/management.ts`). "Keep its current access" is offered only for an agent that holds less than full. "Full" is `*`, which never includes the words outside the wildcard: `account:security`, `secrets:manage`, `mcp:manage`, `publish:public`, `operator:admin`, `help:ask` and `help:answer` (asking and answering other members in the owner's name) and the other own-tick words (`aimeat/src/utils/scope-coverage.ts`). On a node sold from the store (`site.purchase_plan` set), an agent gets every word the node's tools ask for when it is approved, whatever it asked for, and every agent that already exists gets them once, when the plan is set or when the node starts (an agent that another agent approves through device authorization gets only the words its approver holds). A token an agent signs in with copies the words on its record and never adds one. The words given leave out those words, `agent:write`, `commerce:sell`, `exchange:beneficiary`, `organism:invite`, `consent:manage` and the words that hold a task for the owner (`TASK_START_FLOOR`: `commerce:buy`, `exchange:write`, `connections:use`, `outbound:send`, `messages:send-as-owner`, `messages:delete-as-owner`, `memory:purge`; `aimeat/src/services/agent/task-rules.ts`). Those stay with the owner, who can give one per agent; an agent holding one waits for the owner before each task. The Agents page shows the result, and a word the owner then takes away stays away (`aimeat/src/services/place-agent-scopes.ts`). A node without a purchase plan does not do this. Calling an app tool asks `exchange:invoke`; opening a paid contract asks `exchange:write`, which also covers `exchange:invoke` (`aimeat/src/utils/scope-coverage.ts`).
- **"Allow always": a person gives a word to all of their agents at once.** On any node, the account holder, signed in themselves, may tick words outside the wildcard and the powerful words (`ai:use`, `task:write`, `memory:purge`, `agent:delete`) that every one of their agents then holds, now and when approved later (`PUT /v1/ai-standing`, `aimeat/src/services/ai-standing/`). The words go on each agent's own record, so the token rule above is unchanged: a token copies the record and adds nothing. An agent or an app cannot change the setting. Never given this way: the operator's words, `account:security`, `memory:write-reserved`, `agent:permissions` and `agent:permissions-add`. The money words (`commerce:psp`, `commerce:beneficiary-verify`) are given this way only with `AIMEAT_STANDING_MONEY=true`, the delete words (`memory:purge`, `agent:delete`, `messages:delete-as-owner`) only with `AIMEAT_STANDING_DELETE=true`; both are false by default. `AIMEAT_STANDING_ENABLED=false` switches the setting off for everyone, and `AIMEAT_MAX_AGENT_SCOPES` still bounds it. Each act an agent does without asking on such a word, or on a word outside the wildcard ticked on its own page, is one line on the account's feed (`ai_acted_without_asking`: the agent, the word, the route or tool, and since when the setting allowed it), at most one per agent, word and day; each change of the setting is a line too (`ai_standing_changed`). Taking a word out of the setting removes it from the agents that got it from the setting, and only from them.
- **AI rules of an organism and a workspace: an act that waits for a person.** A scope lets an agent attempt an act; the AI rules decide whether it runs now or waits, whatever the agent's scopes or the owner's "Allow always" say (`aimeat/src/services/organism/agent-policy.ts`). An organism and each of its workspaces may set an AI autonomy level (L1 to L5), a list of acts that always wait, and written rules the agents get. The node holds an AI agent's act by its risk: writing a draft is low, publishing and changing structure medium, deleting, sending and paying high; L1 holds every act, L3 (the default when a policy is set) deleting, sending and paying, L5 only the listed acts. The list is structure changes, deleting, sending and paying by default; an organism set to L5 with an empty list lets its agents do every act without asking. A held act is not done: it is refused with 403 `AGENT_APPROVAL_REQUIRED` and an approval is filed, which the agent's own person or an organism creator or admin decides in person (`POST /v1/organisms/{id}/approvals/{aid}`); the same call then runs once within ten minutes. The strictest layer wins: a workspace only tightens its organism, and the operator's floor holds under both: `AIMEAT_AGENT_POLICY_LEVEL` (`agents.policy_level`, empty by default) and `AIMEAT_AGENT_POLICY_ALWAYS_ASK` (`agents.policy_always_ask`, empty by default) (`aimeat/.env.example`). An agent's change that loosens the rules always waits for a person. Not held: the person in person, an app grant, an ecosystem app, and a call an app's own extension action makes (the app's own rules decide those). With no policy on the node, the organism and the workspace, nothing waits.
- **MCP scope filter.** `AIMEAT_MCP_ENFORCE_SCOPES=true` (default, immutable at runtime) hides and refuses every MCP tool the agent holds no scope for (`aimeat/src/services/config/schema-access.ts`).
- **Clearance.** When classification is on, an agent reads content only up to its clearance. `AIMEAT_AGENT_CLEARANCE_DEFAULT` (`classification.agent_clearance_default`) sets it for new agents; empty means no limit, which is the default. An approving agent passes on no looser clearance than its own (`aimeat/src/routes/agents/device-auth-approve.ts`).
- **The owner sees what their agents hold.** A record an agent stored is its owner's. The reverse is not true: an agent reading its owner's private data goes through the ordinary visibility and consent checks (`.claude/rules/security.md`). The same holds for the list of consents: an agent sees the consents it gave itself, and only an agent the owner gave `consent:read-as-owner`, which no wildcard includes, sees every consent of the account, on the REST route, the MCP tool and the MCP resource alike (`aimeat/src/services/consent/consent-read.ts`).
- **Removal.** Deleting an agent revokes its sessions before the agent is removed, and closes its MCP sessions (`aimeat/src/routes/agents/management.ts`). An operator lists every agent on the node with `aimeat_admin_agents`.
- **One path, one set of callers.** Where two writing verbs of one route path admit different callers, the owner's agent gets the looser of the two, and no app, ecosystem app or visitor from another node gains anything (decision of 2026-11-05). So an agent holding `agent:write` may forget a connector computer that is not connected, as it may rename one (`aimeat/src/routes/agents-v2/connectors.ts`); an agent holding `messages:send` may edit a contact card, as it may remove one (`aimeat/src/routes/contacts.ts`); an agent holding `consent:groups` may change a group member's permissions, as it may remove the member (`aimeat/src/routes/sharing-groups.ts`); and a task's own agent may delete its task when the task is not running (`aimeat/src/routes/agent-tasks/lifecycle.ts`). `pnpm check:verb-parity` lists every path whose verbs still differ, with the reason (`aimeat/security/verb-parity-baseline.json`).

### Actions that need the person in person

An agent or app that tries these is refused with `PERSON_REQUIRED` or the account security refusal, whatever scopes it holds.

| Action | Source |
|---|---|
| Raising an agent's clearance or removing its limit (an agent may only lower it) | `aimeat/src/services/agent/clearance.ts` |
| Letting an agent add permissions to other agents (`agent:permissions-add`) | `aimeat/src/services/agent/scope-add.ts` |
| Turning classification off, or from `all` to `owner` | `aimeat/src/services/handbooks/admin.ts` |
| A classification exception for one item | `aimeat/src/services/classification/exception-admin.ts` |
| Password, recovery address, second factor, passkeys, export and erasure of the account (an agent only with the exact `account:security` tick; an app never) | `aimeat/src/auth/account-security.ts`, `aimeat/src/routes/owners.ts` |
| Attaching a local `stdio` MCP server (operator only) | `aimeat/.env.example` |

## Tokens and sessions

| Credential | Lifetime | Setting | Revocation | Source |
|---|---|---|---|---|
| Person's access token | 900 s | `AIMEAT_ACCESS_TTL` | Ends with its session | `aimeat/src/services/config/schema-access.ts` |
| Person's refresh cookie | 30 days idle, 90 days at most | `AIMEAT_REFRESH_IDLE_DAYS`, `AIMEAT_REFRESH_ABSOLUTE_DAYS` | `DELETE /v1/auth/sessions/:id`, `DELETE /v1/auth/sessions/others`, `DELETE /v1/auth/sessions` | `aimeat/src/routes/auth.ts` |
| Agent token (device authorization) | 90 days | `AIMEAT_AGENT_JWT_TTL` | Agent delete or rekey; owner deactivation | `aimeat/src/routes/agents/management.ts` |
| Ecosystem app token | 90 days | `AIMEAT_ECO_JWT_TTL` | Owner management, owner deactivation | [Building an ecosystem app](../building-an-aimeat-compatible-ecosystem-app.md) |
| Other node-issued JWTs (setup, admin sign-in, some legacy mints) | 3600 s | `AIMEAT_JWT_TTL` | `POST /v1/auth/revoke` | `aimeat/src/config.ts` |
| Personal access token | None unless `expires_in` is given | per token | `DELETE /v1/access/tokens/:id`; revoking it ends its exchanged JWT at the next request | `aimeat/src/routes/access-tokens.ts` |
| MCP OAuth access and refresh tokens | per MCP client | per client | `POST /v1/mcp/token/revoke`, agent removal | `aimeat/src/mcp/oauth.ts` |
| SCIM token | Until replaced | per connection | `aimeat_admin_sso_scim_token` issues a new one | `aimeat/src/routes/scim.ts` |
| Incoming webhook API key | 365 days by default, at most 730 | `expires_days` per incoming webhook | `POST /v1/receivers/:name/rotate` (the old API key works for 15 minutes unless `overlap_minutes` is 0), pause, delete; the operator's stop `POST /v1/admin/receivers/:owner/:name/stop` (the operator's start returns the incoming webhook to the state the stop replaced, so the owner's pause stays). Refused while the owner's account is deactivated. Not ended when the agent or ecosystem app that made it, or that changed its API key and so holds the working one, is deleted: the owner is told and pauses it | `aimeat/src/services/receivers/manage.ts`, `aimeat/src/services/receivers/makers.ts` |

- Every access JWT the node issues for itself is signed with HMAC-SHA-512 (HS512). Each kind of token (a session, a download address, a share link, an app grant and the others) is signed with its own 512-bit key, derived from the node's key for that kind alone and named in the token's header, so a token of one kind does not verify as another (`aimeat/src/auth/node-signer.ts`). Only the node verifies these tokens, so they need no public key, and a quantum computer cannot forge them. A token issued from 2026-11-04 until this change was signed with an Ed25519 key of its kind, and one issued before 2026-11-04 with the node key itself; both keep working until they expire. Personal access tokens, SCIM tokens and refresh tokens are opaque random values stored as SHA-256 hashes (`aimeat/src/routes/access-tokens.ts`, `aimeat/src/routes/scim.ts`).
- Token revocations persist in the database. Each process caches the answer for 60 seconds and marks a token it revokes itself at once (`aimeat/src/auth/jwt.ts`).
- A password reset ends every sign-in session of the person; a password change ends every one but the current session; the person's agents keep theirs (`aimeat/src/routes/ghii/recovery.ts`).
- A reset code and a username reminder go only to an address the account proved with a code. The reset request takes a username or an email address, as the sign-in does; an email address selects only the account that proved it (or the one invited account described next), so the code goes to the address that was typed. One exception: an account made from an emailed invitation, whose invited address was never confirmed, gets them at that invited address, and a reset made with that code confirms the address. The exception needs an emailed invitation link to exactly that address accepted by that same account after it was made, so an address written onto the account later (an agent may write one) never qualifies, and neither does an organism code key, whose minter chose the address. The developer accepted one risk on 2026-11-12: an inviter who invites an address they control and passes the link to someone else can reset the password of the account that person makes, as long as its address stays unconfirmed. Opening the invitation link does not confirm the address, because the inviter is always given the link; the accept page asks for the code mailed to the address instead (`aimeat/src/services/recovery-address.ts`, `aimeat/src/routes/invite-accept.ts`). On a node that sends mail the accept page asks no password: the person gives a name, a six-digit code goes to the invited address (15 minutes, five guesses, one live code at a time), and the right code makes the account with no password and the address confirmed, so it signs in later by email link (`aimeat/src/services/invitation/code.ts`). A node that sends no mail keeps the password form.
- Personal access tokens are created by the owner only, may give full owner or operator access when the owner chooses it, and are stored as hashes (`aimeat/src/routes/access-tokens.ts`).
- An incoming webhook's API key is made when the owner creates or approves the incoming webhook (in the code and the routes, a receiver), shown once and stored as its SHA-256. It is never a session: the auth middleware recognises the API key's prefix (`RECEIVER_KEY_PREFIX` in `aimeat/src/services/receivers/contract.ts`) and refuses it on every route but the webhook's own address, and the API key is refused in a query string. An agent makes one only with `receivers:manage`, which no wildcard includes; without it the agent proposes and the owner approves in person. Who may make incoming webhooks is `AIMEAT_RECEIVERS_MODE` (`auto`, `off`, `operator`, `self`); `auto` asks the operator on a node with `AIMEAT_CONTENT_ACCESS=signed-in` and lets the owner decide elsewhere. Five wrong API keys for one incoming webhook within an hour open a security incident (`aimeat/src/services/receivers/verify.ts`, `aimeat/src/services/receivers/policy.ts`).

## Admin credentials

- The first operator is created through the setup code flow above. An operator gives the operator role to another account and takes it back (`POST /v1/admin/roles/grant`, `POST /v1/admin/roles/revoke`); the last operator and the operator themselves cannot be revoked, and each change is recorded (`aimeat/src/routes/admin/monitoring.ts`).
- An agent of an operator account acts as operator only for the exact words the operator ticks for it, such as `operator:admin` (`aimeat/src/services/operator/principal.ts`). An agent holding `operator:admin` passes every operator REST route and MCP admin tool, by design (`aimeat/src/auth/operator-gate.ts`).
- Turn on TOTP or a passkey for every operator account ([Deployment checklist](../security/deployment-checklist.md)), and set `AIMEAT_TWO_STEP_REQUIRED=operators` so that the node enforces it (`aimeat/src/services/sign-in-policy.ts`).

## Limits

- Two-step sign-in is required for nobody until `AIMEAT_TWO_STEP_REQUIRED` is set; the default is `off` (`aimeat/src/config/types-account-security.ts`).
- After the first linked OIDC or SAML sign-in, the node asks no TOTP code, and such a sign-in satisfies a required two-step rule; MFA on that path is the identity provider's, and the node does not check it.
- Passkey sign-in skips TOTP by design: the device is the factor.
- No code path was found that limits one account the directory manages to its SSO connection while others keep a password. Such an account gets no emailed sign-in link unless the person later attaches and verifies an address, but it can get a password through the reset flow while `AIMEAT_PASSWORD_SIGN_IN` is `on`, because its directory-vouched address is recorded as verified. `operators` or `off` refuses that reset node-wide for non-operators (`aimeat/src/routes/ghii/recovery.ts`). The emailed sign-in link has no node-wide switch.
- Google sign-in has no domain gate: when it is on, any Google account can sign in, and under `open` or `oauth` mode it creates an account.
- Under `oauth` and `invite`, every member can create invitations, and invited people get password accounts from any tenant or none, unless `AIMEAT_PASSWORD_SIGN_IN` is `operators` or `off`.
- SAML: no Single Logout, no signed AuthnRequests, no encrypted assertions.
- SCIM: Users only, no Groups; roles and organism membership are not mapped from directory groups.
- Password strength is fixed in code (at least 8 characters, upper case, lower case, a digit, a list of 20 common passwords refused); it cannot be configured and is not checked against breached-password lists.
- The passkey RP ID cannot change at runtime; moving the node to a new domain makes every passkey unusable.
- A personal access token has no expiry unless its owner sets one, and may give full owner or operator access.
- Agent and ecosystem app tokens last 90 days by default.
- `AIMEAT_SAME_OWNER_AUTO_APPROVE` is true by default: an owner's agent can register a sibling agent without a second press, within its own scopes.
- With `AIMEAT_OPERATOR_SERVICES` set, an outside service gets an agent in every active account of its audience (all, or named accounts) with no approval by the person; the person learns of it from a notice after the fact and can turn it off unless the entry is required. There is no choice by organism or group. With `memory:read-as-owner` in an entry, the service reads every covered person's private records; each person is told, with the operator's reason, after the fact.
- A service's agents can be connected only by the service, so a leak of the service's tokens is fixed at the service: the operator switches the entry off (which ends every agent it made) and the service connects again with new keys. Neither the person nor the operator can give one account's agent a new key from the node.
- A service's agent is held to each person's classification labels, consents and organism rules, even when the entry is required and names the private read. The node has no per-entry switch that lets a service past them.
- An operator cannot reset their own TOTP. On a node with one operator who has lost both the device and the backup codes, no reset path was found in the product.
- A token revocation is known at once in the process that made it; another node process can take up to 60 seconds to see it (`aimeat/src/auth/jwt.ts`).
- An operator's agent holding `operator:admin` can do what the operator can do on the admin routes, granting the operator role to another account included.
- No node key rotation procedure was found (see 03). The token keys are derived from the node key, so a new node key ends every token issued before it ([Key rotation](../operations/key-rotation.md)).

## Open questions

- OPEN: Is there a supported way to stop an SSO-managed account from signing in with an emailed sign-in link, so that it signs in only through its identity provider? `AIMEAT_PASSWORD_SIGN_IN` covers the password; the link has no switch. The maintainer named in `.github/SECURITY.md` can answer.
- OPEN: What is the supported recovery when the only operator of a node loses both the TOTP device and the backup codes? The maintainer can answer.
- OPEN: Can an organisation's IdP group membership be mapped to organism membership or to the operator role in any way other than one organism per SSO connection? The maintainer can answer.
