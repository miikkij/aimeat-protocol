/**
 * @file src/routes/extensions/person-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What extensions may use of a person's data, and what they used: the REST side of
 *   services/extension/person-permission.ts, which the MCP tool aimeat_extension_permissions reads too.
 *
 *   READING is the person's, and an agent's of theirs holding consent:read-as-owner. ALLOWING,
 *   withdrawing and deleting are the person's alone, signed in themselves (requireOwnerPrincipal, and the
 *   service asks again): an app, an agent and an access key get 403 (Jouni, 2026-12-25).
 *
 *   The extension in the path is its address, encoded: `alice%2Fweather`.
 * @structure extensionPermissionsRouter(config, storage) — GET /v1/extension-permissions,
 *   GET|PUT|DELETE /v1/extension-permissions/:extension, DELETE /v1/extension-permissions/:extension/space
 * @usage app.use(extensionPermissionsRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireOwnerPrincipal } from '../../auth/account-security.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { error, success } from '../../middleware/envelope.js';
import { INPUT_LIMITS, requiredText } from '../../models/input-limits.js';
import { validateBody } from '../../models/schemas.js';
import { emitChange } from '../../services/event-bus.js';
import {
    allowPersonAreas, deletePersonSpace, personExtensionView, personExtensionsOf, withdrawPersonPermission, type PersonResult,
} from '../../services/extension/person-permission.js';
import { CONSENT_READ_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';

/** The person's answer: the area ids they allow and the `asked` value GET answered. */
const AllowSchema = z.object({
    areas: z.array(requiredText(INPUT_LIMITS.id)).max(50),
    asked: requiredText(INPUT_LIMITS.id),
});

const IN_PERSON = 'What an extension may use of your data is allowed and withdrawn by you, signed in to this node. An app, an agent or an access key cannot answer it.';

export function extensionPermissionsRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { storage, config };
    const caller = (req: Request) => callerOf(req, config.nodeId, storage);
    const answer = <T>(res: Response, r: PersonResult<T>): void => {
        if (r.ok) res.json(success(config.nodeId, r.value));
        else res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status));
    };
    /** After a change: the person's open pages read it again. */
    const changed = <T>(req: Request, r: PersonResult<T>): PersonResult<T> => {
        if (r.ok) emitChange('consent', caller(req).ownerGhii);
        return r;
    };

    router.get('/v1/extension-permissions', requireAuth(), requireScope(CONSENT_READ_AS_OWNER_SCOPE), async (req, res) => {
        const extensions = await personExtensionsOf(deps, caller(req).ownerGhii);
        res.json(success(config.nodeId, { extensions, total: extensions.length }));
    });

    router.get('/v1/extension-permissions/:extension', requireAuth(), requireScope(CONSENT_READ_AS_OWNER_SCOPE), async (req, res) => {
        answer(res, await personExtensionView(deps, caller(req).ownerGhii, req.params.extension as string));
    });

    router.put('/v1/extension-permissions/:extension', requireAuth(), requireOwnerPrincipal(IN_PERSON), validateBody(AllowSchema, config.nodeId), async (req, res) => {
        const { areas, asked } = (req as Request & { validated: z.infer<typeof AllowSchema> }).validated;
        answer(res, changed(req, await allowPersonAreas(deps, caller(req), req.params.extension as string, { areas, asked })));
    });

    router.delete('/v1/extension-permissions/:extension', requireAuth(), requireOwnerPrincipal(IN_PERSON), async (req, res) => {
        answer(res, changed(req, await withdrawPersonPermission(deps, caller(req), req.params.extension as string)));
    });

    // A choice of its own: withdrawing keeps the records, and this deletes them and changes no permission.
    router.delete('/v1/extension-permissions/:extension/space', requireAuth(), requireOwnerPrincipal(IN_PERSON), async (req, res) => {
        const part = typeof req.query.part === 'string' ? req.query.part : '';
        answer(res, changed(req, await deletePersonSpace(deps, caller(req), req.params.extension as string, part)));
    });

    return router;
}
