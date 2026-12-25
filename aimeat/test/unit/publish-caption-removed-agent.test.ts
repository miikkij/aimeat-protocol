/**
 * @file test/unit/publish-caption-removed-agent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kept text of a post (PublishAttempt.caption) that an agent made on an account of its own,
 *   disconnected since: after the erasure of the owner's account no text of it is left, also when the agent
 *   was removed before the erasure, and an agent of the same name under the next holder of the account name
 *   does not read it. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-caption-removed-agent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (change-prover).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { openOwnPublish } from '../../src/services/connections/publish-gate.js';
import { listPublishHistory } from '../../src/services/connections/history.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('publish-caption-removed-agent');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;
const TEXT = 'TEXT-OF-THE-AGENTS-POST';

describe.each(names)('%s: the text of an agent\'s post on an account it disconnected', (which) => {
  const s = () => storageOf(which);

  /** The scout posts on its own account through the real gate, and the account is disconnected. */
  async function postAndDisconnect(p: People): Promise<string> {
    const id = randomUUID();
    await s().createConnection({
      id, principal: p.scout, mode: 'personal', provider: 'mastodon', instance: 'https://example.social', accountLabel: '@scout',
      externalId: id, credential: 'x:y:z', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active',
      lastOkAt: now(), lastError: null, providerClientId: null, createdAt: now(), updatedAt: now(),
    } as never);
    const opened = await openOwnPublish(s(), { publisher: p.scout, connectionId: id, storageKey: '', caption: TEXT, params: {}, file: null }, { sharedDailyLimit: null });
    if (!opened.ok) throw new Error(opened.code);
    await s().updatePublishAttempt(opened.attempt.id, { status: 'done', externalRef: 'https://example.social/1' });
    await s().deleteConnection(id);
    expect((await s().getPublishAttempt(opened.attempt.id))!.caption).toBe(TEXT);
    return opened.attempt.id;
  }

  it('is gone after the erasure when the agent still exists', async () => {
    const p = await people(s());
    const id = await postAndDisconnect(p);
    await eraseOwner(s(), NODE, p.alice, config);
    expect((await s().getPublishAttempt(id))?.caption ?? null).toBeNull();
  });

  it('is gone after the erasure when the agent was removed first', async () => {
    const p = await people(s());
    const id = await postAndDisconnect(p);
    const removed = await removeAgent({ storage: s(), config, closeMcpSessions: () => 0 }, { owner: p.alice, principal: p.alice, ownerInPerson: true }, 'scout');
    expect(removed).toMatchObject({ ok: true });
    await eraseOwner(s(), NODE, p.alice, config);
    const row = await s().getPublishAttempt(id);
    // The next holder of the name makes an agent `scout`: its identity is the same text as the removed one's.
    const nextHolderReads = (await listPublishHistory(s(), [p.scout], 50)).map((a) => a.caption);
    expect({ caption: row?.caption ?? null, nextHolderReads }).toEqual({ caption: null, nextHolderReads: [] });
  });
});
