/**
 * @file src/services/config/out-of-range.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings in use with a value outside the range their row states, when the value came
 *   from Consul or from a row stored in this node's database. The start and Consul's first read take
 *   such a value by the row's own check, which often asks the lower bound only, and the node runs on it:
 *   a value stored by an earlier version keeps working. Nothing here blocks or changes it. The Security
 *   page and aimeat_admin_security_overview show the list, so an operator sees what the node runs on.
 *
 *   A range is a limit (the Config page refuses a larger value) or a recommendation (it accepts one):
 *   rangeKindOf. Both are listed with their kind, and only a value outside a limit makes the page's
 *   state `watch`. A secret setting is never listed. A setting that waits for a restart is judged at
 *   the next start, because the running value is not the stored one.
 * @structure SettingOutOfRange · settingsOutOfRange(config)
 * @usage const items = settingsOutOfRange(config);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.3; Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../config.js';
import { CONFIG_FIELDS, readConfigField } from './schema.js';
import { rangeKindOf, withinStatedRange } from './schema-validators.js';
import { provenanceOf } from './provenance.js';
import { isSecretField } from './sealing.js';

export interface SettingOutOfRange {
    path: string;
    value: number;
    range: string;
    /** `limit`: the Config page refuses this value. `recommended`: it accepts it. */
    range_kind: 'limit' | 'recommended';
    /** Where the value came from. */
    source: 'consul' | 'database';
}

/** The settings running on a value from Consul or the database outside their stated range, limits first. */
export function settingsOutOfRange(config: AimeatConfig): SettingOutOfRange[] {
    const provenance = provenanceOf(config);
    if (!provenance) return [];
    const found: SettingOutOfRange[] = [];
    for (const field of CONFIG_FIELDS) {
        const kind = rangeKindOf(field);
        const source = provenance.getSource(field.dotPath);
        if (!kind || !field.range || isSecretField(field) || (source !== 'consul' && source !== 'database')) continue;
        if (provenance.awaitsRestart(field.dotPath)) continue;
        const value = readConfigField(config, field);
        if (typeof value !== 'number' || withinStatedRange(field, value)) continue;
        found.push({ path: field.dotPath, value, range: field.range, range_kind: kind, source });
    }
    return found.sort((a, b) => a.range_kind.localeCompare(b.range_kind) || a.path.localeCompare(b.path));
}
