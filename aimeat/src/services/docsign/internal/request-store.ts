/**
 * @file src/services/docsign/internal/request-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where signing requests are kept and how they are changed: the reserved `sys:docsign`
 *   namespace, one key per request, and the index records that list requests by document hash and by
 *   party. Moved out of records.ts (max-file-lines), with three rules of its own:
 *
 *   A CHANGE IS WRITTEN ON THE VERSION IT WAS MADE ON (changeRequest, services/record-cas.ts). Two
 *   processes serve one database during a deploy, so the lock per request that records.ts held in one
 *   process did not keep a signature and a cancellation apart. On a conflict the change runs again on
 *   the new record, with its own checks, so it depends only on the record it is given.
 *
 *   A FULL INDEX DROPS THE NEWCOMER'S OWN ENTRIES FIRST. Anyone can make requests for a public
 *   document or name another person as a party, so an index that simply dropped its oldest entry let
 *   one account push everybody else's requests out. Each entry carries which account made it.
 *
 *   OPEN REQUESTS PER ACCOUNT ARE COUNTED (takeOpenPlace, docsign.max_open_requests). The records
 *   are in no account's storage, so nothing else bounds them.
 * @structure NS · reqKey · hashKey · partyKey · accountTag · RequestIndex · indexOf · addToIndex ·
 *   removeFromIndex · createRequestRecord · readRequest · loadRequest · changeRequest · takeOpenPlace ·
 *   identitiesOf · accountRequests · binnedRequestsBy · purgeRequest · listKeysOf ·
 *   takeBackEntries · forgetIndexes
 * @usage await changeRequest(ctx, id, (rec) => { rec.state = 'cancelled'; return rec; });
 * @version-history
 *   2026-12-25 — binnedRequestsBy pages by the last record read (security review portion 59, F-bc9dc1a667).
 *   v1.2.0 — 2026-12-23 — takeBackEntries: a request stored after the erasure of a person it names leaves
 *     no list of theirs behind (security review portion 51, change-prover).
 *   v1.1.0 — 2026-12-23 — accountRequests finds an account's requests from the requests themselves, not
 *     from the lists, for the erasure and the export (security review portion 51, change-prover).
 *   v1.0.0 — 2026-12-23 — Initial: moved from records.ts; a request is written on its version
 *     (F-1d7874b712), a full index keeps other accounts' entries (F-0da93daa62), and open requests
 *     are counted per account (F-a04381efb3). Security review portion 51.
 */
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { deletedMemoryPages } from '../../../storage/memory-pages.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { sha256Hex } from '../statement.js';
import { type DocSignRecord } from './request-types.js';
import { DocsignError, type DocsignCtx } from '../../docsign-record/errors.js';

export const NS = 'sys:docsign';
export const reqKey = (id: string): string => `docsign.req.${id}`;
export const hashKey = (sha: string): string => `docsign.hash.${sha}`;
export const partyKey = (identity: string): string => `docsign.party.${sha256Hex(identity).slice(0, 40)}`;
const openKey = (ownerGhii: string): string => `docsign.open.${sha256Hex(ownerGhii).slice(0, 40)}`;
const MAX_INDEX = 2000;

const ID_RE = /^ds-[0-9a-f-]{36}$/;

// ── indexes ──

/** Which account made a request, as an index keeps it: the same for a person and their agents. */
export const accountTag = (createdBy: string): string => sha256Hex(ownerGhiiOf(createdBy)).slice(0, 16);

/** An index record: the request ids, newest first, and the account tag of each (absent on an older entry). */
export interface RequestIndex { ids: string[]; by: Record<string, string> }

/** An index record as stored. */
export function indexOf(v: unknown): RequestIndex {
  const { ids, by } = (v ?? {}) as { ids?: unknown; by?: unknown };
  return {
    ids: Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [],
    by: by && typeof by === 'object' ? { ...(by as Record<string, string>) } : {},
  };
}

/**
 * The entry a full index gives up for the one just added at its front: the oldest of the same
 * account's own; when it has no other, the oldest of the account that has the most.
 */
function entryToDrop({ ids, by }: RequestIndex): string {
  const mine = by[ids[0]!];
  const count = new Map<string, number>();
  for (const id of ids) if (by[id]) count.set(by[id], (count.get(by[id]) ?? 0) + 1);
  const oldestOf = (tag: string | undefined) => (tag && (count.get(tag) ?? 0) > 1 ? ids.filter((id) => by[id] === tag).at(-1) : undefined);
  const most = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  return oldestOf(mine) ?? oldestOf(most) ?? ids.at(-1)!;
}

const without = (idx: RequestIndex, id: string): RequestIndex => {
  const by = { ...idx.by };
  delete by[id];
  return { ids: idx.ids.filter((x) => x !== id), by };
};

const INDEX_OPTS = { tag: 'docsign-index', visibility: 'private' as const };

/** Add `id`, made by `createdBy`, to an index on the index's version, so an id added meanwhile stays. */
export async function addToIndex(storage: Storage, key: string, id: string, createdBy: string): Promise<void> {
  await updateRecord<RequestIndex>(storage, NS, key, indexOf, (idx) => {
    if (idx.ids.includes(id)) return UNCHANGED;
    const next: RequestIndex = { ids: [id, ...idx.ids], by: { ...idx.by, [id]: accountTag(createdBy) } };
    return next.ids.length > MAX_INDEX ? without(next, entryToDrop(next)) : next;
  }, INDEX_OPTS);
}

/** Take `id` out of an index on the index's version, so an id another request added meanwhile stays. */
export async function removeFromIndex(storage: Storage, key: string, id: string): Promise<void> {
  await updateRecord<RequestIndex>(storage, NS, key, indexOf,
    (idx) => idx.ids.includes(id) ? without(idx, id) : UNCHANGED, INDEX_OPTS);
}

/** The ids an index lists; an absent index lists none. */
export const readIndex = async (storage: Storage, key: string): Promise<RequestIndex> =>
  indexOf((await storage.getMemory(NS, key))?.value);

// ── requests ──

/** The stored form of a record this service writes for the first time. */
export function newRecord(key: string, value: unknown, tag: string): MemoryRecord {
  const now = new Date().toISOString();
  return { key, ownerGaii: NS, value, visibility: 'private', tags: [tag], ttlHours: null, version: 1, createdAt: now, updatedAt: now };
}

/** Store a new request. Its id is random, so there is no record to write over. */
export async function createRequestRecord(storage: Storage, rec: DocSignRecord): Promise<void> {
  if (!await storage.createMemoryIfAbsent(newRecord(reqKey(rec.id), rec, 'docsign'))) {
    throw new Error(`a signing request ${rec.id} exists already`);
  }
}

/** A request as stored, or null. */
export async function readRequest(storage: Storage, id: string): Promise<DocSignRecord | null> {
  if (!ID_RE.test(id)) return null;
  return ((await storage.getMemory(NS, reqKey(id)))?.value as DocSignRecord | undefined) ?? null;
}

const noSuchRequest = () => new DocsignError('NOT_FOUND', 404, 'No such signing request.');

export async function loadRequest(ctx: Pick<DocsignCtx, 'storage'>, id: string): Promise<DocSignRecord> {
  const rec = await readRequest(ctx.storage, id);
  if (!rec) throw noSuchRequest();
  return rec;
}

/**
 * Read a request, change it and write it only if nobody wrote it meanwhile; on a conflict `change`
 * runs again on the record as it is then, so the checks that allow the change stand inside it. It may
 * change and return the record it is given, answer UNCHANGED, or throw to refuse. A request that is
 * gone answers NOT_FOUND. Answers the request as stored.
 */
export async function changeRequest(
  ctx: Pick<DocsignCtx, 'storage'>, id: string,
  change: (rec: DocSignRecord) => DocSignRecord | typeof UNCHANGED | Promise<DocSignRecord | typeof UNCHANGED>,
): Promise<DocSignRecord> {
  if (!ID_RE.test(id)) throw noSuchRequest();
  return (await updateRecord<DocSignRecord | null>(
    ctx.storage, NS, reqKey(id), (v) => (v as DocSignRecord | undefined) ?? null,
    (rec) => { if (!rec) throw noSuchRequest(); return change(rec); },
    { tag: 'docsign', visibility: 'private' },
  ))!;
}

// ── open requests per account ──

/**
 * Take one of the account's places for open requests, before the request is stored. The record lists
 * the ids that took a place; a closed, deleted or never stored request gives its place back when the
 * list is full and read again, so no path has to hand it back. 0 is no limit.
 */
export async function takeOpenPlace(ctx: DocsignCtx, ownerGhii: string, id: string): Promise<void> {
  const max = ctx.config.docsignMaxOpenRequests ?? 0;
  if (max <= 0) return;
  let full = false;
  await updateRecord<{ ids: string[] }>(ctx.storage, NS, openKey(ownerGhii), (v) => ({ ids: indexOf(v).ids }), async (cur) => {
    let ids = cur.ids;
    if (ids.length >= max) {
      const open: string[] = [];
      for (const x of ids) if ((await readRequest(ctx.storage, x))?.state === 'open') open.push(x);
      ids = open;
    }
    full = ids.length >= max;
    return full ? UNCHANGED : { ids: [id, ...ids] };
  }, INDEX_OPTS);
  if (full) {
    throw new DocsignError('TOO_MANY_OPEN_REQUESTS', 429,
      `You have ${max} signing requests that wait for signatures, and this server keeps at most that many open for one person. Cancel or delete the ones you no longer need, then create this one. The operator sets the number with the setting docsign.max_open_requests.`);
  }
}

/** The identities a request names that belong to the account `ownerGhii`: the person and their agents, deleted or not. */
export const identitiesOf = (rec: DocSignRecord, ownerGhii: string): string[] =>
  [...new Set([rec.createdBy, ...rec.parties.map((p) => p.identity)])].filter((i) => ownerGhiiOf(i) === ownerGhii);

/**
 * Every request the account or an agent of it made or was asked to sign, read from the requests
 * themselves. The indexes do not answer this for an erasure: an agent deleted since is in no list of
 * identities, a full index has dropped entries, and the open places are listed only when there is a limit
 * and only while a request is open. One statement: the database selects the requests whose text holds the
 * account's identity, and the exact owner part decides here, so `alice@` never answers for `malice@`.
 */
export async function accountRequests(storage: Storage, ownerGhii: string): Promise<DocSignRecord[]> {
  const rows = await storage.listAllMemoryByKeyShape(reqKey(''), '', { valueContains: ownerGhii, includeArchived: true });
  return rows.filter((r) => r.ownerGaii === NS).map((r) => r.value as DocSignRecord).filter((rec) => identitiesOf(rec, ownerGhii).length > 0);
}

/** How many deleted requests one read of the bin takes. */
const BIN_PAGE = 200;

/** The requests in the deleted-memory bin that the account or an agent of it made (deleteRequest puts them there for the grace period). */
export async function binnedRequestsBy(storage: Storage, ownerGhii: string): Promise<DocSignRecord[]> {
  const out: DocSignRecord[] = [];
  for await (const items of deletedMemoryPages(storage, { prefix: reqKey(''), ownerPrefix: NS }, BIN_PAGE)) {
    out.push(...items.filter((r) => r.ownerGaii === NS).map((r) => r.value as DocSignRecord).filter((rec) => ownerGhiiOf(rec.createdBy) === ownerGhii));
  }
  return out;
}

/** Delete a request's record for good, from the deleted-memory bin too. */
export const purgeRequest = (storage: Storage, id: string): Promise<number> => storage.deleteMemorySubtree(NS, reqKey(id));

/** The keys of the records that only list a person's requests: their own and their agents' party indexes, and the open places. */
export const listKeysOf = (ownerGhii: string, identities: Iterable<string>): string[] =>
  [...new Set([...[...identities].map(partyKey), partyKey(ownerGhii), openKey(ownerGhii)])];

/**
 * Take one request out of the lists at `keys`, which a late write made again after the erasure of the
 * account they belong to. A list with nothing left goes for good; one the name's next holder has written
 * since stays.
 */
export async function takeBackEntries(storage: Storage, keys: Iterable<string>, id: string): Promise<void> {
  for (const key of keys) {
    await removeFromIndex(storage, key, id);
    const left = await storage.getMemory(NS, key);
    if (left && !indexOf(left.value).ids.length) await storage.deleteMemorySubtree(NS, key, left.updatedAt);
  }
}

/** Delete for good the records of listKeysOf. With `writtenUpTo`, only what was last written up to that time. */
export async function forgetIndexes(storage: Storage, ownerGhii: string, identities: Iterable<string>, writtenUpTo?: string): Promise<void> {
  for (const key of listKeysOf(ownerGhii, identities)) await storage.deleteMemorySubtree(NS, key, writtenUpTo);
}
