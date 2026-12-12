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
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { isValidGHII, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { checkDefinition, compareSemver, functionRef, parseFunctionRef, type AiFunctionRecord } from './definition.js';
import { readFunction, removeFunction, rowFor, upsertRow, writeFunctionVersion } from './store.js';
import { isCapabilityOwnersSide } from '../capabilities/reach.js';

type Refusal = { ok: false; status: number; code: string; message: string };
type Result<T> = { ok: true; value: T } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

interface Deps { storage: Storage; config: AimeatConfig }
interface Writer { gaii: string; isOperator: boolean }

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
  const existing = await readFunction(deps.storage, ownerGhii, def.name);
  if (existing) {
    return refuse(409, 'FUNCTION_EXISTS', `${functionRef(ownerName, def.name)} exists at version ${existing.current}. Publish a new version with aimeat_capabilities_update { id, function }.`);
  }
  if (await deps.storage.getCapability(functionRef(ownerName, def.name))) {
    return refuse(409, 'CAPABILITY_EXISTS', `Capability '${functionRef(ownerName, def.name)}' already exists`);
  }
  await writeFunctionVersion(deps.storage, ownerGhii, def, writer.gaii, null);
  const now = new Date().toISOString();
  const row = rowFor(ownerName, ownerGhii, def, { visibility: input.visibility ?? 'private', status, now });
  return { ok: true, value: await deps.storage.createCapability(row) };
}

/** The owner's side of the function behind a row, or the operator. */
function mayChange(cap: CapabilityRecord, writer: Writer): boolean {
  return writer.isOperator || isCapabilityOwnersSide(cap, writer.gaii);
}

/** The record behind a function row, or null when the row is not a function's or the record is gone. */
export async function loadFunctionForRow(storage: Storage, cap: CapabilityRecord): Promise<AiFunctionRecord | null> {
  if (cap.source.type !== 'ai-function') return null;
  const parsed = parseFunctionRef(cap.source.ref);
  if (!parsed) return null;
  return readFunction(storage, cap.ownerGhii, parsed.name);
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
    if (compareSemver(def.version, rec.current) <= 0) {
      return refuse(409, 'VERSION_NOT_NEWER', `function.version ${def.version} is not newer than the current ${rec.current}.`);
    }
    await writeFunctionVersion(deps.storage, rec.ownerGhii, def, writer.gaii, rec);
    const row = rowFor(ownerName, rec.ownerGhii, def, { visibility, status, now, createdAt: cap.createdAt });
    const written = await upsertRow(deps.storage, row);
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
  if (parsed) await removeFunction(deps.storage, cap.ownerGhii, parsed.name);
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
  const showsPrompt = ownersSide || current?.def.openness.level === 'open';
  const def = current?.def;
  return {
    id: cap.id,
    current: rec.current,
    versions: rec.versions.map(v => ({ version: v.version, published_at: v.publishedAt })),
    ...(def ? {
      definition: {
        name: def.name, title: def.title, summary: def.summary, version: def.version,
        ...(def.situation ? { situation: def.situation } : {}), ...(def.license ? { license: def.license } : {}),
        input: def.input, output: def.output, ai: def.ai, cache: def.cache, openness: def.openness, tags: def.tags,
        ...(showsPrompt ? { body: def.body } : {}),
      },
    } : {}),
  };
}
