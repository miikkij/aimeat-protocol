/**
 * @file relay-claim-default-follows-the-release.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node-wide relay-claim setting has one value, `required`.
 *
 *   `optional` was the default before RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN and was removed in
 *   RELAY_CLAIM_OPTIONAL_REMOVED_IN (services/federation/relay-claim-policy.ts). This holds that the default
 *   loadConfig() gives is `required`, that `optional` is refused in the config schema and on one
 *   peer, that a node which still has `optional` in its environment starts and runs with `required`,
 *   and that the operator reads in the setting's description when `optional` was removed.
 * @structure the default · an explicit optional · the description
 * @usage pnpm exec vitest run test/unit/relay-claim-default-follows-the-release.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The source no longer asks the node's version, so neither does this file.
 *   v1.0.0 — 2026-09-26 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import {
    RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN, RELAY_CLAIM_OPTIONAL_REMOVED_IN, parsePeerRelayClaim,
} from '../../src/services/federation/relay-claim-policy.js';

const ENV = 'AIMEAT_FEDERATION_RELAY_CLAIM';
/** A config file that is not there, so no aimeat.ini or aimeat.config.json in the cwd is read. */
const NO_FILE = join(tmpdir(), `aimeat-no-config-${process.pid}.ini`);
const field = CONFIG_FIELDS.find(f => f.key === 'federationRelayClaim');

/** The node-wide setting loadConfig() gives with this value in the environment. */
function nodeSetting(value: string | undefined): string {
    if (value === undefined) delete process.env[ENV];
    else process.env[ENV] = value;
    return loadConfig({ configPath: NO_FILE }).config.federationRelayClaim;
}

describe('federation.relay_claim', () => {
    let saved: string | undefined;
    beforeEach(() => { saved = process.env[ENV]; });
    afterEach(() => {
        if (saved === undefined) delete process.env[ENV];
        else process.env[ENV] = saved;
    });

    it('defaults to required', () => {
        expect(nodeSetting(undefined)).toBe('required');
    });

    it('starts with optional in the environment and runs with required', () => {
        expect(nodeSetting('optional')).toBe('required');
        // The start check asks the row's fixed set, so the value itself stops no start.
        expect(field?.choices).toContain('optional');
    });

    it('refuses optional as a stored setting and on one peer', () => {
        expect(field?.validate('optional')).toBe(false);
        expect(field?.validate('required')).toBe(true);
        expect(parsePeerRelayClaim('optional').ok).toBe(false);
    });

    it('says in the description when optional was removed', () => {
        expect(RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN).toBe('3.20.0');
        expect(RELAY_CLAIM_OPTIONAL_REMOVED_IN).toBe('4.0.0');
        expect(field?.description).toContain(RELAY_CLAIM_OPTIONAL_REMOVED_IN);
    });
});
