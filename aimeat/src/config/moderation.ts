/**
 * @file src/config/moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The moderation settings: how many reports hide a piece of content before a moderator
 *   looks at it, whose reports count toward that number, and whether the content of a closed account
 *   and content a moderator decided against is kept from the public everywhere.
 *
 *   The defaults keep what every node did before a setting existed; a consumer node gets others
 *   (config/node-mode.ts).
 * @structure ModerationConfig · moderationDefaults()
 * @usage interface AimeatConfig extends ModerationConfig { … }; return { ...moderationDefaults(), … };
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: autoHideThreshold moved from config.ts, hideClosedContent and
 *     reporterMinAgeDays, bindingDecisions and publicReports (consumer accounts phase 5).
 */

export interface ModerationConfig {
  /** moderation.auto_hide_threshold: the number of reporting accounts that hides content. Code default 5. */
  autoHideThreshold: number;
  /**
   * moderation.hide_closed_content: what a closed account made public, and what a moderator decided
   * against, is gone from every public list and address until the account opens or the decision is
   * turned over (services/moderation/withheld.ts). Code default false: a closed account's published
   * content stays, as an organisation wants of someone who left.
   */
  hideClosedContent: boolean;
  /**
   * moderation.reporter_min_age_days: above 0, a report counts toward the hide only when it comes from
   * an account that is this old and has a proven e-mail address. Code default 0: every account counts.
   */
  reporterMinAgeDays: number;
  /**
   * moderation.binding_decisions: an operator's or a moderator's act against somebody's content is a
   * decision. It needs a reason, it is kept with the reports, and it holds until an operator or a
   * moderator undoes it: the owner cannot restore a deleted record or switch a closed extension on
   * again (services/moderation/decision.ts). Code default false: the act is made, and the owner can
   * put the content back.
   */
  bindingDecisions: boolean;
  /**
   * moderation.public_reports: anybody reports content without an account, on POST /v1/reports and the
   * page /v1/report. Code default false: a report needs an account.
   */
  publicReports: boolean;
}

function whole(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function moderationDefaults(env: NodeJS.ProcessEnv = process.env): ModerationConfig {
  return {
    autoHideThreshold: parseInt(env.AIMEAT_AUTO_HIDE_THRESHOLD ?? '5', 10),
    hideClosedContent: env.AIMEAT_HIDE_CLOSED_CONTENT === 'true',
    reporterMinAgeDays: whole(env.AIMEAT_REPORTER_MIN_AGE_DAYS, 0, 0, 365),
    bindingDecisions: env.AIMEAT_BINDING_DECISIONS === 'true',
    publicReports: env.AIMEAT_PUBLIC_REPORTS === 'true',
  };
}
