/**
 * @file src/routes/apps/app-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's config over REST: the fields it declares, their values with the defaults
 *   filled in, and which required ones are still empty; and the owner's change to them. The work is
 *   services/app/config.ts, which the node MCP tool calls too.
 *
 *   READ IS AS OPEN AS THE APP, because the app reads its owner's values in the browser of whoever
 *   opened it, signed in or not (AIMEAT.data.appConfig()): an app anyone opens gives its config to
 *   anyone, and an app opened to signed-in people or to one organism answers the app read's 401 or
 *   403 to a caller its audience does not admit. Nothing secret can be there: publish refuses a
 *   config field marked secret. WRITE IS THE OWNER'S, and the agents acting for them.
 * @structure registerAppConfigRoutes(router, config, storage)
 *   GET /v1/apps/:owner/:filename/config · PUT /v1/apps/:owner/:filename/config
 * @version-history
 *   2026-12-24 — A wrong code sent through invoke counts to the caller's account (security review portion 53, F-b5e77c3180).
 *   2026-12-16 — The read asks the app read's sign-in gate (security review portion 23, F-f697b8fc2a).
 *   2026-12-16 — A wrong ?code= counts against the request's address (services/app-access/access-code.ts;
 *     security review portion 22, F-b23b94a075).
 *   2026-12-16 — The access code is passed by read-gate.ts mayPassAppCode or an operator, the test the
 *     app read asks, and no longer by every token in the owner's name: an access-coded app's workspace
 *     ids stay with a caller who could set the code (security review portion 22, C5, F-8ab61269ac).
 *     The hide is decided as before.
 *   2026-10-21 — The owner test asks isAnonymousPrincipal, so the minted anonymous token is nobody's
 *     owner here (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.2.1 — 2026-10-05 — The owner test is isSameAccount (utils/same-account.ts; secaudit 2026-10, C8).
 *   v1.2.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-10-05 — The read applies the app's own gates: an operator-hidden app is not found,
 *     and an access-coded app's workspace ids need the code (?code or X-Access-Code), the unlock token
 *     (?access), or the owner or an operator (secaudit 2026-10, APP-6).
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 2).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, optionalAuth } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { resolveIdentity, ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { getAppConfig, setAppConfig } from '../../services/app/config.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { mayPassAppCode } from '../../services/app-access/read-gate.js';
import { callerOf } from '../../middleware/caller.js';
import { limitCallerOf } from '../../middleware/rate-limit.js';

export function registerAppConfigRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    router.get('/v1/apps/:owner/:filename/config', optionalAuth(), async (req, res) => {
        const ownerName = localAccountName(req.params.owner as string);
        // The app's own gates (secaudit 2026-10, APP-6): the owner, anything acting in their name and
        // an operator see a hidden app. The access code is passed as the app read passes it
        // (read-gate.ts mayPassAppCode: the owner in person, a token in their name holding app:write,
        // the app's own token) or by an operator; anyone else brings the code or the unlock token
        // (security review portion 22, C5, F-8ab61269ac).
        const auth = req.auth && !isAnonymousPrincipal(req.auth) ? req.auth : null;
        const filename = req.params.filename as string;
        const isOperator = !!auth && await isOperatorCaller(storage, auth);
        const ownerOrOperator = !!auth && (isSameAccount(ownerGhiiOf(resolveIdentity(auth, config.nodeId)), ownerName) || isOperator);
        const passesCode = !!auth && (isOperator
            || mayPassAppCode(callerOf(req, config.nodeId, storage), localAccountName(auth.owner), { ownerName, filename }, auth.app));
        const header = (name: string) => (typeof req.headers[name] === 'string' ? req.headers[name] as string : undefined);
        const out = await getAppConfig(storage, ownerName, filename, {
            ownerOrOperator,
            passesCode,
            // The app read's sign-in gate; an opening grant (`?access=`, accessToken) passes it there.
            gate: {
                auth: auth ?? undefined,
                viewerOwner: async () => (auth ? localAccountName(auth.owner) : ''),
                operatorReads: async () => isOperator,
            },
            code: typeof req.query.code === 'string' ? req.query.code : header('x-access-code'),
            accessToken: typeof req.query.access === 'string' ? req.query.access : undefined,
            // A wrong code counts against this address, or this account on a call through invoke (services/app-access/access-code.ts).
            guesser: limitCallerOf(req),
        }, config);
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.view));
    });

    router.put('/v1/apps/:owner/:filename/config', requireAuth(), requireScope('app:write'), async (req, res) => {
        const out = await setAppConfig(storage, {
            callerOwnerGhii: ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId)),
            ownerName: localAccountName(req.params.owner as string),
            filename: req.params.filename as string,
            values: (req.body ?? {}).values,
        });
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
            return;
        }
        res.json(success(config.nodeId, out.view));
    });
}
