/**
 * @file test/unit/secret-host-ask-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The setting "Ask me before my secret is sent to a new address for the first time" when
 *   the store cannot be read (services/secret/host-ask-setting.ts), on a node whose default is not to
 *   ask: the send asks, and the setting is not shown as something the owner may not have chosen.
 * @usage cd aimeat && pnpm exec vitest run test/unit/secret-host-ask-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { readSecretHostAsk, secretHostAskKey, secretHostAskOn, writeSecretHostAsk } from '../../src/services/secret/host-ask-setting.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const ALICE = 'alice@test-node';
const quietNode = { nodeId: 'test-node', secretHostAskDefault: false } as AimeatConfig;

const unread = { getMemory: async () => { throw new Error('getMemory failed'); } } as unknown as Storage;

describe('the question before a secret goes to a new address', () => {
    it('is asked when the owner\'s choice cannot be read, though the node\'s default is not to ask', async () => {
        expect(await secretHostAskOn(unread, quietNode, ALICE)).toBe(true);
    });

    it('is not shown as the node\'s default when the choice cannot be read', async () => {
        await expect(readSecretHostAsk(unread, quietNode, ALICE)).rejects.toThrow('getMemory failed');
    });

    it('follows the node\'s default for an owner who never chose, and the owner\'s choice after it', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        expect(await secretHostAskOn(storage, quietNode, ALICE)).toBe(false);
        expect(await readSecretHostAsk(storage, quietNode, ALICE)).toMatchObject({ on: false, defaulted: true });
        await writeSecretHostAsk({ storage, config: quietNode }, ALICE, true, ALICE);
        expect((await storage.getMemory(ALICE, secretHostAskKey('alice')))?.value).toMatchObject({ on: true });
        expect(await secretHostAskOn(storage, quietNode, ALICE)).toBe(true);
    });

    // An error after the write would leave the owner's "Allow" as an open request, which they could then
    // decline while the setting stays changed.
    it('answers what it stored without a read after the write', async () => {
        const real = new SqliteStorage(':memory:') as unknown as Storage;
        let written = false;
        const failsAfterWrite = {
            getMemory: async (...a: Parameters<Storage['getMemory']>) => {
                if (written) throw new Error('getMemory failed');
                return real.getMemory(...a);
            },
            setMemory: async (...a: Parameters<Storage['setMemory']>) => { await real.setMemory(...a); written = true; },
        } as unknown as Storage;
        const out = await writeSecretHostAsk({ storage: failsAfterWrite, config: quietNode }, ALICE, true, ALICE);
        expect(out).toEqual(await readSecretHostAsk(real, quietNode, ALICE));
        expect(out).toMatchObject({ on: true, defaulted: false, node_default: false, set_by: ALICE });
    });
});
