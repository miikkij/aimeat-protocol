# Organism template bundles

A **template bundle** turns a bare organism into a governed *workspace* of a given `kind`
(the shipped one is `project`). A bundle is **pure data** — no backend route is specific to it:

```
docs/csm-bundles/{kind}/
  ├── <type>.csm.yaml     # one CSM per object type (the shape, the single shape system)
  └── manifest.template.json   # the manifest skeleton wiring the types together
```

AIMEAT stays generic. There is **no project router** and **no per-object-type endpoints**.
Object records are read/written through the generic memory API and validated by their CSM-compiled
JSON Schema; the manifest is just a memory record validated by the global `organism.*.meta.manifest`
schema. A different `kind` (e.g. a Finnish `tutkimus` with `tavoite`/`hypoteesi`) is another bundle
on the **same** engine — the core never enumerates `goal`/`plan`/`deliverable`.

The [CSM parser limits](../../../docs/csm-spec.md#current-parser-limits) also
apply to these runtime assets. Validate the compiled schema when changing a bundle.

## What's seeded at startup

- The **manifest-format schema** (`organism.*.meta.manifest`, wildcard prefix) — every manifest
  write is validated against it (`services/csm/manifest-schema.ts`).
- Each bundle's object CSMs are registered **globally**, so their compiled schemas are fetchable
  through the existing CSM API (`services/csm/template-bundles.ts`). A copy nobody replaced follows
  the build that starts the node; a copy replaced on the node is kept:
  - `GET /v1/csm/project-goal` → the CSM + `json_schema_key`
  - `GET /v1/memory/csm.project-goal/schema` → the compiled JSON Schema

## Applying a bundle to an organism (existing endpoints only)

A client or agent applies a bundle with the generic schema + memory APIs — there is **no apply
route**. This recipe fills the organism's own root. A named workspace inside the organism takes its
manifest and schemas in one call, `POST /v1/organisms/{id}/workspaces` (over MCP,
`aimeat_workspace_create`). Given an organism `{id}` the caller created:

1. **Register each object type's organism-scoped schema** (so writes to that namespace are
   validated). For every memory-backed `objectTypes[]` entry in the manifest, take the bundle CSM's
   compiled schema and register it at the organism namespace:

   ```http
   PUT /v1/memory/{organism.{id}.meta.goals}/schema
   { "schema": <compiled goal schema>, "apply_to": "prefix", "schema_mode": "strict" }
   ```

   Repeat for `meta.plans`, `shared.deliverables`, `meta.decisions`, `shared.resources`.
   (`task` is backed by the task system — no memory schema.)

2. **Write the manifest** — fill `__ORGANISM_ID__`, `__NAME__`, `__SUMMARY__` in
   `manifest.template.json` and store it:

   ```http
   POST /v1/memory
   { "key": "organism.{id}.meta.manifest", "value": <manifest>, "visibility": "private" }
   ```

3. **Write a readme** (markdown, no schema) at `organism.{id}.meta.readme`, then start writing
   object instances (`organism.{id}.meta.goals.{gid}`, …) — each validated by step 1's schema.

## Workspace access (consent)

`meta.*`/`shared.*` reads and writes ask one rule (`services/place/namespace-access.ts`). The caller's
person must be an active member, and only an organism creator or admin writes `meta.*`, so a plain
member's write to `meta.decisions` is refused although the manifest gives it `writeRole: member`.
A person signed in themselves needs no grant, and neither does an agent of an organism creator or
admin. An agent of any other member needs an active grant, made by that member or one of their
agents: `organism.{id}.**` → recipient `organism.{id}` (created via `POST /v1/consent`). Own
`member.{owner}.*` writes need no consent. A grant whose recipient is `organism.{id}` resolves for
any active member, which is what lets fellow members read the records its maker wrote.

## Reading the workspace

```http
GET /v1/organisms/{id}/workspace
```

Membership-gated; returns `{ manifest, readme, apps, objects: { <typeName>: [...] }, drafts,
decisions, resources, todos }`, following whatever `objectTypes` the manifest declares. Add
`?ws={workspace}` to read a named workspace.
