/**
 * @file test/unit/app-services-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 23 (services/app, part 1), on real SQLite storage: the reads that
 *   grew with the whole node and the writes that lost a concurrent change.
 *     - listRightsHeldBy reads the caller's roster rows only (F-96b2ac347a), and listAppsBuiltFor does
 *       not list an organism's app to a blanket grantee the build gate refuses (F-393f7c3c8c).
 *     - appAgentInstances reads the agents it answers with, not the node's agent table (F-7a0def8bfe).
 *     - The app delete's AI settings step reads only the records that name the app (F-824f202dd5).
 *     - Two config changes at the same moment both stay (F-b9802553ae); two draft appends at the same
 *       moment both land, and a replacement beside an append keeps the append (F-78e98cad49).
 *   Each case also proves the use it keeps.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-services-bounds.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 23, fix agent FY2).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, GHIIRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { listAppsBuiltFor, listRightsHeldBy, putBlanketGrant, putDevGrant } from '../../src/services/app-rights/dev-grant.js';
import { appAgentInstances } from '../../src/services/app/agent-deploy.js';
import { APP_SWEEP_STEPS } from '../../src/services/app/delete-sweep.js';
import { ROLES_KEY } from '../../src/services/ai/roles.js';
import { readAppConfigValues, setAppConfig } from '../../src/services/app/config.js';
import { readAppDraft, replaceInAppDraft, writeAppDraft } from '../../src/services/app/draft-edit.js';
import { deployedAgentName } from '../../src/models/crew-def-schemas.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', appMaxSizeMb: 5 } as unknown as AimeatConfig;
const stores: SqliteStorage[] = [];
function store(): Storage { const s = new SqliteStorage(':memory:'); stores.push(s); return s as unknown as Storage; }
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

async function person(storage: Storage, name: string): Promise<void> {
  const now = new Date().toISOString();
  const ghii: GHIIRecord = {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name,
    verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
  };
  await storage.createGHII(ghii);
}

function app(filename: string, manifest: Partial<AppRecord['manifest']> = {}): AppRecord {
  const content = `<!doctype html><h1>${filename}</h1>`;
  return {
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: filename, description: 'an app', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], ...manifest } as AppRecord['manifest'],
    mimeType: 'text/html', size: content.length, data: Buffer.from(content), createdAt: new Date().toISOString(),
  };
}

type AnyAsync = (...a: unknown[]) => Promise<unknown>;

/** The storage, counting the memory rows and agents its list reads hand back. */
function countingRows(storage: Storage): { storage: Storage; rows: () => number } {
  let rows = 0;
  const counted = new Proxy(storage, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (typeof v !== 'function') return v;
      const call = (a: unknown[]) => (v as AnyAsync).apply(target, a);
      if (prop === 'listAllMemory') {
        return async (...a: unknown[]) => { const r = await call(a) as { items: unknown[] }; rows += r.items.length; return r; };
      }
      if (prop === 'listAllMemoryByKeyShape' || prop === 'listAgents' || prop === 'listAgentsNamed' || prop === 'getAgentsByOwner') {
        return async (...a: unknown[]) => { const r = await call(a) as unknown[]; rows += r.length; return r; };
      }
      return (v as AnyAsync).bind(target);
    },
  });
  return { storage: counted, rows: () => rows };
}

describe('the apps a person builds for others', () => {
  it('reads only the caller\'s roster rows, and still finds every right they hold (F-96b2ac347a)', async () => {
    const s = store();
    for (let i = 0; i < 40; i++) await putDevGrant(s, { appId: `alice/other-${i}.html`, account: 'carol', level: 10, grantedBy: 'alice' });
    await putDevGrant(s, { appId: 'alice/mine.html', account: 'bob', level: 20, grantedBy: 'alice' });
    await putBlanketGrant(s, { owner: 'dave', grantee: 'carol', level: 0, grantedBy: 'dave' });
    await putBlanketGrant(s, { owner: 'erin', grantee: 'bob', level: 10, grantedBy: 'erin' });
    const c = countingRows(s);
    const held = await listRightsHeldBy(c.storage, 'bob');
    expect({ apps: held.apps, owners: held.owners }).toEqual({ apps: [{ appId: 'alice/mine.html', level: 20 }], owners: [{ owner: 'erin', level: 10 }] });
    expect(c.rows()).toBeLessThanOrEqual(2);
  });

  it('lists no organism app through a blanket grant, and keeps the owner\'s other apps (F-393f7c3c8c)', async () => {
    const s = store();
    await person(s, 'alice');
    await person(s, 'bob');
    await s.createApp(app('team.html'));
    await s.createApp(app('solo.html'));
    const identity = await s.getAppIdentityByName('alice', 'team.html');
    expect(identity).not.toBeNull();
    await s.setAppOrganism(identity!.appId, 'org-team');
    await putBlanketGrant(s, { owner: 'alice', grantee: 'bob', level: 0, grantedBy: 'alice' });
    const rows = await listAppsBuiltFor(s, config, { principal: `bob@${NODE}`, viewerGhii: `bob@${NODE}` });
    expect(rows.map(r => r.filename).sort()).toEqual(['solo.html']);
  });
});

describe('the hosted instances of an app\'s bundled agent', () => {
  it('reads the agents it can answer with, not every agent on the node (F-7a0def8bfe)', async () => {
    const s = store();
    await person(s, 'alice');
    await s.createApp(app('helper.html', { cortex: { agents: [{ agent_name: 'helper' }] } } as never));
    const now = new Date().toISOString();
    const agent = (name: string, owner: string) => s.createAgent({
      name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now,
    } as never);
    for (let i = 0; i < 30; i++) await agent(`unrelated-${i}`, `owner${i}`);
    await agent(deployedAgentName('helper', 'alice/helper.html'), 'carol');
    await agent('helper', 'alice');
    const c = countingRows(s);
    const out = await appAgentInstances(c.storage, config, { appOwner: 'alice', filename: 'helper.html', agentName: 'helper', callerOwner: null, auth: null, viewerIdentity: null });
    expect(out.ok).toBe(true);
    const gaiis = out.ok ? out.view.instances.map(i => i.gaii).sort() : [];
    expect(gaiis).toEqual([`${deployedAgentName('helper', 'alice/helper.html')}#carol@${NODE}`, `helper#alice@${NODE}`].sort());
    expect(c.rows()).toBeLessThanOrEqual(3);
  });
});

describe('the AI settings step of an app delete', () => {
  it('reads only the records that name the app, and still drops another person\'s binding of it (F-824f202dd5)', async () => {
    const s = store();
    const now = new Date().toISOString();
    const put = (owner: string, key: string, value: unknown) => s.setMemory({
      key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    } as MemoryRecord);
    for (let i = 0; i < 30; i++) await put(`p${i}@${NODE}`, ROLES_KEY, { bindings: { [`zed/other-${i}.html#writer`]: { model: 'm' } } });
    await put(`carol@${NODE}`, ROLES_KEY, { bindings: { 'alice/gone.html#writer': { model: 'm' }, 'zed/kept.html#writer': { model: 'm' } } });
    await put(`carol@${NODE}`, 'openrouter.settings', { app_quotas: { 'alice/gone.html': 5, 'zed/kept.html': 3 }, app_allowlist: ['alice/gone.html', 'zed/kept.html'] });
    let reads = 0;
    const counted = new Proxy(s, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver) as unknown;
        if (prop === 'getMemory') {
          return async (owner: string, key: string) => {
            if (key === ROLES_KEY || key === 'openrouter.settings') reads++;
            return (v as AnyAsync).call(target, owner, key);
          };
        }
        return typeof v === 'function' ? (v as AnyAsync).bind(target) : v;
      },
    });
    const step = APP_SWEEP_STEPS.find(x => x.name === 'AI settings')!;
    await step.run({
      storage: counted, config, nodeId: NODE, appId: 'alice/gone.html', remaining: null, stableId: null,
      t: { ownerName: 'alice', ownerGhii: `alice@${NODE}`, filename: 'gone.html' },
    } as never);
    const roles = (await s.getMemory(`carol@${NODE}`, ROLES_KEY))?.value as { bindings: Record<string, unknown> };
    const router = (await s.getMemory(`carol@${NODE}`, 'openrouter.settings'))?.value as { app_quotas: Record<string, unknown>; app_allowlist: string[] };
    expect({ roles: Object.keys(roles.bindings), quotas: Object.keys(router.app_quotas), list: router.app_allowlist })
      .toEqual({ roles: ['zed/kept.html#writer'], quotas: ['zed/kept.html'], list: ['zed/kept.html'] });
    expect(reads).toBeLessThanOrEqual(2);
  });

  it('still reaches an archived record that names the app, as the read of every record did', async () => {
    const s = store();
    const now = new Date().toISOString();
    await s.setMemory({
      key: ROLES_KEY, ownerGaii: `dave@${NODE}`, value: { bindings: { 'alice/gone.html#writer': { model: 'm' } } },
      visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    } as MemoryRecord);
    // Dave's record is the only one under the key here, so archiving the key archives it alone.
    await s.archiveMemoryByKey(ROLES_KEY, { archivedRoot: ROLES_KEY, archivedBy: `dave@${NODE}`, archivedAt: now, match: 'exact' });
    expect((await s.getMemory(`dave@${NODE}`, ROLES_KEY))?.archived).toBe(true);
    const step = APP_SWEEP_STEPS.find(x => x.name === 'AI settings')!;
    await step.run({
      storage: s, config, nodeId: NODE, appId: 'alice/gone.html', remaining: null, stableId: null,
      t: { ownerName: 'alice', ownerGhii: `alice@${NODE}`, filename: 'gone.html' },
    } as never);
    const roles = (await s.getMemory(`dave@${NODE}`, ROLES_KEY))?.value as { bindings: Record<string, unknown> };
    expect(Object.keys(roles.bindings)).toEqual([]);
  });
});

describe('writes beside each other', () => {
  it('keeps both of two config changes to different fields made at the same moment (F-b9802553ae)', async () => {
    const s = store();
    await person(s, 'alice');
    await s.createApp(app('shop.html', { configSchema: { type: 'object', properties: { company: { type: 'string' }, currency: { type: 'string' } } } } as never));
    const ownerGhii = `alice@${NODE}`;
    const [a, b] = await Promise.all([
      setAppConfig(s, { callerOwnerGhii: ownerGhii, ownerName: 'alice', filename: 'shop.html', values: { company: 'Alice Oy' } }),
      setAppConfig(s, { callerOwnerGhii: ownerGhii, ownerName: 'alice', filename: 'shop.html', values: { currency: 'EUR' } }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    const { values } = await readAppConfigValues(s, ownerGhii, 'shop.html');
    expect(values).toEqual({ company: 'Alice Oy', currency: 'EUR' });
  });

  it('refuses a value the schema does not take and writes nothing', async () => {
    const s = store();
    await person(s, 'alice');
    await s.createApp(app('shop.html', { configSchema: { type: 'object', properties: { seats: { type: 'number' } } } } as never));
    const out = await setAppConfig(s, { callerOwnerGhii: `alice@${NODE}`, ownerName: 'alice', filename: 'shop.html', values: { seats: 'many' } });
    expect(out.ok ? 'ok' : out.code).toBe('INVALID_CONFIG');
    expect((await readAppConfigValues(s, `alice@${NODE}`, 'shop.html')).values).toEqual({});
  });

  it('lands both of two draft appends made at the same moment (F-78e98cad49)', async () => {
    const s = store();
    await person(s, 'alice');
    const scope = { ownerName: 'alice', ownerGhii: `alice@${NODE}`, filename: 'pong.html' };
    const first = await writeAppDraft(s, config, { ...scope, content: '<!doctype html><p>start</p>', mode: 'replace' } as never);
    expect('refusal' in first).toBe(false);
    const outs = await Promise.all([
      writeAppDraft(s, config, { ...scope, content: '<p>one</p>', mode: 'append' } as never),
      writeAppDraft(s, config, { ...scope, content: '<p>two</p>', mode: 'append' } as never),
    ]);
    expect(outs.map(o => 'refusal' in o)).toEqual([false, false]);
    const text = (await s.getAppDraft(`alice@${NODE}`, 'pong.html'))!.data.toString('utf8');
    expect({ one: text.includes('<p>one</p>'), two: text.includes('<p>two</p>') }).toEqual({ one: true, two: true });
  });

  it('keeps an append made beside a replacement, and the replacement too', async () => {
    const s = store();
    await person(s, 'alice');
    const scope = { ownerName: 'alice', ownerGhii: `alice@${NODE}`, filename: 'pong.html' };
    await writeAppDraft(s, config, { ...scope, content: '<!doctype html><p>old title</p>', mode: 'replace' } as never);
    await Promise.all([
      replaceInAppDraft(s, config, { ...scope, oldString: 'old title', newString: 'new title' } as never),
      writeAppDraft(s, config, { ...scope, content: '<p>added</p>', mode: 'append' } as never),
    ]);
    const slice = await readAppDraft(s, { ownerGhii: `alice@${NODE}`, filename: 'pong.html' } as never);
    const text = 'refusal' in slice ? '' : JSON.stringify(slice);
    expect({ replaced: text.includes('new title'), appended: text.includes('<p>added</p>') }).toEqual({ replaced: true, appended: true });
  });
});
