/**
 * @file test/unit/handover-to-team.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a leaving person hands to a team (services/handover/): the document keeps the label of
 *   its draft; the person decides on the draft they read; an agent the organism does not admit reads
 *   nothing; only a member writes into the organism's record; a lead's read touches the members' topics
 *   alone, and a long list of one account hides nobody else's; a line belongs to the account it was
 *   written for, also when another person has the name later.
 * @usage cd aimeat && pnpm exec vitest run test/unit/handover-to-team.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { HandoverError } from '../../src/services/handover/contract.js';
import { decideTopic, listOwnTopics, operatorHandover, placeHandover, type DecideInput } from '../../src/services/handover/topics.js';
import { readPlaceState } from '../../src/services/handover/internal/place.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const ghii = (name: string) => `${name}@${config.nodeId}`;
const caller = (name: string) => ({ owner: name, ownerGhii: ghii(name), principal: ghii(name) });

async function account(name: string, createdAt = '2026-01-01T00:00:00.000Z', displayName = name): Promise<void> {
  await storage.createOwner({ name, displayName, publicKey: 'pk', roles: ['owner'], createdAt });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt, updatedAt: createdAt });
}
async function member(orgId: string, name: string, role: 'creator' | 'member' = 'member', status: 'active' | 'invited' | 'banned' = 'active'): Promise<void> {
  await storage.createMembership({ id: `${orgId}-${name}`, organismId: orgId, ghii: name, role, status, joinedAt: '2026-01-02T00:00:00.000Z' } as never);
}
async function organism(id: string, lead: string): Promise<void> {
  const at = '2026-01-02T00:00:00.000Z';
  await storage.createOrganism({
    id, name: `Place ${id}`, description: 'x', type: 'project', interests: [], creatorGhii: lead, createdBy: lead, owners: [lead],
    admins: [], members: [lead], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
  } as never);
  await member(id, lead, 'creator');
}
async function topic(name: string, slug: string, over: Record<string, unknown> = {}): Promise<void> {
  const now = new Date().toISOString();
  const key = `handover.${slug}`;
  const old = await storage.getMemory(ghii(name), key);
  await storage.setMemory({
    key, ownerGaii: ghii(name), visibility: 'owner', tags: [], ttlHours: null, version: (old?.version ?? 0) + 1, createdAt: old?.createdAt ?? now, updatedAt: now,
    value: { type: 'aimeat.handover/v1', title: `About ${slug}`, summary: '', status: 'draft', place: null, markdown: `How ${slug} works.`, sources: [], ...over },
  });
}
const decide = (name: string, slug: string, input: Partial<DecideInput> & { decision: DecideInput['decision'] }) => decideTopic(deps(), caller(name), slug, { lang: 'en', ...input });
const place = (name: string, orgId: string, auth: Record<string, unknown> = {}) => {
  const a = { sub: name, owner: name, roles: ['owner'], scopes: [], ...auth };
  return placeHandover(deps(), { owner: name, principal: a.sub === name ? ghii(name) : a.sub, reader: readerFor(deps(), a) }, orgId);
};
const agent = (name: string) => ({ sub: `claude#${ghii(name)}`, roles: ['agent'], scopes: ['organism:read'] });
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => { if (!(e instanceof HandoverError)) throw e; return { status: e.status, code: e.code }; });

beforeEach(async () => {
  config = { ...loadConfig().config, classificationMode: 'off' };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const n of ['alice', 'bob', 'carol']) await account(n);
  await organism('org1', 'bob');
  await member('org1', 'alice');
});

describe('the document of a handed-over topic', () => {
  beforeEach(async () => {
    config.classificationMode = 'all';
    await hideFromAiOnNode(storage, config.nodeId);
  });
  const docTarget = async (id: string) => memoryTarget('organism:org1', `organism.org1.w.${(await readPlaceState(storage, 'org1')).ws}.shared.handover.${id}.latest`);

  it('keeps the label of its draft, and an AI that may not read it gets no title of it', async () => {
    await topic('alice', 'payroll');
    await topic('alice', 'backups');
    const human = { principal: ghii('alice'), ownerGhii: ghii('alice'), ownerName: 'alice', kind: 'human' as const };
    await setLabel(deps(), human, memoryTarget(ghii('alice'), 'handover.payroll'), { label: HIDDEN_LABEL });
    const { handed_over } = await decide('alice', 'payroll', { decision: 'hand_over', organismId: 'org1' });
    expect((await storage.getContentLabel(await docTarget(handed_over!.id)))?.label).toBe(HIDDEN_LABEL);
    // A topic with no label goes as before, with none.
    const plain = await decide('alice', 'backups', { decision: 'hand_over', organismId: 'org1' });
    expect(await storage.getContentLabel(await docTarget(plain.handed_over!.id))).toBeFalsy();
    expect((await place('bob', 'org1')).documents.map(d => d.title).sort()).toEqual(['About backups', 'About payroll']);
    expect((await place('bob', 'org1', agent('bob'))).documents.map(d => d.title)).toEqual(['About backups']);
  });
});

describe('the decision is about the draft the person read', () => {
  it('a draft written again after the read is not handed over, kept or deleted; the read one is', async () => {
    await topic('alice', 'backups');
    const shown = (await listOwnTopics(deps(), caller('alice'))).topics[0]!;
    await topic('alice', 'backups', { markdown: 'Other words.' });
    for (const decision of ['hand_over', 'keep', 'delete'] as const) {
      expect(await refusal(decide('alice', 'backups', { decision, organismId: 'org1', version: shown.version })), decision).toEqual({ status: 409, code: 'INVALID_INPUT' });
    }
    expect((await readPlaceState(storage, 'org1')).people).toEqual([]);
    const now = (await listOwnTopics(deps(), caller('alice'))).topics[0]!;
    expect(now).toMatchObject({ status: 'draft', markdown: 'Other words.' });
    expect(await decide('alice', 'backups', { decision: 'hand_over', organismId: 'org1', version: now.version })).toMatchObject({ status: 'handed_over' });
  });

  it('usage: a caller that names no version decides as before', async () => {
    await topic('alice', 'backups');
    await topic('alice', 'backups', { markdown: 'Other words.' });
    expect(await decide('alice', 'backups', { decision: 'keep' })).toMatchObject({ status: 'kept' });
  });
});

describe('who reads the handover of an organism', () => {
  it('an agent the organism does not admit gets nothing; its person and a listed agent get what they did', async () => {
    await topic('alice', 'backups');
    await decide('alice', 'backups', { decision: 'hand_over', organismId: 'org1' });
    expect((await place('bob', 'org1', agent('bob'))).documents, 'an open organism admits every agent').toHaveLength(1);
    await storage.updateOrganism('org1', { agentAccess: 'listed', agentGaiis: [`claude#${ghii('bob')}`] } as never);
    expect(await refusal(place('alice', 'org1', agent('alice')))).toEqual({ status: 403, code: 'AGENT_NOT_ADMITTED' });
    expect((await place('alice', 'org1')).documents).toHaveLength(1);
    expect((await place('bob', 'org1', agent('bob'))).lead).toMatchObject({ handed_over: 1 });
  });
});

describe('who writes into the record of an organism', () => {
  it('an account that is no member leaves no line there, also not in an organism that does not exist', async () => {
    for (const [slug, to] of [['one', 'org1'], ['two', 'org1'], ['three', 'nowhere'], ['four', 'nowhere']] as const) await topic('carol', slug, { place: to });
    await decide('carol', 'one', { decision: 'keep' });
    await decide('carol', 'three', { decision: 'delete' });
    expect((await readPlaceState(storage, 'org1')).people).toEqual([]);
    expect(await storage.getMemory('organism:nowhere', 'organism.nowhere.meta.handover')).toBeFalsy();
    expect((await place('bob', 'org1')).lead!.people).toEqual([]);
  });

  it('usage: a member\'s count is written, and one who left still brings it to zero', async () => {
    await topic('alice', 'one', { place: 'org1' });
    await topic('alice', 'two', { place: 'org1' });
    await decide('alice', 'one', { decision: 'keep' });
    expect((await readPlaceState(storage, 'org1')).people).toMatchObject([{ ghii: ghii('alice'), waiting: 1 }]);
    await storage.deleteMembership('org1-alice');
    expect((await place('bob', 'org1')).lead).toMatchObject({ waiting: 1 });
    await decide('alice', 'two', { decision: 'delete' });
    expect((await readPlaceState(storage, 'org1')).people).toMatchObject([{ ghii: ghii('alice'), waiting: 0 }]);
  });
});

describe('the counts a lead and an operator read', () => {
  /** The storage, with the owners of every topic record it gave out. */
  const watched = (seen: Set<string>): Storage => new Proxy(storage, {
    get(target, name) {
      const f = Reflect.get(target, name) as unknown;
      if (typeof f !== 'function') return f;
      return async (...args: unknown[]) => {
        const out = await (f as (...a: unknown[]) => unknown).apply(target, args);
        const rows = Array.isArray(out) ? out : (out as { items?: unknown[] } | null)?.items ?? [];
        for (const r of rows as MemoryRecord[]) if (r?.key?.startsWith?.('handover.')) seen.add(r.ownerGaii);
        return out;
      };
    },
  });

  it('a lead\'s read opens the topics of the members only, and counts active members only', async () => {
    await account('dave'); await account('erin');
    await member('org1', 'dave', 'member', 'invited');
    await member('org1', 'erin', 'member', 'banned');
    for (const n of ['alice', 'carol', 'dave', 'erin']) await topic(n, 'one', { place: 'org1' });
    const seen = new Set<string>();
    const lead = (await placeHandover({ storage: watched(seen), config }, { owner: 'bob', principal: ghii('bob'), reader: readerFor(deps(), { sub: 'bob', owner: 'bob', roles: ['owner'] }) }, 'org1')).lead!;
    expect(lead).toMatchObject({ waiting: 1, people: [{ ghii: ghii('alice'), waiting: 1, handed_over: 0, account: 'open' }] });
    expect([...seen]).toEqual([ghii('alice')]);
  });

  it('one account with thousands of topics hides nobody else\'s from the lead or the operator', async () => {
    for (let i = 0; i < 5001; i++) await topic('carol', `a${i}`);
    await topic('alice', 'zebra', { place: 'org1' });
    expect((await place('bob', 'org1')).lead).toMatchObject({ waiting: 1 });
    expect((await operatorHandover(deps(), 'alice')).people).toMatchObject([{ owner: 'alice', waiting: 1 }]);
    expect((await operatorHandover(deps())).people).toMatchObject([{ owner: 'carol', waiting: 5001 }, { owner: 'alice', waiting: 1 }]);
    expect((await operatorHandover(deps(), 'bob')).people).toMatchObject([{ owner: 'bob', waiting: 0, handed_over: 0 }]);
  }, 120_000);
});

describe('a name that another person has now', () => {
  it('the former person\'s line stays theirs, and the new holder has a line of their own', async () => {
    await topic('alice', 'backups');
    await decide('alice', 'backups', { decision: 'hand_over', organismId: 'org1' });
    await storage.deleteMemory(ghii('alice'), 'handover.backups');
    await storage.deleteMembership('org1-alice');
    await storage.deleteOwner('alice');
    expect((await place('bob', 'org1')).lead!.people).toMatchObject([{ name: 'alice', account: 'gone', handed_over: 1, waiting: 0 }]);

    await new Promise(r => setTimeout(r, 5));
    await account('alice', new Date().toISOString(), 'Alice the Second');
    await member('org1', 'alice');
    await topic('alice', 'keys', { place: 'org1' });
    await topic('alice', 'doors');
    await decide('alice', 'doors', { decision: 'hand_over', organismId: 'org1' });
    const seen = await place('bob', 'org1');
    expect(seen.documents.map(d => [d.title, d.from_name])).toEqual([['About doors', 'Alice the Second'], ['About backups', 'alice']]);
    expect(seen.lead!.people.map(p => [p.name, p.account, p.handed_over, p.waiting])).toEqual([['Alice the Second', 'open', 1, 1], ['alice', 'gone', 1, 0]]);
  });
});
