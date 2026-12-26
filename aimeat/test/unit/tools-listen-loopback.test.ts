/**
 * @file test/unit/tools-listen-loopback.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The developer tools that open a port listen on this computer only, unless the
 *   developer names another address: the Dify bridge (tools/dify-bridge), whose calls run on the
 *   developer's own key, and the in-process node of the SynthTraces harness, which runs in test
 *   mode. They had listened on every address.
 * @usage cd aimeat && pnpm exec vitest run test/unit/tools-listen-loopback.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let logged: string[];
let opened: http.Server[];
const saved = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  logged = [];
  opened = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logged.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of opened) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** Start the bridge on a free port and give the address it listens on. */
async function bridge(env: Record<string, string> = {}): Promise<AddressInfo> {
  for (const k of ['SHIM_HOST', 'SHIM_URL_SECRET', 'EXPECTED_NODE_ID', 'DIFY_APP_KEY']) delete process.env[k];
  Object.assign(process.env, { SHIM_PORT: '0', DIFY_MODE: 'mock' }, env);
  const create = http.createServer.bind(http);
  vi.spyOn(http, 'createServer').mockImplementation(((fn: http.RequestListener) => {
    const s = create(fn);
    opened.push(s);
    return s;
  }) as never);
  await import('../../tools/dify-bridge/src/shim.js');
  if (!opened[0].listening) await new Promise(r => opened[0].once('listening', r));
  return opened[0].address() as AddressInfo;
}
const invoke = (port: number) => fetch(`http://127.0.0.1:${port}/invoke`, {
  method: 'POST', body: JSON.stringify({ input: { text: 'hello' }, caller: 'alice@node', capability: 'c' }),
}).then(r => r.json() as Promise<{ result: { mode: string } }>);

describe('the Dify bridge', () => {
  it('listens on this computer when no address is named, and answers there', async () => {
    const at = await bridge();
    expect(at.address).toBe('127.0.0.1');
    expect(logged.join('\n')).toContain('http://127.0.0.1:');
    expect(logged.join('\n')).not.toMatch(/WARNING/);
    expect((await invoke(at.port)).result.mode).toBe('mock');
  });

  it('opens to other hosts with SHIM_HOST, and warns when it is open without a secret', async () => {
    const at = await bridge({ SHIM_HOST: '0.0.0.0' });
    expect(at.address).toBe('0.0.0.0');
    expect(logged.join('\n')).toContain('http://0.0.0.0:');
    expect(logged.join('\n')).toMatch(/WARNING: .*SHIM_URL_SECRET/);
    expect((await invoke(at.port)).result.mode).toBe('mock');
  });

  it('gives no warning when it is open and has a secret', async () => {
    await bridge({ SHIM_HOST: '0.0.0.0', SHIM_URL_SECRET: 'fixture-value' });
    expect(logged.join('\n')).not.toMatch(/WARNING/);
  });

  it('stops reading a body past its limit and ends the connection', async () => {
    const at = await bridge();
    const answer = await new Promise<string>((resolve) => {
      let got = '';
      const s = net.connect(at.port, '127.0.0.1', () => {
        s.write('POST /invoke HTTP/1.1\r\nHost: x\r\nContent-Length: 90000000\r\n\r\n');
        s.write('x'.repeat(1_200_000));
      });
      s.setTimeout(3000, () => { s.destroy(); resolve(`still open: ${got}`); });
      s.on('data', d => { got += d.toString(); });
      s.on('error', () => {});
      s.on('close', () => resolve(got));
    });
    expect(answer).not.toMatch(/^still open/);
    expect(answer).toMatch(/^HTTP\/1\.1 400/);
  });
});

describe('the SynthTraces node', () => {
  const listens: unknown[][] = [];
  beforeEach(() => {
    listens.length = 0;
    const app = {
      listen: (...args: unknown[]) => {
        listens.push(args);
        setTimeout(args.at(-1) as () => void, 0);
        return { close: (cb: () => void) => cb() };
      },
    };
    vi.doMock('../../src/config.js', () => ({ loadConfig: () => ({ config: {} }) }));
    vi.doMock('../../src/server.js', () => ({ createServer: async () => ({ app }) }));
    // The run ends right after the node is up: this test is about the port.
    vi.doMock('../../tools/synthtraces/src/client.js', () => ({
      AimeatClient: class { constructor() { throw new Error('stop here'); } },
    }));
  });
  afterEach(() => { vi.doUnmock('../../src/config.js'); vi.doUnmock('../../src/server.js'); vi.doUnmock('../../tools/synthtraces/src/client.js'); });

  it('run.ts opens its node on this computer only', async () => {
    const argv = process.argv;
    process.argv = [argv[0], 'run.ts', '--provider=scripted'];
    const ended = new Promise(resolve => { vi.spyOn(process, 'exit').mockImplementation(((c: number) => { resolve(c); }) as never); });
    await import('../../tools/synthtraces/src/run.js');
    await ended;
    process.argv = argv;
    expect(listens).toHaveLength(1);
    expect(listens[0][1]).toBe('127.0.0.1');
  });

  it('probe-mcp.ts opens its node on this computer only', async () => {
    await expect(import('../../tools/synthtraces/src/probe-mcp.js')).rejects.toThrow('stop here');
    expect(listens).toHaveLength(1);
    expect(listens[0][1]).toBe('127.0.0.1');
  });
});
