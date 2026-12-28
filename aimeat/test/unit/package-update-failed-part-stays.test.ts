/**
 * @file test/unit/package-update-failed-part-stays.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package update replaces a part by deleting it and registering the new version. When that
 *   registration fails after the delete, the part is there as it was before the update, with what its owner
 *   set on it, the install still names it and the answer says so
 *   (services/packages/install/internal/package-migrate.ts, services/component/replace-part.ts). Compared as
 *   whole table rows, so a column that is not put back is seen.
 *   Use kept: an update that succeeds brings the new version, and one whose old part cannot be put back
 *   either answers as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-update-failed-part-stays.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { skillComponentContent } from '../../src/services/component/package-skill-component.js';
import { fileKey, manifestKey } from '../../src/services/skill/refs.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'aimeat-failed-part-001';
const ALICE = `alice@${NODE}`;
type Kind = 'extension' | 'cortex' | 'app' | 'csm' | 'msm' | 'memory' | 'translation' | 'skill' | 'function';
type Names = Record<Kind, string>;

const contentOf: Record<Kind, (version: string) => string> = {
  extension: v => JSON.stringify({
    manifest: ['metadata:', '  name: weather', `  version: ${v}`, '  description: a fixture', '  author: bob',
      'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read', 'config:', '  city: Helsinki'].join('\n'),
    scripts: { read: `export default async function(){ return '${v}'; }` },
  }),
  cortex: v => JSON.stringify({
    manifest: ['metadata:', '  name: tools', `  version: ${v}`, '  description: a fixture', 'spec:', '  components:',
      '    - type: lib', '      name: tool', '      file: tool.js',
      '    - type: schema', '      name: contact', '      key_pattern: "contact."', '      apply_to: prefix', '      schema:', '        type: object', `        title: ${v}`,
      '    - type: prompt', '      name: ask', `      content: Ask ${v}`].join('\n'),
    libs: { 'tool.js': `window.tool = '${v}';` },
  }),
  app: v => `<!doctype html><html lang="en"><head><title>Shop</title></head><body><p>${v}</p></body></html>`,
  csm: v => `service:\n  type: directory\n  name: shops\nnote: "${v}"\n`,
  msm: v => `name: clock\nnote: "${v}"\nactions: []\n`,
  memory: v => JSON.stringify({ entries: [
    { key: 'shop.notes', value: v }, { key: v === '1.0.0' ? 'shop.old' : 'shop.new', value: v }, { key: 'shop.last', value: v },
  ] }),
  translation: v => JSON.stringify({ en: { hello: v } }),
  skill: v => skillComponentContent({
    'SKILL.md': `---\nname: shop-guide\ndescription: How to work in the shop, version ${v}.\n---\n\n# Shop ${v}\n`,
    [v === '1.0.0' ? 'references/old.md' : 'references/a-new.md']: v,
  }),
  function: v => JSON.stringify({
    name: 'rate-offer', version: v, title: 'Rate', summary: 'Rates an offer.', prompt: `Rate it ${v}.`,
    input: { type: 'object', properties: { offer: { type: 'string' } } },
    output: { type: 'object', required: ['score'], properties: { score: { type: 'integer' } } },
  }),
};
const KINDS = Object.keys(contentOf) as Kind[];
const idOf = (kind: Kind): string => (kind === 'app' ? 'shop.html' : `the-${kind}`);

let storage: SqliteStorage;
let config: AimeatConfig;
const s = (): Storage => storage as unknown as Storage;
beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  for (const name of ['alice', 'bob']) {
    await standingAccount(s(), name);
    const at = new Date().toISOString();
    await s().createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.test', appHost: 'apps.node.test' } as AimeatConfig;
});
afterEach(() => { setThisNodeId(null); storage.close(); });

const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const parts = (version: string, kinds: readonly Kind[] = KINDS) => kinds.map(kind => ({
  id: idOf(kind), type: kind, label: kind, dependencies: [] as string[], content: contentOf[kind](version),
  ...(kind === 'skill' ? { meta: { skill: { bindsTo: 'shop.html' } } } : {}),
}));

/** Bob's package with a part of every kind, installed by alice, with what alice set on each part since. */
async function installed(): Promise<{ instanceId: string; next: PackageRecord; names: Names }> {
  const made = await createPackageGroup({ storage: s(), config }, { owner: 'bob' }, {
    name: 'shopkit', visibility: 'public', status: 'published', category: 'utility', description: 'A fixture', components: parts('1.0.0'),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const out = await installPackage({ storage: s(), config }, person('alice'), { groupId: made.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 600));
  const names = Object.fromEntries(out.instance.installedComponents.map(c => [c.type, c.registeredAs])) as Names;
  await ownerSets(names);
  const next = await s().createPackage({
    ...made.package, id: randomUUID(), version: await nextPackageVersion(s(), made.package.packageGroupId),
    createdAt: new Date(Date.parse(made.package.createdAt) + 60_000).toISOString(),
    components: made.package.components.map(c => ({ ...c, content: contentOf[c.type as Kind]('1.1.0') })),
  });
  return { instanceId: out.instance.id, next, names };
}

/** What alice does with the parts after the install. */
async function ownerSets(names: Names): Promise<void> {
  const st = s();
  const ext = (await st.getExtension(names.extension))!;
  await st.updateExtension(names.extension, { status: 'inactive', config: { ...ext.config, city: 'Oulu', apiKey: { encrypted: 'kept as it is' } } });
  // A second version, an access code, and an address of its own.
  const app = (await st.getApp(ALICE, names.app))!;
  await st.createApp({ ...app, versionNumber: 2, data: Buffer.from('<!doctype html><title>Shop</title>alice'), createdAt: new Date().toISOString() });
  await st.updateAppAccessCode(ALICE, names.app, 'open-sesame');
  const csm = (await st.getCsm(names.csm))!;
  await st.replaceCsmVersion(names.csm, 1, { ...csm, definition: { service: { type: 'directory' }, note: 'alice' }, updatedAt: new Date().toISOString() } as never,
    { name: names.csm, version: 1, definition: csm.definition, jsonSchema: { title: 'first' }, registeredBy: 'alice', createdAt: csm.updatedAt });
  await st.setCsmVisibility(names.csm, 'public', new Date().toISOString());
  const skill = (await st.getMemory(ALICE, manifestKey('shop-guide')))!;
  await st.setMemory({ ...skill, visibility: 'public', version: skill.version + 1 });
  // What an activation of the cortex with a board, an action and a seed record leaves.
  const at = new Date().toISOString();
  const cortex = (await st.getCortexExtension(names.cortex))!;
  await st.createBoard({ id: 'shop-board', name: 'Shop', visibility: 'private', ownerGaii: ALICE, allowedGaiis: [], createdAt: at });
  await st.createPost({ id: 'post-1', boardId: 'shop-board', authorGaii: ALICE, title: 'First', body: 'Hello', tags: [], reactions: { up: [ALICE] }, createdAt: at } as never);
  await st.createPost({ id: 'post-2', boardId: 'shop-board', authorGaii: `bob@${NODE}`, title: '', body: 'An answer', tags: [], reactions: {}, replyTo: 'post-1', createdAt: at } as never);
  await st.createPost({ id: 'post-3', boardId: 'shop-board', authorGaii: ALICE, title: '', body: 'And one to it', tags: [], reactions: {}, replyTo: 'post-2', createdAt: at } as never);
  await st.createBoardSubscription({ id: 'sub-1', boardId: 'shop-board', gaii: `bob@${NODE}`, createdAt: at } as never);
  await st.createAction({ id: 'shop-act', providerGaii: ALICE, displayName: 'Act', description: 'Acts', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: [], createdAt: at, updatedAt: at } as never);
  await st.setMemory({ key: 'seed.welcome', ownerGaii: ALICE, value: 'Welcome', visibility: 'owner', tags: ['seed-data', names.cortex], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await st.updateCortexExtension(names.cortex, { activationArtifacts: {
    ...cortex.activationArtifacts, boardIds: ['shop-board'], actionIds: ['shop-act'], actionProvider: ALICE, seedDataKeys: ['seed.welcome'],
  } });
}

/**
 * Every row the parts are made of. The bin, the versions a memory write counts and the write times are not
 * part of it, nor what the node notes of its own: the names held during an install, and the approval of the update.
 */
function rows(): Record<string, unknown[]> {
  // A function's record is written again when the function is put back, so its time is that write's.
  const cell = (k: string, v: unknown): unknown => {
    if (Buffer.isBuffer(v)) return v.toString('utf8');
    return k === 'value' && typeof v === 'string' && v.includes('rate-offer') ? v.replace(/"updatedAt":"[^"]*"/g, '"updatedAt":"then"') : v;
  };
  const all = (sql: string) => (storage.db.prepare(sql).all() as object[])
    .map(r => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(k, v)])))).sort();
  const whole = ['extensions', 'cortex_extensions', 'cortex_lib_files', 'apps', 'csms', 'csm_versions', 'msms', 'schemas', 'account_schema_locks',
    'capabilities', 'boards', 'board_posts', 'board_subscriptions', 'actions', 'component_versions', 'dependency_edges'];
  return {
    ...Object.fromEntries(whole.map(t => [t, all(`SELECT * FROM ${t}`)])),
    subdomain_sites: all('SELECT subdomain, kind, target, enabled, heldSince, origin FROM subdomain_sites'),
    memory: all("SELECT ownerGaii, key, value, visibility, tags FROM memory WHERE deletedAt IS NULL AND ownerGaii NOT LIKE 'system@%' AND ownerGaii NOT IN ('install-ceilings', 'package-approvals')"),
  };
}

/** The write a registration of this kind fails at, once: at its first record, or after a part of it is stored. */
const failsAt: Array<[Kind, string, keyof Storage, (a: any[]) => boolean]> = [
  ['extension', 'before anything is stored', 'createExtension', () => true],
  ['cortex', 'before anything is stored', 'createCortexExtension', () => true],
  ['cortex', 'at its library file', 'setCortexLibFile', () => true],
  ['cortex', 'at its prompt', 'setMemory', a => String(a[0].key).includes('/prompts/')],
  ['app', 'before anything is stored', 'createApp', () => true],
  ['csm', 'before anything is stored', 'createCsm', () => true],
  ['msm', 'before anything is stored', 'createMsm', () => true],
  ['memory', 'after its first records', 'setMemory', a => a[0].key === 'shop.last'],
  ['memory', 'at its list of records', 'setMemory', a => String(a[0].key).startsWith('_pkg:')],
  ['translation', 'before anything is stored', 'setMemory', a => String(a[0].key).startsWith('i18n.')],
  ['skill', 'at its last file', 'setMemory', a => a[0].key === fileKey('shop-guide', 'references/a-new.md')],
  ['skill', 'at its manifest', 'createMemoryIfAbsent', a => a[0].key === manifestKey('shop-guide')],
  ['skill', 'before anything is stored', 'setMemory', a => String(a[0].key).startsWith('skills.shop-guide')],
  ['function', 'at its row', 'createCapability', () => true],
];
/** Make `method` throw at the first call `when` names, and at every one after it with `always`. Answers whether it did. */
function breakAt(method: keyof Storage, when: (a: any[]) => boolean, always = false): { threw: boolean } {
  const seen = { threw: false };
  const real = (storage as any)[method].bind(storage);
  (storage as any)[method] = async (...a: any[]) => {
    if ((!seen.threw || always) && when(a)) { seen.threw = true; throw new Error('the disk is full'); }
    return real(...a);
  };
  return seen;
}
const update = (instanceId: string, next: PackageRecord, kind: Kind) =>
  applyInstanceMigration({ storage: s(), config }, person('alice'), { instanceId, targetVersion: next.version, actions: [{ componentId: idOf(kind), action: 'replace' }] });

describe('a part whose new version could not be registered', () => {
  it.each(failsAt)('%s: is there as it was when the registration fails %s', async (kind, _when, method, at) => {
    const { instanceId, next, names } = await installed();
    const before = rows();
    const entry = (await s().getInstance(instanceId))!.installedComponents.find(c => c.type === kind);
    const broken = breakAt(method, at);
    const out = await update(instanceId, next, kind);
    expect(broken.threw).toBe(true);
    expect(out).toMatchObject({ ok: true, outcome: { updatedComponents: [], failedComponents: [{ componentId: idOf(kind), error: expect.stringMatching(/the disk is full.*old version/s) }] } });
    const after = rows();
    for (const table of Object.keys(before)) expect(after[table], table).toEqual(before[table]);
    expect((await s().getInstance(instanceId))!.installedComponents.find(c => c.type === kind)).toEqual(entry);
    expect(names[kind]).toBe(entry!.registeredAs);
  }, 60_000);

  it.each(KINDS)('use kept: %s takes the new version when nothing fails', async kind => {
    const { instanceId, next } = await installed();
    expect(await update(instanceId, next, kind)).toMatchObject({ ok: true, outcome: { updatedComponents: [idOf(kind)], failedComponents: [] } });
    const text = JSON.stringify(rows());
    expect(text).toContain('1.1.0');
    // And the same update can be made once more.
    expect(await update(instanceId, next, kind)).toMatchObject({ ok: true, outcome: { failedComponents: [] } });
  }, 60_000);

  it('a failed update can be made again, and then brings the new version', async () => {
    const { instanceId, next, names } = await installed();
    breakAt('createExtension', () => true);
    await update(instanceId, next, 'extension');
    expect(await update(instanceId, next, 'extension')).toMatchObject({ outcome: { updatedComponents: ['the-extension'], failedComponents: [] } });
    expect(await s().getExtension(names.extension)).toMatchObject({ version: '1.1.0', config: { city: 'Oulu' } });
  }, 60_000);

  it('answers as before when the old version cannot be put back either', async () => {
    const { instanceId, next, names } = await installed();
    breakAt('createExtension', () => true, true);
    const out = await update(instanceId, next, 'extension');
    expect(out).toMatchObject({ outcome: { failedComponents: [{ componentId: 'the-extension', error: 'the disk is full' }] } });
    expect(await s().getExtension(names.extension)).toBeNull();
    expect((await s().getInstance(instanceId))!.installedComponents.some(c => c.type === 'extension')).toBe(false);
  }, 60_000);

  it('puts nothing back for an account erased while the update ran', async () => {
    const { instanceId, next } = await installed();
    const real = storage.createExtension.bind(storage);
    storage.createExtension = (async (...a: Parameters<typeof real>) => {
      storage.createExtension = real;
      void a;
      throw new Error('the disk is full');
    }) as typeof storage.createExtension;
    const remove = storage.deleteExtension.bind(storage);
    storage.deleteExtension = (async (name: string) => { const gone = await remove(name); storage.deleteExtension = remove; await eraseOwner(s(), NODE, 'alice', config); return gone; }) as typeof storage.deleteExtension;
    expect(await update(instanceId, next, 'extension')).toMatchObject({ ok: false, code: 'ACCOUNT_GONE' });
    expect((await s().listExtensions()).filter(e => e.installedBy === 'alice')).toEqual([]);
  }, 60_000);
});
