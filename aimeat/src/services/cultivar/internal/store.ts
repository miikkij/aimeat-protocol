/**
 * @file src/services/cultivar/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where Cultivar parts are stored, and what one stored part is.
 *
 *   A STORE OF ITS OWN, NOT A DESIGN BOOK KIND. The Design Book was read before this was chosen
 *   (services/design-book/service.ts), and three things it is built on do not hold for a part:
 *     1. A Design Book part carries no script, because its preview is served from the node's own
 *        origin. A Cultivar part IS script. Stored as a Book kind it would sit one mistake away
 *        from the Book's preview and bench, which render what they are given on that origin.
 *     2. A Book part is one body that changes under its id, and its history is the record's
 *        versions. A Cultivar version is named by its text and never changes; an app holds version
 *        1 while version 2 is offered, so every version stays readable by its name for good.
 *     3. A Book part fades when nobody takes it. A Cultivar part is judged by its promises, each
 *        run by the node on every version, and by the apps that hold a copy.
 *   What is taken from the Book is its pattern, which is why no table was added: the records are
 *   memory records under the node's own system identity (`system@{nodeId}`), which no token can act
 *   as, so the only way to write one is through this service. Reach works as a style kit's does:
 *   own, one organism, or the whole node.
 *
 *   THE RECORDS ARE PRIVATE, unlike the Book's. A generic memory route answers a public record of
 *   the system identity to anyone, and a part of reach "own" or "organism" must be read by nobody
 *   outside its reach. Every read goes through service.ts, which applies the reach.
 *
 *   Three kinds of record:
 *     cultivar.part.<name>            the card, the list of versions, the last promise run on each
 *     cultivar.text.<name>.<hash>     the text of one version; written once, never changed
 *     cultivar.promises.<name>        the promise script and the files it reads
 *   One key per part and one per version: a version is an entity a builder takes on its own, and
 *   a part of 40 kB with twenty versions would not fit one value.
 *
 *   WHICH APP HOLDS WHICH PART IS NOT HERE. It is in the dependency map (services/dependency-map.ts,
 *   edges of kind 'part'), read from the marks in each app's source at publish, so it follows the
 *   app through fork, delete and account erasure with no code of its own.
 *
 *   BETWEEN NODES: not built. Parts travel between nodes through a package repository later, and a
 *   package has no component type for a part yet (storage/types/packages.ts). When it gets one,
 *   the export is these three records of one part, and the import is `offer` with the same texts,
 *   which names every version by its text again and runs the promises on this node.
 * @structure CultivarPart · PartVersion · StoredPromises · partRecordKey · textRecordKey · promisesRecordKey · readPart ·
 *   listParts · readText · readPromises · writeTextOnce · stageOf · USE_KINDS · REACHES · STATUSES · LIMITS · MAX_PARTS_PER_ACCOUNT
 * @usage
 *   const part = await readPart(deps, 'zip-read');
 *   const text = await readText(deps, 'zip-read', part.versions.at(-1)!.hash);
 * @version-history
 *   2026-12-26 — CultivarPart.approved, the version the operator approved for the whole node (security review U5,
 *     decision 10, F-12e6e2e242); MAX_PARTS_PER_ACCOUNT (decision 17).
 *   2026-12-26 — writeTextOnce answers whether this call stored the text, so an offer that lost the
 *     name takes its own text back (security review portion 71, F-bce7bc238e). partOf reads a part from a
 *     record the caller holds with its version (removePart; coherence Q3).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { systemGhiiFor } from '../../compliance-record/register.js';
import { logger } from '../../../utils/logger.js';
import { summarise, type PromiseRun } from './promise-run.js';

export const CULTIVAR_PART_PREFIX = 'cultivar.part.';
export const CULTIVAR_TEXT_PREFIX = 'cultivar.text.';
export const CULTIVAR_PROMISES_PREFIX = 'cultivar.promises.';

/** What kind of use a part has. A showpiece is a striking part for a named situation. */
export const USE_KINDS = ['general', 'domain', 'showpiece'] as const;
export type UseKind = (typeof USE_KINDS)[number];
/** Who reads a part: the one who offered it, the members of one organism, or everyone on the node. */
export const REACHES = ['own', 'organism', 'node'] as const;
export type Reach = (typeof REACHES)[number];
/** `proposed`: only its offerer takes it. `offered`: everyone in its reach does. `retired`: nobody new does. */
export const STATUSES = ['proposed', 'offered', 'retired'] as const;
export type PartStatus = (typeof STATUSES)[number];
/** How far a part has come: its card is written, its promises ran and held, others may take it. */
export type PartStage = 'read' | 'tried' | 'offered';

export const LIMITS = {
  /** The largest text of one version, and of a promise script. */
  textBytes: 256 * 1024,
  /** Every file the promises read, as base64, together. */
  fixtureChars: 256 * 1024,
  fixtures: 20,
  versions: 40,
  /** How many versions one call runs the promises on; the newest ones. */
  runsPerCall: 4,
} as const;

/**
 * How many parts one account holds, retired ones included: the first offer of a new name over it is
 * refused (409 PART_LIMIT). The records are the node's own (cultivarOwner), so the person's memory
 * ceilings never see them, and this count is the limit. 50 is the number of apps one account
 * publishes by default (config.maxAppsPerAgent), and a part is harvested from an app that settled in
 * use; the accounts in the tests hold one to three (security review U5, decision 17).
 */
export const MAX_PARTS_PER_ACCOUNT = 50;

export interface PartVersion {
  /** The version's name: 12 hex characters of the sha256 of its text (marks.ts). */
  hash: string;
  /** Its number in the order the versions were offered, from 1. Promises say `since` in this number. */
  label: number;
  /** What this version is, in one or two sentences. */
  what: string;
  bytes: number;
  offered_at: string;
  /** Set when apps on an older version should take this one: the reason, in words. */
  urgent?: string;
}

export interface PartOrigin {
  /** The app the part was harvested from, as "owner/filename", when it is an app on this node. */
  app?: string;
  /** Where it came from, in words: the app, its version, how the part was cut out. */
  note: string;
}

/** The stored record value: the part's card, its versions and what the node computed about them. */
export interface CultivarPart {
  spec: 'aimeat.cultivar.part/v1';
  name: string;
  /** One sentence a person understands. */
  job: string;
  use: UseKind;
  /** The field, for a part of use "domain". */
  domain?: string;
  use_when: string;
  not_when: string;
  entry_points: string[];
  needs: string[];
  /** Node libraries the part needs loaded before it, as served paths. */
  libs: string[];
  travels_with: string;
  cut: string;
  evidence: string;
  origin: PartOrigin;
  reach: Reach;
  organism?: string;
  status: PartStatus;
  /** The principal that offered it (an agent's GAII, or the owner's GHII). */
  offered_by: string;
  /** The account the part belongs to: the identity the ownership rules compare against. */
  offered_by_owner: string;
  versions: PartVersion[];
  /** The name of the promise script's text, or null while the part has no promises. */
  promises_hash: string | null;
  /** The last run of the promises on each version, by the version's hash. */
  runs: Record<string, PromiseRun>;
  /**
   * For reach "node": the hash of the newest version the operator approved when offering the part.
   * Another account gets no newer one by default (service.ts recommendedVersion). Absent on a part
   * offered before 2026-12-26 until its next version is added (security review U5, decision 10).
   */
  approved?: string;
  created_at: string;
  updated_at: string;
}

export interface StoredPromises {
  spec: 'aimeat.cultivar.promises/v1';
  name: string;
  script: string;
  fixtures: Record<string, string>;
}

interface StoredText { spec: 'aimeat.cultivar.text/v1'; name: string; hash: string; text: string }

export interface CultivarDeps { storage: Storage; config: AimeatConfig }

export const partRecordKey = (name: string): string => `${CULTIVAR_PART_PREFIX}${name}`;
export const textRecordKey = (name: string, hash: string): string => `${CULTIVAR_TEXT_PREFIX}${name}.${hash}`;
export const promisesRecordKey = (name: string): string => `${CULTIVAR_PROMISES_PREFIX}${name}`;
/** The identity every Cultivar record is stored under. */
export const cultivarOwner = (config: Pick<AimeatConfig, 'nodeId'>): string => systemGhiiFor(config.nodeId);

function parse<T>(rec: MemoryRecord | null): T | null {
  if (!rec) return null;
  try {
    return (typeof rec.value === 'string' ? JSON.parse(rec.value) : rec.value) as T;
  } catch (err) {
    logger.warn('cultivar: a stored record is not readable JSON and is read as absent', { key: rec.key, error: String(err) });
    return null;
  }
}

/** One part as stored, or null. The caller applies the reach (service.ts). */
export async function readPart(deps: CultivarDeps, name: string): Promise<CultivarPart | null> {
  return partOf(await deps.storage.getMemory(cultivarOwner(deps.config), partRecordKey(name)));
}

/** The part a stored record holds, or null: for a caller that needs the record's version too. */
export function partOf(rec: MemoryRecord | null): CultivarPart | null {
  const part = parse<CultivarPart>(rec);
  return part && part.spec === 'aimeat.cultivar.part/v1' ? part : null;
}

/** Every part as stored, by name. The registry is a curated set; the caller applies the reach. */
export async function listParts(deps: CultivarDeps): Promise<CultivarPart[]> {
  const rows = await deps.storage.listMemory(cultivarOwner(deps.config), { prefix: CULTIVAR_PART_PREFIX, tags: ['cultivar'] });
  const out: CultivarPart[] = [];
  for (const row of rows) {
    const part = parse<CultivarPart>(row);
    if (part && part.spec === 'aimeat.cultivar.part/v1') out.push(part);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The text of one version, or null when this node does not hold it. */
export async function readText(deps: CultivarDeps, name: string, hash: string): Promise<string | null> {
  const rec = parse<StoredText>(await deps.storage.getMemory(cultivarOwner(deps.config), textRecordKey(name, hash)));
  return rec && typeof rec.text === 'string' ? rec.text : null;
}

/** Store a version's text under its name. A text already stored under that name is left as it is. True when this call stored it. */
export async function writeTextOnce(deps: CultivarDeps, name: string, hash: string, text: string): Promise<boolean> {
  const now = new Date().toISOString();
  const value: StoredText = { spec: 'aimeat.cultivar.text/v1', name, hash, text };
  return !!await deps.storage.createMemoryIfAbsent({
    key: textRecordKey(name, hash), ownerGaii: cultivarOwner(deps.config), value: JSON.stringify(value),
    visibility: 'private', tags: ['cultivar', 'text'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

/** The promise script of a part and the files it reads, or null. */
export async function readPromises(deps: CultivarDeps, name: string): Promise<StoredPromises | null> {
  const rec = parse<StoredPromises>(await deps.storage.getMemory(cultivarOwner(deps.config), promisesRecordKey(name)));
  return rec && typeof rec.script === 'string' ? { ...rec, fixtures: rec.fixtures ?? {} } : null;
}

/** The newest version of a part, or undefined for a part with none. */
export function newestOf(part: Pick<CultivarPart, 'versions'>): PartVersion | undefined {
  return part.versions[part.versions.length - 1];
}

/** The run that counts for a version: the one made with the part's current promise script. */
export function currentRun(part: Pick<CultivarPart, 'runs' | 'promises_hash'>, hash: string): PromiseRun | undefined {
  const run = part.runs[hash];
  return run && run.promises_hash === part.promises_hash ? run : undefined;
}

/** Whether the newest version's own promises ran on this node and all held. */
export function isTried(part: CultivarPart): boolean {
  const newest = newestOf(part);
  if (!newest) return false;
  const own = summarise(currentRun(part, newest.hash), newest.label);
  return !!own && own.of > 0 && own.passed === own.of;
}

/**
 * How far a part has come. `read`: it has a card. `tried`: the promises of its newest version ran
 * on this node and all held. `offered`: everyone in its reach may take it.
 */
export function stageOf(part: CultivarPart): PartStage {
  // A part of reach "own" is offered to nobody else, so its stage says only what the node computed.
  if (part.status === 'offered' && part.reach !== 'own') return 'offered';
  return isTried(part) ? 'tried' : 'read';
}
