/**
 * @file test/unit/hidden-app-owner-settings-off.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With every moderation setting at its default (off), the owner of an app an operator hid
 *   keeps what a node gave them before consumer accounts: the owner forks it, makes a preview link for its
 *   draft and signs in to it, a grant given before the hide runs to its end, its tools stay listed, and nobody
 *   else forks it. With moderation.hide_closed_content on, each of these answers no.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hidden-app-owner-settings-off.test.ts
 * @version-history
 *   2026-12-27 — Initial (consumer accounts phase 5).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initDraftTokenKeys } from '../../src/services/app/draft-token.js';
import { forkSourceFor } from '../../src/services/app/fork-gate.js';
import { mintDraftPreview } from '../../src/services/app/draft-preview.js';
import { appAccessGranted, generateAppAccessToken } from '../../src/services/app/access-token.js';
import { appRecordForAuthorize } from '../../src/services/app-address/origin-target.js';
import { offeringShown } from '../../src/services/exchange/shown.js';
import type { Offering } from '../../src/services/exchange/market.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE_ID = 'node-test';
const ALICE = `alice@${NODE_ID}`;
const FILE = 'notes.html';
const data = Buffer.from('<p>notes</p>');
const manifest = { name: 'Notes', description: 'd', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] };

let storage: Storage;
let config: AimeatConfig;
let grant = '';

beforeAll(async () => {
    setThisNodeId(NODE_ID);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const node = getNodeCryptoKeys();
    initDraftTokenKeys(node.privateKey, node.publicKey);
    const row = { ownerGaii: ALICE, ownerName: 'alice', filename: FILE, manifest, mimeType: 'text/html', size: data.length, data };
    await storage.createApp({ ...row, versionNumber: 1, createdAt: new Date().toISOString() } as never);
    await storage.saveAppDraft({ ...row, updatedAt: new Date().toISOString() } as never);
    grant = await generateAppAccessToken({ sub: ALICE, filename: FILE });
    expect(await storage.setAppOperatorHidden(ALICE, FILE, true, { by: 'operator' })).toBe(true);
});

afterAll(() => { setWithheldState([], [], [], false); setThisNodeId(null); });

const listing = {
    providerOwner: 'alice', providerGhii: ALICE, kind: 'app-tool', ext: FILE, state: 'listed',
    surface: { kind: 'app-tool', ownerName: 'alice', appId: FILE },
} as unknown as Offering;
const signsIn = async () => !!(await appRecordForAuthorize(config, storage, `alice/${FILE}`, `${config.baseUrl}/v1/apps/alice/${FILE}`));
const grantOpens = () => appAccessGranted(grant, 'alice', FILE, { operatorHidden: true });

const forkAs = (name: string) => forkSourceFor(storage, config,
    { owner: name, gaii: `${name}@${NODE_ID}`, auth: { sub: `${name}@${NODE_ID}`, owner: name, roles: ['owner'], scopes: [] } as never },
    { owner: 'alice', filename: FILE });

describe('an app an operator hid, on a node with the moderation settings off', () => {
    it('is forked by its owner', async () => {
        const gate = await forkAs('alice');
        expect(gate.ok ? 'forked' : gate.refusal.gate).toBe('forked');
    });

    it('has a preview link for its draft, made by its owner', async () => {
        const out = await mintDraftPreview(storage, config, { owner: 'alice', ownerGhii: ALICE, filename: FILE });
        expect('refusal' in out ? out.refusal.code : 'link').toBe('link');
    });

    it('takes a sign-in, a grant given before the hide, and keeps its tools listed', async () => {
        expect([await signsIn(), await grantOpens(), await offeringShown(storage, listing)]).toEqual([true, true, true]);
    });

    it('is not forked by anybody else', async () => {
        const gate = await forkAs('bob');
        expect(gate.ok ? 'forked' : gate.refusal.gate).toBe('hidden');
    });
});

describe('the same app with moderation.hide_closed_content on', () => {
    beforeAll(() => { setWithheldState([], []); });

    it('is not forked by its owner, and its draft opens from no link', async () => {
        const gate = await forkAs('alice');
        expect(gate.ok ? 'forked' : gate.refusal.gate).toBe('hidden-from-owner');
        const out = await mintDraftPreview(storage, config, { owner: 'alice', ownerGhii: ALICE, filename: FILE });
        expect('refusal' in out ? out.refusal.code : 'link').toBe('APP_HIDDEN');
    });

    it('takes no sign-in and no grant given before the hide, and its tools are not listed', async () => {
        expect([await signsIn(), await grantOpens(), await offeringShown(storage, listing)]).toEqual([false, false, false]);
    });
});
