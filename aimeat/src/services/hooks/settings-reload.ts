/**
 * @file src/services/hooks/settings-reload.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings another process of the node saved, applied to this process's running
 *   config (services/process/bus-relay.ts calls it on that process's `config` event). Each process applies
 *   the stored settings at boot (config/overrides.ts) and a saved change on the Config page only to
 *   itself, so a setting such as turning registration off held on one process until the others
 *   restarted (codebase analysis 2026-11-03, HA 2b).
 *
 *   ONLY WHAT CHANGED. The reload compares the stored rows with the rows it saw last (from the
 *   read the start applied; stored-rows.ts) and applies the rows that are new or different, the way the saving process applied
 *   them: the same checks as at boot (an immutable, sealed, unknown or invalid row is not applied), a
 *   row that takes effect at a restart is not written to the running config, and the extension hook
 *   rows (`hooks.<name>`) are bound as at boot. A setting's row that was removed changes nothing here, as
 *   it changes nothing on the process that removed it until a restart. A hook binding lives in its row
 *   alone, so an event without one has nothing bound to it here either, as on the process that cleared
 *   it. A value this process holds for
 *   another reason (a Consul watch) is left as it is unless the stored row for it changed.
 * @structure createStoredConfigReload(config, storage) → { prime, reload }
 * @usage const cfg = createStoredConfigReload(config, storage); … await cfg.reload();
 * @version-history
 *   2026-12-26 — A feature another process turned off is off here at once; one it turned on waits for this
 *     process's next start (field-def.ts waitsForRestart).
 *   v1.4.0 — 2026-12-26 — A binding that could not be read at start and is cleared on another process is
 *     cleared here (security review portion 77, F-fb53750a7a).
 *   v1.3.0 — 2026-12-24 — A rate limit another process reset follows the global one here too (security
 *     review, item 50.2).
 *   v1.2.0 — 2026-12-23 — A hook binding cleared on one process is cleared on the others: they went on
 *     calling the action, and refusing by its answer, until a restart (security review portion 50, C4).
 *     A reload and a save of this process wait for each other, and a row saved here counts as seen
 *     (stored-rows.ts).
 *   v1.1.0 — 2026-11-19 — A `hooks.<name>.when_missing` row is applied as at boot (services/hooks/when-missing.ts).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, HA stage 2, e2-bus).
 */
import type { AimeatConfig, HookName } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { DOT_PATH_TO_ENV, MUTABLE_CONFIG_MAP, isImmutable, parseConfigValue, readConfigField, writeConfigField } from '../config/schema.js';
import { waitsForRestart } from '../config/field-def.js';
import { isSealed } from '../config/sealing.js';
import { openStoredSetting } from '../config/at-rest.js';
import { provenanceOf } from '../config/provenance.js';
import { FOLLOWS_GLOBAL, syncRateLimitTiers } from '../config/rate-limit-sync.js';
import { inRowTurn, seenRows } from '../config/stored-rows.js';
import { logger, setLogLevel } from '../../utils/logger.js';
import { applyStoredWhenMissing } from './when-missing.js';
import { bindingUnreadable } from '../config/unreadable-binding.js';

const HOOK_PREFIX = 'hooks.';

export interface StoredConfigReload {
  /** Read the stored rows as they are now, as the rows this process already runs with. */
  prime(): Promise<void>;
  /** Apply the stored rows that changed since the last read. Answers the paths written to the running config. */
  reload(): Promise<string[]>;
}

type ConfigStorage = Pick<Storage, 'getAllConfigValues' | 'supportsConfigPersistence'>;

export function createStoredConfigReload(config: AimeatConfig, storage: ConfigStorage): StoredConfigReload {
  const seen = seenRows(config);

  const read = async (): Promise<Record<string, string>> =>
    storage.supportsConfigPersistence() ? storage.getAllConfigValues() : {};

  /** One changed row. Answers true when the running config took it. */
  const apply = (path: string, raw: string): boolean => {
    if (path.startsWith(HOOK_PREFIX)) {
      if (applyStoredWhenMissing(config, path, raw)) return true;
      const hookName = path.slice(HOOK_PREFIX.length) as HookName;
      if (!(hookName in config.extensionHooks)) return false;
      try {
        const actions = JSON.parse(raw);
        if (!Array.isArray(actions)) return false;
        config.extensionHooks[hookName] = actions;
        return true;
      } catch {
        logger.warn('config: a stored hook binding is not a list and was not applied', { path });
        return false;
      }
    }
    if (isImmutable(path) || isSealed(config, path)) return false;
    const field = MUTABLE_CONFIG_MAP[path];
    if (!field) return false;
    if (field.applies === 'restart') { provenanceOf(config)?.markDatabaseAtRestart([path]); return false; }
    const opened = openStoredSetting(path, raw, config);
    if (opened === null) {
      logger.error('config: a stored secret setting could not be decrypted with this node\'s key and was not applied', { path });
      return false;
    }
    try {
      const value = parseConfigValue(field, opened);
      if (!field.validate(value)) return false;
      if (waitsForRestart(field, value, readConfigField(config, field))) { provenanceOf(config)?.markDatabaseAtRestart([path]); return false; }
      writeConfigField(config, field, value);
      return true;
    } catch (err) {
      logger.warn('config: a stored setting another process saved was not applied', { path, error: String(err) });
      return false;
    }
  };

  return {
    prime: () => inRowTurn(config, async () => {
      const rows = await read();
      seen.clear();
      for (const [path, raw] of Object.entries(rows)) seen.set(path, raw);
    }),
    reload: () => inRowTurn(config, async () => {
      const rows = await read();
      const applied: string[] = [];
      for (const [path, raw] of Object.entries(rows)) {
        if (seen.get(path) === raw) continue;
        seen.set(path, raw);
        if (apply(path, raw)) applied.push(path);
      }
      let returned = false;
      for (const path of [...seen.keys()]) {
        if (path in rows) continue;
        seen.delete(path);
        // A rate limit whose own value was removed follows the global one again, here as on the process
        // that removed it (rate-limit-sync.ts); every other setting keeps its value until a restart.
        if (!FOLLOWS_GLOBAL.some(f => f.dotPath === path)) continue;
        provenanceOf(config)?.revertToBelow(path, process.env[DOT_PATH_TO_ENV[path]] !== undefined);
        returned = true;
      }
      for (const name of storage.supportsConfigPersistence() ? Object.keys(config.extensionHooks) as HookName[] : []) {
        const path = `${HOOK_PREFIX}${name}`;
        // An empty list that stands for a row this process could not read is cleared with that row.
        if (path in rows || (config.extensionHooks[name].length === 0 && !bindingUnreadable(config, name))) continue;
        config.extensionHooks[name] = [];
        applied.push(path);
      }
      if (returned) syncRateLimitTiers(config);
      if (applied.length > 0) {
        // As the saving process did after its write (config-apply.ts), the sources marked first.
        provenanceOf(config)?.markDatabase(applied.filter(p => !p.startsWith(HOOK_PREFIX)));
        syncRateLimitTiers(config);
        setLogLevel(config.logLevel);
        logger.info('config: applied settings another process of this node saved', { paths: applied.join(', ') });
      }
      return applied;
    }),
  };
}
