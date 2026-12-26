/**
 * @file test/unit/ai-decision-paging-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decision register read in pages when decisions share one millisecond at a page
 *   boundary (security review portion 61a, F-3ab503a057). The page is ordered by time and id, and the
 *   cursor was the time alone, so the next page skipped the rows of that millisecond it had not shown.
 *   The cursor is now the time and the id (`before` + `beforeId`), for the owner's list (REST
 *   GET /v1/ai/decisions, aimeat_decision_list), the reviewed list (the approvals export) and the
 *   account export, which also stopped after the store's first 200. The use kept: `before` alone pages
 *   by time exactly as before. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-decision-paging-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, F-3ab503a057).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { listDecisions } from '../../src/services/decide/internal/register.js';
import { exportAccountRecords } from '../../src/services/owner-export/internal/export-records.js';
import type { AiDecisionRow } from '../../src/storage/interface.js';

requirePostgresWhenAsked('ai-decision-paging-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const AT = '2026-12-25T10:00:00.000Z';
const EARLIER = '2026-12-25T09:00:00.000Z';

function row(ownerGhii: string, id: string, createdAt: string, reviewed = false): AiDecisionRow {
  return {
    ownerGhii, principal: `claude#${ownerGhii}`, appId: null, subject: 'user:alice/lead-42', cacheKey: `ck-${id}`,
    model: 'jev-2026-09-01', rule: null, ruleVersion: null, outcome: null, keyScope: 'own', provider: 'typesafe',
    providerKind: 'hosted', id, createdAt,
    record: {
      spec: 'aimeat.decision/v1', model: 'jev-2026-09-01', provider: 'typesafe', questions: {}, answers: {},
      subject: 'user:alice/lead-42', stateHash: 'sha256:' + 'a'.repeat(64), scrub: { removed: {}, total: 0 },
      usage: { inputTokens: 1, costUsd: 0 }, requestId: 'req', keyScope: 'own',
      ...(reviewed ? { review: { outcome: 'confirmed', by: ownerGhii, at: AT } } : {}),
    },
  } as unknown as AiDecisionRow;
}

describe.each(names)('%s', (which) => {
  /** Three decisions in one millisecond and one earlier, of a fresh owner. */
  async function register(reviewed = false): Promise<{ s: TestStorage; owner: string; ids: string[] }> {
    const s = storageOf(which);
    const owner = `alice${randomUUID().slice(0, 8)}@test-node`;
    const ids = ['d-a', 'd-b', 'd-c'].map(x => `${x}-${randomUUID()}`);
    for (const id of ids) await s.createAiDecision(row(owner, id, AT, reviewed));
    await s.createAiDecision(row(owner, `d-early-${randomUUID()}`, EARLIER, reviewed));
    return { s, owner, ids };
  }

  it('the owner list pages past a millisecond the first page cut, on the store and through the service', async () => {
    const { s, owner } = await register();
    const first = await s.listAiDecisions({ ownerGhii: owner, limit: 2 });
    const last = first.items[1];
    const next = await s.listAiDecisions({ ownerGhii: owner, limit: 2, before: last.createdAt, beforeId: last.id });
    const seen = [...first.items, ...next.items].map(d => d.id);
    expect(new Set(seen).size, 'no row twice').toBe(seen.length);
    expect(seen).toHaveLength(4);
    expect(next.total).toBe(4);

    const viaService = await listDecisions(s, owner, { limit: 2, before: last.createdAt, beforeId: last.id });
    expect(viaService.items.map(d => d.id)).toEqual(next.items.map(d => d.id));
  });

  it('the reviewed list pages past a millisecond the first page cut', async () => {
    const { s, owner } = await register(true);
    const first = await s.listReviewedAiDecisions({ ownerGhii: owner, limit: 2 });
    const last = first[1];
    const next = await s.listReviewedAiDecisions({ ownerGhii: owner, limit: 2, before: last.createdAt, beforeId: last.id });
    expect([...first, ...next].map(d => d.id)).toHaveLength(4);
  });

  it('the account export carries every decision, also past the store\'s page of 200', async () => {
    const s = storageOf(which);
    const owner = `alice${randomUUID().slice(0, 8)}@test-node`;
    for (let i = 0; i < 203; i++) await s.createAiDecision(row(owner, `d-${String(i).padStart(3, '0')}-${randomUUID()}`, AT));
    const { ai_decisions } = await exportAccountRecords(s, owner, [owner], owner.split('@')[0]);
    expect(new Set(ai_decisions.map(d => d.id)).size).toBe(203);
  }, 60_000);

  it('use kept: `before` alone pages by time as before, and the first page is the newest', async () => {
    const { s, owner, ids } = await register();
    const first = await s.listAiDecisions({ ownerGhii: owner, limit: 2 });
    expect(first.items.map(d => d.createdAt)).toEqual([AT, AT]);
    expect(first.items.every(d => ids.includes(d.id))).toBe(true);
    const byTime = await s.listAiDecisions({ ownerGhii: owner, before: AT });
    expect(byTime.items.map(d => d.createdAt)).toEqual([EARLIER]);
    const reviewedByTime = await s.listReviewedAiDecisions({ ownerGhii: owner, before: AT });
    expect(reviewedByTime).toEqual([]);
    const viaService = await listDecisions(s, owner, { before: AT });
    expect(viaService.items.map(d => d.createdAt)).toEqual([EARLIER]);
  });
});
