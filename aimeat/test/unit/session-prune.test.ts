/**
 * @file test/unit/session-prune.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly removal of ended sessions, on both databases: a session that ended more
 *   than 30 days ago goes, and every session that can still be used, or that still refuses a token,
 *   stays. The revoked session is the case that matters: isSessionRevoked answers false without a row.
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import { seedCoreScheduledJobs } from '../../src/services/core-jobs/job-seeding.js';
import { registerCoreHandlers } from '../../src/services/core-jobs/core-jobs.js';
import { runSessionPrune, SESSION_KEEP_DAYS } from '../../src/services/sign-in/session-prune.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('session-prune');

const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const dir = mkdtempSync(join(tmpdir(), 'aimeat-session-prune-'));
const open = new Map<string, Storage & { close(): void | Promise<void> }>();
const DAY = 86_400_000;

beforeAll(async () => {
  for (const name of names) {
    open.set(name, await createStorage({
      provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: join(dir, 'unit.db'), dbUrl: process.env.DATABASE_URL,
    }) as Storage & { close(): void | Promise<void> });
  }
}, 60_000);
afterAll(async () => {
  for (const storage of open.values()) await storage.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe.each(names)('%s: ended sessions', (name) => {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY).toISOString();
  const owner = `prune${randomUUID().slice(0, 8)}`;
  const id = (what: string) => `${owner}-${what}`;
  const LONG_AGO = -(SESSION_KEEP_DAYS + 1);

  it('removes only what ended more than 30 days ago', async () => {
    const storage = open.get(name)!;
    const token = (what: string, endsIn: number) => storage.createSession({
      sessionId: id(what), gaii: owner, owner, issuedAt: at(-90), expiresAt: at(endsIn),
    });
    const login = (what: string, idle: number, absolute: number) => storage.createOwnerSession({
      sessionId: id(what), gaii: owner, owner, issuedAt: at(-90), refreshTokenHash: id(`hash-${what}`),
      idleExpiresAt: at(idle), absoluteExpiresAt: at(absolute), lastUsedAt: at(-90), deviceLabel: 'unit', userAgent: 'unit',
    });
    await token('live', 1);
    await token('ended-long-ago', LONG_AGO);
    await token('ended-yesterday', -1);
    await token('revoked-still-valid', 1);
    await token('revoked-ended-long-ago', LONG_AGO);
    await login('login-live', 1, 30);
    await login('login-idle-ended-absolute-not', LONG_AGO, 5);
    await login('login-ended-long-ago', LONG_AGO, LONG_AGO);
    for (const what of ['revoked-still-valid', 'revoked-ended-long-ago']) await storage.revokeSession(id(what));

    expect(await runSessionPrune(storage, now)).toBeGreaterThanOrEqual(3);

    // A revoked session answers true while its row is there, so revoking now tells which rows are left:
    // revokeSession answers whether it found a row.
    const left: string[] = [];
    for (const what of ['live', 'ended-long-ago', 'ended-yesterday', 'revoked-still-valid', 'revoked-ended-long-ago',
      'login-live', 'login-idle-ended-absolute-not', 'login-ended-long-ago']) {
      await storage.revokeSession(id(what));
      if (await storage.isSessionRevoked(id(what))) left.push(what);
    }
    expect(left).toEqual(['live', 'ended-yesterday', 'revoked-still-valid', 'login-live', 'login-idle-ended-absolute-not']);
    expect(await runSessionPrune(storage, now), 'a second run finds nothing').toBe(0);
  });
});

describe('the job', () => {
  const config = { consentEnabled: false, personalNodesEnabled: false, emailEnabled: false } as unknown as AimeatConfig;

  it('is seeded and has its handler on every node', async () => {
    const created: string[] = [];
    await seedCoreScheduledJobs(config, {
      getScheduledJob: async () => null,
      createScheduledJob: async (job: { id: string }) => { created.push(job.id); },
      getMemory: async () => null, setMemory: async (r: unknown) => r,
    } as unknown as Storage);
    expect(created).toContain('core:session-prune');

    const handlers: string[] = [];
    registerCoreHandlers({ registerCoreHandler: (n: string) => { handlers.push(n); } } as unknown as Scheduler, config,
      { getTableRowCounts: async () => ({}) } as unknown as Storage);
    expect(handlers).toContain('session-prune');
  });
});
