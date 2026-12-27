/**
 * @file src/services/app-space/internal/adopt-sources.ts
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
 *   read further. An address on another host is not this node's and is left out. Of the owner's own
 *   files an agent takes the ones it may read (./adopt-access.ts); the others are named there too.
 *
 *   BOUNDED. At most SOURCE_FILES_MAX files per source and SOURCES_MAX sources, read in pages. The
 *   page is its author's to fill, up to the app size limit, so the work on its addresses grows with
 *   their number and never with its square.
 * @structure findAdoptSources · pubAddressesIn · replaceAddresses · replaceLeadingAddress ·
 *   targetFolderFor · AdoptSource · SOURCES_MAX · SOURCE_FILES_MAX · NOT_TAKEN_MAX
 * @usage const found = await findAdoptSources({ storage, config }, app, { reader });
 * @version-history
 *   v1.1.0 — 2026-12-22 — Security review portion 30. What an agent may not read is left out and named
 *     (F-4778550c81); the manifest's visibility is kept (F-4a431fc3de); an address is found under its
 *     base, and replaced, in one pass over the page (F-ea4a406818).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5, plan Development doc-mxfvxpnn5qqn).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, StorageFileRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { appDisplayName } from '../../app-record/app-ref.js';
import { isSpacePath } from '../files.js';
import type { AdoptReader } from './adopt-access.js';

/** The most distinct sources one plan reads. */
export const SOURCES_MAX = 50;
/** The most files one source may hold for the plan to read it whole. */
export const SOURCE_FILES_MAX = 5000;
/** The most addresses in other people's storage one plan names; the rest are counted. */
export const NOT_TAKEN_MAX = 500;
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
  /** What is not taken, with the reason: another person's storage, and what the caller may not read. */
  not_taken: Array<{ written: string; principal: string; reason: string }>;
  /** How many addresses in other people's storage are past the NOT_TAKEN_MAX that `not_taken` names. */
  not_taken_more: number;
  /** Addresses that name no file the node holds. */
  missing: string[];
  /** The owner's aimeat-assets manifest key, when it exists, and whether the record is public. */
  manifest: { key: string; value: unknown; is_public: boolean } | null;
  /** The page bytes the addresses were read from, for the page draft. */
  page: { version: number; html: string } | null;
}

/** A URL component decoded, or null when the text holds a broken escape (then it names no file). */
function decoded(part: string): string | null {
  // eslint-disable-next-line aimeat/no-silent-catch -- a broken escape in a page is text that names no file; the address is left out of the plan, which is the answer
  try { return decodeURIComponent(part); } catch { return null; }
}

const PUB_RE =/(?:https?:\/\/[A-Za-z0-9.-]+(?::\d+)?)?\/v1\/pub\/([^/"'`\s<>?#()\\]+)\/([^"'`\s<>?#()\\]*)/g;
const LEADING_RE = new RegExp(`^${PUB_RE.source}`);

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

/** Characters that end an address in text without ending it for PUB_RE: `…/ship.png,` in a list. */
const AFTER_ADDRESS = /[,;:|&*!$=[\]{}]/;

/**
 * The addresses of a text replaced in one pass, each looked up whole; `count` is how many were. An
 * address with punctuation after it is looked up without it too, at most 8 times, so a page of a
 * hundred thousand addresses takes one reading and not one for each address.
 */
export function replaceAddresses(text: string, to: ReadonlyMap<string, string>): { text: string; count: number } {
  let count = 0;
  const next = text.replace(PUB_RE, written => {
    const found = addressFor(written, to);
    if (found === null) return written;
    count++;
    return found;
  });
  return { text: next, count };
}

function addressFor(written: string, to: ReadonlyMap<string, string>): string | null {
  const whole = to.get(written);
  if (whole !== undefined) return whole;
  for (let i = written.length - 1, tries = 0; i > 0 && tries < 8; i--) {
    if (!AFTER_ADDRESS.test(written[i])) continue;
    tries++;
    const cut = to.get(written.slice(0, i));
    if (cut !== undefined) return cut + written.slice(i);
  }
  return null;
}

/** A text that starts with an address, with that address replaced; any other text as it is. */
export function replaceLeadingAddress(text: string, to: ReadonlyMap<string, string>): string {
  const written = LEADING_RE.exec(text)?.[0];
  const found = written ? addressFor(written, to) : null;
  return written && found !== null ? found + text.slice(written.length) : text;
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

/** One key the app names in one principal's storage, and every way it writes the address. */
interface Named { written: Set<string>; principal: string; key: string }

/**
 * The addresses without the ones a named base covers, whose spellings join the outermost base over
 * them. One walk down the folders of each key, so a page of hundreds of thousands of addresses takes
 * as long as reading them (it compared every address with every base).
 */
function foldIntoBases(named: Named[]): Named[] {
  interface Folder { next: Map<string, Folder>; base?: Named }
  const roots = new Map<string, Folder>();
  const rootOf = (principal: string): Folder => {
    let r = roots.get(principal);
    if (!r) roots.set(principal, r = { next: new Map() });
    return r;
  };
  // The folders of a key: `a/b/` and `a/b/file` are both in a, then b.
  const foldersOf = (key: string): string[] => key.split('/').slice(0, -1);
  for (const e of named) {
    if (!e.key.endsWith('/')) continue;
    let at = rootOf(e.principal);
    for (const s of foldersOf(e.key)) {
      let next = at.next.get(s);
      if (!next) at.next.set(s, next = { next: new Map() });
      at = next;
    }
    at.base = e;
  }
  return named.filter(e => {
    let at: Folder | undefined = roots.get(e.principal);
    for (const s of foldersOf(e.key)) {
      at = at?.next.get(s);
      if (!at) return true;
      if (at.base && at.base !== e) {
        for (const w of e.written) at.base.written.add(w);
        return false;
      }
    }
    return true;
  });
}

/**
 * Read the app's page and manifest and the files they name. `pageOnly` reads the page alone; `reader`
 * is who runs the tool, and what it may not read is left out and named in `not_taken`.
 */
export async function findAdoptSources(
  deps: Deps, app: AppIdentityRow, opts: { pageOnly?: boolean; reader?: AdoptReader } = {},
): Promise<AdoptFound> {
  const { storage, config } = deps;
  const slug = appDisplayName(app.filename);
  const published = await storage.getApp(app.ownerGhii, app.filename);
  const html = published?.data ? Buffer.from(published.data).toString('utf8') : '';
  const manifestKey = manifestKeyOf(app);
  const manifestRec = opts.pageOnly ? null : await storage.getMemory(app.ownerGhii, manifestKey);
  const notTaken: AdoptFound['not_taken'] = [];
  const hidden = manifestRec && opts.reader ? await opts.reader.record(manifestRec) : null;
  if (hidden) notTaken.push({ written: manifestKey, principal: app.ownerGhii, reason: hidden });
  const manifest = manifestRec && !hidden
    ? { key: manifestKey, value: manifestRec.value, is_public: manifestRec.visibility === 'public' } : null;

  const addresses = [
    ...pubAddressesIn(html, config.baseUrl),
    ...(manifest ? stringsIn(manifest.value).flatMap(s => pubAddressesIn(s, config.baseUrl)) : []),
  ];

  // One source per principal and key; a file under a base the app also names is that base's.
  const byId = new Map<string, Named>();
  const others = new Set<string>();
  for (const a of addresses) {
    const principal = storedOwner(a.principal, config.nodeId);
    if (!ownersOwn(app, principal)) {
      if (others.has(a.written)) continue;
      others.add(a.written);
      if (others.size <= NOT_TAKEN_MAX) {
        notTaken.push({ written: a.written, principal, reason: 'This is another person\'s storage. Only the app owner\'s files and the files of the owner\'s own agents move into the app space.' });
      }
      continue;
    }
    const id = `${principal}\n${a.key}`;
    const entry = byId.get(id) ?? { written: new Set<string>(), principal, key: a.key };
    entry.written.add(a.written);
    byId.set(id, entry);
  }

  const sources: AdoptSource[] = [];
  const missing: string[] = [];
  for (const e of foldIntoBases([...byId.values()]).slice(0, SOURCES_MAX)) {
    const base = e.key.endsWith('/');
    const items: AdoptSource['items'] = [];
    let seen = 0;
    let left = 0;
    let why = '';
    let truncated = false;
    const take = async (rows: StorageFileRecord[]): Promise<void> => {
      const got = opts.reader ? await opts.reader.files(rows) : { taken: rows, left: 0, reason: '' };
      for (const r of got.taken) items.push({ key: r.key, size: r.size, mimeType: r.mimeType, visibility: r.visibility });
      seen += rows.length;
      left += got.left;
      why = got.reason || why;
    };
    if (base) {
      let after: string | undefined;
      for (;;) {
        const rows = await storage.listStorageFilesPage(e.principal, { prefix: e.key, limit: PAGE, ...(after ? { after } : {}) });
        const room = SOURCE_FILES_MAX - seen;
        truncated = rows.length > room;
        await take(rows.slice(0, room));
        if (truncated || rows.length < PAGE) break;
        after = rows[rows.length - 1].key;
      }
    } else {
      const meta = await storage.getStorageFileMeta(e.principal, e.key);
      if (meta) await take([meta]);
    }
    if (left > 0) {
      notTaken.push({ written: [...e.written][0], principal: e.principal, reason: `${left} of the ${seen} files here are left out. ${why}` });
    }
    if (items.length === 0) {
      if (left === 0) for (const w of e.written) missing.push(w);
      continue;
    }
    // A key that is no space path (a character the space does not take) gets a cleaned name; a base
    // that was the app's own top folder goes to `content/`, never to the whole space.
    const cleaned = cleanPath(targetFolderFor(e.key, slug));
    let safeTarget = cleaned === '' || cleaned === '/' ? 'content/' : cleaned;
    // Two sources never share a folder: the later one goes under its principal's name.
    if (sources.some(s => overlaps(s.target, safeTarget))) safeTarget = `${cleanPath(e.principal.split(/[#@]/)[0] || 'source')}/${safeTarget}`;
    sources.push({
      written: [...e.written], principal: e.principal, prefix: e.key, base,
      target: safeTarget, files: items.length, bytes: items.reduce((n, i) => n + i.size, 0),
      // A file left out counts too: the part is for the builders while its folder holds one, copied or not.
      not_public: items.filter(i => i.visibility !== 'public').length + left, truncated, items,
    });
  }
  return { sources, not_taken: notTaken, not_taken_more: Math.max(0, others.size - NOT_TAKEN_MAX), missing, manifest, page: published ? { version: published.versionNumber, html } : null };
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
