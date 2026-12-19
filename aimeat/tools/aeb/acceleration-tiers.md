# AIMEAT capability packs — AI-acceleration tier scheme + how a pack earns one

Companion to `run-task.md` (the AEB-3 measurement protocol) and `results/` (the runs).
This file answers two questions the pack program keeps hitting:

1. **For a given pack, which model strength uses it reliably-and-accelerated, and where do weaker
   models start to trip?** — a *warning label*, not a gate.
2. **How does a pack earn a tier?** — a documented, repeatable procedure.

A tier is **optional**. A pack with no tier still ships: if the best models use it correctly, it
already accelerates — using ONE vendored, self-hosted package everywhere (instead of every app
hand-rolling or CDN-loading its own) is itself the acceleration, plus version-pinning means old apps
never break. The tier just tells a builder (and the prompt pipeline) **how much hand-holding the pack
needs at a given model strength**, so a weak model isn't pointed at a pack that will crash under it.

---

## The one axis that predicts where weaker models break

Across every AEB run, the dominant failure predictor is **API-version drift**: how far the vendored
pin's API is from the version that dominates the model's training data.

- A model codes a library **from memory first**, and only corrects itself if it fetches the ai_doc.
- Frontier models fetch the doc (or already know the current API). **Weaker models skip the doc and
  code the version they "know"** — which is whatever dominated their training corpus.
- So a pack pinned to a version whose API **differs** from that dominant version is a trap for weak
  models; a pack pinned to the **same** (or an old, stable, ubiquitous) API is safe for everyone.

This gives three classes:

### Tier `any` — works from memory, down to mid-tier
Pinned API == the version models assume by default; stable, ubiquitous surface. A weak model writes
correct code without reading the doc. **Highest acceleration-per-effort.**
Signals: old-but-standard build, or a version line unchanged for years, no "CRITICAL/removed" caveats
in the ai_doc.

### Tier `frontier` — reliable on strong models, a version-drift TRAP for weak ones
Pinned API has a **breaking change vs the version most examples show**. Strong models handle it (know
the new API or fetch the doc); weak models code the OLD API from memory and **crash**. The ai_doc
already contains the correct idiom — the failure is that weak models *don't read it*.
Ships fine (frontier-usable = still valuable), but the prompt pipeline should not steer a weak model
here without forcing the ai_doc / inlining the breaking idiom.

### Tier `needs-doc` — no wrong-version trap, but zero priors
AIMEAT-authored or wrapper packs, absent from all training data. No "wrong version" crash — but the
model has **no priors**, so it must fetch the ai_doc to use the pack at all. A weak model that skips
the doc produces *nothing usable* (silent no-op), not a crash. Reliability = "did it fetch the doc?"

---

## First-cut classification (2026-07-17)

**"Proven on"** lists the specific models a run has actually demonstrated the pack on, with the
evidence file — so a builder can deliberately pick a pack *on a model it's proven with*. `[M]` =
measured in an AEB run · `[I]` = inferred from version-drift + ai_doc caveats (no run yet, provisional
— treat "Proven on" as empty until someone runs it).

| Pack | Pin | Tier | Proven on (model → verdict, evidence) | Where weaker models trip (the warning) |
|---|---|---|---|---|
| **three** | r128 | `any` [M] | Haiku 4.5 → ✅ load-bearing (`results/aeb3-round5-midtier-ab.md`) | r128 stable & ubiquitous — low drift |
| **p5** | @1 | `any` [M] | Haiku 4.5 → ✅ particle band rendered (`aeb3-round5-midtier-ab.md`) | `setup()/draw()` ubiquitous |
| **chartjs**/aimeat-charts | @4 | `any` [M] | Haiku 4.5 → ✅ 2 charts drawn (`results/aeb3-smoke-proofs.md`) | v4 ≈ v3 |
| **mermaid** | v11 | `any` [M] | *(model per `aeb3-mermaid-001`: 5/5 vs 4/5)* | text syntax stable; theme-init idiom |
| **aimeat-flow** | 1.0.1 | `needs-doc` [M] | proven idiomatic (`aeb3-flow-001`: 5/5, −27% tokens) | wrapper — no priors; must fetch doc |
| **realtime** | v1 | `needs-doc` [I] | Haiku 4.5 → ⚠ blocked in auth wiring, realtime API unreached (`results/aeb3-smoke-proofs.md`) | AIMEAT-authored; no priors |
| **styling** | tailwind@4+daisyui@5 | `any` [M] | Haiku 4.5 → ✅ full daisyUI v5 render (`results/aeb3-smoke-proofs.md`) — **reclassified from inferred `frontier`** | v4 JIT handled fine by mid-tier |
| **pixi** | @8 | `frontier` [M] | Haiku 4.5 → ❌ **crashed** on v7 API (`results/aeb3-pixi-perpack.md`); frontier unrun | **v8 breaking vs v7**: `fillRect/drawRect/beginFill` removed → crash; ai_doc skipped |
| **phaser** | @3 | `any` [M] | Haiku 4.5 → ✅ arcade scene booted (`results/aeb3-smoke-proofs.md`) | v3 dominates training data — low drift |

Reading it: `any` = safe to advertise to any model. `frontier` = version-drift landmine for weak
models (**pixi is the confirmed example** — proven to *fail* on Haiku, still frontier-usable).
`needs-doc` = never crashes but useless to a model that won't fetch the doc. A blank "Proven on" means
nobody has run it yet — the tier there is inferred, not demonstrated.

### Base libraries (SDK + UI cortex)

The SDK wrappers (aimeat-auth/data/organism/ai/storage/…) and the UI cortex packs
(ui-viewers/forms/layout/nav/dialogs, canvas, dag, i18n) are all AIMEAT-authored with no
training-data priors → **`needs-doc` by definition** (that tier is *what they are*, not a guess).
A Haiku sweep (`results/aeb3-baselib-sweep.md`, **browser-verified on an isolated worktree bench**)
gave: **core SDK `aimeat-auth`/`data`/`ai`/`storage` PASS** on Haiku (login-restore, private+public
data round-trips, isAvailable, blob upload — proof rows added); `aimeat-organism`'s lib is correct but
the app under-declared `organism:write` so create 403'd (no pass row). **UI cortex — the `needs-doc`
failure mode, confirmed:** all six wrappers loaded but the model used NONE (hand-rolled `<table>`/forms/
modals) and even mis-wired i18n (page shows raw keys). So they stay `needs-doc` unproven. **Fix: lead
each cortex aiDoc with a minimal copy-pasteable call** so the wrapper is the path of least resistance.

## The proof ledger — per pack, per model, append-only

A tier is a *summary*; the truth is the list of **proofs** underneath it. Each proof is one run of a
pack's shared test set on one model:

```
proof = { pack, model, testSet, verdict: pass|fail, tokens?, evidence: results/<file>.md, date }
```

- A pack's **tier = the strongest model-strength it has a `pass` proof for** (so pixi's Haiku `fail`
  keeps it `frontier`, not `any`, until a mid-tier `pass` exists).
- Proofs are **additive**: a new model's run never overwrites another's — it appends a row. Over time
  each pack accrues a matrix of "works on X, fails on Y" that builders can filter by.
- The evidence is always a `results/*.md` file (tokens, checklist, browser findings, screenshots) —
  never just an assertion.

---

## How a pack earns a tier (the procedure)

Same spirit as the `status: preview→stable` gate, but measuring *model strength* rather than pass/fail.

### Step 1 — Use the pack's shared test set (or write one, once)
Each pack has a reusable **test set** under `specs/`: a `<pack>.spec.md` (a build spec that NEEDS the
pack's capability but **never names a library** — "a rotating 3D view", "hundreds of clickable moving
tokens") plus a `<pack>.checklist.md` (the domain + plumbing checks, ≥70% domain so the score reflects
*acceleration of real work*, not an engine demo). Existing sets:
- `specs/pixi.spec.md` + `specs/pixi.checklist.md` — the FLOOR fulfillment-floor task.
- `specs/multi-visual.spec.md` + `.checklist.md` — the PIPELINE command-center task (three/p5/charts/flow).

**The test set is the shared, versioned contract** — everyone who wants to prove the pack on their
model runs the SAME spec + checklist, so proofs are comparable. Only write a new set when a pack has
no suitable one; then commit it under `specs/` so the next person reuses it.

### Step 2 — Controlled A/B, one variable
Build the SAME spec twice, one shot each, network to a bench node:
- **A (control):** build prompt with the pack blocks stripped (core SDK libs stay).
- **B (treatment):** unmodified build prompt (pack advertised).
Record tokens, tool calls, app size, and the exact includes each arm used.

### Step 3 — Run it on the tier you're claiming, weakest-first
- Claiming `any` → it must succeed on a **mid-tier model (e.g. Haiku 4.5)**. That is the bar.
- Claiming `frontier` → succeeds on a **frontier model** but you must ALSO run the mid-tier arm and
  *document the failure mode* (what wrong-version API it wrote, where it crashed) — that failure IS
  the warning label.
- `needs-doc` → verify a doc-fetching run succeeds and note that a no-fetch run produces nothing.

### Step 4 — Verify in a real browser (Playwright MCP), not by inspecting code
Publish each arm to the bench, sign in, load demo data, and check the DOMAIN checklist by driving the
UI. **Data persisted ≠ working** — an app can write a full dataset and still render nothing (both
FLOOR arms did). Score what the user actually sees. Capture console errors (app-attributable only)
and screenshots.

### Step 5 — Verdict (protocol v2) + record
`B` earns the tier when, on the claimed model strength, it passes **more domain checks** than `A`
(or equal at ≥20% fewer tokens) AND renders in the browser. Write it up in `results/aeb3-<pack>-*.md`
with: tokens, the checklist, the browser findings, and — for `frontier`/failed runs — the **exact
weak-model failure mode** (the warning). Update this table's row from `[I]` to `[M]`.

### The honest-negative rule
A run where both arms break, or where the pack crashes, is still a result: record it, keep the pack at
its current tier (or `preview`), and file the failure as the warning + any platform/aiDoc fix it
surfaced. `aeb3-pixi-perpack.md` is the model — it denied pixi a promotion and produced the two most
useful findings (doc-delivery gap; a shared read-key bug).

---

## Add your own proof (anyone, any model — the point is it's easy)

The proof ledger grows by contribution. To add a proof for pack `<P>` on model `<M>`:

1. **Fetch the shared test set:** `specs/<P>.spec.md` + `specs/<P>.checklist.md` (if none exists,
   write one and commit it under `specs/` first — then it's reusable by everyone after you).
2. **Run the A/B on `<M>`** (Steps 2–4 above): control (packs stripped) vs treatment (packs shown),
   one shot each, publish both to a bench node, drive them in a browser against the checklist.
3. **Write the evidence file** `results/aeb3-<P>-<M-slug>.md`: the model used, tokens, the filled
   checklist, browser findings, screenshots, and — if it failed — the exact failure mode.
4. **Append the proof row** to this file's "Proven on" cell for `<P>` (model → verdict → evidence
   link) and, if it changes the strongest passing tier, update the `Tier`.

That's the whole loop: same spec + same checklist, one new results file, one appended row. Because the
test set is fixed and shared, a proof from model X and a proof from model Y are directly comparable —
the ledger becomes a "works on / fails on" matrix per pack that builders can pick from.

**Helper (shipped):** `cd aimeat && pnpm aeb:prove <pack> --model <id> [--url <node>]` scaffolds a run
under `tools/aeb/runs/<pack>/` — the A (packs-hidden) and B (packs-shown) build-prompt variants, the
shared test set (spec + checklist), and a `results-stub.md` to fill. So step 1 collapses to one
command; you still run the two arms on your model, verify in a browser, fill the stub, and append the
`proofs` row. (`tools/aeb/runs/` is gitignored — it's scratch; the durable artifacts are the
`results/*.md` you write and the appended proof row.)

**The check without a person (since 2026-12-19):** a test set may carry a third file,
`specs/<P>-smoke.checks.json`, and then `cd aimeat && pnpm aeb:check <pack> --arm A|B --file <app.html>`
does the browser half by itself, the same way for both arms. It publishes the built app to the
session's sandbox (`pnpm sandbox`), reads the publish answer (a refusal, and the node's own
`hand-rolled` hint), checks the source against the set's `static` rules (what the page must load,
which calls it must make, what it must never contain), and drives a headless browser: no console
error, every `AIMEAT.x.y(` call in the source is a function on the loaded page, and the set's
steps in order (`expect` a JavaScript expression, `click`, `fill`, `press`, `wait`, `reload`). It
writes `runs/<pack>/result-<arm>.json` and exits 0 when every check passed. A set written this way
is a SMOKE set: it says whether a model loads and uses the library correctly from its guide, which
is a `proofs` row with `testSet: '<P>-smoke'`. It is not the protocol v2 verdict that moves a pack
from preview to stable; that still needs a task with real domain rules and a person's reading.

---

## What the tiers imply for the prompt pipeline (proposal, not yet built)

- `any` packs: advertise freely to every model; the one-line blurb is enough.
- `frontier` packs: when the target model is weak, either **inline the breaking-API idiom** in the
  build-prompt pack list, or hard-require "fetch this pack's ai_doc — the API you know is removed."
  (Candidate: an optional `apiCaveat` field on the registry entry that the prompt inlines for these.)
- `needs-doc` packs: the pipeline should *force* the ai_doc fetch before first use.

Encoding this on the `LibraryPack` registry entry (surfaced in `GET /v1/library-packs`) is the natural
next step. Proposed optional fields — a pack with none simply ships unlabelled, exactly as today:

```ts
modelTier?: 'any' | 'frontier' | 'needs-doc';   // strongest proven strength (derivable from proofs)
proofs?: Array<{
  model: string;            // e.g. 'claude-haiku-4-5', 'claude-opus-4-8'
  verdict: 'pass' | 'fail';
  testSet: string;          // 'pixi' → specs/pixi.spec.md + .checklist.md
  evidence: string;         // 'results/aeb3-pixi-perpack.md'
  tokens?: number;
  date: string;
}>;
```

Then `GET /v1/library-packs` exposes, per pack, **which models it's proven on** — so a client (or the
build pipeline) can filter "packs proven to work on the model I'm about to use". Adding a proof from a
new model = appending one `proofs` entry + committing one `results/*.md`.

**SHIPPED 2026-07-17:** `modelTier`, `proofs[]` (typed `PackProof`) and `apiCaveat` are live fields on
`LibraryPack` (src/data/library-packs.ts), populated from the evidence above, exposed in both the
index and detail of `GET /v1/library-packs`, and E2E-guarded (a `frontier` pack MUST carry an
`apiCaveat`; proof rows must point at a `results/` file). The build-app prompt now **inlines each
frontier pack's `apiCaveat`** (a ⚠ line) so a doc-skipping model still gets the breaking idiom — this
is the fix for the pixi-perpack "delivery gap" finding. An unlabelled pack still ships exactly as
before. The `specs/` + `results/` + this table remain the human-readable ledger; the fields make it
queryable at runtime.
