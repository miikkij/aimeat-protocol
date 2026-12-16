/**
 * @file agent-skill-bundle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for skill bundle download and version check.
 *   Agents download runtime-specific skill bundles as ZIP files, and check
 *   for updates via a lightweight version endpoint.
 * @structure
 *   - GET /v1/agents/:name/skill-bundle          -- Download ZIP bundle
 *   - GET /v1/agents/:name/skill-bundle/version   -- Version check (lightweight)
 *   - POST /v1/agents/:name/skill-bundle/update   -- Tell the agent to install the current bundle
 * @version-history
 *   2026-12-16 -- `:name` is read with agentGaiiFromIdentifier and the caller asked with mayActOnAgent,
 *     as the other agent routes do since 4aedcf22b: the agent's own GET /v1/agents/me/skill-bundle and
 *     .../version answered 403 about its own bundle, because the GAII was built from the whole GAII the
 *     me-alias hands the route (security review portion 20, coherence C1).
 *   v1.1.1 -- 2026-12-06 -- The bundle download is named through attachmentDisposition: a bundle name
 *     with a letter outside Latin-1 answered 500.
 *   v1.1.0 -- 2026-12-03 -- POST .../skill-bundle/update: the owner in person tells the agent to install
 *     the current bundle (services/skill-bundle/notify.ts, a message in the agent's message log). The
 *     Integration tab's Update button called it since 2026-05-24 and got 404. The bundle context and
 *     adapters moved to services/skill-bundle/current.ts unchanged.
 *   v1.0.3 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.0.0 -- 2026-05-23 -- Initial creation for Agent Integration Phase A
 *   v1.0.1 -- 2026-06-13 -- archiver v8: archiver('zip') -> new ZipArchive()
 *   v1.0.2 -- 2026-09-26 -- The agent's owner name comes from localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */

import { Router } from 'express';
import { ZipArchive } from 'archiver';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { refuseNotYours } from '../middleware/refusals.js';
import { requireAuth } from '../auth/middleware.js';
import { agentGaiiFromIdentifier, isOwnerInPerson, mayActOnAgent, parseGAII, resolveIdentity } from '../utils/gaii.js';
import { currentBundle } from '../services/skill-bundle/current.js';
import { notifySkillBundleUpdate } from '../services/skill-bundle/notify.js';
import { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
import { emitResourceUpdated } from '../services/resource-events.js';
import { requireOwnerPrincipal } from '../auth/middleware.js';
import { validateBody } from '../models/schemas.js';
import { z } from 'zod';

/** POST .../skill-bundle/update: the runtime the notice names, else the agent's platform. */
const UpdateBody = z.object({ runtime: z.enum(['hermes', 'generic']).optional() }).strict().optional();

export function agentSkillBundleRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const webhooks = createWebhookDispatcher({ config, storage });

  /**
   * The agent `:name` names (a bare name, or a whole GAII as /v1/agents/me/... is rewritten to) and its
   * bare name, when the caller may act on it (mayActOnAgent: the agent itself, or its owner in person);
   * null otherwise. It built the GAII from the path unconditionally, so an agent asking about itself
   * through /v1/agents/me/... was refused (security review portion 20, coherence C1).
   */
  function resolveAndAuthorize(req: Express.Request, identifier: string): { agentGaii: string; agentName: string } | null {
    const agentGaii = agentGaiiFromIdentifier(identifier, req.auth!.owner as string, config.nodeId);
    if (!mayActOnAgent(req.auth, agentGaii, config.nodeId)) return null;
    return { agentGaii, agentName: parseGAII(agentGaii)?.agent ?? identifier };
  }

  /* -- GET /v1/agents/:name/skill-bundle -- Download ZIP bundle (owner + own agent) -- */
  router.get('/v1/agents/:name/skill-bundle', requireAuth(), async (req, res) => {
    const target = resolveAndAuthorize(req, req.params.name as string);
    if (!target) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const { agentGaii, agentName } = target;
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${req.params.name as string}' not found`));
      return;
    }

    const bundle = await currentBundle(config, storage, agentName, agentGaii, req.query.runtime as string | undefined);

    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];

    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.on('end', () => {
      const buffer = Buffer.concat(chunks);
      res.set({
        'Content-Type': 'application/zip',
        'Content-Disposition': attachmentDisposition(`${bundle.metadata.bundleName}.zip`),
        'Content-Length': String(buffer.length),
        'X-Bundle-Version': bundle.metadata.version,
        'X-Bundle-Runtime': bundle.metadata.runtime,
      });
      res.send(buffer);
    });
    archive.on('error', (err) => {
      res.status(500).json(error(config.nodeId, 'ZIP_ERROR', `Failed to generate bundle: ${err.message}`));
    });

    for (const file of bundle.files) {
      archive.append(file.content, { name: `${bundle.metadata.bundleName}/${file.path}` });
    }

    await archive.finalize();
  });

  /* -- GET /v1/agents/:name/skill-bundle/version -- Version check (owner + own agent) -- */
  router.get('/v1/agents/:name/skill-bundle/version', requireAuth(), async (req, res) => {
    const target = resolveAndAuthorize(req, req.params.name as string);
    if (!target) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const { agentGaii, agentName } = target;
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${req.params.name as string}' not found`));
      return;
    }

    const bundle = await currentBundle(config, storage, agentName, agentGaii, req.query.runtime as string | undefined);

    res.json(success(config.nodeId, {
      version: bundle.metadata.version,
      runtime: bundle.metadata.runtime,
      bundle_name: bundle.metadata.bundleName,
      generated_at: bundle.metadata.generatedAt,
    }));
  });

  /* -- POST /v1/agents/:name/skill-bundle/update -- Tell the agent to install the current bundle (owner in person) -- */
  // The owner in person only: the agent asks for its own bundle with GET .../version.
  router.post('/v1/agents/:name/skill-bundle/update', requireAuth(), requireOwnerPrincipal(), validateBody(UpdateBody, config.nodeId), async (req, res) => {
    const target = isOwnerInPerson(req.auth) ? resolveAndAuthorize(req, req.params.name as string) : null;
    if (!target) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const body = (req as typeof req & { validated?: z.infer<typeof UpdateBody> }).validated;
    const { agentGaii, agentName } = target;
    const r = await notifySkillBundleUpdate(
      { config, storage, webhooks, emitResourceUpdated },
      { agentName, agentGaii, senderGaii: resolveIdentity(req.auth!, config.nodeId), pipeline: 'rest.skill_bundle_update',
        runtime: body?.runtime },
    );
    if (!r.ok) {
      res.status(r.status).json(error(config.nodeId, r.code, r.message));
      return;
    }
    res.json(success(config.nodeId, {
      notified: true, version: r.version, runtime: r.runtime, message_id: r.messageId, webhook: r.webhook,
    }, [{ description: 'Read the notice in the agent\'s message log', method: 'GET', url: `/v1/agents/${encodeURIComponent(agentName)}/messages` }]));
  });

  return router;
}
