/**
 * @file src/services/config/consul-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The values the live Consul watch brings to a running node. The order of sources is the
 *   one docs/b-config.md states: a setting saved on the node (the Config page, chat, an import) wins over
 *   Consul, and every setting nobody saved follows Consul live. The log names the settings that changed,
 *   the ones a saved value kept and the ones the node does not take, never a value.
 *
 *   No operator trail: nobody is signed in when Consul changes, so there is no operator whose act it is.
 *   The log line is the record on this side; who changed the key is Consul's own audit log. The usage watch
 *   is told of a change to itself, the refusal log or the security export, with the actor `consul`.
 * @structure savedPathsInUse(config, storage) · applyWatchedConsulValues(deps, values)
 * @usage consulService.startWatching((values) => applyWatchedConsulValues({ config, storage, provenance }, values), atStart);
 * @version-history
 *   v1.1.0 — 2026-12-24 — A change from Consul reaches the usage watch's signal too (security review, item 49.3).
 *   v1.0.1 — 2026-12-23 — A setting saved while the watch reads the saved rows keeps its value too
 *     (change-prover, security review portion 45).
 *   v1.0.0 — 2026-12-23 — Initial: the watch wrote Consul's value over a saved one (security review
 *     portion 45, F-eb7cb6faf8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { applyConsulValues } from '../consul-config.js';
import { MUTABLE_CONFIG_MAP, parseConfigValue } from './schema.js';
import { openStoredSetting } from './at-rest.js';
import type { ConfigProvenance } from './provenance.js';
import { logger } from '../../utils/logger.js';
import { watchConfigChanges } from '../usage-watch/config-signal.js';

type SettingsStore = Pick<Storage, 'getAllConfigValues' | 'supportsConfigPersistence'>;

/**
 * The settings with a saved value the node runs on. A row the start could not use (a secret no key
 * opens, a value the setting does not take; config/overrides.ts) is not one of them: the setting ran on
 * Consul's value from the start, so it goes on following it.
 */
async function savedPathsInUse(config: AimeatConfig, storage: SettingsStore): Promise<Set<string>> {
    const saved = new Set<string>();
    if (!storage.supportsConfigPersistence()) return saved;
    for (const [path, stored] of Object.entries(await storage.getAllConfigValues())) {
        const field = MUTABLE_CONFIG_MAP[path];
        if (!field) continue;
        const opened = openStoredSetting(path, stored, config);
        if (opened !== null && field.validate(parseConfigValue(field, opened))) saved.add(path);
    }
    return saved;
}

/** Apply one changed set of Consul values to the running node. Answers the paths now running on Consul's value. */
export async function applyWatchedConsulValues(
    deps: { config: AimeatConfig; storage: SettingsStore; provenance: ConfigProvenance }, values: Record<string, string>,
): Promise<string[]> {
    const { config, storage, provenance } = deps;
    // Read before anything is applied: when the read fails nothing changes, and the watch tries again.
    const before = provenance.getAll();
    const saved = await savedPathsInUse(config, storage);
    // A save that finished during that read is not in the rows, and its source is the database now.
    // Nothing below waits, so no save comes between this and the values being applied.
    for (const path of Object.keys(values)) {
        if (provenance.getSource(path) === 'database' && before[path] !== 'database') saved.add(path);
    }
    const kept = Object.keys(values).filter(path => saved.has(path));
    const { applied, skipped, sealed, atRestart, changes } = applyConsulValues(
        config, Object.fromEntries(Object.entries(values).filter(([path]) => !saved.has(path))), { running: true });
    provenance.markConsul(applied);
    provenance.markConsulAtRestart(atRestart);

    const moved = changes.filter(c => c.secret || JSON.stringify(c.old_value) !== JSON.stringify(c.new_value));
    watchConfigChanges('consul', moved, 'node');
    logger.info('[consul] Configuration change applied', {
        changed: moved.map(c => c.path).join(', ') || 'none',
        ...(kept.length > 0 ? { kept_saved_here: kept.join(', ') } : {}),
    });
    if (skipped.length > 0) {
        logger.warn('[consul] Settings with a value this node does not take; the running value stays', { skipped: skipped.join(', ') });
    }
    if (sealed.length > 0) logger.info('[consul] Settings set by whoever runs this node were left alone', { sealed: sealed.join(', ') });
    return applied;
}
