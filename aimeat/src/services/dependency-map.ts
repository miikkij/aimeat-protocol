/**
 * @file src/services/dependency-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dependency map, read from the source. An app that loads a cortex writes
 *   `/v1/cortex/<name>/libs/<file>` into its HTML; an app or a cortex library that calls an extension
 *   writes `/v1/ext/<name>/<action>`. Both survive minification, both are what the node actually
 *   serves, and neither needs anyone to keep a list, so this service reads them at publish and
 *   install time and replaces the source's edges as a set. The app manifest's `usesCortex` is
 *   merged in as a declared edge. A pinned address (`<name>@1.2.0`) records the version; a bare
 *   one records null, meaning "the latest, whatever that is" — which is the thing the version
 *   slice makes visible.
 *
 *   Every surface that answers "who uses this" (the extension and cortex lists, the app list's
 *   `requires`, GET /v1/dependencies, the MCP tools) reads the same rows through the same two
 *   functions, so they cannot disagree.
 * @structure extractDependencies · refreshAppDependencies · refreshCortexDependencies ·
 *   forgetDependencies · backfillDependencyMap · dependentsOf (by the address as written) ·
 *   requirementsOf · dependencyIndex and usersOf (by the record the address reaches)
 * @usage
 *   await refreshAppDependencies(storage, { ownerName, filename, versionNumber, mimeType, data, manifest });
 *   const { apps, cortexes } = await dependentsOf(storage, 'extension', 'prh-api');
 * @version-history
 *   v1.10.0 — 2026-12-26 — One source gives at most MAX_ADDRESSES_PER_KIND rows of a kind, none longer
 *     than a name can be, and an app the start scan cannot read no longer stops the scan (scan generation
 *     8 reads every source once more). visibleAppRefs asks who the app is open to, as the app list does,
 *     and usedBySummary names only the cortexes the caller says the reader may see (security review
 *     portion 63).
 *   2026-12-25 — A name several accounts hold counts for its first holder (component-address/address.ts), and a
 *     plain name in an app counts for what it means in that app (component-address/app-name-context.ts).
 *   v1.9.0 — 2026-12-24 — A use counts under the record the address reaches. An app that loads a cortex
 *     or calls an extension as `<owner>/<name>` was filed under that text, while every list looks its
 *     rows up by the stored name, so the use was in no list. The edges keep the address as written
 *     (services/cortex/holder-change.ts and lifecycle.ts ask for it); the lists resolve it when they
 *     read, so the edges already stored count right too. usersOf() is the same answer for one name.
 *   v1.8.0 — 2026-12-20 — The publish check knows seven more things done by hand
 *     (services/app/internal/hand-rolled-more.ts), three of them beside a library the page loads. Scan
 *     generation 7, so a running node reads every app once more and counts them without a republish.
 *   v1.7.0 — 2026-12-19 — 'hand' edges: the library packs whose job an app does by hand and does
 *     not load, read with the publish check's rules (services/app/hand-rolled.ts). The Libraries
 *     page counts them beside the apps that load the pack, which is the number that says whether a
 *     builder finds the library. Scan generation 6, so a running node reads every app once more.
 *   v1.6.0 — 2026-12-19 — A pack whose include line is an inline module script (pdfjs, yaml,
 *     ffmpeg-core) is matched by the path that line imports or fetches; it had no path and counted
 *     zero apps. A directory pinned to a full version is matched up to the `@`. Scan generation 5,
 *     so a running node reads every source once more and the apps that already load these packs,
 *     and aimeat-rows, are recorded without a republish.
 *   v1.5.1 — 2026-12-04 — 'job' edges are gone with the pair mechanism. None was ever written on a
 *     running node: no source carried the mark.
 *   v1.5.0 — 2026-12-04 — 'job' edges: a job the source's own code does, as its builder marked it
 *     (`cultivar:wrote <job> <sentence>`), with the sentence in toVersion. The source of the
 *     Cultivar same-job sign. No source carried the mark before this version, so the scan
 *     generation stays: there is nothing for a re-read to find.
 *   v1.4.1 — 2026-12-04 — The boot backfill reads every app (adminView). It listed apps as a visitor
 *     does, so an unlisted or operator-hidden app got no edges until it was published again, and a
 *     part two apps held answered one holder. Such an app carries no marker, so the next boot reads it.
 *   v1.4.0 — 2026-12-04 — Cultivar parts join the map. A part is not loaded: the app holds a copy of
 *     it between two marks (cultivar/marks.ts), so the edge records the version the copy was taken
 *     from and whether the copy is as taken, changed with a reason, or changed without one. Scan
 *     generation 4, so a running node reads every app once more and the apps that already hold a
 *     copy are recorded without a republish.
 *   v1.3.0 — 2026-10-25 — An extension address may be `<owner>%2F<name>`, the encoded form of a name
 *     installed since names carry their owner, and a bare name in an owner's own app or cortex is the
 *     edge to what the call reaches, the bare record or the owner's own (owner namespaces wish,
 *     secaudit2026oct22).
 *   v1.2.0 — 2026-09-19 — A pack is used when the app loads the pack's OWN file. "Any include path
 *     present" counted a prerequisite as the pack: aimeat-voice lists aimeat-auth.js and
 *     aimeat-living lists the Atelier files, so on aimeat.io every app that signs people in was
 *     recorded as using the voice library, and the research call told builders so. Scan generation
 *     3, so a running node re-reads its sources once and the wrong edges go.
 *   v1.0.0 — 2026-09-03 — Initial (dependency map, slice 1; brief doc-mtkr34qa1dg1).
 *   v1.1.0 — 2026-09-03 — Library packs join the map: an app carrying a pack's include path
 *     (`/v1/libs/aimeat-auth.js`, `/lib/phaser@4.min.js`) gets a 'pack' edge, the marker row carries
 *     the scan generation, and the boot backfill re-reads sources scanned by an older generation
 *     once. For the Libraries page's "who uses it" (design canvas "AIMEAT Kirjastot-sivu").
 */
import type { Storage } from '../storage/interface.js';
import type { AppManifest } from '../storage/interface.js';
import type { DependencyEdge, DependencyFromKind, DependencyToKind } from '../storage/types/dependencies.js';
import { logger } from '../utils/logger.js';
import { getLibraryPacks } from '../data/library-packs.js';
import { localAccountName } from '../utils/gaii.js';
import { isNodeAccount, type AudienceAuth } from './audience.js';
import { listingAudienceOf } from './app/catalogue-page.js';
import { handRolledLibraries } from './app/hand-rolled.js';
import { cortexMeantInPage, findCortex, findExtension, heldBy, namespacedName, splitComponentAddress } from './component-address/address.js';
import { appNameContext } from './component-address/app-name-context.js';
import type { NameReader } from './component-address/name-context.js';
import { blocksIn } from './cultivar/marks.js';

export interface Dep { name: string; version: string | null; via: 'source' | 'manifest' }
/** A Cultivar part the source holds a copy of: the version taken, and where the copy stands. */
export interface PartCopy { name: string; taken: string; state: 'copy' | 'copy-changed' | 'copy-unexplained' }
/** `byHand`: the library packs whose job the source does by hand: not loaded, or loaded with the call made for the job unused (services/app/hand-rolled.ts). */
export interface ExtractedDependencies { cortex: Dep[]; extensions: Dep[]; packs: Dep[]; parts: PartCopy[]; byHand: string[] }

/**
 * The scan generation. Bumped when the scan learns to see something new (2: library packs) or
 * stops seeing something that is not there (3: a pack's prerequisite is not the pack; 4: the
 * Cultivar parts a source holds a copy of; 5: a pack whose include line is an inline script, a
 * directory pinned to a full version, and the aimeat-rows pack; 6: the 'hand' edges; 7: the seven
 * rules of services/app/internal/hand-rolled-more.ts; 8: at most MAX_ADDRESSES_PER_KIND rows of a kind), so the
 * boot backfill re-reads every source scanned by an older generation exactly once.
 */
export const SCAN_MARKER = 'scan:8';

/**
 * How many different cortexes, extensions and Cultivar parts one source may add to the map, of each
 * kind. A real app names tens. Every "used by" list reads the whole table, so one source must not be
 * able to fill it, and one insert on PostgreSQL takes at most 65 535 values.
 */
const MAX_ADDRESSES_PER_KIND = 500;
/** Longer than any installed name (`<owner>/<name>` is at most 193) or pinned version (EXT_VERSION_MAX_LENGTH). */
const MAX_ADDRESS_LENGTH = 256;

/**
 * A library pack is recognised by the path of its include line with the origin stripped:
 * `/v1/libs/aimeat-auth.js`, `/lib/phaser@4.min.js`, `/lib/daisyui@5.css`. Cortex-kind packs are
 * left out here because the cortex address form already records them as cortex edges. Computed
 * once; the registry is static.
 */
let packNeedles: Array<{ id: string; paths: string[] }> | null = null;

/**
 * The served paths one include line names. A `src` or `href` attribute when the line has one. An
 * inline module script has neither (pdfjs and yaml import their file, ffmpeg-core fetches it), so
 * there the path is what follows the node address; until 2026-12-19 such a pack had no path at
 * all and no app was ever recorded as using it.
 *
 * A directory pinned to a full version (`/lib/ffmpeg-core@0.12.6/`) is matched up to the `@`: the
 * pack is one id across its patch directories, and a bundler writes the version into a variable
 * and builds the directory from it, so the full path is not in the source as one string.
 */
function includePaths(line: string): string[] {
  const attr = (line.match(/(?:src|href)="(?:\{\{BASE_URL\}\}|https?:\/\/[^/"]+)?(\/[^"]+)"/) ?? [])[1];
  const found = attr
    ? [attr]
    : [...line.matchAll(/(?:\{\{BASE_URL\}\}|https?:\/\/[^/"'`\s]+)(\/(?:lib|v1\/libs)\/[^"'`\s)]+)/g)].map(m => m[1]);
  return found.map(path => (path.match(/^(\/lib\/[A-Za-z0-9._-]+@)\d+\.\d+\.\d+(?:\/|$)/) ?? [])[1] ?? path);
}

function packNeedlesOnce(): Array<{ id: string; paths: string[] }> {
  if (packNeedles) return packNeedles;
  packNeedles = getLibraryPacks()
    .filter(p => p.kind !== 'cortex')
    .map(p => ({
      id: p.id,
      paths: [...new Set(p.include.flatMap(includePaths))].filter(path => path.length > 1),
    }))
    .filter(p => p.paths.length > 0);
  // A pack's include lists its PREREQUISITES beside its own file (aimeat-voice names aimeat-auth.js
  // first, aimeat-living names the Atelier stylesheet and script), and "any path present" then
  // recorded every app that signs people in as using the voice library. Keep only the paths that
  // are the pack's OWN: one no other pack lists, or one named after the pack. A pack whose every
  // path is shared keeps them all, which is what it had.
  const listedBy = new Map<string, number>();
  for (const p of packNeedles) for (const path of new Set(p.paths)) listedBy.set(path, (listedBy.get(path) ?? 0) + 1);
  packNeedles = packNeedles.map((p) => {
    const own = p.paths.filter(path => listedBy.get(path) === 1 || path.slice(path.lastIndexOf('/') + 1).startsWith(p.id + '.') || path.slice(path.lastIndexOf('/') + 1).startsWith(p.id + '@'));
    return { id: p.id, paths: own.length ? own : p.paths };
  });
  return packNeedles;
}

// A cortex name may carry one slash ("owner/name"). An extension name carries one since 2026-10-25,
// and in a path it is one encoded segment (`alice%2Fweather`), because the literal form shares its
// shape with the instance address (services/component-address/address.ts). The version, when pinned,
// follows an @ and runs to the next slash or quote. `%2F` is a slash a caller encoded.
const CORTEX_RE = /\/v1\/cortex\/((?:[A-Za-z0-9._-]+(?:%2F|\/))?[A-Za-z0-9._-]+)(?:@([0-9][A-Za-z0-9.+-]*))?\/(?:libs|prompts|ontology|export)(?:[/?"'`\s)]|$)/g;
const EXT_RE = /\/v1\/ext\/((?:[a-z0-9-]+%2F)?[A-Za-z0-9._-]+)(?:@([0-9][A-Za-z0-9.+-]*))?\//gi;

/** Read the addresses out of one source text. Deduplicated by name; a pinned version wins over a bare mention. */
export function extractDependencies(text: string, declaredCortex: string[] = []): ExtractedDependencies {
  const cortex = new Map<string, Dep>();
  const extensions = new Map<string, Dep>();
  const keep = (map: Map<string, Dep>, name: string, version: string | null, via: Dep['via']) => {
    const prev = map.get(name);
    if (name.length > MAX_ADDRESS_LENGTH || (version ?? '').length > MAX_ADDRESS_LENGTH) return;
    if (!prev && map.size >= MAX_ADDRESSES_PER_KIND) return;
    if (!prev || (prev.version === null && version !== null) || (prev.via === 'manifest' && via === 'source')) {
      map.set(name, { name, version: version ?? prev?.version ?? null, via });
    }
  };
  for (const m of text.matchAll(CORTEX_RE)) {
    const name = m[1].replace(/%2F/g, '/');
    if (name.includes('${') || name.includes('{{')) continue;   // a template, not an address
    keep(cortex, name, m[2] ?? null, 'source');
  }
  for (const m of text.matchAll(EXT_RE)) {
    keep(extensions, m[1].replace(/%2F/gi, '/'), m[2] ?? null, 'source');
  }
  for (const name of declaredCortex) {
    if (typeof name === 'string' && /^[A-Za-z0-9._/-]+$/.test(name)) keep(cortex, name, null, 'manifest');
  }
  // Library packs: a source that carries any of the pack's include paths uses the pack. The path
  // is exact, so `/lib/phaser@3.min.js` and `/lib/phaser@4.min.js` are two different packs.
  const packs: Dep[] = [];
  for (const p of packNeedlesOnce()) {
    if (p.paths.some(path => text.includes(path))) packs.push({ name: p.id, version: null, via: 'source' });
  }
  // The opposite of a pack edge: what the page does by hand although a pack does it. Read with the
  // publish check's own rules, which are silent when the page loads the library.
  const known = new Set(getLibraryPacks().map(p => p.id));
  const byHand = handRolledLibraries(text).filter(id => known.has(id));
  return { cortex: [...cortex.values()], extensions: [...extensions.values()], packs, parts: extractPartCopies(text), byHand };
}

/**
 * The Cultivar parts a source holds a copy of, one row per part. A source that holds the same part
 * twice is recorded by the copy that most needs a look: one changed without a reason, then a
 * changed one, then one as taken.
 */
export function extractPartCopies(text: string): PartCopy[] {
  const rank = { 'copy': 0, 'copy-changed': 1, 'copy-unexplained': 2 } as const;
  const parts = new Map<string, PartCopy>();
  for (const b of blocksIn(text)) {
    const state: PartCopy['state'] = b.now === b.taken ? 'copy' : (b.why ? 'copy-changed' : 'copy-unexplained');
    const prev = parts.get(b.part);
    if (!prev && (parts.size >= MAX_ADDRESSES_PER_KIND || b.part.length > MAX_ADDRESS_LENGTH)) continue;
    if (!prev || rank[state] > rank[prev.state]) parts.set(b.part, { name: b.part, taken: b.taken, state });
  }
  return [...parts.values()];
}

function edgesOf(fromKind: DependencyFromKind, fromRef: string, fromVersion: string, found: ExtractedDependencies): DependencyEdge[] {
  const now = new Date().toISOString();
  const edges: DependencyEdge[] = [
    ...found.cortex.map(d => ({ fromKind, fromRef, fromVersion, toKind: 'cortex' as DependencyToKind, toName: d.name, toVersion: d.version, via: d.via, updatedAt: now })),
    ...found.extensions.map(d => ({ fromKind, fromRef, fromVersion, toKind: 'extension' as DependencyToKind, toName: d.name, toVersion: d.version, via: d.via, updatedAt: now })),
    ...found.packs.map(d => ({ fromKind, fromRef, fromVersion, toKind: 'pack' as DependencyToKind, toName: d.name, toVersion: d.version, via: d.via, updatedAt: now })),
    ...found.parts.map(p => ({ fromKind, fromRef, fromVersion, toKind: 'part' as DependencyToKind, toName: p.name, toVersion: p.taken, via: p.state, updatedAt: now })),
    ...found.byHand.map(id => ({ fromKind, fromRef, fromVersion, toKind: 'hand' as DependencyToKind, toName: id, toVersion: null, via: 'source' as const, updatedAt: now })),
  ];
  // The marker: scanned by THIS generation of the scan. Without it the backfill would read this
  // source on every boot; with an older generation's marker it is read once more, then not again.
  edges.push({ fromKind, fromRef, fromVersion, toKind: 'none', toName: SCAN_MARKER, toVersion: null, via: 'source', updatedAt: now });
  return edges;
}

export const appRef = (ownerName: string, filename: string): string => `${ownerName}/${filename}`;

/**
 * A bare extension name in an owner's own code is read for that code, as its call is
 * (services/component-address/address.ts), so the edge names what the call reaches.
 */
async function withOwnNames(storage: Storage, found: ExtractedDependencies, who: NameReader): Promise<ExtractedDependencies> {
  if (!who) return found;
  const extensions: Dep[] = [];
  for (const d of found.extensions) {
    const ext = d.name.includes('/') ? null : await findExtension(storage, d.name, who);
    extensions.push(ext && ext.name !== d.name ? { ...d, name: ext.name } : d);
  }
  return { ...found, extensions };
}

/** Re-read an app version's dependencies from its bytes and replace its edges. HTML and JS only. */
export async function refreshAppDependencies(storage: Storage, app: {
  ownerName: string; filename: string; versionNumber: number; mimeType: string; data: Buffer | Uint8Array; manifest?: AppManifest;
}): Promise<ExtractedDependencies> {
  const isText = /html|javascript|json|text/i.test(app.mimeType);
  const text = isText ? Buffer.from(app.data).toString('utf8') : '';
  const ref = appRef(app.ownerName, app.filename);
  const found = await withOwnNames(storage, extractDependencies(text, app.manifest?.usesCortex ?? []), appNameContext({ storage }, ref, null));
  await storage.replaceDependencyEdges('app', ref, edgesOf('app', ref, String(app.versionNumber), found));
  return found;
}

/** Re-read a cortex's library files for extension calls and replace its edges. */
export async function refreshCortexDependencies(storage: Storage, name: string, version: string, libs: Record<string, string>): Promise<ExtractedDependencies> {
  const found = await withOwnNames(storage, extractDependencies(Object.values(libs).join('\n')), splitComponentAddress(name)?.owner ?? null);
  found.cortex = [];   // a cortex loading another cortex is not a thing the address form expresses
  found.packs = [];    // a library file mentioning a pack path is documentation, not a load
  found.parts = [];    // a part is copied into an app; a cortex library that quotes the marks holds none
  found.byHand = [];   // the publish check reads an app's page, never a library file
  await storage.replaceDependencyEdges('cortex', name, edgesOf('cortex', name, version, found));
  return found;
}

/** The source is gone (app or cortex deleted): drop its edges. */
export async function forgetDependencies(storage: Storage, fromKind: DependencyFromKind, fromRef: string): Promise<void> {
  await storage.deleteDependencyEdges(fromKind, fromRef);
}

/**
 * Scan every app and cortex the CURRENT scan generation has never seen. Runs at boot, in the
 * background, once per source: a source carrying this generation's marker is skipped, so a steady
 * node does no work here. A new node with 147 apps reads them once; a node scanned by an older
 * generation (before the scan saw library packs) reads them once more.
 */
export async function backfillDependencyMap(storage: Storage): Promise<{ apps: number; cortexes: number }> {
  const seen = new Set((await storage.listDependencyEdges({ toKind: 'none', toName: SCAN_MARKER })).map(e => `${e.fromKind}:${e.fromRef}`));
  let apps = 0;
  let cortexes = 0;
  // Every app, whatever its listing: an unlisted or operator-hidden app holds what it holds, and
  // dependentsOf counts it. The visitor's listing left those apps without edges until republished.
  const { apps: list } = await storage.listApps({ limit: 10000, offset: 0, adminView: true });
  for (const a of list) {
    if (seen.has(`app:${appRef(a.ownerName, a.filename)}`)) continue;
    // One source that cannot be read or stored is logged and read again at the next start; the ones
    // after it are read now, because the check before a cortex is deleted counts on their edges.
    try {
      const full = await storage.getAppByOwnerName(a.ownerName, a.filename);
      if (!full) continue;
      await refreshAppDependencies(storage, full);
      apps++;
    } catch (err) { logger.warn('Dependency map: an app was not read', { app: appRef(a.ownerName, a.filename), error: String(err) }); }
  }
  for (const c of await storage.listCortexExtensions({})) {
    if (seen.has(`cortex:${c.name}`)) continue;
    try {
      const libs: Record<string, string> = {};
      for (const comp of c.components) {
        if (comp.type !== 'lib') continue;
        const content = await storage.getCortexLibFile(c.name, comp.filename);
        if (content !== null) libs[comp.filename] = content;
      }
      await refreshCortexDependencies(storage, c.name, c.version, libs);
      cortexes++;
    } catch (err) { logger.warn('Dependency map: a cortex was not read', { cortex: c.name, error: String(err) }); }
  }
  if (apps || cortexes) logger.info('Dependency map backfilled', { apps, cortexes });
  return { apps, cortexes };
}

/* ── Reading the map ─────────────────────────────────────────────────────────────────────────── */

export interface DependantApp { owner: string; filename: string; version: string; pinned: string | null; via: 'source' | 'manifest' }
export interface DependantCortex { name: string; version: string; pinned: string | null }
export interface Dependants { apps: DependantApp[]; cortexes: DependantCortex[] }

function splitAppRef(ref: string): { owner: string; filename: string } {
  const i = ref.indexOf('/');
  return { owner: ref.slice(0, i), filename: ref.slice(i + 1) };
}

/**
 * The sources that write exactly this name. For "who uses this record", whatever address they wrote,
 * ask usersOf().
 */
export async function dependentsOf(storage: Storage, toKind: 'cortex' | 'extension' | 'pack', toName: string): Promise<Dependants> {
  const edges = await storage.listDependencyEdges({ toKind, toName });
  return groupDependants(edges);
}

function groupDependants(edges: DependencyEdge[]): Dependants {
  const apps: DependantApp[] = [];
  const cortexes: DependantCortex[] = [];
  for (const e of edges) {
    if (e.fromKind === 'app') apps.push({ ...splitAppRef(e.fromRef), version: e.fromVersion, pinned: e.toVersion, via: e.via === 'manifest' ? 'manifest' : 'source' });
    else cortexes.push({ name: e.fromRef, version: e.fromVersion, pinned: e.toVersion });
  }
  return { apps, cortexes };
}

export interface Requirements {
  cortex: Array<{ name: string; pinned: string | null; via: 'source' | 'manifest' }>;
  extensions: Array<{ name: string; pinned: string | null }>;
  /** Library packs (SDK, vendored, bundle) the source includes; cortex-kind packs are under `cortex`. */
  packs: Array<{ name: string }>;
}

/** What one app (or one cortex) needs. */
export async function requirementsOf(storage: Storage, fromKind: DependencyFromKind, fromRef: string): Promise<Requirements> {
  const edges = await storage.listDependencyEdges({ fromKind, fromRef });
  return {
    cortex: edges.filter(e => e.toKind === 'cortex').map(e => ({ name: e.toName, pinned: e.toVersion, via: e.via === 'manifest' ? 'manifest' as const : 'source' as const })),
    extensions: edges.filter(e => e.toKind === 'extension').map(e => ({ name: e.toName, pinned: e.toVersion })),
    packs: edges.filter(e => e.toKind === 'pack').map(e => ({ name: e.toName })),
  };
}

/** The account whose code an edge comes from, which decides what a bare name in it reaches. */
function edgeOwner(e: Pick<DependencyEdge, 'fromKind' | 'fromRef'>): string | null {
  return e.fromKind === 'app' ? splitAppRef(e.fromRef).owner : splitComponentAddress(e.fromRef)?.owner ?? null;
}

type RecordOf = (address: string, from?: DependencyEdge) => string;

/** The account whose own record a bare name in an edge may reach. The lib route reads one with no caller. */
const edgeCaller = (kind: 'cortex' | 'extension', e: DependencyEdge | undefined): string | null => (e && kind === 'extension' ? edgeOwner(e) : null);

/**
 * The stored name of the record an address reaches, by the rule of services/component-address/address.ts, for
 * many addresses from one lean listing. Two cases the listing cannot decide, so that file is asked: a
 * bare name only accounts keep under their own (the name may be retired or a shipped one), and a bare
 * name in an app whose owner has one of their own from after names had two levels (the app may be older).
 * An address that reaches nothing stays as written.
 */
async function recordResolver(storage: Storage, kind: 'cortex' | 'extension', addresses: Iterable<string>, edges: DependencyEdge[] = []): Promise<RecordOf> {
  const list: Array<{ name: string; installedBy: string; nameSince?: string }> = kind === 'cortex'
    ? (typeof storage.listCortexExtensions === 'function' ? await storage.listCortexExtensions({ lean: true }) : [])
    : (typeof storage.listExtensions === 'function' ? await storage.listExtensions({ lean: true }) : []);
  const holder = new Map(list.map(r => [r.name, r.installedBy]));
  const kept = new Set(list.map(r => splitComponentAddress(r.name)?.name).filter((n): n is string => !!n));
  const elsewhere = new Map<string, string>();
  for (const address of new Set(addresses)) {
    if (holder.has(address) || !kept.has(address)) continue;
    const found = await (kind === 'cortex' ? findCortex : findExtension)(storage, address);
    if (found) elsewhere.set(address, found.name);
  }
  const dated = new Set(list.filter(r => r.nameSince).map(r => r.name));
  const inApp = new Map<string, string>();
  const inAppKey = (e: DependencyEdge) => `${e.fromRef}\n${e.toName}`;
  for (const e of edges) {
    if (e.fromKind !== 'app' || e.toName.includes('/') || !dated.has(namespacedName(edgeOwner(e) ?? '', e.toName))) continue;
    const code = appNameContext({ storage }, e.fromRef, null);
    if (!code) continue;
    const meant = await (kind === 'cortex' ? cortexMeantInPage : findExtension)(storage, e.toName, code);
    if (meant) inApp.set(inAppKey(e), meant.name);
  }
  return (address, from) => {
    const meant = from && inApp.get(inAppKey(from));
    if (meant) return meant;
    if (holder.has(address)) return address;
    const parts = splitComponentAddress(address);
    if (parts) return heldBy(holder.get(parts.name), parts.owner) ? parts.name : address;
    const callerOwner = edgeCaller(kind, from);
    const own = callerOwner ? namespacedName(callerOwner, address) : null;
    return own && holder.has(own) ? own : elsewhere.get(address) ?? address;
  };
}

/** One row per source: an app that writes a record's short and full name uses it once. A pinned mention wins. */
function oncePerSource(edges: DependencyEdge[]): DependencyEdge[] {
  const bySource = new Map<string, DependencyEdge>();
  for (const e of edges) {
    const key = `${e.fromKind}:${e.fromRef}`;
    const prev = bySource.get(key);
    if (!prev || (prev.toVersion === null && e.toVersion !== null)) bySource.set(key, e);
  }
  return [...bySource.values()];
}

/** Who uses one cortex, extension or library pack, by any address that reaches it: one row of dependencyIndex(). */
export async function usersOf(storage: Storage, toKind: 'cortex' | 'extension' | 'pack', address: string): Promise<Dependants> {
  const none: Dependants = { apps: [], cortexes: [] };
  if (toKind === 'pack') return dependentsOf(storage, 'pack', address);
  const [idx, recordOf] = await Promise.all([dependencyIndex(storage), recordResolver(storage, toKind, [address])]);
  return (toKind === 'cortex' ? idx.byCortex : idx.byExtension).get(recordOf(address)) ?? none;
}

/**
 * The whole map, for a list that wants "used by" on every row: dependants by the stored cortex name and
 * extension name, and requirements by app ref (each name as the app wrote it).
 */
export async function dependencyIndex(storage: Storage): Promise<{
  byCortex: Map<string, Dependants>; byExtension: Map<string, Dependants>; byPack: Map<string, Dependants>; byApp: Map<string, Requirements>;
  /** By pack id: the apps that do by hand what the pack does (not loaded, or its call unused). */
  byHand: Map<string, Dependants>;
}> {
  const edges = await storage.listDependencyEdges();
  const byCortex = new Map<string, DependencyEdge[]>();
  const byExtension = new Map<string, DependencyEdge[]>();
  const byPack = new Map<string, DependencyEdge[]>();
  const byHand = new Map<string, DependencyEdge[]>();
  const byApp = new Map<string, Requirements>();
  const resolverOf = (kind: 'cortex' | 'extension') => {
    const to = edges.filter(e => e.toKind === kind);
    return recordResolver(storage, kind, to.map(e => e.toName), to);
  };
  const [cortexOf, extensionOf] = await Promise.all([resolverOf('cortex'), resolverOf('extension')]);
  const file = (m: Map<string, DependencyEdge[]>, name: string, e: DependencyEdge) => { (m.get(name) ?? m.set(name, []).get(name)!).push(e); };
  for (const e of edges) {
    if (e.toKind === 'cortex') file(byCortex, cortexOf(e.toName, e), e);
    else if (e.toKind === 'extension') file(byExtension, extensionOf(e.toName, e), e);
    else if (e.toKind === 'pack') (byPack.get(e.toName) ?? byPack.set(e.toName, []).get(e.toName)!).push(e);
    else if (e.toKind === 'hand') (byHand.get(e.toName) ?? byHand.set(e.toName, []).get(e.toName)!).push(e);
    if (e.fromKind === 'app') {
      const r = byApp.get(e.fromRef) ?? { cortex: [], extensions: [], packs: [] };
      if (e.toKind === 'cortex') r.cortex.push({ name: e.toName, pinned: e.toVersion, via: e.via === 'manifest' ? 'manifest' : 'source' });
      else if (e.toKind === 'extension') r.extensions.push({ name: e.toName, pinned: e.toVersion });
      else if (e.toKind === 'pack') r.packs.push({ name: e.toName });
      byApp.set(e.fromRef, r);
    }
  }
  const group = (m: Map<string, DependencyEdge[]>) => new Map([...m].map(([k, v]) => [k, groupDependants(oncePerSource(v))]));
  return { byCortex: group(byCortex), byExtension: group(byExtension), byPack: group(byPack), byApp, byHand: group(byHand) };
}

/** Who reads a "used by" list: their credential, and whether they are an operator of the node. */
export interface MapReader { auth?: AudienceAuth | null; operator?: boolean }

/**
 * The app refs a viewer may be told about: every listed app (not parked, not hidden by the
 * operator, open to an audience the viewer is in) plus the viewer's own, which is exactly what the app
 * listing shows that viewer (services/app/catalogue-page.ts catalogueAppPage). A dependant the viewer
 * is not shown is still counted, but its name is not handed out.
 *
 * `reader` is the credential and the operator answer, or, for a service that has only the account, the
 * account's GHII (owner@node). Left out, the reader is a visitor with no sign-in.
 */
export async function visibleAppRefs(storage: Storage, reader?: string | (MapReader & { nodeId: string })): Promise<{ visible: Set<string> }> {
  const auth = typeof reader === 'string' ? { sub: reader, owner: localAccountName(reader) } : reader?.auth;
  const viewerGhii = typeof reader === 'string' ? reader : (reader && isNodeAccount(auth) ? `${auth!.owner}@${reader.nodeId}` : undefined);
  const operator = typeof reader !== 'string' && reader?.operator === true;
  const { apps } = await storage.listApps({
    limit: 10000, offset: 0, ...(viewerGhii ? { viewerGhii } : {}),
    ...(operator ? {} : { audience: await listingAudienceOf(storage, auth, viewerGhii) }),
  });
  const visible = new Set<string>();
  for (const a of apps) visible.add(appRef(a.ownerName, a.filename));
  return { visible };
}

/**
 * The apps that do by hand what a library pack does: the count over everyone, names only for what
 * the viewer may see. Beside `usedBySummary` it says how well builders find the library.
 */
export function byHandSummary(d: Dependants | undefined, visible: Set<string>): { apps: number; app_names: string[] } {
  if (!d) return { apps: 0, app_names: [] };
  const names = d.apps.filter(a => visible.has(appRef(a.owner, a.filename))).map(a => `${a.owner}/${a.filename}`);
  return { apps: d.apps.length, app_names: names.slice(0, 8) };
}

/**
 * The shape every list row carries: counts over everyone, names only for what the viewer may see.
 * `cortexNames` are the cortexes the viewer may see (services/cortex/names-for-reader.ts). Only an
 * extension has cortexes among its users, so a cortex or a library pack leaves it out.
 */
export function usedBySummary(d: Dependants | undefined, visible: Set<string>, cortexNames: ReadonlySet<string> = new Set()): { apps: number; cortexes: number; app_names: string[]; cortex_names: string[] } {
  if (!d) return { apps: 0, cortexes: 0, app_names: [], cortex_names: [] };
  const names = d.apps.filter(a => visible.has(appRef(a.owner, a.filename))).map(a => `${a.owner}/${a.filename}`);
  return { apps: d.apps.length, cortexes: d.cortexes.length, app_names: names.slice(0, 8), cortex_names: d.cortexes.map(c => c.name).filter(n => cortexNames.has(n)).slice(0, 8) };
}
