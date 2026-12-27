/**
 * @file tools-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The key an app's tool manifest lives under, for a writer that must not use another
 *     one.
 * @structure canonicalAppToolsId · canonicalAppToolsKey
 * @usage import { canonicalAppToolsId } from '../app-record/tools-key.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from app/tools-key.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import { appToolsKey, appIdFromToolsKey } from '../../models/app-tool-schemas.js';
import { parseGAII } from '../../utils/gaii.js';
import { findAppFilename } from './app-ref.js';

/**
 * The app id a tool manifest belongs under, for an owner GHII. See THE RULE in the header.
 * An agent's namespace is never an app owner, so an id there stands as given.
 */
export async function canonicalAppToolsId(storage: Storage, ownerGaii: string, appId: string): Promise<string> {
    if (parseGAII(ownerGaii)) return appId;
    // The one rule for naming an app (services/app-record/app-ref.ts): exact filename first, then `.html`.
    const found = await findAppFilename(storage, { ownerGaii }, appId);
    return found.filename ?? appId;
}

/** The key a write to `key` belongs under. Any key that is not a tool manifest comes back as it is. */
export async function canonicalAppToolsKey(storage: Storage, ownerGaii: string, key: string): Promise<string> {
    const appId = appIdFromToolsKey(key);
    if (!appId) return key;
    const canonical = await canonicalAppToolsId(storage, ownerGaii, appId);
    return canonical === appId ? key : appToolsKey(canonical);
}
