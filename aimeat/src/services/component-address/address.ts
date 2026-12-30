/**
 * @file src/services/component-address/address.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner is ADDED to extension and cortex names; every address that worked before
 *   works as before. One place decides what an address names and under which name an install is stored.
 *
 *   WHY. An extension name (/v1/ext/<name>, memory `ext:<name>`, consents `ext:<name>`) and a cortex
 *   name (/v1/cortex/<name>/libs) were node-wide keys. A name an owner uninstalled, or a name the
 *   node had not shipped yet, went to whoever installed it next, and with it every app that loaded
 *   it, every consent that named it and every pinned version number (secaudit2026oct22 leads 589 and
 *   2827; wish wish-cortex-and-extension-names-live-in-the-owner-s-namespace, Jouni 2026-10-25).
 *
 *   THE RULE (Jouni, 2026-10-26): the owner is added, the format stays as close to the old one as
 *   possible, and no address that works now breaks.
 *   - An install keeps its bare name while that name is free. Every answer keeps `name` and adds
 *     `owner` and `full_name` (withOwnerFields).
 *   - `<owner>/<name>` is the exact address everywhere: the record stored so, or the alias of the
 *     bare record that account holds; `system/<name>` for a shipped one.
 *   - A bare name an uninstall released is written down with its holder (ReleasedComponentName).
 *     Another account's install of it is stored as `<owner>/<name>`, so the apps, consents and
 *     pinned versions that named the old one never reach it; only the holder takes the bare name back.
 *     An install asked for in full (PUT to `<owner>/<name>`) is stored so too.
 *   - A bare address: the bare record; else the caller's own `<caller>/<name>` (managing reads own
 *     first); else the first account that keeps that name under its own, unless the name is retired.
 *
 *   TWO LEVELS OF NAMES (Jouni, 2026-12-25). An account's extensions and cortexes may stand beside the
 *   platform's of the same name:
 *   - A plain name another account holds is not refused: the install is stored as `<owner>/<name>`.
 *     With the setting extensions.component_names at 'own', only the operator and the node take plain
 *     names, and everyone else's install is always `<owner>/<name>` (name-context.ts).
 *   - A stored record never changes its name, and an update lands on the record its holder has.
 *   - A plain name written in code (an app, a capability) is read for the code's owner (NameContext):
 *     the bare record first, except in code created after the owner took the name under their own.
 *     `nameSince` on the record is that moment; a record without it is from before and never comes first.
 *   - With 'own' and no bare record, code reaches its owner's record whenever the owner took the name,
 *     and its visitor's only when the owner has none (Jouni, 2026-12-28). A copied or moved app still
 *     reaches first what it was written against.
 * @structure SYSTEM_NAMESPACE · splitComponentAddress · isNamespacedName · namespacedName ·
 *   shortNameOf · findExtension · findCortex · cortexAnsweringPlain · cortexMeantInPage · ownComponent · Installer · installNameFor ·
 *   releaseBareName · isLegacyExtensionHead · extensionCallTarget · ownExtensionFileKey ·
 *   ownExtensionMemoryOwner · readExtensionMemory · readExtensionFile · InstallPlace · ownNameNotice · extensionToUpdate ·
 *   cortexToUpdate · placeExtensionInstall · placeCortexInstall · settleReclaimed · cortexLibPath · addressSegment · nameFieldsOf ·
 *   withOwnerFields · extensionHoldersOf
 * @usage const ext = await findExtension(storage, req.params.name, req.auth?.owner, 'manage');
 * @version-history
 *   2026-12-30 — A name longer than a component name can be is asked of no list (leanExtensions, leanCortexes).
 *   2026-12-28 — With names set to 'own' an app's plain name reaches its owner's record before its visitor's (findForCode).
 *   2026-12-28 — The order of the holders of one short name moved to storage/types/component-versions.ts
 *     (byNameTaken), which the erasure of an account asks too. Same order.
 *     cortexAnsweringPlain: whose cortex a plain address reaches, also without one record (F-3).
 *   2026-12-27 — unknownCallRef: the name in the 404 of a three-segment call to an extension of a closed
 *     account is the one a missing extension gets (consumer accounts phase 5).
 *   2026-12-26 — In an app that moved to another account, a plain name beside a plain record means the
 *     author's own where the app was made after the author took it (findForCode, cortexMeantInPage). A
 *     cortex asked for in full, `<owner>/<name>`, meets the plain record its account holds, so one
 *     account no longer installs one cortex twice under one full name (placeInstall).
 *   2026-12-26 — An answer adds `stored_name` beside `owner` and `full_name` (nameFieldsOf): a page could
 *     not name the memory area or the scheduler's rows of an extension stored as `<owner>/<name>`.
 *   2026-12-26 — A plain name another account takes between the reads of one placement puts the new cortex
 *     under `<owner>/<name>`, as a name it held before does; it answered 403.
 *   2026-12-26 — The account of an installer is read with localAccountOf. An uninstall keeps the date a
 *     namespaced record took its name, and a reinstall by its account takes it back (releaseName), so an
 *     app published in between goes on reaching its owner's own. An operator's update of a plain name
 *     lands on the operator's own record when there is one.
 *   2026-12-25 — Two levels of names: an install of a name another account holds is stored as
 *     `<owner>/<name>` in place of the refusal; a name several accounts hold answers the first holder in
 *     place of 409 AMBIGUOUS_NAME; the finders take a NameContext for a name written in code;
 *     readExtensionMemory and readExtensionFile read `ext:<name>` and `ext/<name>/` by the same rule.
 *   2026-12-25 — findBackingCapability answers the capability of a tool made from an app's data model
 *     (`model:<file>:<kind>:<verb>`; services/app-model-tools/capability.ts).
 *   2026-12-24 — heldBy() is exported: the dependency map asks which bare record an `<owner>/<name>` names.
 *   2026-12-21 — The accounts that keep a short name under their own are read by the stored name's
 *     suffix (`nameEndsWith: '/<short>'`), not by listing every extension or cortex on the node, which
 *     a bare name no record held cost on every request (security review portion 29, F-d5728f246f).
 *   2026-11-13 — A comment names services/cortex/activation.ts, where the cortex activation moved
 *     (structure programme 2026-11, unit 4).
 *   v1.4.0 — 2026-10-29 — A released-name row an account erasure or the held-name settlement wrote
 *     (`freed:`) leaves the name free for the next install; the apps that loaded it ask their owner
 *     before they load the new holder's (services/cortex-holder-change.ts; secaudit2026oct26 round 8c).
 *   v1.2.1 — 2026-10-27 — /v1/ext/<a>/<b>/<action>: the account's `<a>/<b>` takes the call over a bare
 *     extension `<a>` whose instance `<b>` was made after it (secaudit2026oct26,
 *     extensionCallTarget:bare-extension-head-shadows-owner-namespace).
 *   v1.3.0 — 2026-10-27 — A new bare install of a short name that only accounts keep under their own
 *     (no bare record, no released row) lands in the installer's namespace, so it does not take the
 *     bare address from the holder; the bare address of a shipped cortex name falls back to no
 *     account's namespaced copy (secaudit2026oct26).
 *   v1.2.0 — 2026-10-26 — The owner is additive: an install keeps its bare name (`<owner>/<name>` only
 *     when asked for in full or when another account released the name), answers keep `name` and add
 *     `owner` and `full_name`, and a bare name the caller has nothing under reaches the one account
 *     that keeps it under its own, or answers 409 AMBIGUOUS_NAME for two (Jouni, 2026-10-26).
 *   v1.1.0 — 2026-10-26 — ownExtensionFileKey and ownExtensionMemoryOwner: the owner's short-name
 *     file key `ext/<name>/...` and memory owner `ext:<name>` of its own extension name the stored
 *     ones, for the readers that try them after the address as written found nothing.
 *   v1.0.0 — 2026-10-25 — Initial (owner namespaces wish; secaudit2026oct22 leads 589 and 2827).
 */
import type { Storage, ExtensionRecord, CortexExtensionRecord, CapabilityRecord } from '../../storage/interface.js';
import { byNameTaken, isFreedRelease, type ComponentKind } from '../../storage/types/component-versions.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { localAccountOf } from '../../utils/gaii.js';
import { bundledCortexNames } from './bundled-cortex-names.js';
import { componentNaming, isAfter, tookNameAfter, type NameContext, type NameReader } from './name-context.js';
import { modelCapability } from '../app-model-tools/capability.js';

/** The namespace of what the node ships: bundled cortexes (system@<node>) and built-in extensions (system). */
export const SYSTEM_NAMESPACE = 'system';

/** An account name as the node writes it: lowercase letters, digits and inner hyphens. */
const OWNER_SEGMENT = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

/** `<owner>/<name>` → its two parts; anything else (a bare name, two slashes, an empty half) → null. */
export function splitComponentAddress(address: string): { owner: string; name: string } | null {
  const slash = address.indexOf('/');
  if (slash <= 0 || slash !== address.lastIndexOf('/')) return null;
  const owner = address.slice(0, slash);
  const name = address.slice(slash + 1);
  if (!name || !OWNER_SEGMENT.test(owner)) return null;
  return { owner, name };
}

export const isNamespacedName = (name: string): boolean => splitComponentAddress(name) !== null;
export const namespacedName = (owner: string, name: string): string => `${owner}/${name}`;
/** The name without its owner prefix: what the manifest calls it. */
export const shortNameOf = (name: string): string => splitComponentAddress(name)?.name ?? name;

/** Does `installedBy` hold names in the namespace `owner`? `system` is the node itself. */
/** Is a record installed by `installedBy` the one the account `owner` holds (`system` for a shipped one)? */
export function heldBy(installedBy: string | undefined, owner: string): boolean {
  return holds(installedBy, owner);
}

function holds(installedBy: string | undefined, owner: string): boolean {
  if (!installedBy) return false;
  if (owner === SYSTEM_NAMESPACE) return installedBy === SYSTEM_NAMESPACE || installedBy.startsWith(`${SYSTEM_NAMESPACE}@`);
  return installedBy === owner;
}

type Getter<T> = (name: string) => Promise<T | null>;

/**
 * How a bare name is read. 'call' (the default) is every read and call: the bare record first,
 * because that is what a published app, a capability or an offering meant by it, then the
 * caller's own `<caller>/<name>`. 'manage' is the caller managing their own things (activate,
 * remove, configure, export): their own first, then the bare record, whose permission check still
 * decides.
 */
export type BareNameReading = 'call' | 'manage';

/**
 * The released-name row of `name` that retires it. A storage that predates the rows (a unit test's
 * double of the storage interface) has none, so every rule reads as for a name never released. A row
 * an account erasure or the held-name settlement wrote (isFreedRelease) records only that the holder
 * changed: the name stays free for the next install, as it was before the row existed, and the apps
 * that loaded it ask their owner first (services/cortex/holder-change.ts; secaudit2026oct26 round 8c).
 */
async function releasedName(storage: Storage, kind: ComponentKind, name: string): Promise<{ holder: string; nameSince?: string } | null> {
  const row = typeof storage.getReleasedComponentName === 'function' ? await storage.getReleasedComponentName(kind, name) : null;
  return row && !isFreedRelease(row) ? row : null;
}

/** What the resolver reads of a record of either kind. */
type Named = { installedBy: string; name: string; installedAt: string; nameSince?: string };

const isCode = (who: NameReader): who is NameContext => typeof who === 'object' && who !== null;

/** One look at the store for one plain name. */
interface NameLook<T> {
  get: Getter<T>;
  list: () => Promise<T[]>;
  kind: ComponentKind;
  storage: Storage;
  address: string;
}

const ownRecord = <T>(look: NameLook<T>, owner: string | null | undefined): Promise<T | null> =>
  owner && OWNER_SEGMENT.test(owner) ? look.get(namespacedName(owner, look.address)) : Promise.resolve(null);

/** Is the plain name kept from every account but its own holder: released, or a cortex the node ships? */
async function isRetired(look: NameLook<unknown>): Promise<boolean> {
  // A shipped cortex name: apps load the pack from its bare address, which is the node's own even
  // while the bundled record is missing (secaudit2026oct26).
  return (look.kind === 'cortex' && bundledCortexNames().has(look.address))
    || (await releasedName(look.storage, look.kind, look.address)) !== null;
}

/**
 * The first account that holds the name under its own, when no bare record has it. The first one keeps
 * the plain address when another account installs the same name later, so nothing that reached it moves.
 * Records from before `nameSince` come first; then the date the name was taken. On a node that names by
 * 'own', only those records answer an account they do not belong to; `alsoOf` names the accounts whose
 * newer record counts too.
 */
async function firstHolder<T extends Named>(look: NameLook<T>, alsoOf: Array<string | null | undefined> = []): Promise<T | null> {
  const own = componentNaming() === 'own';
  const holders = (await look.list()).filter((r) => {
    const parts = splitComponentAddress(r.name);
    return parts?.name === look.address && (!own || !r.nameSince || alsoOf.includes(parts.owner));
  });
  holders.sort(byNameTaken);
  // The listing is lean (no scripts, no lib bodies): the whole record is read by its key.
  return holders[0] ? look.get(holders[0].name) : null;
}

/** A plain name an account typed: read as it always was, and the first holder in place of a refusal. */
async function findForCaller<T extends Named>(look: NameLook<T>, caller: string | null | undefined, reading: BareNameReading): Promise<T | null> {
  if (reading === 'manage') {
    const own = await ownRecord(look, caller);
    if (own) return own;
  }
  const bare = await look.get(look.address);
  // A plain name another account took after this one kept it under its own goes on meaning its own.
  if (bare && !bare.nameSince) return bare;
  const own = reading === 'manage' ? null : await ownRecord(look, caller);
  if (bare) return own && tookNameAfter(bare, own) ? own : bare;
  if (own || look.address.includes('/') || look.address.includes('@')) return own;
  return (await isRetired(look)) ? null : firstHolder(look);
}

/** Does a plain name in this code mean its owner's own record, before anything else is asked? */
async function meansOwn(code: Pick<NameContext, 'writtenAt'>, bare: Named | null, own: Named): Promise<boolean> {
  if (bare ? tookNameAfter(bare, own) : !own.nameSince) return true;
  return !!own.nameSince && isAfter(await code.writtenAt(), own.nameSince);
}

/**
 * The own record of the account that wrote this code, where a plain name in it meant that one beside the
 * plain record `bare` before the code moved to its present owner. Null for code that never moved, for a
 * copy, and for a name the author took under their own after they wrote the code.
 */
async function authorsOwn<T extends Named>(look: NameLook<T>, code: NameContext, bare: T): Promise<T | null> {
  const author = code.origin ? (await code.origin()).author : undefined;
  if (!author || author.owner === code.owner) return null;
  const theirs = await ownRecord(look, author.owner);
  return theirs && await meansOwn(author, bare, theirs) ? theirs : null;
}

/**
 * A plain name written in code. The bare record first, as for a caller, with one addition: in code
 * created after its owner took the name under their own, it means the owner's own. Code older than that
 * is answered as if the owner had none, so an install moves nothing that was published before it. An app
 * that moved to another account goes on meaning its author's by the same dates. With the setting at 'own'
 * and no bare record, the owner's comes before the visitor's whatever its date (Jouni, 2026-12-28).
 */
async function findForCode<T extends Named>(look: NameLook<T>, code: NameContext): Promise<T | null> {
  const bare = await look.get(look.address);
  const own = await ownRecord(look, code.owner);
  if (own && await meansOwn(code, bare, own)) return own;
  if (bare || look.address.includes('/') || look.address.includes('@')) return (bare && await authorsOwn(look, code, bare)) ?? bare ?? own;
  // No bare record. The accounts the code came from are asked before anybody else's: a copy of an app,
  // or an app that moved to another account, goes on reaching what it was written against.
  const origin = code.origin ? await code.origin() : null;
  let elsewhere: T | null = null;
  for (const account of origin?.accounts ?? []) {
    const theirs = account === code.owner ? null : await ownRecord(look, account);
    if (theirs && (!theirs.nameSince || isAfter(origin!.createdAt, theirs.nameSince))) return theirs;
    elsewhere ??= theirs;
  }
  // Under 'own' a plain name is its writer's: whoever visits, the owner's record comes before anybody else's.
  if (own && componentNaming() === 'own') return own;
  // The visitor's own, where the app has none: what every signed-in app call reached before.
  const visitors = code.visitor === code.owner ? null : await ownRecord(look, code.visitor);
  if (visitors && !visitors.nameSince) return visitors;
  const found = await isRetired(look)
    ? elsewhere ?? visitors ?? own
    : (await firstHolder(look, [code.owner, code.visitor])) ?? own ?? elsewhere;
  if (found || !code.libraries) return found;
  for (const account of await code.libraries()) {
    const theirs = await ownRecord(look, account);
    if (theirs) return theirs;
  }
  return null;
}

/**
 * The cortex a plain library address in an app's page (`/v1/cortex/<name>/libs/...`) means where that
 * address does not answer it by itself, or null: the page is then right as it is. The address is one for
 * everybody and is answered without a caller, so this names only the owner's own cortex in an app made
 * after it was installed, the author's own in an app that moved to another account, and, where the
 * address reaches nothing, the one of the account the app came from. An own cortex from before `nameSince` was never reached by its plain address beside another one.
 */
export async function cortexMeantInPage(storage: Storage, name: string, code: NameContext): Promise<CortexExtensionRecord | null> {
  const look = cortexLook(storage, name);
  const own = await ownRecord(look, code.owner);
  const bare = await look.get(name);
  if (own?.nameSince && await meansOwn(code, bare, own)) return own;
  const authors = bare ? await authorsOwn(look, code, bare) : null;
  if (authors) return authors;
  if (!code.origin || await findForCaller(look, null, 'call')) return null;
  for (const account of (await code.origin()).accounts) {
    const theirs = await ownRecord(look, account);
    if (theirs) return theirs;
  }
  return null;
}

async function findComponent<T extends Named>(look: NameLook<T>, who: NameReader, reading: BareNameReading): Promise<T | null> {
  const parts = splitComponentAddress(look.address);
  if (parts) {
    const stored = await look.get(look.address);
    if (stored) return stored;
    // The alias: a bare record reached through its holder's namespace.
    const bare = await look.get(parts.name);
    return bare && holds(bare.installedBy, parts.owner) ? bare : null;
  }
  return isCode(who) ? findForCode(look, who) : findForCaller(look, who, reading);
}

/**
 * The extension an address names: `<owner>/<name>` (stored, or the alias of a bare record its
 * holder holds), or a bare name, read for `who`: a caller's name (the bare record, then the caller's
 * own; with `reading: 'manage'` the caller's own first; then the first account that keeps the name
 * under its own) or a NameContext, the code the name is written in (`reading` is then not asked).
 */
export function findExtension(
  storage: Storage, address: string, who?: NameReader, reading: BareNameReading = 'call',
): Promise<ExtensionRecord | null> {
  return findComponent(extensionLook(storage, address), who, reading);
}

const extensionLook = (storage: Storage, address: string): NameLook<ExtensionRecord> =>
  ({ get: n => storage.getExtension(n), list: () => leanExtensions(storage, address), kind: 'extension', storage, address });

/** The cortex an address names, by the same rule as findExtension. */
export function findCortex(
  storage: Storage, address: string, who?: NameReader, reading: BareNameReading = 'call',
): Promise<CortexExtensionRecord | null> {
  return findComponent(cortexLook(storage, address), who, reading);
}

const cortexLook = (storage: Storage, address: string): NameLook<CortexExtensionRecord> =>
  ({ get: n => storage.getCortexExtension(n), list: () => leanCortexes(storage, address), kind: 'cortex', storage, address });

/**
 * The cortex the plain library address `plain` reaches for everybody, as if the record `without` were not
 * there: who answered the address before that record took it (services/cortex/holder-change.ts).
 */
export function cortexAnsweringPlain(storage: Storage, plain: string, without: string): Promise<CortexExtensionRecord | null> {
  const look = cortexLook(storage, plain);
  return findForCaller({
    ...look,
    get: async n => (n === without ? null : look.get(n)),
    list: async () => (await look.list()).filter(r => r.name !== without),
  }, null, 'call');
}

/** The names an answer gives a record. */
export interface NameFields { name: string; owner: string; full_name: string; stored_name: string }

/**
 * The names of a record as an answer shows them: `name` is the name its manifest gives, as always, and
 * three fields are added: `owner` (the installing account), `full_name` (`<owner>/<name>`, the exact
 * address that works everywhere) and `stored_name`, the key the record is kept under, which is what its
 * memory area `ext:<stored name>` and a scheduler job's `extensionName` are written with.
 */
export function nameFieldsOf(rec: { name: string; installedBy?: string }): NameFields {
  const parts = splitComponentAddress(rec.name);
  const owner = parts?.owner ?? (holds(rec.installedBy, SYSTEM_NAMESPACE) ? SYSTEM_NAMESPACE : String(rec.installedBy ?? ''));
  const name = parts?.name ?? rec.name;
  return { name, owner, full_name: owner && OWNER_SEGMENT.test(owner) ? namespacedName(owner, name) : rec.name, stored_name: rec.name };
}

/** A whole record with the names of nameFieldsOf. */
export function withOwnerFields<T extends { name: string; installedBy?: string }>(rec: T): T & NameFields {
  // `nameSince` is the resolver's own; JSON leaves an undefined field out of the answer.
  return { ...rec, nameSince: undefined, ...nameFieldsOf(rec) };
}

/**
 * The full names of the extensions accounts keep under their own name for this short name. On a node
 * that names by 'own', only the ones a plain name still reaches: another account's newer one is not
 * told to somebody who asks for the plain name.
 */
export async function extensionHoldersOf(storage: Storage, short: string): Promise<string[]> {
  return (await namespacedHolders(storage, 'extension', short)).filter(r => componentNaming() === 'shared' || !r.nameSince).map(r => r.name);
}

/**
 * The extensions whose stored name ends with `/<short>`, without scripts: the candidates for the
 * accounts that keep `short` under their own. The storage filters by the name, so a bare name no
 * record holds reads the matching rows and not every extension on the node, which every such
 * request did (security review portion 29, F-d5728f246f). The caller still compares each name.
 * A storage double without the listing (a unit test's) lists none, and neither does a name longer than
 * any record's: SQLite refuses a pattern that long, and the request answered 500.
 */
function leanExtensions(storage: Storage, short: string): Promise<ExtensionRecord[]> {
  return short.length <= INPUT_LIMITS.key && typeof storage.listExtensions === 'function' ? storage.listExtensions({ lean: true, nameEndsWith: `/${short}` }) : Promise.resolve([]);
}

/** The cortexes whose stored name ends with `/<short>`, lean, by the same rule as leanExtensions. */
function leanCortexes(storage: Storage, short: string): Promise<CortexExtensionRecord[]> {
  return short.length <= INPUT_LIMITS.key && typeof storage.listCortexExtensions === 'function' ? storage.listCortexExtensions({ lean: true, nameEndsWith: `/${short}` }) : Promise.resolve([]);
}

/** The record this owner already has under this short name: `<owner>/<name>`, or a bare `<name>` they hold. */
export async function ownComponent<T extends { installedBy: string }>(
  get: Getter<T>, ownerName: string, shortName: string,
): Promise<T | null> {
  const own = await get(namespacedName(ownerName, shortName));
  if (own) return own;
  const bare = await get(shortName);
  return bare && holds(bare.installedBy, ownerName) ? bare : null;
}

/**
 * The name a NEW install by `ownerName` is stored under, from the name its manifest gives. A
 * manifest name `<owner>/<name>` is read as `<name>` when `<owner>` is the installer; another
 * account's prefix is answered with `foreignPrefix` so the door decides (an extension refuses, a
 * cortex moves into the installer's namespace with a warning). A bare name this owner released is
 * theirs again (`reclaimed`), so a DELETE followed by a POST keeps every published address.
 */
export async function installNameFor(
  storage: Storage, kind: ComponentKind, installer: string | Installer, manifestName: string,
): Promise<{ name: string; shortName: string; reclaimed: boolean; foreignPrefix: string | null }> {
  const { owner: ownerName, operator } = installerOf(installer);
  const parts = splitComponentAddress(manifestName);
  const foreignPrefix = parts && parts.owner !== ownerName ? parts.owner : null;
  const shortName = parts ? parts.name : manifestName;
  // Asked for in full, in the installer's own namespace: stored so.
  if (parts && !foreignPrefix) return { name: manifestName, shortName, reclaimed: false, foreignPrefix };
  const released = await releasedName(storage, kind, shortName);
  // A bare name another account uninstalled stays retired: the install goes to `<owner>/<name>`, so
  // the apps, consents and memory that named the old one never reach this one.
  if (released && !holds(released.holder, ownerName)) {
    return { name: namespacedName(ownerName, shortName), shortName, reclaimed: false, foreignPrefix };
  }
  if (released) return { name: shortName, shortName, reclaimed: true, foreignPrefix };
  // On a node that names by 'own', a plain name is the operator's and the node's to give.
  if (componentNaming() === 'own' && !operator && OWNER_SEGMENT.test(ownerName)) {
    return { name: namespacedName(ownerName, shortName), shortName, reclaimed: false, foreignPrefix };
  }
  // A bare address with no bare record reaches the first account that keeps the name under its own
  // (findComponent). A new bare record would take that address from it, so the install goes to the
  // installer's own namespace, as a second namespaced holder does (secaudit2026oct26). With 'own'
  // only a record from before `nameSince` answers the bare address, so only that one is kept clear.
  // A shipped cortex name's bare address never falls back to an account, so nothing is taken there.
  if (!(kind === 'cortex' && bundledCortexNames().has(shortName)) && !(await bareRecord(storage, kind, shortName))
    && (await namespacedHolders(storage, kind, shortName)).some(r => splitComponentAddress(r.name)?.owner !== ownerName
      && (componentNaming() === 'shared' || !r.nameSince))) {
    return { name: namespacedName(ownerName, shortName), shortName, reclaimed: false, foreignPrefix };
  }
  return { name: shortName, shortName, reclaimed: false, foreignPrefix };
}

/** Who installs: the account, and what the caller may do beyond it. */
export interface Installer {
  owner: string;
  /** The caller is the operator (isOperatorCaller): a new plain name is theirs on a node that names by 'own'. */
  operator?: boolean;
  /** This act may replace a record another account holds: an operator's update of it in place. */
  replacesOthers?: boolean;
}

const installerOf = (installer: string | Installer): Installer => (typeof installer === 'string' ? { owner: installer } : installer);

/** The bare record of this kind under `name`. */
async function bareRecord(storage: Storage, kind: ComponentKind, name: string): Promise<Named | null> {
  return kind === 'extension' ? storage.getExtension(name) : storage.getCortexExtension(name);
}

/** The records of this kind that an account keeps under `<owner>/<short>`, lean. */
async function namespacedHolders(storage: Storage, kind: ComponentKind, short: string): Promise<Array<{ name: string; nameSince?: string }>> {
  const all: Array<{ name: string; nameSince?: string }> = kind === 'extension' ? await leanExtensions(storage, short) : await leanCortexes(storage, short);
  return all.filter(r => splitComponentAddress(r.name)?.name === short);
}

/**
 * Is the plain record the installer's account's to update, or kept from every installer? True for the
 * account itself, for a record written under one of its agents' or apps' identities (the owner check then
 * answers as before), and for a cortex name the node ships.
 */
function staysInTheWay(kind: ComponentKind, bare: Named, by: Installer): boolean {
  if (by.replacesOthers || !OWNER_SEGMENT.test(by.owner) || holds(bare.installedBy, by.owner)) return true;
  if (kind === 'cortex' && bundledCortexNames().has(bare.name)) return true;
  return localAccountOf(bare.installedBy ?? '') === by.owner;
}

/** The record an install by this account meets under a plain name: the bare one, else the account's own. */
async function heldUnderPlainName<T extends Named>(kind: ComponentKind, get: Getter<T>, by: Installer, name: string): Promise<T | null> {
  const bare = await get(name);
  const own = (): Promise<T | null> => (OWNER_SEGMENT.test(by.owner) ? get(namespacedName(by.owner, name)) : Promise.resolve(null));
  if (!bare || !staysInTheWay(kind, bare, by)) return own();
  // An operator may replace another account's record, and with one of their own the plain name means
  // that one: the other account's is then reached by its exact address only.
  return (by.replacesOthers && !staysInTheWay(kind, bare, { ...by, replacesOthers: false }) ? await own() : null) ?? bare;
}

/**
 * The extension a redeploy to this address lands on, or null when it makes a new one: `<owner>/<name>` as
 * written, or for a plain name the bare record the installer may update, else the installer's own.
 */
export function extensionToUpdate(storage: Storage, installer: Installer, address: string): Promise<ExtensionRecord | null> {
  return isNamespacedName(address) ? findExtension(storage, address) : heldUnderPlainName('extension', n => storage.getExtension(n), installer, address);
}

/** The cortex a redeploy to this address lands on, by the same rule as extensionToUpdate. */
export function cortexToUpdate(storage: Storage, installer: Installer, address: string): Promise<CortexExtensionRecord | null> {
  return isNamespacedName(address) ? findCortex(storage, address) : heldUnderPlainName('cortex', n => storage.getCortexExtension(n), installer, address);
}

/**
 * Where an install lands, for both kinds: the record it updates, or the name a new one is stored under.
 * A plain name another account holds is no longer refused: the install goes to `<owner>/<name>`.
 */
async function placeInstall<T extends Named>(
  storage: Storage, kind: ComponentKind, get: Getter<T>, installer: string | Installer, askedName: string,
): Promise<InstallPlace<T> & { shortName: string }> {
  const by = installerOf(installer);
  const parts = splitComponentAddress(askedName);
  const shortName = parts?.name ?? askedName;
  if (!parts) {
    const held = await heldUnderPlainName(kind, get, by, askedName);
    if (held) return { existing: held, name: held.name, shortName, notice: null };
    if (await get(askedName)) return newPlace(storage, kind, by, namespacedName(by.owner, askedName), shortName);
  } else if (parts.owner === by.owner && !(await get(askedName))) {
    // The account's plain record already has this full name: a second one would share its exact address.
    const plain = await get(shortName);
    if (plain && holds(plain.installedBy, by.owner)) return { existing: plain, name: plain.name, shortName, notice: null };
  }
  const placed = await installNameFor(storage, kind, by, askedName);
  const existing = await get(placed.name);
  // Another account can take the plain name after the reads above: the same rule holds for it then.
  if (existing && !parts && !staysInTheWay(kind, existing, by)) return newPlace(storage, kind, by, namespacedName(by.owner, askedName), shortName);
  if (existing) return { existing, name: existing.name, shortName, notice: null };
  return { ...await newPlace(storage, kind, by, placed.name, shortName, placed.reclaimed), ...(parts ? { notice: null } : {}) };
}

/** What an install is told about where it lands. */
export interface InstallPlace<T> {
  existing: T | null;
  /** The stored name: the existing record's, or the one a new record takes. */
  name: string;
  /** For a new record: when it takes the name. A name its holder takes back has the date it had, or none. */
  nameSince?: string;
  /** For a new record stored under the owner's own name though the plain one was asked for: what that means. */
  notice: string | null;
}

/**
 * A new record's place. A name its holder takes back is the one it was before: a plain name carries no
 * date, and `<owner>/<name>` the one its uninstall wrote down (releaseName), so the code its owner wrote
 * since goes on meaning it.
 */
async function newPlace(
  storage: Storage, kind: ComponentKind, by: Installer, name: string, shortName: string, reclaimed = false,
): Promise<{ existing: null; name: string; shortName: string; nameSince?: string; notice: string | null }> {
  const kept = isNamespacedName(name) ? await releasedName(storage, kind, name) : null;
  const nameSince = reclaimed ? undefined : kept && holds(kept.holder, by.owner) ? kept.nameSince : new Date().toISOString();
  return {
    existing: null, name, shortName, ...(nameSince ? { nameSince } : {}),
    notice: name === shortName ? null : ownNameNotice(name, shortName, kind),
  };
}

/** The sentence an install answers when it was stored as `<owner>/<name>`: how to reach it, and what older apps do. */
export function ownNameNotice(name: string, shortName: string, kind: ComponentKind): string {
  const stored = `Stored as "${name}", because the plain name "${shortName}" is not free for your account. "${name}" always reaches it. `;
  // An older app reaches it by the plain name there too (findForCode); a cortex file is served without that rule.
  if (kind === 'extension' && componentNaming() === 'own') {
    return `${stored}Inside your apps "${shortName}" means yours too. Only where an extension holds the plain name "${shortName}", or in an app copied from another account, `
      + `an app you published before goes on reaching what it reached until you write "${name}" in it.`;
  }
  return `${stored}Inside an app you publish from now on, "${shortName}" means yours too; an app you published before goes on reaching what it reached until you write "${name}" in it.`;
}

/**
 * Where an extension install lands, and what is already there (`existing`: the record it updates, or the
 * one that is in the way of a POST). Sets `record.name`, and `record.nameSince` on a new record.
 */
export async function placeExtensionInstall(
  storage: Storage, installer: string | Installer, record: { name: string; nameSince?: string },
): Promise<InstallPlace<ExtensionRecord>> {
  const place = await placeInstall(storage, 'extension', n => storage.getExtension(n), installer, record.name);
  record.name = place.name;
  if (place.nameSince) record.nameSince = place.nameSince; else delete record.nameSince;
  return place;
}

/**
 * Where a cortex install lands, by the same rule as placeExtensionInstall. `takenByOther`: the record
 * under the name is not the installer's to update, which the caller refuses. A manifest name with another
 * account's prefix goes into the installer's own namespace, with `warning`.
 */
export async function placeCortexInstall(
  storage: Storage, installer: string | Installer, ext: { name: string; shortName?: string; nameSince?: string },
): Promise<InstallPlace<CortexExtensionRecord> & { takenByOther: boolean; warning: string | null }> {
  const { owner: ownerName } = installerOf(installer);
  const asked = splitComponentAddress(ext.name);
  const foreign = asked && asked.owner !== ownerName;
  const place = await placeInstall(storage, 'cortex', n => storage.getCortexExtension(n), installer,
    foreign ? namespacedName(ownerName, asked.name) : ext.name);
  const warning = foreign
    ? `The name "${ext.name}" is in the namespace of the account "${asked.owner}". It was installed in your own namespace, as "${place.name}".`
    : null;
  ext.name = place.name;
  if (place.nameSince) ext.nameSince = place.nameSince; else delete ext.nameSince;
  if (foreign) ext.shortName = place.shortName;
  return { ...place, takenByOther: !!place.existing && !holds(place.existing.installedBy, ownerName), warning };
}

/** After a new install took a released name back: it is no longer released. */
export async function settleReclaimed(storage: Storage, kind: ComponentKind, name: string): Promise<void> {
  if (typeof storage.deleteReleasedComponentName === 'function') await storage.deleteReleasedComponentName(kind, name);
}

/**
 * An uninstall writes the name down with its holder. A bare name is kept for that holder. Nobody else
 * can create `<owner>/<name>`, so of that one only `nameSince`, the date the record took it, is kept for
 * the reinstall (newPlace).
 */
export async function releaseName(storage: Storage, kind: ComponentKind, name: string, holder: string, nameSince?: string): Promise<void> {
  const namespaced = isNamespacedName(name);
  if ((!namespaced && name.includes('/')) || !holder || typeof storage.recordReleasedComponentName !== 'function') return;
  await storage.recordReleasedComponentName({
    kind, name, holder, releasedAt: new Date().toISOString(), ...(namespaced && nameSince ? { nameSince } : {}),
  });
}

/**
 * The capability an app tool's `action_id` binds, read for the app's owner. A capability of an
 * extension is keyed `ext:<stored name>:<action>`; an owner who writes their own extension's bare
 * name (`ext:weather:run` for `alice/weather`) still means their own, so a bare id that finds no
 * capability is tried once more with the owner's own extension of that name. With `app`, the app the
 * tool belongs to, the extension the name means in that app decides first. A tool made from the data
 * model of the owner's app has no stored capability; its record is made from the binding, before all else,
 * so that no stored one can stand in for it.
 */
export async function findBackingCapability(
  storage: Storage, actionId: string, ownerName: string, app?: NameContext | null,
): Promise<CapabilityRecord | null> {
  const ofModel = modelCapability(actionId, ownerName);
  if (ofModel) return ofModel;
  const m = /^ext:([^:/]+):([^:]+)$/.exec(actionId);
  if (m && app) {
    const meant = await findExtension(storage, m[1], app);
    const theirs = meant && meant.name !== m[1] ? await storage.getCapability(`ext:${meant.name}:${m[2]}`) : null;
    if (theirs) return theirs;
  }
  const direct = await storage.getCapability(actionId);
  if (direct) return direct;
  if (!m) return null;
  const own = await findExtension(storage, m[1], ownerName, 'manage');
  return own && own.name !== m[1] ? storage.getCapability(`ext:${own.name}:${m[2]}`) : null;
}

/**
 * The stored form of a file key or an extension memory owner that an account writes with the short
 * name of its own extension. An extension's files are stored under `ext/<stored name>/...` and its
 * memory under `ext:<stored name>`, so the owner's `ext/weather/morning.txt` and `ext:weather` for
 * `alice/weather` mean `ext/alice/weather/morning.txt` and `ext:alice/weather`. Answers that form
 * when `ownerName` holds `<ownerName>/<name>`, null otherwise; the caller tries it only after the
 * address as written found nothing, so a bare record keeps its own address.
 */
export async function ownExtensionFileKey(storage: Storage, key: string, ownerName: string): Promise<string | null> {
  const m = /^ext\/([^/]+)\/(.+)$/.exec(key);
  if (!m) return null;
  const own = await ownExtensionNamed(storage, m[1], ownerName);
  return own ? `ext/${own}/${m[2]}` : null;
}

/** As ownExtensionFileKey, for the memory owner `ext:<name>` or `ext:<name>.<instance>`. */
export async function ownExtensionMemoryOwner(storage: Storage, memoryOwner: string, ownerName: string): Promise<string | null> {
  const m = /^ext:([^/.]+)(\..+)?$/.exec(memoryOwner);
  if (!m) return null;
  const own = await ownExtensionNamed(storage, m[1], ownerName);
  return own ? `ext:${own}${m[2] ?? ''}` : null;
}

/**
 * Read an extension's memory under the owner `ext:<name>` or `ext:<name>.<instance>` as it is written in
 * `who`'s request: `read` is asked for one memory owner after another until it answers. Where the name
 * means the reader's own (the rule of findExtension), only that one; otherwise the address as written, then
 * what the name reaches, then the signed-in reader's own. `ext:<owner>/<name>` that holds nothing is tried
 * as the bare record that account holds. Any other memory owner is read as written.
 */
export async function readExtensionMemory<T>(
  storage: Storage, memoryOwner: string, who: NameReader, read: (memoryOwner: string) => Promise<T | null>,
): Promise<T | null> {
  const m = /^ext:([^/.]+(?:\/[^/.]+)?)(\..+)?$/.exec(memoryOwner);
  if (!m) return read(memoryOwner);
  return readByMeaning(storage, m[1], who, name => read(`ext:${name}${m[2] ?? ''}`), false);
}

/**
 * Read a file an extension wrote, by the key `ext/<name>/...` as the app `code` writes it: as
 * readExtensionMemory, and the key as written also after the owner's own, because a listing of the files
 * answers stored keys. Any other key is read as written.
 */
export async function readExtensionFile<T>(
  storage: Storage, key: string, code: NameContext, read: (key: string) => Promise<T | null>,
): Promise<T | null> {
  const m = /^ext\/([^/]+)\/(.+)$/.exec(key);
  if (!m) return read(key);
  return readByMeaning(storage, m[1], code, name => read(`ext/${name}/${m[2]}`), true);
}

async function readByMeaning<T>(
  storage: Storage, name: string, who: NameReader, read: (stored: string) => Promise<T | null>, writtenToo: boolean,
): Promise<T | null> {
  const look = extensionLook(storage, name);
  if (name.includes('/')) {
    const found = await read(name);
    if (found !== null) return found;
    const alias = (await findExtension(storage, name))?.name;
    return alias && alias !== name ? read(alias) : null;
  }
  const own = await ownRecord(look, isCode(who) ? who.owner : who);
  // Only a record with a date comes before the address as written, so what an older one's readers get stays.
  if (own?.nameSince) {
    const bare = await look.get(name);
    if (isCode(who) ? await meansOwn(who, bare, own) : bare && tookNameAfter(bare, own)) {
      return (await read(own.name)) ?? (writtenToo ? read(name) : null);
    }
  }
  if (isCode(who)) {
    const bare = await look.get(name);
    const authors = bare ? await authorsOwn(look, who, bare) : null;
    if (authors) return (await read(authors.name)) ?? (writtenToo ? read(name) : null);
  }
  const written = await read(name);
  if (written !== null) return written;
  const others = isCode(who) ? [(await findForCode(look, who))?.name, (await ownRecord(look, who.visitor))?.name] : [own?.name];
  for (const other of new Set(others)) {
    const found = other && other !== name ? await read(other) : null;
    if (found !== null) return found;
  }
  return null;
}

/** The stored name `<ownerName>/<short>` when that account holds it, else null. */
async function ownExtensionNamed(storage: Storage, short: string, ownerName: string): Promise<string | null> {
  if (!OWNER_SEGMENT.test(ownerName) || short.includes('/')) return null;
  const ext = await storage.getExtension(namespacedName(ownerName, short));
  return ext && ext.installedBy === ownerName ? ext.name : null;
}

/** Is `head` a bare extension name the node knows: installed, or released by its holder? */
export async function isLegacyExtensionHead(storage: Storage, head: string): Promise<boolean> {
  if (await storage.getExtension(head)) return true;
  return (await releasedName(storage, 'extension', head)) !== null;
}

/**
 * What `/v1/ext/<a>/<b>/<action>` calls. The path was the instance form (`<name>/<instance>`) before
 * names carried an owner, and it is also the literal form of `<owner>/<name>`, so the order matters:
 * (1) an extension `<a>` the node knows by that key (installed, or a bare name released), with
 * instance `<b>`, so an old instance address keeps its meaning and never moves to an account
 * named `<a>`; (2) the caller's own extension `<a>` with instance `<b>`, or the app owner's when the
 * call comes from an app; (3) the extension `<a>/<b>`. `<a>` and `<b>` may carry a pinned version
 * (`name@1.2.0`).
 */
export async function extensionCallTarget(
  storage: Storage, a: string, b: string, who?: NameReader,
): Promise<{ extRef: string; instanceId?: string }> {
  const aName = stripPin(a);
  if (await isLegacyExtensionHead(storage, aName)) {
    if (OWNER_SEGMENT.test(a) && await namespacedCameFirst(storage, a, stripPin(b))) return { extRef: `${a}/${b}` };
    return { extRef: a, instanceId: b };
  }
  for (const owner of isCode(who) ? [who.owner, who.visitor] : [who]) {
    if (owner && OWNER_SEGMENT.test(owner) && await storage.getExtension(namespacedName(owner, aName))) return { extRef: a, instanceId: b };
  }
  if (OWNER_SEGMENT.test(a)) return { extRef: `${a}/${b}` };
  return { extRef: a, instanceId: b };
}

/**
 * The extension name a three-segment call is answered with when nobody has an extension `<a>`: what
 * extensionCallTarget ends in. A closed account's extension is refused with it (services/extension/invoke.ts).
 */
export function unknownCallRef(a: string, b: string): string {
  return OWNER_SEGMENT.test(a) ? `${a}/${b}` : a;
}

/**
 * Does the account `<a>`'s extension `<a>/<b>` take a three-segment call that the bare extension `<a>`
 * could also take as its instance `<b>`? Yes when `<a>/<b>` is installed and the bare extension had no
 * instance `<b>` when it was. A bare extension named like an account, with an instance named like that
 * account's extension added later, took over every call the served SDK sends for it
 * (secaudit2026oct26, extensionCallTarget:bare-extension-head-shadows-owner-namespace). An instance that
 * was there first keeps its address: an update keeps `installedAt` (routes/extensions/crud.ts).
 */
async function namespacedCameFirst(storage: Storage, a: string, b: string): Promise<boolean> {
  const ns = await storage.getExtension(namespacedName(a, b));
  const installed = ns ? Date.parse(ns.installedAt ?? '') : NaN;
  if (!ns || Number.isNaN(installed)) return false;
  const instance = await storage.getExtensionInstance(a, b);
  return !instance || !(Date.parse(instance.createdAt) <= installed);
}

function stripPin(raw: string): string {
  const at = raw.lastIndexOf('@');
  return at > 0 ? raw.slice(0, at) : raw;
}

/**
 * The name as one id segment, for ids derived from it that travel in a path of their own (a cortex's
 * board and action ids, `cortex-<name>-<component>`): `alice/recipes` becomes `alice-recipes`, a bare
 * name stays as it was, so an id an older activation made keeps its value. Two cortexes of one
 * account can still derive one id; a board of another account is refused at activation
 * (services/cortex/activation.ts foreignBoardRefusal).
 */
export const idStemOf = (name: string): string => name.replace('/', '-');

/** One URL path segment for a name: a namespaced name encoded as one segment (`alice%2Fweather`). */
export const addressSegment = (name: string): string => encodeURIComponent(name);

/**
 * The served address of one library file. A namespaced cortex is written with its two segments
 * (`/v1/cortex/<owner>/<name>/libs/<file>`), which no other route has; a bare one as before.
 */
export function cortexLibPath(name: string, file: string, version?: string | null): string {
  const pin = version ? `@${version}` : '';
  const parts = splitComponentAddress(name);
  const head = parts ? `${encodeURIComponent(parts.owner)}/${encodeURIComponent(parts.name)}` : encodeURIComponent(name);
  return `/v1/cortex/${head}${pin}/libs/${file}`;
}
