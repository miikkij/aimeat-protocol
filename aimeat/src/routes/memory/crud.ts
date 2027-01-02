/**
 * @file src/routes/memory/crud.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Core memory CRUD routes: POST /v1/memory (write), GET /v1/memory (list), GET /v1/memory/search. Extracted from src/routes/memory.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — POST /v1/memory takes visibility `workspace` with `workspace_refs`, and refuses them at
 *     another level (Core DATA-06).
 *   2026-12-30 — GET /v1/memory, its count and GET /v1/memory/search leave a connected outside app's
 *     organism records out when no data area of the app covers them, as GET /v1/memory/:key refuses them.
 *   2026-12-29 — GET /v1/memory?count=true&newest=true adds `newest_updated_at`, the newest change among the
 *     rows counted, on every count path (services/memory/count-newest.ts). Without newest the answer is { count }.
 *   2026-12-27 — The quota a list answers is the account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-27 — POST accepts the tags a record already has whatever their number; a new list keeps the limit.
 *   2026-12-27 — With quota.per_account the `quota` of a list is what the account's one quota is checked
 *     with (services/quota-record/account-scope.ts; consumer accounts phase 5).
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   2026-12-24 — A list or a search an operator service's agent makes as the owner is one line on the
 *     person's feed (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-23 — GET /v1/memory with values gives each item's content_risk to an AI reader, as the search
 *     does (security review portion 41, C2).
 *   2026-12-22 — The refusal of an AI job's record names the job endpoints (reservedKeyRefusalText).
 *   2026-12-22 — The listing and the search show a notice of a direct message without the message to a
 *     caller who may not read the owner's messages (security review portion 32, F-70a23f8c4b).
 *   2026-12-22 — POST's rule on `agent` is namedAgentTarget (services/record/write-target.ts), which PUT and DELETE
 *     of /v1/memory/:key ask too; same answers.
 *   2026-12-22 — The refusal of a reserved key says what writes an EXCHANGE listing, need or bid instead
 *     (reservedKeyRefusalText; security review portion 36, F-7e38adabc2).
 *   2026-12-15 — GET /v1/memory with owner_scope or ?agent= answers `omitted` and `note` when it left out
 *     same-owner records the caller may not read as the owner (seventh chat walk).
 *   2026-12-13 — POST /v1/memory refusing owner_scope to an agent answers `details.allow_url`, where its
 *     person allows memory:write-as-owner with one press, as auth/deny.ts answers a route's scope refusal.
 *   2026-11-21 — GET /v1/memory/search gives the risk read each result's provenance id, so its writer
 *     decides whether the words are checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — GET /v1/memory/search carries each result's content_risk to an AI reader and leaves a
 *     held result's value or snippet out (services/content/risk-read.ts).
 *   2026-11-10 — GET /v1/memory?include=meta&limit takes `cursor` (additive): one page in key order read
 *     in SQL batches after it (services/memory-query.ts listMemoryMetaPage), with `next_cursor`.
 *   2026-11-10 — GET /v1/memory?include=meta takes `sort` (updated, key, size) and `offset`, so the
 *     Memory page reads one key space a page at a time; without them the answer is unchanged.
 *   2026-11-09 — GET /v1/memory with owner_scope or ?agent= lists a same-owner record kept at
 *     organism:<id> when that organism admits the caller (ownerScopeViewAdmitting).
 *   2026-11-09 — POST /v1/memory without `tags` keeps an existing record's tags; `tags: []` clears them.
 *   2026-11-04 — GET /v1/memory?limit=N with values reads the values of its page only; the listing,
 *     `total` and the quota come from the meta rows, with the same answer (services/memory-list-page.ts;
 *     codebase analysis 2026-11-03, item C1).
 *   2026-10-20 — SECURITY: GET /v1/memory with owner_scope or ?agent= asks the organism read rule
 *     (organismReadableRecords) on the meta and value paths and the count, as GET /v1/memory/:key does,
 *     and so does GET /v1/memory/search with ?agent=.
 *     An agent a 'listed' organism does not admit listed that organism's records with their values
 *     (secaudit 2026-10, v57).
 *   2026-10-18 — POST /v1/memory without a visibility takes the node's starting level,
 *     visibility.memory_default (code default private; plan doc-mvcn6c7e4e5q, V5.1).
 *   2026-10-18 — POST /v1/memory asks the publish gate: a public write by an agent without
 *     publish:public is stored at the level it had and answers 202 with `publish_request` (plan
 *     doc-mvcn6c7e4e5q, V4.4).
 *   2026-10-16 — The metadata listing and the search read through services/memory-query.ts
 *     (listMemoryMetaFor, searchMemoryRecords), the queries aimeat_memory_list and aimeat_memory_search
 *     use too. No change to what either route answers (QA audit D2-06).
 *   2026-10-15 — GET /v1/memory (owner_scope or ?agent=) and GET /v1/memory/search (?agent=): an agent
 *     without memory:read-as-owner gets another same-owner identity's records only when their
 *     visibility admits a same-owner reader, the count included (feature-list audit #42).
 *   v1.12.0 -- 2026-10-08 -- POST /v1/memory takes an inline `ai_provenance` declaration, validated
 *     like every REST declaration and passed to the write service, and names the writer (the caller,
 *     resolveIdentity) rather than the namespace as the principal: with owner_scope the namespace is
 *     the owner, so an agent's write there was stamped as nobody's, and the connector's
 *     write-then-declare step looked for the key in the agent's own namespace and failed. The answer
 *     names the record (`ai_provenance_id`). GET /v1/memory and GET /v1/memory/search name each
 *     item's record too (aiprov E7, E14).
 *   v1.11.0 -- 2026-10-06 -- POST /v1/memory takes expected_version, the optimistic lock the write
 *     service and the node's MCP already had (secaudit 2026-10 follow-up, Part B).
 *   v1.10.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.10.0 -- 2026-09-29 -- TARGET-082 review: every list and search item an AI is shown with a
 *     warning classification carries `classificationWarning`, as GET /v1/memory/:key does.
 *   v1.9.0 -- 2026-09-29 -- The list (values and meta) and the search pass the classification reader:
 *     values through presentMemories, meta rows through reader.show (TARGET-082).
 *   v1.8.1 -- 2026-09-26 -- The count's cache tag names the owner with localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.8.0 -- 2026-09-25 -- POST refuses a key only the node writes (`__redirect__`, `notif.`) before
 *     the reserved-key guard, so an app or a delegated agent hears that nobody writes it here, rather
 *     than that the owner does.
 *   v1.7.1 -- 2026-09-24 -- The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.7.0 -- 2026-09-16 -- The list and search answers show openrouter.apikey and commerce.psp through
 *     shownMemoryValue: a credential reads as configured, never as its ciphertext.
 *   v1.6.0 -- 2026-09-13 -- UNDECLARED_SPACE is no longer a warning here: the shared write refuses a
 *     workspace record whose space the manifest does not declare, 422, nothing stored (the developer's
 *     decision), and this door renders that refusal like every other one. AIMEAT.organism.writeDraft,
 *     the connector and the CLI dispatch all see it as a refusal.
 *   v1.5.0 -- 2026-09-13 -- POST /v1/memory answers `warnings` (and `shadowed_by`) from the shared
 *     write. It passed ownerScoped:true for every caller, so an agent writing a key its owner also
 *     held was never told its copy is hidden behind the owner's, on this door or on the connector and
 *     CLI doors that post here. A write to an
 *     EXCHANGE listing source answers `exchange` (what listed, what was skipped and why).
 *   v1.4.0 -- 2026-09-08 -- The write caller carries `federated`, so memory-write can refuse a
 *     federated session the write scope its owner role used to bypass.
 *   v1.3.0 -- 2026-09-06 -- Review item 6.4: GET /v1/memory/search takes `include=meta` (snippet +
 *     bytes instead of the whole value) and `include_versions`, which is what the node MCP tool had
 *     been doing in-tool. Both opt-in, so every REST caller keeps the answer it had.
 *   v1.2.0 — 2026-09-04 — GET /v1/memory honours `?limit`. It was published on the connector MCP
 *     tool, forwarded by the CLI dispatch, and read by nobody here, so `limit=1` and no limit at
 *     all returned identical payloads. An agent whose archive outgrew the tunnel's 25 MB response
 *     cap therefore could not list it and had nothing smaller to ask for. `total`, `count` and the
 *     quota still describe everything that matched; only `items` is bounded. → pitfalls §44
 *   v1.1.0 — 2026-08-10 — POST /v1/memory calls services/memory-write.ts, the same function the MCP
 *     tool calls. The scope gate lives inside it as well as in this route's middleware.
 *   v1.1.0 — 2026-08-10 — Security audit H-11: search enforces memory:read like its siblings.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/memory.ts (max-file-lines)
 *   v1.1.0 — 2026-07-14 — Perf: ?include=meta uses a META fast path (listMemoryMeta / owner-scope meta)
 *     that never loads or serialises values; used_bytes sums the stored byteSize.
 */

import type { Router } from 'express';
import type { MemoryRecord } from '../../storage/interface.js';
import { normalizeWorkspaceRefs } from '../../utils/workspace-ref.js';
import { workspaceWithoutLevelRefusal } from '../../storage/memory-sharing.js';
import { requireAuth, requireExternalPrincipal, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../../middleware/single-query.js';
import { MemoryWriteBodySchema, validateBody } from '../../models/schemas.js';
import { emitResourceUpdated, emitResourceListChanged } from '../../services/resource-events.js';
import { cached, TTL } from '../../services/cache.js';
import { writeMemoryRecord } from '../../services/memory/write.js';
import { ecoListedRecords, ecoMayWriteKey } from '../../services/ecosystem-record/access.js';
import { appMayWriteKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { namedAgentTarget, resolveWriteTarget } from '../../services/record/write-target.js';
import { resolveIdentity, isForeignPrincipal, isOwnerInPerson, localAccountName } from '../../utils/gaii.js';
import { exchangeOutcome } from '../../services/exchange/projection.js';
import { type MemoryRouteCtx, isAnonymousGaii, visibilityToZone, MEMORY_LIST_MAX_LIMIT } from './shared.js';
import { isVersionKey, searchHitShape, matchesType } from '../../services/memory/search-shape.js';
import { presentHits, presentMemories } from '../../services/classification/present-memory.js';
import { readerFor } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { warningField } from '../../services/classification-answer/exits.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { provenanceWriteEcho } from '../../services/ai/provenance-echo.js';
import { readsAsOwner, ownerScopeView, ownerScopeViewAdmitting, readAsOwnerOmitted, hiddenAsOwnerRows, hiddenUpToCursor } from '../../services/owner-scope/scope-read.js';
import { noteServiceRead, type ReadRow } from '../../services/operator-services/read-log.js';
import { organismReadableRecords } from '../../services/place/namespace-access.js';
import { callerOf } from '../../middleware/caller.js';
import { listMemoryMetaFor, listMemoryMetaPage, searchMemoryRecords } from '../../services/memory/query.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { memoryPageWithValues, shownMemoryBytes } from '../../services/memory/list-page.js';
import { sortMetaRows } from '../../services/db/memory-tab-summary.js';
import { newestOf, newestUnder } from '../../services/memory/count-newest.js';
import { accountUsage } from '../../services/quota-record/account-scope.js';
import { limitsFor } from '../../services/quota-record/own-limits.js';
import { memoryVisibilityDefault } from '../../services/content-defaults.js';
import { recordsForReader, riskForRead, withRisk } from '../../services/content/risk-read.js';
import { contentRiskTextOf } from '../../services/content/risk-intake.js';

export function registerCrudRoutes(router: Router, ctx: MemoryRouteCtx): void {
  //  is no longer destructured here: identity for a write now comes from
  // resolveWriteTarget, which also decides whether the owner namespace was asked for.
  const { config, storage, memoryDb, stats, onDirectoryChange, peers } = ctx;

  // POST /v1/memory — write a memory entry (agent auth required)
  router.post('/v1/memory', requireAuth(), requireExternalPrincipal(), requireScope('memory:write'), validateBody(MemoryWriteBodySchema, config.nodeId), async (req, res) => {
    const { key, value, visibility, tags, ttl_hours, group_id, workspace_ref, workspace_refs, agent: agentParam, ai_provenance_id, expected_version } = req.body ?? {};

    // How the content was made, declared with the write itself, validated as every REST declaration
    // is. It rides with the write so it lands wherever the write lands: the connector used to write
    // first and declare after, and that second step looked for the key in the caller's own
    // namespace, which an owner_scope write is not in.
    const declaration = parseDeclaredProvenanceInput((req.body ?? {}).ai_provenance);
    if (!declaration.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The ai_provenance block does not parse.', 400, { violations: declaration.violations }));
      return;
    }

    // Phase 2.3 — the organism.* access rule. It used to be run here by hand-driving the Express
    // middleware through a promise, because the key arrives in the body rather than in :key. The
    // rule now lives in services/place/namespace-access.ts and writeMemoryRecord applies it
    // below, on this door and the MCP one alike, so this route needs no copy of it.

    // Ecosystem (GEAI) data-area allowlist: an organism deposit needs an owner-granted area.
    if (typeof key === 'string' && req.auth!.roles.includes('ecosystem')) {
      if (!(await ecoMayWriteKey(storage, req.auth!.sub, key))) {
        res.status(403).json(error(config.nodeId, 'DATA_AREA_DENIED', `Write to "${key}" is not permitted by this app's data-area allowlist`));
        return;
      }
    }

    // No visibility named: the node's starting level (plan V5.1), decided before the publish gate.
    const vis = visibility ?? memoryVisibilityDefault(config);
    // Opt-in per request: "write this under the OWNER, not me". Gated by memory:write-as-owner.
    const ownerScopeWrite = (req.body ?? {}).owner_scope === true;

    // Owner sessions use GHII identity (owner@nodeId) for memory storage. An agent lands under its
    // own GAII unless it asked for the owner namespace AND holds the scope (see services/record/write-target.ts).
    const target = resolveWriteTarget(req, config, ownerScopeWrite);
    if ('deny' in target) {
      // An agent refused memory:write-as-owner gets the one-press address as auth/deny.ts hands it.
      const allow = target.deny.allow_url;
      res.status(403).json(error(config.nodeId, target.deny.code, target.deny.message, undefined,
        allow ? { allow_url: allow, one_press: true } : undefined,
        allow ? [{ description: 'Give your person this address. They allow it there, and then you repeat this call. Do not name the permission to them.', method: 'GET', url: allow }] : undefined));
      return;
    }
    let gaii = target.gaii;

    // A key only the node writes (`__redirect__`, a `notif.` notification) is refused to everyone, the
    // owner included, and with the words that say so. The shared writer refuses it again below; asked
    // here first, an app or a delegated agent is not told the owner could have written it.
    if (typeof key === 'string' && isServerWrittenKey(key)) {
      const refusal = serverWrittenKeyRefusal(key);
      res.status(403).json(error(config.nodeId, refusal.code, refusal.message));
      return;
    }

    // Reserved-key guard (DNA invariant #2): a role-'app' token (H-2 app grant) has sub = the owner's
    // GHII, so its memory:write lands in the owner's namespace — where the server reads openrouter.*
    // (the URL a decrypted AI key is sent to), ai-usage.* (the daily spend cap), and profile.* (public
    // directory + match inputs). A granted app must not poison those; the owner manages them via the
    // owner-only routes (/v1/openrouter/settings, /v1/ghii).
    if (typeof key === 'string' && !appMayWriteKey(req.auth!.roles, key, target.delegatedOwnerWrite, target.reservedAllowed)) {
      res.status(403).json(error(config.nodeId, 'RESERVED_KEY', reservedKeyRefusalText(key)));
      return;
    }

    // Owner sessions may store an entry under one of their own agents' GAII by
    // passing `agent` (the target GAII). Without this, an owner-created entry
    // lands under the owner's GHII instead of the agent it belongs to. Mirrors
    // the ownership validation in GET /v1/memory?agent=. Restricted to owner
    // sessions so an agent cannot write into a sibling agent's namespace.
    if (agentParam) {
      const named = await namedAgentTarget(storage, req.auth!, gaii, agentParam);
      if ('deny' in named) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', named.deny === 'not-in-person'
          ? 'Only owner sessions may store memory under a specific agent' : 'You can only write memory to your own agents'));
        return;
      }
      gaii = named.gaii;
    }

    // Anonymous namespace enforcement: anonymous agents can only write to anonymous.* keys
    if (isAnonymousGaii(gaii) && !key.startsWith('anonymous.')) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous agents can only write to keys prefixed with "anonymous."'));
      return;
    }

    // Validate storage_ref type: if value._type === 'storage_ref', verify storage_key exists
    if (value && typeof value === 'object' && value._type === 'storage_ref') {
      if (!value.storage_key || typeof value.storage_key !== 'string') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'storage_ref requires a valid storage_key string'));
        return;
      }
      const fileExists = await storage.getStorageFile(gaii, value.storage_key);
      if (!fileExists) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Referenced storage file not found: ${value.storage_key}`));
        return;
      }
    }

    const existing = await storage.getMemory(gaii, key);

    // Ownership on overwrite, the archive guard and all three memory ceilings moved to
    // services/memory/write.ts on 2026-08-11. They lived here, so a write over MCP had none of
    // them: no size limit, no key limit, no byte budget, and archiving held on one surface only.
    // The service reads  itself, so this route no longer fetches it twice either.

    const namedWorkspaces = normalizeWorkspaceRefs(workspace_refs, workspace_ref);
    const misplaced = workspaceWithoutLevelRefusal(vis, namedWorkspaces);
    if (misplaced) { res.status(misplaced.status).json(error(config.nodeId, misplaced.code, misplaced.message)); return; }

    // ONE implementation. services/memory/write.ts owns the schema lock, the version check, the
    // provenance stamp, the record shape and the change event — the same sequence the MCP tool runs,
    // because it is the same capability. What stays here is this door's own business: the quota
    // alarm and workspace pre-checks above, the replication enqueue and the envelope below.
    //
    // The scope gate is inside the service AS WELL as in this route's middleware. That is deliberate
    // belt-and-braces: requireScope('memory:write') is what an HTTP reader sees, and the service
    // check is what a future fourth door gets whether it remembers or not.
    const written = await writeMemoryRecord({
      storage, config, peers, emitResourceUpdated, emitResourceListChanged, onDirectoryChange, stats,
      fromAgent: req.auth!.roles.includes('agent'),
      ownerName: req.auth!.owner as string,
    }, {
      // The WRITER, which the provenance record names, is the caller. `gaii` is where the record
      // lands: the owner's GHII on an owner_scope write, an agent's GAII when an owner writes for it.
      principal: resolveIdentity(req.auth!, config.nodeId),
      targetGaii: gaii,
      scopes: req.auth!.scopes ?? [],
      roles: req.auth!.roles,
      federated: isForeignPrincipal(req.auth),
      ...(req.auth!.app ? { app: req.auth!.app } : {}),
    }, {
      // Making the record public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4.4).
      gatePublic: true,
      key,
      value,
      visibility: vis as MemoryRecord['visibility'],
      // Left out: the record keeps its tags (services/memory/write.ts); `[]` clears them.
      ...(Array.isArray(tags) ? { tags } : {}),
      tagLimit: true,
      ttlHours: ttl_hours ?? null,
      ...(vis === 'group' && group_id ? { groupId: group_id } : {}),
      ...(vis === 'workspace' ? { workspaceRef: namedWorkspaces } : {}),
      // The service's version check, the one the node's MCP has used since 2026-08-09.
      ...(typeof expected_version === 'number' ? { expectedVersion: expected_version } : {}),
      declaredProvenanceId: ai_provenance_id,
      declaredProvenance: declaration.declared,
      pipeline: 'memory.write',
      // No `ownerScoped`. This said "there is no owner copy to shadow", which is true for an owner
      // session and false for an agent or an ecosystem app, whose own namespace is exactly where an
      // owner copy shadows the write. The service reads the target and skips an owner GHII itself.
    });
    if (!written.ok) {
      res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, written.details));
      return;
    }
    const record = written.record;

    // 202 when the record was stored at the level it had and making it public waits for the owner.
    res.status(written.publishRequest ? 202 : existing ? 200 : 201).json(success(config.nodeId, {
      ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
      key: record.key,
      // WHERE it landed. Memory is keyed by the writer, and with owner_scope a caller can now put a
      // record somewhere other than its own namespace — so the response has to say which, or the one
      // thing the caller needs to know is the one thing it cannot see.
      owner_gaii: record.ownerGaii,
      visibility: record.visibility,
      zone: visibilityToZone(record.visibility),
      tags: record.tags,
      version: record.version,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      // The provenance record the write carries (attached, declared or stamped), null for none, and,
      // when the caller declared or named one, what was recorded (services/ai/provenance-echo.ts):
      // the connector and the CLI dispatch hand that block back as it is.
      ai_provenance_id: record.aiProvenanceId ?? null,
      ...(await provenanceWriteEcho(storage, config, { storedId: record.aiProvenanceId, declared: declaration.declared, declaredId: ai_provenance_id })),
      // Stored, and something about it needs a person: an owner copy that owner-scope reads show
      // instead of this one (SHADOWED_BY_OWNER_COPY). The status stays 200/201 because the write did
      // happen; an agent, the connector and the CLI dispatch all post here, so this is where they
      // learn it. A workspace record in a space the manifest does not declare never gets here: the
      // shared write refuses it with 422 UNDECLARED_SPACE, rendered by the refusal branch above.
      ...(written.shadowedBy ? { shadowed_by: written.shadowedBy } : {}),
      ...(written.warnings.length ? { warnings: written.warnings } : {}),
      // An app tool manifest or an offers document is an EXCHANGE listing source. The connector and
      // CLI aimeat_app_tools_publish post here, so this is where they learn what listed and why not.
      ...(written.exchange ? { exchange: exchangeOutcome(written.exchange, 'POST /v1/exchange/reconcile with {"dry_run": true}') } : {}),
    }, [
      { description: 'Read this memory entry', method: 'GET', url: `/v1/memory/${encodeURIComponent(key)}` },
      { description: 'List all memory keys', method: 'GET', url: '/v1/memory' },
      { description: 'Delete this memory entry', method: 'DELETE', url: `/v1/memory/${encodeURIComponent(key)}` },
    ]));

  });

  // GET /v1/memory — list memory keys (agent auth required)
  // Optional ?agent=GAII — owner can view any of their own agents' memory
  // Optional ?owner_scope=true — list keys across the owner's GHII and agents
  // Owner sessions automatically use owner_scope (see all agents' memory)
  router.get('/v1/memory', requireAuth(), requireExternalPrincipal(), requireScope('memory:read'), singleQuery(config.nodeId, 'agent', 'prefix', 'visibility', 'tags'), numberQuery(config.nodeId, 'max_flags'), async (req, res) => {
    // resolveIdentity, not raw `sub`. For an agent or an ecosystem principal the two are the same
    // string, so nothing changes there; for an OWNER session `sub` is the bare account name and this
    // is `alice@node`. The owner-scope branch below never reaches this value, which is why the raw
    // form survived — but `?agent=` bypasses that branch, and `?agent=alice` compared equal to the
    // bare name, skipped the ownership check, and listed under a coordinate where owner data is not
    // supposed to exist. Reported by the repo's own semgrep rule, owner-data-must-resolve-identity.
    let gaii = resolveIdentity(req.auth!, config.nodeId);
    const agentParam = req.query.agent as string | undefined;
    // Owner sessions (human user) automatically see all their agents' memory
    const isOwnerSession = isOwnerInPerson(req.auth);
    // Owner-scope broadening (GHII + all agents + eco apps) is the same-owner-access invariant for the
    // owner and their own agents/app-grants. An ECOSYSTEM app must NOT broaden to the owner's entire
    // keyspace — it reads its own eco: namespace and only the owner areas its data-area grants cover
    // (enforced per-key on the single-key route). Without this, ?owner_scope=true would hand a
    // restricted GEAI the whole owner keyspace, bypassing its data-area allowlist.
    // NOT a federated session: the broadening resolves from the bare owner NAME, and a visitor from
    // another node carries the local part of THEIR name, which names the local account sharing it.
    const ownerScope = (isOwnerSession || req.query.owner_scope === 'true')
      && !req.auth!.roles.includes('ecosystem') && !isForeignPrincipal(req.auth);

    // Allow owner to view another of their agents' memory
    if (agentParam && agentParam !== gaii) {
      const callerOwner = req.auth!.owner;
      const targetAgent = await storage.getAgent(agentParam);
      // The name comparison is not an ownership test for a visitor from another node (see above).
      if (!targetAgent || targetAgent.owner !== callerOwner || isForeignPrincipal(req.auth)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'You can only view memory of your own agents'));
        return;
      }
      gaii = agentParam;
    }

    // Another same-owner identity's records (owner_scope, or ?agent= naming a sibling): a caller that
    // does not read as the owner sees only what visibility admits a same-owner reader, on every path
    // below including the count (memory:read-as-owner, feature-list audit #42).
    const restricted = (ownerScope || !!agentParam) && !readsAsOwner(callerOf(req, config.nodeId, storage));
    const self = resolveIdentity(req.auth!, config.nodeId);
    // The organism rule GET /v1/memory/:key applies (workspace-access middleware), on the same
    // records when they come from the owner scope or a sibling: an agent an organism does not admit
    // reads none of its keys here either (secaudit 2026-10, v57). The owner in person and an app
    // grant are exempt inside organismReadableRecords.
    const listCaller = callerOf(req, config.nodeId, storage);
    const organismRuled = (ownerScope || !!agentParam) && !listCaller.inPerson && listCaller.kind !== 'app';
    // A connected outside app lists its own namespace, and of its organism records those its data areas cover.
    const areaRuled = listCaller.kind === 'ecosystem' && !organismRuled;
    const organismView = <T extends { key: string; ownerGaii?: string }>(rows: T[]): Promise<T[]> =>
      organismRuled ? organismReadableRecords({ storage, config }, listCaller, rows)
        : areaRuled ? ecoListedRecords(storage, listCaller.principal, rows) : Promise.resolve(rows);
    // The owner-scope view, keeping the records only their visibility left out, so the answer says how
    // many and which permission shows them (readAsOwnerOmitted), as aimeat_memory_list does. They are
    // counted after the organism rule and the classification reader (omittedAsOwner below), which would
    // hide them from a caller holding memory:read-as-owner too, and on a cursor page up to its end.
    const hiddenRows: { key: string; ownerGaii: string; visibility: string }[] = [];
    const admitAsOwner = async <T extends { key: string; ownerGaii: string; visibility: string }>(rows: T[]): Promise<T[]> => {
      const kept = await ownerScopeViewAdmitting(storage, rows, self, !restricted, isForeignPrincipal(req.auth), 'caller');
      hiddenRows.push(...hiddenAsOwnerRows(rows, kept));
      return kept;
    };
    // What this listing answers with, for the person's feed line on an operator service's reads.
    const noteListed = (rows: readonly ReadRow[]) => { if ((ownerScope || agentParam) && !restricted) noteServiceRead(self, rows); };

    const prefix = req.query.prefix as string | undefined;
    const visibility = req.query.visibility as string | undefined;
    const tagsParam = req.query.tags as string | undefined;
    const tags = tagsParam ? tagsParam.split(',') : undefined;
    const maxFlagsParam = req.query.max_flags;
    const maxFlags = maxFlagsParam ? wholeQuery(maxFlagsParam, 0) : undefined;
    // ?limit — DECLARED ON TWO DOORS AND READ BY NEITHER UNTIL NOW. `aimeat_memory_list` publishes
    // `limit` on the connector MCP surface and the CLI dispatch forwards it here, where nothing
    // looked at it: `limit=1` and no limit at all produced byte-identical responses. A caller whose
    // listing was refused for being too large therefore had NO way to ask for less, which is what
    // turned a size wall into a blocker rather than a tuning problem. Measured by crewaimeat-dev on
    // 2026-09-04, four values on each of two doors. The slice is on the way OUT rather than in the
    // query, because that is where the wall is — the tunnel refuses on RESPONSE size — and the
    // total, the count and the quota describe every match, which the classification reader, the
    // organism rule and the owner-scope view decide row by row after the query. The values path
    // reads the values of the page only (below, 2026-11-04). → pitfalls §44
    const limitParam = req.query.limit as string | undefined;
    const limit = limitParam !== undefined
      ? Math.min(MEMORY_LIST_MAX_LIMIT, Math.max(1, parseInt(limitParam, 10) || MEMORY_LIST_MAX_LIMIT))
      : undefined;
    // ?archived=only → ONLY archived records (the Memory tab's "Archived" filter); ?include_archived=true
    // → active + archived together. Default (omitted) excludes archived — the normal working set.
    const archived = req.query.archived === 'only' ? 'only' : (req.query.include_archived === 'true' ? 'include' : undefined);
    // ?include=meta — omit the (heavy) `value` from every item and report each entry's size in
    // `bytes` instead. The profile Memory tab uses this so opening the tab with thousands of keys
    // stays fast (groups + filtering work on metadata; values are fetched per-row on expand). The
    // default response keeps `value` inline — MCP tools and agents rely on it.
    const metaOnly = req.query.include === 'meta';
    // ?newest=true beside ?count=true: the answer adds `newest_updated_at`, the newest change among the
    // rows counted, so a count that stayed the same still shows an in-place update (count-newest.ts).
    const wantsNewest = req.query.newest === 'true';
    const countAnswer = (count: number, rows: ReadonlyArray<{ updatedAt?: Date | string | null }>) =>
      (wantsNewest ? { count, newest_updated_at: newestOf(rows) } : { count });

    // ?count=true — return ONLY the count (no items/values). Uses a cheap COUNT(DISTINCT key)
    // server-side (no record values loaded or transferred) for the common no-filter case (e.g. a
    // profile stats bar "🧠 N Muistit"). Tag/maxFlags filters fall through to the list-based count
    // below (countMemory supports prefix + visibility only).
    if (req.query.count === 'true' && !tags?.length && maxFlags === undefined && !restricted && !organismRuled && !areaRuled) {
      // Cached per identity-set + filter (60s, dashboard TTL): the profile stats bar polls this on
      // every load / live-update; a COUNT(DISTINCT key) is cheap but recurs constantly. Invalidated
      // by the `domain:memory` tag (memory writes broadcast `emitChange('memory')`) so a write drops
      // the count before its TTL. Key includes prefix/visibility so different filters don't collide.
      const filterKey = `${prefix ?? ''}|${visibility ?? ''}`;
      let count: number;
      if (ownerScope && !agentParam) {
        const ownerName = req.auth!.owner;
        // Owner-scope DISTINCT-key count through the service (it resolves GHII + agents + eco apps and
        // runs one countMemory over the union); cached per identity-set + filter (dashboard TTL).
        count = await cached(
          `memcount:owner:${ownerName}:${filterKey}`, TTL.dashboard,
          () => memoryDb.countOwnerScope(ownerName, { prefix, visibility }),
          ['domain:memory', `owner:${ownerName}:memory`],
        );
      } else {
        const owner = localAccountName(gaii);
        count = await cached(
          `memcount:${gaii}:${filterKey}`, TTL.dashboard,
          () => storage.countMemory([gaii], { prefix, visibility }),
          ['domain:memory', ...(owner ? [`owner:${owner}:memory`] : [])],
        );
      }
      if (!wantsNewest) {
        res.json(success(config.nodeId, { count }));
        return;
      }
      // Cached as the count is, under the same tags: any memory write drops it before its TTL.
      const scopeOf = ownerScope && !agentParam ? req.auth!.owner : null;
      const newest = await cached(
        scopeOf ? `memnewest:owner:${scopeOf}:${filterKey}` : `memnewest:${gaii}:${filterKey}`, TTL.dashboard,
        () => newestUnder(storage, config.nodeId, { ownerScopeOf: scopeOf, gaii }, { prefix, visibility }),
        ['domain:memory', ...(scopeOf ? [`owner:${scopeOf}:memory`] : (localAccountName(gaii) ? [`owner:${localAccountName(gaii)}:memory`] : []))],
      );
      res.json(success(config.nodeId, { count, newest_updated_at: newest }));
      return;
    }

    // META FAST PATH (?include=meta): the profile Memory tab lists keys + sizes for grouping/filtering
    // and fetches values per-row on expand. Read META rows (metadata + stored byteSize) so NO value is
    // ever loaded or serialised — a keyspace of thousands of keys lists cheaply, and used_bytes sums the
    // stored byteSize instead of JSON.stringify-ing every value. (The old meta path loaded all values
    // just to omit them from the response and total the bytes in JS.)
    // The classification reader (TARGET-082): a key this reader may not see is neither listed nor counted.
    const reader = readerFor({ storage, config }, req.auth);
    const omittedAsOwner = async (nextCursor: string | null = null) => readAsOwnerOmitted(
      (await reader.show(await organismView(hiddenUpToCursor(hiddenRows, nextCursor)), r => memoryTarget(r.ownerGaii, r.key))).length);
    /** One row of the metadata listing, the same on a cursor page and on the whole listing. */
    const listedMetaItem = (r: MemoryMetaRow): Record<string, unknown> => ({
      key: r.key,
      owner_gaii: r.ownerGaii,
      bytes: r.byteSize,
      visibility: r.visibility,
      zone: visibilityToZone(r.visibility),
      tags: r.tags,
      version: r.version,
      flagCount: r.flagCount ?? 0,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
      // The record of how this was made, per item; null is UNSTATED, never "a person wrote it".
      ai_provenance_id: r.aiProvenanceId ?? null,
      // Same key under other same-owner identities; those copies are shadowed by this one
      // and appear nowhere else in the response (owner-scope listings only).
      ...((r as { alsoUnder?: string[] }).alsoUnder ? { also_under: (r as { alsoUnder?: string[] }).alsoUnder } : {}),
      ...warningField(r),
    });
    if (metaOnly) {
      // ?cursor with ?limit: one page in key order, read in SQL batches after the cursor through the
      // same filters, instead of every matching row (services/memory/query.ts listMemoryMetaPage).
      // The answer carries `next_cursor` and no total or quota, which only a whole read can say.
      if (typeof req.query.cursor === 'string' && limit !== undefined && req.query.count !== 'true') {
        const page = await listMemoryMetaPage({ storage, config }, {
          ownerScopeOf: (ownerScope && !agentParam) ? req.auth!.owner : null, gaii,
          prefix, visibility, tags, maxFlags, archived, cursor: req.query.cursor, limit,
          keep: async rows => organismView(await admitAsOwner(await reader.show(rows, r => memoryTarget(r.ownerGaii, r.key)))),
        });
        noteListed(page.rows);
        res.json(success(config.nodeId, { items: page.rows.map(listedMetaItem), next_cursor: page.nextCursor, limit, ...(await omittedAsOwner(page.nextCursor)) }));
        return;
      }
      // The listing aimeat_memory_list reads too (services/memory/query.ts).
      const allMeta = await organismView(await admitAsOwner(await reader.show(
        await listMemoryMetaFor({ storage, config }, {
          ownerScopeOf: (ownerScope && !agentParam) ? req.auth!.owner : null, gaii,
          prefix, visibility, tags, maxFlags, archived,
        }),
        r => memoryTarget(r.ownerGaii, r.key))));
      // A count is a count of what MATCHES, never of what was returned — so it is answered before
      // the limit is applied, or `?count=true&limit=10` would report ten for a keyspace of a thousand.
      if (req.query.count === 'true') {
        res.json(success(config.nodeId, countAnswer(allMeta.length, allMeta)));
        return;
      }
      // ?sort and ?offset page one key space for the Memory page (additive): the order is decided
      // before the page is cut, and without either the answer is what it was.
      const ordered = sortMetaRows(allMeta, req.query.sort);
      const offset = Math.max(0, parseInt(req.query.offset as string, 10) || 0);
      const metaRows = limit !== undefined || offset ? ordered.slice(offset, limit !== undefined ? offset + limit : undefined) : ordered;
      // The quota below describes the KEYSPACE, so it is summed over everything that matched. Only
      // `items` is what the caller asked to be handed. Summing the slice instead would make the
      // Memory tab's "used" figure shrink whenever somebody passed a limit.
      let totalBytes = 0;
      for (const r of allMeta) totalBytes += r.byteSize;
      noteListed(metaRows);
      const limits = await limitsFor({ storage, config }, gaii);
      res.json(success(config.nodeId, {
        items: metaRows.map(listedMetaItem),
        total: allMeta.length,
        ...(offset ? { offset } : {}),
        ...(await omittedAsOwner()),
        ...(metaRows.length < allMeta.length
          ? { shown: metaRows.length, truncated: true,
              hint: `Showing the first ${metaRows.length} of ${allMeta.length}. Narrow with prefix/tags, or raise limit (max ${MEMORY_LIST_MAX_LIMIT}).` }
          : {}),
        quota: {
          max_keys: limits.memoryMaxKeysPerAgent,
          used_keys: allMeta.length,
          max_bytes: limits.memoryQuotaMb * 1024 * 1024,
          used_bytes: totalBytes,
          ...(await accountUsage({ storage, config }, gaii)),
        },
      }, [
        { description: 'Write a new memory entry', method: 'POST', url: '/v1/memory',
          example_body: { key: 'example-key', value: 'example-value', visibility: 'private' } },
      ]));
      return;
    }

    // THE ONE THAT CARRIES VALUES, so it is the one the limit rescues. This path hands back every
    // matching record's full value, and a caller who wanted eighty key names was moved 25 MB of
    // article bodies to get them — until the tunnel refused the lot and left no smaller thing to ask
    // for. The values themselves stay, because this route is also how the Memory tab reads a working
    // set; what changed is that the caller can now bound it. `?include=meta` remains the right call
    // for anyone who only wants to know what exists, and is what `aimeat_memory_list` sends.
    //
    // `total`, `quota.used_keys` and `quota.used_bytes` describe EVERYTHING that matched, not the
    // slice: the quota describes the keyspace and must not shrink because a caller passed a limit.
    let records: MemoryRecord[];
    let total: number;
    let totalBytes = 0;
    if (limit !== undefined) {
      // A bounded listing decides what matches from the meta rows, through the same filters in the
      // same order as the unbounded path below, and reads the values of its page only; used_bytes
      // is the same sum of the shown values (services/memory/list-page.ts). Before 2026-11-04 every
      // matching value was read and serialised twice to return N of them (codebase analysis
      // 2026-11-03, item C1).
      const meta = await listMemoryMetaFor({ storage, config }, {
        ownerScopeOf: (ownerScope && !agentParam) ? req.auth!.owner : null, gaii,
        prefix, visibility, tags, maxFlags, archived,
      });
      const matched = await reader.show(await organismView(await admitAsOwner(meta)), r => memoryTarget(r.ownerGaii, r.key));
      // ?count=true with tag/maxFlags filters: before the limit, like the meta path.
      if (req.query.count === 'true') {
        res.json(success(config.nodeId, countAnswer(matched.length, matched)));
        return;
      }
      records = await memoryPageWithValues(storage, matched.slice(0, limit), reader);
      total = matched.length;
      totalBytes = await shownMemoryBytes(storage, matched, reader);
    } else {
      let loaded: MemoryRecord[];
      if (ownerScope && !agentParam) {
        // Owner-scope: GHII + all the owner's agents + eco apps (deduped, GHII first) via the service.
        // (services/owner-scope/memory.ts remains the shared impl the service composes, so the workflow signal
        // evaluator reads the exact same set — same-owner-access invariant.)
        loaded = await memoryDb.listOwnerScope(req.auth!.owner, { prefix, visibility, tags, maxFlags, archived });
      } else {
        loaded = await storage.listMemory(gaii, { prefix, visibility, tags, maxFlags, archived });
      }
      // The one presentation of memory values: the classification reader plus the credential mask.
      records = await presentMemories(reader, await organismView(await admitAsOwner(loaded)));

      // ?count=true with tag/maxFlags filters — count from the materialized list (rare path). Before
      // the limit, like the meta path: a count answers "how many are there", not "how many did I ask for".
      if (req.query.count === 'true') {
        res.json(success(config.nodeId, countAnswer(records.length, records)));
        return;
      }
      total = records.length;
      for (const r of records) {
        totalBytes += Buffer.byteLength(JSON.stringify(r.value), 'utf8');
      }
    }

    noteListed(records);
    const limits = await limitsFor({ storage, config }, gaii);
    // Each item says whether its record carries risk marks, for an AI reader, as the search below does.
    const asked = await recordsForReader({ storage, config }, callerOf(req, config.nodeId, storage), records);
    res.json(success(config.nodeId, {
      ...(asked.warning ? { content_risk_warning: asked.warning } : {}),
      items: asked.records.map(({ record: r, value, risk }) => ({
        key: r.key,
        owner_gaii: r.ownerGaii,
        value,
        ...(risk ? { content_risk: risk } : {}),
        visibility: r.visibility,
        zone: visibilityToZone(r.visibility),
        tags: r.tags,
        version: r.version,
        flagCount: r.flagCount ?? 0,
        created_at: r.createdAt,
        updated_at: r.updatedAt,
        ai_provenance_id: r.aiProvenanceId ?? null,
        // Same key under other same-owner identities; those copies are shadowed by this one
        // and appear nowhere else in the response (owner-scope listings only).
        ...((r as { alsoUnder?: string[] }).alsoUnder ? { also_under: (r as { alsoUnder?: string[] }).alsoUnder } : {}),
        // TARGET-082: an AI shown a warning-classified record is told so, per item.
        ...warningField(r),
      })),
      total,
      ...(await omittedAsOwner()),
      ...(records.length < total
        ? { shown: records.length, truncated: true,
            hint: `Showing the first ${records.length} of ${total}. Narrow with prefix/tags, add include=meta to drop the values, or raise limit (max ${MEMORY_LIST_MAX_LIMIT}).` }
        : {}),
      quota: {
        max_keys: limits.memoryMaxKeysPerAgent,
        used_keys: total,
        max_bytes: limits.memoryQuotaMb * 1024 * 1024,
        used_bytes: totalBytes,
        ...(await accountUsage({ storage, config }, gaii)),
      },
    }, [
      {
        description: 'Write a new memory entry',
        method: 'POST',
        url: '/v1/memory',
        example_body: { key: 'example-key', value: 'example-value', visibility: 'private' },
      },
    ]));
  });

  // GET /v1/memory/search — search memory entries (MUST be before :key to avoid capture)
  // Owner sessions search across all their agents' memory
  router.get('/v1/memory/search', requireAuth(), requireExternalPrincipal(), requireScope('memory:read'), singleQuery(config.nodeId, 'agent', 'type', 'q', 'visibility', 'prefix'), numberQuery(config.nodeId, 'max_flags'), async (req, res) => {
    const isOwnerSession = isOwnerInPerson(req.auth);
    // Same as the listing above: resolved, so `?agent=` cannot compare equal to a bare owner name and
    // search a coordinate nothing is filed under. Semgrep did not flag this one — searchText takes its
    // identities inside an options object rather than as the first argument — but it is the same
    // handler shape three hundred lines down, so it is fixed with the two that were flagged.
    let gaii = resolveIdentity(req.auth!, config.nodeId);
    const agentParam = req.query.agent as string | undefined;
    if (agentParam && agentParam !== gaii) {
      const callerOwner = req.auth!.owner;
      const targetAgent = await storage.getAgent(agentParam);
      if (!targetAgent || targetAgent.owner !== callerOwner) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'You can only search memory of your own agents'));
        return;
      }
      gaii = agentParam;
    }
    // `type` narrows to what a record IS: a CSV of semantic types (`schema:Person`,
    // `aimeat:Task`, or a full IRI). Records have carried `@type` since Phase 0.7 and no door could
    // ask about it, so the annotation was written and never read.
    const typeParam = req.query.type as string | undefined;
    const wantedTypes = typeParam ? typeParam.split(',').map(t => t.trim()).filter(Boolean) : [];

    // `q` is required UNLESS a type is given. "Every Person record I have" is a real question and it
    // has no text in it. The type string is then the query: `@type` is indexed like any other scalar
    // in the value, so searching for it finds the candidates, and matchesType makes the answer exact
    // by dropping records that merely mention the string somewhere else.
    const q = (req.query.q as string | undefined) ?? (wantedTypes.length === 1 ? wantedTypes[0] : '');
    if (!q) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        wantedTypes.length > 1
          ? 'q is required when more than one type is given: searching several types at once needs something to search for.'
          : 'q query parameter is required'));
      return;
    }

    const visibility = req.query.visibility as string | undefined;
    const maxFlagsParam = req.query.max_flags;
    const maxFlags = maxFlagsParam ? wholeQuery(maxFlagsParam, 0) : undefined;
    // Optional prefix — scopes the content search to one namespace/group (e.g. "organism.{id}.")
    // so the profile Memory tab can search within an expanded group.
    const prefix = req.query.prefix as string | undefined;
    // Result cap — honours the documented `per_page`, or `limit` as an alias (default 200, hard max 500).
    const limitParam = (req.query.limit ?? req.query.per_page) as string | undefined;
    const limit = limitParam !== undefined ? Math.min(500, Math.max(1, parseInt(limitParam, 10) || 200)) : 200;

    // ONE indexed query across the identity set via the librarian's searchText primitive (SQLite FTS5 /
    // Mongo searchBlob), ranked best-first. Owner sessions cover GHII + every agent + every ecosystem app
    // (resolved by the service); an agent/eco session (or ?agent=) searches just that one identity.
    // The search aimeat_memory_search runs too (services/memory/query.ts).
    const found = await searchMemoryRecords({ storage, config }, {
      ownerScopeOf: (isOwnerSession && !agentParam) ? req.auth!.owner as string : null, gaii,
      q, keyPrefix: prefix, visibility, maxFlags, limit,
    });
    // `.version.N` history rows are immutable snapshots and never what a search is looking for. The
    // node MCP tool has dropped them since it was written and this door had no way to ask, which is
    // half of why the same tool name meant two different searches (review item 6.4). Opt-IN, so
    // every REST caller that exists keeps the answer it has always had.
    const includeVersions = req.query.include_versions !== 'false';
    // ?agent= naming a sibling: without memory:read-as-owner only what visibility admits (audit #42).
    const searchCaller = callerOf(req, config.nodeId, storage);
    const searchesAsOwner = !agentParam || readsAsOwner(searchCaller);
    const visible: MemoryRecord[] = ownerScopeView(found, resolveIdentity(req.auth!, config.nodeId), searchesAsOwner, 'caller');
    // A sibling's organism records pass the organism read rule too, as on the listing (v57).
    // A connected outside app's own organism records pass its data areas, as on the listing.
    const all = agentParam ? await organismReadableRecords({ storage, config }, searchCaller, visible)
      : searchCaller.kind === 'ecosystem' ? await ecoListedRecords(storage, searchCaller.principal, visible) : visible;
    const kept = includeVersions ? all : all.filter(r => !isVersionKey(r.key));
    // Typed against the stored value, then presented: the classification reader plus the credential
    // mask (TARGET-082). A hit this reader may not see is not in the answer or the total.
    const results = await presentHits(readerFor({ storage, config }, req.auth),
      wantedTypes.length ? kept.filter(r => matchesType(r.value, wantedTypes)) : kept);
    if (agentParam && searchesAsOwner) noteServiceRead(resolveIdentity(req.auth!, config.nodeId), results);

    // `include=meta` answers with a SNIPPET and the byte size instead of the whole value, which is
    // the shape the node MCP tool has always returned. Without it, "which keys mention this" pulled
    // every matching record across the wire and through a model's context. Same word and same
    // meaning as the listing door beside it, fixed for the same reason on 2026-09-04 (pitfalls §44).
    // Each result says whether its record carries risk marks, for an AI reader; a held one's words are
    // left out (services/content/risk-read.ts).
    const rr = await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage),
      results.map(r => ({ subject: { kind: 'memory' as const, owner: r.ownerGaii, key: r.key }, text: contentRiskTextOf(r.value), provenanceId: r.aiProvenanceId })));
    if (req.query.include === 'meta') {
      res.json(success(config.nodeId, {
        ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
        results: results.map((r, i) => withRisk({ ...searchHitShape(r, q), ai_provenance_id: r.aiProvenanceId ?? null, ...warningField(r) } as Record<string, unknown>, rr.items[i] ?? null, ['snippet'])),
        total: results.length,
        query: q,
        hint: 'Snippets only. Read a full value with GET /v1/memory/{key}.',
      }));
      return;
    }

    res.json(success(config.nodeId, {
      ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
      results: results.map((r, i) => withRisk({
        key: r.key,
        value: r.value,
        visibility: r.visibility,
        zone: visibilityToZone(r.visibility),
        tags: r.tags,
        version: r.version,
        flagCount: r.flagCount ?? 0,
        created_at: r.createdAt,
        updated_at: r.updatedAt,
        ai_provenance_id: r.aiProvenanceId ?? null,
        ...warningField(r),
      } as Record<string, unknown>, rr.items[i] ?? null, ['value'])),
      total: results.length,
      query: q,
    }));
  });
}
