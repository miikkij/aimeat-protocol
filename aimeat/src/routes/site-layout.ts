/**
 * @file src/routes/site-layout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The doors onto a surface layout: which blocks this node's front page and its members'
 *   home are built from, in what order, and the operator's own passages between them.
 *
 *   ONE WRITE ROUTE WITH A SURFACE PARAMETER, NOT ONE PER SURFACE. Three routes doing the same thing
 *   is three places for the gate, the validation and the changelog to drift apart, and this repo has
 *   already paid for exactly that when one tool name meant two different backends for months.
 *
 *   THE GATE ASKS ITS OWN WORD. The older site routes ask requireOperator (operator:admin; until
 *   2026-10-05 they asked requireRole('operator'), which reads the TOKEN's roles and so refused the
 *   operator's AGENT, the wrong answer for a capability whose whole point is "ask your own AI to take
 *   the shop off our home page"). The layout routes ask requireOperatorPrincipal with the narrower
 *   surface-layout word: it admits the operator in person, refuses an app grant outright, and
 *   otherwise requires that the ACCOUNT is an operator and the principal carries the exact word — a
 *   word no wildcard hands out.
 *
 *   READING THE PORTAL LAYOUT NEEDS NO SESSION, reading a member surface does. The portal's layout
 *   describes a page anyone can already look at, and the SPA fetches it before anybody has signed
 *   in. A member surface's layout is a statement about how this node's people work, which an
 *   enterprise operator has no reason to publish; the free-form passages behind a member surface are
 *   private whatever this route does, because they are stored outside the world-readable prefix. A
 *   portal passage is stored public since 2026-10-08, because the portal serves it to anyone.
 * @structure siteLayoutRouter(config, storage)
 * @usage Mounted from siteRouter() so it inherits the site family's LB guard.
 * @version-history
 *   v1.5.1 — 2026-12-26 — The layout reads give who changed the layout and their message to the
 *     operator only (readFor, once resolveFor; security review U9).
 *   v1.5.0 — 2026-12-26 — The layout reads leave a hidden block, its heading and its passage out for
 *     everyone but the operator (resolveFor; security review portion 80).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   v1.4.0 — 2026-12-25 — PUT /v1/site/layout/:surface answers `replaced_version`.
 *   v1.3.0 — 2026-11-14 — The import keeps the home's stored `contentsMenu` when the paste leaves it
 *     out (SurfaceLayoutService.keepContentsMenu), as a save does.
 *   v1.2.0 — 2026-10-16 — The layout reads carry `freeform_provenance`: each passage's provenance block,
 *     so the front page and the home show the AI label a passage owes. The passages' records were
 *     dropped here.
 *   v1.1.0 — 2026-10-08 — The passage declaration is validated (400 on a block that does not parse)
 *     and carries the session's scopes; the layout import refuses a declaration the writer may not
 *     make, and one record id for more than one passage, before the first surface is written (aiprov E9).
 *   v1.0.1 — 2026-10-05 — Comments only: the older site routes ask requireOperator (askOperator with operator:admin) now, so the operator's agent holding operator:admin passes there as on MCP; the layout routes keep their own word (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { Router, type RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOperatorPrincipal } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { SiteError } from '../services/site-record/site-owner.js';
import { SurfaceLayoutService, type LayoutSubmission, type PassageProvenance } from '../services/surface-layout/service.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import { loadServedProvenanceMany, provenanceItemBlock } from '../services/ai/provenance-marks.js';
import { substituteVariables, resolvePromptContent } from '../services/prompts/variables.js';
import { resolveIdentity } from '../utils/gaii.js';
import { blocksForSurface, defaultLayout, operatorLabelKey } from '../services/surface-layout/registry.js';
import { withoutChanger } from '../services/surface-layout/keys.js';
import type { SurfaceId } from '../services/surface-layout/types.js';
import { SURFACE_LAYOUT_WRITE_SCOPE } from '../utils/scope-coverage.js';

export function siteLayoutRouter(config: AimeatConfig, storage: Storage, requireNotLb: RequestHandler): Router {
    const router = Router();
    const svc = new SurfaceLayoutService(config, storage);
    /**
     * The gate, as one array so every door carries the identical pair and none can be given the
     * weaker half by accident. requireOperatorPrincipal with the surface-layout word, so an agent
     * can be given the layout without operator:admin.
     */
    const operator: RequestHandler[] = [requireAuth(), requireOperatorPrincipal(storage, SURFACE_LAYOUT_WRITE_SCOPE)];

    /** Read the surface out of the path, or answer 404 rather than guessing. */
    function surfaceOf(req: { params: Record<string, string | string[]> }, res: Parameters<RequestHandler>[1]): SurfaceId | null {
        const raw = String(req.params.surface as string);
        if (!SurfaceLayoutService.isSurface(raw)) {
            res.status(404).json(error(config.nodeId, 'SURFACE_NOT_FOUND', `This node has no surface called "${raw}".`));
            return null;
        }
        return raw;
    }

    /** Every refusal from the service is already worded for a person; pass it through unchanged. */
    function sendError(res: Parameters<RequestHandler>[1], err: unknown): void {
        if (err instanceof SiteError) {
            res.status(err.httpStatus).json(error(config.nodeId, err.code, err.message));
            return;
        }
        throw err;
    }

    /**
     * What the writer said about how a passage was made. A free-form passage is prose on a page every
     * member lands on, and an AI is exactly who an operator asks to write one — so the declaration
     * travels, and silence stays UNSTATED rather than becoming a claim that a person wrote it.
     */
    function passageProvenance(req: Parameters<RequestHandler>[0]): PassageProvenance {
        const body = (req.body ?? {}) as { ai_provenance?: unknown; ai_provenance_id?: unknown };
        // Validated as every REST declaration is; it was mapped unchecked, so a bogus level reached
        // the mint (aiprov E9). A block that does not parse is refused 400 by the caller of this.
        const parsed = parseDeclaredProvenanceInput(body.ai_provenance);
        if (!parsed.ok) {
            throw new SiteError('INVALID_INPUT',
                `The ai_provenance block does not parse: ${parsed.violations.map(v => `${v.path}: ${v.message}`).join('; ')}`, 400);
        }
        return {
            principal: resolveIdentity(req.auth!, config.nodeId),
            scopes: req.auth!.scopes,
            ...(typeof body.ai_provenance_id === 'string' ? { declaredId: body.ai_provenance_id } : {}),
            ...(parsed.declared ? { declared: parsed.declared } : {}),
        };
    }

    /**
     * The layout as a page reads it: the passages' words, and beside them each passage's provenance
     * block (`freeform_provenance`, keyed like `freeform`), with the label it owes decided as the
     * passage is stored (a portal passage is public).
     */
    async function readLayoutBody(resolved: Awaited<ReturnType<SurfaceLayoutService['resolve']>>) {
        const { text, provenance } = await svc.readFreeformWithProvenance(resolved.layout);
        const served = await loadServedProvenanceMany(storage, config, Object.values(provenance));
        const marks: Record<string, unknown> = {};
        for (const [key, id] of Object.entries(provenance)) {
            const block = provenanceItemBlock(served.get(id));
            if ('ai_provenance' in block) marks[key] = block.ai_provenance;
        }
        return { ...layoutBody(resolved, text), freeform_provenance: marks };
    }

    function layoutBody(resolved: Awaited<ReturnType<SurfaceLayoutService['resolve']>>, freeform: Record<string, string>) {
        return {
            layout: resolved.layout,
            freeform,
            source: resolved.source,
            degraded: resolved.degraded,
            problems: resolved.problems,
        };
    }

    /**
     * The surface as this caller may read it. A block the operator hid is on no page, so its heading
     * and its passage go to the operator only; the page itself never drew it. Who changed the layout
     * and the message they left go to the operator only as well: no page shows them.
     */
    async function readFor(req: Parameters<RequestHandler>[0], surface: SurfaceId) {
        const resolved = await svc.resolve(surface);
        if (req.auth && await svc.callerIsOperator(req.auth)) return readLayoutBody(resolved);
        const body = await readLayoutBody({ ...resolved, layout: SurfaceLayoutService.withoutHidden(resolved.layout) });
        return { ...body, layout: withoutChanger(body.layout) };
    }

    // GET /v1/site/layout/portal — public: the SPA reads this before anyone has signed in.
    router.get('/v1/site/layout/portal', async (req, res) => {
        // A visitor is not the audience for a repair note; the operator reads those in the admin tab.
        res.json(success(config.nodeId, { ...await readFor(req, 'portal'), problems: [] }));
    });

    // GET /v1/site/layout/:surface — a member surface, for a signed-in reader.
    router.get('/v1/site/layout/:surface', requireAuth(), async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        res.json(success(config.nodeId, await readFor(req, surface)));
    });

    // PUT /v1/site/layout/:surface — store a layout. Refuses in full or writes in full.
    router.put('/v1/site/layout/:surface', ...operator, requireNotLb, async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        try {
            const result = await svc.write(surface, (req.body ?? {}) as LayoutSubmission, req.auth!.sub, 'admin', passageProvenance(req));
            res.json(success(config.nodeId, { ...layoutBody(result, {}), replaced_version: result.replacedVersion ?? null }, [
                { description: 'See it', method: 'GET', url: `/v1/site/layout/${surface}` },
            ]));
        } catch (err) { sendError(res, err); }
    });

    // DELETE /v1/site/layout/:surface — back to the built-in layout.
    router.delete('/v1/site/layout/:surface', ...operator, requireNotLb, async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        try {
            await svc.remove(surface, req.auth!.sub);
            const resolved = await svc.resolve(surface);
            res.json(success(config.nodeId, layoutBody(resolved, {})));
        } catch (err) { sendError(res, err); }
    });

    // POST /v1/site/layout/:surface/reset — store the built-in layout as an editable starting point.
    // Distinct from DELETE on purpose: this is "start from what we ship and change it", which leaves
    // a stored record to edit, while DELETE leaves none at all.
    router.post('/v1/site/layout/:surface/reset', ...operator, requireNotLb, async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        try {
            const built = defaultLayout(surface, config);
            const result = await svc.write(surface, { v: 1, blocks: built.blocks, meta: { note: 'Started from the built-in layout' } }, req.auth!.sub, 'admin');
            res.json(success(config.nodeId, layoutBody(result, {})));
        } catch (err) { sendError(res, err); }
    });

    // GET /v1/site/layout/:surface/versions — what this layout used to be.
    router.get('/v1/site/layout/:surface/versions', ...operator, async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        const limit = Math.min(parseInt(String(req.query.limit ?? '50'), 10) || 50, 200);
        const history = await svc.versions(surface, limit);
        res.json(success(config.nodeId, {
            versions: history.map(h => ({
                version: h.version,
                recorded_at: h.recordedAt,
                changed_by: h.actor ?? null,
            })),
        }));
    });

    // POST /v1/site/layout/:surface/restore — put an earlier version back, re-validated first.
    router.post('/v1/site/layout/:surface/restore', ...operator, requireNotLb, async (req, res) => {
        const surface = surfaceOf(req, res);
        if (!surface) return;
        const version = Number((req.body ?? {}).version);
        if (!Number.isInteger(version)) {
            res.status(422).json(error(config.nodeId, 'VERSION_INVALID', 'Name the version number to go back to.'));
            return;
        }
        try {
            const result = await svc.restore(surface, version, req.auth!.sub);
            res.json(success(config.nodeId, layoutBody(result, {})));
        } catch (err) { sendError(res, err); }
    });

    // GET /v1/site/blocks — what this node can put on a surface, with the settings each one takes.
    // The admin form draws itself from this, and the AI prompt is generated from it, so the two
    // cannot describe different blocks.
    router.get('/v1/site/blocks', ...operator, (req, res) => {
        const raw = String(req.query.surface ?? '');
        if (!SurfaceLayoutService.isSurface(raw)) {
            res.status(422).json(error(config.nodeId, 'SURFACE_NOT_FOUND', `Name a surface: portal, home or home-onboarding. Got "${raw}".`));
            return;
        }
        const blocks = blocksForSurface(raw, config).map(def => ({
            id: def.id,
            label_key: operatorLabelKey(def.id),
            locale_stem: def.localeStem,
            summary: def.summary,
            max_per_surface: def.maxPerSurface,
            container: def.container === true,
            live_domains: def.liveDomains,
            props: def.props,
        }));
        res.json(success(config.nodeId, { surface: raw, blocks }));
    });

    // POST /v1/site/layout-import — one paste from an AI, which may cover more than one surface and
    // may carry each free-form passage's words inline on its block.
    //
    // Its own route rather than a branch of /v1/site/import, and the reason is a rule this repo had
    // to be audited to discover: a permission word is enforced on every door or it does not exist.
    // The older bundle is gated by requireOperator, which asks operator:admin; routing a layout
    // through it would mean one capability with two routes, only one of which asks for the
    // surface-layout word. So the bundle keeps template, memory and kv, and layouts come here.
    //
    // Every surface is validated before ANY of them is written: half a paste applied is a page in a
    // state nobody designed.
    router.post('/v1/site/layout-import', ...operator, requireNotLb, async (req, res) => {
        const bundle = (req.body ?? {}) as { layout?: Record<string, LayoutSubmission> };
        const entries = Object.entries(bundle.layout ?? {});
        if (entries.length === 0) {
            res.status(422).json(error(config.nodeId, 'IMPORT_INVALID',
                'Send a "layout" holding at least one surface: portal, home or home-onboarding.'));
            return;
        }
        for (const [name] of entries) {
            if (!SurfaceLayoutService.isSurface(name)) {
                res.status(422).json(error(config.nodeId, 'SURFACE_NOT_FOUND', `This node has no surface called "${name}".`));
                return;
            }
        }
        try {
            // Check every surface first, then write them. A refusal on the second must not leave the
            // first one applied.
            // A paste that leaves the home's contents menu out keeps the stored choice, as a save does.
            const kept = await Promise.all(entries.map(async ([name, submission]) =>
                [name, await svc.keepContentsMenu(name as SurfaceId, submission)] as const));
            const prepared = kept.map(([name, submission]) =>
                svc.prepare(name as SurfaceId, submission, req.auth!.sub, 'import'));
            const declared = passageProvenance(req);
            // Refused before the first surface is written, like every other refusal of a paste.
            await svc.refuseProvenance(prepared, declared);
            const written: string[] = [];
            for (const p of prepared) {
                await svc.commit(p, req.auth!.sub, declared);
                written.push(p.surface);
            }
            res.json(success(config.nodeId, { surfaces_written: written }, written.map(s => ({
                description: `See the ${s} surface`, method: 'GET', url: `/v1/site/layout/${s}`,
            }))));
        } catch (err) { sendError(res, err); }
    });

    // GET /v1/site/layout-prompt — the prompt an operator pastes into their own AI chat.
    //
    // For the operators MCP cannot reach. An operator whose AI is connected asks it directly and
    // aimeat_surface_layout_set does the work; this is the free, AI-agnostic road for everyone else,
    // and they read the JSON before anything is sent.
    //
    // The catalogue and the current layout are rendered in HERE rather than written into the prompt,
    // so what an AI is handed is what the validator will accept. A hand-written block list drifts
    // the first time a block is added, and the operator reads the refusal as "the AI is broken".
    router.get('/v1/site/layout-prompt', ...operator, singleQuery(config.nodeId, 'lang'), async (req, res) => {
        const raw = String(req.query.surface ?? '');
        if (!SurfaceLayoutService.isSurface(raw)) {
            res.status(422).json(error(config.nodeId, 'SURFACE_NOT_FOUND',
                `Name a page: portal, home or home-onboarding. Got "${raw}".`));
            return;
        }
        const record = await storage.getSystemPrompt('surface-layout');
        if (!record) {
            res.status(404).json(error(config.nodeId, 'PROMPT_NOT_FOUND',
                'This installation has no page-layout prompt yet. It is seeded at start-up.'));
            return;
        }
        const catalogue = blocksForSurface(raw, config).map(def => {
            const settings = Object.entries(def.props)
                .map(([name, prop]) => `    - \`${name}\` (${prop.type}): ${prop.description}`)
                .join('\n');
            const repeat = def.maxPerSurface > 1 ? ` Up to ${def.maxPerSurface} of these on one page.` : '';
            const holds = def.container ? ' Holds other blocks.' : '';
            return `- \`${def.id}\` — ${def.summary}${repeat}${holds}${settings ? `\n${settings}` : ''}`;
        }).join('\n');

        const resolved = await svc.resolve(raw);
        const passages = await svc.readFreeform(resolved.layout);
        const current = resolved.source === 'default'
            ? 'Nobody has arranged this page yet. What follows is what it ships as; changing it makes it theirs.\n\n'
                + '```json\n' + JSON.stringify({ blocks: resolved.layout.blocks }, null, 2) + '\n```'
            : '```json\n' + JSON.stringify({ blocks: resolved.layout.blocks, freeform: passages }, null, 2) + '\n```';

        const content = resolvePromptContent(record, (req.query.lang as string | undefined) ?? undefined);
        res.type('text/plain; charset=utf-8').send(substituteVariables(content, {
            node_id: config.nodeId,
            // Same reach the portal prompt uses: nodeName is set from AIMEAT_SITE_* on nodes that
            // have one and is not on AimeatConfig's declared shape, so it is read the same way there.
            node_name: (config as unknown as Record<string, unknown>).nodeName as string ?? config.nodeId,
            node_url: config.baseUrl,
            surface: raw,
            block_catalog: catalogue,
            current_layout: current,
        }));
    });

    // POST /v1/site/freeform — edit one passage without rewriting the layout around it.
    router.post('/v1/site/freeform', ...operator, requireNotLb, async (req, res) => {
        const body = req.body ?? {};
        if (typeof body.key !== 'string' || typeof body.body !== 'string') {
            res.status(422).json(error(config.nodeId, 'FREEFORM_INVALID', 'Send the passage name and its text.'));
            return;
        }
        try {
            await svc.writeFreeform(body.key, body.body, req.auth!.sub, passageProvenance(req));
            res.json(success(config.nodeId, { key: body.key, bytes: Buffer.byteLength(body.body, 'utf-8') }));
        } catch (err) { sendError(res, err); }
    });

    return router;
}
