/**
 * @file test/unit/retired-playtest-members.test.ts
 * @description The start step that erases the throwaway accounts the removed playtest left behind
 *   (services/owner/retired-playtest-members.ts): an account the node's list names and the playtest
 *   made is erased and the list removed; an entry that is not a playtest account is left, and the
 *   list with it; a node with no list changes nothing.
 * @version-history
 *   v1.0.0 - 2026-11-28 - Initial (wish-playtest-pois-noden-omasta-selaimesta).
 */
import { describe, expect, it, vi } from 'vitest';

const erased: string[] = [];
vi.mock('../../src/services/owner/erasure.js', () => ({
  eraseOwner: vi.fn(async (_storage: unknown, _nodeId: string, name: string) => { erased.push(name); }),
}));

const { eraseRetiredPlaytestMembers } = await import('../../src/services/owner/retired-playtest-members.js');

/** A store with the node's list and the accounts that exist, in the two calls the step makes. */
function store(list: unknown, owners: Record<string, { displayName: string }>) {
  const state = { list: list as unknown, deleted: false };
  return {
    state,
    storage: {
      getMemory: async (ns: string, key: string) => (ns === 'app-playtest' && key === 'playtest.members' && state.list !== undefined && !state.deleted
        ? { value: state.list, version: 1 } : null),
      getOwner: async (name: string) => owners[name] ?? null,
      deleteMemory: async (ns: string, key: string) => { if (ns === 'app-playtest' && key === 'playtest.members') state.deleted = true; return true; },
    },
  };
}

const config = { nodeId: 'aimeat-local-001-dev' } as never;

describe('eraseRetiredPlaytestMembers', () => {
  it('erases an account the playtest made and removes the list', async () => {
    erased.length = 0;
    const s = store(
      [{ name: 'playtest0123456789ab', at: '2026-11-27T10:00:00Z' }, { name: 'playtestffffffffffff', at: '2026-11-27T10:01:00Z' }],
      { playtest0123456789ab: { displayName: 'Playtest member' } },   // the second was erased by its own run
    );
    const out = await eraseRetiredPlaytestMembers(s.storage as never, config);
    expect(out).toEqual({ erased: ['playtest0123456789ab'], left: [] });
    expect(erased).toEqual(['playtest0123456789ab']);
    expect(s.state.deleted).toBe(true);
  });

  it('leaves an entry that is not a playtest account, and the list with it', async () => {
    erased.length = 0;
    const s = store(
      [{ name: 'alice' }, { name: 'playtestaaaaaaaaaaaa' }, { name: 'playtestbbbbbbbbbbbb' }],
      {
        alice: { displayName: 'Playtest member' },                 // not the playtest's name shape
        playtestaaaaaaaaaaaa: { displayName: 'Alice Example' },    // the shape, and a display name a person set
        playtestbbbbbbbbbbbb: { displayName: 'Playtest member' },
      },
    );
    const out = await eraseRetiredPlaytestMembers(s.storage as never, config);
    expect(out.erased).toEqual(['playtestbbbbbbbbbbbb']);
    expect(out.left).toEqual(['alice', 'playtestaaaaaaaaaaaa']);
    expect(erased).toEqual(['playtestbbbbbbbbbbbb']);
    expect(s.state.deleted).toBe(false);
  });

  it('changes nothing on a node that has no list', async () => {
    erased.length = 0;
    const s = store(undefined, {});
    expect(await eraseRetiredPlaytestMembers(s.storage as never, config)).toEqual({ erased: [], left: [] });
    expect(erased).toEqual([]);
    expect(s.state.deleted).toBe(false);
  });
});
