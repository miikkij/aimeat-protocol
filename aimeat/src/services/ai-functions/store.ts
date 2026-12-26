/**
 * @file src/services/ai-functions/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an AI function is kept, and the registry row that lists it.
 *
 *   THE RECORD is one per function, `aifn.<name>` in the OWNER's service namespace
 *   (`svc:<owner>@<node>`, services/service-records.ts). No principal can write a service namespace
 *   through a memory route, so a definition is only ever what the function service checked; the
 *   account's data export carries it and the account's erasure removes it. It keeps the newest
 *   LIMITS.versionsKept versions, so a caller that pinned a version keeps getting it.
 *
 *   THE ROW is the capability registry's entry for the function (source type `ai-function`, id and
 *   ref `aifn:<owner>/<name>`): how an agent finds it by name, and what POST
 *   /v1/capabilities/:id/invoke runs. The record is the truth and the row a projection of its current
 *   version, written by this file only, after the record. The aggregator does not scan this source
 *   type, so its cleanup never touches these rows.
 * @structure functionRecords · readFunction · createFunctionRecord · publishFunctionVersion ·
 *   FunctionRecordRefusal · removeFunction · rowFor · upsertRow
 * @usage
 *   const rec = await readFunction(storage, ownerGhii, 'rate-offer');
 * @version-history
 *   v1.2.2 — 2026-12-25 — publishFunctionVersion() takes the words an update plan's version keeps (definition.ts KeptWord).
 *   v1.2.1 — 2026-12-22 — publishFunctionVersion() takes when the grants were given (an update plan), and the
 *     row names the payer that really pays (security review portion 33, F-9036d5c202, F-be45e47a3d).
 *   v1.2.0 — 2026-12-13 — The row's usage says who pays as the function's payer is: the caller, its author (with its
 *     quota), this AIMEAT, or a buyer under a contract. It said "your key pays" for every function.
 *   v1.1.0 — 2026-12-12 — loadFunctionForRow moved here from ops.ts unchanged, so the run, the job and the plan read it without an import cycle (phase 2).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import { createHash } from 'node:crypto';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { serviceRecords } from '../service-records.js';
import { payerOf } from './internal/contract.js';
import { compareSemver, functionRef, parseFunctionRef, LIMITS, type AiFunctionDefinition, type AiFunctionRecord, type AiFunctionVersion } from './definition.js';

/** The record prefix in the account's service namespace. */
export const FUNCTION_RECORD_PREFIX = 'aifn.';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A stored value read back as a record, or null when it is not one. */
function parseRecord(v: unknown): AiFunctionRecord | null {
  if (!isObj(v) || v.spec !== 'aimeat.ai-function/v1' || typeof v.name !== 'string' || !Array.isArray(v.versions)) return null;
  return v as unknown as AiFunctionRecord;
}

export function functionRecords(storage: Storage) {
  return serviceRecords<AiFunctionRecord>(storage, FUNCTION_RECORD_PREFIX, { parse: parseRecord });
}

export async function readFunction(storage: Storage, ownerGhii: string, name: string): Promise<AiFunctionRecord | null> {
  return functionRecords(storage).get(ownerGhii, name);
}

/**
 * The first version of a new function, written only when the name has no record. Null when one
 * exists: two creates of one name at the same moment give one record, and the loser is told.
 */
export async function createFunctionRecord(
  storage: Storage, ownerGhii: string, def: AiFunctionDefinition, publishedBy: string,
): Promise<AiFunctionRecord | null> {
  const now = new Date().toISOString();
  const record: AiFunctionRecord = {
    spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii, current: def.version,
    versions: [{ version: def.version, def, publishedAt: now, publishedBy }], createdAt: now, updatedAt: now,
  };
  return (await functionRecords(storage).create(ownerGhii, def.name, record)) ? record : null;
}

/** A refusal raised inside a record change, which writes nothing. */
export class FunctionRecordRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/**
 * Add one version and make it current. The list and the newer-version check are made from the
 * record the write reads, and made again when a concurrent publish got there first, so two
 * publishes at the same moment never lose one another's version, and an older one is refused.
 * `copied`: what an update plan's version keeps of the one it copies.
 */
export async function publishFunctionVersion(
  storage: Storage, ownerGhii: string, def: AiFunctionDefinition, publishedBy: string, copied: Pick<AiFunctionVersion, 'grantedAt' | 'keptWords'> = {},
): Promise<AiFunctionRecord> {
  const { grantedAt, keptWords } = copied;
  return functionRecords(storage).update(ownerGhii, def.name, live => {
    if (!live) throw new FunctionRecordRefusal(404, 'NOT_FOUND', 'The function was removed while the new version was published.');
    if (compareSemver(def.version, live.current) <= 0) {
      throw new FunctionRecordRefusal(409, 'VERSION_NOT_NEWER', `function.version ${def.version} is not newer than the current ${live.current}.`);
    }
    const now = new Date().toISOString();
    return {
      ...live, current: def.version, updatedAt: now,
      versions: [{ version: def.version, def, publishedAt: now, publishedBy, ...(grantedAt ? { grantedAt } : {}), ...(keptWords ? { keptWords } : {}) }, ...live.versions].slice(0, LIMITS.versionsKept),
    };
  });
}

export async function removeFunction(storage: Storage, ownerGhii: string, name: string): Promise<boolean> {
  return functionRecords(storage).delete(ownerGhii, name);
}

/** The words the row's usage gives an agent: how to call it, and who pays as its payer is. */
function usageOf(ref: string, def: AiFunctionDefinition): string {
  const call = `aimeat_capabilities_invoke { id: '${ref}', input: {...}, version?: 'x.y.z' } or POST /v1/capabilities/${encodeURIComponent(ref)}/invoke { input, version? }.`;
  const payer = payerOf(def);
  const pays = payer === 'buyer' && def.sale
    ? `It is sold per run at ${def.sale.price} ${def.sale.currency}: accept its offering first (aimeat_exchange_offerings, then aimeat_exchange_accept); each run takes the price from your contract, runs on its author's AI, and a run that fails costs nothing.`
    : payer === 'owner'
      ? `It runs on its author's AI, and the author pays${def.quota ? `, up to ${def.quota.perCaller} runs per person a ${def.quota.period}` : ''}; your own AI rules are read first.`
      : payer === 'node'
        ? 'It runs on this AIMEAT\'s AI, which pays; your own AI rules are read first.'
        : 'It runs as you, on your own AI (your role settings and model policy apply, your key pays).';
  return `${call} ${pays} It answers with an object that matches its output schema.`;
}

/** The registry row for the current version of a function. */
export function rowFor(
  ownerName: string, ownerGhii: string, def: AiFunctionDefinition,
  meta: { visibility: CapabilityRecord['visibility']; status: CapabilityRecord['status']; now: string; createdAt?: string },
): CapabilityRecord {
  const ref = functionRef(ownerName, def.name);
  const schemaHash = createHash('sha256').update(JSON.stringify(def.input) + JSON.stringify(def.output)).digest('hex').slice(0, 16);
  return {
    id: ref, name: def.title, summary: def.summary, ownerGhii,
    visibility: meta.visibility, scope: 'local', status: meta.status,
    rejectionReason: null, deprecationMessage: null, replacedBy: null,
    source: { type: 'ai-function', ref, version: def.version },
    authRequired: 'registered', callable: true,
    inputSchema: def.input, outputSchema: def.output, exports: null,
    usage: usageOf(ref, def), whenToUse: def.situation ?? '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash, webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [...new Set(['ai-function', ...def.tags])],
    createdAt: meta.createdAt ?? meta.now, updatedAt: meta.now,
  };
}

/** The record behind a function row, or null when the row is not a function's or the record is gone. */
export async function loadFunctionForRow(storage: Storage, cap: CapabilityRecord): Promise<AiFunctionRecord | null> {
  if (cap.source.type !== 'ai-function') return null;
  const parsed = parseFunctionRef(cap.source.ref);
  if (!parsed) return null;
  return readFunction(storage, cap.ownerGhii, parsed.name);
}

/** Write the row of the current version: a new row, or the fields that follow the version on the old one. */
export async function upsertRow(storage: Storage, row: CapabilityRecord): Promise<CapabilityRecord> {
  const existing = await storage.getCapability(row.id);
  if (!existing) return storage.createCapability(row);
  const updated = await storage.updateCapability(row.id, {
    name: row.name, summary: row.summary, visibility: row.visibility, status: row.status,
    source: row.source, callable: true, inputSchema: row.inputSchema, outputSchema: row.outputSchema,
    usage: row.usage, whenToUse: row.whenToUse, schemaHash: row.schemaHash, tags: row.tags, updatedAt: row.updatedAt,
  });
  return updated ?? row;
}
