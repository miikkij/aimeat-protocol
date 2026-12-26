/**
 * @file test/unit/package-install-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a package install brings against what its approval shows (security review
 *   portion 28, coherence Q2), on real storage (SQLite) through the install, migration and request
 *   services the REST routes and the MCP tools call. Each case names its finding and the step that
 *   failed on the code before the fix; each also runs the designed use of the same path.
 *   - F-4e2821abe0 + C5: a function part is code, so an agent without packages:install-code asks.
 *   - F-9f48e42bc9: the dry run and a request name what a package's dependencies bring.
 *   - F-7fa65b5135: an agent that approves a request grants an app at most its own scopes.
 *   - F-204746abcb: a migration request shows the code its requester supplied.
 *   - F-8e652a7094: a migration takes only a published version the owner may see; the update plan too.
 *   - F-52dd475c77: a carried tool bound to a person's decision is left out.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-install-reach.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the accounts; no assertion changed.
 *   2026-12-17 — A part's meta is typed as the create service's (check:test-types).
 *   2026-12-17 — Initial (security review portion 28).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, addPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { planInstanceUpdate } from '../../src/services/packages/install/package-update-plan.js';
import { installOrRequest, migrateOrRequest, decideInstallRequest, readRequestFor } from '../../src/services/packages/install/package-install-requests.js';
import { packageCapabilities, widenedItems } from '../../src/services/packages/install/package-capabilities.js';
import { approvedItems, recordApproval } from '../../src/services/packages/install/package-approvals.js';
import { appToolsKey } from '../../src/models/app-tool-schemas.js';

const NODE = 'aimeat-reach-001';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config, peers: new Map() });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const agentOf = (n: string, tag: string, scopes: string[]) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: `${tag}#${n}@${NODE}`, roles: ['agent'], scopes });
const APPROVER = ['packages:write', 'packages:install-code', 'memory:write', 'memory:write-as-owner', 'memory:read'];

type Comp = { id: string; type: string; label: string; content: string; dependencies: string[]; meta?: Record<string, unknown> };
const fnPart = (name: string): Comp => ({
  id: `fn-${name}`, type: 'function', label: name, dependencies: [],
  content: JSON.stringify({ name, version: '1.0.0', title: 'Shout', summary: 'Capital letters.', prompt: 'Write it in capitals.', input: { type: 'object' }, output: { type: 'object' } }),
});
const csmPart = (v: string): Comp => ({ id: 'csm-core', type: 'csm', label: 'Core', dependencies: [], content: JSON.stringify({ fields: ['a'], v }) });
const appPart = (id: string, scopes: string, extra: Partial<Comp> = {}): Comp => ({
  id, type: 'app', label: id, dependencies: [], ...extra,
  content: `<!DOCTYPE html><html><head><title>${id}</title><meta name="aimeat-scopes" content="${scopes}"></head><body><h1>${id}</h1></body></html>`,
});
const extPart = (name: string, actions: Array<{ id: string; decision?: string }>): Comp => ({
  id: name, type: 'extension', label: name, dependencies: [],
  content: JSON.stringify({
    manifest: ['metadata:', `  name: ${name}`, '  version: 1.0.0', '  description: a fixture', '  author: bob', 'actions:',
      ...actions.flatMap(a => [`  - id: ${a.id}`, '    method: POST', `    path: /${a.id}`, `    script: ${a.id}`, ...(a.decision ? [`    decision: ${a.decision}`] : [])])].join('\n'),
    scripts: Object.fromEntries(actions.map(a => [a.id, 'export default async function(){ return { ok: true }; }'])),
  }),
});

async function publish(author: string, name: string, components: Comp[], extra: Record<string, unknown> = {}): Promise<PackageRecord> {
  const r = await createPackageGroup(deps(), { owner: author }, { name, components, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture`, ...extra });
  if (!r.ok) throw new Error(`${name}: ${r.code} ${r.message} ${JSON.stringify(r.problems ?? '')}`);
  return r.package;
}
async function addVersion(author: string, groupId: string, components: Comp[], status = 'published'): Promise<PackageRecord> {
  const r = await addPackageVersion(deps(), { owner: author }, { groupId, components, status, changelog: 'next' });
  if (!r.ok) throw new Error(`${groupId}: ${r.code} ${r.message} ${JSON.stringify(r.problems ?? '')}`);
  return r.package;
}
async function installAs(caller: ReturnType<typeof person>, groupId: string, extra: Record<string, unknown> = {}) {
  const out = await installPackage(deps(), caller, { groupId, ...extra });
  if (!out.ok || out.kind !== 'installed') throw new Error(`install ${groupId}: ${JSON.stringify(out).slice(0, 400)}`);
  return out.instance;
}

describe('a function part is code (F-4e2821abe0, coherence C5)', () => {
  it('an agent without packages:install-code is asked for it; the owner in person installs; an older approval keeps the function', async () => {
    const pkg = await publish('bob', 'shoutkit', [fnPart('shout')]);
    const caps = packageCapabilities(pkg.components, config, 'alice');
    // Before the fix the part was "other": no item, carriesCode false.
    expect(caps.items).toContain('function:shout');
    expect(caps.carriesCode).toBe(true);

    const byAgent = await installPackage(deps(), agentOf('alice', 'helper', ['packages:write']), { groupId: pkg.packageGroupId });
    // Before the fix this answered installed, and the function was made in alice's account.
    expect(byAgent.ok).toBe(false);
    if (!byAgent.ok) { expect(byAgent.code).toBe('SCOPE_DENIED'); expect(byAgent.missing).toContain('packages:install-code'); }
    const none = await storage.listInstances({ owner: 'alice', packageGroupId: pkg.packageGroupId, limit: 5 });
    expect(none.instances).toHaveLength(0);

    // The use: the owner in person installs it, and it is recorded with the function approved.
    const inst = await installAs(person('alice'), pkg.packageGroupId);
    expect(inst.installedComponents.map(c => c.type)).toEqual(['function']);
    expect(await approvedItems(storage, config, inst)).toContain('function:shout');

    // An approval recorded before function items existed: the function the install holds counts as approved.
    await recordApproval(storage, inst.id, { hash: 'old', items: [] }, inst.packageVersion, 'alice@' + NODE);
    expect(widenedItems(await approvedItems(storage, config, inst), caps.items)).toEqual([]);
  });
});

describe('what the dependencies bring is shown (F-9f48e42bc9)', () => {
  it('the dry run lists each dependency\'s capabilities, and a request names them', async () => {
    const dep = await publish('bob', 'corekit', [extPart('coreext', [{ id: 'ping' }])]);
    const manifest = JSON.stringify({ expects: { packages: [dep.packageGroupId] } });
    const main = await publish('bob', 'mainkit', [appPart('main.html', 'memory:read')], { manifest });

    const dry = await installPackage(deps(), person('carol'), { groupId: main.packageGroupId, dryRun: true });
    if (!dry.ok || dry.kind !== 'dry-run') throw new Error(JSON.stringify(dry).slice(0, 300));
    const entry = (dry.preview as { dependencies?: Array<{ group_id: string; capabilities?: { extensions: Array<{ actions: string[] }> } }> }).dependencies?.[0];
    expect(entry?.group_id).toBe(dep.packageGroupId);
    // Before the fix the entry carried no capabilities: the person approved the dependency by name.
    expect(entry?.capabilities?.extensions[0]?.actions).toEqual(['ping']);

    const asked = await installOrRequest(deps(), agentOf('carol', 'helper', ['packages:write']), { groupId: main.packageGroupId });
    if (!asked.ok || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));
    const items = asked.request.capabilities?.items ?? [];
    expect(items).toContain(`package:${dep.packageGroupId}`);
    expect(items).toContain(`package:${dep.packageGroupId}:extension:coreext:action:ping`);
    // The use: the package's own items are still there, and the owner's approval installs both.
    expect(items).toContain('app:main.html');
    const done = await decideInstallRequest(deps(), person('carol'), asked.request.id, 'approve');
    expect(done.ok).toBe(true);
    const listed = await storage.listInstances({ owner: 'carol', limit: 10 });
    expect(listed.instances.map(i => i.packageGroupId).sort()).toEqual([dep.packageGroupId, main.packageGroupId].sort());
  });
});

describe('an agent approves at most what it holds (F-7fa65b5135)', () => {
  it('the apps of a request an agent approves get no scope beyond the agent\'s; the owner in person grants all', async () => {
    const pkg = await publish('bob', 'grantkit', [appPart('grant.html', 'memory:read organism:write')]);
    const asked = await installOrRequest(deps(), agentOf('dave', 'asker', ['packages:write']), { groupId: pkg.packageGroupId, grantApps: true });
    if (!asked.ok || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));
    const done = await decideInstallRequest(deps(), agentOf('dave', 'approver', APPROVER), asked.request.id, 'approve');
    if (!done.ok) throw new Error(`${done.code} ${done.message}`);
    const inst = (done.result as { instance: { installedComponents: Array<{ type: string; registeredAs: string }> } }).instance;
    const target = `dave/${inst.installedComponents.find(c => c.type === 'app')!.registeredAs}`;
    // Before the fix the grant held organism:write, which neither agent holds.
    expect(await storage.getAppGrantByOwnerAndApp('dave', target)).toBeNull();
    expect((done.result as { app_grants?: Record<string, { result: string }> }).app_grants?.[target]?.result).toBe('skipped');

    // The use: the owner in person approving the same ask grants what the app declares.
    const again = await installOrRequest(deps(), agentOf('dave', 'asker', ['packages:write']), { groupId: pkg.packageGroupId, grantApps: true, label: 'second' });
    if (!again.ok || again.kind !== 'requested') throw new Error(JSON.stringify(again).slice(0, 300));
    const mine = await decideInstallRequest(deps(), person('dave'), again.request.id, 'approve');
    if (!mine.ok) throw new Error(`${mine.code} ${mine.message}`);
    const inst2 = (mine.result as { instance: { installedComponents: Array<{ type: string; registeredAs: string }> } }).instance;
    const grant = await storage.getAppGrantByOwnerAndApp('dave', `dave/${inst2.installedComponents.find(c => c.type === 'app')!.registeredAs}`);
    expect(grant?.scopes.sort()).toEqual(['memory:read', 'organism:write']);
  });
});

describe('a migration request shows the supplied code (F-204746abcb)', () => {
  it('the request\'s capabilities read the supplied content, and the read of the request carries it', async () => {
    const v1 = await publish('bob', 'migkit', [appPart('mig.html', 'memory:read')]);
    const inst = await installAs(person('erin'), v1.packageGroupId);
    const v2 = await addVersion('bob', v1.packageGroupId, [appPart('mig.html', 'memory:read')]);
    const supplied = appPart('mig.html', 'memory:read organism:write').content.replace('<h1>', '<h1>mine ');
    const asked = await migrateOrRequest(deps(), agentOf('erin', 'helper', ['packages:write']), {
      instanceId: inst.id, targetVersion: v2.version, actions: [{ componentId: 'mig.html', action: 'custom', content: supplied }],
    });
    if (!asked.ok || !('kind' in asked) || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));
    // Before the fix the items were the package's own: memory:read only.
    expect(asked.request.capabilities?.items).toContain('app:mig.html:scope:organism:write');
    const read = await readRequestFor(deps(), person('erin'), asked.request.id);
    if (!read.ok) throw new Error(read.message);
    const action = (read.request.actions ?? [])[0] as { content?: string; content_sha256?: string };
    // Before the fix the read said only has_content: true.
    expect(action.content).toBe(supplied);
    expect(action.content_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a migration takes a version the owner may install (F-8e652a7094)', () => {
  it('another author\'s draft is 404; the author takes their own draft; a published version moves', async () => {
    const v1 = await publish('bob', 'verkit', [csmPart('1')]);
    const inst = await installAs(person('alice'), v1.packageGroupId);
    const draft = await addVersion('bob', v1.packageGroupId, [csmPart('2')], 'draft');
    const actions = [{ componentId: 'csm-core', action: 'replace' as const }];
    const refused = await applyInstanceMigration(deps(), person('alice'), { instanceId: inst.id, targetVersion: draft.version, actions });
    // Before the fix the draft was installed into alice's account.
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe('NOT_FOUND');
    expect((await storage.getInstance(inst.id))?.packageVersion).toBe(v1.version);

    // The author tries their own draft on their own install.
    const own = await installAs(person('bob'), v1.packageGroupId);
    const tried = await applyInstanceMigration(deps(), person('bob'), { instanceId: own.id, targetVersion: draft.version, actions });
    expect(tried.ok).toBe(true);
    // And the installer moves to a published version.
    const v3 = await addVersion('bob', v1.packageGroupId, [csmPart('3')]);
    const moved = await applyInstanceMigration(deps(), person('alice'), { instanceId: inst.id, targetVersion: v3.version, actions });
    expect(moved.ok).toBe(true);
    expect((await storage.getInstance(inst.id))?.packageVersion).toBe(v3.version);
  });

  it('the update plan does not offer a latest version the owner may not see', async () => {
    const v1 = await publish('bob', 'viskit', [csmPart('1')]);
    const inst = await installAs(person('carol'), v1.packageGroupId);
    const v2 = await addVersion('bob', v1.packageGroupId, [csmPart('2')]);
    const seen = await planInstanceUpdate({ storage }, person('carol'), inst.id);
    // The use: a visible newer version is offered.
    expect(seen.ok && seen.plan.updateAvailable).toBe(true);
    await storage.updatePackage(v2.id, { visibility: 'private' });
    const hidden = await planInstanceUpdate({ storage }, person('carol'), inst.id);
    // Before the fix the private version was planned for carol.
    expect(hidden.ok).toBe(false);
    if (!hidden.ok) expect(hidden.code).toBe('NOT_FOUND');
  });
});

describe('a carried tool bound to a person\'s decision is left out (F-52dd475c77)', () => {
  it('the installed list keeps the other tools and not the decision', async () => {
    const tools = [
      { name: 'status', description: 'Read the status', action_id: 'ext:deckext:status' },
      { name: 'approve', description: 'Approve it', action_id: 'ext:deckext:approve' },
    ];
    const ext = extPart('deckext', [{ id: 'status' }, { id: 'approve', decision: 'person' }]);
    const app = appPart('deck.html', 'memory:read', { dependencies: ['deckext'], meta: { app: { name: 'Deck', tools } } });
    const pkg = await publish('bob', 'deckkit', [ext, app]);
    const inst = await installAs(person('alice'), pkg.packageGroupId);
    const filename = inst.installedComponents.find(c => c.type === 'app')!.registeredAs;
    const rec = await storage.getMemory(`alice@${NODE}`, appToolsKey(filename));
    const names = ((rec?.value as { tools?: Array<{ name: string }> })?.tools ?? []).map(t => t.name);
    // Before the fix both tools were written, the person's decision included.
    expect(names).toEqual(['status']);
  });
});
