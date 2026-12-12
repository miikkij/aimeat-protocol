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
 * @structure functionRecords · readFunction · writeFunctionVersion · removeFunction · rowFor · upsertRow
 * @usage
 *   const rec = await readFunction(storage, ownerGhii, 'rate-offer');
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import { createHash } from 'node:crypto';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { serviceRecords } from '../service-records.js';
import { functionRef, LIMITS, type AiFunctionDefinition, type AiFunctionRecord } from './definition.js';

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
 * Add one version and make it current. The put retries on the record's version, so two writers at
 * the same moment never lose one another's version unseen; the version check runs on the live record.
 */
export async function writeFunctionVersion(
  storage: Storage, ownerGhii: string, def: AiFunctionDefinition, publishedBy: string, existing: AiFunctionRecord | null,
): Promise<AiFunctionRecord> {
  const now = new Date().toISOString();
  const versions = [{ version: def.version, def, publishedAt: now, publishedBy }, ...(existing?.versions ?? [])]
    .slice(0, LIMITS.versionsKept);
  const record: AiFunctionRecord = {
    spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii, current: def.version, versions,
    createdAt: existing?.createdAt ?? now, updatedAt: now,
  };
  await functionRecords(storage).put(ownerGhii, def.name, record);
  return record;
}

export async function removeFunction(storage: Storage, ownerGhii: string, name: string): Promise<boolean> {
  return functionRecords(storage).delete(ownerGhii, name);
}

/** The words the row's usage gives an agent. */
function usageOf(ref: string): string {
  return `aimeat_capabilities_invoke { id: '${ref}', input: {...}, version?: 'x.y.z' } or POST /v1/capabilities/${encodeURIComponent(ref)}/invoke { input, version? }. It runs as you, on your own AI (your role settings and model policy apply, your key pays), and answers with an object that matches its output schema.`;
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
    usage: usageOf(ref), whenToUse: def.situation ?? '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash, webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [...new Set(['ai-function', ...def.tags])],
    createdAt: meta.createdAt ?? meta.now, updatedAt: meta.now,
  };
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
