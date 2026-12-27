/**
 * @file src/routes/apps/icon.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's own icon IMAGE: the picture an iPhone puts on its home screen when the app
 *   is installed, and the one Android mints a WebAPK with.
 *
 *   WHY A PICTURE AND NOT THE EMOJI. An app's icon on this node is an emoji character. It renders on
 *   the node's own surfaces and, on the app's origin, as an SVG at `/icon.svg`. Neither reaches the
 *   one place a person actually looks: iOS reads the installed icon from `apple-touch-icon` and
 *   ignores SVG there, so every published app installed on an iPhone wore the apex heart, whoever
 *   made it. Turning the emoji into a raster server-side would need a font pipeline inside the node;
 *   an author who wants their own face uploads it, and the emoji stays the default for everybody who
 *   does not. Reported from another node on 2026-09-15.
 *
 *   THE SCREENSHOT'S TWIN, down to the ownership test, because it is the same act: the author
 *   replacing a picture of their app without republishing it. The one deliberate difference is that
 *   this refuses anything but a PNG, by reading the bytes rather than believing the caller's mime
 *   type, because an SVG stored here would silently do nothing on the one surface it exists for.
 * @structure registerAppIconRoutes() — GET and POST /v1/apps/:owner/:filename/icon
 * @usage registerAppIconRoutes(router, config, storage, appTarget, canonicalOwner); // from appsRouter
 * @version-history
 *   2026-12-26 — POST answers a caller the app is kept from (stranger-gate.ts) as for a missing app.
 *   2026-12-26 — GET answers an app only its owner opens as a missing one, except to its owner and an operator.
 *   2026-12-16 — GET answers an app the operator hid as a missing one, except to its owner and an
 *     operator (hiddenFromReader, as the app read and the app origin decide it), sent `private` to
 *     them (security review portion 22, C1); the filename test is utils/unsafe-app-filename.ts, and a
 *     name that does not decode answers 400 instead of 500.
 *   v1.4.1 — 2026-11-20 — The app name comes from services/app-record/app-ref.ts (appDisplayName) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.4.0 — 2026-11-15 — POST stores through services/app/icon-store.ts, shared with the
 *     aimeat_app_manage action icon_upload, and takes `storage_key` in place of `icon`: a PNG the
 *     caller already stored, copied from the caller's own namespace into the owner's icon key
 *     (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti). Same refusals as before.
 *   v1.3.0 — 2026-11-15 — GET answers a browser's navigation to a missing app or icon with the
 *     not-found page (middleware/not-found-page.ts); an <img> and every other caller keep the JSON 404.
 *   v1.2.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.1.2 — 2026-09-26 — The owner segment is read with localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.1.1 — 2026-09-24 — The refusal names the five pictures raster-image.ts accepts.
 *   v1.1.0 — 2026-09-24 — GET serves the icon only when its bytes are a PNG, JPEG or WebP image,
 *     typed by the bytes rather than by the stored label, and answers 404 otherwise (A7-2). The key
 *     could be written through the generic storage door with any type, and this door sent that type.
 *   v1.0.0 — 2026-09-15 — Initial.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, optionalAuth } from '../../auth/middleware.js';
import { appIsOwnerOnly } from '../../services/app-access/access.js';
import { hiddenFromReader, signInGateOf } from '../../services/app-access/read-gate.js';
import { keptFromStranger } from '../../services/app-rights/stranger-gate.js';
import { unsafeAppFilename } from '../../utils/unsafe-app-filename.js';
import { appReaderOf } from './open.js';
import { success, error } from '../../middleware/envelope.js';
import { sendNotFound } from '../../middleware/not-found-page.js';
import { callerOf } from '../../middleware/caller.js';
import { setStoredImageHeaders } from '../../utils/file-download-headers.js';
import { appIconKey } from '../../services/app/seo.js';
import { storeAppIcon } from '../../services/app/icon-store.js';
import { appDisplayName } from '../../services/app-record/app-ref.js';
import { readerFor } from '../../services/classification/reader.js';
import { localAccountName } from '../../utils/gaii.js';
import type { AppTargetFor, CanonicalOwner } from './helpers.js';
import { operatorOverride } from '../../services/operator/override.js';

/** Tolerate the legacy full-GHII owner segment (owner@node) in old links. */
const bareOwner = (segment: string): string => localAccountName(segment);

/** The app's filename without `.html`, for the name a saved picture gets. */
const pictureName = (filename: string): string => appDisplayName(filename) || 'app';

export function registerAppIconRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    appTarget: AppTargetFor,
    canonicalOwner: CanonicalOwner,
): void {
    // GET /v1/apps/:owner/:filename/icon — the app's own icon image. No sign-in needed: it is the
    // icon of a page anyone with the link can open, and the app origin serves the same bytes at
    // /apple-touch-icon.png. An app the operator hid, and an app only its owner opens, answer as a
    // missing one, except to its owner and an operator, as the app read and the app origin do (security review portion 22, C1).
    router.get('/v1/apps/:owner/:filename/icon', optionalAuth(), async (req, res) => {
        const filename = req.params.filename as string;
        const owner = bareOwner(req.params.owner as string);
        if (unsafeAppFilename(filename)) {
            res.status(400).json(error(config.nodeId, 'INVALID_FILENAME', 'Filename contains invalid characters'));
            return;
        }

        // Each 404 here answers a browser's navigation with the not-found page; an <img> asks for an
        // image and keeps the JSON, as does every other caller (middleware/not-found-page.ts).
        const app = await storage.getAppByOwnerName(owner, filename);
        const notFound = `App "${filename}" not found for owner "${owner}"`;
        if (!app) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', notFound));
            return;
        }
        const operatorReads = async (): Promise<boolean> => operatorOverride(
            storage, config, req.auth, { ownerOf: app.ownerName, area: 'app', action: 'read', subject: filename });
        const reader = appReaderOf(req, canonicalOwner, operatorReads, app);
        if (await hiddenFromReader(app, app.ownerName, reader) || (appIsOwnerOnly(app) && await signInGateOf(storage, config, app, app, reader))) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', notFound));
            return;
        }

        const file = await storage.getStorageFile(app.ownerGaii, appIconKey(filename));
        if (!file) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `No icon image for app "${filename}"`));
            return;
        }
        // A PICTURE, TYPED BY ITS BYTES, OR NOTHING. The stored label is not believed: this door sent
        // it as it was, so a page stored under this key by another door came back as a page on the
        // node's origin (A7-2). setStoredImageHeaders also sets nosniff and the stored-file CSP.
        if (!setStoredImageHeaders(res, { key: file.key, data: file.data, name: `${pictureName(filename)}-icon` })) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND',
                `The file stored as the icon of "${filename}" is not a PNG, JPEG, WebP, GIF or AVIF image, so it is not served.`));
            return;
        }
        res.setHeader('Content-Length', file.size.toString());
        // This icon reached the app's owner or an operator: no shared cache keeps it for anybody else.
        res.setHeader('Cache-Control', app.operatorHidden || appIsOwnerOnly(app) ? 'private, max-age=3600' : 'public, max-age=3600');
        res.send(file.data);
    });

    // POST /v1/apps/:owner/:filename/icon — put one there, without republishing the app. The body
    // is `{ icon }` (the PNG as base64) or `{ storage_key }` (a PNG the caller already stored, read
    // from the caller's own namespace). services/app/icon-store.ts does the work for this route and
    // for the aimeat_app_manage action icon_upload.
    router.post('/v1/apps/:owner/:filename/icon', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const owner = bareOwner(req.params.owner as string);
        // Reading a stored file is a storage read, so it asks that permission word as GET /v1/storage does.
        const storageKey = req.body?.storage_key;
        if (storageKey !== undefined && !callerOf(req, config.nodeId, storage).has('storage:read')) {
            res.status(403).json(error(config.nodeId, 'SCOPE_DENIED', 'storage_key reads one of your stored files, which needs the storage:read permission.'));
            return;
        }
        const out = await storeAppIcon({ storage, config }, {
            owner, filename, icon: req.body?.icon, storageKey,
            reader: readerFor({ storage, config }, req.auth),
        }, async (app) => {
            // The app's own owner, or somebody they gave a rung that carries `presentation` — the same
            // test the screenshot uses, because this is the same kind of change to the same app. The
            // operator passes too, and a change to another person's app writes the operator trail (an
            // app of the operator's own account writes nothing).
            const isOperator = await operatorOverride(storage, config, req.auth, {
                ownerOf: app.ownerName, area: 'app', action: 'icon', subject: filename,
            });
            if (isOperator) return null;
            const t = await appTarget(req, 'presentation');
            if (t.ok) return null;
            // A caller the app is kept from gets the missing app's answer, as the screenshot gives it.
            return await keptFromStranger(storage, app, app, appReaderOf(req, canonicalOwner, async () => isOperator))
                ? { ok: false, status: 404, code: 'NOT_FOUND', message: `App "${filename}" not found for owner "${owner}"` }
                : { ok: false, status: t.status, code: t.code, message: t.message };
        });
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.data));
    });
}
