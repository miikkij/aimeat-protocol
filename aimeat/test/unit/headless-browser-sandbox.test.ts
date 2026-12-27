/**
 * @file test/unit/headless-browser-sandbox.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A server whose browser starts only without its own sandbox goes on taking pictures and
 *   running benches, and its operator gets one incident about it, however many renders follow
 *   (services/headless/internal/sandbox-notice.ts through services/headless/screenshot-capture.ts). playwright-core is
 *   replaced by a launcher that starts, or refuses to start, a browser with its sandbox.
 * @usage cd aimeat && pnpm exec vitest run test/unit/headless-browser-sandbox.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { deleteSecurityIncident, listSecurityIncidents, resolveSecurityIncident } from '../../src/services/security-incident.js';
import { ensureHeadlessBrowser, withHeadlessContext } from '../../src/services/headless/screenshot-capture.js';

const NO_SANDBOX = 'browserType.launch: No usable sandbox!';
/** What the machine of this test can do: start a browser with its sandbox, without it, or not at all. */
const machine = vi.hoisted(() => ({ sandboxed: false, relaxed: true, launches: [] as string[][] }));
vi.mock('playwright-core', () => ({
  chromium: {
    launch: async (o: { channel?: string; args: string[] }) => {
      machine.launches.push(o.args);
      const relaxed = o.args.includes('--no-sandbox');
      if (o.channel) throw new Error(`browserType.launch: ${o.channel} is not installed`);
      if (relaxed ? !machine.relaxed : !machine.sandboxed) throw new Error('browserType.launch: No usable sandbox!');
      const page = { close: async () => {} };
      const context = { newPage: async () => page, close: async () => {}, route: async () => {}, on: () => {} };
      return { close: async () => {}, newContext: async () => context };
    },
  },
}));

const config = { nodeId: 'sandbox-node', baseUrl: 'http://node.test' } as unknown as AimeatConfig;
const OPERATOR = { operatorGhii: 'oscar@sandbox-node', principal: 'oscar@sandbox-node' };
let storage: Storage;
beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  Object.assign(machine, { sandboxed: false, relaxed: true, launches: [] });
});

const incidents = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'headless_browser_sandbox');
/** One render, as a screenshot, a bench and a test of a part make it. */
const render = () => withHeadlessContext(config, { width: 100, height: 100 }, async () => 'rendered', { storage });

describe('a server whose browser starts only without its sandbox', () => {
  it('renders as before and tells the operator once: what failed, what it means and how to repair it', async () => {
    for (let i = 0; i < 3; i++) expect(await render()).toBe('rendered');
    await Promise.all([render(), render(), render()]);
    const all = await incidents();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'open', code: 'BROWSER_SANDBOX_OFF', source: 'browser_start', params: { error: NO_SANDBOX } });
    expect(all[0].detail).toContain(NO_SANDBOX);
    expect(all[0].detail).toContain('could run a program as the user');
    expect(all[0].detail).toContain('ordinary user, not as root');
    expect(all[0].detail).toContain('kernel.apparmor_restrict_unprivileged_userns');
  });

  it('tells it once when several renders are the first ones at the same moment, and at the check at start too', async () => {
    await Promise.all([render(), render(), render(), render()]);
    expect(await ensureHeadlessBrowser(config, storage)).toBe(true);
    expect(await incidents()).toHaveLength(1);
  });

  it('does not tell it again after the operator resolved or deleted the incident', async () => {
    await render();
    const [first] = await incidents();
    await resolveSecurityIncident(storage, config, first.id, OPERATOR);
    await render();
    expect((await incidents()).map(i => i.status)).toEqual(['resolved']);
    await deleteSecurityIncident(storage, config, first.id, OPERATOR);
    await render();
    expect(await incidents()).toEqual([]);
  });

  it('closes the incident at the first start with the sandbox, and a later loss of it is a new one', async () => {
    await render();
    machine.sandboxed = true;
    await render();
    expect((await incidents()).map(i => i.status)).toEqual(['resolved']);
    expect(machine.launches.at(-1)).not.toContain('--no-sandbox');
    machine.sandboxed = false;
    await render();
    expect((await incidents()).map(i => i.status).sort()).toEqual(['open', 'resolved']);
  });

  it('still renders when the notice cannot be written, and tells the operator at a later render', async () => {
    const write = storage.setMemory.bind(storage);
    const broken = vi.spyOn(storage, 'setMemory').mockImplementation(async (r) => {
      if (r.key.startsWith('security.incident.')) throw new Error('the database is busy');
      return write(r);
    });
    expect(await render()).toBe('rendered');
    broken.mockRestore();
    expect(await incidents()).toEqual([]);
    await render();
    expect(await incidents()).toHaveLength(1);
  });
});

describe('a server whose browser has its sandbox, or no browser at all', () => {
  it('gets no such incident', async () => {
    machine.sandboxed = true;
    expect(await render()).toBe('rendered');
    expect(machine.launches.some(args => args.includes('--no-sandbox'))).toBe(false);
    Object.assign(machine, { sandboxed: false, relaxed: false });
    expect(await render()).toBeNull();
    expect(await incidents()).toEqual([]);
  });
});
