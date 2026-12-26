/**
 * @file test/unit/cultivar-reach-and-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three decisions of the U5 security review on Cultivar parts (approved 2026-12-26):
 *   - decision 10 (F-12e6e2e242): a part the operator offered to the whole node is bound to the version
 *     the operator approved. Another account gets that version by default (take, card, list, the copy's
 *     update) until the operator approves the next; the offerer and the operator get the newest; a take
 *     by version name works as before. A part offered before the change is bound to the newest version
 *     it had when its next version is added.
 *   - decision 17, Cultivar part: an account holds at most MAX_PARTS_PER_ACCOUNT parts. The first offer
 *     of a new name over it answers 409 PART_LIMIT and stores nothing; a new version of a part the
 *     account has goes through; two first offers at once pass one, not both.
 *   - decision 18 (C1): in an organism that admits only listed agents, an unlisted agent meets the
 *     organism's parts as missing and offers none (403 AGENT_NOT_ADMITTED); the person and a listed
 *     agent work as before.
 *
 *   Real SQLite store, real services; the promises are not run (run: false).
 * @usage cd aimeat && pnpm exec vitest run test/unit/cultivar-reach-and-limit.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U5, decisions 10, 17 and 18).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { getPart, offerPart, searchParts, setPartStatus, takePart, tryText, removePart } from '../../src/services/cultivar/service.js';
import { copiesInText } from '../../src/services/cultivar/copies.js';
import { registryHealth } from '../../src/services/cultivar/overview.js';
import { readPart, cultivarOwner, partRecordKey, textRecordKey, MAX_PARTS_PER_ACCOUNT } from '../../src/services/cultivar/internal/store.js';
import { hashOf, wrapInMarks } from '../../src/services/cultivar/marks.js';

const NODE = 'node-test';
const T1 = 'export function one() {\n  return 1;\n}';
const T2 = 'export function one() {\n  return 2;\n}';
const H1 = hashOf(T1);
const H2 = hashOf(T2);

let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });

async function account(name: string): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z';
  await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
}
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
const agent = (name: string, owner: string): CallerContext =>
  callerFromAuth({ sub: `${name}#${owner}@${NODE}`, owner, roles: ['agent'], scopes: ['memory:read', 'memory:write'] }, NODE, storage);
/** The node's operator, as the caller's operator() answers for one. */
const operator = (): CallerContext => ({ ...person('op'), operator: async () => true });

const card = (name: string, extra: Record<string, unknown> = {}) => ({
  name, job: 'Reads a thing.', use: 'general' as const, use_when: 'When a thing is read.', not_when: 'Never for other things.',
  entry_points: ['one()'], origin: { note: 'cut from an app' }, ...extra,
});

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const n of ['alice', 'bob', 'carol', 'op']) await account(n);
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const takenHash = async (c: CallerContext, name: string, opts: { version?: string } = {}): Promise<unknown> => {
  const out = await takePart(deps(), c, name, opts);
  return out.ok ? (out.data.version as { hash: string }).hash : out;
};

describe('decision 10: a part offered to the whole node is bound to the version the operator approved', () => {
  async function nodePartApprovedAtV1(name: string): Promise<void> {
    expect(await offerPart(deps(), person('alice'), { part: card(name, { reach: 'node' }), text: T1, run: false })).toMatchObject({ ok: true, status: 201, data: { status: 'proposed' } });
    expect(await setPartStatus(deps(), operator(), name, { status: 'offered' })).toMatchObject({ ok: true, data: { status: 'offered' } });
    expect(await offerPart(deps(), person('alice'), { part: { name }, text: T2, run: false })).toMatchObject({ ok: true, data: { status: 'offered', new_version: true } });
  }

  it('another account gets the approved version by default; the offerer and the operator get the newest', async () => {
    await nodePartApprovedAtV1('wide-part');
    expect(await takenHash(person('bob'), 'wide-part')).toBe(H1);
    expect(await takenHash(agent('helper', 'bob'), 'wide-part')).toBe(H1);
    expect(await takenHash(person('alice'), 'wide-part')).toBe(H2);
    expect(await takenHash(operator(), 'wide-part')).toBe(H2);
    const bobCard = await getPart(deps(), person('bob'), 'wide-part');
    expect(bobCard.ok && bobCard.data.part).toMatchObject({ take: { hash: H1, version: 1 } });
    const bobList = await searchParts(deps(), person('bob'), {});
    expect(bobList.ok && (bobList.data.parts as Array<Record<string, unknown>>).find((p) => p.name === 'wide-part')).toMatchObject({ take: { hash: H1 } });
    const aliceCard = await getPart(deps(), person('alice'), 'wide-part');
    expect(aliceCard.ok && aliceCard.data.part).toMatchObject({ take: { hash: H2, version: 2 } });
  });

  it('the operator\'s health view says which version is approved and how many newer ones wait', async () => {
    await nodePartApprovedAtV1('wide-part');
    const health = await registryHealth(deps(), operator());
    const row = health.ok && (health.data.parts as Array<Record<string, unknown>>).find((p) => p.name === 'wide-part');
    expect(row).toMatchObject({ approved: { version: 1, hash: H1, newer: 1 }, take: { hash: H2 } });
  });

  it('use kept: a take by version name gives that version to another account', async () => {
    await nodePartApprovedAtV1('wide-part');
    expect(await takenHash(person('bob'), 'wide-part', { version: '2' })).toBe(H2);
    expect(await takenHash(person('bob'), 'wide-part', { version: H2 })).toBe(H2);
  });

  it('an app of another account on version 1 is offered no update until the operator approves version 2', async () => {
    await nodePartApprovedAtV1('wide-part');
    const bob = { principal: `bob@${NODE}`, ownerGhii: `bob@${NODE}`, operator: false };
    const source = `<script>\n${wrapInMarks('wide-part', H1, T1)}\n</script>`;
    expect((await copiesInText(deps(), bob, source))[0]!.update).toBeNull();
    expect(await setPartStatus(deps(), operator(), 'wide-part', { status: 'offered' })).toMatchObject({ ok: true });
    expect((await readPart(deps(), 'wide-part'))!.approved).toBe(H2);
    expect((await copiesInText(deps(), bob, source))[0]!.update).toMatchObject({ hash: H2, version: 2 });
    expect(await takenHash(person('bob'), 'wide-part')).toBe(H2);
  });

  it('a part offered to the node before approvals were recorded is bound to the version it had when the next one is added', async () => {
    expect(await offerPart(deps(), person('alice'), { part: card('old-part', { reach: 'node' }), text: T1, run: false })).toMatchObject({ ok: true });
    // Stored as a part the operator offered before `approved` existed.
    const rec = (await storage.getMemory(cultivarOwner(config), partRecordKey('old-part')))!;
    const stored = { ...(await readPart(deps(), 'old-part'))!, status: 'offered' };
    delete (stored as { approved?: string }).approved;
    await storage.setMemory({ ...rec, value: JSON.stringify(stored) });
    expect(await takenHash(person('bob'), 'old-part')).toBe(H1);
    expect(await offerPart(deps(), person('alice'), { part: { name: 'old-part' }, text: T2, run: false })).toMatchObject({ ok: true, data: { status: 'offered' } });
    expect((await readPart(deps(), 'old-part'))!.approved).toBe(H1);
    expect(await takenHash(person('bob'), 'old-part')).toBe(H1);
    expect(await takenHash(person('alice'), 'old-part')).toBe(H2);
  });

  it('use kept: a part of reach "own" or "organism" is not bound, and its offerer\'s new version is taken at once by its readers', async () => {
    expect(await offerPart(deps(), person('alice'), { part: card('own-part'), text: T1, run: false })).toMatchObject({ ok: true });
    expect(await offerPart(deps(), person('alice'), { part: { name: 'own-part' }, text: T2, run: false })).toMatchObject({ ok: true });
    expect((await readPart(deps(), 'own-part'))!.approved).toBeUndefined();
    expect(await takenHash(person('alice'), 'own-part')).toBe(H2);
  });
});

describe('decision 17: an account holds at most MAX_PARTS_PER_ACCOUNT parts', () => {
  async function fill(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      const out = await offerPart(deps(), person('alice'), { part: card(`fill-${i}`), text: `export const n${i} = ${i};`, run: false });
      expect(out).toMatchObject({ ok: true, status: 201 });
    }
  }
  const aliceParts = async (): Promise<number> => {
    const out = await searchParts(deps(), person('alice'), { limit: 200 });
    return out.ok ? (out.data.count as number) : -1;
  };

  it('the first offer of a new name over the limit answers 409 PART_LIMIT and stores nothing', async () => {
    await fill(MAX_PARTS_PER_ACCOUNT);
    const over = await offerPart(deps(), person('alice'), { part: card('one-too-many'), text: T1, run: false });
    expect(over).toMatchObject({ ok: false, status: 409, code: 'PART_LIMIT' });
    expect(await readPart(deps(), 'one-too-many')).toBeNull();
    expect(await storage.getMemory(cultivarOwner(config), textRecordKey('one-too-many', H1))).toBeNull();
    expect(await aliceParts()).toBe(MAX_PARTS_PER_ACCOUNT);
  });

  it('use kept: at the limit a new version of a part the account has goes through, and another account offers', async () => {
    await fill(MAX_PARTS_PER_ACCOUNT);
    expect(await offerPart(deps(), person('alice'), { part: { name: 'fill-0' }, text: T2, run: false })).toMatchObject({ ok: true, status: 200, data: { new_version: true } });
    expect(await offerPart(deps(), person('bob'), { part: card('bob-part'), text: T1, run: false })).toMatchObject({ ok: true, status: 201 });
  });

  it('use kept: a part removed frees its place', async () => {
    await fill(MAX_PARTS_PER_ACCOUNT);
    expect(await removePart(deps(), person('alice'), 'fill-0')).toMatchObject({ ok: true });
    expect(await offerPart(deps(), person('alice'), { part: card('in-its-place'), text: T1, run: false })).toMatchObject({ ok: true, status: 201 });
  });

  it('two first offers at once one place under the limit: one is stored, the other answers PART_LIMIT', async () => {
    await fill(MAX_PARTS_PER_ACCOUNT - 1);
    const both = await Promise.all([
      offerPart(deps(), person('alice'), { part: card('race-a'), text: T1, run: false }),
      offerPart(deps(), person('alice'), { part: card('race-b'), text: T2, run: false }),
    ]);
    expect(both.filter((o) => o.ok)).toHaveLength(1);
    expect(both.find((o) => !o.ok)).toMatchObject({ ok: false, status: 409, code: 'PART_LIMIT' });
    expect(await aliceParts()).toBe(MAX_PARTS_PER_ACCOUNT);
  });
});

describe('decision 18: an organism that admits only listed agents', () => {
  const ORG = 'org-listed-1';
  const SCOUT = `scout#carol@${NODE}`;
  const LISTED = `pilot#carol@${NODE}`;
  beforeEach(async () => {
    const at = new Date().toISOString();
    await storage.createOrganism({
      id: ORG, name: 'Carol club', description: 'x', type: 'project', interests: [], creatorGhii: `carol@${NODE}`, createdBy: `carol@${NODE}`,
      owners: [`carol@${NODE}`], admins: [], members: [`carol@${NODE}`], agentGaiis: [LISTED], agentAccess: 'listed', boardId: `b-${ORG}`,
      joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
    } as never);
    await storage.createMembership({ id: `m-carol-${ORG}`, organismId: ORG, ghii: 'carol', role: 'creator', status: 'active', joinedAt: at } as never);
    expect(await offerPart(deps(), person('carol'), { part: card('club-part', { reach: 'organism', organism: ORG }), text: T1, run: false })).toMatchObject({ ok: true, status: 201 });
  });

  it('an unlisted agent meets the organism\'s part as missing on every read', async () => {
    const scout = agent('scout', 'carol');
    expect(SCOUT).toBe(scout.principal);
    expect(await getPart(deps(), scout, 'club-part')).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await takePart(deps(), scout, 'club-part', {})).toMatchObject({ ok: false, status: 404 });
    expect(await tryText(deps(), scout, 'club-part', { text: T2 })).toMatchObject({ ok: false, status: 404 });
    expect(await setPartStatus(deps(), scout, 'club-part', { status: 'retired' })).toMatchObject({ ok: false, status: 404 });
    expect(await removePart(deps(), scout, 'club-part')).toMatchObject({ ok: false, status: 404 });
    const list = await searchParts(deps(), scout, {});
    expect(list.ok && (list.data.parts as Array<{ name: string }>).map((p) => p.name)).toEqual([]);
    const copies = await copiesInText(deps(), { principal: SCOUT, ownerGhii: `carol@${NODE}`, operator: false }, wrapInMarks('club-part', H1, T1));
    expect(copies[0]).toMatchObject({ known: false });
    expect((await readPart(deps(), 'club-part'))!.status).not.toBe('retired');
  });

  it('an unlisted agent offers no part to the organism and adds no version to one: 403 AGENT_NOT_ADMITTED, nothing stored', async () => {
    const scout = agent('scout', 'carol');
    const fresh = await offerPart(deps(), scout, { part: card('scout-part', { reach: 'organism', organism: ORG }), text: T2, run: false });
    expect(fresh).toMatchObject({ ok: false, status: 403, code: 'AGENT_NOT_ADMITTED' });
    expect(await readPart(deps(), 'scout-part')).toBeNull();
    const more = await offerPart(deps(), scout, { part: { name: 'club-part' }, text: T2, run: false });
    expect(more).toMatchObject({ ok: false, status: 403, code: 'AGENT_NOT_ADMITTED' });
    expect((await readPart(deps(), 'club-part'))!.versions).toHaveLength(1);
    expect(await storage.getMemory(cultivarOwner(config), textRecordKey('club-part', H2))).toBeNull();
  });

  it('use kept: the person and a listed agent read, take and offer as before', async () => {
    for (const c of [person('carol'), agent('pilot', 'carol')]) {
      expect(await getPart(deps(), c, 'club-part')).toMatchObject({ ok: true });
      expect(await takenHash(c, 'club-part')).toBe(H1);
    }
    expect(await offerPart(deps(), agent('pilot', 'carol'), { part: { name: 'club-part' }, text: T2, run: false })).toMatchObject({ ok: true, data: { new_version: true } });
    expect((await readPart(deps(), 'club-part'))!.versions).toHaveLength(2);
  });
});
