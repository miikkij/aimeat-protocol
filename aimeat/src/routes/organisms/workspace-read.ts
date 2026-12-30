/**
 * @file src/routes/organisms/workspace-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Manifest-driven workspace read + read-only projections: the aggregated workspace read,
 *   OKF overviews, structure graphs, dangling-refs scan, structure timeline, content search, and the
 *   comments/threads endpoints. Extracted from src/routes/organisms.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-30 — POST /:id/comments/batch reads each comment as GET /:id/comments does (storedComment), so one
 *     of another form no longer ends the answer (security review portion 98, V1-15).
 *   2026-12-27 — POST /comments answers 413 QUOTA_EXCEEDED for a comment its writer's storage limit does
 *     not take, and nothing of it is stored (security review portion 72, item 10).
 *   2026-12-25 — GET /:id/workspace?space=a,b answers the records of those spaces alone, with the manifest: a
 *     page that shows two kinds no longer reads every value of the workspace at each change.
 *   2026-12-25 — commentPrefix is imported from services/place/comment-thread.ts, where it moved; no change in behaviour.
 *   2026-12-23 — GET /:id/workspace gives the readme's content risk marks to an AI reader
 *     (`readme_content_risk`) and no readme that is held from it, and never a `_contentRisk` that a writer
 *     stored in a value (security review portion 41).
 *   2026-12-13 — The instruction block, the workspace overview, the organism graph, the workspace graph,
 *     the dangling-refs scan and the structure timeline ask organismMemberGate for the organism and the
 *     membership instead of a copy of its rule each; every answer, code and message is the same
 *     (coherence review 2026-12-13, remark 1; pinned by e2e-organism-member-kinds).
 *   2026-12-13 — GET /:id/structure/history asks an ecosystem app the read decision for every workspace:
 *     the manager shortcut is about the owner and skipped the app's data-area check (coherence review C3).
 *   2026-12-13 — GET /:id/structure/history: a change made only inside a workspace the caller may not
 *     read names no actor or time, an earlier one is left out, and `current.recordedAt` is then the time
 *     of the version the caller sees the same (history-view.ts, F-20e70d5a98).
 *   2026-12-13 — POST /:id/comments/batch runs the content risk read of GET /:id/comments: a comment held
 *     from AI readers reaches an AI reader with its marks and no body, and the answer carries the warning
 *     line (F-ddd745295a).
 *   2026-12-13 — GET /:id/workspace with no ws builds its spaces from the organism manifest the read
 *     was decided on, the copy that counts, not from the last copy the scan held (F-3d481db4d2).
 *   2026-12-12 — POST /:id/comments/batch takes at most 500 targets in 50 workspaces (400 past either)
 *     and 240 requests a minute per caller (unit review 2026-12-10, F-189411f890).
 *   2026-12-11 — GET /:id/structure/history reads the structure record that counts, and shows a
 *     workspace the caller may not read by its id and name only, with change lines that do not count
 *     inside it (services/structure/history-view.ts, F-dffed8c1b9).
 *   2026-12-08 — `rules` carries workflow_agent_model beside member_changes (services/workspace/meta.ts).
 *   2026-12-05 — `_writtenBy` of a copy the organism holds itself is the writer its tag names
 *     (recordWriter): a member who left, or the erasure pseudonym of an erased account.
 *   2026-11-22 — ?format=md on the two overviews and ?format=txt on the instruction block set their
 *     text content type with res.set and nosniff before the body; res.type was not read as a content
 *     type by CodeQL's reflected-XSS query (alert 1832).
 *   2026-11-21 — GET /v1/organisms/:id/overview answers the organism's own `objectives` beside the
 *     Markdown, which now opens with them (services/structure/overview.ts).
 *   2026-11-21 — POST /comments hands the config to addComment (content risk marks at the shared-write
 *     point); GET /comments carries each comment's content_risk to an AI reader.
 *   2026-11-13 — GET /v1/organisms/:id/overview and GET /v1/organisms/:id/search ask
 *     services/organism-read/member.ts, the organism read and the membership rule
 *     aimeat_organism_overview and aimeat_organism_search ask; POST, GET and DELETE /:id/comments ask
 *     services/organism-read/comments.ts, as the comment tools do. The answers are unchanged
 *     (structure programme 2026-11, unit 2b).
 *   2026-11-04 — GET /v1/organisms/:id/workspace answers `truncated: true` when the workspace holds
 *     more rows than one read loads (5 000); those rows were left out with nothing to say so (codebase
 *     analysis 2026-11-03, item C7).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/organisms.ts (max-file-lines)
 *   v1.1.0 — 2026-07-15 — Org managers (creator/admin) pass the workspace read gate automatically —
 *     an org admin reads every workspace under the organism without a per-workspace grant.
 *   v1.2.0 — 2026-07-16 — Workspace read scans exclude `.version.N` rows in SQL (excludeVersionRows):
 *     the read never surfaces history, so loading every historic full-copy value was pure waste.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 3: the workspace read attaches `_aiProvenance` /
 *     `_aiProvenanceUrl` to each record that has one (same underscore convention as `_version`),
 *     batched per read, so the record viewer can render the visible AI label at first paint.
 *   v1.4.0 — 2026-08-01 — TARGET-058 Phase 4 step 0b: that batch is now ONE query
 *     (loadServedProvenanceMany) instead of one lookup per distinct id. The N+1 grew with the
 *     workspace rather than with the traffic, so the busiest workspaces paid the most for it.
 *   v1.5.0 — 2026-08-14 — SECURITY: POST /v1/organisms/:id/comments is gated by
 *     requireScope('organism:write'). requireRoleOrScope('agent', …) admitted every agent on its
 *     role before reading the word, so the permission bound the MCP tool surface and not this door.
 *   v1.6.0 — 2026-09-03 — The workspace read returns `schemas`: the JSON Schemas locked on its
 *     records spaces, keyed by namespace. Locks live in the schema store rather than in the
 *     manifest, so a caller could REPLACE a schema it had no way to read first — and the advice in
 *     the tool that replaces them was to fetch GET /v1/memory/{key}/schema, which an MCP-only agent
 *     cannot call. Empty when the caller cannot read the workspace.
 *   v1.7.0 — 2026-09-24 — The workspace read gates on, and answers with, the copies of the manifest,
 *     readme and apps records that count (services/workspace-meta.ts workspaceMetaReader) instead of
 *     the first copy the scan returned for the gate and the last one for the answer.
 *   v1.8.0 — 2026-10-08 — POST /v1/organisms/:id/comments records provenance for the comment body
 *     (provenanceForWrite: an `ai_provenance` declaration or an `ai_provenance_id` from the body, else
 *     the node's stamp for an agent writer) and answers with `ai_provenance_id`. It stamped nothing,
 *     so an agent's comment over REST read as a person's (aiprov E8).
 *   v1.9.0 — 2026-09-29 — The workspace read loads through services/workspace-content.ts, the one
 *     loader readWorkspaceOp uses too: decideWorkspaceRead makes the decision (which adds Gate 0, an
 *     agent the organism does not list), and the classification reader passes the records (TARGET-082).
 *     The overviews, the graphs and the instruction block pass the caller's reader too.
 *   v1.10.0 — 2026-09-29 — TARGET-082 V4: GET /comments and GET /workspace/dangling-refs hand the
 *     caller's ContentReader to listComments and scanOrganismDanglingRefs; POST /comments/batch passes
 *     its comment records through the same reader.
 *   v1.11.0 — 2026-09-29 — TARGET-082 review: the workspace read tells an AI which records carry a
 *     warning classification (`_classificationWarning` on each, `classificationWarnings` over the
 *     read), and GET /structure/history passes the current record and its versions through the reader.
 *   v1.12.0 — 2026-09-30 — DELETE /comments/:commentId takes organism:write, as POST does, instead of
 *     role 'agent', which refused an app grant; its checks move to deleteComment() in
 *     services/organism-comments.ts, which adds the workspace read gate POST has. Reported from
 *     an organisation node, 2026-09-29.
 *   v1.8.0 — 2026-09-25 — The workspace read carries `rules` (how the workspace takes a member's
 *     change) and `sections` (each document space's section index, the copy that counts) to a caller
 *     who can read the workspace.
 *   v1.13.0 — 2026-10-16 — The workspace read carries `opened`, the day each page was last opened
 *     (services/workspace-opened.ts), to a caller who can read the workspace.
 *   v1.14.0 — 2026-10-16 — A published page or record an open share serves to anyone carries the
 *     label it owes there (`_aiProvenance` decided as public, sharedPublishedProvenanceIds). Each
 *     item carries `_writtenBy`, the account that holds it, for a member to read who made a page.
 *   v1.15.0 — 2026-10-27 — POST /v1/organisms/:id/comments checks its body with validateBody
 *     (models/write-body-schemas.ts): a too-long or junk value is a 400 naming the field.
 *   2026-11-01 — GET /v1/organisms/:id/workspace reads a record's id from the end of its key
 *     (spaceRowAt), so a record or page whose id holds a dot is listed under its whole id; it was
 *     left out (secaudit2026oct31w2 round 10b, dotted record ids).
 *   2026-12-23 — GET /v1/organisms/:id/workspace asks the risk marks for each published copy and draft it
 *     gives an AI reader: `_contentRisk` on the item, `content_risk_warning` over the answer, and no
 *     words of an item held from that reader; GET /v1/organisms/:id/search does the same on its hits
 *     (security review portion 41, C2).
 *   2026-12-29 — The names of `?space=` are compared through a set (security review, M-1).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import { validateBody } from '../../models/schemas.js';
import { CommentCreateBody } from '../../models/write-body-schemas.js';
import type { AiProvenanceRecordRow, Storage, MemoryRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { isGEAI, resolveIdentity } from '../../utils/gaii.js';
import {
  readWorkspaceSchemas, normalizeMemberChangeRule, DEFAULT_MEMBER_CHANGE_RULE, normalizeWorkflowAgentModelRule, DEFAULT_WORKFLOW_AGENT_MODEL_RULE,
} from '../../services/workspace/meta.js';
import { isMemoryBackedSpace } from '../../services/place/meta-read.js';
import { readStoredSections } from '../../services/workspace/operations/sections.js';
import { spacePrefixesOf, spaceRowAt } from '../../services/place/record-key.js';
import { workspaceRowIndex } from '../../services/workspace-rows/row-service.js';
import { emitChange } from '../../services/event-bus.js';
import { searchOrganismContent } from '../../services/organism/operations/search.js';
import { scanOrganismDanglingRefs } from '../../services/workspace/dangling-refs.js';
import { canAccessWorkspaceComments, addComment, byCommentTime, CommentRefused, listComments, storedComment, type WorkspaceComment } from '../../services/organism/operations/comments.js';
import { commentPrefix } from '../../services/place/comment-thread.js';
import { riskForRead, recordsForReader, commentRiskItems, withRisk } from '../../services/content/risk-read.js';
import { withoutRiskMark } from '../../services/content-risk/risk-echo.js';
import { commentWorkspace, deleteCommentIn } from '../../services/organism-read/comments.js';
import { buildOrganismOverview, buildWorkspaceOverview, collectWorkspaceSummary } from '../../services/structure/overview.js';
import { listWorkspaces } from '../../services/place/workspace-list.js';
import { buildInstructionBlocks } from '../../services/node-docs/hello-mcp.js';
import { collectOrganismGraph, collectWorkspaceGraph } from '../../services/structure/graph.js';
import { updateOrganismStructure, structureKey, readStructureRecord } from '../../services/structure/snapshot.js';
import { structureTimelineFor } from '../../services/structure/history-view.js';
import { canReadWorkspace as canReadWorkspaceOf, isOrgManager } from '../../services/access-guard.js';
import { loadServedProvenanceMany } from '../../services/ai/provenance-marks.js';
import { provenanceForWrite, ProvenanceScopeError } from '../../services/ai-provenance/provenance.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { provenanceWriteEcho } from '../../services/ai/provenance-echo.js';
import { fresherRec } from './shared.js';
import { sharedPublishedProvenanceIds } from '../../services/workspace/shared-provenance.js';
import { loadWorkspaceContent } from '../../services/workspace-read/content.js';
import { readerFor } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { classificationWarningOf } from '../../services/classification/present-memory.js';
import { logger } from '../../utils/logger.js';
import { readOpened } from '../../services/workspace/operations/opened.js';
import { organismMemberGate } from '../../services/organism-read/member.js';
import { callerOf } from '../../middleware/caller.js';
import { recordWriter } from '../../services/place/own-namespace.js';

export function registerOrganismWorkspaceReadRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  /* ── GET /v1/organisms/:id/workspace — Manifest-driven workspace read ──
   *
   * Generic over ANY manifest: reads `organism.{id}.meta.manifest`, then for each
   * memory-backed `objectTypes[]` it declares, returns the records under that namespace.
   * Works identically for a `kind:'project'` or a `kind:'research-study'` / Finnish
   * `kind:'tutkimus'` manifest — the core enumerates whatever the manifest declares,
   * never a hardcoded type list.
   *
   * Access: the caller must be an active member (or an organism agent) — non-members 403.
   * Each non-owned record is then gated through the shared `authorizeRead` guard, so a
   * member only sees records their consent/visibility allows (own records pass directly).
   */
  router.get('/v1/organisms/:id/workspace', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    // A workspace is scoped under organism.{id}.w.{ws}. — one organism holds many workspaces.
    // (No ws → legacy organism-level root, kept only so an un-scoped call still reads something.)
    const ws = typeof req.query.ws === 'string' ? req.query.ws : undefined;
    // Archived content is excluded by default (the AI working set); ?includeArchived=true surfaces it
    // — the explicit "look in archive" escape hatch. ?archived=only reads ONLY archived content.
    const archived = req.query.archived === 'only' ? 'only' : (req.query.includeArchived === 'true' ? 'include' : undefined);
    // ?space=a,b (names or namespaces): only these spaces' records, and none of the workspace's other parts.
    const only = ws && typeof req.query.space === 'string' ? req.query.space.split(',').map(s => s.trim()).filter(Boolean) : undefined;

    // A workspace is SHARED: authorization is at the workspace level, not per record. If the caller can
    // read the manifest (they created it, are a same-owner agent, hold a viewer/contributor grant, or
    // manage the organism), they see ALL of the workspace's content, whoever wrote it. If not, they see
    // nothing (org membership alone is discovery-only). The one loader (services/workspace-read/content.ts)
    // loads, decides (decideWorkspaceRead) and passes the classification reader; this route shapes.
    const contentReader = readerFor({ storage, config }, req.auth);
    const got = await loadWorkspaceContent({ storage, config }, contentReader, {
      sub: req.auth!.sub, ownerName: req.auth!.owner, accessorGaii: resolveIdentity(req.auth!, config.nodeId),
    }, { organismId: id, ws, archived, ...(only ? { spaces: only } : {}) });
    if (!got.ok) {
      res.status(got.status).json(error(config.nodeId, got.code, got.message));
      return;
    }
    const nsRoot = got.root;
    // A workspace's meta records are the copies that count (services/workspace/meta.ts), not the
    // first or the last the scan holds; the organism root keeps its own manifest as before.
    const reader = got.meta;
    const metaOf = async (rel: string, from: MemoryRecord[]): Promise<MemoryRecord | undefined> =>
      (reader ? await reader.pick(ws!, rel, from) : null) ?? undefined;
    const manRec = got.manRec ?? undefined;
    const canReadWorkspace = got.canRead;
    const readable: MemoryRecord[] = got.items;
    const byKey = new Map(readable.map(r => [r.key, r]));

    // TARGET-058: the provenance records attached to anything in this workspace, in ONE query for
    // the whole read. It used to be one lookup per distinct id — an N+1 that grew with the workspace
    // rather than with the traffic, so the busiest workspaces paid the most. Empty on a workspace
    // nothing agent-written touched, which is the common case. What an open share serves to anyone
    // is public, and a member sees the label it owes there (sharedPublishedProvenanceIds).
    // The manifest the read was decided on, on the organism root too: the root took the last copy
    // the scan held, which could be a demoted admin's own copy and so name the spaces read (F-3d481db4d2).
    const manifestRec = canReadWorkspace ? manRec : undefined;
    const manifest = (manifestRec?.value as Record<string, unknown> | undefined) ?? null;
    const alsoPublic = ws && manifest
      ? await sharedPublishedProvenanceIds(storage, config, id, ws, manifest, readable)
      : undefined;
    const provenanceById = await loadServedProvenanceMany(
      storage, config, readable.map(r => r.aiProvenanceId), { alsoPublic });
    const readmeRec = reader ? await metaOf('meta.readme', readable) : byKey.get(`${nsRoot}meta.readme`);
    // Apps pinned to this workspace (meta.apps binding record) — presentation/launch-context only.
    const appsRec = reader ? await metaOf('meta.apps', readable) : byKey.get(`${nsRoot}meta.apps`);
    const apps = ((appsRec?.value as { apps?: unknown[] } | undefined)?.apps) ?? [];
    // How the workspace takes a member's change (services/workspace/meta.ts `member_changes`), and each
    // document space's section index: the copies that count. The page reads the sections here, where
    // its own memory read saw only the caller's copies and so showed a member an empty tree.
    const rulesValue = reader && canReadWorkspace ? (await metaOf('meta.rules', readable))?.value as { member_changes?: unknown; workflow_agent_model?: unknown } | undefined : undefined;
    const rules = reader && canReadWorkspace
      ? {
        member_changes: normalizeMemberChangeRule(rulesValue?.member_changes) ?? DEFAULT_MEMBER_CHANGE_RULE,
        workflow_agent_model: normalizeWorkflowAgentModelRule(rulesValue?.workflow_agent_model) ?? DEFAULT_WORKFLOW_AGENT_MODEL_RULE,
      }
      : null;
    const sections: Record<string, unknown[]> = {};
    if (reader) {
      for (const ot of (manifest?.objectTypes as Array<Record<string, unknown>> | undefined) ?? []) {
        if (typeof ot.name !== 'string' || !(ot.mode === 'document' || (!ot.mode && ot.kind === 'document'))) continue;
        const rec = await metaOf(`meta.sections.${ot.name}`, readable);
        if (rec) sections[ot.name] = readStoredSections(rec.value);
      }
    }

    // Build the generic objects map from whatever objectTypes the manifest declares.
    // Versioning convention: each instance is one key, optionally suffixed `.draft` (working
    // copy), `.latest` (published), or `.version.N` (history). The current value is `.latest`
    // (falling back to a bare unsuffixed write); drafts are surfaced separately; versions are
    // history (hidden here — list `…{instance}.version.*` via the memory API to read them).
    const objectTypes = (manifest?.objectTypes as Array<Record<string, unknown>> | undefined) ?? [];
    const objects: Record<string, unknown[]> = {};
    const drafts: Record<string, unknown[]> = {};
    const prefixes = spacePrefixesOf(nsRoot.slice(0, -1), objectTypes);
    const named = only ? new Set(only) : null;
    type Slot = { bare?: MemoryRecord; latest?: MemoryRecord; draft?: MemoryRecord };
    const spaces: Array<{ name: string; instances: Map<string, Slot> }> = [];
    for (const ot of objectTypes) {
      const name = typeof ot.name === 'string' ? ot.name : undefined;
      const namespace = typeof ot.namespace === 'string' ? ot.namespace : undefined;
      if (!name || !namespace || !isMemoryBackedSpace(ot)) continue;
      if (named && !named.has(name) && !named.has(namespace)) continue;
      const nsPrefix = `${nsRoot}${namespace}.`;
      const instances = new Map<string, Slot>();
      for (const r of readable) {
        // The id is read from the end of the key (spaceRowAt), so a record whose id holds a dot is
        // read under its whole id; split on the first dot it was an empty slot and left out
        // (secaudit2026oct31w2 round 10b). A key of a longer namespace is left to that space.
        const row = spaceRowAt(r.key, nsPrefix, prefixes);
        if (!row || row.copy === 'version') continue;   // history, skip
        const slot = instances.get(row.id) ?? {};
        // Keep the FRESHEST per (instance, role): a key forked into duplicate-owner copies (a GHII + a
        // legacy agent GAII) must surface the current value, never a stale lower-version duplicate.
        if (row.copy === 'bare') slot.bare = fresherRec(slot.bare, r);
        else if (row.copy === 'draft') slot.draft = fresherRec(slot.draft, r);
        else slot.latest = fresherRec(slot.latest, r);
        instances.set(row.id, slot);
      }
      spaces.push({ name, instances });
    }
    // What the risk marks say of each copy this answer gives an AI reader, asked once for the whole
    // read (services/content/risk-read.ts). A person in the browser gets no field and every word.
    const copies = spaces.flatMap(s => [...s.instances.values()].flatMap(slot =>
      [slot.latest ?? slot.bare, slot.draft].filter((r): r is MemoryRecord => r !== undefined)));
    // The readme is asked with them: its answer has a field of its own, because its value is a text.
    const readmeAsked = ws && readmeRec ? readmeRec : undefined;
    const asked = await recordsForReader({ storage, config }, callerOf(req, config.nodeId, storage), readmeAsked ? [...copies, readmeAsked] : copies);
    const riskOf = new Map(asked.records.map(r => [r.record, r.risk]));
    const readmeRisk = readmeAsked ? riskOf.get(readmeAsked) : null;
    const readme = readmeRisk?.held ? null : readmeRec?.value ?? null;
    for (const { name, instances } of spaces) {
      // Surface the record's timestamps on the returned value (when it's an object) as `_createdAt`/
      // `_updatedAt`/`_version` — so a client can show "created / last saved / published" without an
      // extra read. Underscore-prefixed so they never collide with manifest-declared fields; the
      // write paths re-pick {id,title,markdown}/form fields, so these are never persisted back.
      //
      // `_aiProvenance` (TARGET-058) rides the same convention. It is the whole reason the record
      // viewer can show a label at all: a workspace record is a memory record, so an agent-written
      // one already carries a Mint-3 stamp, and without it here the viewer would have to make a
      // second request per record to find out. It is the SERVED projection (AIMEAT_AI_PROVENANCE_
      // DETAIL applies) and the caller has already passed the workspace read gate above, which is
      // the authorization argument: provenance travels with the content it describes.
      //
      // `_contentRisk` carries the item's risk marks to an AI reader. An item held from this reader
      // stays in the list with its id, that field and the timestamps, and without its words.
      const withMeta = (rec: MemoryRecord, id: string): unknown => {
        const risk = riskOf.get(rec);
        // A `_contentRisk` stored in the value is not this read's answer, so it is not given.
        const v = risk?.held ? { id } : withoutRiskMark(rec.value);
        if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
        const prov = rec.aiProvenanceId ? provenanceById.get(rec.aiProvenanceId) : undefined;
        const warned = classificationWarningOf(rec);
        return {
          ...(v as Record<string, unknown>),
          // `_writtenBy`: the account that holds this copy (an agent's page is held in its owner's
          // name; its record's generator names the agent), so a member reads who made a page. For a
          // copy the organism holds itself, the writer its tag names: the member who left, or the
          // erasure pseudonym of an erased account (services/place/own-namespace.ts recordWriter).
          _createdAt: rec.createdAt, _updatedAt: rec.updatedAt, _version: rec.version, _writtenBy: recordWriter(rec),
          ...(prov ? { _aiProvenance: prov.record, _aiProvenanceUrl: prov.recordUrl } : {}),
          // TARGET-082: an AI shown a warning-classified record is told so, on the record it reads.
          ...(warned ? { _classificationWarning: warned } : {}),
          ...(risk ? { _contentRisk: risk } : {}),
        };
      };
      const current: unknown[] = [];
      const draftList: unknown[] = [];
      for (const [instanceId, slot] of instances) {
        const pub = slot.latest ?? slot.bare;
        if (pub !== undefined) current.push(withMeta(pub, instanceId));
        if (slot.draft !== undefined) draftList.push(withMeta(slot.draft, instanceId));
      }
      objects[name] = current;
      if (draftList.length) drafts[name] = draftList;
    }

    // Convenience aliases — generic, empty when the manifest declares no such type.
    const appendType = objectTypes.find(ot => ot.append === true);
    const decisions = appendType ? (objects[appendType.name as string] ?? []) : [];
    const resourceType = objectTypes.find(ot =>
      ot.name === 'resource' || (typeof ot.namespace === 'string' && ot.namespace.endsWith('resources')));
    const resources = resourceType ? (objects[resourceType.name as string] ?? []) : [];

    // todos — tasks linked to this organism by the memoryPrefix convention (no native
    // organismId on tasks). Best-effort: empty if none match.
    let todos: unknown[] = [];
    if (!only) try {
      const { tasks } = await storage.listAgentTasksByOwner(resolveIdentity(req.auth!, config.nodeId), { perPage: 200 });
      todos = tasks
        .filter(t => (t.resources?.memoryPrefixes ?? []).some(p => p.startsWith(`organism.${id}`)))
        .map(t => ({ id: t.id, title: t.title, status: t.status, todos: t.todos }));
    } catch (err) {
      /* best-effort: leave todos empty if the task store is unavailable */
      logger.warn('withMeta: continuing after a suppressed failure', { error: String(err) });
    }

    // ROW SPACES ANSWER WITH A COUNT, NEVER WITH ROWS. This read returns every memory value it
    // touches and caps at 5000 rows with no truncation signal, which is exactly what a space
    // holding a group's accumulated rows must not be subject to. One aggregate per row space
    // instead; the rows are read through /workspace/rows/:space.
    // Only inside a named workspace: a row space belongs to one, never to the organism at large.
    const rowSpaces = ws && !only ? await workspaceRowIndex({ storage, config }, id, ws, objectTypes) : {};

    // The JSON Schemas locked on this workspace's record spaces, keyed by namespace. Locks live in
    // the schema store rather than in the manifest, so without this a caller could replace a schema
    // it had no way of reading first. Empty when the caller cannot read the workspace.
    const schemas = canReadWorkspace && !only ? await readWorkspaceSchemas(storage, id, ws) : {};
    // The day each page was last opened (services/workspace/operations/opened.ts): the page view marks one
    // nobody opened or changed for six months and offers to archive it.
    const opened = ws && canReadWorkspace && !only ? await readOpened(storage, config, id, ws) : {};

    res.json(success(config.nodeId, {
      ...(asked.warning ? { content_risk_warning: asked.warning } : {}),
      manifest, readme, ...(readmeRisk ? { readme_content_risk: readmeRisk } : {}), apps, objects, drafts, decisions, resources, todos,
      ...(Object.keys(opened).length ? { opened } : {}),
      // Every warning-classified record this read showed an AI, the manifest and readme included.
      ...(contentReader.warnings.length ? { classificationWarnings: contentReader.warnings } : {}),
      ...(rules ? { rules, sections } : {}),
      ...(Object.keys(schemas).length ? { schemas } : {}),
      ...(Object.keys(rowSpaces).length ? { row_spaces: rowSpaces } : {}),
      // More rows than one read loads: `objects` is not the whole workspace (services/workspace-read/content.ts).
      ...(got.truncated ? { truncated: true } : {}),
    }, [
      { description: 'Read the manifest directly', method: 'GET', url: `/v1/memory/${encodeURIComponent(`${nsRoot}meta.manifest`)}` },
      { description: 'Write a draft record', method: 'POST', url: '/v1/memory' },
      { description: 'Publish a draft', method: 'POST', url: `/v1/organisms/${id}/publish` },
    ]));
  });

  /* ── GET /v1/organisms/:id/overview — OKF-style structure overview (Markdown) ──
   * A deterministic, size-bounded map of the whole organism: each workspace's space breakdown,
   * per-space counts and totals. Membership-gated; a workspace the caller can't read is listed by
   * name only. Generic: any client (an AI agent wanting a fast structural map, the portal UI) renders
   * the returned Markdown. ?format=md returns raw text/markdown; default returns the envelope. */
  router.get('/v1/organisms/:id/overview', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    // The organism and the membership rule: services/organism-read/member.ts, which
    // aimeat_organism_overview asks too.
    const gate = await organismMemberGate(storage, id, { sub: req.auth!.sub, owner: req.auth!.owner });
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    const includeArchived = req.query.includeArchived === 'true';
    const { markdown, workspaces, archivedWorkspaces, objectives } = await buildOrganismOverview(storage, config, { orgId: id, viewerGaii, includeArchived, reader: readerFor({ storage, config }, req.auth) });
    if (req.query.format === 'md') {
      // The content type is its own header call before the body: member-written titles in the
      // Markdown are never read as HTML, and nosniff keeps the browser from guessing otherwise.
      res.set('Content-Type', 'text/markdown; charset=utf-8');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(markdown);
      return;
    }
    // `objectives` are the organism's own (its manifest), with their KPIs resolved as the workspace
    // overview resolves a workspace's, so a consumer reads the direction without parsing Markdown.
    res.json(success(config.nodeId, { markdown, workspaces, archivedWorkspaces, objectives }, [
      { description: 'Drill into one workspace', method: 'GET', url: `/v1/organisms/${id}/workspace/overview?ws=<ws>` },
      ...(archivedWorkspaces && !includeArchived ? [{ description: 'Include archived workspaces', method: 'GET', url: `/v1/organisms/${id}/overview?includeArchived=true` }] : []),
    ]));
  });

  /* ── GET /v1/organisms/:id/instruction-block — the paste-into-your-AI's-instructions block ──
   * Generated from the organism's REAL structure (id, name, its actual workspaces and their
   * spaces), never from a template: an AI that reads it knows where things live before it asks,
   * which is the whole point. Three formats for three paste targets (CLAUDE.md, AGENTS.md, the
   * chat's own instructions field) plus where each one goes. Same membership gate as /overview.
   * ?lang=en|fi, ?format=txt → the chat-instructions variant as raw text. */
  router.get('/v1/organisms/:id/instruction-block', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }
    const organism = gate.organism;

    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    // Active workspaces only: an archived one is not where the next piece of work should land.
    const wss = (await listWorkspaces(storage, id)).filter(w => !w.archived);
    const workspaces = [];
    for (const w of wss) {
      // Per-workspace summary rather than the registry name alone, so the block carries the
      // spaces an agent will actually write into. Unreadable workspaces are listed by name only.
      const s = await collectWorkspaceSummary(storage, config, { orgId: id, ws: w.id, name: w.name, viewerGaii, reader: readerFor({ storage, config }, req.auth) });
      workspaces.push({
        id: w.id,
        name: s.name,
        description: s.readme ? s.readme.replace(/[#*`>\r\n]+/g, ' ').trim().slice(0, 140) : undefined,
        spaces: s.spaces.map(sp => sp.name),
      });
    }
    const blocks = buildInstructionBlocks(config, { orgId: id, orgName: organism.name || id, workspaces }, { lang });
    if (req.query.format === 'txt') {
      res.set('Content-Type', 'text/plain; charset=utf-8');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(blocks.chatInstructions);
      return;
    }
    res.json(success(config.nodeId, {
      organism_id: id,
      organism_name: organism.name || id,
      lang,
      workspaces,
      blocks: {
        claude_md: blocks.claudeMd,
        agents_md: blocks.agentsMd,
        chat_instructions: blocks.chatInstructions,
      },
      placement: blocks.placement,
    }, [
      { description: 'The full organism overview this block is generated from', method: 'GET', url: `/v1/organisms/${id}/overview` },
    ]));
  });

  /* ── GET /v1/organisms/:id/workspace/overview — OKF-style overview of ONE workspace (Markdown) ──
   * DEEP: per space the last N record/document titles + ids + counts (total always shown), so the
   * next targeted read goes straight to the id. Same workspace-level read gate as GET /:id/workspace.
   * Registered BEFORE /:id/workspace would be a concern, but that route has no extra path segment, so
   * the literal `/workspace/overview` is matched here first by Express. ?format=md → raw markdown. */
  router.get('/v1/organisms/:id/workspace/overview', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const ws = typeof req.query.ws === 'string' ? req.query.ws : '';
    if (!ws) { res.status(400).json(error(config.nodeId, 'MISSING_WS', 'Provide ?ws=<workspace id> (list them with GET /v1/organisms/:id/workspaces)')); return; }
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    const { markdown, readable, summary } = await buildWorkspaceOverview(storage, config, { orgId: id, ws, viewerGaii, reader: readerFor({ storage, config }, req.auth) });
    if (req.query.format === 'md') {
      res.set('Content-Type', 'text/markdown; charset=utf-8');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(markdown);
      return;
    }
    // `objectives` carries the measurability KPIs with their resolved `current` (computed from records
    // where source:from='records', else declared) so a consumer can check targets without parsing markdown.
    res.json(success(config.nodeId, { markdown, ws, readable, objectives: readable ? summary.objectives : [] }, [
      { description: 'Read the full workspace', method: 'GET', url: `/v1/organisms/${id}/workspace?ws=${encodeURIComponent(ws)}` },
    ]));
  });

  /* ── GET /v1/organisms/:id/graph — structured graph for the interactive mindmap ──
   * Deterministic JSON (organism → workspaces → spaces + members/agents) the client renders as a
   * clickable Mermaid diagram. Membership-gated like the overview; unreadable workspaces appear with
   * readable:false (name only). Generic projection of live state, never persisted. */
  router.get('/v1/organisms/:id/graph', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    const graph = await collectOrganismGraph(storage, config, { orgId: id, viewerGaii, reader: readerFor({ storage, config }, req.auth) });
    res.json(success(config.nodeId, { graph }, [
      { description: 'Graph one workspace', method: 'GET', url: `/v1/organisms/${id}/workspace/graph?ws=<ws>` },
    ]));
  });

  /* ── GET /v1/organisms/:id/workspace/graph — graph of ONE workspace (root = workspace) ──
   * Same workspace-level read gate as GET /:id/workspace. Registered before the bare /:id/workspace
   * so Express matches the literal `/workspace/graph` first. */
  router.get('/v1/organisms/:id/workspace/graph', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const ws = typeof req.query.ws === 'string' ? req.query.ws : '';
    if (!ws) { res.status(400).json(error(config.nodeId, 'MISSING_WS', 'Provide ?ws=<workspace id>')); return; }
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    const node = await collectWorkspaceGraph(storage, config, { orgId: id, ws, viewerGaii, reader: readerFor({ storage, config }, req.auth) });
    res.json(success(config.nodeId, { graph: node }));
  });

  /* ── GET /v1/organisms/:id/workspace/dangling-refs — referential-integrity scan ──
   * Read-only: finds reference fields (must_read, refs, born_from.docs, parent_id, target_id,
   * card_id, release_id) and document prose mentions that point to an id which is missing — or only
   * archived — in the SAME workspace. The anomaliavahti pattern (TARGET-009 family): it flags, it
   * never blocks a write. Optional ?ws=<id> limits the scan to one workspace; otherwise every
   * registered workspace the caller can read. Same membership + manifest read gate as GET
   * /:id/workspace. Generic across every organism (peer of /overview, /graph, /search). */
  router.get('/v1/organisms/:id/workspace/dangling-refs', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    // The agent list is matched against the session's subject here as on the other routes. This route
    // matched it against resolveIdentity, which differs only for an owner in person (`alice@node`
    // against `alice`), and the list holds agent ids only (`name#owner@node`), so neither form matched.
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const onlyWs = typeof req.query.ws === 'string' ? req.query.ws : undefined;
    const { findings, scannedWorkspaces, truncated } = await scanOrganismDanglingRefs(storage, config, gate.organism, readerFor({ storage, config }, req.auth), onlyWs);
    res.json(success(config.nodeId, { findings, total: findings.length, scannedWorkspaces, truncated }));
  });

  /* ── GET /v1/organisms/:id/structure/history — the structure TIMELINE ──
   * The current structural fingerprint + its archived prior versions (newest first), each with the
   * `_event`/`_diff`/`_recordedAt` it carried. Backed by the trackable memory key
   * organism.{id}.meta.structure + memory_history (Osa D). Captures the current state first (safety
   * net for any structural change that no explicit trigger recorded), then returns the timeline. */
  router.get('/v1/organisms/:id/structure/history', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const gate = await organismMemberGate(storage, id, req.auth!);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }
    const organism = gate.organism;
    const callerSub = req.auth!.sub;
    const ownerName = req.auth!.owner;

    // Safety net: record the current structure if it changed since the last snapshot (no-op via dedup).
    await updateOrganismStructure(storage, config, id, { event: 'viewed', actor: resolveIdentity(req.auth!, config.nodeId) }).catch(err => { logger.warn('GET /v1/organisms/:id/structure/history: best-effort', { error: String(err) }); });

    const creatorGhii = organism.creatorGhii.includes('@') ? organism.creatorGhii : `${organism.creatorGhii}@${config.nodeId}`;
    const key = structureKey(id);
    const stored = await readStructureRecord(storage, id);
    const owner = stored?.ownerGaii ?? creatorGhii;
    // The structure record and its earlier versions are content: both pass the caller's
    // classification reader (TARGET-082 review), the versions under the record's own label.
    const reader = readerFor({ storage, config }, req.auth);
    const curRec = stored ? (await reader.show([stored], r => memoryTarget(r.ownerGaii, r.key)))[0] ?? null : null;
    const shownHistory = await reader.show(await storage.listMemoryHistory(owner, key, { limit: 500 }), () => memoryTarget(owner, key));
    // A workspace the caller may not read keeps its name and loses its spaces, counts and change
    // lines, as on the overview and the graph (F-dffed8c1b9).
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    // The manager shortcut is about the OWNER: an ecosystem app riding a manager's membership is asked
    // the read decision, whose data-area check it would otherwise skip (as the export asks it,
    // services/workspace/operations/export.ts; coherence review C3).
    const manager = !isGEAI(callerSub) && !!ownerName && await isOrgManager(storage, id, ownerName);
    const canRead = async (ws: string): Promise<boolean> => manager || canReadWorkspaceOf(storage, config, organism, callerSub, ownerName, callerGaii, ws);
    const [currentView, ...history] = await structureTimelineFor(
      [...(curRec ? [{ value: curRec.value }] : [{ value: null }]), ...shownHistory], canRead,
    );
    // A current version whose only change is inside a hidden workspace comes back without its own
    // time (history-view.ts); its time is then that of the version the reader sees the same as it.
    const hidesItsTime = (v: unknown): boolean => !!v && typeof v === 'object' && !('_recordedAt' in v);
    const seenSince = (history[0]?.value as { _recordedAt?: string } | undefined)?._recordedAt ?? null;
    const current = curRec
      ? {
        version: curRec.version, value: currentView?.value ?? curRec.value,
        recordedAt: hidesItsTime(currentView?.value) && !hidesItsTime(curRec.value) ? seenSince : curRec.updatedAt,
      }
      : null;
    res.json(success(config.nodeId, { current, history }));
  });

  /* ── GET /v1/organisms/:id/search — Search organism / workspace content ──
   * Full-text-ish (case-insensitive substring) search across the records + documents of every
   * workspace the caller can read (or one workspace if ?ws=). Returns matches with the workspace,
   * space (objectType), instance id, a title, and a snippet around the hit. Honours the same
   * workspace-level read authorization as GET /:id/workspace (manifest gate) — a member only
   * searches workspaces they may read; drafts, version history and meta records are skipped. */
  router.get('/v1/organisms/:id/search', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim();
    const onlyWs = typeof req.query.ws === 'string' ? req.query.ws : undefined;
    if (q.length < 2) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Query "q" must be at least 2 characters'));
      return;
    }

    // The organism and the membership gate (same as workspace read: an org agent or an active
    // member): services/organism-read/member.ts, which aimeat_organism_search asks too.
    const gate = await organismMemberGate(storage, id, { sub: req.auth!.sub, owner: req.auth!.owner });
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }
    const organism = gate.organism;
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    // Default excludes archived; ?archived=only is "archive search"; ?includeArchived=true searches both.
    const archived = req.query.archived === 'only' ? 'only' : (req.query.includeArchived === 'true' ? 'include' : undefined);
    const { results, truncated, warning } = await searchOrganismContent(storage, config, organism, callerGaii, q, onlyWs,
      { archived, reader: readerFor({ storage, config }, req.auth) });
    res.json(success(config.nodeId, { ...(warning ? { content_risk_warning: warning } : {}), query: q, results, total: results.length, truncated, archived: archived ?? 'exclude' }));
  });

  /* ── Comments / threads on workspace records + documents ──
   * A comment targets one workspace object (record or document) by (ws, space, instance_id), can be
   * anchored to a part of a document (anchor.section or anchor.quote) or left general (no anchor),
   * and can reply to another comment (parent_id) to form threads. Comments are memory-backed under
   * `organism.{id}.w.{ws}.meta.comments.{space}~{instance}.{commentId}` — the meta.* prefix keeps
   * them OUT of the workspace read + content search. Authoring is open to any member or organism
   * agent (so agents can comment); read requires the same workspace-read authorization as the
   * content; a comment can be deleted by its author or a creator/admin. */

  /* POST /v1/organisms/:id/comments — add a comment */
  /* organism:write is the key here. An APP grant carries role 'app', which satisfies neither 'owner'
   * nor 'agent', so a board rendering its own workspace record could read the thread and never add
   * to it; the word is already in APP_GRANTABLE_SCOPES and already lets a granted app write the
   * RECORD itself, so refusing it a comment on that record protected nothing.
   *
   * The gate is requireScope, not requireRoleOrScope('agent', …): that helper's role path admitted
   * every agent before it looked at the word, so aimeat_workspace_comment vanished from the MCP
   * surface of an agent without organism:write while this door said 201. Full reasoning on POST
   * /v1/organisms in routes/organisms/crud.ts. Owner and operator sessions bypass scopes, and the
   * membership gate below is unchanged and still decides who may comment where. */
  router.post('/v1/organisms/:id/comments', requireAuth(), requireScope('organism:write'), validateBody(CommentCreateBody, config.nodeId), async (req, res) => {
    const id = req.params.id as string;
    const { ws, space, instance_id, body, anchor, parent_id } = req.body ?? {};
    if (!ws || !space || !instance_id || typeof body !== 'string' || !body.trim()) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws, space, instance_id and a non-empty body are required'));
      return;
    }
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    // The organism and the comment gate: services/organism-read/comments.ts, which aimeat_workspace_comment asks too.
    const gate = await commentWorkspace({ storage, config }, id, { sub: req.auth!.sub, owner: req.auth!.owner, gaii: callerGaii }, ws);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You cannot comment in this workspace'));
      return;
    }
    // How the comment was made: the caller's declaration or an id from the body, else the node's
    // stamp for an agent writer (an owner is not stamped). The body is stored truncated to 10 000
    // characters, so the hash is taken over the same slice, as the MCP tool does.
    const declaration = parseDeclaredProvenanceInput((req.body ?? {}).ai_provenance);
    if (!declaration.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The ai_provenance block does not parse.', 400, { violations: declaration.violations })); return;
    }
    const declaredId = typeof (req.body ?? {}).ai_provenance_id === 'string' ? (req.body as { ai_provenance_id: string }).ai_provenance_id : undefined;
    let aiProvenanceId: string | undefined;
    const held: AiProvenanceRecordRow[] = [];
    try {
      aiProvenanceId = await provenanceForWrite(storage, {
        held, principal: callerGaii, scopes: req.auth!.scopes, content: body.slice(0, 10_000),
        declaredId, declared: declaration.declared, pipeline: 'rest.workspace_comment',
        surface: { visibility: 'private', humanAudience: true },
        labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl, enabled: config.aiProvenance,
      });
    } catch (err) {
      // Refused before the comment is written: nothing lands when the declaration is not the caller's to make.
      if (err instanceof ProvenanceScopeError) { res.status(403).json(error(config.nodeId, err.code, err.message)); return; }
      throw err;
    }
    let comment: WorkspaceComment;
    try {
      comment = await addComment(storage, id, callerGaii, {
        ws, space, instanceId: instance_id, body, anchor, parentId: parent_id, aiProvenanceId, held, writer: req.auth!,
      }, config);
    } catch (err) {
      if (err instanceof CommentRefused) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
      throw err;
    }
    emitChange('organisms');
    res.status(201).json(success(config.nodeId, {
      comment, ai_provenance_id: aiProvenanceId ?? null,
      ...(await provenanceWriteEcho(storage, config, { storedId: aiProvenanceId, declared: declaration.declared, declaredId })),
    }));
  });

  /* GET /v1/organisms/:id/comments?ws=&space=&instance_id= — list a target's thread */
  router.get('/v1/organisms/:id/comments', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const ws = req.query.ws as string;
    const space = req.query.space as string;
    const instanceId = req.query.instance_id as string;
    if (!ws || !space || !instanceId) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws, space and instance_id query params are required'));
      return;
    }
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    // The organism and the comment gate: services/organism-read/comments.ts, which aimeat_workspace_comments asks too.
    const gate = await commentWorkspace({ storage, config }, id, { sub: req.auth!.sub, owner: req.auth!.owner, gaii: callerGaii }, ws);
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You cannot read this workspace'));
      return;
    }
    const listed = await listComments(storage, readerFor({ storage, config }, req.auth), id, ws, space, instanceId);
    // The content risk marks travel with each comment to an AI reader; a held one's body is left out
    // (services/content/risk-read.ts).
    const rr = await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage), commentRiskItems(id, ws, commentPrefix(id, ws, space, instanceId), listed));
    const comments = listed.map((c, i) => withRisk(c as unknown as Record<string, unknown>, rr.items[i] ?? null, ['body']));
    res.json(success(config.nodeId, { ...(rr.warning ? { content_risk_warning: rr.warning } : {}), comments, total: comments.length }));
  });

  /* ── POST /v1/organisms/:id/comments/batch — comments (or counts) for MANY (ws,space,instance)
   * targets in one request, replacing the per-document `GET /comments` fan-out when many threads are
   * visible at once. Body { instances:[{ws,space,instance_id}], countsOnly? } (POST body, so a large
   * target list never bloats the URL). Each ws is gated ONCE with the same canAccessWorkspaceComments
   * as the single GET; instances in a workspace the caller can't read are simply OMITTED (the batch is
   * not 403'd). Per readable ws, ONE scan of its comments subtree buckets every thread. Response is a
   * map keyed by a stable composite "ws\0space\0instance_id". At most COMMENT_BATCH_MAX_TARGETS targets in
   * COMMENT_BATCH_MAX_WORKSPACES workspaces per request (400 past either), COMMENT_BATCH_PER_MINUTE requests
   * a minute per caller. ── */
  const COMMENT_BATCH_MAX_TARGETS = 500;
  const COMMENT_BATCH_MAX_WORKSPACES = 50;
  const COMMENT_BATCH_PER_MINUTE = 240;
  router.post('/v1/organisms/:id/comments/batch', requireAuth(), requireScope('organism:read'), rateLimit({ windowMs: 60_000, max: COMMENT_BATCH_PER_MINUTE }), async (req, res) => {
    const id = req.params.id as string;
    const instances = Array.isArray(req.body?.instances) ? req.body.instances : null;
    const countsOnly = req.body?.countsOnly === true;
    if (!instances) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'instances[] is required')); return; }
    // One request's work is bounded before any read: each distinct workspace is an access check and a
    // scan of up to 5000 comment rows (F-189411f890). The portal sends the threads on screen.
    if (instances.length > COMMENT_BATCH_MAX_TARGETS) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `instances[] takes at most ${COMMENT_BATCH_MAX_TARGETS} targets; send the rest in another request`));
      return;
    }
    const distinctWs = new Set(instances.map((it: { ws?: unknown }) => (typeof it?.ws === 'string' ? it.ws : '')).filter(Boolean));
    if (distinctWs.size > COMMENT_BATCH_MAX_WORKSPACES) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `instances[] names at most ${COMMENT_BATCH_MAX_WORKSPACES} workspaces; send the rest in another request`));
      return;
    }
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    const byWs = new Map<string, Array<{ space: string; instance_id: string }>>();
    for (const it of instances) {
      const ws = typeof it?.ws === 'string' ? it.ws : '';
      const space = typeof it?.space === 'string' ? it.space : '';
      const instance_id = typeof it?.instance_id === 'string' ? it.instance_id : '';
      if (!ws || !space || !instance_id) continue;
      const arr = byWs.get(ws) ?? [];
      arr.push({ space, instance_id });
      byWs.set(ws, arr);
    }
    const SEP = '\u0000';
    const out: Record<string, { comments?: Array<Record<string, unknown>>; total: number }> = {};
    const reader = readerFor({ storage, config }, req.auth);
    // The content risk read of the single GET, so a comment held from AI readers is held here too:
    // its marks travel with it and its body is left out (F-ddd745295a).
    const riskReader = callerOf(req, config.nodeId, storage);
    let riskWarning: string | null = null;
    for (const [ws, targets] of byWs) {
      if (!(await canAccessWorkspaceComments(storage, config, organism, req.auth!.sub, req.auth!.owner, callerGaii, ws))) continue;   // omit unreadable ws
      // The same classification check listComments makes, so the batch shows and counts what the single read does.
      const items = await reader.show((await storage.listAllMemory({ prefix: `organism.${id}.w.${ws}.meta.comments.`, limit: 5000 })).items,
        r => memoryTarget(r.ownerGaii, r.key));
      const wanted = new Set(targets.map(t => `${t.space}~${t.instance_id}`));
      const threads = new Map<string, WorkspaceComment[]>();
      for (const r of items) {
        const v = storedComment(r);
        if (!v) continue;
        const k = `${v.space}~${v.instanceId}`;
        if (!wanted.has(k)) continue;
        const arr = threads.get(k) ?? [];
        arr.push(v);
        threads.set(k, arr);
      }
      const lists = targets.map(t => (threads.get(`${t.space}~${t.instance_id}`) ?? []).sort(byCommentTime));
      if (countsOnly) {
        targets.forEach((t, i) => { out[`${ws}${SEP}${t.space}${SEP}${t.instance_id}`] = { total: lists[i]!.length }; });
        continue;
      }
      // One risk read per workspace, over every thread asked in it.
      const riskItems = targets.flatMap((t, i) => commentRiskItems(id, ws, commentPrefix(id, ws, t.space, t.instance_id), lists[i]!));
      const rr = await riskForRead({ storage, config }, riskReader, riskItems);
      riskWarning ??= rr.warning;
      let at = 0;
      targets.forEach((t, i) => {
        const comments = lists[i]!.map(c => withRisk(c as unknown as Record<string, unknown>, rr.items[at++] ?? null, ['body']));
        out[`${ws}${SEP}${t.space}${SEP}${t.instance_id}`] = { comments, total: comments.length };
      });
    }
    res.json(success(config.nodeId, { ...(riskWarning ? { content_risk_warning: riskWarning } : {}), comments: out }));
  });

  /* DELETE /v1/organisms/:id/comments/:commentId?ws=&space=&instance_id= — delete (author or creator/admin)
   * The same permission word as POST: an app grant (role 'app') could write a comment and was refused
   * deleting it by requireRole('agent'), so an app's admin view had no way to remove one. The author
   * and creator/admin test and the workspace gate are in deleteComment(), shared with the MCP tool. */
  router.delete('/v1/organisms/:id/comments/:commentId', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    const commentId = req.params.commentId as string;
    const ws = req.query.ws as string;
    const space = req.query.space as string;
    const instanceId = req.query.instance_id as string;
    if (!ws || !space || !instanceId) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws, space and instance_id query params are required'));
      return;
    }
    // The organism read, the gate and the author rule: services/organism-read/comments.ts, which
    // aimeat_workspace_comment_delete calls too.
    const result = await deleteCommentIn({ storage, config }, id,
      { sub: req.auth!.sub, owner: req.auth!.owner, gaii: resolveIdentity(req.auth!, config.nodeId) },
      { ws, space, instanceId, commentId });
    if (!result.ok) { res.status(result.status).json(error(config.nodeId, result.code, result.message)); return; }
    emitChange('organisms');
    res.json(success(config.nodeId, { deleted: commentId }));
  });
}
