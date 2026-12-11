# Protecting your work: move business logic into an extension

If part of your app is genuinely valuable — a pricing formula, a scoring or matching
algorithm, refined data, a rule that must be *enforced* and not just displayed — do not
leave it in the browser. **The only durable protection on AIMEAT is a server-side
extension.** This guide helps you decide *what* to move and shows *how*, then points you
at the full mechanics.

> **The one rule.** Anything shipped to the browser can be copied by anyone who can open
> your app. That's inherent to the web, not a gap in AIMEAT. What a copier **cannot** get
> is your extension's code (it never leaves the server), its secrets, and the data only it
> can compute. So the question is never "how do I hide my HTML" — it's "what belongs on the
> server instead of in the HTML."

---

## The three layers, through a protection lens

| Layer | Runs where | User can read it? | Copyable? | Put here |
|-------|-----------|-------------------|-----------|----------|
| **App** (HTML / JS / CSS) | the browser | Yes — view-source | **Yes** | Layout, interaction, presentation, the copy-paste prompt flow, anything cheap to reproduce |
| **Cortex lib** (browser IIFE) | the browser | Yes — served from `/v1/cortex/*/libs/*` | **Yes** | Shared *browser* helpers (charts, forms, viewers) — convenience, never secrets |
| **Extension** (WASM sandbox) | the **server** | **No** — `scriptContent` is never sent to the browser | **No** | Business logic, secret API keys, proprietary algorithms, enforced rules, and the compute behind valuable data |

The app and cortex layers are public: visible and copyable by design. The
extension layer is private: its code stays on the server.

---

## Decision checklist — move it into an extension if…

- It's your **secret sauce** — pricing/margin, scoring, ranking, matching, a proprietary
  model or heuristic. The *code* is the value.
- It needs a **secret** — a third-party API key. Declare it `type: secret`; it's AES-256-GCM
  encrypted at rest and decrypted only inside the sandbox VM, never sent to any client.
- It's a **rule that must hold**, not merely be shown — validation, quotas, entitlements,
  ownership checks. UI checks are advisory; a copied UI can skip them. An extension enforces.
- The **value is the output, not the code** — compute server-side and expose the result
  read-only in `ext:` memory (anyone can *read* it; only your extension can *produce* it).
- **Several clients share it** — your app, your agents, and other people's apps should all
  hit one server-side source of truth instead of each re-implementing it.

Keep in the app/cortex layer: everything else. Don't move presentation or glue server-side
just for secrecy — it adds latency for no protection gain.

---

## Before / after (a worked example)

**Before — the margin logic ships to every visitor:**

```html
<!-- in your app's HTML -->
<script>
  function quote(items) {
    // your secret margin + discount logic, right there in view-source
    return items.reduce((t, i) => t + i.cost * 1.37, 0);
  }
</script>
```

**After — the logic runs server-side; the app just calls it:**

```yaml
# extension.yaml (block style: a flow mapping with a comma inside a value breaks the YAML)
metadata:
  name: pricing
  version: "1.0.0"
  description: "Server-side quoting"
  author: yourhandle            # required, like name, version and description
required_apis:
  - memory
actions:
  - id: quote
    method: POST
    path: "/v1/ext/pricing/quote"
    script: "actions/quote.js"
    input:
      type: object
    output:
      type: object
```

```js
// actions/quote.js  — runs in the server WASM sandbox; source never leaves the node
export default async function (ctx, input) {
  const items = Array.isArray(input.items) ? input.items : [];
  const total = items.reduce((t, i) => t + i.cost * 1.37, 0); // secret logic stays here
  return { total };
}
```

```js
// in your cortex lib: the one layer that calls the extension
async quote(items) {
  // POST /v1/ext/pricing/quote; the answer is the action's `data`
  const data = await AIMEAT.data.action('pricing', 'quote', { items });
  return data.total;
}
```

```js
// in your app — it calls the cortex method and never sees (or ships) the formula
const total = await AIMEAT.pricing.quote(items);
```

The app calls the cortex, never `/v1/ext/` itself: the cortex is the one place that knows
how the extension is called, so every app that uses the feature keeps working when the
extension changes.

Now a copied HTML shell is a dead client for this feature: the copier never received
`quote.js`, cannot install your `pricing` extension, and calling `/v1/ext/pricing/quote`
on your node runs *your* server code under *their* identity — they get a number, never the
method.

---

## Why the moat actually holds

- **Action code is never shipped.** An extension action's source is stored only on the server,
  runs in a QuickJS WASM sandbox with a controlled `ctx` (no Node globals), and is reachable
  only via `POST /v1/ext/{name}/{action}` — and only if the extension is installed and active
  on that node. The call needs an account unless the manifest marks the action
  `public: true`; a public action answers a caller without an account, so it takes no price and
  no `tollMorsels` (the manifest is refused otherwise). The source stays on the server either way. No endpoint returns the source to someone who calls the
  action. Those who manage the extension can read it: the installer and the operator with
  `GET /v1/extensions/{name}?full=true` (an agent of the installer needs `ext:write`), the
  operator for the bundled extensions, and a package that ships the extension contains its
  scripts, because they are the package's content. Sell the use of an action, not a package of
  it, when the code is the value.
- **Secrets stay server-side.** `type: secret` config is encrypted at rest and decrypted
  only just before the VM runs; API responses show a mask, never the value.
- **Data can be read-only-public.** Your extension writes computed results to `ext:{name}`
  memory; apps read them with `AIMEAT.data.getPublic('ext:name', key)`. Reading is open;
  *producing* the data requires your extension.
- **The user's AI key never leaves the server** — a rehosted copy can only ever spend the
  *visiting* user's budget on your node, never yours.

See [`docs/coding-guidelines/extension-memory-architecture.md`](../coding-guidelines/extension-memory-architecture.md)
for the exact namespace + trust boundaries.

---

## Build it

This guide is about *what to move and why*. For the full mechanics — manifest format,
actions, the `@activate` and cron schedules, `ctx.memory` / `ctx.fetch`, secrets, a money
price and a pacing amount per action, installing + activating, and wiring the app + cortex +
agents together — follow:

- **[Building a complete Extension + Cortex + App stack](building-extension-cortex-app-stack.md)** — the end-to-end tutorial.
- The node's own build guide, `GET /v1/prompts/build-extension`, and the built-in skill
  `aimeat-extension-builder` (`aimeat_skill_get`) — the full `ctx` table and manifest reference.
- **Reference extension:** [`docs/extensions/rest-connector/`](../extensions/rest-connector/) — a minimal, generic connector with a per-instance secret key (the bring-your-own-key pattern).
- Building an AIMEAT app that uses AI: the built-in skill `aimeat-ai-capabilities`.

---

## And the HTML you still ship?

You'll always have *some* client shell. For that, AIMEAT offers opt-in, per-app
copy-protection (**Manage → 🛡 Copy protection**, or `PATCH /v1/apps/:filename { protection }`):
**obfuscate** the inline scripts, **domain-lock** the app to your node's origin,
**watermark** each serve so a leaked copy traces back to who was served it, and
**no-raw-download** to remove the one-click source grab.

These **deter and detect** — they raise the cost of casual copying and make leaks
traceable. They do **not** prevent copying of viewable HTML, and they are no substitute for
the moat. Rule of thumb: **harden the shell, but move the value into an extension.**
