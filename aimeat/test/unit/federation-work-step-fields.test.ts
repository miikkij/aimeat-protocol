/**
 * @file test/unit/federation-work-step-fields.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signed step of work holds each field in its own type before anything reads it
 *   (services/federation/work/wire.ts readWorkStep), and the usage buffer keeps the reason of a call as
 *   short text, so one call's reason cannot lose the waiting rows of other accounts.
 * @usage cd aimeat && pnpm vitest run test/unit/federation-work-step-fields.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-31 — The account names have 8 random characters, as in the other unit files: the tests of
 *     the file share one storage, and two equal names would mix their rows.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-5).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { initUsageBuffer, recordUsageCall, storeWaitingCalls } from '../../src/services/usage/usage-buffer.js';
import { receiveWorkStep } from '../../src/services/federation/work/receive.js';
import { closeServers, link, makeServer, signedStep, workRow, type Server } from './federation-work-pair.js';

const HOME = 'aimeat-unit-sf-home';
const PROV = 'aimeat-unit-sf-prov';
const SCRIPTS = '我能吞下玻璃而不傷身體 · أنا قادر على أكل الزجاج · 👩‍👩‍👧‍👦 · 𠜎';
let home: Server;
let prov: Server;

const code = () => `tc-1765000000001-${randomUUID().slice(0, 8)}`;
const work = async (status = 'pending') => { const tc = code(); await workRow(prov, home, 'provider', tc, { status } as never); return tc; };
/** Send `fields` from the home as a step, and say what the provider's server answers. */
const send = async (tc: string, fields: Record<string, unknown>) => {
  const { signed } = await signedStep(home, { tracking_code: tc, to_node: PROV, ...fields } as never);
  const out = await receiveWorkStep(prov.deps, { node: HOME, publicKey: home.publicKey, via: 'peer' }, signed);
  return { status: out.status, code: (out.body as { error?: { code: string } }).error?.code };
};
const rowsOf = async (ownerGhii: string) => (await prov.storage.listUsageCalls({ ownerGhii })) as unknown as Array<{ reason: string }>;
const call = (ownerGhii: string, reason?: unknown) => recordUsageCall({ ownerGhii, surface: 'mcp', coordinate: 'aimeat_memory_read', reason } as never);

beforeAll(async () => {
  home = await makeServer(HOME);
  prov = await makeServer(PROV);
  link(home, prov);
  initUsageBuffer(prov.storage, 3_600_000);
}, 60_000);
afterAll(async () => { await closeServers(); });
beforeEach(async () => { await storeWaitingCalls(); });

describe('a cancel step', () => {
  it.each([
    ['an object', { a: 1 }], ['a list', ['x']], ['a number', 5], ['a NUL character', 'a\u0000b'], ['half a surrogate pair', 'a\ud83d'],
  ])('with %s as its reason is refused, and the waiting rows of the other accounts are stored', async (_what, reason) => {
    const carol = `carol${randomUUID().slice(0, 8)}@${PROV}`;
    call(carol, 'before');
    const tc = await work();
    expect(await send(tc, { step: 'status', status: 'cancelled', reason })).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect((await prov.storage.getWork(tc))!.status).toBe('pending');
    call(carol, 'after');
    await storeWaitingCalls();
    expect((await rowsOf(carol)).map(r => r.reason).sort()).toEqual(['after', 'before']);
  });

  it('with a text reason of any script, a long one, a null one and none cancels the work', async () => {
    for (const reason of [SCRIPTS, 'x'.repeat(50_000), null, undefined]) {
      const tc = await work();
      expect((await send(tc, { step: 'status', status: 'cancelled', reason })).status).toBe(200);
      expect((await prov.storage.getWork(tc))!.status).toBe('cancelled');
    }
    await storeWaitingCalls();
    const rows = await rowsOf(`bob@${PROV}`);
    expect(rows.some(r => r.reason === SCRIPTS)).toBe(true);
    expect(Math.max(...rows.map(r => r.reason.length))).toBeLessThanOrEqual(2048);
  });
});

describe('a step of another server', () => {
  it.each([
    ['action_id', 5], ['requester', {}], ['provider', ['x']], ['input', 'text'], ['ttl_expires_at', 5], ['priority', {}], ['toll', '5'],
    ['comment', {}], ['score', '5'], ['event', 5], ['dispute_id', {}], ['to_requester', '1'], ['burned', {}], ['settlement', 'x'],
    ['tracking_codes', 'x'], ['tracking_codes', [5]], ['pseudonym', 5], ['open', [{}]], ['of', 5], ['now', {}], ['code', 5], ['http', '400'],
    ['metadata', { deep: 'a\u0000b' }], ['later_field', { t: 'a\u0000b' }],
  ])('with `%s` of another type or with a NUL is refused', async (field, value) => {
    const tc = await work();
    expect(await send(tc, { step: 'status', status: 'cancelled', [field]: value })).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect((await prov.storage.getWork(tc))!.status).toBe('pending');
  });

  it('nested deeper than a JSON value may be is refused', async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 1000; i++) deep = [deep];
    expect(await send(await work(), { step: 'status', status: 'cancelled', metadata: deep })).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
  });

  it('with a field this version does not know is taken', async () => {
    const tc = await work();
    expect((await send(tc, { step: 'status', status: 'cancelled', later_field: { any: [1, SCRIPTS] } })).status).toBe(200);
  });

  it('rates delivered work, with a comment of any script', async () => {
    const tc = await work('delivered');
    expect((await send(tc, { step: 'rating', score: 5, comment: SCRIPTS })).status).toBe(200);
    expect((await prov.storage.getWork(tc))!.rating).toEqual({ score: 5, comment: SCRIPTS });
  });
});

describe('the usage buffer', () => {
  it.each([['an object', { a: 1 }], ['a number', 7], ['a NUL', 'a\u0000b'], ['half a surrogate pair', 'a\ud83d'], ['a long text', '界'.repeat(100_000)]])(
    'stores the rows beside a call whose reason is %s', async (_what, reason) => {
      const dave = `dave${randomUUID().slice(0, 8)}@${PROV}`, erin = `erin${randomUUID().slice(0, 8)}@${PROV}`;
      call(dave, 'timeout');
      call(erin, reason);
      await storeWaitingCalls();
      expect((await rowsOf(dave)).map(r => r.reason)).toEqual(['timeout']);
      const [row] = await rowsOf(erin);
      expect(typeof row!.reason).toBe('string');
      expect(row!.reason.length).toBeLessThanOrEqual(2048);
      expect(row!.reason).not.toContain('\u0000');
      expect(Buffer.from(row!.reason, 'utf8').toString('utf8')).toBe(row!.reason);
    });
});
