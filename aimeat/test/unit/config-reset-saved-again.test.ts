/**
 * @file test/unit/config-reset-saved-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A setting saved here, removed here (DELETE /v1/admin/config/:path) and saved again with the
 *   same value on another process of the node: this process runs it and says it is saved.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-reset-saved-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { applyWatchedConsulValues } from '../../src/services/config/consul-watch.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { createStoredConfigReload } from '../../src/services/config/reload.js';
import { CONFIG_FIELDS, MUTABLE_CONFIG_MAP, readConfigField } from '../../src/services/config/schema.js';
import type { AimeatConfig } from '../../src/config.js';

const PATH = 'registration.mode';
let node: AdminNode;
let provenance: ConfigProvenance;
beforeAll(async () => {
  node = await startAdminNode('reset-seen', (config, storage) => {
    provenance = new ConfigProvenance();
    bindConfigProvenance(config, provenance);
    return [adminConfigRouter(config, storage, provenance, null)];
  });
}, 60_000);
afterAll(async () => { await node.stop(); });
beforeEach(async () => { await node.storage.deleteConfigValue(PATH); node.config.registrationMode = 'open'; provenance.initDefaults(CONFIG_FIELDS.map(f => f.dotPath)); });

const running = (): unknown => readConfigField(node.config, MUTABLE_CONFIG_MAP[PATH]);

describe('a setting saved and reset here, and saved again on another process', () => {
  const start = async () => {
    const relay = createStoredConfigReload(node.config, node.storage);
    await relay.prime();
    const there: AimeatConfig = { ...node.config };
    const put = await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path: PATH, value: 'invite' }] });
    expect([put.status, put.body.data.applied.length, running()]).toEqual([200, 1, 'invite']);
    const del = await node.call('DELETE', `/v1/admin/config/${PATH}`, node.opToken);
    expect(del.status).toBe(200);
    const saveThere = async () => {
      const r = await applyConfigChanges({ config: there, storage: node.storage, caller: { roles: ['owner', 'operator'] } as never }, [{ path: PATH, value: 'invite' }]);
      expect(r.applied).toHaveLength(1);
      await relay.reload();
    };
    return { saveThere };
  };

  it('control: the same value saved here again shows as saved', async () => {
    await start();
    await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path: PATH, value: 'invite' }] });
    const row = (await node.call('GET', `/v1/admin/config?q=${PATH}`, node.opToken)).body.data.schema[PATH];
    expect({ source: row.source, restartPending: !!row.restartPending }).toEqual({ source: 'database', restartPending: false });
  });

  it('the Config page here shows the value saved there as saved', async () => {
    const { saveThere } = await start();
    await saveThere();
    const row = (await node.call('GET', `/v1/admin/config?q=${PATH}`, node.opToken)).body.data.schema[PATH];
    expect({ source: row.source, restartPending: !!row.restartPending }).toEqual({ source: 'database', restartPending: false });
  });

  it('a value Consul gave between the two gives way to the saved one', async () => {
    const { saveThere } = await start();
    expect(await applyWatchedConsulValues({ config: node.config, storage: node.storage, provenance }, { [PATH]: 'open' })).toEqual([PATH]);
    expect(running()).toBe('open');
    await saveThere();
    expect((await node.storage.getAllConfigValues())[PATH]).toBe('invite');
    expect(running()).toBe('invite');
  });
});
