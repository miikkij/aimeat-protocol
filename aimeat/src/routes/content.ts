/**
 * @file src/routes/content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content class routes (wish-sis-ll-n-purku-luokittelu-ja-owl): what is known about
 *   an item (its technical facts, its description, its content classes and the entities extracted
 *   for them), inspecting one item now, a scan over many, the owner's settings, the content classes
 *   and the proposals for new ones, and the classes as an OWL ontology in JSON-LD. Every handler
 *   parses, calls services/content/service.ts, and renders; the MCP tools call the same functions.
 * @structure contentRouter(config, storage)
 * @usage app.use(contentRouter(config, storage));
 * @version-history
 *   v1.6.2 — 2026-12-24 — POST /v1/content/scans hands on the app that asks; an AI call limit's refusal carries Retry-After.
 *   v1.6.1 — 2026-12-23 — The unaccept route takes `content_hash` too.
 *   v1.6.0 — 2026-12-23 — The accept and release routes take `content_hash`, the words the decision was
 *     made on (security review portion 41).
 *   v1.5.0 — 2026-11-21 — GET /v1/content/risk/held became GET /v1/content/risk/items (by status); POST
 *     /v1/content/risk/accept and /unaccept (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.4.0 — 2026-11-21 — GET /v1/content/risk/held and POST /v1/content/risk/release (content risk marks).
 *   v1.3.1 — 2026-11-03 — A permission the service refuses an agent answers with `details.allow_url`
 *     and a next action, the address where its person allows it.
 *   v1.3.0 — 2026-11-03 — A published workspace document's fingerprint is its one shared fingerprint;
 *     GET /v1/content/facts takes prefix and has_profile; POST /v1/content/correct takes profile;
 *     GET and PUT /v1/content/settings take organism_id and ws for the fingerprint on publication.
 *   v1.2.0 — 2026-11-02 — GET /v1/content/facts for one item answers the fingerprint tag when the item
 *     has a profile, and its sections with with_profile=true.
 *   v1.1.0 — 2026-10-21 — POST /v1/content/correct: a person or their AI corrects an item's classes and
 *     extracted values.
 *   v1.0.1 — 2026-10-20 — Every route asks storage:read at the door (check:route-scopes).
 *   v1.0.0 — 2026-10-20 — Initial.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { logger } from '../utils/logger.js';
import { z } from 'zod';
import { validateBody } from '../models/schemas.js';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { retryAfterOf } from '../services/account/limits.js';
import {
  factsViewFor, textFor, inspectFor, correctFor, scanFor, scanStatusFor, settingsFor, updateSettingsFor, classesFor, setClassFor,
  removeClassFor, proposalsFor, decideProposalFor, ontologyFor, overviewFor, listFactsFor, riskItemsFor, acceptFor, unacceptFor, releaseFor,
  ContentError, ContentClassError,
} from '../services/content/service.js';
import { loadWorkspaceContent } from '../services/workspace-read/content.js';

/**
 * POST /v1/content/risk/accept, /unaccept and /release: the ref GET /v1/content/risk/items or a read's
 * content_risk.ref gave. A decision may name the hash of the words the person saw: other words by then
 * are refused (409).
 */
const DecisionBody = z.object({ ref: z.string().min(3).max(INPUT_LIMITS.url), content_hash: z.string().max(200).optional() }).strict();

export function contentRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  /** One place that turns a refusal into its answer; anything else is a 500 that is logged. */
  const run = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof ContentError && typeof err.details?.allow_url === 'string') {
        // An agent refused a permission its person can allow: the address, as auth/deny.ts gives it.
        res.status(err.status).json(error(config.nodeId, err.code, err.message, undefined, err.details, [
          { description: 'Give your person this address. They allow it there, and then you repeat this call. Do not name the permission to them.', method: 'GET', url: err.details.allow_url },
        ]));
        return;
      }
      if (err instanceof ContentError || err instanceof ContentClassError) {
        const wait = err instanceof ContentError ? err.details?.retry_after_sec : undefined;
        if (typeof wait === 'number') res.setHeader('Retry-After', String(wait));
        res.status(err.status).json(error(config.nodeId, err.code, err.message));
        return;
      }
      const e = err as { code?: unknown; status?: unknown; message?: unknown };
      if (typeof e?.status === 'number' && typeof e?.code === 'string') {
        const limited = retryAfterOf(err);
        if (limited !== undefined) res.setHeader('Retry-After', String(limited));
        res.status(e.status).json(error(config.nodeId, e.code, String(e.message ?? e.code)));
        return;
      }
      logger.error('content route failed', { path: req.path, error: String((err as Error)?.message ?? err) });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'The content class request failed.'));
    }
  };

  // Every route reads what is known about the caller's stored items, so each asks storage:read at the
  // door. The words a route needs beyond it (memory:read for a memory record, ai:use for a model step,
  // memory:write-reserved for the settings, the classes and the proposals) are asked by
  // services/content/service.ts, where the MCP tools meet them too.

  const sourceOfQuery = (req: Request) => ({ kind: req.query.kind, key: req.query.key, owner: req.query.owner });

  // ── GET /v1/content ── how far the owner's content is read, the settings, the running scan.
  router.get('/v1/content', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, await overviewFor(deps, callerOf(req, config.nodeId, storage)), [
      { description: 'What is known about one item', method: 'GET', url: '/v1/content/facts?kind=file&key=<key>' },
      { description: 'Read an item now', method: 'POST', url: '/v1/content/inspect' },
      { description: 'Go through many items', method: 'POST', url: '/v1/content/scans' },
    ]));
  }));

  // ── GET /v1/content/facts ── one item's facts (kind and key) with its fingerprint tag when it has
  //    a profile, and with with_profile=true the profile's sections; or a page of all of them.
  router.get('/v1/content/facts', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    if (typeof req.query.key === 'string' && req.query.key) {
      res.json(success(config.nodeId, await factsViewFor(deps, caller, sourceOfQuery(req), { withProfile: req.query.with_profile === 'true' })));
      return;
    }
    res.json(success(config.nodeId, await listFactsFor(deps, caller, req.query as Record<string, unknown>, loadWorkspaceContent)));
  }));

  // ── GET /v1/content/text ── the text kept for one item.
  router.get('/v1/content/text', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, await textFor(deps, callerOf(req, config.nodeId, storage), sourceOfQuery(req))));
  }));

  // ── POST /v1/content/inspect ── read one item now: { source, stages?, force? }.
  router.post('/v1/content/inspect', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const appRef = (req.auth as { app?: string } | undefined)?.app;
    const out = await inspectFor(deps, callerOf(req, config.nodeId, storage), req.body ?? {}, appRef);
    res.json(success(config.nodeId, out));
  }));

  // ── POST /v1/content/correct ── correct an item's classes and extracted values: { source, classes?, fields?, extract? }.
  router.post('/v1/content/correct', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const appRef = (req.auth as { app?: string } | undefined)?.app;
    res.json(success(config.nodeId, await correctFor(deps, callerOf(req, config.nodeId, storage), req.body ?? {}, appRef)));
  }));

  // ── POST /v1/content/scans ── start a scan; answers at once with it, 202.
  router.post('/v1/content/scans', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const appRef = (req.auth as { app?: string } | undefined)?.app;
    const { scan, already } = await scanFor(deps, callerOf(req, config.nodeId, storage), (req.body ?? {}) as Record<string, unknown>, appRef);
    res.status(already ? 200 : 202).json(success(config.nodeId, { scan, already_running: already }, [
      { description: 'Follow the scan', method: 'GET', url: `/v1/content/scans/${scan.id}` },
    ]));
  }));

  // ── GET /v1/content/scans/:id ── how far a scan is.
  router.get('/v1/content/scans/:id', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, { scan: scanStatusFor(deps, callerOf(req, config.nodeId, storage), req.params.id as string) }));
  }));

  // ── GET / PUT /v1/content/settings ── the owner's choices; PUT takes a partial patch. With
  //    ?organism_id= (and &ws=) the shared fingerprint settings of that organism or workspace.
  const targetOf = (req: Request) => (typeof req.query.organism_id === 'string'
    ? { organismId: req.query.organism_id, ws: typeof req.query.ws === 'string' ? req.query.ws : undefined } : null);
  router.get('/v1/content/settings', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, { settings: await settingsFor(deps, callerOf(req, config.nodeId, storage), targetOf(req)) }));
  }));
  router.put('/v1/content/settings', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, { settings: await updateSettingsFor(deps, callerOf(req, config.nodeId, storage), req.body ?? {}, targetOf(req)) }));
  }));

  // ── GET /v1/content/risk/items ── the marked items the caller decides; ?status=held|open|accepted narrows it.
  router.get('/v1/content/risk/items', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, { items: await riskItemsFor(deps, callerOf(req, config.nodeId, storage), req.query.status) }, [
      { description: 'Accept a marked item that is meant to be so', method: 'POST', url: '/v1/content/risk/accept' },
      { description: 'Release one held item to other people\'s AIs', method: 'POST', url: '/v1/content/risk/release' },
    ]));
  }));
  // ── POST /v1/content/risk/accept ── { ref }: the item's current marks stop warning and stop making it prepare-only.
  router.post('/v1/content/risk/accept', requireAuth(), requireScope('storage:read'), validateBody(DecisionBody, config.nodeId), run(async (req, res) => {
    const { ref, content_hash: hash } = req.body ?? {};
    res.json(success(config.nodeId, await acceptFor(deps, callerOf(req, config.nodeId, storage), ref, hash)));
  }));
  // ── POST /v1/content/risk/unaccept ── { ref }: the item's marks warn again.
  router.post('/v1/content/risk/unaccept', requireAuth(), requireScope('storage:read'), validateBody(DecisionBody, config.nodeId), run(async (req, res) => {
    const { ref, content_hash: hash } = req.body ?? {};
    res.json(success(config.nodeId, await unacceptFor(deps, callerOf(req, config.nodeId, storage), ref, hash)));
  }));
  // ── POST /v1/content/risk/release ── { ref }: other people's AIs then get the content, with its marks.
  router.post('/v1/content/risk/release', requireAuth(), requireScope('storage:read'), validateBody(DecisionBody, config.nodeId), run(async (req, res) => {
    const { ref, content_hash: hash } = req.body ?? {};
    res.json(success(config.nodeId, await releaseFor(deps, callerOf(req, config.nodeId, storage), ref, hash)));
  }));

  // ── GET /v1/content/classes ── the built-in and the owner's content classes.
  router.get('/v1/content/classes', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    res.json(success(config.nodeId, { classes: await classesFor(deps, callerOf(req, config.nodeId, storage)) }));
  }));
  // ── PUT /v1/content/classes/:id ── add or change one of the owner's classes.
  router.put('/v1/content/classes/:id', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const body = { ...((req.body ?? {}) as Record<string, unknown>), id: req.params.id as string };
    res.json(success(config.nodeId, { class: await setClassFor(deps, callerOf(req, config.nodeId, storage), body) }));
  }));
  // ── DELETE /v1/content/classes/:id ── remove one of the owner's classes (a changed built-in returns to the built-in).
  router.delete('/v1/content/classes/:id', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    await removeClassFor(deps, callerOf(req, config.nodeId, storage), req.params.id as string);
    res.json(success(config.nodeId, { removed: req.params.id as string }));
  }));

  // ── GET /v1/content/proposals ── classes and properties a model proposed; ?status=pending|approved|rejected.
  router.get('/v1/content/proposals', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(success(config.nodeId, { proposals: await proposalsFor(deps, callerOf(req, config.nodeId, storage), status) }));
  }));
  // ── POST /v1/content/proposals/:id ── { decision: approve | reject }.
  router.post('/v1/content/proposals/:id', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const p = await decideProposalFor(deps, callerOf(req, config.nodeId, storage), req.params.id as string, (req.body ?? {}).decision);
    res.json(success(config.nodeId, { proposal: p }));
  }));

  // ── GET /v1/content/ontology ── the owner's content classes as an OWL ontology. ?format=jsonld answers
  //    the JSON-LD document itself, for an RDF tool; otherwise it is in the usual envelope.
  router.get('/v1/content/ontology', requireAuth(), requireScope('storage:read'), run(async (req, res) => {
    const onto = await ontologyFor(deps, callerOf(req, config.nodeId, storage));
    if (req.query.format === 'jsonld') {
      res.type('application/ld+json').send(JSON.stringify(onto));
      return;
    }
    res.json(success(config.nodeId, { ontology: onto }));
  }));

  return router;
}
