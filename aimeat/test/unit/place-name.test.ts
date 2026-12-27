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
 *   2026-12-21 — The storage double answers getMemory and createMemoryIfAbsent: the start-up record is
 *     read by the key a pointer holds, and an absent pointer scans as before (install-set/set-trust.ts;
 *     F-4dd7f187d2). No assertion changed.
 *   v1.1.0 — 2026-12-13 — A stranger gets the name only when the place is public; a member of a private
 *     place gets it (Jouni, 2026-12-13).
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { placeName, placeNameFor } from '../../src/services/install/place-name.js';
import { RECORD_SPEC } from '../../src/services/install-set/set-record-key.js';
import type { Storage } from '../../src/storage/interface.js';

type Org = { id: string; name: string; archived?: boolean; visibility?: 'public' | 'listed' | 'private' };

function setRecord(createdAt: string, organisms: Record<string, string>, via?: 'startup') {
  return {
    spec: RECORD_SPEC, owner: 'alice', bundle: { group_id: 'g', local_group_id: 'g', node_id: null, version: '1', name: 'Family' },
    organisms: Object.fromEntries(Object.entries(organisms).map(([k, id]) => [k, { id, workspaces: {} }])),
    packages: {}, members: {}, agents: {}, secrets_given: [], applied_by: 'alice',
    created_at: createdAt, applied_at: createdAt, runs: 1, ...(via ? { via } : {}),
  };
}

/** `members` are the accounts with an active membership; `invited` hold an invitation not yet taken. */
function storageWith(records: unknown[], orgs: Org[], members: string[] = [], invited: string[] = []): Storage {
  const byId = new Map(orgs.map(o => [o.id, o]));
  return {
    listMemory: async () => records.map((value, n) => ({ key: `install-sets.${n}`, value })),
    // The pointer to the start-up record (install-set/set-trust.ts): absent, so every read scans as before.
    getMemory: async () => null,
    createMemoryIfAbsent: async () => true,
    getOrganism: async (id: string) => byId.get(id) ?? null,
    getMembership: async (organismId: string, ghii: string) =>
      members.includes(ghii) ? { id: `m-${ghii}`, organismId, ghii, role: 'member', status: 'active' }
        : invited.includes(ghii) ? { id: `m-${ghii}`, organismId, ghii, role: 'member', status: 'invited' }
          : null,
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
  const sets = [setRecord('2026-12-10T10:00:00Z', { perhe: 'org-1' }, 'startup')];
  // The store makes the place private (services/install/set-apply.ts); a name such as a family's
  // must not reach a stranger (Jouni, 2026-12-13). FIRST FAIL: anyone on an open node got it.
  const priv = storageWith(sets, [{ id: 'org-1', name: 'Annan ja Jarin perhe', visibility: 'private' }], ['alice'], ['bob']);
  const pub = storageWith(sets, [{ id: 'org-1', name: 'Family', visibility: 'public' }], ['alice']);
  const member = { sub: 'alice', owner: 'alice' };
  const invitedOnly = { sub: 'bob', owner: 'bob' };
  const otherAccount = { sub: 'carol', owner: 'carol' };

  it('a member of a private place, and nobody else there', async () => {
    expect(await placeNameFor(priv, SOLD, member)).toBe('Annan ja Jarin perhe');
    expect(await placeNameFor(priv, SOLD, undefined)).toBeNull();
    expect(await placeNameFor(priv, SOLD, { anonymous: true })).toBeNull();
    expect(await placeNameFor(priv, SOLD, otherAccount)).toBeNull();
    expect(await placeNameFor(priv, SOLD, invitedOnly)).toBeNull();
    expect(await placeNameFor(priv, SOLD, { sub: 'alice', owner: 'alice', federated: true })).toBeNull();
  });

  it('a listed place is not public: a stranger gets no name', async () => {
    const listed = storageWith(sets, [{ id: 'org-1', name: 'Family', visibility: 'listed' }], ['alice']);
    expect(await placeNameFor(listed, SOLD, undefined)).toBeNull();
    expect(await placeNameFor(listed, SOLD, member)).toBe('Family');
  });

  it('anyone on an open node when the place is public', async () => {
    expect(await placeNameFor(pub, SOLD, undefined)).toBe('Family');
    expect(await placeNameFor(pub, SOLD, otherAccount)).toBe('Family');
  });

  it('only an account of a node that shows its content to its own accounts only', async () => {
    expect(await placeNameFor(pub, SOLD_CLOSED, undefined)).toBeNull();
    expect(await placeNameFor(pub, SOLD_CLOSED, { anonymous: true })).toBeNull();
    expect(await placeNameFor(pub, SOLD_CLOSED, otherAccount)).toBe('Family');
    expect(await placeNameFor(priv, SOLD_CLOSED, otherAccount)).toBeNull();
    expect(await placeNameFor(priv, SOLD_CLOSED, member)).toBe('Annan ja Jarin perhe');
  });

  it('nobody on a node the store did not sell', async () => {
    expect(await placeNameFor(pub, NOT_SOLD, member)).toBeNull();
  });
});
