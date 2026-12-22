/**
 * @file test/unit/share-notice-count.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description services/datapackage/share-notices.ts: an outside party gets one mail per event, however
 *   many of the ended shares are its own, and each mail takes a turn of the account's mail allowance
 *   (security review portion 37, coherence C5). Use kept: every party of the package is told. On SQLite
 *   in memory with a mail service that records its calls.
 * @usage cd aimeat && pnpm exec vitest run test/unit/share-notice-count.test.ts
 * @version-history
 *   2026-12-22 — Initial. Red on the old source: three mails to one party, and no turn taken.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { ConsentRecord, Storage } from '../../src/storage/interface.js';
import type { PartyRecord } from '../../src/services/parties/contract.js';
import { insertParty } from '../../src/services/parties/store.js';
import { noticeWithdrawn } from '../../src/services/datapackage/share-notices.js';
import { MAIL_SEND_LIMIT, takeMailSendOnNode } from '../../src/services/account/limits.js';
import { provideNodeService } from '../../src/services/node/context.js';
import type { EmailService } from '../../src/services/email.js';

type TestStorage = Storage & { close(): void | Promise<void> };
let s: TestStorage;
const mails: string[] = [];

const party = (name: string, contact?: string): PartyRecord => ({
  uid: `uid-${name}`, name, displayName: name, kind: 'person', status: 'active', createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'alice@node', keys: [], failedAttempts: 0, lastSeenAt: null, ...(contact ? { contact } : {}),
});
const share = (name: string, n: number) => ({ id: `${name}-${n}`, recipient: `party:${name}`, metadata: { partyUid: `uid-${name}` } }) as unknown as ConsentRecord;

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
  provideNodeService('email', {
    enabled: true, sendNotification: vi.fn(async (to: string) => { mails.push(to); return true; }),
  } as unknown as EmailService);
}, 60_000);
afterAll(async () => { provideNodeService('email', null); await s.close(); });
afterEach(() => { mails.length = 0; });

describe('the notice of a withdrawn data package', () => {
  it('one party with three shares gets one mail, and every other party gets its own', async () => {
    await insertParty(s, 'alice@node', party('bob', 'bob@example.test'));
    await insertParty(s, 'alice@node', party('carol', 'carol@example.test'));
    await insertParty(s, 'alice@node', party('dave'));
    const ended = [share('bob', 1), share('bob', 2), share('carol', 1), share('bob', 3), share('dave', 1)];
    expect(await noticeWithdrawn({ storage: s }, 'alice@node', 'prices', ended)).toBe(2);
    expect([...mails].sort()).toEqual(['bob@example.test', 'carol@example.test']);
  });

  it('each mail takes a turn of the account, and with none left nothing more is sent', async () => {
    await insertParty(s, 'erin@node', party('bob', 'bob@example.test'));
    await insertParty(s, 'erin@node', party('carol', 'carol@example.test'));
    for (let i = 0; i < MAIL_SEND_LIMIT.max - 1; i++) expect((await takeMailSendOnNode('erin@node')).ok).toBe(true);
    expect(await noticeWithdrawn({ storage: s }, 'erin@node', 'prices', [share('bob', 1), share('carol', 1)])).toBe(1);
    expect(mails).toHaveLength(1);
    expect((await takeMailSendOnNode('erin@node')).ok).toBe(false);
  });
});
