# 13 Apps, agents and endpoints

> Checked against AIMEAT node 4.5.0 (commit ba5e03489) on 2026-12-09. Maintained with the code: see the README for how.

This page covers the code that runs on behalf of people: apps published on the node, extensions and packages installed into it, the connector on a person's own computer, AI chats that connect over MCP, outside MCP servers the node calls, and the `aimeat-crewai` agent runtime. It is for the security officer and the workstation and network owners. Each section says what runs where, who approves it, and how to remove it.

## Apps

An app is a single-file web app that a person publishes on the node.

### Who may publish, and who sees it

| Question | Answer | Source |
|---|---|---|
| Who may publish | Any account. An agent needs `app:write`. An app gets it only when it declares the word and the owner approves it on the app's consent screen. There is no operator approval before publishing. | `aimeat/src/routes/apps/publish.ts`, `aimeat/src/services/app/grant-vocabulary.ts` |
| Who sees it in lists | `listed`, `community` (signed-in accounts) or `unlisted`; new apps start at `AIMEAT_APP_DEFAULT_LISTING` (default `listed`) | `aimeat/.env.example` |
| Who may open it | `anyone` or `signed-in`, or one organism's members (`open_to`), optionally with an access code; new apps start at `AIMEAT_APP_DEFAULT_ACCESS` (default `anyone`) and `AIMEAT_APP_DEFAULT_ACCESS_CODE` | [Organisation node sign-in](../organisation-node-sign-in.md), section 6a |
| Asking for access to an app opened to one organism | An account of this node that is not a member can ask from the app's refusal page, or through its AI (`aimeat_access_request`). The request goes to the organism's owners and admins as a join request (`aimeat_organism_join_requests`, `aimeat_organism_join_request_review`); only they approve, and approving makes the person a member of that organism. The requester is not told which organism it is. One open request per person; after a rejection a new one is taken after 30 days. Each organism's owner turns it off (`access_requests` on `aimeat_organism_update`); it is on by default. A person who already has a pending invitation into the organism, by name or by e-mail to their own verified address, is shown the invitation on the refusal page instead, with the address that opens it, also when requests are off; the invitation is still accepted only by that person signed in. A welcome page and a company front page work the same way. | `aimeat/src/services/organism-join-requests/requests.ts` |
| On a closed node | With `AIMEAT_CONTENT_ACCESS=signed-in`, no app opens to a visitor without an account of this node | [Organisation node sign-in](../organisation-node-sign-in.md), section 6a |
| Making it public through an agent or app | With `AIMEAT_PUBLISH_GATE=agents-and-apps`, an agent or app without `publish:public` files a request the owner approves (`aimeat_publish_requests`). The code default is `off`. | `aimeat/.env.example` |
| Classification | A classified app cannot be listed or opened wider than its classification allows (409 `LABEL_CAPS_AUDIENCE`) | [Organisation node sign-in](../organisation-node-sign-in.md), section 6b step 8 |
| What an update needs | From an app's second version on, a publish is refused (422 `APP_OWES_ITEMS`) while the app lacks its design spec, its data map when it keeps data, its bound skill and its description for AIs (not on a quick prototype or a declared presentation), or a roadmap line for the update. The description for AIs is the app's short text for an AI that opens it; no person sees it. On a node with `AIMEAT_CONTENT_ACCESS=signed-in` the description and the app's tool list are stored for signed-in accounts, and that copy counts and is served. The refusal names each item; nothing is stored. `AIMEAT_APP_OWED_ON_PUBLISH=warn` lets the update through and lists them instead; the code default is `refuse`. | `aimeat/src/services/app/owed-gate.ts`, `aimeat/.env.example` |
| Audit | Each app keeps an audit log; `AIMEAT_APP_AUDIT_KEEP` sets how many entries an owner keeps by default (0 keeps all) | `aimeat/.env.example` |

For an organisation node, set `AIMEAT_APP_DEFAULT_ACCESS=signed-in`, `AIMEAT_APP_DEFAULT_LISTING=community` and `AIMEAT_PUBLISH_GATE=agents-and-apps` ([Organisation node sign-in](../organisation-node-sign-in.md), section 6b step 5).

### App origin isolation

- Each app runs on its own origin, `<app>.apps.<host>`, so its code cannot read the session of the person who opens it. It is on by default when `AIMEAT_SECURITY_PROFILE=public`, and needs a wildcard DNS name and certificate ([Production deployment](../operations/production-deployment.md)).
- `AIMEAT_APP_HOST` names the app host; `AIMEAT_APP_ORIGIN_ENABLED` turns isolation on or off (`aimeat/.env.example`).
- An app reaches the person's data only through an app grant: the owner approves named scopes on a consent screen, and the app gets a short access token with role `app` and a rotating refresh token. The scopes are enforced on every request, and the owner can narrow or revoke the grant (`aimeat/src/routes/app-grants.ts`).
- An app buys for the person only with `contract:spend`, which the owner approves, and within the spending limit the owner set. One exception has no scope: an app opens the payment for a subscription it sells itself (a plan of an extension that names that app and is installed by the app's owner), and the person pays it on Stripe's own card page. The app cannot complete that payment any other way, and a plan of another app is refused (`aimeat/src/commerce/app-checkout-reach.ts`).
- An app's owner can sell one product of the app once to a buyer who has no account (a card, a level, a pack). The buyer pays on Stripe's own card page on the owner's own Stripe account, and three routes take no sign-in: opening the purchase, finishing it, and binding a thing to it. The purchase id is the buyer's only credential. The purchase record holds no name and no address, a payment is read back from Stripe before it counts, a refund in Stripe ends the purchase, and a purchase paid with a test key opens nothing once the owner stores a live key. The sale is closed until the owner opens it, and the owner reads a check of the payment setup first (`aimeat/src/commerce/product-sale.ts`, `aimeat/src/routes/apps/products.ts`, `aimeat/src/services/app/sale-readiness.ts`).
- An AI job waits in a queue, so its starter is asked again when the job runs. A job that an app, an ecosystem app or an agent queued ends before the provider is called, and nothing is paid, when the owner has revoked that app's grant, disconnected that ecosystem app, deleted that agent, or taken `ai:use` from it since. The job's error names the page where the owner gives the permission back (`aimeat/src/services/ai-jobs/run-gate.ts`).
- An app can never hold `account:security` (`aimeat/src/auth/account-security.ts`). It holds `app:write` only when the owner approved that word on the app's consent screen (`aimeat/src/services/app/grant-vocabulary.ts`, `APP_GRANTABLE_SCOPES`).
- When an app goes away, its address stays held for its owner for `AIMEAT_APP_HELD_LABEL_DAYS` (90), because its visitors' browser data is stored under that origin (`aimeat/.env.example`).

### What an app keeps in the browser, and apps that work with no connection

An app's browser storage belongs to its own origin, so one app cannot read what another keeps. Most apps keep nothing there but the sign-in library's own entries. An app that asks to work with no connection keeps more, and it has to ask in two places: its page declares `<meta name="aimeat-offline" content="shell">` and it loads the served library `aimeat-offline`. There is no node setting for this; an app that does not ask is served exactly as before.

| What is kept on the device | By whom | What it holds | When it leaves |
|---|---|---|---|
| The sign-in library's session entry (the app origin's `localStorage`, key `session` under the library's prefix `aimeat` and an underscore) | every app a person signs in to | account name, display name, the short app access token (`AIMEAT_ACCESS_TTL`) | sign-out; a page load where the node answers that nobody is signed in |
| The last identity (same place, key `last_identity` under the same prefix) | every app a person signs in to | account name, GHII, display name, time. No token and no key. | sign-out; a page load where the node answers that nobody is signed in |
| The kept page (Cache Storage `aimeat-app-shell-v1`, written by the worker `/sw-offline.js`) | only an app that asks | the app's HTML and the scripts, stylesheets, fonts, pictures and manifest its page loads with a plain GET from the app's own origin. Never a file of another origin, and never an answer to `fetch()` or to a request with an `Authorization` header, so no record and no API answer. | the app stops asking (the next load that reaches the node deletes it); the app's address answers 401, 403, 404 or 410 (the kept HTML is deleted); site data is cleared |
| The app's copy of a person's data and the changes that wait (IndexedDB `aimeat-offline`, or a database of the app's own) | only an app that keeps one | whatever the app read for that person and has not sent yet, named by account. Not encrypted beyond what the device does. | the app deletes it on sign-out (`AIMEAT.offline.forget`), unless changes still wait; site data is cleared |

What IT needs to know:

- **The node's answer always wins.** The worker asks the node first for every part of the page and uses its kept copy only when the node gives no answer (for the HTML also when it gives none within four seconds). A new version of an app, or its removal, reaches every device at the next load that reaches the node (`aimeat/src/static/app-sw-offline.js`).
- **The worker handles the app's own origin only.** A request to any other origin, the node's cookie notice and a library from a CDN included, is neither answered nor kept by it, and reaches the network as it does without a worker. The worker is served with the node's content security policy and makes no connection of its own to another origin (`aimeat/src/static/app-sw-offline.js`).
- **With no answer from the node, nobody is signed out and nobody can sign in.** The sign-in library then tells the app who signed in on this browser last (`aimeat/src/static/sdk-libs/auth/last-identity.js`). The app may open that person's copy on the device. It holds no valid session, so nothing is read from or written to the node until the network returns and the session is restored.
- **A copy on a device is outside the node's access control.** A grant the owner revokes, an account the operator disables, or a classification that hides a record takes effect on the device at its next load that reaches the node, not before. Whoever can open the browser profile can open the copy. For data that must not rest on unmanaged devices, do not publish apps that ask to work with no connection, or require managed devices with disk encryption and a screen lock.
- **`/sw-offline.js` is served on app origins only**, never on the node's own address, and `/sw.js` on an app origin is unchanged: it handles notifications and answers no request (`aimeat/src/server-bootstrap/static-files.ts`).
- To see which published apps ask for it, search the app sources for the meta: the declaration is in the page's head.

### Opening one app to the internet on a closed node

On a node with `AIMEAT_CONTENT_ACCESS=signed-in`, an owner can open one app and the intake forms it declares to everyone on the internet, for a limited time. Its other data calls stay closed (`aimeat/src/services/internet-opening/opening-service.ts`).

```mermaid
flowchart LR
  owner["Owner asks with a reason and an end date<br/>aimeat_app_internet_open"] --> mode{AIMEAT_APP_INTERNET_OPENING}
  mode -->|operator, the default| wait["Request waits"]
  mode -->|self| open["Open; operators are told"]
  mode -->|off| no["Refused"]
  wait --> decide["Operator decides<br/>aimeat_admin_internet_opening_decide"]
  decide -->|approve| open
  decide -->|decline| no
  open -->|end date, owner or operator closes| closed["Closed"]
```

| Control | Tool or setting | Source |
|---|---|---|
| Who opens | `AIMEAT_APP_INTERNET_OPENING`: `operator` (default), `self`, `off` | `aimeat/.env.example` |
| Longest opening | `AIMEAT_APP_INTERNET_OPENING_MAX_DAYS` (90, at most 365) | `aimeat/.env.example` |
| The owner's view and close | `aimeat_app_internet_opening_get`, `aimeat_app_internet_close` | `aimeat/src/routes/internet-opening.ts` |
| The operators' list and decision | `aimeat_admin_internet_openings`, `aimeat_admin_internet_opening_decide` | `aimeat/src/routes/internet-opening.ts` |
| Owners trusted to open without asking | `aimeat_admin_internet_opener_set` | `aimeat/src/routes/internet-opening.ts` |
| Which apps qualify | Its own setting lets anyone open it, it has no access code, it is not unlisted and no operator hid it | `aimeat/src/services/internet-opening/opening-service.ts` |
| Record | Every opening has a reason, a requester, a time and an end date; every change is an event in its history | `aimeat/src/services/internet-opening/opening-service.ts` |

### An app on its own domain

An owner can give an app a domain they hold (`calendar.example.com`). The app then also answers there, as its own origin: the same isolation, CSP and sign-in binding as its address on the app host. The node checks the owner's DNS records itself; a certbot task on the server gets the certificate and reports to the node over a token (`aimeat/src/services/app-domains/`, [Production deployment](../operations/production-deployment.md#apps-on-their-own-domains)). On a node with `AIMEAT_CONTENT_ACCESS=signed-in`, a served own domain opens that app to the internet, so the default there is an operator's approval.

| Control | Tool or setting | Source |
|---|---|---|
| Who adds one | `AIMEAT_APP_DOMAINS`: `auto` (default: `self` on an open node, `operator` on a signed-in one), `self`, `operator`, `off`; owners trusted to open apps to the internet add on their own | `aimeat/src/services/app-domains/policy.ts` |
| Limits | `AIMEAT_APP_DOMAINS_MAX_PER_APP` (5), `AIMEAT_APP_DOMAINS_MAX_PER_OWNER` (20) | `aimeat/.env.example` |
| What a domain must point at | `AIMEAT_APP_DOMAINS_IPV4`, `AIMEAT_APP_DOMAINS_IPV6`, `AIMEAT_APP_DOMAINS_CNAME_TARGET`; a domain resolving to any other address is refused | `aimeat/src/services/app-domains/dns.ts` |
| Refused names | the node's own names and every name under them, IP addresses, reserved test names | `aimeat/src/services/app-domains/names.ts` |
| The certificate task | `AIMEAT_APP_DOMAINS_TASK_TOKEN`; `aimeat/deploy/app-domains-certs.mjs` with its systemd timer; no run for 6 hours opens a Security page incident | `aimeat/src/services/app-domains/cert-task.ts` |
| The owner's tools | `aimeat_app_domain_status`, `_add`, `_check`, `_set`, `_remove` | `aimeat/src/routes/apps/app-domains.ts` |
| The operators' list and decision | `aimeat_admin_domains`, `aimeat_admin_domain_decide` (approve, decline, suspend, resume, remove) | `aimeat/src/routes/apps/app-domains.ts` |
| Lifecycle | DNS lost: marked at once, suspended after 7 days, removed after 30; a removed domain's certificate is deleted by the task; an unserved known domain answers 404 | `aimeat/src/services/app-domains/sweep.ts` |
| HSTS | without `includeSubDomains` on an own domain | `aimeat/src/server-bootstrap/static-files.ts` |

### App data maps

An app's data map says what the app is for, what data it holds and where, who reads and writes it, whether it holds personal data, how long it is kept, and the maker's EU AI Act answers. Read it with `aimeat_datamap_get` and write it with `aimeat_datamap_set`; both need only `memory:read` or `memory:write`, because the map is a memory record (`aimeat/src/tool-catalog/definitions/data-map.ts`). An app without a map says so. IT can use the map as the source for an [application register entry](templates/application-register-entry.md).

### An app's own space, and an organisation's apps

An app keeps what all its users share (pictures, levels, configuration, a leaderboard's rows) in a space of its own, owned by the app and not by a person; its data map says who reads each part, and the limits and retention are on [05](05-data-protection.md). The operator's Apps page lists every app with its space, its rows, the day it was last read and whether nobody has read it for a year, and opens a space read-only; each such read is written in the app's audit log, which the app's owner sees (`aimeat/public/views/admin/apps-tab.js`, `GET /v1/apps/{appId}/space/overview`). An app built before the space can move its content in with `aimeat_app_space_adopt` (`/v1/apps/{appId}/space/adopt`): only the app's owner and the owner's agents with `app:write` run it, it takes only the owner's and the owner's agents' own files and the owner's asset manifest, it writes a page draft and never publishes, and it deletes an original only on the owner's separate `release` act, after the copy is in the live space with the same size and the published page no longer names it. Each copy and each release is written in the app's audit log (`space.adopt`, `space.adopt_release`); an operator who does not own the app cannot run it (`aimeat/src/services/app-space/adopt.ts`). An app bound to an organism stays the organism's when people change: its owners and admins decide who builds it, give it to another member, release it or delete it, and its responsible person alone cannot take it away; an app whose responsible person left waits in the organism's custody with paid calls, sales and AI use refused (`aimeat/src/services/app/organism-binding/`).

## Extensions

An extension is server-side JavaScript that runs inside the node, in a QuickJS sandbox compiled to WebAssembly ([Extension memory architecture](../coding-guidelines/extension-memory-architecture.md)).

| Control | Default | Source |
|---|---|---|
| Extensions on or off | `AIMEAT_EXTENSIONS_ENABLED=true` | `aimeat/.env.example` |
| Who installs and changes extension code | `AIMEAT_EXT_INSTALL_ROLE=owner`; set `operator` so that only the operator's account (and its agents) can. The start-up self-check warns about `owner` on a public node. | `aimeat/src/services/extension/install-role.ts`, `aimeat/.env.example` |
| Memory and CPU per action | 64 MB, 5000 ms | `AIMEAT_EXT_MAX_MEMORY_MB`, `AIMEAT_EXT_TIMEOUT_MS` |
| Installed on the node, per owner | 20, 10 | `AIMEAT_EXT_MAX_INSTALLED`, `AIMEAT_MAX_EXTENSIONS_PER_OWNER` |
| Capabilities | An extension reaches the internet, starts AI jobs, sends email or buys only when its manifest declares `network`, `ai`, `email` or `payments`. The approval shows that list and the sandbox enforces the same list. | `aimeat/src/services/extension/capability-declaration.ts` |
| Network | `ctx.fetch` reaches only the hosts the manifest names, through the SSRF guard, checked again on every redirect | `aimeat/src/services/extension/ctx.ts`, `aimeat/src/services/extension/network-hosts.ts` |
| Secrets | The extension never reads the owner's vault; `ctx.fetch` puts a secret into an outbound header on the way out: the caller's own, or one the installer named for everyone who calls it, only to the host that secret was stored for | [Extension memory architecture](../coding-guidelines/extension-memory-architecture.md) |
| Caller claim | With `ctx.fetch(url, { attest: true })` the node adds the header `AIMEAT-Caller`: a 60-second claim signed with the node's published Ed25519 key, naming the person the call acts for, the agent that called, the extension, the host and the request. It goes only over https (or http to localhost), is dropped on a redirect to another origin, and is removed from the answer before the script sees it. The claim discloses the person's identity to that host, which a script could already send in a header of its own | `aimeat/src/services/extension/caller-attestation.ts`, `aimeat/src/services/extension/ctx.ts` |
| Email | `AIMEAT_EXT_EMAIL_PER_HOUR` (200) per account | `aimeat/.env.example` |
| Its own data | Writes only its own namespace `ext:<name>`, readable by anyone without sign-in | `.claude/rules/namespaces-memory.md` |

## Packages and install approval

- A package bundles apps, extensions, skills and other parts. `AIMEAT_PACKAGE_CREATE_ROLE` (`owner` by default) decides who may create one; a package starts private (`aimeat/.env.example`).
- When an agent or app installs a package, the install becomes a request. The owner in person decides; another of the owner's agents may approve only when it did not file the request and holds `packages:write`, `memory:write` and `memory:write-as-owner`. A request expires after seven days and fails closed (`aimeat/src/services/packages/install/package-install-request-policy.ts`, `aimeat_package_install_requests`).
- This is the owner's approval, not IT's. Operator control is the install role for extensions and `AIMEAT_PACKAGES_ENABLED` (`aimeat/.env.example`).

## The connector on a person's computer (`aimeat connect`)

The connector is the `aimeat` command-line program run on a workstation or server. It registers local AI agents with the node, writes the MCP settings of local AI tools, and keeps agents connected.

### What runs

| Item | Detail | Source |
|---|---|---|
| Program | The `aimeat` npm package, run with `npx aimeat connect ...`; needs Node.js 24.22.3 or later | `aimeat/package.json`, `README.md` |
| Process | `node` running `aimeat connect serve`, one daemon per connector folder | [Connector forward tunnel](../connector-forward-tunnel.md) |
| Local listener | `127.0.0.1` on a random port. It admits only a loopback Host header, no `Origin` header, and the per-start secret from `serve.json` | `aimeat/src/cli/connect/mcp/local-server.ts`, [Connector forward tunnel](../connector-forward-tunnel.md) |
| Network | Outbound only, to the node: one WebSocket per agent to `/v1/connect/tunnel` when the node has `AIMEAT_CONNECT_TUNNEL_ENABLED=true` (off by default), else HTTPS calls | [Connector forward tunnel](../connector-forward-tunnel.md), `aimeat/.env.example` |
| Credentials | Agent tokens and keys in the connector folder: `AIMEAT_HOME`, else `.aimeat` in the folder the command ran in. Files 0600, folders 0700, a `.gitignore` of `*` | `aimeat/src/cli/connect/home-dir.ts`, `aimeat/src/cli/connect/keychain.ts` |
| Trust record | `~/.config/aimeat/trusted-commands.json`, outside every connector folder | `aimeat/src/cli/connect/command-trust.ts` |
| Name reported to the node | `AIMEAT_INSTALL_NAME`, else the computer's host name | `aimeat/src/cli/connect/install-id.ts` |
| Local AI tool settings | `aimeat connect client <goose, claude-code, cursor, vscode, claude-desktop>` writes the tool's MCP settings and a launcher that supplies the token at run time; the settings file holds no token | `aimeat/src/cli/connect/clients/index.ts` |

### Local commands and their approval

An agent's configuration can name a `runner` (started for each task) and a `wake.command` (started on new work). These start local programs with the agent's token in their environment.

- A command that the connector's own connect flow wrote is trusted by that act. A command that arrived in a folder from somewhere else (a cloned project, an archive) does not run; the connector names it and says that `aimeat connect` in that folder takes it into use (`aimeat/src/cli/connect/command-trust.ts`).
- The connector reports each agent's programs to the node. On the node, the owner, or an agent of the owner holding `agent:write`, allows or stops each one (`aimeat_connector_program_set`, `aimeat/src/routes/agents-v2/connectors.ts`). The node sends no command: the computer acts only on a hash of a command it holds itself (`aimeat/src/cli/connect/command-trust.ts`).

### What IT needs to know about workstations

- **No administrator rights.** `npx` runs the package from the user's npm cache. No code that installs a system service, a scheduled task or an autostart entry was found under `aimeat/src/cli/`.
- **No inbound port.** The only listener is on loopback.
- **One folder, one trust domain.** Every program that can read the connector folder can act as every agent in it. On Windows a folder below the drive root inherits the drive's access list and can be readable by every account that signs in; the daemon warns at start and prints the `icacls` or `chmod` command, but changes no permission itself ([Connector forward tunnel](../connector-forward-tunnel.md), Security model).
- **Removal.** `aimeat connect remove <agent-name>` removes one agent, `aimeat connect logout` removes the stored credentials (`aimeat/src/index-help.ts`). Then delete the connector folder and `~/.config/aimeat/`. Also remove the `aimeat` entry that `aimeat connect client` wrote into each local AI tool: `~/.claude.json` (written through Claude Code), `~/.cursor/mcp.json`, VS Code's user `mcp.json`, Claude Desktop's `claude_desktop_config.json` and Goose's `config.yaml` (`aimeat/src/cli/connect/clients/`). On the node, the owner deletes the agent, which revokes its sessions (`aimeat/src/routes/agents/management.ts`), and forgets the computer, in person or through an agent of theirs holding `agent:write` (`aimeat/src/routes/agents-v2/connectors.ts`). Deactivating the account closes every live tunnel (`aimeat/src/services/owner/lifecycle.ts`), on every process of the node (`aimeat/src/services/connect-tunnel/cross-process.ts`).

## AI chats connected over MCP

AI chats and coding tools that speak MCP connect to `<node>/v1/mcp`. The project's own list of clients that can and cannot connect is in `README.md`.

```mermaid
sequenceDiagram
  participant C as AI client
  participant N as Node /v1/mcp
  participant O as Owner (browser)
  C->>N: POST /v1/mcp/register (dynamic client registration)
  C->>O: opens /v1/mcp/authorize (PKCE S256, resource indicator)
  O->>N: signs in, picks or creates an agent, chooses its scopes
  N-->>C: authorization code
  C->>N: POST /v1/mcp/token
  N-->>C: access token for this node's MCP endpoint, refresh token
```

- **Protocol.** OAuth 2.1 with dynamic client registration and PKCE (S256), required from node 4.0.0, and the resource indicator (RFC 8707): a client that sends none gets a token for this node's MCP endpoint, and one that names another server is refused; every access token names this node's MCP endpoint as its audience (`aimeat/src/mcp/oauth.ts`, [MCP specification](https://modelcontextprotocol.io/specification)). A client that registers with `token_endpoint_auth_method: "none"` is a public client: it gets no client secret and proves itself with PKCE alone, as a desktop or command-line client must, and its refresh token works only with its own client id and is replaced on every use. Any other registration gets a client secret, which it sends on every token request, in the body or in an HTTP Basic header (RFC 6749 §2.3.1); a request that sends it both ways is refused (`aimeat/src/mcp/oauth-client-auth.ts`). The node serves MCP revision 2026-07-28 (`aimeat/src/mcp/protocol-version.ts`).
- **Signing in first.** The consent page and the device approval page sign nobody in. An owner with no session goes to the front page, which signs in or registers by the node's own settings (password policy, emailed link, passkey, SSO, registration mode), and returns to the page with the request in its address (`aimeat/public/js/sign-in-return.js`). The front page returns a person only to these two pages.
- **Without the consent page.** When the operator switched on MCP access decided by the identity provider (`AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH`, off by default), a client registered with a secret exchanges a signed statement from the organisation's identity provider for an access token at `POST /v1/mcp/token`, and the person approves nothing; the agent's permissions are the sets the person's groups give ([04 Identity and access](04-identity-access.md#mcp-enterprise-managed-authorization-the-identity-provider-decides-who-connects-an-ai)).
- **Identity and scopes.** Each connection is an agent of the owner. On the consent page the owner picks an existing agent or creates one, and keeps its scopes or chooses read only, standard, full or custom (`aimeat/public/oauth-consent.html`, `aimeat/public/views/profile/agents/scope-model.js`). The consent page shows the client name the server checked, never a name in the link (`aimeat/src/mcp/oauth.ts`).
- **What an AI can reach.** Its tools, and every REST route in the node's contract that a signed-in caller can run: `aimeat_discover` finds a route as a capability with the id `route:<METHOD> <path>`, and `aimeat_invoke` sends the request to that route with the AI's own token and nothing else, no cookie, admin password or service token (`aimeat/src/services/invoke/route-capabilities.ts`, `aimeat/src/services/invoke/route-invoke.ts`). The route's own sign-in, permission, rate limit, body check and audit run as for any other request, so a route that admits only the owner in person or only the operator refuses the AI there too, with the same status and code. Sign-in, token, setup and MCP routes, routes reached only with an outside credential or a federation peer's signature, routes that take a file instead of JSON, and routes that answer a stream or only a file are not reachable this way. The node records such a request as coming from its own address, so an address-based limit on those routes counts all of them together.
- **See and revoke.** The owner sees every connected AI on the Connect your AI page of their settings (`/v1/profile?tab=mcp`) and disconnects any of them (`README.md`). Deleting the agent ends its sessions and MCP sessions (`aimeat/src/routes/agents/management.ts`); a client can revoke its own token at `POST /v1/mcp/token/revoke`.
- **Housekeeping.** A client registration that nobody signed in with is deleted after `AIMEAT_MCP_UNUSED_CLIENT_DAYS` (30); an idle MCP session closes after `AIMEAT_MCP_SESSION_IDLE_MINUTES` (60); one AI or person keeps at most `AIMEAT_MCP_LEGACY_SESSIONS_PER_PRINCIPAL` (100) open sessions of the 2025-era protocol, one person and all of their AIs together `AIMEAT_MCP_LEGACY_SESSIONS_PER_OWNER` (300), and the node `AIMEAT_MCP_LEGACY_SESSIONS_TOTAL` (1000). Past the first two a new session closes that AI's or person's least recently used one; past the node limit it closes the least recently used session of the person holding the most, so one account's sessions never push out another's while it holds more. The client of a closed session connects again (`aimeat/.env.example`). One tool answer holds at most `AIMEAT_MCP_TOOL_ANSWER_CHARS` (250000) characters of text: a batch of workspace records stops there, the usage report counts the answers over it, and each tool declares the size to the client in `_meta["anthropic/maxResultSizeChars"]` (`aimeat/src/models/answer-budget.ts`); 0 is no limit.
- **Which AI programs connect: the inventory.** The operator reads one row per client program at `GET /v1/admin/ai-tools`, or through their AI with `aimeat_admin_agents` and `view: "inventory"` (`aimeat/src/services/ai-tools-inventory/view.ts`). A row says what happened the last time the node saw the program: a person signed in with it or an agent states it (`connected`), it registered or began a sign-in nobody finished (`unfinished`), the node refused it (`refused`), or people or the operator's own list named it and it never connected (`reported`). It holds the program's stated name, first and last sighting, where the node learned of it, how many agents state it and how many team onboarding answers named it; a count under five answers is not shown, and no row holds a person, a team or an address. The rows are one record in the node's own namespace, at most 2000 programs, written at most once per program, event and day (`aimeat/src/services/ai-tools-inventory/record.ts`, `sightings.ts`); a row not seen for 90 days is shown stale and is removed a year after its last sighting by the daily clean-up (`sweep.ts`). The operator imports an own list as CSV at `POST /v1/admin/ai-tools/import` (at most 512 000 characters and 5000 lines, only the program and date columns are read) and asks named accounts to connect a program at `POST /v1/admin/ai-tools/invite`, which sends each one notification. All three routes are for the operator in person or an operator's agent holding `operator:admin` (`aimeat/src/routes/admin/ai-tools.ts`).
- **What the inventory cannot say.** The node sees only programs that contact it. A program's name is the program's own statement: nothing proves which program sent it, so the inventory describes ordinary use and is not audit evidence, and it does not reveal a program that states another program's name. A tool that never connects appears only when a person names it in the team onboarding or the operator imports a list that names it. Registrations made before the node ran this version are not in it.
- **The team onboarding's question.** The team onboarding asks each member which AI tools they use at work (`POST /v1/teams/{id}/onboarding`, `ai_tools`). The answer counts once per person and team as sums by tool name in the inventory. The team's own record keeps that the person answered; it keeps which tools they named only after a lead of that team switched `ai_tool_names` on, the member's AI says which holds before it asks, and the member may decline (`aimeat/src/services/team/onboarding.ts`). Those names are personal data of the team's members, read by the team's leads and never by the operator's inventory.
- **Approved programs only (off by default).** With `AIMEAT_AGENT_APPROVED_CLIENTS=true` (`agents.approved_clients`), only a program whose stated name is on `AIMEAT_AGENT_APPROVED_CLIENT_LIST` (`agents.approved_client_list`, program ids as the inventory shows them) signs in over MCP. Another program is refused with `CLIENT_NOT_APPROVED` and a message that names the operator (`operator.name`, `operator.email`) as who to ask: at the registration and the sign-in (403 `access_denied`) and at every token grant, the identity provider's jwt-bearer grant included (400 `invalid_grant`), so a connected program that is not on the list stops at its next renewal (`aimeat/src/mcp/oauth-approved-clients.ts`, `aimeat/src/mcp/oauth-jwt-bearer.ts`, `aimeat/src/services/ai-tools-inventory/approved-clients.ts`). On with an empty list, no program signs in over MCP. An AI credential may switch the list on and take a program off; switching it off or adding a program is refused to it with `PERSON_REQUIRED` and done by the operator signed in (`aimeat/src/services/config/schema-approved-clients.ts`). It decides by the stated name, so it keeps ordinary use to the approved programs and does not stop a program that states a false name. It does not cover an agent that connects with device authorization (`POST /v1/agents/device-authorize`), which states no program when it asks and is approved by its owner by name, nor personal access tokens.
- **Where the calls come from.** A client that runs in the vendor's cloud (a web chat's custom connector) calls the node from the vendor's network; a desktop or IDE client calls from the workstation. A node that only the internal network can reach serves only the second kind.
- **An AI that cannot use MCP** uses the prompt-driven path: the page composes a prompt, the person runs it in their own chat and pastes the answer back (`README.md`).

## Outside MCP servers the node calls

| Kind | Who attaches it | Control | Source |
|---|---|---|---|
| A person's own server (an issue tracker, a wiki) | The person, or an agent with `mcp:manage`, which no wildcard includes | `mcp:read` lists, `mcp:use` calls; the node holds the credential and never returns the server's address or credential. `aimeat_mcp_grant_list` shows which agents and apps may use which servers and tools. | `aimeat/src/routes/mcp-servers.ts`, `aimeat/src/tool-catalog/definitions/mcp-proxy.ts` |
| A node-wide server offered to every account | The operator | `aimeat_mcp_registry_list`, `aimeat_mcp_registry_set`: availability (all owners or an allowlist; an empty allowlist means nobody), on or off | `aimeat/src/tool-catalog/definitions/mcp-proxy.ts` |
| A group's server | An owner or admin of the organism | Organism membership, or the workspace's roles when it is bound to one workspace | `aimeat/src/services/mcp-client/registry.ts` |
| A node or group server where each person signs in with their own account (`auth: per-user-oauth`) | The operator (node server) or an organism owner or admin (group server) | The node holds no shared credential for it. Each admitted person signs in at the far side with their own account (OAuth, the round bound to their browser), so the far side's own permissions and audit apply per person. Each sign-in is stored sealed with `AIMEAT_ENCRYPTION_KEY` in its own row, removed by the person's sign-out, by detaching the server and by account erasure. A person who has not signed in is refused (`SIGN_IN_REQUIRED`); one person's failed renewal stops only that person. A capability another account published over such a server acts as the person who uses it, so `AIMEAT_MCP_CAPABILITY_USE_APPROVAL` (Config `mcp.capability_use_approval`, read on every call) decides who is asked first with one press: `ask` asks for every other account's capability, the operator's included; `operators` (default) lets an operator account's capability run unasked and asks for every other account's; `off` asks nobody. Until the person allows it, nothing is sent (403 `MCP_CAPABILITY_NEEDS_APPROVAL`). An AI credential may make the setting stricter and is refused a more open value (`PERSON_REQUIRED`). | `aimeat/src/services/mcp-client/personal-sign-in.ts`, `aimeat/src/services/mcp-client/invoke.ts`, `aimeat/src/services/owner/erasure.ts`, `aimeat/src/services/mcp-client/capability-consent.ts`, `aimeat/src/services/mcp-client/capability-use-setting.ts` |
| A local `stdio` server (a program on the node's host) | The operator in person | Off by default (`AIMEAT_MCP_STDIO_ENABLED=false`); only commands named whole in `AIMEAT_MCP_STDIO_ALLOWED_COMMANDS` run; both settings need a restart | `aimeat/.env.example` |

Outbound calls to remote servers go through the SSRF guard (`aimeat/src/services/mcp-client/transport.ts`).

### What the node does with each call it passes on

Every call to an attached server, from an MCP tool, the REST route, a capability or an app, goes through one function (`callRemoteTool` in `aimeat/src/services/mcp-client/invoke.ts`). Three settings decide what it does there. Each is on the admin Config page and is read on every call. An AI credential may switch each of them on; switching one off, or removing its saved value, needs the operator signed in themselves (403 `PERSON_REQUIRED`, `aimeat/src/services/config/schema-mcp-gateway.ts`).

| Setting | Default | What it does |
|---|---|---|
| `AIMEAT_MCP_REMOTE_CLASSIFICATION_CHECK` (`mcp.remote_classification_check`) | on | Checks what an AI sends against the classification before it is sent. See below for what it sees. |
| `AIMEAT_MCP_REMOTE_DIGESTS` (`mcp.remote_digests`) | on | Records a keyed digest of the arguments and of the answer on the call's usage row. |
| `AIMEAT_MCP_REMOTE_REGISTRY_ONLY` (`mcp.remote_registry_only`) | off | Only the operator's node-wide servers are attached and called. |

**The classification check** (`aimeat/src/services/classification/mcp-egress.ts`). It is the third place the one classification rule is asked before content leaves the node, after an outside AI model and federation.

- **How it ties arguments to a label.** The node cannot know which record an AI copied its arguments from. It reads the text of the arguments (every string, number and property name) with the detection rules of the classification policy: the node's rules and the rules of the calling account's owner, the same rules that label content when it is written. The most sensitive label a matching rule asks for is the label the content is decided on.
- **What is stopped.** The decision is the classification's own, as for any content of that account going to an outside service: the call is not sent when the label ranks above the calling agent's clearance, when the label hides content from AI, when the label lets only a model on this machine read it and the agent did not report a local model, or when a regulated data domain holds it back. With the default labels and no clearance set on an agent, nothing is stopped: no default label hides content from AI. Set a clearance on the agents, or `aiVisibility: hidden` on a label, to stop content.
- **The answer.** 403 `CLASSIFIED` with the label, the rule's name and what to do; never the content. The far side is not asked. The refusal is on the call's usage row (`reason: CLASSIFIED`, the label and the rule ids), in the owner's trail with the same sentence, and in the owner's classification log at the address `mcp.call.<server>.<tool>`.
- **Who is checked.** An agent, an ecosystem app and any credential that is not the account holder in person. A person signed in themselves is not checked, and neither is a hosted app under its owner's grant: the classification lets a person send their own content.
- **What it cannot see.** Where the content came from: a record of an organism that no rule matches goes through, although the node would keep the same record when it sends it itself (an export, a share link). Content that was reworded, translated, encoded or split over several calls. Text past the first 200 000 characters of the arguments. The answer that comes back. A rule scoped to an organism, a workspace or a content kind other than memory does not apply; a rule whose key prefix is `mcp.call.` applies to these calls alone, and `mcp.call.<server>.` to one server.
- **When the rules run out of time.** The detection rules have a time budget for each account and for the node per minute (`aimeat/src/services/classification/detect.ts`). A call the budget skipped is sent and its usage row says `unchecked: true`; the SIEM kind `gateway` carries the same field. A failure of the check itself refuses the call (503 `CLASSIFICATION_BUSY`).
- **While classification is off** (`AIMEAT_CLASSIFICATION=off`, or off for the calling account when the mode is `owner`), the check reads nothing and every call goes.

**The digests** (`aimeat/src/services/mcp-client/call-digest.ts`). Each call's usage row (`GET /v1/admin/usage/calls?surface=mcp-remote`) has `meta.argsDigest`, and `meta.resultDigest` when the far side answered, and `answerChars`, the characters of text in the answer. The row never has the arguments, the answer, the server's address or a credential.

- A digest is `hmac-sha256:` and 64 hex characters: HMAC-SHA-256 over the canonical JSON of the value (object keys sorted, no whitespace), so the order of the keys does not change it.
- It is keyed because a plain hash of a short argument is found by hashing every value there could be. The key is 32 random bytes the node makes on first use and keeps in its own record (`mcp.call-digest-key` of `system@<node>`), in the node's database. It is not sealed with `AIMEAT_ENCRYPTION_KEY`. Whoever can read the database can recompute a digest; nobody else can test a guess against one. Digests of two nodes cannot be compared.
- At most the first 1 048 576 characters of the canonical JSON are digested; a longer value's row says `argsDigestCut` or `resultDigestCut`, and a change after that point does not change the digest. Measured on a development machine: 1 MB of text 4 ms, 1 MB of small rows 23 ms per digest.
- The rows are kept as every usage row is ([10 Logging and monitoring](10-logging-monitoring.md)).

**Registry only** (`aimeat/src/services/mcp-client/registry-only.ts`). With the setting on, a person, an agent or a group cannot attach a server (403 `REGISTRY_ONLY`), and a server attached before is listed but is not called, not asked for its tool list and not signed in to (403 `REGISTRY_ONLY`; a refused call is recorded on its usage row). A sign-in started before the setting was switched on does not finish. Nothing is deleted, so switching the setting off brings those servers back. Only the servers the operator attached node-wide work, and a name both the node and a person hold means the node's. `GET /v1/mcp-servers` answers `registry_only: true`. A server of another account is still answered as absent (404), whatever the setting. Build requests sent through a person's own attached server stop too. While the setting is on, a server added to the node's own list widens what every AI on the node may call, so only a person signed in adds one (`POST /v1/mcp-servers/node`, `aimeat_mcp_attach` with `node`); an AI credential is refused with 403 `PERSON_REQUIRED`, and may still switch a listed server off or narrow who may use it (`aimeat_mcp_registry_set`). With the setting off, an operator's agent adds to the list as before.

**Reading the calls.** A person reads their own calls to attached servers, newest first, with how each ended, the reason when the node stopped one and the digests (`GET /v1/mcp-servers/calls`, `aimeat_mcp_list` with `calls`, at most 200). The operator reads the settings, the week's counts and the reasons for each stop (`GET /v1/admin/usage/calls?surface=mcp-remote`, its `gateway`, the admin Security page). A stopped call's row names the label in three languages, the rules' names and which rule of the classification kept the content: the agent's clearance, a label hidden from AI, a label for a local model only, or a regulated data domain (`aimeat/src/routes/mcp-servers.ts`).

## Agent mandates: in whose name an agent acts

A mandate is a statement the node signs that one agent acts in the name of a person or a company, for a stated purpose, with named permissions, an optional limit and an end date (`aimeat/src/services/mandate/`, MCP `aimeat_mandate`).

- **Who makes it.** An agent with `agent:write` prepares one; it is not in force until the account holder signs it in person (`POST /v1/mandates/{id}/sign`). The node signs it with its Ed25519 and ML-DSA-65 keys as a record no person or agent can change. Each mandate route that takes a body checks its form first: a missing agent, purpose or end date, a purpose shorter than 3 or longer than 500 characters, or more than 30 permission words answers 400 `VALIDATION_ERROR` (`aimeat/src/routes/agents/mandates.ts`).
- **The public check.** `GET /v1/mandates/{id}` answers anyone, with no sign-in: whether the signature is genuine, and the standing now (in force, withdrawn, expired, narrowed when the agent no longer holds a permission the mandate names, or agent removed). An anonymous read writes nothing. A withdrawal (`agent:write`) is read from the next check on.
- **Showing it.** Only the agent the mandate names shows it: in a message it sends, in the `_meta` of a call to an attached MCP server (`io.aimeat/mandate`), or as an address for one counterparty (`present`, `messages:send`) that says to which audience and when it was shown.
- **Checking another node's mandate.** An agent with `agent:read` checks a mandate it was shown; the node reads the other node's check address and its published keys through the outbound guard ([02 Architecture](02-architecture.md)) and keeps the result in the account's mandate book.
- **How it goes stale.** An ended mandate stays in the owner's book for 365 days; the signed record stays and its check keeps answering expired or withdrawn ([05 Data protection](05-data-protection.md)).

## The `aimeat-crewai` agent runtime

`aimeat-crewai` (version 0.39.0) is a Python package that connects CrewAI crews to the node as AIMEAT agents (`python/aimeat-crewai/pyproject.toml`).

- **Install.** `pip install aimeat-crewai`; Python 3.11 or later, CrewAI 0.80 or later (`python/aimeat-crewai/README.md`).
- **Identity.** The crew is registered as an agent with `npx aimeat connect add` and approved by its owner, so it holds that agent's scopes and nothing more (`python/aimeat-crewai/README.md`).
- **Transports.** The local `aimeat connect serve --http` daemon on loopback (it sends the per-start secret), `aimeat connect serve` over stdio, or HTTPS directly to the node with the agent token in an environment variable (`python/aimeat-crewai/README.md`).
- **What it reports.** The model name and token counts of each LLM call the crew makes, to the node's usage ledger, attributed to the agent (`python/aimeat-crewai/README.md`).
- **Keys for outside services.** The owner's vault on the node holds them, not the crew's environment (`python/aimeat-crewai/README.md`).
- **The node wins.** When the package and the node schema disagree, the node schema is the reference (`.claude/rules/tool-surfaces.md`).

## Incoming webhooks: outside programs writing in

An incoming webhook is an address and an API key an owner gives an outside program (an AWS Lambda, a home sensor, a CRM or ERP export, a scheduled script) so that it writes into exactly one place of the owner's data over plain REST: `POST`, `PUT`, `PATCH`, `GET` and `DELETE` on `/v1/receive/<owner>/<name>[/<sub>]` with the webhook's own API key as a bearer token (`aimeat/src/routes/receivers-receive.ts`). The code, the routes, the setting and the scopes keep the older name receiver.

- **Inbound only.** The node makes no outbound call for an incoming webhook. The program needs no agent, no MCP and no session; the API key is refused on every other route (`aimeat/src/auth/middleware.ts`).
- **One target.** One memory key, keys under one prefix (at most `max_keys`, 50 by default), or one row space of an organism workspace the owner belongs to, fixed when the incoming webhook is made. Server-trusted keys (AI settings, the public profile, service records) are refused as targets (`aimeat/src/services/receivers/manage.ts`).
- **What is written.** A memory record goes through the node's one write path, with its quotas, schema locks, organism rules and audit, under the owner's identity; a row goes through the row space's own gate and schema. Each memory record has provenance level `machine` naming the incoming webhook (`aimeat/src/services/ai/provenance.ts`). An incoming webhook never writes a public record.
- **Shape.** With a CSM every message is checked before it is stored (422 with each field named); without one any JSON is taken (`aimeat/src/services/receivers/receive.ts`).
- **Content risk marks.** What an incoming webhook writes is content from outside: after it is stored, text that tries to steer an AI and similar possible risks are marked beside it, never in it, and an AI that reads it gets the marks; under a `hold` setting marked content waits for the owner before other people's AIs get it (`content_risk.on_intake`, [08 Threat model](08-threat-model.md)).
- **Who decides.** `AIMEAT_RECEIVERS_MODE`: `auto` (the default: the operator approves on a node with signed-in content access, the owner decides elsewhere), `operator`, `self` or `off`. An agent needs `receivers:manage`, which no wildcard includes, to make one; without it the agent proposes and the owner approves in person (`aimeat/src/services/receivers/policy.ts`).
- **What the operator sees.** The admin page Incoming webhooks and `aimeat_admin_receivers`: every incoming webhook with its owner, target, state and counts, never an API key or content; the operator stops any incoming webhook with a reason. The operator's start returns the webhook to the state the stop replaced, so one its owner paused stays paused (`aimeat/src/services/receivers/manage.ts`). Five wrong API keys for one incoming webhook within an hour open a security incident (`aimeat/src/services/receivers/verify.ts`).
- **When the owner or the maker goes.** While the owner's account is deactivated every call answers 403 `ACCOUNT_DISABLED` and nothing is written; the incoming webhook works again on reactivation (`aimeat/src/services/receivers/verify.ts`). An incoming webhook an agent or an ecosystem app made is the owner's and keeps working when that maker is deleted: the delete view shows how many it made with one press to pause them, the delete answer names them (`receivers_kept`), and the owner gets a notice (`aimeat/src/services/receivers/makers.ts`). The same holds for an incoming webhook whose API key the agent or app changed, since it was given the new API key: the node records who was given each working API key (`key_holders` on the owner's list), and the delete view, the answer and a notice of its own name those webhooks too (`aimeat/src/services/receivers/contract.ts`). When an account is erased, the rows its incoming webhooks wrote into another owner's row space keep standing under the erasure's pseudonym, so a later account of the same name does not inherit them (`aimeat/src/storage/erased-account-records.ts`).
- **Limits per incoming webhook.** Calls a minute (60) and a day (5000), message size (64 kB), validity (365 days); the owner sets them within the node's maxima. The day limit is counted per server process (`aimeat/src/services/receivers/deliveries.ts`).

## A company's public facts and booking: callers with no account

A company's owner can write what the company tells anyone (opening hours, services, prices, contact details, frequent questions) and can let a person with no account book a time. Both are off until the operator switches them on, and an AI credential cannot switch either on (`aimeat/src/services/config/schema-company-public.ts`).

- **Two settings, both off by default.** `AIMEAT_COMPANY_PUBLIC` (`features.company_public`) opens the public read of the facts. `AIMEAT_COMPANY_BOOKING` (`features.company_booking`) opens booking and is read only while the first is on. While a setting is off its routes answer 503 `FEATURE_DISABLED`. On a node with `AIMEAT_CONTENT_ACCESS=signed-in` neither is in use, whatever the settings say (`aimeat/src/services/company-public/facts.ts`).
- **What a caller with no account reads.** `GET /v1/public/companies/<slug>` (also `?format=md`, `/llms.txt`, `/agent-card.json` and the card's JSON-RPC interface `/a2a`), and the same facts on the company's own address at `/llms.txt` and `/.well-known/agent-card.json`. The answer is the owner's public memory record `company.public.<slug>`, read through its schema, so a field outside the schema is never served. No AI model is called, no tool is opened and nothing is written (`aimeat/src/routes/company/public.ts`).
- **What a caller with no account writes.** One thing: a booking request, `POST /v1/public/companies/<slug>/bookings`. It is kept as a one-time value sealed under a 32-byte token and mailed to the address the person gave. Nothing is stored in the owner's memory or workspace, and the time is not held, until the person opens the link. A request nobody confirms is deleted after `AIMEAT_COMPANY_BOOKING_HOLD_MINUTES` (default 30) (`aimeat/src/services/company-public/booking-store.ts`).
- **The confirmation is the credential.** `POST /v1/public/bookings/confirm` takes the mailed token, verified in the auth layer as the credential kind `booking-link`; it works once. Under a lock per company the time is checked again against the opening hours and the times booked meanwhile, and one row is appended to the workspace row space the owner named. An overlap is refused there with 409 `SLOT_TAKEN`. The row is written on the incoming-webhook path of the row service: it decides as the owner signed in as themselves and never holds more than the owner does (`aimeat/src/services/company-public/booking.ts`, `aimeat/src/auth/credential-kinds.ts`).
- **Limits on booking requests.** 20 an hour per address, 60 an hour per company, and 5 a day per email address across every company. The two last ones are counted in the database, so they hold across server processes; the per-address one is counted per process.
- **Mail.** Booking needs outgoing mail (`AIMEAT_SMTP_HOST`): without it a request answers 503 `MAIL_NOT_CONFIGURED`. The node mails the booker the link, and what became of the booking; the owner gets a notification.
- **The booker's contact details.** The name and the email address are kept for the company's owner only, in the owner's service records, which no memory route reads; `GET /v1/companies/<id>/bookings` (`company:read`) is the one read. The workspace row holds the name and no email. After `AIMEAT_COMPANY_BOOKING_CONTACT_DAYS` (default 30) from the booked time an hourly job removes the name, the email and the note and keeps the row as `archived`; a declined or cancelled booking is removed a week after the decision (`aimeat/src/services/company-public/retention.ts`).
- **Content risk marks.** The booker's name and note are content from outside: the row gets its risk marks as an incoming webhook's row does ([08 Threat model](08-threat-model.md)).
- **The calendar feed.** The bookings are served as an ICS feed only when the workspace's share names the row space; the share's access mode and feed key apply, and a share of the whole workspace opens no rows (`aimeat/src/services/workspace/rows-calendar.ts`).

## Limits

- Any account can publish an app, and with the code defaults (`AIMEAT_APP_DEFAULT_ACCESS=anyone`, `AIMEAT_APP_DEFAULT_LISTING=listed`, `AIMEAT_PUBLISH_GATE=off`) a new app is open to anyone and listed. There is no operator review of an app's code before it is published.
- Asking for access to an app or a page opened to one organism is on by default for every organism, also one that is joined by invitation only. The switch is each organism owner's; there is no node-wide setting that turns it off. A request gives no access by itself: an owner or admin of the organism approves each one (`aimeat/src/services/organism-join-requests/requests.ts`).
- App origin isolation is off by default on the local security profile and needs wildcard DNS and a wildcard certificate on a public one. With it off, apps share the node's origin.
- `AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE` is `false` by default, and the default stays so: a sign-in request from an app origin is logged and let through. The sign-in window the served SDK shows inside an app sends the password sign-in (`/v1/ghii/login`) from the app's own address, so turning refusal on stops password sign-in in every app. The setting is for a node that wants that trade (`aimeat/src/middleware/app-origin-sign-in.ts`, `aimeat/src/static/sdk-libs/auth/session.js`).
- `AIMEAT_MCP_CAPABILITY_USE_APPROVAL` defaults to `operators`: a capability an operator account published over a server where each person signs in with their own account runs on the person's own sign-in there without asking. Set `ask` when every such use should be confirmed by the person.
- `AIMEAT_EXT_INSTALL_ROLE` defaults to `owner`: every account can install server-side extension code unless the operator sets `operator`.
- An extension's own namespace `ext:<name>` is readable by anyone without sign-in.
- Package install approval is the owner's decision; IT has no approval step for a package an owner installs.
- An agent of the owner holding `agent:write` can allow a program on the owner's computer that the computer already holds; allowing does not need the owner in person.
- The connector reports the computer's host name to the node unless `AIMEAT_INSTALL_NAME` is set.
- On Windows the connector folder inherits the parent folder's access list; the connector warns but does not fix it.
- An adopted command whose files kept old timestamps (for example from an archive) can be adopted as an existing install would be (`aimeat/src/cli/connect/command-trust.ts`, known residual).
- The forward tunnel is off by default on the node (`AIMEAT_CONNECT_TUNNEL_ENABLED=false`); connectors then use one HTTPS request per call.
- A web chat that runs in a vendor's cloud can connect only to a node reachable from the internet.
- A node-wide MCP server with a price refuses its calls, because a proxied call cannot take payment yet (`aimeat/src/tool-catalog/definitions/mcp-proxy.ts`).
- The classification check on calls to outside MCP servers reads the text of an AI's arguments with the detection rules. It does not know which record the text came from, so content no rule matches is sent, and with the default labels and no agent clearance it stops nothing. A call made while the rules' time budget is used up is sent unchecked and marked. A person's own call is not checked.
- `AIMEAT_MCP_REMOTE_REGISTRY_ONLY` is `false` by default: every account can attach an outside MCP server of its own, limited by the SSRF guard only.
- A mandate's public check tells anyone who holds its id which agent acts for whom, for what and until when.
- The digest key of proxied calls is in the node's database in the clear. The calls carry no run or task identifier yet, so one agent's path over several calls is read from the actor and the time.

## Open questions

- OPEN: Which source address ranges do the cloud-hosted MCP clients of each AI vendor use, so that an inbound allowlist in front of `/v1/mcp` can be written? Each vendor's documentation answers; the repository does not.
- OPEN: Does the connector need any file outside the connector folder, `~/.config/aimeat/` and the npm cache (for example a shell profile or a local AI tool's settings file written by `aimeat connect client`) to be removed for a full uninstall? The maintainer named in `.github/SECURITY.md` can answer.
- OPEN: Can an operator review or block one app's code before it is published, or only hide it afterwards? The maintainer can answer.
