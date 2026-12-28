/**
 * @file test/unit/package-update-keeps-owner-closing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package update deletes a part and registers its new version. What the owner set on the part
 *   since the install stays: who may open and see an app (as an ordinary republish of the app keeps it), who
 *   may read a CSM, a record, the translations or a guide, and that an extension or a cortex is switched off
 *   (services/component/replace-part.ts, services/app/publish.ts).
 *   Use kept: the new version brings its own content, name and tags; an install and a part added by an update
 *   take the node's defaults; a part the owner left as it was follows the package.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-update-keeps-owner-closing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { activateCortex, deactivateCortex } from '../../src/services/cortex/lifecycle.js';
import { deactivateExtension } from '../../src/services/extension/lifecycle.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { skillComponentContent } from '../../src/services/component/package-skill-component.js';
import { publishApp } from '../../src/services/app/publish.js';
import { skillVisibilityOf } from '../../src/services/skill/audience.js';
import { manifestKey } from '../../src/services/skill/refs.js';
import { setSkillVisibility } from '../../src/services/skills.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'aimeat-owner-closing-001';
const ALICE = `alice@${NODE}`;
type Kind = 'extension' | 'cortex' | 'app' | 'csm' | 'memory' | 'translation' | 'skill';

const page = (v: string): string => `<!doctype html><html lang="en"><head><title>Shop</title></head><body><p>${v}</p></body></html>`;
const contentOf: Record<Kind, (version: string) => string> = {
  extension: v => JSON.stringify({
    manifest: ['metadata:', '  name: weather', `  version: ${v}`, '  description: a fixture', '  author: bob',
      'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read'].join('\n'),
    scripts: { read: `export default async function(){ return '${v}'; }` },
  }),
  cortex: v => JSON.stringify({
    manifest: ['metadata:', '  name: tools', `  version: ${v}`, '  description: a fixture', 'spec:', '  components:',
      '    - type: schema', '      name: contact', '      key_pattern: "contact."', '      apply_to: prefix', '      schema:', '        type: object',
      '    - type: prompt', '      name: ask', `      content: Ask ${v}`].join('\n'),
    libs: {},
  }),
  app: page,
  csm: v => `service:\n  type: directory\n  name: shops\nnote: "${v}"\n`,
  // The author opens one record in the new version and closes another.
  memory: v => JSON.stringify({ entries: [
    { key: 'shop.closed-by-owner', value: v, visibility: 'public' }, { key: 'shop.left', value: v, visibility: 'public' },
    { key: 'shop.opened-by-author', value: v, visibility: v === '1.0.0' ? 'private' : 'public' },
    { key: 'shop.closed-by-author', value: v, visibility: v === '1.0.0' ? 'public' : 'owner' },
  ] }),
  translation: v => JSON.stringify({ en: { hello: v } }),
  skill: v => skillComponentContent({ 'SKILL.md': `---\nname: shop-guide\ndescription: How to work in the shop, version ${v}.\n---\n\n# Shop ${v}\n` }),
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

const alice = { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] as string[] };
const part = (kind: Kind, version: string) => ({
  id: idOf(kind), type: kind, label: kind, dependencies: [] as string[], content: contentOf[kind](version),
  ...(kind === 'skill' ? { meta: { skill: { bindsTo: 'shop.html' } } } : {}),
  ...(kind === 'app' ? { meta: { app: { name: `Shop ${version}`, description: `The shop ${version}`, tags: [`t-${version}`] } } } : {}),
});

/** Bob's package with a part of every kind, installed by alice, and its next version. */
async function installed(first: readonly Kind[] = KINDS): Promise<{ instanceId: string; next: PackageRecord; names: Record<Kind, string> }> {
  const made = await createPackageGroup({ storage: s(), config }, { owner: 'bob' }, {
    name: 'shopkit', visibility: 'public', status: 'published', category: 'utility', description: 'A fixture', components: first.map(k => part(k, '1.0.0')),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const out = await installPackage({ storage: s(), config }, alice, { groupId: made.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 600));
  const next = await s().createPackage({
    ...made.package, id: randomUUID(), version: await nextPackageVersion(s(), made.package.packageGroupId),
    createdAt: new Date(Date.parse(made.package.createdAt) + 60_000).toISOString(),
    components: KINDS.map(k => ({ ...part(k, '1.1.0'), contentHash: `h-${k}` })),
  } as never);
  return { instanceId: out.instance.id, next, names: Object.fromEntries(out.instance.installedComponents.map(c => [c.type, c.registeredAs])) as Record<Kind, string> };
}
const nameNow = async (instanceId: string, kind: Kind): Promise<string> =>
  (await s().getInstance(instanceId))!.installedComponents.find(c => c.type === kind)!.registeredAs;
async function update(instanceId: string, next: PackageRecord, kind: Kind, action: 'replace' | 'install_new' = 'replace'): Promise<void> {
  const out = await applyInstanceMigration({ storage: s(), config }, alice, { instanceId, targetVersion: next.version, actions: [{ componentId: idOf(kind), action }] });
  expect(out).toMatchObject({ ok: true, outcome: { [action === 'replace' ? 'updatedComponents' : 'newComponents']: [idOf(kind)], failedComponents: [] } });
}

describe('an app of a package, after its owner set who may open and see it', () => {
  /** What an ordinary republish keeps of a row: everything but what the version itself is. */
  const settingsOf = async (name: string) => {
    const { manifest, parked, community, forkable, accessCode, access, operatorHidden, operatorHiddenBy, operatorSeoBlocked, operatorSeoBlockReason } = (await s().getApp(ALICE, name))!;
    const { seo, marks, authorship, legal, protection, screenshotPublic, tourInviteOff, about } = manifest;
    return { parked: !!parked, community: !!community, forkable: !!forkable, accessCode, access, operatorHidden, operatorHiddenBy, operatorSeoBlocked, operatorSeoBlockReason,
      seo, marks, authorship, legal, protection, screenshotPublic, tourInviteOff, about };
  };
  const ownerSets = async (name: string) => {
    const st = s();
    await st.updateAppAccessCode(ALICE, name, 'open-sesame');
    await st.setAppAccess(ALICE, name, 'organism:org-1');
    await st.setAppListing(ALICE, name, 'community');
    await st.setAppForkable(ALICE, name, true);
    await st.setAppOperatorHidden(ALICE, name, true, { by: 'carol', at: '2026-12-01T00:00:00.000Z', reason: 'spam' });
    await st.setAppOperatorSeoBlocked(ALICE, name, true, { by: 'carol', at: '2026-12-01T00:00:00.000Z', reason: 'words' });
    await st.updateAppMeta(ALICE, name, {
      seo: { index: false, title: 'Our shop' }, marks: { aiBadge: false }, protection: { obfuscate: true }, screenshotPublic: true, tourInviteOff: true,
      about: { text: 'About it' }, legal: { privacy: { title: 'Privacy', body: 'None kept' } },
    } as never);
  };

  it('keeps every setting an ordinary republish keeps, and brings the version itself', async () => {
    const { instanceId, next, names } = await installed();
    await ownerSets(names.app);
    const before = await settingsOf(names.app);
    expect(before).toMatchObject({ accessCode: 'open-sesame', access: 'organism:org-1', parked: true, community: true, forkable: true, operatorHidden: true, operatorSeoBlocked: true, screenshotPublic: true });
    // What is compared with: the same bytes published again as the app's next version.
    const again = await publishApp(s(), config, {
      ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename: names.app, data: Buffer.from(page('1.0.1')), mimeType: 'text/html',
      requested: {}, accessCode: { mode: 'carry' }, source: 'package-install', publishGate: null,
    });
    expect(again).not.toHaveProperty('refusal');
    expect(await settingsOf(names.app)).toEqual(before);

    await update(instanceId, next, 'app');
    expect(await settingsOf(names.app)).toEqual(before);
    const app = (await s().getApp(ALICE, names.app))!;
    expect(app.data.toString()).toContain('1.1.0');
    expect(app.manifest).toMatchObject({ name: 'Shop 1.1.0', description: 'The shop 1.1.0', tags: ['t-1.1.0', 'package-installed'] });
  }, 60_000);

  it.each(['owner', 'signed-in'])('keeps it open to %s only', async access => {
    const { instanceId, next, names } = await installed();
    await s().setAppAccess(ALICE, names.app, access);
    await s().setAppListing(ALICE, names.app, 'unlisted');
    await update(instanceId, next, 'app');
    expect(await settingsOf(names.app)).toMatchObject({ access, parked: true, community: false });
  }, 60_000);

  it('use kept: an app the owner left open stays open, also when the node now starts new apps closed', async () => {
    const { instanceId, next, names } = await installed();
    const before = await settingsOf(names.app);
    expect(before).toMatchObject({ parked: false });
    expect(before.access ?? null).toBeNull();
    config = { ...config, appDefaultListing: 'unlisted', appDefaultAccess: 'owner', appDefaultAccessCode: true } as AimeatConfig;
    await update(instanceId, next, 'app');
    expect(await settingsOf(names.app)).toEqual(before);
  }, 60_000);

  it.each(['the install', 'an update that adds the app'])('use kept: %s takes the defaults of the node for a new app', async how => {
    config = { ...config, appDefaultListing: 'unlisted', appDefaultAccess: 'signed-in', appDefaultAccessCode: true } as AimeatConfig;
    const { instanceId, next } = await installed(how === 'the install' ? KINDS : ['csm']);
    if (how !== 'the install') await update(instanceId, next, 'app', 'install_new');
    const at = await settingsOf(await nameNow(instanceId, 'app'));
    expect(at).toMatchObject({ parked: true, access: 'signed-in' });
    expect(at.accessCode).toMatch(/^[a-z2-9]{8}$/);
  }, 60_000);
});

describe('the other parts of a package, after their owner closed them', () => {
  it.each(['private', 'members', 'public'])('a CSM read by %s stays so', async visibility => {
    config = { ...config, csmDefaultVisibility: visibility === 'public' ? 'private' : 'public' } as AimeatConfig;
    const { instanceId, next, names } = await installed();
    await s().setCsmVisibility(names.csm, visibility, new Date().toISOString());
    await update(instanceId, next, 'csm');
    expect(await s().getCsm(names.csm)).toMatchObject({ visibility, definition: { note: '1.1.0' } });
  }, 60_000);

  it.each(['the install', 'an update that adds the CSM'])('use kept: %s takes the default of the node for a CSM', async how => {
    config = { ...config, csmDefaultVisibility: 'members' } as AimeatConfig;
    const { instanceId, next } = await installed(how === 'the install' ? KINDS : ['memory']);
    if (how !== 'the install') await update(instanceId, next, 'csm', 'install_new');
    expect(await s().getCsm(await nameNow(instanceId, 'csm'))).toMatchObject({ visibility: 'members' });
  }, 60_000);

  it('an extension that is switched off stays off, and reads unattended as its owner chose', async () => {
    const { instanceId, next, names } = await installed();
    await deactivateExtension({ storage: s(), config } as never, names.extension);
    await s().updateExtension(names.extension, { unattendedReadAuthority: 'installer' });
    const { activatedAt } = (await s().getExtension(names.extension))!;
    expect(activatedAt).toBeTruthy();
    await update(instanceId, next, 'extension');
    expect(await s().getExtension(names.extension)).toMatchObject({ version: '1.1.0', status: 'inactive', unattendedReadAuthority: 'installer', activatedAt });
  }, 60_000);

  it('a cortex that is switched off stays off, with nothing of it in use, and can be switched on again', async () => {
    const { instanceId, next, names } = await installed();
    const prompts = async () => (await Promise.all([ALICE, 'alice'].map(o => s().listMemory(o, { prefix: `__cortex__/${names.cortex}/prompts/` })))).flat();
    expect(await prompts()).toHaveLength(1);
    const she = { gaii: ALICE, identity: ALICE, ownerName: 'alice', isOperator: false } as never;
    expect(await deactivateCortex({ storage: s(), config } as never, she, names.cortex)).toMatchObject({ ok: true });
    expect(await prompts()).toEqual([]);
    await update(instanceId, next, 'cortex');
    expect(await s().getCortexExtension(names.cortex)).toMatchObject({ version: '1.1.0', status: 'inactive' });
    expect(await prompts()).toEqual([]);
    expect(await activateCortex({ storage: s(), config } as never, she, names.cortex)).toMatchObject({ ok: true });
    expect(JSON.stringify((await prompts()).map(p => p.value))).toContain('Ask 1.1.0');
  }, 60_000);

  it('use kept: an extension and a cortex that are on stay on', async () => {
    const { instanceId, next, names } = await installed();
    await update(instanceId, next, 'extension');
    await update(instanceId, next, 'cortex');
    expect(await s().getExtension(names.extension)).toMatchObject({ version: '1.1.0', status: 'active' });
    expect(await s().getCortexExtension(names.cortex)).toMatchObject({ version: '1.1.0', status: 'active' });
  }, 60_000);

  it('use kept: a cortex the owner made public stays public', async () => {
    const { instanceId, next, names } = await installed();
    await s().updateCortexExtension(names.cortex, { visibility: 'public' });
    await update(instanceId, next, 'cortex');
    expect(await s().getCortexExtension(names.cortex)).toMatchObject({ version: '1.1.0', visibility: 'public' });
  }, 60_000);

  const close = async (key: string) => {
    const r = (await s().getMemory(ALICE, key))!;
    await s().setMemory({ ...r, visibility: 'private', version: r.version + 1 });
  };
  it('a record the owner closed stays closed, and the others follow the package', async () => {
    const { instanceId, next } = await installed();
    await close('shop.closed-by-owner');
    await update(instanceId, next, 'memory');
    const levels = Object.fromEntries((await s().listMemory(ALICE, { prefix: 'shop.' })).map(r => [r.key, [r.value, r.visibility]]));
    expect(levels).toEqual({
      'shop.closed-by-owner': ['1.1.0', 'private'], 'shop.left': ['1.1.0', 'public'],
      'shop.opened-by-author': ['1.1.0', 'public'], 'shop.closed-by-author': ['1.1.0', 'owner'],
    });
  }, 60_000);

  it.each([[true, 'private'], [false, 'public']])('translations: closed by the owner %s, so %s after the update', async (closes, visibility) => {
    const { instanceId, next, names } = await installed();
    const key = `i18n.${names.translation}`;
    if (closes) await close(key);
    await update(instanceId, next, 'translation');
    expect(await s().getMemory(ALICE, key)).toMatchObject({ visibility, value: { en: { hello: '1.1.0' } } });
  }, 60_000);

  it.each(['owner', 'members', 'public'] as const)('a guide read by %s stays so', async visibility => {
    const { instanceId, next, names } = await installed();
    if (visibility !== 'owner') await setSkillVisibility(s(), config, 'user', names.skill, visibility, 'alice');
    await update(instanceId, next, 'skill');
    const guide = (await s().getMemory(ALICE, manifestKey(names.skill)))!;
    expect(skillVisibilityOf(guide)).toBe(visibility);
    expect(JSON.stringify(guide.value)).toContain('version 1.1.0');
  }, 60_000);

  it('a guide shared with an organism its owner has left is the owner\'s alone after the update', async () => {
    const { instanceId, next, names } = await installed();
    const guide = (await s().getMemory(ALICE, manifestKey(names.skill)))!;
    await s().setMemory({ ...guide, visibility: 'owner', value: { ...(guide.value as object), audience: 'organism:gone' }, version: guide.version + 1 });
    await update(instanceId, next, 'skill');
    expect(skillVisibilityOf((await s().getMemory(ALICE, manifestKey(names.skill)))!)).toBe('owner');
  }, 60_000);
});
