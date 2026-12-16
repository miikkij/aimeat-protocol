/**
 * @file test/unit/owner-tokens-kept-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which access tokens the person is told still act as them after a password reset, a
 *   password change or sign out everywhere (services/owner/tokens-kept-notice.ts; secaudit2026oct26,
 *   owner-level-pat-session-survives-reset): the Full and operator-level ones that still work, never
 *   a scoped, revoked or expired one, and no notice when none is left.
 * @usage pnpm exec vitest run test/unit/owner-tokens-kept-notice.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-15 — The limited tokens, apps, outside apps and agents that keep working are counted, and an
 *     account with only those gets the notice (F-408185c39a; one assertion changed on the developer's
 *     decision, marked in place). The sending is tested on SQLite storage.
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import { describe, it, expect } from 'vitest';
import { ownerTokensKeptNotice, tellOwnerTokensKept, OWNER_TOKENS_KEPT_TYPE } from '../../src/services/owner/tokens-kept-notice.js';
import type { PatRecord } from '../../src/storage/repositories/pat.repository.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const pat = (label: string, extra: Partial<PatRecord> = {}): PatRecord => ({
  id: label, tokenHash: label, label, owner: 'alice', scopes: [], grantOwner: false, grantOperator: false,
  readOwnerData: false, gaii: '', createdAt: '2026-10-01T00:00:00.000Z', expiresAt: null, lastUsedAt: null, revoked: false, ...extra,
});

describe('ownerTokensKeptNotice', () => {
  it('names the Full and operator tokens that still work, and nothing else', () => {
    const n = ownerTokensKeptNotice([
      pat('full', { grantOwner: true }),
      pat('op', { grantOperator: true }),
      pat('scoped', { scopes: ['memory:read'] }),
      pat('gone', { grantOwner: true, revoked: true }),
      pat('old', { grantOwner: true, expiresAt: '2000-01-01T00:00:00.000Z' }),
    ]);
    expect(n?.type).toBe(OWNER_TOKENS_KEPT_TYPE);
    expect(n?.body).toContain('"full"');
    expect(n?.body).toContain('"op"');
    for (const w of ['scoped', 'gone', 'old']) expect(n?.body).not.toContain(`"${w}"`);
    expect(n?.i18n?.vars).toMatchObject({ count: 2 });
    expect(n?.link).toBe('/v1/profile#access');
  });

  it('is no notice when no token acts as the person', () => {
    // Assertion changed on the developer's decision of 2026-12-15 (F-408185c39a): the notice names every credential that keeps working
    expect(ownerTokensKeptNotice([pat('scoped', { scopes: ['memory:read'] })])?.i18n?.key).toBe(`${OWNER_TOKENS_KEPT_TYPE}_others`);
    expect(ownerTokensKeptNotice([])).toBeNull();
  });
});

describe('the credentials besides the Full tokens (F-408185c39a)', () => {
  it('an account with only a limited token, an app and an agent is told, by count, with the page of each', () => {
    const n = ownerTokensKeptNotice([pat('scoped', { scopes: ['memory:read'] })], Date.now(), { agents: 2, apps: 1, outside: 0 });
    expect(n?.type).toBe(OWNER_TOKENS_KEPT_TYPE);
    expect(n?.i18n?.vars).toMatchObject({ limited: 1, apps: 1, agents: 2, outside: 0 });
    expect(n?.body).toContain('limited access tokens (1), apps (1), outside apps (0) and agents (2)');
    expect(n?.body).not.toContain('"scoped"');
    expect(n?.actions?.map(a => ('link' in a ? a.link : undefined))).toEqual(['/v1/profile#access', '/v1/profile#agents']);
  });

  it('the Full-token line reads as before, and the rest follows it', () => {
    const only = ownerTokensKeptNotice([pat('full', { grantOwner: true })]);
    const more = ownerTokensKeptNotice([pat('full', { grantOwner: true }), pat('scoped')], Date.now(), { agents: 0, apps: 0, outside: 1 });
    expect(only?.body).toBe('Signing out and a new password do not end your access tokens. These can still act as you: "full". If you do not know one of them, remove it on your Access page.');
    expect(only?.i18n?.key).toBe(OWNER_TOKENS_KEPT_TYPE);
    expect(more?.body?.startsWith('Signing out and a new password do not end your access tokens. These can still act as you: "full". ')).toBe(true);
    expect(more?.i18n).toMatchObject({ key: `${OWNER_TOKENS_KEPT_TYPE}_more`, vars: { names: '"full"', count: 1, limited: 1, outside: 1 } });
    expect(more?.actions?.map(a => ('link' in a ? a.link : undefined))).toEqual(['/v1/profile#access', '/v1/profile#ecosystem-apps']);
  });

  it('an account with nothing left gets no notice, revoked and expired ones included', () => {
    expect(ownerTokensKeptNotice([pat('gone', { revoked: true }), pat('old', { expiresAt: '2000-01-01T00:00:00.000Z' })], Date.now(), { agents: 0, apps: 0, outside: 0 })).toBeNull();
  });
});

describe('tellOwnerTokensKept on real storage (F-408185c39a)', () => {
  const NODE = 'kept-node';
  const fresh = async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await s.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    return s;
  };
  const notices = async (s: Storage) => (await s.listMemory(`alice@${NODE}`, { prefix: 'notif.', limit: 50 } as never))
    .map(r => r.value as { type?: string; body?: string; i18n?: { key?: string } }).filter(v => v.type === OWNER_TOKENS_KEPT_TYPE);

  it('an account with only a limited token and an agent gets a notice that counts them', async () => {
    const s = await fresh();
    await s.createPat(pat('scoped', { scopes: ['memory:read'], gaii: `alice@${NODE}` }));
    await s.createAgent({ name: 'helper', owner: 'alice', gaii: `helper#alice@${NODE}`, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0, createdAt: new Date().toISOString(), lastSeen: new Date().toISOString() } as never);
    await tellOwnerTokensKept(s, { nodeId: NODE }, 'alice');
    const got = await notices(s);
    expect(got).toHaveLength(1);
    expect(got[0]!.i18n?.key).toBe(`${OWNER_TOKENS_KEPT_TYPE}_others`);
    expect(got[0]!.body).toContain('limited access tokens (1), apps (0), outside apps (0) and agents (1)');
  });

  it('an account with nothing left gets no notice', async () => {
    const s = await fresh();
    await tellOwnerTokensKept(s, { nodeId: NODE }, 'alice');
    expect(await notices(s)).toHaveLength(0);
  });
});
