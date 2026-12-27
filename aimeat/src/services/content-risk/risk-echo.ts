/**
 * @file src/services/content-risk/risk-echo.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The write half of a held read. An item held from an AI is read as its id, its marks and
 *   no words (risk-read.ts). A program that reads every item, changes one field and writes the item
 *   back then stored it without its words, and the words were lost. Such a write is refused before
 *   anything is stored, on every write path that takes an organism's key.
 *
 *   WHAT COUNTS AS WRITTEN BACK. A value that carries `_contentRisk.held` is the read's own answer, and
 *   is refused without a lookup, also when the item was released since. A value that is exactly what a
 *   held read leaves (null, or an object with no field but its id and the read's underscore fields) is
 *   refused only when a current copy of the item is held from this writer: not from its own writer, the
 *   people who release it, or a person in person. Every other value is the writer's own content and is
 *   stored: the hold is about reading, and nobody loses the right to write.
 *
 *   ONLY AN ORGANISM'S KEYS. A read of another person's own record gives the held shape too, but its
 *   write lands in the writer's own memory and replaces nothing of theirs.
 *
 *   THE FIELD IS THE READ'S. `_contentRisk` describes one read, so it is removed from what is stored: a
 *   stored one would be given to the next reader as if the node had said it.
 *
 *   NO IMPORT OF THE HOLD DECISION. The memory writer imports this file, and the hold decision reaches
 *   the content pipeline, which writes through the memory writer. So risk-read.ts hands its question
 *   over when it is loaded (setHeldFromWriter); every process that gives out a held item has loaded it,
 *   and the node loads it at start (server-bootstrap/process-buffers.ts).
 * @structure carriesHeldMark · withoutRiskMark · setHeldFromWriter · heldEchoRefusal
 * @usage const refused = await heldEchoRefusal(deps, caller, [{ key, value }]); if (refused) return refused;
 * @version-history
 *   2026-12-25 — The header names where the node loads risk-read.ts (import cycle removed).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The field a workspace read gives an AI reader on the item itself. */
const MARK = '_contentRisk';

/** Who writes, as the write paths name their caller. */
export interface EchoWriter { principal: string; roles: readonly string[]; extension?: string }

export interface HeldEchoRefusal {
  ok: false; status: 409; code: 'CONTENT_HELD'; message: string;
  /** Which of the items it is about, by its place in the list given, and its key. */
  at: number; details: { key: string };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A value as it will be stored: some clients send the object as its JSON text. */
function asSent(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*\{/u.test(value)) return value;
  let sent: unknown = value;
  try {
    sent = JSON.parse(value);
  } catch (e) {
    // Text that only starts with a brace is the writer's own words. The log names the error and no word of the text.
    logger.debug('contentrisk: a written text starts with a brace and is not JSON', { error: (e as Error).name, length: value.length });
  }
  return sent;
}

/** Whether a value carries the held mark that a workspace read put on it. */
export function carriesHeldMark(value: unknown): boolean {
  const v = asSent(value);
  return isObject(v) && isObject(v[MARK]) && !!(v[MARK] as { held?: unknown }).held;
}

/** The value without the read's `_contentRisk`; the same value when it has none. */
export function withoutRiskMark<T>(value: T): T {
  if (!isObject(value) || !(MARK in value)) return value;
  const rest: Record<string, unknown> = { ...value };
  delete rest[MARK];
  return rest as T;
}

/** What a held read leaves of an item, and nothing else: null, or no field but the id and the read's own. */
function isEmptied(value: unknown): boolean {
  const v = asSent(value);
  if (v === null || v === undefined) return true;
  return isObject(v) && Object.keys(v).every((k) => k === 'id' || k.startsWith('_'));
}

type HeldFromWriter = (deps: Deps, writer: EchoWriter, records: MemoryRecord[]) => Promise<boolean>;
// process-local: the function each process sets for itself when it loads risk-read.ts.
let heldFromWriter: HeldFromWriter | null = null;

/** Set by risk-read.ts when it is loaded: whether any of these records is held from this writer. */
export function setHeldFromWriter(ask: HeldFromWriter): void { heldFromWriter = ask; }

/** The current copies of the item a key belongs to (published, draft and bare), of every holder. */
async function currentCopies(storage: Storage, key: string): Promise<MemoryRecord[]> {
  const base = key.replace(/\.(?:draft|latest|version\.\d+)$/u, '');
  const pages = await Promise.all([`${base}.latest`, `${base}.draft`, base]
    .map(async (k) => (await storage.listAllMemory({ prefix: k, limit: 20 })).items.filter((r) => r.key === k)));
  return pages.flat();
}

const MESSAGE = 'This item was given to you without its words, because it is held for its content risk marks. '
  + 'Writing it back would replace the words, so nothing was written. '
  + 'Wait until its owner or the workspace admin releases it (aimeat_content_risk { action: "release" }), read it again and write your change. '
  + 'To replace the item with your own content, write the whole new content without `_contentRisk`.';

/** The refusal for the first item that would store a held read's emptied answer over the item; null when there is none. */
export async function heldEchoRefusal(
  deps: Deps, writer: EchoWriter, items: ReadonlyArray<{ key: string; value: unknown }>,
): Promise<HeldEchoRefusal | null> {
  for (const [at, { key, value }] of items.entries()) {
    if (!key.startsWith('organism.')) continue;
    const refusal: HeldEchoRefusal = { ok: false, status: 409, code: 'CONTENT_HELD', message: MESSAGE, at, details: { key } };
    if (carriesHeldMark(value)) return refusal;
    if (deps.config.contentRiskMode === 'off' || !heldFromWriter || !isEmptied(value)) continue;
    const copies = await currentCopies(deps.storage, key);
    if (copies.length && await heldFromWriter(deps, writer, copies)) return refusal;
  }
  return null;
}
