/**
 * @file test/unit/connect-tunnel-frame-bounds.test.ts
 * @description What a socket handler of the node does with a frame that parses and is not a frame, and
 *   the bounds on what one connector may make the node keep or read. An exception thrown in a WebSocket
 *   `message` listener ends the process, so each case here asserts that emitting the message does not
 *   throw, that the socket stays open and that the next ordinary frame is still served.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/connect-tunnel-frame-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62.
 */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { VerifiedToken } from '../../src/auth/jwt.js';

const AGENT = 'concierge#alice@node';
const RIDER = 'news#alice@node';

const token = (sub: string): VerifiedToken =>
  ({ sub, owner: 'alice', roles: ['agent'], scopes: ['*'], exp: Math.floor(Date.now() / 1000) + 3600 } as unknown as VerifiedToken);

// The attach frame verifies its credential; here the credential IS the identity's name.
vi.mock('../../src/auth/jwt.js', async (orig) => ({
  ...(await orig<typeof import('../../src/auth/jwt.js')>()),
  verifyJWT: async (t: string) => token(t),
}));
vi.mock('../../src/auth/middleware.js', () => ({ credentialRevoked: async () => false }));

const { ConnectTunnelManager } = await import('../../src/services/connect-tunnel/manager.js');
const { SPACE_SUBSCRIPTIONS_MAX } = await import('../../src/services/tunnel-hooks/wire.js');
const { HomeConnection } = await import('../../src/services/home-link/internal/connection.js');
const { encodeFrame } = await import('../../src/services/home-link/internal/frames.js');

const config = {
  nodeId: 'node', port: 0,
  connectTunnelHeartbeatIntervalMs: 10_000, connectTunnelOfflineThresholdMs: 5_000, connectTunnelRequestTimeoutMs: 30_000,
  connectTunnelMaxInflightPerIdentity: 8, connectTunnelMaxResponseBytes: 1_000_000,
} as unknown as AimeatConfig;

class FakeWs extends EventEmitter {
  readyState = 1;
  sent: Array<Record<string, any>> = [];
  closed: number[] = [];
  send(data: string | Buffer) { if (typeof data === 'string') this.sent.push(JSON.parse(data)); }
  close(code: number) { this.closed.push(code); this.readyState = 3; }
  terminate() { this.readyState = 3; }
  ping() { /* not read here */ }
}

function open() {
  const mgr = new ConnectTunnelManager(config, {} as Storage);
  const ws = new FakeWs();
  mgr.handleConnection(ws as never, token(AGENT), 'raw');
  const internals = mgr as unknown as {
    ackedDeliveries: Map<string, Set<unknown>>;
    fairness: { tryAcquire(p: string): boolean; current(p: string): number };
    canPrincipalReadSpace: (...a: unknown[]) => Promise<boolean>;
  };
  const say = (frame: unknown) => ws.emit('message', JSON.stringify(frame));
  const answered = (id: string) => ws.sent.some(f => f.id === id);
  return { ws, internals, say, answered };
}
const turn = (ms = 50) => new Promise(r => setTimeout(r, ms));

describe('a frame of the connector tunnel that is not a frame', () => {
  const shapes: Array<[string, string]> = [
    ['null', 'null'], ['a number', '7'], ['a text', '"heartbeat"'], ['a list', '[]'], ['true', 'true'],
    ['a type that cannot be written as text', '{"type":{"toString":1,"valueOf":1}}'],
    ['no type', '{}'], ['a list as type', '{"type":["heartbeat"]}'],
    ['an identity that is an object', '{"type":"ack","agent":{"a":1},"id":{"b":2}}'],
  ];
  for (const [name, text] of shapes) {
    it(`${name}: answered, and the socket serves the next frame`, () => {
      const { ws, say, answered } = open();
      expect(() => ws.emit('message', text)).not.toThrow();
      say({ type: 'heartbeat', id: 'after' });
      expect(answered('after')).toBe(true);
      expect(ws.closed).toEqual([]);
    });
  }

  it('names the refusal BAD_FRAME, as for text that is not JSON', () => {
    const { ws } = open();
    ws.emit('message', 'null');
    expect(ws.sent.at(-1)).toMatchObject({ type: 'error', code: 'BAD_FRAME' });
  });

  it('a connector older than the shared socket, whose frames name no identity, is served as before', () => {
    const { ws, say } = open();
    say({ type: 'heartbeat' });
    expect(ws.sent.at(-1)).toMatchObject({ type: 'heartbeat_ack', agent: AGENT });
  });
});

describe('what one connector may make the node keep or read', () => {
  it('an acknowledged id is kept only when it is a text of the length the node gives', () => {
    const { internals, say } = open();
    say({ type: 'ack', id: 'x'.repeat(1_000_000) });
    say({ type: 'ack', id: { big: 'x'.repeat(1000) } });
    say({ type: 'ack', id: `${'o'.repeat(256)}|${'w'.repeat(256)}|notes/n1#2026-12-26T10:00:00.000Z` });
    say({ type: 'ack', id: 'task-1' });
    expect([...internals.ackedDeliveries.get(AGENT)!].map(i => String(i).length)).toEqual([547, 6]);
  });

  it('a subscribe frame costs one access read for each workspace it names', async () => {
    const { ws, internals, say } = open();
    let reads = 0;
    internals.canPrincipalReadSpace = async (_c, _o, w) => { reads++; return w !== 'closed'; };
    say({ type: 'subscribe', id: 's', spaces: ['a', 'b', 'c'].flatMap(space => ['open', 'closed'].map(w => ({ organism_id: 'org', ws: w, space }))) });
    await turn();
    expect(reads).toBe(2);
    const { accepted, rejected } = ws.sent.find(f => f.id === 's')!.payload;
    expect(accepted.map((r: any) => `${r.ws}/${r.space}`)).toEqual(['open/a', 'open/b', 'open/c']);
    expect(rejected.map((r: any) => `${r.ws}/${r.space}:${r.reason}`)).toEqual(['closed/a:access_denied', 'closed/b:access_denied', 'closed/c:access_denied']);
  });

  it('the access reads of one identity are bounded, and what is past the bound is rejected with its reason', async () => {
    const { ws, internals, say } = open();
    let reads = 0;
    internals.canPrincipalReadSpace = async () => { reads++; return false; };
    say({ type: 'subscribe', id: 's', spaces: Array.from({ length: 20_000 }, (_, i) => ({ organism_id: 'org', ws: `w${i}`, space: 'notes' })) });
    await turn(300);
    // Far more than the spaces an identity can hold, so an honest reconnect never meets it.
    expect(reads).toBeGreaterThan(4 * SPACE_SUBSCRIPTIONS_MAX);
    expect(reads).toBeLessThanOrEqual(5_000);
    const { rejected } = ws.sent.find(f => f.id === 's')!.payload;
    expect(rejected).toHaveLength(20_000);
    expect(rejected.at(-1).reason).toBe('rate_limited');
  });

  it('a credential renewal keeps the count of the calls that are under way', async () => {
    const { internals, say, answered } = open();
    internals.fairness.tryAcquire(AGENT);
    internals.fairness.tryAcquire(AGENT);
    say({ type: 'attach', id: 'renew', agent: AGENT, token: AGENT });
    await turn();
    expect(answered('renew')).toBe(true);
    expect(internals.fairness.current(AGENT)).toBe(2);
  });

  it('a socket attaches a whole fleet, and an endless run of attach frames is refused with the limit', async () => {
    const { ws, say } = open();
    for (let i = 0; i < 300; i++) say({ type: 'attach', id: `a${i}`, agent: `bot${i}#alice@node`, token: `bot${i}#alice@node` });
    await turn(200);
    expect(ws.sent.filter(f => f.type === 'attached')).toHaveLength(300);
    for (let i = 0; i < 3_000; i++) say({ type: 'attach', id: `b${i}`, agent: RIDER, token: RIDER });
    await turn(300);
    const refused = ws.sent.filter(f => f.code === 'ATTACH_RATE_LIMITED');
    expect(refused.length).toBeGreaterThan(0);
    expect(refused[0].message).toMatch(/\d+ .*minute/);
    expect(ws.closed).toEqual([]);
  });
});

describe('a frame of a home computer', () => {
  it('an error text that cannot be written as text fails that one request, and nothing else', async () => {
    const ws = new FakeWs();
    const home = new HomeConnection(ws as never, { leave: () => undefined, close: () => undefined });
    const ask = () => home.send({ method: 'GET', path: '/v1/health', headers: [], body: new Uint8Array() } as never);
    const first = ask().catch((e: Error) => e);
    const second = ask();
    const frame = (h: unknown) => encodeFrame(h as never);
    expect(() => ws.emit('message', frame({ t: 'err', i: 1, e: { toString: 1, valueOf: 1 } }), true)).not.toThrow();
    expect(await first).toBeInstanceOf(TypeError);
    ws.emit('message', frame({ t: 'res', i: 2, s: 204, h: [] }), true);
    expect((await second).status).toBe(204);
  });
});
