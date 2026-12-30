# Extension & Cortex Memory Architecture

This document defines the memory namespace model, access patterns, and trust boundaries between extensions, cortex libraries, and apps. The short form of these rules is `.claude/rules/namespaces-memory.md`; where the two differ, the rule file wins.

---

## Three Memory Namespaces

| Namespace | Owner | Example key | Who can write | Who can read |
|-----------|-------|-------------|--------------|-------------|
| **Owner namespace** | Human user (GHII) | `service.i18n.fi`, `service.settings` | The user (via API with auth) | The user (auth required), extensions (via `ctx.memory.getPublic(gaii, key)`, public records only) |
| **Extension namespace** | `ext:{name}` | `ext:prh-yritystietopalvelu/watchlist.items` | Only the extension (via `ctx.memory.set()`) | Anyone, no auth, unless the write passed `{ visibility: 'private' }` |
| **Instance namespace** | `ext:{name}.{instanceId}` | `ext:alerts.user123/config` | Only the extension instance | Anyone, no auth, unless the write passed `{ visibility: 'private' }` |

There is a fourth place data can live and it is not memory at all: the owner's **secrets vault**,
which nothing reads back. See "Secrets: the fourth namespace" below before storing a credential
anywhere in the table above.

An extension that keeps data about ONE person does not keep it in `ext:{name}`: it declares a space of
its own in that person's memory, and the person allows it. See
"Data about one person: `ctx.person`" below.

### Key principle: extensions own their namespace

An extension's `ctx.memory.set(key, value)` writes to `ext:{extensionName}`, with `visibility: 'public'` unless the call passes `{ visibility: 'private' }`. Nobody else can write to this namespace: not the cortex, not the app, not the user directly. Pass `private` on every write that holds somebody's personal data, because an `ext:` namespace is world-readable.

**Code reference:** `extMemoryOwner` in `invokeExtensionAction` (`src/services/extension/invoke.ts`: `ext:${ext.name}`, or `ext:${ext.name}.${instanceId}` on the instance route), which both `POST /v1/ext/...` (`src/routes/extensions/actions.ts`) and `aimeat_extension_invoke` (`src/mcp/extensions.ts`) call. An unattended run sets it the same way in `src/services/extension/system-run.ts`. The memory calls themselves are `buildExtensionCtx` in `src/services/extension/internal/ctx.ts`.

---

## How Each Layer Accesses Data

### Extension (QuickJS WASM sandbox, server-side)

An action script has one `export default async function (ctx, input) { ... }`. Helper functions and constants may sit above it: `transformScript` in `src/services/extension/runtime.ts` rewrites the export in place and keeps them. There is no module loader, so a script cannot `import`.

```
ctx.memory.get(key)             → reads from ext:{name} namespace (own data)
ctx.memory.getVersioned(key)    → { value, version }, the version to swap against, or null
ctx.memory.set(key, value)      → writes to ext:{name} namespace (own data, visibility: public)
ctx.memory.set(key, v, { visibility: 'private' })
                                → same, but getPublic and the public read route return nothing
ctx.memory.set(key, v, { ifVersion })  → compare-and-swap; returns { ok, version }
ctx.memory.search(prefix)       → searches ext:{name} namespace
ctx.memory.delete(key)          → deletes from ext:{name} namespace; the node keeps deleted keys for a
                                  while, up to the namespace's own limits, and past them the oldest
                                  go for good
ctx.memory.getPublic(ns, key)   → reads from ANY namespace (cross-read, public records only)
ctx.fetch(url, opts)            → HTTP to external APIs
ctx.workspace.{index,get,write,writeDoc,publish}
                                → the CALLER's organism workspace, as the caller, through the same
                                  operations aimeat_workspace_read/_write/_publish run; present only
                                  when the manifest declares `workspace: { read, write }` and a real
                                  caller invoked the action (never on a scheduled run, except
                                  appendRows below)
ctx.workspace.{publishRecords,deleteRecords}
                                → a BATCH (up to 1000 / 2000 records) in one host call, through the
                                  operations the batch publish and delete routes run
ctx.workspace.archiveRecords    → archive up to 500 records of one space in one call; the caller
                                  must be the organism's creator or an admin
ctx.workspace.{appendRows,readRows,readRow}
                                → a ROW space that names this extension (manifest `workspace.rows`):
                                  append up to 500 rows, read a page, read one row; appendRows also
                                  works on a schedule and a workflow step
ctx.workspace.{createWorkspace,addSpace}
                                → create a workspace in an organism, add a space to one, as the caller,
                                  through the functions POST /v1/organisms/:id/workspaces and
                                  POST /v1/organisms/:id/workspace/spaces run (manifest
                                  `workspace.structure`; a token needs organism:write; on a call only)
```

The full contract is `ExtensionCtx` in `src/services/extension-record/ctx-contract.ts`.

`ctx.workspace` is the one code path from the sandbox into a namespace that is not `ext:`, and it does not
bypass the namespace rule above: nothing is read or written under the extension's own authority. The caller's
membership, the creator's contributor grant, the caller's scopes (`memory:write` to write or publish,
`memory:purge` to remove records with `deleteRecords`, `organism:read` to read; an owner session
needs none of them), the space's locked schema and the publish gate all apply exactly as they do on
the MCP tools and the REST routes, and every refusal reaches the script as a thrown `CODE: message`.
The service is `src/services/workspace/tool-ops.ts`, the batch included; the sandbox binding is `src/services/extension/internal/workspace.ts`. A batch of records goes through
`publishRecords` in one call: 500 records as `write` + `publish` would be 1000 calls, past the
default ceiling of 500.

`ctx.memory.set` is no second way into an organism. A key of an organism (`organism.<id>.…`) still lands in
the extension's own `ext:` namespace, but the organism's readers find records by key, whoever holds them. So
the node holds such a write to the rule a memory write by the caller is held to: membership, the role in the
workspace, `memory:write`, the archive, the declared space and its schema. A `meta.` record of an organism or
a workspace is refused with `RESERVED_KEY`. A stored value may be nested at most 200 levels deep, here and on
every memory write. The code is `src/services/extension/internal/organism-key.ts` (`refuseMemorySet`).

### Data about one person: `ctx.person`

An extension that keeps something about the person who uses it (their city, their preferences, where
they stopped) keeps it in that person's own memory, where the person sees, exports and deletes it. It
says so in its manifest, with the reason the person reads, and also names there anything else of the
person's it reads:

```yaml
person_data:
  space: { purpose: "Remembers your city between visits" }
  reads:
    - { kind: memory, pattern: "trip.*", purpose: "Reads the trips you plan with it" }
    - { kind: file, pattern: "receipts/**", purpose: "Reads the receipts you ask it to sum up" }
```

```
ctx.person.get(key) / getVersioned(key)      → one record of the own space, or null
ctx.person.set(key, value, { ifVersion })    → write it; { ok, version }, as ctx.memory.set answers
ctx.person.list(prefix) / delete(key)        → the keys of the own space; remove one
ctx.person.read(key)                         → one record of the person's memory a declared pattern covers
ctx.person.readFile(key)                     → one file of the person's a declared pattern covers
ctx.person.status()                          → { allowed, allow_url, areas }; never refused
```

- **The person** is the caller's account on a direct call and the BUYING account in a run started by
  `ctx.buy`. `ctx.person` is `undefined` when the manifest declares nothing, for a visitor, for a person
  registered to an app and for an account of another node.
- **Where the space is.** `ext.space.<extension>.<part>.<key>` in the person's own namespace
  (`alice@node-id`), always `private`. The host writes everything before `<key>`, so a script cannot name
  a key outside its space. A stored name `alice/weather` is written `alice~weather`. `<part>` follows the
  installing account, so another installer of the same name has another space and never reads this one
  (`src/services/extension-record/person-space-key.ts`).
- **Nothing before the permission.** Every call but `status()` throws `PERSON_PERMISSION: ...` with the
  address where the person allows it, until the person, signed in themselves, has done so. An app, an
  agent or the extension cannot. The person may allow a part of what is asked. The permission is bound to
  one install; a new version that declares more asks for the added part only.
- **One extension, one permission.** `weather` and `alice/weather` are two extensions, each with a
  permission and a space of its own. The allow page, the withdrawal and the deletion of a space go by the
  stored name, so none of them reaches the other one.
- **No credential gets more through the extension.** `read` and `readFile` also ask the word the direct
  route asks of the calling app, agent or token (`memory:read`, `storage:read`). The own space does not.
  A purchased run has no credential of the person, so the permission alone decides.
- **Patterns.** `*` is one part and `**` the rest, and both `.` and `/` end a part, so
  `receipts/*` would miss `receipts/coffee.txt` and is refused at install. A pattern that covers
  everything, a key the node acts on or writes itself, a stored credential or an organism's record is
  refused at install (`src/services/extension/person-data-declaration.ts`).
- **The trail.** Each `read` and `readFile` is one row of the person's consent audit, with the extension,
  the action, the key and the time. The Data Wallet shows the last use and how much the space holds.
- **Limits.** `extensions.person_max_keys` and `extensions.person_max_kb` (200 records and 1024 kB of one
  extension about one person by default), inside the person's own memory limits. What the extension deletes
  from the space goes to the person's memory bin, and the same two limits hold there: past them the oldest
  records it deleted are removed for good. A record the person deleted does not count and is not removed.
  `read` and `readFile` take a key of 1 to 2704 characters (`INVALID_KEY`).
- **Withdrawal and uninstall.** A withdrawal stops the next call and deletes nothing. The person deletes
  the space as a separate choice, also after the extension is gone.

The service is `src/services/extension/internal/person-data.ts` (what a call may do) and
`src/services/extension/person-permission.ts` (the permission). `ctx.files.read` of a file that is not
public stays refused in a purchased run.

### Anything you COUNT needs `ifVersion`

A plain `set` is read-increment-write, which is last-write-wins: two calls of the same action can
both read a stock of 1 and both write 0, and nothing anywhere says so. Stock, reservations, a
balance, a claim on a limited thing: all of them need the guard.

```javascript
export default async function (ctx, input) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await ctx.memory.getVersioned('stock');
    if (!read) return { ok: false, reason: 'no stock record' };
    const units = read.value.units;
    if (units < 1) return { ok: false, reason: 'sold out' };
    const wrote = await ctx.memory.set('stock', { units: units - 1 }, { ifVersion: read.version });
    if (wrote.ok) return { ok: true, left: units - 1 };
    // Somebody else got there first. Read again and retry.
  }
  return { ok: false, reason: 'too much contention' };
}
```

`ifVersion: 0` means "only if this key does not exist yet", which is how you create a counter without
two callers each creating their own. A refused write changes nothing and reports the version really
there. Omit `ifVersion` and the write is last-write-wins.

An extension that needs the caller's own data (translations, settings) reads it where it is, in the
caller's namespace:
```javascript
const fi = await ctx.memory.getPublic(ctx.caller.gaii, 'service.i18n.fi');
```

`ctx.caller.gaii` is the caller's resolved identity (`resolveIdentity` in `src/utils/gaii.ts`): a
person's GHII (`alice@node-id`) or an agent's GAII, never the bare account name. `getPublic` returns
only a record whose visibility is `public`.

### Cortex (client-side JS, browser)

A cortex lib is plain browser JavaScript that the node serves as it was installed, with nothing
added (`serveLib` in `src/routes/cortex.ts`). The node injects no helper into it. A cortex reaches
data and extensions through the served `aimeat-data.js` library (`src/static/sdk-libs/data/index.js`),
which the app loads before the cortex together with `aimeat-auth.js`:

```
AIMEAT.data.getPublic('ext:' + extName, key)  → unauthenticated GET /v1/memory/ext%3Aname/key
                                                 resolves to the value, or null when the key is missing
AIMEAT.data.get(key)                          → the signed-in user's own namespace (with the creator
                                                 fallback described under "Translations and settings")
AIMEAT.data.set(key, value)                   → POST /v1/memory in the signed-in user's own namespace,
                                                 private unless opts say { visibility: 'public' }
AIMEAT.data.action(extName, actionId, input)  → POST /v1/ext/{name}/{actionId}; `name/instanceId` for
                                                 one instance. Resolves to the action's `data` and
                                                 THROWS on a refusal, with the node's `code` on the error
```

A cortex may wrap these in private functions of its own, but those are its own code: nothing on
the node defines or provides `callExt`, `readExtMemory`, `readOwnerMemory` or `writeOwnerMemory`.
The bundled cortexes call `AIMEAT.data` directly (for example `public/cortex-bundled/aimeat-flow.js`).

For a route the data library does not cover, a cortex uses the signed-in session's own fetch:
`AIMEAT.auth.getSession().fetch(path, opts)` (`src/static/sdk-libs/_core/session.js`). It adds the
token and resolves to the parsed envelope; see mistake 4 below.

### App (client-side JS, browser)

Apps call cortex public methods ONLY. They NEVER call:
- `AIMEAT.data.action()` or `/v1/ext/...` directly (extension actions are the cortex's job)
- `AIMEAT.data.getPublic('ext:…')` or `/v1/memory/ext:name/...` directly (extension data is read
  through the cortex)

```javascript
// App uses cortex public API:
const result = await AIMEAT.myLib.searchCompanies('Example Oy');
const company = await AIMEAT.myLib.getCompany('1234567-8');
const tr = await AIMEAT.myLib.getTranslations('fi');
```

---

## Data Flow Diagram

```
┌─────────────────────────────────────────────────────────┐
│  APP (browser)                                          │
│  Uses: AIMEAT.myLib.method()                            │
│  NEVER: data.action, /v1/ext/, /v1/memory/ext:         │
└──────────────────────┬──────────────────────────────────┘
                       │ calls public methods
┌──────────────────────▼──────────────────────────────────┐
│  CORTEX (browser IIFE)                                  │
│  Reads ext data:   AIMEAT.data.getPublic('ext:name', k) │
│  Reads user data:  AIMEAT.data.get(key)                 │
│  Writes user data: AIMEAT.data.set(key, value)          │
│  Calls extension:  AIMEAT.data.action(name, action, in) │
└──────────────────────┬──────────────────────────────────┘
                       │ HTTP calls
┌──────────────────────▼──────────────────────────────────┐
│  EXTENSION (QuickJS-WASM sandbox, server-side)          │
│  Owns: ext:{name} namespace (read/write)                │
│  Reads: owner namespace via getPublic(gaii, key)        │
│  Fetches: external APIs via ctx.fetch()                 │
│  DECIDES: what to store, how to structure, what to      │
│           return; cortex trusts the contract            │
└─────────────────────────────────────────────────────────┘
```

---

## Trust Boundaries

1. **Extension is sovereign over its namespace.** It decides what to store, what format, what keys. No one else modifies ext:{name} data.

2. **Cortex trusts extension's API contract.** When cortex calls `AIMEAT.data.action('prh', 'searchCompanies', { query })`, it trusts the extension returns `{companies, totalResults}` or an error. Cortex handles errors and does not second-guess the extension's data structure.

3. **App trusts cortex's public API.** The app never bypasses cortex to call extensions or read memory directly.

4. **Public reads are unauthenticated.** `GET /v1/memory/ext%3Aname/key` requires no JWT: anyone can read a public ext:{name} record. This is by design. A record written with `{ visibility: 'private' }` is not served on this route.

5. **User data requires authentication.** `GET /v1/memory/key` (owner namespace) requires a valid JWT.

6. **A credential is in neither namespace, and the script never holds it.** The owner's secrets
   vault (`/v1/secrets`, table `Secret`) is the fourth place data can live here, and the only one
   nothing reads back: not the owner, not an export, not a tool. An extension asks for a secret by
   writing `{{secret:NAME}}` in an outbound HEADER VALUE, and `ctx.fetch` substitutes it after the
   script has passed the request on. So the script can SEND a credential and cannot LEARN
   one, which is what makes it safe for an AI to write the script and a stranger to open the page it
   renders.

---

## Secrets: the fourth namespace

| Where | Who writes | Who reads |
|-------|-----------|-----------|
| **The owner's vault** (`/v1/secrets`) | the owner, or an agent or app holding `secrets:manage` | **nobody**; only `ctx.fetch`, into a header, on the way out |

```javascript
// In an extension action. The value is not here, and cannot be got here.
const res = await ctx.fetch('https://api.example.com/v1/prices', {
  headers: { Authorization: 'Bearer {{secret:PRICES_KEY}}' },
});
```

Six rules, and each one closes a way the value could leak back:

- **Header values only.** A placeholder in the URL, the body, or a header NAME is left exactly as it
  arrived. Substituting into any of those would put the value where the script or the far end can
  read it back as data. The request goes over https, or over http only to a loopback host of the
  node's machine (`SECRET_HTTPS` otherwise), and `ctx.fetch` removes an inserted value from the answer
  before the script reads it (`src/services/extension/internal/ctx.ts`).
- **The CALLER's vault, then the installer's shared secret, then the extension's own `secrets` config,
  then a refusal.** The installer's shared secret is a secret of the installer's own vault that the
  installer named for this extension (`shared_vault_secrets`, set in person or with
  `secrets:manage`; `src/services/extension/shared-vault-secrets.ts`): it serves every caller who
  holds no secret of that name, and only toward the host it is already bound to, so one company key
  needs no copy in anyone else's vault and is never typed into a chat. The vault is per
  owner GHII, so the owner at a screen, their agent and their granted app all reach one vault; a
  `secrets` field in the manifest is the operator's shared fallback for a key everyone on the node
  should be able to use, and the person's own entry always wins. A name in neither refuses with
  `SECRET_UNKNOWN`, names the secret and the header, and sends nothing. The caller's vault serves
  every extension the caller runs, another account's included: a shared extension serves each user
  with that user's own key (bring your own key), and it holds nobody else's. The shared `secrets`
  field is never the answer for a multi-user service, because it would make the installer hold
  everyone's keys.
- **A secret goes only where its owner allowed.** A secret with a bound host goes through any
  extension to that host and no other (`SECRET_HOST` for anything else). A secret with no host is
  never bound through an extension another account installed, whoever calls: the script that chose
  the address is someone else's, so the call is refused with `SECRET_HOST`, naming the extension, its
  installer and the host, and the owner allows it by setting the secret's address (secaudit 2026-10,
  v58 as Jouni amended it on 2026-10-21; `src/services/extension/internal/secret-authority.ts`).
- **Through the caller's own account's extension, a secret with no host is bound on first use.** A
  first use to a host the manifest declares for that secret in `uses_secrets: [{ name, hosts, why }]`
  binds whoever calls (the owner's app, their chat agent, a schedule) when the code's writer is
  trusted: the owner, an app grant of theirs, an agent holding `secrets:manage`, or a record from
  before writers were recorded (`src/services/extension-record/secret-uses.ts`). Otherwise only a principal
  that may create the secret makes that use: the owner in person or a `secrets:manage` holder; in
  an unattended run, the principal that wrote the extension's code (ruling 6, 2026-10-20).
  living-hooks counts as the caller's own here: a host on the operator's node-wide allowlist binds
  by itself, and a host only on the caller's own list (which an app granted memory:write can change)
  asks once per secret and host. An own-account extension whose code was installed before these
  rules keeps the old first use, binding to the host its script names whoever calls, until its code
  is written again (`src/services/extension/first-use-keep.ts`; Jouni, 2026-10-21).
- **A value from the shared `secrets` field gets its first host from whoever set it.** Its first
  host then serves every account, so the first use binds by itself only toward a host on the
  extension's `allow_hosts`, a host the extension declares for that secret, or when the map's setter
  makes the call: any principal of an operator's own account (the operator's session, agents and
  unattended runs) for a node-provided extension such as living-hooks, any call of the installing
  account for an account's own extension. A visitor from another node and an anonymous principal
  never do. Any other first use sends nothing,
  is refused with `SECRET_HOST`, and tells every operator (and an installing account) once per
  secret and host; the operator approves by adding the host to `allow_hosts`
  (`PATCH /v1/extensions/:name/config` or `aimeat_extension_config_set`), and the same use then
  works for every account (`src/services/extension/internal/shared-secret-ask.ts`; secaudit2026oct22, Jouni, 2026-10-24).
- **Every refused first use asks the owner.** It files a question on the secret, rings the bell
  with an Allow button, and names `/v1/secret-allow?secret=&extension=&host=` in the `SECRET_HOST`
  text. The owner, signed in, allows that extension (installed by that account) to send that secret
  to that host; the approval is kept on the secret, binds nothing, and is withdrawn on the Access
  page (`src/services/secret/approvals.ts`, 2026-10-21).
- **Never resolve a secret inside a script.** A script that resolves its own secret HOLDS it, in a
  variable, for the length of the call, and every extension wanting the same thing would have to
  write the same code and get it right. What a script still decides is which headers may leave at
  all, which is the extension's own business.

`usedBy` on each secret records which extensions resolved it and when, because a secret is named
inside a document, a config or a workflow and the vault can see none of those. It is the only answer
this node has to "what breaks if I delete this".

Full reference: `src/services/secret/vault.ts` (the one implementation), `src/routes/secrets.ts`
(the routes: list, set, change, delete, and the four approval routes), `src/services/extension/internal/ctx.ts` (the resolution point).

---

## Translations and settings are user data

Translations and settings belong to the user and live in the user's own namespace. A cortex reads
them with `AIMEAT.data.get(key)`, never from an `ext:` namespace:

```javascript
// In a cortex lib:
const fi = await AIMEAT.data.get('service.i18n.fi');
const settings = await AIMEAT.data.get('service.settings');
```

Do not copy them into `ext:{name}` from an extension's init action. A copy makes the user's own data
world-readable, goes stale the moment the user edits the original, and puts a second source of truth
in a namespace the user cannot write.

Where the records come from:

- **A cortex `seed-data` component** writes its entries at activation as `public` records in the
  activating principal's namespace (`activateExtension` in `src/services/cortex/activation.ts`), also
  when the cortex is private. Deactivation keeps them; uninstall removes them. On a node whose
  operator has turned on `cortex.private_parts` (off by default; `src/services/cortex/parts.ts`), a
  private cortex writes records that only the installer's account reads, and uninstall leaves one the
  account has changed. An app whose visitors read the seed data therefore sets
  `metadata.visibility: public` in its cortex, which works on both kinds of node. A cortex installed
  while the setting was off keeps its records public until its account sets the visibility.
- **The user, or their agent,** writes them like any other memory record.

`AIMEAT.data.get` (`src/static/sdk-libs/data/index.js`) reads the signed-in user's own namespace
first. When that value is empty and the call names no `agent` or `ownerScope`, it falls back to a
public read from the app creator's namespace (the `aimeat-creator` meta tag, or the owner in the
`/v1/apps/{owner}/` path). That fallback is how a visitor to someone else's app sees the creator's
default translations.

The bundled `aimeat-i18n` cortex (`public/cortex-bundled/aimeat-i18n.js`) follows this pattern:
with `keyBase: 'myapp.i18n'` it reads `myapp.i18n.en` and `myapp.i18n.fi` through `AIMEAT.data.get`.
Use it rather than writing your own loader.

An extension that needs the same values reads them from the caller's namespace with
`ctx.memory.getPublic(ctx.caller.gaii, key)` (see above), each time it needs them.

---

## Common Mistakes

The app-builder registry `src/data/appdev-pitfalls.ts` holds the same traps for agents that build
apps (`three-namespaces`, `callext-path`, `session-fetch-parsed`, `cortex-register-reactivate`,
`ext-manifest-strict`).

### 1. Wrong API path for an extension action
```javascript
const session = AIMEAT.auth.getSession();
// WRONG: POST on this path answers 404. It exists only for GET and PATCH of the action's script.
session.fetch('/v1/extensions/' + name + '/actions/' + action, ...)

// CORRECT: the data library builds the path, and sends the session when someone is signed in:
const result = await AIMEAT.data.action(name, action, input);
// An instance:
const result2 = await AIMEAT.data.action(name + '/' + instanceId, action, input);
// The path it calls: POST /v1/ext/{name}/{actionId}, or /v1/ext/{name}/{instanceId}/{actionId}
```

### 2. Using raw fetch instead of AIMEAT.data
```javascript
// WRONG: manual URL construction, no error handling:
const resp = await fetch('/v1/memory/ext%3Aname/' + key);

// CORRECT: uses AIMEAT library:
const value = await AIMEAT.data.getPublic('ext:name', key);
```

### 3. Cortex registration API format
```javascript
// WRONG: single lib object:
{ manifest: yaml, lib: { filename: 'foo.js', code: jsCode } }

// CORRECT: libs dict:
{ manifest: yaml, libs: { 'foo.js': jsCode } }
```

The install is refused, naming the file, when a lib component has no bytes under `libs`
(`libsWithoutContent` in `src/services/cortex/lifecycle.ts`).

### 4. session.fetch returns the parsed envelope
`session` here is `AIMEAT.auth.getSession()`; there is no global `session`. `AIMEAT.data.action`
is different: it resolves to the action's `data` and throws on a refusal.
```javascript
const session = AIMEAT.auth.getSession();
// WRONG: double-parsing:
const resp = await session.fetch(url, opts);
const json = await resp.json(); // CRASHES: resp is already parsed

// CORRECT: a refusal is a value, not a thrown error:
const resp = await session.fetch(url, opts);
if (!resp.ok) { showError(resp.error.message); return; }
const data = resp.data;
```

### 5. Flat vs nested translation keys
A translation record may hold flat keys (`"tab.search": "Haku"`) or nested ones
(`{ tab: { search: "Haku" } }`). A `t()` lookup must check the flat key first, then try the nested
path. `AIMEAT.i18n.t` in the bundled `aimeat-i18n` cortex already does this:
```javascript
function t(key, translations) {
  if (!key || !translations) return key || '';
  if (translations[key] != null) return translations[key]; // flat
  // ... then try nested dot-path traversal
}
```

### 6. Activating an active cortex does nothing
Activating a cortex that is already active returns `alreadyActive: true` and does not run
activation again (`activateCortex` in `src/services/cortex/lifecycle.ts`). To ship new code, send
the new manifest and libs to:
```
PUT /v1/cortex/{name}
```
It replaces the cortex in place, without a gap where the lib is missing, and re-runs activation for
an active cortex (`upsertCortex` in `src/services/cortex/upsert.ts`). Over MCP, the same redeploy is
`aimeat_cortex_install` with `update: true`. Deactivate then activate is not needed.

---

## Code References

| File and symbol | What it does |
|------|-------------|
| `src/services/extension/invoke.ts` (`invokeExtensionAction`, `extMemoryOwner`) | Sets the extension's namespace, `ext:${ext.name}` or `ext:${ext.name}.${instanceId}`, for `POST /v1/ext/...` and `aimeat_extension_invoke` alike |
| `src/services/extension/system-run.ts` (`extMemoryOwner`) | The same for an unattended run (schedule, workflow step) |
| `src/routes/extensions/actions.ts` (`runAction`) | Passes `callerOf(req, …).principal` as `caller.gaii`, the value the script sees as `ctx.caller.gaii` |
| `src/services/extension/internal/ctx.ts` (`buildExtensionCtx`) | `ctx.memory.get/set/search/delete/getPublic` and `ctx.fetch` |
| `src/services/extension/internal/person-data.ts` (`attachExtensionPerson`) | `ctx.person`: the extension's space in a person's memory, and the reads the person allowed |
| `src/services/extension-record/ctx-contract.ts` (`ExtensionCtx`) | The context contract a script is written against |
| `src/services/extension/runtime.ts` (`transformScript`) | How an action script's `export default` is loaded |
| `src/routes/memory/public-read.ts` (`registerPublicReadRoute`) | Public memory read route `GET /v1/memory/:gaii/:key` (no auth) |
| `src/static/sdk-libs/data/index.js` (`get`, `getPublic`) | `AIMEAT.data.get()` with its creator fallback, and `AIMEAT.data.getPublic()` |
| `src/services/cortex/lifecycle.ts` (`installCortex`, `activateCortex`) | Cortex install (expects the `libs` dict) and activate (no-op when already active) |
| `src/services/cortex/upsert.ts` (`upsertCortex`) | `PUT /v1/cortex/:name`: redeploy in place, re-run activation |
| `src/services/cortex/activation.ts` (`activateExtension`) | What an activation writes, `seed-data` included |
