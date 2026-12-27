# Agent-data dashboard: cookbook

> Concrete recipe for the pattern: **agents produce data into memory, an
> app displays it nicely, and the user (or other agents) can trigger
> actions that change the data and dispatch follow-up work to agents.**
>
> Read [Building a complete Extension + Cortex + App stack](./building-extension-cortex-app-stack.md)
> first for the architecture. This doc shows one end-to-end working
> recipe you can clone.
>
> **Example scenario:** A research agent crawls topics and writes
> "findings" into memory. A dashboard app lets the user browse findings,
> mark them reviewed, and dispatch follow-up tasks like "go deeper on
> this finding" back to the same or a different agent.

---

## 1. What you'll build

```
┌────────────────────────────────────────────────────────────┐
│ Research Agent (Claude or any AI with this user's GAII)    │
│  ↓ writes to memory: findings.<topic>.<id>                  │
├────────────────────────────────────────────────────────────┤
│ owner-namespace memory                                      │
│  findings.tech.001 = { title, body, sources[], status }     │
│  findings.tech.002 = { ... }                                │
│  findings.health.001 = { ... }                              │
│  reviews.findings.001 = { reviewedAt, rating, comment }     │
├────────────────────────────────────────────────────────────┤
│ Cortex lib: AIMEAT.findings                                 │
│  list(topic, since)                                         │
│  get(id)                                                    │
│  markReviewed(id, rating, comment)                          │
│  requestDeepDive(id, agentName, instructions)               │
│  listAgents()                                               │
├────────────────────────────────────────────────────────────┤
│ App (HTML/CSS/JS): the dashboard the user opens             │
│  Topic filter, findings list, detail view, review form,     │
│  "send back to agent" button with agent picker              │
└────────────────────────────────────────────────────────────┘
```

Two components produced + one assumption (the agent already exists
and has been told to use these key names). There is no extension (§3).

---

## 2. Agreed contract

This is what you tell the research agent (via system prompt or
instructions) before it runs:

> When you finish researching a topic, write findings as JSON to memory
> with this key pattern: `findings.<topic-slug>.<uuid>`. Each finding
> object must have these fields:
>
> ```json
> {
>   "title": "Short heading",
>   "body": "Markdown body",
>   "sources": ["url", "url"],
>   "topic": "tech",
>   "writtenAt": "ISO-8601 timestamp",
>   "status": "new"
> }
> ```
>
> Do not modify `findings.*` entries after writing; use `reviews.findings.<id>`
> for any follow-up.

The contract IS the API. Both sides (the agent producing data and the
app consuming it) are anchored to this shape. Document it in your
project's README, in the agent's instructions, and inline in the cortex.

**Where an agent's write lands.** A memory write by an agent goes to the
agent's own namespace (its GAII), not the person's, unless the write asks
for the owner's namespace with `owner_scope: true` and the person granted
that agent `memory:write-as-owner` (`src/services/record/write-target.ts`). The
cortex below reads with `ownerScope: true`, which covers the person's own
namespace and every one of their agents' namespaces, so it finds the
findings either way.

---

## 3. Why there is no extension

Earlier versions of this recipe put a small extension between the cortex
and the agent, to create the deep-dive task. An extension cannot do that:
the sandbox has no `ctx.api` and no `ctx.task`, and `ctx.fetch` sends no
session, so a script cannot call `POST /v1/agents/{name}/tasks` in the
person's name.

The cortex can, because it runs in the person's own browser session. The
task route looks the agent's name up among the caller's own agents, so it
already refuses work for anyone else's agent; that check needs no
extension either.

Add an extension to this pattern only when you need what only an
extension does: an outside API with a secret key, server-side work on a
schedule, or data that must stay out of the browser. See
[Building a complete Extension + Cortex + App stack](./building-extension-cortex-app-stack.md) §4.

---

## 4. The cortex lib (`AIMEAT.findings`)

### 4.1 `manifest.yaml`

The cortex manifest is validated strictly (`src/services/cortex-record/manifest.ts`);
the shape is the one in the stack guide §5.1.

```yaml
apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: findings
  namespace: findings
  description: Browser API for the findings dashboard
  author: yourhandle
spec:
  version: 1.0.0
  components:
    - type: lib
      name: findings
      filename: findings.js
      exports:
        - list
        - get
        - markReviewed
        - requestDeepDive
        - listAgents
        - listTopics
      api_surface: "AIMEAT.findings: list(topic, since); get(id); markReviewed(id, rating, comment); requestDeepDive(id, agentName, instructions); listAgents(); listTopics()"
```

### 4.2 `libs/findings.js`

The node serves this file as it was installed and adds nothing to it. It
uses two served libraries the app loads first: `aimeat-auth.js`
(`AIMEAT.auth`) and `aimeat-data.js` (`AIMEAT.data`). Every call below is
a function of those two.

```javascript
(function (A) {
  'use strict';

  // The records under a prefix, wherever the person's agents wrote them (see §2).
  // AIMEAT.data.list resolves to { items: [{ key, value, ... }] }.
  async function listRecords(prefix) {
    const res = await A.data.list({ prefix: prefix, ownerScope: true });
    return (res && res.items) || [];
  }

  // The signed-in session, for the two routes AIMEAT.data does not cover.
  // session.fetch resolves to the parsed envelope: check ok before data.
  function session() {
    const s = A.auth.getSession();
    if (!s) throw new Error('Sign in first.');
    return s;
  }

  const findings = {
    /**
     * List findings, optionally filtered by topic. Returns newest first.
     * Use `since` (ISO timestamp) to only get recent ones.
     */
    async list(topic, since) {
      const prefix = topic ? `findings.${topic}.` : 'findings.';
      const items = await listRecords(prefix);
      let out = items
        .filter(i => i.key.startsWith(prefix))
        .map(i => ({ id: i.key.replace(/^findings\./, ''), ...i.value }));
      if (since) out = out.filter(f => f.writtenAt >= since);
      out.sort((a, b) => (b.writtenAt || '').localeCompare(a.writtenAt || ''));
      return out;
    },

    /** Fetch one finding by full id (topic.uuid). */
    async get(id) {
      return A.data.get('findings.' + id, { ownerScope: true });
    },

    /** Record the user's review of a finding. The person's own namespace, private. */
    async markReviewed(id, rating, comment) {
      const review = {
        findingId: id,
        rating: rating,        // 1-5 or thumbs-up/down: your call
        comment: comment || '',
        reviewedAt: new Date().toISOString(),
      };
      await A.data.set('reviews.findings.' + id, review);
      return review;
    },

    async getReview(id) {
      return A.data.get('reviews.findings.' + id, { ownerScope: true });
    },

    /**
     * Dispatch a deep-dive task to one of the person's agents. The cortex runs in the
     * person's session, so it creates the task itself; the route refuses any agent
     * that is not theirs. A task has no free-form context field: the instructions go
     * in `description` (at most 10 000 characters) and the finding's key in
     * `resources.memory_keys`, so the agent reads the finding itself.
     */
    async requestDeepDive(findingId, agentName, instructions) {
      const finding = await findings.get(findingId);
      if (!finding) throw new Error('Finding not found');
      const resp = await session().fetch(`/v1/agents/${encodeURIComponent(agentName)}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: 'Deep dive: ' + (finding.title || findingId),
          description: (instructions || 'Go deeper on this finding.')
            + '\nWrite new findings as findings.' + finding.topic + '.<uuid>, in the shape of the source finding.',
          resources: { memory_keys: ['findings.' + findingId] },
        }),
      });
      if (!resp.ok) throw new Error(resp.error?.message || 'Could not create the task');
      return { taskId: resp.data.task.id };   // 201 answers { task, start }
    },

    /** List the user's agents, for the agent picker dropdown. GET /v1/agents answers { agents }. */
    async listAgents() {
      const resp = await session().fetch('/v1/agents');
      if (!resp.ok) throw new Error(resp.error?.message || 'Could not list the agents');
      return resp.data.agents || [];
    },

    /** List unique topics the agent(s) have written so far. */
    async listTopics() {
      const items = await listRecords('findings.');
      const topics = new Set();
      for (const it of items) {
        const m = it.key.match(/^findings\.([^.]+)\./);
        if (m) topics.add(m[1]);
      }
      return Array.from(topics).sort();
    },
  };

  A.findings = findings;
})(window.AIMEAT = window.AIMEAT || {});
```

### 4.3 Install + activate

Over MCP: `aimeat_cortex_install` with `manifest` (the YAML above as a
string) and `libs: { "findings.js": "<source>" }`, then
`aimeat_cortex_activate` with `name: "findings"`. Over REST:

```bash
curl -X POST https://node/v1/cortex \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"manifest": "<manifest.yaml contents>", "libs": {"findings.js": "<source>"}}'
curl -X POST https://node/v1/cortex/findings/activate -H "Authorization: Bearer $JWT"
```

---

## 5. The app (`findings-dashboard.html`)

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- The default app grant is memory and storage only. This app also lists the person's
       agents (agent:read) and creates and follows their tasks (task:write, task:read), so it
       names every scope it uses: the tag replaces the default set, it does not add to it. -->
  <meta name="aimeat-scopes" content="memory:read memory:write agent:read task:read task:write">
  <title>Findings dashboard</title>
  <style>
    body { font-family: system-ui; margin: 0; background: #f7f7f8; color: #111; }
    .topbar { background: #111; color: #fff; padding: 10px 16px; display: flex; gap: 12px; align-items: center; }
    .topbar h1 { font-size: 18px; margin: 0; }
    .topbar select, .topbar button { background: #222; color: #fff; border: 1px solid #444; padding: 6px 10px; }
    .layout { display: grid; grid-template-columns: 320px 1fr; min-height: calc(100vh - 50px); }
    .list { background: #fff; border-right: 1px solid #ddd; overflow-y: auto; }
    .list-item { padding: 10px 12px; border-bottom: 1px solid #eee; cursor: pointer; }
    .list-item:hover { background: #f0f0f5; }
    .list-item.selected { background: #e8f0ff; border-left: 3px solid #2a6fd6; }
    .list-item .title { font-weight: 600; }
    .list-item .meta { font-size: 11px; color: #888; }
    .list-item .reviewed { float: right; font-size: 10px; color: #2a8; }
    .detail { padding: 20px; overflow-y: auto; }
    .detail h2 { margin-top: 0; }
    .body { line-height: 1.5; }
    .sources { margin-top: 12px; font-size: 12px; }
    .sources a { color: #2a6fd6; }
    .actions { margin-top: 20px; padding: 12px; background: #fff; border: 1px solid #ddd; }
    .actions h3 { margin: 0 0 8px; font-size: 14px; }
    .actions textarea { width: 100%; min-height: 60px; font-family: inherit; padding: 6px; }
    .actions select { padding: 6px; }
    .actions button { background: #2a6fd6; color: #fff; border: 0; padding: 8px 14px; cursor: pointer; }
    .status { padding: 6px 10px; font-size: 12px; }
    .status.idle { color: #888; }
    .status.success { color: #2a8; }
    .status.error { color: #d42; }
  </style>
</head>
<body>

<div class="topbar">
  <h1>🔍 Findings</h1>
  <select id="topic-filter"><option value="">All topics</option></select>
  <button onclick="loadAll()">↻ Refresh</button>
  <span id="status" class="status idle"></span>
  <span id="login"></span>
</div>

<div class="layout">
  <div class="list" id="list">Loading…</div>
  <div class="detail" id="detail">
    <p style="color: #999;">Pick a finding from the list to view it.</p>
  </div>
</div>

<script>
let state = { findings: [], topics: [], agents: [], selected: null };

function $(s) { return document.querySelector(s); }
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
}
function setStatus(msg, level) {
  const el = $('#status');
  el.textContent = msg || '';
  el.className = 'status ' + (level || 'idle');
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}

async function start() {
  setStatus('Loading libraries…');
  await loadScript('/v1/libs/aimeat-auth.js');
  await loadScript('/v1/libs/aimeat-data.js');
  await loadScript('/v1/libs/aimeat-live.js');
  await loadScript('/v1/cortex/findings/libs/findings.js');

  // login() is silent on an app origin: it restores an existing session and returns null otherwise.
  // The login bar is the only interactive sign-in path; never hand-roll a sign-in button.
  AIMEAT.auth.mountLoginButton('#login');
  AIMEAT.auth.on('login', boot);
  await boot();
}

let liveOff = null;

async function boot() {
  setStatus('Authenticating…');
  const session = await AIMEAT.auth.login();
  if (!session) {
    setStatus('Sign in to view findings.');
    return;
  }

  state.agents = await AIMEAT.findings.listAgents();
  await loadAll();

  // Live updates: the node's event stream names only which kinds of data changed.
  // An app hears `memory` (with memory:read) and `agent-tasks` (with task:read).
  if (!liveOff) liveOff = AIMEAT.live.subscribe(['memory', 'agent-tasks'], () => loadAll());
}

async function loadAll() {
  setStatus('Loading findings…');
  state.topics = await AIMEAT.findings.listTopics();
  state.findings = await AIMEAT.findings.list($('#topic-filter').value);
  renderTopics();
  renderList();
  if (state.selected) renderDetail(state.selected);
  setStatus(state.findings.length + ' findings', 'success');
}

function renderTopics() {
  const sel = $('#topic-filter');
  const cur = sel.value;
  sel.innerHTML = '<option value="">All topics</option>' +
    state.topics.map(t =>
      `<option value="${escapeHtml(t)}" ${t === cur ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
  sel.onchange = () => loadAll();
}

function renderList() {
  const html = state.findings.map(f => {
    const id = f.id;
    const sel = id === state.selected ? 'selected' : '';
    return `<div class="list-item ${sel}" onclick="selectFinding('${escapeHtml(id)}')">
      <div class="title">${escapeHtml(f.title || '(untitled)')}</div>
      <div class="meta">${escapeHtml(f.topic || '')} · ${escapeHtml((f.writtenAt || '').slice(0, 10))}</div>
    </div>`;
  }).join('');
  $('#list').innerHTML = html || '<div style="padding:20px;color:#999;">No findings yet.</div>';
}

async function selectFinding(id) {
  state.selected = id;
  renderList();
  renderDetail(id);
}

async function renderDetail(id) {
  const f = state.findings.find(x => x.id === id);
  if (!f) { $('#detail').innerHTML = ''; return; }
  const review = await AIMEAT.findings.getReview(id);
  const sources = (f.sources || []).map(s =>
    `<li><a href="${escapeHtml(s)}" target="_blank" rel="noopener">${escapeHtml(s)}</a></li>`).join('');
  const agentOpts = state.agents.map(a =>
    `<option value="${escapeHtml(a.name)}">${escapeHtml(a.name)}</option>`).join('');
  $('#detail').innerHTML = `
    <h2>${escapeHtml(f.title)}</h2>
    <div style="color:#888;font-size:12px;">
      ${escapeHtml(f.topic)} · ${escapeHtml(f.writtenAt || '')}
    </div>
    <div class="body" style="margin-top:14px;">${escapeHtml(f.body || '')}</div>
    <div class="sources">${sources ? '<strong>Sources:</strong><ul>' + sources + '</ul>' : ''}</div>

    <div class="actions">
      <h3>Review</h3>
      <textarea id="review-comment" placeholder="Your notes…">${escapeHtml(review?.comment || '')}</textarea>
      <div style="margin-top:6px;">
        Rating:
        <select id="review-rating">
          ${[1,2,3,4,5].map(n =>
            `<option value="${n}" ${review?.rating === n ? 'selected' : ''}>${'★'.repeat(n)}</option>`).join('')}
        </select>
        <button onclick="saveReview('${escapeHtml(id)}')">Save review</button>
      </div>
    </div>

    <div class="actions">
      <h3>Ask an agent to go deeper</h3>
      <select id="dispatch-agent">${agentOpts}</select>
      <textarea id="dispatch-instructions"
        placeholder="What should the agent focus on?">Go deeper on this finding.</textarea>
      <button onclick="dispatch('${escapeHtml(id)}')">Send to agent</button>
    </div>
  `;
}

async function saveReview(id) {
  try {
    const rating = Number($('#review-rating').value);
    const comment = $('#review-comment').value;
    await AIMEAT.findings.markReviewed(id, rating, comment);
    setStatus('Review saved', 'success');
  } catch (e) {
    setStatus(e.message, 'error');
  }
}

async function dispatch(id) {
  try {
    const agent = $('#dispatch-agent').value;
    const inst = $('#dispatch-instructions').value;
    const r = await AIMEAT.findings.requestDeepDive(id, agent, inst);
    setStatus('Task dispatched: ' + r.taskId, 'success');
  } catch (e) {
    setStatus(e.message, 'error');
  }
}

window.selectFinding = selectFinding;
window.saveReview = saveReview;
window.dispatch = dispatch;
window.loadAll = loadAll;

start();
</script>

</body>
</html>
```

### 5.1 Publish

```bash
aimeat_app_publish --filename findings-dashboard.html \
  --name "Findings Dashboard" --version 0.1.0 \
  --description "Browse agent-produced findings" \
  --icon "🔍" --category "research"
# PUT the HTML file to the returned upload_url.
```

---

## 6. Try it end-to-end

### Step 1: Have an agent write some findings

In your AI chat (Claude or whatever), tell the agent:

> Write three findings about Finnish electric grid resilience into AIMEAT
> memory. Use the key pattern `findings.energy.<uuid>`. Each finding
> object must have: `title`, `body`, `sources[]`, `topic: "energy"`,
> `writtenAt: <ISO timestamp>`, `status: "new"`. Use distinct UUIDs.

The agent uses `aimeat_memory_write` (MCP) or `POST /v1/memory` with
`{ key, value }` (direct HTTP) for each finding. Either lands in the
agent's own namespace unless it passes `owner_scope: true` (§2); the
cortex reads both.

### Step 2: Open the dashboard

Go to `https://node/v1/apps/<your-gaii>/findings-dashboard.html?mode=inline`.

You should see:
- The topic filter populated with `energy`
- Three findings in the list
- Click one → detail view, review form, agent dispatch form

### Step 3: Trigger a deep dive

Pick an agent, enter "Focus on transmission losses", click "Send to
agent". A task is added to the agent's queue at
`GET /v1/agents/<agent>/tasks?status=queued`.

### Step 4: Agent completes the task, writes new findings

The agent reads its task, does the work, writes new findings to memory
under the same topic. The dashboard's event-stream listener hears the
`memory` change and re-reads.

---

## 7. Why this pattern is the sweet spot

- **The agent doesn't need to know about the cortex or app.** It only
  knows the key shape (the contract from §2). You can swap the dashboard
  for a different one, and the agent does not care.

- **The app doesn't need to know which agents exist.** It calls
  `listAgents()` and renders the dropdown. New agent → shows up next
  refresh.

- **The cortex is the only piece that knows both sides.** It owns the
  key shape, the action shape, the agent-dispatch flow. If you need to
  change the data model, change it here and update both ends.

- **No extension until you need one.** Reading memory and calling AIMEAT
  routes in the person's name is the cortex's job, and the task route
  already checks that the agent is the caller's own. An extension earns
  its place with an outside API, a secret, or work on a schedule.

- **Live updates come from one event stream.** A write to the person's
  memory and a change to a task each raise a domain the app hears
  (`memory`, `agent-tasks`), and the app re-reads.

- **The user's mental model stays simple.** "My agents write findings
  here, I review them in this dashboard, I tell agents to follow up."
  No talk of memory keys, namespaces, extensions, or APIs.

---

## 8. Variations of this pattern

### 8.1 Enriching findings from an outside API

When a finding should be checked against an outside service with a key
(a citation index, a paid search API), that call belongs in an
extension: it holds the key as a `type: secret` config and calls the
service with `ctx.fetch`. The cortex calls the extension action and
writes the result back to the person's memory. The task dispatch stays
in the cortex.

### 8.2 Multi-user (community dashboard)

If you want one user's findings visible to other users, write them to a
**public memory key** (`visibility: 'public'`) and have the cortex on
the consumer side read them via `AIMEAT.data.getPublic(ownerGaii, key)`.
The producer agent stays the same. The consumer cortex changes its
read URL.

### 8.3 Cross-app reuse

If you want multiple dashboards (energy, health, tech) sharing the same
findings cortex, you don't need separate cortexes. One cortex with a
`list(topic)` filter serves all. The apps differ only in styling and
which topics they hardcode in the filter.

### 8.4 Agent-to-agent chains

A finding by agent A can include a `nextAgent` field. The cortex's
`requestDeepDive` (or a dedicated action) reads it and dispatches
directly. The user becomes a spectator; the agents talk to each other
via memory. The dashboard becomes a window into the conversation.

---

## 9. Things to be careful about

1. **Memory keys are flat strings, but you can use dots as namespace
   separators.** AIMEAT's memory route supports listing by prefix.
   Pick a prefix structure that lets the cortex `list(topic)` cheaply.

2. **The agent's instructions are the contract.** If the agent writes
   keys in a different shape than the cortex expects, nothing visible
   breaks but the dashboard renders garbage. Pin the contract in the
   agent's system prompt AND inline in the cortex docstring.

3. **Don't put large blobs in memory.** Findings should be JSON
   metadata. Long bodies, PDFs, images: store them in `AIMEAT.storage`
   and reference them by storage key in the finding JSON.

4. **A task carries references, not data.** A task's `description` is
   at most 10 000 characters and its title 256
   (`src/models/agent-task-schemas.ts`), and there is no free-form
   context field. Pass the finding's key in `resources.memory_keys` and
   let the agent read it.

5. **Agents need to know they CAN write to memory.** Some agent
   harnesses default to read-only. The user's first instruction to the
   agent should be: "you have write permission to this user's memory
   via `aimeat_memory_write`; use it for outputs."

6. **Sorting by `writtenAt` requires the agent to set it.** If the
   agent forgets, sort falls back to key order. Validate the field on
   read; surface "missing timestamp" warnings in the UI rather than
   silently sorting wrong.

---

## 10. What you can extend from here

- Add `AIMEAT.ai` calls to summarize long findings on demand
  (`summarize(id)` cortex method, button in the detail view)
- Add a Gantt-style view of agent task history (read
  `/v1/agents/<name>/tasks` and render a timeline)
- Add multi-select + batch dispatch ("send these 5 findings to 3
  agents in parallel")
- Promote the cortex to a generic "agent activity dashboard" by
  parameterizing the key prefix (works for any agent-produced data
  set, not just findings)
- Add an inline editor for findings so the user can correct an agent's
  output before re-dispatching

Once the four-layer plumbing works, every feature is just one more
cortex method + one more bit of UI.
