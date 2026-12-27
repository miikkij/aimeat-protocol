/**
 * @file src/services/feature-switch/switch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one answer to "has the operator turned this feature off?", read from the running
 *   config on every use.
 *
 *   The switches used to be asked in the route table only, once, when the node started. REST answered
 *   503 while an MCP tool, an upload address, a schedule or a workflow step went on with the same
 *   feature, and a switch turned off on the Config page did nothing until a restart. The services that
 *   run, install and activate now ask here, so every path that reaches them gets the same answer, and
 *   server-bootstrap/flagged-mount.ts builds its 503 from the same table.
 *
 *   WHAT STAYS while a feature is off. The extensions the node ships run (./shipped.ts), and an
 *   installed cortex library is still served, because apps load it. The services still read, switch off
 *   and remove what is installed, give money back, finish a purchase that is paid and stop a renewal: a
 *   switch stops new work, and it takes nothing from the person who has something here. The addresses
 *   that go on answering for this are in server-bootstrap/switched-routes.ts.
 *
 *   A folder of its own because services/extension, cortex, packages and component all ask, and this
 *   file imports none of them.
 * @structure FEATURE_SWITCHES · SwitchedFeature · FeatureRefusal · featureDisabledText(f) ·
 *   featureOff(config, feature) · componentTypeOff(config, types)
 * @usage
 *   const off = featureOff(config, 'cortex');
 *   if (off) return refusal(off.status, off.code, off.message, off.details);
 * @version-history
 *   2026-12-27 — The description names what can be ended while a feature is off. No code change.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U8, F-869a10c7e8 and F-1effbe60ec).
 */
import type { AimeatConfig } from '../../config.js';

/**
 * Each switched feature: the config field, the setting's name and the feature in words, both of which
 * the refusal says.
 */
export const FEATURE_SWITCHES = {
    extensions: { key: 'extensionsEnabled', setting: 'AIMEAT_EXTENSIONS_ENABLED', feature: 'node extensions' },
    cortex: { key: 'cortexEnabled', setting: 'AIMEAT_CORTEX_ENABLED', feature: 'cortex extensions' },
    packages: { key: 'packagesEnabled', setting: 'AIMEAT_PACKAGES_ENABLED', feature: 'packages' },
    portfolio: { key: 'portfolioEnabled', setting: 'AIMEAT_PORTFOLIO', feature: 'portfolios' },
    personalNodes: { key: 'personalNodesEnabled', setting: 'AIMEAT_PERSONAL_NODES_ENABLED', feature: 'personal nodes' },
    connectTunnel: { key: 'connectTunnelEnabled', setting: 'AIMEAT_CONNECT_TUNNEL_ENABLED', feature: 'the connector tunnel' },
    realtime: { key: 'realtimeEnabled', setting: 'AIMEAT_REALTIME_ENABLED', feature: 'realtime rooms' },
} as const satisfies Record<string, { key: keyof AimeatConfig; setting: string; feature: string }>;

export type SwitchedFeature = keyof typeof FEATURE_SWITCHES;

/** The refusal in the shape the services answer with (`{ ok: false, status, code, message, details }`). */
export interface FeatureRefusal {
    ok: false;
    status: 503;
    code: 'FEATURE_DISABLED';
    message: string;
    details: { setting: string; feature: string };
}

/** The sentence a caller reads: what is off, who turned it off, which setting, and what to do. */
export function featureDisabledText(f: { setting: string; feature: string }): string {
    return `This node does not offer ${f.feature}: its operator has turned it off (${f.setting}). `
        + 'Ask the operator to turn it on, or use a node that offers it.';
}

/**
 * The refusal while the operator has the feature off, or null. Only `false` is off: a config object
 * built without the field (a test, a caller that names the fields it needs) has not turned it off.
 */
export function featureOff(config: Partial<AimeatConfig>, feature: SwitchedFeature): FeatureRefusal | null {
    const { key, setting, feature: words } = FEATURE_SWITCHES[feature];
    if (config[key] !== false) return null;
    return { ok: false, status: 503, code: 'FEATURE_DISABLED', message: featureDisabledText({ setting, feature: words }), details: { setting, feature: words } };
}

/**
 * The refusal for a package whose parts include one of a switched-off feature, or null: a package that
 * holds an extension or a cortex library installs it, so it waits for that switch too.
 */
export function componentTypeOff(config: Partial<AimeatConfig>, types: Iterable<string>): FeatureRefusal | null {
    for (const type of types) {
        const off = type === 'extension' ? featureOff(config, 'extensions') : type === 'cortex' ? featureOff(config, 'cortex') : null;
        if (off) return off;
    }
    return null;
}
