/**
 * @file test/unit/prover-ft2d-contract-end-buyer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller ends a contract by naming the buyer as the list of consumers shows them, whichever
 *   identity of the buyer accepted it: the person, their agent or their outside app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-ft2d-contract-end-buyer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord } from '../../src/storage/interface.js';
import { acceptContract } from '../../src/services/exchange/accept.js';
import { endContractAsSeller } from '../../src/services/exchange/contract-end.js';
import { sellerContracts } from '../../src/services/exchange/offering-stats.js';
import { resolveIdentity } from '../../src/utils/gaii.js';
import { twoProviders } from './erasure-test-kit.js';

const { storageOf } = twoProviders(['sqlite']);
const NODE = 'aimeat-local-001-dev';
const config = { nodeId: NODE, baseUrl: 'https://node.test', marketplaceFeeMode: 'burn', pacingTollDefault: 0, commerceFeePercent: 0, burnRate: 0 } as unknown as AimeatConfig;
const at = new Date(Date.now() - 1000).toISOString();

describe('the buyer named as the list of consumers shows them', () => {
  for (const [who, sub, roles] of [
    ['a person', 'bob', ['owner']],
    ['an agent', `helper#bob@${NODE}`, ['agent']],
    ['an outside app', `eco:drum-news#bob@${NODE}`, ['ecosystem']],
  ] as const) {
    it(`${who}: the seller ends the contract`, async () => {
      const storage = storageOf('sqlite');
      for (const name of ['alice', 'bob']) {
        if (await storage.getOwner(name)) continue;
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
      }
      const ext = `alice/rain-${roles[0]}`;
      // Paced, so an agent needs no daily limit to accept it.
      await storage.createExtension({
        name: ext, version: '1.0.0', description: 'rain', author: 'alice', status: 'active', requiredApis: [],
        actions: [{ id: 'run', method: 'POST', path: '/run', script: 's', commercial: { payMorsels: 2 } }],
        config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: 'alice', installedAt: at,
      } as unknown as ExtensionRecord);
      const accepted = await acceptContract({ storage, config }, {
        consumerGaii: resolveIdentity({ sub, owner: 'bob', roles: [...roles] }, NODE), owner: 'bob', ext, action: 'run', capUnits: null, appId: null, planId: null,
      } as never);
      expect(accepted).toMatchObject({ ok: true });

      const row = (await sellerContracts(storage, `alice@${NODE}`, { limit: 50, offset: 0 } as never)).consumers.find(c => c.ext === ext)!;
      const out = await endContractAsSeller({ storage, config }, { owner: 'alice', consumer: row.consumerGaii, ext: row.ext, action: row.action });
      expect(out).toMatchObject({ ok: true, entitlement: { state: 'revoked' } });
    });
  }
});
