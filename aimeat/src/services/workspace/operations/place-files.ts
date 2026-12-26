/**
 * @file src/services/workspace/operations/place-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file a workspace record references stays with the organism when its uploader's
 *   account is erased or the uploader leaves. A picture embedded in a document is part of that
 *   document: a document that stays with a missing picture is a broken document (ruled by the
 *   developer on 2026-12-05). The file's row is held by the identity that uploaded it, and the
 *   erasure deletes by that identity, so the file went with the account while the document stayed.
 *
 *   POSITIVE EVIDENCE ONLY. A file moves only when a record in the organism's key space references
 *   it: the address `/v1/pub/<holder>/<key>` in any string of a value (an embedded image, a link, an
 *   attachment field; services/record-files.ts), or a name in the `files` map of an HTML page
 *   (services/html-page.ts). Published copies, drafts and history rows (`.version.N`) are all read.
 *   A file of the person that no such record references is not touched, and goes with the account.
 *
 *   WHO COULD READ IT BEFORE READS IT AFTER, AND NOBODY ELSE. A file moves when the place could
 *   already read it: bound to a workspace of this organism, visible to this organism, to the node's
 *   accounts, or public. A file the person referenced from their OWN record is bound to that
 *   record's workspace first, by the rule every save applies (bindFileToWorkspace). A private file
 *   that only somebody else's record links was never the place's to read: it stays the person's and
 *   goes with the account. The visibility and the workspace binding do not change in the move, so
 *   the same readers open it: the workspace's members, never a non-member, and the public only when
 *   the file was public already.
 *
 *   OWNERSHIP IS THE ROW. The bytes are in the row, or in an object the row names (`blobRef`,
 *   storage/blob/blob-types.ts), whose key names no account. So the move re-points the row
 *   (storage reassignStorageFile) and moves no bytes, with one exception: bytes in a store the
 *   PERSON connected (`owner:<ghii>`) are theirs to disconnect and go with their account, so those
 *   are first moved into the node's own store, or the database, by the existing move
 *   (relocateStorageFile). A file that cannot be brought in stays the person's.
 *
 *   THE ADDRESS IS REWRITTEN, IN THE SAME TRANSACTION. Every reference in the organism's records is
 *   rewritten to the file's new address under `organism:<id>`. The alternative, keeping the old
 *   address alive as an alias, would leave a lookup keyed by an account name that is released for
 *   reuse: the next holder of the name could put a file behind it. At an erasure, an address of the
 *   erased account whose file did not move is rewritten to the erasure's pseudonym for the same
 *   reason, so it points at nobody.
 * @structure rewriteRow(storage, rec, patch) · rewriteRowOnVersion(storage, rec, patchOf, changed) ·
 *   rewriteBinnedRow(storage, rec, patchOf, changed) ·
 *   keepDecisions(deps, changed, last) · keepPlaceFiles(deps, who, orgId, { ownRowKeys, pseudonym }) ·
 *   filesSharedPlacesUse(storage, who)
 * @usage await keepPlaceFiles({ storage, config }, who, orgId, { ownRowKeys, pseudonym });   // from place-held.ts, after the rows moved
 * @version-history
 *   2026-12-27 — rewriteBinnedRow: the same for a record in the bin, which stays there (security review portion 80).
 *   2026-12-25 — Both scans page by the last row read, so a record another writer deletes between two pages
 *     hides no other record (security review portion 59, F-bc9dc1a667).
 *   2026-12-24 — filesSharedPlacesUse: which of a person's files shared places show, for a home move, which
 *     removes the person's files and leaves the places (security review portion 53).
 *   2026-12-23 — A rewritten address does not end a release of the record's content risk marks
 *     (keepDecisions; security review portion 41).
 *   2026-12-13 — keepPlaceFiles rewrites each record's addresses on the version it read, and again on
 *     the record as it is when another write came first (rewriteRowOnVersion); it wrote back the value
 *     read before the file move, over a member's edit made meanwhile (coherence review 2026-12-13, C6).
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { randomUUID, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord, StorageFileRecord } from '../../../storage/interface.js';
import { parseBlobRef } from '../../../storage/blob/blob-types.js';
import { relocateStorageFile } from '../../../storage/blob/file-store-wrap.js';
import { logger } from '../../../utils/logger.js';
import { decodeUriSegment } from '../../../utils/uri-decode.js';
import { organismNamespace, isOrganismNamespace } from '../../place/own-namespace.js';
import { bindFileToWorkspace } from '../../record-files.js';
import { keepDecisionOverNodeWrite, type NodeWrite } from '../../content/risk-node-write.js';
import { fileTarget } from '../../classification/labels.js';
import { nodeTarget } from '../../file-store/file-store-resolver.js';
import { CAS_ATTEMPTS } from '../../record-cas.js';

type Deps = { storage: Storage; config: AimeatConfig };
interface Who { name: string; ghii: string; identities: string[] }

/** `/v1/pub/<holder>/<key>`, as services/record-files.ts reads it: the key ends at whitespace, a
 *  quote, a bracket, or the query or fragment of a versioned address. */
const PUB_URL_RE = /\/v1\/pub\/([^/\s"'<>()[\]?#]+)\/([^\s"'<>()[\]?#]+)/g;

/** Records of an organism's key space read in one page. */
const SCAN_PAGE = 200;

/** A path with each part decoded; a part that is not valid percent-encoding stays as written (utils/uri-decode.ts answers null for it). */
const decodePath = (path: string): string => path.split('/').map(s => decodeUriSegment(s) ?? s).join('/');
const encodePath = (key: string): string => key.split('/').map(encodeURIComponent).join('/');
const pubAddress = (holder: string, key: string): string => `/v1/pub/${encodeURIComponent(holder)}/${encodePath(key)}`;
const fileId = (holder: string, key: string): string => `${holder}\u0000${key}`;

/**
 * Which of the person's files the records of shared places show, as a question by holder and key: the
 * organisms the person belongs to or holds rows in, and the two references keepPlaceFiles reads (an
 * address in any string, a bare name in the `files` map of a page the person wrote). A home move asks
 * it before it removes the person's files from the old home, where those records stay.
 */
export async function filesSharedPlacesUse(storage: Storage, who: Who): Promise<(holder: string, key: string) => boolean> {
  const orgs = new Set((await storage.listMembershipsByGhii(who.name)).map(m => m.organismId));
  for (const identity of who.identities) {
    for (const row of await storage.listMemoryMeta(identity, { prefix: 'organism.', archived: 'include' })) {
      const id = row.key.split('.')[1];
      if (id) orgs.add(id);
    }
  }
  const mine = new Set(who.identities);
  const used = new Set<string>();
  for (const orgId of orgs) {
    // Each page begins after the last row of the one before it, so a record deleted meanwhile hides no other.
    for (let after: { key: string; ownerGaii: string } | undefined; ;) {
      const { items } = await storage.listAllMemory({ prefix: `organism.${orgId}.`, limit: SCAN_PAGE, after, archived: 'include' });
      for (const rec of items) {
        for (const m of JSON.stringify(rec.value ?? null).matchAll(PUB_URL_RE)) {
          const holder = decodePath(m[1]!);
          if (mine.has(holder) || holder === who.name) used.add(fileId(holder === who.name ? who.ghii : holder, decodePath(m[2]!.replace(/\\+$/, ''))));
        }
        const files = (rec.value as { files?: unknown } | null)?.files;
        if (!mine.has(rec.ownerGaii) || !files || typeof files !== 'object') continue;
        for (const ref of Object.values(files as Record<string, unknown>)) {
          if (typeof ref !== 'string' || !ref || ref.includes('/v1/')) continue;
          // The page host reads a bare name against the page's writer; any of the person's identities may hold it.
          for (const identity of mine) used.add(fileId(identity, ref.split(/[?#]/)[0]!.replace(/^\/+/, '')));
        }
      }
      if (items.length < SCAN_PAGE) break;
      after = items.at(-1);
    }
  }
  return (holder, key) => used.has(fileId(holder, key));
}

/** Every string of a value, with a way to replace it, to a bounded depth. */
function mapStrings(value: unknown, fn: (s: string, path: string[]) => string, path: string[] = [], depth = 0): unknown {
  if (typeof value === 'string') return fn(value, path);
  if (depth > 10 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v, i) => mapStrings(v, fn, [...path, String(i)], depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, mapStrings(v, fn, [...path, k], depth + 1)]));
}

/**
 * Rewrite a row in place: the same content with another writer tag, another address or a pseudonym
 * in an identity field. setMemory archives the value it replaces when the key is trackable; that
 * entry is not an earlier version of the content (and at an erasure it would keep the name), so it
 * is taken out again.
 */
export async function rewriteRow(storage: Storage, rec: MemoryRecord, patch: { value?: unknown; tags?: string[] }): Promise<void> {
  await storage.setMemory({ ...rec, ...patch });
  if (rec.trackable) await storage.deleteMemoryHistoryVersion(rec.ownerGaii, rec.key, rec.version);
}

/**
 * rewriteRow on the version the row was read at. `patchOf` makes the change from the row as it is
 * (null: nothing to change); when another write lands between the read and this write, the row is
 * read again and `patchOf` runs on it, so that write is kept and the change is made on top of it.
 * keepPlaceFiles reads every record before it moves the files, which can take a while, and wrote the
 * value it had read back over a member's edit made meanwhile (coherence review 2026-12-13, C6).
 * Answers whether the row was rewritten; false when it is gone, needs no change, or other writes
 * came first every time. A value that changed is put into `changed`, for keepDecisions.
 */
export async function rewriteRowOnVersion(
  storage: Storage, rec: MemoryRecord, patchOf: (cur: MemoryRecord) => { value?: unknown; tags?: string[] } | null, changed: NodeWrite[],
): Promise<boolean> {
  let cur: MemoryRecord | null = rec;
  for (let attempt = 0; attempt < CAS_ATTEMPTS && cur; attempt++) {
    const patch = patchOf(cur);
    if (!patch) return false;
    if (await storage.setMemoryIfVersion({ ...cur, ...patch }, cur.version)) {
      if (cur.trackable) await storage.deleteMemoryHistoryVersion(cur.ownerGaii, cur.key, cur.version);
      if ('value' in patch && JSON.stringify(patch.value) !== JSON.stringify(cur.value)) {
        changed.push({ subject: { kind: 'memory', owner: cur.ownerGaii, key: cur.key }, before: cur.value, after: patch.value });
      }
      return true;
    }
    cur = await storage.getMemory(rec.ownerGaii, rec.key);
  }
  if (cur) logger.warn('place-files: other writes overtook every rewrite of a record; its addresses were left as they are', { key: rec.key });
  return false;
}

/**
 * rewriteRowOnVersion for a record in the deleted-memory bin: it stays there, deleted when and by whom it
 * was. One that was restored between the read and this write is rewritten as the live record it is again.
 */
export async function rewriteBinnedRow(
  storage: Storage, rec: MemoryRecord, patchOf: (cur: MemoryRecord) => { value?: unknown; tags?: string[] } | null, changed: NodeWrite[],
): Promise<boolean> {
  const patch = patchOf(rec);
  if (!patch) return false;
  if (await storage.rewriteBinnedMemory({ ...rec, ...patch })) return true;
  const live = await storage.getMemory(rec.ownerGaii, rec.key);
  return live ? rewriteRowOnVersion(storage, live, patchOf, changed) : false;
}

/** How many changed values wait in memory before their content risk decisions are taken along. */
const DECISIONS_PAGE = 50;

/**
 * An address or an identity field changed in these rows and no words did: what a person decided on
 * their content risk marks stays (services/content/risk-node-write.ts). One write per page of rows;
 * `last` for what is left.
 */
export async function keepDecisions(deps: Deps, changed: NodeWrite[], last = false): Promise<void> {
  if (changed.length && (last || changed.length >= DECISIONS_PAGE)) await keepDecisionOverNodeWrite(deps, changed.splice(0));
}

/** A key the organism does not hold yet: the same key, else the key with a short random part before its extension. */
function freshKey(key: string): string {
  const dot = key.lastIndexOf('.');
  const slash = key.lastIndexOf('/');
  const tail = randomBytes(3).toString('hex');
  return dot > slash + 1 ? `${key.slice(0, dot)}-${tail}${key.slice(dot)}` : `${key}-${tail}`;
}

/**
 * Keep the files the organism's records reference. Run after the departing account's rows moved to
 * the organism and before their identity fields are scrubbed (the scrub turns the addresses that are
 * left into the pseudonym's). `ownRowKeys` are the keys of the rows that moved in this call: the
 * records the person wrote themselves. Returns how many files the organism took.
 */
export async function keepPlaceFiles(
  deps: Deps, who: Who, orgId: string, opts: { ownRowKeys: ReadonlySet<string>; pseudonym?: string },
): Promise<number> {
  const { storage, config } = deps;
  const ns = organismNamespace(orgId);
  const identities = new Set(who.identities);
  const namesPerson = (holder: string): boolean => identities.has(holder) || holder === who.name;
  const asIdentity = (holder: string): string => (holder === who.name ? who.ghii : holder);

  // The person's files, by identity and key. Nothing to keep when they hold none; at an erasure the
  // records are still read, because an address of theirs with no file behind it names the account.
  const held = new Map<string, StorageFileRecord>();
  for (const identity of who.identities) {
    for (const f of await storage.listStorageFiles(identity)) held.set(fileId(identity, f.key), f);
  }
  if (!held.size && opts.pseudonym === undefined) return 0;

  // 1. Read every record of the organism's key space and note what references the person's files.
  interface Ref { identity: string; key: string; own: Set<string>; any: boolean }
  const refs = new Map<string, Ref>();
  const touched: MemoryRecord[] = [];
  const note = (identity: string, key: string, rec: MemoryRecord, own: boolean): void => {
    const id = fileId(identity, key);
    const r = refs.get(id) ?? { identity, key, own: new Set<string>(), any: false };
    r.any = true;
    const ws = /^organism\.[^.]+\.w\.([^.]+)\./.exec(rec.key)?.[1];
    if (own && ws) r.own.add(`${orgId}/${ws}`);
    refs.set(id, r);
  };
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ prefix: `organism.${orgId}.`, limit: SCAN_PAGE, after, archived: 'include' });
    for (const rec of items) {
      const value = rec.value as { files?: unknown } | null;
      const map = value && typeof value === 'object' && !Array.isArray(value) && value.files && typeof value.files === 'object' ? value.files as Record<string, unknown> : null;
      const text = JSON.stringify(rec.value ?? null);
      if (!map && !text.includes('/v1/pub/')) continue;
      const own = opts.ownRowKeys.has(rec.key) && isOrganismNamespace(rec.ownerGaii, orgId);
      let hit = false;
      for (const m of text.matchAll(PUB_URL_RE)) {
        const holder = decodePath(m[1]!);
        if (!namesPerson(holder)) continue;
        // A JSON string escapes nothing a file key holds but the backslash and the quote, which end the match.
        note(asIdentity(holder), decodePath(m[2]!.replace(/\\+$/, '')), rec, own);
        hit = true;
      }
      // An HTML page's `files` map names a file by its `/v1/pub/` address (read above) or by a bare
      // key, which the page host resolves against the page's own writer (routes/page-host.ts): a bare
      // key is evidence only in a record the person wrote.
      for (const ref of Object.values(own ? map ?? {} : {})) {
        if (typeof ref !== 'string' || !ref || ref.includes('/v1/')) continue;
        const key = ref.split(/[?#]/)[0]!.replace(/^\/+/, '');
        const identity = who.identities.find(i => held.has(fileId(i, key)));
        if (identity) { note(identity, key, rec, true); hit = true; }
      }
      if (hit) touched.push(rec);
    }
    if (items.length < SCAN_PAGE) break;
    after = items.at(-1);
  }
  if (!refs.size) return 0;

  // 2. Each referenced file the place could read becomes the organism's.
  const moved = new Map<string, string>();   // fileId of the old row → the key the organism holds it under
  const writer = { principal: who.ghii, ownerName: who.name, ownerGhii: who.ghii };
  for (const ref of refs.values()) {
    if (!held.has(fileId(ref.identity, ref.key))) continue;
    // The person's own record links it: bound to that record's workspace, as a save binds it.
    for (const wsRef of ref.own) await bindFileToWorkspace(storage, writer, ref.identity, ref.key, wsRef);
    const file = await storage.getStorageFileMeta(ref.identity, ref.key);
    if (!file) continue;
    const bound = (file.workspaceRef ?? '').split(/\s+/).filter(Boolean);
    const readable = file.visibility === 'public' || file.visibility === 'members' || file.visibility === `organism:${orgId}`
      || (file.visibility === 'workspace' && bound.some(b => b.startsWith(`${orgId}/`)));
    if (!readable) continue;
    // Bytes in a store the person connected go with the person, so they come into the node first.
    if (parseBlobRef(file.blobRef)?.storeId.startsWith('owner:')) {
      // A node store that cannot be read stops the move, and with it the erasure, which rolls back.
      const target = await nodeTarget({ storage, config });
      let out = target ? await relocateStorageFile(storage, ref.identity, ref.key, target) : 'not-taken';
      if (out !== 'moved' && out !== 'already-there') {
        out = await relocateStorageFile(storage, ref.identity, ref.key, null, { maxDatabaseBytes: (config.storageMaxFileSizeMb ?? 25) * 1024 * 1024 });
      }
      if (out !== 'moved' && out !== 'already-there') {
        logger.warn('place-files: a referenced file in the person\'s own store could not be brought into the node; it stays the person\'s', { organism: orgId, outcome: out });
        continue;
      }
    }
    let toKey = ref.key;
    if (!(await storage.reassignStorageFile(ref.identity, ref.key, ns, toKey))) {
      toKey = freshKey(ref.key);
      if (!(await storage.reassignStorageFile(ref.identity, ref.key, ns, toKey))) continue;
    }
    moved.set(fileId(ref.identity, ref.key), toKey);
    // The file's classification label is addressed by its holder and key: it follows the file.
    try {
      const from = fileTarget(ref.identity, ref.key, file.workspaceRef);
      const label = await storage.getContentLabel(from);
      if (label) {
        await storage.putContentLabel({ ...label, ...fileTarget(ns, toKey, file.workspaceRef), id: randomUUID(), ownerGaii: null });
        await storage.deleteContentLabel(from);
      }
    } catch (err) {
      logger.warn('place-files: the label of a moved file did not follow it', { organism: orgId, error: String(err) });
    }
  }

  // 3. Every reference is rewritten to where the file is now. At an erasure, an address of the
  //    account whose file did not move points at the pseudonym, so no later account can fill it.
  //    Each record is written on the version read here, and made again on the record as it is when
  //    another write came first (rewriteRowOnVersion).
  const changed: NodeWrite[] = [];
  for (const rec of touched) {
    const isOwn = opts.ownRowKeys.has(rec.key) && isOrganismNamespace(rec.ownerGaii, orgId);
    const remap = (value: unknown): unknown => mapStrings(value, (s, path) => {
      if (path.length === 2 && path[0] === 'files' && !s.includes('/v1/')) {
        // A bare key in the person's own page: the file's address under the organism, which the page
        // host reads whoever holds the page later.
        if (!isOwn) return s;
        const key = s.split(/[?#]/)[0]!.replace(/^\/+/, '');
        const identity = who.identities.find(i => moved.has(fileId(i, key)));
        return identity ? pubAddress(ns, moved.get(fileId(identity, key))!) : s;
      }
      if (!s.includes('/v1/pub/')) return s;
      return s.replace(PUB_URL_RE, (whole: string, h: string, k: string) => {
        const holder = decodePath(h);
        if (!namesPerson(holder)) return whole;
        const key = decodePath(k);
        const to = moved.get(fileId(asIdentity(holder), key));
        if (to !== undefined) return pubAddress(ns, to);
        return opts.pseudonym !== undefined ? pubAddress(opts.pseudonym, key) : whole;
      });
    });
    await rewriteRowOnVersion(storage, rec, (cur) => {
      const next = remap(cur.value);
      return JSON.stringify(next) !== JSON.stringify(cur.value) ? { value: next } : null;
    }, changed);
    await keepDecisions(deps, changed);
  }
  await keepDecisions(deps, changed, true);
  if (moved.size) logger.info('place-files: an organism took over the files its records reference', { organism: orgId, files: moved.size });
  return moved.size;
}
