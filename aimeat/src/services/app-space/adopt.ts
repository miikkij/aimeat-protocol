/**
 * @file src/services/app-space/adopt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The adopt tool: moves an app's content from someone's personal storage into the
 *   app's own space, for every surface (REST, MCP, CLI). Three acts (app space phase 5, plan
 *   Development doc-mxfvxpnn5qqn, decision decision-app-space-phase-5-copy-to-live-a-page-draft-a-demo-app-the-t):
 *
 *   - `plan` reads and writes nothing: the sources ./adopt-sources.ts finds, where each goes, its
 *     files and bytes, the audience the part gets and the page addresses that would change.
 *   - `copy` copies the files into the LIVE side (the content is already served to the same readers),
 *     declares each target in the data map's `space.parts`, copies the aimeat-assets manifest to the
 *     space key `assets` with its addresses rewritten, writes `space.adopt` in the app's audit log and
 *     writes a DRAFT of the page with only the old base addresses replaced. It never publishes. When
 *     the app already has a draft, the draft is left alone and the answer lists the replacements.
 *   - `release` deletes the originals, only the ones whose copy is in the live space with the same
 *     content, and refuses while the published page or the owner's manifest still names a source.
 *
 *   WHO. The app's owner (for an organism's app, its responsible person) and the owner's agents with
 *   app:write. Never an app token, a collaborator or another person: the sources are the owner's own
 *   storage and the storage of the owner's own agents, and moving them is the owner's choice. An agent
 *   moves the files it may read where they are, and deletes originals with storage:write
 *   (./adopt-access.ts); what it may not read is named in `not_taken`.
 *
 *   WHO READS THE COPY. A source whose files are all public becomes a public part; one that holds a file
 *   that is not public is for the builders, and is declared so before its first byte is copied. The
 *   manifest follows its record's visibility the same way.
 *
 *   ONE WRITE PATH. A file is written by copyFileIntoSpace (./copy-file.ts) with the space as its
 *   owner, so the quota, the per-file limit and the secret check are the ones every space file has; a
 *   key through storeSpaceKey. A file whose copy is already in place with the same content is skipped,
 *   so a copy run again after a refusal or past COPY_MAX goes on where it stopped.
 * @structure adoptPlan · adoptCopy · adoptRelease · COPY_MAX · assetsScriptAt
 * @usage const out = await adoptCopy({ storage, config }, { caller, appId });
 * @version-history
 *   2026-12-26 — A refusal tells a stranger of an app kept from strangers nothing (access.ts spaceRefusalFor).
 *   v1.1.1 — 2026-12-23 — Release removes the owner's old manifest for an operator service's agent only
 *     inside the service's write prefixes; else it stays and the answer says why.
 *   v1.1.0 — 2026-12-22 — Security review portion 30. An agent moves and deletes only what its own
 *     permissions reach (F-4778550c81); what is not public is declared for the builders before it is
 *     copied (F-4856fe0f92), the manifest included (F-4a431fc3de); a copy is known by its content, not
 *     its size (F-7e783b814a); a page's addresses are replaced in one pass (F-ea4a406818), and one that
 *     names no file keeps its text, so a name a script fills in still works.
 *   2026-12-16 — loadsAssetsLib reads the page's script elements in one pass (scriptElements), not with
 *     a pattern that was quadratic on a page of unclosed `<script` openers (secaudit 2026-12, portion 23).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { CallerContext } from '../caller-context.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { appSpaceOwner } from '../../utils/app-id.js';
import { builderRung, spaceCaller, spaceRefusalFor } from './access.js';
import {
  findAdoptSources, spacePathFor, manifestKeyOf, pubAddressesIn, ownersOwn, replaceAddresses, replaceLeadingAddress,
  type AdoptFound, type AdoptSource,
} from './internal/adopt-sources.js';
import { adoptReaderOf, copyRefusal, manifestDeleteRefusal, releaseRefusal } from './internal/adopt-access.js';
import { copyFileIntoSpace, sameStoredBytes } from './internal/copy-file.js';
import { SPACE_FILE_PREFIX, SPACE_KEY_PREFIX } from '../app-space-record/prefixes.js';
import { secretInSpaceValue, storeSpaceKey } from './memory.js';
import { APP_SPACE_MAX_PARTS, audienceOfPart, type AppSpacePart, type AppSpaceParts } from '../data-map-record/app-space-parts.js';
import { removeStorageFile } from '../stored-files/write.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { operatorServiceWriteRefusal } from '../operator-services/write-fence.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { stateProgramMap } from '../compliance/data-map-access.js';
import { DATA_MAP_SPEC } from '../data-map-record/data-map-types.js';
import { writeAppDraft } from '../app/draft-edit.js';
import { scriptElements } from '../../utils/html-blocks.js';

/** The most files one copy call writes; `more: true` past it, and the next call goes on. */
export const COPY_MAX = 500;

type Deps = { storage: Storage; config: AimeatConfig };
type Refusal = { ok: false; status: number; code: string; message: string };
interface Ask { caller: CallerContext; appId: string }

const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The app, when the caller may adopt for it; else the refusal. */
async function gate(deps: Deps, ask: Ask): Promise<{ ok: true; app: AppIdentityRow } | Refusal> {
  const { storage } = deps;
  const { caller } = ask;
  const at = await spaceCaller(storage, ask);
  if (!at.ok) return at;
  const refused = await adoptRefusal(storage, caller, at.app);
  return refused ? spaceRefusalFor(storage, at, ask, refused) : { ok: true, app: at.app };
}

async function adoptRefusal(storage: Storage, caller: CallerContext, app: AppIdentityRow): Promise<Refusal | null> {
  if (caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'Moving an app\'s content needs a sign-in.');
  if (caller.roles.includes('app') || caller.kind === 'ecosystem' || caller.visitor) {
    return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, or the owner\'s agent, moves its content into its space.');
  }
  if ((await builderRung(storage, caller, app)) !== 'owner') {
    return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, or the owner\'s agent, moves its content into its space: the content is in the owner\'s storage.');
  }
  if (caller.kind === 'agent' && !caller.has('app:write')) {
    return refuse(403, 'SCOPE_DENIED', 'Moving an app\'s content needs the app:write permission. The owner adds it to this agent on the Agents page.');
  }
  return null;
}

/**
 * The address an old one has in the space, written the way the page wrote it (absolute or relative).
 * A file's address under a base keeps its own path below the base's new folder. One that names no file
 * there, such as a name the page's script fills in (`…/data/${name}.json`), keeps its text as written.
 */
function newAddress(config: AimeatConfig, appId: string, source: AdoptSource, written: string, files: ReadonlySet<string>): string {
  let target = source.target;
  if (source.base && !written.endsWith('/')) {
    const key = pubAddressesIn(written, config.baseUrl)[0]?.key;
    const below = key?.slice(source.prefix.length) ?? '';
    const asWritten = written.split('/').slice(-below.split('/').length).join('/');
    target = key && !files.has(key) && decodeURIComponent(asWritten) === below
      ? source.target + asWritten
      : (key && spacePathFor(source, key)) || source.target;
  }
  const path = `/v1/apps/${appId}/space/files/${target}`;
  return /^https?:\/\//i.test(written) ? `${config.baseUrl.replace(/\/$/, '')}${path}` : path;
}

/** Every old address and its new one, longest first so a person replacing them by hand never replaces
 *  part of a longer address with a base. */
function replacementsOf(config: AimeatConfig, appId: string, sources: AdoptSource[]): Array<{ from: string; to: string }> {
  const list = sources.flatMap(s => {
    const files = new Set(s.items.map(i => i.key));
    return s.written.map(w => ({ from: w, to: newAddress(config, appId, s, w, files) }));
  });
  return list.sort((a, b) => b.from.length - a.from.length);
}

const byAddress = (reps: Array<{ from: string; to: string }>): ReadonlyMap<string, string> => new Map(reps.map(r => [r.from, r.to]));

/** A JSON value with every string that starts with an old address rewritten. */
function rewriteValue(value: unknown, reps: ReadonlyMap<string, string>, depth = 0): unknown {
  if (depth > 12) return value;
  if (typeof value === 'string') return replaceLeadingAddress(value, reps);
  if (Array.isArray(value)) return value.map(v => rewriteValue(v, reps, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteValue(v, reps, depth + 1)]));
  }
  return value;
}

/** What the plan answers about one source: the files are summed, a few named. */
function sourceView(config: AimeatConfig, appId: string, s: AdoptSource) {
  return {
    from: { principal: s.principal, prefix: s.prefix, written: s.written },
    to: { folder: s.target, address: newAddress(config, appId, s, s.written[0] ?? '', new Set(s.items.map(i => i.key))) },
    files: s.files, bytes: s.bytes, truncated: s.truncated,
    audience: s.not_public > 0 ? 'builders' : 'public',
    not_public: s.not_public,
    sample: s.items.slice(0, 10).map(i => ({ key: i.key, size: i.size })),
  };
}

export async function adoptPlan(deps: Deps, ask: Ask) {
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const found = await findAdoptSources(deps, g.app, { reader: adoptReaderOf(deps, ask.caller) });
  return planView(deps.config, g.app, found);
}

function planView(config: AimeatConfig, app: AppIdentityRow, found: AdoptFound) {
  const reps = replacementsOf(config, app.appId, found.sources);
  return {
    ok: true as const,
    app_id: app.appId,
    page_version: found.page?.version ?? null,
    sources: found.sources.map(s => sourceView(config, app.appId, s)),
    files: found.sources.reduce((n, s) => n + s.files, 0),
    bytes: found.sources.reduce((n, s) => n + s.bytes, 0),
    manifest: found.manifest ? { key: found.manifest.key, to_key: 'assets', audience: found.manifest.is_public ? 'public' : 'builders' } : null,
    page_changes: reps,
    not_taken: found.not_taken,
    not_taken_more: found.not_taken_more,
    missing: found.missing,
    next: found.sources.length || found.manifest
      ? 'Show this plan to the person. On their yes, run the copy: it writes the live side of the app space and a draft of the page, and publishes nothing.'
      : 'The app keeps nothing outside its space that the adopt tool can move.',
  };
}

export interface AdoptCopyResult {
  ok: true;
  copied: number;
  skipped: number;
  bytes: number;
  more: boolean;
  stopped?: { path: string; code: string; message: string };
  /** The parts this call declared in the data map. */
  parts: AppSpacePart[];
  manifest: { from: string; to: string } | null;
  /** What the copy left out, as the plan names it. */
  not_taken: AdoptFound['not_taken'];
  draft: { written: true; replacements: number } | { written: false; reason: string; replacements: Array<{ from: string; to: string }> } | null;
}

export async function adoptCopy(deps: Deps, ask: Ask & { sources?: string[] }): Promise<AdoptCopyResult | Refusal> {
  const { storage, config } = deps;
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const app = g.app;
  // The data map says who reads each copied part, and writing it asks this; asked before any file is copied.
  const mayNot = copyRefusal(ask.caller);
  if (mayNot) return refuse(403, 'SCOPE_DENIED', mayNot);
  const found = await findAdoptSources(deps, app, { reader: adoptReaderOf(deps, ask.caller) });
  // The caller may name the sources to take, by the prefix the plan answered; none named takes all.
  const chosen = ask.sources?.length ? found.sources.filter(s => ask.sources!.includes(s.prefix)) : found.sources;
  if (ask.sources?.length && chosen.length !== ask.sources.length) {
    const known = found.sources.map(s => s.prefix);
    return refuse(400, 'INVALID_INPUT', `sources names a prefix the plan does not have. The plan's sources are: ${known.join(', ') || 'none'}.`);
  }
  if (!chosen.length && !found.manifest) {
    return refuse(404, 'NOTHING_TO_ADOPT', found.not_taken.length
      ? `The adopt tool can move nothing here. ${found.not_taken[0].reason}`
      : 'The app keeps nothing outside its space that the adopt tool can move.');
  }

  const live = appSpaceOwner(app.appId, 'live');
  const result: AdoptCopyResult = { ok: true, copied: 0, skipped: 0, bytes: 0, more: false, parts: [], manifest: null, not_taken: found.not_taken, draft: null };
  // What is not public is declared for the builders BEFORE its first byte is in the live side, where a
  // wider part above it would serve it, and stays so when the copy stops half-way.
  const closed: AppSpacePart[] = [
    ...chosen.filter(s => s.not_public > 0).map(s => ({ kind: 'files' as const, prefix: s.target, audience: 'builders' as const })),
    ...(found.manifest && !found.manifest.is_public ? [{ kind: 'keys' as const, prefix: 'assets', audience: 'builders' as const }] : []),
  ];
  if (closed.length) {
    const declared = await declareParts(deps, ask.caller, app, closed);
    if (!declared.ok) return declared;
    result.parts.push(...closed);
  }
  const space = await spaceOf(storage, app);
  const open: AppSpacePart[] = [];

  let budget = COPY_MAX;
  const copiedWhole: CopiedSource[] = [];
  for (const s of chosen) {
    for (const item of s.items) {
      const path = spacePathFor(s, item.key);
      if (!path) { result.stopped = { path: item.key, code: 'INVALID_INPUT', message: `The file "${item.key}" has no name the app space takes.` }; break; }
      // A folder below this one that the data map opens wider wins over the part declared above.
      const audience = item.visibility === 'public' ? 'builders' : audienceOfPart(space, { kind: 'files', path });
      if (audience !== 'builders') {
        result.stopped = { path, code: 'PART_IS_OPEN', message: `"${item.key}" is not public where it is now, and the app's data map opens the folder it would go to ("${path}") to: ${audience}. Declare that folder for the builders in space.parts (aimeat_datamap_set), or make the file public, and run the copy again.` };
        break;
      }
      const out = await copyFileIntoSpace(deps, { owner: s.principal, key: item.key, size: item.size }, { owner: live, key: SPACE_FILE_PREFIX + path }, budget > 0);
      if (out.done === 'missing') continue;
      if (out.done === 'same') { result.skipped++; continue; }
      if (out.done === 'waiting') { result.more = true; break; }
      if (out.done === 'refused') { result.stopped = { path, code: out.code, message: out.message }; break; }
      result.copied++; result.bytes += item.size; budget--;
    }
    if (result.stopped || result.more) break;
    if (s.not_public === 0) open.push({ kind: 'files', prefix: s.target, audience: 'public' });
    copiedWhole.push({ principal: s.principal, prefix: s.prefix, base: s.base, target: s.target, at: new Date().toISOString() });
  }
  if (copiedWhole.length) {
    const recorded = await recordCopiedSources(deps, ask.caller, app, copiedWhole);
    if (!recorded.ok) result.stopped = { path: ADOPTED_KEY, code: recorded.code, message: recorded.message };
  }

  const reps = replacementsOf(config, app.appId, chosen);
  if (!result.stopped && found.manifest) {
    const value = rewriteValue(found.manifest.value, byAddress(reps));
    const out = secretInSpaceValue(JSON.stringify(value)) ?? await storeSpaceKey(deps, {
      app, side: 'live', key: 'assets', value, principal: ask.caller.principal, scopes: ask.caller.scopes,
    });
    if (!out.ok) result.stopped = { path: 'assets', code: out.code, message: out.message };
    else {
      result.manifest = { from: found.manifest.key, to: 'assets' };
      if (found.manifest.is_public) open.push(...await manifestParts(storage, live, space));
    }
  }

  // A public source that was copied whole is declared so, and the page reads it as it read the originals.
  if (open.length) {
    const declared = await declareParts(deps, ask.caller, app, open);
    if (!declared.ok) return declared;
    result.parts.push(...open);
  }

  if (!result.stopped && !result.more && found.page && reps.length) {
    result.draft = await writePageDraft(deps, app, found.page.html, reps, result.manifest !== null);
  }

  await recordAppAudit(storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by: ask.caller.principal, action: 'space.adopt',
    detail: {
      app_id: app.appId, copied: result.copied, skipped: result.skipped, bytes: result.bytes,
      sources: chosen.map(s => `${s.principal}/${s.prefix}`).join(', '), manifest: result.manifest?.from ?? null,
      draft: result.draft?.written ?? false,
    },
  });
  return result;
}

/** The parts the app's data map declares now. */
async function spaceOf(storage: Storage, app: AppIdentityRow): Promise<AppSpaceParts | null> {
  return ((await readAppDataMap(storage, app.ownerGhii, appDataMapId(app.filename))) as { space?: AppSpaceParts } | null)?.space ?? null;
}

/**
 * The parts that open the manifest's key and nothing else. A part names a prefix, so `assets` covers
 * every key that starts with it: each such key the space holds keeps the audience it had.
 */
async function manifestParts(storage: Storage, live: string, space: AppSpaceParts | null): Promise<AppSpacePart[]> {
  const rows = await storage.listMemoryMeta(live, { prefix: `${SPACE_KEY_PREFIX}assets`, limit: APP_SPACE_MAX_PARTS });
  const beside = rows.map(r => r.key.slice(SPACE_KEY_PREFIX.length)).filter(key => key !== 'assets')
    .map(key => ({ kind: 'keys' as const, prefix: key, audience: audienceOfPart(space, { kind: 'keys', path: key }) }));
  return [{ kind: 'keys', prefix: 'assets', audience: 'public' }, ...beside.filter(p => p.audience !== 'public')];
}

/** Add the copied parts to the data map's `space.parts`, replacing a part of the same prefix. */
async function declareParts(
  deps: Deps, caller: CallerContext, app: AppIdentityRow, parts: AppSpacePart[],
): Promise<{ ok: true } | Refusal> {
  const current = await readAppDataMap(deps.storage, app.ownerGhii, appDataMapId(app.filename));
  const base: Partial<DataMap> = current ?? {
    spec: DATA_MAP_SPEC, what: '', usedFor: '', form: 'unstated', arrangement: '', machinery: [], leaves: [], held: [], elsewhere: [],
  } as Partial<DataMap>;
  const had = (base.space?.parts ?? []).filter(p => !parts.some(n => n.kind === p.kind && n.prefix === p.prefix));
  const body = { ...base, space: { ...(base.space ?? {}), parts: [...had, ...parts] } } as Partial<DataMap>;
  // The map is written as the person who owns the app (the caller is them or their agent, ./gate above).
  const mapCaller = { principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes], member: true };
  const out = await stateProgramMap(deps.storage, deps.config, mapCaller, `${app.ownerName}/${app.filename}`, body, new Date().toISOString());
  if ('refusal' in out) return { ok: false, ...out.refusal };
  return { ok: true };
}

/** An empty `<script>` whose src is the assets library. Read element by element (utils/html-blocks.ts):
 *  the one pattern `<script\b[^>]*\bsrc=…[^>]*>\s*<\/script>` ran from every `<script` to the end of
 *  a page that closed none, 6 s for 256 kB of them (secaudit 2026-12, portion 23). */
const ASSETS_SRC = /\bsrc=["'][^"']*\/v1\/libs\/aimeat-assets\.js[^"']*["']/i;
/** Where the assets library's script starts, or -1. Exported for its unit test (published-page-scan-linear). */
export const assetsScriptAt = (html: string): number =>
  scriptElements(html).find(el => ASSETS_SRC.test(el.attrs) && /^\s*$/.test(el.body))?.start ?? -1;
const loadsAssetsLib = (html: string): boolean => assetsScriptAt(html) !== -1;
const loadsSpaceLib = (html: string): boolean => /\/v1\/libs\/aimeat-app-space\.js/i.test(html);

/** The page with the old addresses replaced, as a draft; an app that has a draft keeps it. */
async function writePageDraft(
  deps: Deps, app: AppIdentityRow, html: string, reps: Array<{ from: string; to: string }>, withSpaceManifest: boolean,
): Promise<NonNullable<AdoptCopyResult['draft']>> {
  const existing = await deps.storage.getAppDraft(app.ownerGhii, app.filename);
  if (existing) {
    return { written: false, reason: 'The app has a draft already, and the adopt tool never overwrites one. Make these replacements in it (aimeat_app_draft_replace).', replacements: reps };
  }
  const replaced = replaceAddresses(html, byAddress(reps));
  let next = replaced.text;
  let count = replaced.count;
  // aimeat-assets reads the space's manifest only through AIMEAT.appSpace: a page that loads the
  // assets library and not the space library gets it, before the assets script.
  const assetsAt = withSpaceManifest && !loadsSpaceLib(next) ? assetsScriptAt(next) : -1;
  if (assetsAt !== -1) {
    next = `${next.slice(0, assetsAt)}<script src="/v1/libs/aimeat-app-space.js"></script>\n${next.slice(assetsAt)}`;
    count++;
  }
  const out = await writeAppDraft(deps.storage, deps.config, {
    ownerName: app.ownerName, ownerGhii: app.ownerGhii, filename: app.filename, content: next, mode: 'replace',
  });
  if ('refusal' in out) return { written: false, reason: out.refusal.message, replacements: reps };
  return { written: true, replacements: count };
}

export interface AdoptReleaseResult {
  ok: true;
  deleted: number;
  /** Originals kept, with the reason: the live space holds no copy with the same content, for one. */
  kept: Array<{ principal: string; key: string; reason: string }>;
  /** The owner's old aimeat-assets manifest key, removed because the space holds its copy. */
  manifest_removed: string | null;
}

export async function adoptRelease(deps: Deps, ask: Ask & { sources?: string[] }): Promise<AdoptReleaseResult | Refusal> {
  const { storage } = deps;
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const app = g.app;
  const { caller } = ask;
  const mayNot = releaseRefusal(caller);
  if (mayNot) return refuse(403, 'SCOPE_DENIED', mayNot);
  // What may be released is what a copy recorded, never the caller's word alone.
  // A second fence beside the reserved key: only the owner's own storage and the owner's agents'.
  const recorded = (await readCopiedSources(storage, app)).filter(s => ownersOwn(app, s.principal));
  const chosen = ask.sources?.length ? recorded.filter(s => ask.sources!.includes(s.prefix)) : recorded;
  if (!chosen.length) {
    return refuse(404, 'NOTHING_TO_RELEASE', ask.sources?.length
      ? `No copy of ${ask.sources.join(', ')} is recorded for this app. Run the copy first.`
      : 'No copy is recorded for this app. Run the copy first.');
  }
  // The PUBLISHED page must no longer name a source. The owner's old manifest does not count when
  // the space holds its copy: aimeat-assets reads the space's manifest first, and the release
  // removes the old one below.
  const live = appSpaceOwner(app.appId, 'live');
  const spaceManifest = await storage.getMemoryMeta(live, 'appspace.assets');
  const pageFound = await findAdoptSources(deps, app, { pageOnly: true });
  // The old manifest goes only when the published page reads the space's copy: it loads the space
  // library, or it does not load aimeat-assets at all. Otherwise the old manifest still counts.
  const pageReadsSpace = !!pageFound.page && (loadsSpaceLib(pageFound.page.html) || !loadsAssetsLib(pageFound.page.html));
  const found = spaceManifest && pageReadsSpace ? pageFound : await findAdoptSources(deps, app);
  const still = chosen.filter(c => found.sources.some(s => s.principal === c.principal && s.prefix === c.prefix));
  if (still.length) {
    return refuse(409, 'STILL_NAMED', `The published page or the owner's manifest still names ${still.map(s => `${s.principal}/${s.prefix}`).join(', ')}. Publish the page draft the copy wrote, then release.`);
  }
  const result: AdoptReleaseResult = { ok: true, deleted: 0, kept: [], manifest_removed: null };
  if (spaceManifest && pageReadsSpace && await storage.getMemoryMeta(app.ownerGhii, manifestKeyOf(app))) {
    const keep = manifestDeleteRefusal(caller)
      ?? (await operatorServiceWriteRefusal(storage, deps.config, caller.principal, manifestKeyOf(app)))?.message;
    if (keep) result.kept.push({ principal: app.ownerGhii, key: manifestKeyOf(app), reason: keep });
    else if (await storage.deleteMemory(app.ownerGhii, manifestKeyOf(app), caller.principal)) result.manifest_removed = manifestKeyOf(app);
  }
  const reader = adoptReaderOf(deps, caller);
  for (const source of chosen) {
    let after: string | undefined;
    // Files that stay and that this agent may not read: counted, never named to it.
    let unnamed = 0;
    let unnamedWhy = '';
    for (;;) {
      const rows = await storage.listStorageFilesPage(source.principal, { prefix: source.prefix, limit: 500, ...(after ? { after } : {}) });
      for (const r of rows) {
        const path = spacePathFor(source, r.key);
        const copy = path ? { owner: live, key: SPACE_FILE_PREFIX + path } : null;
        // The copy is compared by its content: a file somebody put there with the same size is no copy.
        const there = copy ? await storage.getStorageFileMeta(copy.owner, copy.key) : null;
        if (!copy || there?.size !== r.size || !await sameStoredBytes(storage, { owner: source.principal, key: r.key }, copy)) {
          const seen = await reader.files([r]);
          if (seen.left) { unnamed++; unnamedWhy = seen.reason; }
          else result.kept.push({ principal: source.principal, key: r.key, reason: 'The live space has no copy of this file with the same content.' });
          continue;
        }
        const out = await removeStorageFile(deps, source.principal, r.key);
        if (out.ok) result.deleted++;
        else result.kept.push({ principal: source.principal, key: r.key, reason: out.message });
      }
      if (rows.length < 500) break;
      after = rows[rows.length - 1].key;
    }
    if (unnamed) result.kept.push({ principal: source.principal, key: source.prefix, reason: `${unnamed} files here have no copy in the live space with the same content. ${unnamedWhy}` });
  }
  await recordAppAudit(storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by: ask.caller.principal, action: 'space.adopt_release',
    detail: { app_id: app.appId, deleted: result.deleted, kept: result.kept.length, sources: chosen.map(s => `${s.principal}/${s.prefix}`).join(', ') },
  });
  return result;
}

/**
 * The space key that records each source a copy took whole: where it came from and where it went.
 * Release reads it, so what is deleted is what was copied. The builders read it (the default audience).
 */
export const ADOPTED_KEY = 'adopt.sources';

type CopiedSource = Pick<AdoptSource, 'principal' | 'prefix' | 'base' | 'target'> & { at: string };

async function readCopiedSources(storage: Storage, app: AppIdentityRow): Promise<CopiedSource[]> {
  const rec = await storage.getMemory(appSpaceOwner(app.appId, 'live'), `appspace.${ADOPTED_KEY}`);
  const list = (rec?.value as { sources?: unknown } | undefined)?.sources;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is CopiedSource => !!s && typeof s === 'object'
    && typeof (s as CopiedSource).principal === 'string' && typeof (s as CopiedSource).prefix === 'string'
    && typeof (s as CopiedSource).target === 'string' && typeof (s as CopiedSource).base === 'boolean');
}

async function recordCopiedSources(
  deps: Deps, caller: CallerContext, app: AppIdentityRow, copied: CopiedSource[],
): Promise<{ ok: true } | Refusal> {
  const had = (await readCopiedSources(deps.storage, app)).filter(h => !copied.some(c => c.principal === h.principal && c.prefix === h.prefix));
  const out = await storeSpaceKey(deps, {
    app, side: 'live', key: ADOPTED_KEY, value: { sources: [...had, ...copied] },
    principal: caller.principal, scopes: caller.scopes,
  });
  return out.ok ? { ok: true } : out;
}
