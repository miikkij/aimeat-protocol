/**
 * @file test/unit/schema-lock-csm-room-length-and-setter.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Schema locks through the real services, on both storage providers:
 *
 *   ROOM. The node-wide locks an account sets under `csm.` count in the account's own limits, in number and
 *   in size (services/schema-lock/limit.ts), on REST and through a cortex. Registering a CSM, changing a
 *   lock that is there and removing one work at the limit, and the operator has none.
 *   LENGTH. A key pattern longer than a memory key can be is refused wherever a lock is set. One that is
 *   stored already governs, is set again and is removed.
 *   WHOSE. Turning off a person's cortex removes the lock that cortex made, and not the operator's lock on
 *   the same pattern. A visitor from another node sets no lock through a cortex.
 *   THE LIST. It reads the CSMs once, however many locks there are.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-lock-csm-room-length-and-setter.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { activateCortex, deactivateCortex, installCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { createCsmAs } from '../../src/services/csm/csm-service.js';
import { MAX_ACCOUNT_LOCKS } from '../../src/services/schema-lock/limit.js';
import { listSchemaLocks, removeSchemaLock, writeSchemaLock } from '../../src/services/schema-lock/write.js';
import { validateMemoryWrite } from '../../src/services/schema-validator.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

requirePostgresWhenAsked('schema-lock-csm-room-length-and-setter');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const base: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const oneMb = { ...base, structureLocksQuotaMb: 1 } as AimeatConfig;
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
const sized = (kb: number) => ({ ...SHAPE, description: 'd'.repeat(kb * 1024) });
const FULL = { ok: false, status: 413, code: 'QUOTA_EXCEEDED' };
const TOO_LONG = { status: 400, code: 'INVALID_INPUT' };

beforeAll(() => { setThisNodeId(NODE); });

let made = 0;
async function world(s: TestStorage) {
  const p = await people(s);
  const oper = `oper${p.alice.slice(5)}`;
  await s.createOwner({ name: oper, displayName: oper, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: now() } as never);
  await s.createGHII({ ghii: `${oper}@${NODE}`, username: oper, nodeId: NODE, ownerName: oper, displayName: oper, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as never);
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: name === oper ? ['owner', 'operator'] : ['owner'], scopes: [] }, NODE, s);
  const lock = (name: string, key: string, schema: object = SHAPE, config = base, apply_to: 'exact' | 'prefix' = 'prefix') =>
    writeSchemaLock({ storage: s, config }, person(name), key, { schema, apply_to, schema_mode: 'open' });
  const unlock = (name: string, key: string, config = base) => removeSchemaLock({ storage: s, config }, person(name), key, 'prefix');
  const cortexCaller = (name: string) => ({ ownerName: name, gaii: name, identity: name.includes('@') ? name : `${name}@${NODE}`, isOperator: name === oper });
  const manifest = (name: string, patterns: string[], schema: object = SHAPE, version = '1.0.0') => JSON.stringify({
    apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name, namespace: 'community' },
    spec: { version, components: [
      ...patterns.map((key_pattern, i) => ({ type: 'schema', name: `s${i}`, key_pattern, apply_to: 'prefix', schema })),
      { type: 'prompt', name: 'ask', content: 'hello', variables: [] },
    ] },
  });
  const cortex = async (owner: string, patterns: string[], schema: object = SHAPE, config = base) => {
    const name = `cx${made++}`;
    const out = await installCortex({ storage: s, config }, cortexCaller(owner), { manifest: manifest(name, patterns, schema), libs: {} });
    if (!out.ok) throw new Error(JSON.stringify(out.refusal));
    return name;
  };
  const activate = (who: string, name: string, config = base) => activateCortex({ storage: s, config }, cortexCaller(who), name);
  const deactivate = (who: string, name: string) => deactivateCortex({ storage: s, config: base }, cortexCaller(who), name);
  const takes = async (name: string, key: string, value: unknown) => (await validateMemoryWrite(key, value, s, undefined, undefined, `${name}@${NODE}`)).valid;
  const csmRows = async (name: string) => (await s.listSchemas(`csm.${name}`, { heads: true })).map(l => l.keyPattern).sort();
  return { s, ...p, oper, person, lock, unlock, manifest, cortexCaller, cortex, activate, deactivate, takes, csmRows };
}

describe.each(names)('schema locks (%s)', (which) => {
  const open = () => world(storageOf(which));

  describe('the room of the locks under csm.', () => {
    it('they count in the size of the account\'s locks together, beside its own', async () => {
      const w = await open();
      for (const key of ['notes', 'recipes', `csm.${w.alice}.a`, `csm.${w.alice}.b`]) expect(await w.lock(w.alice, key, sized(240), oneMb), key).toMatchObject({ ok: true });
      expect(await w.lock(w.alice, `csm.${w.alice}.c`, sized(240), oneMb)).toMatchObject(FULL);
      expect(await w.lock(w.alice, 'later', sized(240), oneMb), 'its own records').toMatchObject(FULL);
      expect(await w.csmRows(w.alice)).toEqual([`csm.${w.alice}.a`, `csm.${w.alice}.b`]);
      expect(await w.lock(w.alice, `csm.${w.alice}.b`, SHAPE, oneMb), 'a lock that is there, made smaller').toMatchObject({ ok: true });
      expect(await w.lock(w.alice, `csm.${w.alice}.c`, sized(200), oneMb), 'after room was made').toMatchObject({ ok: true });
      expect(await w.lock(w.bob, `csm.${w.bob}.a`, sized(240), oneMb), 'another account').toMatchObject({ ok: true });
      expect(await w.lock(w.oper, `csm.${w.alice}.d`, sized(240), oneMb), 'the operator').toMatchObject({ ok: true });
    });

    it('a cortex and a redeploy of it are held to the same room', async () => {
      const w = await open();
      for (const n of [0, 1, 2, 3]) expect(await w.lock(w.alice, `csm.${w.alice}.k${n}`, sized(200), oneMb)).toMatchObject({ ok: true });
      const large = await w.cortex(w.alice, [`csm.${w.alice}.x`, `csm.${w.alice}.y`], sized(150));
      expect(await w.activate(w.alice, large, oneMb)).toMatchObject({ ok: false, refusal: { status: 413, code: 'QUOTA_EXCEEDED' } });
      const fits = await w.cortex(w.alice, [`csm.${w.alice}.z`], sized(150));
      expect(await w.activate(w.alice, fits, oneMb)).toMatchObject({ ok: true });
      const again = (kb: number, version: string) => upsertCortex({ storage: w.s, config: oneMb }, w.cortexCaller(w.alice),
        { name: fits, manifest: w.manifest(fits, [`csm.${w.alice}.z`], sized(kb), version), libs: {} });
      expect(await again(151, '1.0.1'), 'its own lock leaves first').toMatchObject({ ok: true });
      expect(await again(400, '1.0.2')).toMatchObject({ ok: false, refusal: { status: 413 } });
      expect(await w.csmRows(w.alice)).toEqual([0, 1, 2, 3].map(n => `csm.${w.alice}.k${n}`).concat(`csm.${w.alice}.z`));
    });

    it('two set at once in the last room store one', async () => {
      const w = await open();
      for (const n of [0, 1, 2]) expect(await w.lock(w.alice, `csm.${w.alice}.k${n}`, sized(240), oneMb)).toMatchObject({ ok: true });
      const keys = [`csm.${w.alice}.x`, `csm.${w.alice}.y`, 'notes'];
      const answers = await Promise.all(keys.map(key => w.lock(w.alice, key, sized(240), oneMb)));
      expect(answers.filter(a => a.ok)).toHaveLength(1);
      expect((await w.csmRows(w.alice)).length + (await w.s.listAccountSchemas(w.alice)).length).toBe(4);
    });

    it('at the number one account can hold a new one is refused, and a CSM is registered, changed and removed', async () => {
      const w = await open();
      const rows = Array.from({ length: MAX_ACCOUNT_LOCKS - 2 }, (_, i) => ({
        keyPattern: `notes.k${i}`, applyTo: 'prefix' as const, schemaJson: {}, schemaMode: 'open' as const, lockedBy: w.alice, setAt: now(), updatedAt: now(), account: w.alice,
      }));
      expect(await w.s.setAccountSchemas(rows, {})).toBeNull();
      for (const n of [0, 1]) expect(await w.lock(w.alice, `csm.${w.alice}.k${n}`)).toMatchObject({ ok: true });
      expect(await w.lock(w.alice, `csm.${w.alice}.k2`)).toMatchObject(FULL);
      expect(await w.lock(w.alice, 'recipes')).toMatchObject(FULL);
      expect(await w.lock(w.oper, 'recipes'), 'the operator').toMatchObject({ ok: true });

      const yaml = 'csm: "1.0"\nservice:\n  name: sensor\n  description: A sensor\ndata_schema:\n  required:\n    humidity: { type: number }\n';
      const csm = await createCsmAs({ storage: w.s, config: base }, w.person(w.alice), { yaml });
      expect(csm, JSON.stringify(csm)).toMatchObject({ ok: true });
      const own = `csm.${w.alice}.sensor`;
      expect(await w.csmRows(w.alice)).toContain(own);
      expect(await w.lock(w.alice, own, { type: 'object', required: ['humidity'] }), 'changed over the limit').toMatchObject({ ok: true });
      expect(await w.unlock(w.alice, own), 'removed').toMatchObject({ ok: true });
      expect(await w.unlock(w.alice, `csm.${w.alice}.k0`)).toMatchObject({ ok: true });
      expect(await w.lock(w.alice, `csm.${w.alice}.k2`), 'in the place of the one removed').toMatchObject({ ok: true });
    }, 60_000);
  });

  describe('the length of a key pattern', () => {
    const long = (n: number, root = 'a.b.*') => root + '.s'.repeat(n).slice(0, n - root.length - 4) + '.end';

    it('over 1024 characters it is refused, on REST, in a cortex and in its new version, for the operator too', async () => {
      const w = await open();
      const key = long(1025);
      expect(key).toHaveLength(1025);
      expect(await w.lock(w.alice, key)).toMatchObject({ ok: false, ...TOO_LONG });
      expect(await w.lock(w.oper, key)).toMatchObject({ ok: false, ...TOO_LONG });
      const with1025 = await w.cortex(w.alice, [key]);
      expect(await w.activate(w.alice, with1025)).toMatchObject({ ok: false, refusal: TOO_LONG });
      const active = await w.cortex(w.alice, ['recipe:*']);
      expect(await w.activate(w.alice, active)).toMatchObject({ ok: true });
      const next = await upsertCortex({ storage: w.s, config: base }, w.cortexCaller(w.alice), { name: active, manifest: w.manifest(active, [key], SHAPE, '1.0.1'), libs: {} });
      expect(next).toMatchObject({ ok: false, refusal: TOO_LONG });
      expect((await w.s.listAccountSchemas(w.alice)).map(l => l.keyPattern), 'the active one keeps its lock').toEqual(['recipe:*']);
    });

    it('up to 1024 characters it is set and governs, and so is a short one', async () => {
      const w = await open();
      const key = long(1024);
      expect(key).toHaveLength(1024);
      expect(await w.lock(w.alice, key)).toMatchObject({ ok: true });
      expect(await w.takes(w.alice, key.replace('*', 'x'), { any: 1 })).toBe(false);
      expect(await w.lock(w.alice, 'recipe:*')).toMatchObject({ ok: true });
      expect(await w.takes(w.alice, 'recipe:soup', { any: 1 })).toBe(false);
      expect(await w.takes(w.alice, 'recipe:soup', { title: 'Soup' })).toBe(true);
    });

    it('a longer one that is stored already is set again and removed', async () => {
      const w = await open();
      const key = long(1500);
      await w.s.setSchema({ keyPattern: key, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'open', lockedBy: w.alice, setAt: now(), updatedAt: now(), account: w.alice });
      expect(await w.lock(w.alice, key, { ...SHAPE, title: 'changed' })).toMatchObject({ ok: true });
      expect(await w.unlock(w.alice, key)).toMatchObject({ ok: true });
      expect(await w.lock(w.alice, key), 'it is a new one now').toMatchObject({ ok: false, ...TOO_LONG });
    });
  });

  describe('whose lock a cortex makes and removes', () => {
    it('an operator who turns off a person\'s cortex keeps their own lock on the same pattern', async () => {
      const w = await open();
      const key = `notes${w.alice}`;
      const cx = await w.cortex(w.bob, [key]);
      expect(await w.activate(w.bob, cx)).toMatchObject({ ok: true });
      expect(await w.lock(w.oper, key)).toMatchObject({ ok: true });
      expect(await w.takes(w.alice, `${key}.a`, { any: 1 })).toBe(false);
      expect(await w.deactivate(w.oper, cx)).toMatchObject({ ok: true });
      expect(await w.s.getSchema(key, 'prefix', w.bob), 'the lock the cortex made').toBeNull();
      expect(await w.s.getSchema(key, 'prefix'), 'the operator\'s').toMatchObject({ lockedBy: w.oper });
      expect(await w.takes(w.alice, `${key}.a`, { any: 1 })).toBe(false);
    });

    it('a node-wide lock the operator\'s activation made goes with it, for their own cortex and for a person\'s', async () => {
      const w = await open();
      // Over every key of a family that is not the person's to lock: the lock stays in the operator's name.
      for (const [owner, key] of [[w.oper, `fam${w.alice}`], [w.bob, `csm.${w.alice}.*`]] as const) {
        const cx = await w.cortex(owner, [key]);
        expect(await w.activate(w.oper, cx), key).toMatchObject({ ok: true });
        expect(await w.s.getSchema(key, 'prefix'), key).toMatchObject({ lockedBy: w.oper });
        expect(await w.deactivate(w.oper, cx), key).toMatchObject({ ok: true });
        expect(await w.s.getSchema(key, 'prefix'), key).toBeNull();
      }
    });

    it('a person\'s cortex that an operator activates and turns off leaves no lock', async () => {
      const w = await open();
      const cx = await w.cortex(w.bob, ['letters']);
      expect(await w.activate(w.oper, cx)).toMatchObject({ ok: true });
      expect(await w.s.getSchema('letters', 'prefix', w.bob)).toMatchObject({ lockedBy: w.bob });
      expect(await w.deactivate(w.oper, cx)).toMatchObject({ ok: true });
      expect(await w.s.getSchema('letters', 'prefix', w.bob)).toBeNull();
    });

    it('a visitor\'s cortex sets no lock, and one without a lock activates', async () => {
      const w = await open();
      const visitor = `${w.alice}@another-node-001`;
      const key = `visit${w.alice}`;
      const cx = await w.cortex(visitor, [key]);
      expect(await w.activate(visitor, cx)).toMatchObject({ ok: false, refusal: { status: 403, code: 'ACCESS_DENIED' } });
      expect(await w.s.getSchema(key, 'prefix')).toBeNull();
      expect(await w.takes(w.bob, `${key}.a`, { any: 1 })).toBe(true);
      expect(await w.activate(visitor, await w.cortex(visitor, []))).toMatchObject({ ok: true });
      expect(await w.activate(w.alice, await w.cortex(w.alice, [key]))).toMatchObject({ ok: true });
      expect(await w.s.getSchema(key, 'prefix', w.alice)).toMatchObject({ lockedBy: w.alice });
    });
  });

  it('the list reads the CSMs once, and names the same locks', async () => {
    const w = await open();
    const yaml = (name: string) => `csm: "1.0"\nservice:\n  name: ${name}\n  description: x\ndata_schema:\n  required:\n    humidity: { type: number }\n`;
    for (const [n, visibility] of [['open', 'public'], ['closed', 'private']] as const) {
      expect(await createCsmAs({ storage: w.s, config: base }, w.person(w.alice), { yaml: yaml(n), visibility })).toMatchObject({ ok: true });
    }
    for (const n of [0, 1, 2]) await w.lock(w.alice, `csm.${w.alice}.free${n}`);
    const reads = vi.spyOn(w.s, 'getCsm');
    const lists = vi.spyOn(w.s, 'listCsms');
    const seen = async (name: string) => {
      const out = await listSchemaLocks({ storage: w.s, config: base }, w.person(name), `csm.${w.alice}.`);
      return out.ok ? out.data.map(l => l.keyPattern).sort() : [];
    };
    const of = (...n: string[]) => n.map(x => `csm.${w.alice}.${x}`);
    expect(await seen(w.alice)).toEqual(of('closed', 'free0', 'free1', 'free2', 'open'));
    expect(lists).toHaveBeenCalledTimes(1);
    expect(await seen(w.bob)).toEqual(of('open'));
    expect(reads).not.toHaveBeenCalled();
    lists.mockRestore();
    reads.mockRestore();
  });
});
