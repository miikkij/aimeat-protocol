/**
 * @file test/unit/schema-lock-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A lock on the structure of an account's records whose account is erased while the request
 *   that sets it runs (security review portion 59): the lock is not stored, so the next account of that
 *   name is not held to it. The three code paths that set such a lock, on both storage providers: the
 *   schema write (PUT /v1/memory/:key/schema, aimeat_csm lock_set), a cortex activation and a package's
 *   cortex part. The request is held after the read that decides where the lock goes. Without an erasure
 *   each lock is stored as before and is in force at once. The lock of a CSM (POST and PUT /v1/csm) is held
 *   the same way, and a redeploy that is refused after it removed the old locks leaves an inactive cortex.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-lock-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, now, type Held, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { accountsNow, type AccountsNow } from '../../src/services/account/late-write.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { writeSchemaLock } from '../../src/services/schema-lock/write.js';
import { activateCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { createCsmAs, updateCsmAs } from '../../src/services/csm/csm-service.js';

requirePostgresWhenAsked('schema-lock-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
// The test database is shared and keeps cortexes of earlier runs, so the node's ceiling must not decide here.
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, cortexMaxInstalled: 100_000 };
beforeAll(() => { setThisNodeId(NODE); });

const SHAPE = { type: 'object', required: ['a'], properties: { a: { type: 'string' } } };
let held: Held | null = null;
afterEach(() => { held?.release(); held?.restore(); held = null; });

const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
const cortexCaller = (name: string, isOperator = false) => ({ ownerName: name, gaii: name, identity: `${name}@${NODE}`, isOperator });
const manifestOf = (cortex: string, owner: string, pattern: string) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
  metadata: { name: cortex, namespace: owner },
  spec: { version: '1.0.0', description: 'locks a family', components: [{ type: 'schema', name: 's', key_pattern: pattern, apply_to: 'prefix', schema: SHAPE }] } });

/** The three code paths. Each answers 'set' or the code of its refusal. */
const PATHS: Array<[string, (s: TestStorage, name: string, pattern: string) => Promise<() => Promise<string>>]> = [
  ['the schema write', async (s, name, pattern) => async () => {
    const out = await writeSchemaLock({ storage: s, config }, callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s), pattern, { schema: SHAPE, apply_to: 'prefix' });
    return out.ok ? 'set' : out.code;
  }],
  ['a cortex activation', async (s, name, pattern) => {
    const cortex = `cx-${randomUUID().slice(0, 8)}`;
    const made = await upsertCortex({ storage: s, config }, cortexCaller(name), { name: cortex, manifest: manifestOf(cortex, name, pattern), libs: {} });
    expect(made.ok, JSON.stringify(made)).toBe(true);
    return async () => {
      const out = await activateCortex({ storage: s, config }, cortexCaller(name), cortex);
      return out.ok ? 'set' : out.refusal.code;
    };
  }],
  ['a package\'s cortex part', async (s, name, pattern) => async () => {
    const cortex = `pk-${randomUUID().slice(0, 8)}`;
    const out = await registerComponent(s, {
      config, componentId: 'part', type: 'cortex', registeredAs: cortex, label: cortex, owner: name, ownerGaii: `${name}@${NODE}`, packageName: 'locks',
      content: JSON.stringify({ manifest: manifestOf(cortex, name, pattern), libs: {} }),
    });
    if (!out.success) expect(await s.getCortexExtension(cortex), 'nothing of the refused part stays').toBeNull();
    return out.success ? 'set' : out.refusal?.code ?? String(out.error);
  }],
];

const answerOf = (set: Promise<string>) => set.catch((e: { code?: string }) => e.code ?? String(e));

describe.each(names)('%s', which => {
  const start = async (): Promise<{ s: TestStorage; p: People; pattern: string }> => {
    const s = storageOf(which);
    return { s, p: await people(s), pattern: `book${randomUUID().slice(0, 8)}` };
  };

  describe.each(PATHS)('%s', (_path, prepare) => {
    it('stores no lock for an account erased meanwhile, and the next account of the name is not held to it', async () => {
      const { s, p, pattern } = await start();
      const set = await prepare(s, p.alice, pattern);
      held = holdFirst(s, 'getSchema', 'after', a => a[0] === pattern);
      const answer = answerOf(set());
      await held.began;
      expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined();
      await register(s, p.alice);
      held.release();
      const answered = await answer;
      expect(await s.findApplicableSchema(`${pattern}.1`, p.alice), 'the lock that governs the next account').toBeNull();
      expect(answered).toBe('ACCOUNT_GONE');
      expect(await s.listAccountSchemas(p.alice)).toEqual([]);
    });

    it('stores no lock beside an erasure that has not committed yet', async () => {
      const { s, p, pattern } = await start();
      const set = await prepare(s, p.alice, pattern);
      const read = held = holdFirst(s, 'getSchema', 'after', a => a[0] === pattern);
      const answer = answerOf(set());
      await read.began;
      const cascade = holdFirst(s, 'deleteOwner', 'after');
      const erased = eraseOwner(s, NODE, p.alice, config);
      await cascade.began;
      read.release();
      await settledOrWaiting(answer);
      cascade.release();
      expect(await answer).toBe('ACCOUNT_GONE');
      await erased;
      cascade.restore();
      expect(await s.listAccountSchemas(p.alice)).toEqual([]);
    });

    it('stores the lock of an account that stands, and it is in force at once', async () => {
      const { s, p, pattern } = await start();
      const set = await prepare(s, p.alice, pattern);
      // The account's locks are in the process cache before the write.
      expect(await s.findApplicableSchema(`${pattern}.1`, p.alice)).toBeNull();
      expect(await set()).toBe('set');
      expect((await s.listAccountSchemas(p.alice)).map(l => l.keyPattern)).toEqual([pattern]);
      expect((await s.findApplicableSchema(`${pattern}.1`, p.alice))?.keyPattern).toBe(pattern);
    });
  });

  // SQLite has one connection, so no other read meets the locks as they were before the commit.
  it.skipIf(which === 'sqlite')('a memory write that reads the locks right before the commit does not keep the old ones', async () => {
    const { s, p, pattern } = await start();
    const set = await PATHS[0]![1](s, p.alice, pattern);
    held = holdFirst(s, 'setAccountSchemas', 'after');
    const answer = answerOf(set());
    await held.began;
    expect(await s.findApplicableSchema(`${pattern}.1`, p.alice), 'not committed yet').toBeNull();
    held.release();
    expect(await answer).toBe('set');
    expect((await s.findApplicableSchema(`${pattern}.1`, p.alice))?.keyPattern).toBe(pattern);
  });

  it('an operator who activates a person\'s cortex sets no lock on the records of the next account of the name', async () => {
    const { s, p, pattern } = await start();
    const cortex = `cx-${randomUUID().slice(0, 8)}`;
    const made = await upsertCortex({ storage: s, config }, cortexCaller(p.alice), { name: cortex, manifest: manifestOf(cortex, p.alice, pattern), libs: {} });
    expect(made.ok, JSON.stringify(made)).toBe(true);
    held = holdFirst(s, 'getSchema', 'after', a => a[0] === pattern);
    const answer = answerOf(activateCortex({ storage: s, config }, cortexCaller(p.bob, true), cortex).then(o => (o.ok ? 'set' : o.refusal.code)));
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    await register(s, p.alice);
    held.release();
    expect(await answer).toBe('ACCOUNT_GONE');
    expect(await s.listAccountSchemas(p.alice)).toEqual([]);
  });

  it.each(['alice\'s agent', 'an operator'])('a redeploy whose caller (%s) is removed meanwhile leaves a cortex that alice can activate again', async who => {
    const { s, p, pattern } = await start();
    const cortex = `cx-${randomUUID().slice(0, 8)}`;
    const deploy = (caller: ReturnType<typeof cortexCaller>, version: string) => upsertCortex({ storage: s, config }, caller,
      { name: cortex, manifest: manifestOf(cortex, p.alice, pattern).replace('1.0.0', version), libs: {} });
    expect((await deploy(cortexCaller(p.alice), '1.0.0')).ok).toBe(true);
    expect((await activateCortex({ storage: s, config }, cortexCaller(p.alice), cortex)).ok).toBe(true);
    const agent = who === 'alice\'s agent';
    const writing = holdFirst(s, 'updateCortexExtension', 'before', a => a[0] === cortex);
    const answer = answerOf(deploy(agent ? { ownerName: p.alice, gaii: p.star, identity: p.star, isOperator: false } : cortexCaller(p.bob, true), '1.1.0')
      .then(o => (o.ok ? 'set' : o.refusal.code)));
    await writing.began;
    // The next write under alice's account removes the old activation: the caller goes when it is committed.
    held = holdFirst(s, 'withAccounts', 'after');
    writing.release();
    await held.began;
    writing.restore();
    if (agent) await s.deleteAgent(p.star); else await eraseOwner(s, NODE, p.bob, config);
    held.release();
    expect(await answer).toBe('ACCOUNT_GONE');
    const stored = await s.getCortexExtension(cortex);
    expect({ status: stored?.status, version: stored?.version }).toEqual({ status: 'inactive', version: '1.1.0' });
    const again = await activateCortex({ storage: s, config }, cortexCaller(p.alice), cortex);
    expect(again.ok && again.value.alreadyActive).toBeFalsy();
    expect((await s.findApplicableSchema(`${pattern}.1`, p.alice))?.keyPattern).toBe(pattern);
  });

  describe('a CSM', () => {
    const callerFor = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
    const yamlOf = (field: string) => `csm: "1.0"\nservice:\n  name: books\n  type: record\n  description: books\ndata_schema:\n  required:\n    ${field}: { type: string }\n`;
    const coded = (o: { ok: boolean; code?: string }) => (o.ok ? 'set' : String(o.code));
    const createdBy = (s: TestStorage, name: string) => createCsmAs({ storage: s, config }, callerFor(s, name), { yaml: yamlOf('title') }).then(coded);
    const changedBy = (s: TestStorage, name: string) =>
      updateCsmAs({ storage: s, config }, callerFor(s, name), `${name}.books`, { yaml: yamlOf('author'), expected_version: 1 }).then(coded);

    it('registered beside the erasure of its account leaves no lock in the released name', async () => {
      const { s, p } = await start();
      held = holdFirst(s, 'createCsm', 'before');
      const answer = answerOf(createdBy(s, p.alice));
      await held.began;
      const erased = eraseOwner(s, NODE, p.alice, config);
      await settledOrWaiting(erased);
      held.release();
      await erased;
      await answer;
      await register(s, p.alice);
      const lock = await s.getSchema(`csm.${p.alice}.books`, 'prefix');
      expect(lock?.lockedBy ?? null, 'the holder names the next account').not.toBe(p.alice);
    });

    it('registered after its account was erased and the name taken again stores nothing', async () => {
      const { s, p } = await start();
      held = holdFirst(s, 'getCsm', 'after');
      const answer = answerOf(createdBy(s, p.alice));
      await held.began;
      await eraseOwner(s, NODE, p.alice, config);
      await register(s, p.alice);
      held.release();
      expect(await answer).toBe('ACCOUNT_GONE');
      expect(await s.getCsm(`${p.alice}.books`)).toBeNull();
      expect(await s.getSchema(`csm.${p.alice}.books`, 'prefix')).toBeNull();
      expect(await createdBy(s, p.alice), 'the next account of the name registers its own').toBe('set');
    });

    it('changed after its account was erased does not give the next account the lock', async () => {
      const { s, p } = await start();
      expect(await createdBy(s, p.alice)).toBe('set');
      held = holdFirst(s, 'getSchema', 'after', a => a[0] === `csm.${p.alice}.books`);
      const answer = answerOf(changedBy(s, p.alice));
      await held.began;
      await eraseOwner(s, NODE, p.alice, config);
      await register(s, p.alice);
      held.release();
      expect(await answer).toBe('ACCOUNT_GONE');
      expect((await s.getSchema(`csm.${p.alice}.books`, 'prefix'))?.lockedBy ?? null).not.toBe(p.alice);
    });

    it.each([['csm', 'getCsm'], ['msm', 'getMsm']] as const)('of a package (%s part) is stored only while the installer\'s account stands', async (type, get) => {
      const { s, p } = await start();
      const part = async (owner: string, accounts: AccountsNow) => {
        const out = await registerComponent(s, {
          config, componentId: 'part', type, registeredAs: `${owner}-${type}-${randomUUID().slice(0, 8)}`, label: 'Core', owner, ownerGaii: `${owner}@${NODE}`, packageName: 'kit',
          content: JSON.stringify({ fields: ['a'] }), accounts,
        });
        return { out, holder: (await s[get](out.registeredAs))?.registeredBy ?? null };
      };
      const alice = await accountsNow(s, p.aliceGhii), bob = await accountsNow(s, p.bobGhii);
      await eraseOwner(s, NODE, p.alice, config);
      const refused = await part(p.alice, alice);
      expect(refused.holder, 'who may delete it').toBeNull();
      expect(refused.out).toMatchObject({ success: false, refusal: { status: 410, code: 'ACCOUNT_GONE' } });
      expect(await part(p.bob, bob)).toMatchObject({ out: { success: true }, holder: p.bob });
    });

    it('of an account that stands is registered and changed, with its lock in force at once', async () => {
      const { s, p } = await start();
      const key = `csm.${p.alice}.books.1`;
      expect(await s.findApplicableSchema(key, p.alice)).toBeNull();
      expect(await createdBy(s, p.alice)).toBe('set');
      expect((await s.findApplicableSchema(key, p.alice))?.schemaJson).toMatchObject({ required: ['title'] });
      expect(await changedBy(s, p.alice)).toBe('set');
      expect((await s.findApplicableSchema(key, p.alice))?.schemaJson).toMatchObject({ required: ['author'] });
      expect(await createdBy(s, p.alice)).toBe('CSM_NAME_TAKEN');
      expect((await s.getCsm(`${p.alice}.books`))?.version).toBe(2);
    });
  });
});
