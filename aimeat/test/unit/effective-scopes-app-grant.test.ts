/**
 * @file test/unit/effective-scopes-app-grant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app grant's live token minted before the owner narrowed the grant by hand holds at
 *   most what the grant holds now (auth/effective-scopes.ts withCurrentScopes, F-eae7806891). REST
 *   (auth/middleware.ts optionalAuth), MCP (mcp/index.ts) and the connect tunnel's forwarded requests
 *   all read a session's scopes from this one function, so this is the decision every surface takes.
 *   - Red before the fix: a token minted before the owner narrowed the grant kept the removed word.
 *   - The use kept: a word the grant still holds stays, a word the grant has and the token never had is
 *     not added, a token minted after the narrowing or before a consent given again (no `scopesFixedAt`
 *     after it) keeps what it was minted with, and a grant that cannot be read leaves the token as it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/effective-scopes-app-grant.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (F-eae7806891).
 */
import { describe, it, expect } from 'vitest';
import { withCurrentScopes } from '../../src/auth/effective-scopes.js';
import type { VerifiedToken } from '../../src/auth/jwt.js';
import type { Storage } from '../../src/storage/interface.js';

const NOW = Date.now();
const appToken = (scopes: string[], issuedMs = NOW - 60_000): VerifiedToken => ({
  sub: 'carol@node-a', owner: 'carol', node: 'node-a', roles: ['app'], scopes, iat: Math.floor(issuedMs / 1000), iatMs: issuedMs,
  exp: Math.floor(NOW / 1000) + 900, app_grant: 'grant-1',
} as VerifiedToken);

/** The grant as stored; `fixedMs` is when the owner last narrowed it by hand, if ever. */
const storageWithGrant = (scopes: string[] | null, fixedMs: number | null = NOW): Storage => ({
  getAppGrant: async (id: string) => (scopes && id === 'grant-1'
    ? { grantId: id, owner: 'carol', scopes, revoked: false, scopesFixedAt: fixedMs === null ? null : new Date(fixedMs).toISOString() }
    : null),
} as unknown as Storage);

describe('an app grant token against the grant now', () => {
  it('a word the owner took away from the grant by hand is gone from the token minted before', async () => {
    const v = await withCurrentScopes(storageWithGrant(['memory:read']), appToken(['memory:read', 'storage:read']));
    expect(v.scopes).toEqual(['memory:read']);
  });

  it('a word the grant still holds stays, and a word the token never had is not added', async () => {
    const v = await withCurrentScopes(storageWithGrant(['memory:read', 'storage:read', 'memory:write']), appToken(['memory:read', 'storage:read']));
    expect(v.scopes).toEqual(['memory:read', 'storage:read']);
  });

  it('a token minted after the narrowing, or a grant never narrowed by hand, keeps what it was minted with', async () => {
    const after = await withCurrentScopes(storageWithGrant(['memory:read'], NOW - 120_000), appToken(['memory:read', 'storage:read']));
    expect(after.scopes).toEqual(['memory:read', 'storage:read']);
    const reConsent = await withCurrentScopes(storageWithGrant(['task:read'], null), appToken(['memory:read', 'storage:read']));
    expect(reConsent.scopes).toEqual(['memory:read', 'storage:read']);
  });

  it('a grant that cannot be read leaves the token as it is', async () => {
    const failing = { getAppGrant: async () => { throw new Error('down'); } } as unknown as Storage;
    expect((await withCurrentScopes(failing, appToken(['memory:read']))).scopes).toEqual(['memory:read']);
    expect((await withCurrentScopes(storageWithGrant(null), appToken(['memory:read']))).scopes).toEqual(['memory:read']);
  });
});
