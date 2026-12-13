/**
 * @file test/unit/ai-functions/remote.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A function on another node (services/ai-functions/remote.ts): which attached server
 *   carries the call and under whose name. Written from the change-prover run on 81551e5d4f, whose
 *   failing test showed a hosted app passing the owner's per-server MCP grant: the door named the app by
 *   its owner's GHII, and a grant for `app:{owner}/{file}` narrows the app's GEAI only.
 *
 *   No peer is federated here, so a call the server choice and the grant let through stops at the peer
 *   lookup with PEER_UNKNOWN; a refusal before it is the answer under test.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, federation).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../../src/storage/providers/sqlite/index.js';
import type { McpServerRecord } from '../../../src/models/mcp-server-schemas.js';
import { putMcpGrant } from '../../../src/services/mcp-client/grants.js';
import { callRemoteTool } from '../../../src/services/mcp-client/invoke.js';
import { sealMcpCredential } from '../../../src/services/mcp-client/credential.js';
import { remoteCallerOf, remoteFunctionRef, runRemoteFunction, localFunctionId } from '../../../src/services/ai-functions/remote.js';
import { callerFromAuth } from '../../../src/services/caller-context.js';
import { callAuthority } from '../../../src/auth/effective-scopes.js';
import { callerPrincipal } from '../../../src/utils/gaii.js';

const NODE = 'aimeat-test-001-nodea';
const PEER = 'aimeat-test-001-nodeb';
const OWNER = `bob@${NODE}`;
const KEY = 'a'.repeat(64);
const config = (over: Record<string, unknown> = {}) => ({ nodeId: NODE, encryptionKey: KEY, totpSecretEncryptionKey: null, mcpRemoteClassificationCheck: false, mcpRemoteRegistryOnly: false, ...over }) as never;

function peerServer(over: Partial<McpServerRecord> = {}): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: 'nodeb', title: 'Node B', description: '',
    ownership: 'owner', ownerGhii: OWNER, organismId: null, ws: null, createdBy: OWNER,
    transport: { kind: 'aimeat', peerNodeId: PEER },
    auth: 'static', credential: sealMcpCredential({ shape: 'static', accessToken: 'tok' }, Buffer.from(KEY, 'hex')), credentialShape: 'static',
    expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null,
    createdAt: now, updatedAt: now,
    ...over,
  } as McpServerRecord;
}

const ownerAuth = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] as string[] };
// The hosted app's verified token, as routes/app-grants.ts mints it: sub is the owner's GHII.
const appAuth = { sub: OWNER, owner: 'bob', roles: ['app'], scopes: ['work:request', 'ai:use', 'mcp:use'], app_grant: 'grant-1', app: 'bob/notes.html' };
const ref = () => remoteFunctionRef(`aifn:alice@${PEER}/far-fn`, NODE)!;

/** Run as the REST door builds the call, and answer the refusal's code. */
async function codeOf(storage: SqliteStorage, auth: typeof ownerAuth | typeof appAuth, cfg = config()): Promise<string> {
  const who = remoteCallerOf(callerFromAuth(auth, NODE, storage), callAuthority(auth), callerPrincipal(auth, NODE));
  try {
    await runRemoteFunction({ storage, config: cfg }, who, ref(), { text: 'x' });
    return 'NO_ERROR';
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

describe('a function on another node', () => {
  it('names a far function by its owner\'s full identity, and this node\'s own by its local id', () => {
    expect(ref()).toMatchObject({ owner: 'alice', node: PEER, name: 'far-fn', localId: 'aifn:alice/far-fn' });
    expect(remoteFunctionRef(`aifn:alice@${NODE}/far-fn`, NODE)).toBeNull();
    expect(localFunctionId(`aifn:alice@${NODE}/far-fn`, NODE)).toBe('aifn:alice/far-fn');
    expect(localFunctionId('aifn:alice/far-fn', NODE)).toBe('aifn:alice/far-fn');
  });

  it('holds a hosted app to the grant its owner wrote for it on the peer server, as the proxy call route does', async () => {
    const storage = new SqliteStorage(':memory:');
    const server = peerServer();
    await storage.createMcpServer(server);
    await putMcpGrant(storage, {
      type: 'aimeat:McpGrant', ownerGhii: OWNER, server: 'nodeb', grantee: 'app:bob/notes.html',
      tools: ['aimeat_memory_read'], expires: null, grantedBy: OWNER, grantedAt: new Date().toISOString(),
    });
    // Control: POST /v1/mcp-servers/:id/call refuses the app this tool.
    const viaRoute = await callRemoteTool({
      storage, config: config(), server, tool: 'aimeat_capabilities_invoke', args: {},
      caller: callerPrincipal(appAuth, NODE), callerKind: 'agent', ...callAuthority(appAuth),
    });
    expect(viaRoute.ok ? 'OK' : viaRoute.code).toBe('NOT_GRANTED');
    expect(await codeOf(storage, appAuth)).toBe('NOT_GRANTED');
  });

  it('uses the caller\'s own enabled server, and not a disabled one', async () => {
    const storage = new SqliteStorage(':memory:');
    await storage.createMcpServer(peerServer({ enabled: false }));
    expect(await codeOf(storage, ownerAuth)).toBe('PEER_NOT_ATTACHED');
    await storage.createMcpServer(peerServer({ slug: 'nodeb2' }));
    expect(await codeOf(storage, ownerAuth)).toBe('PEER_UNKNOWN');
  });

  it('takes a node-wide server only where each person signs in as themselves, and the own server not under registry-only', async () => {
    const storage = new SqliteStorage(':memory:');
    // One shared credential the operator offers: a run there would be that credential's account, not bob.
    await storage.createMcpServer(peerServer({ ownership: 'node', ownerGhii: `operator@${NODE}`, slug: 'shared-b', availability: 'all-owners' }));
    expect(await codeOf(storage, ownerAuth)).toBe('PEER_NOT_ATTACHED');
    // bob's own server is not called while the node takes only its operator's servers.
    await storage.createMcpServer(peerServer());
    expect(await codeOf(storage, ownerAuth, config({ mcpRemoteRegistryOnly: true }))).toBe('PEER_NOT_ATTACHED');
    expect(await codeOf(storage, ownerAuth)).toBe('PEER_UNKNOWN');
  });
});
