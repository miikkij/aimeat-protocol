/**
 * @file test/unit/cultivar-withdrawal-during-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The status of a Cultivar part that somebody changes while the promises of its new
 *   version run (security review 2026-12, part H). The offer writes the results after the run, and it
 *   decided the status from the card it read before the run:
 *   - a part the operator withdrew from the node, or its offerer from an organism, stays withdrawn;
 *   - a part the operator offered meanwhile stays offered;
 *   - the uses kept: an offered part stays offered through a new version, and an organism's part is
 *     offered once its promises held.
 *
 *   Real SQLite store, real services; the browser run itself (runPromises) is replaced by a held one.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/cultivar-withdrawal-during-run.test.ts
 * @version-history
 *   2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';

/** What happens while the promises run: set by a test, run once by the next run. */
let during: (() => Promise<unknown>) | null = null;
vi.mock('../../src/services/cultivar/internal/promise-run.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/cultivar/internal/promise-run.js')>();
  return {
    ...real,
    runPromises: async (_config: unknown, input: { promisesHash: string }) => {
      const act = during;
      during = null;
      if (act) await act();
      return { ran: true, at: new Date().toISOString(), promises_hash: input.promisesHash, results: [{ name: 'x', since: 1, ok: true, note: '' }] };
    },
  };
});
const { offerPart, setPartStatus } = await import('../../src/services/cultivar/service.js');
const { readPart } = await import('../../src/services/cultivar/internal/store.js');

const NODE = 'node-test';
const ORG = 'club';
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
const operator = (): CallerContext => ({ ...person('op'), operator: async () => true });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  during = null;
  const at = '2026-12-01T00:00:00.000Z';
  for (const name of ['alice', 'op']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await storage.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`,
    owners: [`alice@${NODE}`], admins: [], members: [`alice@${NODE}`], agentGaiis: [], agentAccess: 'all', boardId: `b-${ORG}`,
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as never);
  await storage.createMembership({ id: `m-alice-${ORG}`, organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: at } as never);
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const place = { node: { reach: 'node' as const }, organism: { reach: 'organism' as const, organism: ORG } };
/** Alice's part with a first version; its promises have run when `run` is true. */
async function firstVersion(where: keyof typeof place, run: boolean): Promise<void> {
  expect(await offerPart(deps(), person('alice'), {
    part: {
      name: 'zip-read', job: 'Reads a thing.', use: 'general' as const, use_when: 'When a thing is read.', not_when: 'Never for other things.',
      entry_points: ['read()'], origin: { note: 'cut from an app' }, ...place[where],
    },
    text: 'export const v1 = 1;', promises: { script: 'promise(1, "x", () => true);' }, run,
  })).toMatchObject({ ok: true, status: 201 });
}
const nextVersion = () => offerPart(deps(), person('alice'), { part: { name: 'zip-read' }, text: 'export const v2 = 2;' });
const move = (who: CallerContext, status: 'proposed' | 'offered') => async () => {
  expect(await setPartStatus(deps(), who, 'zip-read', { status })).toMatchObject({ ok: true, data: { status } });
};
const card = async () => (await readPart(deps(), 'zip-read'))!;

describe('a status somebody sets while the promises run stands', () => {
  it('the operator withdraws the part from the node: it stays withdrawn, with the new version and its results', async () => {
    await firstVersion('node', false);
    await move(operator(), 'offered')();
    during = move(operator(), 'proposed');
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'proposed' } });
    const part = await card();
    expect(part.status).toBe('proposed');
    expect(part.versions).toHaveLength(2);
    expect(Object.keys(part.runs).length).toBeGreaterThan(0);
  });

  it('the offerer withdraws the part from the organism: it stays withdrawn', async () => {
    await firstVersion('organism', true);
    expect((await card()).status).toBe('offered');
    during = move(person('alice'), 'proposed');
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'proposed' } });
    expect((await card()).status).toBe('proposed');
  });

  it('the operator offers the part to the node meanwhile: it stays offered', async () => {
    await firstVersion('node', false);
    during = move(operator(), 'offered');
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'offered' } });
    expect((await card()).status).toBe('offered');
  });
});

describe('use kept: the run decides as before when nobody touches the part', () => {
  it('an offered node part stays offered through a new version', async () => {
    await firstVersion('node', false);
    await move(operator(), 'offered')();
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'offered' } });
  });

  it('a new organism part is offered once its promises held', async () => {
    await firstVersion('organism', false);
    expect((await card()).status).toBe('proposed');
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'offered' } });
  });

  it('a part withdrawn earlier is offered to the organism by its next tried version', async () => {
    await firstVersion('organism', true);
    await move(person('alice'), 'proposed')();
    expect(await nextVersion()).toMatchObject({ ok: true, data: { status: 'offered' } });
  });
});
