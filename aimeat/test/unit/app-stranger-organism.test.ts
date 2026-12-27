/**
 * @file test/unit/app-stranger-organism.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An unlisted app behind a code, open to one organism: a member of that organism, whom the
 *   app's own setting admits, reads what describes the app; an account outside it does not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-stranger-organism.test.ts
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { mayOpenApp } from '../../src/services/app-access/access.js';
import { gatesRefusal, type AppReader } from '../../src/services/app-access/read-gate.js';
import { appReadRefusal } from '../../src/services/app-rights/stranger-gate.js';

const NODE = 'unit-node';
const config = { nodeId: NODE, baseUrl: 'http://localhost' } as unknown as AimeatConfig;
const now = new Date().toISOString();
let sqlite: SqliteStorage;
let storage: Storage;
const app = {
  ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename: 'team.html', versionNumber: 1, access: 'organism:org-1',
  accessCode: 'Quiet-code-771', parked: true, listing: 'unlisted', manifest: { name: 'Team' }, createdAt: now,
} as unknown as AppRecord;
const reader = (name: string): AppReader => ({
  auth: { sub: name, owner: name, roles: ['owner'] } as never, viewerOwner: async () => name, operatorReads: async () => false,
});

beforeEach(async () => {
  sqlite = new SqliteStorage(':memory:');
  storage = sqlite as unknown as Storage;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'dGVzdA==', roles: ['owner'], createdAt: now });
  }
  await storage.createOrganism({
    id: 'org-1', name: 'Team', description: '', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: [], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-1', createdAt: now, updatedAt: now,
  } as never);
  await storage.createMembership({ id: 'm-1', organismId: 'org-1', ghii: 'bob', role: 'member', status: 'active', joinedAt: now, createdAt: now } as never);
});
afterEach(async () => { await sqlite.close(); });

describe('an unlisted app behind a code, open to one organism', () => {
  it('a member of the organism reads its versions, forks and lineage', async () => {
    const bob = reader('bob');
    expect(await mayOpenApp(storage, config, app, bob.auth as never)).toBe(true);
    expect(await gatesRefusal(storage, config, app, app, bob, 'missing')).toBeNull();
    expect(await appReadRefusal(storage, config, app, app, bob, 'missing')).toBeNull();
  });
});

describe('an app only its owner opens', () => {
  const own = { ...app, access: 'owner', accessCode: null, listing: 'listed', parked: false } as unknown as AppRecord;
  const signedOut: AppReader = { auth: undefined as never, viewerOwner: async () => '', operatorReads: async () => false };
  const answer = async (who: AppReader) => (await appReadRefusal(storage, config, own, own, who, 'missing'))?.status ?? 200;

  it('opens for the owner; a signed-out caller is asked to sign in, and an account is told there is no such app', async () => {
    expect([await answer(reader('alice')), await answer(signedOut), await answer(reader('dora'))]).toEqual([200, 401, 404]);
    expect(await answer({ ...reader('dora'), operatorReads: async () => true })).toBe(200);
  });

  it('opens for nobody when the record carries no owner', async () => {
    expect(await mayOpenApp(storage, config, { access: 'owner' }, reader('alice').auth as never)).toBe(false);
  });
});

describe('the same app, open to more than one organism', () => {
  const open = (access: string | null) => ({ ...app, access }) as unknown as AppRecord;
  const answer = async (access: string | null, name: string) => (await appReadRefusal(storage, config, open(access), open(access), reader(name), 'missing'))?.status ?? 200;

  it('being signed in is no relation to it', async () => {
    expect([await answer('signed-in', 'bob'), await answer(null, 'bob')]).toEqual([404, 404]);
  });

  it('a member of the organism it belongs to reads it, and nobody else does', async () => {
    await storage.ensureAppIdentity({ ownerGhii: app.ownerGaii, ownerName: 'alice', filename: 'team.html', appId: 'app-1', createdAt: now });
    await storage.setAppOrganism('app-1', 'org-1');
    expect([await answer(null, 'bob'), await answer(null, 'dora')]).toEqual([200, 404]);
  });
});
