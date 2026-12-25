/**
 * @file test/unit/publish-caption-own-delegated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description openapi.yaml, PublishHistoryItem.caption: null for a post that had no text, for a post on
 *   ANOTHER person's shared connection and for one from before the node kept the text. A person who posts
 *   through an app on a shared connection of their OWN is none of the three.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-caption-own-delegated.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (change-prover).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectionNode, KEY, NODE, type ConnectionNode } from '../helpers/connection-fixture.js';
import { openPublish } from '../../src/services/connections/publish-gate.js';
import { listPublishHistory } from '../../src/services/connections/history.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let node: ConnectionNode;
beforeEach(() => { node = connectionNode({ encryptionKey: KEY.toString('hex') }); });
afterEach(() => vi.restoreAllMocks());

const post = async (publisher: string) => {
  const out = await openPublish(node.storage, { publisher, appId: 'campaign.html', action: 'publish-post', storageKey: '', caption: 'Our new app' }, { sharedDailyLimit: null });
  if (!out.ok) throw new Error(out.code);
};

it('keeps the text of the holder\'s own post through an app, and not of another person\'s', async () => {
  const conn = await node.connect({ provider: 'x', principal: ALICE, mode: 'shared' });
  await node.delegate(conn.id);
  await post(ALICE);
  await post(BOB);
  expect((await listPublishHistory(node.storage, [BOB], 10)).map((a) => a.caption)).toEqual([null]);
  expect((await listPublishHistory(node.storage, [ALICE], 10)).map((a) => a.caption)).toEqual(['Our new app']);
});
