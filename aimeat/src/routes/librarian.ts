/**
 * @file librarian.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "librarian" retrieval route — natural-language full-text search fanned across
 *   every organism the caller has contributed to plus their personal memory, in one ranked call.
 *   Backed by the generic `storage.searchText()` FTS primitive via the librarian service. Generic
 *   and reusable: any client (the organism-notebook app, an agent, a CLI) can ask "give me what I
 *   have about X" and get back ranked, snippeted, organism-annotated hits to pick from.
 * @structure GET /v1/librarian/search?q=&limit= — requireAuth; the `own` search fans across the
 *   owner's full read surface (GHII + agents + ecosystem apps) for an owner session OR any grant
 *   carrying `memory:read`, an ecosystem app excepted; otherwise it is scoped to the caller's own
 *   identity. What the fan-out then SHOWS is decided by services/owner-scope/scope-read.ts.
 * @usage app.use(librarianRouter(config, storage))
 * @version-history
 *   2026-12-26 — The search passes the session, so a closed app's records are no hit for an outsider.
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — classify, plan and distribute use the names of the person's organisms and workspaces for a
 *     caller made from now on only with organism:read; without it the call runs on the note alone and says so
 *     (services/notebook/place-names-scope.ts; security review U4-4).
 *   2026-12-22 — A refused AI call answers its details (reason, fix, settingsUrl), as /v1/ai/* does.
 *   v1.4.2 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-10-20 — The `own` search passes the caller to the organism read rule (organismReadableRecords
 *     in services/discovery/librarian.ts): an agent that a 'listed' organism does not admit got that
 *     organism's records as snippets, while GET /v1/memory/:key answered it 403 (secaudit 2026-10,
 *     the v57 shape).
 *   2026-10-20 — Two refusals on the `own` fan-out (secaudit 2026-10). An ecosystem app never gets
 *     it: its data-area allowlist (ecoMayReadKey, routes/memory/key.ts) is its fence, and the
 *     fan-out walked around it. And the hits now pass ownerScopeView, so a caller that does not read
 *     as the owner no longer sees the owner's or a sibling agent's private records; when records are
 *     left out the answer carries READ_AS_OWNER_NOTE as `note`.
 *   2026-10-16 — GET /v1/librarian/search refuses an app grant without memory:read on the `own`
 *     scope (403 SCOPE_DENIED): its own identity is its owner's GHII, so the narrowing an agent gets
 *     handed it the owner's personal memory (QA audit F05b-01).
 *   v1.3.2 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.3.1 — 2026-10-05 — ai:use and memory:read are asked with scopeIsCovered, so `ai:*` and
 *     `memory:*` pass here as they pass requireScope (secaudit 2026-10, C3).
 *   v1.3.0 — 2026-09-29 — The search, classify, plan and distribute pass the caller's classification
 *     reader (TARGET-082).
 *   v1.0.0 — 2026-06-19 — Initial: Tier-1 fan-across librarian search.
 *   v1.1.0 — 2026-07-04 — classify/plan/distribute accept an `ai:use`-scoped token (H-2 app-grant)
 *     in addition to an owner session — the same capability boundary as /v1/ai/complete, so a
 *     sandboxed browser app on an isolated app origin (Notebook-engine apps like DROP) can run
 *     the owner's AI over the owner's own material once the owner granted ai:use.
 *   v1.2.0 — 2026-07-05 — Fan-out is now gated by `memory:read`, not by an owner session alone:
 *     an app/agent grant that resolves to the owner's GHII previously searched only GHII-owned rows
 *     (missing every agent-authored namespace); with `memory:read` it searches the owner's full read
 *     surface. Consent lives in the grant (mirrors discovery/memory-source). Fixes DROP librarian_assess.
 *   v1.3.0 — 2026-08-11 — Security audit H-2: gateOwnerOrAiUse excludes agent and ecosystem sessions
 *     from the owner branch, matching requireScope and routes/ai.ts. classify/plan/distribute spend
 *     the owner's AI key, so an agent reaches them on `ai:use`.
 *   v1.4.0 — 2026-11-08 — classify/plan/distribute are paid by the owner GHII with the agent or the
 *     outside app named (notebookPayer, as POST /v1/ai/complete takes callerOf(req).payer), so the
 *     owner's allowance, budget, the agent's cap, the app rules and the owner's own key apply; the
 *     read side keeps the caller's own identity (secaudit2026nov08 round 14,
 *     aimeat/notebook-ai/payer-is-caller-identity-not-owner).
 *   v1.4.1 — 2026-11-08 — An app grant is named as its app on classify/plan/distribute (the credential's
 *     `app` claim, as POST /v1/ai/complete takes it), so the owner's allowlist, per-app quota, policy
 *     for apps and per-app model list apply and the use is booked under that app; it was planned as the
 *     owner in person under the notebook feature id (secaudit2026nov08b round 15,
 *     librarian:notebook-app-grant-planned-as-owner).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { resolveIdentity, isOwnerInPerson } from '../utils/gaii.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { callerOf } from '../middleware/caller.js';
import { denyScope403 } from '../auth/deny.js';
import { librarianSearch } from '../services/discovery/librarian.js';
import { readsAsOwner, READ_AS_OWNER_NOTE } from '../services/owner-scope/scope-read.js';
import { readerFor } from '../services/classification/reader.js';
import { aiCallerFromCredential, type AiCallerContext } from '../services/ai/caller-context.js';
import { classifyNote, distributeNote } from '../services/notebook/classify.js';
import { NotebookAiError } from '../services/notebook/ai.js';
import { planNote } from '../services/notebook/plan.js';
import { placeNamesView } from '../services/notebook/place-names-scope.js';

const MAX_LIMIT = 100;

export function librarianRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Owner session, or any token (agent / H-2 app-grant) carrying the `ai:use` scope.
   *  These endpoints run the owner's AI over the owner's own material — the same capability
   *  boundary as /v1/ai/complete, and the same gate shape (see ai.ts gateOwnerOrAiUseAgent),
   *  so a sandboxed app-origin session (role 'app') works once the owner granted ai:use. */
  function gateOwnerOrAiUse(req: Request, res: Response): boolean {
    // Same owner branch as requireScope, exclusions included: an agent or ecosystem session is a
    // scoped principal and comes in on `ai:use`. Until 2026-08-11 (audit H-2) POST /v1/auth/token
    // copied the owner's roles onto agent tokens, so `roles.includes('owner')` on its own was a way
    // to run the owner's AI over the owner's material without holding the word for it.
    if (isOwnerInPerson(req.auth)) return true;
    const scopes = (req.auth as { scopes?: string[] } | undefined)?.scopes ?? [];
    // scopeIsCovered: `ai:*` passes here as it passes assertAiUseAllowed (C3).
    if (scopeIsCovered(scopes, 'ai:use')) return true;
    // The human sentence stays jargon-free; the machine-readable scope word rides in `details` so an
    // agent reads exactly which permission to ask its owner for without the person meeting "ai:use".
    res.status(403).json(error(config.nodeId, 'FORBIDDEN',
      'Sign in, or give your assistant permission to use AI on your behalf in Settings & Controls > Agents.',
      undefined, { required_scope: 'ai:use' }));
    return false;
  }

  /**
   * Who pays for a notebook AI call and who asks: the owner GHII pays (caller-facts.ts
   * payerOfPrincipal), and an agent, an outside app or an app grant is named as the asker, from the
   * credential as POST /v1/ai/complete does (routes/ai-policy.ts aiCallerOf). An app grant's identity
   * is the owner GHII with its app beside it, so the principal alone planned it as the owner in person
   * under the notebook feature id, outside the owner's rules for that app (secaudit2026nov08b round 15).
   * The owner in person is the owner, as before.
   */
  function notebookPayer(req: Request): { gaii: string; who: AiCallerContext } {
    return { gaii: callerOf(req, config.nodeId, storage).payer.payer, who: aiCallerFromCredential(req.auth!, resolveIdentity(req.auth!, config.nodeId)) };
  }

  // GET /v1/librarian/search — ranked full-text search across all of the caller's content.
  router.get('/v1/librarian/search', requireAuth(), singleQuery(config.nodeId, 'q', 'prefix'), async (req, res) => {
    const q = req.query.q as string | undefined;
    if (!q || !q.trim()) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'q query parameter is required'));
      return;
    }
    const limitParam = req.query.limit as string | undefined;
    let limit = limitParam !== undefined ? parseInt(limitParam, 10) : 50;
    if (!Number.isFinite(limit) || limit <= 0) limit = 50;
    limit = Math.min(limit, MAX_LIMIT);

    const keyPrefix = (req.query.prefix as string | undefined)?.trim() || undefined;
    const scope = req.query.scope === 'public' ? 'public' : 'own';
    const isOwnerSession = isOwnerInPerson(req.auth);
    // Fan the `own` search across the owner's FULL read surface (GHII + every agent + every ecosystem
    // app) for an owner session, OR for any grant that carries `memory:read` — an app/agent token that
    // resolves to the owner's GHII sees only GHII-owned rows (published .latest docs + GHII memory)
    // without it, missing everything the owner's agents authored in their own namespaces. The consent
    // to read the owner's private surface lives in the GRANT, not in content classification (mirrors
    // discovery/internal/sources/memory-source.ts). Without it, the search stays scoped to the caller's own id.
    const scopes = (req.auth as { scopes?: string[] } | undefined)?.scopes ?? [];
    const caller = callerOf(req, config.nodeId, storage);
    // NOT an ecosystem app. A GEAI is fenced to the data areas its owner granted, enforced per key by
    // ecoMayReadKey on GET /v1/memory/:key and excluded from owner-scope broadening by the list route
    // (routes/memory/crud.ts). This fan-out had no such line, so an app approved with the default
    // scopes searched the owner's whole identity set and read private records as snippets, while the
    // direct read of the same key answered 404 (secaudit 2026-10).
    const fanOutOwner = isOwnerSession || (scopeIsCovered(scopes, 'memory:read') && caller.kind !== 'ecosystem');
    // Who sees the private records of the OTHER identities in that set: the owner in person, an app
    // grant, or an agent holding memory:read-as-owner (services/owner-scope/scope-read.ts).
    const readsAll = isOwnerSession || readsAsOwner(caller);
    const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
    // An app grant's own identity IS its owner's GHII, so "the caller's own records" are the owner's
    // whole personal memory: the narrowing that keeps an agent without memory:read inside its own
    // namespace keeps an app inside nothing. An app searches its owner's memory with memory:read,
    // as GET /v1/memory/search asks (QA audit F05b-01). A public search needs no word.
    if (scope === 'own' && !fanOutOwner && caller.kind === 'app') {
      denyScope403(req, res, ['memory:read'],
        'Searching the owner\'s memory needs the "memory:read" scope. Ask the owner to grant it, or search public content with scope=public.');
      return;
    }

    const { hits, ownersSearched, omitted } = await librarianSearch(storage, config, {
      ownerName: req.auth!.owner as string,
      fanOutOwner,
      readsAll,
      viewerGaii,
      query: q,
      limit,
      keyPrefix,
      scope,
      reader: readerFor({ storage, config }, req.auth),
      // The organism read rule GET /v1/memory/:key applies, on the own scope (secaudit 2026-10, v57 shape).
      organismCaller: caller,
      session: { owner: req.auth!.owner as string, auth: req.auth },
    });

    res.json(success(config.nodeId, {
      query: q,
      hits,
      total: hits.length,
      owners_searched: ownersSearched,
      // What was left out, and the word that would show it: an agent reads the sentence and knows
      // which permission to ask its owner for, instead of seeing a short answer with no reason.
      ...(omitted > 0 ? { omitted, note: READ_AS_OWNER_NOTE } : {}),
    }, [
      { description: 'Read a hit in full', method: 'GET', url: '/v1/memory/{key}' },
    ]));
  });

  // POST /v1/librarian/classify — AI placement suggestion for a free-text note (notebook slice B).
  // Owner-scoped: it decrypts the caller's own OpenRouter key. The materialize step runs client-side
  // over the generic memory/organism APIs.
  router.post('/v1/librarian/classify', requireAuth(), async (req, res) => {
    if (!gateOwnerOrAiUse(req, res)) return;
    const { text } = req.body as { text?: string };
    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'text is required'));
      return;
    }
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
      const places = await placeNamesView({ storage, config }, req.auth!);
      const result = await classifyNote(storage, config, {
        ...notebookPayer(req),
        ownerName: req.auth!.owner as string,
        viewerGaii,
        text,
        reader: readerFor({ storage, config }, req.auth),
        withoutPlaces: places.withoutPlaces,
      });
      res.json(success(config.nodeId, { ...result, ...places.answer }));
    } catch (e) {
      if (e instanceof NotebookAiError) {
        res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
        return;
      }
      res.status(500).json(error(config.nodeId, 'CLASSIFY_FAILED', (e as Error).message));
    }
  });

  // POST /v1/librarian/plan — AI enrichment-plan generation for a free-text note (notebook stage 2).
  // Owner-scoped: decrypts the caller's own OpenRouter key. Multistep reasoning produces an ordered
  // plan of enrichment steps (reason about the note / assess the user's own material via the
  // librarian); the steps are then executed client-side. No writes happen here.
  router.post('/v1/librarian/plan', requireAuth(), async (req, res) => {
    if (!gateOwnerOrAiUse(req, res)) return;
    const { text, catalogue } = req.body as { text?: string; catalogue?: unknown };
    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'text is required'));
      return;
    }
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
      const places = await placeNamesView({ storage, config }, req.auth!);
      const result = await planNote(storage, config, {
        ...notebookPayer(req),
        ownerName: req.auth!.owner as string,
        viewerGaii,
        text,
        catalogue,
        reader: readerFor({ storage, config }, req.auth),
        withoutPlaces: places.withoutPlaces,
      });
      res.json(success(config.nodeId, { ...result, ...places.answer }));
    } catch (e) {
      if (e instanceof NotebookAiError) {
        res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
        return;
      }
      res.status(500).json(error(config.nodeId, 'PLAN_FAILED', (e as Error).message));
    }
  });

  // POST /v1/librarian/distribute — split a note into chunks, each with a suggested home (notebook
  // stage 3). Owner-scoped (decrypts the caller's own OpenRouter key). The per-chunk materialize runs
  // client-side over the generic memory/organism APIs; nothing is written here.
  router.post('/v1/librarian/distribute', requireAuth(), async (req, res) => {
    if (!gateOwnerOrAiUse(req, res)) return;
    const { text } = req.body as { text?: string };
    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'text is required'));
      return;
    }
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      const viewerGaii = resolveIdentity(req.auth!, config.nodeId);
      const places = await placeNamesView({ storage, config }, req.auth!);
      const result = await distributeNote(storage, config, {
        ...notebookPayer(req),
        ownerName: req.auth!.owner as string,
        viewerGaii,
        text,
        reader: readerFor({ storage, config }, req.auth),
        withoutPlaces: places.withoutPlaces,
      });
      res.json(success(config.nodeId, { ...result, ...places.answer }));
    } catch (e) {
      if (e instanceof NotebookAiError) {
        res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
        return;
      }
      res.status(500).json(error(config.nodeId, 'DISTRIBUTE_FAILED', (e as Error).message));
    }
  });

  return router;
}
