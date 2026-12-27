/**
 * @file src/services/owner/internal/erasure-extension-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for the records an extension keeps in its own namespace
 *   (`ext:<name>` and `ext:<name>.<instance>`) and that name the erased person or an agent of theirs.
 *   Another account installed the extension, so no deletion by owner reaches them, and a deleted account
 *   name is released for reuse: a role given to the name passed to the next person who registered it.
 *
 *   The record belongs to the extension and stays. A full identity in it (`name@node`, `agent#name@node`)
 *   becomes the erasure's pseudonym, in a value, in a field's name and in the record's key. A bare name is
 *   replaced only in a field that holds an account's name, because elsewhere it may be a word.
 *
 *   THREE RECORDS OF THE BUNDLED PACKAGES are decided by what they are (RULES):
 *     - `iam.assignments`: a row that gives the person a role goes; it is nothing but its name.
 *     - `iam.config`: an owner who is erased is removed, and the installer can claim the place again. A
 *       pseudonym there would leave the roles with nobody who can change them.
 *     - `listings`: an offer whose seller is erased goes; nobody is left to answer it.
 * @structure keyWithoutParty · RULES · nextName · withoutParty(value, who) · eraseExtensionRecordsOf(storage, name, ghii, pseudonym)
 * @usage const n = await eraseExtensionRecordsOf(storage, name, ghii, pseudonym);   // erasure-shared-records.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 84, question 1).
 */
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { ACCOUNT_NAME_FIELDS, erasedNames, mapJsonStrings, type ErasedNames } from '../../../storage/erased-names.js';
import { casPause, CAS_ATTEMPTS, UNCHANGED, updateMemoryRecord } from '../../record-cas.js';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Records read at once. A value can be a megabyte. */
const PAGE = 50;

/** Whether a stored identity is the party's. The packages compare a name without regard to case. */
function names(who: ErasedNames, v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const id = v.toLowerCase();
  return id === who.name || who.ghiis.some((g) => { const own = g.toLowerCase(); return id === own || id.endsWith(`#${own}`); });
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A key, or a text that can be one because it has no space, with the party's identities replaced. The parts of a
 * key are often joined with a dot (`profile.alice@node.theme`), which ErasedNames.text takes for a longer name,
 * as it must in running text. A list of keys takes the same change as the keys, so it still leads to the records.
 */
function keyWithoutParty(who: ErasedNames): (key: string) => string {
  const own = new RegExp(`(?<![a-z0-9_+-])(?:[^\\s#@"'<>(),.:/]{1,96}#)?(?:${who.ghiis.map(escapeRegExp).join('|')})(?![a-z0-9-])`, 'giu');
  return key => key.replace(own, who.pseudonym);
}

/** What a record of a bundled package becomes before the names in it are replaced, by the record's key. */
const RULES: Readonly<Record<string, (value: unknown, who: ErasedNames) => unknown>> = {
  'iam.assignments': (value, who) => (isObj(value) && Object.keys(value).some(k => names(who, k))
    ? Object.fromEntries(Object.entries(value).filter(([k]) => !names(who, k))) : value),
  'iam.config': (value, who) => (isObj(value) && names(who, value.ownerGhii)
    ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'ownerGhii')) : value),
  listings: (value, who) => (Array.isArray(value) && value.some(l => isObj(l) && names(who, l.seller))
    ? value.filter(l => !(isObj(l) && names(who, l.seller))) : value),
};

/** `wanted`, or with the next free number after it: a person and their agents take the same pseudonym. */
function nextName(used: Map<string, number>, wanted: string): string {
  const n = (used.get(wanted) ?? 0) + 1;
  used.set(wanted, n);
  return n === 1 ? wanted : `${wanted}.${n}`;
}

/** The fields of one object with the party's identities replaced in their names; the same list when none names it. */
function renamedFields(entries: Array<[string, unknown]>, rename: (key: string) => string): Array<[string, unknown]> {
  if (!entries.some(([k]) => rename(k) !== k)) return entries;
  const taken = new Set(entries.map(([k]) => k));
  const used = new Map<string, number>();
  return entries.map(([k, v]) => {
    const next = rename(k);
    if (next === k) return [k, v];
    let free = nextName(used, next);
    while (taken.has(free)) free = nextName(used, next);
    return [free, v];
  });
}

/** The value with the field names replaced. With a list of its own in place of recursion, as mapJsonStrings. */
function withoutPartyInFields(value: unknown, rename: (key: string) => string): unknown {
  if (!value || typeof value !== 'object') return value;
  const root: { value: unknown } = { value };
  const open: Array<{ holder: object; key: string }> = [{ holder: root, key: 'value' }];
  let changed = false;
  for (let at = open.pop(); at; at = open.pop()) {
    const { holder, key } = at;
    const before = (holder as Json)[key] as object;
    const entries = Object.entries(before);
    const fields = Array.isArray(before) ? entries : renamedFields(entries, rename);
    if (fields !== entries) changed = true;
    const copy: object = Array.isArray(before) ? [...before] : Object.fromEntries(fields);
    // Defined and not assigned: a stored field can be called `__proto__`.
    Object.defineProperty(holder, key, { value: copy, writable: true, enumerable: true, configurable: true });
    for (const [k, v] of fields) if (v && typeof v === 'object') open.push({ holder: copy, key: k });
  }
  return changed ? root.value : value;
}

/** A record's value without the party's name, or the same value when nothing in it names the party. */
export function withoutParty(recordKey: string, value: unknown, who: ErasedNames): unknown {
  const decided = Object.hasOwn(RULES, recordKey) ? RULES[recordKey]!(value, who) : value;
  // Its field names are whole identities, and one that only begins like the party's is somebody else.
  if (recordKey === 'iam.assignments') return decided;
  const inKey = keyWithoutParty(who);
  const strings = mapJsonStrings<boolean>(decided, false,
    (nameField, key) => (key === null ? nameField : ACCOUNT_NAME_FIELDS.has(key)),
    (s, nameField) => (nameField && s === who.name ? who.pseudonym : /\s/.test(s) ? who.text(s) : inKey(s)));
  return withoutPartyInFields(strings, inKey);
}

/** Store the record under a key without the party's name. A write meanwhile is kept: the move starts again from it. */
async function moveRecord(storage: Storage, owner: string, key: string, free: () => string): Promise<void> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const rec: MemoryRecord | null = await storage.getMemory(owner, key);
    if (!rec) return;
    let to = free();
    while (!(await storage.createMemoryIfAbsent({ ...rec, key: to, version: 1 }))) to = free();
    if (await storage.deleteMemoryIfVersion(owner, key, rec.version)) {
      // Not left in the bin: the bin would keep the name, and a restore would bring it back.
      await storage.purgeBinnedMemory(owner, [key]);
      return;
    }
    await storage.deleteMemory(owner, to);
    await storage.purgeBinnedMemory(owner, [to]);
  }
  throw new Error(`a record of ${owner} changed at every try; try again`);
}

/** Take the erased account's name out of every extension's own records. Answers how many records changed. */
export async function eraseExtensionRecordsOf(storage: Storage, name: string, ghii: string, pseudonym: string): Promise<number> {
  const who = erasedNames(name, [ghii], pseudonym);
  const newKey = keyWithoutParty(who);
  const used = new Map<string, number>();
  let changed = 0;
  for (let after: { ownerGaii: string; key: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ ownerPrefix: 'ext:', archived: 'include', limit: PAGE, ...(after ? { after } : {}) });
    for (const rec of items) {
      const wanted = newKey(rec.key);
      const rename = wanted !== rec.key;
      const inValue = withoutParty(rec.key, rec.value, who) !== rec.value;
      if (inValue) {
        // Decided again on the version that is written, so another person's change at the same moment stays.
        await updateMemoryRecord(storage, rec.ownerGaii, rec.key, (cur) => {
          if (!cur) return UNCHANGED;
          const value = withoutParty(cur.key, cur.value, who);
          return value === cur.value ? UNCHANGED : { value };
        });
      }
      if (rename) await moveRecord(storage, rec.ownerGaii, rec.key, () => nextName(used, `${rec.ownerGaii} ${wanted}`).slice(rec.ownerGaii.length + 1));
      if (inValue || rename) changed++;
    }
    const last = items[items.length - 1];
    if (!last || items.length < PAGE) return changed;
    after = { ownerGaii: last.ownerGaii, key: last.key };
  }
}
