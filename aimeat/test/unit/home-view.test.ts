/**
 * @file test/unit/home-view.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which view of the signed-in pages an account sees (services/home-record/view.ts): the
 *   operator's default reaches new accounts only, the person's own choice wins while choosing is
 *   allowed, and with choosing off everybody sees the operator's view.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-view.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { readHomeView, resolveHomeView, HOME_PREFS_KEY } from '../../src/services/home-record/view.js';

const NODE_ID = 'aimeat-local-001-dev';
const nodeWith = (homeView: 'classic' | 'focus', homeViewChoice = true) =>
  ({ ...loadConfig().config, nodeId: NODE_ID, homeView, homeViewChoice });
const account = (storage: Storage, config: ReturnType<typeof nodeWith>, username: string) =>
  provisionOwner(storage, config, { via: 'invitation', fromLoopback: true, username, displayName: username });

describe('the view an account sees', () => {
  it('changes the default for new accounts and leaves the ones that exist', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const { ghii: before } = await account(storage, nodeWith('classic'), 'alice');
    const later = nodeWith('focus');
    const { ghii: after } = await account(storage, later, 'bob');
    expect((await readHomeView(storage, later, before.ghii)).active).toBe('classic');
    expect((await readHomeView(storage, later, after.ghii)).active).toBe('focus');
    // The default going back does not change the account that started with it.
    expect((await readHomeView(storage, nodeWith('classic'), after.ghii)).active).toBe('focus');
  });

  it('writes no record while the default is the first view', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const { ghii } = await account(storage, nodeWith('classic'), 'carol');
    expect(await storage.getMemory(ghii.ghii, HOME_PREFS_KEY)).toBeFalsy();
  });

  it('is the person\'s choice while choosing is allowed, and the operator\'s when it is not', () => {
    const chose = { view: 'focus', hideAchievements: true };
    expect(resolveHomeView(nodeWith('classic'), chose)).toEqual({ active: 'focus', default: 'classic', personal_choice: true });
    expect(resolveHomeView(nodeWith('classic', false), chose)).toEqual({ active: 'classic', default: 'classic', personal_choice: false });
    expect(resolveHomeView(nodeWith('focus', false), {}).active).toBe('focus');
  });

  it('reads a value it does not know as no choice', () => {
    for (const prefs of [undefined, null, 'focus', [], { view: 'wide' }, { view: 1 }]) {
      expect(resolveHomeView(nodeWith('focus'), prefs).active).toBe('classic');
    }
  });
});
