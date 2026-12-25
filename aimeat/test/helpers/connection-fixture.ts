/**
 * @file test/helpers/connection-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the unit tests of the outbound connections share: a node with real SQLite storage,
 *   the real provider list, sealed connections, and a stand-in for the network. The stand-in replaces
 *   `globalThis.fetch`, which is safeFetch's last step before the wire, so the service code runs as it
 *   is and no request leaves the machine. A test file that uses it also replaces the name lookup:
 *
 *     vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);
 * @structure NODE · KEY · fakeDns · connectionNode(over) → { config, storage, providers, ctx, connect, delegate } ·
 *   Upstream · installUpstream(answer) · endlessBody(mb) · lostConnection(code)
 * @usage const node = connectionNode(); const conn = await node.connect({ provider: 'x' });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 54).
 */
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ConnectionCredential, ConnectionRecord, DelegationRecord } from '../../src/models/connection-schemas.js';
import { buildOutboundProviders, type OutboundProvider } from '../../src/services/connections/providers.js';
import { sealCredential } from '../../src/services/connections/credential.js';
import type { ConnectContext } from '../../src/services/connections/oauth.js';

export const NODE = 'connections-unit-001';
export const KEY = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
export const BASE_URL = 'https://node.example';

/** Every name resolves to one public address. The stand-in network answers by host name. */
export const fakeDns = {
  lookup: async (_host: string, opts?: { all?: boolean }) => (opts?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }),
};

const CONFIG = {
  nodeId: NODE, baseUrl: BASE_URL, port: 40050, connectionsEnabled: true,
  connectGoogleClientId: 'google-client', connectGoogleClientSecret: 'google-secret',
  connectGoogleServices: ['youtube', 'google-mail', 'google-mail-send', 'google-calendar', 'google-calendar-write'],
  connectLinkedinClientId: 'linkedin-client', connectLinkedinClientSecret: 'linkedin-secret',
  connectXClientId: 'x-client', connectXClientSecret: 'x-secret',
  connectMicrosoftClientId: 'ms-client', connectMicrosoftClientSecret: 'ms-secret',
  connectFakeBaseUrl: '', connectRedirectUri: '', storageMaxFileSizeMb: 10,
  connectPublishHistoryRetentionDays: 365,
};

export interface ConnectionNode {
  config: AimeatConfig;
  storage: Storage;
  providers: OutboundProvider[];
  ctx: ConnectContext;
  /** A stored connection with a sealed credential. `token` is its access token. */
  connect(over: Partial<ConnectionRecord> & { provider: string }, credential?: Partial<ConnectionCredential>): Promise<ConnectionRecord>;
  delegate(connectionId: string, over?: Partial<DelegationRecord>): Promise<DelegationRecord>;
}

export function connectionNode(over: Record<string, unknown> = {}): ConnectionNode {
  const config = { ...CONFIG, ...over } as unknown as AimeatConfig;
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const providers = buildOutboundProviders(config);
  const ctx: ConnectContext = { config, storage, providers, key: KEY };
  return {
    config, storage, providers, ctx,
    async connect(row, credential = {}) {
      const now = new Date().toISOString();
      const id = row.id ?? randomUUID();
      await storage.createConnection({
        principal: `alice@${NODE}`, mode: 'personal', instance: null, accountLabel: 'alice', externalId: id,
        credential: sealCredential({ shape: 'oauth2', accessToken: `at-${id}`, refreshToken: `rt-${id}`, ...credential }, KEY),
        credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
        providerClientId: null, createdAt: now, updatedAt: now, ...row, id,
      });
      return (await storage.getConnection(id))!;
    },
    async delegate(connectionId, d = {}) {
      const now = new Date().toISOString();
      const row: DelegationRecord = {
        id: randomUUID(), connectionId, appId: 'campaign.html', action: 'publish-post', fixed: {}, perUserLimit: null,
        moderation: 'auto', enabled: true, createdAt: now, updatedAt: now, ...d,
      };
      await storage.upsertDelegation(row);
      return (await storage.findDelegation(row.appId, row.action))!;
    },
  };
}

export interface UpstreamCall { method: string; url: URL; headers: Headers; body: string }

export interface Upstream {
  calls: UpstreamCall[];
  /** What the network answers. Throwing is a request that ended without an answer. */
  answer: (call: UpstreamCall) => Response | Promise<Response>;
  restore(): void;
}

/** Put a stand-in network in place. A request nobody answers for throws, as a missing route would. */
export function installUpstream(answer?: Upstream['answer']): Upstream {
  const original = globalThis.fetch;
  const up: Upstream = {
    calls: [],
    answer: answer ?? ((c) => { throw new Error(`nothing answers ${c.method} ${c.url.href}`); }),
    restore: () => { globalThis.fetch = original; },
  };
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call: UpstreamCall = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: new URL(input instanceof Request ? input.url : String(input)),
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : '',
    };
    up.calls.push(call);
    return up.answer(call);
  }) as typeof globalThis.fetch;
  return up;
}

export const jsonAnswer = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });

/** An answer of `mb` megabytes, handed out one at a time, that counts what the reader took. */
export function endlessBody(mb: number, status = 200): { response: Response; taken: () => number } {
  let sent = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(0x20);
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= mb) { c.close(); return; }
      sent++;
      c.enqueue(chunk);
    },
  }, { highWaterMark: 0 });
  return { response: new Response(stream, { status, headers: { 'content-type': 'application/json' } }), taken: () => sent };
}

/** The error undici gives for a socket that ended: `code` is the system's own word for how. */
export function lostConnection(code: string): Error {
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code, syscall: code === 'ECONNREFUSED' ? 'connect' : 'read' }) });
}
