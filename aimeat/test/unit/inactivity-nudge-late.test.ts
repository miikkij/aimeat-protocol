/**
 * @file test/unit/inactivity-nudge-late.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly reminder and an account that is erased, given to somebody else, disabled or
 *   given another address while the pass runs (services/onboarding/inactivity-nudge.ts, security review portion 64,
 *   F-422e67b79e), on a real storage of each provider: no mail, and no record under the name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/inactivity-nudge-late.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

const sendRaw = vi.hoisted(() => vi.fn(async (_to: string) => true));
const nodeContext = vi.hoisted(() => vi.fn(() => ({ scheduler: null, email: { enabled: true, sendRaw }, aiJobs: null, workflow: null, tunnel: null })));
vi.mock('../../src/services/node/context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/node/context.js')>()), nodeContext,
}));
const { runInactivityNudgeJob } = await import('../../src/services/onboarding/inactivity-nudge.js');

requirePostgresWhenAsked('inactivity-nudge-late');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, inactivityNudge: true };
const DAY = 86_400_000;
const NUDGE = 'onboarding.inactivity_nudge';
const hashOf = (a: string) => createHash('sha256').update(a).digest('hex');
const proven = (email: string) => ({ notificationEmail: email, emailVerifiedAt: new Date().toISOString(), emailHash: hashOf(email), verificationLevel: 1 as const });

beforeAll(() => setThisNodeId(NODE));
beforeEach(() => { sendRaw.mockReset(); sendRaw.mockResolvedValue(true); });

const addressOf = (p: People) => `${p.alice}@example.com`;
/** Alice, who has a proven address and takes these mails, and the pass a month after she was last here. */
async function quiet(s: TestStorage): Promise<People> {
  const p = await people(s);
  const at = new Date().toISOString();
  await s.updateGHII(p.aliceGhii, proven(addressOf(p)));
  await s.setMemory({ key: 'settings.email_notifications', ownerGaii: p.aliceGhii, value: { enabled: true }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  return p;
}
const pass = (s: TestStorage) => runInactivityNudgeJob(config, s, { now: Date.now() + 30 * DAY, epoch: 0 });
/** Run the pass; when it has read alice's consent (the last read before the marker), do `meanwhile`. */
async function passWith(s: TestStorage, p: People, meanwhile: () => Promise<unknown>) {
  const held = holdFirst(s, 'getMemory', 'after', a => a[0] === p.aliceGhii && a[1] === 'settings.email_notifications');
  const run = pass(s);
  await held.began;
  await meanwhile();
  held.release();
  held.restore();
  return run;
}
const mailed = () => sendRaw.mock.calls.map(c => c[0]);

for (const name of names) {
  describe(`the nightly reminder on ${name}`, () => {
    it('mails a quiet account and writes its marker and the mail log', async () => {
      const s = storageOf(name), p = await quiet(s);
      await pass(s);
      expect(mailed()).toContain(addressOf(p));
      expect((await s.getMemory(p.aliceGhii, NUDGE))?.value).toMatchObject({ delivered: true, count: 1 });
      expect((await s.listMemory(p.aliceGhii, {})).some(r => JSON.stringify(r.value).includes('"kind":"nudge"'))).toBe(true);
      await eraseOwner(s, NODE, p.alice, config);
    });

    it('sends nothing to an account erased meanwhile, and leaves no record under the name', async () => {
      const s = storageOf(name), p = await quiet(s);
      await passWith(s, p, () => eraseOwner(s, NODE, p.alice, config));
      expect(mailed()).toEqual([]);
      expect(await s.getMemory(p.aliceGhii, NUDGE)).toBeNull();
      expect(await s.listMemory(p.aliceGhii, {})).toEqual([]);
    });

    it('sends nothing to the next holder of the name', async () => {
      const s = storageOf(name), p = await quiet(s);
      await passWith(s, p, async () => {
        await eraseOwner(s, NODE, p.alice, config);
        const at = new Date(Date.now() + 1000).toISOString();
        await s.createOwner({ name: p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
        await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Dave', totpEnabled: false, createdAt: at, updatedAt: at, ...proven(`dave-${addressOf(p)}`) });
      });
      expect(mailed()).toEqual([]);
      expect(await s.getMemory(p.aliceGhii, NUDGE)).toBeNull();
      await eraseOwner(s, NODE, p.alice, config);
    });

    it('sends nothing to an account disabled meanwhile or before, and mails it after it is enabled', async () => {
      const s = storageOf(name), p = await quiet(s);
      await passWith(s, p, () => s.updateOwner(p.alice, { disabledAt: new Date().toISOString(), disabledBy: 'carol' }));
      expect(mailed()).toEqual([]);
      await pass(s);
      expect(mailed()).toEqual([]);
      expect(await s.getMemory(p.aliceGhii, NUDGE)).toBeNull();
      await s.updateOwner(p.alice, { disabledAt: null, disabledBy: null });
      await pass(s);
      expect(mailed()).toEqual([addressOf(p)]);
      await eraseOwner(s, NODE, p.alice, config);
    });

    it('mails the address the account has now, not the one it had when the pass began', async () => {
      const s = storageOf(name), p = await quiet(s);
      await passWith(s, p, () => s.updateGHII(p.aliceGhii, proven(`new-${addressOf(p)}`)));
      expect(mailed()).toEqual([`new-${addressOf(p)}`]);
      await eraseOwner(s, NODE, p.alice, config);
    });

    it('writes no mail log for an account erased while its mail went out', async () => {
      const s = storageOf(name), p = await quiet(s);
      sendRaw.mockImplementation(async () => { await eraseOwner(s, NODE, p.alice, config); return true; });
      await pass(s);
      expect(mailed()).toEqual([addressOf(p)]);
      expect(await s.listMemory(p.aliceGhii, {})).toEqual([]);
    });
  });
}
