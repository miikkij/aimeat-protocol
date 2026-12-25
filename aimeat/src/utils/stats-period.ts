/**
 * @file src/utils/stats-period.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the period given to aimeat_admin_statistics or aimeat_admin_usage is a pair of days
 *   in order. For the statistics it is one decision for the node MCP tool and the CLI dispatch: GET /v1/stats reads the two dates only as a
 *   pair and answers the node's whole life for one alone, which is not what the caller asked.
 * @structure statsPeriodRefusal()
 * @usage const no = statsPeriodRefusal(from, to); if (no) return refuse(no);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: moved from src/mcp/admin-statistics.ts, so the CLI refuses the same period.
 */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const WHOLE_LIFE = 'the whole life of this node. One alone would answer a different question than the one asked.';

/** Why this period is refused, or null when it is a pair of days in order or no period at all. `without` says what no period answers. */
export function statsPeriodRefusal(from: string | undefined, to: string | undefined, without = WHOLE_LIFE): string | null {
  // A malformed date would be compared as a string against the day keys and silently match
  // nothing, which reads back as "the period was quiet" rather than as a mistake.
  for (const [label, value] of [['from', from], ['to', to]] as const) {
    if (value !== undefined && !ISO_DAY.test(value)) return `\`${label}\` must be a day as YYYY-MM-DD; got "${value}".`;
  }
  // Both or neither, and say which happened rather than quietly answering the other question.
  if ((from === undefined) !== (to === undefined)) {
    return `Give both \`from\` and \`to\` for a period, or neither for ${without}`;
  }
  if (from && to && from > to) return `\`from\` (${from}) is after \`to\` (${to}).`;
  return null;
}
