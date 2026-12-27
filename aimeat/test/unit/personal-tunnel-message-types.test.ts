/**
 * @file test/unit/personal-tunnel-message-types.test.ts
 * @description A personal node's message type is a metrics label only when the protocol has it. A metrics
 *   series stays in memory until the process ends, so a type the sender made up is counted as `unknown`.
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const received = vi.fn();
vi.mock('../../src/services/telemetry/prometheus.js', () => {
  const any = { inc: () => undefined, set: () => undefined, observe: () => undefined };
  return { getPromMetrics: () => new Proxy({}, { get: (_t, name) => (name === 'tunnelMessagesReceivedTotal' ? { inc: received } : any) }) };
});
const { TunnelManager } = await import('../../src/services/personal-node/personal-tunnel.js');

class FakeWs extends EventEmitter {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(d: string): void { this.sent.push(JSON.parse(d)); }
  close(): void { this.readyState = 3; }
}

afterEach(() => { received.mockClear(); });

describe('messages received from a personal node', () => {
  it('are counted under the protocol\'s types, and everything else as unknown', () => {
    const storage = { updatePersonalNode: async () => undefined, getMailboxStats: async () => ({ count: 0, totalBytes: 0 }), listMailboxItems: async () => [] } as unknown as Storage;
    const mgr = new TunnelManager({ nodeId: 'node' } as unknown as AimeatConfig, storage);
    const ws = new FakeWs();
    mgr.handleConnection(ws as never, 'home-1', 'alice', []);
    for (let i = 0; i < 20; i++) ws.emit('message', JSON.stringify({ type: `made-up-${i}`, id: 'x' }));
    for (const raw of ['null', '[]', '{"type":{"toString":1}}', '{}']) expect(() => ws.emit('message', raw)).not.toThrow();
    ws.emit('message', JSON.stringify({ type: 'heartbeat', id: 'hb' }));
    expect([...new Set(received.mock.calls.map(c => c[0].type))].sort()).toEqual(['heartbeat', 'unknown']);
    expect(ws.sent.some(f => f.type === 'heartbeat_ack' && f.id === 'hb')).toBe(true);
  });
});
