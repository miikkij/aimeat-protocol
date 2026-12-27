/**
 * @file src/services/config/store-value.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one write of a setting row. It is a file of its own because the hook rows are written
 *   through it too: in apply.ts it brought what follows a change of settings with it (the
 *   operator-services sweep, and through it the removal of an agent), so services/hooks/hooks.ts, and every
 *   file that runs a hook, imported all of that.
 *
 *   It checks nothing. The rules are the caller's: applyConfigChanges (./apply.ts) for a request, and
 *   acceptsWrite before it for `aimeat config import` (check:single-entry rule config-write).
 * @structure storeConfigValue(storage, config, path, raw)
 * @usage await inRowTurn(config, async () => { await storeConfigValue(storage, config, path, raw); take(); });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved from ./apply.ts unchanged.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { sealSettingForStorage } from './at-rest-rows.js';
import { noteStoredRow } from './stored-rows.js';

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
