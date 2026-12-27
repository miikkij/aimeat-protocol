/**
 * @file test/unit/app-code-parallel.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wrong access codes sent at the same moment (src/services/app-access/access-code.ts through
 *   src/utils/guess-delay.ts checkGuessedSecret), on real storage. The check read the caller's count,
 *   compared, and counted only afterwards, so forty wrong codes sent at once from one caller all
 *   passed the read and were all compared (limit ten); the app's own count had the same gap, so none
 *   of forty codes from forty addresses waited. The check now takes both counts before the comparison
 *   and gives them back on a match (security review portion 22, change-prover).
 *
 *   SQLite always; PostgreSQL, the production backend, when DATABASE_URL is set
 *   (test/unit/postgres-arm.ts refuses a run that asks for it without the URL).
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/app-code-parallel.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/app-code-parallel.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 22, change-prover finding on checkGuessedSecret).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { appCodeMatches, APP_CODE_TRIES } from '../../src/services/app-access/access-code.js';
import { GUESS_DELAY_MAX_MS, GUESS_DELAY_STEP_MS } from '../../src/utils/guess-delay.js';

requirePostgresWhenAsked('app-code-parallel');

const PROVIDERS = ['sqlite', 'postgres-kysely'].filter(n => n === 'sqlite' || !!process.env.DATABASE_URL);
const CODE = '4821';

/** An app with a fresh name, so every test counts against an app no other run touched. */
const freshApp = () => ({ ownerName: 'alice', filename: `coded-${randomUUID().slice(0, 8)}.html`, accessCode: CODE });
/** A random hextet: PostgreSQL keeps the counts fifteen minutes, so a rerun must not meet them. */
const hextet = () => Math.floor(Math.random() * 0xffff).toString(16);
/** A documentation-range address (RFC 3849) in a /64 network of its own. */
const freshAddress = () => `2001:db8:${hextet()}:${hextet()}::1`;

describe.each(PROVIDERS)('an app access code checked in parallel on %s', (provider) => {
  let storage: Storage;

  beforeAll(async () => {
    storage = provider === 'sqlite'
      ? await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' })
      : await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL! });
  }, 60_000);

  afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  });

  // The window counters live in the registered node's storage (services/ephemeral-claims.ts).
  beforeEach(() => { registerSessionAuth(storage, { nodeId: `acp-${provider}-${randomUUID().slice(0, 8)}` } as AimeatConfig); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('forty wrong codes at once from one caller: ten are compared, thirty are refused', async () => {
    const app = freshApp();
    const address = freshAddress();
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      appCodeMatches(app, String(1000 + i), { address })));
    expect(answers.filter(a => a === 'wrong').length).toBe(APP_CODE_TRIES);
    expect(answers.filter(a => a === 'too-many').length).toBe(40 - APP_CODE_TRIES);
    // Read-back: the caller stays refused, the right code included.
    expect(await appCodeMatches(app, CODE, { address })).toBe('too-many');
  }, 60_000);

  it('forty wrong codes at once from forty callers: every check past the app\'s ten waits', async () => {
    const app = freshApp();
    const real = globalThis.setTimeout as unknown as (...args: unknown[]) => ReturnType<typeof setTimeout>;
    const waits: number[] = [];
    // Only the guess waits are counted: a step of GUESS_DELAY_STEP_MS up to the cap. Every call still runs.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (typeof ms === 'number' && ms > 0 && ms <= GUESS_DELAY_MAX_MS && ms % GUESS_DELAY_STEP_MS === 0) waits.push(ms);
      return real(fn, ms, ...rest);
    }) as typeof setTimeout);
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      appCodeMatches(app, String(1000 + i), { address: freshAddress() })));
    expect(answers.every(a => a === 'wrong')).toBe(true);
    expect(waits.length).toBe(40 - APP_CODE_TRIES);
  }, 60_000);

  it('the right code gives its count back: twenty right codes from one caller all open', async () => {
    const app = freshApp();
    const address = freshAddress();
    for (let i = 0; i < 20; i++) expect(await appCodeMatches(app, CODE, { address })).toBe('match');
    // And at once: the counts taken by matches sent together never refuse one of them.
    const together = await Promise.all(Array.from({ length: 5 }, () => appCodeMatches(app, CODE, { address })));
    expect(together).toEqual(['match', 'match', 'match', 'match', 'match']);
    // Nine wrong codes after them still leave the caller one more try.
    for (let i = 0; i < APP_CODE_TRIES - 1; i++) expect(await appCodeMatches(app, `9${i}00`, { address })).toBe('wrong');
    expect(await appCodeMatches(app, CODE, { address })).toBe('match');
  }, 60_000);
});
