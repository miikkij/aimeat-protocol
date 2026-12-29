/**
 * @file src/services/memory-bin/binned-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content of one deleted record, so a person or their agent sees what a restore would put
 *   back before they restore it. GET /v1/memory/deleted/:key and `preview` of aimeat_memory_restore are this
 *   one function.
 *
 *   A DELETED RECORD IS READ BY WHO READ IT BEFORE. The holder reads its own; the owner in person reads
 *   their agents' too; an agent that looks past itself with `ownerScope` sees what the live read
 *   shows it (owner-scope/scope-read.ts ownerScopeViewAdmitting, the organism rule). The value passes the
 *   caller's classification reader and the credential mask, and the content risk read: words held from an AI
 *   before the delete are held after it. Everything else answers as an absent key.
 *
 *   A record past its grace window is absent, although the hourly sweep has not removed it: a restore of it
 *   is refused as well.
 * @structure BinnedReadInput · BinnedReadResult · readBinnedRecord(deps, caller, reader, input)
 * @usage const out = await readBinnedRecord({ storage, config }, caller, reader, { key, ownerScope: false });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemory } from '../classification/present-memory.js';
import { warningField } from '../classification-answer/exits.js';
import { recordRiskItem, riskForRead, withRisk } from '../content/risk-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { ownerScopeViewAdmitting, readsAsOwner } from '../owner-scope/scope-read.js';
import { organismReadableRecords } from '../place/namespace-access.js';
import { mayActUnderOwner, pastGraceWindow } from './bin.js';

export interface BinnedReadInput {
  key: string;
  /** The one agent whose record is meant; the caller has checked that the owner in person named it. */
  holder?: string;
  /** Look at the owner and the owner's agents too, as a restore with owner_scope does. */
  ownerScope: boolean;
}

export type BinnedReadResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string };

/** The first deleted copy a restore would find, or null. */
async function findBinned(deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, input: BinnedReadInput): Promise<MemoryRecord | null> {
  const look = async (holder: string): Promise<MemoryRecord | null> => {
    const record = await deps.storage.getBinnedMemory(holder, input.key);
    return record && !pastGraceWindow(record.deletedAt, deps.config.memoryDeleteGraceDays) ? record : null;
  };
  if (input.holder) return look(input.holder);
  const first = await look(caller.principal);
  if (first || !(input.ownerScope || caller.inPerson)) return first;
  // The order a restore looks in (bin.ts locate): the caller, the owner, the owner's agents. A caller that
  // may not put the owner's own entry back is not shown it either: its restore takes the next one.
  if (caller.ownerGhii !== caller.principal && mayActUnderOwner({ key: input.key, scopes: caller.scopes }, 'restore')) {
    const owners = await look(caller.ownerGhii);
    if (owners) return owners;
  }
  for (const agent of await loadOwnerAgents(deps.storage, caller.owner)) {
    const found = await look(agent.gaii);
    if (found) return found;
  }
  return null;
}

/** One deleted record with its value, as this caller may read it. */
export async function readBinnedRecord(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, reader: ContentReader, input: BinnedReadInput,
): Promise<BinnedReadResult> {
  if (caller.kind === 'ecosystem' || caller.kind === 'app' || caller.visitor || caller.anonymous) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'What a deleted record holds is read by its owner, or by an agent that may read the record.' };
  }
  const absent: BinnedReadResult = {
    ok: false, status: 404, code: 'NOT_RESTORABLE',
    message: 'There is nothing of that name waiting to be put back. Either it was never deleted, or it has already been removed for good.',
  };
  const record = await findBinned(deps, caller, input);
  if (!record) return absent;
  const own = record.ownerGaii === caller.principal;
  if (!own && !caller.inPerson
    && !(await ownerScopeViewAdmitting(deps.storage, [record], caller.principal, readsAsOwner(caller), false, 'caller')).length) return absent;
  if (!(await organismReadableRecords(deps, caller, [record])).length) return absent;
  const shown = await presentMemory(reader, record);
  if (!shown) return absent;
  // An operator service's agent that reads as the owner writes the person's feed line, as on a live read.
  if (!own && !caller.inPerson) noteServiceRead(caller.principal, [record]);
  // What a live read tells an AI: the content risk marks, a held value left out, and the label's warning.
  const [risk] = (await riskForRead(deps, caller, [recordRiskItem(shown)], { keep: false })).items;
  return {
    ok: true,
    data: withRisk<Record<string, unknown>>({
      ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
      key: shown.key, owner_gaii: shown.ownerGaii, value: shown.value, visibility: shown.visibility, tags: shown.tags ?? [], version: shown.version,
      deleted_at: record.deletedAt, deleted_by: record.deletedBy ?? null,
      restorable_until: new Date(Date.parse(record.deletedAt!) + deps.config.memoryDeleteGraceDays * 86_400_000).toISOString(),
      ...warningField(shown),
    }, risk ?? null, ['value']),
  };
}
