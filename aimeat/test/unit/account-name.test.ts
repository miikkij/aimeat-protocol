/**
 * @file test/unit/account-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which name a new account may have (src/services/account-name/account-name.ts) and which one is made from an
 *   e-mail address (deriveUniqueUsername). With the protection off both are what they were; with it on a name that
 *   reads as the service is refused, the name of a deleted account stays taken without being stored, and a taken
 *   name's replacement does not tell that the name exists.
 * @usage pnpm exec vitest run test/unit/account-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 4).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { accountNameRefusal, accountNameTaken, retireAccountName } from '../../src/services/account-name/account-name.js';
import { deriveUniqueUsername } from '../../src/services/sso/external-login.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-001-names';
const ON = { protectAccountNames: true, nodeId: NODE };
const OFF = { protectAccountNames: false, nodeId: NODE };
let storage: Storage;
beforeEach(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); });
const account = (name: string) => storage.createOwner({ name, displayName: name, publicKey: 'k', roles: ['owner'], createdAt: new Date().toISOString() });

describe('a name that reads as the service', () => {
    it.each(['support-team', 'aimeat-help', 'my-aimeat', 'billing2', 'asiakaspalvelu', 'soporte-fi', 'admin-1'])('%s is refused when the names are protected, and only then', (name) => {
        expect(accountNameRefusal(ON, name)).toContain('reserved');
        expect(accountNameRefusal(OFF, name)).toBeNull();
    });
    it.each(['alice', 'badminton-bob', 'helpi-carol', 'matti-virtanen'])('%s is allowed', (name) => {
        expect(accountNameRefusal(ON, name)).toBeNull();
    });
    it('keeps the ordinary rule in both', () => {
        for (const config of [ON, OFF]) for (const bad of ['ab', 'Alice', 'system']) expect(accountNameRefusal(config, bad)).not.toBeNull();
    });
});

describe('the name of a deleted account', () => {
    it('stays taken, and nothing that is stored holds the name', async () => {
        await retireAccountName(storage, ON, 'alice');
        await retireAccountName(storage, ON, 'alice');
        expect(await accountNameTaken(storage, ON, 'alice')).toBe(true);
        expect(await accountNameTaken(storage, ON, 'alicia')).toBe(false);
        const kept = (await storage.listMemory(`system@${NODE}`)).filter(r => r.key.startsWith('names.retired.'));
        expect(kept).toHaveLength(1);
        expect((kept[0].value as { hashes: string[] }).hashes).toHaveLength(1);
        expect(JSON.stringify(kept)).not.toContain('alice');
        expect(kept[0].visibility).toBe('private');
    });
    it('is free on a node that does not protect names, which keeps nothing of it either', async () => {
        await retireAccountName(storage, OFF, 'bob');
        expect(await accountNameTaken(storage, OFF, 'bob')).toBe(false);
        expect(await accountNameTaken(storage, ON, 'bob')).toBe(false);
    });
});

describe('a name made from an e-mail address', () => {
    it('is the part before the @, with plain letters', async () => {
        expect(await deriveUniqueUsername(storage, OFF, 'matti.virtanen@example.org', '')).toBe('matti-virtanen');
        expect(await deriveUniqueUsername(storage, ON, 'bobö.ålice@example.org', '')).toBe('bobo-alice');
        expect(await deriveUniqueUsername(storage, ON, undefined, 'Åsa Sørensen')).toBe('asa-sorensen');
    });
    it('is what it was on a node that does not protect names', async () => {
        expect(await deriveUniqueUsername(storage, OFF, 'bobö.ålice@example.org', '')).toBe('bob-lice');
    });
    it('counts up when the name is taken, and on a node that protects names does not tell that it is', async () => {
        await account('matti');
        expect(await deriveUniqueUsername(storage, OFF, 'matti@example.org', '')).toBe('matti-2');
        expect(await deriveUniqueUsername(storage, ON, 'matti@example.org', '')).toMatch(/^matti-[0-9a-f]{4}$/);
    });
    it('does not give the name of a deleted account or one that reads as the service', async () => {
        await retireAccountName(storage, ON, 'carol');
        expect(await deriveUniqueUsername(storage, ON, 'carol@example.org', '')).toMatch(/^carol-[0-9a-f]{4}$/);
        expect(await deriveUniqueUsername(storage, ON, 'support@example.org', '')).toMatch(/^user/);
    });
    it('is never longer than a name may be', async () => {
        const long = 'x'.repeat(80);
        await account('x'.repeat(60));
        const name = await deriveUniqueUsername(storage, ON, `${long}@example.org`, '');
        expect(accountNameRefusal(ON, name)).toBeNull();
    });
});
