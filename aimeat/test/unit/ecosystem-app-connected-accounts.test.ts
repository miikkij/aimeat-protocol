/**
 * @file test/unit/ecosystem-app-connected-accounts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner sees and ends an account their ecosystem app connected, on the list of the
 *   accounts their agents connected (services/connections/access.ts). Another owner's list does not
 *   show it. Real SQLite storage; no request leaves the machine.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-app-connected-accounts.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-bc7674505e).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { listAgentsConnections, requireAgentsConnection } from '../../src/services/connections/access.js';

const NODE = 'node-1';

describe('the accounts an ecosystem app connected', () => {
  it('are on the owner\'s list and can be ended there, and only by that owner', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    const geai = `eco:desk#alice@${NODE}`;
    await storage.createEcosystemApp({
      geai, app: 'desk', owner: 'alice', ownerGhii: `alice@${NODE}`, publicKey: 'k', scopes: [], dataAreas: [],
      status: 'active', createdAt: now, updatedAt: now, lastSeen: now,
    } as never);
    for (const [id, principal] of [['c-app', geai], ['c-own', `alice@${NODE}`]]) {
      await storage.createConnection({
        id, principal, mode: 'personal', provider: 'fake', instance: null, accountLabel: id, externalId: id,
        credential: 'iv:tag:ct', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null,
        lastError: null, providerClientId: null, createdAt: now, updatedAt: now,
      } as never);
    }
    expect((await listAgentsConnections(storage, 'alice')).map(c => [c.id, c.agent, c.principal])).toEqual([['c-app', 'desk', geai]]);
    expect(await listAgentsConnections(storage, 'bob')).toEqual([]);
    expect((await requireAgentsConnection(storage, 'alice', 'c-app'))?.id).toBe('c-app');
    expect(await requireAgentsConnection(storage, 'bob', 'c-app')).toBeNull();
    // The owner's own account ends on the ordinary route.
    expect(await requireAgentsConnection(storage, 'alice', 'c-own')).toBeNull();
  });
});
