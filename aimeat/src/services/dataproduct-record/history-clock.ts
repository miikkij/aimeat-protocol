/**
 * @file src/services/dataproduct-record/history-clock.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a data product with a history runs: the time zone its days are counted in, and the
 *   daily run it gets when its definition names no clock of its own. Apart from history.ts, because the
 *   freshness read (../datapackage/freshness-read.ts) judges the product by the same clock and needs
 *   nothing else of the history.
 * @structure zoneOf · dailyCron
 * @usage const cron = dailyCron(def.name); const zone = await zoneOf({ storage }, ownerGhii, def);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { displayPrefsFor, nodeTimeZone } from '../display-prefs.js';
import type { DataProductDefinition } from './definition.js';

/** The time zone a product's days are counted in: its schedule's, else its owner's, else the node's. */
export async function zoneOf(deps: { storage: Storage }, ownerGhii: string, def: Pick<DataProductDefinition, 'schedule'>): Promise<string> {
    return def.schedule?.timezone ?? (await displayPrefsFor(deps.storage, ownerGhii)).timezone ?? nodeTimeZone();
}

/**
 * The clock a product with a history gets when its own schedule is none, or runs on a source change: once
 * a day before midnight, so a day with no change has its state too. The minute comes from the name, so
 * the products of a node do not all run at once.
 */
export function dailyCron(name: string): string {
    let n = 0;
    for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) % 30;
    return `${20 + n} 23 * * *`;
}
