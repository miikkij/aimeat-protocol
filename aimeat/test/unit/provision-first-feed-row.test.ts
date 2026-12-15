/**
 * @file test/unit/provision-first-feed-row.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account made through provisionOwner (an invitation, an identity provider sign-up, a
 *   code key, SCIM, an install set, a member account) opens with its first feed row, account_created,
 *   as an account made on the three registration routes does (services/owner/provisioning.ts;
 *   coherence C1). One row per account, and none for another account.
 * @usage cd aimeat && pnpm exec vitest run test/unit/provision-first-feed-row.test.ts
 * @version-history
 *   2026-12-15 — Initial (coherence C1).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { readAccountEvents } from '../../src/services/account/events.js';

const NODE_ID = 'aimeat-local-001-dev';

async function until(cond: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 50; i++) { if (await cond()) return true; await new Promise(r => setTimeout(r, 20)); }
  return false;
}

describe('an account provisionOwner makes', () => {
  it('opens with one account_created row in its feed', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = { ...loadConfig().config, nodeId: NODE_ID };
    const { ghii } = await provisionOwner(storage, config, { via: 'invitation', fromLoopback: true, username: 'dora', displayName: 'Dora' });
    const rows = async () => (await readAccountEvents(storage, ghii.ghii, { limit: 50 }, config)).filter(r => r.kind === 'account_created');
    expect(await until(async () => (await rows()).length > 0)).toBe(true);
    const created = await rows();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorGaii: ghii.ghii, link: '/v1/home' });
    const { ghii: other } = await provisionOwner(storage, config, { via: 'invitation', fromLoopback: true, username: 'eli', displayName: 'Eli' });
    expect(await until(async () => (await readAccountEvents(storage, other.ghii, { limit: 50 }, config)).length > 0)).toBe(true);
    expect(await rows()).toHaveLength(1);
  });
});
