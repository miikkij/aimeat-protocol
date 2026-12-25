/**
 * @file test/unit/join-review-removal-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description reviewJoinRequest (services/organism-join-requests/requests.ts, 2026-12-14) says a member
 *   removed while a request is decided "is not written back into the member list". The review reads
 *   the organism inside its lock and writes `[...current.members, request.ghii]` from that read; a
 *   member removal (services/organism/member-remove.ts) does not take the lock, so a removal that lands
 *   after that read and before the write is undone. The commit's own test lands the removal before the
 *   organism read. On both backends.
 * @usage cd aimeat && pnpm exec vitest run test/unit/join-review-removal-window.test.ts
 * @version-history
 *   2026-12-25 — The person who asks to join has an account; no case changed.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 — The removal runs through removeOrganismMember, as an admin's removal does, instead of
 *     direct storage writes; both changes now take the organism's member-list lock.
 *   2026-12-14 — Initial (change-prover run on f5fb43c05).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { decideJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { standingAccount } from '../helpers/standing-account.js';

requirePostgresWhenAsked('join-review-removal-window');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = 'join-window-node';
const config = { nodeId: NODE } as AimeatConfig;
const now = () => new Date().toISOString();

describe.each(names)('%s: join review beside a member removal', provider => {
  it('a member removed after the review read the organism is not written back', async () => {
    const s = providers.get(provider)!;
    const tag = randomUUID().slice(0, 8);
    const org = `org-${tag}`, alice = `alice-${tag}`, carol = `carol-${tag}`, bob = `bob-${tag}`;
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice], admins: [alice],
      members: [alice, carol], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'approval_required', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [i, m] of [alice, carol].entries()) {
      await s.createMembership({ id: `m${i}-${tag}`, organismId: org, ghii: m, role: i === 0 ? 'creator' : 'member', status: 'active', joinedAt: now() });
    }
    const id = randomUUID();
    await standingAccount(s, bob);
    await s.createJoinRequest({ id, organismId: org, ghii: bob, status: 'pending', createdAt: now() });

    // The review's own read of the organism happens inside its lock (the second getOrganism of the
    // decision; the first is the caller's lookup). An admin's removal of carol starts right after it,
    // through the removal service (member-remove.ts), on the same storage the node uses for both, and
    // the review goes on 100 ms later: time enough for a removal that takes no lock to finish.
    let reads = 0;
    let removing: Promise<unknown> | null = null;
    const racing: Storage = new Proxy(s, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'getOrganism') {
          return async (...args: unknown[]) => {
            const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            reads++;
            if (reads === 2) {
              const organism = (await target.getOrganism(org))!;
              removing = removeOrganismMember(racing, config, { organism, callerOwner: alice, targetRaw: carol });
              await new Promise(done => setTimeout(done, 100));
            }
            return r;
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;

    const out = await decideJoinRequest({ storage: racing, config }, org, id, 'approved', { owner: alice, principal: `${alice}@${NODE}` });
    await removing;
    expect(out.ok).toBe(true);
    expect(reads).toBeGreaterThanOrEqual(2);
    const members = (await s.getOrganism(org))!.members;
    expect(await s.getMembership(org, carol)).toBeNull();
    expect(members).toContain(bob);
    expect(members).not.toContain(carol);
  });
});
