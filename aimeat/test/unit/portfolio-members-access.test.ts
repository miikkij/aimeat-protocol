/**
 * @file test/unit/portfolio-members-access.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whom GET /v1/portfolio/members names to whom: a member whose page opens for anyone is on
 *   everybody's list, one who keeps the page to signed-in people or to one organism is on the list of
 *   those people, and the owner finds their own row. Each name on a caller's list is a page that opens
 *   for that caller, and none off it does (security review U4-6). The exposure report's own list stays whole.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/portfolio-members-access.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { listMembersFor, listPublishedMembers } from '../../src/services/portfolio/members.js';
import type { OrganismRecord } from '../../src/storage/interface.js';
import { ghiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const CHOIR = 'choir-1';
let node: ProvenanceUnitNode;
const token: Record<string, string> = {};

/** The names on this caller's list, and the total the answer states. */
async function listed(who?: string): Promise<string[]> {
  const r = await node.call('/v1/portfolio/members', who ? { token: token[who] } : {});
  expect(r.status).toBe(200);
  expect(r.body.data.total).toBe(r.body.data.members.length);
  return (r.body.data.members as Array<{ username: string }>).map(m => m.username).sort();
}

beforeAll(async () => {
  node = await provenanceUnitNode((config, storage) => [portfolioRouter(config, storage)], { publishGate: 'off' });
  // Every account is made before the first read: the list is cached for a minute.
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) token[name] = await node.owner(name);
  const at = new Date().toISOString();
  await node.storage.createOrganism({
    id: CHOIR, name: 'Harbour Choir', description: '', type: 'community', interests: [], creatorGhii: 'carol', createdBy: 'carol', owners: ['carol'], admins: [], members: ['carol', 'dave'],
    agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false }, memoryNamespace: `organism.${CHOIR}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  for (const [name, role] of [['carol', 'creator'], ['dave', 'member']] as const) {
    await node.storage.createMembership({ id: `m-${name}`, organismId: CHOIR, ghii: name, role, status: 'active', joinedAt: at } as never);
  }
  const settings = async (name: string, body: Record<string, unknown>) =>
    expect((await node.call('/v1/portfolio/config', { method: 'PUT', token: token[name], body })).status).toBe(200);
  await settings('alice', { enabled: true });
  await settings('bob', { enabled: true, access: 'signed-in' });
  await settings('carol', { enabled: true, access: `organism:${CHOIR}` });
  await settings('erin', { enabled: false });
  token['bot-of-dave'] = await node.agent('helper', 'dave', ['memory:read']);
  token['app-of-erin'] = await node.app('erin', 'notes.html', ['memory:read']);
}, 60_000);
afterAll(async () => { await node.close(); });

describe('the member list', () => {
  it('names to a visitor with no account only the members whose page opens for anyone', async () => {
    expect(await listed()).toEqual(['alice']);
  });

  it('names to a signed-in person also those who keep the page to signed-in people', async () => {
    expect(await listed('erin')).toEqual(['alice', 'bob']);
    expect(await listed('app-of-erin')).toEqual(['alice', 'bob']);
  });

  it('names to a member of the organism, and to their agent, also those who keep the page to it', async () => {
    expect(await listed('dave')).toEqual(['alice', 'bob', 'carol']);
    expect(await listed('bot-of-dave')).toEqual(['alice', 'bob', 'carol']);
  });

  it('always holds the own row of the person who asks', async () => {
    expect(await listed('bob')).toEqual(['alice', 'bob']);
    expect(await listed('carol')).toEqual(['alice', 'bob', 'carol']);
  });

  it('agrees with the pages: a name is listed when the page opens for the caller, and only then', async () => {
    for (const who of [undefined, 'alice', 'bob', 'carol', 'dave', 'erin']) {
      const names = await listed(who);
      for (const page of ['alice', 'bob', 'carol', 'erin']) {
        const { status } = await node.call(`/v1/portfolio/data/${page}`, who ? { token: token[who] } : {});
        expect(status === 200, `${page} for ${who ?? 'a visitor'}: ${status}`).toBe(names.includes(page));
      }
    }
  });

  it('names nobody to a visitor on a node whose content is for signed-in people', async () => {
    const closed = { ...node.config, contentAccess: 'signed-in' } as typeof node.config;
    expect(await listMembersFor(node.storage, closed, undefined)).toEqual([]);
    expect(await listMembersFor(node.storage, closed, { sub: 'anonymous', owner: 'anonymous', anonymous: true })).toEqual([]);
    expect((await listMembersFor(node.storage, closed, { sub: 'erin', owner: 'erin' })).map(m => m.username).sort()).toEqual(['alice', 'bob']);
  });

  it('takes a person of another node with the same name for a stranger', async () => {
    const seen = await listMembersFor(node.storage, node.config, { sub: 'carol@other-node', owner: 'carol@other-node', federated: true });
    expect(seen.map(m => m.username)).toEqual(['alice']);
  });

  it('leaves the list the exposure report reads whole', async () => {
    expect((await listPublishedMembers(node.storage)).map(m => m.ghii).sort()).toEqual([ghiiOf('alice'), ghiiOf('bob'), ghiiOf('carol')]);
  });
});
