/**
 * @file src/storage/erased-cortex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an erasure takes of a cortex the erased account installed. Both storage providers
 *   call this from their owner cascade (postgres-kysely/methods/identity-erasure.ts
 *   deleteInstalledCortexesDb, sqlite/repos/cortex-erasure.ts deleteInstalledCortexes), so the rule
 *   cannot drift between them; each writes its own SQL. The start step and the operator's decision on
 *   a held name call the same two functions.
 *
 *   WHY THE RECORD GOES. A cortex record names the account that installed it (`installedBy`, the bare
 *   account name), and every ownership question about a cortex compares against that name. A deleted
 *   username is released for reuse (decision 2026-08-10), so the record goes with the account, and
 *   the cortex's own name is free for the next install.
 *
 *   WHY WHAT IT MADE GOES WITH IT. The record is the only thing that points at what an activation
 *   made: its actions, its schema locks, its boards and its prompt, ontology and seed records. They
 *   go with the record, so none of them stays with nothing that knows why it is there. The lib files,
 *   the kept versions and the dependency edges are keyed by the cortex's name, which the next install
 *   of that name takes, so they go too. A lock on an organism's keys is the organism's before this runs
 *   (services/workspace/place-held.ts), and a lock another holder has is never deleted here.
 * @structure
 *   - ErasedCortexParts: what one record's activation made, as the cascades delete it
 *   - erasedCortexParts(raw): read from the stored activationArtifacts (a JSON object or its text)
 *   - freedPlainNames(erased, left, retired) and shortNamesOf(names): the plain names to write down as freed
 * @usage
 *   const parts = erasedCortexParts(row.activationArtifacts);
 * @version-history
 *   v1.2.0 — 2026-12-28 — freedPlainNames: also the plain name an erased `<account>/<name>` answered is written
 *     down as freed (security review portions 85 and 86, F-3).
 *   v1.1.1 — 2026-12-26 — The description says what happens to a lock on an organism's keys. No change to
 *     the rule (security review portion 66, U4-18).
 *   v1.1.0 — 2026-12-26 — ownKeys and partsHolders: the prompts and ontologies an operator's activation
 *     stored under the operator go with the installer's account.
 *   v1.0.1 — 2026-09-26 — The description names where the Postgres function lives now, and its other
 *     callers. No change to the rule.
 *   v1.0.0 — 2026-09-26 — Initial: an account deletion takes the cortexes it installed (secaudit
 *     2026-09, R4 "found": the cortex record).
 */
import type { CortexActivationArtifacts } from './interface.js';
import { byNameTaken, type NamedRecord } from './types/component-versions.js';

/** What one cortex's activation made, read from its record, as the erasure deletes it. */
export interface ErasedCortexParts {
  /** The actions its activation published. */
  actionIds: string[];
  /** The identity they were published under, when the record names it. */
  actionProvider: string | null;
  /** The key patterns of its schema locks. */
  schemaKeys: string[];
  /** Its boards. */
  boardIds: string[];
  /** Its prompt, ontology and seed records, written under the principal that activated it. */
  memoryKeys: string[];
  /** Those of them whose key carries the cortex's name (prompts and ontologies), so no one else's record has it. */
  ownKeys: string[];
  /** The identities the activations stored them under, other than the installer's account name. */
  partsHolders: string[];
}

/**
 * The plain names whose library addresses the erased cortexes answered: each plain one, and the short name
 * of each `<account>/<name>` that the plain address reached, because no plain record had it and this account
 * took it first (services/component-address/address.ts firstHolder). The erasure writes each one down as
 * freed. The full name is not written down: it names the person, and the install under a name registered
 * again reads the account's own age (services/cortex/holder-change.ts). `left` are the other records of
 * those short names and `retired` the plain names an uninstall keeps for their holder.
 */
export function freedPlainNames(erased: NamedRecord[], left: NamedRecord[], retired: ReadonlySet<string>): string[] {
  const shortOf = (name: string): string => name.slice(name.indexOf('/') + 1);
  const all = [...erased, ...left];
  const answered = erased.filter(r => !r.name.includes('/')
    || (!retired.has(shortOf(r.name)) && !all.some(o => o.name === shortOf(r.name))
      && all.filter(o => o.name.includes('/') && shortOf(o.name) === shortOf(r.name)).sort(byNameTaken)[0] === r));
  return answered.map(r => shortOf(r.name));
}

/** The short names of the erased cortexes stored as `<account>/<name>`: what freedPlainNames needs the other records of. */
export const shortNamesOf = (names: string[]): string[] => names.filter(n => n.includes('/')).map(n => n.slice(n.indexOf('/') + 1));

/**
 * The parts of one stored activation. `raw` is the record's activationArtifacts as the provider
 * returns it: an object on Postgres (JSONB), the JSON text on SQLite. A field that is missing or not
 * a list of strings reads as empty, and a text that does not parse reads as an activation that made
 * nothing, so an odd record never stops an erasure; the record itself is deleted either way.
 */
export function erasedCortexParts(raw: unknown): ErasedCortexParts {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the stored text is not JSON, so the activation lists nothing
    try { value = JSON.parse(raw); } catch { value = {}; }
  }
  const a = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof CortexActivationArtifacts, unknown>>;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
  return {
    actionIds: list(a.actionIds),
    actionProvider: typeof a.actionProvider === 'string' && a.actionProvider !== '' ? a.actionProvider : null,
    schemaKeys: list(a.schemaKeys),
    boardIds: list(a.boardIds),
    memoryKeys: [...new Set([...list(a.promptKeys), ...list(a.ontologyKeys), ...list(a.seedDataKeys)])],
    ownKeys: [...new Set([...list(a.promptKeys), ...list(a.ontologyKeys)])],
    partsHolders: list(a.partsHolders),
  };
}
