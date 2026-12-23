/**
 * @file src/services/config/consul-import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/admin/consul/import: the operator takes the values Consul holds into this node's
 *   own settings. The values go through changeNodeSettings, so an import is held to the Config page's
 *   checks and leaves its trail and signal. A Config page request is refused whole; an import carries
 *   every value of the store, so one the rule does not let through is left out and named, and the rest
 *   is imported.
 *
 *   On a node that stores no settings (an in-memory database) the values are applied to the running
 *   config, as they always were, with the same line on the trail.
 * @structure ConsulImportResult · importConsulValues(deps, caller, loaded)
 * @usage const r = await importConsulValues({ config, storage, provenance }, req.auth!, await consulService.loadAll());
 * @version-history
 *   2026-12-23 — A refusal the save itself gives, because another request changed a setting meanwhile, leaves
 *     out the setting it is about and imports the rest (security review portion 50, C4).
 *   2026-12-23 — recordSettingsChange comes from settings-trail.ts (security review portion 50, C2).
 *   v1.0.0 — 2026-12-23 — Moved from routes/admin/config.ts, onto changeNodeSettings: the import stored a
 *     value above a stated limit, skipped the sign-in cross-checks and left no trail (security review
 *     portion 45, F-a1e47c1155 and coherence C4).
 */
import { applyConsulValues, consulValuesForCaller } from '../consul-config.js';
import { credentialSettingRefusal } from '../operator-services/config-write.js';
import { standingAfterSettings } from '../ai-standing/node-switch.js';
import { operatorServicesAfterSettings } from '../operator-services/sweep.js';
import { placeDefaultAfterSettings } from '../place-agent-scopes.js';
import { PASSWORD_SIGN_IN_PATH, TOTP_ENABLED_PATH, TWO_STEP_REQUIRED_PATH } from '../sign-in-policy.js';
import type { SwitchCaller } from '../classification-run/switch.js';
import { changeNodeSettings, type ConfigViewDeps } from './admin-view.js';
import { recordSettingsChange } from './settings-trail.js';
import { valueRefusal } from './apply.js';
import { MUTABLE_CONFIG_MAP, parseConfigValue } from './schema.js';
import { acceptsWrite } from './schema-validators.js';
import { isSealed } from './sealing.js';
import { logger } from '../../utils/logger.js';

interface LeftOut { path: string; reason: string }

/** What the import did, in the names the route answers with. */
export interface ConsulImportResult {
    imported: number;
    total: number;
    /** Stored; the running value stays until the next start. */
    at_restart?: string[];
    sealed?: string[];
    /** Values this caller, or the node as it stands, may not bring in: each with the reason. */
    held_back?: LeftOut[];
    /** Values the setting does not take: a name this node does not know, a wrong type, above a limit. */
    not_accepted?: LeftOut[];
}

/** The settings each cross-check of the sign-in policy judges: left out together when it refuses. */
const CROSS_CHECKED: Readonly<Record<string, readonly string[]>> = {
    TWO_STEP_NEEDS_TOTP: [TWO_STEP_REQUIRED_PATH, TOTP_ENABLED_PATH],
    OPERATOR_LOCKOUT: [PASSWORD_SIGN_IN_PATH],
};
/** changeNodeSettings refuses a request whole and says so; here the rest is imported. */
const withoutRequestNote = (message: string): string => message.replace(/ Nothing in this request was applied\.$/, '');

/** Import `loaded` for an operator. The caller has already been checked to be one. */
export async function importConsulValues(
    deps: ConfigViewDeps, caller: SwitchCaller, loaded: Record<string, string>,
): Promise<ConsulImportResult> {
    const { config, storage, provenance } = deps;
    const notAccepted: LeftOut[] = [];
    const sealed: string[] = [];
    // An AI credential does not put back a value that makes a tighten-only setting looser than the node
    // runs; the operator in person does (secaudit2026nov08 round 14).
    const { values, heldBack } = consulValuesForCaller(caller, config, loaded);

    let changes: Array<{ path: string; value: unknown }> = [];
    for (const [path, raw] of Object.entries(values)) {
        if (isSealed(config, path)) { sealed.push(path); continue; }
        const field = MUTABLE_CONFIG_MAP[path];
        if (!field) { notAccepted.push({ path, reason: 'This node has no setting of this name that can be changed.' }); continue; }
        const value = parseConfigValue(field, raw);
        if (!acceptsWrite(field, value)) { notAccepted.push({ path, reason: valueRefusal(field, value) }); continue; }
        const credential = credentialSettingRefusal(config, caller, { changes: [{ path, value }] });
        if (credential) { heldBack.push({ path, reason: credential.message }); continue; }
        changes.push({ path, value });
    }

    let imported = 0;
    let atRestart: string[] = [];
    if (!storage.supportsConfigPersistence()) {
        const kept = Object.fromEntries(changes.map(c => [c.path, values[c.path]]));
        const r = applyConsulValues(config, kept, { running: true });
        provenance?.markConsulAtRestart(r.atRestart);
        await placeDefaultAfterSettings(storage, config, r.applied);
        await operatorServicesAfterSettings(
            { storage, config, ...(deps.closeMcpSessions ? { closeMcpSessions: deps.closeMcpSessions } : {}) }, r.applied);
        // A permission the import stopped letting owners give to every AI leaves those agents.
        await standingAfterSettings({ storage, config }, r.applied);
        recordSettingsChange(config, caller, r.changes, 'consul');
        imported = r.changes.length;
        atRestart = r.atRestart;
    } else {
        // Each round either imports what is left or takes the settings of one refused check out of it.
        while (changes.length > 0) {
            const r = await changeNodeSettings(deps, caller, changes, { source: 'consul' });
            if (r.ok) {
                imported = r.applied.length;
                atRestart = r.applied.filter(a => a.applies === 'restart').map(a => a.path);
                heldBack.push(...(r.errors ?? []));
                break;
            }
            const judged = r.refusedPaths ?? CROSS_CHECKED[r.code] ?? changes.map(c => c.path);
            const reason = withoutRequestNote(r.message);
            const perSetting = new Map((r.details?.errors as LeftOut[] | undefined)?.map(e => [e.path, e.reason]));
            heldBack.push(...changes.filter(c => judged.includes(c.path)).map(c => ({ path: c.path, reason: perSetting.get(c.path) ?? reason })));
            changes = changes.filter(c => !judged.includes(c.path));
        }
    }
    if (heldBack.length > 0 || notAccepted.length > 0) {
        logger.info('consul import: settings left out', {
            held_back: heldBack.map(h => h.path).join(', '), not_accepted: notAccepted.map(n => n.path).join(', '),
        });
    }
    return {
        imported, total: Object.keys(loaded).length,
        ...(atRestart.length > 0 ? { at_restart: atRestart } : {}),
        ...(sealed.length > 0 ? { sealed } : {}),
        ...(heldBack.length > 0 ? { held_back: heldBack } : {}),
        ...(notAccepted.length > 0 ? { not_accepted: notAccepted } : {}),
    };
}
