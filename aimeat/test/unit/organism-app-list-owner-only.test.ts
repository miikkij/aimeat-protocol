/**
 * @file test/unit/organism-app-list-owner-only.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app only its owner opens, bound to an organism, on the organism's app list and on the
 *   caller's list of their organisms' apps: a plain member has no row for it, the organism's managers keep
 *   the row with the filename in place of the app's name and icon, and the app's owner sees their own row
 *   as it is (services/app/organism-binding/service.ts; Jouni, 2026-12-28).
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-app-list-owner-only.test.ts
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { newAppId } from '../../src/utils/app-id.js';
import { bindApp, myOrganismApps, organismApps, requestBinding, unbindApp } from '../../src/services/app/organism-binding/service.js';

const N = 'organism-list-test';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-works';
const config = { nodeId: N, baseUrl: 'http://localhost:40050', appTransferOfferDays: 14, appSpaceOrganismQuotaMb: 100 } as AimeatConfig;
let sqlite: SqliteStorage;
const deps = () => ({ storage: sqlite as unknown as Storage, config });
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, deps().storage);
/** An agent that reads the lists and changes nothing. */
const reader = (name: string) => callerFromAuth({ sub: `scout#${name}@${N}`, owner: name, roles: ['agent'], scopes: ['memory:read'] }, N, deps().storage);
const ids: Record<string, string> = {};

/** alice made the organism, erin is an admin, bob and carol are members; bob's `diary.html` opens for bob only. */
beforeEach(async () => {
  sqlite = new SqliteStorage(':memory:');
  const s = deps().storage;
  for (const name of ['alice', 'bob', 'carol', 'erin']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await s.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT });
    await s.createAgent({ name: 'scout', owner: name, gaii: `scout#${name}@${N}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [], createdAt: AT, lastSeen: AT } as never);
  }
  await s.createOrganism({
    id: ORG, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: ['erin'], members: ['alice', 'bob', 'carol', 'erin'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as never);
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member'], ['carol', 'member'], ['erin', 'admin']] as const) {
    await s.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: AT } as never);
  }
  for (const [filename, name] of [['diary.html', 'My private diary'], ['tool.html', 'Shared tool'], ['asked.html', 'Asked for']] as const) {
    await s.createApp({
      ownerGaii: `bob@${N}`, ownerName: 'bob', filename, versionNumber: 1,
      manifest: { name, icon: 'D', description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'bob', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: AT,
    } as never);
    ids[filename] = (await s.ensureAppIdentity({ ownerGhii: `bob@${N}`, ownerName: 'bob', filename, appId: newAppId(), createdAt: AT })).appId;
  }
  for (const filename of ['diary.html', 'tool.html']) await bindApp(deps(), (await s.getAppIdentity(ids[filename]!))!, (await s.getOrganism(ORG))!, `alice@${N}`);
  await requestBinding(deps(), { caller: person('bob'), appId: ids['asked.html']!, organismId: ORG });
  await close('owner');
});
afterEach(() => { sqlite.close(); });

const close = async (access: string | null) => { for (const f of ['diary.html', 'asked.html']) await deps().storage.setAppAccess(`bob@${N}`, f, access); };

type List = Extract<Awaited<ReturnType<typeof organismApps>>, { ok: true }>;
/** The rows of both lists, which are to agree: "filename name icon" of the apps, and the filenames asked for. */
const rows = async (caller: ReturnType<typeof person>) => {
  const one = await organismApps(deps(), { caller, organismId: ORG }) as List;
  const mine = await myOrganismApps(deps(), { caller });
  expect(mine.ok && mine.organisms.map(o => o.apps)).toEqual([one.apps]);
  expect(mine.ok && mine.organisms.map(o => o.requests)).toEqual([one.requests]);
  return { apps: one.apps.map(a => `${a.filename} ${a.name} ${a.icon}`).sort(), asked: one.requests.map(r => r.filename) };
};

describe('an app only its owner opens, on its organism\'s app list', () => {
  it.each([['a member', person], ['a member\'s agent', reader]])('%s has no row for it', async (_name, as) => {
    expect(await rows(as('carol'))).toEqual({ apps: ['tool.html Shared tool D'], asked: [] });
  });

  it.each([['the creator', 'alice', person], ['an admin', 'erin', person], ['an admin\'s agent that reads', 'erin', reader]] as const)('%s keeps the row, with the filename for the name', async (_name, who, as) => {
    expect(await rows(as(who))).toEqual({ apps: ['diary.html diary.html null', 'tool.html Shared tool D'], asked: ['asked.html'] });
  });

  it.each([['the app\'s owner', person], ['the app owner\'s agent', reader]])('use kept: %s sees it with its name', async (_name, as) => {
    expect(await rows(as('bob'))).toEqual({ apps: ['diary.html My private diary D', 'tool.html Shared tool D'], asked: ['asked.html'] });
  });

  it('use kept: a manager unbinds it from the row, and every member sees it again when it opens', async () => {
    await close(`organism:${ORG}`);
    expect(await rows(person('carol'))).toEqual({ apps: ['diary.html My private diary D', 'tool.html Shared tool D'], asked: ['asked.html'] });
    await close('owner');
    const list = await organismApps(deps(), { caller: person('alice'), organismId: ORG }) as List;
    const row = list.apps.find(a => a.filename === 'diary.html')!;
    expect(row).toMatchObject({ owner: 'bob', responsible: 'bob', builders: null });
    expect((await unbindApp(deps(), { caller: person('alice'), appId: row.app_id })).ok).toBe(true);
    expect((await deps().storage.getAppIdentity(row.app_id))?.organismId).toBeNull();
  });
});
