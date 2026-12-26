/**
 * @file test/unit/ai-tool-invites-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account's open invitations to connect an AI program (`ai-tool-invites.list`) were
 *   read, changed and written back without the version read (security review portion 70,
 *   F-9cf3bd01d2): an invitation the operator sent while the person dismissed another was lost, and a
 *   dismissed invitation came back when the operator invited at the same moment. Each test lets the
 *   other writer finish between the first writer's read and its write. Real storage: SQLite in memory;
 *   the service functions the routes and MCP call.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-9cf3bd01d2).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { noteProgram, resetSightingMemo } from '../../src/services/ai-tools-inventory/sightings.js';
import { inviteToConnect, dismissInvitation, readInvitations } from '../../src/services/ai-tools-inventory/invite.js';

const NODE = 'aimeat-test-001-invites';
const config = { nodeId: NODE };
let base: Storage;

beforeEach(async () => {
  base = new SqliteStorage(':memory:') as unknown as Storage;
  resetSightingMemo();
  await base.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
  for (const name of ['Cursor', 'Claude Code']) await noteProgram({ storage: base, config }, { name }, 'signed-in');
});

/**
 * The storage with one pause: the first read of the invitations record runs `meanwhile` to its end
 * before it answers, so the caller holds the value from before `meanwhile` wrote.
 */
function pausedOnFirstRead(meanwhile: () => Promise<unknown>): Storage {
  let paused = false;
  return Object.assign(Object.create(base) as Storage, {
    getMemory: async (owner: string, key: string) => {
      const got = await base.getMemory(owner, key);
      if (!paused && key.endsWith('ai-tool-invites.list')) { paused = true; await meanwhile(); }
      return got;
    },
  });
}

const programs = async () => (await readInvitations({ storage: base, config }, 'alice')).map(i => i.program).sort();

describe('open invitations written at the same moment', () => {
  it('use kept: an invitation is read back, and a dismissed one is gone', async () => {
    await inviteToConnect({ storage: base, config }, { program: 'cursor', owners: ['alice'] });
    expect(await programs()).toEqual(['cursor']);
    expect(await dismissInvitation({ storage: base, config }, 'alice', 'cursor')).toBe(true);
    expect(await programs()).toEqual([]);
  });

  it('an invitation sent while the person dismisses another stays', async () => {
    await inviteToConnect({ storage: base, config }, { program: 'cursor', owners: ['alice'] });
    const storage = pausedOnFirstRead(() => inviteToConnect({ storage: base, config }, { program: 'claude-code', owners: ['alice'] }));
    expect(await dismissInvitation({ storage, config }, 'alice', 'cursor')).toBe(true);
    expect(await programs()).toEqual(['claude-code']);
  });

  it('an invitation dismissed while the operator invites to another program does not come back', async () => {
    await inviteToConnect({ storage: base, config }, { program: 'cursor', owners: ['alice'] });
    const storage = pausedOnFirstRead(() => dismissInvitation({ storage: base, config }, 'alice', 'cursor'));
    await inviteToConnect({ storage, config }, { program: 'claude-code', owners: ['alice'] });
    expect(await programs()).toEqual(['claude-code']);
  });
});
