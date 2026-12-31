/**
 * @file test/unit/ai-functions/change-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover findings for AI functions phase 1: two publishes of a new version
 *   at the same moment, two creates of the same name at the same moment, and the per-caller cache
 *   after a function is removed and created again with another prompt at the same version.
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/change-prover.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — Each owner has an account, as on a running node; no assertion changes.
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { standingAccount } from '../../helpers/standing-account.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import type { AimeatConfig } from '../../../src/config.js';

vi.mock('../../../src/services/ai/completion.js', () => ({
  completeForOwner: vi.fn(async (_s: unknown, _c: unknown, _g: unknown, opts: { systemPrompt: string }) => {
    const which = opts.systemPrompt.startsWith('PROMPT-B') ? 'B' : 'A';
    return { content: JSON.stringify({ made_by: which }), model: 'stub/model', usage: { costUsd: 0 } };
  }),
}));

import { createCapability, updateCapability, deleteCapability } from '../../../src/services/capabilities/record.js';
import { readFunction } from '../../../src/services/ai-functions-record/store.js';
import { runAiFunction } from '../../../src/services/ai-functions/run.js';
import type { CallerContext } from '../../../src/services/caller-context.js';
import type { AiCallerContext } from '../../../src/services/ai/caller-context.js';

requirePostgresWhenAsked('ai-functions-change-prover');

const SQLITE_PATH = `./test/.aifn-prover-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifnprover-001';
const config = { nodeId: NODE, capabilityPublishing: 'self_only', capabilityWebhooks: 'disabled', capabilityWebhookDomainAllowlist: [] } as unknown as AimeatConfig;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

const def = (name: string, version: string, prompt: string, ttl = 0) => ({
  name, version, title: `T ${name}`, summary: 'S', prompt,
  input: { type: 'object', properties: { q: { type: 'string' } } },
  output: { type: 'object', required: ['made_by'], properties: { made_by: { type: 'string' } } },
  ...(ttl ? { cache: { ttlSeconds: ttl } } : {}),
});

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const p = () => provs.find(x => x.name === backend);

  it('two publishes of a new version at the same moment keep both versions, or refuse one', async () => {
    const prov = p(); if (!prov) return;
    const owner = `alice${randomUUID().slice(0, 8)}`;
    await standingAccount(prov.storage, owner);
    const ghii = `${owner}@${NODE}`;
    const caller = { gaii: ghii, isOperator: false };
    const deps = { storage: prov.storage, config };
    const name = 'rate-offer';
    expect((await createCapability(deps, caller, { function: def(name, '1.0.0', 'PROMPT-A v1') })).ok).toBe(true);
    const id = `aifn:${owner}/${name}`;
    const [a, b] = await Promise.all([
      updateCapability(deps, caller, id, { function: def(name, '1.1.0', 'PROMPT-A v1.1') }),
      updateCapability(deps, caller, id, { function: def(name, '1.2.0', 'PROMPT-B v1.2') }),
    ]);
    const rec = await readFunction(prov.storage, ghii, name);
    const row = await prov.storage.getCapability(id);
    const kept = rec!.versions.map(v => v.version);
    const answeredOk = [a.ok ? '1.1.0' : null, b.ok ? '1.2.0' : null].filter((v): v is string => !!v);
    // Every version a publish answered ok for is kept in the record (store.ts writeFunctionVersion:
    // "two writers at the same moment never lose one another's version unseen").
    for (const v of answeredOk) expect(kept, `published ${v} answered ok`).toContain(v);
    // The row is the projection of the record's current version (store.ts header).
    expect(row!.source.version).toBe(rec!.current);
  });

  it('two creates of the same name at the same moment answer one 201 and one 409, and the record matches the row', async () => {
    const prov = p(); if (!prov) return;
    const owner = `bob${randomUUID().slice(0, 8)}`;
    await standingAccount(prov.storage, owner);
    const ghii = `${owner}@${NODE}`;
    const caller = { gaii: ghii, isOperator: false };
    const deps = { storage: prov.storage, config };
    const name = 'twin';
    const settled = await Promise.allSettled([
      createCapability(deps, caller, { function: { ...def(name, '1.0.0', 'PROMPT-A'), title: 'Title A' } }),
      createCapability(deps, caller, { function: { ...def(name, '1.0.0', 'PROMPT-B'), title: 'Title B' } }),
    ]);
    const shapes = settled.map(s => s.status === 'fulfilled'
      ? (s.value.ok ? 'ok' : `${s.value.status} ${s.value.code}`)
      : `threw ${String((s.reason as Error)?.message).slice(0, 80)}`);
    const rec = await readFunction(prov.storage, ghii, name);
    const row = await prov.storage.getCapability(`aifn:${owner}/${name}`);
    // The row is the projection of the record's current version (store.ts header).
    expect(rec!.versions[0].def.title, 'the record holds the definition the row lists').toBe(row!.name);
    // The sequential path answers 409 FUNCTION_EXISTS for the second create (ops.ts createFunctionCapability).
    expect([...shapes].sort()).toEqual(['409 FUNCTION_EXISTS', 'ok']);
  });

  it('a cached result is not answered after the function was removed and made again with another prompt', async () => {
    const prov = p(); if (!prov) return;
    const owner = `carol${randomUUID().slice(0, 8)}`;
    await standingAccount(prov.storage, owner);
    const ghii = `${owner}@${NODE}`;
    const caller = { gaii: ghii, isOperator: false };
    const deps = { storage: prov.storage, config };
    const name = 'cached';
    const id = `aifn:${owner}/${name}`;
    const session = { principal: ghii, ownerGhii: ghii, visitor: false, anonymous: false, payer: { payer: ghii } } as unknown as CallerContext;
    const fc = { session, ai: {} as AiCallerContext, aiAllowed: true };

    expect((await createCapability(deps, caller, { function: def(name, '1.0.0', 'PROMPT-A first', 3600) })).ok).toBe(true);
    const first = await runAiFunction(deps, fc, (await readFunction(prov.storage, ghii, name))!, { q: 'x' });
    expect(first.output).toEqual({ made_by: 'A' });

    expect((await deleteCapability(deps, caller, id)).ok).toBe(true);
    expect((await createCapability(deps, caller, { function: def(name, '1.0.0', 'PROMPT-B second', 3600) })).ok).toBe(true);
    const second = await runAiFunction(deps, fc, (await readFunction(prov.storage, ghii, name))!, { q: 'x' });
    // decision-ai-functions-a-per-caller-cache-with-a-ttl-...: the cache is "emptied on a new version, model or prompt".
    expect({ cached: second.cached, output: second.output }).toEqual({ cached: false, output: { made_by: 'B' } });
  });
});
