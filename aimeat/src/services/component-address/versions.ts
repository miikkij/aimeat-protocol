/**
 * @file src/services/component-address/versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Kept versions of extensions and cortexes, and the pinned address. Every install and
 *   update stores a snapshot under (kind, name, version); `name@1.2.0` in an address resolves to
 *   that snapshot, and a bare `name` to the live record, so an app built against one version keeps
 *   running it while the same cortex or extension moves on for everyone else. The dependency map
 *   (services/dependency-map.ts) records which version an app pinned, which is how a list can say
 *   "3 apps use 1.4, the latest is 1.5".
 *
 *   A KEPT VERSION IS IMMUTABLE. `name@1.2.0` is an address an app is built against, and a cortex
 *   lib at a pinned address is served `immutable`, so a browser keeps it for a year. What it serves
 *   is the code first kept under that version, for good: the store never replaces a kept version, a
 *   deploy that brings other code under one is refused before it writes (keptVersionRefusal), and a
 *   pinned address reads the kept snapshot even when the pin names the live version.
 * @structure splitPinnedName · isPinnableVersion · snapshotExtensionVersion · snapshotCortexVersion ·
 *   servedCortexLibs · extensionCodeOf · cortexCodeOf · versionExistsRefusal · keptVersionRefusal ·
 *   cortexLibsAfterDeploy · nextFreeVersion · resolveExtensionForCall · resolveCortexLib ·
 *   listVersions · forgetVersions · backfillComponentVersions · keptByBackfill
 * @usage
 *   const { name, version } = splitPinnedName('aimeat-cadence-cortex@1.5.0');
 *   const r = await resolveExtensionForCall(storage, 'btc-price-data@1.2.0');
 *   const refusal = await keptVersionRefusal(storage, 'extension', name, record.version, extensionCodeOf(record));
 * @version-history
 *   2026-12-29 — keptByBackfill: tells the snapshot a start of the node made of an installed record from
 *     the one a deploy made (security review portion 92, H-1).
 *   2026-12-28 — resolveExtensionForCall takes `storedName`: the name of a record found already is read as
 *     that record and not again for the caller (security review portions 85 and 86, F-1).
 *   2026-12-27 — resolveCortexLib answers a closed account's cortex as a missing one (consumer accounts
 *     phase 5).
 *   2026-12-25 — resolveExtensionForCall takes who the name is read for: a caller, or the code it is
 *     written in (./name-context.ts).
 *   2026-12-21 — A pinned call runs the kept code under the live action's terms: `commercial`,
 *     `tollMorsels`, `public` and `decision` come from the live action with the same id, and a kept
 *     action the live record no longer has is not offered (F-64b6aa5639). bumpVersion scans from the
 *     end in linear time, and a pinnable version is at most EXT_VERSION_MAX_LENGTH characters
 *     (F-9bccd9df15; security review portion 29).
 *   2026-12-20 — snapshotCortexVersion and servedCortexLibs moved unchanged to ./cortex-snapshot.ts and
 *     are re-exported here, so the bundled cortex seeder keeps versions without an import cycle.
 *   v1.3.0 — 2026-10-27 — A pinned call to kept code whose action scripts differ from the live ones
 *     runs without the operator's emailPolicy 'unrestricted' grant, which belongs to the live code; a
 *     kept version records its writer (installedByPrincipal) and a pinned call names it, falling back
 *     to the live writer for a snapshot kept before (secaudit2026oct26).
 *   v1.2.0 — 2026-10-25 — The resolvers read the address through services/component-address.ts:
 *     `<owner>/<name>`, the alias of a bare record, and for a call a bare name (the bare record, else
 *     the caller's own);
 *     the answer's `name` is the stored name (owner namespaces wish, secaudit2026oct22).
 *   v1.1.0 — 2026-09-24 — A kept version is immutable (secaudit 2026-09, A6-7). Saving an existing
 *     (kind, name, version) replaced its snapshot, and a pinned call at the live version ran the live
 *     record, so a redeploy or an action PATCH under an unchanged version changed what every caller
 *     pinned to it ran. The store now keeps a version once; keptVersionRefusal() refuses other code
 *     under a kept version before a deploy writes, with one wording for every door; the resolvers read
 *     the kept snapshot for every pin; nextFreeVersion() is the new version a PATCH takes.
 *   v1.0.0 — 2026-09-03 — Initial (versions, slice 2; brief doc-mtkr34qa1dg1).
 */
import type { Storage, ExtensionRecord, CortexExtensionRecord } from '../../storage/interface.js';
import type { ComponentKind, ComponentVersionSummary } from '../../storage/types/component-versions.js';
import { stableStringify } from '../../utils/stable-json.js';
import { findExtension, findCortex } from './address.js';
import type { NameReader } from './name-context.js';
import { snapshotCortexVersion, servedCortexLibs } from './cortex-snapshot.js';
import { EXT_VERSION_MAX_LENGTH } from '../extension-record/manifest-bounds.js';
import { contentWithheld } from '../../storage/withheld.js';

/** A version an address can pin: a digit first, then letters, digits, dots, plus and minus. */
const PINNABLE_VERSION = /^[0-9][A-Za-z0-9.+-]*$/;

/** Can `name@<version>` address this version? At most EXT_VERSION_MAX_LENGTH characters (F-9bccd9df15). */
export function isPinnableVersion(version: string): boolean {
  return version.length <= EXT_VERSION_MAX_LENGTH && PINNABLE_VERSION.test(version);
}

/** "name@1.2.0" → { name, version }; "name" → { name, version: null }. A name never carries an @. */
export function splitPinnedName(raw: string): { name: string; version: string | null } {
  const at = raw.lastIndexOf('@');
  if (at <= 0) return { name: raw, version: null };
  const version = raw.slice(at + 1);
  if (!isPinnableVersion(version)) return { name: raw, version: null };
  return { name: raw.slice(0, at), version };
}

/**
 * Keep this extension version as it is stored (secrets stay encrypted, scripts included). True when
 * this call kept it, false when the version was already kept: a kept version is never replaced.
 */
export async function snapshotExtensionVersion(storage: Storage, record: ExtensionRecord, createdBy: string): Promise<boolean> {
  return storage.saveComponentVersion({
    kind: 'extension', name: record.name, version: record.version,
    snapshot: {
      version: record.version, description: record.description, author: record.author,
      requiredApis: record.requiredApis, actions: record.actions, limits: record.limits,
      federation: record.federation, instances: record.instances ?? null, config: record.config,
      // Who wrote this code: a pinned run names the kept version's writer (resolveExtensionForCall).
      ...(record.installedByPrincipal ? { installedByPrincipal: record.installedByPrincipal } : {}),
    },
    bytes: 0, createdAt: new Date().toISOString(), createdBy,
  });
}

// snapshotCortexVersion and servedCortexLibs live in ./cortex-snapshot.ts, which the bundled cortex
// seeder imports without this module (this one imports ./address.ts, which imports the seeder).
export { snapshotCortexVersion, servedCortexLibs };

/**
 * What a pinned extension address runs: the parts of a record a pinned call takes from the kept
 * snapshot (resolveExtensionForCall). Canonical JSON, because Postgres jsonb does not keep key
 * order and the same code must not read as different code. Config, status and instances are the
 * operator's settings, which are not versioned, so they are not in it.
 */
export function extensionCodeOf(r: Partial<Pick<ExtensionRecord, 'actions' | 'limits' | 'requiredApis'>>): string {
  return stableStringify({ actions: r.actions ?? [], limits: r.limits ?? null, requiredApis: r.requiredApis ?? [] });
}

/** What a pinned cortex address serves: its library files, by filename. */
export function cortexCodeOf(libs: Record<string, string> | undefined): string {
  return stableStringify(libs ?? {});
}

export interface KeptVersionRefusal { status: 409; code: 'VERSION_EXISTS'; message: string }

/** The answer to a change that would land under a version already kept. One wording for every door. */
export function versionExistsRefusal(kind: ComponentKind, name: string, version: string): KeptVersionRefusal {
  return {
    status: 409, code: 'VERSION_EXISTS',
    message: `Version ${version} of ${kind} "${name}" is already kept with other code, and an app that pins ${name}@${version} runs exactly that code. Give the change a new version number and deploy it again.`,
  };
}

/**
 * Refuse a deploy that would bring other code under a version already kept.
 *
 * `code` is the deploy's own extensionCodeOf / cortexCodeOf. Null when the version is not kept yet,
 * or is kept with exactly this code: the same bytes again are a no-op, not a conflict. Asked before
 * the deploy writes anything, because the store keeps the first snapshot whatever comes after, and a
 * deploy that went ahead would leave the live record and the kept version disagreeing about what
 * the same version number means.
 */
export async function keptVersionRefusal(
  storage: Storage, kind: ComponentKind, name: string, version: string, code: string,
): Promise<KeptVersionRefusal | null> {
  const kept = await storage.getComponentVersion(kind, name, version);
  if (!kept) return null;
  const keptCode = kind === 'extension'
    ? extensionCodeOf(kept.snapshot as Partial<ExtensionRecord>)
    : cortexCodeOf((kept.snapshot as { libs?: Record<string, string> }).libs);
  return keptCode === code ? null : versionExistsRefusal(kind, name, version);
}

/**
 * The library files a cortex will serve once a deploy lands: for each lib component the new manifest
 * names, the bytes the deploy brings, else the bytes already stored under that filename. The same set
 * a redeploy keeps after its swap, worked out before it, so a refusal comes before the first byte.
 * `currentLibs` saves the reads when the caller already holds the stored bytes.
 */
export async function cortexLibsAfterDeploy(
  storage: Storage, name: string, components: CortexExtensionRecord['components'],
  newLibs: Record<string, string>, currentLibs?: Record<string, string>,
): Promise<Record<string, string>> {
  const libs: Record<string, string> = {};
  for (const comp of components) {
    if (comp.type !== 'lib') continue;
    const content = newLibs[comp.filename] ?? currentLibs?.[comp.filename] ?? await storage.getCortexLibFile(name, comp.filename);
    if (typeof content === 'string') libs[comp.filename] = content;
  }
  return libs;
}

/**
 * Raise the last number in a version by one: 1.1.0 → 1.1.1, 2 → 3, 1.0.0-rc.1 → 1.0.0-rc.2. A
 * version that ends in no number gets `.1`. One scan from the end: the pattern this replaced
 * (`^(.*?)(\d+)(\D*)$`) backtracked quadratically on a long digit run followed by a non-digit and a
 * digit, and a stored version of 80 000 characters held the event loop for seconds (security review
 * portion 29, F-9bccd9df15). A version a stored record carries from before the length bound is
 * bumped in the same linear time.
 */
function bumpVersion(version: string): string {
  const isDigit = (c: number) => c >= 48 && c <= 57;
  let end = version.length;
  while (end > 0 && !isDigit(version.charCodeAt(end - 1))) end--;
  if (end === 0) return `${version}.1`;
  let start = end;
  while (start > 0 && isDigit(version.charCodeAt(start - 1))) start--;
  return `${version.slice(0, start)}${(BigInt(version.slice(start, end)) + 1n).toString()}${version.slice(end)}`;
}

/**
 * The first version after `current` that is not kept yet. A changed action script is a new version
 * (PATCH /v1/extensions/:name/actions/:actionId), and when the caller names none, this is it.
 */
export async function nextFreeVersion(storage: Storage, kind: ComponentKind, name: string, current: string): Promise<string> {
  const kept = new Set((await storage.listComponentVersions(kind, name)).map(v => v.version));
  let next = bumpVersion(current);
  while (kept.has(next)) next = bumpVersion(next);
  return next;
}

export type ExtensionCallResolution =
  | { ok: true; ext: ExtensionRecord; name: string; pinned: string | null }
  | { ok: false; name: string; reason: 'extension' | 'version'; pinned: string | null };

/**
 * The record a call at `/v1/ext/<raw>/…` runs against. Bare: the live record. Pinned: the live
 * record's status, config and instances (the operator's settings are not versioned) with the kept
 * snapshot's actions, limits and required APIs, so the code that runs is the version the caller
 * built against. Each kept action runs under the live action's terms (price, toll, visitor access,
 * the person's decision mark), and a kept action the live record no longer has is not offered
 * (keptCodeUnderLiveTerms). The snapshot is read even when the pin names the live version: a pin means the
 * code kept under that version, not whatever the live record holds today. Only a version with no
 * snapshot at all, which a record older than kept versions can have, falls back to the live record,
 * and only at the live version.
 *
 * `storedName`: the address holds the stored name of a record the node found already (a capability's
 * check, a purchase, an approved decision). It is that record or nothing, and `who` is not asked: a name
 * read again for the caller could be the caller's own extension of the same short name.
 */
export async function resolveExtensionForCall(
  storage: Storage, raw: string, who?: NameReader, opts: { storedName?: boolean } = {},
): Promise<ExtensionCallResolution> {
  const { name: address, version } = splitPinnedName(raw);
  // The address names the record (services/component-address/address.ts): `<owner>/<name>`, the alias of a
  // bare record its holder holds, or a bare name read for `who`, the caller or the code it is written
  // in. Everything after uses the stored name, which is the extension's memory namespace and the key of
  // its kept versions.
  const live = opts.storedName ? await storage.getExtension(address) : await findExtension(storage, address, who);
  if (!live) return { ok: false, name: address, reason: 'extension', pinned: version };
  const name = live.name;
  if (!version) return { ok: true, ext: live, name, pinned: version };
  const kept = await storage.getComponentVersion('extension', name, version);
  if (!kept) {
    return version === live.version
      ? { ok: true, ext: live, name, pinned: version }
      : { ok: false, name, reason: 'version', pinned: version };
  }
  const s = kept.snapshot as Partial<ExtensionRecord>;
  const actions = s.actions ? keptCodeUnderLiveTerms(s.actions, live.actions) : live.actions;
  // The operator's email grant was given to the live code (publish-requests/apply-extension-email-
  // policy.ts binds it to the live action scripts). Kept code with other scripts runs without it, under
  // the normal recipient rules; a pin to the same scripts keeps it (secaudit2026oct26).
  const config = live.config?.[EMAIL_GRANT_KEY] !== 'unrestricted' || actionScriptsOf(actions) === actionScriptsOf(live.actions)
    ? live.config
    : Object.fromEntries(Object.entries(live.config ?? {}).filter(([k]) => k !== EMAIL_GRANT_KEY));
  return {
    ok: true, name, pinned: version,
    ext: {
      ...live, version, actions, config, limits: s.limits ?? live.limits, requiredApis: s.requiredApis ?? live.requiredApis,
      // The kept version's own writer; a snapshot kept before writers were recorded keeps the live one.
      installedByPrincipal: s.installedByPrincipal ?? live.installedByPrincipal,
    },
  };
}

/**
 * The fields of an action that are the provider's terms, not code: the money price and its plans,
 * the pacing toll, visitor access and the person's decision mark. A pinned call takes them from the
 * live action.
 */
const ACTION_TERM_FIELDS = ['commercial', 'tollMorsels', 'public', 'decision'] as const;

/**
 * The actions a pinned call runs: each kept action's code (its script, method, path and schemas)
 * under the terms the live action with the same id carries now. A pin keeps the code an app was
 * built against; it never kept the price, the toll, visitor access or the person's approval of the
 * day the version was kept, which the provider changes on the live record and every caller then
 * meets. A kept action the live record no longer has is left out, so a call to it is the ordinary
 * 404 for an unknown action: removing an action is how a provider stops it, and with no live
 * action there are no current terms to run it under (security review portion 29, F-64b6aa5639).
 */
function keptCodeUnderLiveTerms(
  kept: ExtensionRecord['actions'], live: ExtensionRecord['actions'],
): ExtensionRecord['actions'] {
  const liveById = new Map(live.map(a => [a.id, a]));
  const out: ExtensionRecord['actions'] = [];
  for (const k of kept) {
    const now = liveById.get(k.id);
    if (!now) continue;
    const merged: Record<string, unknown> = { ...k };
    for (const field of ACTION_TERM_FIELDS) {
      if (now[field] === undefined) delete merged[field];
      else merged[field] = now[field];
    }
    out.push(merged as ExtensionRecord['actions'][number]);
  }
  return out;
}

/** The key of the operator's email grant in an extension's config (extension-email-policy-ask.ts). */
const EMAIL_GRANT_KEY = 'emailPolicy';

/** The action scripts by id, in a canonical form: the code the operator's email grant is bound to. */
function actionScriptsOf(actions: ExtensionRecord['actions'] | undefined): string {
  return stableStringify((actions ?? []).map(a => ({ id: a.id, script: a.scriptContent ?? '' })).sort((x, y) => x.id.localeCompare(y.id)));
}

/**
 * The bytes of one library file at `/v1/cortex/<raw>/libs/<file>`: live, or the pinned version's
 * kept snapshot. A pinned address is served `immutable`, so the snapshot is read for every pin, the
 * live version's included; only a version with no snapshot at all falls back to the live file.
 */
export async function resolveCortexLib(storage: Storage, raw: string, libFile: string): Promise<
  { ok: true; content: string; name: string; pinned: string | null } | { ok: false; name: string; reason: 'cortex' | 'inactive' | 'version' | 'file' }
> {
  const { name: address, version } = splitPinnedName(raw);
  // Served without a sign-in, so only the stored name and the holder's alias count, never a caller's own.
  const live = await findCortex(storage, address);
  // The files of a closed account's cortex, or of one decided against, are served to nobody
  // (services/moderation/withheld.ts): the address carries no sign-in, so its owner is not known here.
  if (!live || contentWithheld(live.installedBy, 'cortex', live.name)) return { ok: false, name: address, reason: 'cortex' };
  const name = live.name;
  if (live.status !== 'active') return { ok: false, name, reason: 'inactive' };
  const kept = version ? await storage.getComponentVersion('cortex', name, version) : null;
  if (!version || (!kept && version === live.version)) {
    const content = await storage.getCortexLibFile(name, libFile);
    return content === null ? { ok: false, name, reason: 'file' } : { ok: true, content, name, pinned: version };
  }
  if (!kept) return { ok: false, name, reason: 'version' };
  const libs = (kept.snapshot as { libs?: Record<string, string> }).libs ?? {};
  const content = libs[libFile];
  return content === undefined ? { ok: false, name, reason: 'file' } : { ok: true, content, name, pinned: version };
}

export async function listVersions(storage: Storage, kind: ComponentKind, name: string): Promise<ComponentVersionSummary[]> {
  return storage.listComponentVersions(kind, name);
}

export async function forgetVersions(storage: Storage, kind: ComponentKind, name: string): Promise<void> {
  await storage.deleteComponentVersions(kind, name);
}

/**
 * Boot: every extension and cortex installed before versions were kept gets its CURRENT version
 * snapshotted once, so a pinned address answers for everything on the node and the page's "kept"
 * line is never empty. One that already has any version is left alone, so a steady node does no
 * work here beyond two listings.
 */
export async function backfillComponentVersions(storage: Storage): Promise<{ extensions: number; cortexes: number }> {
  let extensions = 0;
  let cortexes = 0;
  for (const ext of await storage.listExtensions()) {
    if ((await storage.listComponentVersions('extension', ext.name)).length) continue;
    await snapshotExtensionVersion(storage, ext, ext.installedBy || 'backfill');
    extensions++;
  }
  for (const cx of await storage.listCortexExtensions()) {
    if ((await storage.listComponentVersions('cortex', cx.name)).length) continue;
    await snapshotCortexVersion(storage, cx, await servedCortexLibs(storage, cx), cx.installedBy || 'backfill');
    cortexes++;
  }
  return { extensions, cortexes };
}

/** An install keeps its snapshot at once; one kept later than this was made by backfillComponentVersions. */
const KEPT_AT_INSTALL_MS = 10 * 60_000;

/**
 * Was this kept version of an extension made by backfillComponentVersions? Then its config is the config the
 * record had at that start of the node, the owner's values included, and not what the manifest gave. The
 * backfill keeps a version only for a record that has none, so it is the oldest one, made after the install.
 */
export async function keptByBackfill(
  storage: Storage, ext: Pick<ExtensionRecord, 'name' | 'installedAt'>, kept: { version: string; createdAt: string },
): Promise<boolean> {
  if (Date.parse(kept.createdAt) - Date.parse(ext.installedAt) <= KEPT_AT_INSTALL_MS) return false;
  return !(await storage.listComponentVersions('extension', ext.name)).some(v => v.version !== kept.version && v.createdAt < kept.createdAt);
}
