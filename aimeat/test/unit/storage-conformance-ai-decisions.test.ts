/**
 * @file test/unit/storage-conformance-ai-decisions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI decision store on both providers, compared as a sequence: a decision is
 *   written, a review is set on it, and listReviewedAiDecisions answers the reviewed decisions only,
 *   newest decision first, for one owner or for every owner, within its limit and before its cursor.
 *   The approvals export reads its AI decision reviews through that method
 *   (services/approvals-export/internal/sources.ts), so a difference between SQLite and PostgreSQL would be a
 *   review missing from an auditor's file on one of them.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite, as in storage-conformance.test.ts.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-ai-decisions.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — `since` in the list and the counts, and the history of a review (security review portion 42).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AiDecisionRow } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-ai-decisions-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-ai-decisions] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

/** Run `fn` on every provider and return the results keyed by provider name. */
async function onEach<T>(fn: (s: Storage, tag: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

/** Where both providers ran, they must agree. */
function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

function decision(id: string, ownerGhii: string, createdAt: string): AiDecisionRow {
  return {
    id, ownerGhii, principal: `claude#${ownerGhii}`, appId: null, subject: 'lead-42', cacheKey: `ck-${id}`, model: 'm-1', createdAt,
    rule: 'send-reply', ruleVersion: 1, outcome: 'ask', keyScope: 'own', provider: 'typesafe', providerKind: 'hosted',
    record: {
      spec: 'aimeat.decision/v1', model: 'm-1', provider: 'typesafe',
      questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } },
      answers: { urgent: { type: 'noul', value: 0.5 } },
      thresholds: null, gates: null, subject: 'lead-42', stateHash: `sha256:${'a'.repeat(64)}`,
      scrub: { removed: {}, total: 0 }, usage: { inputTokens: 1, costUsd: 0 }, requestId: null, keyScope: 'own',
    },
  };
}

const at = (minute: number): string => `2026-11-10T10:${String(minute).padStart(2, '0')}:00.000Z`;

describe('the reviewed AI decisions, on every provider', () => {
  it('answers only the decisions that have a review, newest decision first, for one owner and for every owner', async () => {
    const results = await onEach(async (s, tag) => {
      const alice = `alice-${tag}@test-node`;
      const bob = `bob-${tag}@test-node`;
      // Five decisions of alice and two of bob; a review on three of alice's and one of bob's.
      for (let i = 1; i <= 5; i++) await s.createAiDecision(decision(`${tag}-a${i}`, alice, at(i)));
      for (let i = 6; i <= 7; i++) await s.createAiDecision(decision(`${tag}-b${i}`, bob, at(i)));
      // The reviews are written in another order than the decisions were made.
      expect(await s.setAiDecisionReview(`${tag}-a4`, alice, { outcome: 'confirmed', by: alice, at: at(30) })).toBe(true);
      expect(await s.setAiDecisionReview(`${tag}-a1`, alice, { outcome: 'overridden', by: `helper#${alice}`, at: at(31), note: 'it was billing', override: { urgent: 1 } })).toBe(true);
      expect(await s.setAiDecisionReview(`${tag}-a2`, alice, { outcome: 'confirmed', by: alice, at: at(32) })).toBe(true);
      expect(await s.setAiDecisionReview(`${tag}-b7`, bob, { outcome: 'confirmed', by: bob, at: at(33) })).toBe(true);

      const short = (rows: AiDecisionRow[]) => rows.map(r => `${r.id.slice(tag.length + 1)}:${r.record.review?.outcome}`);
      const mine = await s.listReviewedAiDecisions({ ownerGhii: alice });
      const page1 = await s.listReviewedAiDecisions({ ownerGhii: alice, limit: 2 });
      const page2 = await s.listReviewedAiDecisions({ ownerGhii: alice, limit: 2, before: page1[1]!.createdAt });
      const early = await s.listReviewedAiDecisions({ ownerGhii: alice, before: at(2) });
      // Every owner's: the rows of this run, whatever else the database holds.
      const all = (await s.listReviewedAiDecisions({ limit: 200 })).filter(r => r.id.startsWith(tag));
      const note = mine.find(r => r.id.endsWith('a1'))?.record.review;
      return {
        mine: short(mine), page1: short(page1), page2: short(page2), early: short(early), all: short(all),
        note: { note: note?.note, by: note?.by.replace(tag, 'T'), at: note?.at },
        none: short(await s.listReviewedAiDecisions({ ownerGhii: `nobody-${tag}@test-node` })),
      };
    });
    const r = same(results);
    expect(r.mine).toEqual(['a4:confirmed', 'a2:confirmed', 'a1:overridden']);
    expect(r.page1).toEqual(['a4:confirmed', 'a2:confirmed']);
    expect(r.page2).toEqual(['a1:overridden']);
    expect(r.early).toEqual(['a1:overridden']);
    expect(r.all).toEqual(['b7:confirmed', 'a4:confirmed', 'a2:confirmed', 'a1:overridden']);
    expect(r.note).toEqual({ note: 'it was billing', by: 'helper#alice-T@test-node', at: at(31) });
    expect(r.none).toEqual([]);
  });

  it('counts and lists one principal\'s decisions from a time on, and keeps a review\'s earlier verdicts', async () => {
    const r = same(await onEach(async (s, tag) => {
      const carol = `carol-${tag}@test-node`;
      for (let i = 1; i <= 4; i++) await s.createAiDecision(decision(`${tag}-c${i}`, carol, at(i)));
      await s.createAiDecision({ ...decision(`${tag}-c5`, carol, at(5)), principal: `other#${carol}` });
      const own = { ownerGhii: carol, principal: `claude#${carol}` };
      const review = { outcome: 'overridden' as const, by: carol, at: at(40), history: [{ outcome: 'confirmed' as const, by: `helper#${carol}`, at: at(39) }] };
      expect(await s.setAiDecisionReview(`${tag}-c3`, carol, review)).toBe(true);
      const list = await s.listAiDecisions({ ...own, since: at(3), limit: 1 });
      const counted = async (q: { since?: string }) => (await s.aiDecisionStats({ ...own, ...q }, 'rule')).map(g => [g.key, g.decisions, g.confirmed, g.overridden]);
      const stored = (await s.getAiDecision(`${tag}-c3`))?.record.review;
      return {
        first: list.items.map(x => x.id.slice(tag.length + 1)), total: list.total,
        all: (await s.listAiDecisions(own)).total, fromThree: await counted({ since: at(3) }), whole: await counted({}),
        history: stored?.history?.map(h => [h.outcome, h.by.replace(tag, 'T'), h.at]),
      };
    }));
    expect(r).toEqual({
      first: ['c4'], total: 2, all: 4, fromThree: [['send-reply', 2, 0, 1]], whole: [['send-reply', 4, 0, 1]],
      history: [['confirmed', 'helper#carol-T@test-node', at(39)]],
    });
  });
});
