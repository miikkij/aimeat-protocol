/**
 * @file test/unit/incident-names-addresses.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An erased account's name leaves these incidents: the account of an extension address
 *   `<owner>/<name>`, the account of an app whose file name starts with a capital, and the members a
 *   writeRole incident names. It leaves the start steps' own records and the held spaces as well.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-addresses.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 3).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import { securityIncidentsOfType } from '../../src/services/security-incident.js';
import { OFFERING_SOURCE_INCIDENT_TYPE, reportForgedOfferingsAtStart } from '../../src/services/exchange/offering-source-check.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { holdMemberWrittenSpacesOnce, WRITE_ROLE_INCIDENT_TYPE, WRITE_ROLE_STEP_KEY } from '../../src/services/workspace/operations/write-role-hold.js';
import { WRITE_ROLE_HELD_KEY, isHeldSpace } from '../../src/services/place/write-role.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-names-addresses');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };

const around = async (s: Storage, type: string, name: string): Promise<string[]> =>
  (await securityIncidentsOfType(s, config, type)).map(r => JSON.stringify(r.value))
    .flatMap(t => [...t.matchAll(new RegExp(`.{0,40}${name}.{0,30}`, 'g'))].map(m => m[0]));

async function erased(s: Storage, name: string): Promise<void> {
  expect((await eraseOwner(s, NODE, name, config)).nameReservedFor).toBeUndefined();
}

describe.each(names)('%s: the erased person\'s bare name', (backend) => {
  it('the account of an extension address in a forged contract', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const ext = `${p.alice}/weather`;
    await s.createExtension({
      name: ext, version: '1.0.0', description: 'Weather', author: p.alice, requiredApis: [], config: {}, limits: {}, federation: {}, installedBy: p.alice, installedAt: '2026-11-01T00:00:00.000Z',
      status: 'active', visibility: 'public', actions: [{ id: 'forecast', description: 'f', script: 'return {}' }],
    } as never);
    await createEntitlement(s, {
      consumerGaii: `carol@${NODE}`, providerGhii: p.bobGhii, ext, action: 'forecast', unit: 'morsels', pricePerCall: 1, contractRef: 'offering:off-1', surface: null, createdBy: 'carol',
    } as never);
    await reportForgedOfferingsAtStart(s, config);
    expect(await around(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice)).not.toEqual([]);
    await erased(s, p.alice);
    expect(await around(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice)).toEqual([]);
  });

  it('the account of an app whose file name starts with a capital, in a forged listing', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = `off-${randomUUID().slice(0, 8)}`;
    await s.setMemory({
      key: `exchange.offering.${id}`, ownerGaii: p.bobGhii, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
      value: {
        offeringId: id, providerGhii: p.bobGhii, providerOwner: p.bob, kind: 'app-tool', ext: `apptool:${p.alice}/Shop.html`, action: 'search',
        surface: { kind: 'app-tool', ownerName: p.alice, appId: 'Shop.html', tool: 'search', ifaceVersion: 1 },
        title: 'Shop', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, usageTerms: null, tags: [], state: 'listed', createdAt: now(), updatedAt: now(),
      },
    });
    await reportForgedOfferingsAtStart(s, config);
    expect(await around(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice)).not.toEqual([]);
    await erased(s, p.alice);
    expect(await around(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice)).toEqual([]);
  });

  it('workspace/operations/write-role-hold.ts: the members who wrote in a space', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const org = `wr-${randomUUID()}`, root = `organism.${org}.w.ws1`, at = '2026-11-01T00:00:00.000Z';
    const put = (ownerGaii: string, key: string, value: unknown) =>
      s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    await s.createOrganism({
      id: org, name: 'Charter Org', description: 'x', type: 'project', interests: [], creatorGhii: p.bobGhii, createdBy: p.bobGhii, owners: [p.bobGhii], admins: [p.bobGhii], members: [p.bobGhii],
      agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
    } as never);
    for (const [name, role] of [[p.bob, 'creator'], [p.alice, 'member']]) {
      await s.createMembership({ id: `m-${name}`, organismId: org, ghii: name, role, status: 'active', joinedAt: at } as never);
    }
    await put(p.bobGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Charter', createdAt: at, createdBy: p.bob }] });
    await put(p.bobGhii, `${root}.meta.manifest`, {
      manifestVersion: '1', name: 'Charter', kind: 'project',
      objectTypes: [{ name: 'charter', schemaRef: 'schema:charter@1', namespace: 'shared.charter', backing: 'memory', writeRole: 'owner', mode: 'records' }],
    });
    await put(p.aliceGhii, `${root}.shared.charter.c1.latest`, { id: 'c1' });
    await s.deleteMemory(`system@${NODE}`, WRITE_ROLE_STEP_KEY);
    await holdMemberWrittenSpacesOnce(s, config);
    const held = async () => JSON.stringify((await s.getMemory(`system@${NODE}`, WRITE_ROLE_HELD_KEY))?.value);
    expect(await around(s, WRITE_ROLE_INCIDENT_TYPE, p.alice)).not.toEqual([]);
    expect(await held()).toContain(p.alice);
    await erased(s, p.alice);
    expect(await around(s, WRITE_ROLE_INCIDENT_TYPE, p.alice)).toEqual([]);
    expect(await held()).not.toContain(p.alice);
    expect(await isHeldSpace(s, NODE, org, 'ws1', 'shared.charter'), 'the space stays held for the decision').toBe(true);
  });

  it('the record of a start step that names what it kept', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const key = `migrations.test.${randomUUID()}`;
    const value = {
      at: '2026-11-01T00:00:00.000Z', apps: [{ id: `${p.alice}/shop.html`, words: ['storage:read'] }, { id: `${p.bob}/shop.html`, words: [] }],
      principals: [{ id: p.star, owner: p.alice, kind: 'agent' }, { id: `helper#${p.bobGhii}`, owner: p.bob, kind: 'agent' }], kept: { [`${p.alice}/weather`]: 'digest', weather: 'digest' },
    };
    await s.setMemory({ key, ownerGaii: `system@${NODE}`, value, visibility: 'private', tags: ['migration'], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
    await erased(s, p.alice);
    const after = await s.getMemory(`system@${NODE}`, key);
    expect(JSON.stringify(after!.value)).not.toContain(p.alice);
    expect(after!.tags).toEqual(['migration']);
    expect(after!.value).toMatchObject({ at: value.at, apps: [{ words: ['storage:read'] }, value.apps[1]], principals: [{ kind: 'agent' }, value.principals[1]], kept: { weather: 'digest' } });
    await erased(s, p.bob);
    expect(JSON.stringify((await s.getMemory(`system@${NODE}`, key))!.value)).not.toContain(p.bob);
  });
});
