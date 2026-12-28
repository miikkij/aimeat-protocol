/**
 * @file src/services/workspace/place-held.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a member wrote into an organism's memory becomes the organism's own when the
 *   member's account is erased or the member leaves. A memory row is held by the identity that wrote
 *   it, and both the account erasure and every later delete go by that identity, so the content of a
 *   shared workspace went with its writer: the documents a person wrote, and for the person who
 *   registered a workspace its manifest and registry entry, after which the workspace stopped
 *   opening for every member (incident of 2026-12-05).
 *
 *   TWO KINDS OF RECORD, told apart by the KEY, never by the visibility (ruled by the developer on
 *   2026-12-05):
 *     (a) a record whose key lies in an organism's key space, `organism.<id>.…`: the organism's.
 *         It moves to the organism's own namespace (`organism:<id>`,
 *         services/place/own-namespace.ts) and stays.
 *     (b) a record under any other key that its holder made visible to an organism (visibility
 *         `organism:<id>`): the person's. Nothing here touches it; it stops showing when its author
 *         leaves (services/place/visibility.ts authorStillMember) and goes with the account.
 *   Inside the organism's key space two families stay the person's, because the key itself names
 *   the account: `organism.<id>.member.<account>.…` (the member's own area) and
 *   `organism.<id>.w.<ws>.access.request.<account>` (their request for access). placeKeyOf()
 *   answers null for both, and they go with the account.
 *
 *   A META RECORD MOVES ONLY WHEN THE DEPARTING COPY IS THE ONE THAT COUNTS. A meta key can be
 *   stored under several identities, and the readers pick one (services/place/meta-read.ts
 *   pickWorkspaceMetaCopy; services/place/record-helpers.ts readOrganismMetaValue). A copy that
 *   counted for nothing must not start to count by being moved, so it is left where it is.
 *
 *   THE NAME DOES NOT STAY. An account name is released for reuse after an erasure. At an erasure
 *   the writer tag of every moved row, the creator named by a registry entry and the identity
 *   fields inside the moved values take the erasure's pseudonym (storage/erased-party.ts); the text
 *   stays. At a departure the account lives on: the rows keep the member's identity as their writer,
 *   and the registry entry's creator takes a pseudonym, so the member who returns holds no creator's
 *   rights through a workspace the organism now holds.
 * @structure Departing · departingIdentities · placeKeyOf · scrubIdentities · movePlaceContent ·
 *   reassignToOrganism · organismMetaCounts · placeKeepsDemotedMeta · placeKeepsDepartedContent ·
 *   placeKeepsRemovedAgentContent · scrubPlaceWriter · placeRowsOf · countPlaceContent ·
 *   countRowsThatStay · managesPlaceHeld
 * @usage await movePlaceContent({ storage, config }, who, { pseudonym });   // inside the erasure's transaction
 *   await movePlaceContent({ storage, config }, who, { organismIds: [organism.id] });   // a departure
 *   await placeKeepsRemovedAgentContent({ storage, config }, agent.gaii);   // before an agent is deleted
 *   await placeKeepsDemotedMeta({ storage, config }, organism.id, account, 'member');   // before a role is lowered
 * @version-history
 *   2026-12-28 — placeRowsOf: the two counts of an erasure's preview take the rows from one read (security
 *     review portion 88).
 *   2026-12-27 — organismMetaCounts reads an archived organism's records too: its team record, README and gates
 *     went with the account or the role that held them (security review portion 80).
 *   2026-12-27 — An erasure reaches the organism's records in the bin (scrubPlaceWriter) and every kept version of a
 *     record, also past the newest 200 (scrubVersions; security review portion 80).
 *   2026-12-26 — The schema locks are handed over without reading their schemas (security review portion 72).
 *   2026-12-26 — keepOrganismLocks: at an erasure the locks the person set on any key of an organism become
 *     the organism's; a lock their active cortex set was deleted with it (Jouni; security review U4-18).
 *   2026-12-26 — A registry record, a manifest or a value of any other shape stops no erasure and no departure:
 *     a part the node did not build stays as it is (security review portion 59, change-prover).
 *   2026-12-25 — scrubPlaceWriter: who archived a workspace, in every registry record, takes the pseudonym too
 *     (security review portion 59, C3).
 *   2026-12-25 — The list of fields that name an account moved to storage/erased-names.ts, which the erasure of
 *     names in other people's records reads too (security review portion 59, C3).
 *   2026-12-24 — countRowsThatStay: how many of an account's rows an erasure leaves with the places,
 *     decided by the rule of the move itself (rowsThatMove), for the preview of an erasure.
 *   2026-12-23 — A name that takes the pseudonym does not end a release of the record's content risk marks
 *     (place-files.ts keepDecisions; security review portion 41).
 *   2026-12-23 — A moved record takes its content risk entry along, which is kept per holder
 *     (content-record/risk-holder.ts; security review portion 41).
 *   2026-12-13 — The move's writer-tag rewrite and scrubPlaceWriter write each row on the version they
 *     read, and again on the row as it is when another write came first (place-files.ts
 *     rewriteRowOnVersion); both wrote the value they had read over a member's edit made meanwhile
 *     (security review 2026-12-13, portion 6). scrubPlaceWriter counts a row it rewrote.
 *   v1.3.0 — 2026-12-11 — placeKeepsDemotedMeta: an owner made an admin, or an admin made a member,
 *     hands the organism-level meta records whose counting copy they hold to the organism, so a role
 *     change does not lose the team, the README or the gates. Which organism-level copy counts is read
 *     by the readers' own rule (organismMetaCounts): the team record by an owner's copy first, its
 *     onboarding record where the team record is held (secaudit2026nov23, team copies).
 *   v1.2.0 — 2026-12-11 — placeKeepsRemovedAgentContent: a deleted agent's rows in an organism's key
 *     space (a public form's config among them) become the organism's, as a departing member's do.
 *   v1.1.2 — 2026-12-06 — scrubPlaceWriter reads the writer-tagged rows in pages of 500; the departing
 *     account's agents come through loadOwnerAgents.
 *   v1.1.1 — 2026-12-06 — scrubPlaceWriter finds the rows by their writer tags in one statement
 *     (storage listOrganismHeldKeysTagged), not by reading every organism row's metadata on the node.
 *   v1.1.0 — 2026-12-05 — The files the organism's records reference stay too (place-files.ts): the
 *     move calls it after the rows changed holder, and the result counts the files.
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, ConsentRecord } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { deletedMemoryPages, memoryVersionPages } from '../../storage/memory-pages.js';
import { erasedPartyPseudonym, isPartyIdentity } from '../../storage/erased-party.js';
import { ACCOUNT_NAME_FIELDS, mapJsonStrings } from '../../storage/erased-names.js';
import { logger } from '../../utils/logger.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { readTeamRecordWithVersion } from '../team-record/record.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { carryRiskEntries } from '../content-record/risk-holder.js';
import {
  organismNamespace, isOrganismNamespace, isAnOrganismNamespace, writtenByTag, withoutWriterTag, workspaceHolder,
} from '../place/own-namespace.js';
import {
  workspaceRegistrations, workspaceMetaReader, findWorkspaceRegistration, readWorkspaceMetaRecord,
  type WorkspaceRegistration, type WorkspaceRegistryEntry,
} from '../place/meta-read.js';
import { isNodeReservedPart } from '../place/record-key.js';
import { wsPattern, wsRoleOf } from '../place/roles.js';
import type { NodeWrite } from '../content/risk-node-write.js';
import { keepPlaceFiles } from './operations/place-files.js';
import { keepDecisions, rewriteBinnedRow, rewriteRowOnVersion } from './row-rewrite.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The account that is erased or leaves: its name, its GHII and every identity that holds rows for it. */
export interface Departing { name: string; ghii: string; identities: string[] }

/** The identities one account holds memory rows under: its GHII, its agents and its ecosystem apps. */
export async function departingIdentities(storage: Storage, nodeId: string, name: string): Promise<Departing> {
  const ghii = `${name}@${nodeId}`;
  const agents = await loadOwnerAgents(storage, name);
  const apps = await storage.getEcosystemAppsByOwner(name);
  return { name, ghii, identities: [...new Set([ghii, ...agents.map(a => a.gaii), ...apps.map(a => a.geai)])] };
}

/** Where a key lies in an organism's key space. */
export interface PlaceKey { organismId: string; ws: string | null; rel: string }

/**
 * The organism a key belongs to, or null: a key outside every organism's key space, and the two
 * families inside it that stay the person's own (see the header).
 */
export function placeKeyOf(key: string): PlaceKey | null {
  const m = /^organism\.([^.]+)\.(.+)$/.exec(key);
  if (!m) return null;
  const organismId = m[1]!;
  const inWs = /^w\.([^.]+)\.(.+)$/.exec(m[2]!);
  if (inWs) {
    if (inWs[2]!.startsWith('access.request.')) return null;
    return { organismId, ws: inWs[1]!, rel: inWs[2]! };
  }
  if (m[2]!.startsWith('member.')) return null;
  return { organismId, ws: null, rel: m[2]! };
}

/** Organism-level records the node keeps one of, beside the parts record-key.ts names. */
const ORGANISM_SINGLE_META: ReadonlySet<string> = new Set(['team', 'ai-literacy', 'directive', 'directives', 'valuereport', 'handover']);

/**
 * A meta record the node keeps ONE of, which several identities can each hold a copy of (the
 * manifest, the readme, the share record, the config with the gates). A comment, a decision log
 * entry and a record of a space declared under `meta.` each have a key of their own: content.
 */
function isCompetingMeta(place: PlaceKey): boolean {
  if (!place.rel.startsWith('meta.') || place.rel.startsWith('meta.comments.')) return false;
  if (isNodeReservedPart(place.rel)) return true;
  return place.ws === null && ORGANISM_SINGLE_META.has(place.rel.split('.')[1] ?? '');
}

interface HeldRow { identity: string; meta: MemoryMetaRow; place: PlaceKey }

/** How many writer-tagged rows scrubPlaceWriter reads in one page. */
const SCRUB_PAGE = 500;

/** What the holder of every row an organism holds itself begins with. */
const ORGANISM_HOLDERS = organismNamespace('');
const registryKeyOf = (orgId: string): string => `organism.${orgId}.meta.workspaces`;
/**
 * A registry record as this file changes it. Any account may store a value under the key, so what is no list
 * reads as an empty one and an entry may be anything: each use asks `w?.` first, and what is not an entry
 * stays in the list as it is.
 */
const registryOf = (v: unknown): { workspaces: Array<WorkspaceRegistryEntry | null> } => {
  const value = v && typeof v === 'object' && !Array.isArray(v) ? v as { workspaces?: unknown } : {};
  return { ...value, workspaces: Array.isArray(value.workspaces) ? value.workspaces : [] };
};
/** Whether a registry record names no workspace. A `workspaces` that is no list is not the node's to judge. */
const listsNothing = (v: unknown): boolean => {
  const list = (v as { workspaces?: unknown } | null | undefined)?.workspaces ?? [];
  return Array.isArray(list) && list.length === 0;
};
const registryWrite = {
  tag: 'workspaces',
  tags: (prev: MemoryRecord | null) => prev?.tags ?? [],
  visibility: (prev: MemoryRecord | null) => prev?.visibility ?? 'private' as const,
};

/** Every row the departing identities hold in an organism's key space, by organism. */
async function heldRows(storage: Storage, who: Departing, only: Set<string> | null): Promise<Map<string, HeldRow[]>> {
  const out = new Map<string, HeldRow[]>();
  for (const identity of who.identities) {
    for (const meta of await storage.listMemoryMeta(identity, { prefix: 'organism.', archived: 'include' })) {
      const place = placeKeyOf(meta.key);
      if (!place || (only && !only.has(place.organismId))) continue;
      const rows = out.get(place.organismId) ?? [];
      rows.push({ identity, meta, place });
      out.set(place.organismId, rows);
    }
  }
  return out;
}

/** Newer of two copies of one key: the higher version, then the later write. */
function fresher(a: { version: number; updatedAt: string }, b: { version: number; updatedAt: string }): boolean {
  return a.version !== b.version ? a.version > b.version : String(a.updatedAt) > String(b.updatedAt);
}

/**
 * A value with the erased person's identities replaced by the pseudonym: a string that IS one of the
 * full identities anywhere in the value, and the bare account name where a field for a name holds
 * it. Running text is left as written, but for the address of a file the person embedded.
 */
export function scrubIdentities(value: unknown, who: Departing, pseudonym: string): unknown {
  const full = new Set([...who.identities, `ghii:${who.ghii}`]);
  // The address of a file the person embedded (`/v1/pub/<holder>/<key>`, services/record/doc-images.ts)
  // names the holder inside the text. The file is the person's and goes with the account, so the
  // address is left pointing at nobody: the next holder of the name cannot put a file behind it.
  const addresses = [...who.identities, who.name].flatMap(id => [`/v1/pub/${encodeURIComponent(id)}/`, `/v1/pub/${id}/`]);
  const text = (s: string): string => addresses.reduce((acc, a) => acc.split(a).join(`/v1/pub/${encodeURIComponent(pseudonym)}/`), s);
  return mapJsonStrings(value, false, (nameField, key) => (key === null ? nameField : ACCOUNT_NAME_FIELDS.has(key)),
    (v, nameField) => (full.has(v) || (nameField && v === who.name) ? pseudonym : (v.includes('/v1/pub/') ? text(v) : v)));
}

export interface PlaceMoveResult {
  /** Organisms that now hold something this account held. */
  organisms: number;
  /** Workspaces whose registration moved to the organism. */
  workspaces: number;
  /** Memory rows that changed holder. */
  rows: number;
  /** Workspace role grants re-filed under the organism. */
  grants: number;
  /** Stored files the organism's records reference, which the organism took. */
  files: number;
}

/**
 * Give each organism what this account holds in its key space. Run BEFORE the account's membership
 * rows and memory go: the decision which meta copy counts reads the memberships, and a row that has
 * been deleted cannot move. `pseudonym` marks an erasure; without it the account lives on.
 * `organismIds` narrows the move to those organisms (a departure from one), and at an erasure names
 * the organisms the account belongs to, whose registry entries may name it without it holding a row.
 */
export async function movePlaceContent(
  deps: Deps, who: Departing, opts: { organismIds?: string[]; pseudonym?: string; only?: boolean } = {},
): Promise<PlaceMoveResult> {
  const { storage } = deps;
  const only = opts.only && opts.organismIds ? new Set(opts.organismIds) : null;
  const byOrg = await heldRows(storage, who, only);
  const total: PlaceMoveResult = { organisms: 0, workspaces: 0, rows: 0, grants: 0, files: 0 };
  for (const orgId of new Set([...byOrg.keys(), ...(opts.organismIds ?? [])])) {
    const organism = await storage.getOrganism(orgId);
    // Rows of an organism that no longer exists have no place to stay in: they go with the account.
    if (!organism) continue;
    const moved = await moveInOrganism(deps, who, orgId, byOrg.get(orgId) ?? [], opts.pseudonym);
    if (moved.rows || moved.workspaces || moved.files) total.organisms++;
    total.workspaces += moved.workspaces;
    total.rows += moved.rows;
    total.grants += moved.grants;
    total.files += moved.files;
  }
  if (opts.pseudonym !== undefined) await keepOrganismLocks(storage, who);
  return total;
}

/**
 * The structure locks the erased account, its agents and its apps hold on an organism's keys become the
 * organism's, as its documents do. Before the account's cortexes go: that step deletes the locks a cortex
 * of the person set and still holds. The lock on the person's own area of the organism stays theirs.
 */
async function keepOrganismLocks(storage: Storage, who: Departing): Promise<void> {
  const exists = new Map<string, boolean>();
  for (const s of await storage.listSchemas('organism.')) {
    const orgId = /^organism\.([^.*]+)(?:\.|$)/.exec(s.keyPattern)?.[1];
    if (!orgId || !isPartyIdentity(s.lockedBy, who.name, [who.ghii])) continue;
    if (`${s.keyPattern}.`.startsWith(`organism.${orgId}.member.${who.name}.`)) continue;
    if (!exists.has(orgId)) exists.set(orgId, !!(await storage.getOrganism(orgId)));
    if (exists.get(orgId)) await storage.setSchema({ ...s, lockedBy: organismNamespace(orgId) });
  }
}

/**
 * The rows of one organism that become the organism's: every one but a meta copy that does not count
 * (see the header). The registry record is not among them: its entries move one by one.
 */
async function rowsThatMove(deps: Deps, orgId: string, rows: HeldRow[]): Promise<HeldRow[]> {
  const { storage, config } = deps;
  const reader = workspaceMetaReader(storage, orgId, config.nodeId);
  const counts = async (row: HeldRow): Promise<boolean> => {
    if (!isCompetingMeta(row.place)) return true;
    if (row.place.ws !== null) {
      const { items } = await storage.listAllMemory({ prefix: row.meta.key, limit: 100, archived: 'include' });
      const copies = items.filter(c => c.key === row.meta.key);
      return (await reader.pick(row.place.ws, row.place.rel, copies))?.ownerGaii === row.identity;
    }
    return organismMetaCounts(storage, orgId, row.place.rel, row.identity);
  };
  const moving: HeldRow[] = [];
  for (const row of rows) {
    if (row.meta.key === registryKeyOf(orgId)) continue;
    if (await counts(row)) moving.push(row);
  }
  return moving;
}

async function moveInOrganism(
  deps: Deps, who: Departing, orgId: string, rows: HeldRow[], pseudonym: string | undefined,
): Promise<{ workspaces: number; rows: number; grants: number; files: number }> {
  const { storage, config } = deps;
  const ns = organismNamespace(orgId);
  const identities = new Set(who.identities);
  // The name a registry entry takes in place of the departing creator: the erasure's pseudonym, or
  // one of its own for a member who leaves. No account can equal it (storage/erased-party.ts).
  const mark = pseudonym ?? erasedPartyPseudonym();
  const regKey = registryKeyOf(orgId);

  // 1. Which copies count, read before anything changes.
  const regs = await workspaceRegistrations(storage, orgId, { nodeId: config.nodeId });
  const moving = await rowsThatMove(deps, orgId, rows);

  // 2. The registry. A workspace whose counting registration this account holds, or that names this
  //    account as its creator, is registered under the organism from here on.
  const adopt: Array<{ wsId: string; reg: WorkspaceRegistration }> = [];
  const rename: string[] = [];
  for (const [wsId, reg] of regs) {
    const namesDeparting = reg.creator === who.name;
    if (!identities.has(reg.record.ownerGaii) && !namesDeparting) continue;
    if (isOrganismNamespace(reg.record.ownerGaii, orgId)) rename.push(wsId);
    else adopt.push({ wsId, reg });
  }
  if (adopt.length || rename.length) {
    await updateRecord(storage, ns, regKey, registryOf, (cur) => {
      const list = cur.workspaces.filter(w => !adopt.some(a => a.wsId === w?.id));
      for (const { wsId, reg } of adopt) {
        list.push({ ...reg.entry, id: wsId, createdBy: reg.creator === who.name ? mark : reg.creator });
      }
      return { ...cur, workspaces: list.map(w => (w && rename.includes(w.id) && w.createdBy === who.name ? { ...w, createdBy: mark } : w)) };
    }, registryWrite);
  }
  let grants = 0;
  for (const { wsId, reg } of adopt) {
    // The entry leaves the copy it was read from: the departing account's own copy, or the copy of
    // another account that listed the workspace under this account's name.
    const source = reg.record.ownerGaii;
    await updateRecord(storage, source, regKey, registryOf, (cur) => {
      const list = cur.workspaces.filter(w => w?.id !== wsId);
      return list.length === cur.workspaces.length ? UNCHANGED : { ...cur, workspaces: list };
    }, registryWrite);
    // The role grants were filed under the creator's GHII (services/place/roles.ts). A consent's
    // holder cannot be changed in place on both backends, so each is filed anew under the organism.
    const oldHolder = `${reg.creator}@${config.nodeId}`;
    for (const c of await storage.listConsents(oldHolder, { status: 'active' })) {
      if (c.dataPattern !== wsPattern(orgId, wsId) || wsRoleOf(c) === null) continue;
      if (c.recipient === `ghii:${who.ghii}`) continue;
      const refiled: ConsentRecord = { ...c, id: randomUUID(), ownerGaii: ns };
      await storage.createConsent(refiled);
      await storage.deleteConsent(c.id);
      grants++;
    }
    // The schema locks of its record spaces.
    for (const s of await storage.listSchemas(`organism.${orgId}.w.${wsId}.`, { heads: true })) {
      if (identities.has(s.lockedBy)) await storage.setSchemaHolder(s, s.lockedBy, ns);
    }
  }
  // A role grant says who gave it (`grantedBy`, the bare account name, which the members list
  // shows). The departing account's name leaves the grants of every workspace of this organism,
  // whoever holds them: the giver is a former member from here on.
  const holders = new Set<string>([ns]);
  for (const reg of regs.values()) holders.add(workspaceHolder(reg.record.ownerGaii, reg.creator, config.nodeId));
  for (const holder of holders) {
    if (identities.has(holder)) continue;
    for (const c of await storage.listConsents(holder, { status: 'active' })) {
      const meta = c.metadata as { grantedBy?: unknown } | undefined;
      if (meta?.grantedBy !== who.name || !c.dataPattern.startsWith(`organism.${orgId}.w.`)) continue;
      await storage.updateConsent(c.id, { metadata: { ...meta, grantedBy: mark } });
    }
  }
  // A registry copy of a departing identity that lists nothing more is removed.
  for (const identity of who.identities) {
    const own = await storage.getMemory(identity, regKey);
    if (own && listsNothing(own.value)) await storage.bulkDeleteMemory([{ ownerGaii: identity, key: regKey }]);
  }

  // 3. The rows change holder. A key the organism holds already keeps the fresher copy.
  let movedRows = 0;
  const movedKeys: Array<{ key: string; identity: string; place: PlaceKey }> = [];
  for (const identity of who.identities) {
    const mine = moving.filter(r => r.identity === identity);
    if (!mine.length) continue;
    const moved = await reassignToOrganism(storage, identity, ns, mine.map(r => r.meta));
    // What was decided on a record's content risk marks stays with the record.
    await carryRiskEntries(storage, config.nodeId, [...moved].map(key => ({ key, from: identity, to: ns, gone: true })));
    for (const row of mine) {
      if (!moved.has(row.meta.key)) continue;
      movedRows++;
      movedKeys.push({ key: row.meta.key, identity, place: row.place });
    }
  }

  // 3b. The files those records reference, and any other record of the organism references, become
  //     the organism's, and their addresses are rewritten (place-files.ts). Before the scrub below,
  //     which turns the addresses that are left into the pseudonym's.
  const files = await keepPlaceFiles(deps, who, orgId, { ownRowKeys: new Set(movedKeys.map(m => m.key)), pseudonym });

  // 4. Who wrote each row, now that its holder no longer says so: the member's identity, or the
  //    pseudonym at an erasure, where the identity fields inside the value take it too.
  const renamed: NodeWrite[] = [];
  for (const { key, identity, place } of movedKeys) {
    const tagged = !isCompetingMeta(place);
    if (!tagged && pseudonym === undefined) continue;
    const rec = await storage.getMemory(ns, key);
    if (!rec) continue;
    // On the version read here, and made again on the row as it is when another write came first:
    // a member's edit between the read and the write was overwritten.
    await rewriteRowOnVersion(storage, rec, cur => ({
      tags: tagged ? [...withoutWriterTag(cur.tags), writtenByTag(pseudonym ?? identity)] : cur.tags,
      value: pseudonym === undefined ? cur.value : scrubIdentities(cur.value, who, pseudonym),
    }), renamed);
    await keepDecisions(deps, renamed);
    // The archived earlier values of a trackable key moved with the row: at an erasure their
    // identity fields, and the actor each one records, take the pseudonym too.
    if (pseudonym !== undefined) await scrubVersions(storage, rec, who, pseudonym);
  }
  await keepDecisions(deps, renamed, true);
  if (movedRows || adopt.length || files) {
    logger.info('place-held: an organism took over what a departing account held', {
      organism: orgId, rows: movedRows, workspaces: adopt.length, grants, files, erased: pseudonym !== undefined,
    });
  }
  return { workspaces: adopt.length, rows: movedRows, grants, files };
}

/**
 * At an erasure: the identity fields and the recorded actor of every kept earlier version of a record the
 * organism holds take the pseudonym.
 */
async function scrubVersions(storage: Storage, rec: MemoryRecord, who: Departing, pseudonym: string): Promise<void> {
  if (!rec.trackable) return;
  for await (const page of memoryVersionPages(storage, rec.ownerGaii, rec.key, SCRUB_PAGE)) {
    for (const h of page) {
      const actor = h.actor && (who.identities.includes(h.actor) || h.actor === who.name) ? pseudonym : h.actor ?? null;
      const value = scrubIdentities(h.value, who, pseudonym);
      if (actor === (h.actor ?? null) && JSON.stringify(value) === JSON.stringify(h.value)) continue;
      await storage.setMemoryHistoryValue(rec.ownerGaii, rec.key, h.version, value, actor);
    }
  }
}

/**
 * Move one identity's rows to the organism's namespace. A key the organism holds already keeps the
 * fresher copy. Answers the keys that moved.
 */
async function reassignToOrganism(storage: Storage, identity: string, ns: string, rows: readonly MemoryMetaRow[]): Promise<Set<string>> {
  const moved = new Set(await storage.reassignMemoryOwner(identity, ns, rows.map(r => r.key)));
  for (const row of rows) {
    if (moved.has(row.key)) continue;
    const held = await storage.getMemoryMeta(ns, row.key);
    if (!held || !fresher(row, held)) continue;
    await storage.bulkDeleteMemory([{ ownerGaii: ns, key: row.key }]);
    if ((await storage.reassignMemoryOwner(identity, ns, [row.key])).length) moved.add(row.key);
  }
  return moved;
}

/**
 * Whether `identity`'s copy of an organism-level meta record is the one its reader takes: the team
 * record by an owner's copy first (services/team-record/record.ts), its onboarding record where the team
 * record is held (services/team/onboarding.ts), every other one by readOrganismMetaCopy's default. In an
 * archived organism it is the archived copy, which its reader takes again when the organism is brought back.
 */
async function organismMetaCounts(storage: Storage, orgId: string, rel: string, identity: string): Promise<boolean> {
  if (rel === 'meta.ai-literacy') return (await readTeamRecordWithVersion(storage, orgId, { archived: true }))?.ownerGaii === identity;
  const writers = rel === 'meta.team' ? 'owners' : 'managers';
  return (await readOrganismMetaCopy(storage, orgId, rel, { writers, archived: true }))?.ownerGaii === identity;
}

/**
 * A creator or an admin of an organism loses that role and stays a member (an owner made an admin, an
 * admin made a member): the organism-level meta records whose counting copy they hold (the team
 * record, the README, the config with the gates, the manifest) become the organism's. The readers
 * take a copy only from a current creator or admin, or from the organism, so without this the
 * organism lost its team, its README or its gates the moment the writer's role went, and an owner
 * change meant losing what the previous owner had set (Jouni, 2026-12-11). Workspace records and the
 * workspace registry stay: a member keeps the workspaces they made. Only a copy that counts now and
 * would stop counting under `newRole` moves: an owner made an admin still decides the README and the
 * gates as an admin, and moving those would put another admin's older copy in charge; the team
 * record and its onboarding record, which only an owner's copy decides, move. Called BEFORE the role
 * changes, because which copy counts is read from the roles as they are. Answers how many records
 * moved.
 */
export async function placeKeepsDemotedMeta(deps: Deps, organismId: string, account: string, newRole: 'admin' | 'member'): Promise<number> {
  const { storage, config } = deps;
  const who = await departingIdentities(storage, config.nodeId, account);
  const ns = organismNamespace(organismId);
  const regKey = registryKeyOf(organismId);
  const ownerOnly = (rel: string): boolean => rel === 'meta.team' || rel === 'meta.ai-literacy';
  let moved = 0;
  for (const identity of who.identities) {
    const counting: MemoryMetaRow[] = [];
    for (const meta of await storage.listMemoryMeta(identity, { prefix: `organism.${organismId}.meta.`, archived: 'include' })) {
      const place = placeKeyOf(meta.key);
      if (!place || place.ws !== null || meta.key === regKey || !isCompetingMeta(place)) continue;
      if (newRole === 'admin' && !ownerOnly(place.rel)) continue;
      if (await organismMetaCounts(storage, organismId, place.rel, identity)) counting.push(meta);
    }
    if (counting.length) moved += (await reassignToOrganism(storage, identity, ns, counting)).size;
  }
  if (moved) logger.info('place-held: an organism took over the meta records of a member whose role was lowered', { organism: organismId, rows: moved });
  return moved;
}

/**
 * A member leaves one organism, or is removed from it, and the account lives on: what they hold in
 * that organism's key space becomes the organism's. Called before the membership row goes.
 */
export async function placeKeepsDepartedContent(deps: Deps, organismId: string, account: string): Promise<PlaceMoveResult> {
  const who = await departingIdentities(deps.storage, deps.config.nodeId, account);
  return movePlaceContent(deps, who, { organismIds: [organismId], only: true });
}

/**
 * An agent is deleted and its owner lives on: what the agent holds in any organism's key space (a
 * form's config, a draft, a document it wrote, the files those reference) becomes that organism's,
 * as a departing member's does. Without it the delete took those rows with the agent's memory, and a
 * workspace's public form stopped answering the day its agent was removed (wish of 2026-12-11). The
 * agent alone is the departing party: its identity is the only one whose rows move, and as its name
 * it carries its GAII, which no registry entry or grant names, so the owner's own workspaces,
 * registrations and grants stay as they are. Called before the agent's memory is deleted.
 */
export async function placeKeepsRemovedAgentContent(deps: Deps, agentGaii: string): Promise<PlaceMoveResult> {
  return movePlaceContent(deps, { name: agentGaii, ghii: agentGaii, identities: [agentGaii] });
}

/**
 * The registry entries that say this account, or an agent it has or had, archived a workspace
 * (services/archive/archive.ts) take the pseudonym there; the workspace stays archived. Every registry record is
 * read, not only those of the account's organisms: another member's record, and the record of an
 * organism the account left. After the move, so an entry the organism took over is among them. Returns
 * how many records changed.
 */
async function scrubRegistryArchivers(storage: Storage, who: Departing, pseudonym: string): Promise<number> {
  const rows = await storage.listAllMemoryByKeyShape('organism.', '.meta.workspaces', { valueContains: who.ghii, includeArchived: true });
  let changed = 0;
  for (const row of rows) {
    let named = false;
    await updateRecord(storage, row.ownerGaii, row.key, registryOf, (cur) => {
      const theirs = (w: WorkspaceRegistryEntry | null): w is WorkspaceRegistryEntry =>
        typeof w?.archivedBy === 'string' && isPartyIdentity(w.archivedBy, who.name, [who.ghii]);
      named = cur.workspaces.some(theirs);
      return named ? { ...cur, workspaces: cur.workspaces.map(w => (theirs(w) ? { ...w, archivedBy: pseudonym } : w)) } : UNCHANGED;
    }, registryWrite);
    if (named) changed++;
  }
  return changed;
}

/**
 * At an erasure: the rows organisms hold already that name this account as their writer (moved when
 * the account left an organism earlier) take the pseudonym, in the tag and in the value's identity
 * fields, their kept versions and the ones in the bin too, and so do the registry entries it archived.
 * Returns how many rows changed.
 */
export async function scrubPlaceWriter(deps: Deps, who: Departing, pseudonym: string): Promise<number> {
  const { storage } = deps;
  // One statement by the writer tags (storage listOrganismHeldKeysTagged): on Postgres from a partial
  // index on the organisms' tags. It read every organism row's metadata on the node before, inside
  // the erasure's transaction.
  // Read in pages in (holder, key) order; a page shorter than the limit is the last.
  const tags = who.identities.map(writtenByTag);
  let changed = await scrubRegistryArchivers(storage, who, pseudonym);
  const renamed: NodeWrite[] = [];
  const patchOf = (cur: MemoryRecord): { tags: string[]; value: unknown } => ({
    tags: [...withoutWriterTag(cur.tags), writtenByTag(pseudonym)],
    value: scrubIdentities(cur.value, who, pseudonym),
  });
  let after: { ownerGaii: string; key: string } | undefined;
  for (;;) {
    const page = await storage.listOrganismHeldKeysTagged(tags, { limit: SCRUB_PAGE, ...(after ? { after } : {}) });
    for (const m of page) {
      if (!isAnOrganismNamespace(m.ownerGaii)) continue;
      const rec = await storage.getMemory(m.ownerGaii, m.key);
      if (!rec) continue;
      // On the version read here, as in the move above.
      if (await rewriteRowOnVersion(storage, rec, patchOf, renamed)) changed++;
      await scrubVersions(storage, rec, who, pseudonym);
      await keepDecisions(deps, renamed);
    }
    await keepDecisions(deps, renamed, true);
    if (page.length < SCRUB_PAGE) break;
    after = page[page.length - 1];
  }
  // A record in the bin comes back with a restore.
  for await (const page of deletedMemoryPages(storage, { ownerPrefix: ORGANISM_HOLDERS, prefix: 'organism.' }, SCRUB_PAGE)) {
    for (const rec of page) {
      if (!isAnOrganismNamespace(rec.ownerGaii) || !rec.tags.some(t => tags.includes(t))) continue;
      if (await rewriteBinnedRow(storage, rec, patchOf, renamed)) changed++;
      await scrubVersions(storage, rec, who, pseudonym);
    }
    await keepDecisions(deps, renamed, true);
  }
  return changed;
}

/** What stays in one organism when the account goes. */
export interface PlaceCounts {
  organism_id: string;
  organism_name: string;
  /** Workspaces this account registered, which the organism takes over. */
  workspaces: number;
  documents: number;
  records: number;
  comments: number;
}

/** The rows both counts below work on. A caller that asks both reads them once and passes them on. */
export function placeRowsOf(deps: Deps, who: Departing): Promise<Map<string, HeldRow[]>> {
  return heldRows(deps.storage, who, null);
}

/**
 * What of this account's writing stays in each organism at an erasure, counted the way the move
 * decides: for the page and the tool answer a person reads before they confirm.
 */
export async function countPlaceContent(deps: Deps, who: Departing, read?: Map<string, HeldRow[]>): Promise<PlaceCounts[]> {
  const { storage, config } = deps;
  const out: PlaceCounts[] = [];
  for (const [orgId, rows] of read ?? await placeRowsOf(deps, who)) {
    const organism = await storage.getOrganism(orgId);
    if (!organism) continue;
    const regs = await workspaceRegistrations(storage, orgId, { nodeId: config.nodeId });
    const identities = new Set(who.identities);
    const workspaces = [...regs.values()].filter(r => identities.has(r.record.ownerGaii) || r.creator === who.name).length;
    // Which namespaces of which workspace are document spaces, read once per workspace.
    const docSpaces = new Map<string, string[]>();
    const docSpacesOf = async (ws: string): Promise<string[]> => {
      if (!docSpaces.has(ws)) {
        const man = await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.manifest', config.nodeId);
        const types = (man?.value as { objectTypes?: unknown } | null | undefined)?.objectTypes;
        docSpaces.set(ws, (Array.isArray(types) ? types as Array<{ namespace?: unknown; mode?: unknown; kind?: unknown } | null> : [])
          .filter(t => typeof t?.namespace === 'string' && (t.mode === 'document' || (!t.mode && t.kind === 'document')))
          .map(t => t!.namespace as string));
      }
      return docSpaces.get(ws)!;
    };
    const documents = new Set<string>();
    const records = new Set<string>();
    let comments = 0;
    for (const row of rows) {
      const { place } = row;
      if (place.rel.startsWith('meta.comments.')) { comments++; continue; }
      if (place.rel.startsWith('meta.') || place.rel.startsWith('skills.')) continue;
      // One record per id, whichever of its copies the account holds; a history row alone is no record.
      if (/\.version\.\d+$/.test(place.rel)) continue;
      const base = place.rel.replace(/\.(latest|draft)$/, '');
      const isDoc = !!place.ws && (await docSpacesOf(place.ws)).some(n => base.startsWith(`${n}.`));
      (isDoc ? documents : records).add(`${place.ws ?? ''}\u0000${base}`);
    }
    if (workspaces || documents.size || records.size || comments) {
      out.push({ organism_id: orgId, organism_name: organism.name, workspaces, documents: documents.size, records: records.size, comments });
    }
  }
  return out.sort((a, b) => a.organism_name.localeCompare(b.organism_name));
}

/**
 * How many of this account's memory rows stay at an erasure, as the move decides it: the rows each
 * organism takes, and a registry record whose entries the organism takes. The rest go.
 */
export async function countRowsThatStay(deps: Deps, read: Map<string, HeldRow[]>): Promise<number> {
  const { storage, config } = deps;
  let n = 0;
  for (const [orgId, rows] of read) {
    if (!(await storage.getOrganism(orgId))) continue;
    n += (await rowsThatMove(deps, orgId, rows)).length;
    const registries = rows.filter(r => r.meta.key === registryKeyOf(orgId));
    if (!registries.length) continue;
    const holders = new Set([...(await workspaceRegistrations(storage, orgId, { nodeId: config.nodeId })).values()].map(r => r.record.ownerGaii));
    n += registries.filter(r => holders.has(r.identity)).length;
  }
  return n;
}

/**
 * May this account remove a row the organism holds? A row the organism holds belongs to no member,
 * so the one who removes it is an owner or admin of the organism, or the creator the registry names
 * for the workspace. `ws` absent is the organism's own root.
 */
export async function managesPlaceHeld(storage: Storage, organismId: string, ws: string | undefined, account: string): Promise<boolean> {
  const m = await storage.getMembership(organismId, account);
  if (!m || m.status !== 'active') return false;
  if (m.role === 'creator' || m.role === 'admin') return true;
  return !!ws && (await findWorkspaceRegistration(storage, organismId, ws))?.creator === account;
}
