/**
 * @file src/services/ai-functions/ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI function operations every door shares: create, publish a new version, change
 *   the row's visibility or status, remove, read the detail, and invoke. The capability doors
 *   (POST/PUT/DELETE /v1/capabilities, aimeat_capabilities_create/_update/_delete/_get/_invoke and
 *   their connector and CLI twins) reach these through services/capabilities/record.ts and
 *   services/capabilities/invoke.ts, so there is one implementation whatever the interface.
 *
 *   WHO OWNS A FUNCTION. The account: a function an agent writes belongs to the agent's owner, its
 *   record is in the owner's service namespace and its row's ownerGhii is the owner's GHII. Only the
 *   owner's side (the owner and the owner's agents) and the operator change or remove it.
 *
 *   WHO SEES THE PROMPT. The owner's side always. Anyone the row is open to, when the function is at
 *   the level Open, which is the only level phase 1 takes (decision-ai-functions-three-openness-levels-...).
 * @structure FunctionCapabilityInput · createFunctionCapability · updateFunctionCapability ·
 *   deleteFunctionCapability · functionDetailFor · loadFunctionForRow
 * @version-history
 *   v1.1.0 — 2026-12-12 — Phase 2: a create and an update check what the definition names (references.ts), a
 *     publish starts the update plans of the functions that lock this one (plan.ts), and the detail carries the
 *     calls, limits, dependencies both ways, the update plans and the prompt export. loadFunctionForRow is in store.ts.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { isValidGHII, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { checkDefinition, functionRef, parseFunctionRef, type AiFunctionDefinition, type AiFunctionRecord } from './definition.js';
import { createFunctionRecord, FunctionRecordRefusal, loadFunctionForRow, publishFunctionVersion, readFunction, removeFunction, rowFor, upsertRow } from './store.js';
import { isCapabilityOwnersSide } from '../capabilities/reach.js';
import { logger } from '../../utils/logger.js';
import { checkReferences, dependentsOf } from './references.js';
import { plansFor, removePlansNaming, startUpdatePlans } from './plan.js';
import { removeQuotaOf } from './quota.js';
import { promptTextOf } from './run.js';
import { withDefaults } from './definition.js';
type Refusal = { ok: false; status: number; code: string; message: string };
type Result<T> = { ok: true; value: T } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

interface Deps { storage: Storage; config: AimeatConfig }
/** `aiAllowed`: the writer may make model calls (the owner in person, or ai:use), which an update plan's tests do. */
interface Writer { gaii: string; isOperator: boolean; aiAllowed?: boolean; holds?: (word: string) => boolean }

/** The capability fields a create carries beside `function`. */
export interface FunctionCapabilityInput {
  function: unknown;
  name?: unknown;
  summary?: unknown;
  visibility?: CapabilityRecord['visibility'];
  tags?: unknown;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

/** The account a writer acts for on this node, or a refusal for a principal of another node. */
function accountOf(config: AimeatConfig, principal: string): Result<{ ownerGhii: string; ownerName: string }> {
  const owner = ownerGhiiOf(principal);
  const ownerGhii = owner.includes('@') ? owner : `${owner}@${config.nodeId}`;
  const ownerName = localAccountOf(ownerGhii);
  if (!isValidGHII(ownerGhii) || !ownerName || !ownerGhii.endsWith(`@${config.nodeId}`)) {
    return refuse(403, 'FUNCTION_OWNER_NOT_LOCAL', 'An AI function belongs to an account of this node.');
  }
  return { ok: true, value: { ownerGhii, ownerName } };
}

/** Create a function: its record at the first version, then its row. `status` is the one the moderation rule decided. */
export async function createFunctionCapability(
  deps: Deps, writer: Writer, input: FunctionCapabilityInput, status: CapabilityRecord['status'],
): Promise<Result<CapabilityRecord>> {
  const account = accountOf(deps.config, writer.gaii);
  if (!account.ok) return account;
  const checked = checkDefinition(input.function, {
    name: input.name, summary: input.summary, inputSchema: input.inputSchema, outputSchema: input.outputSchema, tags: input.tags,
  });
  if (!checked.ok) return checked;
  const def = checked.value;
  const { ownerGhii, ownerName } = account.value;
  const refs = await checkReferences(deps.storage, { ghii: ownerGhii, name: ownerName }, writer.gaii, def, writer.isOperator, writer.holds);
  if (!refs.ok) return refs;
  const id = functionRef(ownerName, def.name);
  const exists = (current: string) => refuse(409, 'FUNCTION_EXISTS', `${id} exists at version ${current}. Publish a new version with aimeat_capabilities_update { id, function }.`);
  const existing = await readFunction(deps.storage, ownerGhii, def.name);
  if (existing) return exists(existing.current);
  if (await deps.storage.getCapability(id)) return refuse(409, 'CAPABILITY_EXISTS', `Capability '${id}' already exists`);
  // The record first, and only when the name has none: of two creates at the same moment one wins,
  // and the other is answered 409 here rather than overwriting the winner's definition.
  const created = await createFunctionRecord(deps.storage, ownerGhii, def, writer.gaii);
  if (!created) return exists((await readFunction(deps.storage, ownerGhii, def.name))?.current ?? '?');
  const row = rowFor(ownerName, ownerGhii, def, { visibility: input.visibility ?? 'private', status, now: new Date().toISOString() });
  try {
    return { ok: true, value: await deps.storage.createCapability(row) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes('UNIQUE') && !message.includes('duplicate')) throw err;
    // A row with this id arrived between the check and the insert: the record this call made goes,
    // so no record is left without its row, and the answer is the generic create's.
    await removeFunction(deps.storage, ownerGhii, def.name);
    return refuse(409, 'CAPABILITY_EXISTS', `Capability '${id}' already exists`);
  }
}

/** The owner's side of the function behind a row, or the operator. */
function mayChange(cap: CapabilityRecord, writer: Writer): boolean {
  return writer.isOperator || isCapabilityOwnersSide(cap, writer.gaii);
}


/**
 * Change a function row. `function` publishes a new version, which must be newer than the current
 * one and keep the function's name; visibility, status, deprecationMessage and replacedBy change the
 * row alone. Every other key is dropped, as the capability update drops a key it does not take: the
 * schemas, the source and the usage follow the version and are never set by hand.
 */
export async function updateFunctionCapability(
  deps: Deps, writer: Writer, cap: CapabilityRecord, patch: Record<string, unknown>,
  decideStatus: (visibility: string | undefined, requested: CapabilityRecord['status']) => CapabilityRecord['status'],
): Promise<Result<CapabilityRecord>> {
  if (!mayChange(cap, writer)) return refuse(403, 'FORBIDDEN', 'Not the owner');
  const rec = await loadFunctionForRow(deps.storage, cap);
  if (!rec) return refuse(404, 'NOT_FOUND', 'The function behind this capability is gone.');
  const ownerName = parseFunctionRef(cap.source.ref)!.ownerName;
  const visibility = (patch.visibility ?? cap.visibility) as CapabilityRecord['visibility'];
  const requested = (typeof patch.status === 'string' ? patch.status : cap.status) as CapabilityRecord['status'];
  const status = decideStatus(visibility, requested);
  const now = new Date().toISOString();

  if (patch.function !== undefined) {
    const checked = checkDefinition(patch.function, { name: rec.name });
    if (!checked.ok) return checked;
    const def = checked.value;
    if (def.name !== rec.name) return refuse(400, 'INVALID_INPUT', `function.name is ${rec.name}: a new version keeps the function's name.`);
    const refs = await checkReferences(deps.storage, { ghii: rec.ownerGhii, name: ownerName }, writer.gaii, def, writer.isOperator, writer.holds);
    if (!refs.ok) return refs;
    // The newer-version check runs on the record the write reads (store.ts publishFunctionVersion).
    let published: AiFunctionRecord;
    try {
      published = await publishFunctionVersion(deps.storage, rec.ownerGhii, def, writer.gaii);
    } catch (err) {
      if (err instanceof FunctionRecordRefusal) return refuse(err.status, err.code, err.message);
      throw err;
    }
    // The row follows the record's current version, which is this one unless a newer publish won.
    const currentDef = published.versions.find(v => v.version === published.current)?.def ?? def;
    const row = rowFor(ownerName, rec.ownerGhii, currentDef, { visibility, status, now, createdAt: cap.createdAt });
    const written = await upsertRow(deps.storage, row);
    // The functions of this account that lock this one are tested with the new version (plan.ts).
    if (published.current === def.version) {
      await startUpdatePlans(deps, { principal: writer.gaii, ownerGhii: rec.ownerGhii, aiAllowed: writer.aiAllowed === true }, functionRef(ownerName, rec.name), def.version)
        .catch(err => logger.warn('ai-function: the update plans did not start', { function: rec.name, error: String(err) }));
    }
    return { ok: true, value: await patchLifecycle(deps.storage, written, patch) };
  }
  const updated = await deps.storage.updateCapability(cap.id, { visibility, status, updatedAt: now });
  return { ok: true, value: await patchLifecycle(deps.storage, updated ?? cap, patch) };
}

async function patchLifecycle(storage: Storage, cap: CapabilityRecord, patch: Record<string, unknown>): Promise<CapabilityRecord> {
  const lifecycle: Partial<CapabilityRecord> = {};
  if (typeof patch.deprecationMessage === 'string' || patch.deprecationMessage === null) lifecycle.deprecationMessage = patch.deprecationMessage as string | null;
  if (typeof patch.replacedBy === 'string' || patch.replacedBy === null) lifecycle.replacedBy = patch.replacedBy as string | null;
  if (Object.keys(lifecycle).length === 0) return cap;
  return (await storage.updateCapability(cap.id, lifecycle)) ?? cap;
}

/** Remove a function: its record, then its row. */
export async function deleteFunctionCapability(deps: Deps, writer: Writer, cap: CapabilityRecord): Promise<Result<true>> {
  if (!mayChange(cap, writer)) return refuse(403, 'FORBIDDEN', 'Not the owner');
  const parsed = parseFunctionRef(cap.source.ref);
  if (parsed) {
    await removeFunction(deps.storage, cap.ownerGhii, parsed.name);
    // Its update plans and the plans that named it as a dependency go with it (change-prover phase 2).
    // The callers' cached results end with their own TTL (cache.ts).
    await removePlansNaming(deps.storage, cap.ownerGhii, parsed.name, cap.source.ref);
    // Its quota records, so a function made again under the name starts with no runs counted (change-prover phase 3).
    await removeQuotaOf(deps.storage, cap.ownerGhii, parsed.name);
  }
  await deps.storage.deleteCapability(cap.id);
  return { ok: true, value: true };
}

/**
 * What a reader is shown of the function behind a row it may already read: the kept versions, and
 * the current definition with its prompt when the reader is on the owner's side or the function is
 * Open. Null when the row is not a function's.
 */
export async function functionDetailFor(storage: Storage, cap: CapabilityRecord, ownersSide: boolean): Promise<Record<string, unknown> | null> {
  const rec = await loadFunctionForRow(storage, cap);
  if (!rec) return null;
  const current = rec.versions.find(v => v.version === rec.current);
  const def = current ? withDefaults(current.def) : undefined;
  // Spec section 12: the prompt shows at Open and Adjustable, never at Closed; only Open may be
  // exported and run elsewhere. The owner's side sees everything. At Closed the model, the calls and
  // who it is shared with stay the owner's; the floor (section 13) shows to everyone who sees the card.
  const level = def?.openness.level ?? 'open';
  const showsPrompt = ownersSide || level !== 'closed';
  const closedToReader = !ownersSide && level === 'closed';
  const prompt = def && (ownersSide || level === 'open') ? promptTextOf(def) : null;
  return {
    id: cap.id,
    current: rec.current,
    versions: rec.versions.map(v => ({ version: v.version, published_at: v.publishedAt })),
    ...(def ? {
      definition: {
        name: def.name, title: def.title, summary: def.summary, version: def.version,
        ...(def.situation ? { situation: def.situation } : {}), ...(def.license ? { license: def.license } : {}),
        input: def.input, output: def.output, cache: def.cache, openness: def.openness, tags: def.tags, limits: def.limits,
        ai: closedToReader ? {} : def.ai,
        ...(closedToReader ? {} : { calls: def.calls }),
        body: showsPrompt ? def.body : { kind: def.body.kind },
        payers: def.payers, runAs: def.runAs,
        ...(def.quota ? { quota: def.quota } : {}),
        ...(def.floor ? { floor: { ...def.floor, madeByAi: true } } : {}),
        ...(ownersSide ? { visibility: def.visibility } : {}),
      },
      // Both directions of the lock (spec section 17): what this version calls, and, on the owner's
      // side, which of the account's functions call this one. A closed function keeps its calls.
      dependencies: {
        calls: closedToReader ? [] : def.calls,
        ...(ownersSide ? { called_by: (await dependentsOf(storage, rec.ownerGhii, cap.id)).map(r => ({ id: functionRef(localAccountOf(r.ownerGhii) ?? r.ownerGhii, r.name), version: r.current })) } : {}),
      },
    } : {}),
    ...(ownersSide ? { update_plans: await plansFor(storage, rec.ownerGhii, rec.name) } : {}),
    // For a person whose AI cannot reach MCP: the prompt to paste into their own chat, and the way back
    // (aimeat_capabilities_invoke with check_output checks what they bring against the output schema).
    ...(def && prompt ? { prompt_export: { text: exportText(def, prompt), check: `aimeat_capabilities_invoke { id: '${cap.id}', check_output: <the answer> }` } } : {}),
  };
}

/** The ready prompt of a prompt function: its instructions, a place for the input, and what to bring back. */
function exportText(def: AiFunctionDefinition, prompt: string): string {
  return [
    prompt,
    '',
    'The input of this run, as JSON. Replace the placeholder with an object that matches this JSON Schema:',
    JSON.stringify(def.input),
    '```json',
    '{ "replace": "with the input" }',
    '```',
    '',
    'Answer with the one JSON object only, then copy it back to where this prompt came from: the node checks it against the output schema.',
  ].join('\n');
}
