## Appendix B: Node Configuration

What a node actually reads, where each value comes from, and how an operator changes it.

This appendix used to contain an aspirational JSON schema from the v1 era, with roughly seventy-five
settings that exist nowhere in the code. It now describes the reference implementation, node 5.0.1,
checked on 2 January 2027 against `aimeat/src/services/config/schema.ts`, the field files it loads
from `aimeat/src/services/config/internal/`, and `aimeat/.env.example`.

**One sentence version:** every setting has a dot path (`morsel_policy.daily_allowance`) and an
environment variable (`AIMEAT_DAILY_ALLOWANCE`); `aimeat config` prints what the CLI process
resolves, and `GET /v1/admin/config` returns the running server's settings with types, ranges
and where each value came from.

### Where a value comes from

Lowest priority first. A later source overwrites an earlier one.

| # | Source | How it gets in |
|---|--------|----------------|
| 1 | Built-in default | Hard-coded in `src/config.ts`. A node with no configuration at all still boots. |
| 2 | Config file | `--config <path>`, otherwise `aimeat.ini`, `aimeat.json` or a `.env` in the working directory. Parsed into dot paths, then written into the process environment for any key the environment has not already set. A file that cannot be read, or a `--config` path with no file, does not stop the start: the log and the Security page name it, and the node runs without its settings. |
| 3 | Environment variable | `AIMEAT_*`, plus `DATABASE_URL`. This is the normal way to configure a node. |
| 4 | CLI flag | `aimeat start --db sqlite --db-path ./data/aimeat.db` and friends, mapped onto the same dot paths. |
| 5 | Consul KV | Only when `consul.enabled`. Watched live, so a change lands without a restart. |
| 6 | Database | What an operator saved through the admin dashboard. Applied last, at boot, and refused on any sealed or immutable path. |

The live watch keeps this order: a setting saved on the node keeps its saved value when Consul changes,
and every other setting follows Consul. The log names the settings that changed and the ones a saved
value kept. To hand a setting back to Consul, reset it on the Config page and restart.

`POST /v1/admin/consul/import` saves Consul's values on the node, so from then on those settings no
longer follow the watch. It is held to the same checks as the Config page. A value the checks refuse is
left out and named in the answer (`held_back`, `not_accepted`), and the rest is imported.

Two kinds of setting stand outside that order:

- **Immutable fields** are read once at boot and never take a database override, among them `node.id`,
  `node.port`, `node.type`, `node.mode`, `node.base_url`, `storage.type`, `DATABASE_URL`, `sqlite_path`,
  `admin_password` and `node.sealed_config_keys`. `GET /v1/admin/config` marks each one. Change them in
  the environment or the file, then restart.
- **Sealed fields** are the paths whoever *runs* the node nominated as read-only, listed in
  `AIMEAT_SEALED_CONFIG_KEYS` (for example `quota.memory_mb,quota.storage_mb,rate_limits.global`).
  This is for a node one party operates on behalf of another: the operator still sees the value and
  its source is reported as `sealed`, but the admin dashboard refuses to move it and a database
  override on that path is ignored with a line in the boot log. A sealed secret also seals the
  settings `SECRET_DESTINATIONS` names for it (`services/config/sealing.ts`), such as the server it is sent to. Empty on a self-hosted node, where
  nothing changes. → [the design, in the AIMEAT development organism](https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm)

### How an on/off setting is written

`true`, `1`, `yes` and `on` switch a setting on; `false`, `0`, `no` and `off` switch it off, in any case
and from every source that gives text (the environment, a config file, Consul). An empty value means the
default. Any other text is set aside: the node starts on the setting's default, says so in its log and
lists the setting on the Security page.

Every other kind of setting is treated the same way when its value is not one the node accepts, with
two exceptions. The node does not start on a wrong `AIMEAT_STORAGE`, `AIMEAT_NODE_TYPE`,
`AIMEAT_REGISTRATION_MODE` or `AIMEAT_NODE_MODE`, because their default is not safe in place of a
typing error. A wrong `AIMEAT_UPDATE_CHECK_REPORT` starts as `off`, not as its default, so that a typing
error sends nothing. `aimeat validate` checks every value without starting the node.

### A number's range: recommended or allowed

A number setting states a range (`quota.memory_mb` 1-10000). The range is one of two kinds, and
`GET /v1/admin/config` says which in `rangeKind`; the Config tab shows the same word beside the field.

- **`recommended`**: the node accepts and applies a number above the range. The range says what an
  ordinary node needs, and a large installation sets what it needs. Most quotas, the rate limits, the
  password sign-in limits and lockout, and most token lifetimes are of this kind. The minimum is still
  enforced.
- **`limit`** (shown as "allowed"): the node refuses a value outside the range. These are settings
  where a larger value cannot work or removes a protection: a port, a share between 0 and 1, the
  growing sign-in delay, the two-step sign-in settings, the daily AI spending caps.

A recommended range does not make a larger value free. A quota multiplies with the number of owners,
and the size of one item (one memory value, one file, one app) is held by the request body limit and
by the memory of the process before the setting is reached.

Thirteen settings refused a larger value until 2026-10-11 and are recommendations since:
`apps.audit_keep_default`, `account_events.window`,
`federation.package_peer_cap`, `extensions.timeout_ms`, `extensions.max_installed`,
`extensions.max_per_owner`, `cross_federation.max_genesis_peers`,
`personal_nodes.max_slots`,
`push.max_subscriptions_per_node`, `cortex.max_installed`, `ai.job_max_queued`,
`ai.job_max_queued_per_owner`, `ai.chat_max_live_threads`.

### Seeing what this node is running with

```bash
aimeat config                      # every setting, as the running process resolved it
aimeat config export --format env  # the same thing as a .env you can keep
aimeat config export --format ini  # or as aimeat.ini
aimeat config export --format json # or as JSON
                                   # each of the three starts a node with the same settings
aimeat config export --format consul                    # the mutable settings to Consul KV
aimeat config export --format consul --include-secrets  # ...and the secret ones too
aimeat validate                    # what is missing, wrong, or unsafe for a public node
```

A push to Consul KV (`--format consul`, or `POST /v1/admin/consul/export`) leaves the secret settings
out: the node's AI keys, the TURN values, the client secrets of the external sign-ins, the secret of
the security export's webhook and the other rows `GET /v1/admin/config` shows only as `_configured`.
Anyone who can read the KV store could read them there.
Pass `--include-secrets`, or `{"include_secrets": true}` in the request body, to write them as well.
The answer says how many it left out (`secrets_skipped`). A secret setting saved on the Config page
is stored encrypted with `AIMEAT_ENCRYPTION_KEY` in this node's database.

`GET /v1/admin/config` (operator role) returns the same picture as data: for every visible field its
value, type, range, description, whether it is mutable, whether this node can edit it, **where the
value came from** (`default` · `file` · `env` · `consul` · `database` · `sealed`), and whether it can
be reset. Secrets never appear as values: an API key shows up as `<path>_configured: true|false`.

A reset (`DELETE /v1/admin/config/{path}`, the Reset control on the Config page) removes the value
saved in the database. It does not change the running value: the node keeps the removed value until
it restarts, and then reads the layer below. Until then the field has `restartPending: true`,
its `source` names that layer, and the Config page says so on the setting's line.

### Changing it

**From the environment or a file** for anything, including the immutable fields. `aimeat/.env.example`
documents the available variables, with defaults and local overrides. Copy it to `.env` and uncomment what you need.

**From the admin dashboard** for the mutable subset, which is a `PUT /v1/admin/config` underneath:

```json
{ "changes": [
  { "path": "morsel_policy.daily_allowance", "value": 75 },
  { "path": "quota.memory_mb", "value": 25 }
] }
```

That route needs persistent storage. On the in-memory backend it answers `403 READONLY_CONFIG` and
tells you to use `.env` or an `aimeat.ini` from `aimeat init`, because a value saved into a database
that disappears on restart is worse than no value.

Most saved values take effect at once. Some are read only at start, such as the external sign-ins; a
switch such as `extensions.enabled`, `cortex.enabled` or `portfolio.enabled` turns the feature off at
once and on at the next start. The answer marks such a change with `applies: "restart"`.

### The field groups

The dot path's first segment is the group. The configuration schema lists the current fields.

| Group | What it governs |
|---|---|
| `site` | The node's public face: front page, links, content signals, whether AI training is allowed, and a copy of another node's portal (`site.lb_*`) |
| `security` | Login and registration rate limits, password lockout, the login tarpit, body size limits, the auth log |
| `ai` | The node's own model key, per-person free allowance, and the default model per role |
| `operator` | Who runs this node, as a GDPR data controller. Required, or `/v1/privacy` answers 503 |
| `quota` | Ceilings: memory MB and keys, storage MB, file and app size, workspace rows, structure locks. A person and each of their agents have a quota of their own, unless `quota.per_account` (off by default) makes them share one |
| `rate_limits` | Requests per second per endpoint family, multiplied by who is asking: operator 10x, owner 2x, agent 1x, anonymous 0.5x |
| `seo` | Titles, descriptions, og-image, indexing posture |
| `morsel_policy` | Welcome bonus, daily allowance and its cap, burn rate, pacing toll, operator mint ceiling, the pacing pack an operator sells for money |
| `federation` | Peering policy, relay hops, heartbeats, depeering grace, Web Bot Auth signing |
| `connections` | Outbound accounts (Google, Microsoft, LinkedIn, X, Facebook, Instagram, Reddit) an owner can attach |
| `email` | SMTP and whether address confirmation is required |
| `eudiw` | Wallet verification settings; off by default, not yet tested with a production wallet |
| `realtime` | P2P rooms: how many, how big, how long idle |
| `federation_sync` | What is replicated to peers, how often, how large a batch |
| `node` | Id, port, type, mode, base URL, sealed keys, the dev, test and anonymous modes, and the version check: who is asked for a new AIMEAT, what this node tells about itself, and what it recommends to the nodes that ask it |
| `totp` | Two-factor: period, window, failed-attempt ceiling |
| `extensions` | The QuickJS-WASM sandbox: memory, timeout, outbound call budget |
| `push` | Web push and its VAPID keys |
| `home_computers` | Whether people may join their own computer's AIMEAT to this one, how many per account, whether an account on such a computer may be connected to the person's account here, and whether people may share folders of such a computer and how much one account may download from them in a day |
| `personal_nodes` | Slots and mailbox quota for personal nodes anchored here |
| `connect_tunnel` | The connector's forward tunnel: heartbeat, offline threshold, timeouts |
| `work` | Queue depth, webhook retries |
| `commerce` | Whether commerce is on, the fee mode, the operator's fee account |
| `consul` | Optional fleet configuration source |
| `auth` | JWT and agent token lifetimes, the Entra tenant allowlist |
| `marketplace` | Transaction fee |
| `agent` | System principles, per-task token ceiling, mandatory logging |
| `consent`, `cortex`, `portfolio`, `cookies`, `cross_federation` | Consent retention; cortex install limits; portfolio size; cookie banner; genesis peers |
| `features`, `stats`, `metrics`, `scopes`, `sso`, `tasks` | Feature switches, who may read stats and metrics, default and maximum agent scopes, organisation sign-in, task auto-archive |
| `storage`, `boards`, `apps`, `cors`, `mcp`, `moderation`, `registration`, `setup`, `msm`, `indexing`, `echat`, `proactive`, `account_events` | Settings for backend type, public boards per owner, app SEO mode, allowed origins, MCP session idle, when reports hide content and whether a moderator's decision needs a reason, registration mode and protected account names, setup IP allowlist, MSM install role, IndexNow key, anonymous encrypted chat, proactive guidance, the account-event window |
| `agents` | Rules for every agent on the node: approval of an agent its own owner connects, how many one account may have, how long a workflow step waits for a computer that is switched off, approved clients, mandates and their longest validity, the outside services every person gets an agent of, stopping every agent at once, the loosest AI autonomy level, and the acts every agent asks a person before |
| `visibility` | Counting of AI and visitor traffic, owners' own analytics tags, the merchant feed, on-page behaviour, the answer test, who may read content without signing in, whether an account or an unlisted agent is hidden from strangers, receivers, the publish gate, opening an app to the internet, and the visibility a new memory, file, board, organism, share, data package or agent gets |
| `messages` | How many people one account may write to before they accept it, a lower number for a new account, and whether one message waits until it is accepted; no limit by default |
| `usage_watch` | The usage watch: `off` (the default), `shadow` or `live`, how long a finding is kept, known automation, rules, and which steps it takes by itself |
| `support`, `reuse` | Where the Support form and `support@operators` go; which open data catalogues a search for material also asks |
| `app_domains` | Who may give an app a domain of its own, how many per app and per owner, and the addresses an owner points that domain at |
| `compliance`, `classification` | Which AI models get regulated data, the balancing test of an app, the anti-money-laundering mode, customer due diligence (sanctions lists, which AI models may read it); whether classification is on and the highest classification a new agent may read |
| `content_class`, `content_risk` | What the node reads from files and media, with its tools and its time and memory limits; marks on text that tries to steer an AI, and when content is checked for them |
| `file_store` | Where files are kept (the database, S3 or Azure) with the store's credentials, which files go there, and whether a person may connect a store of their own |
| `packages` | Packages (apps, extensions, cortexes and skills installed together): on or off, who may create one, size limits, federation and the repository, the example and template packages, and an install set applied at start-up |
| `help` | Ask someone who knows: who takes part, defaults for askers and helpers, rewards and their caps, how long a question waits, and the report on what was asked |
| `decide` | The decision model: on or off, its providers and model, price, request limits, cache and retention |
| `docsign` | Signing documents and checking signatures: on or off, online checks and the EU trusted lists, limits, signing with an EU Digital Identity Wallet |
| `dataspace` | Offering data packages to data spaces over the Eclipse Dataspace Protocol: on or off, how a participant proves who it is, trusted issuers and the check of revoked credentials at their issuer, callback origins, the node's participant id |
| `companies`, `csm`, `geo`, `passkey`, `schedules`, `themes`, `usage` | Company registry lookup; who may read a new data description (CSM); place headers from the reverse proxy; passkey sign-in; schedules per owner and their shortest interval; which themes people may choose and the default; how long usage rows stay in the hot tables and how they are rolled up |

Some immutable settings are secrets or file paths rather than policy, for example
`storage.database_url`, `storage.sqlite_path`, `setup.admin_password`, `email.smtp_pass` and the client
secrets of `connections`. The running server does not take them through `PUT /v1/admin/config`.

### The settings most operators change

Defaults as shipped in `.env.example`.

| Dot path | Environment variable | Default | What it does |
|---|---|---|---|
| `node.type` | `AIMEAT_NODE_TYPE` | `full` | `full`, `relay`, `mirror` or `personal` |
| `node.port` | `AIMEAT_PORT` | `40050` | HTTP listen port |
| `node.base_url` | `AIMEAT_BASE_URL` | `http://localhost:$PORT` | The address this node publishes as its own |
| `node.anonymous_mode` | `AIMEAT_ANONYMOUS` | `false` | Read and limited writes with no account, alongside normal auth |
| `node.dev_mode` | `AIMEAT_DEV_MODE` | `false` | Allows localhost webhooks; re-registration resets the password only |
| `storage.type` | `AIMEAT_STORAGE` | `memory` | `sqlite` or `postgres-kysely` for anything that must survive a restart |
| `auth.access_ttl_seconds` | `AIMEAT_ACCESS_TTL` | `900` | A person's access token after sign-in; the refresh cookie renews it (`AIMEAT_REFRESH_IDLE_DAYS`, `AIMEAT_REFRESH_ABSOLUTE_DAYS`) |
| `auth.jwt_ttl_seconds` | `AIMEAT_JWT_TTL` | `3600` | Tokens minted by a signed `POST /v1/auth/token`, MCP OAuth access tokens and the setup token; not a person's browser session |
| `morsel_policy.welcome_bonus` | `AIMEAT_WELCOME_BONUS` | `100` | Morsels a new owner starts with |
| `morsel_policy.daily_allowance` | `AIMEAT_DAILY_ALLOWANCE` | `50` | Accrued per day |
| `morsel_policy.daily_allowance_cap` | `AIMEAT_DAILY_ALLOWANCE_CAP` | `500` | Where accrual stops |
| `morsel_policy.burn_rate` | `AIMEAT_BURN_RATE` | `0.10` | Share of each pacing charge that burns; the rest goes to the provider, after the flow's own operator share (`commerce.fee_percent`, `marketplace.tx_fee_percent`) where that flow has one |
| `morsel_policy.pacing_toll_default` | `AIMEAT_PACING_TOLL_DEFAULT` | `0` | Morsels of pacing per use when an offer sets no `toll_morsels` of its own; 0 is off |
| `morsel_policy.max_operator_mint_per_day` | `AIMEAT_MAX_OPERATOR_MINT_PER_DAY` | `10000` | New morsels per day: operator mints and sold pacing packs count together |
| `morsel_policy.pacing_pack_morsels` | `AIMEAT_PACING_PACK_MORSELS` | `0` | Morsels in one pacing pack that users can buy with money; 0 sells no pack |
| `morsel_policy.pacing_pack_price` | `AIMEAT_PACING_PACK_PRICE` | `0` | Money price of one pack in 6-decimal micro-units (1 EUR = 1000000); 0 sells no pack |
| `morsel_policy.pacing_pack_currency` | `AIMEAT_PACING_PACK_CURRENCY` | `EUR` | Currency of the pack price: `EUR` or `USD` |
| `quota.memory_mb` | `AIMEAT_MEMORY_QUOTA_MB` | `10` | Memory in MB, for each owner and for each agent separately. A write that adds past it is refused with `QUOTA_EXCEEDED`; what is stored stays, and a smaller replacement and a delete pass. A skill's files and a workspace comment count for the one who holds them. Archived content and the kept versions of a skill do not count |
| `quota.memory_archived_mb` | `AIMEAT_MEMORY_ARCHIVED_QUOTA_MB` | `0` | Archived memory in MB, for each owner and for each agent separately; 0 is no limit. An archive that would pass it is refused with `QUOTA_EXCEEDED` and nothing is archived; bringing content back and deleting it are never refused by it |
| `quota.memory_max_keys_per_agent` | `AIMEAT_MEMORY_MAX_KEYS` | `1000` | Memory keys, for each owner and for each agent separately; query the target node for its configured limit |
| `quota.memory_max_value_size_kb` | `AIMEAT_MEMORY_MAX_VALUE_SIZE_KB` | `1024` | One memory value |
| `quota.structure_lock_max_kb` | `AIMEAT_STRUCTURE_LOCK_MAX_KB` | `256` | One structure lock (schema lock) in kB, 16 to 4096. A new or larger one past it is refused with `QUOTA_EXCEEDED`; a stored one keeps working. A lock a cortex or a package brings can be as large as `cortex.max_lib_size_kb` when that is larger |
| `quota.structure_locks_max_per_organism` | `AIMEAT_STRUCTURE_LOCKS_MAX_PER_ORGANISM` | `20000` | Structure locks of one organism, its workspaces included. A new one past it is refused; the stored ones keep working |
| `quota.structure_locks_quota_mb` | `AIMEAT_STRUCTURE_LOCKS_QUOTA_MB` | `50` | Structure locks in MB, for each account and for each organism separately. A lock that adds past it is refused; the stored ones keep working |
| `quota.workspace_active_spaces_max` | `AIMEAT_WORKSPACE_ACTIVE_SPACES_MAX` | `500` | Active spaces of one workspace. An archived space is not counted. A workspace over it keeps every space; only a new one is refused, with `QUOTA_EXCEEDED` |
| `quota.storage_mb` | `AIMEAT_STORAGE_QUOTA_MB` | `100` | Files in MB, for each owner and for each agent separately. Past it as for memory above |
| `quota.storage_max_file_size_mb` | `AIMEAT_STORAGE_MAX_FILE_SIZE_MB` | `50` | One file |
| `quota.table_file_max_mb` | `AIMEAT_TABLE_FILE_MAX_MB` | `50` | The largest Excel, CSV or JSON file read as a table. A larger file is refused, never read in part |
| `quota.table_file_max_rows` | `AIMEAT_TABLE_FILE_MAX_ROWS` | `50000` | The most rows read from one Excel sheet. A longer sheet is refused with its row count. A CSV or JSON file has no row limit |
| `quota.app_max_size_mb` | `AIMEAT_APP_MAX_SIZE_MB` | `5` | One published app |
| `work.queue_max_pending` | `AIMEAT_WORK_QUEUE_MAX_PENDING` | `10` | Pending work items per agent |
| `work.dispute_open_days` | `AIMEAT_DISPUTE_OPEN_DAYS` | `30` | Days from the delivery of a work item in which its requester may open a dispute; `0` sets no limit. An open dispute is not affected |
| `rate_limits.global` | `AIMEAT_RL_GLOBAL` | `300` | Requests per second, all endpoints |
| `rate_limits.auth` | `AIMEAT_RL_AUTH` | `20` | Requests per second on auth |
| `rate_limits.memory` | `AIMEAT_RL_MEMORY` | `120` | Requests per second on memory |
| `security.login_rate_limit_max` | `AIMEAT_LOGIN_RATE_LIMIT_MAX` | `15` | Login attempts per window |
| `security.password_lockout_attempts` | `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` | `5` | Failures before an account locks; read only when `auth.sign_in_lockout` (`AIMEAT_SIGN_IN_LOCKOUT`) is `on`, and it is `off` by default |
| `security.json_body_limit_mb` | `AIMEAT_JSON_BODY_LIMIT_MB` | `5` | Request body ceiling |
| `features.extended_features_enabled` | `AIMEAT_EXTENDED_FEATURES` | `true` | The platform layer on top of the Core. Files in memory (`/v1/memory/files`) still work with this off, so that people can always read and delete their own |
| `registration.mode` | `AIMEAT_REGISTRATION_MODE` | `open` | Who may create an account: `open`, `oauth`, `invite`, `provisioned` or `closed`. → `docs/organisation-node-sign-in.md` |
| `node.mode` | `AIMEAT_NODE_MODE` | `standard` | What the node is for: `standard`, or `consumer` for a node that sells accounts to people who do not know each other. A mode gives other defaults and nothing else; a setting you set wins. → `docs/it-adoption/18-scope-and-deployment-patterns.md`, and step by step `docs/operations/consumer-node.md` |
| `node.sealed_config_keys` | `AIMEAT_SEALED_CONFIG_KEYS` | empty | Paths this node's host makes read-only |
| `node.update_check` | `AIMEAT_UPDATE_CHECK` | `true` | Ask for a newer AIMEAT when the node starts and once a day, and show operators a notice when there is one. `false`: nobody is asked and nothing is told |
| `node.update_check_node` | `AIMEAT_UPDATE_CHECK_NODE` | `https://aimeat.io` | The AIMEAT server that is asked. Empty: the node reads registry.npmjs.org and unpkg.com itself |
| `node.update_check_report` | `AIMEAT_UPDATE_CHECK_REPORT` | `usage` | What the check tells about this node: `off`, `basic` (how the node is set up) or `usage` (also size classes, the optional features that are on and which tools were used). No level sends names, addresses, identifiers or content |
| `node.update_check_source` | `AIMEAT_UPDATE_CHECK_SOURCE` | empty | A package mirror that is asked in place of the AIMEAT server. A mirror is told nothing |

**The security posture is environment-only.** `AIMEAT_SECURITY_PROFILE` takes `local` or `public`.
When unset, `config.ts` selects `local` for a private base URL or a personal node, and `public`
otherwise. A node whose `AIMEAT_BIND_HOST` is beyond this computer (not `localhost`, `127.x` or
`::1`) always gets `public` when the profile is unset, whatever its base URL says
(`config/private-host.ts`). Private means `localhost`, a name under it, or a literal loopback or
private address; every other name counts as public, and so does a base URL that names no host. Its schema row (`security.profile`) is immutable, so the dashboard shows it and cannot
change it. It decides the settings whose safe value differs between localhost and the open internet:
private-network egress and whether app origin isolation is on when nothing has said. On a public node
it also makes the start log warn about an empty AI provider allowlist; the allowlist itself is empty
by default under both profiles. The same log names a base URL without `http://` or `https://`, and
`AIMEAT_MCP_ENFORCE_SCOPES=false`. `aimeat validate` reports
what the current posture leaves open. → `docs/coding-guidelines/security-development-dna.md`

Operator identity (`operator.*`) has no default on purpose. A node that has not said who runs it
answers 503 on `/v1/privacy` rather than naming somebody else as the data controller.

### Morsels pace use; they are not a price

Since 11 October 2026 every offer, app, tool, action and EXCHANGE offering has two values: an
optional money price (EUR or USD; none means free) and a pacing amount in morsels per use
(`toll_morsels`, at most `extensions.max_debit_per_call` (`AIMEAT_EXT_MAX_DEBIT`), 100 by default). Each use takes the pacing
amount from the user's owner. `morsel_policy.burn_rate` decides the share that burns. A flow that
had an operator share before (`commerce.fee_percent`, `marketplace.tx_fee_percent`) keeps it, and
the provider gets the rest. An older morsel price (`price.morsels`, `priceMorsels`, `base_morsels`
and the like) is refused with `MORSEL_PRICE_REMOVED`.

A user who runs out of morsels gets more from the daily allowance (`POST /v1/wallet/request`) or, when
the operator sets `morsel_policy.pacing_pack_morsels` and `morsel_policy.pacing_pack_price` above 0,
buys a pacing pack with money: a checkout line `{ kind: "pacing-pack", quantity }` paid through a money
handler, sold by the operator's account. `GET /v1/wallet` shows the pack as `pacing_pack`.

### What is no longer configuration

Earlier versions of this appendix described settings for subsystems that have since been removed
from the code. None of these paths exists, and setting the environment variables does nothing:

- `micro_memory.*` and the Tier 0.5 keys in `auth` (`keyed_browse_enabled`, `otk_ttl_seconds`,
  `otk_max_per_session`). Deprecated in RFC v4.0, deleted on 23 August 2026. The routes answer 404
  and the E2E suite asserts it.
- `extended_pricing.*`, `trust_policy.*` and `abuse_prevention.*`. Specified in the v1-era schema,
  never implemented as settings. Trust and pacing exist, with their behaviour in code rather than in
  knobs.
- `boards.public_boards`, the hard-coded list of node-wide boards. Boards were deprecated in v4.0
  and **reinstated on 30 August 2026**; what remains configurable is `boards.public_per_owner_max`.

---

**END OF APPENDIX B**

---
