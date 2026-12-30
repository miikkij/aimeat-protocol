/**
 * @file src/services/workspace-follow/follow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Follow one document or record of an organism workspace, stop following it, and list what a
 *   person follows. The operations behind /v1/workspace-follows and the tools aimeat_workspace_follow and
 *   aimeat_workspace_follows; the notice itself is ./notices.ts.
 *
 *   WHOSE FOLLOW. The person's, whoever sets it: an agent or an app of theirs follows FOR them, and the
 *   notice comes to the person. Both must be able to read the workspace: the caller, so an agent learns
 *   nothing of a place it is not admitted to, and the person, who gets the notice.
 *
 *   ONE ANSWER FOR WHAT THE CALLER MAY NOT SEE. A missing organism, a workspace the caller may not read
 *   and a document that is not there all answer 404 NOT_FOUND, so the call tells nobody what exists.
 *
 *   STOPPING ASKS NO ACCESS. A person who lost the right to read a workspace, or whose document is gone,
 *   still removes the follow: it is their own record.
 * @structure FollowCaller · FollowTarget · followTargetOf · FollowView · FollowOutcome · followDocument · stopFollowing · listFollows
 * @usage const r = await followDocument({ storage, config }, caller, reader, { organismId, ws, space, instanceId });
 * @version-history
 *   v1.0.2 — 2026-12-30 — An agent's page and cursor hold only what it is shown, and it hears whether a follow
 *     ended only of a document it may read (security reading of the change).
 *   v1.0.1 — 2026-12-29 — followTargetOf, moved from the REST route, so the MCP tool reads the ids alike.
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { MemoryRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { canReadWorkspace } from '../place/access.js';
import { readWorkspaceManifest, isMemoryBackedSpace, type WorkspaceManifest } from '../place/meta-read.js';
import { fresherRec } from '../place/record-helpers.js';
import { refuse, type WorkspaceOpRefusal } from '../place/op-refusal.js';
import { readerForCaller, type ContentReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { withoutDecidedRecords } from '../classification/decided.js';
import { heldRecords, nameOfHeld } from '../content/risk-titles.js';
import { titleOf } from '../discovery/librarian.js';
import { documentLink, organismLink } from '../notifications/links.js';
import { ANSWER_PAGE_DEFAULT, ANSWER_PAGE_MAX } from '../../models/answer-budget.js';
import {
  addFollow, followKeyOf, followsOf, followsUnder, MAX_FOLLOWED_WORKSPACES, MAX_FOLLOWS_PER_WORKSPACE, removeFollow, type Follow,
} from './store.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The session's caller (REST callerOf, an MCP session's caller()). */
export type FollowCaller = Pick<CallerContext, 'principal' | 'owner' | 'ownerGhii' | 'inPerson' | 'visitor' | 'anonymous' | 'auth'>;

/** A document or record, as the workspace tools name one: `space` is the space's name or its namespace. */
export interface FollowTarget { organismId: string; ws: string; space: string; instanceId: string }

/** The target a REST body, a REST query or a tool input names, without the spaces around an id. */
export const followTargetOf = (at: { organism_id: string; ws: string; space: string; instance_id: string }): FollowTarget => ({
  organismId: at.organism_id.trim(), ws: at.ws.trim(), space: at.space.trim(), instanceId: at.instance_id.trim(),
});

/** One follow as a list shows it. */
export interface FollowView {
  organism_id: string; ws: string; space: string; instance_id: string;
  /** The name it has now; absent when it cannot be read. */
  title?: string;
  document: boolean;
  /** Whether it can be read now. False for a lost right and for a deleted item alike, so the answer does not say which. */
  readable: boolean;
  followed_at: string;
  /** When the person was last told of a change to it. */
  last_notified_at?: string;
  url: string;
}

export type FollowOutcome<T> = { ok: true; data: T } | WorkspaceOpRefusal;

const notThere = (): WorkspaceOpRefusal =>
  refuse(404, 'NOT_FOUND', 'No such document or record that you can read. Take the organism, the workspace, the space and the id from the workspace\'s index.');

/** The page address of a followed item: a document has one of its own, a record opens its workspace. */
export function followLink(organismId: string, ws: string, f: Pick<Follow, 'document' | 'space' | 'id'>): string {
  return f.document ? documentLink(organismId, ws, f.space, f.id) : organismLink(organismId, ws);
}

/** The reader of the person themselves, who gets the notice. */
export function readerOfPerson(deps: Deps, ownerGhii: string, owner: string): ContentReader {
  return readerForCaller(deps, { gaii: ownerGhii, owner, roles: ['owner'] });
}

/** May the caller, and the person they act for, read this workspace now? */
async function bothMayRead(deps: Deps, caller: FollowCaller, organism: OrganismRecord, ws: string): Promise<boolean> {
  const { storage, config } = deps;
  if (!await canReadWorkspace(storage, config, organism, caller.auth.sub, caller.owner, caller.principal, ws)) return false;
  return caller.principal === caller.ownerGhii
    || canReadWorkspace(storage, config, organism, caller.ownerGhii, caller.owner, caller.ownerGhii, ws);
}

/**
 * The person themselves. A hosted app acts under the same identity and is not the person, so the identity
 * decides nothing here: an app gets what an agent gets.
 */
const isPerson = (caller: FollowCaller): boolean => caller.inPerson;

/** An account of this node. A visitor from another node and a caller with no account keep no follows here. */
const keepsFollows = (caller: FollowCaller): boolean => !caller.visitor && !caller.anonymous;

/** A space of a manifest that names its namespace. */
type DeclaredSpace = Record<string, unknown> & { namespace: string; backing?: unknown };

/** The spaces a manifest declares, by a namespace of their own. */
function declaredSpaces(manifest: WorkspaceManifest | null): DeclaredSpace[] {
  return (manifest?.objectTypes ?? []).filter((o): o is DeclaredSpace =>
    !!o && typeof o === 'object' && typeof o.namespace === 'string' && !!o.namespace);
}

/**
 * The spaces of a workspace whose items can be followed, namespace → name, or null when the caller or the
 * person may not read it. A follow whose space the workspace no longer declares is looked up nowhere.
 */
async function readableSpaces(deps: Deps, caller: FollowCaller, organismId: string, ws: string): Promise<Map<string, unknown> | null> {
  const organism = await deps.storage.getOrganism(organismId);
  if (!organism || !await bothMayRead(deps, caller, organism, ws)) return null;
  const manifest = await readWorkspaceManifest(deps.storage, organismId, ws, deps.config.nodeId);
  return new Map(declaredSpaces(manifest).filter(isMemoryBackedSpace).map((o) => [o.namespace, o.name]));
}

/** The copy of each document that counts now: the published one, else the draft. */
function currentCopies(rows: readonly MemoryRecord[], bases: readonly string[]): Map<string, MemoryRecord> {
  const newest = new Map<string, MemoryRecord>();
  for (const r of rows) newest.set(r.key, fresherRec(newest.get(r.key) ?? null, r));
  const out = new Map<string, MemoryRecord>();
  for (const base of bases) {
    const rec = newest.get(`${base}.latest`) ?? newest.get(base) ?? newest.get(`${base}.draft`);
    if (rec) out.set(base, rec);
  }
  return out;
}

const copyKeysOf = (base: string): string[] => [`${base}.latest`, base, `${base}.draft`];

/** Follow one document or record for the caller's person. Following it twice changes nothing. */
export async function followDocument(
  deps: Deps, caller: FollowCaller, reader: ContentReader, at: FollowTarget,
): Promise<FollowOutcome<{ following: true; already: boolean; follow: FollowView }>> {
  const { storage, config } = deps;
  if (!keepsFollows(caller)) {
    return refuse(403, 'ACCESS_DENIED', 'A follow is kept in an account of this node. Sign in with one to follow a document here.');
  }
  const organism = await storage.getOrganism(at.organismId);
  if (!organism || !await bothMayRead(deps, caller, organism, at.ws)) return notThere();

  const manifest = await readWorkspaceManifest(storage, at.organismId, at.ws, config.nodeId);
  const spaces = declaredSpaces(manifest);
  const space = spaces.find((o) => o.name === at.space) ?? spaces.find((o) => o.namespace === at.space);
  if (!space) return notThere();
  if (!isMemoryBackedSpace(space)) {
    return refuse(400, 'INVALID_INPUT', 'This space holds rows, and a row cannot be followed. Follow a document or a record of another space.');
  }
  const namespace = space.namespace;
  const base = `organism.${at.organismId}.w.${at.ws}.${namespace}.${at.instanceId}`;
  const rec = currentCopies(await storage.getMemoryByKeysAnyOwner(copyKeysOf(base)), [base]).get(base);
  const target = (r: MemoryRecord) => memoryTarget(r.ownerGaii, r.key);
  // What a classification keeps from the person or from the caller answers as a missing document.
  const seen = rec ? (await reader.show([rec], target)).at(0) : undefined;
  if (!rec || !seen || !(await readerOfPerson(deps, caller.ownerGhii, caller.owner).show([rec], target)).length) return notThere();

  const follow: Follow = {
    space: typeof space.name === 'string' && space.name ? space.name : namespace, namespace, id: at.instanceId,
    document: space.mode === 'document' || (!space.mode && space.kind === 'document'),
    followed_at: new Date().toISOString(),
  };
  const stored = await storeWithinLimits(deps, caller.ownerGhii, followKeyOf(at.organismId, at.ws), follow);
  if (!stored.ok) return stored;
  const held = (await heldRecords(deps, caller, [seen])).has(seen);
  return { ok: true, data: { following: true, already: stored.already, follow: {
    ...viewOf(config, at.organismId, at.ws, stored.follow), readable: true, title: held ? nameOfHeld(rec.key) : titleOf(seen.value, rec.key),
  } } };
}

/** Store the follow, within the two bounds of what one person follows. */
async function storeWithinLimits(
  { storage }: Deps, ownerGhii: string, key: string, follow: Follow,
): Promise<{ ok: true; already: boolean; follow: Follow } | WorkspaceOpRefusal> {
  const items = await followsOf(storage, ownerGhii, key);
  const rest = `${follow.namespace}.${follow.id}`;
  if (Object.hasOwn(items, rest)) return { ok: true, already: true, follow: items[rest]! };
  const landed = await addFollow(storage, ownerGhii, key, follow);
  if (landed === 'full') {
    return refuse(409, 'FOLLOW_LIMIT', `You follow ${MAX_FOLLOWS_PER_WORKSPACE} items in this workspace, which is the most. Stop following one first.`);
  }
  if (landed === 'places') {
    return refuse(409, 'FOLLOW_LIMIT', `You follow items in ${MAX_FOLLOWED_WORKSPACES} workspaces, which is the most. Stop following everything in one of them first.`);
  }
  return { ok: true, already: landed === 'already', follow };
}

/**
 * Stop following. The space may be named by its name or its namespace, as when it was followed. Whether
 * there was a follow is told to the person, and to an agent or app only of a document it may read: of
 * another one the answer would say what the person follows and that the document exists.
 */
export async function stopFollowing(
  deps: Deps, caller: FollowCaller, reader: ContentReader, at: FollowTarget,
): Promise<FollowOutcome<{ following: false; was_following?: boolean }>> {
  if (!keepsFollows(caller)) return { ok: true, data: { following: false, was_following: false } };
  const tells = isPerson(caller) || await showsDocument(deps, caller, reader, at);
  const key = followKeyOf(at.organismId, at.ws);
  const items = await followsOf(deps.storage, caller.ownerGhii, key);
  let was = false;
  for (const [rest, f] of Object.entries(items)) {
    if (f.id !== at.instanceId || (f.space !== at.space && f.namespace !== at.space)) continue;
    was = await removeFollow(deps.storage, caller.ownerGhii, key, rest) || was;
  }
  return { ok: true, data: { following: false, ...(tells ? { was_following: was } : {}) } };
}

/** Does the reader see the document this target names, in a workspace the caller may read? */
async function showsDocument(deps: Deps, caller: FollowCaller, reader: ContentReader, at: FollowTarget): Promise<boolean> {
  const spaces = await readableSpaces(deps, caller, at.organismId, at.ws);
  const bases = [...spaces ?? []].filter(([namespace, name]) => namespace === at.space || name === at.space)
    .map(([namespace]) => `organism.${at.organismId}.w.${at.ws}.${namespace}.${at.instanceId}`);
  const targetOf = (r: MemoryRecord) => memoryTarget(r.ownerGaii, r.key);
  // A question is about the labels alone (ShowPath.asking), so a moderator's decision is asked here.
  const open = await withoutDecidedRecords(deps.storage, [...(await copiesOf(deps, bases)).values()], targetOf, caller);
  return (await reader.show(open, targetOf, { asking: true })).length > 0;
}

/** The copy of each of these documents that counts now, read in one go. */
const copiesOf = async (deps: Deps, bases: readonly string[]): Promise<Map<string, MemoryRecord>> =>
  currentCopies(bases.length ? await deps.storage.getMemoryByKeysAnyOwner(bases.flatMap(copyKeysOf)) : [], bases);

/** The name of each of these documents that the reader sees; one that is missing or kept from it is not in the map. */
async function titlesOf(deps: Deps, caller: FollowCaller, reader: ContentReader, bases: readonly string[]): Promise<Map<string, string>> {
  const copies = await copiesOf(deps, bases);
  const shown = await reader.show([...copies.values()], (r) => memoryTarget(r.ownerGaii, r.key));
  const held = await heldRecords(deps, caller, shown);
  const byKey = new Map(shown.map((r) => [r.key, held.has(r) ? nameOfHeld(r.key) : titleOf(r.value, r.key)]));
  const out = new Map<string, string>();
  for (const [base, copy] of copies) {
    const title = byKey.get(copy.key);
    if (title !== undefined) out.set(base, title);
  }
  return out;
}

const viewOf = (config: AimeatConfig, organismId: string, ws: string, f: Follow): Omit<FollowView, 'readable' | 'title'> => ({
  organism_id: organismId, ws, space: f.space, instance_id: f.id, document: f.document, followed_at: f.followed_at,
  ...(f.last_notice ? { last_notified_at: f.last_notice.at } : {}),
  url: `${config.baseUrl}${followLink(organismId, ws, f)}`,
});

/** A place in the list: newest follow first, and the item's address where two began together. */
type Place = { at: string; id: string };
const placeAfter = (a: Place, b: Place): number => (a.at === b.at ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.at > b.at ? -1 : 1);

function cursorOf(raw: string | undefined): Place | null | 'bad' {
  if (!raw) return null;
  // `<followed_at>|<address>`: a time holds no `|`, so the first one ends it.
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const cut = text.indexOf('|');
  return cut > 0 && Number.isFinite(Date.parse(text.slice(0, cut))) ? { at: text.slice(0, cut), id: text.slice(cut + 1) } : 'bad';
}

const cursorText = (p: Place): string => Buffer.from(`${p.at}|${p.id}`).toString('base64url');

/**
 * What the caller's person follows, newest first, one page at a time; one organism or workspace when named.
 * An agent and an app get only what they may read themselves, and no total, which would count what is
 * kept from them.
 */
export async function listFollows(
  deps: Deps, caller: FollowCaller, reader: ContentReader, opts: { organismId?: string; ws?: string; limit?: number; cursor?: string } = {},
): Promise<FollowOutcome<{ follows: FollowView[]; total?: number; next_cursor?: string }>> {
  const { storage, config } = deps;
  if (opts.ws && !opts.organismId) return refuse(400, 'INVALID_INPUT', 'Name the organism of the workspace too.');
  const from = cursorOf(opts.cursor);
  if (from === 'bad') return refuse(400, 'INVALID_INPUT', '`cursor` is the next_cursor of an earlier answer.');
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? ANSWER_PAGE_DEFAULT)), ANSWER_PAGE_MAX);

  const places = keepsFollows(caller) ? await followsUnder(storage, caller.ownerGhii, opts.organismId, opts.ws) : [];
  const all = places.flatMap(({ organismId, ws, items }) => Object.values(items).map((f) => {
    const base = `organism.${organismId}.w.${ws}.${f.namespace}.${f.id}`;
    return { organismId, ws, f, base, at: { at: f.followed_at, id: base } };
  })).sort((a, b) => placeAfter(a.at, b.at));

  // Each workspace is asked once: those of the page for the person, and every one for an agent or an app,
  // whose list leaves out what it may not read.
  const spaces = new Map<string, Map<string, unknown> | null>();
  const isOpen = async (e: (typeof all)[number]): Promise<boolean> => {
    const id = `${e.organismId}/${e.ws}`;
    if (!spaces.has(id)) spaces.set(id, await readableSpaces(deps, caller, e.organismId, e.ws));
    return !!spaces.get(id)?.has(e.f.namespace);
  };
  const person = isPerson(caller);
  const listed: typeof all = [];
  for (const e of all) if (person || await isOpen(e)) listed.push(e);
  const left = from ? listed.filter((e) => placeAfter(e.at, from) > 0) : listed;

  if (person) {
    // The documents of the page are read in one go. One a classification keeps from the person and one
    // that is deleted get the same answer.
    const page = left.slice(0, limit);
    const open: string[] = [];
    for (const e of page) if (await isOpen(e)) open.push(e.base);
    const titles = await titlesOf(deps, caller, reader, open);
    const last = page.at(-1);
    return { ok: true, data: {
      follows: page.map((e): FollowView => {
        const title = titles.get(e.base);
        return { ...viewOf(config, e.organismId, e.ws, e.f), readable: title !== undefined, ...(title !== undefined ? { title } : {}) };
      }),
      total: listed.length,
      ...(last && left.length > page.length ? { next_cursor: cursorText(last.at) } : {}),
    } };
  }

  // An agent's or an app's page is filled with what it is shown, and the cursor is the place of the last of
  // them: the place of one that is left out would name it. One more is looked for, which says there is more.
  const shown: { at: Place; view: FollowView }[] = [];
  for (let i = 0; i < left.length && shown.length <= limit; i += limit + 1) {
    const part = left.slice(i, i + limit + 1);
    const titles = await titlesOf(deps, caller, reader, part.map((e) => e.base));
    for (const e of part) {
      const title = titles.get(e.base);
      if (title !== undefined) shown.push({ at: e.at, view: { ...viewOf(config, e.organismId, e.ws, e.f), readable: true, title } });
    }
  }
  const last = shown[limit - 1];
  return { ok: true, data: {
    follows: shown.slice(0, limit).map((s) => s.view),
    ...(last && shown.length > limit ? { next_cursor: cursorText(last.at) } : {}),
  } };
}
