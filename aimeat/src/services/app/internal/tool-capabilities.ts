/**
 * @file src/services/app/internal/tool-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability rows of one app's tools, taken away at once when the app closes or opens
 *   for some people only. The scan that makes the rows is services/capabilities/aggregator.ts; this part
 *   is here because only the app's own settings call it, so the two folders do not import each other.
 * @structure removeAppToolCapabilities(storage, ownerName, filename, soldBy?)
 * @usage await removeAppToolCapabilities(storage, app.ownerName, app.filename);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved from services/capabilities/aggregator.ts, with `soldBy`: the rows of the
 *     tools that are for sale stay when the app opens for some.
 */
import type { Storage } from '../../../storage/interface.js';
import { AppToolsDocSchema, appToolsKey, isToolForSale } from '../../../models/app-tool-schemas.js';
import { logger } from '../../../utils/logger.js';

/**
 * Remove the scan's rows of one app's tools, for an app that was just closed to everyone but its owner:
 * a row names the app and its tool to every caller, and the scan would first disable it and then delete
 * it, up to ten minutes later. A row the operator switched off stays, as in the scan's cleanup, and so
 * does a capability a person made over the same source. The scan makes the rows again when the app
 * opens for more people. With `soldBy`, the app opens for some: the rows of the tools that account sells
 * stay, as the scan keeps them. Never throws: the setting is already stored, and the scan removes what stayed.
 */
export async function removeAppToolCapabilities(storage: Storage, ownerName: string, filename: string, soldBy?: string): Promise<void> {
  const prefix = `app-tool:${ownerName}/${filename}:`;
  try {
    const doc = soldBy ? AppToolsDocSchema.safeParse((await storage.getMemory(soldBy, appToolsKey(filename)))?.value) : null;
    const sold = new Set(doc?.success ? doc.data.tools.filter(isToolForSale).map(t => `${prefix}${t.name}`) : []);
    for (const cap of await storage.listCapabilitiesBySourceType('app-tool')) {
      if (cap.id !== cap.source.ref || !cap.id.startsWith(prefix) || cap.operatorOverride?.disabled || sold.has(cap.id)) continue;
      await storage.deleteCapability(cap.id);
    }
  } catch (err) {
    logger.error('App tool capabilities: the rows of a closed app\'s tools were not removed; the next scans remove them', { app: `${ownerName}/${filename}`, error: String(err) });
  }
}
