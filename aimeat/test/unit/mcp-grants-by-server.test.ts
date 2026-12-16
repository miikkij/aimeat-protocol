/**
 * @file test/unit/mcp-grants-by-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A grant on a remote MCP server is for the one server it names by id, and it goes with
 *   that server and with the person who wrote it (security review portion 21, coherence C3 and C4), on
 *   a real SQLite storage. alice holds a server `tracker` of her own and the node offers one under the
 *   same slug.
 *     C3: a grant written for her own server does not decide on the node's, and the other way round.
 *       They were keyed by owner and slug, so the second write replaced the first.
 *     Kept: a grant written under the slug before grants named their server decides on both servers as
 *       it did; when one of them is written or removed, the other keeps what it read.
 *     C4: a detached server's grants go, and a grant the slug's other server still reads stays for it;
 *       an erased person's grants go, and nobody else's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-grants-by-server.test.ts
 * @version-history
 *   2026-12-16 — Initial (coherence C3, C4).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import {
  putMcpGrant, listMcpGrants, removeMcpGrant, resolveMcpAccess, NS_MCP_GRANT, type McpGrant,
} from '../../src/services/mcp-client/grants.js';
import { detachMcpServer } from '../../src/services/mcp-client/registry-settings.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

const NODE = 'grant-test';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const BOB_AGENT = `codex#bob@${NODE}`;

function server(over: Partial<McpServerRecord>): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: 'tracker', title: 'Tracker', description: '',
    ownership: 'owner', ownerGhii: ALICE, organismId: null, ws: null, createdBy: ALICE,
    transport: { kind: 'http', url: 'https://tracker.example/mcp' },
    auth: 'static', credential: 'iv:tag:ct', credentialShape: 'static',
    expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [
      { name: 'read_issue', annotations: { readOnlyHint: true } },
      { name: 'close_issue', annotations: { readOnlyHint: false } },
    ] as unknown as McpServerRecord['toolCache'], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null,
    createdAt: now, updatedAt: now, ...over,
  };
}

/** alice's own `tracker` and the node's `tracker`, stored. */
async function setup(): Promise<{ s: Storage; own: McpServerRecord; node: McpServerRecord }> {
  const s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
  const own = server({});
  const node = server({ ownership: 'node', ownerGhii: null, createdBy: 'operator' });
  await s.createMcpServer(own);
  await s.createMcpServer(node);
  return { s, own, node };
}

const grant = (over: Partial<McpGrant>): McpGrant => ({
  type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tracker', grantee: AGENT, tools: '*',
  expires: null, grantedBy: ALICE, grantedAt: new Date().toISOString(), ...over,
});

const call = (s: Storage, srv: McpServerRecord, tool: string, grantee = AGENT) =>
  resolveMcpAccess({ storage: s, server: srv, grantee, tool, scopes: ['mcp:use'] });

describe('a grant is for the server it names (coherence C3)', () => {
  it('a read-only grant on her own server stays when she allows every tool on the node\'s server of the same slug', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ serverId: own.id, readOnly: true }));
    await putMcpGrant(s, grant({ serverId: node.id, tools: '*' }));
    const onOwn = await call(s, own, 'close_issue');
    expect(onOwn.allowed).toBe(false);
    if (!onOwn.allowed) expect(onOwn.code).toBe('TOOL_NOT_READ_ONLY');
    expect((await call(s, node, 'close_issue')).allowed).toBe(true);
    // Both are listed, each naming its server.
    const listed = await listMcpGrants(s, ALICE);
    expect(listed.map(g => g.serverId).sort()).toEqual([own.id, node.id].sort());
  });

  it('the other way round: a narrowing on the node\'s server does not narrow her own', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ serverId: own.id, tools: '*' }));
    await putMcpGrant(s, grant({ serverId: node.id, tools: ['read_issue'] }));
    expect((await call(s, own, 'close_issue')).allowed).toBe(true);
    const onNode = await call(s, node, 'close_issue');
    expect(onNode.allowed).toBe(false);
    if (!onNode.allowed) expect(onNode.code).toBe('TOOL_NOT_GRANTED');
  });

  it('kept: a grant written under the slug before decides on both servers, as it did', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ tools: ['read_issue'] }));
    for (const srv of [own, node]) {
      expect((await call(s, srv, 'read_issue')).allowed).toBe(true);
      expect((await call(s, srv, 'close_issue')).allowed).toBe(false);
    }
  });

  it('kept: writing for one server leaves the other reading what the slug grant said', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ tools: ['read_issue'] }));
    await putMcpGrant(s, grant({ serverId: own.id, tools: '*' }));
    expect((await call(s, own, 'close_issue')).allowed).toBe(true);
    expect((await call(s, node, 'close_issue')).allowed).toBe(false);
    expect((await call(s, node, 'read_issue')).allowed).toBe(true);
    const listed = await listMcpGrants(s, ALICE);
    expect(listed.every(g => g.serverId)).toBe(true);
    expect(listed.length).toBe(2);
  });

  it('kept: removing the grant of one server leaves the other reading the slug grant', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ tools: ['read_issue'] }));
    expect(await removeMcpGrant(s, ALICE, own, AGENT)).toBe(true);
    expect((await call(s, own, 'close_issue')).allowed).toBe(true);
    expect((await call(s, node, 'close_issue')).allowed).toBe(false);
    expect((await listMcpGrants(s, ALICE)).map(g => g.serverId)).toEqual([node.id]);
  });
});

describe('a grant goes with its server and with its writer (coherence C4)', () => {
  it('detaching her server removes its grants and keeps the node\'s', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ serverId: own.id, tools: ['read_issue'], lockedInput: { project: 'SUPPORT' } }));
    await putMcpGrant(s, grant({ serverId: node.id, tools: ['read_issue'] }));
    await detachMcpServer(s, own);
    const listed = await listMcpGrants(s, ALICE);
    expect(listed.map(g => g.serverId)).toEqual([node.id]);
    expect(await s.getMemory(NS_MCP_GRANT, `${ALICE}/${own.id}/${AGENT}`)).toBeNull();
    // A server attached again under the slug starts with no narrowing.
    const again = server({});
    await s.createMcpServer(again);
    expect((await call(s, again, 'close_issue')).allowed).toBe(true);
  });

  it('detaching her server keeps a slug grant the node\'s server still reads, for that server', async () => {
    const { s, own, node } = await setup();
    await putMcpGrant(s, grant({ tools: ['read_issue'] }));
    await detachMcpServer(s, own);
    expect((await listMcpGrants(s, ALICE)).map(g => g.serverId)).toEqual([node.id]);
    expect((await call(s, node, 'close_issue')).allowed).toBe(false);
  });

  it('erasing her account removes her grants and leaves bob\'s', async () => {
    const { s, own, node } = await setup();
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
      await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
      await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
        verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
    }
    await putMcpGrant(s, grant({ serverId: node.id, tools: ['read_issue'], lockedInput: { project: 'SUPPORT' } }));
    await putMcpGrant(s, grant({ tools: ['read_issue'] }));
    await putMcpGrant(s, grant({ ownerGhii: BOB, serverId: node.id, grantee: BOB_AGENT, tools: ['read_issue'], grantedBy: BOB }));
    expect((await listMcpGrants(s, ALICE)).length).toBe(2);
    await eraseOwner(s, NODE, 'alice', { nodeId: NODE } as AimeatConfig);
    expect(await listMcpGrants(s, ALICE)).toEqual([]);
    expect((await listMcpGrants(s, BOB)).map(g => g.grantee)).toEqual([BOB_AGENT]);
    // A later alice's agent on the node's server is not narrowed by what the erased alice wrote.
    expect((await call(s, node, 'close_issue')).allowed).toBe(true);
    expect((await call(s, node, 'close_issue', BOB_AGENT)).allowed).toBe(false);
    void own;
  });
});
