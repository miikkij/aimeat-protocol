/**
 * @file src/services/node/published-release.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The newest AIMEAT on the package registry: its version, its release date and its change
 *   log. Read by the node other nodes ask (aimeat.io, for GET /v1/releases/latest) and by a node
 *   behind a package mirror. Every other node asks that node instead (update-check.ts).
 *
 *   FOUR READS, none of which says anything about this node:
 *     1. `<registry>/aimeat/latest`, a few kB: the newest version.
 *     2. The release date: npm's search endpoint answers it in a few hundred bytes. Its index can lag
 *        a fresh publish, and then the full package document is read once instead (1.5 MB in
 *        September 2026, 136 versions) for its `time` map.
 *     3. `<files>/aimeat@<version>/dist/public/changelog.json`, that version's own change log, about
 *        140 kB, read only when somebody asks for it. jsDelivr refuses this package (it holds more
 *        files than jsDelivr serves), so the default is unpkg.
 *     4. `<registry>/aimeat`, the full package document: every version there is, read only by the node
 *        that counts the others' reports (known-releases.ts).
 *
 *   A STRANGER'S REQUEST CANNOT REPEAT THEM. GET /v1/releases/latest needs no sign-in, so the version
 *   is kept for an hour, a version's change log and the list of versions until the newest version
 *   changes, a failure for thirty minutes, and calls side by side share one read.
 * @structure SEMVER_RE · askJson(url, maxBytes, body?) · getJson(url, maxBytes) · PublishedRelease · publishedRelease(source, opts) ·
 *   publishedVersions(source, newest) · publishedChangelog(source, version) · asChangelog(v)
 * @usage const { release, error } = await publishedRelease(config.updateCheckSource);
 * @version-history
 *   v1.1.0 — 2026-12-30 — publishedVersions(): the versions on the registry, for the counts; askJson() gives
 *     the answer's status too (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial: the registry reads moved here from update-check.ts, with a cache of
 *     their own, because a node now serves them to other nodes.
 */
import { safeFetch } from '../../utils/url-validator.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';
import type { ChangelogEntry } from '../portfolio/body-live.js';
import { asReleaseDate } from './internal/update-prompt.js';

const PACKAGE = 'aimeat';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_FILES = 'https://unpkg.com';
/** A semantic version as npm publishes one: three numbers, an optional pre-release, no build part needed. */
export const SEMVER_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.-]{1,40})?$/;
const OK_TTL_MS = 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 8000;

export interface PublishedRelease {
  version: string;
  /** ISO time the version was published, or null when that could not be read. */
  releasedAt: string | null;
  /** The Node.js major version it needs (`engines.node`), or null when it names none. */
  nodeMajor: number | null;
}

export interface PublishedAnswer {
  release: PublishedRelease | null;
  /** Why there is no release, in one sentence; null when there is one. */
  error: string | null;
  /** When the registry was asked, in ms. */
  at: number;
}

interface Kept<T> { key: string; at: number; ok: boolean; value: T }

// process-local: each process keeps its own copy of a public answer; nothing depends on them agreeing.
let release: Kept<PublishedAnswer> | null = null;
// process-local: each process shares one read of its own.
let releaseInflight: { key: string; read: Promise<PublishedAnswer> } | null = null;
// process-local: each process keeps its own copy of a public answer.
let changelog: Kept<ChangelogEntry[] | null> | null = null;
// process-local: each process shares one read of its own.
let changelogInflight: { key: string; read: Promise<ChangelogEntry[] | null> } | null = null;
// process-local: each process keeps its own copy of a public answer. `source`: the registry it came from.
let versions: (Kept<string[]> & { source: string }) | null = null;

const base = (url: string): string => url.replace(/\/+$/, '');
const isFresh = (kept: Kept<unknown> | null, key: string, okTtl: number): boolean =>
  !!kept && kept.key === key && Date.now() - kept.at < (kept.ok ? okTtl : FAIL_TTL_MS);

/** GET a URL as JSON with a size cap, or POST `body` to it. `doc` is null on a non-200 or a body past the cap; throws on no connection. */
export async function askJson<T>(url: string, maxBytes: number, body?: unknown): Promise<{ status: number; doc: T | null }> {
  const resp = await safeFetch(url, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // The version check names no node, so it is never signed with this node's key (utils/web-bot-auth.ts).
    unsigned: true,
  });
  if (!resp.ok) {
    // The status is the answer; a body that fails to close changes nothing about it.
    await resp.body?.cancel().catch((err: unknown) => logger.debug('node-update-check: cancel after a refusal failed', { error: String(err) }));
    return { status: resp.status, doc: null };
  }
  const buf = await readBodyCapped(resp, maxBytes);
  return { status: resp.status, doc: buf ? JSON.parse(buf.toString('utf-8')) as T : null };
}

/** askJson for a caller that needs only the document. */
export const getJson = async <T>(url: string, maxBytes: number): Promise<T | null> => (await askJson<T>(url, maxBytes)).doc;

const majorOf = (range: unknown): number | null =>
  (typeof range === 'string' ? Number(/^\s*(?:>=|\^|~)?\s*(\d{1,2})(?:\.|\s|$)/.exec(range)?.[1]) || null : null);

async function releaseDate(registry: string, version: string): Promise<string | null> {
  try {
    const found = await getJson<{ objects?: Array<{ package?: { name?: string; version?: string; date?: string } }> }>(
      `${registry}/-/v1/search?text=${PACKAGE}&size=5`, 256 * 1024);
    const hit = found?.objects?.find(o => o.package?.name === PACKAGE && o.package?.version === version);
    const date = asReleaseDate(hit?.package?.date);
    if (date) return date;
  } catch (err) {
    logger.debug('node-update-check: the search endpoint did not answer; reading the package document', { error: String(err) });
  }
  const doc = await getJson<{ time?: Record<string, string> }>(`${registry}/${PACKAGE}`, 16 * 1024 * 1024);
  return asReleaseDate(doc?.time?.[version]);
}

async function readRelease(source: string): Promise<PublishedAnswer> {
  const registry = base(source || DEFAULT_REGISTRY);
  const at = Date.now();
  try {
    const doc = await getJson<{ version?: string; engines?: { node?: unknown } }>(`${registry}/${PACKAGE}/latest`, 512 * 1024);
    const version = typeof doc?.version === 'string' ? doc.version : null;
    if (!version) return { at, release: null, error: 'The package registry did not name a latest version.' };
    // The version goes into shell commands the operator's AI runs (internal/update-prompt.ts) and into
    // registry URLs, so anything but a plain semantic version is refused (secaudit 2026-10, PKG-11).
    if (!SEMVER_RE.test(version)) {
      return { at, release: null, error: 'The package registry named a latest version that is not a semantic version, so it is not offered.' };
    }
    // The date is an extra: when it fails the version answer stands.
    const releasedAt = await releaseDate(registry, version).catch((err: unknown) => {
      logger.warn('node-update-check: release date unavailable', { error: String(err) });
      return null;
    });
    return { at, release: { version, releasedAt, nodeMajor: majorOf(doc?.engines?.node) }, error: null };
  } catch (err) {
    logger.warn('node-update-check: the registry read failed', { error: String(err) });
    return { at, release: null, error: `The version check could not reach ${registry}.` };
  }
}

/** The newest version on the registry `source` names (empty: npm). Kept for an hour unless `refresh`. */
export async function publishedRelease(source: string, opts: { refresh?: boolean } = {}): Promise<PublishedAnswer> {
  if (!opts.refresh && isFresh(release, source, OK_TTL_MS)) return release!.value;
  if (releaseInflight?.key !== source) {
    const read = readRelease(source).then((value) => {
      release = { key: source, at: value.at, ok: !value.error, value };
      return value;
    }).finally(() => { if (releaseInflight?.read === read) releaseInflight = null; });
    releaseInflight = { key: source, read };
  }
  return releaseInflight.read;
}

/**
 * Every version on the registry `source` names, read again when the newest one is another. A failed read, or
 * an unknown newest version (null), gives the list that was read before, empty when there is none. Its one
 * caller is the writer of the counts, which runs once at a time, so no two reads run side by side.
 */
export async function publishedVersions(source: string, newest: string | null): Promise<string[]> {
  const before = versions?.source === source ? versions.value : [];
  const key = `${source}|${newest}`;
  if (!newest || isFresh(versions, key, Infinity)) return before;
  const doc = await getJson<{ versions?: object; time?: object }>(`${base(source || DEFAULT_REGISTRY)}/${PACKAGE}`, 16 * 1024 * 1024)
    .catch((err: unknown) => {
      logger.warn('node-update-check: the list of versions is unavailable', { error: String(err) });
      return null;
    });
  // `time` names the versions that were taken back too, and two dates of the package itself.
  const read = Object.keys({ ...doc?.time, ...doc?.versions }).filter(v => SEMVER_RE.test(v));
  versions = { source, key, at: Date.now(), ok: read.length > 0, value: read.length > 0 ? read : before };
  return versions.value;
}

const LANGUAGE_RE = /^[a-z]{2}(-[A-Z]{2})?$/;
const textOf = (v: unknown, max: number): Record<string, string> | null => {
  if (typeof v === 'string') return { en: v.slice(0, max) };
  if (!v || typeof v !== 'object') return null;
  const out = Object.entries(v).filter(([lang, s]) => LANGUAGE_RE.test(lang) && typeof s === 'string').map(([lang, s]) => [lang, (s as string).slice(0, max)]);
  return out.length ? Object.fromEntries(out) as Record<string, string> : null;
};

/** A change log another server sent, with the fields and lengths a change log has and nothing else. */
export function asChangelog(v: unknown): ChangelogEntry[] | null {
  if (!Array.isArray(v)) return null;
  const out: ChangelogEntry[] = [];
  for (const e of v as Array<Record<string, unknown> | null>) {
    const title = textOf(e?.title, 400);
    if (!title || typeof e?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(e.date)) continue;
    const body = textOf(e.body, 4000);
    out.push({ date: e.date.slice(0, 10), ...(typeof e.kind === 'string' && /^[a-z]{1,20}$/.test(e.kind) ? { kind: e.kind } : {}), title, ...(typeof e.version === 'string' && SEMVER_RE.test(e.version) ? { version: e.version } : {}), ...(body ? { body } : {}) });
  }
  return out;
}

/** The change log a published version carries, or null when it could not be read. A version's log never changes. */
export async function publishedChangelog(source: string, version: string): Promise<ChangelogEntry[] | null> {
  const key = `${source}|${version}`;
  if (isFresh(changelog, key, Infinity)) return changelog!.value;
  if (changelogInflight?.key !== key) {
    const read = getJson<{ entries?: unknown }>(`${base(source || DEFAULT_FILES)}/${PACKAGE}@${version}/dist/public/changelog.json`, 4 * 1024 * 1024)
      .catch((err: unknown) => {
        logger.warn('node-update-check: the newer change log is unavailable', { error: String(err) });
        return null;
      })
      .then((log) => {
        const value = asChangelog(log?.entries);
        changelog = { key, at: Date.now(), ok: value !== null, value };
        return value;
      })
      .finally(() => { if (changelogInflight?.read === read) changelogInflight = null; });
    changelogInflight = { key, read };
  }
  return changelogInflight.read;
}
