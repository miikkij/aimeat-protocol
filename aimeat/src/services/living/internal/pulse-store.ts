/**
 * @file src/services/living/internal/pulse-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory writes of the unattended living-document pulse (../pulse.ts): the keys of one
 *   document and the writers of its source copies, sections, history, agent task state and ledger.
 *
 *   EVERY WRITE ASKS THE HOLDER'S MEMORY LIMITS FIRST: the value size, the key count and the byte quota
 *   (services/memory/ceilings.ts memoryCeilings, then services/quota/room.ts near the quota), as a memory
 *   write of the holder's own does (services/memory/write.ts). A write that does not fit throws
 *   PulseQuotaStop and writes nothing; the pulse stops on it and records the refusal with
 *   addRefusalNote, the one write that does not ask (one small ledger line, which ../pulse.ts trimLedger
 *   keeps to LEDGER_KEEP lines). The pulse wrote past the limits before (security review U5, decision 17).
 * @structure Loc · PulseDeps · wsRoot · slotKey · pendingKey · histKey · taskStateKey · srcKey · ledgerKey ·
 *   configKey · PulseQuotaStop · plannedPulseWrites · checkFit · mustFit · appendHistory · swapTaskState · upsert ·
 *   addLedger · addRefusalNote · addSrc
 * @usage
 *   await upsert({ storage, config }, ownerGaii, slotKey(loc, slot), der, provenanceId);   // throws PulseQuotaStop when it does not fit
 * @version-history
 *   2026-12-26 — Initial. The keys and the writers moved from ../pulse.ts; the writers take the config and ask
 *     the holder's memory limits before they write, and upsert writes on the version it read (security review
 *     U5, decision 17).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { updateRecord } from '../../record-cas.js';
import { memoryCeilings, type CeilingMeasurement, type CeilingRefusal, type PlannedWrite } from '../../memory/ceilings.js';
import { heldWhenMeasured, memoryRoom, writeInRoom } from '../../quota/room.js';

export interface Loc { orgId: string; wsId: string; docId: string }
export type PulseDeps = { storage: Storage; config: AimeatConfig };

export const wsRoot = (l: Loc) => `organism.${l.orgId}.w.${l.wsId}`;
export const slotKey = (l: Loc, slot: string) => `${wsRoot(l)}.living-slot.${l.docId}__${slot}.latest`;
export const pendingKey = (l: Loc, slot: string) => `${wsRoot(l)}.living-pending.${l.docId}__${slot}.latest`;
const histKey = (l: Loc, slot: string) => `${wsRoot(l)}.living-hist.${l.docId}__${slot}.latest`;
export const taskStateKey = (l: Loc, slot: string) => `${wsRoot(l)}.living-task.${l.docId}__${slot}.latest`;
const HIST_CAP = 20;
const srcKey = (l: Loc, id: string) => `${wsRoot(l)}.living-src.${l.docId}__${id}.latest`;
const ledgerKey = (l: Loc) => `${wsRoot(l)}.living-ledger.${l.docId}__${Date.now()}-${Math.random().toString(36).slice(2, 6)}.latest`;
export const configKey = (l: Loc) => `${wsRoot(l)}.living.${l.docId}.latest`;

/** A pulse write that does not fit the holder's memory limits. The pulse stops on it; nothing of the write landed. */
export class PulseQuotaStop extends Error {
  constructor(readonly refusal: CeilingRefusal) { super(refusal.message); this.name = 'PulseQuotaStop'; }
}

/**
 * The keys a pulse of `sections` writes at least, asked before it gathers or asks the model: one ledger
 * line per section and one for the pulse, and each self-fulfilled section's derived key. Their values are
 * not known yet, so each stands as a small value: the set measures the new keys, and the bytes of an
 * account that has no room left. Each write asks again with its own value.
 */
export function plannedPulseWrites(loc: Loc, sections: ReadonlyArray<Record<string, unknown>>, gated: boolean): PlannedWrite[] {
  const line = (event: string): PlannedWrite => ({ key: ledgerKey(loc), value: { event, at: new Date().toISOString() } });
  return [
    ...sections.flatMap(sec => [
      line('slot-derived'),
      ...(sec.agent ? [] : [{ key: gated ? pendingKey(loc, String(sec.slot)) : slotKey(loc, String(sec.slot)), value: {} }]),
    ]),
    line('pulse'),
  ];
}

/** Throw PulseQuotaStop unless `planned` fits the holder's limits. Measures only, and writes nothing. */
export async function checkFit(
  deps: PulseDeps, holder: string, planned: PlannedWrite[], known?: ReadonlyMap<string, MemoryRecord | null>,
): Promise<CeilingMeasurement> {
  const fit = await memoryCeilings(deps, holder, planned, known);
  if (!fit.ok) throw new PulseQuotaStop(fit.refusal);
  return fit.measured;
}

/**
 * Throw PulseQuotaStop unless `planned` fits the holder's limits; else run `write` in the room the quota
 * leaves (services/quota/room.ts), as a memory write of the holder's own does. `known`: the records the
 * caller already read by key.
 */
export async function mustFit<T>(
  deps: PulseDeps, holder: string, planned: PlannedWrite[], known: ReadonlyMap<string, MemoryRecord | null> | undefined, write: () => Promise<T>,
): Promise<T> {
  const at = performance.now();
  const measured = await checkFit(deps, holder, planned, known);
  const out = await writeInRoom(deps, memoryRoom(deps, holder, measured.addedBytes, null, heldWhenMeasured(measured, at)), write);
  if (!out.ok) throw new PulseQuotaStop({ status: 413, code: 'QUOTA_EXCEEDED', message: out.reason });
  return out.value;
}

/** Append a version to a slot's capped history (newest first). Best-effort, except that a write past the limits stops the pulse. */
export async function appendHistory(deps: PulseDeps, ownerGaii: string, loc: Loc, slot: string, entry: Record<string, unknown>): Promise<void> {
  const { storage } = deps;
  const key = histKey(loc, slot);
  const versionsOf = (v: unknown) => ((v as { versions?: unknown[] } | undefined)?.versions) || [];
  try {
    const cur = await storage.getMemory(ownerGaii, key);
    const planned = { slot, versions: [entry, ...versionsOf(cur?.value)].slice(0, HIST_CAP) };
    // Prepended to the history as stored, on its version (updateRecord): two writers at once both land.
    await mustFit(deps, ownerGaii, [{ key, value: planned }], new Map([[key, cur]]), () => updateRecord(storage, ownerGaii, key,
      v => ({ slot, versions: versionsOf(v) }),
      c => ({ slot, versions: [entry, ...c.versions].slice(0, HIST_CAP) }),
      { tag: 'living-hist', tags: [] }));
  } catch (err) {
    if (err instanceof PulseQuotaStop) throw err;
    logger.warn('prev: history best-effort', { error: String(err) });
  }
}

/**
 * Write an agent section's task state only if it is still at `prev`'s version (or still absent when
 * `prev` is null). True when this write landed.
 */
export async function swapTaskState(
  deps: PulseDeps, ownerGaii: string, key: string, prev: { version: number; createdAt?: string } | null | undefined, value: Record<string, unknown>,
): Promise<boolean> {
  const { storage } = deps;
  const now = new Date().toISOString();
  const record: MemoryRecord = {
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
    version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now, updatedAt: now,
  };
  return mustFit(deps, ownerGaii, [{ key, value }], undefined, async () => {
    if (!prev) return !!await storage.createMemoryIfAbsent(record);
    return !!await storage.setMemoryIfVersion(record, prev.version);
  });
}

/** How often upsert reads again when another writer wrote the same key between its read and its write. */
const UPSERT_ATTEMPTS = 3;

/**
 * Write one record of the document, asked against the holder's limits first (mustFit), on the version it
 * read: of two writers at once the later one reads again and writes over the other, as a plain write did,
 * and asks the limits on what it replaces then.
 */
export async function upsert(
  deps: PulseDeps, ownerGaii: string, key: string, value: unknown, aiProvenanceId?: string,
): Promise<void> {
  const { storage } = deps;
  for (let attempt = 0; attempt < UPSERT_ATTEMPTS; attempt++) {
    const now = new Date().toISOString();
    const existing = await storage.getMemory(ownerGaii, key);
    const record: MemoryRecord = {
      key, ownerGaii, value, visibility: 'private', tags: [],
      // TARGET-058. Attached, never inherited from `existing`: a re-derivation is new bytes, so
      // carrying the previous record forward would leave a statement standing about content it was
      // never about. Passed only for the DERIVED section text — the ledger and status rows below are
      // bookkeeping and make no claim about authorship.
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
      ttlHours: null, version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    const landed = await mustFit(deps, ownerGaii, [{ key, value }], new Map([[key, existing]]), async () => !!(existing
      ? await storage.setMemoryIfVersion(record, existing.version)
      : await storage.createMemoryIfAbsent(record)));
    if (landed) return;
  }
  throw new Error(`living-pulse: ${key} changed under every one of ${UPSERT_ATTEMPTS} writes`);
}

/** One ledger line. Best-effort, except that a line past the limits stops the pulse. */
export async function addLedger(deps: PulseDeps, ownerGaii: string, loc: Loc, event: Record<string, unknown>): Promise<void> {
  try { await upsert(deps, ownerGaii, ledgerKey(loc), { ...event, at: new Date().toISOString() }); } catch (err) {
    if (err instanceof PulseQuotaStop) throw err;
    logger.warn('addLedger: best-effort', { error: String(err) });
  }
}

/**
 * The ledger line of a pulse stopped by the holder's limits. The one write that does not ask them: it is
 * small, and the ledger keeps its newest LEDGER_KEEP lines (../pulse.ts trimLedger). Best-effort.
 */
export async function addRefusalNote(storage: Storage, ownerGaii: string, loc: Loc, refusal: CeilingRefusal): Promise<void> {
  const now = new Date().toISOString();
  try {
    await storage.setMemory({
      key: ledgerKey(loc), ownerGaii, value: { event: 'quota-exceeded', code: refusal.code, message: refusal.message, at: now },
      visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
  } catch (err) { logger.warn('living-pulse: the quota note was not written', { error: String(err) }); }
}

/** Write one source copy and answer its key, so the caller can label it after its sources. */
export async function addSrc(deps: PulseDeps, ownerGaii: string, loc: Loc, slot: string, src: { text: string; origin?: string; producer?: string | null }): Promise<string> {
  const id = 's-' + Math.random().toString(36).slice(2, 10);
  const key = srcKey(loc, id);
  await upsert(deps, ownerGaii, key, { id, slot, text: src.text, origin: src.origin || '', producer: src.producer ?? null, active: true, addedAt: new Date().toISOString() });
  return key;
}
