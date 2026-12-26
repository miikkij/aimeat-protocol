/**
 * @file test/unit/incident-names-space.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account named like a workspace space changes the space's name in the
 *   writeRole incident of another account's workspace.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-space.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 3).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import { securityIncidentsOfType, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import { holdMemberWrittenSpacesOnce, WRITE_ROLE_INCIDENT_TYPE, WRITE_ROLE_STEP_KEY } from '../../src/services/workspace/operations/write-role-hold.js';

requirePostgresWhenAsked('incident-names-space');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };

describe.each(names)('%s: an account named like a space', (backend) => {
  it('usage: its erasure does not change the space\'s name in another account\'s case', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const org = `wr-${randomUUID()}`, root = `organism.${org}.w.ws1`, at = '2026-11-01T00:00:00.000Z';
    const word = `budget${p.alice.slice(5)}`;
    await s.createOwner({ name: word, displayName: word, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await s.createGHII({ ghii: `${word}@${NODE}`, username: word, nodeId: NODE, ownerName: word, displayName: word, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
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
      objectTypes: [{ name: word, schemaRef: 'schema:budget@1', namespace: 'shared.budget', backing: 'memory', writeRole: 'owner', mode: 'records' }],
    });
    await put(p.aliceGhii, `${root}.shared.budget.c1.latest`, { id: 'c1' });
    await s.deleteMemory(`system@${NODE}`, WRITE_ROLE_STEP_KEY);
    await holdMemberWrittenSpacesOnce(s, config);
    const what = async () => (await securityIncidentsOfType(s, config, WRITE_ROLE_INCIDENT_TYPE))
      .flatMap(r => (r.value as SecurityIncidentValue).entries ?? []).find(e => e.id.startsWith(`${org}/`))!.what;
    const before = await what();
    expect(before).toContain(`the space "${word}" of the workspace "Charter"`);
    expect((await eraseOwner(s, NODE, word, config)).nameReservedFor).toBeUndefined();
    expect(await what()).toBe(before);
  });
});
