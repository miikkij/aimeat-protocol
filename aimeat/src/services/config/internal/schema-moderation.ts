/**
 * @file src/services/config/internal/schema-moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the moderation settings (config/moderation.ts). Spread into
 *   config-schema.ts, which is at the line ceiling.
 * @structure MODERATION_CONFIG_FIELDS
 * @usage import { MODERATION_CONFIG_FIELDS } from './internal/schema-moderation.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: moderation.auto_hide_threshold moved from schema.ts,
 *     moderation.hide_closed_content and moderation.reporter_min_age_days (consumer accounts phase 5).
 */
import type { ModerationConfig } from '../../../config/moderation.js';
import type { ConfigFieldShape } from '../field-def.js';

export const MODERATION_CONFIG_FIELDS: ConfigFieldShape<keyof ModerationConfig>[] = [
  { key: 'autoHideThreshold', dotPath: 'moderation.auto_hide_threshold', envVar: 'AIMEAT_AUTO_HIDE_THRESHOLD', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1, immutable: false, description: 'Flag count to auto-hide content', range: '1-100' },
  { key: 'hideClosedContent', dotPath: 'moderation.hide_closed_content', envVar: 'AIMEAT_HIDE_CLOSED_CONTENT', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'On: what a closed account made public is shown to nobody, and neither is content a moderator decided against. It is gone from every list and address, and is back when the account opens again or the decision is turned over. Off: a closed account\'s public content stays, and an upheld report hides board posts, and hides records from search. What the members of one organism share among themselves stays with them either way' },
  { key: 'reporterMinAgeDays', dotPath: 'moderation.reporter_min_age_days', envVar: 'AIMEAT_REPORTER_MIN_AGE_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 365, immutable: false, description: 'How many days old an account is before its reports count toward the automatic hide. Above 0 the account also needs a proven e-mail address. 0: every account counts. A report that does not count still reaches the moderators', range: '0-365' },
  { key: 'bindingDecisions', dotPath: 'moderation.binding_decisions', envVar: 'AIMEAT_BINDING_DECISIONS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'On: when you or a moderator hides, deletes or switches off somebody\'s content, the act needs a reason, the person reads the reason and can appeal once, and the act holds until you or a moderator undoes it. Off: no reason is asked, and the person can restore a deleted record or switch their extension on again' },
  { key: 'publicReports', dotPath: 'moderation.public_reports', envVar: 'AIMEAT_PUBLIC_REPORTS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'On: anybody can report content without an account, on the page /v1/report. Such a report waits for a moderator and never hides content by itself. Off: a report needs an account' },
];
