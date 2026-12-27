/**
 * @file src/services/content-review/app-acts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator or a moderator hides, shows or deletes somebody's app. One implementation for the
 *   operator's app endpoints, aimeat_app_delete with `owner` and the content decisions
 *   (services/content-review/kinds.ts). The caller has established that the principal moderates the node.
 *
 *   Each act against somebody else's app is kept as the node's decision (services/moderation/decision.ts), on
 *   every node: the owner is told what happened and why, and can appeal once. Showing the app again
 *   withdraws the decision.
 * @structure hideApp() · deleteAppAsStaff()
 * @usage const out = await hideApp({ storage, config }, auth, { owner, filename, hidden: true, reason, by: operatorName });
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: moved out of PUT-like POST /v1/admin/apps/:owner/:filename/moderate and joined to
 *     operatorDeleteApp, with the reason, the notice and the decision (consumer accounts phase 5, row 10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { closeLayoutWithApp } from '../app-ui/closed-record.js';
import { operatorDeleteApp } from '../app/lifecycle.js';
import { closeMapWithApp } from '../data-map/data-map-store.js';
import { emitChange } from '../event-bus.js';
import type { FlagReason } from '../moderation/flags.js';
import { liftDecision, recordDecision } from '../moderation/decision.js';
import { reasonProblem, type ModerationAuth, type Refusal } from '../moderation/review.js';

interface Deps { storage: Storage; config: AimeatConfig }
interface AppAct { owner: string; filename: string; by: string; reason?: unknown; category?: FlagReason }

/** The longest reason the app row keeps; the decision holds the whole text. */
const ROW_REASON_MAX = 500;

const notFound = (owner: string, filename: string): Refusal =>
    ({ ok: false, status: 404, code: 'NOT_FOUND', message: `App "${filename}" not found for owner "${owner}"` });

const isOwn = (auth: ModerationAuth, owner: string): boolean => localAccountName(auth.owner) === owner;

async function keep(deps: Deps, auth: ModerationAuth, act: AppAct, owner: string, effect: 'hidden' | 'deleted'): Promise<void> {
    if (isOwn(auth, owner)) return;
    const out = await recordDecision(deps, auth, { type: 'app', id: `${owner}/${act.filename}` },
        { reason: act.reason, category: act.category, effect, owner: `${owner}@${deps.config.nodeId}` });
    if (!out.ok) logger.error('moderation: an app was hidden or deleted, and the decision could not be stored', { owner, filename: act.filename, code: out.code, message: out.message });
}

/** Hide an app from every public surface, or show it again. */
export async function hideApp(deps: Deps, auth: ModerationAuth, act: AppAct & { hidden: boolean }): Promise<{ ok: true; owner: string; reason: string | null } | Refusal> {
    const { storage, config } = deps;
    const owner = localAccountName(act.owner), { filename, hidden } = act;
    const reason = typeof act.reason === 'string' && act.reason.trim() ? act.reason.trim().slice(0, ROW_REASON_MAX) : undefined;
    const app = await storage.getAppByOwnerName(owner, filename);
    if (!app) return notFound(owner, filename);
    if (hidden && !isOwn(auth, owner)) {
        const problem = reasonProblem(config, act.reason);
        if (problem) return problem;
    }
    if (!hidden) {
        const refused = await liftDecision(deps, auth, { type: 'app', id: `${owner}/${filename}` });
        if (refused) return refused;
    }
    const ok = await storage.setAppOperatorHidden(app.ownerGaii, filename, hidden, { by: act.by, at: new Date().toISOString(), reason });
    if (!ok) return notFound(owner, filename);
    if (hidden) {
        // The app's data map and its page layout are public records beside the app, so they are closed with the hide.
        // `withheld` left out: an app of a closed account is read as hidden, and its records must close for good here.
        const closed = { ...app, withheld: undefined, operatorHidden: true };
        await closeMapWithApp(storage, closed, appDataMapId(filename))
            .catch(err => logger.error('The data map of an app the operator hid is still public', { owner, filename, error: String(err) }));
        await closeLayoutWithApp(storage, closed)
            .catch(err => logger.error('The page layout of an app the operator hid is still public', { owner, filename, error: String(err) }));
        await keep(deps, auth, act, owner, 'hidden');
    }
    emitChange('apps');
    return { ok: true, owner, reason: hidden ? (reason ?? null) : null };
}

/** Delete an app for good: every version and everything the app alone used. */
export async function deleteAppAsStaff(deps: Deps, auth: ModerationAuth, act: AppAct): Promise<{ ok: true; owner: string } | Refusal> {
    const owner = localAccountName(act.owner), { filename } = act;
    if (!isOwn(auth, owner)) {
        const problem = reasonProblem(deps.config, act.reason);
        if (problem) return problem;
    }
    if (!(await operatorDeleteApp(deps.storage, deps.config, { owner, filename, operatorName: act.by }))) return notFound(owner, filename);
    await keep(deps, auth, act, owner, 'deleted');
    return { ok: true, owner };
}
