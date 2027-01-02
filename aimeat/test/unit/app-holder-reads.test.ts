/**
 * @file test/unit/app-holder-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads what a person holds and with whom: the offers of their apps, the organism an
 *   app belongs to, and the erasure plan of the account. The person reads it, and so does their own
 *   agent; an app's own token, an ecosystem app and a visitor from another node do not, whatever words
 *   they carry. Below HTTP on SQLite in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-holder-reads.test.ts
 * @version-history
 *   2027-01-02 — Initial. Red on the old code: an app's token and an ecosystem app read the offers and the
 *     organism, and an ecosystem app passed the erasure plan's test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { newAppId } from '../../src/utils/app-id.js';
import { bindApp, bindingStatus } from '../../src/services/app/organism-binding/service.js';
import { listTransfers } from '../../src/services/app/transfer/service.js';
import { writeOffer } from '../../src/services/app/transfer/internal/offers.js';
import { mayReadErasurePlan } from '../../src/services/app/transfer/erasure-plan.js';

const N = 'holder-reads-test';
const config = { nodeId: N, baseUrl: 'http://localhost:40050', appTransferOfferDays: 14, appSpaceOrganismQuotaMb: 100 } as AimeatConfig;
const ORG = 'org-works';
const WORDS = ['memory:read', 'app:write'];
let storage: SqliteStorage;
let appId = '';
const deps = () => ({ storage: storage as Storage, config });

/** The principals that act in `name`'s account. */
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
const agent = (name: string, scopes: string[] = WORDS) => callerFromAuth({ sub: `helper#${name}@${N}`, owner: name, roles: ['agent'], scopes }, N, storage);
const appToken = (name: string) => callerFromAuth({ sub: `${name}@${N}`, owner: name, roles: ['app'], scopes: WORDS, app: 'dave/other.html' }, N, storage);
const ecosystem = (name: string) => callerFromAuth({ sub: `eco:news#${name}@${N}`, owner: name, roles: ['ecosystem'], scopes: WORDS }, N, storage);
const visitor = (name: string) => callerFromAuth({ sub: `${name}@other-node`, owner: `${name}@other-node`, roles: ['federated'], scopes: WORDS, federated: true }, N, storage);

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createOrganism({
    id: ORG, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: [], members: ['alice', 'bob', 'carol'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
  } as OrganismRecord);
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member'], ['carol', 'member']] as const) {
    await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
  }
  await storage.createApp({
    ownerGaii: `bob@${N}`, ownerName: 'bob', filename: 'tool.html', versionNumber: 1,
    manifest: { name: 'Tool', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'bob', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  const app = await storage.ensureAppIdentity({ ownerGhii: `bob@${N}`, ownerName: 'bob', filename: 'tool.html', appId: newAppId(), createdAt: now });
  appId = app.appId;
  await bindApp(deps(), app, (await storage.getOrganism(ORG))!, `alice@${N}`);
  await writeOffer(storage, {
    appId, filename: 'tool.html', from: { ownerGhii: `bob@${N}`, ownerName: 'bob' }, to: { ownerGhii: `carol@${N}`, ownerName: 'carol' },
    choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, note: 'for you', offeredBy: `bob@${N}`,
    offeredAt: now, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
});
afterEach(() => { storage.close(); });

const offers = async (caller: CallerContext) => listTransfers(deps(), { caller });
const status = async (caller: CallerContext) => bindingStatus(deps(), { caller, appId });

describe('an app\'s own token, an ecosystem app and a visitor', () => {
  it('read no offers of the person', async () => {
    for (const caller of [appToken('carol'), ecosystem('carol'), visitor('carol')]) {
      const out = await offers(caller);
      expect(out, caller.kind).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
      expect(JSON.stringify(out)).not.toContain('tool.html');
    }
  });

  it('read no organism of an app the person is a co-member of', async () => {
    for (const caller of [appToken('carol'), ecosystem('carol'), visitor('carol')]) {
      const out = await status(caller);
      expect(out, caller.kind).toMatchObject({ ok: false, status: 404 });
      expect(JSON.stringify(out)).not.toContain('Works');
    }
  });

  it('read no erasure plan', () => {
    for (const caller of [appToken('bob'), ecosystem('bob'), visitor('bob')]) expect(mayReadErasurePlan(caller), caller.kind).toBe(false);
    expect(mayReadErasurePlan(agent('bob', ['task:read'])), 'an agent without the word').toBe(false);
  });
});

describe('the person and their own agent (use kept)', () => {
  it('read the offers made to them and by them', async () => {
    for (const caller of [person('carol'), agent('carol'), agent('carol', [])]) {
      const out = await offers(caller);
      expect(out.ok && out.incoming.map(o => [o.app_id, o.note])).toEqual([[appId, 'for you']]);
    }
    const mine = await offers(person('bob'));
    expect(mine.ok && mine.outgoing.map(o => o.app_id)).toEqual([appId]);
  });

  it('read the organism of an app as its owner and as a member', async () => {
    for (const caller of [person('bob'), agent('bob'), person('carol'), agent('carol', [])]) {
      const out = await status(caller);
      expect(out.ok && out.organism).toEqual({ id: ORG, name: 'Works' });
    }
  });

  it('read the erasure plan', () => {
    expect(mayReadErasurePlan(person('bob'))).toBe(true);
    expect(mayReadErasurePlan(agent('bob'))).toBe(true);
  });
});
