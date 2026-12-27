/**
 * @file test/unit/prover-mg2-save-refusal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A value the Config page does not save (a row's `writeRefusalFor`) is not taken by the other
 *   ways that write a setting: the Consul import, on a node that stores settings and on one that does
 *   not, and `aimeat config import`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg2-save-refusal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { classifyValues } from '../../src/cli/config-import.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import type { ConsulConfigService } from '../../src/services/config/consul-config.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

const PATH = 'dataspace.trusted_issuers';
const GOOD = 'ds1=did:web:issuer.example';
const BAD = 'ds1=https://issuer.example';
let node: AdminNode;
const consul: ConsulConfigService = {
  loadAll: async () => ({ [PATH]: BAD }), startWatching: () => {}, stopWatching: () => {}, set: async () => {}, health: async () => true,
};
beforeAll(async () => {
  node = await startAdminNode('mg2-save', (config, storage) => [adminConfigRouter(config, storage, new ConfigProvenance(), consul)]);
}, 60_000);
afterAll(async () => { await node.stop(); });
beforeEach(() => { node.config.dataspaceTrustedIssuers = GOOD; });

describe('a value the Config page does not save', () => {
  it('is not saved by the Config page', async () => {
    const r = await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path: PATH, value: BAD }] });
    expect(JSON.stringify(r.body)).toContain('not issuers');
    expect(node.config.dataspaceTrustedIssuers).toBe(GOOD);
  });
  it('is held back by the Consul import on a node that stores settings', async () => {
    const r = await node.call('POST', '/v1/admin/consul/import', node.opToken);
    expect(r.body.data.imported).toBe(0);
    expect(JSON.stringify(r.body.data)).toContain('not issuers');
    expect(node.config.dataspaceTrustedIssuers).toBe(GOOD);
  });
  it('is held back by the Consul import on a node that stores no settings', async () => {
    const store = node.storage as unknown as { supportsConfigPersistence?: () => boolean };
    store.supportsConfigPersistence = () => false;
    try {
      const r = await node.call('POST', '/v1/admin/consul/import', node.opToken);
      expect(r.body.data.imported).toBe(0);
      expect(node.config.dataspaceTrustedIssuers).toBe(GOOD);
    } finally { delete store.supportsConfigPersistence; }
  });
  it('is not stored by aimeat config import', () => {
    expect(classifyValues({ [PATH]: GOOD }, node.config).mutable).toEqual([PATH]);
    expect(classifyValues({ [PATH]: BAD }, node.config).mutable).toEqual([]);
  });
});
