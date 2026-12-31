/**
 * @file test/unit/ai-functions/prover-phase3.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on AI functions phase 3, on real storage (SQLite in memory, and
 *   PostgreSQL with DATABASE_URL):
 *   1. A grant names a person by `name@node`; an erased name is released for reuse (decision
 *      2026-08-10, services/account/instance.ts, services/owner/internal/name-bound-grants-erasure.ts). The next
 *      holder of the name does not reach the function through the erased person's grant.
 *   2. Deleting a function leaves no quota record of it (aifn-quota.<name>.<period>), so a function
 *      made again under the same name starts with no runs counted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/prover-phase3.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import type { AimeatConfig } from '../../../src/config.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { checkDefinition, type AiFunctionDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { reachableFunction } from '../../../src/services/ai-functions/job.js';
import { FunctionRunError } from '../../../src/services/ai-functions/run.js';
import { deleteFunctionCapability } from '../../../src/services/ai-functions/ops.js';
import { takeQuotaTurn } from '../../../src/services/ai-functions/internal/quota.js';
import { serviceRecords } from '../../../src/services/service-records.js';
import { eraseOwner } from '../../../src/services/owner/erasure.js';

requirePostgresWhenAsked('ai-functions-prover-phase3');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
const NODE = `aifnprov3-${randomUUID().slice(0, 8)}`;
const config = { nodeId: NODE, capabilityPublishing: 'self_only' } as unknown as AimeatConfig;
const OLD = '2026-01-01T00:00:00.000Z';

beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const IO = { input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } } };
const defOf = (raw: Record<string, unknown>): AiFunctionDefinition => {
  const r = checkDefinition({ title: 'T', summary: 'S', ...IO, ...raw });
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

async function account(s: Storage, name: string, createdAt: string): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt });
}

async function plant(storage: Storage, owner: string, def: AiFunctionDefinition, at = new Date().toISOString()): Promise<AiFunctionRecord> {
  const ghii = `${owner}@${NODE}`;
  const rec: AiFunctionRecord = { spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ghii, current: def.version, versions: [{ version: def.version, def, publishedAt: at, publishedBy: ghii }], createdAt: at, updatedAt: at };
  await functionRecords(storage).put(ghii, def.name, rec);
  await upsertRow(storage, rowFor(owner, ghii, def, { visibility: 'private', status: 'active', now: at }));
  return rec;
}

const codeOf = async (p: Promise<unknown>) => { try { await p; return 'REACHED'; } catch (err) { return err instanceof FunctionRunError ? err.code : String(err); } };
const ownerPays = { payers: { allowed: ['owner'], default: 'owner' } };

describe.each(names)('%s', provider => {
  const tag = () => randomUUID().slice(0, 8);

  it('a grant to an erased person does not pass to the next holder of the name', async () => {
    const s = providers.get(provider)!;
    const alice = `alice${tag()}`, bob = `bob${tag()}`;
    await account(s, alice, OLD); await account(s, bob, OLD);
    await plant(s, alice, defOf({ name: 'granted', version: '1.0.0', prompt: 'x', ...ownerPays, visibility: { grants: [`${bob}@${NODE}`] } }), OLD);
    const ref = `aifn:${alice}/granted`;
    expect(await codeOf(reachableFunction(s, `${bob}@${NODE}`, ref))).toBe('REACHED');

    await eraseOwner(s, NODE, bob, config);
    await account(s, bob, new Date().toISOString());
    // The new bob is another person: alice granted her function (on her AI) to the erased one.
    expect(await codeOf(reachableFunction(s, `${bob}@${NODE}`, ref))).toBe('NOT_FOUND');
  });

  it('deleting a function leaves no quota record of it', async () => {
    const s = providers.get(provider)!;
    const alice = `alice${tag()}`;
    const ghii = `${alice}@${NODE}`;
    await account(s, alice, OLD);
    const quota = { perCaller: 2, period: 'day' as const, overflow: 'refuse' as const };
    const def = defOf({ name: 'quoted', version: '1.0.0', prompt: 'x', ...ownerPays, quota });
    await plant(s, alice, def);
    const bob = `bob${tag()}@${NODE}`;
    expect((await takeQuotaTurn(s, ghii, 'quoted', quota, bob)).ok).toBe(true);
    expect((await takeQuotaTurn(s, ghii, 'quoted', quota, bob)).ok).toBe(true);
    const cap = await s.getCapability(`aifn:${alice}/quoted`);
    expect(await deleteFunctionCapability({ storage: s, config }, { gaii: ghii, isOperator: false }, cap!)).toMatchObject({ ok: true });
    const left = await serviceRecords<{ counts: Record<string, number> }>(s, 'aifn-quota.').list(ghii);
    expect.soft(left.map(r => `${r.key} ${JSON.stringify(r.value.counts)}`)).toEqual([]);
    // A new function under the same name: bob has made no run of it.
    await plant(s, alice, def);
    expect.soft((await takeQuotaTurn(s, ghii, 'quoted', quota, bob)).ok).toBe(true);
  });
});
