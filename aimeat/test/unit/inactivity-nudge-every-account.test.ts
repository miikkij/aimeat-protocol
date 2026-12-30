/**
 * @file test/unit/inactivity-nudge-every-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly reminder over accounts whose own marker is of a wrong form, or whose records
 *   cannot be read, on a real SQLite store: each other quiet account still gets its one mail, and the wait
 *   between two mails still holds (services/onboarding/inactivity-nudge.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/inactivity-nudge-every-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-6).
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { AT, NODE, ghii, memoryRow } from './organism-content-test-kit.js';

const sendRaw = vi.hoisted(() => vi.fn(async (_to: string) => true));
const nodeContext = vi.hoisted(() => vi.fn(() => ({ scheduler: null, email: { enabled: true, sendRaw }, aiJobs: null, workflow: null, tunnel: null })));
vi.mock('../../src/services/node/context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/node/context.js')>()), nodeContext,
}));
const { runInactivityNudgeJob } = await import('../../src/services/onboarding/inactivity-nudge.js');

const NUDGE = 'onboarding.inactivity_nudge';
const DAY = 86_400_000;
const NO_TEXT = { toString: 1, valueOf: 1 };
const PEOPLE = ['alice', 'bob', 'carol'];

let s: SqliteStorage;
let config: AimeatConfig;

beforeEach(async () => {
  sendRaw.mockClear();
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, inactivityNudge: true };
  s = new SqliteStorage(':memory:');
  for (const name of PEOPLE) {
    const email = `${name}@example.com`;
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await s.createGHII({
      username: name, nodeId: NODE, ghii: ghii(name), displayName: name, ownerName: name, totpEnabled: false, createdAt: AT, updatedAt: AT,
      notificationEmail: email, emailVerifiedAt: AT, emailHash: createHash('sha256').update(email).digest('hex'), verificationLevel: 1,
    } as never);
    await s.setMemory(memoryRow(name, 'settings.email_notifications', { enabled: true }));
  }
});
afterEach(() => s.close());

const now = Date.parse(AT) + 30 * DAY;
const pass = (at = now, storage: Storage = s as unknown as Storage) => runInactivityNudgeJob(config, storage, { now: at, epoch: 0 });
const mailed = () => sendRaw.mock.calls.map(c => c[0]).sort();
const EVERYBODY = PEOPLE.map(p => `${p}@example.com`);

describe('the nightly reminder reaches every quiet account (V1-6)', () => {
  it.each([
    ['a time that is an object', { sentAt: NO_TEXT }], ['a time that is a number', { sentAt: 5 }], ['a time that is no time', { sentAt: 'soon' }],
    ['a count that is an object', { sentAt: '2026-01-01T00:00:00.000Z', count: NO_TEXT }], ['a count that is a text', { count: '7' }],
    ['a marker that is null', null], ['a marker that is a text', 'sent'], ['a marker that is a list', [NO_TEXT]],
  ])('%s on one account: everybody gets one mail, and the marker is written anew', async (_n, value) => {
    await s.setMemory(memoryRow('alice', NUDGE, value));
    expect(await pass()).toEqual({ sent: 3, considered: 3 });
    expect(mailed()).toEqual(EVERYBODY);
    expect((await s.getMemory(ghii('alice'), NUDGE))?.value).toMatchObject({ sentAt: new Date(now).toISOString(), count: 1, delivered: true });
    await pass(now + DAY);
    expect(mailed()).toEqual(EVERYBODY);
  });

  it('an account whose marker cannot be read: the others get their mail', async () => {
    const broken = new Proxy(s, {
      get(target, name) {
        const held = Reflect.get(target, name) as unknown;
        if (name === 'getMemory') {
          return async (owner: string, key: string) => {
            if (owner === ghii('alice') && key === NUDGE) throw new Error('the row cannot be read');
            return target.getMemory(owner, key);
          };
        }
        return typeof held === 'function' ? held.bind(target) : held;
      },
    });
    expect(await pass(now, broken as unknown as Storage)).toMatchObject({ sent: 2 });
    expect(mailed()).toEqual(['bob@example.com', 'carol@example.com']);
  });

  it('kept: sixty days between two mails, and the count goes on', async () => {
    await s.setMemory(memoryRow('alice', NUDGE, { sentAt: new Date(now - 59 * DAY).toISOString(), count: 4 }));
    await pass();
    expect(mailed()).toEqual(['bob@example.com', 'carol@example.com']);
    await pass(now + 2 * DAY);
    expect(mailed()).toEqual(EVERYBODY);
    expect((await s.getMemory(ghii('alice'), NUDGE))?.value).toMatchObject({ count: 5 });
  });

  it('kept: a failed send leaves the marker, so the next night sends nothing', async () => {
    sendRaw.mockImplementation(async (to: string) => { if (to.startsWith('alice')) throw new Error('refused'); return true; });
    expect(await pass()).toEqual({ sent: 2, considered: 3 });
    expect((await s.getMemory(ghii('alice'), NUDGE))?.value).toMatchObject({ delivered: false, count: 1 });
    sendRaw.mockClear();
    sendRaw.mockImplementation(async () => true);
    await pass(now + DAY);
    expect(mailed()).toEqual([]);
  });
});
