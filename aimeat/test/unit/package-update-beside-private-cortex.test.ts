/**
 * @file test/unit/package-update-beside-private-cortex.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex a package installed, made private while an update, or a failed update that puts the
 *   old version back, runs: neither the cortex nor a part of it is public after both (services/component/
 *   replace-part.ts partInTurn, services/cortex/one-at-a-time.ts), with cortex.private_parts on. The prompt a
 *   package writes is noted with its time, as an activation notes it.
 *   Use kept: an update alone keeps the visibility, public and private, and an install, an update and a
 *   removal of a cortex part come to an end.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-update-beside-private-cortex.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writtenKey } from '../../src/services/cortex/parts.js';
import { setCortexVisibility } from '../../src/services/cortex/visibility.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { removePackageInstance } from '../../src/services/packages/install/package-remove.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'aimeat-private-cortex-001';
const ALICE = `alice@${NODE}`;
const cortexContent = (v: string): string => JSON.stringify({
  manifest: ['metadata:', '  name: tools', `  version: ${v}`, '  description: a fixture', 'spec:', '  components:',
    '    - type: prompt', '      name: ask', `      content: Ask ${v}`].join('\n'),
  libs: {},
});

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
  config = { ...loadConfig({}).config, nodeId: NODE, cortexPrivateParts: true } as AimeatConfig;
});
afterEach(() => { setThisNodeId(null); storage.close(); });

const alice = { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] as string[] };

async function installed(): Promise<{ instanceId: string; next: PackageRecord; name: string }> {
  const made = await createPackageGroup({ storage: s(), config }, { owner: 'bob' }, {
    name: 'toolkit', visibility: 'public', status: 'published', category: 'utility', description: 'A fixture',
    components: [{ id: 'tools', type: 'cortex', label: 'Tools', dependencies: [], content: cortexContent('1.0.0') }],
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const out = await installPackage({ storage: s(), config }, alice, { groupId: made.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 600));
  const next = await s().createPackage({
    ...made.package, id: randomUUID(), version: await nextPackageVersion(s(), made.package.packageGroupId),
    createdAt: new Date(Date.parse(made.package.createdAt) + 60_000).toISOString(),
    components: made.package.components.map(c => ({ ...c, content: cortexContent('1.1.0') })),
  });
  return { instanceId: out.instance.id, next, name: out.instance.installedComponents[0]!.registeredAs };
}
const set = (name: string, to: 'public' | 'private') => setCortexVisibility({ storage: s(), config }, name, to);
const update = (instanceId: string, next: PackageRecord) =>
  applyInstanceMigration({ storage: s(), config }, alice, { instanceId, targetVersion: next.version, actions: [{ componentId: 'tools', action: 'replace' }] });
/** The prompt, under the account's identity or, of a public cortex, its name. There is one of it. */
const promptOf = async (name: string) => {
  const found = (await Promise.all([ALICE, 'alice'].map(owner => s().getMemory(owner, `__cortex__/${name}/prompts/ask`)))).filter(r => r !== null);
  expect(found.length).toBeLessThan(2);
  return found[0] ?? null;
};
/** What everybody may read of the cortex: the record itself and its prompt. */
async function open(name: string): Promise<string[]> {
  const out: string[] = [];
  if ((await s().getCortexExtension(name))?.visibility === 'public') out.push('cortex');
  if ((await promptOf(name))?.visibility === 'public') out.push('prompt');
  return out;
}

/** Holds the first delete of a cortex until `go`, and says when it is reached. */
function holdDelete(): { reached: Promise<void>; go: () => void } {
  const real = storage.deleteCortexExtension.bind(storage);
  let go!: () => void;
  let at!: () => void;
  const gate = new Promise<void>(r => { go = r; });
  const reached = new Promise<void>(r => { at = r; });
  storage.deleteCortexExtension = (async (name: string) => {
    storage.deleteCortexExtension = real;
    at();
    await gate;
    return real(name);
  }) as typeof storage.deleteCortexExtension;
  return { reached, go };
}

describe('a cortex a package installed, made private while the package changes it', () => {
  it.each([['an update', false], ['an update that fails and puts the old version back', true]])('is private after %s, with every part', async (_what, fails) => {
    const { instanceId, next, name } = await installed();
    await set(name, 'public');
    expect(await open(name)).toEqual(['cortex', 'prompt']);
    const held = holdDelete();
    if (fails) {
      const real = storage.createCortexExtension.bind(storage);
      storage.createCortexExtension = (async () => { storage.createCortexExtension = real; throw new Error('the disk is full'); }) as typeof storage.createCortexExtension;
    }
    const updating = update(instanceId, next);
    await held.reached;
    const closing = set(name, 'private');
    await new Promise(r => setTimeout(r, 50));
    held.go();
    const [out] = await Promise.all([updating, closing]);
    expect(out).toMatchObject({ ok: true, outcome: { updatedComponents: fails ? [] : ['tools'] } });
    expect(await open(name)).toEqual([]);
    expect(JSON.stringify((await promptOf(name))?.value)).toContain(fails ? '1.0.0' : '1.1.0');
  }, 60_000);

  it('notes the time of the prompt an install and an update write', async () => {
    const { instanceId, next, name } = await installed();
    const noted = async () => {
      const at = (await s().getCortexExtension(name))?.activationArtifacts?.partsWrittenAt?.[writtenKey(ALICE, `__cortex__/${name}/prompts/ask`)];
      return { at, written: (await promptOf(name))?.updatedAt };
    };
    const first = await noted();
    expect(first.at).toBeTruthy();
    expect(first.at).toBe(first.written);
    await update(instanceId, next);
    const second = await noted();
    expect(second.at).toBeTruthy();
    expect(second.at).toBe(second.written);
  }, 60_000);

  it.each(['public', 'private'] as const)('use kept: an update alone leaves it %s, and a removal takes it away', async level => {
    const { instanceId, next, name } = await installed();
    await set(name, 'public');
    if (level === 'private') await set(name, 'private');
    expect(await update(instanceId, next)).toMatchObject({ ok: true, outcome: { updatedComponents: ['tools'], failedComponents: [] } });
    expect(await open(name)).toEqual(level === 'public' ? ['cortex', 'prompt'] : []);
    expect(await removePackageInstance({ storage: s(), config }, alice, instanceId, { removeComponents: true })).toMatchObject({ ok: true });
    expect(await s().getCortexExtension(name)).toBeNull();
    expect(await promptOf(name)).toBeNull();
  }, 60_000);
});
