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
 *   partsPlace(ext, actor, nodeId) · storePackagePrompts(...) · seedUntouched(record, name) · partsPublicRefusal(deps, ext, isOperator) · moveCortexParts(deps, ext, to)
 * @usage
 *   const place = partsPlace(ext, actor, config.nodeId);
 *   await storage.setMemory({ key, ownerGaii: place.owner, visibility: place.level, ... });
 * @version-history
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
import { idStemOf } from '../component/address.js';
import { publicBoardCeiling, type BoardWriteRefusal } from '../boards/write.js';
import { accountPrincipals } from '../db/owner-identity.js';
import { emitChange } from '../event-bus.js';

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
  const recorded = ext.activationArtifacts.partsOwner;
  return [...new Set([
    ...await accountPrincipals(storage, ext.installedBy), `${localAccountName(ext.installedBy)}@${config.nodeId}`, ...(recorded ? [recorded] : []),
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
  const move = async (record: MemoryRecord, owner: string): Promise<void> => {
    await storage.setMemory({ ...record, ownerGaii: owner, visibility: level, version: record.version + 1 });
    if (owner !== record.ownerGaii) await storage.deleteMemory(record.ownerGaii, record.key);
  };

  for (const key of [...made.promptKeys, ...made.ontologyKeys]) {
    for (const holder of holders) {
      const record = await storage.getMemory(holder, key);
      if (record && (record.visibility === 'public') === (to === 'private')) await move(record, target(holder));
    }
  }

  const seeds = new Map(ext.components.flatMap(c => (c.type === 'seed-data' ? c.entries.map(e => [e.key, e.value] as const) : [])));
  // A key the activation left to the person's own record is not among `seedDataKeys`: an active cortex
  // that goes public makes its seed at the public address, as an activation of a public cortex does.
  const seedKeys = new Set([...made.seedDataKeys, ...(ext.status === 'active' && to === 'public' ? seeds.keys() : [])]);
  for (const key of seedKeys) {
    let kept = false;
    let open = false;
    for (const holder of holders) {
      const record = await storage.getMemory(holder, key);
      if (!record) continue;
      if (!isPartOf(record, ext.name)) { kept = true; continue; }
      if (to === 'private') {
        if (record.visibility !== 'public') continue;
        // The person keeps a record of their own under this key: the seed closes where it is.
        const taken = target(holder) !== holder && await storage.getMemory(target(holder), key);
        // A public seed keeps its first created time through every activation, so its times do not say
        // who wrote it last. Only an activation writes under a bare name; under a full identity the
        // manifest's own value says it is still the seed. Such a row closes as seedUntouched reads one.
        const isSeed = !holder.includes('@') || isDeepStrictEqual(record.value, seeds.get(key));
        await move(isSeed ? { ...record, createdAt: record.updatedAt } : record, taken ? holder : target(holder));
      } else if (record.visibility === 'public') open = true;
      else if (seedUntouched(record, ext.name)) { await move(record, target(holder)); open = true; }
      else kept = true;
    }
    // Edited since, or the person's own from the start: that row stays theirs, and the public address
    // gets the seed.
    if (to === 'public' && kept && !open && seeds.has(key)) {
      const now = new Date().toISOString();
      await storage.setMemory({
        key, ownerGaii: bare, value: seeds.get(key), visibility: 'public', tags: ['cortex', 'seed-data', ext.name], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      });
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
