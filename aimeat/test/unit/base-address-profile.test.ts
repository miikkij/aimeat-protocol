/**
 * @file test/unit/base-address-profile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the node's base address names this machine, a private network or the internet,
 *   and what follows from it: the default security profile, the proxy trust and the start warnings
 *   (security review portion 50, F-b6f09e1f2b with candidate 1, F-68dce62546).
 *     - A host NAME is never read as an address, whatever digits it starts with.
 *     - An address without a scheme is judged by the host it names, and warned about when public.
 *     - localhost, *.localhost and real private addresses keep the local profile.
 * @structure hostScope · the default profile · the proxy trust · the start warnings
 * @usage pnpm exec vitest run test/unit/base-address-profile.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — The node whose proxy trust is read boots through test/helpers/boot-node.ts.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50).
 */
import { afterEach, describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ app: null as null | { get(name: string): unknown } }));
// createServer registers its app first and runs its bootstrap steps after the proxy trust is set.
vi.mock('../../src/services/request/injector.js', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(), registerInProcessApp: (_port: number, app: { get(name: string): unknown }) => { h.app = app; },
}));
vi.mock('../../src/server-bootstrap/config-init.js', () => ({ initializeConfig: async () => { throw new Error('stop here'); } }));

import { bootNode } from '../helpers/boot-node.js';
import { defaultSecurityProfile, isPrivateHost } from '../../src/config/private-host.js';
import { securityPostureWarnings } from '../../src/config/posture.js';
import { loadConfig } from '../../src/config.js';
import { hostOfBaseUrl, hostScope, isThisMachineUrl } from '../../src/utils/blocked-ip.js';
import { isLoopbackBaseUrl } from '../../src/utils/test-money-guard.js';
import { buildSecurityOverview } from '../../src/services/security/security-overview.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config-types.js';

const profile = (baseUrl: string) => defaultSecurityProfile(baseUrl, 'full', undefined);

describe('the default profile', () => {
  it.each([
    'https://10.example.com', 'https://127.example.org', 'https://192.168.example.net', 'https://172.16.example.com',
    'https://169.254.example.com', 'https://127.0.0.1.example', 'https://fd12.example.com',
  ])('%s is a name on the internet: public', (url) => {
    expect(isPrivateHost(url)).toBe(false);
    expect(profile(url)).toBe('public');
  });

  it.each(['node.example.org', 'node.example.org:443', 'node.example.org/aimeat', 'not a url', 'https//node.example.org'])(
    '%s has no scheme and does not name this machine: public', (url) => {
      expect(profile(url)).toBe('public');
    });

  it.each([
    'http://localhost:40050', 'http://node.localhost:40050', 'http://127.0.0.1:40050', 'http://127.8.9.10', 'http://10.0.0.5',
    'http://192.168.1.20', 'http://172.16.0.1', 'http://169.254.1.1', 'http://[::1]:40050', 'http://[::]', 'http://[fd12:3456::1]',
    'localhost', 'localhost:40050', '192.168.1.20:40050', '',
  ])('%s keeps the local profile', (url) => {
    expect(profile(url)).toBe('local');
  });
});

describe('this machine, a private network, the internet', () => {
  it.each([
    ['localhost', 'this-machine'], ['shop.localhost', 'this-machine'], ['127.9.9.9', 'this-machine'], ['[::1]', 'this-machine'],
    ['10.1.2.3', 'private'], ['[fc00::1]', 'private'], ['172.32.0.1', 'public'], ['100.64.0.1', 'public'],
    ['localhost-cafe.example', 'public'], ['localhost.example.com', 'public'],
  ])('%s is %s', (host, scope) => {
    expect(hostScope(host)).toBe(scope);
  });

  it('reads the host of an address with or without a scheme, and none from a text that is no address', () => {
    expect(hostOfBaseUrl('https://node.example.org/x')).toBe('node.example.org');
    expect(hostOfBaseUrl('node.example.org:443')).toBe('node.example.org');
    expect(hostOfBaseUrl('not a url')).toBeNull();
    expect(hostOfBaseUrl('')).toBeNull();
  });

  it('a name that contains the word localhost is not this machine, so its proxy is trusted', () => {
    expect(isThisMachineUrl('https://localhost-cafe.example')).toBe(false);
    expect(isThisMachineUrl('http://localhost:40050')).toBe(true);
    expect(isThisMachineUrl('http://192.168.1.20:40050')).toBe(false);
  });

  it('the test-money check gives the same answer for a complete address, and still no for an incomplete one', () => {
    for (const url of ['http://localhost:40050', 'http://a.localhost', 'http://127.0.0.1:1', 'http://[::1]', 'https://127.example.org', 'http://10.0.0.5']) {
      expect(isLoopbackBaseUrl(url), url).toBe(isThisMachineUrl(url));
    }
    expect(isLoopbackBaseUrl('localhost:40050')).toBe(false);
  });
});

describe('the proxy trust of the server', () => {
  // The helper names its node in the environment, which the tests below read their configuration from.
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  /** The `trust proxy` value the server sets: it is set before the first bootstrap step, which stops here. */
  const trustOf = async (over: Partial<AimeatConfig>) => {
    const configure = (c: AimeatConfig) => { Object.assign(c, { trustProxy: '', ...over }); };
    await expect(bootNode({ port: 40050, nodeId: 'aimeat-test-001-proxy', dbTag: 'proxy-trust', configure })).rejects.toThrow('stop here');
    return h.app!.get('trust proxy');
  };

  it('a public node trusts the proxy on its own machine, whatever word its name contains', async () => {
    expect(await trustOf({ baseUrl: 'https://localhost-cafe.example' })).toBe('loopback');
    expect(await trustOf({ baseUrl: 'https://node.example.org' })).toBe('loopback');
    expect(await trustOf({ baseUrl: 'http://192.168.1.20:40050' })).toBe('loopback');
  });

  it('a node on this machine trusts none, and the setting still decides when it is set', async () => {
    for (const baseUrl of ['http://localhost:40050', 'http://node.localhost', 'http://127.0.0.1:40050', '']) expect(await trustOf({ baseUrl }), baseUrl).toBe(false);
    expect(await trustOf({ baseUrl: 'http://localhost:40050', trustProxy: '1' })).toBe('1');
  });
});

describe('the start warnings of a public node', () => {
  const config = (over: Partial<AimeatConfig>) => ({ ...loadConfig({ checkSettings: false }).config, securityProfile: 'public', ...over }) as AimeatConfig;
  const naming = (word: string, over: Partial<AimeatConfig>) => securityPostureWarnings(config(over)).filter(w => w.includes(word));

  it('name agents\' tool permissions that are measured and not enforced', () => {
    expect(naming('AIMEAT_MCP_ENFORCE_SCOPES', { mcpEnforceScopes: false })).toHaveLength(1);
    expect(naming('AIMEAT_MCP_ENFORCE_SCOPES', { mcpEnforceScopes: true })).toEqual([]);
    expect(naming('AIMEAT_MCP_ENFORCE_SCOPES', { mcpEnforceScopes: false, securityProfile: 'local' })).toEqual([]);
  });

  it('show the same sentence on the Security page, as a warning', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const off = (await buildSecurityOverview(config({ mcpEnforceScopes: false, baseUrl: 'https://node.example.org' }), storage)).now;
    expect(off.tool_permissions).toMatchObject({ enforced: false, zone: 'watch' });
    expect(off.tool_permissions.message).toBe(naming('AIMEAT_MCP_ENFORCE_SCOPES', { mcpEnforceScopes: false })[0]);
    const on = (await buildSecurityOverview(config({ mcpEnforceScopes: true }), storage)).now;
    expect(on.tool_permissions).toEqual({ enforced: true, zone: 'healthy', message: null });
  });

  it('name a base address without its scheme', () => {
    expect(naming('AIMEAT_BASE_URL', { baseUrl: 'node.example.org' })).toHaveLength(1);
    expect(naming('AIMEAT_BASE_URL', { baseUrl: 'node.example.org:443' })).toHaveLength(1);
    expect(naming('AIMEAT_BASE_URL', { baseUrl: 'https://node.example.org' })).toEqual([]);
  });
});
