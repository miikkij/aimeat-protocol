/**
 * @file src/services/hooks/internal/stored-row.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one write of a hook's stored row (`hooks.<name>`, `hooks.<name>.when_missing`). The
 *   row is saved first and the running node takes the value only then, so a save that fails changes
 *   nothing, and no reload of the rows runs between the two (services/config/stored-rows.ts). The node's other processes follow the row on the `config` event the caller sends
 *   (services/hooks/settings-reload.ts), where a binding without a row is an event nothing is bound to.
 * @structure writeHookRow(config, storage, key, raw) · storeHookRow(config, storage, key, raw, take)
 * @usage await storeHookRow(config, storage, `hooks.${name}`, JSON.stringify(list), () => { config.extensionHooks[name] = list; });
 * @version-history
 *   2026-12-26 — storeConfigValue comes from config/store-value.ts, so a hook no longer imports what follows
 *     a change of settings.
 *   v1.0.0 — 2026-12-23 — Initial: the binding and its choice for a missing action had a write each
 *     (security review portion 50, C4).
 */
import type { AimeatConfig } from '../../../config-types.js';
import type { Storage } from '../../../storage/interface.js';
import { storeConfigValue } from '../../config/store-value.js';
import { inRowTurn, noteStoredRow } from '../../config/stored-rows.js';

/** The write alone, for a caller that already has its turn (inRowTurn). */
export async function writeHookRow(
  config: AimeatConfig, storage: Pick<Storage, 'setConfigValue' | 'deleteConfigValue'>, key: string, raw: string | null,
): Promise<void> {
  if (raw !== null) return storeConfigValue(storage, config, key, raw);
  await storage.deleteConfigValue(key);
  noteStoredRow(config, key, null);
}

/** Save `raw` under `key`, or remove the row when it is null, and then let the running node take it. */
export async function storeHookRow(
  config: AimeatConfig, storage: Pick<Storage, 'setConfigValue' | 'deleteConfigValue'>, key: string, raw: string | null, take: () => void,
): Promise<void> {
  await inRowTurn(config, async () => {
    await writeHookRow(config, storage, key, raw);
    take();
  });
}
