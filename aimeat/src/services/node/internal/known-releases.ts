/**
 * @file src/services/node/internal/known-releases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which versions the node that counts the others' reports names in its counts
 *   (install-tally.ts). Anybody can send a report with any version in it, and a day holds a limited number
 *   of names, so a version is named only when it is a release this node knows: one on the package registry,
 *   one its own change log names, or the version it runs itself. Every other version is `other`.
 *
 *   NO REQUEST PER REPORT. The registry's newest version is kept for an hour and its list of versions until
 *   the newest one changes (published-release.ts), so a new release is known within the hour.
 *
 *   ONLY FROM 5.0.0. No earlier version sends a report, so an earlier version in one is not a server's own.
 * @structure releaseNames(config)
 * @usage const nameOf = await releaseNames(config); nameOf('5.0.0');   // '5.0.0', or 'other'
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 97).
 */
import type { AimeatConfig } from '../../../config.js';
import { getSoftwareVersion, versionAtLeast } from '../../../utils/version.js';
import { readChangelog } from '../../portfolio/body-live.js';
import { publishedRelease, publishedVersions } from '../published-release.js';

/** The first version that sends a report. */
const REPORTS_SINCE = '5.0.0';

const numbersOf = (version: string): string => version.replace(/-.*$/, '');

/**
 * What a report's version is called in the counts: the version itself when it is a release this node knows,
 * else `other`. A pre-release is known by its numbers, because the text after them is not a release's name.
 */
export async function releaseNames(config: Pick<AimeatConfig, 'updateCheckSource'>): Promise<(version: string) => string> {
  const { release } = await publishedRelease(config.updateCheckSource);
  const published = await publishedVersions(config.updateCheckSource, release?.version ?? null);
  const known = [
    // A report has no build part (install-report.ts, reportedVersion).
    getSoftwareVersion().replace(/\+.*$/, ''),
    ...[...published, release?.version, ...readChangelog().map(e => e.version)].filter((v): v is string => !!v && versionAtLeast(v, REPORTS_SINCE)),
  ];
  const released = new Set(known);
  const numbers = new Set(known.map(numbersOf));
  return version => (version.includes('-') ? numbers.has(numbersOf(version)) : released.has(version)) ? version : 'other';
}
