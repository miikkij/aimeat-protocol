/**
 * @file test/unit/departed-approvals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description withdrawDepartedApprovals (services/team/departed-approvals.ts) on each storage: the sends
 *   and payments a former member's agents wait for are ended and keep no word of what was asked, and
 *   every other approval is as it was. updatePendingApproval writes the prompt on each storage, which a
 *   member's changed suggestion needs too. The leave, the removal and the erasure that call it are in
 *   workplace-membership.test.ts. Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/departed-approvals.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { OrganismRecord, PendingApprovalRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { withdrawDepartedApprovals } from '../../src/services/team/departed-approvals.js';

requirePostgresWhenAsked('departed-approvals');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('the approvals of a former member\'s agents: %s', which => {
  let s: TestStorage;
  let p: People;
  let org: string;
  const file = async (actor: string, action: string, status: PendingApprovalRecord['status'] = 'pending'): Promise<string> => {
    const id = randomUUID();
    await s.createPendingApproval({
      id, organismId: org, actor, action, arguments: { kind: 'send', fingerprint: 'f', summary: 'send a message to carol' }, risk: 'high',
      approverRole: 'owner', prompt: 'send a message to carol', status, createdAt: now(), updatedAt: now(),
    });
    return id;
  };

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    org = randomUUID();
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob], admins: [],
      members: [p.bob, p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
  });

  it('ends what waits for a send or a payment, without what was asked, and touches nothing else', async () => {
    const gone = [];
    for (const action of ['team:send', 'team:pay', 'agent-policy:send', 'agent-policy:pay']) gone.push(await file(p.star, action));
    const kept = [
      await file(p.star, 'team:send', 'approved'), await file(p.star, 'team:delete'), await file(p.star, 'publish'),
      await file(`star#${p.bobGhii}`, 'team:send'),
    ];
    const before = await Promise.all(kept.map(id => s.getPendingApproval(id)));
    expect(await withdrawDepartedApprovals(s, org, p.alice)).toBe(4);
    for (const id of gone) {
      const a = (await s.getPendingApproval(id))!;
      expect(a).toMatchObject({ status: 'rejected', decidedBy: 'system' });
      expect(JSON.stringify(a)).not.toContain('carol');
    }
    expect(await Promise.all(kept.map(id => s.getPendingApproval(id)))).toEqual(before);
    expect(await withdrawDepartedApprovals(s, org, p.alice)).toBe(0);
  });

  it('an update that names a prompt writes it, and one that names none keeps it', async () => {
    const id = await file(p.star, 'publish');
    await s.updatePendingApproval(id, { prompt: 'Two changes' });
    await s.updatePendingApproval(id, { arguments: { ops: 2 } });
    expect((await s.getPendingApproval(id))?.prompt).toBe('Two changes');
  });
});
