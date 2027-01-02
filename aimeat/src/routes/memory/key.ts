/**
 * @file src/routes/memory/key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Per-key memory routes: GET/DELETE/PUT /v1/memory/:key and CORS management; the public GET /v1/memory/:gaii/:key read is registered from routes/memory/public-read.ts. Extracted from src/routes/memory.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — PUT takes visibility `workspace` with `workspace_refs` or `workspace_ref`; left out, the
 *     record keeps the workspaces it has (Core DATA-06). An agent that reads a same-owner record as absent
 *     names no other group or workspace for it: that changes who reads it, as its level does.
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-29 — GET /v1/memory/deleted with `owner_scope=true`: what the person and all their agents deleted,
 *     a page at a time, each with whose record it is; GET /v1/memory/deleted/:key: what one of them holds
 *     (Jouni, 2026-12-29).
 *   2026-12-28 — An operator's DELETE with `?owner=` is the admin route's delete: on
 *     moderation.binding_decisions it takes a reason and is kept as a decision (operatorDeleteRecord;
 *     security review portion 85, H-4).
 *   2026-12-27 — PUT accepts the tags a record already has whatever their number; a new list keeps the limit.
 *   2026-12-26 — A delete and a restore name the app of an app grant to the bin service, and a refused
 *     restore answers its details (F-625e24d7b2).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — A record's origin list has at most 300 origins of 300 characters (utils/origin-list.ts;
 *     security review portion 76).
 *   2026-12-26 — PUT with `ttl_hours: null` keeps the record with no end; it kept the old lifetime (U8, C4).
 *   2026-12-26 — A change of a key's CORS origins keeps a flag raised while it ran (security review portion 72, C2).
 *   2026-12-24 — A read by an operator service's agent as the owner is one line on the person's feed
 *     (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-22 — The refusal of an AI job's record names the job endpoints (reservedKeyRefusalText).
 *   2026-12-22 — PUT, DELETE, restore and the bin listing take `?agent=`: the owner in person acts on that
 *     agent's record alone, by POST /v1/memory's rule on `agent`. An edit in an agent's view changed the
 *     owner's record of the same key (security review portion 30).
 *   2026-12-22 — The way back after a delete says that a full bin ends it earlier (services/quota/bin-room.ts).
 *   2026-12-22 — The refusal of a reserved key says what writes an EXCHANGE listing, need or bid instead
 *     (reservedKeyRefusalText; security review portion 36, F-7e38adabc2).
 *   2026-12-15 — GET /v1/memory/:key with owner_scope or ?agent= answers 403 READ_AS_OWNER_REQUIRED, with
 *     memory:read-as-owner and the allow address, for a same-owner record only its visibility hides,
 *     instead of 404 (seventh chat walk: an agent could not read back its own owner_scope record).
 *   2026-12-15 — PUT /v1/memory/:key/cors checks the origin list with utils/origin-list.ts, the rule the
 *     account's own list asks; same answers (coherence R9).
 *   2026-12-13 — GET /v1/memory/:key answers `pending_publish_request` to an agent or app whose own change
 *     of this public record waits for the owner (services/publish-requests/public-update.ts). PUT holds
 *     such a change through the shared write (services/memory/write.ts step 5b).
 *   2026-12-08 — GET /v1/memory/:key answers written_by_app, the stable id of the app that wrote the value.
 *   2026-11-21 — GET /v1/memory/:key gives the risk read the record's provenance id, so its writer decides
 *     whether the words are checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — GET /v1/memory/:key carries content_risk to an AI reader and withholds a held value
 *     (services/content/risk-read.ts).
 *   2026-11-20 — GET /v1/memory/:key records the open for the value signals (services/value/signal-buffer.ts).
 *   2026-11-09 — GET /v1/memory/:key with owner_scope or ?agent= shows a caller a same-owner record kept
 *     at organism:<id> when that organism admits it (ownerScopeViewAdmitting).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — PUT /:key with owner_scope: a caller that reads a sibling's record as absent does not
 *     change its visibility, 403 SCOPE_DENIED naming memory:read-as-owner; the value and tags it still
 *     edits (secaudit2026oct26, put-owner-scope-sibling-relabel-bypasses-read-as-owner).
 *   2026-10-25 — PUT /:key with owner_scope reaches the owner's agents only for a principal of this
 *     node that is not an ecosystem app, as GET and the list do (secaudit2026oct22,
 *     memory-key-route:owner-scope-ecosystem-not-excluded). DELETE and restore ask the same in
 *     services/memory-bin.ts.
 *   2026-10-19 — PUT /cors/:key writes the origin list on the version it read (setMemoryIfVersion) and
 *     reads again on a conflict, so a value written meanwhile stays (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-18 — PUT /:key asks the publish gate like POST: 202 with `publish_request` (plan
 *     doc-mvcn6c7e4e5q, V4.4).
 *   2026-10-16 — PUT /:key refuses a change of an agent's live crew definition's browser site list
 *     unless the owner writes it in person (403 OWNER_APPROVES_SITES; QA audit F07b-02).
 *   2026-10-16 — PUT /:key writes through services/memory-write.ts writeMemoryRecord: the archive guard and every after-write effect (workflow trigger, Tracked Response, EXCHANGE reconcile, ecosystem push, automation recipes) now run on an update too (QA audit D2-03, F05a-03).
 *   2026-10-15 — GET /:key with owner_scope or ?agent= naming a sibling: an agent without
 *     memory:read-as-owner gets another identity's record only when its visibility admits a same-owner
 *     reader, and 404 otherwise (feature-list audit #42).
 *   v1.11.7 — 2026-10-12 — PUT refuses an app tool manifest or offers document carrying the old morsel
 *     price with 400 MORSEL_PRICE_REMOVED from 4.0.0 (services/morsel/legacy-pacing-write.ts).
 *   v1.11.6 — 2026-10-11 — PUT refuses an `agents.` key that carries an identity where the agent's
 *     name belongs: 400 AGENT_KEY_NOT_A_NAME (utils/agent-key-address.ts).
 *   v1.11.5 — 2026-10-11 — The `memory` change of a record only its owner reads goes to that owner's
 *     streams (event-bus.ts emitRecordChange). DELETE and restore no longer emit a second, global
 *     event after the one their service sends.
 *   v1.11.4 — 2026-10-08 — PUT stamps the caller (resolve(req)) as the writer; the agent namespace an
 *     owner's edit lands in is only where it is stored. An owner correcting an agent's record was
 *     stamped model-written under the agent's name (aiprov E6).
 *   v1.11.3 — 2026-10-08 — A stamped update states the value's medium (text or data). A visibility-only update keeps its record, whose label is decided when it is served.
 *   v1.11.2 — 2026-10-07 — DELETE reads `?owner=` only as a single string; a repeated one is no override (code scanning alerts 1704-1707).
 *   v1.11.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.11.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2). DELETE ?owner= computes its roles with rolesWithOperator and writes recordOperatorAccess, the trail the admin memory route writes.
 *   v1.10.0 — 2026-09-29 — TARGET-082 review: GET /v1/memory/:key answers `classificationWarning`
 *     when an AI is shown a warning-classified record. GET /v1/memory/:gaii/:key moved to
 *     routes/memory/public-read.ts (max-file-lines), where its visibility gate now runs before the
 *     classification reader. GET /v1/memory/deleted lists only the bin keys the reader may see.
 *   v1.9.0 — 2026-09-29 — PUT schedules write-time classification of a changed value
 *     (services/classification/classify-on-write.ts, TARGET-082 V3).
 *   v1.8.0 — 2026-09-29 — Both reads show a value through presentMemory (the classification reader
 *     plus the credential mask, TARGET-082); a record the reader may not see answers as absent.
 *   v1.7.0 — 2026-09-26 — GET /v1/memory/:gaii/:key answers a Design Book part with 403
 *     DESIGN_BOOK_PART, naming GET /v1/designbook/:id, the one door that reads a part
 *     (utils/own-door-keys.ts). Soft or not, signed in or not.
 *   v1.6.2 — 2026-09-26 — PUT stores the provenance record it stamps only once the version-checked
 *     write lands (secaudit 2026-09, N2). It was stored before the write, so a write that lost the
 *     swap answered 409 and left a record about bytes that were never stored.
 *   v1.6.1 — 2026-09-24 — POST /v1/memory/:key/restore carries workspaceAccess as the delete does,
 *     hands the service the caller's roles, and says the service's organism or append-only refusal
 *     as it is instead of as NOT_RESTORABLE (A6-12).
 *   v1.6.0 — 2026-09-24 — PUT refuses a key only the node writes (`__redirect__`) with RESERVED_KEY,
 *     whoever asks.
 *   v1.5.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.5.0 — 2026-09-16 — Every read answer shows a credential record redacted (shownMemoryValue), and
 *     PUT refuses openrouter.apikey and commerce.psp with SECRET_RECORD.
 *   v1.4.1 — 2026-09-13 — PUT refuses an EXCHANGE listing source whose changed text would break an
 *     ODPS length cap, 422 ODPS_FIELD_TOO_LONG, through odpsWriteRefusal like every other write door.
 *   v1.4.0 — 2026-09-13 — PUT /v1/memory/:key refuses a workspace record whose space the workspace
 *     manifest does not declare, 422 UNDECLARED_SPACE, before it stamps or writes anything: the
 *     developer's decision, and the same refusal POST /v1/memory and every workspace door answer.
 *   v1.3.0 — 2026-08-11 — The cross-owner read resolves the accessor's identity instead of passing
 *     the raw JWT `sub`. An owner session carries a bare account name, so no sharing-group
 *     membership and no consent grant could match it: a person could not read what had been shared
 *     with them, while their own agents could. Same fix the storage-file twin GET /v1/pub took in
 *     July; this side of the pair had been left. Decision d-resolve-identity.
 *   v1.2.0 — 2026-08-01 — TARGET-058: the reads carry `meta.provenance` + the AI-Disclosure / Link
 *     headers, and the writes stamp a non-human principal that declared nothing (Mint-3).
 *   v1.1.0 — 2026-07-19 — public :gaii/:key read supports ?soft=1 (200 + exists:false, identical
 *     for missing and hidden records — no existence leak), matching the authed route
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/memory.ts (max-file-lines)
 */

import { routeText } from '../../utils/uri-decode.js';
import { recordValueRead } from '../../services/value/signal-buffer.js';
import { noteServiceRead } from '../../services/operator-services/read-log.js';
import type { Request, Response, Router } from 'express';
import { deleteMemoryRecord, restoreMemoryRecord, type MemoryBinOutcome } from '../../services/memory-bin/bin.js';
import { operatorDeleteRecord } from '../../services/memory-bin/operator-delete.js';
import { ownerBin } from '../../services/memory-bin/owner-bin.js';
import { readBinnedRecord } from '../../services/memory-bin/binned-read.js';
import type { Refusal } from '../../services/moderation/review.js';
import { requireAuth, requireRole, requireScope, requireExternalPrincipal } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery, numberQuery, wholeQuery } from '../../middleware/single-query.js';
import { MemoryUpdateBodySchema, validateBody } from '../../models/schemas.js';
import { writeMemoryRecord } from '../../services/memory/write.js';
import { emitResourceUpdated, emitResourceListChanged } from '../../services/resource-events.js';
import { enqueueMemoryReplication } from '../../services/memory/replication.js';
import { emitRecordChange } from '../../services/event-bus.js';
import { recordMemoryTouch } from '../../services/value/write-tally-buffer.js';
import { ecoMayReadKey, ecoMayWriteKey } from '../../services/ecosystem-record/access.js';
import { appMayWriteKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { isSecretRecordKey, secretRecordWriteRefusal } from '../../services/secret/records.js';
import { presentMemory } from '../../services/classification/present-memory.js';
import { pendingPublishRequestFor } from '../../services/publish-requests/public-update.js';
import { readerFor } from '../../services/classification/reader.js';
import { warningField } from '../../services/classification-answer/exits.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { registerPublicReadRoute } from './public-read.js';
import { ownerGhiiOf, isForeignPrincipal, isOwnerInPerson } from '../../utils/gaii.js';
import { loadServedProvenance, envelopeMeta, setProvenanceHeaders } from '../../services/ai/provenance-marks.js';
import { type MemoryRouteCtx, isAnonymousGaii, visibilityToZone } from './shared.js';
import { normalizeWorkspaceRefs } from '../../utils/workspace-ref.js';
import { workspaceWithoutLevelRefusal } from '../../storage/memory-sharing.js';
import { logger } from '../../utils/logger.js';
import { rolesWithOperator } from '../../services/operator/override.js';
import { readsAsOwner, ownerScopeViewAdmitting, hiddenRecordRelabel, hiddenOwnerRecordRefusal, READ_AS_OWNER_SCOPE } from '../../services/owner-scope/scope-read.js';
import { callerOf } from '../../middleware/caller.js';
import { denyScope403 } from '../../auth/deny.js';
import { riskForRead } from '../../services/content/risk-read.js';
import { contentRiskTextOf } from '../../services/content/risk-intake.js';
import { originListRefusal } from '../../utils/origin-list.js';
import { namedAgentTarget } from '../../services/record/write-target.js';

/** How many times PUT /v1/memory/cors/:key reads the record again after another write of it. */
const CORS_ATTEMPTS = 10;

export function registerKeyRoutes(router: Router, ctx: MemoryRouteCtx): void {
  const { config, storage, memoryDb, stats, peers, resolve, workspaceAccess } = ctx;

  /**
   * `?agent=` on a write, a delete, a restore and the bin: the one agent whose record is meant, by the
   * rule POST /v1/memory asks for its `agent`. `{}` when none is named; null when the answer is sent.
   */
  async function namedAgent(req: Request, res: Response): Promise<{ gaii?: string } | null> {
    const agent = req.query.agent;
    if (agent === undefined) return {};
    // An empty or repeated `agent` names nobody, and it is never read as "the owner's record".
    if (typeof agent !== 'string' || !agent) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', '`agent` names one agent by its full identity (name#owner@node).'));
      return null;
    }
    const named = await namedAgentTarget(storage, req.auth!, resolve(req), agent);
    if ('gaii' in named) return named;
    res.status(403).json(error(config.nodeId, 'FORBIDDEN', named.deny === 'not-in-person'
      ? 'Only the owner in person may name another agent\'s memory record' : 'You can only name your own agents'));
    return null;
  }

  // GET /v1/memory/:key — read a memory entry
  // BEFORE `/v1/memory/:key`, AND THAT IS THE WHOLE REASON IT SITS HERE. Express matches in
  // registration order, so declared after it this route never runs: the literal `deleted`
  // becomes the key and the answer is "Memory key not found: deleted" — a 404 that looks like
  // an empty bin and is really a route that was never reached.
  // GET /v1/memory/deleted — what is in the bin, and how long each one has left.
  //
  // Its own route rather than a flag on the listing, because the two answer different questions: the
  // listing is "what do I have", this is "what did I throw away". A flag would have put the bin one
  // typo away from every AI-facing material assembly, which is the mistake the whole exclusion
  // machinery exists to prevent.
  router.get('/v1/memory/deleted', requireAuth(), requireExternalPrincipal(), requireScope('memory:read'), singleQuery(config.nodeId, 'owner_scope', 'q', 'exclude_prefix', 'limit', 'offset'), numberQuery(config.nodeId, 'limit', 'offset'), async (req, res) => {
    const named = await namedAgent(req, res);
    if (!named) return;
    const gaii = named.gaii ?? resolve(req);
    const graceMs = config.memoryDeleteGraceDays * 86_400_000;
    // The person's own bin and their agents', a page at a time (services/memory-bin/owner-bin.ts).
    if (req.query.owner_scope === 'true' && !named.gaii) {
      if (!isOwnerInPerson(req.auth)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the owner in person lists what all their agents deleted. An agent can list its own deleted records.', 403, { leave_out: 'owner_scope' }));
        return;
      }
      const limit = Math.min(500, Math.max(1, wholeQuery(req.query.limit, 50)));
      const offset = Math.max(0, wholeQuery(req.query.offset, 0));
      const page = await ownerBin({ storage, config }, req.auth, { ghii: gaii, ownerName: req.auth!.owner as string }, {
        q: String(req.query.q ?? '').slice(0, 200), limit, offset,
        exclude: String(req.query.exclude_prefix ?? '').split(',').map(p => p.trim()).filter(Boolean).slice(0, 50),
      });
      res.json(success(config.nodeId, {
        items: page.items.map(r => ({
          key: r.key, owner_gaii: r.ownerGaii, deleted_at: r.deletedAt, deleted_by: r.deletedBy,
          restorable_until: new Date(Date.parse(r.deletedAt) + graceMs).toISOString(),
        })),
        total: page.total, limit, offset, grace_days: config.memoryDeleteGraceDays,
      }));
      return;
    }
    // What is in the bin is still content: a key this reader may not see is not listed (TARGET-082).
    const rows = await readerFor({ storage, config }, req.auth)
      .show(await storage.listDeletedMemory(gaii), r => memoryTarget(r.ownerGaii, r.key));
    res.json(success(config.nodeId, {
      items: rows.map(r => ({
        key: r.key,
        deleted_at: r.deletedAt,
        deleted_by: r.deletedBy ?? null,
        // What a person actually needs: not the date it went, but how long they have left.
        restorable_until: graceMs > 0 && r.deletedAt
          ? new Date(new Date(r.deletedAt).getTime() + graceMs).toISOString()
          : null,
      })),
      grace_days: config.memoryDeleteGraceDays,
    }));
  });

  // GET /v1/memory/deleted/:key — what a deleted record holds, before it is put back. Registered before
  // the public GET /v1/memory/:gaii/:key, which would take `deleted` for an identity.
  router.get('/v1/memory/deleted/:key', requireAuth(), requireExternalPrincipal(), requireScope('memory:read'), singleQuery(config.nodeId, 'agent', 'owner_scope'), async (req, res) => {
    const named = await namedAgent(req, res);
    if (!named) return;
    const out = await readBinnedRecord({ storage, config }, callerOf(req, config.nodeId, storage), readerFor({ storage, config }, req.auth), {
      key: routeText(req.params.key), ...(named.gaii ? { holder: named.gaii } : {}),
      ownerScope: req.query.owner_scope === 'true',
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.data));
  });

  router.get('/v1/memory/:key', requireAuth(), requireExternalPrincipal(), requireScope('memory:read'), workspaceAccess, singleQuery(config.nodeId, 'agent'), async (req, res) => {
    let gaii = resolve(req);
    const key = routeText(req.params.key);

    // Owner may target one of their own agents' keyspace via ?agent= (mirrors list/search).
    const agentParam = req.query.agent as string | undefined;
    const isOwnerSession = isOwnerInPerson(req.auth);
    if (agentParam && agentParam !== gaii) {
      const targetAgent = await storage.getAgent(agentParam);
      // `targetAgent.owner !== req.auth!.owner` compares NAMES, and a federated visitor's name is
      // the local part of an account on another node: it matches the local namesake's agents.
      if (!targetAgent || targetAgent.owner !== req.auth!.owner || isForeignPrincipal(req.auth)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'You can only read memory of your own agents'));
        return;
      }
      gaii = agentParam;
    }

    // Ecosystem (GEAI) data-area allowlist (model A / strict): an organism read needs an owner-granted
    // `read` area — mirroring the write gate. Flat (own eco: namespace) keys pass through freely.
    if (req.auth!.roles.includes('ecosystem') && !(await ecoMayReadKey(storage, req.auth!.sub, key))) {
      res.status(403).json(error(config.nodeId, 'DATA_AREA_DENIED', `Read of "${key}" is not permitted by this app's data-area allowlist`));
      return;
    }

    // Owner sessions read across their owner-scope (GHII + agents + ecosystem apps), GHII-first —
    // the same broadening list/search use, so the profile Memory tab can lazy-load any listed key's
    // value (many are written under an agent's GAII, not the owner's GHII). ?owner_scope=true lets
    // other same-owner principals (app grants, agents) opt into the same set — mirroring the list
    // route's opt-in (same-owner-access invariant), e.g. a document's live aimeat-memory embed
    // reading a key an MCP agent wrote.
    //
    // NOT an ecosystem app, for the same reason the list route excludes one (routes/memory/crud.ts):
    // a GEAI is fenced to the data areas its owner granted, and this flag must not be the way
    // around that fence. The eco gate above only inspects `organism.` keys — everything else is
    // waved through as "the app's own namespace", which is true right up until owner_scope makes
    // the read target the OWNER's namespace instead. Measured before this line existed: an app
    // whose only granted area was `service.peeker.*` read a `private` owner key by passing the
    // flag, and `openrouter.*` sits in the same namespace.
    const isEcosystem = req.auth!.roles.includes('ecosystem');
    // NOT a federated session, whatever its role says. The owner-scope is resolved from the bare
    // owner NAME, and a visitor signed in from another node carries the local part of THEIR name:
    // the fan-out would read the local account that happens to share it. Their own records are
    // keyed by their home GHII (utils/gaii.ts resolveIdentity), which the plain read below uses.
    const ownerScopeRead = (isOwnerSession || req.query.owner_scope === 'true')
      && !agentParam && !isEcosystem && !isForeignPrincipal(req.auth);
    let record = ownerScopeRead
      ? await memoryDb.getOwnerScope(req.auth!.owner, key)
      : await storage.getMemory(gaii, key);
    // Another same-owner identity's record (owner_scope, or ?agent= naming a sibling): a caller that
    // does not read as the owner sees it only when its visibility admits a same-owner reader, and a
    // hidden one answers as an absent one (memory:read-as-owner, feature-list audit #42).
    // A record kept at organism:<id> passes when that organism admits this caller.
    let hiddenAsOwner: typeof record = null;
    if (record && (ownerScopeRead || agentParam)
      && !(await ownerScopeViewAdmitting(storage, [record], resolve(req), readsAsOwner(callerOf(req, config.nodeId, storage)), isForeignPrincipal(req.auth), 'caller')).length) {
      hiddenAsOwner = record;
      // A hidden owner copy shadowed the caller's own record of the same key: the caller still reads its own.
      record = ownerScopeRead ? await storage.getMemory(resolve(req), key) : null;
    }
    // On-read TTL check: if TTL has expired, treat as not found and delete
    if (record && record.ttlHours && record.ttlHours > 0) {
      const expiresAt = new Date(record.createdAt).getTime() + record.ttlHours * 3_600_000;
      if (Date.now() > expiresAt) {
        await storage.deleteMemory(record.ownerGaii, key);
        record = null;
      }
    }
    // The one presentation of a memory value (classification + credential mask). A record this
    // reader may not see answers exactly as an absent one.
    const shown = record ? await presentMemory(readerFor({ storage, config }, req.auth), record) : null;
    if (!shown) {
      // Soft read: callers that treat absence as a normal empty state (UI preference
      // keys, optional config) pass ?soft=1 to get a 200 with a null value instead of a
      // 404. Avoids browser-console 404 noise for keys that legitimately may not exist yet.
      if (req.query.soft) {
        res.json(success(config.nodeId, { key, value: null, exists: false }));
        return;
      }
      // A same-owner record only its visibility hides, such as the owner_scope record this agent just
      // wrote: the refusal names the permission, as aimeat_memory_read does. An expired record, or one
      // the classification reader hides, stays absent.
      const hiddenLive = hiddenAsOwner && !(hiddenAsOwner.ttlHours && hiddenAsOwner.ttlHours > 0
        && Date.now() > new Date(hiddenAsOwner.createdAt).getTime() + hiddenAsOwner.ttlHours * 3_600_000);
      const refusal = hiddenAsOwner && hiddenLive && await presentMemory(readerFor({ storage, config }, req.auth), hiddenAsOwner)
        ? hiddenOwnerRecordRefusal(hiddenAsOwner, resolve(req), config.baseUrl) : null;
      if (refusal) {
        res.status(403).json(error(config.nodeId, refusal.error, refusal.message, undefined, {
          how_to_fix: refusal.how_to_fix, ...(refusal.allow_url ? { allow_url: refusal.allow_url, one_press: refusal.one_press } : {}),
        }));
        return;
      }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key not found: ${key}`));
      return;
    }
    record = shown;
    // An operator service's agent that reads as the owner writes the person's feed line (security review, item 49.5).
    if ((ownerScopeRead || agentParam) && readsAsOwner(callerOf(req, config.nodeId, storage))) noteServiceRead(resolve(req), [record]);

    stats?.increment('memory_reads');
    // A reader other than the maker opened an AI-made record: a use (services/value/signal-buffer.ts).
    recordValueRead({ ownerGaii: record.ownerGaii, key: record.key, readerPrincipal: resolve(req) });

    // TARGET-058: how this record's value was made, on the ONE envelope carrier plus the two
    // response headers. The read is already authorized above, so the caller may see the whole
    // record: provenance travels with content a caller is entitled to.
    const prov = await loadServedProvenance(storage, config, record.aiProvenanceId, { full: true });
    setProvenanceHeaders(res, prov);
    // The content risk marks travel with the value to an AI reader (a token, not the person in
    // person); a value held from this reader is not in the answer (services/content/risk-read.ts).
    const [risk] = (await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage),
      [{ subject: { kind: 'memory', owner: record.ownerGaii, key: record.key }, text: contentRiskTextOf(record.value), provenanceId: record.aiProvenanceId }])).items;
    // The reader's own change of this public record that waits for the owner (publish-requests/public-update.ts).
    const pending = await pendingPublishRequestFor({ storage, config }, resolve(req), record);

    res.json(success(config.nodeId, {
      ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
      ...(pending ? { pending_publish_request: pending } : {}),
      key: record.key,
      // Always present, both ways. The soft-miss branch above returns exists:false, and a HIT used
      // to return no `exists` field at all — so a caller written as `if (!data.exists)` read every
      // successful read as a miss, silently, and only on the path where the data WAS there.
      exists: true,
      value: risk?.held ? null : record.value,
      visibility: record.visibility,
      zone: visibilityToZone(record.visibility),
      tags: record.tags,
      version: record.version,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      // The ATTACHED half of AI provenance (TARGET-058). null = UNSTATED, which is not the same as
      // "a human wrote it" — resolve it at /v1/provenance/:id to find out what was actually claimed.
      ai_provenance_id: record.aiProvenanceId ?? null,
      // The app whose grant wrote the value, null when none did. Left out on a shared place's record: another member can be its last writer.
      ...(record.key.startsWith('organism.') ? {} : { written_by_app: record.writtenByApp ?? null }),
      // TARGET-082: an AI shown a warning-classified record is told so, on this door as on MCP.
      ...warningField(record),
      ...(risk ? { content_risk: risk } : {}),
      _ddc: {
        flagCount: record.flagCount ?? 0,
        version: record.version,
        freshness: record.updatedAt,
        visibility: record.visibility,
      },
    }, [
      { description: 'Update this memory entry', method: 'POST', url: '/v1/memory', example_body: { key: record.key, value: '...new value...' } },
      { description: 'Delete this memory entry', method: 'DELETE', url: `/v1/memory/${encodeURIComponent(key)}` },
      { description: 'List all memory keys', method: 'GET', url: '/v1/memory' },
    ], envelopeMeta(prov)));
  });

  // DELETE /v1/memory/:key — delete a memory entry
  router.delete('/v1/memory/:key', requireAuth(), requireExternalPrincipal(), requireScope('memory:delete'), workspaceAccess, async (req, res) => {
    const gaii = resolve(req);
    const key = routeText(req.params.key);

    // Anonymous namespace enforcement
    if (isAnonymousGaii(gaii) && !key.startsWith('anonymous.')) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous agents can only delete keys prefixed with "anonymous."'));
      return;
    }
    const named = await namedAgent(req, res);
    if (!named) return;
    if (named.gaii && req.query.owner !== undefined) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name one holder: `agent` for your own agent, or `owner` as the operator.'));
      return;
    }

    // WHO MAY REMOVE WHAT lives in services/memory-bin/bin.ts, because the tool surfaces ask the same
    // question and a second copy here is the drift this codebase keeps paying for. What stays in
    // the route is what belongs to the route: the operator's ?owner= override (a ROLE check, and
    // roles are the door's business), the owner-scope opt-in, and the workspace guard below.
    // A repeated `?owner=` arrives as an array, which the identity tests in the service cannot read.
    const ownerOverride = typeof req.query.owner === 'string' ? req.query.owner : undefined;
    const isOwnerSession = isOwnerInPerson(req.auth);
    // The operator half of ?owner= asks isOperatorCaller through rolesWithOperator, as the MCP tools
    // ask askOperator: the operator's agent holding operator:admin passes too, and the service
    // (memory-bin.ts binRefusal) reads 'operator' from the same computed list.
    const roles = ownerOverride ? await rolesWithOperator(storage, req.auth) : req.auth!.roles;
    const binReq = {
      caller: gaii,
      ownerName: req.auth!.owner as string,
      key,
      ownerScope: isOwnerSession || req.query.owner_scope === 'true',
      ...(named.gaii ? { onlyIn: named.gaii } : {}),
      ownerOverride: (ownerOverride && roles.includes('operator')) ? ownerOverride : null,
      roles,
      // An agent's reach to a record under its owner's own identity is decided from these in the
      // service (memory:write-as-owner), as the write under the owner is.
      scopes: req.auth!.scopes ?? [],
      ...(req.auth!.app ? { app: req.auth!.app } : {}),
    };

    // Who to ask, if somebody later wonders where it went. The principal, not the owner name:
    // `req.auth.owner` is the human on an agent token too, so it would name the wrong party.
    // The tombstone, and the moment it stops being takeable back.
    //
    // The append-only write guard used to be run here, inline, and the MCP tool that calls the same
    // service ran nothing. It is inside deleteMemoryRecord now, with the organism namespace check,
    // so a fourth door cannot arrive without them. The answer is unchanged: 409 WRITE_CONFLICT with
    // the violations, 404 for the two codes this door has always returned.
    //
    // The operator's ?owner= is the delete DELETE /v1/admin/memory/:owner/:key makes: the same reason, the
    // same operator trail, the same decision (services/memory-bin/operator-delete.ts).
    const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
    const outcome: MemoryBinOutcome | Refusal = binReq.ownerOverride
      ? await operatorDeleteRecord({ storage, config }, req.auth!, { ...binReq, ownerOverride: binReq.ownerOverride }, reason)
      : await deleteMemoryRecord({ storage, config }, binReq);
    if (!outcome.ok) {
      const violations = 'violations' in outcome ? outcome.violations : undefined;
      res.status(outcome.status ?? 404).json(error(config.nodeId, outcome.code, outcome.message,
        outcome.status ?? 404, violations ? { violations } : 'details' in outcome ? outcome.details : undefined));
      return;
    }

    emitResourceUpdated(outcome.ownerGaii, `aimeat://memory/${encodeURIComponent(key)}`);
    emitResourceListChanged(outcome.ownerGaii);

    // THE WAY BACK IS IN THE ANSWER. A person who has just deleted something by mistake should not
    // have to go looking for how to undo it, and an agent reading this envelope learns the route
    // without being told. `restorable_until` is the promise the sweeper keeps; only a bin that holds
    // more than one more quota gives up its oldest earlier (services/quota/bin-room.ts).
    const graceDays = outcome.graceDays;
    // The same holder on the way back, or the restore would look for the owner's own record first.
    const holder = named.gaii ? `?agent=${encodeURIComponent(named.gaii)}` : '';
    res.json(success(config.nodeId, {
      deleted: true,
      key,
      restorable_until: outcome.restorableUntil,
      grace_days: graceDays,
    }, [
      ...(graceDays > 0
        ? [{ description: 'Changed your mind — put it back, until then or until the bin is full', method: 'POST', url: `/v1/memory/${encodeURIComponent(key)}/restore${holder}` }]
        : []),
      { description: 'See everything waiting to be removed', method: 'GET', url: `/v1/memory/deleted${holder}` },
      { description: 'List remaining memory keys', method: 'GET', url: '/v1/memory' },
    ]));
    // No change event from here: deleteMemoryRecord tells the streams, scoped to the record's owner
    // when nobody else read it. A second, global one from this route would undo that.
  });

  // POST /v1/memory/:key/restore — take it back.
  //
  // `memory:write`, not `memory:delete`: restoring puts a record back into the working set, which is
  // a write. An agent trusted to remove things is not automatically trusted to make them reappear,
  // and the person who has to live with the record is the one whose scope should say so.
  //
  // `workspaceAccess` as on the delete beside it: putting a record back into an organism namespace
  // is a write there, so the caller must still be allowed to write it (A6-12).
  router.post('/v1/memory/:key/restore', requireAuth(), requireExternalPrincipal(), requireScope('memory:write'), workspaceAccess, async (req, res) => {
    const gaii = resolve(req);
    const key = routeText(req.params.key);
    const named = await namedAgent(req, res);
    if (!named) return;
    const out = await restoreMemoryRecord({ storage, config }, {
      caller: gaii, ownerName: req.auth!.owner as string, key,
      ...(named.gaii ? { onlyIn: named.gaii } : {}),
      // Same reach as the delete beside it, and for the same reason: whoever could remove a
      // sibling's key has to be able to put it back, or the undo is narrower than the act.
      ownerScope: isOwnerInPerson(req.auth) || req.query.owner_scope === 'true',
      // The organism namespace rule inside the service reads the roles, as the delete's does.
      roles: req.auth!.roles,
      scopes: req.auth!.scopes ?? [],
      ...(req.auth!.app ? { app: req.auth!.app } : {}),
    });
    if (!out.ok) {
      // A refusal about the key and the caller (the organism rule, the append-only guard) is said
      // as it is: it tells nothing about whether a record exists. Everything else is ONE REFUSAL FOR
      // THREE CAUSES, said as the one thing a person can act on. It was never deleted, it was never
      // yours, or the window closed and it is genuinely gone — and the node cannot tell the first
      // two apart without turning this route into a way to ask whether somebody else's key exists.
      if (out.code !== 'NOT_RESTORABLE') {
        res.status(out.status ?? 404).json(error(config.nodeId, out.code, out.message,
          out.status ?? 404, out.violations ? { violations: out.violations } : out.details));
        return;
      }
      res.status(404).json(error(config.nodeId, 'NOT_RESTORABLE',
        'There is nothing of that name waiting to be put back. Either it was never deleted, or it has already been removed for good.'));
      return;
    }
    const holder = named.gaii ?? gaii;
    emitResourceUpdated(holder, `aimeat://memory/${encodeURIComponent(key)}`);
    emitResourceListChanged(holder);
    // The change event is restoreMemoryRecord's, scoped as the delete's is.
    res.json(success(config.nodeId, { restored: true, key, owner_gaii: out.ownerGaii }, [
      { description: 'Read it', method: 'GET', url: `/v1/memory/${encodeURIComponent(key)}` },
    ]));
  });

  // PUT /v1/memory/:key — update memory with optimistic locking
  router.put('/v1/memory/:key', requireAuth(), requireExternalPrincipal(), requireScope('memory:write'), workspaceAccess, validateBody(MemoryUpdateBodySchema, config.nodeId), async (req, res) => {
    const gaii = resolve(req);
    const key = routeText(req.params.key);
    const { value, visibility, tags, ttl_hours, version, group_id, workspace_ref, workspace_refs, ai_provenance_id } = req.body ?? {};

    // Anonymous namespace enforcement
    if (isAnonymousGaii(gaii) && !key.startsWith('anonymous.')) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous agents can only update keys prefixed with "anonymous."'));
      return;
    }

    // Ecosystem (GEAI) data-area allowlist: an organism deposit needs an owner-granted area.
    if (req.auth!.roles.includes('ecosystem') && !(await ecoMayWriteKey(storage, req.auth!.sub, key))) {
      res.status(403).json(error(config.nodeId, 'DATA_AREA_DENIED', `Write to "${key}" is not permitted by this app's data-area allowlist`));
      return;
    }

    // A key only the node writes is refused to everyone, the owner included (utils/reserved-keys.ts).
    if (isServerWrittenKey(key)) {
      const refusal = serverWrittenKeyRefusal(key);
      res.status(403).json(error(config.nodeId, refusal.code, refusal.message));
      return;
    }
    // An `agents.` key names the agent by its name, never by its identity (utils/agent-key-address.ts).
    const misaddressed = agentKeyRefusal(key);
    if (misaddressed) {
      res.status(400).json(error(config.nodeId, misaddressed.code, misaddressed.message));
      return;
    }
    // Reserved-key guard (DNA invariant #2): apps may not overwrite server-trusted owner keys
    // (openrouter.*/ai-usage.*/profile.*). See utils/reserved-keys.ts.
    if (!appMayWriteKey(req.auth!.roles, key)) {
      res.status(403).json(error(config.nodeId, 'RESERVED_KEY', reservedKeyRefusalText(key)));
      return;
    }
    // A record that holds a credential is shown redacted here and written only by its own door.
    if (isSecretRecordKey(key)) {
      res.status(403).json(error(config.nodeId, 'SECRET_RECORD', secretRecordWriteRefusal(key).message));
      return;
    }

    // The owner can update anything the owner owns, whoever wrote it; `?owner_scope=true` extends
    // the same reach to another same-owner principal that already carries memory:write — an app
    // grant, or an agent — as GET and DELETE do (same-owner-access invariant). An ecosystem app and
    // a visitor from another node are excluded, as on GET and on the list: the app works in its own
    // eco: namespace, and a visitor's owner name names no account here.
    const ownerScopeWrite = (isOwnerInPerson(req.auth) || req.query.owner_scope === 'true')
      && !req.auth!.roles.includes('ecosystem') && !isForeignPrincipal(req.auth);
    // An agent the owner named: that agent's record alone, whatever the owner or a sibling holds here.
    const named = await namedAgent(req, res);
    if (!named) return;
    let effectiveGaii = named.gaii ?? gaii;
    let existing = await storage.getMemory(effectiveGaii, key);
    if (!existing && ownerScopeWrite && !named.gaii) {
      const agents = await storage.getAgentsByOwner(req.auth!.owner as string);
      for (const agent of agents) {
        const found = await storage.getMemory(agent.gaii, key);
        if (found) { existing = found; effectiveGaii = agent.gaii; break; }
      }
    }
    if (!existing) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key not found: ${key}`));
      return;
    }

    // Defense-in-depth: verify ownership
    if (existing.ownerGaii !== effectiveGaii) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only modify your own memory records'));
      return;
    }

    if (existing.version !== version) {
      res.status(409).json(error(config.nodeId, 'VERSION_CONFLICT',
        `Expected version ${version} but current is ${existing.version}`,
        409, { current_version: existing.version, your_version: version }));
      return;
    }

    const who = callerOf(req, config.nodeId, storage);
    const namedWorkspaces = normalizeWorkspaceRefs(workspace_refs, workspace_ref);
    // A sibling's record this caller reads as absent (GET answers 404 for it): the value and tags are
    // still its to edit, who may read the record is not. A relabel to 'owner' handed the agent the
    // record on its next read without memory:read-as-owner (secaudit2026oct26,
    // put-owner-scope-sibling-relabel-bypasses-read-as-owner). The owner in person and an app read as
    // the owner and pass, as does an agent holding the tick.
    const relabel = effectiveGaii === gaii || isOwnerInPerson(req.auth)
      ? null : hiddenRecordRelabel(existing, gaii, readsAsOwner(who), visibility, { groupId: group_id, workspaceRef: namedWorkspaces });
    if (relabel) {
      denyScope403(req, res, [READ_AS_OWNER_SCOPE], relabel);
      return;
    }
    const misplaced = workspaceWithoutLevelRefusal(visibility ?? existing.visibility, namedWorkspaces);
    if (misplaced) { res.status(misplaced.status).json(error(config.nodeId, misplaced.code, misplaced.message)); return; }

    // From here the write is the shared one (services/memory/write.ts), the same sequence POST
    // /v1/memory and aimeat_memory_write run: the archive guard (record, workspace, organism), the
    // undeclared-space refusal, the schema lock, the ODPS and legacy-pacing refusals, the three
    // ceilings, the provenance statement, the version-checked write and
    // everything a write sets off (Tracked Response, EXCHANGE reconcile, workflow trigger, ecosystem
    // push, automation recipes, replication, live events). This route carried its own copy until
    // 2026-10-16 and had none of the guard or the after-effects, so an archived record changed on a
    // PUT, and an edit from the Memory page or AIMEAT.data.update() started no workflow (QA audit
    // D2-03, F05a-03). What stays here is what only an update says: the record exists, its stored
    // fields are the defaults for the fields left out, and `version` is required.
    const written = await writeMemoryRecord({
      storage, config, peers, emitResourceUpdated, emitResourceListChanged, onDirectoryChange: ctx.onDirectoryChange, stats,
      fromAgent: who.kind === 'agent',
      ownerName: who.owner,
    }, {
      // The WRITER (`gaii`, the caller) is who provenance names; `effectiveGaii` is the namespace the
      // record lives in, which differs when the owner edits an agent's record.
      principal: gaii,
      targetGaii: effectiveGaii,
      scopes: [...who.scopes],
      roles: [...who.roles],
      federated: who.visitor,
      ...(req.auth!.app ? { app: req.auth!.app } : {}),
    }, {
      // Making the record public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4.4).
      gatePublic: true,
      key,
      value: value !== undefined ? value : existing.value,
      visibility: visibility ?? existing.visibility,
      tags: tags ?? existing.tags,
      tagLimit: true,
      // Null is the caller's own answer (no end); only a field left out keeps the stored lifetime.
      ttlHours: ttl_hours !== undefined ? ttl_hours : existing.ttlHours ?? null,
      ...((visibility ?? existing.visibility) === 'group' && (group_id ?? existing.groupId) ? { groupId: group_id ?? existing.groupId } : {}),
      // None named: the shared writer keeps the workspaces of a record that is at this level already.
      ...((visibility ?? existing.visibility) === 'workspace' ? { workspaceRef: namedWorkspaces || undefined } : {}),
      expectedVersion: version,
      ...(ai_provenance_id ? { declaredProvenanceId: ai_provenance_id } : {}),
      // A visibility or tag edit is not new content: the record keeps the statement it has.
      valueUnchanged: value === undefined,
      ...(existing.aiProvenanceId ? { keptProvenanceId: existing.aiProvenanceId } : {}),
      pipeline: 'memory.update',
      ownerScoped: effectiveGaii === ownerGhiiOf(effectiveGaii),
    });
    if (!written.ok) {
      if (written.code === 'VERSION_CONFLICT') {
        // The details this route has always answered a lost race with.
        const current = await storage.getMemory(effectiveGaii, key);
        res.status(409).json(error(config.nodeId, 'VERSION_CONFLICT',
          `Expected version ${version} but current is ${current?.version ?? 'unknown'}`,
          409, { current_version: current?.version, your_version: version }));
        return;
      }
      res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, written.details));
      return;
    }
    const record = written.record;

    // 202 when making the record public waits for the owner; the rest of the change is stored.
    res.status(written.publishRequest ? 202 : 200).json(success(config.nodeId, {
      ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
      key: record.key,
      visibility: record.visibility,
      zone: visibilityToZone(record.visibility),
      tags: record.tags,
      version: record.version,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      ...(written.warnings.length ? { warnings: written.warnings } : {}),
    }, [
      { description: 'Read this memory entry', method: 'GET', url: `/v1/memory/${encodeURIComponent(key)}` },
    ]));
  });

  // ── CORS per-memory-key management ──

  // GET /v1/memory/cors/:key — Get memory key CORS allowed origins
  router.get('/v1/memory/cors/:key', requireAuth(), requireRole('agent'), requireScope('memory:read'), async (req, res) => {
    const gaii = resolve(req);
    const key = routeText(req.params.key);

    const record = await storage.getMemory(gaii, key);
    if (!record) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found`));
      return;
    }

    // Resolve effective origins: memory → agent → GHII → node
    let effective = config.corsAllowedOrigins;
    let inherited = 'node';

    const ghii = await storage.getGHIIByOwner(req.auth!.owner);
    if (ghii?.allowedOrigins?.length) {
      effective = ghii.allowedOrigins;
      inherited = 'ghii';
    }
    const agent = await storage.getAgent(gaii);
    if (agent?.allowedOrigins?.length) {
      effective = agent.allowedOrigins;
      inherited = 'agent';
    }
    if (record.allowedOrigins?.length) {
      effective = record.allowedOrigins;
      inherited = 'none';
    }

    res.json(success(config.nodeId, {
      key: record.key,
      allowed_origins: record.allowedOrigins ?? null,
      effective,
      inherited_from: inherited,
    }));
  });

  // PUT /v1/memory/cors/:key — Set memory key CORS allowed origins
  router.put('/v1/memory/cors/:key', requireAuth(), requireRole('agent'), requireScope('memory:write'), async (req, res) => {
    const gaii = resolve(req);
    const key = routeText(req.params.key);

    // The one read of the record, again after a conflicting write below.
    const readRecord = () => storage.getMemory(gaii, key);
    const record = await readRecord();
    if (!record) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found`));
      return;
    }

    // Defense-in-depth: verify ownership even though getMemory is scoped by GAII
    if (record.ownerGaii !== gaii) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only modify your own memory records'));
      return;
    }

    const { allowed_origins } = req.body ?? {};

    // null = inherit from node default, array = explicit origins (utils/origin-list.ts)
    const originsRefused = originListRefusal(allowed_origins, record.allowedOrigins);
    if (originsRefused) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', originsRefused));
      return;
    }

    // Written on the version that was read: a value written to the key meanwhile is read again and
    // keeps its new value, and only the origin list changes.
    const origins = allowed_origins === null ? undefined : allowed_origins as string[];
    let current: typeof record | null = record;
    let landed = false;
    for (let attempt = 0; attempt < CORS_ATTEMPTS && current && !landed; attempt++) {
      current.allowedOrigins = origins;
      current.updatedAt = new Date().toISOString();
      // The flag count is storage's to keep: a flag may have been raised since the read.
      landed = !!(await storage.setMemoryIfVersion({ ...current, key: current.key, flagCount: undefined }, current.version));
      if (!landed) current = await readRecord();
    }
    if (!current) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found`));
      return;
    }
    if (!landed) {
      res.status(409).json(error(config.nodeId, 'VERSION_CONFLICT', `Memory key "${key}" changed at every attempt. Try again.`));
      return;
    }
    recordMemoryTouch({ ownerGaii: record.ownerGaii, key: record.key, writerPrincipal: gaii, kind: 'write' });

    // C.3: Event-driven replication queue integration
    if (peers) {
      enqueueMemoryReplication(record.ownerGaii, record.key, config, storage, peers).catch(err => {
        // Non-critical for THIS request: the scheduled sync picks the record up later. Logged because an
        // enqueue that keeps failing means replication runs only at sync cadence.
        logger.warn('memory write: replication enqueue failed, leaving it to the scheduled sync', { error: String(err) });
      });
    }

    res.json(success(config.nodeId, {
      key: record.key,
      allowed_origins: current.allowedOrigins ?? null,
    }));
    emitRecordChange('memory', record.ownerGaii, current.visibility);
  });

  // GET /v1/memory/:gaii/:key, the cross-owner read: routes/memory/public-read.ts (max-file-lines).
  registerPublicReadRoute(router, ctx);
}
