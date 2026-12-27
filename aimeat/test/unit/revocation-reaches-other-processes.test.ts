/**
 * @file test/unit/revocation-reaches-other-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A token revoked through one process of a node is revoked on the node's other processes
 *   at once (auth/jwt.ts, F-11e7b25b3c). A process caches "not revoked" for 60 seconds; the revoking
 *   process now tells the others on the event bus (channel tunnelControl, op 'token'), and each files
 *   the answer in its cache. The event is played here as another process's (emitRemote), the way
 *   services/process/bus-relay.ts delivers it.
 *   - Red before the fix: the cached "not revoked" answer stood for 60 seconds after the event.
 *   - The use kept: a token nobody revoked keeps working, and the revoking process's own answer is
 *     revoked at once, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/revocation-reaches-other-processes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (F-11e7b25b3c).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { initRevocationStorage, isRevoked, revokeToken, tokenIdOf } from '../../src/auth/jwt.js';
import { emitRemote, onTunnelControlEvent, type TunnelControlEvent } from '../../src/services/event-bus.js';
import { runAsNode } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'node-revocation-test';
/** The node's revoked-token table, which every process shares. */
const table = new Set<string>();
const storage = {
  isTokenRevoked: async (key: string) => table.has(key),
  revokeToken: async (key: string) => { table.add(key); },
  cleanExpiredRevocations: async () => undefined,
} as unknown as Storage;

/** A token's id is its header and payload (tokenIdOf), so each test token has a payload of its own. */
const token = (n: string): string => `eyJhbGciOiJFZERTQSJ9.${Buffer.from(JSON.stringify({ sub: `carol-${n}` })).toString('base64url')}.sig`;

beforeAll(() => { initRevocationStorage(storage, NODE); });

describe('a revocation made on another process', () => {
  it('is in force here at once, though this process cached the token as not revoked', async () => {
    const t = token('a');
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(false);
    // Another process revokes it: the shared table gets the row, and the bus carries the event here.
    table.add(tokenIdOf(t));
    emitRemote('tunnelControl', { op: 'token', tokenId: tokenIdOf(t), nodeId: NODE, timestamp: Date.now() } satisfies TunnelControlEvent);
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(true);
  });

  it('a token nobody revoked keeps working', async () => {
    const t = token('b');
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(false);
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(false);
  });

  it('the revoking process answers revoked at once and tells the other processes', async () => {
    const t = token('c');
    const heard: TunnelControlEvent[] = [];
    onTunnelControlEvent((evt) => { heard.push(evt); });
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(false);
    await runAsNode(NODE, () => revokeToken(t, Date.now() + 60_000));
    expect(await runAsNode(NODE, () => isRevoked(t))).toBe(true);
    expect(heard).toContainEqual(expect.objectContaining({ op: 'token', tokenId: tokenIdOf(t), nodeId: NODE }));
  });
});
