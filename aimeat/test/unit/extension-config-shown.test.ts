/**
 * @file test/unit/extension-config-shown.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config of an extension as a caller outside the installing account reads it
 *   (services/extension/config-shown.ts publicConfig):
 *   - a value the manifest declares is shown, and a value the owner set is not;
 *   - a field the owner set shows the value of the kept version when that one is the manifest's own;
 *   - a secret, a host field, the email policy and the marks of what the owner set are left out;
 *   - a record from before the marks is compared with the kept version.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-config-shown.test.ts
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import { describe, it, expect } from 'vitest';
import { publicConfig } from '../../src/services/extension/config-shown.js';
import { markOwnerSet, OWNER_SET_KEY } from '../../src/services/extension/owner-config.js';
import { SECRET_KEYS_FIELD } from '../../src/services/extension-record/secrets.js';
import { NETWORK_HOST_FIELDS_KEY } from '../../src/services/extension-record/network-hosts.js';

describe('publicConfig: what a stranger reads', () => {
    it('shows what the manifest declares and nothing the owner set', () => {
        const shown = publicConfig(markOwnerSet({ GREETING: 'Moi', LIMIT: 5 }, ['GREETING']), [], { GREETING: 'Hello', LIMIT: 5 });
        expect(shown).toEqual({ GREETING: 'Hello', LIMIT: 5 });
    });

    it('leaves the field out when no kept version holds the manifest\'s value', () => {
        const set = markOwnerSet({ GREETING: 'Moi', LIMIT: 5 }, ['GREETING']);
        expect(publicConfig(set, [])).toEqual({ LIMIT: 5 });
        expect(publicConfig(set, [], set)).toEqual({ LIMIT: 5 });
    });

    it('leaves out a secret, a host field, the email policy and the marks', () => {
        const shown = publicConfig({
            PLAIN: 'x', KEY: 'v2:ciphertext', HOST: 'a.example', emailPolicy: 'owner-only', [OWNER_SET_KEY]: [],
            [SECRET_KEYS_FIELD]: ['KEY'], [NETWORK_HOST_FIELDS_KEY]: [{ field: 'HOST', required: true }],
        }, ['KEY']);
        expect(shown.PLAIN).toBe('x');
        for (const left of ['KEY', 'HOST', 'emailPolicy', OWNER_SET_KEY]) expect(left in shown, left).toBe(false);
        expect(JSON.stringify(shown)).not.toContain('ciphertext');
        expect(JSON.stringify(shown)).not.toContain('a.example');
    });

    it('compares a record without the mark with the kept version', () => {
        expect(publicConfig({ GREETING: 'Moi', LIMIT: 5 }, [], { GREETING: 'Hello', LIMIT: 5 })).toEqual({ GREETING: 'Hello', LIMIT: 5 });
    });
});
