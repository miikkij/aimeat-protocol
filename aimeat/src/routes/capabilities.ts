/**
 * @file capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Capability Layer REST API: discovery, CRUD, invoke proxy, telemetry, vouch, test.
 * @structure
 *   - discovery: GET /v1/capabilities and /:id, with the private-row rules
 *   - CRUD: POST / PUT / DELETE, each rendering what services/capabilities/record.ts decided
 *   - invoke, telemetry, vouch, test
 * @usage Mounted by mountRoutes(); the shared write lives in services/capabilities/record.ts.
 * @version-history
 *   2026-12-28 — The read, the invoke and the telemetry of a capability the node withholds go on for a buyer
 *     whose right is running (security review portions 85 and 86, C-2).
 *   2026-12-27 — The list leaves out what the node withholds, for all but an operator (consumer accounts phase 5).
 *   2026-12-25 — An invoke reads the caller's account before the call, so an account erased while it ran
 *     gets no line in the call log (security review portion 60).
 *   2026-12-24 — A filter given twice to the list answers 400 and names it; it answered 500 (Jouni, 2026-12-24).
 *   2026-12-24 — Telemetry and the test call answer 404 for a capability the caller may not read, as the read
 *     does and as a missing id does (F-d22a50e729).
 *   2026-12-22 — Another owner's row comes in its public form on the list and the read (public-view.ts); a list
 *     without an account names published statuses only and holds at most 100 rows a page (500 with an
 *     account); telemetry counts nothing for a capability the caller may not read; the owner's
 *     side manages a capability one of the owner's agents made (security review portion 33).
 *   2026-12-16 — The list adds the capabilities for the network and its tags a caller from the network reaches (federation phase C.2).
 *   v1.10.0 — 2026-12-12 — GET /v1/capabilities takes view=list: each row without its input and
 *     output schema, usage, exports and examples, which /:id still gives. The Capabilities page reads
 *     the whole registry at once, and those fields were about 40 % of it (4.9 MB for 2206 rows).
 *   v1.9.0 — 2026-12-12 — AI functions phase 2: invoke takes dry_run, compare_version and check_output
 *     (services/ai-functions/invoke-options.ts); a write's caller says whether it may make model calls (an update plan's tests).
 *   v1.8.0 — 2026-12-12 — AI functions: POST takes `function`, invoke takes `version` and runs a
 *     function as the caller (callerOf and aiCallerOf), its call log keeps the input's field names
 *     only, and GET shows the function behind a row (AI functions phase 1).
 *   v1.7.1 — 2026-11-14 — GET /v1/capabilities/:id and POST /v1/capabilities/:id/invoke reach the
 *     capability through capabilityFor (services/capabilities/capability-for.ts), which the two MCP
 *     tools now ask too (structure programme 2026-11, unit 2b, B10).
 *   v1.7.0 — 2026-11-13 — PUT passes the body to updateCapability and decides nothing itself. The list
 *     of fields the node owns and the webhook policy of an update moved to
 *     services/capability-record.ts (PATCHABLE_CAPABILITY_FIELDS, webhookPolicyRefusal), where they
 *     read the normalised source and webhook and hold for every caller of the service.
 *   v1.6.4 — 2026-11-03 — Invoke passes a thrown refusal's details, so MCP_CAPABILITY_NEEDS_APPROVAL names the node setting that asked (secaudit2026nov02d round 13b).
 *   v1.6.3 — 2026-10-27 — Invoke passes the acting principal (callerPrincipal) beside the caller's authority, so a remote MCP server's grant for an app narrows that app here too (secaudit2026oct26).
 *   2026-10-26 — GET /:id and invoke serve a private capability, one with an unknown visibility word, and
 *     a draft, pending_review or rejected one to the owner, the owner's agents and apps, and the operator
 *     only; everyone else gets 404 NOT_FOUND (services/capability-reach.ts; secaudit2026oct22).
 *   2026-10-21 — The list's anonymous branch asks isAnonymousPrincipal, so the minted anonymous token sees
 *     public active capabilities only (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.6.1 — 2026-10-16 — The list's policy no longer carries `publishers`: the setting behind it was enforced nowhere (QA audit D8-05).
 *   2026-10-16 — POST, PUT and DELETE /v1/capabilities admit the owner's agent holding capability:write, the
 *     word aimeat_capabilities_create/_update/_delete declare, and POST/DELETE /:id/vouch admit the owner's
 *     agent holding the same word, which aimeat_capabilities_vouch now declares too: the node MCP, the connector MCP and /local/call (which call
 *     these routes) give one answer. An agent's capability is stored under its own GAII, as the MCP tools
 *     store it. requireRole('agent') keeps an app grant and an ecosystem app out (QA audit D2-02).
 *   v1.6.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.1.0 - 2026-09-03 - The list's policy carries call_counting (whether direct extension calls
 *     are counted into stats); source_type filter accepts app-tool and offering.
 *   v1.0.0 - 2026-05-02 - Initial capability layer endpoints
 *   v1.0.1 - 2026-07-29 - POST /v1/capabilities: normalise `source` per field. A partial source
 *            (e.g. {type:'manual'}) built a record with ref undefined and crashed the insert into a
 *            500 (sourceRef is NOT NULL on both backends); an unknown type or a missing ref on a
 *            non-manual type is now a 400 INVALID_INPUT.
 *   v1.1.0 - 2026-08-11 - August 2026 audit step 8: create, update, delete, vouch and the
 *            post-invoke record moved into services/capability-record.ts, which the MCP tools now
 *            call as well. This file keeps the envelope and nothing else. PUT now applies the
 *            moderation gate to a status change, which it never did — publishing a public
 *            capability on a moderated node no longer skips the review the tool door enforced.
 *   v1.2.0 - 2026-08-14 - August 2026 audit NEW-2: PUT handed the whole request body to the shared
 *            write, so an owner could award themselves the node operator's review by patching
 *            `trust`, and could set their own invocation counters by patching `stats`. The body is
 *            now filtered against SERVER_OWNED_CAPABILITY_FIELDS before it leaves this file.
 *   v1.3.0 - 2026-08-14 - August 2026 audit: PUT applied no webhook policy at all, so a node running
 *            capabilityWebhooks 'disabled' or 'allowlist_only' was defeated in two requests - create
 *            without a webhook, then PUT one on. The gate now fires on a CHANGE of the webhook the
 *            node would end up calling, with the same three refusal codes createCapability gives.
 *   v1.4.0 - 2026-08-15 - The telemetry ping stops taking three things on the caller's word. It is
 *            self-reported by design (a client-side call is one the node never saw, and a
 *            third-party caller is the normal case), but any authenticated principal could ping ANY
 *            id — including one that does not exist, which wrote stats for a row nobody owns — with
 *            an unbounded duration that moves the published average by any amount, and with free
 *            `lastError` text rendered on somebody else's public capability record. The capability
 *            must now exist, the duration is clamped, and the error TEXT is taken from the owner
 *            only; a third party still counts their failure. E2E test-quality audit finding A12.
 *   v1.5.0 - 2026-09-24 - POST /:id/invoke hands the service the session's scopes (heldScopes), so a
 *            capability over a remote MCP tool refuses a caller without mcp:use.
 *   v1.5.1 - 2026-09-24 - …and whether the caller is the owner in person (callAuthority), so an app
 *            under a grant is never taken for its owner.
 */
import { Router } from 'express';
import {
  createCapability, updateCapability, deleteCapability, vouchCapability, unvouchCapability, recordCapabilityInvocation,
} from '../services/capabilities/record.js';
import type { Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, CapabilityFilter } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { requireAuth, requireRole, requireScope } from '../auth/middleware.js';
import { callAuthority } from '../auth/effective-scopes.js';
import { remoteFunctionRef, remoteCallerOf, runRemoteFunction, localFunctionId } from '../services/ai-functions/remote.js';
import { FunctionRunError } from '../services/ai-functions-record/run-error.js';
import { resolveIdentity, callerPrincipal } from '../utils/gaii.js';
import { isOperatorCaller, operatorOverride } from '../services/operator/override.js';
import { capabilityFor, capabilityUnknownTo } from '../services/capabilities/capability-for.js';
import { withheldActionRight } from '../services/extension/withheld.js';
import { isCapabilityOwnersSide, isPublishedStatus } from '../services/capabilities-record/reach.js';
import { capabilityForReader, listPage, listPageSize, LIST_MAX, LIST_MAX_ANONYMOUS } from '../services/capabilities/public-view.js';
import { functionDetailFor } from '../services/ai-functions/ops.js';
import { fieldNamesOf } from '../services/ai-functions/log-input.js';
import { functionOptionsOf } from '../services/ai-functions/invoke-options.js';
import { callerOf } from '../middleware/caller.js';
import { accountsNow } from '../services/account/late-write.js';
import { aiCallerOf } from './ai-policy.js';
import { networkWordsFor } from '../services/federation/network/visibility-reach.js';

/** A self-reported client-side call cannot legitimately claim to have taken longer than this, and
 *  an unbounded number moves the published average by any amount the reporter chooses. One hour. */
const MAX_TELEMETRY_DURATION_MS = 3_600_000;

export function capabilitiesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
  // A buyer whose right is running goes on by the capability's id when the node withholds the extension.
  const holdsRight = withheldActionRight({ storage, config });
  /** Who is asking, in the shape the shared write expects. */
  // `aiAllowed`: an AI function's update plan runs its tests as this writer (services/ai-functions/internal/plan.ts).
  const caller = async (req: Request) => {
    const c = callerOf(req, config.nodeId, storage);
    return { gaii: resolve(req), isOperator: await isOperatorCaller(storage, req.auth), aiAllowed: c.has('ai:use'), holds: (word: string) => c.has(word) };
  };
  // Who an AI function runs as: the caller object, who asks as the model policy reads it (an app
  // grant is its app), and whether it may call a model at all (the owner in person, or ai:use).
  const functionCallerOf = (req: Request) => {
    const session = callerOf(req, config.nodeId, storage);
    // What a sold function's charge reads of the session: an app grant spends only with contract:spend,
    // an agent only with exchange:invoke (services/ai-functions/internal/sale.ts).
    const spend = { kind: session.kind, roles: [...session.roles], scopes: [...session.scopes], appGrantId: req.auth?.app_grant ?? null };
    return { session, ai: aiCallerOf(req, config.nodeId), aiAllowed: session.has('ai:use'), spend };
  };

  // ── Discovery (Tier 0 for public, Tier 1 for private) ──

  router.get('/v1/capabilities', singleQuery(config.nodeId, 'search', 'tags', 'authRequired', 'source_type', 'status', 'owner'), async (req, res) => {
    const filters: CapabilityFilter = {};
    if (req.query.search) filters.search = req.query.search as string;
    if (req.query.tags) filters.tags = (req.query.tags as string).split(',');
    if (req.query.callable !== undefined) filters.callable = req.query.callable === 'true';
    if (req.query.authRequired) filters.authRequired = req.query.authRequired as string;
    if (req.query.source_type) filters.sourceType = req.query.source_type as string;
    if (req.query.status) filters.status = req.query.status as string;
    if (req.query.owner) filters.ownerGhii = req.query.owner as string;
    filters.page = listPage(req.query.page);
    const anonymous = !req.auth || isAnonymousPrincipal(req.auth);
    filters.perPage = listPageSize(req.query.per_page, anonymous ? LIST_MAX_ANONYMOUS : LIST_MAX);
    const reader = { identity: req.auth ? resolve(req) : null, operator: !anonymous && await isOperatorCaller(storage, req.auth) };

    // Anonymous callers (incl. the shared anonymous identity injected by global optionalAuth in
    // anonymous mode — req.auth is TRUTHY then) see only PUBLIC capabilities that were published: active
    // ones, or the published status they ask for. A draft, an entry under review and a rejected one are
    // on no public list, as GET /:id answers 404 for them (services/capabilities-record/reach.ts). Testing
    // `!req.auth` alone leaked owner-marked-private rows (ownerGhii, webhookUrl) to the anon internet.
    if (anonymous) {
      filters.visibility = 'public';
      if (!filters.status) filters.status = 'active';
    } else if (!reader.operator) {
      // Registered non-operator: PUBLIC capabilities + your OWN (any visibility). Never another owner's
      // private rows (which carry webhookUrl / ownerGhii). Mirrors the anonymous restriction above — the
      // anon path was gated, but registered users previously saw every owner's private capabilities.
      filters.publicOrOwner = resolve(req);
      // A caller from a node this one shares a network with also finds the capabilities for that
      // network and its tags (federation phase C.2).
      const words = [...await networkWordsFor(storage, config, filters.publicOrOwner)];
      if (words.length) filters.alsoVisibilities = words;
    }

    if (!reader.operator) filters.leaveOutWithheld = true;
    const result = anonymous && !isPublishedStatus(filters.status!) ? { capabilities: [], total: 0 } : await storage.listCapabilities(filters);
    // Another owner's row comes in its public form (services/capabilities/public-view.ts).
    const rows = result.capabilities.map(cap => capabilityForReader(cap, reader));
    // view=list: the rows a list draws, without the fields a reader opens one entry for.
    const capabilities = req.query.view === 'list'
      ? rows.map(({ inputSchema: _i, outputSchema: _o, usage: _u, exports: _e, examples: _x, ...row }) => row)
      : rows;
    res.json(success(config.nodeId, {
      ...result,
      capabilities,
      policy: {
        publishing: config.capabilityPublishing,
        webhooks: config.capabilityWebhooks,
        // Whether direct extension calls are counted into stats; proxy calls always are.
        call_counting: config.capabilityCallCounting,
      },
    }));
  });

  router.get('/v1/capabilities/:id', async (req, res) => {
    // A private capability, an unknown visibility word, and a capability never published (draft,
    // pending_review, rejected) are served to the owner's side and the operator only, and answer
    // everyone else as a missing id does (services/capabilities-record/reach.ts; secaudit2026oct22). The same
    // function answers aimeat_capabilities_get.
    const found = await capabilityFor(storage, config, { identity: req.auth ? resolve(req) : null, auth: req.auth },
      req.params.id as string, 'read', holdsRight);
    if (!found.ok) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));

    // An AI function's row carries the function: its kept versions and its current definition, the
    // prompt included when the reader is on the owner's side or the function shows it (ops.ts).
    const cap = found.capability;
    const identity = req.auth ? resolve(req) : null;
    const fn = cap.source.type === 'ai-function'
      ? await functionDetailFor(storage, cap, isCapabilityOwnersSide(cap, identity), identity)
      : null;
    const view = capabilityForReader(cap, { identity, operator: await isOperatorCaller(storage, req.auth) });
    res.json(success(config.nodeId, fn ? { ...view, function: fn } : view));
  });

  // ── CRUD (the owner, or the owner's agent holding capability:write, manages its own capabilities) ──
  // WHO. The word the three MCP tools declare, asked of an agent here too: the connector's tools and
  // /local/call call these routes, so an owner-only gate refused there what the node MCP allowed.
  // The identity is resolveIdentity's, so an agent's capability lands under its own GAII, as the MCP
  // tools have always stored it, and ownership is compared on the same id (QA audit D2-02).

  router.post('/v1/capabilities', requireAuth(), requireRole('agent'), requireScope('capability:write'), async (req, res) => {
    const body = req.body;
    const created = await createCapability({ storage, config }, await caller(req), {
      id: body.id, name: body.name, summary: body.summary, visibility: body.visibility,
      source: body.source, status: body.status,
      authRequired: body.authRequired, callable: body.callable,
      inputSchema: body.inputSchema, outputSchema: body.outputSchema, exports: body.exports,
      usage: body.usage, whenToUse: body.whenToUse, whenNotToUse: body.whenNotToUse,
      examples: body.examples, dependencies: body.dependencies,
      webhookUrl: body.webhookUrl, cost: body.cost, trustRequired: body.trustRequired,
      redactedFields: body.redactedFields, tags: body.tags,
      ...(body.function !== undefined ? { function: body.function } : {}),
    });
    if (!created.ok) return res.status(created.status).json(error(config.nodeId, created.code, created.message));
    res.status(201).json(success(config.nodeId, created.value));
  });

  router.put('/v1/capabilities/:id', requireAuth(), requireRole('agent'), requireScope('capability:write'), async (req, res) => {
    // The body goes to updateCapability as it arrived. Which of its keys an update may carry, the
    // source check and the webhook policy are all decided there, on the normalised values, after the
    // NOT_FOUND and FORBIDDEN answers: a caller who does not own the capability learns nothing about
    // the webhook it holds. A key the update does not take is dropped, never refused: the answer is
    // the stored record, so a client that PUTs a whole record back keeps working.
    const body: unknown = req.body;
    const patch = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const updated = await updateCapability({ storage, config }, await caller(req), req.params.id as string, patch);
    if (!updated.ok) return res.status(updated.status).json(error(config.nodeId, updated.code, updated.message));
    res.json(success(config.nodeId, updated.value));
  });

  router.delete('/v1/capabilities/:id', requireAuth(), requireRole('agent'), requireScope('capability:write'), async (req, res) => {
    const removed = await deleteCapability({ storage, config }, await caller(req), req.params.id as string);
    if (!removed.ok) return res.status(removed.status).json(error(config.nodeId, removed.code, removed.message));
    res.json(success(config.nodeId, { deleted: true }));
  });

  // ── Invoke (Tier 1) ──

  router.post('/v1/capabilities/:id/invoke', requireAuth(), requireScope('work:request'), async (req, res) => {
    const callerGhii = resolve(req);
    // An AI function on another node (`aifn:<owner>@<node>/<name>`) runs there, as the caller's own
    // account on that node, through the node they attached (services/ai-functions/remote.ts).
    const remote = remoteFunctionRef(req.params.id as string, config.nodeId);
    if (remote) {
      try {
        // The acting principal as the proxy's own call route names it: an app by its GEAI.
        const who = remoteCallerOf(callerOf(req, config.nodeId, storage), callAuthority(req.auth!), callerPrincipal(req.auth!, config.nodeId));
        const out = await runRemoteFunction({ storage, config }, who, remote, req.body?.input ?? {}, {
          ...(typeof req.body?.version === 'string' ? { version: req.body.version as string } : {}),
          ...(req.body?.dry_run === true ? { dryRun: true } : {}),
        });
        return res.json(success(config.nodeId, out));
      } catch (err) {
        if (!(err instanceof FunctionRunError)) throw err;
        return res.status(err.statusCode).json(error(config.nodeId, err.code, err.message, undefined, err.details));
      }
    }
    // Ownership (SECURITY): what the read route hides, invoke hides too, with the same 404: a private
    // capability, an unknown visibility word, and a capability never published reach the owner's side
    // and the operator only (services/capabilities-record/reach.ts; secaudit2026oct22). The same function
    // answers aimeat_capabilities_invoke.
    // An app grant names its app (`app`, set by the node at mint): an AI function bound to that app runs
    // for the person using it although the function is private (ai-functions/reach.ts).
    const viaApp = req.auth?.roles?.includes('app') && typeof req.auth.app === 'string' ? req.auth.app : null;
    // An id that names this node with its owner is this node's own function.
    const found = await capabilityFor(storage, config, { identity: callerGhii, auth: req.auth, app: viaApp }, localFunctionId(req.params.id as string, config.nodeId), 'invoke', holdsRight);
    if (!found.ok && found.reason === 'BOUND_USE_ONLY') {
      return res.status(403).json(error(config.nodeId, 'FUNCTION_BOUND_USE_ONLY', 'This AI function runs only through the app or the workflow it is bound to; its author did not allow calling it directly.'));
    }
    if (!found.ok) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));
    const cap = found.capability;
    const accounts = await accountsNow(storage, callerGhii);
    const jwt = (req.headers.authorization || '').replace('Bearer ', '');
    const mode = (req.query.mode as string) === 'raw' ? 'raw' as const : 'normal' as const;
    const input = req.body.input || {};

    try {
      const { invokeCapability } = await import('../services/capabilities/invoke.js');
      // This door proves work:request only. What else the session holds, and whether it is the
      // owner in person, goes with the call, so a capability over a remote MCP tool asks for
      // mcp:use there, as every MCP door does.
      // The grant on a remote MCP server is matched against the acting principal: an app under a
      // grant by its eco: identity, as POST /v1/mcp-servers/:id/call does (secaudit2026oct26).
      // An AI function runs as this caller (services/ai-functions/run.ts): the caller object and who
      // asks as the model policy reads it (an app grant is its app), and the version it pinned.
      const isFunction = cap.source.type === 'ai-function';
      const version = typeof req.body?.version === 'string' ? req.body.version as string : undefined;
      // dry_run, compare_version and check_output (services/ai-functions/invoke-options.ts).
      const opts = isFunction ? functionOptionsOf(req.body) : { ok: true as const, value: {} };
      if (!opts.ok) return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', opts.message));
      const result = await invokeCapability(config, storage, cap, input, callerGhii, jwt, mode,
        undefined, {
          ...callAuthority(req.auth!), principal: callerPrincipal(req.auth!, config.nodeId),
          ...(isFunction ? { functionCaller: functionCallerOf(req), ...(version ? { functionVersion: version } : {}), functionOptions: opts.value } : {}),
        });

      // The call log of a function keeps the input's field names only: its owner reads the log, and
      // never another caller's input (decision-ai-functions-seeing-and-using-are-separate-...).
      await recordCapabilityInvocation({ storage }, cap, callerGhii, isFunction ? fieldNamesOf(input, cap.inputSchema) : input, { ok: true, durationMs: result.duration_ms }, accounts);

      res.json(success(config.nodeId, result));
    } catch (err) {
      const e = err as { statusCode?: number; code?: string; message?: string; details?: unknown };
      const statusCode = e.statusCode || 500;
      const code = e.code || 'INVOKE_FAILED';
      const message = err instanceof Error ? err.message : String(err);

      const isFunction = cap.source.type === 'ai-function';
      // A function's failure is logged by its code alone: the message can carry words of the caller's
      // input or of the model's answer, and the row's stats and log are read by others.
      await recordCapabilityInvocation({ storage }, cap, callerGhii, isFunction ? fieldNamesOf(input, cap.inputSchema) : input, { ok: false, message: isFunction ? code : message }, accounts);

      // This refusal names the node setting that asked in details; a function's refusal names what was
      // wrong with the input or the answer; other throws keep their old shape.
      res.status(statusCode).json(error(config.nodeId, code, message, undefined,
        code === 'MCP_CAPABILITY_NEEDS_APPROVAL' || isFunction ? e.details : undefined));
    }
  });

  // ── Telemetry (client-side stats ping) ──

  // A client-side invocation is one the node never saw, so this counter is self-reported by
  // whoever called it — that is the feature, and third-party callers are the normal case. Three
  // things are still not the caller's to decide, and all three were: that the capability EXISTS
  // (a ping to any id wrote stats for a row nobody owns), how long it took (an unbounded number
  // moves the published average by any amount), and `lastError` — free text that is rendered on
  // somebody else's public capability record, which is a stranger writing on the owner's page.
  // The error TEXT is accepted from the owner only; a third party still counts their failure.
  router.post('/v1/capabilities/:id/telemetry', requireAuth(), requireScope('work:request'), async (req, res) => {
    const capId = req.params.id as string;
    // A capability this caller may not read keeps its counters: the caller cannot have called it. The answer
    // is the one of a missing id, so a report does not tell that a private id is in use.
    const viaApp = req.auth?.roles?.includes('app') && typeof req.auth.app === 'string' ? req.auth.app : null;
    const found = await capabilityFor(storage, config, { identity: resolve(req), auth: req.auth, app: viaApp }, capId, 'read', holdsRight);
    if (!found.ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));
      return;
    }
    const cap = found.capability;
    const { duration_ms, status: telStatus } = req.body ?? {};
    const raw = typeof duration_ms === 'number' && Number.isFinite(duration_ms) ? duration_ms : 0;
    const totalMs = Math.min(Math.max(raw, 0), MAX_TELEMETRY_DURATION_MS);
    if (telStatus === 'success') {
      await storage.incrementCapabilityStats(capId, { success: 1, error: 0, totalMs });
    } else {
      const isOwner = isCapabilityOwnersSide(cap, resolve(req));
      const reported = typeof req.body?.error === 'string' ? req.body.error.slice(0, 500) : undefined;
      await storage.incrementCapabilityStats(capId, {
        success: 0, error: 1, totalMs,
        lastError: isOwner ? reported : 'Reported by a caller (details withheld)',
        // Chosen by the owner's side or by this route, so every reader gets it (public-view.ts).
        lastErrorReported: true,
      });
    }
    res.status(204).end();
  });

  // ── Vouching ──
  // WHO. The owner, or the owner's agent holding capability:write, the word the scope model gives a
  // vouch (public/js/scope-model.js) and aimeat_capabilities_vouch now declares. A vouch is keyed on the OWNER GHII whoever casts it (voucherGhiiOf in
  // services/capabilities/record.ts), so an agent vouches in its owner's name and can never vouch for a
  // capability of its own owner (QA audit D2-02).

  router.post('/v1/capabilities/:id/vouch', requireAuth(), requireRole('agent'), requireScope('capability:write'), async (req, res) => {
    const comment = typeof (req.body as Record<string, unknown> | undefined)?.comment === 'string'
      ? (req.body as Record<string, string>).comment : undefined;
    const vouched = await vouchCapability({ storage, config }, await caller(req), req.params.id as string, comment);
    if (!vouched.ok) return res.status(vouched.status).json(error(config.nodeId, vouched.code, vouched.message));
    res.json(success(config.nodeId, vouched.value));
  });

  // Removes the CALLER'S vouch only — whose vouch goes is decided by who is asking, in the
  // service, never by the route decrementing a number.
  router.delete('/v1/capabilities/:id/vouch', requireAuth(), requireRole('agent'), requireScope('capability:write'), async (req, res) => {
    const out = await unvouchCapability({ storage, config }, await caller(req), req.params.id as string);
    if (!out.ok) return res.status(out.status).json(error(config.nodeId, out.code, out.message));
    res.json(success(config.nodeId, out.value));
  });

  // ── Test (dry-run invoke for manual webhook capabilities) ──

  router.post('/v1/capabilities/:id/test', requireAuth(), requireRole('owner'), async (req, res) => {
    const cap = await storage.getCapability(req.params.id as string);
    if (!cap) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));
    if (!isCapabilityOwnersSide(cap, resolve(req)) && !(await operatorOverride(storage, config, req.auth,
      { ownerOf: cap.ownerGhii, area: 'capability', action: 'test', subject: cap.name }))) {
      if (await capabilityUnknownTo(storage, config, cap, resolve(req))) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));
      return res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Not the owner'));
    }
    if (!cap.callable || cap.source.type !== 'manual') {
      return res.status(400).json(error(config.nodeId, 'NOT_TESTABLE', 'Only manual callable capabilities can be tested'));
    }

    const { invokeCapability } = await import('../services/capabilities/invoke.js');
    const jwt = (req.headers.authorization || '').replace('Bearer ', '');
    try {
      const result = await invokeCapability(config, storage, cap, req.body.input || {}, resolve(req), jwt, 'normal');
      res.json(success(config.nodeId, { status: 'success', result: result.result, duration_ms: result.duration_ms }));
    } catch (err) {
      res.json(success(config.nodeId, { status: 'error', error: err instanceof Error ? err.message : String(err), duration_ms: 0 }));
    }
  });

  return router;
}
