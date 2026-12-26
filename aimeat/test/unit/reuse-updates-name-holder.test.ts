/**
 * @file test/unit/reuse-updates-name-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A receipt of reused material names its maker by the account name (`pkg:bob/prices`).
 *   After bob's account was erased and a new person registered the name and published a package of the
 *   same name, the daily round read the stranger's package as a new version of the material in use, and
 *   an update fetched it (security review portion 70, coherence C2). The receipt now asks whether the
 *   name is held by the same account since the receipt was written (services/account/instance.ts
 *   nameHeldSince), as package sales and skill links do.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-updates-name-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, coherence C2).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { listReceipts } from '../../src/services/reuse/receipts.js';
import { shareWorks } from '../../src/services/reuse/share.js';
import { takeMaterial } from '../../src/services/reuse/take.js';
import { runNewVersions, updateMaterial } from '../../src/services/reuse/updates.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const N = 'reuse-name-holder';
const made = '2026-12-01T12:00:00.000Z';
const ALICE = `alice@${N}`;

async function makeWorld() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const deps = { storage, config: { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: [] } };
    const register = async (name: string, at = made) => {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    };
    for (const name of ['alice', 'bob']) await register(name);
    const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
    const publish = (title: string) => shareWorks(deps, person('bob'), { name: 'prices', license: 'CC-BY-4.0', visibility: 'public', works: [{ title, text: `The text of ${title}` }] });
    return { storage, deps, person, register, publish };
}

describe('a receipt whose maker\'s name has a new holder', () => {
    let w: Awaited<ReturnType<typeof makeWorld>>;
    beforeEach(async () => { w = await makeWorld(); });
    afterEach(() => { w.storage.close(); });

    const takeIt = async () => {
        const out = await takeMaterial(w.deps, w.person('alice'), { id: 'pkg:bob/prices', purpose: 'City newsletter' });
        if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
        return out.data.receipt;
    };
    const notices = async () => (await w.storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => (r.value as { type: string }).type).filter(t => t.startsWith('reuse_'));

    it('the new holder\'s package of the same name is no new version of the material in use', async () => {
        expect(await w.publish('Harbour rents 2025')).toMatchObject({ ok: true });
        const receipt = await takeIt();
        // bob's account is erased; a new person registers the name later and publishes "prices" again.
        await w.storage.deleteOwner('bob');
        await w.storage.deleteGHII(`bob@${N}`);
        await w.register('bob', new Date(Date.now() + 1000).toISOString());
        expect(await w.publish('Something else entirely')).toMatchObject({ ok: true });

        expect(await updateMaterial(w.deps, w.person('alice'), { receipt: receipt.id })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
        await runNewVersions(w.deps, new Date(Date.now() + 86_400_000));
        expect(await notices()).not.toContain('reuse_new_version');
        // The receipt keeps what was taken, and names no newer version.
        const [after] = await listReceipts(w.storage, ALICE);
        expect(after).toMatchObject({ id: receipt.id, material: { version: receipt.material.version } });
        expect(after!.newer).toBeUndefined();
    });

    it('a new version from the same maker is still a new version', async () => {
        expect(await w.publish('Harbour rents 2025')).toMatchObject({ ok: true });
        const receipt = await takeIt();
        expect(await w.publish('Harbour rents 2026')).toMatchObject({ ok: true });
        await runNewVersions(w.deps, new Date(Date.now() + 86_400_000));
        expect(await notices()).toContain('reuse_new_version');
        const got = await updateMaterial(w.deps, w.person('alice'), { receipt: receipt.id });
        expect(got).toMatchObject({ ok: true, data: { changed: true } });
    });
});
