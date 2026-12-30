/**
 * @file src/services/node/install-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an installed AIMEAT tells the node it asks for a new version, how that node reads
 *   it, and what it recommends back. Both sides are here, so the list of fields is one list.
 *
 *   EVERY FIELD THERE IS. How the node is set up: its version (reportedVersion), mode, type, security
 *   profile, storage, federation role, installation method, operating system and Node.js major version.
 *   Once a day also `first`, and `updated_from` when the version is another one than at the last report.
 *   With level `usage`, once a day also: size classes of the accounts and agents, which optional features are on,
 *   and which of AIMEAT's own tools were called and which of them failed (size classes).
 *
 *   WHAT IS NEVER IN IT: a name, an address, a node id, an installation id, a key, a setting's text, the
 *   name of an app, an extension or a tool somebody made, and any content. A tool's name is sent only
 *   when it is in AIMEAT's own catalogue, and the receiver checks the same again.
 *
 *   NO ID, AND STILL COUNTED ONCE. The node itself says that this is its first report of the day, the
 *   week, the month or ever (`first`), so the receiver adds to a count and stores nothing about one node.
 * @structure InstallReport · sizeClass(n) · reportedVersion(version) · basicReport(config, install) · parseReport(body) · recommendationFor(config, report, release)
 * @usage const report = parseReport(req.body); if (!report) refuse();
 * @version-history
 *   v1.0.1 — 2026-12-30 — reportedVersion(): a build's own version text is not sent (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29; node 5.0.0).
 */
import type { AimeatConfig } from '../../config.js';
import type { ReleaseAdvice } from '../../config/update-check.js';
import { NODE_MODES } from '../../config/node-mode.js';
import { getAimeatToolDefinition } from '../../tool-catalog/definitions.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { compareVersions } from './compare-versions.js';
import { SEMVER_RE, type PublishedRelease } from './published-release.js';

/** The part of a report that says how the node is set up; each value is one of a fixed list, else `other`. */
export const SETUP_FIELDS = {
  mode: NODE_MODES as readonly string[],
  type: ['full', 'relay', 'mirror', 'personal'],
  profile: ['local', 'public'],
  storage: ['memory', 'sqlite', 'postgres-kysely'],
  federation: ['operator', 'contributor', 'standalone'],
  install: ['npm', 'npx', 'source', 'docker', 'desktop', 'unknown'],
  os: ['windows', 'macos', 'linux'],
} as const satisfies Record<string, readonly string[]>;
export type SetupField = keyof typeof SETUP_FIELDS;

const SIZES = ['0', '1', '2-9', '10-99', '100-999', '1000+'] as const;
export type Size = typeof SIZES[number];
export const FIRST = ['day', 'week', 'month', 'ever'] as const;
export type First = typeof FIRST[number];

/** Optional parts of a node an operator switches on or sets up. */
export const FEATURES: Record<string, (c: AimeatConfig) => boolean> = {
  mail: c => !!c.smtpHost,
  sso: c => c.ssoEnabled,
  push: c => c.pushEnabled,
  commerce: c => c.commerceEnabled,
  extensions: c => c.extensionsEnabled,
  packages: c => c.packagesEnabled,
  personal_nodes: c => c.personalNodesEnabled,
  open_registration: c => c.registrationMode === 'open',
  anonymous: c => c.anonymousMode,
};

export interface InstallUse {
  accounts: Size;
  agents: Size;
  features: string[];
  /** AIMEAT's own tools by how many calls each got since the last report. */
  tools: Record<string, Size>;
  /** The tools whose calls failed, by how many failed. */
  failed: Record<string, Size>;
}

export type InstallReport = { version: string; node_js: number | null } & Record<SetupField, string> & {
  /** Which periods this is the node's first report of. Absent: it is not to be counted. */
  first?: First[];
  /** The version the node ran at its last report, when it was another one. */
  updated_from?: string;
  use?: InstallUse;
};

export function sizeClass(n: number): Size {
  return n <= 0 ? '0' : n === 1 ? '1' : n < 10 ? '2-9' : n < 100 ? '10-99' : n < 1000 ? '100-999' : '1000+';
}

/** True for a tool of AIMEAT's own catalogue. An app's or an extension's tool is somebody's own name. */
export const isOwnTool = (name: string): boolean => getAimeatToolDefinition(name) !== undefined;

const OS: Partial<Record<NodeJS.Platform, string>> = { win32: 'windows', darwin: 'macos', linux: 'linux' };

/**
 * A version as a report says it: the three numbers, and `-pre` when a pre-release part follows them. Whoever
 * builds a version of their own writes that part and the `+build` part, and either can hold their name.
 */
export function reportedVersion(version: string): string {
  const m = /^(\d{1,6}\.\d{1,6}\.\d{1,6})(?!\d)(-)?/.exec(version);
  return m ? `${m[1]}${m[2] ? '-pre' : ''}` : '0.0.0';
}

/**
 * How this node is set up. Level `basic` sends this with every check, and in the day's first report
 * `first` and `updated_from` with it (install-report-daily.ts).
 */
export function basicReport(config: AimeatConfig, install: string): InstallReport {
  return {
    version: reportedVersion(getSoftwareVersion()),
    node_js: Number(process.versions.node.split('.')[0]) || null,
    mode: config.nodeMode, type: config.nodeType, profile: config.securityProfile, storage: config.storageProvider,
    federation: config.federationRole, install, os: OS[process.platform] ?? 'other',
  };
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => list.find(x => x === v) ?? null;

function sizes(v: unknown): Record<string, Size> {
  const out: Record<string, Size> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [name, size] of Object.entries(v)) {
    const s = oneOf(SIZES, size);
    if (s && isOwnTool(name)) out[name] = s;
  }
  return out;
}

const strings = (v: unknown, keep: (s: string) => boolean, max: number): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && keep(s)))].slice(0, max) : [];

/**
 * A report as another node sent it, with only the values this node knows, or null when it names no
 * version. A value a newer node added reads as `other`, so an older receiver goes on answering.
 */
export function parseReport(body: unknown): InstallReport | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.version !== 'string' || !SEMVER_RE.test(b.version)) return null;
  const major = typeof b.node_js === 'number' && Number.isInteger(b.node_js) && b.node_js > 0 && b.node_js < 100 ? b.node_js : null;
  const setup = Object.fromEntries(Object.entries(SETUP_FIELDS).map(([f, list]) => [f, oneOf<string>(list, b[f]) ?? 'other'])) as Record<SetupField, string>;
  const report: InstallReport = { version: b.version, node_js: major, ...setup };
  const first = FIRST.filter(f => Array.isArray(b.first) && b.first.includes(f));
  if (first.length) report.first = first;
  if (typeof b.updated_from === 'string' && SEMVER_RE.test(b.updated_from)) report.updated_from = b.updated_from;
  if (b.use && typeof b.use === 'object') {
    const u = b.use as Record<string, unknown>;
    report.use = {
      accounts: oneOf(SIZES, u.accounts) ?? '0', agents: oneOf(SIZES, u.agents) ?? '0',
      features: strings(u.features, s => Object.hasOwn(FEATURES, s), Object.keys(FEATURES).length),
      tools: sizes(u.tools), failed: sizes(u.failed),
    };
  }
  return report;
}

export interface Recommendation {
  action: 'none' | 'update';
  /** The version to update to; null with `none`. */
  version: string | null;
  /** The Node.js major version that version needs, when the asking machine has an older one. */
  needs_node_js: number | null;
  /** What the operator of the answering node says to a node like this one, by language. */
  notes: Array<ReleaseAdvice['text']>;
}

/** What this node recommends to the node that sent `report`. */
export function recommendationFor(
  config: Pick<AimeatConfig, 'releaseAdvice'>, report: InstallReport, release: PublishedRelease | null,
): Recommendation {
  const behind = !!release && compareVersions(report.version, release.version) < 0;
  const need = behind ? release.nodeMajor : null;
  return {
    action: behind ? 'update' : 'none',
    version: behind ? release.version : null,
    needs_node_js: need && report.node_js && report.node_js < need ? need : null,
    notes: config.releaseAdvice
      .filter(a => compareVersions(report.version, a.below) < 0 && (!a.modes || a.modes.includes(report.mode)))
      .map(a => a.text),
  };
}
