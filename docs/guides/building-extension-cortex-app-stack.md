# Building a complete Extension + Cortex + App stack on AIMEAT

> **Audience:** App developers (human or AI) building agent-extending tools
> on AIMEAT nodes. Assumes you've read [Extension & Cortex Memory Architecture](../coding-guidelines/extension-memory-architecture.md).
>
> **What you'll build:** A four-layer stack where agents produce data into
> shared memory, an extension exposes server-side actions and external
> integrations, a cortex library wraps memory + extension into a clean API,
> and an HTML5+CSS app gives the user (and agents) a place to see and
> manipulate that data.
>
> **Why it exists:** The four layers each have different powers and trust
> boundaries. Doing the wrong work in the wrong layer is the most common
> way these stacks fail. This guide names the layers, shows the data flow,
> and lists every gotcha we've hit.
>
> **Deciding what to put where (esp. to protect it):** if your goal is to keep
> valuable logic or data out of copyable client code, start with
> [Protecting your work: move business logic into an extension](protecting-your-work-with-extensions.md),
> then come back here for the mechanics.

---

## 1. The four layers, one paragraph each

**Extension** runs in a server-side WASM sandbox. It owns the `ext:{name}`
memory namespace (no one else writes there). It can fetch external APIs,
run scheduled jobs, and read other namespaces via `ctx.memory.getPublic()`.
It is the only layer trusted to call out to the internet. It does not act
on the node in the caller's name: `ctx.fetch` sends no session, and there
is no `ctx.api` or `ctx.task`. Work for an agent is passed on by the
cortex, in the person's own session (§5.2).

**Cortex lib** is a browser IIFE installed on the node and loaded by an
app with a script tag. It runs in the user's authenticated browser
session, through the served `aimeat-data.js` library: it reads extension
memory with `AIMEAT.data.getPublic('ext:<name>', key)` (public,
unauthenticated), reads and writes owner memory with `AIMEAT.data.get` and
`AIMEAT.data.set` (authenticated), and calls extension actions with
`AIMEAT.data.action(name, actionId, input)`. It exports a clean public API
as `AIMEAT.{libname}.method(...)`. The cortex is where reusable business
logic lives, and multiple apps can share it.

**Cortex appdomain** is just a special-purpose cortex lib that composes
multiple data + feature cortex libs into one façade for a specific
application. Mechanically it's a regular cortex lib that calls the
`AIMEAT.*` objects of other cortex libs the app loaded before it, and
attaches their composed API. A lib file cannot `import`. Skip it for simple
apps; use it when you have several feature cortexes that share auth, i18n,
settings.

**App** is plain HTML5 + CSS + JS loaded inline from
`/v1/apps/<gaii>/<filename>?mode=inline`. It is allowed to call cortex
public methods only: never extensions directly, never raw memory routes.
Its job is presentation, navigation, layout, responsive behavior. All
data and logic are one layer down.

---

## 2. Picture: who can call whom

```
┌──────────────────────────────────────────────────────────────────┐
│  APP  (HTML/CSS/JS, runs in browser)                              │
│  Allowed: AIMEAT.{cortex-lib}.method()                            │
│  Allowed: AIMEAT.auth, AIMEAT.data, AIMEAT.storage, AIMEAT.ai     │
│  Forbidden: AIMEAT.data.action, /v1/ext/, /v1/memory/ext:         │
└──────────────────────┬───────────────────────────────────────────┘
                       │ method calls (JS, in-page)
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│  APPDOMAIN CORTEX  (browser IIFE, optional)                       │
│  Composes feature cortex libs into one API                        │
│  Adds auth + i18n + settings initialization                       │
└──────────────────────┬───────────────────────────────────────────┘
                       │ method calls (JS, in-page)
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│  FEATURE / DATA CORTEX LIBS  (browser IIFE)                       │
│  AIMEAT.data.getPublic('ext:name', k) → GET /v1/memory/ext:name/k │
│  AIMEAT.data.get(key)       → GET /v1/memory/key (auth required)  │
│  AIMEAT.data.set(key, v)    → POST /v1/memory (auth required)     │
│  AIMEAT.data.action(n, a, i) → POST /v1/ext/n/a (session if any)  │
│  AIMEAT.ai.complete(...)    → POST /v1/ai/complete                │
└──────────────────────┬───────────────────────────────────────────┘
                       │ HTTP
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│  EXTENSION  (QuickJS WASM, server-side)                           │
│  ctx.memory.get/set(key)   → owns ext:{name} namespace            │
│  ctx.memory.getPublic(ns, key) → cross-read any public namespace  │
│  ctx.fetch(url, opts)      → external HTTP                        │
│  ctx.workspace.*           → the caller's organism workspace      │
│  ctx.notify(message, opts) → a notification to a person           │
│  ctx.consent.check(gaii, purpose) → is that consent in place      │
└──────────────────────┬───────────────────────────────────────────┘
                       │ persists to
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│  AIMEAT NODE STORAGE                                              │
│  Memory (PostgreSQL or SQLite): key-value with visibility flag    │
│  Storage (file blobs)                                             │
│  Agents (registered AI identities with GAII)                      │
└──────────────────────────────────────────────────────────────────┘
                       ▲
                       │ same HTTP API
┌──────────────────────┴───────────────────────────────────────────┐
│  AGENTS  (Claude / GPT / etc. with this user's GAII)              │
│  Can call any /v1/ route their scopes allow                       │
│  Typically: read memory, write memory, call extensions,           │
│  complete tasks assigned to them                                  │
└──────────────────────────────────────────────────────────────────┘
```

The agent is **just another HTTP client** with a GAII JWT. It uses the
same routes the cortex uses, just with a different identity. Every
extension action and memory read/write you expose is callable by agents
out of the box.

---

## 3. Designing the data first

Before touching code, decide three things:

### 3.1 The memory key map

Pick a namespace prefix that's unique to your app (e.g., `mytool.`). List
every key your stack will read or write:

| Key | Owner | Visibility | Producer | Consumer |
|-----|-------|-----------|----------|----------|
| `ext:mytool/items` | extension | public | extension `addItem` action | cortex `listItems()` |
| `ext:mytool/cache.{id}` | extension | public | extension scheduled job | cortex `getDetail(id)` |
| `mytool.preferences` | owner | private | app (via cortex `savePrefs`) | cortex `getPrefs()` |
| `mytool.notes` | owner | private | agent (direct API or cortex) | app reads via cortex |

**Rules of thumb:**
- **Shared, structured, agent-generated data → extension namespace** so
  cortex can read it without auth and you don't need to send the user's
  JWT into background jobs.
- **User-personal preferences → owner namespace** so they're private and
  travel with the user across apps.
- **What the extension itself keeps about one person → `ctx.person`**, never
  `ext:{name}`. The manifest declares it under `person_data`, and the person
  allows it before anything is read or stored
  ([how it works](../coding-guidelines/extension-memory-architecture.md)).
- **Anything an agent produces that the app should display → owner
  namespace** (agent has the user's GAII and writes to owner ns
  naturally) unless the data must be shared cross-user.

### 3.2 The action map

List every operation. Each is either:
- A **memory read** (cortex does it directly, no extension needed)
- A **memory write** with simple validation (cortex does it)
- An **extension action** (needed if: external API call, complex
  validation, scheduling, cross-namespace cleanup, or hidden secrets)

| Operation | Implementer | Why |
|-----------|------------|-----|
| `listItems()` | cortex | pure memory read from `ext:mytool/items` |
| `getDetail(id)` | cortex with extension fallback | memory hit if cached, extension fetches from external API on miss |
| `addItem(payload)` | extension | needs to validate against external service before storing |
| `assignToAgent(itemId, agentName)` | cortex | creates the agent's task with `POST /v1/agents/{name}/tasks`, in the person's own session |
| `setPrefs(json)` | cortex | writes owner namespace, no validation needed |

### 3.3 The agent contact surface

Decide which extension actions are **safe for agents to call directly**.
Most should be: if an agent has the user's GAII, it's the user. The
exceptions:

- Actions that **spend money** (AI calls, external API calls with cost)
  should require explicit owner approval or a scope check
- Actions that **change irreversible state** (delete, publish, share)
  should check who is calling. The node runs every action for any signed-in
  caller, so the script decides: `ctx.caller.roles` tells an owner from an
  agent, and `ctx.caller.scopes` lists the permission words an agent's or
  app's credential holds (an owner session holds none, because owners
  bypass scopes). Throw when the caller may not do it.
- **Read** actions are almost always fine for agents

The agent surface is just your normal extension API; you decide which
parts are public.

---

## 4. Building the extension

### 4.1 Manifest (`manifest.yaml`)

The server validates this shape strictly (`buildExtensionRecordFromManifest` in
`src/services/extension/manifest.ts`): the identity fields live under a `metadata:`
block (`name`, `version`, `description` and `author` are all required), and **every
action requires `id`, `method`, `path`, AND `script`**. An action missing
`method`/`path` fails the whole install with `INVALID_MANIFEST`. The full manifest
reference is the node's own build guide, `GET /v1/prompts/build-extension`.

```yaml
metadata:
  name: mytool
  version: 0.1.0
  description: Whatever your tool does
  author: yourhandle
capabilities: [network]          # ctx.fetch throws CAPABILITY_NOT_DECLARED without it
network:
  hosts: [api.example.com]       # ctx.fetch reaches only these hosts
actions:
  - id: addItem
    method: POST
    path: /addItem
    script: scripts/actions/add-item.js
    description: Validate and store a new item
  - id: getDetail
    method: POST
    path: /getDetail
    script: scripts/actions/get-detail.js
    description: Fetch item detail, cache it
  - id: setup
    method: POST
    path: /setup
    script: scripts/actions/setup.js
    description: Create the empty collections the cortex reads
  - id: refreshAll
    method: POST
    path: /refreshAll
    script: scripts/actions/refresh-all.js
    description: Refresh every cached item from the outside API
schedules:
  - id: firstRun
    cron: "@activate"            # runs once, each time the extension is activated
    action: setup
  - id: refreshAll
    cron: "0 */6 * * *"          # every 6 hours
    action: refreshAll
```

An action id has no special meaning. What runs at activation is a schedule
whose `cron` is `@activate`, and a schedule names the `action` it runs.

### 4.2 First-run action

Creates the empty collections the cortex reads, so a read never meets a
missing key. It copies nothing from the person's own memory: translations
and settings are the person's data, and the cortex reads them where they
are, with `AIMEAT.data.get('mytool.i18n.fi')` (§5.2).

```javascript
// scripts/actions/setup.js
export default async function(ctx, input) {
  if (!(await ctx.memory.get('items'))) await ctx.memory.set('items', []);
  return { ok: true };
}
```

**What the sandbox gives a script.** One `export default` function per
file, and any helpers you declare above it: the node keeps top-level
`const` and `function` declarations (since 2026-07-18). There is no DOM,
no Node built-ins and no network except `ctx.fetch`. On a schedule a
normal return counts as success whatever it contains, so a failed
precondition must `throw`.

### 4.3 Giving work to an agent

An extension cannot create an agent's task. The sandbox has no `ctx.task`
and no `ctx.api`, and `ctx.fetch` sends no session, so a script cannot
call the node's routes in the caller's name. The task is created one layer
up, by the cortex, with the person's own session: `POST /v1/agents/{name}/tasks`
(§5.2, `assignToAgent`). The route looks the name up among the caller's own
agents, so nobody can hand work to someone else's agent this way.

When the extension itself must leave work for an agent, it writes a record
the agent already watches: with `workspace: { read: true, write: true }` in
the manifest, `ctx.workspace.write(...)` writes into the caller's organism
workspace as the caller, and an agent subscribed to that workspace is woken
by the `workspace.record` event (skill `aimeat-workspace-contracts`).

`ctx.notify(message, opts)` is for telling a person something: it sends a
notification to the caller's owner, or to another owner who has consented.
It is not a live-update channel for apps (§7).

### 4.4 Scheduled job that refreshes data

```javascript
// scripts/actions/refresh-all.js
export default async function(ctx, input) {
  const items = (await ctx.memory.get('items')) || [];
  let refreshed = 0;
  for (const item of items) {
    try {
      // ctx.fetch answers { status, ok, text, headers }; text is the body as a string.
      const res = await ctx.fetch(`https://api.example.com/items/${item.id}`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      await ctx.memory.set(`cache.${item.id}`, JSON.parse(res.text));
      refreshed++;
    } catch (e) {
      ctx.log.warn('Failed to refresh an item', { id: item.id, error: e.message });
    }
  }
  await ctx.memory.set('lastRefresh', { at: ctx.now(), count: refreshed });
  return { refreshed };
}
```

A run has 500 host calls and 5 seconds by default, so a long list is
refreshed in batches. Keep one key per period rather than one key per item
when the list grows: the namespace holds 1000 keys by default.

### 4.5 Install + activate

Via MCP: `aimeat_extension_install` (inline `manifest` + `scripts` map, or omit both
to get an `upload_url` for a ZIP with `manifest.yaml` at root + `scripts/`), then
`aimeat_extension_activate`.

Via REST the body is **JSON** (`{manifest, scripts}`: manifest is the YAML *string*,
scripts maps each path referenced in the manifest to its source), not a multipart file:

```bash
# First install (409 when you already have one of that name; a name another account
# holds is installed as <your account>/mytool, and the answer's `warnings` says so):
curl -X POST https://node/v1/extensions \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"manifest": "<manifest.yaml contents>", "scripts": {"scripts/actions/add-item.js": "<source>"}}'

# Redeploy: idempotent upsert; replaces manifest + scripts in place, keeps the
# ext:{name} memory and instances, re-runs @activate jobs when active:
curl -X PUT https://node/v1/extensions/mytool \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"manifest": "...", "scripts": {...}}'

# Activate (extensions install inactive; this registers the schedules and runs
# the @activate ones):
curl -X POST https://node/v1/extensions/mytool/activate -H "Authorization: Bearer $JWT"
```

---

## 5. Building the cortex lib

### 5.1 Spec (`manifest.yaml` for cortex)

The cortex manifest is k8s-style and strictly validated (`parseCortexManifest` in
`src/services/cortex-record/manifest.ts`): `apiVersion` must be exactly
`cortex.aimeat.org/v1`, `kind` must be `Extension`, `metadata.name` AND
`metadata.namespace` are required, and libs are declared as `spec.components`
entries of `type: lib`. `exports` + `api_surface` feed the capability aggregator;
leave them empty and agents can't discover the lib.

```yaml
apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: mytool
  namespace: mytool
  description: Browser API for mytool
  author: yourhandle
spec:
  version: 1.0.0
  components:
    - type: lib
      name: mytool
      filename: mytool.js
      exports:
        - listItems
        - getDetail
        - addItem
      api_surface: "AIMEAT.mytool: listItems(); getDetail(id); addItem(payload)"
```

### 5.2 The lib itself (`libs/mytool.js`)

Cortex libs are IIFEs that attach to `window.AIMEAT.{name}`. The node
serves the file exactly as it was installed (`serveLib` in
`src/routes/cortex.ts`): there is no cortex runtime, no wrapper and no
injected helper. The install only warns when a lib contains `eval()`,
`new Function()`, `document.cookie` or a `fetch()` to an outside address
(`UNSAFE_PATTERNS` in `src/services/cortex-record/manifest.ts`).

Everything a cortex needs comes from the served `aimeat-data.js` library,
which the app loads before the cortex together with `aimeat-auth.js`:

| Call | What it does |
|------|-------------|
| `AIMEAT.data.getPublic('ext:<name>', key)` | Reads an extension's public record, no sign-in needed; resolves to the value or `null` |
| `AIMEAT.data.get(key)` / `AIMEAT.data.set(key, value)` | Reads and writes the signed-in person's own namespace (`set` writes private unless `{ visibility: 'public' }`) |
| `AIMEAT.data.action(name, actionId, input)` | Runs `POST /v1/ext/{name}/{actionId}` with the session when someone is signed in; resolves to the action's `data` and throws on a refusal, with the node's `code` on the error |
| `AIMEAT.auth.getSession().fetch(path, opts)` | Any other node route in the person's session; resolves to the parsed envelope (`{ ok, data, error }`) and does not throw on a refusal |

```javascript
// libs/mytool.js
(function (A) {
  'use strict';

  // The signed-in session, for the routes AIMEAT.data does not cover.
  function session() {
    const s = A.auth.getSession();
    if (!s) throw new Error('Sign in first.');
    return s;
  }

  // ─── Public API ───
  const mytool = {
    // Pure memory read: fast, no auth needed
    async listItems() {
      return (await A.data.getPublic('ext:mytool', 'items')) || [];
    },

    // Read with extension fallback for cache miss
    async getDetail(id) {
      const cached = await A.data.getPublic('ext:mytool', `cache.${id}`);
      if (cached) return cached;
      return A.data.action('mytool', 'getDetail', { id });
    },

    // Write goes through the extension for validation. action() throws on a refusal.
    async addItem(payload) {
      return A.data.action('mytool', 'addItem', payload);
    },

    // List the caller's agents, for the "assign to agent" picker. GET /v1/agents answers { agents }.
    async listMyAgents() {
      const resp = await session().fetch('/v1/agents');
      if (!resp.ok) throw new Error(resp.error?.message || 'Could not list the agents');
      return resp.data.agents || [];
    },

    // Dispatch work to one of the caller's agents. The cortex runs in the person's
    // session, so it creates the task itself; an extension cannot (§4.3). A task has no
    // free-form context field: say what to do and where the data is in `description`
    // (at most 10 000 characters); owner-namespace keys can also go in
    // `resources.memory_keys`.
    async assignToAgent(itemId, agentName, instructions) {
      const item = ((await A.data.getPublic('ext:mytool', 'items')) || []).find(i => i.id === itemId);
      if (!item) throw new Error('Item not found');
      const resp = await session().fetch(`/v1/agents/${encodeURIComponent(agentName)}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: 'Process item: ' + (item.title || item.id),
          description: (instructions || 'Process this item.')
            + '\nThe item is id ' + item.id + ' in the public record items of ext:mytool.'
            + '\nWrite your notes to mytool.notes.' + item.id + '.',
        }),
      });
      if (!resp.ok) throw new Error(resp.error?.message || 'Could not create the task');
      return resp.data;   // 201 answers { task, start }
    },

    // Owner-private prefs: pure memory write
    async getPrefs() {
      return (await A.data.get('mytool.preferences')) || {};
    },
    async setPrefs(prefs) {
      await A.data.set('mytool.preferences', prefs);
    },

    // Translations are the person's data, read where they are (owner namespace);
    // never copied into ext:mytool.
    async getTranslations(lang) {
      return (await A.data.get(`mytool.i18n.${lang}`)) || {};
    },
  };

  A.mytool = mytool;
})(window.AIMEAT = window.AIMEAT || {});
```

### 5.3 Install + activate

Via MCP: `aimeat_cortex_install` (inline `manifest` + `libs` map, or upload-mode ZIP
with `manifest.yaml` at root + `libs/`), then `aimeat_cortex_activate`. To ship new
code for a cortex you already installed, call `aimeat_cortex_install` again with
`update: true` (inline manifest), which goes through `PUT /v1/cortex/{name}`; the answer's
`lib_urls` names each lib's served address.

Via REST the body is **JSON**: `{manifest, libs}` where `libs` maps filename → source
(the `libs` DICT format, not a `lib` object; see Common Mistakes §3 in the memory architecture guide):

```bash
# First install (409 CONFLICT when you already have one of that name; a name another
# account holds is installed as <your account>/mytool, and the answer says so):
curl -X POST https://node/v1/cortex \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"manifest": "<manifest.yaml contents>", "libs": {"mytool.js": "<source>"}}'

# Update in place. The PUT swaps the lib files and, for an active cortex,
# runs init again, so the new code is live when it answers (§5.4):
curl -X PUT https://node/v1/cortex/mytool \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"manifest": "...", "libs": {...}}'
```

Apps load it with `<script src="/v1/cortex/mytool/libs/mytool.js"></script>`.

### 5.4 Deploying new cortex code

Update the installed cortex in place: `PUT /v1/cortex/<name>`, or
`aimeat_cortex_install` with `update: true` and the manifest inline. The
node swaps the lib files while it keeps
serving them, and for an active cortex it runs init again. The answer says
`updated`, with `reinitialized` true when init ran. Identical files answer
`unchanged`. An update never uses a quota slot
(`src/services/cortex/upsert.ts`).

Re-activating an already-active cortex does NOT load new code: activate
alone skips init. A deactivate and an activate after a PUT is not
necessary.

---

## 6. Building the app

### 6.1 Minimal HTML skeleton

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- The default app grant is memory and storage only. This tag replaces it, so it names every
       scope the app uses: extension calls (ext:invoke), the agent list and creating tasks. -->
  <meta name="aimeat-scopes" content="memory:read memory:write ext:invoke agent:read task:write">
  <title>MyTool</title>
  <style>
    /* Single self-contained stylesheet. Avoid CDN frameworks; they often
       fail under the AIMEAT app CSP. */
    body { font-family: system-ui; margin: 0; }
    /* ... */
  </style>
</head>
<body>
<div id="login"></div>
<div id="app">Loading…</div>
<script>
// Helper: load a script tag and wait for it
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}

(async function start() {
  // ─── Load required libs ───
  // The node serves these; the cortex lib needs aimeat-auth.js and aimeat-data.js before it.
  await loadScript('/v1/libs/aimeat-auth.js');
  await loadScript('/v1/libs/aimeat-data.js');
  // Optional but recommended:
  await loadScript('/v1/libs/aimeat-storage.js').catch(() => {});
  await loadScript('/v1/libs/aimeat-ai.js').catch(() => {});
  // Your cortex lib:
  await loadScript('/v1/cortex/mytool/libs/mytool.js');

  // ─── Session ───
  // On an app origin login() is silent: it restores an existing session, or returns null. The login
  // bar is the only interactive sign-in path, so mount it and let the login event re-enter boot().
  AIMEAT.auth.mountLoginButton('#login');
  AIMEAT.auth.on('login', boot);
  await boot();
})();

async function boot() {
  const session = await AIMEAT.auth.login();
  if (!session) return;   // the login bar is on screen; boot() runs again after sign-in

  // ─── Load translations + initial data ───
  const lang = navigator.language.startsWith('fi') ? 'fi' : 'en';
  const tr = await AIMEAT.mytool.getTranslations(lang);
  const items = await AIMEAT.mytool.listItems();
  const agents = await AIMEAT.mytool.listMyAgents();

  // ─── Render ───
  render(items, agents, tr);
}

function render(items, agents, tr) {
  const app = document.getElementById('app');
  app.innerHTML = `
    <h1>${tr['app.title'] || 'My Tool'}</h1>
    <ul>${items.map(i => `<li>${escapeHtml(i.title)}</li>`).join('')}</ul>
    <select id="agent-pick">
      ${agents.map(a => `<option value="${a.name}">${a.name}</option>`).join('')}
    </select>
    <button onclick="assignSelectedToAgent()">Send to agent</button>
  `;
}

window.assignSelectedToAgent = async function() {
  const agentName = document.getElementById('agent-pick').value;
  // ... assume one item selected
  const itemId = window._selectedItemId;
  const result = await AIMEAT.mytool.assignToAgent(itemId, agentName,
    'Please process this item and update notes.');
  alert('Task created: ' + result.task.id);
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
}
</script>
</body>
</html>
```

### 6.2 Publish the app

```bash
# First time
aimeat_app_publish --filename mytool.html --name MyTool \
  --version 0.1.0 --description "Tool description" \
  --icon "🔧" --category "productivity"
# Returns upload_url. PUT the HTML file to it.
curl -X PUT --data-binary "@mytool.html" \
  -H "Content-Type: text/html" "$UPLOAD_URL"
```

After first publish, **always upload to the same filename**. Mixing
filenames is the #1 source of "why isn't my update live?" confusion.

Verify after every deploy:

```bash
curl -sS "https://node/v1/apps/<gaii>/mytool.html?mode=inline" | grep version
```

---

## 7. Live updates (SSE)

When the extension writes new data, the app should reflect it without a
manual reload.

### 7.1 What the node sends

The node's event stream says only **which kinds of data changed**, at most
once a second per client: each message is `data: {"domains": [...]}`, with no
payload. An app runs under an app grant, and the stream tells it only the
domains its scopes cover (`src/auth/sse-domain-scopes.ts`): `memory` with
`memory:read` (the person's own keys, which agents write), `agent-tasks` with
`task:read`.

Each extension also has a live domain of its own, `ext:<installer>/<name>`.
The extension sends it with `ctx.changed({ owners })`
(`src/services/extension/live-changed.ts`): the node tells the open pages of
the named owners of this node, or the caller's owner when `owners` is left
out, that the data this extension serves changed for them. The call answers
how many owners it told, at most 100. It reaches a page only when the page's
scopes include `ext:invoke`, the scope it needs to call the extension at all.
An extension can name only its own domain, never another extension's or a
core domain. One call counts as one outbound call of the action's budget
(`limits.max_api_calls`). This works on a scheduled run too, so an extension
whose data is stored in an outside service tells the open pages when a sync
brings in something new.

The `extensions` domain that an action call raises reaches the owner's own
portal session, never an app.

`ctx.notify(message, opts)` does something else: it sends a notification
to a person (the caller's owner, or another owner who consented). Use it
when a person should be told, not to refresh an app.

### 7.2 App subscribes and re-reads

In the extension, after a write that an open page should show:

```javascript
// in an action or a scheduled run
await ctx.changed();                                // the caller's owner
await ctx.changed({ owners: ['alice', 'bob'] });    // named people of this node
```

In the app, with `aimeat-live.js` loaded after `aimeat-auth.js`:

```javascript
const off = AIMEAT.live.subscribe(
  ['ext:alice/my-extension', 'memory', 'agent-tasks'],
  () => reloadItems(),   // re-read through the cortex
);
```

`AIMEAT.live` holds one shared event stream for every tab of the page and
reconnects by itself. Do not re-read on a timer: an event arrives for every
change the extension reports, and a page that polls repeats work the node
already tells it about.

---

## 8. Agents reading/writing the same data

This is the part the user asked about specifically: **the same memory keys
your app reads are reachable by agents.** No new API needed.

### 8.1 Agent reads what the app reads

```bash
# Agent's HTTP call (using its own GAII JWT)
curl -H "Authorization: Bearer $AGENT_JWT" \
  https://node/v1/memory/ext%3Amytool/items
# Returns the same data AIMEAT.mytool.listItems() returns in the browser
```

### 8.2 Agent writes to the same place

For data in the extension namespace, agents must go through extension
actions (since only the extension can write there). For owner namespace
data, agents can write directly. An agent's write lands in the agent's
own namespace unless it passes `owner_scope: true` and the owner granted
it `memory:write-as-owner` (`src/services/record/write-target.ts`); a cortex
that should also see records in the agents' namespaces reads with
`AIMEAT.data.get(key, { ownerScope: true })`.

```bash
# Agent updates owner-namespace notes (data the app reads + displays)
curl -X POST -H "Authorization: Bearer $AGENT_JWT" \
  -H "Content-Type: application/json" \
  -d '{"key": "mytool.notes.x", "owner_scope": true, "value": {"itemId": "x", "notes": "Agent processed this."}}' \
  https://node/v1/memory
```

The app then sees `mytool.notes.x` on next read, and an app subscribed
to the `memory` domain (§7) hears that it changed.

### 8.3 Agent picks up tasks the cortex/app assigned

The agent polls or subscribes to its task queue:

```bash
curl -H "Authorization: Bearer $AGENT_JWT" \
  https://node/v1/agents/myagent/tasks?status=queued
```

Reads the task's `description` and `resources` for what the cortex
passed, does the work, writes results back to memory, and marks the task
complete:

```bash
curl -X POST -H "Authorization: Bearer $AGENT_JWT" \
  -d '{"result": {...}}' \
  https://node/v1/agents/myagent/tasks/<id>/complete
```

The app's event-stream listener sees the change and re-reads (§7).

---

## 9. The "agent-data dashboard" pattern, concretely

The user's described use case: **agents produce data into memory; a
cortex+app pair displays it nicely and lets the user (or other agents)
trigger actions on it.**

### 9.1 Setup

1. **Agree on key naming** with your agents. Pick a clear prefix:
   `tasks.{agent}.{date}.{id}`, `findings.{topic}.{id}`, etc.
2. **Write a tiny cortex lib** with one method per query the app needs:
   `listAgentFindings(agent, sinceDate)`, `getFinding(id)`,
   `markReviewed(id)`. Implementations are all `AIMEAT.data.list` and
   `AIMEAT.data.get` calls that filter / sort, with `ownerScope: true`
   when the agents write into their own namespaces (§8.2).
3. **No extension is needed** unless you want server-side filtering
   (large datasets), scheduled aggregation, or external API enrichment.
   Pure cortex+app works for "show me what my agents wrote today".
4. **The app** renders the cortex output: a table, a board, a timeline,
   whatever fits the data. The agents never touch the UI; they just
   write structured JSON into keys the cortex knows to read.

### 9.2 Adding action

When the user wants to act on the data:

1. **App calls cortex** (`AIMEAT.mydash.markReviewed(id)`).
2. **Cortex writes back to owner memory** (`mydash.reviews.{id}`).
3. **Cortex (optionally) creates a follow-up task** for an agent:
   `AIMEAT.mydash.requestRework(id, agentName)` → the cortex calls
   `POST /v1/agents/{name}/tasks` with the person's session. No extension
   is involved: an extension cannot create a task (§4.3).

The user sees the action, agents see the task, both sides update the
same memory keys, and the dashboard re-reads when the event stream says
the data changed.

### 9.3 Schematic

```
   ┌────────────────────────────────────────────────────────────┐
   │ Agent 1 writes              findings.topic.123 ──┐          │
   │ Agent 2 writes              findings.topic.124 ──┤          │
   └──────────────────────────────────────────────────┘          │
                                                                 ▼
   ┌────────────────────────────────────────────────────────────┐
   │ owner-namespace memory                                     │
   │ findings.topic.123, findings.topic.124, ...                │
   └────────────────────────────────────────────────────────────┘
                       ▲                              │
                       │ AIMEAT.data.set              │ AIMEAT.data.list/get
                       │                              ▼
   ┌────────────────────────────────────────────────────────────┐
   │ cortex lib: AIMEAT.mydash                                  │
   │   listFindings(topic, since)                               │
   │   markReviewed(id)                                         │
   │   assignToAgent(id, agentName)                             │
   └────────────────────────────────────────────────────────────┘
                       ▲              │
                       │              │ assignToAgent:
                       │              │ POST /v1/agents/{name}/tasks
                       │              │ (the person's session)
                       │              ▼
                       │   ┌──────────────────────────────┐
                       │   │ task queue for Agent 3        │
                       │   └──────────────────────────────┘
                       │
   ┌───────────────────┴────────────────────────────────────────┐
   │ app (HTML/CSS): table of findings, filter dropdown,        │
   │ "review" button, "assign" agent picker                     │
   └────────────────────────────────────────────────────────────┘
```

---

## 10. Gotchas and pitfalls (numbered for quick reference)

1. **What the sandbox has.** One `export default` function per action,
   helpers above it if you like (the node keeps them), and `ctx`: there is
   no `ctx.api`, no `ctx.task`, and `ctx.log` is `{ info, warn, error }`,
   not a function. The full table is `GET /v1/prompts/build-extension`.

2. **`ctx.caller.gaii` is the GAII, not bare username.** Use it as-is
   when calling `ctx.memory.getPublic()`.

3. **Translations and settings are the person's data.** The cortex reads
   them from the owner namespace (`AIMEAT.data.get('mytool.i18n.fi')`).
   Never copy them into `ext:{name}`: a copy goes stale, and an `ext:` key
   is public unless written private.

4. **Re-activation is idempotent.** To deploy new cortex code, update it
   in place (`PUT /v1/cortex/<name>`, or `aimeat_cortex_install` with
   `update: true`); that runs init again for an active cortex (§5.4).

5. **session.fetch returns parsed JSON.** `AIMEAT.auth.getSession().fetch()`
   resolves to an object with `.data`, `.ok`, `.error`; don't call
   `.json()` on it, and check `.ok`, because a refusal does not throw.
   `AIMEAT.data.action()` is different: it resolves to the action's
   `data` and throws on a refusal.

6. **Wrong extension action URL.** Correct: `/v1/ext/{name}/{action}`,
   which `AIMEAT.data.action(name, action, input)` builds for you. NOT
   `/v1/extensions/{name}/actions/{action}`.

7. **App-vs-cortex boundary violations.** If your app calls
   `AIMEAT.data.action()` or `/v1/ext/...` directly, that's a smell. Move
   the call to cortex and expose a clean method.

8. **camelCase vs snake_case drift.** Server-side AIMEAT endpoints
   return `hasApiKey`, `dailyBudget`, etc. Always confirm the actual
   response with `curl` before writing client code against it.

9. **AI completion result shape.** `AIMEAT.ai.complete()` returns
   `{content, model, usage, budget}`. `AIMEAT.ai.completeJson()` returns
   `{...same, parsed}`. Always check the actual shape; don't assume.

10. **Keep AI output complete.** Omit `max_tokens`. Describe the required length
    and format in the prompt. The owner's daily budget controls spend;
    report truncation if the provider still ends the response early.

11. **AI output is malformed by default.** Models wrap JSON in
    ```` ```json ```` fences, sometimes truncate mid-output, sometimes
    add prose intros. Plan for it: strip fences, repair truncation,
    surface raw output on failure.

12. **Long async needs sticky status.** Toasts auto-fade. Don't rely
    on them as your only "is it working?" signal. Show elapsed seconds
    next to the trigger.

13. **One canonical app filename.** Decide it once, document it at the
    top of the HTML, never deploy elsewhere. Verify after every PUT
    with `curl ?mode=inline | grep version`.

14. **The task's `description` is the contract.** A task has no
    free-form context field: what you put in `description` (at most
    10 000 characters) and in `resources.memory_keys` is what the agent
    reads. Keep it minimal but complete; agents can't see your cortex
    state.

15. **CSP for inline apps.** Apps served via `/v1/apps/.../?mode=inline`
    run under a moderate CSP. External CDN scripts may be blocked.
    Bundle / inline what you can; only load from `/v1/libs/`,
    `/v1/cortex/`, or same-origin `/v1/storage/`.

---

## 11. Build order checklist

When starting a new ext+cortex+app stack:

- [ ] Pick a unique namespace name (`mytool`)
- [ ] Write the memory key map (§3.1)
- [ ] Write the action map (§3.2)
- [ ] Identify which actions agents should be allowed to call (§3.3)
- [ ] Build the extension first (manifest + activate + actions)
  - [ ] Install, activate, smoke-test each action via `curl`
- [ ] Build the cortex lib next
  - [ ] Implement one method at a time
  - [ ] Verify each with a browser console call before moving on
- [ ] Build the app last
  - [ ] Skeleton: load libs, ensure session, render placeholder
  - [ ] Wire one feature at a time, check Network tab and console
  - [ ] Add SSE for live updates only after happy path works
- [ ] Document the agent contact surface in the app's README
- [ ] Add a smoke test: log in → click main button → see result

---

## 12. Reference reading

- `docs/coding-guidelines/extension-memory-architecture.md`: the trust
  boundaries spelled out, with code refs
- Built-in skill `aimeat-ai-capabilities` (`aimeat_skill_get`): using
  `AIMEAT.ai.complete()` from apps and cortex libs
- `GET /v1/prompts/build-extension` (source `src/services/builder/extension-prompt.ts`)
  and the built-in skill `aimeat-extension-builder`: the full `ctx` table,
  manifest, secrets, pacing and money price, install
- `GET /v1/prompts/build-cortex` (source `src/services/builder/cortex-prompt.ts`):
  the node's own cortex build guide, with the manifest, the lib pattern,
  versions and pinning
- `src/static/sdk-libs/data/index.js`: `AIMEAT.data`, the calls a cortex
  makes (`get`, `set`, `list`, `getPublic`, `action`)
- `GET /v1/prompts/build-app-atelier` (source `src/services/builder/atelier-prompt.ts`):
  the node-served specification for an app, with its platform sections
  (`src/services/builder/atelier-platform.ts`). A new app that keeps records starts
  from `GET /v1/prompts/build-app-atelier-2`. The address of the retired
  Classic app-building track, `GET /v1/prompts/build-app`, serves the same text
- `aimeat/src/routes/agent-tasks.ts`: every task API endpoint, listed in
  its header
- `aimeat/src/services/extension-record/ctx-contract.ts`: what `ctx` contains,
  member by member

---

## 13. When NOT to build a full stack

Two cases where one or more layers is overkill:

- **Pure-app, no shared state, no agents.** A static dashboard that
  reads only the user's own memory keys: use `AIMEAT.data` directly,
  skip cortex AND extension. The app becomes ~200 lines of HTML.

- **No UI, pure agent-side.** An agent writes data, another agent reads
  it, both via `/v1/memory/`. No browser involvement. Skip cortex AND
  app; the extension may be useful for scheduling but isn't required.

Use the four-layer pattern when the value is in the **app providing a
nice surface on top of agent-produced data, with the app able to
trigger agent work in return.** That's the sweet spot this guide
optimizes for.
