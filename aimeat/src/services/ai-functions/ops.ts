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
 *   WHO SEES THE PROMPT. The owner's side always. Anyone the row is open to, when the function is Open or
 *   Adjustable (decision-ai-functions-three-openness-levels-...), except that a sold function shows its
 *   instructions to a buyer with a contract only.
 * @structure FunctionCapabilityInput · createFunctionCapability · updateFunctionCapability ·
 *   deleteFunctionCapability · functionDetailFor · loadFunctionForRow
 * @version-history
 *   2026-12-29 — An account of a node whose id is one word saves its functions too (security review portion 90).
 *   v1.6.1 — 2026-12-25 — The owner's side reads the words a version kept at an update (`kept_words`).
 *   2026-12-25 — A function's record and its row are written only while the account they belong to stands,
 *     410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   v1.6.0 — 2026-12-22 — A sold function's instructions show to a buyer with a contract, not to every reader
 *     of its card; the card says who really pays (paid_by) (security review portion 33, F-05e40bc1fa, F-be45e47a3d).
 *   v1.5.0 — 2026-12-13 — A removed sold function's contracts end with it (endSoldContracts); `sale` shows in the detail view.
 *   v1.4.0 — 2026-12-13 — Phase 5: a sold function's exchange listing is made again after it is made, changed, shown, hidden or removed (relist).
 *   v1.3.0 — 2026-12-12 — Phase 4: a breaking version needs a new major, a high-risk purpose is marked before sharing, the card shows the
 *     declared map and, to the owner, the computed one with its findings; a delete takes the trace.
 *   v1.2.0 — 2026-12-12 — Phase 3: the contract, the reach and the payer's detail; a delete takes the quota records (change-prover).
 *   v1.1.0 — 2026-12-12 — Phase 2: a create and an update check what the definition names (references.ts), a
 *     publish starts the update plans of the functions that lock this one (plan.ts), and the detail carries the
 *     calls, limits, dependencies both ways, the update plans and the prompt export. loadFunctionForRow is in store.ts.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { hasServiceNamespace } from '../../utils/service-namespace.js';
import { checkDefinition, functionRef, parseFunctionRef, type AiFunctionDefinition, type AiFunctionRecord } from '../ai-functions-record/definition.js';
import { createFunctionRecord, FunctionRecordRefusal, loadFunctionForRow, publishFunctionVersion, readFunction, removeFunction, rowFor, upsertRow } from '../ai-functions-record/store.js';
import { isCapabilityOwnersSide } from '../capabilities-record/reach.js';
import { logger } from '../../utils/logger.js';
import { accountsNow, type AccountsNow } from '../account/late-write.js';
import { checkReferences, dependentsOf } from './internal/references.js';
import { plansFor, removePlansNaming, startUpdatePlans } from './internal/plan.js';
import { removeQuotaOf } from './internal/quota.js';
import { payerOf } from '../ai-functions-record/contract.js';
import { functionFindings, sharingRefusal, versionRefusal } from '../ai-functions-record/compliance.js';
import { findingFacts, placesOf, readRuns, removeRunsOf } from './internal/trace.js';
import { promptTextOf } from './run.js';
import { withDefaults } from '../ai-functions-record/definition.js';
type Refusal = { ok: false; status: number; code: string; message: string };
type Result<T> = { ok: true; value: T } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** `accounts`: the function's account, read by a caller that did other work first (a package install). Absent: read when the call starts. */
interface Deps { storage: Storage; config: AimeatConfig; accounts?: AccountsNow }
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
  if (!hasServiceNamespace(ownerGhii) || !ownerName || !ownerGhii.endsWith(`@${config.nodeId}`)) {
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
  const accounts = deps.accounts ?? await accountsNow(deps.storage, account.value.ownerGhii);
  const checked = checkDefinition(input.function, {
    name: input.name, summary: input.summary, inputSchema: input.inputSchema, outputSchema: input.outputSchema, tags: input.tags,
  });
  if (!checked.ok) return checked;
  const def = checked.value;
  const { ownerGhii, ownerName } = account.value;
  const refs = await checkReferences(deps.storage, { ghii: ownerGhii, name: ownerName }, writer.gaii, def, writer.isOperator, writer.holds);
  if (!refs.ok) return refs;
  const highRisk = sharingRefusal(def, input.visibility ?? 'private');
  if (highRisk) return highRisk;
  const id = functionRef(ownerName, def.name);
  const exists = (current: string) => refuse(409, 'FUNCTION_EXISTS', `${id} exists at version ${current}. Publish a new version with aimeat_capabilities_update { id, function }.`);
  const existing = await readFunction(deps.storage, ownerGhii, def.name);
  if (existing) return exists(existing.current);
  if (await deps.storage.getCapability(id)) return refuse(409, 'CAPABILITY_EXISTS', `Capability '${id}' already exists`);
  // The record first, and only when the name has none: of two creates at the same moment one wins,
  // and the other is answered 409 here rather than overwriting the winner's definition.
  const created = await accounts.write(() => createFunctionRecord(deps.storage, ownerGhii, def, writer.gaii));
  if (!created) return exists((await readFunction(deps.storage, ownerGhii, def.name))?.current ?? '?');
  const row = rowFor(ownerName, ownerGhii, def, { visibility: input.visibility ?? 'private', status, now: new Date().toISOString() });
  try {
    const made = await accounts.write(() => deps.storage.createCapability(row));
    if (def.sale) await relist(deps, ownerGhii, def.name);
    return { ok: true, value: made };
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
  const accounts = deps.accounts ?? await accountsNow(deps.storage, cap.ownerGhii);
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
    const highRisk = sharingRefusal(def, visibility);
    if (highRisk) return highRisk;
    // A version that breaks its callers takes a new major number (compliance.ts versionRefusal).
    const prev = rec.versions.find(v => v.version === rec.current)?.def;
    const breaking = prev ? versionRefusal(prev, def) : null;
    if (breaking) return breaking;
    // The newer-version check runs on the record the write reads (store.ts publishFunctionVersion).
    let published: AiFunctionRecord;
    try {
      published = await accounts.write(() => publishFunctionVersion(deps.storage, rec.ownerGhii, def, writer.gaii));
    } catch (err) {
      if (err instanceof FunctionRecordRefusal) return refuse(err.status, err.code, err.message);
      throw err;
    }
    // The row follows the record's current version, which is this one unless a newer publish won.
    const currentDef = published.versions.find(v => v.version === published.current)?.def ?? def;
    const row = rowFor(ownerName, rec.ownerGhii, currentDef, { visibility, status, now, createdAt: cap.createdAt });
    const written = await accounts.write(() => upsertRow(deps.storage, row));
    // The functions of this account that lock this one are tested with the new version (plan.ts).
    if (published.current === def.version) {
      await startUpdatePlans(deps, { principal: writer.gaii, ownerGhii: rec.ownerGhii, aiAllowed: writer.aiAllowed === true }, functionRef(ownerName, rec.name), def.version)
        .catch(err => logger.warn('ai-function: the update plans did not start', { function: rec.name, error: String(err) }));
    }
    // Its exchange listing follows its price: a new price, the start of a sale, or its end (sale.ts).
    if (currentDef.sale || prev?.sale) await relist(deps, rec.ownerGhii, rec.name);
    return { ok: true, value: await patchLifecycle(deps.storage, written, patch) };
  }
  const current = rec.versions.find(v => v.version === rec.current)?.def;
  const highRisk = current ? sharingRefusal(withDefaults(current), visibility) : null;
  if (highRisk) return highRisk;
  const updated = await deps.storage.updateCapability(cap.id, { visibility, status, updatedAt: now });
  // A sold function is listed while everyone may find it, and delisted when it is hidden.
  if (current?.sale) await relist(deps, rec.ownerGhii, rec.name);
  return { ok: true, value: await patchLifecycle(deps.storage, updated ?? cap, patch) };
}

/** A sold function's exchange listing, made again from the function (services/exchange/internal/projection-ai-function.ts). */
async function relist(deps: Deps, ownerGhii: string, name: string): Promise<void> {
  const { reconcileAfterFunctionWrite } = await import('../exchange/projection.js');
  await reconcileAfterFunctionWrite(deps.storage, ownerGhii, name);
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
  const wasSold = parsed ? !!(await readFunction(deps.storage, cap.ownerGhii, parsed.name))?.versions.some(v => v.def.sale) : false;
  if (parsed) {
    await removeFunction(deps.storage, cap.ownerGhii, parsed.name);
    // Its update plans and the plans that named it as a dependency go with it (change-prover phase 2).
    // The callers' cached results end with their own TTL (cache.ts).
    await removePlansNaming(deps.storage, cap.ownerGhii, parsed.name, cap.source.ref);
    // Its quota records, so a function made again under the name starts with no runs counted (change-prover phase 3).
    await removeQuotaOf(deps.storage, cap.ownerGhii, parsed.name);
    // And its runs' trace (trace.ts).
    await removeRunsOf(deps.storage, cap.ownerGhii, parsed.name);
  }
  await deps.storage.deleteCapability(cap.id);
  // A removed sold function leaves no listing a buyer could still accept, and its contracts end with it.
  if (parsed && wasSold) {
    const { endSoldContracts } = await import('./internal/sale.js');
    await endSoldContracts(deps.storage, cap.ownerGhii, parsed.ownerName, parsed.name);
    await relist(deps, cap.ownerGhii, parsed.name);
  }
  return { ok: true, value: true };
}

/**
 * What a reader is shown of the function behind a row it may already read: the kept versions, and
 * the current definition with its prompt when the reader is on the owner's side or the function shows it.
 * `reader` is who reads (null for nobody signed in): the instructions of a sold function are what its
 * buyer pays for, so outside the owner's side only a holder of a contract reads them. Null when the row
 * is not a function's.
 */
export async function functionDetailFor(storage: Storage, cap: CapabilityRecord, ownersSide: boolean, reader: string | null): Promise<Record<string, unknown> | null> {
  const rec = await loadFunctionForRow(storage, cap);
  if (!rec) return null;
  const current = rec.versions.find(v => v.version === rec.current);
  const def = current ? withDefaults(current.def) : undefined;
  // Spec section 12: the prompt shows at Open and Adjustable, never at Closed; only Open may be
  // exported and run elsewhere. The owner's side sees everything. At Closed the model, the calls and
  // who it is shared with stay the owner's; the floor (section 13) shows to everyone who sees the card.
  const level = def?.openness.level ?? 'open';
  const forBuyers = !!def?.sale && !ownersSide && level !== 'closed' && !(reader && await (await import('./internal/sale.js')).holdsContract(storage, reader, localAccountOf(rec.ownerGhii) ?? rec.ownerGhii, rec.name));
  const showsPrompt = ownersSide || (level !== 'closed' && !forBuyers);
  const closedToReader = !ownersSide && level === 'closed';
  const prompt = def && (ownersSide || level === 'open') ? promptTextOf(def) : null;
  return {
    id: cap.id,
    current: rec.current,
    versions: rec.versions.map(v => ({
      version: v.version, published_at: v.publishedAt,
      // The words the version kept at an update, beside runAs.ownerScopes (caller-words-keep.ts): its owner's to read.
      ...(ownersSide && v.keptWords ? { kept_words: v.keptWords.map(k => k.word).sort() } : {}),
    })),
    ...(def ? {
      // Who really pays for a run (contract.ts payerOf), which the declared `payers` alone does not say.
      paid_by: payerOf(def),
      ...(forBuyers ? { instructions: 'Part of the purchase: the instructions show here to a buyer with a contract.' } : {}),
      definition: {
        name: def.name, title: def.title, summary: def.summary, version: def.version,
        ...(def.situation ? { situation: def.situation } : {}), ...(def.license ? { license: def.license } : {}),
        input: def.input, output: def.output, cache: def.cache, openness: def.openness, tags: def.tags, limits: def.limits,
        ai: closedToReader ? {} : def.ai,
        ...(closedToReader ? {} : { calls: def.calls }),
        body: showsPrompt ? def.body : { kind: def.body.kind },
        payers: def.payers, runAs: def.runAs,
        ...(def.quota ? { quota: def.quota } : {}),
        // A sold function's price per run shows to every reader of the card: a buyer reads it before accepting.
        ...(def.sale ? { sale: def.sale } : {}),
        ...(def.floor ? { floor: { ...def.floor, madeByAi: true } } : {}),
        ...(ownersSide ? { visibility: def.visibility } : {}),
        // What it says about its data and purpose shows to every reader of the card (phase 4).
        ...(def.dataMap ? { dataMap: def.dataMap } : {}), ...(def.aiAct ? { aiAct: def.aiAct } : {}),
        externalContent: def.externalContent,
      },
      // Both directions of the lock (spec section 17): what this version calls, and, on the owner's
      // side, which of the account's functions call this one. A closed function keeps its calls.
      dependencies: {
        calls: closedToReader ? [] : def.calls,
        ...(ownersSide ? { called_by: (await dependentsOf(storage, rec.ownerGhii, cap.id)).map(r => ({ id: functionRef(localAccountOf(r.ownerGhii) ?? r.ownerGhii, r.name), version: r.current })) } : {}),
      },
    } : {}),
    ...(ownersSide ? { update_plans: await plansFor(storage, rec.ownerGhii, rec.name) } : {}),
    // The computed half of the data map and the findings, from the runs' trace: the owner's (trace.ts).
    ...(ownersSide && def ? { data_map: await computedMap(storage, cap, rec, def) } : {}),
    // For a person whose AI cannot reach MCP: the prompt to paste into their own chat, and the way back
    // (aimeat_capabilities_invoke with check_output checks what they bring against the output schema).
    ...(def && prompt ? { prompt_export: { text: exportText(def, prompt), check: `aimeat_capabilities_invoke { id: '${cap.id}', check_output: <the answer> }` } } : {}),
  };
}

/**
 * What the runs of the last 30 days did, beside what the function says: the places its data went,
 * the providers and models, the field names sent, how many runs and what they cost, and the findings
 * (compliance.ts functionFindings). Never a caller's input or result.
 */
async function computedMap(storage: Storage, cap: CapabilityRecord, rec: AiFunctionRecord, def: AiFunctionDefinition): Promise<Record<string, unknown>> {
  const runs = await readRuns(storage, rec.ownerGhii, rec.name);
  const places = placesOf(runs);
  return {
    places: places.map(p => p.place),
    providers: [...new Set(runs.map(r => r.providerType).filter((p): p is string => !!p))],
    models: [...new Set(runs.map(r => r.model).filter((m): m is string => !!m))].slice(0, 20),
    fields_sent: [...new Set(runs.flatMap(r => r.fields))].slice(0, 50),
    runs: runs.length, held: runs.filter(r => r.held).length, cached: runs.filter(r => r.cached).length,
    cost_usd: Number(runs.reduce((s, r) => s + r.costUsd, 0).toFixed(6)),
    callers: new Set(runs.map(r => r.caller)).size,
    findings: functionFindings(def, findingFacts(def, cap, rec, runs)),
    recent: runs.slice(0, 20).map(r => ({ at: r.at, caller: r.caller, payer: r.payer, version: r.version, place: r.place, model: r.model, cost_usd: r.costUsd, ...(r.held ? { held: true } : {}), ...(r.cached ? { cached: true } : {}), ...(r.dryRun ? { dry_run: true } : {}) })),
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
