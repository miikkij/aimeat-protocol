/**
 * @file src/config/update-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version check: whether this node asks for a newer AIMEAT, which node it asks, what
 *   it tells that node about itself, and what this node recommends to the nodes that ask it. Read by
 *   services/node/update-check.ts and services/node/install-report.ts.
 *
 *   ON BY DEFAULT. A node that never learns a newer version exists keeps running the old one, and its
 *   operator finds out from a bug report. The check runs when the node starts and once a day.
 *
 *   WHO IS ASKED. AIMEAT_UPDATE_CHECK_NODE, by default https://aimeat.io. It answers the newest
 *   published version and the version it runs itself. Empty: this node reads the package registry.
 *   AIMEAT_UPDATE_CHECK_SOURCE is a package mirror and goes first: a base URL that answers
 *   `/aimeat/latest` like the npm registry and `/aimeat@<version>/dist/public/changelog.json` like
 *   unpkg. A mirror is told nothing.
 *
 *   WHAT IS TOLD (AIMEAT_UPDATE_CHECK_REPORT). `basic`: how the node is set up, and once a day that this
 *   is its first report of the day, week, month or ever, and the version it ran before. `usage`, the
 *   default: the same, and once a day which AIMEAT tools were used, in size classes. `off`: nothing.
 *   No level sends a name, an address, an identifier or any content (install-report.ts lists the fields).
 *
 *   A VALUE THE START SET ASIDE (config/start-check.ts) TELLS NOTHING. A level that is no level runs as
 *   `off`. With an address that is no address the check asks the default node, and that node is not the
 *   one the operator chose. With a switch that is neither true nor false the check runs, and the operator
 *   may have meant to turn it off. In both cases nothing is told until the value is corrected
 *   (updateCheckSettingRefused).
 *
 *   WHAT IS RECOMMENDED BACK (AIMEAT_RELEASE_ADVICE). Set on the node the others ask: a sentence for the
 *   nodes of given versions and modes. A node that is behind sees it beside the new version.
 * @structure UpdateCheckConfig · REPORT_LEVELS · ReleaseAdvice · releaseAdviceProblem(v) · updateCheckDefaults(setAside)
 * @usage
 *   import { updateCheckDefaults } from './update-check.js';
 *   const config = { ...updateCheckDefaults(setAside), ... };
 * @version-history
 *   v2.0.1 — 2026-12-30 — updateCheckSettingRefused: with an address or a switch the start set aside,
 *     nothing is told (security review portion 97).
 *   v2.0.0 — 2026-12-29 — AIMEAT_UPDATE_CHECK_NODE, AIMEAT_UPDATE_CHECK_REPORT and AIMEAT_RELEASE_ADVICE:
 *     the check asks aimeat.io and tells it which AIMEAT runs here (Jouni, 2026-12-29; node 5.0.0).
 *   v1.0.0 — 2026-09-30 — Initial: AIMEAT_UPDATE_CHECK and AIMEAT_UPDATE_CHECK_SOURCE.
 */

import { logger } from '../utils/logger.js';

export const REPORT_LEVELS = ['off', 'basic', 'usage'] as const;
export type ReportLevel = typeof REPORT_LEVELS[number];

/** The node every installed AIMEAT asks when nothing else is set. */
export const DEFAULT_UPDATE_CHECK_NODE = 'https://aimeat.io';

/** One recommendation for the nodes that ask this one. */
export interface ReleaseAdvice {
  /** The nodes that run a version below this one get it. */
  below: string;
  /** Only the nodes in these modes (AIMEAT_NODE_MODE). Absent: every mode. */
  modes?: string[];
  /** The sentence, by language; `en` is required. */
  text: { en: string } & Record<string, string>;
}

const ADVICE_MAX = 20;
const ADVICE_TEXT_MAX = 500;
const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);

/** Why this list is refused, or null when it is a list of recommendations. */
export function releaseAdviceProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'The recommendations are a JSON list.';
  if (v.length > ADVICE_MAX) return `At most ${ADVICE_MAX} recommendations.`;
  for (const [i, item] of v.entries()) {
    const a = item as Partial<ReleaseAdvice> | null;
    const at = `Recommendation ${i + 1}`;
    if (!a || typeof a !== 'object') return `${at} must be an object with \`below\` and \`text\`.`;
    if (!isVersion(a.below)) return `${at}: \`below\` must be a version such as 5.0.1.`;
    if (a.modes !== undefined && !(Array.isArray(a.modes) && a.modes.every(m => typeof m === 'string'))) return `${at}: \`modes\` must be a list of node modes.`;
    if (!a.text || typeof a.text !== 'object' || typeof a.text.en !== 'string' || !a.text.en.trim()) return `${at}: \`text\` needs a sentence in English (\`en\`).`;
    if (Object.keys(a.text).some(l => !/^[a-z]{2}(-[A-Z]{2})?$/.test(l))) return `${at}: \`text\` is by language, such as en, fi and es.`;
    if (Object.values(a.text).some(s => typeof s !== 'string' || s.length > ADVICE_TEXT_MAX)) return `${at}: each text is at most ${ADVICE_TEXT_MAX} characters.`;
  }
  return null;
}

/** Named here rather than in config-types.ts, which is at the line ceiling; AimeatConfig extends it. */
export interface UpdateCheckConfig {
  /** Ask for a newer AIMEAT at start and once a day, and tell the operators. Default true. */
  updateCheck: boolean;
  /** The node that is asked. Empty: this node reads the package registry itself. */
  updateCheckNode: string;
  /** Base URL of a package mirror that is asked in place of the node. Empty (default): none. */
  updateCheckSource: string;
  /** What this node tells the node it asks. Default `usage`. */
  updateCheckReport: ReportLevel;
  /** True when the start set aside the switch or one of the two addresses: the check then tells nobody. Not a setting. */
  updateCheckSettingRefused: boolean;
  /** What this node recommends to the nodes that ask it. Default none. */
  releaseAdvice: ReleaseAdvice[];
}

function adviceFromEnv(raw: string | undefined): ReleaseAdvice[] {
  if (!raw?.trim()) return [];
  try {
    const list: unknown = JSON.parse(raw);
    const problem = releaseAdviceProblem(list);
    if (problem === null) return list as ReleaseAdvice[];
    logger.warn('AIMEAT_RELEASE_ADVICE is not used; no recommendation is given', { problem });
  } catch (err) {
    logger.warn('AIMEAT_RELEASE_ADVICE is not valid JSON; no recommendation is given', { error: String(err) });
  }
  return [];
}

/** `setAside`: the settings the start did not accept (config/start-check.ts), which it removed from the environment. */
export function updateCheckDefaults(setAside: ReadonlyArray<{ variable: string }> = []): UpdateCheckConfig {
  const level = process.env.AIMEAT_UPDATE_CHECK_REPORT?.trim() as ReportLevel | undefined;
  return {
    updateCheck: process.env.AIMEAT_UPDATE_CHECK !== 'false',
    updateCheckNode: (process.env.AIMEAT_UPDATE_CHECK_NODE ?? DEFAULT_UPDATE_CHECK_NODE).trim(),
    updateCheckSource: (process.env.AIMEAT_UPDATE_CHECK_SOURCE ?? '').trim(),
    // A value that is not a level sends the least, never the most.
    updateCheckReport: !level ? 'usage' : REPORT_LEVELS.includes(level) ? level : 'off',
    updateCheckSettingRefused: setAside.some(p => ['AIMEAT_UPDATE_CHECK', 'AIMEAT_UPDATE_CHECK_NODE', 'AIMEAT_UPDATE_CHECK_SOURCE'].includes(p.variable)),
    releaseAdvice: adviceFromEnv(process.env.AIMEAT_RELEASE_ADVICE),
  };
}
