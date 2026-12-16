/**
 * @file test/unit/connect-tunnel-subscribe-race.test.ts
 * @description The record-subscription bound (SPACE_SUBSCRIPTIONS_MAX) holds when an identity sends its
 *   subscribe frames one after another without waiting for each `subscribed` answer. The bound was
 *   checked before the access read was awaited and the subscription added after it, so frames in flight
 *   together each passed the check; it is now asked again after the access read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-tunnel-subscribe-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — From the change-prover run of security review portion 21 (commits 5dff99659,
 *     fb64e7fd2); red on that code, green with the second check in handleSubscribe.
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { ConnectTunnelManager } from '../../src/services/connect-tunnel.js';
import { SPACE_SUBSCRIPTIONS_MAX } from '../../src/services/connect-tunnel/wire.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { VerifiedToken } from '../../src/auth/jwt.js';

const AGENT = 'concierge#alice@node';

const config = {
  nodeId: 'node',
  port: 0,
  connectTunnelHeartbeatIntervalMs: 10_000,
  connectTunnelOfflineThresholdMs: 5_000,
  connectTunnelRequestTimeoutMs: 30_000,
  connectTunnelMaxInflightPerIdentity: 8,
  connectTunnelMaxResponseBytes: 1_000_000,
} as unknown as AimeatConfig;

class FakeWs extends EventEmitter {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

const token = (sub: string): VerifiedToken =>
  ({ sub, owner: 'alice', roles: ['agent'], scopes: ['*'], exp: Math.floor(Date.now() / 1000) + 3600 } as unknown as VerifiedToken);

describe('record subscriptions stay within SPACE_SUBSCRIPTIONS_MAX', () => {
  it('holds the bound when the subscribe frames arrive together', async () => {
    const mgr = new ConnectTunnelManager(config, {} as Storage);
    const ws = new FakeWs();
    mgr.handleConnection(ws as never, token(AGENT), 'raw');
    const internals = mgr as unknown as {
      canPrincipalReadSpace: (...a: unknown[]) => Promise<boolean>;
      subscriptions: Map<string, Set<string>>;
    };
    // The access read the real code makes awaits storage; here it is a readable space that answers
    // on the next turn of the event loop.
    internals.canPrincipalReadSpace = () => new Promise((r) => setImmediate(() => r(true)));

    const frames = SPACE_SUBSCRIPTIONS_MAX + 50;
    for (let i = 0; i < frames; i++) {
      ws.emit('message', JSON.stringify({ type: 'subscribe', id: `s-${i}`, spaces: [{ organism_id: 'org-1', ws: 'ws-1', space: `space-${i}` }] }));
    }
    await new Promise((r) => setTimeout(r, 200));

    const answers = ws.sent.filter((f) => f.type === 'subscribed');
    expect(answers.length).toBe(frames);
    const held = internals.subscriptions.get(AGENT)?.size ?? 0;
    expect(held).toBeLessThanOrEqual(SPACE_SUBSCRIPTIONS_MAX);
    mgr.stopHeartbeatMonitor?.();
  });
});
