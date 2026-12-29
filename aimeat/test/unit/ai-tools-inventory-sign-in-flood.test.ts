/**
 * @file test/unit/ai-tools-inventory-sign-in-flood.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The authorization endpoint takes no credential either: a client that is a URL makes a
 *   row in the inventory of AI tools when it begins a sign-in, and when the node refuses it (security
 *   review 2026-12, part H, finding H-5). Every row nobody signed in with, on whichever endpoint it was
 *   made, now counts in the one share, so invented names leave room for the programs people use; a
 *   program a person signed in with keeps its row, also when the node refuses it later. Real storage:
 *   SQLite in memory; the sighting function the OAuth endpoints call.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/ai-tools-inventory-sign-in-flood.test.ts
 * @version-history
 *   2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { noteProgram, resetSightingMemo, type ProgramEvent } from '../../src/services/ai-tools-inventory/sightings.js';
import { MAX_PROGRAMS, REGISTRATION_SHARE, readInventoryRecord, updateInventory, type ProgramRow } from '../../src/services/ai-tools-inventory/internal/record.js';
import { importToolList } from '../../src/services/ai-tools-inventory/import.js';

const config = { nodeId: 'aimeat-test-001-inventory-sign-in' };
const NOW = new Date('2026-12-05T10:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

let storage: Storage;
const deps = () => ({ storage, config });
const rows = async () => (await readInventoryRecord(deps())).programs;
const invented = async () => (await rows()).filter(r => r.id.startsWith('invented'));

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  resetSightingMemo();
});

/** `count` invented names, each noted once with the events of `events` in turn. */
async function flood(events: ProgramEvent[], count: number, when: Date): Promise<void> {
  for (let i = 0; i < count; i++) await noteProgram(deps(), { name: `invented ${i}` }, events[i % events.length]!, when);
}
/** Rows as the node stored them before the share counted sign-ins. */
async function stored(count: number, row: (i: number) => Partial<ProgramRow>): Promise<void> {
  await updateInventory(deps(), (inv) => {
    for (let i = 0; i < count; i++) {
      inv.programs.push({ id: `invented-${i}`, name: `invented ${i}`, first_seen: at(-2).toISOString(), last_seen: at(-2).toISOString(), state: 'unfinished', sources: ['sign-in'], ...row(i) });
    }
    return inv;
  });
}

describe('sign-ins nobody finished do not fill the inventory', () => {
  it.each([
    ['begun', ['sign-in-started']],
    ['refused', ['refused-sign-in']],
    ['registered, begun and refused', ['registered', 'sign-in-started', 'refused-registration', 'refused-sign-in']],
  ] as Array<[string, ProgramEvent[]]>)('a flood of invented names, %s, holds the share at most and leaves room for a program somebody signs in with', async (_what, events) => {
    await flood(events, MAX_PROGRAMS + 20, NOW);
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', at(0.01));
    expect((await rows()).find(r => r.id === 'claude-code')).toMatchObject({ state: 'connected', sources: ['sign-in'] });
    expect((await invented()).length).toBeLessThanOrEqual(REGISTRATION_SHARE);
  }, 180_000);

  it('an inventory such names filled before gives a place to the program, and to the operator\'s list', async () => {
    await stored(MAX_PROGRAMS, i => (i % 2 ? {} : { state: 'refused', refused_at: at(-2).toISOString() }));
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', NOW);
    expect((await rows()).find(r => r.id === 'claude-code')).toMatchObject({ state: 'connected' });
    expect(await importToolList(deps(), 'program\nNew One\nNew Two\n', NOW)).toMatchObject({ ok: true, added: 2 });
    expect(await rows()).toHaveLength(MAX_PROGRAMS);
  });

  it('a name that is refused on one endpoint and then on the other still counts in the share', async () => {
    for (let i = 0; i < REGISTRATION_SHARE; i++) {
      await noteProgram(deps(), { name: `invented ${i}` }, 'registered', at(-3));
      await noteProgram(deps(), { name: `invented ${i}` }, 'refused-sign-in', at(-2));
    }
    await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'sign-in-started', NOW);
    expect((await rows()).find(r => r.id === 'cursor')).toMatchObject({ state: 'unfinished' });
    expect(await rows()).toHaveLength(REGISTRATION_SHARE);
  }, 60_000);
});

describe('use kept: the rows of programs people use', () => {
  it('a program somebody signed in with, refused later, keeps its row through a flood of invented names', async () => {
    await noteProgram(deps(), { name: 'Old Helper', label: 'old-helper' }, 'signed-in', at(-60));
    await noteProgram(deps(), { name: 'Old Helper', label: 'old-helper' }, 'refused-sign-in', at(-50));
    await flood(['sign-in-started', 'refused-sign-in'], REGISTRATION_SHARE + 50, NOW);
    await flood(['sign-in-started', 'refused-sign-in'], REGISTRATION_SHARE + 50, at(2));
    expect((await rows()).find(r => r.id === 'old-helper')).toMatchObject({ state: 'refused' });
  }, 60_000);

  it('a refused program stored before, that may have been signed in with, keeps its row', async () => {
    await stored(1, () => ({ id: 'old-helper', name: 'Old Helper', first_seen: at(-90).toISOString(), last_seen: at(-50).toISOString(), state: 'refused', refused_at: at(-50).toISOString() }));
    await stored(MAX_PROGRAMS - 1, () => ({}));
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', NOW);
    const ids = (await rows()).map(r => r.id);
    expect(ids).toContain('old-helper');
    expect(ids).toContain('claude-code');
  });

  it('a program the operator\'s list named keeps its row when its sign-in is refused', async () => {
    await importToolList(deps(), 'program\nTeam Tool\n', at(-60));
    await noteProgram(deps(), { name: 'Team Tool' }, 'refused-sign-in', at(-50));
    await stored(MAX_PROGRAMS - 1, () => ({}));
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', NOW);
    expect((await rows()).find(r => r.id === 'team-tool')).toMatchObject({ state: 'refused', imported: { rows: 1 } });
  });

  it('a sign-in somebody began one day and finished the next is one connected row', async () => {
    await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'sign-in-started', at(-1));
    await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'signed-in', NOW);
    expect(await rows()).toEqual([expect.objectContaining({ id: 'cursor', state: 'connected', sources: ['sign-in'] })]);
  });
});
