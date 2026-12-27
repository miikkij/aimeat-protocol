/**
 * @file src/routes/themes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Themes & Styles over HTTP (07-themes-and-styles.md). A theme holds styles, its
 *   component CSS and its theme CSS; the operator's CSS is refused only when it does not parse, and
 *   every other finding comes back as a warning.
 *
 *   GET  /v1/themes                               public: what the pill offers, and who chooses
 *   GET  /v1/themes/all                           public: every theme whole, its warnings, and what a
 *                                                 theme may set (?summary=1: core colours only)
 *   GET  /v1/themes/choice   PUT                  a signed-in person's own { theme, style }
 *   PUT  /v1/themes/policy                        operator: who chooses, the available themes, the default
 *   POST /v1/themes/preview                       operator: a draft's stylesheet and warnings, unsaved
 *   POST /v1/themes                               operator: a new theme, a copy of basedOn
 *   GET  /v1/themes/:id                           public: one theme, its warnings, its versions
 *   PUT  /v1/themes/:id                           operator: name, theme CSS, default and offered styles, retired
 *   GET  /v1/themes/:id/theme.css                 public: the theme's stylesheet
 *   POST /v1/themes/:id/styles                    operator: a new style in the theme
 *   PUT  /v1/themes/:id/styles/:styleId           operator: change a style
 *   PUT  /v1/themes/:id/components/:componentId   operator: component CSS (empty removes it)
 *   GET  /v1/themes/:id/versions                  operator: the saved versions
 *   POST /v1/themes/:id/versions/:version/restore operator: put one back
 *
 *   The font manager (services/themes/fonts.ts):
 *   GET  /v1/themes/fonts                         public: every face, base and added, its licence trail
 *                                                 and the styles using it; the operator also gets the
 *                                                 fonts in owners' storage
 *   GET  /v1/themes/fonts.css                     public: the @font-face rules of the added faces
 *   GET  /v1/themes/fonts/:family/:file           public: one face file, font/woff2
 *   PUT  /v1/themes/fonts/:family                 operator: add or replace a face; one upload_url per file
 *   DELETE /v1/themes/fonts/:family               operator: remove an added face (refused while in use)
 *
 *   Reading is public: a theme is CSS every visitor of AIMEAT's own pages downloads anyway. Writing
 *   goes through requireOperatorPrincipal with site:theme-write (Jouni: only the operator edits), so
 *   the operator's own agent can make and repair a theme from a chat.
 * @structure themesRouter(config, storage, requireNotLb?)
 * @usage router.use(themesRouter(config, storage, requireNotLb));  (mounted by routes/site.ts)
 * @version-history
 *   2026-12-23 — PUT /v1/themes/policy names its caller to the service, for the operator trail (security review
 *     portion 50, C2).
 *   2026-12-13 — GET /v1/themes/:id gives a shipped theme's and its styles' `names` in en, fi and es.
 *   2026-12-02 — GET /v1/themes/choice is a part of GET /v1/shell (routes/shell/shell.ts); same answer.
 *   v2.1.0 — 2026-10-03 — The font manager's five routes; /v1/themes/all carries `fonts`, the
 *     operator's view for the operator.
 *   v2.0.0 — 2026-09-24 — The two-level model of 07: styles, component CSS, versions, previews,
 *     warnings instead of refusals, a sheet per theme.
 *   v1.0.0 — 2026-09-24 — Initial (one level).
 */
import { Router, type RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireOperatorPrincipal } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { THEME_WRITE_SCOPE } from '../utils/scope-coverage.js';
import { ThemeService, ThemeError, withNames, type ThemeInput, type Theme } from '../services/themes/service.js';
import { FontError, type FontInput } from '../services/themes/fonts.js';
import type { StyleInput } from '../services/themes/styles.js';
import { requireOwnerSession } from './shell/require-owner-session.js';
import { onChangeEvent } from '../services/event-bus.js';
import { registerShellPart, sendAnswer } from './shell/shell.js';

export function themesRouter(config: AimeatConfig, storage: Storage, requireNotLb?: RequestHandler): Router {
    const router = Router();
    const svc = new ThemeService(config, storage);
    const notLb: RequestHandler[] = requireNotLb ? [requireNotLb] : [];
    const operator: RequestHandler[] = [requireAuth(), requireOperatorPrincipal(storage, THEME_WRITE_SCOPE)];

    // The SPA shell reads the snapshot synchronously before its first paint (portal-spa.ts): build it
    // now, and again whenever the operator changes a setting (a theme write refreshes it itself).
    const refresh = () => { svc.offered().catch((e) => console.warn('[themes] snapshot:', e instanceof Error ? e.message : e)); };
    // The faces the operator added, into this process's registry before the first page asks for one.
    svc.fonts.load().catch((e) => console.warn('[themes] fonts:', e instanceof Error ? e.message : e)).finally(refresh);
    onChangeEvent((evt) => { if (evt.domain === 'config') refresh(); });

    function sendError(res: Parameters<RequestHandler>[1], err: unknown): void {
        if (err instanceof ThemeError || err instanceof FontError) {
            res.status(err.httpStatus).json(error(config.nodeId, err.code, err.message, err.httpStatus, err.details));
            return;
        }
        throw err;
    }
    /** Whether the principal of this request runs this node (the operator's view of the inventory). */
    const isOperator = async (req: Parameters<RequestHandler>[0]) => !!req.auth && await svc.callerIsOperator(req.auth);
    const by = (req: Parameters<RequestHandler>[0]) => resolveIdentity(req.auth!, config.nodeId);
    const dry = (req: Parameters<RequestHandler>[0]) => req.query.dryRun === '1' || (req.body ?? {}).dryRun === true;

    router.get('/v1/themes', async (_req, res) => {
        try {
            res.json(success(config.nodeId, await svc.offered(), [{ description: 'Every theme whole', method: 'GET', url: '/v1/themes/all' }]));
        } catch (err) { sendError(res, err); }
    });

    router.get('/v1/themes/all', async (req, res) => {
        try { res.json(success(config.nodeId, await svc.catalogue(req.query.summary === '1' || req.query.summary === 'true', await isOperator(req)))); } catch (err) { sendError(res, err); }
    });

    // ── The font manager (services/themes/fonts.ts). Before /v1/themes/:id, or "fonts" would be read
    // as a theme id. Reading is public, as a theme's sheet is; writing is the operator's.

    router.get('/v1/themes/fonts', async (req, res) => {
        try {
            res.json(success(config.nodeId, await svc.fonts.inventory({ operator: await isOperator(req) }), [
                { description: 'The @font-face rules of the added faces', method: 'GET', url: '/v1/themes/fonts.css' },
                { description: 'Add or replace a face (operator)', method: 'PUT', url: '/v1/themes/fonts/{family}' },
            ]));
        } catch (err) { sendError(res, err); }
    });

    router.get('/v1/themes/fonts.css', (req, res) => {
        const { css, etag } = svc.fonts.sheet();
        res.setHeader('ETag', etag);
        // The shell links it with ?v=<hash>, so a change reaches the next page load; the plain
        // address stays short-lived, as a theme's sheet does.
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
        res.type('text/css; charset=utf-8').send(css);
    });

    router.get('/v1/themes/fonts/:family/:file', async (req, res) => {
        try {
            const found = await svc.fonts.file(String(req.params.family), String(req.params.file));
            if (!found) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such face file on this node.')); return; }
            // The address carries ?v=<digest>, and a new upload gets a new one, so the bytes never change under it.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('ETag', `"${found.sha256.slice(0, 16)}"`);
            // An app on its own origin loads the face from here; the font fetch is CORS-gated.
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.type('font/woff2').send(found.data);
        } catch (err) { sendError(res, err); }
    });

    router.put('/v1/themes/fonts/:family', ...operator, ...notLb, async (req, res) => {
        try {
            const r = await svc.fonts.save(String(req.params.family), (req.body ?? {}) as FontInput, by(req));
            res.status(r.created ? 201 : 200).json(success(config.nodeId, { font: r.font, uploads: r.uploads },
                [{ description: 'PUT each file\'s woff2 bytes to its upload_url', method: 'PUT', url: '/v1/upload/{token}' }]));
        } catch (err) { sendError(res, err); }
    });

    router.delete('/v1/themes/fonts/:family', ...operator, ...notLb, async (req, res) => {
        try { res.json(success(config.nodeId, await svc.fonts.remove(String(req.params.family)))); } catch (err) { sendError(res, err); }
    });

    const choiceAnswer = async (req: Parameters<RequestHandler>[0]) => {
        try {
            const snap = await svc.offered();
            return { status: 200, body: success(config.nodeId, { ...(await svc.choiceGet(by(req))), personalChoice: snap.policy.personalChoice, default: snap.policy.default }) };
        } catch (err) {
            if (err instanceof ThemeError || err instanceof FontError) {
                return { status: err.httpStatus, body: error(config.nodeId, err.code, err.message, err.httpStatus, err.details) };
            }
            throw err;
        }
    };
    router.get('/v1/themes/choice', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        sendAnswer(res, await choiceAnswer(req));
    });
    // GET /v1/shell has the same gate: the account holder in person.
    registerShellPart(storage, '/v1/themes/choice', choiceAnswer);

    router.put('/v1/themes/choice', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const { theme, style } = (req.body ?? {}) as { theme?: unknown; style?: unknown };
        if (typeof theme !== 'string' || !theme || (style !== undefined && typeof style !== 'string')) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'theme is a theme id such as "aimeat", and style (optional) a style id of it'));
            return;
        }
        try { res.json(success(config.nodeId, await svc.choiceSet(by(req), theme, style as string | undefined))); } catch (err) { sendError(res, err); }
    });

    // Who chooses: before /v1/themes/:id, or "policy" would be read as a theme id.
    router.put('/v1/themes/policy', ...operator, ...notLb, async (req, res) => {
        const { personalChoice, offered, default: def } = (req.body ?? {}) as { personalChoice?: boolean; offered?: string[]; default?: string };
        try { res.json(success(config.nodeId, await svc.setPolicy({ personalChoice, offered, default: def }, req.auth!))); } catch (err) { sendError(res, err); }
    });

    router.post('/v1/themes/preview', ...operator, async (req, res) => {
        try { res.json(success(config.nodeId, svc.preview(((req.body ?? {}) as { theme?: Partial<Theme> }).theme ?? {}))); } catch (err) { sendError(res, err); }
    });

    router.post('/v1/themes', ...operator, ...notLb, async (req, res) => {
        // A copy of basedOn; the theme's own fields sent with it land on the copy in the same save.
        const body = (req.body ?? {}) as ThemeInput & { basedOn?: string };
        try { res.status(201).json(success(config.nodeId, await svc.create(body, by(req)))); } catch (err) { sendError(res, err); }
    });

    router.get('/v1/themes/:id', async (req, res) => {
        try {
            const theme = await svc.get(String(req.params.id));
            if (!theme) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `There is no theme "${String(req.params.id)}".`)); return; }
            res.json(success(config.nodeId, { theme: withNames(theme), warnings: svc.warningsOf(theme), versions: await svc.versions(theme.id) }));
        } catch (err) { sendError(res, err); }
    });

    router.put('/v1/themes/:id', ...operator, ...notLb, async (req, res) => {
        try { res.json(success(config.nodeId, await svc.update(String(req.params.id), (req.body ?? {}) as ThemeInput, by(req), dry(req)))); } catch (err) { sendError(res, err); }
    });

    router.get('/v1/themes/:id/theme.css', async (req, res) => {
        try {
            const { css, etag } = await svc.stylesheet(String(req.params.id));
            res.setHeader('ETag', etag);
            res.setHeader('Cache-Control', 'public, max-age=60');
            if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
            res.type('text/css; charset=utf-8').send(css);
        } catch (err) { sendError(res, err); }
    });

    router.post('/v1/themes/:id/styles', ...operator, ...notLb, async (req, res) => {
        try { res.status(dry(req) ? 200 : 201).json(success(config.nodeId, await svc.saveStyle(String(req.params.id), null, (req.body ?? {}) as StyleInput & { basedOn?: string }, by(req), dry(req)))); } catch (err) { sendError(res, err); }
    });

    router.put('/v1/themes/:id/styles/:styleId', ...operator, ...notLb, async (req, res) => {
        try { res.json(success(config.nodeId, await svc.saveStyle(String(req.params.id), String(req.params.styleId), (req.body ?? {}) as StyleInput, by(req), dry(req)))); } catch (err) { sendError(res, err); }
    });

    router.put('/v1/themes/:id/components/:componentId', ...operator, ...notLb, async (req, res) => {
        const css = ((req.body ?? {}) as { css?: unknown }).css;
        if (css !== null && css !== undefined && typeof css !== 'string') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'css is text, or empty to remove it')); return; }
        try { res.json(success(config.nodeId, await svc.setComponentCss(String(req.params.id), String(req.params.componentId), (css as string | null | undefined) ?? null, by(req), dry(req)))); } catch (err) { sendError(res, err); }
    });

    router.get('/v1/themes/:id/versions', ...operator, async (req, res) => {
        try { res.json(success(config.nodeId, { versions: await svc.versions(String(req.params.id)) })); } catch (err) { sendError(res, err); }
    });

    router.post('/v1/themes/:id/versions/:version/restore', ...operator, ...notLb, async (req, res) => {
        const version = Number(req.params.version);
        if (!Number.isInteger(version) || version < 1) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'version is a whole number from the versions list')); return; }
        try { res.json(success(config.nodeId, await svc.restore(String(req.params.id), version, by(req)))); } catch (err) { sendError(res, err); }
    });

    return router;
}
