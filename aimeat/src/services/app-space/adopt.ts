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
 *     size, and refuses while the published page or the owner's manifest still names a source.
 *
 *   WHO. The app's owner (for an organism's app, its responsible person) and the owner's agents with
 *   app:write. Never an app token, a collaborator or another person: the sources are the owner's own
 *   storage and the storage of the owner's own agents, and moving them is the owner's choice.
 *
 *   ONE WRITE PATH. A file is written through writeStorageFile with the space as its owner, so the
 *   quota, the per-file limit and the secret check are the ones every space file has; a key through
 *   storeSpaceKey. The copy reads each file's bytes and writes a new object (never a shared blobRef).
 *   A file whose copy is already in place with the same size is skipped, so a copy run again after a
 *   refusal or past COPY_MAX goes on where it stopped.
 * @structure adoptPlan · adoptCopy · adoptRelease · COPY_MAX · assetsScriptAt
 * @usage const out = await adoptCopy({ storage, config }, { caller, appId });
 * @version-history
 *   2026-12-16 — loadsAssetsLib reads the page's script elements in one pass (scriptElements), not with
 *     a pattern that was quadratic on a page of unclosed `<script` openers (secaudit 2026-12, portion 23).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { CallerContext } from '../caller-context.js';
import type { DataMap } from '../data-map/data-map-types.js';
import { appSpaceOwner, isAppId } from '../../utils/app-id.js';
import { builderRung } from './access.js';
import { findAdoptSources, spacePathFor, manifestKeyOf, pubAddressesIn, ownersOwn, type AdoptFound, type AdoptSource } from './adopt-sources.js';
import { SPACE_FILE_PREFIX } from './prefixes.js';
import { storeSpaceKey } from './memory.js';
import { writeStorageFile, removeStorageFile } from '../stored-files/write.js';
import { recordAppAudit } from '../app/audit.js';
import { appDataMapId } from '../app/app-ref.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { stateProgramMap } from '../data-map/data-map-access.js';
import { DATA_MAP_SPEC } from '../data-map/data-map-types.js';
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
  if (!isAppId(ask.appId)) return refuse(404, 'APP_NOT_FOUND', `"${ask.appId}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  const app = await storage.getAppIdentity(ask.appId);
  if (!app) return refuse(404, 'APP_NOT_FOUND', `No app has the id ${ask.appId} on this node.`);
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
  return { ok: true, app };
}

/**
 * The address an old one has in the space, written the way the page wrote it (absolute or relative).
 * A file's address under a base keeps its own path below the base's new folder.
 */
function newAddress(config: AimeatConfig, appId: string, source: AdoptSource, written: string): string {
  let target = source.target;
  if (source.base && !written.endsWith('/')) {
    const key = pubAddressesIn(written, config.baseUrl)[0]?.key;
    target = (key && spacePathFor(source, key)) || source.target;
  }
  const path = `/v1/apps/${appId}/space/files/${target}`;
  return /^https?:\/\//i.test(written) ? `${config.baseUrl.replace(/\/$/, '')}${path}` : path;
}

/** Every old address and its new one, longest first so a base never replaces part of a longer address. */
function replacementsOf(config: AimeatConfig, appId: string, sources: AdoptSource[]): Array<{ from: string; to: string }> {
  const list = sources.flatMap(s => s.written.map(w => ({ from: w, to: newAddress(config, appId, s, w) })));
  return list.sort((a, b) => b.from.length - a.from.length);
}

/** A JSON value with every string that starts with an old address rewritten. */
function rewriteValue(value: unknown, reps: Array<{ from: string; to: string }>, depth = 0): unknown {
  if (depth > 12) return value;
  if (typeof value === 'string') {
    const r = reps.find(x => value.startsWith(x.from));
    return r ? r.to + value.slice(r.from.length) : value;
  }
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
    to: { folder: s.target, address: newAddress(config, appId, s, s.written[0] ?? '') },
    files: s.files, bytes: s.bytes, truncated: s.truncated,
    audience: s.not_public > 0 ? 'builders' : 'public',
    not_public: s.not_public,
    sample: s.items.slice(0, 10).map(i => ({ key: i.key, size: i.size })),
  };
}

export async function adoptPlan(deps: Deps, ask: Ask) {
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const found = await findAdoptSources(deps, g.app);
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
    manifest: found.manifest ? { key: found.manifest.key, to_key: 'assets' } : null,
    page_changes: reps,
    not_taken: found.not_taken,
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
  parts: Array<{ kind: 'keys' | 'files'; prefix: string; audience: string }>;
  manifest: { from: string; to: string } | null;
  draft: { written: true; replacements: number } | { written: false; reason: string; replacements: Array<{ from: string; to: string }> } | null;
}

export async function adoptCopy(deps: Deps, ask: Ask & { sources?: string[] }): Promise<AdoptCopyResult | Refusal> {
  const { storage, config } = deps;
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const app = g.app;
  const found = await findAdoptSources(deps, app);
  // The caller may name the sources to take, by the prefix the plan answered; none named takes all.
  const chosen = ask.sources?.length ? found.sources.filter(s => ask.sources!.includes(s.prefix)) : found.sources;
  if (ask.sources?.length && chosen.length !== ask.sources.length) {
    const known = found.sources.map(s => s.prefix);
    return refuse(400, 'INVALID_INPUT', `sources names a prefix the plan does not have. The plan's sources are: ${known.join(', ') || 'none'}.`);
  }
  if (!chosen.length && !found.manifest) {
    return refuse(404, 'NOTHING_TO_ADOPT', 'The app keeps nothing outside its space that the adopt tool can move.');
  }

  const live = appSpaceOwner(app.appId, 'live');
  const result: AdoptCopyResult = { ok: true, copied: 0, skipped: 0, bytes: 0, more: false, parts: [], manifest: null, draft: null };
  let budget = COPY_MAX;
  const copiedWhole: CopiedSource[] = [];
  for (const s of chosen) {
    for (const item of s.items) {
      const path = spacePathFor(s, item.key);
      if (!path) { result.stopped = { path: item.key, code: 'INVALID_INPUT', message: `The file "${item.key}" has no name the app space takes.` }; break; }
      const existing = await storage.getStorageFileMeta(live, SPACE_FILE_PREFIX + path);
      if (existing && existing.size === item.size) { result.skipped++; continue; }
      if (budget === 0) { result.more = true; break; }
      const file = await storage.getStorageFile(s.principal, item.key);
      if (!file) continue;
      const out = await writeStorageFile(deps, live, {
        key: SPACE_FILE_PREFIX + path, data: Buffer.from(file.data), mimeType: file.mimeType, visibility: 'private',
      });
      if (!out.ok) { result.stopped = { path, code: out.code, message: out.message }; break; }
      result.copied++; result.bytes += item.size; budget--;
    }
    if (result.stopped || result.more) break;
    result.parts.push({ kind: 'files', prefix: s.target, audience: s.not_public > 0 ? 'builders' : 'public' });
    copiedWhole.push({ principal: s.principal, prefix: s.prefix, base: s.base, target: s.target, at: new Date().toISOString() });
  }
  if (copiedWhole.length) {
    const recorded = await recordCopiedSources(deps, ask.caller, app, copiedWhole);
    if (!recorded.ok) result.stopped = { path: ADOPTED_KEY, code: recorded.code, message: recorded.message };
  }

  const reps = replacementsOf(config, app.appId, chosen);
  if (!result.stopped && found.manifest) {
    const out = await storeSpaceKey(deps, {
      app, side: 'live', key: 'assets', value: rewriteValue(found.manifest.value, reps),
      principal: ask.caller.principal, scopes: ask.caller.scopes,
    });
    if (!out.ok) result.stopped = { path: 'assets', code: out.code, message: out.message };
    else {
      result.manifest = { from: found.manifest.key, to: 'assets' };
      result.parts.push({ kind: 'keys', prefix: 'assets', audience: 'public' });
    }
  }

  // The parts that were copied whole are declared, so the page reads them as it read the originals.
  if (result.parts.length) {
    const declared = await declareParts(deps, ask.caller, app, result.parts);
    if (!declared.ok) return declared;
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

/** Add the copied parts to the data map's `space.parts`, replacing a part of the same prefix. */
async function declareParts(
  deps: Deps, caller: CallerContext, app: AppIdentityRow, parts: AdoptCopyResult['parts'],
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
  let next = html;
  let count = 0;
  for (const r of reps) {
    const parts = next.split(r.from);
    count += parts.length - 1;
    next = parts.join(r.to);
  }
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
  /** Originals kept because the live space has no copy of the same size. */
  kept: Array<{ principal: string; key: string; reason: string }>;
  /** The owner's old aimeat-assets manifest key, removed because the space holds its copy. */
  manifest_removed: string | null;
}

export async function adoptRelease(deps: Deps, ask: Ask & { sources?: string[] }): Promise<AdoptReleaseResult | Refusal> {
  const { storage } = deps;
  const g = await gate(deps, ask);
  if (!g.ok) return g;
  const app = g.app;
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
    if (await storage.deleteMemory(app.ownerGhii, manifestKeyOf(app), ask.caller.principal)) result.manifest_removed = manifestKeyOf(app);
  }
  for (const source of chosen) {
    let after: string | undefined;
    for (;;) {
      const rows = await storage.listStorageFilesPage(source.principal, { prefix: source.prefix, limit: 500, ...(after ? { after } : {}) });
      for (const r of rows) {
        const path = spacePathFor(source, r.key);
        const copy = path ? await storage.getStorageFileMeta(live, SPACE_FILE_PREFIX + path) : null;
        if (!copy || copy.size !== r.size) { result.kept.push({ principal: source.principal, key: r.key, reason: 'The live space has no copy of this file with the same size.' }); continue; }
        const out = await removeStorageFile(deps, source.principal, r.key);
        if (out.ok) result.deleted++;
        else result.kept.push({ principal: source.principal, key: r.key, reason: out.message });
      }
      if (rows.length < 500) break;
      after = rows[rows.length - 1].key;
    }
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
