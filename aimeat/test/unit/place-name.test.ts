/**
 * @file test/unit/place-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of the place a store sale set up (services/install/place-name.ts), which the
 *   front page of a sold node shows as its title: the CURRENT name of the shared place the start-up
 *   install made, so a rename after the sale shows; and who may read it. FIRST FAIL: the module did not
 *   exist, and the front page showed the server's address to everyone (walk of 2026-12-13).
 * @usage cd aimeat && pnpm exec vitest run test/unit/place-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { placeName, placeNameFor } from '../../src/services/install/place-name.js';
import { RECORD_SPEC } from '../../src/services/install/set-record-key.js';
import type { Storage } from '../../src/storage/interface.js';

type Org = { id: string; name: string; archived?: boolean };

function setRecord(createdAt: string, organisms: Record<string, string>, via?: 'startup') {
  return {
    spec: RECORD_SPEC, owner: 'alice', bundle: { group_id: 'g', local_group_id: 'g', node_id: null, version: '1', name: 'Family' },
    organisms: Object.fromEntries(Object.entries(organisms).map(([k, id]) => [k, { id, workspaces: {} }])),
    packages: {}, members: {}, agents: {}, secrets_given: [], applied_by: 'alice',
    created_at: createdAt, applied_at: createdAt, runs: 1, ...(via ? { via } : {}),
  };
}

function storageWith(records: unknown[], orgs: Org[]): Storage {
  const byId = new Map(orgs.map(o => [o.id, o]));
  return {
    listMemory: async () => records.map((value, n) => ({ key: `install-sets.${n}`, value })),
    getOrganism: async (id: string) => byId.get(id) ?? null,
  } as unknown as Storage;
}

const SOLD = { siteLinks: { purchasePlan: 'Solo' }, contentAccess: 'public' } as never;
const SOLD_CLOSED = { siteLinks: { purchasePlan: 'Team' }, contentAccess: 'signed-in' } as never;
const NOT_SOLD = { siteLinks: { purchasePlan: '' }, contentAccess: 'public' } as never;

describe('the place\'s name', () => {
  it('is the current name of the shared place the start-up install made, after a rename too', async () => {
    const s = storageWith([setRecord('2026-12-10T10:00:00Z', { perhe: 'org-1' }, 'startup')], [{ id: 'org-1', name: '  Carol and Dave\'s family ' }]);
    expect(await placeName(s)).toBe('Carol and Dave\'s family');
  });

  it('comes from the earliest start-up install, never from one a person ran later', async () => {
    const s = storageWith([
      setRecord('2026-12-12T10:00:00Z', { extra: 'org-later' }),
      setRecord('2026-12-11T10:00:00Z', { yritys: 'org-second' }, 'startup'),
      setRecord('2026-12-10T10:00:00Z', { yritys: 'org-first' }, 'startup'),
    ], [{ id: 'org-later', name: 'Later' }, { id: 'org-second', name: 'Second' }, { id: 'org-first', name: 'First' }]);
    expect(await placeName(s)).toBe('First');
  });

  it('is null when the place is gone or archived, or no start-up install made one', async () => {
    expect(await placeName(storageWith([setRecord('2026-12-10T10:00:00Z', { a: 'gone' }, 'startup')], []))).toBeNull();
    expect(await placeName(storageWith([setRecord('2026-12-10T10:00:00Z', { a: 'org-1' }, 'startup')], [{ id: 'org-1', name: 'Old', archived: true }]))).toBeNull();
    expect(await placeName(storageWith([setRecord('2026-12-10T10:00:00Z', {}, 'startup')], []))).toBeNull();
    expect(await placeName(storageWith([], []))).toBeNull();
  });
});

describe('who reads the place\'s name', () => {
  const s = storageWith([setRecord('2026-12-10T10:00:00Z', { perhe: 'org-1' }, 'startup')], [{ id: 'org-1', name: 'Family' }]);
  const account = { sub: 'alice', owner: 'alice' };

  it('anyone on an open node the store sold', async () => {
    expect(await placeNameFor(s, SOLD, undefined)).toBe('Family');
  });

  it('only an account of a node that shows its content to its own accounts only', async () => {
    expect(await placeNameFor(s, SOLD_CLOSED, undefined)).toBeNull();
    expect(await placeNameFor(s, SOLD_CLOSED, { anonymous: true })).toBeNull();
    expect(await placeNameFor(s, SOLD_CLOSED, account)).toBe('Family');
  });

  it('nobody on a node the store did not sell', async () => {
    expect(await placeNameFor(s, NOT_SOLD, account)).toBeNull();
  });
});
