/**
 * @file test/unit/package-app-tools-visibility.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read an app's tool list after a package adds its tools to it: the visibility its
 *   owner set stays, and a list the install makes is public (services/component/package-app-tools.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-app-tools-visibility.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { appToolsKey } from '../../src/models/app-tool-schemas.js';
import { bindingOf } from '../../src/services/app-model-tools/binding.js';
import { installPackageAppTools } from '../../src/services/component/package-app-tools.js';

const ALICE = 'alice@tools-visibility';
const KEY = appToolsKey('shop.html');
const NOW = '2026-12-29T00:00:00.000Z';
const ofModel = { name: 'loan_list', description: 'The loans.', action_id: bindingOf('shop.html', 'loan', 'list') };
let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: 'tools-visibility', ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: NOW, updatedAt: NOW });
});

const stored = (more: Partial<MemoryRecord>) => storage.setMemory({
  key: KEY, ownerGaii: ALICE, value: { version: 1, updatedAt: NOW, tools: [ofModel] }, visibility: 'private', tags: ['app-tools'], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW, ...more,
});
const install = () => installPackageAppTools(storage, { ownerGhii: ALICE, filename: 'shop.html', tools: [{ name: 'ask', description: 'Asks.' }], now: NOW });
const read = async () => {
  const rec = (await storage.getMemory(ALICE, KEY))!;
  return { visibility: rec.visibility, groupId: rec.groupId ?? null, tags: rec.tags, tools: (rec.value as { tools: { name: string }[] }).tools.map((t) => t.name) };
};

describe('an app\'s tool list when a package brings tools of its own', () => {
  it('stays private when its owner made it private, and has the carried tools', async () => {
    await stored({});
    await install();
    expect(await read()).toEqual({ visibility: 'private', groupId: null, tags: ['app-tools'], tools: ['ask', 'loan_list'] });
  });

  it('stays with the group its owner chose', async () => {
    await stored({ visibility: 'group', groupId: 'g-1' });
    await install();
    expect(await read()).toMatchObject({ visibility: 'group', groupId: 'g-1', tools: ['ask', 'loan_list'] });
  });

  it('stays public when it was public, and a list the install makes is public', async () => {
    await stored({ visibility: 'public' });
    await install();
    expect(await read()).toMatchObject({ visibility: 'public', tools: ['ask', 'loan_list'] });
    await storage.deleteMemory(ALICE, KEY);
    await install();
    expect(await read()).toMatchObject({ visibility: 'public', tools: ['ask'] });
  });
});
