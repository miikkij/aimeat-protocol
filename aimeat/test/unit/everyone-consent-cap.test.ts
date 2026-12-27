/**
 * @file test/unit/everyone-consent-cap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on 04c00f294: the label cap a consent to everyone is held to
 *   (services/consent/everyone-cap.ts) refuses the knowledge package Federation switch, which grants
 *   `packages/<id>/*` to `*` (public/views/profile/knowledge-tab.js toggleFederation), although a
 *   consent to everyone never opens a packages/ record (services/consent/consent.ts consentToEveryoneKeptOut).
 * @usage cd aimeat && pnpm exec vitest run test/unit/everyone-consent-cap.test.ts
 * @version-history
 *   2026-12-25 — The person who gives the consent has an account; no case changed.
 *   2026-12-14 — Kept as the regression test of the fix; a consent to every node (domain:*) is held
 *     to the cap as a consent to everyone is.
 *   2026-12-14 — Initial (change-prover).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { grantConsent } from '../../src/services/consent/write.js';
import { checkConsentForRead } from '../../src/services/consent/consent.js';
import { DEFAULT_LABELS, DEFAULT_LABEL_CAPS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { standingAccount } from '../helpers/standing-account.js';

const N = 'prover-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AT = '2026-12-14T00:00:00.000Z';
const owner = { ownerGaii: ALICE, scopes: [] as string[], roles: ['owner'] };

async function put(storage: SqliteStorage, key: string, visibility: string): Promise<void> {
    await storage.setMemory({
        key, ownerGaii: ALICE, value: { text: key }, visibility, tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    } as never);
}

/** A node that took the default label caps (a new node does from its first start). */
async function capsOnNode(storage: SqliteStorage): Promise<void> {
    const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, maxAudience: DEFAULT_LABEL_CAPS[l.id] ?? null }));
    await storage.setMemory({
        key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels }, history: [], proposal: null },
        visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    } as never);
}

describe('a consent to everyone and the label cap (04c00f294)', () => {
    let storage: SqliteStorage;
    const on = { nodeId: N, baseUrl: 'http://localhost', classificationMode: 'all' } as unknown as AimeatConfig;
    const off = { nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off' } as unknown as AimeatConfig;
    const federate = (id: string) => ({ recipient: '*', dataPattern: `packages/${id}/*`, purpose: 'knowledge_sharing', scope: 'federation' as const });

    beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); await capsOnNode(storage); });
    afterEach(() => { storage.close(); });

    it('the Federation switch on a listed package with one private entry is granted, as before', async () => {
        await put(storage, 'packages/kp1/manifest', 'public');
        await put(storage, 'packages/kp1/intro', 'public');
        await put(storage, 'packages/kp1/draft', 'private');
        const g = await grantConsent({ storage, config: on }, owner, federate('kp1'));
        expect(g.ok ? 'granted' : `${g.status} ${g.code} ${g.message}`).toBe('granted');
    });

    it('USE KEPT: the granted switch opens no private entry to another reader', async () => {
        await put(storage, 'packages/kp2/manifest', 'public');
        await put(storage, 'packages/kp2/draft', 'private');
        const g = await grantConsent({ storage, config: off }, owner, federate('kp2'));
        expect(g.ok ? 'granted' : `${g.status} ${g.code}`).toBe('granted');
        const read = await checkConsentForRead(storage, 'packages/kp2/draft', ALICE, BOB, 'private');
        expect(read.allowed).toBe(false);
    });

    it('a consent to every node (domain:*) on a record capped below everyone is refused and stores nothing', async () => {
        await put(storage, 'notes.secret', 'private');
        const g = await grantConsent({ storage, config: on }, owner, { recipient: 'domain:*', dataPattern: 'notes.secret', purpose: 'sharing', scope: 'local' as const });
        expect(g.ok ? 'granted' : `${g.status} ${g.code}`).toBe('409 LABEL_CAPS_AUDIENCE');
        const read = await checkConsentForRead(storage, 'notes.secret', ALICE, BOB, 'private');
        expect(read.allowed).toBe(false);
    });

    it('USE KEPT: a consent to every node on a public record is granted', async () => {
        await put(storage, 'notes.open', 'public');
        const g = await grantConsent({ storage, config: on }, owner, { recipient: 'domain:*', dataPattern: 'notes.open', purpose: 'sharing', scope: 'local' as const });
        expect(g.ok ? 'granted' : `${g.status} ${g.code}`).toBe('granted');
    });
});
