/**
 * @file src/services/value/internal/report-settings-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records the reports keep about themselves in a person's own namespace: the default
 *   minutes per kind of result (`value.baseline.kinds`, services/value/time-saved.ts) and the report
 *   subscriptions (`reports.sub.<id>`, services/reports/subscriptions.ts). An AI writes them, and they
 *   are settings, not results: the value signals do not record them (signal-buffer.ts) and the time
 *   count skips their families (time-saved.ts), so a report never counts its own settings as work an
 *   AI did for the person.
 *
 *   It is a file of its own because the signal recorder and the time count both need it and the time
 *   count already imports the recorder.
 * @structure KIND_DEFAULTS_KEY · REPORT_SUBSCRIPTION_PREFIX · isReportSettingsKey · isReportSettingsFamily
 * @usage if (isReportSettingsKey(key)) return;
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: the defaults record was counted as a result an AI made and took
 *     time when its family had a default.
 */
import { classifyKey } from '../../../utils/key-family.js';

/** The person's own record of default minutes per kind of result. */
export const KIND_DEFAULTS_KEY = 'value.baseline.kinds';
/** The prefix of a report subscription record (the same value as subscriptions.ts SUBSCRIPTION_PREFIX). */
export const REPORT_SUBSCRIPTION_PREFIX = 'reports.sub.';

/** Whether a memory key is one of the reports' own settings records. */
export function isReportSettingsKey(key: string): boolean {
  return key === KIND_DEFAULTS_KEY || key.startsWith(REPORT_SUBSCRIPTION_PREFIX);
}

/** Whether a key family (utils/key-family.ts) holds only the reports' own settings records. */
export function isReportSettingsFamily(family: string): boolean {
  return family === classifyKey(KIND_DEFAULTS_KEY).family || family === classifyKey(`${REPORT_SUBSCRIPTION_PREFIX}x`).family;
}
