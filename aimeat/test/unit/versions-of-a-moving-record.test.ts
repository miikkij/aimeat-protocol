/**
 * @file test/unit/versions-of-a-moving-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that removes versions without a record (services/memory-versions/
 *   left-versions-once.ts) beside a record that changes holder at the same moment. When an admin of an
 *   organism becomes a member, the organism takes over the records they held for it, each "with its
 *   archived earlier versions" (repositories/memory-holder.repository.ts reassignMemoryOwner). On
 *   PostgreSQL the row and its versions move in two statements. When each committed alone, the versions
 *   stood for a moment under the former holder with no record there, and the step took them; now both are
 *   one transaction, as on SQLite, so this is asked on PostgreSQL only. The step has a storage of its own,
 *   as another request or another process has.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/versions-of-a-moving-record.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { KyselyPlugin } from 'kysely';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { GHIIRecord, OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { organismNamespace } from '../../src/services/organism/own-namespace.js';
import { placeKeepsDemotedMeta } from '../../src/services/workspace/place-held.js';
import { structureKey } from '../../src/services/structure/snapshot.js';
import { removeLeftVersionsOnce } from '../../src/services/memory-versions/left-versions-once.js';

requirePostgresWhenAsked('versions-of-a-moving-record');
const asked = !!process.env.DATABASE_URL;
const requests = twoProviders(asked ? ['postgres-kysely'] : []);
const starting = twoProviders(asked ? ['postgres-kysely'] : []);
const now = (): string => new Date().toISOString();

/** An organism of alice with bob as an admin, who holds its structure record at version 3. */
async function world(s: Storage) {
  const tag = randomUUID().slice(0, 8);
  const config = { ...loadConfig({}).config, nodeId: `moving-${tag}` } as AimeatConfig;
  const id = randomUUID();
  const [alice, bob] = [`alice${tag}`, `bob${tag}`];
  const ghii = (name: string): string => `${name}@${config.nodeId}`;
  for (const name of [alice, bob]) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await s.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
  }
  await s.createOrganism({
    id, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: ghii(alice), createdBy: ghii(alice), owners: [ghii(alice)], admins: [bob],
    members: [alice, bob], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  await s.createMembership({ id: randomUUID(), organismId: id, ghii: alice, role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await s.createMembership({ id: randomUUID(), organismId: id, ghii: bob, role: 'admin', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  const key = structureKey(id);
  for (const n of [1, 2, 3]) {
    await s.setMemory({ key, ownerGaii: ghii(bob), value: { _event: `change ${n}` }, visibility: 'private', tags: [], ttlHours: null, trackable: true, version: n, createdAt: now(), updatedAt: now() });
  }
  return { config, id, bob, key, ns: organismNamespace(id) };
}

const versions = async (s: Storage, owner: string, key: string): Promise<number[]> =>
  (await s.listMemoryHistory(owner, key)).map(v => v.version).sort((a, b) => a - b);

/** The same storage, whose move of rows to another holder waits once for `between` after the rows' own statement. */
function heldAfterTheRows(s: Storage, between: () => Promise<unknown>): Storage {
  const rowMoves = new WeakSet<object>();
  let fired = false;
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      if (node.kind === 'UpdateQueryNode' && JSON.stringify(node.table).includes('"Memory"')) rowMoves.add(queryId);
      return node;
    },
    async transformResult({ result, queryId }) {
      if (rowMoves.has(queryId) && !fired) { fired = true; await between(); }
      return result;
    },
  };
  // The real method, on a handle that is the pool or the open transaction, as `db` always is.
  const host = Object.create(s, { db: { get: () => (s as any).db.withPlugin(plugin) } }) as Storage;
  const out = Object.create(s) as Storage;
  out.reassignMemoryOwner = (...a) => host.reassignMemoryOwner(...a);
  return out;
}

describe('a record changes holder while the step runs, on postgres-kysely', () => {
  const move = async (how: 'as the route does' | 'in one transaction') => {
    const s = requests.storageOf('postgres-kysely');
    const w = await world(s);
    let ran = false;
    const storage = heldAfterTheRows(s, async () => { ran = (await removeLeftVersionsOnce(starting.storageOf('postgres-kysely'), w.config)) !== null; });
    const demote = () => placeKeepsDemotedMeta({ storage, config: w.config }, w.id, w.bob, 'member');
    expect(await (how === 'in one transaction' ? s.transaction(demote) : demote())).toBe(1);
    expect(ran, 'the step ran after the rows moved').toBe(true);
    expect((await s.getMemory(w.ns, w.key))?.version).toBe(3);
    return versions(s, w.ns, w.key);
  };

  it.skipIf(!asked)('the organism has the earlier versions of the record it took over', async () => {
    expect(await move('as the route does')).toEqual([1, 2]);
  });

  it.skipIf(!asked)('and it has them when the row and its versions move in one transaction', async () => {
    expect(await move('in one transaction')).toEqual([1, 2]);
  });
});
