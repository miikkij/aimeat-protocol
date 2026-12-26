/**
 * @file test/unit/package-install-request-context.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An approved install request makes what the requester's own install would have made
 *   (coherence review of portion 73, C1 and C2), on real storage (SQLite):
 *   - C1: a package of a set install keeps the set install's key through the request, so it uses that
 *     set's copy of the package it names and not another set's;
 *   - C2: the approval on REST and on MCP has the node's peers, so a package the installed one names is
 *     fetched from the node it came from.
 *   The fetch from the other node is stubbed; it answers only when it was given the peer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-install-request-context.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

const PEER = 'aimeat-peer-001-shop';
let fetched: PackageRecord | null = null;
const pull = vi.fn(async (deps: { peers: Map<string, unknown> }) => (deps.peers.has(PEER) && fetched
  ? { ok: true, applied: true, package: fetched } : { ok: false, status: 404, code: 'UNKNOWN_PEER', message: 'No such peer.' }));
vi.mock('../../src/services/packages/peer/package-pull.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), pullPackage: pull }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { standingAccount } = await import('../helpers/standing-account.js');
const { loadConfig } = await import('../../src/config.js');
const { createPackageGroup } = await import('../../src/services/packages/compose/package-create.js');
const { installOrRequest, decideInstallRequest } = await import('../../src/services/packages/install/package-install-requests.js');
const { instancesRouter } = await import('../../src/routes/instances.js');
const { registerPackageInstallRequestTools } = await import('../../src/mcp/package-install-requests.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');

const NODE = 'aimeat-request-context-001';
let storage: Storage;
let config: AimeatConfig;
const peers = new Map<string, PeerInfo>([[PEER, { nodeId: PEER, url: 'https://peer.test' } as unknown as PeerInfo]]);
const deps = () => ({ storage, config, peers });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const agentOf = (n: string, tag: string, scopes: string[]) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: `${tag}#${n}@${NODE}`, roles: ['agent'], scopes });
const APPROVER = ['packages:write', 'packages:install-code', 'memory:write', 'memory:write-as-owner', 'memory:read'];

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const n of ['bob', 'carol', 'dave', 'erin']) await standingAccount(storage, n);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

type Comp = { id: string; type: string; label: string; content: string; dependencies: string[] };
const extension = (name: string): Comp => ({
  id: name, type: 'extension', label: name, dependencies: [],
  content: JSON.stringify({
    manifest: ['metadata:', `  name: ${name}`, '  version: 1.0.0', '  description: a fixture', '  author: bob', 'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n'),
    scripts: { ping: 'export default async function(){ return { ok: true }; }' },
  }),
});
const app = (id: string): Comp => ({ id, type: 'app', label: id, dependencies: [], content: `<!DOCTYPE html><html><head><title>${id}</title></head><body><h1>${id}</h1></body></html>` });
async function publish(name: string, components: Comp[], needs: string[] = []): Promise<PackageRecord> {
  const r = await createPackageGroup(deps(), { owner: 'bob' }, {
    name, components, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture`, ...(needs.length ? { manifest: JSON.stringify({ expects: { packages: needs } }) } : {}),
  });
  if (!r.ok) throw new Error(`${name}: ${r.code} ${r.message}`);
  return r.package;
}
const installs = async (owner: string, groupId: string) => (await storage.listInstances({ owner, packageGroupId: groupId, limit: 20 })).instances;
async function ask(owner: string, groupId: string, extra: { setInstall?: string } = {}): Promise<string> {
  const asked = await installOrRequest(deps(), agentOf(owner, 'asker', ['packages:write']), { groupId, ...extra });
  if (!asked.ok || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));
  return asked.request.id;
}

describe('a package of a set install that waited for the owner (C1)', () => {
  it('is installed under its own set install and with that set\'s copy of the package it names', async () => {
    const core = await publish('setcore', [extension('setcoreext')]);
    const kit = await publish('setkit', [app('kit.html')], [core.packageGroupId]);
    // The use: the owner's first set install, at once and without a request.
    const first = await installOrRequest(deps(), person('carol'), { groupId: kit.packageGroupId, setInstall: 'install-sets.carol.one' });
    expect(first.ok && first.kind).toBe('installed');
    const firstCore = (await installs('carol', core.packageGroupId))[0]!;
    expect(firstCore.setInstall).toBe('install-sets.carol.one');

    const id = await ask('carol', kit.packageGroupId, { setInstall: 'install-sets.carol.two' });
    const done = await decideInstallRequest(deps(), person('carol'), id, 'approve');
    expect(done.ok).toBe(true);

    const second = (await installs('carol', kit.packageGroupId)).find(i => i.setInstall === 'install-sets.carol.two');
    expect(second).toBeDefined();
    const cores = await installs('carol', core.packageGroupId);
    expect(cores.map(c => c.setInstall).sort()).toEqual(['install-sets.carol.one', 'install-sets.carol.two']);
    const own = cores.find(c => c.setInstall === 'install-sets.carol.two')!;
    expect(second!.dependencyInstances).toEqual({ [core.packageGroupId]: own.id });
  });

  it('USE KEPT: a request for a package on its own carries no set install', async () => {
    const alone = await publish('alonekit', [app('alone.html')]);
    const done = await decideInstallRequest(deps(), person('carol'), await ask('carol', alone.packageGroupId), 'approve');
    expect(done.ok).toBe(true);
    const [made] = await installs('carol', alone.packageGroupId);
    expect(made!.setInstall).toBeUndefined();
  });
});

describe('the approval of a package that names one this node does not have (C2)', () => {
  /** A package pulled from the peer, which names a package only the peer has. */
  async function pulledMain(name: string): Promise<{ main: PackageRecord; core: PackageRecord }> {
    const core = await publish(`${name}core`, [extension(`${name}ext`)]);
    const made = await publish(name, [app(`${name}.html`)]);
    const at = new Date().toISOString();
    const main = await storage.createPackage({
      ...made, id: randomUUID(), packageGroupId: `${name}::pulled`, manifest: JSON.stringify({ expects: { packages: [`${name}core::faraway`] } }),
      upstream: { node: PEER, groupId: `${name}::faraway`, version: made.version, recordId: randomUUID(), digest: 'x', pulledAt: at } as never,
    });
    fetched = core;
    pull.mockClear();
    return { main, core };
  }

  it('on REST: the named package is fetched from its node, and both are installed', async () => {
    const { main, core } = await pulledMain('restkit');
    const id = await ask('dave', main.packageGroupId);
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => { req.auth = { sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] } as never; next(); });
    web.use(instancesRouter(config, storage, undefined, peers));
    const server = http.createServer(web);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/package-install-requests/${id}/decision`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
      });
      expect([res.status, JSON.stringify(await res.json())]).toEqual([200, expect.not.stringContaining('DEPENDENCY_UNAVAILABLE')]);
    } finally { await new Promise<void>(r => server.close(() => r())); }
    expect(pull).toHaveBeenCalledTimes(1);
    expect(await installs('dave', core.packageGroupId)).toHaveLength(1);
    expect(await installs('dave', main.packageGroupId)).toHaveLength(1);
  });

  it('on MCP: an agent that holds the words approves, and both are installed', async () => {
    const { main, core } = await pulledMain('mcpkit');
    const id = await ask('erin', main.packageGroupId);
    const approver = agentOf('erin', 'approver', APPROVER);
    type Tool = (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
    const tools = new Map<string, Tool>();
    registerPackageInstallRequestTools(
      { registerTool: (n: string, _d: unknown, h: Tool) => { tools.set(n, h); } } as never, storage, config, () => approver.sub, APPROVER,
      () => callerFromAuth(approver as never, NODE, storage), peers,
    );
    const out = await tools.get('aimeat_package_install_requests')!({ request_id: id, decision: 'approve' });
    expect([out.isError ?? false, out.content[0]!.text]).toEqual([false, expect.stringContaining('approve')]);
    expect(await installs('erin', core.packageGroupId)).toHaveLength(1);
    expect(await installs('erin', main.packageGroupId)).toHaveLength(1);
  });
});
