/**
 * @file test/unit/ai-functions/prover-phase2.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on AI functions phase 2, on real storage (SQLite, and PostgreSQL
 *   with DATABASE_URL):
 *   1. ctx.ai.fn started by a hosted app's grant runs no workflow body, as a direct call by that app
 *      does not (run.ts: never for an app grant; decision-an-ai-function-runs-as-the-caller-by-default-and-never-has-a).
 *   2. Deleting a function leaves no update plan record that names it (plan.ts aifn-plan.).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/prover-phase2.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import type { AimeatConfig } from '../../../src/config.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { checkDefinition, type AiFunctionDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { runAiFunction, FunctionRunError } from '../../../src/services/ai-functions/run.js';
import { buildExtensionFnCall } from '../../../src/services/ai-functions/ext-fn.js';
import { startUpdatePlans } from '../../../src/services/ai-functions/internal/plan.js';
import { deleteFunctionCapability } from '../../../src/services/ai-functions/ops.js';
import { serviceRecords } from '../../../src/services/service-records.js';
import { principalCaller } from '../../../src/services/caller-facts.js';

requirePostgresWhenAsked('ai-functions-prover-phase2');

const SQLITE_PATH = `./test/.aifn-prover2-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifnprov2-001';
const config = { nodeId: NODE, capabilityPublishing: 'self_only' } as unknown as AimeatConfig;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } } }
});

const IO = { input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } } };
const defOf = (raw: Record<string, unknown>): AiFunctionDefinition => {
  const r = checkDefinition({ title: 'T', summary: 'S', ...IO, ...raw });
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

async function plant(storage: Storage, owner: string, def: AiFunctionDefinition): Promise<AiFunctionRecord> {
  const ghii = `${owner}@${NODE}`;
  const now = new Date().toISOString();
  const rec: AiFunctionRecord = { spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ghii, current: def.version, versions: [{ version: def.version, def, publishedAt: now, publishedBy: ghii }], createdAt: now, updatedAt: now };
  await functionRecords(storage).put(ghii, def.name, rec);
  await upsertRow(storage, rowFor(owner, ghii, def, { visibility: 'private', status: 'active', now }));
  return rec;
}

const codeOf = async (p: Promise<unknown>) => { try { await p; return 'RAN'; } catch (err) { return err instanceof FunctionRunError ? err.code : String(err); } };

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const prov = () => provs.find(x => x.name === backend);

  it('a hosted app\'s grant that invokes an extension runs no workflow body through ctx.ai.fn', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 6)}`;
    const ghii = `${alice}@${NODE}`;
    const rec = await plant(p.storage, alice, defOf({ name: 'wfbody', version: '1.0.0', body: { kind: 'workflow', workflow: 'shout', version: 1, output_key: 'o.{run}' } }));
    // The direct call by the app grant (principal = the owner's GHII, AI caller app) is refused.
    const session = { principal: ghii, ownerGhii: ghii, payer: principalCaller(ghii).payer, visitor: false, anonymous: false };
    expect(await codeOf(runAiFunction({ storage: p.storage, config }, { session, ai: { caller: 'app', verifiedApp: `${alice}/tool.html` }, aiAllowed: true }, rec, { text: 'x' }))).toBe('BODY_RUNS_IN_OWNER_ACCOUNT');
    // The same app grant through an extension action: routes/extensions/actions.ts passes the grant's
    // caller as { gaii: <owner GHII>, kind: 'app' } (app-grants.ts issueAccessToken sub = owner GHII).
    const build = buildExtensionFnCall({ storage: p.storage, config });
    const viaExt = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: ghii, kind: 'app' } })(`aifn:${alice}/wfbody`, { text: 'x' });
    expect(viaExt).toMatchObject({ ok: false, code: 'BODY_RUNS_IN_OWNER_ACCOUNT' });
  });

  it('deleting a function leaves no update plan record that names it', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 6)}`;
    const ghii = `${alice}@${NODE}`;
    await plant(p.storage, alice, defOf({ name: 'inner', version: '1.1.0', prompt: 'x' }));
    await plant(p.storage, alice, defOf({ name: 'outer', version: '1.0.0', body: { kind: 'extension', extension: 'tools', action: 'go' }, calls: [{ function: `aifn:${alice}/inner`, version: '1.0.0' }] }));
    // aiAllowed false: the plan is written (needs-ai-use) and no model call is made.
    const started = await startUpdatePlans({ storage: p.storage, config }, { principal: ghii, ownerGhii: ghii, aiAllowed: false }, `aifn:${alice}/inner`, '1.1.0');
    expect(started.map(s => s.status)).toEqual(['needs-ai-use']);
    const writer = { gaii: ghii, isOperator: false };
    for (const name of ['outer', 'inner']) {
      const cap = await p.storage.getCapability(`aifn:${alice}/${name}`);
      expect(cap).toBeTruthy();
      expect(await deleteFunctionCapability({ storage: p.storage, config }, writer, cap!)).toMatchObject({ ok: true });
    }
    expect(await functionRecords(p.storage).list(ghii)).toEqual([]);
    const left = await serviceRecords<{ function: string; dependency: string }>(p.storage, 'aifn-plan.').list(ghii);
    expect(left.map(r => `${r.value.function} <- ${r.value.dependency}`)).toEqual([]);
  });
});
