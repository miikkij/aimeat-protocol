/**
 * @file test/unit/push-sign-out-devices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which push devices end when a person signs out (security review, item 32.1): what the E2E
 *   suite cannot reach in a run. A sign-in that expired or was ended by a password change leaves its
 *   device, signing out everywhere ends the devices from before the sign-in was recorded, and a device
 *   an agent registered is no browser of the person. On SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/push-sign-out-devices.test.ts
 * @version-history
 *   2027-01-02 — A password change after the nightly removal of ended sessions.
 *   2026-12-25 — The person who registers a device has an account; no case changed.
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 32.1).
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { endPersonSessions, endPersonSessionsAfterPasswordChange } from '../../src/services/owner/session.js';
import { endDevicesAtSignOut, endDevicesOfSessions, signedOutBearer } from '../../src/services/notifications/sign-out-devices.js';
import { registerDevice } from '../../src/services/notifications/push-devices.js';
import { runSessionPrune, SESSION_KEEP_DAYS } from '../../src/services/sign-in/session-prune.js';
import type { PushSubscriptionRecord } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';

requirePostgresWhenAsked('push-sign-out-devices');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const HOUR = 3_600_000;
const NODE = 'n.test';

/** One account nobody else in this file uses; the PostgreSQL database is shared. */
function account(s: TestStorage) {
  const owner = `alice${randomUUID().slice(0, 8)}`;
  return {
    owner,
    async signIn(expiresInMs = HOUR): Promise<string> {
      const sessionId = randomUUID();
      await s.createSession({
        sessionId, gaii: `${owner}@${NODE}`, owner,
        issuedAt: new Date(Date.now() - 2 * HOUR).toISOString(), expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      });
      return sessionId;
    },
    async device(name: string, more: Partial<PushSubscriptionRecord> = {}): Promise<string> {
      const endpoint = `https://push.test/${owner}/${name}`;
      await standingAccount(s, owner);
      await registerDevice(s, {
        ownerName: owner, endpoint, keys: { p256dh: `key-${endpoint}`, auth: 'a' },
        createdAt: new Date().toISOString(), lastUsedAt: null, ...more,
      });
      return endpoint;
    },
    devices: async () => (await s.listPushSubscriptionsByOwner(owner)).map(d => d.endpoint).sort(),
  };
}

describe.each(names)('push devices at a sign-out: %s', which => {
  it('a device keeps its sign-in, and registering the same browser again moves it to the new one', async () => {
    const s = storageOf(which);
    const a = account(s);
    const [first, second] = [await a.signIn(), await a.signIn()];
    const laptop = await a.device('laptop', { sessionId: first });
    expect((await s.listPushSubscriptionsByOwner(a.owner))[0].sessionId).toBe(first);
    await a.device('laptop', { sessionId: second });
    expect((await s.listPushSubscriptionsByOwner(a.owner))[0].sessionId).toBe(second);
    await endDevicesOfSessions(s, a.owner, [first]);
    expect(await a.devices()).toEqual([laptop]);
    await endDevicesOfSessions(s, a.owner, [second]);
    expect(await a.devices()).toEqual([]);
  });

  it('a sign-in that expired leaves its device, and signing the other devices out does not count it', async () => {
    const s = storageOf(which);
    const a = account(s);
    const here = await a.signIn();
    const expired = await a.device('old-laptop', { sessionId: await a.signIn(-HOUR) });
    const other = await a.device('tablet', { sessionId: await a.signIn() });
    const mine = await a.device('laptop', { sessionId: here });
    expect(await a.devices()).toEqual([expired, other, mine].sort());
    expect(await endPersonSessions(s, a.owner, { keep: here, liveOnly: true })).toBe(1);
    expect(await a.devices()).toEqual([expired, mine].sort());
  });

  it('a password change ends the devices of the sessions it ends', async () => {
    const s = storageOf(which);
    const a = account(s);
    const here = await a.signIn();
    const kept = await a.device('phone', { sessionId: here });
    await a.device('laptop', { sessionId: await a.signIn() });
    expect(await endPersonSessionsAfterPasswordChange(s, a.owner, here)).toBe(1);
    expect(await a.devices()).toEqual([kept]);
  });

  it('a password change ends the device of a sign-in the nightly removal already took, and no device of an app or from before', async () => {
    const s = storageOf(which);
    const a = account(s);
    const here = await a.signIn();
    const kept = await a.device('phone', { sessionId: here });
    await a.device('library-computer', { sessionId: await a.signIn(-(SESSION_KEEP_DAYS + 1) * 24 * HOUR) });
    const before = await a.device('from-before');
    const app = await a.device('app', { appId: `${a.owner}/drums.html` });
    expect(await runSessionPrune(s)).toBeGreaterThanOrEqual(1);
    expect(await endPersonSessionsAfterPasswordChange(s, a.owner, here)).toBe(0);
    expect(await a.devices()).toEqual([kept, before, app].sort());
  });

  it("signing out everywhere ends the browsers from before too, and keeps an app's and an agent's device", async () => {
    const s = storageOf(which);
    const a = account(s);
    await a.device('laptop', { sessionId: await a.signIn() });
    await a.device('from-before');
    const app = await a.device('app', { appId: `${a.owner}/drums.html` });
    const agent = await a.device('agent', { registeredBy: `bot#${a.owner}@${NODE}`, registeredCredentialIssuedAt: new Date().toISOString() });
    expect(await endPersonSessions(s, a.owner)).toBe(1);
    expect(await a.devices()).toEqual([app, agent].sort());
  });

  it('one sign-out ends the device it names, and says nothing about one it cannot judge', async () => {
    const s = storageOf(which);
    const a = account(s);
    const b = account(s);
    const laptop = await a.device('laptop');
    const bobs = await b.device('laptop');
    const who = [{ ownerName: a.owner, sessionId: await a.signIn(), app: null }];
    expect(await endDevicesAtSignOut(s, [], laptop)).toEqual({ namedEnded: null });
    expect(await endDevicesAtSignOut(s, who, undefined)).toEqual({ namedEnded: null });
    expect(await endDevicesAtSignOut(s, who, bobs)).toEqual({ namedEnded: false });
    expect(await endDevicesAtSignOut(s, [{ ...who[0], app: `${a.owner}/drums.html` }], laptop)).toEqual({ namedEnded: false });
    expect(await a.devices()).toEqual([laptop]);
    expect(await endDevicesAtSignOut(s, who, laptop)).toEqual({ namedEnded: true });
    expect(await a.devices()).toEqual([]);
    expect(await b.devices()).toEqual([bobs]);
  });
});

describe('whose sign-out a bearer is', () => {
  it('the person, a visitor and an app are one; an agent and an outside app are none', () => {
    expect(signedOutBearer({ owner: 'alice', roles: ['owner'], sessionId: 's1' })).toEqual({ ownerName: 'alice', sessionId: 's1', app: null });
    expect(signedOutBearer({ owner: 'alice', roles: ['app'], app: 'alice/drums.html' })).toEqual({ ownerName: 'alice', sessionId: null, app: 'alice/drums.html' });
    expect(signedOutBearer({ owner: 'alice', roles: ['agent'], sessionId: 's2' })).toBeNull();
    expect(signedOutBearer({ owner: 'alice', roles: ['ecosystem'] })).toBeNull();
    expect(signedOutBearer({ owner: 'alice', roles: ['app'] })).toBeNull();
  });
});
