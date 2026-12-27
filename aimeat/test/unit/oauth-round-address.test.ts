/**
 * @file test/unit/oauth-round-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The confirmation of an outside sign-in names the address the person is sent to. A
 *   service such as Mastodon runs on many servers, and an agent that starts the round chooses one:
 *   the round as the page reads it (services/connections/oauth-rounds.ts describeRound) carries that server and the
 *   host of the sign-in page, for an account and for a remote MCP server. Over in-memory SQLite.
 * @structure round helper · the cases
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/oauth-round-address.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53, F-c7cc82d77b).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { findOwnersRound, describeRound, type RoundView } from '../../src/services/connections/oauth-rounds.js';
import { buildOutboundProviders } from '../../src/services/connections/providers.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';

const ALICE = 'alice@round-address-test';
let storage: SqliteStorage;

/** The page's view of a waiting round of alice's. */
async function viewOf(type: string, owner: string, payload: Record<string, unknown>): Promise<RoundView> {
  const state = randomUUID();
  const now = Date.now();
  await storage.createVerificationNonce({
    id: randomUUID(), owner, type, state, nonce: 'n', payload: JSON.stringify(payload),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString(),
  } as never);
  const found = await findOwnersRound(storage, state, ALICE);
  expect(found).toBeTruthy();
  return describeRound(storage, buildOutboundProviders(loadConfig().config), found!);
}

beforeAll(() => { storage = new SqliteStorage(':memory:'); });

describe('the round as the confirmation page reads it', () => {
  it('names the server an agent chose for a service that runs on many servers', async () => {
    const v = await viewOf('connect', `bot#${ALICE}`, {
      provider: 'mastodon', instance: 'https://social.unknown.example', mode: 'principal',
      authorizeUrl: 'https://social.unknown.example/oauth/authorize?client_id=1',
    });
    expect(v.provider).toBe('mastodon');
    expect(v.instance).toBe('social.unknown.example');
    expect(v.sign_in_address).toBe('social.unknown.example');
  });

  it('names the host of a remote MCP server and of its sign-in page', async () => {
    const now = new Date().toISOString();
    await storage.createMcpServer({
      id: 'srv-1', slug: 'notes', title: 'Company notes', description: '',
      ownership: 'owner', ownerGhii: ALICE, organismId: null, ws: null, createdBy: `bot#${ALICE}`,
      transport: { kind: 'http', url: 'https://mcp.unknown.example:8443/mcp' },
      auth: 'oauth', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
      callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: 'h', lastListedAt: null,
      availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
      enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: now, updatedAt: now,
    } as never);
    const v = await viewOf('mcp_connect', ALICE, { serverId: 'srv-1', startedBy: `bot#${ALICE}`, authorizeUrl: 'https://login.unknown.example/authorize?state=x' });
    expect(v.server).toEqual({ id: 'srv-1', slug: 'notes', title: 'Company notes', address: 'mcp.unknown.example:8443' });
    expect(v.sign_in_address).toBe('login.unknown.example');
  });

  it('kept: the provider address itself, with its parameters, still comes only with the confirmation', async () => {
    const v = await viewOf('connect', ALICE, { provider: 'google', instance: null, mode: 'principal', authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=secret-state' });
    expect(v.instance).toBeNull();
    expect(v.sign_in_address).toBe('accounts.google.com');
    expect(JSON.stringify(v)).not.toContain('secret-state');
  });

  it('the page shows the addresses, in each language', () => {
    const page = readFileSync(new URL('../../public/views/oauth-round.js', import.meta.url), 'utf8');
    for (const key of ['address', 'serverAddress', 'checkAddress']) {
      expect(page).toContain(`oauthRound.${key}`);
      for (const lang of ['en', 'fi', 'es']) {
        const words = JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')).oauthRound[key];
        expect(words, `${lang} oauthRound.${key}`).toContain(key === 'checkAddress' ? '{name}' : '{address}');
      }
    }
  });
});
