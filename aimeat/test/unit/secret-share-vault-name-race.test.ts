/**
 * @file test/unit/secret-share-vault-name-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent without secrets:manage puts a share into its owner's vault only "under a name
 *   the vault does not hold yet" (services/secret-shares/pickup.ts, v1.2.0). The name check and the
 *   write are two steps (getSecret, then putOwnerSecret's setSecret), so a write of the same name that
 *   lands between them is replaced: two pickups at once into one new name both succeed, and an owner's
 *   key stored in that moment is overwritten by the agent. On both backends.
 * @usage cd aimeat && pnpm exec vitest run test/unit/secret-share-vault-name-race.test.ts
 * @version-history
 *   2026-12-14 — Initial (change-prover run on 805e7f631).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';

vi.mock('../../src/services/notify.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notify: async () => ({ stored: true, pushed: false, held: false, muted: false }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { decrypt } from '../../src/services/encryption.js';
import { putOwnerSecret } from '../../src/services/owner/secrets.js';
import { createShare } from '../../src/services/secret-shares/service.js';
import { pickupShare } from '../../src/services/secret-shares/pickup.js';

requirePostgresWhenAsked('secret-share-vault-name-race');

const SQLITE_PATH = `./test/.secret-share-vault-race-${process.pid}.db`;
const NODE = 'race-node';
const KEY_HEX = randomBytes(32).toString('hex');
const KEY = Buffer.from(KEY_HEX, 'hex');
const config = { nodeId: NODE, baseUrl: 'http://localhost:40999', encryptionKey: KEY_HEX, secretShareCheck: false } as unknown as AimeatConfig;

const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, Storage>();
beforeAll(async () => {
  providers.set('sqlite', await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }));
  if (process.env.DATABASE_URL) providers.set('postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }));
}, 60_000);
afterAll(async () => {
  for (const s of providers.values()) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } } }
});

describe.each(names)('%s: vault pickup name check and write', (provider) => {
  const s = () => providers.get(provider)!;
  async function account(name: string): Promise<string> {
    const ghii = `${name}@${NODE}`; const at = new Date().toISOString();
    await s().createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await s().createGHII({ username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at } as never);
    return ghii;
  }
  const person = (owner: string): CallerContext => callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, NODE, s());
  const agent = (owner: string): CallerContext => callerFromAuth({ sub: `bot-${owner}`, owner, roles: ['agent'], scopes: ['secrets:share'] }, NODE, s());
  async function sealed(maker: string, to: string, content: string): Promise<string> {
    const made = await createShare({ storage: s(), config }, person(maker), { name: 'SHARED_KEY', content, recipients: { people: [to], agents: true }, protection: 'sealed', retention: 'once' });
    if (!made.ok) throw new Error(`${made.code} ${made.message}`);
    return made.data.share.id;
  }
  const value = async (ghii: string, name: string) => { const r = await s().getSecret(ghii, name); return r ? decrypt(r.ciphertext, KEY) : null; };

  it('two agent pickups at once into one new name: one is stored, the other is 409 VAULT_NAME_TAKEN', async () => {
    const tag = randomUUID().slice(0, 6);
    const maker = `mkr${tag}`; const owner = `own${tag}`;
    await account(maker); const ghii = await account(owner);
    const [a, b] = [await sealed(maker, owner, 'value-a'), await sealed(maker, owner, 'value-b')];
    const deps = { storage: s(), config };
    const out = await Promise.all([
      pickupShare(deps, agent(owner), a, { to: 'vault', name: 'RACE_KEY' }),
      pickupShare(deps, agent(owner), b, { to: 'vault', name: 'RACE_KEY' }),
    ]);
    const stored = await value(ghii, 'RACE_KEY');
    expect({ ok: out.map(o => o.ok), stored }).toEqual({ ok: expect.arrayContaining([true, false]), stored: expect.any(String) });
  });

  it('an owner\'s key stored while an agent picks up into that name is not replaced by the agent', async () => {
    const tag = randomUUID().slice(0, 6);
    const maker = `mkr${tag}`; const owner = `own${tag}`;
    await account(maker); const ghii = await account(owner);
    const id = await sealed(maker, owner, 'value-from-the-share');
    // The owner's own write of OPENAI_KEY lands after the pickup's name check and before its write.
    let injected = false;
    const racing = new Proxy(s(), {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'getSecret') {
          return async (...args: unknown[]) => {
            const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            if (!injected && args[1] === 'OPENAI_KEY') {
              injected = true;
              await putOwnerSecret(target, config, ghii, 'OPENAI_KEY', 'the-owners-own-key', { host: 'api.openai.com' });
            }
            return r;
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    const r = await pickupShare({ storage: racing, config }, agent(owner), id, { to: 'vault', name: 'OPENAI_KEY' });
    expect(injected).toBe(true);
    expect({ ok: r.ok, stored: await value(ghii, 'OPENAI_KEY') }).toEqual({ ok: false, stored: 'the-owners-own-key' });
  });
});
