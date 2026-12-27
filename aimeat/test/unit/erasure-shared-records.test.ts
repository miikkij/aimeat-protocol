/**
 * @file test/unit/erasure-shared-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing an account (eraseOwner) while records other people or the node keep name the
 *   person or an agent of theirs: a group conversation (as a member, as an invited one, as its
 *   manager), a role in a service an app calls, the list of refused workflow triggers and the lock of
 *   an app move. A deleted account name is released for reuse, so each of these gave the next holder
 *   of the name what the erased person had. Every case holds that another person's entry stays.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-shared-records.test.ts
 *   With PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/erasure-shared-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listGroupInvitations, readGroupFor } from '../../src/services/conversation/group-manage.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import type { AimeatConfig } from '../../src/config.js';
import { NODE, now, people, twoProviders, type People } from './erasure-test-kit.js';

requirePostgresWhenAsked('erasure-shared-records');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const CONFIG = { nodeId: NODE } as AimeatConfig;

describe.each(names)('%s: what other people\'s records say about an erased account', provider => {
  const st = () => storageOf(provider);
  const group = async (over: Record<string, unknown>): Promise<string> => {
    const id = randomUUID();
    await st().createConversation({ id, kind: 'group', subject: 'Trip', participants: [], createdBy: '', invited: [], createdAt: now(), updatedAt: now(), ...over } as never);
    return id;
  };
  const erase = (p: People) => eraseOwner(st(), NODE, p.alice, CONFIG);

  it('a group the person and their agent were members of is closed to the next holder of the name', async () => {
    const p = await people(st());
    const id = await group({ participants: [p.bobGhii, p.aliceGhii, p.scout], createdBy: p.bobGhii });
    await erase(p);
    const after = await st().getConversation(id);
    expect(after?.participants).toEqual([p.bobGhii]);
    expect(await readGroupFor({ storage: st() }, id, p.aliceGhii)).toBeNull();
    expect(await readGroupFor({ storage: st() }, id, p.scout)).toBeNull();
    expect((await readGroupFor({ storage: st() }, id, p.bobGhii))?.you_manage).toBe(true);
  });

  it('an open invitation of the person or their agent goes, another person\'s stays', async () => {
    const p = await people(st());
    const id = await group({ participants: [p.bobGhii], createdBy: p.bobGhii, invited: [p.aliceGhii, p.scout, `carol@${NODE}`] });
    await erase(p);
    expect((await st().getConversation(id))?.invited).toEqual([`carol@${NODE}`]);
    expect(await listGroupInvitations({ storage: st() }, p.aliceGhii)).toEqual([]);
  });

  it('a group the person managed passes to a member who is still there', async () => {
    const p = await people(st());
    const id = await group({ participants: [p.aliceGhii, p.bobGhii], createdBy: p.aliceGhii });
    await erase(p);
    const view = await readGroupFor({ storage: st() }, id, p.bobGhii);
    expect(view).toMatchObject({ manager: p.bobGhii, participants: [p.bobGhii], you_manage: true });
  });

  it('a role in a service an app calls goes with the person and their agent, bob\'s stays', async () => {
    const p = await people(st());
    const appId = `${p.bobGhii}/desk`;
    const give = (kind: 'person' | 'agent', id: string) => ({ service: 'mail', role: 'reader', subject: { kind, id }, by: p.bobGhii, at: now() });
    await updateMscRoles(st(), appId, cur => ({ ...cur, grants: [give('person', p.alice), give('agent', p.scout), give('person', p.bob)] }));
    await erase(p);
    expect((await readMscRoles(st(), appId))?.grants.map(g => g.subject.id)).toEqual([p.bob]);
  });

  it('the node\'s list of refused triggers and the app move lock do not keep the name', async () => {
    const p = await people(st());
    const NODE_RECORDS = `system@${NODE}`;
    const put = (key: string, value: unknown) => st().setMemory({ key, ownerGaii: NODE_RECORDS, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as never);
    await put('workflows.refused', [{ ownerGhii: p.aliceGhii, workflowId: 'w1', runId: 'r1' }, { ownerGhii: p.bobGhii, workflowId: 'w2', runId: 'r2' }]);
    await put(`apps.move-lock.${p.alice}`, { until: 0 });
    await erase(p);
    expect((await st().getMemory(NODE_RECORDS, 'workflows.refused'))?.value).toEqual([{ ownerGhii: p.bobGhii, workflowId: 'w2', runId: 'r2' }]);
    expect(await st().getMemory(NODE_RECORDS, `apps.move-lock.${p.alice}`)).toBeNull();
  });
});
