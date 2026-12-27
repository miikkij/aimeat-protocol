/**
 * @file test/unit/ai-functions/function-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small node for the AI function tests: SQLite in memory, the workflow engine, accounts,
 *   agents and app grants, and a function planted as the store writes it. The model is the test's own
 *   mock of ai/completion.ts, so nothing here asks one.
 * @structure NODE · functionNode() · defOf(raw) · sessionOf(principal) · refusalOf(promise)
 * @usage const n = functionNode(); await n.account('alice'); await n.plant('alice', defOf({ ... }));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import { SqliteStorage } from '../../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../../src/config.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { checkDefinition, functionRef, type AiFunctionDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { FunctionRunError } from '../../../src/services/ai-functions/run.js';
import { WorkflowEngine } from '../../../src/services/workflow/engine.js';
import { saveWorkflow } from '../../../src/services/workflow/store.js';
import { provideNodeService } from '../../../src/services/node/context.js';
import { ownerGhiiOf } from '../../../src/utils/gaii.js';
import { principalCaller } from '../../../src/services/caller-facts.js';

export const NODE = 'aimeat-unit-aifn-001';
export const BASE = 'https://node.example.test';

const IO = { input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } } };

export function defOf(raw: Record<string, unknown>): AiFunctionDefinition {
  const r = checkDefinition({ title: 'T', summary: 'S', version: '1.0.0', ...IO, ...raw });
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

/** The session of a principal on its own account. */
export const sessionOf = (principal: string) => ({ principal, ownerGhii: ownerGhiiOf(principal), payer: principalCaller(principal).payer, visitor: false, anonymous: false });

/** The code, message and details of a refusal, or 'RAN'. */
export async function refusalOf(p: Promise<unknown>): Promise<{ code: string; message: string; details?: Record<string, unknown> }> {
  try { await p; } catch (err) {
    if (err instanceof FunctionRunError) return { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) };
    return { code: String((err as { code?: unknown }).code ?? err), message: String((err as Error).message) };
  }
  return { code: 'RAN', message: '' };
}

export function functionNode() {
  const storage = new SqliteStorage(':memory:');
  const config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: BASE, capabilityPublishing: 'open', capabilityWebhooks: 'disabled', capabilityWebhookDomainAllowlist: [],
  } as AimeatConfig;
  const engine = new WorkflowEngine(config, storage);
  provideNodeService('workflow', engine);
  return {
    storage, config, engine,
    async account(name: string): Promise<string> {
      const at = new Date(Date.now() - 60_000).toISOString();
      await storage.createOwner({ name, publicKey: `pk-${name}`, createdAt: at, roles: ['owner'] } as never);
      return `${name}@${NODE}`;
    },
    async agent(name: string, owner: string, scopes: string[]): Promise<string> {
      const at = new Date().toISOString();
      const gaii = `${name}#${owner}@${NODE}`;
      await storage.createAgent({
        name, owner, gaii, publicKey: `pk-${gaii}`, trustScore: 50, morselBalance: 0,
        capabilities: [], defaultScopes: scopes, createdAt: at, lastSeen: at, registeredBy: owner,
      } as never);
      return gaii;
    },
    async appGrant(app: string, owner: string, scopes: string[]): Promise<string> {
      const at = new Date().toISOString();
      const grantId = `appgrant-${owner}-${app.replace(/\W/g, '')}`;
      await storage.createAppGrant({
        grantId, app, appName: app, appOrigin: 'https://app.example.test', owner, gaii: `${owner}@${NODE}`, scopes,
        createdAt: at, lastUsedAt: at, revoked: false,
      } as never);
      return grantId;
    },
    /** A function record and its row, written as the store writes them, with no reference check. */
    async plant(owner: string, def: AiFunctionDefinition, opts: { publishedBy?: string; visibility?: 'private' | 'owner' | 'public' } = {}): Promise<AiFunctionRecord> {
      const ghii = `${owner}@${NODE}`;
      const now = new Date().toISOString();
      const before = await functionRecords(storage).get(ghii, def.name).catch(() => null) as AiFunctionRecord | null;
      const rec: AiFunctionRecord = {
        spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ghii, current: def.version,
        versions: [{ version: def.version, def, publishedAt: now, publishedBy: opts.publishedBy ?? ghii }, ...(before?.versions ?? [])],
        createdAt: before?.createdAt ?? now, updatedAt: now,
      };
      await functionRecords(storage).put(ghii, def.name, rec);
      await upsertRow(storage, rowFor(owner, ghii, def, { visibility: opts.visibility ?? 'private', status: 'active', now }));
      return rec;
    },
    ref: (owner: string, name: string): string => functionRef(owner, name),
    /** A stored workflow of `owner`, saved by the owner in person. */
    async workflow(owner: string, id: string, steps: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Promise<number> {
      const ghii = `${owner}@${NODE}`;
      const out = await saveWorkflow(storage, config, ghii, owner, id, {
        title: id, description: id, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: steps.map(s => ({ description: s.id, required_to_function: 'none', ...s })), ...extra,
      }, ghii, { roles: ['owner'], scopes: [] });
      if (!out.ok) throw new Error(JSON.stringify(out));
      return out.version!;
    },
    close(): void { provideNodeService('workflow', null); },
  };
}

export type FunctionNode = ReturnType<typeof functionNode>;
