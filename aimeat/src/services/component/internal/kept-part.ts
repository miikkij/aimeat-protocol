/**
 * @file src/services/component/internal/kept-part.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Delete an installed part so that it can be put back. A package update deletes the old version
 *   of a part before it registers the new one, because the storage refuses a name that is taken. When the
 *   registration then fails, putBack stores the old version again, as it was.
 *
 *   What goes back is what the delete removed: the delete runs on a view of the storage that reads each row
 *   right before it removes it, so what a part is made of is decided once, in registrar.ts deleteComponent.
 *   The rows are stored again as they were read: an extension's config with its encrypted secrets and its
 *   status, a cortex with its libraries, locks, prompts, boards and actions, an app's access code and versions.
 *
 *   Not put back: an app's download count, and its oldest versions when all of them are together over
 *   KEPT_APP_BYTES; the contracts of a sold AI function, which end with it.
 * @structure KeptPart · deleteKeepingPart(deps, part) · keepingStorage · the rows of a board, a CSM and an app
 * @usage
 *   const kept = await deleteKeepingPart({ storage, config }, { type, registeredAs, ownerGhii, pkg, next: { type, content } });
 *   const out = await registerComponent(storage, input);
 *   if (!out.success && await kept.putBack(accounts)) keepTheEntry();
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import type { AimeatConfig } from '../../../config.js';
import type { AppRecord, BoardPostRecord, MemoryRecord, PackageComponentType, Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { AccountGoneError, type AccountsNow } from '../../account/late-write.js';
import { carriedOperatorState } from '../../app/publish-carry.js';
import { aggregateExtensionNow } from '../../capabilities/aggregator.js';
import { memoryComponentEntries } from '../../component-memory/package-memory-component.js';
import { filePrefix, manifestKey, versionPrefix } from '../../skill/refs.js';
import type { MayRemove } from './memory-part-removal.js';
import { joinFunctionComponent } from '../package-function-component.js';
import { deleteComponent } from '../registrar.js';

/** The versions of an app held in memory while it is replaced, together; the live one is always held. */
const KEPT_APP_BYTES = 64 * 1024 * 1024;
const PAGE = 500;

export interface KeptPart {
  /** The live row of a deleted app, read right before the delete. */
  app?: AppRecord;
  /**
   * Remove what the failed registration stored and store the old part again, in one transaction while the
   * account stands. False when there was no old part or it could not be stored, which is logged; throws
   * AccountGoneError when the account was erased meanwhile.
   */
  putBack(accounts: AccountsNow): Promise<boolean>;
}

type Undo = () => Promise<unknown>;

/** Store a memory record again as it was read, over what is under its key now. */
async function recordBack(storage: Storage, record: MemoryRecord): Promise<void> {
  const now = await storage.getMemory(record.ownerGaii, record.key);
  const stored = now
    ? await storage.setMemoryIfVersion({ ...record, version: now.version + 1 }, now.version)
    : await storage.createMemoryIfAbsent(record);
  if (!stored) throw new Error(`the record ${record.key} changed while it was put back`);
}

/** Every live post of a board with the answers under it, each before the ones that answer it. */
async function postsOf(storage: Storage, boardId: string): Promise<BoardPostRecord[]> {
  const out: BoardPostRecord[] = [];
  const pages = async (read: (cursor?: string) => Promise<BoardPostRecord[]>): Promise<BoardPostRecord[]> => {
    const all: BoardPostRecord[] = [];
    for (let page = await read(); page.length > 0; page = page.length < PAGE ? [] : await read(page[page.length - 1]!.id)) all.push(...page);
    return all;
  };
  let level = await pages(cursor => storage.listPosts(boardId, { limit: PAGE, ...(cursor ? { cursor } : {}) }));
  while (level.length > 0) {
    out.push(...level);
    const next: BoardPostRecord[] = [];
    for (let i = 0; i < level.length; i += PAGE) {
      const answered = Object.keys(await storage.replyCounts(boardId, level.slice(i, i + PAGE).map(p => p.id)));
      for (const id of answered) next.push(...await pages(cursor => storage.listReplies(boardId, id, { limit: PAGE, ...(cursor ? { cursor } : {}) })));
    }
    level = next;
  }
  return out;
}

/** The versions of an app to put back, oldest first: the live one, and the newest before it that fit. */
async function appVersionsOf(storage: Storage, ownerGaii: string, filename: string): Promise<AppRecord[]> {
  const rows: AppRecord[] = [];
  let bytes = 0;
  for (const { versionNumber, size } of await storage.listAppVersionSizes(ownerGaii, filename)) {
    bytes += size;
    if (rows.length > 0 && bytes > KEPT_APP_BYTES) break;
    const row = await storage.getApp(ownerGaii, filename, versionNumber);
    if (row) rows.unshift(row);
  }
  return rows;
}

/** A CSM with the versions it kept: created at its oldest one, then each version written over the one before. */
async function csmBack(storage: Storage, name: string): Promise<Undo | null> {
  const csm = await storage.getCsm(name);
  if (!csm) return null;
  const kept = await storage.listCsmVersions(name);
  return async () => {
    const first = kept[0];
    await storage.createCsm(first ? { ...csm, version: first.version, definition: first.definition, updatedAt: first.createdAt } : csm);
    for (const [i, previous] of kept.entries()) {
      const next = kept[i + 1];
      const written = await storage.replaceCsmVersion(name, previous.version, {
        definition: next?.definition ?? csm.definition, serviceType: csm.serviceType, semantic: csm.semantic, updatedAt: next?.createdAt ?? csm.updatedAt,
      }, previous);
      if (!written) throw new Error(`version ${previous.version} of the CSM ${name} could not be stored again`);
    }
  };
}

/** `storage` for one delete: each row a delete of a part removes is read first, and its write back noted in `undo`. */
function keepingStorage(storage: Storage, undo: Undo[], read: Pick<KeptPart, 'app'>): Storage {
  /** Read, remove, and note the way back when there was a row. */
  const keep = async <T, R>(row: T | null, remove: () => Promise<R>, back: (row: T) => Promise<unknown>): Promise<R> => {
    const out = await remove();
    if (row !== null) undo.push(() => back(row));
    return out;
  };
  const keeping: Partial<Storage> = {
    deleteExtension: async name => keep(await storage.getExtension(name), () => storage.deleteExtension(name), r => storage.createExtension(r)),
    deleteCortexExtension: async name => keep(await storage.getCortexExtension(name), () => storage.deleteCortexExtension(name), r => storage.createCortexExtension(r)),
    deleteCortexLibFile: async (name, file) =>
      keep(await storage.getCortexLibFile(name, file), () => storage.deleteCortexLibFile(name, file), text => storage.setCortexLibFile(name, file, text)),
    deleteComponentVersions: async (kind, name) => {
      const kept = [];
      for (const { version } of await storage.listComponentVersions(kind, name)) kept.push(await storage.getComponentVersion(kind, name, version));
      return keep(kept, () => storage.deleteComponentVersions(kind, name), async rows => { for (const r of rows) if (r) await storage.saveComponentVersion(r); });
    },
    deleteSchema: async (key, applyTo, account) =>
      keep(await storage.getSchema(key, applyTo, account), () => storage.deleteSchema(key, applyTo, account), r => storage.setSchema(r)),
    deleteAction: async (id, provider) => keep(await storage.getAction(id, provider), () => storage.deleteAction(id, provider), r => storage.createAction(r)),
    deleteBoard: async id => {
      const board = await storage.getBoard(id);
      const posts = board ? await postsOf(storage, id) : [];
      const readers = board ? await storage.listBoardSubscriptions(id) : [];
      return keep(board, () => storage.deleteBoard(id), async r => {
        await storage.createBoard(r);
        for (const post of posts) await storage.createPost(post);
        for (const reader of readers) await storage.createBoardSubscription(reader);
      });
    },
    deleteMemory: async (owner, key, by) => keep(await storage.getMemory(owner, key), () => storage.deleteMemory(owner, key, by), r => recordBack(storage, r)),
    deleteCapability: async id => keep(await storage.getCapability(id), () => storage.deleteCapability(id), async r => {
      await storage.deleteCapability(id);
      await storage.createCapability(r);
    }),
    deleteCsm: async name => keep(await csmBack(storage, name), () => storage.deleteCsm(name), back => back()),
    deleteMsm: async name => keep(await storage.getMsm(name), () => storage.deleteMsm(name), r => storage.createMsm(r)),
    deleteApp: async (owner, filename, version) => {
      const rows = await appVersionsOf(storage, owner, filename);
      read.app = rows.at(-1);
      return keep(rows.length > 0 ? rows : null, () => storage.deleteApp(owner, filename, version), async versions => {
        for (const row of versions) await storage.createApp({ ...row, ...carriedOperatorState(row) });
      });
    },
    deleteDependencyEdges: async (fromKind, fromRef) =>
      keep(await storage.listDependencyEdges({ fromKind, fromRef }), () => storage.deleteDependencyEdges(fromKind, fromRef),
        edges => storage.replaceDependencyEdges(fromKind, fromRef, edges)),
    // The address of an app is marked as held while the app is away, and the mark of another may run out by it.
    updateSubdomainSite: async (label, updates) =>
      keep(await storage.getSubdomainSite(label), () => storage.updateSubdomainSite(label, updates), r => storage.updateSubdomainSite(label, { heldSince: r.heldSince ?? null })),
    deleteSubdomainSite: async (label, held) => keep(await storage.getSubdomainSite(label), () => storage.deleteSubdomainSite(label, held), async r => {
      if (!await storage.getSubdomainSite(label)) await storage.createSubdomainSite(r);
    }),
  };
  return new Proxy(storage, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop in keeping) return keeping[prop as keyof Storage];
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** The records a registration of this part writes one by one, as they are now: read again after it failed, what it left is told apart. */
async function recordsOf(storage: Storage, ownerGhii: string, type: PackageComponentType, name: string, content: string): Promise<Map<string, MemoryRecord>> {
  const rows: MemoryRecord[] = [];
  const under = async (prefix: string) => { rows.push(...await storage.listMemory(ownerGhii, { prefix })); };
  const at = async (key: string) => { const r = await storage.getMemory(ownerGhii, key); if (r) rows.push(r); };
  if (type === 'memory') for (const { key } of memoryComponentEntries(content, name)) await at(key);
  if (type === 'skill') { await at(manifestKey(name)); await under(filePrefix(name)); await under(versionPrefix(name)); }
  if (type === 'cortex') await under(`__cortex__/${name}/prompts/`);
  return new Map(rows.map(r => [r.key, r]));
}

/**
 * Delete the installed part as registrar.ts deleteComponent does, keeping what is needed to put it back.
 * `next` is the version about to be registered under the same name.
 */
export async function deleteKeepingPart(
  deps: { storage: Storage; config: AimeatConfig },
  part: {
    type: PackageComponentType; registeredAs: string; ownerGhii: string;
    pkg: { config: AimeatConfig; groupId: string; instanceId: string; mayRemove?: MayRemove };
    next: { type: PackageComponentType; content: string };
  },
): Promise<KeptPart> {
  const { storage, config } = deps;
  const { type, registeredAs, ownerGhii, pkg, next } = part;
  const undo: Undo[] = [];
  const live: Pick<KeptPart, 'app'> = {};
  const removed = await deleteComponent(keepingStorage(storage, undo, live), type, registeredAs, ownerGhii, pkg);
  // One account holds one copy of a function for all its installs of the package: leaving it removes no row.
  if (type === 'function' && removed) undo.unshift(() => joinFunctionComponent(storage, ownerGhii, registeredAs, pkg));
  const read = () => recordsOf(storage, ownerGhii, next.type, registeredAs, next.content);
  const before = undo.length > 0 ? await read() : new Map<string, MemoryRecord>();

  /** What the failed registration stored, gone or as it was before it. */
  async function takeBackNew(): Promise<void> {
    // A record of these types is written over by the old part's own, or is among those read below.
    if (!['memory', 'translation', 'skill', 'function'].includes(next.type)) await deleteComponent(storage, next.type, registeredAs, ownerGhii, pkg);
    for (const [key, now] of await read()) {
      const was = before.get(key);
      if (!was) await storage.deleteMemory(ownerGhii, key);
      else if (was.version !== now.version) await recordBack(storage, was);
    }
  }

  return {
    ...live,
    async putBack(accounts) {
      if (undo.length === 0) return false;
      try {
        await takeBackNew();
        // The last row removed goes back first.
        await accounts.write(async () => { for (const back of [...undo].reverse()) await back(); });
      } catch (err) {
        if (err instanceof AccountGoneError) throw err;
        logger.error('kept-part: the old version of a part could not be put back after its update failed', { type, name: registeredAs, owner: ownerGhii, error: String(err) });
        return false;
      }
      if (type === 'extension') {
        await aggregateExtensionNow(config, storage, registeredAs).catch(err =>
          logger.warn('kept-part: the tools of the extension answer at the next refresh of the catalogue', { name: registeredAs, error: String(err) }));
      }
      return true;
    },
  };
}
