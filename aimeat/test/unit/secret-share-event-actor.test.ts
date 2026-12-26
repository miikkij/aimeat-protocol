/**
 * @file test/unit/secret-share-event-actor.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who an event on a secret share says acted when no session did
 *   (services/secret-shares/internal/events.ts). A deposit made with the deposit link was recorded as made
 *   with the pickup code, while the share itself records `deposited_by: 'link'` (secaudit 2026-12,
 *   portion 9, coherence C5). Red on the old code for the deposit; the code and node cases stay.
 * @usage cd aimeat && pnpm exec vitest run test/unit/secret-share-event-actor.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, portion 9, C5).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { record } from '../../src/services/secret-shares/internal/events.js';

describe('the actor of a secret share event with no session', () => {
  let storage: SqliteStorage;
  beforeEach(() => { storage = new SqliteStorage(':memory:'); });
  afterEach(() => { storage.close(); });

  const actorOf = async (kind: 'deposited' | 'refused' | 'ended'): Promise<{ actor: string; onBehalfOf: string }> => {
    await record(storage, 'share-1', kind, null, {});
    const [e] = await storage.listSecretShareEvents('share-1', 10);
    return { actor: e!.actor, onBehalfOf: e!.onBehalfOf };
  };

  it('a deposit with no session was made with the deposit link', async () => {
    expect(await actorOf('deposited')).toEqual({ actor: 'link', onBehalfOf: 'link' });
  });

  it('a wrong code with no session still names the code holder', async () => {
    expect(await actorOf('refused')).toEqual({ actor: 'code', onBehalfOf: 'code' });
  });

  it('the node ends a share', async () => {
    expect(await actorOf('ended')).toEqual({ actor: 'node', onBehalfOf: 'node' });
  });
});
