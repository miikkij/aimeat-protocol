/**
 * @file test/unit/onboarding-stored-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an onboarding keeps: the reading of a person's AI holds one earlier reading and names
 *   of a bounded length, however many pages were pasted, and a confirmed step holds the fields that the
 *   step names and nothing else of the request.
 * @usage cd aimeat && pnpm exec vitest run test/unit/onboarding-stored-size.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { createDefaultSteps } from '../../src/models/agent-onboarding-schemas.js';
import { ONBOARDING_KEYS, recordAiModelDetected, type AiDetection } from '../../src/services/onboarding/funnel.js';
import { confirmOnboardingStep } from '../../src/services/onboarding/progress.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const GAII = `hello#alice@${NODE}`;
const config = { nodeId: NODE } as AimeatConfig;
let storage: Storage;
beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('the reading of a person\'s AI', () => {
  const paste = (over: Partial<AiDetection> = {}): Promise<void> => recordAiModelDetected(storage, config, 'alice', {
    model: 'm', vendor: 'v', client: 'claude', mcp: 'yes', source: 'meta', supersedes: true, ...over,
  });
  const stored = async () => (await storage.getMemory(ALICE, ONBOARDING_KEYS.aiModelDetected))!.value as Record<string, unknown> & { superseded?: Record<string, unknown> };

  it('keeps one earlier reading, whatever the number of pastes', async () => {
    for (let i = 0; i < 40; i++) await paste({ model: `model ${i}` });
    const v = await stored();
    expect(v.model).toBe('model 39');
    expect(v.superseded).toMatchObject({ model: 'model 38' });
    expect(v.superseded).not.toHaveProperty('superseded');
    expect(JSON.stringify(v).length).toBeLessThan(1000);
  });

  it('cuts a name to 200 characters, and leaves a real one as it is', async () => {
    await paste({ model: 'Claude Opus 4.5 (Anthropic)', client: 'x'.repeat(100_000), vendor: 'y'.repeat(100_000), unknownClient: 'z'.repeat(100_000), resolvedClient: 'claude' });
    await paste({ client: 'a'.repeat(100_000) });
    const v = await stored();
    expect(JSON.stringify(v).length).toBeLessThan(3000);
    expect(v.superseded).toMatchObject({ model: 'Claude Opus 4.5 (Anthropic)', client: 'x'.repeat(200), resolved_client: 'claude' });
  });

  it('a record that grew before the limit is small after the next paste', async () => {
    let old: Record<string, unknown> = { model: 'q'.repeat(5000), client: 'claude', source: 'meta', at: 'x' };
    for (let i = 0; i < 20; i++) old = { model: 'q'.repeat(5000), client: 'claude', source: 'meta', at: 'x', superseded: old };
    const at = '2026-12-01T00:00:00.000Z';
    await storage.setMemory({ key: ONBOARDING_KEYS.aiModelDetected, ownerGaii: ALICE, value: old as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await paste();
    expect(JSON.stringify(await stored()).length).toBeLessThan(2000);
  });
});

describe('a confirmed step', () => {
  const start = () => storage.createOnboarding({ agentGaii: GAII, status: 'in_progress', startedAt: '2026-12-03T17:00:00.000Z', steps: createDefaultSteps('interactive') });
  const confirm = async (step: string, body: Record<string, unknown>) => confirmOnboardingStep(storage, GAII, step, body);
  const details = async (step: string) => (await storage.getOnboarding(GAII))!.steps.find(s => s.id === step)!.details;

  it('stores the fields the step names, and not the rest of the request', async () => {
    await start();
    const extra = { junk: 'j'.repeat(50_000) };
    // read_directives first: the first confirmed step runs the automatic checks, which pass it too.
    expect(await confirm('read_directives', { confirmed: true, ...extra })).toMatchObject({ ok: true });
    expect(await confirm('install_skill', { version: '1.0', platform: 'claude', ...extra })).toMatchObject({ ok: true });
    expect(await confirm('declare_services', { services: [{ name: 'Rents', description: 'Rents of a city', ...extra }], ...extra })).toMatchObject({ ok: true });
    expect(await details('install_skill')).toEqual({ version: '1.0', platform: 'claude' });
    expect(await details('read_directives')).toEqual({ confirmed: true });
    expect(await details('declare_services')).toEqual({ services: [{ name: 'Rents', description: 'Rents of a city' }] });
  });

  it('takes a hundred services, and names the limit when there are more', async () => {
    await start();
    const many = (n: number) => ({ services: Array.from({ length: n }, (_, i) => ({ name: `Service ${i}` })) });
    expect(await confirm('declare_services', many(101))).toMatchObject({ ok: false, code: 'VALIDATION_ERROR', message: expect.stringMatching(/100/) });
    expect(await confirm('declare_services', many(100))).toMatchObject({ ok: true });
  });
});
