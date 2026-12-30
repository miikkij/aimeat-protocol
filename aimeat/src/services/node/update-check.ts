/**
 * @file src/services/node/update-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a newer AIMEAT published than the one this node runs, when was it released, and what
 *   is new in it. ONE IMPLEMENTATION, called by GET /v1/admin/node-update (the operator's header
 *   notice and its dialog), by the aimeat_admin_node_update MCP tool, by the daily round
 *   (server-bootstrap/update-check-round.ts) and by GET /v1/releases/latest.
 *
 *   WHO IS ASKED. aimeat.io (AIMEAT_UPDATE_CHECK_NODE), with GET /v1/releases/latest. It answers two
 *   versions: the newest published one, which this node compares its own with, and the one aimeat.io
 *   itself runs. Its answer has the release date, and the change log when a newer version exists, so a
 *   node needs no other address.
 *
 *   WHAT IS TOLD. The check says which AIMEAT runs here, so the answer can recommend something to a node
 *   like this one: POST /v1/releases/check with a report (install-report.ts, every field there is). With
 *   node.update_check_report off it is a plain GET that tells nothing. When the report is refused because
 *   its address has sent too many (429), the same check asks with that GET, so a server that shares its
 *   address with many others still learns of a new version.
 *
 *   WHO ASKS THE PACKAGE REGISTRY (published-release.ts): the node the others ask, which knows itself
 *   by its own address; a node behind a package mirror (AIMEAT_UPDATE_CHECK_SOURCE); and a node whose
 *   AIMEAT_UPDATE_CHECK_NODE is empty.
 *
 *   WHEN. When the node starts and once a day after that. An operator's page reads the kept answer; a
 *   failed check is asked again after thirty minutes when a page wants it, and "check again" asks now.
 *
 *   WHAT IS NEW is the newer change log minus the entries this node's own change log already has,
 *   matched on date and title. The change log is written per feature rather than per version (the
 *   `version` field is optional and mostly absent), so a diff is the only reading that is right for
 *   a node one version behind and for one ten versions behind alike.
 *
 *   THE INSTALL GUESS reads the package's own path: `resources/server` is the desktop app's bundle,
 *   `_npx` is npx's cache, `node_modules` is an npm install, a `.git` beside the package is a clone,
 *   and `/.dockerenv` is a container. The prompt names it as a guess for the AI to confirm.
 * @structure getNodeUpdateStatus(config, opts) · latestReleaseView(config, opts) · asksRegistry(config) · tellsWhom(config) · detectInstall() · whatsNew() · NodeUpdateStatus
 * @usage const status = await getNodeUpdateStatus(config, { refresh: false });
 * @version-history
 *   v2.0.1 — 2026-12-30 — A report refused with 429 is followed by the plain request, and nobody is told
 *     while an address the start set aside is in force (security review portion 97).
 *   v2.0.0 — 2026-12-29 — The check asks aimeat.io, at start and once a day, and gives the version
 *     aimeat.io runs (sourceRunning). The registry reads moved to published-release.ts (node 5.0.0).
 *   v1.1.1 — 2026-12-24 — The release date is taken only when it is a date (asReleaseDate); otherwise the
 *     status and the prompt have none (security review, item 49.6).
 *   v1.1.0 — 2026-10-05 — The registry's latest version must be a semantic version (SEMVER_RE); it
 *     goes into the shell commands of the update prompt (secaudit 2026-10, PKG-11).
 *   v1.0.0 — 2026-09-30 — Initial.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AimeatConfig } from '../../config.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { logger } from '../../utils/logger.js';
import { compareVersions } from './compare-versions.js';
import { readChangelog, type ChangelogEntry } from '../portfolio/body-live.js';
import { releaseAdviceProblem } from '../../config/update-check.js';
import { asReleaseDate, buildNodeUpdatePrompt, type InstallMethod } from './internal/update-prompt.js';
import { asChangelog, askJson, getJson, publishedChangelog, publishedRelease, SEMVER_RE } from './published-release.js';
import { basicReport, recommendationFor, type InstallReport, type Recommendation } from './install-report.js';
import { runningBuild } from '../../utils/build-stamp.js';

const PACKAGE = 'aimeat';
/** A day and an hour: the daily round renews the answer, so a page that opens in between asks nobody. */
const OK_TTL_MS = 25 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
/** At most this many new entries: a node years behind would otherwise get the whole history. */
const WHATS_NEW_MAX = 40;

/** The config path the operator switches the check off with. The dialog links to it. */
export const UPDATE_CHECK_SETTING = 'node.update_check';

export interface NodeUpdateStatus {
  /** False when the operator switched the check off: nothing was asked and nothing is shown. */
  enabled: boolean;
  current: string;
  /** The newest published version. */
  latest: string | null;
  /** The address that was asked: a node such as https://aimeat.io, or a package registry. */
  source: string | null;
  /** The version the node that was asked runs itself; null when a package registry was asked. */
  sourceRunning: string | null;
  /** What the node that was asked recommends to a node like this one; null when it recommends nothing. */
  recommended: Pick<Recommendation, 'needs_node_js' | 'notes'> | null;
  updateAvailable: boolean;
  /** ISO time the newer version was published, or null when that could not be read. */
  releasedAt: string | null;
  /** Change-log entries the newer version has and this node does not. Null when it could not be read. */
  whatsNew: ChangelogEntry[] | null;
  checkedAt: string | null;
  /** Why the check could not answer, in one sentence; null when it answered. */
  error: string | null;
  install: { method: InstallMethod; packageDir: string | null; workingDir: string };
  /** The copy-prompt for Claude Code or Codex; present only when an update is available. */
  prompt: string | null;
  setting: typeof UPDATE_CHECK_SETTING;
}

interface Checked {
  source: string;
  at: number;
  latest: string | null;
  sourceRunning: string | null;
  recommended: NodeUpdateStatus['recommended'];
  releasedAt: string | null;
  remoteLog: ChangelogEntry[] | null;
  error: string | null;
}

// process-local: each process keeps its own copy of a public answer.
let cached: Checked | null = null;
let inflight: { key: string; read: Promise<Checked> } | null = null;

const here = dirname(fileURLToPath(import.meta.url));

/** The directory holding the running package's package.json: aimeat/ in a clone, the package root once installed. */
function packageDir(): string | null {
  for (const p of [join(here, '..', '..', '..'), join(here, '..', '..', '..', '..')]) {
    const pj = join(p, 'package.json');
    if (!existsSync(pj)) continue;
    try {
      if ((JSON.parse(readFileSync(pj, 'utf-8')) as { name?: string }).name === PACKAGE) return p;
    // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable package.json is the next candidate's turn
    } catch { /* next candidate */ }
  }
  return null;
}

export function detectInstall(): NodeUpdateStatus['install'] {
  const dir = packageDir();
  const path = (dir ?? here).replace(/\\/g, '/');
  let method: InstallMethod = 'unknown';
  if (/\/resources\/server(\/|$)/.test(path)) method = 'desktop';
  else if (existsSync('/.dockerenv')) method = 'docker';
  else if (path.includes('/_npx/')) method = 'npx';
  else if (path.includes('/node_modules/')) method = 'npm';
  else if (dir && existsSync(join(dir, '..', '.git'))) method = 'source';
  return { method, packageDir: dir, workingDir: process.cwd() };
}

const trimmed = (url: string): string => url.trim().replace(/\/+$/, '');

/** True when this node reads the package registry itself; see WHO ASKS THE PACKAGE REGISTRY above. */
export function asksRegistry(config: Pick<AimeatConfig, 'updateCheckSource' | 'updateCheckNode' | 'baseUrl'>): boolean {
  if (config.updateCheckSource || !config.updateCheckNode) return true;
  // An address that does not parse is nobody's own; the check then names it as unreachable.
  return URL.canParse(config.updateCheckNode) && URL.canParse(config.baseUrl)
    && new URL(config.updateCheckNode).host === new URL(config.baseUrl).host;
}

/**
 * The node that is told which AIMEAT runs here, or null: a package registry, the setting off, a test node, or
 * a node asked only because the start set aside the address or the switch the operator wrote.
 */
export const tellsWhom = (config: AimeatConfig): string | null =>
  (config.updateCheck && config.updateCheckReport !== 'off' && !config.updateCheckSettingRefused && !config.testMode && !asksRegistry(config)
    ? trimmed(config.updateCheckNode) : null);

type Source = { registry: true; at: string } | { registry: false; at: string };
const sourceOf = (config: AimeatConfig): Source => asksRegistry(config)
  ? { registry: true, at: config.updateCheckSource }
  : { registry: false, at: trimmed(config.updateCheckNode) };

interface Answer {
  release: { version: string; releasedAt: string | null } | null;
  running: string | null;
  recommended: NodeUpdateStatus['recommended'];
  error: string | null;
}

/** The recommendation in the form it must have: a version number and short plain texts. */
function asRecommended(v: unknown): NodeUpdateStatus['recommended'] {
  const r = v as { needs_node_js?: unknown; notes?: unknown } | undefined;
  const need = typeof r?.needs_node_js === 'number' && Number.isInteger(r.needs_node_js) && r.needs_node_js < 100 ? r.needs_node_js : null;
  const notes = releaseAdviceProblem(Array.isArray(r?.notes) ? r.notes.map(text => ({ below: '1.0.0', text })) : null) === null
    ? r!.notes as Recommendation['notes'] : [];
  return need || notes.length ? { needs_node_js: need, notes } : null;
}

interface NodeAnswer { data?: { published?: { version?: unknown; released_at?: unknown } | null; running?: { version?: unknown }; recommended?: unknown } }
const ANSWER_MAX = 64 * 1024;

/**
 * Ask the node that tells the others. Its words are taken only in the form they must have. `onRefused` is
 * called when the report was refused because its address has sent too many; the version is then asked without it.
 */
async function askNode(node: string, report: InstallReport | null, onRefused?: () => void): Promise<Answer> {
  const none = { release: null, running: null, recommended: null };
  try {
    const answer = report ? await askJson<NodeAnswer>(`${node}/v1/releases/check`, ANSWER_MAX, report) : null;
    const refused = answer?.status === 429;
    if (refused) onRefused?.();
    const doc = answer && !refused ? answer.doc : await getJson<NodeAnswer>(`${node}/v1/releases/latest`, ANSWER_MAX);
    const said = doc?.data;
    const running = typeof said?.running?.version === 'string' && SEMVER_RE.test(said.running.version) ? said.running.version : null;
    const version = said?.published?.version;
    if (typeof version !== 'string') return { ...none, running, error: `${node} did not name a published version.` };
    // The version goes into shell commands the operator's AI runs (internal/update-prompt.ts).
    if (!SEMVER_RE.test(version)) return { ...none, running, error: `${node} named a version that is not a semantic version, so it is not offered.` };
    return { release: { version, releasedAt: asReleaseDate(said?.published?.released_at) }, running, recommended: asRecommended(said?.recommended), error: null };
  } catch (err) {
    logger.warn('node-update-check: the version check failed', { node, error: String(err) });
    return { ...none, error: `The version check could not reach ${node}.` };
  }
}

async function nodeChangelog(node: string, version: string): Promise<ChangelogEntry[] | null> {
  try {
    const doc = await getJson<{ data?: { published?: { version?: unknown } | null; changelog?: unknown } }>(
      `${node}/v1/releases/latest?include=changelog`, 4 * 1024 * 1024);
    return doc?.data?.published?.version === version ? asChangelog(doc.data.changelog) : null;
  } catch (err) {
    logger.warn('node-update-check: the newer change log is unavailable', { node, error: String(err) });
    return null;
  }
}

async function check(source: Source, key: string, refresh: boolean, report: InstallReport | null, onRefused?: () => void): Promise<Checked> {
  const at = Date.now();
  const said: Answer = source.registry
    ? { running: null, recommended: null, ...await publishedRelease(source.at, { refresh }) }
    : await askNode(source.at, report, onRefused);
  const latest = said.release?.version ?? null;
  const newer = !!latest && compareVersions(getSoftwareVersion(), latest) < 0;
  // The change log is an extra: when it fails the version answer stands.
  const remoteLog = !newer ? null
    : source.registry ? await publishedChangelog(source.at, latest) : await nodeChangelog(source.at, latest);
  return { source: key, at, latest, sourceRunning: said.running, recommended: said.recommended, releasedAt: said.release?.releasedAt ?? null, remoteLog, error: said.error };
}

const keyOf = (s: Source): string => `${s.registry ? 'registry' : 'node'}|${s.at}`;

export interface LatestReleaseView {
  /** Only in the answer to a report. */
  recommended?: Recommendation;
  published: { version: string; released_at: string | null } | null;
  running: { version: string; commit: string | null };
  checked_at: string | null;
  changelog?: ChangelogEntry[] | null;
}

/**
 * What GET /v1/releases/latest answers: the newest published version this node knows, and the version
 * it runs. Only a node that reads the package registry itself asks it here, at most once an hour; any
 * other node gives what its last check learned, so a stranger's request sends nothing out.
 */
export async function latestReleaseView(config: AimeatConfig, opts: { changelog?: boolean; report?: InstallReport } = {}): Promise<LatestReleaseView> {
  const view: LatestReleaseView = {
    published: null, running: { version: getSoftwareVersion(), commit: runningBuild().commit ?? null }, checked_at: null,
    ...(opts.changelog ? { changelog: null } : {}),
    ...(opts.report ? { recommended: recommendationFor(config, opts.report, null) } : {}),
  };
  if (!config.updateCheck) return view;
  const source = sourceOf(config);
  if (source.registry) {
    const { release, at } = await publishedRelease(source.at);
    view.checked_at = new Date(at).toISOString();
    if (!release) return view;
    view.published = { version: release.version, released_at: release.releasedAt };
    if (opts.report) view.recommended = recommendationFor(config, opts.report, release);
    if (opts.changelog) view.changelog = await publishedChangelog(source.at, release.version);
    return view;
  }
  if (cached?.source !== keyOf(source)) return view;
  view.checked_at = new Date(cached.at).toISOString();
  if (cached.latest) {
    view.published = { version: cached.latest, released_at: cached.releasedAt };
    if (opts.report) view.recommended = recommendationFor(config, opts.report, { version: cached.latest, releasedAt: cached.releasedAt, nodeMajor: null });
  }
  if (opts.changelog) view.changelog = cached.remoteLog;
  return view;
}

const entryKey = (e: ChangelogEntry): string => `${e.date}|${JSON.stringify(e.title)}`;

/** The newer change log's entries this node's own change log does not have, newest first. */
export function whatsNew(remote: ChangelogEntry[], local: ChangelogEntry[]): ChangelogEntry[] {
  // Read the same way as the remote one, so an entry whose title is a plain string still matches.
  const have = new Set((asChangelog(local) ?? []).map(entryKey));
  return remote.filter(e => e && typeof e.date === 'string' && !have.has(entryKey(e))).slice(0, WHATS_NEW_MAX);
}

/** `report`: the day's own report, sent with this check; `onRefused` is called when it was not taken (askNode). */
export async function getNodeUpdateStatus(
  config: AimeatConfig, opts: { refresh?: boolean; report?: InstallReport; onRefused?: () => void } = {},
): Promise<NodeUpdateStatus> {
  const current = getSoftwareVersion();
  const install = detectInstall();
  const base: NodeUpdateStatus = {
    enabled: config.updateCheck, current, latest: null, source: null, sourceRunning: null, recommended: null, updateAvailable: false, releasedAt: null,
    whatsNew: null, checkedAt: null, error: null, install, prompt: null, setting: UPDATE_CHECK_SETTING,
  };
  if (!config.updateCheck) return base;

  const source = sourceOf(config);
  const key = keyOf(source);
  const fresh = cached && cached.source === key
    && Date.now() - cached.at < (cached.error ? FAIL_TTL_MS : OK_TTL_MS);
  if (!fresh || opts.refresh) {
    // A daily report is a request of its own: joining one that is on its way would lose it.
    if (inflight?.key !== key || opts.report) {
      const report = tellsWhom(config) ? opts.report ?? basicReport(config, install.method) : null;
      const read = check(source, key, !!opts.refresh, report, opts.onRefused).finally(() => { if (inflight?.read === read) inflight = null; });
      inflight = { key, read };
    }
    cached = await inflight.read;
  }
  const c = cached!;
  const updateAvailable = !!c.latest && /^\d+\.\d+\.\d+/.test(current) && compareVersions(current, c.latest) < 0;
  return {
    ...base,
    latest: c.latest,
    source: source.at || 'https://registry.npmjs.org',
    sourceRunning: c.sourceRunning,
    recommended: c.recommended,
    updateAvailable,
    releasedAt: updateAvailable ? c.releasedAt : null,
    whatsNew: updateAvailable && c.remoteLog ? whatsNew(c.remoteLog, readChangelog()) : null,
    checkedAt: new Date(c.at).toISOString(),
    error: c.error,
    prompt: updateAvailable && c.latest ? buildNodeUpdatePrompt({
      current, latest: c.latest, releasedAt: c.releasedAt, baseUrl: config.baseUrl, install,
      storage: config.storageProvider, sqlitePath: config.sqlitePath,
    }) : null,
  };
}
