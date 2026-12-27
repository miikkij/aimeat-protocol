/**
 * @file src/services/extension/ctx-contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE CONTRACT a sandboxed extension script is written against: the `ctx` object it is
 *   handed, what a write reports back, the limits one run may have, and the hash helper the guest
 *   gets for free.
 *
 *   Its own file because extension-runtime.ts reached the 800-line ceiling. A pure extraction — the
 *   declarations are unchanged and extension-runtime.ts re-exports every one of them, so nothing
 *   that imports them had to move — and a coherent one: everything here describes what a SCRIPT
 *   sees, while what stayed behind is how the QuickJS runtime is built, guarded and torn down.
 * @structure MemoryWriteResult · ExtensionCtx · EXT_HASH_REFERENCE_JS · ExtensionLimits
 * @usage import type { ExtensionCtx } from './runtime.js';  // unchanged
 * @version-history
 *   2026-12-27 — MemoryWriteResult, WorkspaceCreateSpec, ExtensionCtx moved to
 *     extension-record/ctx-contract.ts (folder boundaries).
 *   2026-12-27 — ExtensionLimits moved to extension-record/limits.ts (folder boundaries).
 *   2026-12-26 — `person`: the extension's own space in the person's memory and the reads the person allowed.
 *   2026-12-25 — `workspace.appendRows` takes `expectedUpdatedAt` on a row and answers `updatedAt`.
 *   2026-12-20 — ctx.caller.app: the hosted app an app grant's call came from (`owner/file.html`),
 *     read from the grant record; null for every other caller (audit finding F-ba3dfaa0e2).
 *   2026-12-14 — `workspace.createWorkspace` and `workspace.addSpace`, as the caller, with manifest
 *     `workspace.structure` (services/extension/internal/workspace.ts).
 *   2026-12-12 — `ai.fn(ref, input, opts)`: an AI function by name, as the installer (AI functions phase 2).
 *   2026-12-08 — `fetch` takes `attest`: the node-signed caller claim in the AIMEAT-Caller header.
 *   2026-12-01 — ctx.caller.purchases: the paid purchases a call presented, of the gated app.
 *   2026-11-09 — ctx.changed({ owners }): the extension's live domain to named owners' open pages.
 *   2026-11-01 — ctx.caller.party: a person registered to the gated app, with no account (WP9d).
 *   2026-10-30 — ctx.files.read answers `visibility` and `workspaceRef`.
 *   2026-10-25 — ctx.email's comment: one recipient per message and the hourly allowance (secaudit2026oct22, lead 325).
 *   2026-10-18 — ctx.ai.result(jobId): the answer of a job this extension started, for its installer.
 *   2026-10-18 — ctx.caller.anonymous (a visitor on a public action), ctx.caller.adult (verified
 *     adult yes/no, method, time) and ctx.caller.subscriptions (Comicland v3 A-7, A-3, A-5).
 *   v1.11.0 — 2026-10-24 — `fetch` takes `responseType: 'base64'` and answers `base64`: a binary
 *     body intact (jussil riistakartta, support thread 1ac0a199).
 *   2026-10-16 — ExtensionLimits.wallClockMs: the wall-clock limit of a whole run (QA audit S7-02).
 *   v1.10.0 — 2026-10-13 — `ctx.calendar`: the calendar library's computation as host calls
 *     (services/extension-calendar.ts).
 *   v1.9.0 — 2026-10-13 — `ctx.workspace.readRow`: one row by its id, under the same rule as
 *     `readRows`. An extension that had a row id read pages of rows to find it. `fetch` takes
 *     `timeoutMs`, the script's own deadline for one call.
 *   v1.8.0 — 2026-10-09 — `fetch` takes `gunzip`, and ExtensionLimits carries `fetchMaxBytes`: the
 *     manifest's `limits.fetch_max_mb`, the ceiling one answer is read under, raw and inflated.
 *   v1.7.0 — 2026-10-09 — `ctx.workspace.archiveRecords`: archive many records of one space in one
 *     call, under the archive route's creator-or-admin rule (services/archive/archive.ts).
 *   v1.6.0 — 2026-10-08 — `ctx.workspace.appendRows` and `readRows`: a row space that names the
 *     extension, also on a schedule or a workflow step (services/extension-workspace.ts).
 *   v1.5.0 — 2026-10-06 — `ctx.workspace.publishRecords` and `deleteRecords`: a batch of records in
 *     one host call (services/workspace-tool-ops.ts).
 *   v1.4.0 — 2026-09-28 — `ctx.ai.start` takes `role`, the AI role the job's call runs as.
 *   v1.3.0 — 2026-09-28 — System 2 plan, V5: `ctx.ai.start` takes `op` (text, image, transcribe),
 *     `provider`, `audio_key`, `language` and `size`, the fields POST /v1/ai/jobs takes.
 *   v1.2.0 — 2026-09-06 — `fetch` takes a third, host-only argument. The VM bridge had written its
 *     own fetch precisely because it had nowhere to hand the run's deadline and its teardown signal,
 *     and that copy then drifted from this one; the argument is what lets the bridge call the
 *     capability instead of reimplementing it. A guest cannot supply it: the bridge crosses JSON.
 *   v1.1.0 — 2026-09-06 — `caller.scopes`: the permission words the calling credential carries. A
 *     script could name its caller and not tell a read-only agent from an unrestricted one, so an
 *     action that writes outward had no way to hold a scope word the way a route does.
 *   v1.0.0 — 2026-08-31 — Extracted from extension-runtime.ts (pure extraction; no behaviour change).
 */

/**
 * The EXACT source of `ctx.hash`, exported so an app that must agree with an extension on a
 * derived value can run the identical function in the browser.
 *
 * Why this exists: the sandbox has no `crypto.subtle`, so an extension author reaches for a
 * hand-rolled hash while the browser side reaches for SHA-256, and the two silently disagree. That
 * is not hypothetical — it shipped: an app and its extension hashed the same spreadsheet inputs
 * differently, so every value the app computed looked stale to the server and would have been
 * recomputed and re-charged forever. One published function, usable verbatim on both sides.
 *
 * FNV-1a style, 64 bits as two 32-bit lanes. Not cryptographic: use it for cache keys, change
 * detection and content identity, never for signatures or secrets.
 */
export const EXT_HASH_REFERENCE_JS = `function aimeatHash(s) {
  s = String(s);
  var h1 = 0x811c9dc5, h2 = 0x01000193;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charCodeAt(i);
    h1 = (h1 ^ ch) >>> 0; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 ^ (ch + i)) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
}`;

