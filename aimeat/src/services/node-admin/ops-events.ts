/**
 * @file src/services/node-admin/ops-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's operations events: how the node runs, for an organisation whose monitoring
 *   watches operations beside security. Each is one event of the kind `ops` in the security export
 *   (siem-export.ts), sent only to a target that names the kind, and never an event about a person's
 *   content: names, ids, states and counts.
 *
 *   THE EVENTS (`event`), each with a `state` (`ok` for a recovery, anything else is trouble) and a
 *   `subject` (what it is about):
 *   - `node_state`: the node's database stopped answering, or its mail transport started to fail,
 *     and when either works again (node-state-watch.ts). subject: `storage` or `mail`.
 *   - `workflow_failed`: a workflow run ended red or partial (services/workflow/engine.ts).
 *     subject: the workflow's id; with the run, the account and how many steps failed.
 *   - `budget_alert`: an account crossed 80 % or 100 % of its daily AI budget
 *     (services/ledger/budget-alerts.ts). subject: the account.
 *   - `hook_gate`: a hook's action was missing, had no address or gave no answer
 *     (services/hooks/hooks.ts). subject: the hook's name.
 *   - `certificate_failed`: a custom domain's certificate was not issued
 *     (services/app-domains/cert-task.ts). subject: the domain.
 *   - `job_failed`: a scheduled job of the node ended in error (services/schedule/system-fault-report.ts).
 *     subject: the job's id.
 *
 *   This module reads only the export, so any service may send an event without a new import edge
 *   to the alerts.
 * @structure OpsEventName · opsEvent
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { siemEmit } from '../siem/siem-export.js';

export type OpsEventName = 'node_state' | 'workflow_failed' | 'budget_alert' | 'hook_gate' | 'certificate_failed' | 'job_failed';

/**
 * Send one operations event. `state` is `ok` for a recovery; any other word says what is wrong
 * (failed, degraded, missing, warning). `fields` are names, ids and counts. Never throws.
 */
export function opsEvent(event: OpsEventName, state: string, subject: string, fields: Record<string, unknown> = {}): void {
    siemEmit('ops', { event, state, subject, ...fields });
}
