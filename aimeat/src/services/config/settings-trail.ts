/**
 * @file src/services/config/settings-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record a settings change leaves: one line on the operator trail for the whole
 *   request, and the usage watch's signal. Every caller of applyConfigChanges that acts for an operator
 *   writes it: the Config page and aimeat_admin_config_set with the Consul import
 *   (services/config/admin-view.ts), the classification switch (services/classification-run/switch.ts)
 *   and the theme policy (services/themes/service.ts). In a file of its own, because those last two
 *   are imported by admin-view.ts or stand below it.
 * @structure SettingsActor · recordSettingsChange(config, caller, applied, source)
 * @usage recordSettingsChange(config, req.auth!, applied);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from services/config/admin-view.ts, so the classification switch and the
 *     theme policy leave the line the Config page leaves (security review portion 50, C2). The address
 *     of a monitoring receiver is written without its path and query.
 */
import type { AimeatConfig } from '../../config.js';
import type { ConfigApplyResult } from './apply.js';
import { recordOperatorNodeAct } from '../operator/access-audit.js';
import { shownAddress } from '../node-admin/event-targets/sender.js';
import { resolveIdentity, ownerGhiiOf } from '../../utils/gaii.js';
import { watchConfigChanges } from '../usage-watch/config-signal.js';

/** The credential of the operator, or of their agent, that made the change. */
export type SettingsActor = Parameters<typeof resolveIdentity>[0];

/**
 * The monitoring receivers whose address can hold a credential in its path or query. This line is kept
 * and is sent to every other receiver, so it names them as the trail of a listed target does
 * (services/node-admin/event-targets/service.ts).
 */
const RECEIVER_ADDRESSES: ReadonlySet<string> = new Set(['security.siem_otlp_url', 'security.siem_webhook_url']);

/**
 * The operator trail of changed settings and the usage watch's signal: one line for the whole request.
 * `source: 'consul'` is an import, which stores every value Consul holds: its `paths` name them all, and
 * `changes` and the signal take the ones whose value moved. Nothing applied writes nothing.
 */
export function recordSettingsChange(
    config: AimeatConfig, caller: SettingsActor, applied: ConfigApplyResult['applied'], source?: 'consul',
): void {
    if (applied.length === 0) return;
    const moved = source ? applied.filter(a => a.secret || JSON.stringify(a.old_value) !== JSON.stringify(a.new_value)) : applied;
    // Who changed which setting, when, from what and to what (QA audit E2-04; usage watch brief A5).
    // A secret is written as whether it was and is configured, as applyConfigChanges answers it, and
    // never as its value; a long value is cut, because the line is for reading, not for restoring.
    const actorGaii = resolveIdentity(caller, config.nodeId);
    const shown = (path: string, v: unknown) => {
        const text = typeof v === 'string' ? v : JSON.stringify(v ?? null);
        const s = RECEIVER_ADDRESSES.has(path) ? shownAddress(text) : text;
        return s.length > 200 ? `${s.slice(0, 200)}…` : s;
    };
    recordOperatorNodeAct({
        operatorGhii: ownerGhiiOf(actorGaii), actorGaii, area: 'config', action: 'set',
        meta: {
            paths: applied.map(a => a.path).join(', '), count: applied.length,
            changes: JSON.stringify(moved.map(a => ({ path: a.path, old: shown(a.path, a.old_value), new: shown(a.path, a.new_value) }))),
            ...(source ? { source } : {}),
        },
    });
    // The usage watch judges a change to itself, to the refusal log and to the security export
    // (services/usage-watch/config-signal.ts): switching one of them off is how monitoring is evaded.
    watchConfigChanges(actorGaii, moved);
}
