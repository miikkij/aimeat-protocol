/**
 * @file src/services/design-book/shelf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of the Design Book's shelf, each held once:
 *
 *   - WHO IS SHOWN A PART. A component must pass the bench today, a kit narrower than the node shows
 *     inside its reach, and a genre grown out of an app shows to the app's audience. The Book's own list
 *     and the public discovery (discovery/internal/sources/designbook-source.ts) both ask it.
 *   - HOW MUCH ONE ACCOUNT HOLDS. The parts are the node's own records, outside every account's memory
 *     quota, and the list reads them all, so an account has a ceiling of its own here. It stands far
 *     above any shelf in use: the largest node had under 100 published parts in December 2026. The
 *     parts the node ships have none.
 * @structure ShelfPart · ShelfReader · shelfReaderOf · genreShownTo · partShownTo · SHELF_ACCOUNT_LIMITS ·
 *   proposedByFirst · assertShelfRoom
 * @usage if (!(await partShownTo(storage, config, part, await shelfReaderOf(storage, config, reader)))) continue;
 * @version-history
 *   v1.1.0 — 2026-12-27 — proposedByFirst, for the one-page map (security review portion 84).
 *   v1.0.0 — 2026-12-26 — Initial: the list's three conditions moved from service.ts, and the ceiling
 *     (security review portion 63, F-b6e0e6c5a2 and L1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { resolveAppOwnerScope } from '../app-rights/owner-scope.js';
import { DesignBookError } from './internal/errors.js';
import { componentBench } from './component.js';
import { genreReaderOf, grownGenreAdmits, isGrownGenreBody, type GenreReader } from './grown-genre.js';
import { kitReadable } from './kit.js';

/** What the rules read of a stored part. */
export interface ShelfPart { kind: string; body: Record<string, unknown>; proposed_by_owner: string; status: string }

/** Who reads the shelf, resolved once per listing: the identity, its owner's GHII and the genre reader. */
export interface ShelfReader { reader: string | null; ownerGhii: string | null; genre: GenreReader }

/** The reader behind an identity; null for a reader with no session. */
export async function shelfReaderOf(storage: Storage, config: AimeatConfig, reader: string | null): Promise<ShelfReader> {
  const ownerGhii = reader === null ? null
    : !reader.includes('#') ? reader : (await resolveAppOwnerScope(storage, config, reader))?.ownerGhii ?? null;
  return { reader, ownerGhii, genre: await genreReaderOf(storage, config, reader) };
}

/** False for a genre grown out of an app whose audience does not admit this reader; true for every other part. */
export async function genreShownTo(storage: Storage, config: AimeatConfig, part: ShelfPart, reader: GenreReader): Promise<boolean> {
  if (part.kind !== 'genre' || !isGrownGenreBody(part.body)) return true;
  return grownGenreAdmits(storage, config, part.proposed_by_owner, part.body, reader);
}

/** Whether a listing shows this part to this reader. The part's status is the listing's own filter. */
export async function partShownTo(storage: Storage, config: AimeatConfig, part: ShelfPart, reader: ShelfReader): Promise<boolean> {
  if (part.kind === 'component' && !componentBench(part.body).passes) return false;
  if (!(await kitReadable(storage, config.nodeId, part, reader.ownerGhii, reader.reader))) return false;
  return genreShownTo(storage, config, part, reader.genre);
}

const MB = 1024 * 1024;
/** The parts one account may hold at once, the retired ones counted, and their size together. */
export const SHELF_ACCOUNT_LIMITS = { parts: 500, bytes: 32 * MB } as const;

const textOf = (r: MemoryRecord): string => (typeof r.value === 'string' ? r.value : JSON.stringify(r.value));

/** The account that proposed a stored part, or null when the record is not readable. */
function proposerOf(text: string): string | null {
  try { return (JSON.parse(text) as { proposed_by_owner?: string }).proposed_by_owner ?? null; }
  // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable record names no account, so it counts for none
  catch { return null; }
}

/** The same records in the same order, with those `owner` proposed before all others. */
export function proposedByFirst(records: MemoryRecord[], owner: string): MemoryRecord[] {
  const first = new Set(records.filter(r => proposerOf(textOf(r)) === owner));
  return [...first, ...records.filter(r => !first.has(r))];
}

/**
 * Refuse a proposal that takes its account past the ceiling. `records` are the stored parts and `value`
 * the text about to be stored under `key`. An update of the account's own part is never refused on the
 * number, and on the size only when it grows. Proposals sent at the same moment are counted apart, so an
 * account may end a few parts over the ceiling and no further.
 */
export function assertShelfRoom(records: MemoryRecord[], ownerGhii: string, key: string, value: string): void {
  let parts = 0;
  let bytes = 0;
  let before = 0;
  for (const r of records) {
    const text = textOf(r);
    if (proposerOf(text) !== ownerGhii) continue;
    if (r.key === key) { before = Buffer.byteLength(text); continue; }
    parts++;
    bytes += Buffer.byteLength(text);
  }
  const size = Buffer.byteLength(value);
  const overParts = before === 0 && parts >= SHELF_ACCOUNT_LIMITS.parts;
  const overBytes = size > before && bytes + size > SHELF_ACCOUNT_LIMITS.bytes;
  if (!overParts && !overBytes) return;
  throw new DesignBookError('QUOTA_EXCEEDED',
    `One account holds at most ${SHELF_ACCOUNT_LIMITS.parts} parts and ${SHELF_ACCOUNT_LIMITS.bytes / MB} MB of parts in the Design Book, retired ones included. `
    + 'Delete the parts nobody uses (DELETE /v1/designbook/{id}), then propose this one again.', 413);
}
