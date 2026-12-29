/**
 * @file src/services/notifications/operator-alert-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Joins two of the operator alerts to where their events happen, by listening: a
 *   recorded security incident (services/security-incident.ts) and an event target that stopped
 *   taking events (services/siem/sender.ts). Both modules are read by the alerts
 *   themselves, so they tell listeners instead of importing the alerts. The other alerts are raised
 *   where their event is written (the usage watch, the certificate task, the hooks, the fault report,
 *   the node state watch).
 *
 *   WHICH INCIDENT IS WHICH ALERT. A stop of agents is recorded as an incident whose source names
 *   its reach: on a shared place or the whole node it is the alert `agents_stopped`; a person's stop
 *   of their own agents is theirs and alerts nobody. A record that is resolved as it is written (a dry
 *   run) alerts nobody. A finding an operator confirmed became an incident by that operator's own
 *   act and alerts nobody. Every other incident is the alert `security_incident`.
 *
 *   It also runs the hourly look at the alerts that wait for the one email a day, and tells an open
 *   Security page (the live event `event-targets`) when a target starts to fail or takes events again.
 * @structure startOperatorAlertSources · stopOperatorAlertSources · alertOfIncident
 * @version-history
 *   2026-12-29 — The node's AI key without money is an alert (ai_key_spent).
 *   2026-12-24 — The stop's alert says that whoever may stop the agents starts them again (security
 *     review, item 50.5c).
 *   v1.0.1 — 2026-12-19 — The live event `event-targets` on a target's failure and recovery. It was in
 *     event-targets/store.ts, where the import of the sender made every reader of the target list
 *     reach the outbound code, and pnpm ready's reach for an unrelated file grew past its share.
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { onNodeKeySpent } from '../ai/node-key-balance.js';
import { onTargetFailure, onTargetRecovered, QUEUE_MAX } from '../siem/sender.js';
import { onSecurityIncidentRecorded, type IncidentOpened } from '../security-incident.js';
import { claimedSweep } from '../process-lease.js';
import { logger } from '../../utils/logger.js';
import { raiseOperatorAlert, sweepOperatorAlertDigest, type OperatorAlert } from './operator-alerts.js';

const STOP_SOURCE = 'agent-stop-';

/** The alert an incident raises, or null when it raises none. */
export function alertOfIncident(i: Pick<IncidentOpened, 'type' | 'source' | 'status'>): OperatorAlert | null {
    if (i.status === 'resolved') return null;
    if (i.source.startsWith(STOP_SOURCE)) return i.source.slice(STOP_SOURCE.length) === 'own' ? null : 'agents_stopped';
    if (i.type === 'usage_watch') return null;
    return 'security_incident';
}

// process-local: each process listens to the incidents it records and the targets it sends to.
let detach: Array<() => void> = [];
const DIGEST_SWEEP_MS = 3_600_000;

/** Start listening. Called once at boot. */
export function startOperatorAlertSources(storage: Storage, config: AimeatConfig): void {
    if (detach.length) return;
    const ctx = { storage, config };
    detach = [
        onSecurityIncidentRecorded(i => {
            const alert = alertOfIncident(i);
            if (alert === 'agents_stopped') {
                const reach = i.source.slice(STOP_SOURCE.length);
                void raiseOperatorAlert(ctx, alert, {
                    type: 'security_agents_stopped',
                    title: reach === 'node' ? 'Every agent on this server was stopped' : 'The agents\' work in a shared place was stopped',
                    body: reach === 'node'
                        ? `${i.actor} stopped them. They start no new work until someone who may stop them starts them again. The Security page has the report.`
                        : `${i.actor} stopped it. The agents start no new work there until someone who may stop them starts them again. The Security page has the report.`,
                    i18n: { key: reach === 'node' ? 'agents_stopped_node' : 'agents_stopped_place', vars: { by: i.actor } },
                });
            } else if (alert === 'security_incident') {
                void raiseOperatorAlert(ctx, alert, {
                    type: 'security_incident_opened',
                    title: `A security incident was opened: ${i.type}`,
                    body: `Code ${i.code}. Nothing was deleted. Read it and decide on the Security page.`,
                    i18n: { key: 'security_incident_opened', vars: { type: i.type, code: i.code } },
                });
            }
        }),
        onNodeKeySpent(() => {
            void raiseOperatorAlert(ctx, 'ai_key_spent', {
                type: 'ai_key_spent',
                title: 'This server\'s AI key has no money left',
                body: 'Calls that use the server\'s OpenRouter key are refused until its limit is raised at OpenRouter. The server asks once a minute and goes on by itself.',
                link: '/v1/profile?tab=ai',
                i18n: { key: 'ai_key_spent' },
            });
        }),
        // An open Security page reads the targets again when one takes events again.
        onTargetRecovered(() => emitChange('event-targets')),
        onTargetFailure(f => {
            // The reminders the sender gives while a target keeps failing are for the usage watch's finding.
            if (!f.first) return;
            // An open Security page reads the targets again when one starts to fail.
            emitChange('event-targets');
            void raiseOperatorAlert(ctx, 'export_failed', {
                type: 'security_export_failed',
                title: `The event target ${f.name} stopped taking events`,
                body: `${f.error}. This server keeps up to ${QUEUE_MAX} events for it and tries again by itself. What arrives past that is dropped.`,
                i18n: { key: 'export_failed', vars: { name: f.name, error: f.error, max: QUEUE_MAX } },
            });
        }),
    ];
    // The alerts that wait for the one email a day: looked at every hour, by one process at a time
    // (services/process-lease.ts), and the email itself is claimed in the record before it is sent.
    const sweep = claimedSweep(storage, config, 'operator-alert-digest', DIGEST_SWEEP_MS, () => {
        sweepOperatorAlertDigest(ctx).catch(err => logger.warn('operator alerts: the daily email sweep failed', { error: String(err) }));
    });
    const first = setTimeout(sweep, 180_000);
    first.unref?.();
    // process-local: every process runs the hourly timer, and the lease lets one of them sweep; the record's claim sends the email once.
    const every = setInterval(sweep, DIGEST_SWEEP_MS);
    every.unref?.();
    detach.push(() => { clearTimeout(first); clearInterval(every); });
}

export function stopOperatorAlertSources(): void {
    for (const d of detach) d();
    detach = [];
}
