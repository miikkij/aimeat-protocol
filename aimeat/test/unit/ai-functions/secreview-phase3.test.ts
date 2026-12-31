/**
 * @file test/unit/ai-functions/secreview-phase3.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The security review of AI functions phase 3, findings 1 to 3, on real storage:
 *   a function in its owner's name takes only words its writer holds, at save and again at each run
 *   (finding 1); ctx.ai.fn for a caller outside the owner's side runs no body in the owner's name
 *   (finding 2); a caller picks no model on someone else's AI at level Open (finding 3).
 *   (Finding 4, a closed function's model and trace, is in e2e-ai-functions-share.ts 2c.)
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/secreview-phase3.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (security review of AI functions phase 3).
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
import { checkReferences } from '../../../src/services/ai-functions/internal/references.js';
import { payContextFor } from '../../../src/services/ai-functions/internal/pay.js';
import { buildExtensionFnCall } from '../../../src/services/ai-functions/ext-fn.js';
import { principalCaller } from '../../../src/services/caller-facts.js';

requirePostgresWhenAsked('ai-functions-secreview-phase3');

const SQLITE_PATH = `./test/.aifn-secreview3-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifnsec3-001';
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
const asOwner = (scopes: string[]) => ({ runAs: { allowed: ['owner'], default: 'owner', ownerScopes: scopes } });
const wfBody = { body: { kind: 'workflow', workflow: 'shout', version: 1, output_key: 'o.{run}' } };

/** A function record and its row, written as the store writes them, with no reference check. */
async function plant(storage: Storage, owner: string, def: AiFunctionDefinition, publishedBy?: string): Promise<AiFunctionRecord> {
  const ghii = `${owner}@${NODE}`;
  const now = new Date().toISOString();
  const rec: AiFunctionRecord = { spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ghii, current: def.version, versions: [{ version: def.version, def, publishedAt: now, publishedBy: publishedBy ?? ghii }], createdAt: now, updatedAt: now };
  await functionRecords(storage).put(ghii, def.name, rec);
  await upsertRow(storage, rowFor(owner, ghii, def, { visibility: 'private', status: 'active', now }));
  return rec;
}

const sessionOf = (principal: string, ownerGhii: string) => ({ principal, ownerGhii, payer: principalCaller(principal).payer, visitor: false, anonymous: false });
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'RAN'; } catch (err) { return err instanceof FunctionRunError ? err.code : String(err); } };

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const prov = () => provs.find(x => x.name === backend);

  it('finding 1: a writer gives a function in the owner\'s name only words it holds itself', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const owner = { ghii: `${alice}@${NODE}`, name: alice };
    const def = defOf({ name: 'asowner', version: '1.0.0', prompt: 'x', ...asOwner(['memory:read-as-owner', 'work:request']) });
    const agentHolds = (w: string) => w === 'work:request' || w === 'capability:write';
    const refused = await checkReferences(p.storage, owner, `claude#${owner.ghii}`, def, false, agentHolds);
    expect(refused).toMatchObject({ ok: false, code: 'SCOPE_DENIED' });
    expect(refused.ok === false && refused.message).toContain('memory:read-as-owner');
    // A writer whose words are not known gives none.
    expect(await checkReferences(p.storage, owner, owner.ghii, def, false)).toMatchObject({ ok: false, code: 'SCOPE_DENIED' });
    // The owner in person holds every word.
    expect(await checkReferences(p.storage, owner, owner.ghii, def, false, () => true)).toEqual({ ok: true });
  });

  it('finding 1: at a run, a version an agent wrote holds only what the agent holds now, and nothing once it is gone', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const ghii = `${alice}@${NODE}`;
    const rec = await plant(p.storage, alice, defOf({ name: 'wfowner', version: '1.0.0', ...wfBody, ...asOwner(['work:request']) }), `goneagent#${ghii}`);
    const own = sessionOf(ghii, ghii);
    expect(await codeOf(runAiFunction({ storage: p.storage, config }, { session: own, ai: { caller: 'owner' }, aiAllowed: true }, rec, { text: 'x' }))).toBe('SCOPE_DENIED');
    // The owner's own version passes the words check and stops at the engine, which this test does not start.
    const mine = await plant(p.storage, alice, defOf({ name: 'wfowner2', version: '1.0.0', ...wfBody, ...asOwner(['work:request']) }));
    expect(await codeOf(runAiFunction({ storage: p.storage, config }, { session: own, ai: { caller: 'owner' }, aiAllowed: true }, mine, { text: 'x' }))).toBe('WORKFLOW_ENGINE_OFF');
  });

  it('finding 2: ctx.ai.fn for a caller outside the owner\'s side runs no body in the owner\'s name', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const ghii = `${alice}@${NODE}`;
    await plant(p.storage, alice, defOf({ name: 'wfowner', version: '1.0.0', ...wfBody, ...asOwner(['work:request']) }));
    const build = buildExtensionFnCall({ storage: p.storage, config });
    const ref = `aifn:${alice}/wfowner`;
    const other = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: `bob@${NODE}`, kind: 'owner' } })(ref, { text: 'x' });
    expect(other).toMatchObject({ ok: false, code: 'BODY_RUNS_IN_OWNER_ACCOUNT' });
    const agent = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: `claude#${ghii}`, kind: 'agent' } })(ref, { text: 'x' });
    expect(agent).toMatchObject({ ok: false, code: 'WORKFLOW_ENGINE_OFF' });
  });
});

describe('finding 3: the model on someone else\'s AI', () => {
  const callerPay = { payer: `bob@${NODE}`, ai: { caller: 'owner' as const } };
  const rec = { ownerGhii: `alice@${NODE}` };
  const ownerPays = defOf({ name: 'open-owner', version: '1.0.0', prompt: 'x', payers: { allowed: ['owner', 'caller'], default: 'owner' } });
  const pick = (choice: Record<string, unknown>) => { try { payContextFor(ownerPays, 'aifn:alice/open-owner', rec, callerPay, choice, false); return 'OK'; } catch (err) { return (err as FunctionRunError).code; } };

  it('a caller picks no model on the owner\'s AI at level Open, and picks one on its own AI', () => {
    expect(pick({ model: 'expensive/model' })).toBe('MODEL_NOT_OFFERED');
    expect(pick({ model: 'expensive/model', payMyself: true })).toBe('OK');
    expect(pick({})).toBe('OK');
  });
});
