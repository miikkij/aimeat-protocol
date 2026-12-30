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
 *   configKey · PulseQuotaStop · quotaStopRecord · refusedBefore · plannedPulseWrites · checkFit · mustFit ·
 *   appendHistory · swapTaskState · upsert · addLedger · addRefusalNote · addSrc
 * @usage
 *   await upsert({ storage, config }, ownerGaii, slotKey(loc, slot), der, provenanceId);   // throws PulseQuotaStop when it does not fit
 * @version-history
 *   2026-12-30 — refusedBefore reads the stored words as text only (security review portion 98).
 *   2026-12-30 — A source copy keeps the key of the record it was read from when `origin` does not name it
 *     (`sourceKey`), for the rules of that record's place (security review portion 98).
 *   2026-12-29 — A refused write is named with its size (quotaStopRecord), and the next pulse asks for that
 *     room first; a history drops its oldest versions to fit one value (security review portion 92, H-2, H-3).
 *   2026-12-26 — Initial. The keys and the writers moved from ../pulse.ts; the writers take the config and ask
 *     the holder's memory limits before they write, and upsert writes on the version it read (security review
 *     U5, decision 17).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { logger } from '../../../utils/logger.js';
import { cutText } from '../../../utils/stored-value.js';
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

/** One write a pulse was refused: its key and the bytes of its value. */
export interface RefusedWrite { key: string; bytes: number }

/** The size of a value as the limits count it. */
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * A pulse write that does not fit the holder's memory limits; nothing of the write landed. The pulse stops
 * on it when the account is full. `ofOneValue`: the value alone is past the size of one value, so the
 * account may have room for everything else, and the pulse goes on with the other sections.
 */
export class PulseQuotaStop extends Error {
  constructor(readonly refusal: CeilingRefusal, readonly write?: RefusedWrite) { super(refusal.message); this.name = 'PulseQuotaStop'; }
  get ofOneValue(): boolean { return this.refusal.index !== undefined; }
}

/**
 * The refusal a stopped pulse leaves on the document's status as `quota_exceeded`, with the section and
 * the write that had no room, so the next pulse asks for that room before it pays the model again.
 */
export interface QuotaStopRecord { code: string; message: string; at: string; slot?: string; key?: string; bytes?: number; too_large?: true }

/** The record of a refused write in `slot`. */
export function quotaStopRecord(stop: PulseQuotaStop, slot: string | undefined, at = new Date().toISOString()): QuotaStopRecord {
  const { refusal, write } = stop;
  return {
    code: refusal.code, message: refusal.message, at,
    ...(slot !== undefined && write ? { slot, key: write.key, bytes: write.bytes } : {}),
    ...(stop.ofOneValue ? { too_large: true as const } : {}),
  };
}

/** The refused write a status names, when it is one of a section the document still has. */
export function refusedBefore(status: unknown, sections: ReadonlyArray<Record<string, unknown>>): Required<Omit<QuotaStopRecord, 'too_large'>> & { too_large: boolean } | undefined {
  const was = (status as { quota_exceeded?: Partial<QuotaStopRecord> } | undefined)?.quota_exceeded;
  if (!was || typeof was !== 'object' || typeof was.key !== 'string' || typeof was.bytes !== 'number' || !(was.bytes >= 0)) return undefined;
  if (typeof was.slot !== 'string' || !sections.some(s => String(s.slot) === was.slot)) return undefined;
  // The status is a stored value: a word that is no text reads as an empty one.
  const words = (v: unknown) => cutText(v, INPUT_LIMITS.line) ?? '';
  return { code: words(was.code), message: words(was.message), at: words(was.at), slot: was.slot, key: was.key, bytes: was.bytes, too_large: was.too_large === true };
}

/**
 * The keys a pulse of `sections` writes at least, asked before it gathers or asks the model: one ledger
 * line per section and one for the pulse, and each self-fulfilled section's derived key. Their values are
 * not known yet, so each stands as a small value: the set measures the new keys, and the bytes of an
 * account that has no room left. `refused`, the write the last pulse had no room for, stands with its own
 * size, so a full account is told before the model is paid for the text again. Each write asks again with
 * its own value.
 */
export function plannedPulseWrites(loc: Loc, sections: ReadonlyArray<Record<string, unknown>>, gated: boolean, refused?: RefusedWrite): PlannedWrite[] {
  const line = (event: string): PlannedWrite => ({ key: ledgerKey(loc), value: { event, at: new Date().toISOString() } });
  const planned: PlannedWrite[] = [
    ...sections.flatMap(sec => [
      line('slot-derived'),
      ...(sec.agent ? [] : [{ key: gated ? pendingKey(loc, String(sec.slot)) : slotKey(loc, String(sec.slot)), value: {} }]),
    ]),
    line('pulse'),
  ];
  if (!refused) return planned;
  // A text of that many bytes with its two quotes.
  return [...planned.filter(p => p.key !== refused.key), { key: refused.key, value: 'x'.repeat(Math.max(0, Math.floor(refused.bytes) - 2)) }];
}

/** Throw PulseQuotaStop unless `planned` fits the holder's limits. Measures only, and writes nothing. */
export async function checkFit(
  deps: PulseDeps, holder: string, planned: PlannedWrite[], known?: ReadonlyMap<string, MemoryRecord | null>,
): Promise<CeilingMeasurement> {
  const fit = await memoryCeilings(deps, holder, planned, known);
  if (!fit.ok) throw new PulseQuotaStop(fit.refusal, refusedOf(planned, fit.refusal.index));
  return fit.measured;
}

/** The write a refusal is about: the one it names, or the only one there is. */
function refusedOf(planned: PlannedWrite[], index: number | undefined): RefusedWrite | undefined {
  const p = index !== undefined ? planned[index] : planned.length === 1 ? planned[0] : undefined;
  return p && { key: p.key, bytes: bytesOf(p.value) };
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
  if (!out.ok) throw new PulseQuotaStop({ status: 413, code: 'QUOTA_EXCEEDED', message: out.reason }, refusedOf(planned, undefined));
  return out.value;
}

/**
 * Append a version to a slot's history (newest first), which keeps HIST_CAP versions and at most as many
 * bytes as one value may hold: the oldest go first. Best-effort, except that an account that is full stops
 * the pulse.
 */
export async function appendHistory(deps: PulseDeps, ownerGaii: string, loc: Loc, slot: string, entry: Record<string, unknown>): Promise<void> {
  const { storage, config } = deps;
  const key = histKey(loc, slot);
  const versionsOf = (v: unknown) => ((v as { versions?: unknown[] } | undefined)?.versions) || [];
  const withEntry = (older: unknown[]) => {
    const versions = [entry, ...older].slice(0, HIST_CAP);
    while (versions.length > 1 && bytesOf({ slot, versions }) > config.memoryMaxValueSizeKb * 1024) versions.pop();
    return { slot, versions };
  };
  try {
    const cur = await storage.getMemory(ownerGaii, key);
    // Prepended to the history as stored, on its version (updateRecord): two writers at once both land.
    await mustFit(deps, ownerGaii, [{ key, value: withEntry(versionsOf(cur?.value)) }], new Map([[key, cur]]), () => updateRecord(storage, ownerGaii, key,
      v => ({ slot, versions: versionsOf(v) }),
      c => withEntry(c.versions),
      { tag: 'living-hist', tags: [] }));
  } catch (err) {
    if (err instanceof PulseQuotaStop && !err.ofOneValue) throw err;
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

/**
 * Write one source copy and answer its key, so the caller can label it after its sources. `producer` holds
 * the record it was read from, whose key is `sourceKey`, or `origin` when that is the same.
 */
export async function addSrc(
  deps: PulseDeps, ownerGaii: string, loc: Loc, slot: string, src: { text: string; origin?: string; producer?: string | null; sourceKey?: string },
): Promise<string> {
  const id = 's-' + Math.random().toString(36).slice(2, 10);
  const key = srcKey(loc, id);
  await upsert(deps, ownerGaii, key, {
    id, slot, text: src.text, origin: src.origin || '', producer: src.producer ?? null,
    ...(src.sourceKey && src.sourceKey !== src.origin ? { sourceKey: src.sourceKey } : {}),
    active: true, addedAt: new Date().toISOString(),
  });
  return key;
}
