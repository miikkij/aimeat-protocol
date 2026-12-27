/**
 * @file src/services/datapackage-record/latest-hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What runs after a data package's `latest.json` pointer is written or withdrawn. A module
 *   registers its hook as it loads, so this file imports nothing at run time but the logger: the list then
 *   exists whichever module of the import cycle between storage writes, memory writes and the EXCHANGE
 *   projection is loaded first.
 * @structure LatestHook · onLatestWritten · runLatestHooks
 * @usage
 *   onLatestWritten(async (storage, ownerGhii, name, pointer) => { ... });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved unchanged from ./version-audience.ts, where a hook registered before that
 *     file had finished loading stopped the start with "Cannot access 'latestHooks' before initialization".
 */
import type { Storage } from '../../storage/interface.js';
import type { LatestPointer } from './contract.js';
import { logger } from '../../utils/logger.js';

type LatestHook = (storage: Storage, ownerGhii: string, name: string, pointer: LatestPointer) => Promise<void>;
const latestHooks: LatestHook[] = [];

/**
 * Run `hook` after every new pointer writeLatest writes (./version-audience.ts). The EXCHANGE projection
 * registers here (services/exchange/projection.ts), so a package on sale has its listing follow each new
 * version without the publish importing the projection.
 */
export function onLatestWritten(hook: LatestHook): void {
    latestHooks.push(hook);
}

/** Run every onLatestWritten hook for a pointer written (or withdrawn, ./withdraw.ts). A hook's failure is logged. */
export async function runLatestHooks(storage: Storage, ownerGhii: string, name: string, pointer: LatestPointer): Promise<void> {
    for (const hook of latestHooks) {
        try { await hook(storage, ownerGhii, name, pointer); }
        catch (err) { logger.warn('datapackage: a hook on a new pointer failed', { owner: ownerGhii, package: name, error: String(err) }); }
    }
}
