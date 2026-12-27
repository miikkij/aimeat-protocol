/**
 * @file appdev-overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/appdev/overview — the authenticated "big picture" research surface for
 *   building apps ON AIMEAT (services/appdev/overview.ts). Query params: ?model= (indicative
 *   model filter for proofs + learned pitfalls), ?sections=apps,library_packs,... (partial
 *   fetch for token economy). Read-only; identity via resolveIdentity (owner or agent session).
 * @structure appdevOverviewRouter(config, storage) → Router
 * @usage app.use(appdevOverviewRouter(config, storage)) from the routes loader.
 * @version-history
 *   2026-12-25 — ?needs= also answers part_matches, one list over components, Design Book, Cultivar and libraries.
 *   2026-12-24 — With ?needs= the answer carries similar_apps, the apps the caller can open that already do it.
 *   2026-12-22 — A template write names its session, so the account holder in person makes room in a
 *     full bin with it, as with every other write (services/quota/room.ts).
 *   2026-12-19 — GET /v1/appdev/overview takes ?needs=, what the app must do, and answers library_matches.
 *   2026-12-16 — The limits of POST /v1/appdev/templates and POST /v1/appdev/proofs are named
 *     ('appdev.templates', 'appdev.proofs'), so aimeat_app_template_propose and
 *     aimeat_appdev_proof_attach count in them; the numbers are the same (security review portion 16,
 *     coherence C1). PATCH /v1/appdev/templates/:id keeps its own unnamed limit: it has no MCP twin.
 *   2026-12-14 — POST /v1/appdev/proofs attaches a self-reported acceleration proof through
 *     attachContributionProof(), the node MCP tool's function, for the CLI and connector tool.
 *   2026-11-27 — PATCH /v1/appdev/templates/:id { recipe | null } replaces or removes a template's
 *     recipe, under the guards POST and DELETE have; POST takes `recipe`; GET /v1/appdev/templates/:id answers `how_to_start`, the
 *     text aimeat_app_template_get answers (wish-omistaja-tekee-omia-sovelluspohjia-ja-aloittaa-seuraavan-app).
 *   2026-11-21 — GET /v1/appdev/overview takes ?areas=, the areas a draft uses, which narrow both pitfall sections.
 *   2026-11-19 — GET /v1/appdev/templates and /:id name the caller as the reader of a genre grown out
 *     of an app, which reaches only the people the app's audience admits (feature audit 1.2).
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-10-20 — SECURITY: GET /v1/appdev/overview hands the overview the caller's view (principal and
 *     readsAsOwner), so an agent without memory:read-as-owner no longer reads its owner's or its
 *     siblings' private learned pitfalls and template records there (secaudit 2026-10, v56 shape).
 *   v1.4.1 — 2026-10-06 — POST /v1/appdev/templates is rate-limited (30 a minute) and answers a memory
 *     ceiling with 413 QUOTA_EXCEEDED (secaudit 2026-10 last items, F3).
 *   v1.4.0 — 2026-10-06 — POST /v1/appdev/templates proposes (upserts) a template through
 *     proposeTemplate(), the node MCP tool's own function, with the catalog's schema. The connector's
 *     aimeat_app_template_propose wrote a memory record itself, under tags the list does not read,
 *     so a proposal made there was never listed (secaudit 2026-10 follow-up, Part B).
 *   v1.3.1 — 2026-09-29 — TARGET-082 V4: GET /v1/appdev/overview hands buildAppdevOverview() the
 *     caller's classification reader (readerFor) instead of the resolved identity.
 *   v1.3.0 — 2026-09-20 — The two template routes also answer for a genre that grew out of an app.
 *   v1.2.0 — 2026-09-19 — GET /v1/appdev/templates/:id takes ?part=N for a large shipped template.
 *   v1.1.0 — 2026-09-18 — GET /v1/appdev/templates/:id answers for a template the node ships when
 *     no proposal carries the id, and the list names them (`node_templates`).
 *   2026-07-19 — AppDev tab (KB UI): learned-pitfall + template management surface, start-prompt copy, model badge
 *   v1.0.0 — 2026-07-19 — initial (AppDev KB Phase 5).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { resolveIdentity } from '../utils/gaii.js';
import { buildAppdevOverview } from '../services/appdev/overview.js';
import { NEED_MAX_CHARS } from '../services/appdev/library-need.js';
import { readerFor } from '../services/classification/reader.js';
import { callerOf } from '../middleware/caller.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';
import {
  listTemplateProposals, getTemplateProposal, deleteTemplateProposal, proposeTemplate, setTemplateRecipe,
  type ProposeTemplateInput,
} from '../services/app/template-proposals.js';
import { templateAnswer, templateIndex, unknownTemplateMessage } from '../services/node/templates.js';
import { templateSourceApp } from '../services/appdev/template-source.js';
import { templateHowToStart } from '../services/appdev/template-start.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { TemplateRecipeSchema } from '../models/template-recipe.js';
import { attachContributionProof } from '../services/component/contribution-proofs.js';

/** The body POST /v1/appdev/templates takes: the MCP tool's input, from its catalog entry. */
const ProposeTemplateBody = z.object(zodShapeFor('aimeat_app_template_propose'));
/** The body POST /v1/appdev/proofs takes: the MCP tool's input, from its catalog entry. */
const ProofAttachBody = z.object(zodShapeFor('aimeat_appdev_proof_attach')).strict();
/** The body PATCH /v1/appdev/templates/:id takes: the recipe the catalog entry validates, or null to remove it. */
const SetRecipeBody = z.object({ recipe: TemplateRecipeSchema.nullable() }).strict();

export function appdevOverviewRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  router.get('/v1/appdev/overview', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const reader = readerFor({ storage, config }, req.auth);
    const model = typeof req.query.model === 'string' ? req.query.model : undefined;
    const sections = typeof req.query.sections === 'string'
      ? req.query.sections.split(',').map(s => s.trim()).filter(Boolean)
      : undefined;
    // The owner-scope sections read as this caller may: everything for the owner in person, an app
    // grant or an agent holding memory:read-as-owner, the visible part for any other (secaudit 2026-10).
    const caller = callerOf(req, config.nodeId, storage);
    const view = { principal: caller.principal, readsAll: readsAsOwner(caller) };
    // The areas the draft uses narrow both pitfall sections (comma-separated, like sections).
    const areas = typeof req.query.areas === 'string'
      ? req.query.areas.slice(0, 200).split(',').map(s => s.trim()).filter(Boolean).slice(0, 12)
      : undefined;
    // What the app must do, in the person's words: the answer then names the parts and libraries that do it.
    const needs = typeof req.query.needs === 'string' ? req.query.needs.slice(0, NEED_MAX_CHARS) : undefined;
    const overview = await buildAppdevOverview(storage, config, reader, { model, sections, view, areas, needs, caller, asker: caller.anonymous ? undefined : caller });
    res.json(success(config.nodeId, overview, [
      { description: 'Curated pitfalls', method: 'GET', url: '/v1/appdev/pitfalls' },
      { description: 'Library pack detail', method: 'GET', url: '/v1/library-packs/{id}' },
      { description: 'App template detail', method: 'GET', url: '/v1/app-templates/{id}' },
      { description: 'The build spec for a new app', method: 'GET', url: '/v1/prompts/build-app-atelier' },
    ]));
  });

  // ── Template proposals (the profile UI's management surface) ──

  // GET /v1/appdev/templates — the caller's owner-scope template proposals (full manifests).
  router.get('/v1/appdev/templates', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const identity = resolveIdentity(req.auth!, config.nodeId);
    const templates = await listTemplateProposals(storage, config, identity);
    // `node_templates`: what the node ships, without content, beside the owner's proposals, so
    // the tool that lists templates can name the shell a build starts from.
    res.json(success(config.nodeId, { templates, total: templates.length, node_templates: await templateIndex(storage, config, identity) }));
  });

  // POST /v1/appdev/templates — propose or update one template (same id replaces).
  // A memory write, so rate-limited as POST /v1/organisms/:id/workspace/drafts is (F3). The limit is
  // named, so aimeat_app_template_propose counts in it too (mcp/area-rate-limit.ts ROUTE_LIMIT_OF_TOOL).
  router.post('/v1/appdev/templates', requireAuth(), requireScope('memory:write'), rateLimit({ windowMs: 60_000, max: 30 }, undefined, 'appdev.templates'), async (req, res) => {
    const parsed = ProposeTemplateBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')));
      return;
    }
    const result = await proposeTemplate(storage, config, resolveIdentity(req.auth!, config.nodeId), parsed.data as ProposeTemplateInput, callerOf(req, config.nodeId, storage).auth);
    if ('error' in result) {
      // A memory ceiling answers 413 QUOTA_EXCEEDED, as POST /v1/memory does; the rest are 400.
      res.status(result.status ?? 400).json(error(config.nodeId, result.code ?? 'INVALID_INPUT', result.error));
      return;
    }
    res.json(success(config.nodeId, { id: result.manifest.id, updated: result.updated, key: `template.catalog.${result.manifest.id}.manifest` }));
  });

  // POST /v1/appdev/proofs — attach one self-reported acceleration proof to a community library pack
  // the caller owns or to one of its template proposals: attachContributionProof(), the node MCP
  // tool's own function, with the catalog's schema. The CLI and connector tool wrote the ledger over
  // /v1/memory and checked neither that the pack exists nor who owns it. The limit is named, so
  // aimeat_appdev_proof_attach counts in it too (mcp/area-rate-limit.ts ROUTE_LIMIT_OF_TOOL).
  router.post('/v1/appdev/proofs', requireAuth(), requireScope('memory:write'), rateLimit({ windowMs: 60_000, max: 30 }, undefined, 'appdev.proofs'), async (req, res) => {
    const parsed = ProofAttachBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')));
      return;
    }
    const b = parsed.data;
    const attached = await attachContributionProof({ storage, config }, callerOf(req, config.nodeId, storage).principalView, {
      subjectType: b.subject_type, subjectId: b.subject_id, model: b.model, verdict: b.verdict, evidence: b.evidence,
      testSet: b.test_set, tokens: b.tokens, pipeline: 'rest.appdev_proofs',
    });
    if (!attached.ok) {
      res.status(attached.status).json(error(config.nodeId, attached.code, attached.message));
      return;
    }
    res.status(201).json(success(config.nodeId, {
      attached: true, subject_type: b.subject_type, subject_id: attached.subjectId,
      proofs_total: attached.proofsTotal, self_reported: true,
    }));
  });

  // GET /v1/appdev/templates/:id — one proposal + the source app's live state.
  router.get('/v1/appdev/templates/:id', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const identity = resolveIdentity(req.auth!, config.nodeId);
    const found = await getTemplateProposal(storage, config, identity, req.params.id as string);
    if (!found) {
      // A template the node ships answers here too, as it does on the MCP tool: this route is
      // what the connector's aimeat_app_template_get calls (services/node/templates.ts).
      // ?part=N: a shipped file too large for one tool result comes one part at a time.
      const rawPart = typeof req.query.part === 'string' ? Number(req.query.part) : undefined;
      const shipped = await templateAnswer(storage, config, req.params.id as string, identity, rawPart);
      if (shipped && typeof shipped.part_error === 'string') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', shipped.part_error));
        return;
      }
      if (shipped) {
        res.json(success(config.nodeId, { template: shipped }));
        return;
      }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', unknownTemplateMessage(req.params.id as string)));
      return;
    }
    const m = found.manifest;
    const app = await templateSourceApp(storage, config.nodeId, m.derivedFrom, 'GET /v1/appdev/templates/:id');
    res.json(success(config.nodeId, {
      template: m,
      source_app: app ? {
        exists: true,
        forkable: app.forkable ?? false,
        version: app.versionNumber,
        download_url: `/v1/apps/${encodeURIComponent(m.derivedFrom.owner)}/${encodeURIComponent(m.derivedFrom.filename)}`,
      } : { exists: false },
      // The same text aimeat_app_template_get answers (services/appdev/template-start.ts).
      how_to_start: templateHowToStart(m, app),
    }));
  });

  // PATCH /v1/appdev/templates/:id { recipe | null } — replace or remove the template's recipe and
  // change nothing else. The same guards as POST and DELETE: the owner, or an agent of theirs that
  // holds memory:write, which can already replace the recipe by proposing the template again.
  router.patch('/v1/appdev/templates/:id', requireAuth(), requireScope('memory:write'),
    rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
      const caller = callerOf(req, config.nodeId, storage);
      const parsed = SetRecipeBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')));
        return;
      }
      const result = await setTemplateRecipe(storage, config, caller.principal, req.params.id as string, parsed.data.recipe, caller.auth);
      if ('error' in result) {
        res.status(result.status ?? 400).json(error(config.nodeId, result.code ?? 'INVALID_INPUT', result.error));
        return;
      }
      res.json(success(config.nodeId, { id: result.manifest.id, recipe: result.manifest.recipe ?? null, updated_at: result.manifest.updatedAt }));
    });

  // DELETE /v1/appdev/templates/:id — remove a proposal.
  router.delete('/v1/appdev/templates/:id', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const identity = resolveIdentity(req.auth!, config.nodeId);
    const ok = await deleteTemplateProposal(storage, config, identity, req.params.id as string);
    if (!ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such template proposal'));
      return;
    }
    res.json(success(config.nodeId, { deleted: true }));
  });

  return router;
}
