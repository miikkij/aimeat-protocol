/**
 * @file test/unit/config-operator-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's agent holding operator:admin changes every setting the operator does
 *   (Jouni, 2026-12-24). It replaces config-strictness, config-tighten-only and config-ai-tighten-order,
 *   whose only subject was the rule that an AI could make fifteen settings stricter and not looser.
 *   What a PERSON got from those paths is kept as the contract: fixtures/config-operator-answers.json
 *   holds the person's answers collected on 2026-11-04 (cc-jouni-arch-afix 0fc46b7c9) for five settings,
 *   every pair of values and the mixed requests, and every caller the operator question admits now gets
 *   the same answer word for word, the cross-checks TWO_STEP_NEEDS_TOTP and OPERATOR_LOCKOUT included.
 *   The paths that ask the operator question themselves still refuse a caller without the permission.
 * @structure callers and settings · the person's answers for every caller · the fifteen settings, both
 *   ways · the reset · two changes at once
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-operator-answers.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial (security review, item 50.5a).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { changeNodeSettings } from '../../src/services/config/admin-view.js';
import { applyConfigChanges, resetConfigValue } from '../../src/services/config/apply.js';
import { setClassificationSwitch, type SwitchCaller } from '../../src/services/config/classification-switch.js';

const BEFORE = JSON.parse(readFileSync(new URL('./fixtures/config-operator-answers.json', import.meta.url), 'utf-8')) as Record<string, unknown>;
const NODE_ID = 'aimeat-local-001-dev';
const OP = 'tightop';

/** The callers the operator question admits, one per kind of credential (classification/reader-kind.ts). */
const CALLERS: Record<string, SwitchCaller> = {
  person: { sub: OP, owner: OP, roles: ['owner', 'operator'] },
  ownerPat: { sub: OP, owner: OP, roles: ['owner', 'operator'], via: 'pat' },
  narrowPat: { sub: `pat#${OP}@${NODE_ID}`, owner: OP, roles: ['agent'], scopes: ['operator:admin'], via: 'pat' },
  agent: { sub: `claude#${OP}@${NODE_ID}`, owner: OP, roles: ['agent'], scopes: ['operator:admin'] },
};
const ANONYMOUS: SwitchCaller = { sub: 'anon', owner: 'anon', roles: ['owner'], anonymous: true };
const WITHOUT_THE_WORD: SwitchCaller = { sub: `plain#${OP}@${NODE_ID}`, owner: OP, roles: ['agent'], scopes: ['*'] };

/** Five settings, each with its running config key and its values, open to strict. */
const SETTINGS: { path: string; key: keyof AimeatConfig; values: string[] }[] = [
  { path: 'classification.mode', key: 'classificationMode', values: ['off', 'owner', 'all'] },
  { path: 'auth.two_step_required', key: 'twoStepRequired', values: ['off', 'operators', 'everyone'] },
  { path: 'auth.password_sign_in', key: 'passwordSignIn', values: ['on', 'operators', 'off'] },
  { path: 'auth.sign_in_lockout', key: 'signInLockout', values: ['off', 'on'] },
  { path: 'mcp.capability_use_approval', key: 'mcpCapabilityUseApproval', values: ['off', 'operators', 'ask'] },
];

/** The mixed requests of the fixture. */
const BATCHES: { name: string; start: Partial<AimeatConfig>; changes: { path: string; value: unknown }[] }[] = [
  { name: 'classification loosen, then two-step loosen', start: { classificationMode: 'all', twoStepRequired: 'everyone' },
    changes: [{ path: 'classification.mode', value: 'owner' }, { path: 'auth.two_step_required', value: 'off' }] },
  { name: 'two-step loosen, then classification loosen', start: { classificationMode: 'all', twoStepRequired: 'everyone' },
    changes: [{ path: 'auth.two_step_required', value: 'off' }, { path: 'classification.mode', value: 'owner' }] },
  { name: 'password loosen, then two-step loosen', start: { passwordSignIn: 'off', twoStepRequired: 'everyone' },
    changes: [{ path: 'auth.password_sign_in', value: 'on' }, { path: 'auth.two_step_required', value: 'off' }] },
  { name: 'two-step loosen, then password loosen', start: { passwordSignIn: 'off', twoStepRequired: 'everyone' },
    changes: [{ path: 'auth.two_step_required', value: 'off' }, { path: 'auth.password_sign_in', value: 'on' }] },
  { name: 'lockout off, then password loosen', start: { passwordSignIn: 'off', signInLockout: 'on' },
    changes: [{ path: 'auth.sign_in_lockout', value: 'off' }, { path: 'auth.password_sign_in', value: 'operators' }] },
  { name: 'capability loosen, then classification loosen', start: { classificationMode: 'all', mcpCapabilityUseApproval: 'ask' },
    changes: [{ path: 'mcp.capability_use_approval', value: 'off' }, { path: 'classification.mode', value: 'off' }] },
  { name: 'capability loosen, then two-step loosen', start: { twoStepRequired: 'everyone', mcpCapabilityUseApproval: 'ask' },
    changes: [{ path: 'mcp.capability_use_approval', value: 'operators' }, { path: 'auth.two_step_required', value: 'operators' }] },
  { name: 'capability loosen, then two-step required while TOTP is off', start: { twoStepRequired: 'off', totpEnabled: false, mcpCapabilityUseApproval: 'ask' },
    changes: [{ path: 'mcp.capability_use_approval', value: 'off' }, { path: 'auth.two_step_required', value: 'operators' }] },
  { name: 'capability loosen, then password off with no operator who has another way in', start: { passwordSignIn: 'on', mcpCapabilityUseApproval: 'ask' },
    changes: [{ path: 'mcp.capability_use_approval', value: 'off' }, { path: 'auth.password_sign_in', value: 'off' }] },
  { name: 'two-step loosen, then TOTP off while required', start: { twoStepRequired: 'everyone', totpEnabled: true },
    changes: [{ path: 'auth.two_step_required', value: 'operators' }, { path: 'totp.enabled', value: false }] },
  { name: 'stricter, then looser, on one setting', start: { mcpCapabilityUseApproval: 'operators' },
    changes: [{ path: 'mcp.capability_use_approval', value: 'ask' }, { path: 'mcp.capability_use_approval', value: 'off' }] },
  { name: 'classification stricter, then looser', start: { classificationMode: 'owner' },
    changes: [{ path: 'classification.mode', value: 'all' }, { path: 'classification.mode', value: 'owner' }] },
  { name: 'TOTP on and two-step required in one request', start: { twoStepRequired: 'off', totpEnabled: false },
    changes: [{ path: 'totp.enabled', value: true }, { path: 'auth.two_step_required', value: 'everyone' }] },
  { name: 'a stricter value and an ordinary setting', start: { signInLockout: 'off' },
    changes: [{ path: 'auth.sign_in_lockout', value: 'on' }, { path: 'auth.access_ttl_seconds', value: 1200 }] },
  { name: 'a value the setting does not take', start: { twoStepRequired: 'everyone' },
    changes: [{ path: 'auth.two_step_required', value: 'sometimes' }] },
];

/** The fifteen settings that had the rule: [path, config key, the strict value, the open value]. */
const FIFTEEN: [string, keyof AimeatConfig, unknown, unknown][] = [
  ['agents.approved_client_list', 'approvedClientList', ['one-client'], ['one-client', 'another-client']],
  ['agents.approved_clients', 'approvedClients', true, false],
  ['agents.operator_stop_all', 'operatorStopAll', false, true],
  ['auth.password_sign_in', 'passwordSignIn', 'operators', 'on'],
  ['auth.sign_in_lockout', 'signInLockout', 'on', 'off'],
  ['auth.two_step_required', 'twoStepRequired', 'everyone', 'off'],
  ['classification.mode', 'classificationMode', 'all', 'off'],
  ['compliance.regulated_ai_modes', 'regulatedAiModes', ['health=block'], []],
  ['features.company_booking', 'companyBookingEnabled', false, true],
  ['features.company_public', 'companyPublicEnabled', false, true],
  ['mcp.capability_use_approval', 'mcpCapabilityUseApproval', 'ask', 'off'],
  ['mcp.enterprise_managed_auth', 'mcpEnterpriseManagedAuth', false, true],
  ['mcp.remote_classification_check', 'mcpRemoteClassificationCheck', true, false],
  ['mcp.remote_digests', 'mcpRemoteDigests', true, false],
  ['mcp.remote_registry_only', 'mcpRemoteRegistryOnly', true, false],
];

let dir = '';
let storage: SqliteStorage;
const base = { ...loadConfig().config, nodeId: NODE_ID, totpEnabled: true, classificationMode: 'off', twoStepRequired: 'off',
  passwordSignIn: 'on', signInLockout: 'off', mcpCapabilityUseApproval: 'operators' } as AimeatConfig;
const fresh = (start: Partial<AimeatConfig>): AimeatConfig => ({ ...base, sealedConfigKeys: [], ...start });
const stored = async (path: string): Promise<string | undefined> => (await storage.getAllConfigValues())[path];

/** What a caller sees of a changeNodeSettings answer. */
function shapeOf(r: Awaited<ReturnType<typeof changeNodeSettings>>): Record<string, unknown> {
  if (!r.ok) return { ok: false, status: r.status, code: r.code, message: r.message, ...(r.details ? { details: r.details } : {}) };
  return { ok: true, applied: r.applied, ...(r.errors ? { errors: r.errors } : {}), note: r.note };
}
async function switchAnswer(config: AimeatConfig, caller: SwitchCaller, to: string): Promise<Record<string, unknown>> {
  try {
    return { ok: true, ...(await setClassificationSwitch({ storage, config }, caller, to)) };
  } catch (e) {
    const err = e as { code?: string; status?: number; message?: string };
    return { ok: false, code: err.code, status: err.status, message: err.message };
  }
}

beforeAll(async () => {
  // A file, not ':memory:': an in-memory store answers that it cannot keep settings (READONLY_CONFIG).
  dir = mkdtempSync(join(tmpdir(), 'aimeat-op-answers-'));
  storage = new SqliteStorage(join(dir, 'node.db'));
  await storage.createOwner({ name: OP, displayName: OP, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
});
afterAll(() => { storage.close(); rmSync(dir, { recursive: true, force: true }); });

describe('every caller the operator question admits gets the person\'s answer', () => {
  it('every pair of values, the mixed requests and the classification switch', async () => {
    let compared = 0;
    const same = (name: string, who: string, answer: unknown): void => {
      expect(BEFORE[name], `the fixture holds ${name}`).toBeDefined();
      expect(JSON.parse(JSON.stringify(answer)), `${name}, asked by ${who}`).toEqual(BEFORE[name]);
      compared++;
    };
    for (const [who, caller] of Object.entries(CALLERS)) {
      for (const s of SETTINGS) {
        for (const from of s.values) {
          for (const to of [...s.values, 'bogus']) {
            const config = fresh({ [s.key]: from } as Partial<AimeatConfig>);
            same(`put ${s.path} ${from}->${to} person`, who, shapeOf(await changeNodeSettings({ config, storage }, caller, [{ path: s.path, value: to }])));
          }
        }
      }
      for (const b of BATCHES) {
        same(`batch ${b.name} person`, who, shapeOf(await changeNodeSettings({ config: fresh(b.start), storage }, caller, b.changes)));
      }
      for (const from of ['off', 'owner', 'all']) {
        for (const to of ['off', 'owner', 'all', 'bogus']) {
          same(`switch ${from}->${to} person`, who, await switchAnswer(fresh({ classificationMode: from as never }), caller, to));
        }
      }
    }
    expect(compared).toBe(81 * Object.keys(CALLERS).length);
  }, 60_000);

  it('the switch asks the operator question itself: no permission, no change', async () => {
    for (const from of ['off', 'owner', 'all'] as const) {
      for (const to of ['off', 'owner', 'all', 'bogus']) {
        expect(await switchAnswer(fresh({ classificationMode: from }), ANONYMOUS, to)).toEqual(BEFORE[`switch ${from}->${to} anonymous`]);
      }
    }
    const config = fresh({ classificationMode: 'all' });
    expect(await switchAnswer(config, WITHOUT_THE_WORD, 'off')).toMatchObject({ ok: false, status: 403, code: 'OPERATOR_REQUIRED' });
    expect(config.classificationMode).toBe('all');
  });
});

describe('the fifteen settings that had the rule', () => {
  for (const [path, key, strict, open] of FIFTEEN) {
    it(`${path}: the operator's agent makes it stricter and looser`, async () => {
      const config = fresh({ [key]: open } as Partial<AimeatConfig>);
      for (const value of [strict, open]) {
        const r = await changeNodeSettings({ config, storage }, CALLERS.agent, [{ path, value }]);
        expect(r.ok, JSON.stringify(r)).toBe(true);
        expect(config[key]).toEqual(value);
        // A list is stored with commas between its values, everything else as its text.
        expect(await stored(path)).toBe(Array.isArray(value) ? value.join(',') : String(value));
      }
    });
  }
});

describe('the reset and two changes at once', () => {
  it('a reset removes the saved value and names no caller of its own: the route asks who it is', async () => {
    await storage.setConfigValue('auth.sign_in_lockout', 'on');
    expect(await resetConfigValue({ storage }, 'auth.sign_in_lockout')).toEqual({ ok: true });
    expect(await stored('auth.sign_in_lockout')).toBeUndefined();
  });

  it('two changes at once are saved one after the other, and the later one stands in both places', async () => {
    const PATH = 'auth.two_step_required';
    let open: () => void = () => {};
    let gate: Promise<void> | null = new Promise<void>(r => { open = r; });
    const raw = storage as unknown as Storage;
    const slow = new Proxy(raw, { get: (t, k) => {
      if (k === 'setConfigValue') return async (p: string, v: string) => { const g = gate; gate = null; await raw.setConfigValue(p, v); await g; };
      const v = Reflect.get(t, k) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } });
    const config = fresh({ twoStepRequired: 'off' });
    const first = applyConfigChanges({ config, storage: slow }, [{ path: PATH, value: 'everyone' }]);
    await new Promise(r => setTimeout(r, 10));
    const second = applyConfigChanges({ config, storage: slow }, [{ path: PATH, value: 'operators' }]);
    await new Promise(r => setTimeout(r, 10));
    open();
    expect((await first).applied).toEqual([{ path: PATH, old_value: 'off', new_value: 'everyone' }]);
    expect((await second).applied).toEqual([{ path: PATH, old_value: 'everyone', new_value: 'operators' }]);
    expect({ stored: await stored(PATH), running: config.twoStepRequired }).toEqual({ stored: 'operators', running: 'operators' });
  });
});
