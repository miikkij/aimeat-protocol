/**
 * @file src/services/skill/room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The storage limit of a published skill. A skill's manifest and files are records of the
 *   account that holds it and count in that account's memory quota, so a publish that adds to them asks
 *   the quota before its first write, as every other write does (Jouni, 2026-12-27). What a publish adds is
 *   the difference: the files it stores, less the ones they replace and the ones it takes away. A publish
 *   that adds nothing passes, also for an account that is over its limit already. The versions the node
 *   keeps are not in the quota (storage/memory-totals.ts SKILL_VERSION_KEYS).
 * @structure memoryQuotaBytes(deps, holder) · takeSkillRoom(deps, holder, publish, writer)
 * @usage
 *   const release = await takeSkillRoom(deps, holder, { files, prior, mKey, fKey, fPrefix, keepFiles }, writer);
 *   try { ...write the records } finally { await release(); }
 * @version-history
 *   2026-12-30 — The files the skill holds are read through readSkillManifest (security review portion 98).
 *   2026-12-27 — memoryQuotaBytes: the holder's memory quota, its own when the operator gave it one.
 *   2026-12-27 — Initial (security review portion 72, item 10).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { memoryRoom, reserveRoom, valueBytesOf, type RoomWriter } from '../quota/room.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { storedSkillFile } from './files.js';
import { SkillValidationError } from '../skill-record/errors.js';
import { readSkillManifest } from './types.js';

/** The memory quota of the account that holds a skill, in bytes; 0 when there is none. */
export async function memoryQuotaBytes(deps: { storage: Storage; config: AimeatConfig }, holder: string): Promise<number> {
  return ((await limitsFor(deps, holder)).memoryQuotaMb || 0) * 1024 * 1024;
}

export interface SkillRoomAsk {
  files: ReadonlyMap<string, string | Buffer>;
  /** The skill as the registry holds it now: in a workspace this can be another member's copy. */
  prior: MemoryRecord | null | undefined;
  mKey: string;
  fKey: (path: string) => string;
  fPrefix: string;
  keepFiles: boolean;
}

/** What the publish adds to what `holder` keeps. Negative when it takes away more than it stores. */
async function bytesAdded(storage: Storage, holder: string, ask: SkillRoomAsk): Promise<number> {
  const own = new Map((await storage.listMemory(holder, { prefix: ask.fPrefix })).map(r => [r.key, valueBytesOf(r.value)]));
  const held = (path: string): number => own.get(ask.fKey(path)) ?? 0;
  let adds = 0;
  for (const [path, content] of ask.files) adds += valueBytesOf(storedSkillFile(content).value) - held(path);

  const priorFiles = (ask.prior ? readSkillManifest(ask.prior) : null)?.files ?? [];
  for (const { path } of priorFiles) {
    if (ask.files.has(path)) continue;
    if (!ask.keepFiles) { adds -= held(path); continue; }
    // A kept file of another member's copy of a workspace skill becomes the holder's own.
    if (ask.prior && ask.prior.ownerGaii !== holder) {
      const record = await storage.getMemory(ask.prior.ownerGaii, ask.fKey(path));
      if (record) adds += valueBytesOf(record.value) - held(path);
    }
  }
  // The manifest holds the front matter of SKILL.md and the list of the files. A new one is counted by its
  // two sources; a replaced one changes by a few bytes, for which no publish is refused.
  if (!await storage.getMemory(holder, ask.mKey)) {
    adds += valueBytesOf([...ask.files.keys()]) + Math.min(valueBytesOf(String(ask.files.get('SKILL.md') ?? '')), 4096);
  }
  return adds;
}

/**
 * Take the room of a publish in the holder's memory quota, or refuse it with QUOTA_EXCEEDED before
 * anything is stored. The answer gives the room back when the writes are done, whatever came of them.
 */
export async function takeSkillRoom(
  deps: { storage: Storage; config: AimeatConfig }, holder: string, ask: SkillRoomAsk, writer: RoomWriter | null,
): Promise<() => Promise<void>> {
  const room = await reserveRoom(deps, memoryRoom(deps, holder, await bytesAdded(deps.storage, holder, ask), writer));
  if (!room.ok) throw new SkillValidationError('QUOTA_EXCEEDED', room.reason);
  return room.release;
}
