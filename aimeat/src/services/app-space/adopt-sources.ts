/**
 * @file src/services/app-space/adopt-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app keeps outside its own space, found for the adopt tool (./adopt.ts): the
 *   files its published page loads from someone's public storage, and the aimeat-assets manifest in
 *   the owner's memory with the files it names. Nothing here writes.
 *
 *   FROM WHAT THE APP NAMES, NEVER FROM A STORAGE KEY PREFIX. A file belongs to an app when its page
 *   or its manifest gives the file's address (`/v1/pub/<principal>/<key>`): the first segment of a
 *   storage key is usually a feature (`dm`, `brand`, `ext`), not an app (app space spec §21). An
 *   address that ends in `/` is a base the page joins file names to, so every file under it counts.
 *
 *   WHOSE FILES. Only the app's owner and the owner's own agents are sources: a person's agents act in
 *   the person's name and what they stored is the person's (security rule "the owner sees everything
 *   their own agents hold"). An address in another person's storage is listed as `not_taken` and never
 *   read further. An address on another host is not this node's and is left out.
 *
 *   BOUNDED. At most SOURCE_FILES_MAX files per source and SOURCES_MAX sources, read in pages.
 * @structure findAdoptSources · pubAddressesIn · targetFolderFor · AdoptSource · SOURCES_MAX ·
 *   SOURCE_FILES_MAX
 * @usage const found = await findAdoptSources({ storage, config }, app);
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5, plan Development doc-mxfvxpnn5qqn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { appDisplayName } from '../app/app-ref.js';
import { isSpacePath } from './files.js';

/** The most distinct sources one plan reads. */
export const SOURCES_MAX = 50;
/** The most files one source may hold for the plan to read it whole. */
export const SOURCE_FILES_MAX = 5000;
const PAGE = 500;

/** One address the app names, as it is written in the page or the manifest. */
export interface PubAddress {
  /** The text exactly as written: what a page draft replaces. */
  written: string;
  /** The storage owner the address names, decoded. */
  principal: string;
  /** The key or, for a base, the key prefix (ending in `/`). */
  key: string;
}

export interface AdoptSource {
  /** Every way the page and the manifest write this source's address. */
  written: string[];
  principal: string;
  /** The key prefix (a base, ending in `/`) or one file's key. */
  prefix: string;
  base: boolean;
  /** Where in the space the files go, ending in `/` for a base. */
  target: string;
  files: number;
  bytes: number;
  /** Files that are not public: the part gets the builders audience when any is. */
  not_public: number;
  /** True when the source holds more than SOURCE_FILES_MAX files; the copy takes the first ones. */
  truncated: boolean;
  /** The files, without their bytes: the copy reads each one. */
  items: Array<Pick<StorageFileRecord, 'key' | 'size' | 'mimeType' | 'visibility'>>;
}

export interface AdoptFound {
  sources: AdoptSource[];
  /** Addresses in another person's storage: never taken. */
  not_taken: Array<{ written: string; principal: string; reason: string }>;
  /** Addresses that name no file the node holds. */
  missing: string[];
  /** The owner's aimeat-assets manifest key, when it exists. */
  manifest: { key: string; value: unknown } | null;
  /** The page bytes the addresses were read from, for the page draft. */
  page: { version: number; html: string } | null;
}

/** A URL component decoded, or null when the text holds a broken escape (then it names no file). */
function decoded(part: string): string | null {
  // eslint-disable-next-line aimeat/no-silent-catch -- a broken escape in a page is text that names no file; the address is left out of the plan, which is the answer
  try { return decodeURIComponent(part); } catch { return null; }
}

const PUB_RE =/(?:https?:\/\/[A-Za-z0-9.-]+(?::\d+)?)?\/v1\/pub\/([^/"'`\s<>?#()\\]+)\/([^"'`\s<>?#()\\]*)/g;

/** The `/v1/pub` addresses in a text, on this node's own origin or written relative. */
export function pubAddressesIn(text: string, baseUrl: string): PubAddress[] {
  const own = /^https?:\/\/([^/]+)/i.exec(baseUrl)?.[1]?.toLowerCase() ?? null;
  const out: PubAddress[] = [];
  for (const m of text.matchAll(PUB_RE)) {
    const written = m[0];
    const host = /^https?:\/\/([^/]+)/i.exec(written)?.[1]?.toLowerCase() ?? null;
    if (host && host !== own) continue;
    const principal = decoded(m[1]);
    const key = decoded(m[2]);
    if (principal === null || key === null) continue;
    // An address of a whole storage (no key) would take every file the principal holds: never.
    if (!principal || principal.includes('<') || !key) continue;
    out.push({ written, principal, key });
  }
  return out;
}

/**
 * The folder of the space a source goes to: its key without a leading `<app>/` segment, so
 * `fadingstars/v06/data/` of an app named fadingstars becomes `v06/data/`.
 */
export function targetFolderFor(key: string, appSlug: string): string {
  const parts = key.split('/');
  if (parts.length > 1 && parts[0].toLowerCase() === appSlug.toLowerCase()) parts.shift();
  return parts.join('/');
}

/** The principal an address names, as storage keys its files: a bare account name is its GHII. */
function storedOwner(principal: string, nodeId: string): string {
  return principal.includes('@') ? principal : `${principal}@${nodeId}`;
}

/** Whether the owner of this app may take files of this principal: the owner or the owner's agent. */
export function ownersOwn(app: AppIdentityRow, principal: string): boolean {
  if (principal === app.ownerGhii) return true;
  return principal.includes('#') && ownerGhiiOf(principal) === app.ownerGhii;
}

/** Deep list of the strings in a JSON value, for the addresses a manifest names. */
function stringsIn(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 12) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out, depth + 1);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, out, depth + 1);
  return out;
}

type Deps = { storage: Storage; config: AimeatConfig };

/** The owner's aimeat-assets manifest key of an app (the library's default, `<app>.assets`). */
export const manifestKeyOf = (app: Pick<AppIdentityRow, 'filename'>): string => `${appDisplayName(app.filename)}.assets`;

/** Read the app's page and manifest and the files they name; `pageOnly` reads the page alone. */
export async function findAdoptSources(deps: Deps, app: AppIdentityRow, opts: { pageOnly?: boolean } = {}): Promise<AdoptFound> {
  const { storage, config } = deps;
  const slug = appDisplayName(app.filename);
  const published = await storage.getApp(app.ownerGhii, app.filename);
  const html = published?.data ? Buffer.from(published.data).toString('utf8') : '';
  const manifestKey = manifestKeyOf(app);
  const manifestRec = opts.pageOnly ? null : await storage.getMemory(app.ownerGhii, manifestKey);
  const manifest = manifestRec ? { key: manifestKey, value: manifestRec.value } : null;

  const addresses = [
    ...pubAddressesIn(html, config.baseUrl),
    ...(manifest ? stringsIn(manifest.value).flatMap(s => pubAddressesIn(s, config.baseUrl)) : []),
  ];

  // One source per principal and key; a file under a base the app also names is that base's.
  const byId = new Map<string, { written: Set<string>; principal: string; key: string }>();
  const notTaken: AdoptFound['not_taken'] = [];
  for (const a of addresses) {
    const principal = storedOwner(a.principal, config.nodeId);
    if (!ownersOwn(app, principal)) {
      if (!notTaken.some(n => n.written === a.written)) {
        notTaken.push({ written: a.written, principal, reason: 'This is another person\'s storage. Only the app owner\'s files and the files of the owner\'s own agents move into the app space.' });
      }
      continue;
    }
    const id = `${principal}\n${a.key}`;
    const entry = byId.get(id) ?? { written: new Set<string>(), principal, key: a.key };
    entry.written.add(a.written);
    byId.set(id, entry);
  }
  const bases = [...byId.values()].filter(e => e.key === '' || e.key.endsWith('/'));
  for (const [id, e] of byId) {
    const covered = bases.some(b => b !== e && b.principal === e.principal && e.key.startsWith(b.key));
    if (covered) {
      const base = bases.find(b => b !== e && b.principal === e.principal && e.key.startsWith(b.key))!;
      for (const w of e.written) base.written.add(w);
      byId.delete(id);
    }
  }

  const sources: AdoptSource[] = [];
  const missing: string[] = [];
  for (const e of [...byId.values()].slice(0, SOURCES_MAX)) {
    const base = e.key === '' || e.key.endsWith('/');
    let items: AdoptSource['items'] = [];
    let truncated = false;
    if (base) {
      let after: string | undefined;
      for (;;) {
        const rows = await storage.listStorageFilesPage(e.principal, { prefix: e.key, limit: PAGE, ...(after ? { after } : {}) });
        for (const r of rows) {
          if (items.length >= SOURCE_FILES_MAX) { truncated = true; break; }
          items.push({ key: r.key, size: r.size, mimeType: r.mimeType, visibility: r.visibility });
        }
        if (truncated || rows.length < PAGE) break;
        after = rows[rows.length - 1].key;
      }
    } else {
      const meta = await storage.getStorageFileMeta(e.principal, e.key);
      if (meta) items = [{ key: meta.key, size: meta.size, mimeType: meta.mimeType, visibility: meta.visibility }];
    }
    if (items.length === 0) { missing.push(...e.written); continue; }
    // A key that is no space path (a character the space does not take) gets a cleaned name; a base
    // that was the app's own top folder goes to `content/`, never to the whole space.
    const cleaned = cleanPath(targetFolderFor(e.key, slug));
    let safeTarget = cleaned === '' || cleaned === '/' ? 'content/' : cleaned;
    // Two sources never share a folder: the later one goes under its principal's name.
    if (sources.some(s => overlaps(s.target, safeTarget))) safeTarget = `${cleanPath(e.principal.split(/[#@]/)[0] || 'source')}/${safeTarget}`;
    sources.push({
      written: [...e.written], principal: e.principal, prefix: e.key, base,
      target: safeTarget, files: items.length, bytes: items.reduce((n, i) => n + i.size, 0),
      not_public: items.filter(i => i.visibility !== 'public').length, truncated, items,
    });
  }
  return { sources, not_taken: notTaken, missing, manifest, page: published ? { version: published.versionNumber, html } : null };
}

/** Each segment of a path in the characters a space path takes. */
function cleanPath(path: string): string {
  return path.split('/').map(s => s.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '')).join('/');
}

/** Whether two targets would hold the same path: one is the other or a folder above it. */
function overlaps(a: string, b: string): boolean {
  const fa = a.endsWith('/') ? a : `${a}/`;
  const fb = b.endsWith('/') ? b : `${b}/`;
  return fa.startsWith(fb) || fb.startsWith(fa);
}

/** The space path a file of a source goes to. Null when the result is not a path the space takes. */
export function spacePathFor(source: Pick<AdoptSource, 'prefix' | 'base' | 'target'>, fileKey: string): string | null {
  const path = source.base ? `${source.target}${cleanPath(fileKey.slice(source.prefix.length))}` : source.target;
  return isSpacePath(path) ? path : null;
}
