/**
 * @file test/unit/ai-functions/prover-phase5.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on AI functions phase 5 (a `function` package component), on real
 *   storage (SQLite in memory, and PostgreSQL with DATABASE_URL). The installed copy carries only
 *   `package:<group id>`, so a second install of the same package takes the first one's functions as
 *   its own, and its rollback or its removal deletes them:
 *   1. Two installs at once: the one that loses the create race rolls back a function the winner made.
 *   2. Two installs one after the other: removing the first deletes the functions the second lists.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/prover-phase5.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import type { AimeatConfig } from '../../../src/config.js';
import { buildRecords } from '../../../src/data/example-packages.js';
import { functionPackPackage } from '../../../src/data/example-package-functions.js';
import { installPackage } from '../../../src/services/packages/install/package-install.js';
import { removePackageInstance } from '../../../src/services/packages/install/package-remove.js';
import { readFunction } from '../../../src/services/ai-functions-record/store.js';

requirePostgresWhenAsked('ai-functions-prover-phase5');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
const NODE = `aifnprov5-${randomUUID().slice(0, 6)}`;
const config = { nodeId: NODE, capabilityPublishing: 'self_only' } as unknown as AimeatConfig;
const NOW = new Date().toISOString();

beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

async function account(s: Storage, name: string): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: NOW });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: NOW, updatedAt: NOW });
}

/** The node's pack, published under a fresh author so each test has its own group id. */
async function publishPack(s: Storage): Promise<string> {
  const author = `sys${randomUUID().slice(0, 6)}`;
  await account(s, author);
  const { pkg } = buildRecords(functionPackPackage(), author, `${author}@${NODE}`);
  await s.createPackage(pkg);
  return pkg.packageGroupId;
}

const ownerInPerson = (name: string) => ({ owner: name, sub: name, ownerGhii: `${name}@${NODE}`, roles: ['owner'], scopes: [] as string[] });
const PACK = functionPackPackage().components.map(c => c.id);
const missing = async (s: Storage, name: string) => {
  const out: string[] = [];
  for (const f of PACK) if (!(await readFunction(s, `${name}@${NODE}`, f))) out.push(f);
  return out;
};

describe.each(names)('%s', provider => {
  const tag = () => randomUUID().slice(0, 6);

  it('two installs of the pack at once: each install that answers installed keeps its functions', async () => {
    const s = providers.get(provider)!;
    const group = await publishPack(s);
    const alice = `alice${tag()}`;
    await account(s, alice);
    const [a, b] = await Promise.all([
      installPackage({ storage: s, config }, ownerInPerson(alice), { groupId: group }),
      installPackage({ storage: s, config }, ownerInPerson(alice), { groupId: group }),
    ]);
    const answers = [a, b].map(r => (r.ok ? r.kind : `${r.code}: ${r.message}`));
    // Whatever the second answer is, an install that answered "installed" has every function it lists.
    expect({ answers, missing: await missing(s, alice) }).toEqual({ answers: expect.arrayContaining(['installed']), missing: [] });
  });

  it('two installs of the pack one after the other: removing the first leaves the second its functions', async () => {
    const s = providers.get(provider)!;
    const group = await publishPack(s);
    const bob = `bob${tag()}`;
    await account(s, bob);
    const first = await installPackage({ storage: s, config }, ownerInPerson(bob), { groupId: group });
    const second = await installPackage({ storage: s, config }, ownerInPerson(bob), { groupId: group });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || first.kind !== 'installed' || !second.ok || second.kind !== 'installed') return;
    const removed = await removePackageInstance({ storage: s, config }, { owner: bob, ownerGhii: `${bob}@${NODE}` }, first.instance.id, { removeComponents: true });
    expect(removed.ok).toBe(true);
    const listed = second.instance.installedComponents.filter(c => c.type === 'function').map(c => c.registeredAs);
    expect({ listedBySecond: listed.length, missing: await missing(s, bob) }).toEqual({ listedBySecond: 10, missing: [] });
  });
});
