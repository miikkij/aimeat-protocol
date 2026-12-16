/**
 * @file test/unit/agent-identity-checked-host.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A key-on-web identity check names the host it read the document from (Lifecycle Central
 *   decision decision-an-agent-identity-check-shows-the-host-it-was-checked-at, F-29e66c5251). Any https
 *   document that holds the agent's key marks the identity checked, whatever id the identity claims; the
 *   rule stays, so the answer and the stored entry say WHERE the key was found ("Checked at <host>"),
 *   and a reader weighs that host against the claimed id. With the real SQLite store and an injected
 *   fetch: the host is stored and survives a read, a redirect names the host the document came from,
 *   and a key published on a host unrelated to the id (a gist) still checks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-identity-checked-host.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 20).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { FetchJson } from '../../src/services/dataspace/did-resolve.js';
import { reportIdentities, verifyIdentity, listIdentities } from '../../src/services/agent/identities.js';

const NODE = 'node-ids';
const GAII = `crew#alice@${NODE}`;
const RAW_KEY = Buffer.alloc(32, 9);
const jwk = { kty: 'OKP', crv: 'Ed25519', x: RAW_KEY.toString('base64url') };
let storage: Storage;

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    await storage.createAgent({
        name: 'crew', owner: 'alice', gaii: GAII, publicKey: RAW_KEY.toString('base64'), trustScore: 50,
        morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now,
    } as never);
});

const fetchOf = (json: unknown, url?: string): FetchJson => vi.fn(async () => ({ status: 200, json, ...(url ? { url } : {}) }));

async function report(system: string, id: string, url: string): Promise<void> {
    const out = await reportIdentities({ storage }, GAII, [{ system, id, url }], 'agent');
    expect(out.ok).toBe(true);
}

describe('a key-on-web check names the host it read', () => {
    it('stores the host and answers "Checked at <host>"; a later read carries it', async () => {
        await report('a2a', 'https://keys.alice.example/card.json', 'https://keys.alice.example/card.json');
        const out = await verifyIdentity({ storage, fetchJson: fetchOf({ keys: [jwk] }) }, GAII, 'a2a', 'https://keys.alice.example/card.json');
        expect(out).toMatchObject({ ok: true, verified: true });
        if (!out.ok) return;
        expect(out.identity.verifiedHost).toBe('keys.alice.example');
        expect(out.message).toBe('Checked at keys.alice.example: the document there holds this agent\'s key.');
        const listed = await listIdentities({ storage }, GAII);
        expect(listed.ok && listed.identities[0]).toMatchObject({ status: 'verified', verifiedHost: 'keys.alice.example' });
    });

    it('a redirect names the host the document came from', async () => {
        await report('a2a', 'https://alice.example/card.json', 'https://alice.example/card.json');
        const out = await verifyIdentity({ storage, fetchJson: fetchOf({ keys: [jwk] }, 'https://cdn.example/alice/card.json') }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(out.ok && out.identity.verifiedHost).toBe('cdn.example');
    });

    it('kept: a key published on a host unrelated to the id still checks, and the answer names that host', async () => {
        await report('github', 'alice-bot', 'https://gist.example/alice/key.json');
        const out = await verifyIdentity({ storage, fetchJson: fetchOf({ jwk }) }, GAII, 'github', 'alice-bot');
        expect(out).toMatchObject({ ok: true, verified: true, identity: { status: 'verified', verifiedHost: 'gist.example' } });
    });

    it('kept: a failed check stores no host, and the answer says why', async () => {
        await report('a2a', 'https://alice.example/card.json', 'https://alice.example/card.json');
        const other = { ...jwk, x: Buffer.alloc(32, 1).toString('base64url') };
        const out = await verifyIdentity({ storage, fetchJson: fetchOf({ keys: [other] }) }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(out).toMatchObject({ ok: true, verified: false });
        if (!out.ok) return;
        expect(out.identity.verifiedHost).toBeUndefined();
        expect(out.message).toBe('The document at alice.example does not hold this agent\'s key');
    });
});
