/**
 * @file test/unit/config-ai-tighten-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A change an AI asks for that waits behind the operator's stricter one does not make the
 *   setting looser (services/config/strictness.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-ai-tighten-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const PATH = 'auth.two_step_required';
const person = { roles: ['owner', 'operator'] } as never;
const ai = { sub: 'bot#opal@node', roles: ['agent'], scopes: ['operator:admin'] } as never;

it('a looser value an AI asked for while a stricter one was being saved is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimeat-ai-tighten-'));
  const raw = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage;
  let open: () => void = () => {};
  let gate: Promise<void> | null = new Promise<void>(r => { open = r; });
  const slow = new Proxy(raw, { get: (t, k) => {
    if (k === 'setConfigValue') return async (p: string, v: string) => { const g = gate; gate = null; await raw.setConfigValue(p, v); await g; };
    const v = Reflect.get(t, k) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } });
  const config = { ...loadConfig().config, twoStepRequired: 'off' } as never as ReturnType<typeof loadConfig>['config'];
  try {
    const mine = applyConfigChanges({ config, storage: slow, caller: person }, [{ path: PATH, value: 'everyone' }]);
    await new Promise(r => setTimeout(r, 10));
    const its = applyConfigChanges({ config, storage: slow, caller: ai }, [{ path: PATH, value: 'operators' }]);
    await new Promise(r => setTimeout(r, 10));
    open();
    const out = [await mine, await its];
    // One after the other the rule holds.
    const after = await applyConfigChanges({ config: { ...config, twoStepRequired: 'everyone' } as never, storage: slow, caller: ai }, [{ path: PATH, value: 'operators' }]);
    expect(after.refused?.code).toBe('PERSON_REQUIRED');
    expect({ stored: (await raw.getAllConfigValues())[PATH], running: config.twoStepRequired, answer: out[1].applied }).toEqual({ stored: 'everyone', running: 'everyone', answer: [] });
  } finally {
    await (raw as unknown as { close: () => Promise<void> }).close();
    rmSync(dir, { recursive: true, force: true });
  }
});
