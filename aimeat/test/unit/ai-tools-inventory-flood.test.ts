/**
 * @file test/unit/ai-tools-inventory-flood.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/mcp/register takes no credential, and each new client_name made a row in the
 *   inventory of AI tools until the collection was full; a row a refusal made stayed for a year
 *   (security review portion 70, F-c8f4336b28). The rows that only a registration made now have a
 *   share of their own, so a flood of invented names leaves room for the programs people sign in
 *   with, and a real program that registers on another day is still recorded. Real storage: SQLite
 *   in memory; the sighting function both registration paths call (mcp/oauth-register.ts,
 *   mcp/oauth-approved-clients.ts).
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-c8f4336b28).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { noteProgram, resetSightingMemo } from '../../src/services/ai-tools-inventory/sightings.js';
import { MAX_PROGRAMS, readInventoryRecord, updateInventory } from '../../src/services/ai-tools-inventory/internal/record.js';
import { importToolList } from '../../src/services/ai-tools-inventory/import.js';

const NODE = 'aimeat-test-001-inventory-flood';
const config = { nodeId: NODE };
const NOW = new Date('2026-12-05T10:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

let storage: Storage;
const deps = () => ({ storage, config });
const registrationOnly = async () => (await readInventoryRecord(deps())).programs
  .filter(r => r.sources.length === 1 && r.sources[0] === 'registration');

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  resetSightingMemo();
});

/** Rows made by registrations of invented names, written in one change (as a flood would leave them). */
async function flooded(state: 'unfinished' | 'refused', count: number, when: Date): Promise<void> {
  await updateInventory(deps(), (inv) => {
    for (let i = 0; i < count; i++) {
      inv.programs.push({ id: `junk-${i}`, name: `junk ${i}`, first_seen: when.toISOString(), last_seen: when.toISOString(), state, sources: ['registration'],
        ...(state === 'refused' ? { refused_at: when.toISOString() } : {}) });
    }
    return inv;
  });
}

describe('registrations of invented names do not fill the inventory', () => {
  it('a flood of registrations on one day leaves room for the program a person signs in with', async () => {
    for (let i = 0; i < MAX_PROGRAMS + 50; i++) await noteProgram(deps(), { name: `invented ${i}` }, 'registered', NOW);
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', at(0.01));
    const rows = (await readInventoryRecord(deps())).programs;
    expect(rows.find(r => r.id === 'claude-code')).toMatchObject({ state: 'connected', sources: ['sign-in'] });
    expect((await registrationOnly()).length).toBeLessThan(MAX_PROGRAMS / 4);
  }, 120_000);

  it('rows refused registrations made give their place to the program a person signs in with', async () => {
    await flooded('refused', MAX_PROGRAMS, at(-2));
    await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'signed-in', NOW);
    const rows = (await readInventoryRecord(deps())).programs;
    expect(rows.find(r => r.id === 'claude-code')).toMatchObject({ state: 'connected' });
    expect(rows).toHaveLength(MAX_PROGRAMS);
  });

  it('the operator\'s list is imported into a collection invented names filled', async () => {
    await flooded('unfinished', MAX_PROGRAMS, at(-2));
    const out = await importToolList(deps(), 'program\nNew One\nNew Two\n', NOW);
    expect(out).toMatchObject({ ok: true, added: 2 });
    const rows = (await readInventoryRecord(deps())).programs;
    expect(rows.filter(r => r.sources.includes('import')).map(r => r.id).sort()).toEqual(['new-one', 'new-two']);
    expect(rows).toHaveLength(MAX_PROGRAMS);
  });

  it('use kept: a real program that registers the next day is recorded, in the place of an old invented one', async () => {
    await flooded('refused', MAX_PROGRAMS, at(-2));
    await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'registered', NOW);
    const rows = (await readInventoryRecord(deps())).programs;
    expect(rows.find(r => r.id === 'cursor')).toMatchObject({ state: 'unfinished', sources: ['registration'] });
    expect(rows.length).toBeLessThanOrEqual(MAX_PROGRAMS);
  });
});
