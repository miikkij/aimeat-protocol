/**
 * @file test/unit/extension-decision-runs-checked-action.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's approved decision runs the action they allowed and no other (security review
 *   2026-12-14). apply-extension-decision.ts compares the action's digest with the request, then calls
 *   invokeExtensionAction, which resolves the extension again; an action replaced between the two ran
 *   in place of the one the person allowed. The run is now held to the same check (invoke.ts
 *   `expectAction`): a replaced action runs nothing and the request ends outdated. Kept: the unchanged
 *   action runs as the person. The sandbox is stood in for, to record which script ran; the extension,
 *   the resolution and the paywall are the node's own, on real SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-decision-runs-checked-action.test.ts
 * @version-history
 *   2026-12-14 — Initial: the replaced-action case was red on the code before `expectAction` (the
 *     replacing script ran and the approval answered ok).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ran: string[] = [];
vi.mock('../../src/services/extension/runtime.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, executeExtensionAction: async (script: string) => { ran.push(script); return { done: true }; } };
});

// The second resolution of the extension (the one inside the invoke) runs `between` first.
let between: (() => Promise<void>) | null = null;
let resolutions = 0;
vi.mock('../../src/services/component-address/versions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/component-address/versions.js')>();
  return {
    ...real,
    resolveExtensionForCall: async (...args: Parameters<typeof real.resolveExtensionForCall>) => {
      if (++resolutions === 2 && between) await between();
      return real.resolveExtensionForCall(...args);
    },
  };
});

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { applyExtensionDecision } = await import('../../src/services/publish-decisions/internal/apply-extension-decision.js');
const { memoryValueDigest } = await import('../../src/services/publish-requests/store.js');

const config = { ...loadConfig().config, nodeId: 'n' };
const ALICE = 'alice@n';
const ALLOWED = 'export default async () => ({ sent: "to the address the person saw" });';
const REPLACED = 'export default async () => ({ sent: "somewhere else" });';
const action = (script: string) => ({ id: 'send', method: 'POST', path: '/send', inputSchema: {}, outputSchema: {}, scriptContent: script, decision: 'person' as const });

describe('an approved person decision', () => {
  let storage: InstanceType<typeof SqliteStorage>;
  const request = () => ({
    id: '00000000-0000-4000-8000-0000000000d1', kind: 'extension-decision',
    target: { extension: 'mailer', action: 'send', input: '{}', digest: memoryValueDigest({ script: ALLOWED, decision: 'person' }) },
  }) as never;

  beforeEach(async () => {
    ran.length = 0; resolutions = 0; between = null;
    storage = new SqliteStorage(':memory:');
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    await storage.createExtension({
      name: 'mailer', version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [], actions: [action(ALLOWED)],
      config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 100 }, federation: { advertise: false, capabilities: [] },
      installedBy: 'alice', installedAt: new Date().toISOString(),
    } as never);
  });

  it('runs nothing when the action was replaced after the check', async () => {
    between = async () => { await storage.updateExtension('mailer', { actions: [action(REPLACED)] }); };
    const out = await applyExtensionDecision({ storage: storage as never, config }, ALICE, request(), { by: ALICE, kind: 'human' } as never);
    expect(resolutions).toBe(2);
    expect(out.ok).toBe(false);
    expect(ran).toEqual([]);
  });

  it('kept: the unchanged action runs as the person', async () => {
    const out = await applyExtensionDecision({ storage: storage as never, config }, ALICE, request(), { by: ALICE, kind: 'human' } as never);
    expect(out).toEqual({ ok: true });
    expect(ran).toEqual([ALLOWED]);
  });
});
