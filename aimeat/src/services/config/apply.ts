/**
 * @file src/services/config/apply.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Apply a batch of config changes the way the admin Config tab always has: every path
 *   checked, the durable write first and the live one only if it took, a secret answered with
 *   whether it is configured and never with its value. Moved out of routes/admin/config.ts (PUT
 *   /v1/admin/config) unchanged, so that a second door that changes settings (Themes & Styles'
 *   "who chooses", PUT /v1/themes/policy and aimeat_theme_policy_set) goes through the same code.
 *   The sealed-path refusal stays with the caller: it answers before anything is applied.
 *
 *   THE RULE ON THE ROW. A setting whose row says an AI may only make it stricter (`aiMayOnlyTighten`,
 *   config-strictness.ts) is judged here for the credential in `deps.caller`, before anything in the
 *   request is written, and resetConfigValue judges the removal of its saved value. Every setting row
 *   is written through storeConfigValue (check:single-entry rule config-write).
 * @structure ConfigChange · ConfigApplyResult · ConfigWriteDeps · storeConfigValue · valueRefusal · settingChange ·
 *   normalizedChanges(changes) · applyConfigChanges(deps, changes) · ConfigResetResult · resetConfigValue(deps, path)
 * @usage const r = await applyConfigChanges({ config, storage, provenance, caller: req.auth }, [{ path, value }]);
 * @version-history
 *   2026-12-23 — A change that would leave two-step sign-in required without TOTP, because the other change
 *     of the request could not be saved, is not written (security review portion 50, C4).
 *   2026-12-23 — applyConfigChanges also takes a function that works the changes out inside the turn, so a
 *     caller's own checks judge the settings the request changes (security review portion 50, C4).
 *   2026-12-23 — A saved row counts as seen by this process, and a request's check and writes, a reset and a
 *     reload of the rows wait for each other (stored-rows.ts; security review portion 50, C4).
 *   2026-12-23 — normalizedChanges: a list setting's value is made a list before the tighten-only check,
 *     which judged the text the request sent (security review portion 50, F-f4388b578e). One answer names the
 *     valid paths once (F-2eea4c88fd). Without `deps.provenance` the config's own registry is marked (C2).
 *   2026-12-23 — valueRefusal gives the row's `writeRefusalFor` (security review portion 49, F-2c8241e70d).
 *   2026-12-23 — A change of the "Allow always" settings or of scopes.max_agent_scopes reaches the agents
 *     before the answer (services/ai-standing/node-switch.ts).
 *   2026-12-23 — The check of a value (acceptsWrite), its refusal text (valueRefusal) and the row of a
 *     changed setting (settingChange) are functions the Consul watch and import use too (security review
 *     portion 45, F-a1e47c1155 and C4). The answers are the same.
 *   2026-11-26 — A change of agents.operator_services or scopes.max_agent_scopes runs the operator-services
 *     sweep before the answer (services/operator-services/sweep.ts); `deps.closeMcpSessions` reaches it.
 *     A refused value is answered with the row's `refusalFor` when it has one.
 *   2026-11-05 — Setting site.purchase_plan gives the store place's default to every agent that has not had it, before
 *     the answer (services/place-agent-scopes.ts; codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-04 — `deps.caller` and the tighten-only check before anything is written; resetConfigValue,
 *     which DELETE /v1/admin/config/:path calls instead of storage; storeConfigValue, the one writer of
 *     a setting row (codebase analysis 2026-11-03, item B4).
 *   2026-10-25 — A row with `applies: 'restart'` is stored and not written to the running config; the
 *     answer names it, and the Config tab says the node runs with the old value until it restarts.
 *   2026-10-16 — A refused value is answered with the row's `refusal` when it has one (eudiw.enabled; QA audit D6-01).
 *   v1.4.0 — 2026-10-11 — A list setting is normalized to a list before its check and stored as
 *     comma-separated text; it was written as the text the request sent. The rate-limit settings are
 *     copied into the limiter tiers after a save (config-rate-limit-sync.ts).
 *   v1.3.0 — 2026-10-11 — A refused value on a setting whose range is a recommendation is answered
 *     with the minimum, not with the range as if it were a limit.
 *   v1.2.0 — 2026-10-09 — A secret row is stored encrypted with the node key (config-at-rest.ts); it
 *     went into SystemSetting in plain text (secrets audit 2026-10-09, S4b).
 *   v1.1.0 — 2026-10-02 — The four settings in RANGE_ENFORCED are refused outside their stated
 *     `range` (withinStatedRange), with the range named in the reason. The rows' checks enforced the
 *     minimum only, so a value above the maximum the Config tab shows was stored and applied.
 *   v1.0.0 — 2026-09-24 — Moved from routes/admin-config.ts (a pure move of its loop).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { provenanceOf, type ConfigProvenance } from './provenance.js';
import { MUTABLE_CONFIG_MAP, serializeFieldValue, readConfigField, writeConfigField, type ConfigFieldDef } from './schema.js';
import { isSecretField } from './sealing.js';
import { sealSettingForStorage } from './at-rest-rows.js';
import { acceptsWrite, rangeKindOf, numericRangeOf, asList } from './schema-validators.js';
import { syncRateLimitTiers } from './rate-limit-sync.js';
import { placeDefaultAfterSettings } from '../place-agent-scopes.js';
import { operatorServicesAfterSettings } from '../operator-services/sweep.js';
import { standingAfterSettings } from '../ai-standing/node-switch.js';
import { requestLooseningRefusal, resetRefusal, type TightenRefusal } from './strictness.js';
import { twoStepWriteOrder, twoStepWriteRefusal } from '../sign-in-policy.js';
import type { ReaderCredential } from '../classification/reader-kind.js';
import { inRowTurn, noteStoredRow } from './stored-rows.js';
import { logger, setLogLevel } from '../../utils/logger.js';

export interface ConfigChange { path?: unknown; value?: unknown }
export interface ConfigApplyResult {
    /** `applies: 'restart'`: stored, and the running value stays the old one until the next start. */
    applied: { path: string; old_value: unknown; new_value: unknown; secret?: true; applies?: 'restart' }[];
    errors: { path: string; reason: string }[];
    /**
     * A change an AI may not make (config-strictness.ts): nothing in the request was written, and
     * `errors` names the setting too, so a caller that reads only `errors` sees that nothing applied.
     */
    refused?: TightenRefusal;
}

/** Who asks for the write: the request's or the tool session's credential (classification/reader-kind.ts reads it). */
export interface ConfigWriteDeps {
    config: AimeatConfig; storage: Storage; provenance?: ConfigProvenance; caller?: ReaderCredential | null;
    /**
     * Closes an agent's open MCP sessions (mcp/session-registry.ts), handed in by a route or a tool
     * because a service does not import the MCP layer: the operator-services sweep ends the agents an
     * entry made. Without it their sockets are refused at their next request, the agent being gone.
     */
    closeMcpSessions?: (gaii: string) => number;
}

/**
 * Store one setting's raw text, a secret row encrypted with the node key (config-at-rest.ts). The one
 * place a setting row is written; the rule checks are the caller's (applyConfigChanges, or
 * `aimeat config import`, which asks acceptsWrite before it). A caller that also changes the running
 * config does both in one inRowTurn (stored-rows.ts).
 */
export async function storeConfigValue(storage: Pick<Storage, 'setConfigValue'>, config: AimeatConfig, path: string, raw: string): Promise<void> {
    const text = sealSettingForStorage(path, raw, config);
    await storage.setConfigValue(path, text);
    noteStoredRow(config, path, text);
}

/** Why the setting does not take this value, in the words the Config page shows. */
export function valueRefusal(field: ConfigFieldDef, value: unknown): string {
    // A recommended range has no maximum to break, so the reason names the minimum, the only
    // bound the value can have missed; a limit names the whole range.
    const min = rangeKindOf(field) === 'recommended' ? numericRangeOf(field)?.min : undefined;
    const hint = min !== undefined ? ` (the minimum is ${min}; ${field.range} is the recommended range)`
        : field.range ? ` (range ${field.range})` : '';
    const notWritten = field.validate(value) ? field.writeRefusalFor?.(value) : null;
    return notWritten ?? field.refusalFor?.(value) ?? field.refusal ?? `Invalid value for ${field.dotPath}${hint}`;
}

/** One changed setting, as the answer, the operator trail and the log name it. */
export function settingChange(field: ConfigFieldDef, oldValue: unknown, value: unknown): ConfigApplyResult['applied'][number] {
    const path = field.dotPath;
    // A secret is answered with whether it was and is configured, never with the value.
    // The old value can be a key the host injected through the environment, which the
    // operator may replace and must not read. Measured on aimeat.io 2026-09-16.
    return {
        ...(isSecretField(field)
            ? { path, old_value: { configured: !!oldValue }, new_value: { configured: !!value }, secret: true as const }
            : { path, old_value: oldValue, new_value: value }),
        ...(field.applies === 'restart' ? { applies: 'restart' as const } : {}),
    };
}

/**
 * The changes with each value in the form it is stored in: a list setting's text (comma-separated, or
 * the text of a JSON array) becomes the list. Asked once, before the first check, so the check of what
 * an AI may change, the row's own check, the stored row and the running config all see one value.
 */
export function normalizedChanges(changes: readonly ConfigChange[]): ConfigChange[] {
    // The text used to be written as it came into a field the code reads as an array, so
    // `allowed.includes(origin)` became a substring test (measured 2026-10-11: with
    // "https://app.example.com" saved, the MCP origin check passed "https://app.example").
    return changes.map(c => (typeof c?.path === 'string' && MUTABLE_CONFIG_MAP[c.path]?.list ? { ...c, value: asList(c.value) } : c));
}

/**
 * Check, store and apply a request's changes. `sentChanges` is the list, or a function that works it out
 * and is called inside the turn: a caller with a check of its own on the settings in use asks it there,
 * and answers no changes when it refuses. The function must not ask for a turn (stored-rows.ts), and what
 * it throws reaches the caller with nothing written.
 */
export async function applyConfigChanges(
    deps: ConfigWriteDeps,
    sentChanges: readonly ConfigChange[] | (() => Promise<readonly ConfigChange[]>),
): Promise<ConfigApplyResult> {
    const { config, storage } = deps;
    // A caller that holds the config and not the registry marks the same sources (./provenance.ts).
    const provenance = deps.provenance ?? provenanceOf(config);
    const applied: ConfigApplyResult['applied'] = [];
    const errors: ConfigApplyResult['errors'] = [];
    let validPathsNamed = false;

    // The check of what an AI may change and every write of the request are one turn (stored-rows.ts): a
    // stricter value saved while this request waited is the one it is judged from.
    const refused = await inRowTurn(config, async (): Promise<TightenRefusal | null> => {
        const changes = normalizedChanges(typeof sentChanges === 'function' ? await sentChanges() : sentChanges);
        // A setting an AI may only make stricter (its row's `aiMayOnlyTighten`) is refused a looser value
        // before anything in the request is written. A write that names no caller is judged as an AI's.
        const loosens = requestLooseningRefusal(deps.caller, config, changes);
        if (loosens) return loosens;

        for (const change of twoStepWriteOrder(changes)) {
            const { path, value } = change ?? {};
            if (typeof path !== 'string' || value === undefined) {
                errors.push({ path: typeof path === 'string' ? path : '(missing)', reason: 'Each change must have "path" (string) and "value"' });
                continue;
            }
            const mapping = MUTABLE_CONFIG_MAP[path];
            if (!mapping) {
                // The list of every setting is long, so one answer holds it once.
                errors.push({ path, reason: validPathsNamed
                    ? 'Unknown or immutable config path. The first entry with this reason names the valid mutable paths.'
                    : `Unknown or immutable config path. Valid mutable paths: ${Object.keys(MUTABLE_CONFIG_MAP).join(', ')}` });
                validPathsNamed = true;
                continue;
            }
            // `validate` checks the type and mostly only the lower bound; for the settings in
            // RANGE_ENFORCED the row's `range` is a limit, so a value outside it is refused here too.
            if (!acceptsWrite(mapping, value)) {
                errors.push({ path, reason: valueRefusal(mapping, value) });
                continue;
            }
            // The caller judged what the whole request leaves; an earlier change of it may not have been saved.
            const twoStep = twoStepWriteRefusal(config, path, value);
            if (twoStep) { errors.push({ path, reason: twoStep.message }); continue; }
            const oldValue = readConfigField(config, mapping);

            // THE DURABLE WRITE FIRST, and the live one only if it took. This ran the other way
            // round: the running node was changed, the persist was attempted, and a failure went to
            // console.warn — not to the logger, so it reached no log this node keeps — while the
            // loop carried on, the path went into `applied`, and the answer said "Changes survive
            // restart". The operator was told a setting was saved when it was live-only and would
            // vanish on the next boot, which is the worst of the three possible outcomes because
            // nobody investigates a success.
            try {
                // A secret row is stored encrypted (services/config/at-rest.ts; secrets audit 2026-10-09, S4b).
                await storeConfigValue(storage, config, path, serializeFieldValue(mapping, value));
            } catch (e) {
                logger.error('admin-config: a change could not be persisted, so it was not applied', { path, error: String(e) });
                errors.push({
                    path,
                    reason: 'Could not be saved to this node\'s database. Nothing changed for this setting: it still has the value it had.',
                });
                continue;
            }
            // A row whose code reads it once at start takes the stored value at the next start. Writing it
            // to the running config now would show a value the node is not running with.
            const atRestart = mapping.applies === 'restart';
            if (atRestart) {
                if (provenance) provenance.markDatabaseAtRestart([path]);
            } else {
                writeConfigField(config, mapping, value);
                if (provenance) provenance.markDatabase([path]);
            }
            applied.push(settingChange(mapping, oldValue, value));
        }
        return null;
    });
    if (refused) return { applied, errors: [{ path: refused.path, reason: refused.message }], refused };
    // A saved rate limit reaches the running limiters now, not at the next restart; so does the log level.
    if (applied.length > 0) { syncRateLimitTiers(config); setLogLevel(config.logLevel); }
    // A purchase plan set now makes this a store place: every agent that has not had the place's default
    // gets it in this request, before the answer (services/place-agent-scopes.ts; decision 8b of 2026-11-05).
    await placeDefaultAfterSettings(storage, config, applied.filter(a => !a.applies).map(a => a.path));
    // An operator service switched off, removed or narrowed takes its agents with it, in this request
    // (services/operator-services/sweep.ts). It logs its own failure, and the next start runs it again.
    await operatorServicesAfterSettings({ storage, config, ...(deps.closeMcpSessions ? { closeMcpSessions: deps.closeMcpSessions } : {}) },
        applied.filter(a => !a.applies).map(a => a.path));
    // A permission the node no longer lets an owner give to every AI leaves the agents that got it that
    // way, in this request (services/ai-standing/node-switch.ts); the next start runs it again.
    await standingAfterSettings({ storage, config }, applied.filter(a => !a.applies).map(a => a.path));
    return { applied, errors };
}

export type ConfigResetResult = { ok: true } | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/**
 * Remove a setting's saved value, so it falls back to the server's files, the environment or the
 * default at the next start (DELETE /v1/admin/config/:path). An AI credential is refused it for a
 * setting it may only make stricter (config-strictness.ts resetRefusal), before storage is touched. The
 * sealed and unknown paths are the caller's to answer first; the running value is not changed here.
 * `deps.check` is a caller's own check on the settings in use: it is asked in the turn that removes the row.
 */
export async function resetConfigValue(
    deps: Pick<ConfigWriteDeps, 'storage' | 'caller'> & Partial<Pick<ConfigWriteDeps, 'config'>> & { check?: () => { status: number; code: string; message: string } | null },
    path: string,
): Promise<ConfigResetResult> {
    const refusal = resetRefusal(deps.caller, path);
    if (refusal) return { ok: false, ...refusal };
    const { config, storage } = deps;
    // Without the running config (a caller that has none) there is no turn to take and nothing to note.
    const remove = async (): Promise<ConfigResetResult> => {
        const refused = deps.check?.();
        if (refused) return { ok: false, ...refused };
        await storage.deleteConfigValue(path);
        if (config) noteStoredRow(config, path, null);
        return { ok: true };
    };
    return config ? inRowTurn(config, remove) : remove();
}
