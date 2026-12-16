/**
 * @file test/unit/member-act-use-from-own-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a forwarded call came from, per provider (federation phase A.4,
 *   member-act/use-from.ts): a member account's forwarded call of its OWN app tool is free (the metered
 *   gate answers free_owner, services/metered/access.ts) and is no use "by others". It must not be
 *   noted for the provider's view, and nothing may be written under a bare account name, which is no
 *   account's identity (use-from.ts: "under the provider's own account"). Real in-memory SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-use-from-own-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run of federation phase A.4).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall } from '../../src/services/metered/access.js';
import { resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { withMemberMoney } from '../../src/services/federation/member-act/money.js';
import { recordUsesFrom } from '../../src/services/federation/member-act/use-from.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'aimeat-unit-visit-002';
const HOME = 'aimeat-unit-home-002';
const ACCOUNT = 'fx-carol';
/** The relay agent a forwarded call of the member account runs as. */
const RELAY = `relay-claude#${ACCOUNT}@${NODE}`;
const config = {
  nodeId: NODE, burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000,
  commerceFeePercent: 0,
} as unknown as AimeatConfig;

let storage: Storage;
beforeEach(() => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  resetUsageBuffer();
});

describe('a forwarded call of the member account\'s own app tool', () => {
  it('is not noted as a use from another server, and writes nothing under a bare account name', async () => {
    const ran = await withMemberMoney({ relayGaii: RELAY, home: HOME, requestId: 'own-1', room: null }, async () => authoriseMeteredCall({
      config, storage, caller: RELAY, session: { roles: ['agent'], scopes: [] },
      // The same product metered-invoke.ts asks about: the app's owner by name.
      product: { ext: `apptool:${ACCOUNT}/a.html`, action: 'own', label: 'a.html/own', providerOwner: ACCOUNT },
    }));
    expect(ran.result.kind).toBe('free_owner');
    // What act.ts does with the collector's uses after the call.
    await recordUsesFrom(storage, HOME, [], ran.uses);
    const month = new Date().toISOString().slice(0, 7);
    const underBareName = await storage.getMemory(ACCOUNT, `federation.work.from.${month}`);
    expect(underBareName).toBeNull();
    expect(ran.uses).toEqual([]);
  });
});
