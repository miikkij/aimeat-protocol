/**
 * @file test/unit/consul-watch-saved-settings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live Consul watch keeps the order of sources in docs/b-config.md: a setting saved on
 *   the node wins over Consul, and every setting nobody saved follows Consul live. Each test starts a
 *   node with initializeConfig against a small HTTP server that answers like a Consul agent.
 * @structure startNode(kv, saved) · the saved setting · the unsaved setting · a failed read · a restart row
 * @usage cd aimeat && pnpm exec vitest run test/unit/consul-watch-saved-settings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-eb7cb6faf8, coherence C4).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initializeConfig } from '../../src/server-bootstrap/config-init.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { ConfigProvenance } from '../../src/services/config/provenance.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { logger } from '../../src/utils/logger.js';

const PREFIX = 'aimeat/config';

interface Node {
  config: AimeatConfig; storage: Storage; provenance: ConfigProvenance;
  /** What the Consul agent holds. */
  kv: Record<string, string>;
  /** The agent answers every read with HTTP 500 while true. */
  down: { on: boolean };
  /** Waits until the watch has read the agent `n` more times. */
  reads(n: number): Promise<void>;
}

let stop: Array<() => void> = [];
afterEach(() => { for (const s of stop.reverse()) s(); stop = []; setThisNodeId(null); vi.restoreAllMocks(); });

async function startNode(kv: Record<string, string>, saved: Record<string, string>): Promise<Node> {
  const dir = mkdtempSync(join(tmpdir(), 'aimeat-consul-watch-'));
  const file = join(dir, 'node.db');
  const seed = new SqliteStorage(file);
  for (const [path, value] of Object.entries(saved)) await seed.setConfigValue(path, value);
  seed.close();

  const down = { on: false };
  let answered = 0;
  const server: Server = createServer((_req, res) => {
    answered++;
    if (down.on) { res.statusCode = 500; res.end('no leader'); return; }
    res.end(JSON.stringify(Object.entries(kv).map(([path, value]) => ({
      Key: `${PREFIX}/${path.replace(/\./g, '/')}`, Value: Buffer.from(value, 'utf8').toString('base64'),
    }))));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { config } = loadConfig();
  Object.assign(config, {
    storageProvider: 'sqlite', sqlitePath: file, dbUrl: null, perfTrace: false,
    consulEnabled: true, consulUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    consulPrefix: PREFIX, consulWatchIntervalSeconds: 0.03,
  });
  const { storage, provenance, consulService } = await initializeConfig(config);
  stop.push(() => {
    consulService?.stopWatching();
    server.closeAllConnections();
    server.close();
    (storage as unknown as { close(): void }).close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    config, storage, provenance, kv, down,
    async reads(n) {
      // One more than asked: the read that was under way when the test changed something does not count.
      const until = answered + n + 1;
      await vi.waitFor(() => expect(answered).toBeGreaterThanOrEqual(until), { timeout: 5_000, interval: 5 });
      await new Promise((r) => setTimeout(r, 40));
    },
  };
}

describe('a setting the operator saved on the node', () => {
  it('stays through the watch, at the first read after the start and when another Consul key changes', async () => {
    const node = await startNode(
      { 'registration.mode': 'open', 'usage.hot_days': '45' }, { 'registration.mode': 'invite' });
    expect(node.config.registrationMode).toBe('invite');
    await node.reads(2);
    expect(node.config.registrationMode).toBe('invite');

    node.kv['usage.hot_days'] = '50';
    await vi.waitFor(() => expect(node.config.usageHotDays).toBe(50), { timeout: 5_000 });
    expect(node.config.registrationMode).toBe('invite');
    expect(node.provenance.getSource('registration.mode')).toBe('database');
    expect((await node.storage.getAllConfigValues())['registration.mode']).toBe('invite');
  });

  it('stays after Consul could not be read for a while', async () => {
    const node = await startNode({ 'registration.mode': 'open' }, { 'registration.mode': 'invite' });
    node.down.on = true;
    await node.reads(2);
    node.down.on = false;
    await node.reads(2);
    expect(node.config.registrationMode).toBe('invite');
  });

  it('follows Consul again once its saved value is removed and Consul changes', async () => {
    const node = await startNode({ 'registration.mode': 'open' }, { 'registration.mode': 'invite' });
    await node.storage.deleteConfigValue('registration.mode');
    node.kv['registration.mode'] = 'closed';
    await vi.waitFor(() => expect(node.config.registrationMode).toBe('closed'), { timeout: 5_000 });
  });

  it('with a saved value the node cannot use leaves the setting to Consul, as the start does', async () => {
    const node = await startNode({ 'registration.mode': 'invite' }, { 'registration.mode': 'no-such-mode' });
    expect(node.config.registrationMode).toBe('invite');
    node.kv['registration.mode'] = 'closed';
    await vi.waitFor(() => expect(node.config.registrationMode).toBe('closed'), { timeout: 5_000 });
  });
});

describe('usage: a node whose settings come from Consul', () => {
  it('follows a change live, and the log names the settings that changed and no value', async () => {
    const info = vi.spyOn(logger, 'info');
    const node = await startNode({ 'registration.mode': 'open', 'usage.hot_days': '45' }, {});
    expect(node.config.registrationMode).toBe('open');
    node.kv['registration.mode'] = 'invite';
    await vi.waitFor(() => expect(node.config.registrationMode).toBe('invite'), { timeout: 5_000 });
    expect(node.provenance.getSource('registration.mode')).toBe('consul');
    const line = (info.mock.calls as unknown[][]).find(([, meta]) => String((meta as { changed?: string } | undefined)?.changed ?? '').includes('registration.mode'));
    expect(line, 'a log line that names the changed setting').toBeDefined();
    expect((line![1] as { changed: string }).changed).toBe('registration.mode');
  });

  it('takes the values when Consul answers for the first time after the start', async () => {
    const kv: Record<string, string> = {};
    const node = await startNode(kv, {});
    node.kv['usage.hot_days'] = '45';
    await vi.waitFor(() => expect(node.config.usageHotDays).toBe(45), { timeout: 5_000 });
  });

  it('keeps the running value when Consul brings one above a stated limit, and says so', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const node = await startNode({ 'federation.max_relay_hops': '3' }, {});
    node.kv['federation.max_relay_hops'] = '11';
    await vi.waitFor(() => expect((warn.mock.calls as unknown[][]).some(([, meta]) =>
      String((meta as { skipped?: string } | undefined)?.skipped ?? '') === 'federation.max_relay_hops')).toBe(true), { timeout: 5_000 });
    expect(node.config.maxRelayHops).toBe(3);
  });

  it('marks a setting read at the start as waiting for the restart', async () => {
    const node = await startNode({ 'usage.buffer_ms': '15000' }, {});
    const before = node.config.usageBufferMs;
    node.kv['usage.buffer_ms'] = '30000';
    await vi.waitFor(() => expect(node.provenance.awaitsRestart('usage.buffer_ms')).toBe(true), { timeout: 5_000 });
    expect(node.config.usageBufferMs).toBe(before);
  });
});
