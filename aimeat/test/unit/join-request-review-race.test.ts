/**
 * @file test/unit/join-request-review-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two decisions of an organism's join requests at the same moment
 *   (services/organism-join-requests/requests.ts decideJoinRequest, which POST
 *   /v1/organisms/:id/join-requests/:requestId/review and aimeat_organism_join_request_review call), on
 *   both backends. F-8af25e9954: the request's status was checked before the write and the organism's
 *   member list was written from the copy read before the decision, so an approve and a reject of one
 *   request both applied, two approvals passed the member limit together, and a member removed
 *   meanwhile came back. The reads are slowed so the two decisions interleave the way two approvers
 *   (or a double press and an agent) do.
 *
 *   FAIL FIRST, 2026-12-14: against the source before this change, the three race tests were red on
 *   SQLite; the approval that makes a member passed before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/join-request-review-race.test.ts
 * @version-history
 *   2026-12-25 — The person who asks to join has an account; no case changed.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 — Initial (security review m10, F-8af25e9954).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { decideJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import { standingAccount } from '../helpers/standing-account.js';

requirePostgresWhenAsked('join-request-review-race');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = 'join-race-node';
const config = { nodeId: NODE } as AimeatConfig;
const now = () => new Date().toISOString();

/** The storage with the request read and the member count slowed after they read, so two decisions
 *  both read before either writes. */
function slowed(s: Storage, onRead?: () => Promise<void>): Storage {
  return new Proxy(s, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (prop === 'getJoinRequest' || prop === 'listMembers') {
        return async (...args: unknown[]) => {
          const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          if (prop === 'getJoinRequest') await onRead?.();
          await new Promise(res => setTimeout(res, 30));
          return r;
        };
      }
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as Storage;
}

describe.each(names)('%s: join request review', provider => {
  /** An organism of alice's with these members (each name gets the test's tag). */
  async function organism(s: Storage, maxMembers: number, memberNames: string[]): Promise<{ org: string; alice: string; tag: string }> {
    const tag = randomUUID().slice(0, 8);
    const members = memberNames.map(n => `${n}-${tag}`);
    const org = `org-${tag}`;
    const alice = `alice-${tag}`;
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice], admins: [alice],
      members: [alice, ...members], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'approval_required', maxMembers, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [i, m] of [alice, ...members].entries()) {
      await s.createMembership({ id: `m${i}-${tag}`, organismId: org, ghii: m, role: i === 0 ? 'creator' : 'member', status: 'active', joinedAt: now() });
    }
    return { org, alice, tag };
  }
  const request = async (s: Storage, org: string, ghii: string) => {
    const id = randomUUID();
    await standingAccount(s, ghii);
    await s.createJoinRequest({ id, organismId: org, ghii, status: 'pending', createdAt: now() });
    return id;
  };

  it('a reviewer approves a request and the person is an active member, listed by the organism', async () => {
    const s = providers.get(provider)!;
    const { org, alice, tag } = await organism(s, 10, []);
    const bob = `bob-${tag}`;
    const id = await request(s, org, bob);
    const out = await decideJoinRequest({ storage: s, config }, org, id, 'approved', { owner: alice, principal: `${alice}@${NODE}` });
    expect(out.ok).toBe(true);
    expect((await s.getJoinRequest(id))?.status).toBe('approved');
    expect((await s.getMembership(org, bob))?.status).toBe('active');
    expect((await s.getOrganism(org))?.members).toContain(bob);
  });

  it('an approve and a reject of one request at once: one applies, the other is 409 ALREADY_REVIEWED', async () => {
    const s = providers.get(provider)!;
    const { org, alice, tag } = await organism(s, 10, []);
    const bob = `bob-${tag}`;
    const id = await request(s, org, bob);
    const deps = { storage: slowed(s), config };
    const by = { owner: alice, principal: `${alice}@${NODE}` };
    const [a, b] = await Promise.all([
      decideJoinRequest(deps, org, id, 'approved', by),
      decideJoinRequest(deps, org, id, 'rejected', by),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const refused = (a.ok ? b : a) as { code: string };
    expect(refused.code).toBe('ALREADY_REVIEWED');
    // What was stored agrees with the decision that applied.
    const status = (await s.getJoinRequest(id))?.status;
    const member = (await s.getMembership(org, bob))?.status === 'active';
    expect({ status, member }).toEqual(a.ok ? { status: 'approved', member: true } : { status: 'rejected', member: false });
  });

  it('two approvals at once cannot pass the member limit', async () => {
    const s = providers.get(provider)!;
    const { org, alice, tag } = await organism(s, 2, []);
    const [bob, dan] = [`bob-${tag}`, `dan-${tag}`];
    const [r1, r2] = [await request(s, org, bob), await request(s, org, dan)];
    const deps = { storage: slowed(s), config };
    const by = { owner: alice, principal: `${alice}@${NODE}` };
    const out = await Promise.all([decideJoinRequest(deps, org, r1, 'approved', by), decideJoinRequest(deps, org, r2, 'approved', by)]);
    expect(out.filter(o => o.ok)).toHaveLength(1);
    expect((out.find(o => !o.ok) as { code: string }).code).toBe('CAPACITY_FULL');
    expect(await s.listMembers(org, { status: 'active' })).toHaveLength(2);
  });

  it('a member removed while a request is decided is not written back into the member list', async () => {
    const s = providers.get(provider)!;
    const { org, alice, tag } = await organism(s, 10, ['carol']);
    const carol = `carol-${tag}`, bob = `bob-${tag}`;
    const id = await request(s, org, bob);
    // The removal lands after the review read the organism and before it writes the list, as
    // services/organism/member-remove.ts writes it.
    const deps = {
      storage: slowed(s, async () => {
        const o = (await s.getOrganism(org))!;
        await s.updateOrganism(org, { members: o.members.filter(m => m !== carol), updatedAt: now() });
      }),
      config,
    };
    const out = await decideJoinRequest(deps, org, id, 'approved', { owner: alice, principal: `${alice}@${NODE}` });
    expect(out.ok).toBe(true);
    const members = (await s.getOrganism(org))!.members;
    expect(members).toContain(bob);
    expect(members).not.toContain(carol);
  });
});
