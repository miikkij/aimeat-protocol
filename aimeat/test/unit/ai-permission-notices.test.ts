/**
 * @file test/unit/ai-permission-notices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One read of an AI can meet material of several organisms and workspaces, and each can keep
 *   it from that AI. The AI is told of each place that kept something back, with that place's own words and
 *   managers (classification/permission-gate.ts notice), up to the number the answer holds. A place its
 *   person is no member of is not named.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-permission-notices.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { changeAiPermission } from '../../src/services/ai-permission-record/record.js';
import { requestContext, type BarredNotice } from '../../src/utils/request-context.js';
import { ORG, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const AT = new Date().toISOString();
const NONE = { allow: 'none', programs: [], given_by: '', until: null, note: '', by: 'dave', at: AT };

/** Another organism of dave's with these members, whose material no AI may use. */
async function closedOrganism(id: string, members: string[]): Promise<void> {
  await w.storage.createOrganism({
    id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: 'dave', admins: ['dave'], members, agentGaiis: [], boardId: `b-${id}`,
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: AT, updatedAt: AT,
  } as unknown as OrganismRecord);
  for (const name of members) await w.storage.createMembership({ id: `m-${id}-${name}`, organismId: id, ghii: name, role: name === 'dave' ? 'creator' : 'member', status: 'active', joinedAt: AT } as OrganismMembershipRecord);
  await close(id);
}
const close = (org: string, ws?: string) => changeAiPermission(w.storage, org, (live) => {
  if (ws) live.workspaces[ws] = NONE as never; else live.organism = NONE as never;
  return [];
});
const key = (org: string, ws: string, id: string) => `organism.${org}.w.${ws}.shared.notes.${id}.latest`;

/** What carol's AI is told after one read of these records, and what it was shown. */
async function read(keys: string[]): Promise<{ told: BarredNotice[]; shown: string[] }> {
  const ctx = { requestId: 'r', scope: { open: true } } as never as { barred?: BarredNotice[] };
  const auth = { sub: `claude#${ghii('carol')}`, owner: 'carol', roles: ['agent'], scopes: ['memory:read'] };
  const shown = await requestContext.run(ctx as never, () => readerFor(w.deps, auth).show(keys, k => memoryTarget(ghii('dave'), k)));
  return { told: ctx.barred ?? [], shown };
}

beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(() => { w.close(); });

describe('an AI is told of every place that kept material from it', () => {
  it('one read over two organisms names both', async () => {
    await close(ORG);
    await closedOrganism('org-harbour', ['dave', 'carol']);
    const { told, shown } = await read([key(ORG, WS, 'a'), key(ORG, WS, 'b'), key('org-harbour', 'ws-h', 'c')]);
    expect(shown).toEqual([]);
    expect(told.map(n => n.organism_id).sort()).toEqual(['org-harbour', ORG].sort());
  });

  it('two workspaces of one organism, each with a rule, are both named', async () => {
    await close(ORG, 'ws-one');
    await close(ORG, 'ws-two');
    const { told } = await read([key(ORG, 'ws-one', 'a'), key(ORG, 'ws-two', 'b')]);
    expect(told.map(n => n.ws).sort()).toEqual(['ws-one', 'ws-two']);
  });

  it('KEPT: the organism of others is not named, and one place is named once', async () => {
    await closedOrganism('org-others', ['dave']);
    await close(ORG);
    const { told } = await read([key('org-others', 'ws-o', 'x'), key(ORG, WS, 'a'), key(ORG, WS, 'b')]);
    expect(told.map(n => n.organism_id)).toEqual([ORG]);
  });

  it('KEPT: at most five are named', async () => {
    for (let i = 0; i < 7; i++) await closedOrganism(`org-${i}`, ['dave', 'carol']);
    const { told } = await read(Array.from({ length: 7 }, (_, i) => key(`org-${i}`, 'ws', 'a')));
    expect(told).toHaveLength(5);
  });
});
