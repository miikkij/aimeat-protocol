/**
 * @file test/unit/admin-trail-and-late-saves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator trail of a hook change that half succeeds, and a setting saved while the
 *   Consul watch reads the saved ones. The usage cases: a refused change writes no line and changes
 *   nothing, and a setting nobody saved follows Consul.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-trail-and-late-saves.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, change-prover round 1b).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { setHookBinding } from '../../src/services/hooks-overview.js';
import { applyWatchedConsulValues } from '../../src/services/config/consul-watch.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import type { Storage } from '../../src/storage/interface.js';

let node: AdminNode;
beforeAll(async () => {
  node = await startAdminNode('admin-trail-late', () => [], () => undefined, []);
}, 60_000);
afterAll(async () => { await node.stop(); });

describe('a hook change', () => {
  it('that bound the actions and could not save the rest is in the trail', async () => {
    const hook = 'pre_owner_registration';
    node.config.extensionHooks[hook] = ['old#alice@x'];
    const s = new Proxy(node.storage, { get(t, k) {
      const v = Reflect.get(t, k) as unknown;
      if (typeof v !== 'function') return v;
      if (k === 'setConfigValue') return async (key: string, value: string) => { if (key.endsWith('when_missing')) throw new Error('storage is away'); return t.setConfigValue(key, value); };
      return (v as (...a: unknown[]) => unknown).bind(t);
    } }) as Storage;
    await setHookBinding(node.config, s, node.agentGaii, hook, { actions: [], when_missing: 'refuse' }).catch(() => undefined);
    expect(node.config.extensionHooks[hook]).toEqual([]);
    expect(await node.nodeActs('hook.set')).toHaveLength(1);
  });

  it('that could not be saved leaves the running node as it was, and a refused one writes no line', async () => {
    const hook = 'pre_owner_registration';
    node.config.extensionHooks[hook] = ['kept#alice@x'];
    const before = (await node.nodeActs('hook.set')).length;
    const s = new Proxy(node.storage, { get(t, k) {
      const v = Reflect.get(t, k) as unknown;
      if (k === 'deleteConfigValue') return async () => { throw new Error('storage is away'); };
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } }) as Storage;
    await expect(setHookBinding(node.config, s, node.agentGaii, hook, { actions: [] })).rejects.toThrow('storage is away');
    expect(await setHookBinding(node.config, node.storage, node.agentGaii, hook, { actions: ['nobody-published-this'] })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(node.config.extensionHooks[hook]).toEqual(['kept#alice@x']);
    expect(await node.nodeActs('hook.set')).toHaveLength(before);
  });
});

describe('a setting saved while the watch reads the saved settings', () => {
  it('keeps its saved value', async () => {
    const provenance = new ConfigProvenance();
    node.config.registrationMode = 'open';
    // The rows are read, and the answer arrives after the save.
    let saved!: () => void;
    const answer = new Promise<void>(r => { saved = r; });
    const late = { supportsConfigPersistence: () => true, getAllConfigValues: async () => { const rows = await node.storage.getAllConfigValues(); await answer; return rows; } };
    const watch = applyWatchedConsulValues({ config: node.config, storage: late as never, provenance }, { 'registration.mode': 'open' });
    await new Promise(r => setTimeout(r, 5));
    const out = await applyConfigChanges({ config: node.config, storage: node.storage, provenance, caller: { roles: ['owner', 'operator'] } as never }, [{ path: 'registration.mode', value: 'invite' }]);
    expect(out.errors).toEqual([]);
    saved();
    await watch;
    expect(node.config.registrationMode).toBe('invite');
  });
});
