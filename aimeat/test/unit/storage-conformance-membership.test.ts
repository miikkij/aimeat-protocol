/**
 * @file test/unit/storage-conformance-membership.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two writes that change a list of names without undoing a change made at the same moment, on
 *   both providers: changeConversation decides a group's members from the row as it is at the write, and
 *   takeAgentOffAutomationRecipes takes one name out of an owner's
 *   recipes in one statement. Each case runs on every configured provider and, where both run, requires
 *   the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach · group / recipe · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-membership.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 9).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { sameJson } from '../helpers/same-json.js';

const SQLITE_PATH = `./test/.conformance-membership-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);
const NODE = 'conformance-node';
const [ALICE, BOB, CAROL] = ['alice', 'bob', 'carol'].map(n => `${n}${RUN}@${NODE}`) as [string, string, string];
const AT = '2026-12-01T00:00:00.000Z';

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage) => Promise<T>): Promise<T> {
  const answers: T[] = [];
  for (const { storage } of provs) answers.push(await fn(storage));
  for (const v of answers.slice(1)) expect(v).toEqual(answers[0]);
  return answers[0]!;
}

async function group(s: Storage, name: string, over: Record<string, unknown> = {}): Promise<string> {
  const id = `${name}-${RUN}`;
  await s.createConversation({ id, kind: 'group', subject: name, participants: [ALICE, BOB, CAROL], createdBy: ALICE, invited: [], createdAt: AT, updatedAt: AT, ...over } as never);
  return id;
}
const membershipOf = async (s: Storage, id: string) => {
  const c = (await s.getConversation(id))!;
  return { participants: c.participants, invited: c.invited ?? [], createdBy: c.createdBy, subject: c.subject ?? null };
};

describe('changeConversation', () => {
  it('ten changes side by side are all kept, and one that decides nothing changes nothing', async () => {
    const out = await onEach(async s => {
      const id = await group(s, 'race');
      await Promise.all(Array.from({ length: 10 }, (_, i) => s.changeConversation(id, c => ({ participants: [...c.participants, `m${i}@${NODE}`] }))));
      const kept = await membershipOf(s, id);
      await s.changeConversation(id, () => null);
      const same = sameJson(await membershipOf(s, id), kept);
      return { members: [...kept.participants].sort(), createdBy: kept.createdBy, same, missing: await s.changeConversation(`missing-${RUN}`, () => ({ participants: [] })) };
    });
    expect(out).toEqual({
      members: [ALICE, BOB, CAROL, ...Array.from({ length: 10 }, (_, i) => `m${i}@${NODE}`)].sort(), createdBy: ALICE, same: true, missing: null,
    });
  });
});

describe('takeAgentOffAutomationRecipes', () => {
  const recipe = (owner: string, app: string, agents: string[], over: Record<string, unknown> = {}) => ({
    id: `${owner}-${app}-${RUN}`, owner: `${owner}${RUN}`, app, trigger: { kind: 'data-published', keyGlob: 'news.*' }, agents,
    organism: null, email: true, requireApproval: true, enabled: true, createdAt: AT, updatedAt: AT, ...over,
  }) as never;
  const agentsOf = async (s: Storage, owner: string) => Object.fromEntries(
    (await s.listAutomationRecipesByOwner(`${owner}${RUN}`)).map(r => [r.app, r.agents]).sort());

  it('takes the name out of each of the owner\'s recipes and changes nothing else', async () => {
    const out = await onEach(async s => {
      await s.upsertAutomationRecipe(recipe('erin', 'one', ['scout', 'painter']));
      await s.upsertAutomationRecipe(recipe('erin', 'two', ['scout']));
      await s.upsertAutomationRecipe(recipe('erin', 'three', ['scout2', 'my-scout'], { enabled: false }));
      await s.upsertAutomationRecipe(recipe('erin', 'four', []));
      await s.upsertAutomationRecipe(recipe('frank', 'one', ['scout']));
      const count = await s.takeAgentOffAutomationRecipes(`erin${RUN}`, 'scout');
      const one = (await s.getAutomationRecipe(`erin${RUN}`, 'one'))!;
      return {
        count, erin: await agentsOf(s, 'erin'), frank: await agentsOf(s, 'frank'),
        one: { trigger: one.trigger, email: one.email, requireApproval: one.requireApproval, enabled: one.enabled, organism: one.organism, createdAt: one.createdAt, touched: one.updatedAt > AT },
        untouched: (await s.getAutomationRecipe(`erin${RUN}`, 'three'))!.updatedAt === AT,
        again: await s.takeAgentOffAutomationRecipes(`erin${RUN}`, 'scout'),
      };
    });
    expect(out).toEqual({
      count: 2, erin: { one: ['painter'], two: [], three: ['scout2', 'my-scout'], four: [] }, frank: { one: ['scout'] },
      one: { trigger: { kind: 'data-published', keyGlob: 'news.*' }, email: true, requireApproval: true, enabled: true, organism: null, createdAt: AT, touched: true },
      untouched: true, again: 0,
    });
  });

  it('beside a save that turns the recipe off, the recipe ends up off', async () => {
    const out = await onEach(async s => {
      const seen: unknown[] = [];
      for (let i = 0; i < 10; i++) {
        const app = `race${i}`;
        await s.upsertAutomationRecipe(recipe('grace', app, ['scout', 'painter']));
        await Promise.all([
          s.upsertAutomationRecipe(recipe('grace', app, ['painter'], { enabled: false })),
          s.takeAgentOffAutomationRecipes(`grace${RUN}`, 'scout'),
        ]);
        const now = (await s.getAutomationRecipe(`grace${RUN}`, app))!;
        seen.push({ enabled: now.enabled, agents: now.agents });
      }
      return seen;
    });
    expect(out).toEqual(Array.from({ length: 10 }, () => ({ enabled: false, agents: ['painter'] })));
  });
});
