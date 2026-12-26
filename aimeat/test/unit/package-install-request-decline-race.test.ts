/**
 * @file test/unit/package-install-request-decline-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: a decline in a second process while an approval of the same install
 *   request is being carried out in the first. The change (F-4ff663a27c) says a decline racing an
 *   approval settles once and the second decision is told DECISION_IN_PROGRESS.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-install-request-decline-race.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the accounts; no assertion changed.
 *   2026-12-21 — Initial (change-prover run on secaudit portion 28).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';

const NODE = 'aimeat-prover-001';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config, peers: new Map() });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const agentOf = (n: string, tag: string, scopes: string[]) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: `${tag}#${n}@${NODE}`, roles: ['agent'], scopes });
const appHtml = (body: string) => `<!DOCTYPE html><html><head><title>t</title><meta name="aimeat-scopes" content="memory:read"></head><body>${body}</body></html>`;

describe('a decline in another process while an approval is carried out (F-4ff663a27c)', () => {
  it('the decline is told DECISION_IN_PROGRESS and the request ends approved', async () => {
    const r = await createPackageGroup(deps(), { owner: 'bob' }, {
      name: 'racekit', visibility: 'public', status: 'published', category: 'utility', description: 'racekit, a fixture',
      components: [{ id: 'race.html', type: 'app', label: 'race', dependencies: [], content: appHtml('<h1>race</h1>') }],
    });
    if (!r.ok) throw new Error(`${r.code} ${r.message}`);
    const pkg = r.package;

    const first = await import('../../src/services/packages/install/package-install-requests.js');
    vi.resetModules();
    const second = await import('../../src/services/packages/install/package-install-requests.js');
    expect(second.decideInstallRequest).not.toBe(first.decideInstallRequest);

    const asked = await first.installOrRequest(deps(), agentOf('alice', 'asker', ['packages:write']), { groupId: pkg.packageGroupId });
    if (!asked.ok || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));

    // Hold the first process's install inside its act, after its claim was written.
    let release!: () => void;
    const gate = new Promise<void>(res => { release = res; });
    let entered!: () => void;
    const inside = new Promise<void>(res => { entered = res; });
    const createInstance = storage.createInstance.bind(storage);
    const spy = vi.spyOn(storage, 'createInstance').mockImplementation(async (rec) => { entered(); await gate; return createInstance(rec); });
    try {
      const approving = first.decideInstallRequest(deps(), person('alice'), asked.request.id, 'approve');
      await inside;
      const decline = await second.decideInstallRequest(deps(), person('alice'), asked.request.id, 'decline');
      release();
      const approve = await approving;
      const installs = (await storage.listInstances({ owner: 'alice', packageGroupId: pkg.packageGroupId, limit: 10 })).instances;
      const read = await first.readRequestFor(deps(), person('alice'), asked.request.id);
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ decline, approveOk: approve.ok, approveState: approve.ok ? approve.request.state : null, installs: installs.length, stored: read.ok ? read.request.state : null }));
      expect(decline.ok).toBe(false);
      if (!decline.ok) expect(decline.code).toBe('DECISION_IN_PROGRESS');
      expect(read.ok && read.request.state).toBe('approved');
    } finally { spy.mockRestore(); }
  });
});
