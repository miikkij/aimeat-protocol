/**
 * @file src/services/cortex/parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may see what an activated cortex made: its seed data, prompts and ontologies (memory
 *   records), its actions and its boards.
 *
 *   THE RULE (Jouni, 2026-12-25). The setting cortex.private_parts decides. Off, the default: an
 *   activation writes every memory part `public` and lists every action, whatever the cortex's own
 *   visibility says, because an app's visitors may read them. On: the parts of a cortex take the cortex's
 *   own visibility.
 *
 *   WHICH CORTEX. One installed while the setting is on carries `partsFollowVisibility`, and keeps it when
 *   the setting is turned off later: what is private stays private. A record without the mark keeps its
 *   parts public when the setting is turned on, through an activation, a redeploy and a package update.
 *   Its account decides by setting the visibility, also to the value it has: the parts then take it and
 *   the record gets the mark. A cortex the node ships is everybody's to read whatever its visibility says
 *   (canSeeCortex), so its parts stay public.
 *
 *   WHERE A PART LIVES. A public memory part keeps the address it always had, the activating principal as
 *   the token names it: the bare account name for a person (`/v1/memory/alice/<key>`). A private one is
 *   stored at level `owner` under the installer's full identity, because a record of the bare name that is
 *   not public is found by nobody, its account included; the account still reads it at the first address
 *   (routes/memory/public-read.ts). When an operator activates another person's private cortex, the parts
 *   are that person's.
 *
 *   SEED DATA IS THE PERSON'S ONCE THEY EDIT IT. A private seed row has the key and the holder the
 *   person's own writes have, so an activation writes it only while nobody has written it since the last
 *   one (seedUntouched), and an edited row never goes public with the cortex: a fresh seed does.
 * @structure partsArePrivate(ext) · newCortexMark(config) · visibilityDecidesParts(config, ext) ·
 *   partsPlace(ext, actor, nodeId) · storePackagePrompts(...) · seedUntouched(record, name) · storeSeed(...) ·
 *   partsPublicRefusal(deps, ext, isOperator) · moveCortexParts(deps, ext, to)
 * @usage
 *   const place = partsPlace(ext, actor, config.nodeId);
 *   await storage.setMemory({ key, ownerGaii: place.owner, visibility: place.level, ... });
 * @version-history
 *   v1.1.2 — 2026-12-26 — keptPartsHolders: a part an operator's activation stored is moved with the others.
 *   v1.1.1 — 2026-12-26 — A part is written again only while nobody wrote it meanwhile (rewritePart, storeSeed), so
 *     an edit made at the same moment as an activation or a change of visibility stays.
 *   v1.1.0 — 2026-12-26 — The setting cortex.private_parts (off) decides whether a new cortex gets the mark
 *     and whether setting the visibility moves the parts of one without it (Jouni, 2026-12-25).
 *   v1.0.0 — 2026-12-25 — Initial (Jouni, 2026-12-25).
 */
import { isDeepStrictEqual } from 'node:util';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord, MemoryRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { logger } from '../../utils/logger.js';
import { idStemOf } from '../component-address/address.js';
import { publicBoardCeiling, type BoardWriteRefusal } from '../boards/write.js';
import { accountPrincipals } from '../owner-scope/owner-identity.js';
import { emitChange } from '../event-bus.js';
import { CAS_ATTEMPTS, casPause } from '../record-cas.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Marked = Pick<CortexExtensionRecord, 'installedBy'> & Partial<Pick<CortexExtensionRecord, 'visibility' | 'partsFollowVisibility'>>;

/** Are the parts an activation of this cortex makes for the installing account only? */
export function partsArePrivate(ext: Marked): boolean {
  return ext.partsFollowVisibility === true && ext.visibility !== 'public' && !isNodeSeedLock(ext.installedBy);
}

/** The mark a cortex made now gets, by the setting; an install, a redeploy that creates and a package ask it. */
export const newCortexMark = (config: Pick<AimeatConfig, 'cortexPrivateParts'>): { partsFollowVisibility?: true } =>
  (config.cortexPrivateParts ? { partsFollowVisibility: true } : {});

/** Do the parts of this cortex take the visibility its account sets now? */
export const visibilityDecidesParts = (config: Pick<AimeatConfig, 'cortexPrivateParts'>, ext: Marked): boolean =>
  (ext.partsFollowVisibility === true || config.cortexPrivateParts) && !isNodeSeedLock(ext.installedBy);

export interface PartsPlace {
  /** The principal the memory parts and the boards are stored under, and the memory parts' level. */
  owner: string;
  level: 'public' | 'owner';
  /** The identity the actions are published under. */
  provider: string;
}

/** Under whom, and at which level, an activation by `actor` writes the parts of `ext`. */
export function partsPlace(ext: Marked, actor: { gaii: string; identity: string }, nodeId: string): PartsPlace {
  if (!partsArePrivate(ext)) return { owner: actor.gaii, level: 'public', provider: actor.identity };
  const installer = localAccountName(ext.installedBy);
  const holder = localAccountName(actor.identity) === installer ? actor.identity : `${installer}@${nodeId}`;
  return { owner: holder, level: 'owner', provider: holder };
}

/** The `partsHolders` of the record: those it has, and `storedNow` when it is not the installer's bare name. */
export function keptPartsHolders(
  ext: Pick<CortexExtensionRecord, 'installedBy' | 'activationArtifacts'>, storedNow?: string,
): { partsHolders?: string[] } {
  const holders = new Set(ext.activationArtifacts.partsHolders ?? []);
  if (storedNow && storedNow !== ext.installedBy) holders.add(storedNow);
  return holders.size ? { partsHolders: [...holders] } : {};
}

/** Write the prompts of a package's cortex part where `place` says, and answer their keys. */
export async function storePackagePrompts(
  storage: Storage, name: string, components: ReadonlyArray<Record<string, unknown>>, place: PartsPlace, now: string,
): Promise<string[]> {
  const keys: string[] = [];
  for (const comp of components) {
    if (comp.type !== 'prompt' || !comp.name) continue;
    const key = `__cortex__/${name}/prompts/${comp.name as string}`;
    await storage.setMemory({
      key,
      ownerGaii: place.owner,
      value: { name: comp.name, content: comp.content, variables: comp.variables },
      visibility: place.level,
      tags: ['cortex', 'prompt', name],
      ttlHours: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    keys.push(key);
  }
  return keys;
}

const isPartOf = (record: MemoryRecord, name: string): boolean =>
  !!record.tags?.includes('cortex') && record.tags.includes(name);

/** A seed row nobody has written since an activation did: an activation sets both times to one moment. */
export function seedUntouched(record: MemoryRecord, name: string): boolean {
  return isPartOf(record, name) && record.createdAt === record.updatedAt;
}

/**
 * Write one seed row where `place` says, and answer false when the account keeps the key as its own. A
 * private seed has the key and the holder the person's own records have: one they wrote, or a seed they
 * changed since, stays as it is. Each try reads the row again, so an edit made meanwhile is seen.
 */
export async function storeSeed(
  storage: Storage, name: string, entry: { key: string; value: unknown }, place: Pick<PartsPlace, 'owner' | 'level'>, now: string,
): Promise<boolean> {
  const isPrivate = place.level === 'owner';
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const before = await storage.getMemory(place.owner, entry.key);
    if (isPrivate && before && !seedUntouched(before, name)) return false;
    const record: MemoryRecord = {
      key: entry.key, ownerGaii: place.owner, value: entry.value, visibility: place.level, tags: ['cortex', 'seed-data', name], ttlHours: null,
      version: before ? before.version + 1 : 1, createdAt: before && !isPrivate ? before.createdAt : now, updatedAt: now,
    };
    if (before ? await storage.setMemoryIfVersion(record, before.version) : await storage.createMemoryIfAbsent(record)) return true;
  }
  throw new Error(`The seed record ${entry.key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** Where a part goes, and as what. `onlyNew`: never over a record that is there already. */
interface PartMove { owner: string; record: MemoryRecord; onlyNew?: boolean }

/**
 * Write one part again as `change` says of the stored record, under its holder or under another one, only
 * while nobody wrote it meanwhile; after a conflict the record is read and `change` asked again. A part that
 * moves is written at its new holder before it leaves the old one, and taken back from there when the old
 * one changed in between.
 */
async function rewritePart(
  storage: Storage, holder: string, key: string, change: (record: MemoryRecord) => PartMove | null | Promise<PartMove | null>,
): Promise<void> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const before = await storage.getMemory(holder, key);
    const move = before && await change(before);
    if (!before || !move) return;
    const next: MemoryRecord = { ...move.record, ownerGaii: move.owner, version: before.version + 1 };
    if (move.owner === holder) {
      if (await storage.setMemoryIfVersion(next, before.version)) return;
      continue;
    }
    const there = await storage.getMemory(move.owner, key);
    if (there && move.onlyNew) continue;
    const made = there ? await storage.setMemoryIfVersion({ ...next, version: there.version + 1 }, there.version) : await storage.createMemoryIfAbsent(next);
    if (!made) continue;
    if (await storage.deleteMemoryIfVersion(holder, key, before.version)) return;
    if (there) await storage.setMemoryIfVersion({ ...there, version: made.version + 1 }, made.version);
    else await storage.deleteMemoryIfVersion(move.owner, key, made.version);
  }
  throw new Error(`The record ${key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

type BoardTemplate = Extract<CortexExtensionRecord['components'][number], { type: 'board-template' }>;

/** The level the manifest gives a board of this cortex, or null when no component made it. */
function templateLevel(ext: Pick<CortexExtensionRecord, 'name' | 'components'>, boardId: string): BoardTemplate['visibility'] | null {
  const comp = ext.components.find((c): c is BoardTemplate => c.type === 'board-template' && boardId === `cortex-${idStemOf(ext.name)}-${c.name}`);
  return comp ? comp.visibility : null;
}

/** The boards of `ext` that open to everybody when the cortex goes public. */
async function boardsToOpen(storage: Storage, ext: CortexExtensionRecord, holders: ReadonlySet<string>): Promise<string[]> {
  const out: string[] = [];
  for (const id of ext.activationArtifacts.boardIds) {
    const board = await storage.getBoard(id);
    if (board && holders.has(board.ownerGaii) && isClosedByMove(board, holders) && templateLevel(ext, id) === 'public') out.push(id);
  }
  return out;
}

/** Private, or shared with its own keeper alone (closeBoard): not a level a person chose for others. */
const isClosedByMove = (board: { visibility: string; allowedGaiis: string[] }, holders: ReadonlySet<string>): boolean =>
  board.visibility === 'private' || (board.visibility === 'shared' && board.allowedGaiis.length > 0 && board.allowedGaiis.every(g => holders.has(g)));

/** Every principal a part of this cortex may be stored under. */
async function partHolders({ storage, config }: Deps, ext: CortexExtensionRecord): Promise<string[]> {
  return [...new Set([
    ...await accountPrincipals(storage, ext.installedBy), `${localAccountName(ext.installedBy)}@${config.nodeId}`, ...(ext.activationArtifacts.partsHolders ?? []),
  ])];
}

/**
 * Why this cortex may not go public now, or null: its boards open with it, and they count against the
 * number of public boards one account may keep. Asked before anything is written.
 */
export async function partsPublicRefusal(deps: Deps, ext: CortexExtensionRecord, isOperator: boolean): Promise<BoardWriteRefusal | null> {
  if (!visibilityDecidesParts(deps.config, ext)) return null;
  const open = await boardsToOpen(deps.storage, ext, new Set(await partHolders(deps, ext)));
  if (!open.length) return null;
  return publicBoardCeiling(deps, { gaii: `${localAccountName(ext.installedBy)}@${deps.config.nodeId}`, roles: isOperator ? ['operator'] : [] }, 'public', open.length);
}

/**
 * Give the parts an activation already made the visibility the cortex now has. `ext` is the record as it
 * stood. A part the person gave another level themselves keeps it.
 */
export async function moveCortexParts(deps: Deps, ext: CortexExtensionRecord, to: 'public' | 'private'): Promise<void> {
  const { storage, config } = deps;
  const made = ext.activationArtifacts;
  const holders = await partHolders(deps, ext);
  const bare = localAccountName(ext.installedBy);
  const full = `${bare}@${config.nodeId}`;
  // A private part goes from a bare name (the installer's or an operator's) to the installer's identity.
  const target = (holder: string): string => (to === 'private' ? (holder.includes('@') ? holder : full) : (holder === full ? bare : holder));
  const level = to === 'private' ? 'owner' as const : 'public' as const;

  for (const key of [...made.promptKeys, ...made.ontologyKeys]) {
    for (const holder of holders) {
      await rewritePart(storage, holder, key, record =>
        ((record.visibility === 'public') === (to === 'private') ? { owner: target(holder), record: { ...record, visibility: level } } : null));
    }
  }

  const seeds = new Map(ext.components.flatMap(c => (c.type === 'seed-data' ? c.entries.map(e => [e.key, e.value] as const) : [])));
  // A key the activation left to the person's own record is not among `seedDataKeys`: an active cortex
  // that goes public makes its seed at the public address, as an activation of a public cortex does.
  const seedKeys = new Set([...made.seedDataKeys, ...(ext.status === 'active' && to === 'public' ? seeds.keys() : [])]);
  for (const key of seedKeys) {
    const kept = new Set<string>();
    const open = new Set<string>();
    for (const holder of holders) {
      await rewritePart(storage, holder, key, async (record): Promise<PartMove | null> => {
        kept.delete(holder);
        open.delete(holder);
        if (!isPartOf(record, ext.name)) { kept.add(holder); return null; }
        if (to === 'private') {
          if (record.visibility !== 'public') return null;
          // The person keeps a record of their own under this key: the seed closes where it is.
          const taken = target(holder) !== holder && await storage.getMemory(target(holder), key);
          // A public seed keeps its first created time through every activation, so its times do not say
          // who wrote it last. Only an activation writes under a bare name; under a full identity the
          // manifest's own value says it is still the seed. Such a row closes as seedUntouched reads one.
          const isSeed = !holder.includes('@') || isDeepStrictEqual(record.value, seeds.get(key));
          return { owner: taken ? holder : target(holder), record: { ...record, visibility: level, ...(isSeed ? { createdAt: record.updatedAt } : {}) }, onlyNew: true };
        }
        if (record.visibility !== 'public' && !seedUntouched(record, ext.name)) { kept.add(holder); return null; }
        open.add(holder);
        return record.visibility === 'public' ? null : { owner: target(holder), record: { ...record, visibility: level } };
      });
    }
    // Edited since, or the person's own from the start: that row stays theirs, and the public address
    // gets the seed.
    if (to === 'public' && kept.size && !open.size && seeds.has(key)) {
      await storeSeed(storage, ext.name, { key, value: seeds.get(key) }, { owner: bare, level: 'public' }, new Date().toISOString());
    }
  }

  const providers = made.actionProvider ? [made.actionProvider] : holders;
  for (const id of made.actionIds) {
    for (const provider of providers) {
      if (!await storage.updateAction(id, provider, { visibility: to })) continue;
      // Its entry in the capability directory; the next scan writes one for a public action.
      const entry = to === 'private' ? await storage.getCapability(`action:${provider}:${id}`) : null;
      if (entry?.source.type === 'action') await storage.deleteCapability(entry.id);
    }
  }

  const mine = new Set(holders);
  if (to === 'public') {
    for (const id of await boardsToOpen(storage, ext, mine)) await storage.updateBoardVisibility(id, 'public');
  } else {
    for (const id of made.boardIds) await closeBoard(storage, id, mine, full);
  }

  logger.info('cortex parts follow the visibility', { extension: ext.name, visibility: to });
  for (const domain of ['memory', 'actions', 'boards', 'capabilities']) emitChange(domain);
}

/**
 * Close a public board. One kept under a bare account name (every person's cortex board before the mark)
 * is not reached by its account while private, so it is shared with that account alone.
 */
async function closeBoard(storage: Storage, id: string, holders: ReadonlySet<string>, full: string): Promise<void> {
  const board = await storage.getBoard(id);
  if (!board || !holders.has(board.ownerGaii) || board.visibility !== 'public') return;
  if (board.ownerGaii.includes('@')) { await storage.updateBoardVisibility(id, 'private', undefined, 'public'); return; }
  await storage.changeBoardMembers(id, { add: [full], remove: [], max: board.allowedGaiis.length + 1 });
  await storage.updateBoardVisibility(id, 'shared', undefined, 'public');
}
