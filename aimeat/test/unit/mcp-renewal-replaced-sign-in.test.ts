/**
 * @file test/unit/mcp-renewal-replaced-sign-in.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A token renewal at a remote MCP server that is still waiting when the person signs out,
 *   signs in again, or loses the server or the account. The renewal's result is stored only over the
 *   credential it renewed, a "this sign-in is dead" verdict marks only the credential it is about, and
 *   the running call goes on with the sign-in that is stored now (security review portion 58,
 *   F-84ce316380 and F-c8ad450975). On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 *
 *   The far side is a real HTTP server whose token endpoint runs a hook before it answers, so what a
 *   person does "meanwhile" happens at one known moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-renewal-replaced-sign-in.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — The caller that waits for another caller's renewal.
 *   v1.1.0 — 2026-12-25 — The second of two renewals reads the row again under its claim.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import type { AimeatConfig } from '../../src/config.js';
import { callRemoteTool, listRemoteTools } from '../../src/services/mcp-client/invoke.js';
import { refreshMcpOAuth, refreshPersonalMcpOAuth } from '../../src/services/mcp-client/oauth.js';
import { openMcpCredential, requireEncryptionKey, sealMcpCredential } from '../../src/services/mcp-client/credential.js';
import { signOutPersonal } from '../../src/services/mcp-client/personal-sign-in.js';
import { detachMcpServer } from '../../src/services/mcp-client/registry.js';
import { mcpClientPool } from '../../src/services/mcp-client/internal/pool.js';

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
requirePostgresWhenAsked('mcp-renewal-replaced-sign-in');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'mcp-renewal-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'http://127.0.0.1:1', encryptionKey: 'e'.repeat(64), totpSecretEncryptionKey: null } as unknown as AimeatConfig;

/** What happens at the far side while a renewal, or a call, is in flight; and what it saw. */
const far = {
  renewed: async (): Promise<{ status: number; body: unknown }> => ({ status: 200, body: {} }),
  called: async (): Promise<void> => undefined,
  presented: [] as string[],
};
const NEW_TOKEN = { status: 200, body: { access_token: 'renewed', refresh_token: 'r-2', token_type: 'Bearer', expires_in: 3600 } };
const REFUSED = { status: 400, body: { error: 'invalid_grant' } };

let BASE = '';
let stub: http.Server;
beforeAll(async () => {
  stub = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const path = new URL(req.url ?? '/', BASE).pathname;
      const json = (body: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (path.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
      if (path === '/.well-known/oauth-authorization-server') {
        return json({
          issuer: BASE, authorization_endpoint: `${BASE}/authorize`, token_endpoint: `${BASE}/token`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post'],
        });
      }
      if (path === '/token') { const a = await far.renewed(); return json(a.body, a.status); }
      if (path === '/mcp') {
        // Every credential is refused here: which one was presented is what the tests read.
        far.presented.push(String(req.headers.authorization ?? ''));
        await far.called();
        return json({ error: 'unauthorized' }, 401);
      }
      return json({ error: 'not_found' }, 404);
    })();
  });
  await new Promise<void>(r => { stub.listen(0, '127.0.0.1', r); });
  BASE = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await mcpClientPool.closeAll();
  stub.closeAllConnections();
  await new Promise(r => { stub.close(r); });
});
beforeEach(() => { far.renewed = async () => NEW_TOKEN; far.called = async () => undefined; far.presented = []; });

const past = () => new Date(Date.now() - 60_000).toISOString();
const later = () => new Date(Date.now() + 3_600_000).toISOString();
const seal = (accessToken: string) => sealMcpCredential({
  shape: 'oauth2', accessToken, refreshToken: `r-${accessToken}`, oauthClient: { client_id: 'client-abc', client_secret: 'secret-xyz' },
}, requireEncryptionKey(config)!);
const tokenIn = (sealed: string | null | undefined): string | undefined => {
  const opened = sealed ? openMcpCredential(sealed, config) : null;
  return opened && opened !== 'no-key' ? opened.accessToken : undefined;
};

describe.each(names)('%s: a renewal that something overtook', which => {
  const made: string[] = [];
  const attach = async (s: TestStorage, over: Partial<McpServerRecord>): Promise<McpServerRecord> => {
    const at = new Date().toISOString();
    const row: McpServerRecord = {
      id: randomUUID(), slug: `jira-${randomUUID().slice(0, 8)}`, title: 'Jira', description: '', ownership: 'node', ownerGhii: null,
      organismId: null, ws: null, createdBy: `operator@${NODE}`, transport: { kind: 'http', url: `${BASE}/mcp` },
      auth: 'per-user-oauth', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
      callerIdentity: 'per-user-oauth', exposure: 'gateway', toolCache: [], toolCacheHash: '', lastListedAt: null,
      availability: 'all-owners', allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
      enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: at, updatedAt: at, ...over,
    };
    await s.createMcpServer(row);
    made.push(row.id);
    return row;
  };
  /** A server everybody signs in to with their own account, where alice's token has just run out. */
  const personal = async (s: TestStorage) => {
    const server = await attach(s, {});
    await s.putMcpUserCredential(server.id, ALICE, seal('old'), past());
    return server;
  };
  /** Alice's own server with one stored sign-in, which has just run out. */
  const own = (s: TestStorage) => attach(s, {
    ownership: 'owner', ownerGhii: ALICE, auth: 'oauth', callerIdentity: 'node-credential', availability: null,
    credential: seal('old'), credentialShape: 'oauth2', expiresAt: past(),
  });
  const renewPersonal = async (s: TestStorage, server: McpServerRecord) =>
    refreshPersonalMcpOAuth(s, config, server, (await s.getMcpUserCredential(server.id, ALICE))!);
  const call = (s: TestStorage, server: McpServerRecord) => callRemoteTool({
    storage: s, config, server, tool: 'search', args: {}, caller: ALICE, scopes: ['mcp:use'], ownerInPerson: true,
  });

  afterEach(async () => { for (const id of made.splice(0)) await storageOf(which).deleteMcpServer(id); });

  describe('a person\'s own sign-in on a shared server', () => {
    it('stays removed when the person signed out meanwhile, and the call is refused as for anybody not signed in', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      far.renewed = async () => { expect(await signOutPersonal(s, server, ALICE)).toBe(true); return NEW_TOKEN; };
      const r = await call(s, server);
      expect(await s.getMcpUserCredential(server.id, ALICE)).toBeUndefined();
      expect(far.presented, 'nothing was sent with the token of the ended sign-in').toEqual([]);
      expect(r).toMatchObject({ ok: false, code: 'SIGN_IN_REQUIRED' });
      if (!r.ok) expect(r.message).toContain('you have not yet');
    });

    it('stays removed when the server was detached, or the account erased, meanwhile', async () => {
      const s = storageOf(which);
      const detached = await personal(s);
      far.renewed = async () => { await detachMcpServer(s, detached); return NEW_TOKEN; };
      expect(await renewPersonal(s, detached)).toBe('removed');
      expect(await s.getMcpUserCredential(detached.id, ALICE)).toBeUndefined();

      const kept = await personal(s);
      far.renewed = async () => { await s.deleteMcpUserCredentialsByOwner(ALICE); return NEW_TOKEN; };
      expect(await renewPersonal(s, kept)).toBe('removed');
      expect(await s.getMcpUserCredential(kept.id, ALICE)).toBeUndefined();
    });

    it('is the new one when the person signed in again meanwhile, and the running call uses it', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      far.renewed = async () => { await s.putMcpUserCredential(server.id, ALICE, seal('signed-in-again'), later()); return NEW_TOKEN; };
      await call(s, server);
      expect(tokenIn((await s.getMcpUserCredential(server.id, ALICE))?.credential)).toBe('signed-in-again');
      expect(new Set(far.presented)).toEqual(new Set(['Bearer signed-in-again']));
    });

    it('is not marked dead by the refused renewal of the one before it', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      far.renewed = async () => { await s.putMcpUserCredential(server.id, ALICE, seal('signed-in-again'), later()); return REFUSED; };
      const r = await renewPersonal(s, server);
      expect((await s.getMcpUserCredential(server.id, ALICE))?.status).toBe('active');
      expect(typeof r === 'object' && r !== null ? tokenIn(r.credential) : r).toBe('signed-in-again');
    });

    it('is not marked dead by a call that the far side refused with the one before it', async () => {
      const s = storageOf(which);
      const server = await attach(s, {});
      await s.putMcpUserCredential(server.id, ALICE, seal('old'), later());
      far.called = async () => { await s.putMcpUserCredential(server.id, ALICE, seal('signed-in-again'), later()); };
      const r = await call(s, server);
      expect((await s.getMcpUserCredential(server.id, ALICE))?.status).toBe('active');
      expect(r).toMatchObject({ ok: false, code: 'SIGN_IN_REQUIRED' });
      if (!r.ok) expect(r.message).toContain('Try the call again');
    });
  });

  describe('the sign-in a server holds', () => {
    it('is the new one when it was signed in to again meanwhile, and the renewal answers with it', async () => {
      const s = storageOf(which);
      const server = await own(s);
      far.renewed = async () => { await s.updateMcpServerCredential(server.id, seal('signed-in-again'), later(), 'oauth'); return NEW_TOKEN; };
      const r = await refreshMcpOAuth(s, config, server);
      expect(tokenIn((await s.getMcpServer(server.id))?.credential)).toBe('signed-in-again');
      expect(typeof r === 'object' && r !== null ? tokenIn(r.credential) : r).toBe('signed-in-again');
    });

    it('is not marked dead by the refused renewal, or the refused listing, of the one before it', async () => {
      const s = storageOf(which);
      const again = (id: string) => s.updateMcpServerCredential(id, seal('signed-in-again'), later(), 'oauth');
      const renewed = await own(s);
      far.renewed = async () => { await again(renewed.id); return REFUSED; };
      const r = await refreshMcpOAuth(s, config, renewed);
      expect((await s.getMcpServer(renewed.id))?.status).toBe('active');
      expect(typeof r === 'object' && r !== null ? tokenIn(r.credential) : r).toBe('signed-in-again');

      const listed = await own(s);
      await s.updateMcpServerCredential(listed.id, seal('old'), later(), 'oauth');
      far.called = async () => { await again(listed.id); };
      expect(await listRemoteTools(s, config, (await s.getMcpServer(listed.id))!)).toMatchObject({ ok: false, code: 'UPSTREAM_UNAUTHORIZED' });
      expect((await s.getMcpServer(listed.id))?.status).toBe('active');
    });

    it('does not come into use again when the server was detached meanwhile', async () => {
      const s = storageOf(which);
      const server = await own(s);
      far.renewed = async () => { await detachMcpServer(s, server); return NEW_TOKEN; };
      expect(await call(s, server)).toMatchObject({ ok: false, code: 'SERVER_DISABLED' });
      expect(far.presented).toEqual([]);
      expect(await s.getMcpServer(server.id)).toBeUndefined();
    });
  });

  // The second of two renewals started with the row as it was before the first, and got the claim after it.
  describe('that another renewal had finished before it began', () => {
    const counted = () => {
      const asked = { times: 0 };
      far.renewed = async () => { asked.times++; return NEW_TOKEN; };
      return asked;
    };

    it('answers with the renewed sign-in of a person, and does not send the used refresh token again', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      const before = (await s.getMcpUserCredential(server.id, ALICE))!;
      const asked = counted();
      expect(await refreshPersonalMcpOAuth(s, config, server, before)).toMatchObject({ status: 'active' });
      const second = await refreshPersonalMcpOAuth(s, config, server, before);
      expect(asked.times).toBe(1);
      expect(typeof second === 'object' && second !== null ? tokenIn(second.credential) : second).toBe('renewed');
      expect((await s.getMcpUserCredential(server.id, ALICE))?.status).toBe('active');
      await signOutPersonal(s, server, ALICE);
      expect(await refreshPersonalMcpOAuth(s, config, server, before), 'the person signed out').toBe('removed');
      expect(asked.times).toBe(1);
    });

    it('answers with the renewed sign-in of a server, and does not send the used refresh token again', async () => {
      const s = storageOf(which);
      const before = await own(s);
      const asked = counted();
      expect(await refreshMcpOAuth(s, config, before)).toMatchObject({ status: 'active' });
      const second = await refreshMcpOAuth(s, config, before);
      expect(asked.times).toBe(1);
      expect(typeof second === 'object' && second !== null ? tokenIn(second.credential) : second).toBe('renewed');
    });

    it('renews the stored sign-in with its own refresh token when that one has run out as well', async () => {
      const s = storageOf(which);
      const before = await own(s);
      await s.updateMcpServerCredential(before.id, seal('second'), past(), 'oauth');
      const asked = counted();
      const r = await refreshMcpOAuth(s, config, before);
      expect(asked.times).toBe(1);
      expect(typeof r === 'object' && r !== null ? tokenIn(r.credential) : r).toBe('renewed');
      expect(tokenIn((await s.getMcpServer(before.id))?.credential)).toBe('renewed');
    });
  });

  // The second caller has no claim, and the far side answers the first one after three seconds.
  describe('that another caller has running', () => {
    /** Start `renew`, and once the far side holds it, start it again; the far side then answers `answer`. */
    const together = async <T>(renew: () => Promise<T>, answer: { status: number; body: unknown }, meanwhile = async (): Promise<unknown> => undefined) => {
      let asked = 0;
      let began!: () => void;
      const running = new Promise<void>(r => { began = r; });
      far.renewed = async () => { asked++; began(); await new Promise(r => { setTimeout(r, 3_000); }); return answer; };
      const first = renew();
      await running;
      const second = renew();
      await meanwhile();
      const seen = await second;
      await first;
      // The SDK asks a second time by itself when the far side refuses.
      if (answer.status === 200) expect(asked, 'one renewal, whoever waits').toBe(1);
      return seen;
    };
    const tokenOf = (r: unknown) => (typeof r === 'object' && r !== null ? tokenIn((r as { credential: string }).credential) : r);

    it('gives the new token to the one that waited, for a person and for a server', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      const row = (await s.getMcpUserCredential(server.id, ALICE))!;
      expect(tokenOf(await together(() => refreshPersonalMcpOAuth(s, config, server, row), NEW_TOKEN))).toBe('renewed');
      const mine = await own(s);
      expect(tokenOf(await together(() => refreshMcpOAuth(s, config, mine), NEW_TOKEN))).toBe('renewed');
    }, 60_000);

    it('gives a new token that lasts two minutes as soon as it is stored', async () => {
      const s = storageOf(which);
      const mine = await own(s);
      const steps = vi.spyOn(globalThis, 'setTimeout');
      const short = { status: 200, body: { ...NEW_TOKEN.body, expires_in: 120 } };
      expect(tokenOf(await together(() => refreshMcpOAuth(s, config, mine), short))).toBe('renewed');
      // The wait asks every 250 ms, 60 times at the most (connections/renewal-wait.ts).
      const waited = steps.mock.calls.filter(([, ms]) => ms === 250).length;
      steps.mockRestore();
      expect(waited, 'it waited for the other renewal').toBeGreaterThan(0);
      expect(waited, 'it does not wait to the end').toBeLessThan(60);
    }, 60_000);

    it('refuses the one that waited when the far side refused the renewal, and when the person signed out', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      const row = (await s.getMcpUserCredential(server.id, ALICE))!;
      expect(await together(() => refreshPersonalMcpOAuth(s, config, server, row), REFUSED)).toBe('renewal-failed');
      const mine = await own(s);
      expect(await together(() => refreshMcpOAuth(s, config, mine), REFUSED)).toBe('renewal-failed');
      const other = await personal(s);
      const theirs = (await s.getMcpUserCredential(other.id, ALICE))!;
      expect(await together(() => refreshPersonalMcpOAuth(s, config, other, theirs), NEW_TOKEN, () => signOutPersonal(s, other, ALICE))).toBe('removed');
    }, 60_000);
  });

  // The use that has to stay: a renewal nothing overtook.
  describe('that nothing overtook', () => {
    it('is stored and used, for a person and for a server, and touches nobody else\'s sign-in', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      const bobs = seal('bobs');
      await s.putMcpUserCredential(server.id, BOB, bobs, later());
      await call(s, server);
      expect(tokenIn((await s.getMcpUserCredential(server.id, ALICE))?.credential)).toBe('renewed');
      expect(new Set(far.presented)).toEqual(new Set(['Bearer renewed']));
      expect((await s.getMcpUserCredential(server.id, BOB))?.credential).toBe(bobs);

      const mine = await own(s);
      const r = await refreshMcpOAuth(s, config, mine);
      expect(typeof r === 'object' && r !== null ? tokenIn(r.credential) : r).toBe('renewed');
      expect(await s.getMcpServer(mine.id)).toMatchObject({ status: 'active', auth: 'oauth', lastError: null });
    });

    it('marks the sign-in as dead when the far side refuses it, and a new sign-in ends that', async () => {
      const s = storageOf(which);
      const server = await personal(s);
      far.renewed = async () => REFUSED;
      expect(await renewPersonal(s, server)).toBe('renewal-failed');
      expect((await s.getMcpUserCredential(server.id, ALICE))?.status).toBe('needs_reauth');
      await s.putMcpUserCredential(server.id, ALICE, seal('signed-in-again'), later());
      expect(await s.getMcpUserCredential(server.id, ALICE)).toMatchObject({ status: 'active', lastError: null });

      const mine = await own(s);
      expect(await refreshMcpOAuth(s, config, mine)).toBe('renewal-failed');
      expect((await s.getMcpServer(mine.id))?.status).toBe('needs_reauth');
    });

    it('a server that holds no sign-in yet is marked as needing one', async () => {
      const s = storageOf(which);
      const bare = await attach(s, { ownership: 'owner', ownerGhii: ALICE, auth: 'none', callerIdentity: 'node-credential', availability: null });
      expect(await listRemoteTools(s, config, bare)).toMatchObject({ ok: false, code: 'UPSTREAM_UNAUTHORIZED' });
      expect((await s.getMcpServer(bare.id))?.status).toBe('needs_reauth');
    });
  });
});
