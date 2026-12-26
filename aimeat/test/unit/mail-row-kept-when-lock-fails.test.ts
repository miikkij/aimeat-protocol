/**
 * @file test/unit/mail-row-kept-when-lock-fails.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mail that left has its row in the send log, counts in the daily limit and is reported as
 *   sent, also when one database call of the lock or the counter fails after the delivery
 *   (services/outbound/internal/daily-limit.ts, settle). Each of those calls fails once in turn.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-row-kept-when-lock-fails.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: a lock that failed left a sent mail unlogged and uncounted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import type { AimeatConfig } from '../../src/config.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';

requirePostgresWhenAsked('mail-row-kept-when-lock-fails.test.ts');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const cfg = {
  nodeId: 'unit-node', baseUrl: 'http://localhost:40050', outboundDailyLimit: 1,
  connectionsEnabled: false, companySmtpPrivateHosts: [],
} as unknown as AimeatConfig;
const CALLS = ['readEphemeralCounter', 'bumpEphemeralCounter', 'releaseEphemeralCounter'] as const;

afterEach(() => { vi.restoreAllMocks(); setActiveEmailService(null as never); registerSessionAuth(null, null); });

describe.each(names)('a sent mail is logged and counted when a call after it fails: %s', (which) => {
  // The calls after a delivery, in order: the lock is read and taken, the place is given back, the lock is released.
  it.each([1, 2, 3, 4])('call number %i fails', async (nth) => {
    const s = storageOf(which);
    registerSessionAuth(s, cfg);
    const ghii = `alice${randomUUID().slice(0, 8)}@unit-node`;
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: `bob-${randomUUID().slice(0, 8)}@example.com` });
    let mails = 0, after = 0, failed = 0;
    for (const m of CALLS) {
      const real = (s[m] as (...a: unknown[]) => Promise<unknown>).bind(s);
      vi.spyOn(s, m).mockImplementation((async (...a: unknown[]) => {
        if (mails === 1 && ++after === nth) { failed++; throw new Error('connection lost'); }
        return real(...a);
      }) as never);
    }
    setActiveEmailService({ enabled: true, sendWithAttachments: async () => { mails++; return true; } } as unknown as EmailService);
    const send = () => sendOutbound(cfg, s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' })
      .then(() => 'sent', (e: { code?: string }) => e.code ?? String(e));
    const first = await send();
    const rows = await s.countOutboundMessagesSince(ghii, new Date(Date.now() - 60_000).toISOString());
    const second = await send();
    expect({ first, failed, rows, second, mails }).toEqual({ first: 'sent', failed: 1, rows: 1, second: 'DAILY_LIMIT', mails: 1 });
  }, 20_000);
});
