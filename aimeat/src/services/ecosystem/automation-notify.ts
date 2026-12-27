/**
 * @file src/services/ecosystem/automation-notify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Feature B6 — "email the report on completion" for ecosystem-app automation recipes.
 *   When an agent task that was materialised by an automation recipe (its `automation` provenance is
 *   set, see B5/ecosystem-automation.ts) transitions to DONE, and the recipe had `email:true`, this
 *   notifies the OWNER with a task-relevant report: the app, the agent, the task title, the organism it
 *   was routed to, a real summary of WHAT THE AGENT PRODUCED (a count + a short bulleted list of the
 *   `support-advisory@1` titles with their severity/kind, read from the owner's advisory outbox), an
 *   optional excerpt of the deliverable, and a link to the agent/tasks view. If the agent produced no
 *   advisories and published no deliverable, it degrades to the prior generic "finished" line.
 *
 *   Two channels, both best-effort and fully isolated (a failure here NEVER breaks task completion):
 *     1. In-app: always (when email:true) writes an `automation.reports.*` memory record under the
 *        owner's namespace, so the report is visible in the portal even with no SMTP configured. This
 *        is the SMTP-free observable surface the E2E asserts on.
 *     2. Email: if SMTP is configured AND the owner has a verified notification email on their GHII record,
 *        sends it via the shared EmailService. If email isn't configured, logs "email skipped (not
 *        configured)" and continues — never throws.
 *
 *   It reuses the node's existing EmailService (the process-wide handle from email.ts) and the generic
 *   memory store — it does not build a parallel notification system.
 * @structure
 *   - notifyAutomationTaskComplete(storage, config, task, completionMessage) — the entry point, called
 *     fire-and-forget from the agent-task /complete route.
 * @usage
 *   import { notifyAutomationTaskComplete } from './automation-notify.js';
 *   void notifyAutomationTaskComplete(storage, config, task, message);
 * @version-history
 *   v1.0.0 — 2026-06-15 — Created for feature B6 (email + in-app report on automation-task completion).
 *   v1.1.0 — 2026-06-16 — Make the report task-relevant: read the agent's `support-advisory@1` payloads
 *     from the owner's outbox (eco.<app>.advisory.outbox.*) and include a count + capped bulleted list
 *     of titles (with severity/kind) in BOTH the email body and the in-app record; mention the routed
 *     organism in the "view it" line; persist advisoryCount/advisories/body on the report record.
 *     Degrades gracefully to the prior generic line when there are no advisories. Never throws.
 *   v1.1.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-09-29 — The deliverable and the advisories the report quotes pass the
 *     classification leave() (external, to the owner's e-mail); what stays behind is named in the
 *     report body, kept on the record as `classifiedLeftOut`, and logged (TARGET-082 V4).
 *   v1.3.0 — 2026-11-02 — The report is mailed only to an address the owner confirmed
 *     (owner-mail-address.ts); with an unconfirmed one the in-app record carries
 *     `emailSkipped: 'address_not_verified'` (secaudit2026nov02d round 13,
 *     notifyAutomationTaskComplete:mails-unverified-notification-address).
 *   v1.3.1 — 2026-11-04 — The address is asked of provenOwnerAddress, which also compares it with the
 *     proven hash (codebase analysis 2026-11-03, item A9).
 *   v1.3.2 — 2026-11-04 — The report mail goes through mail-gate.ts sendMail as an owner mail
 *     (codebase analysis 2026-11-03, item B3).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.4.0 — 2026-11-08 — The report mail goes through notification-create.ts mailOwnerFrom under the
 *     outside app's sender key (`ecosystem:<geai>`): the per-sender daily limit, the Email page's
 *     mail log, and the owner's mute of that app on the Notifications page apply. The in-app record
 *     says `emailSkipped: 'muted' | 'limit'` when the mail did not go (secaudit2026nov08 round 14,
 *     ecosystem-automation-notify:automation-report-mail-uncounted-unmuted).
 *   v1.4.1 — 2026-12-06 — The report record's key ends with the task id, so two completions of one
 *     recipe in the same millisecond keep two records instead of one replacing the other.
 */
import type { Storage, AgentTaskRecord, MemoryRecord, GHIIRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { nodeContext } from '../node/context.js';
import { provenOwnerAddress, notificationEmailUnverified } from '../email/owner-mail-address.js';
import { mailOwnerFrom } from '../notifications/create.js';
import { readNotificationSettings, prefsFor, senderKey, type NotifSource } from '../notifications/settings.js';
import { outboxPrefix } from './automation-advisories.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, buildGEAI } from '../../utils/gaii.js';
import { systemReader, type ContentReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';

/** Trim an arbitrary value to a short, human-readable excerpt for the report body. */
function excerpt(value: unknown, max = 600): string {
  let s: string;
  try {
    s = typeof value === 'string' ? value : JSON.stringify(value);
  } catch (err) {
    logger.warn('ecosystem-automation-notify: suppressed failure, continuing', { error: String(err) });
    s = String(value);
  }
  if (!s) return '(no content)';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/** A normalised advisory line for the report body, pulled from a `support-advisory@1` payload. */
interface AdvisorySummary {
  title: string;
  severity: string | null;
  kind: string | null;
}

/** Map a severity to a small lead glyph so the plain-text report scans quickly (best-effort). */
function severityGlyph(severity: string | null): string {
  switch ((severity ?? '').toLowerCase()) {
    case 'critical':
    case 'high':
      return '🔴';
    case 'warning':
    case 'medium':
      return '⚠';
    case 'info':
    case 'low':
      return 'ℹ';
    default:
      return '•';
  }
}

/**
 * Read the agent's produced `support-advisory@1` payloads from the owner's outbox for this app and
 * normalise the human-readable bits (title/severity/kind). Best-effort: returns [] on any failure
 * (the outbox may already be drained by the sibling B7/B8 path, or empty). The B6 notify is fired
 * BEFORE the advisory drain in the completion route, so under normal scheduling it reads the outbox
 * before it is emptied; if it loses that race it simply falls back to the generic line.
 */
async function readAdvisorySummaries(
  storage: Storage,
  report: ReportEgress,
  ownerGhii: string,
  app: string,
): Promise<AdvisorySummary[]> {
  let outbox: MemoryRecord[];
  try {
    outbox = await storage.listMemory(ownerGhii, { prefix: outboxPrefix(app) });
  } catch (err) {
    logger.warn('ecosystem-automation-notify: suppressed failure, continuing', { error: String(err) });
    return [];
  }
  const out: AdvisorySummary[] = [];
  for (const rec of await report.pass(outbox)) {
    const v = (rec.value ?? {}) as { title?: unknown; severity?: unknown; kind?: unknown };
    const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim() : null;
    if (!title) continue; // skip records without a human-readable title
    out.push({
      title,
      severity: typeof v.severity === 'string' && v.severity.trim() ? v.severity.trim() : null,
      kind: typeof v.kind === 'string' && v.kind.trim() ? v.kind.trim() : null,
    });
  }
  return out;
}

/**
 * The classification check for what the report quotes (TARGET-082). The report goes out as an e-mail,
 * so every record it quotes passes leave() (external, to the owner's mailbox); what stays behind is
 * counted, logged by key, and named in the report so it is never missing without a word.
 */
interface ReportEgress {
  pass<T extends MemoryRecord>(records: readonly T[]): Promise<T[]>;
  readonly left: Array<{ key: string; label: string; reason: string }>;
}

function reportEgress(reader: ContentReader, to: string): ReportEgress {
  const left: ReportEgress['left'] = [];
  return {
    left,
    async pass(records) {
      const out = await reader.leave(records, r => memoryTarget(r.ownerGaii, r.key), { kind: 'external', to });
      for (const l of out.left) left.push({ key: l.item.key, label: l.label, reason: l.reason });
      return out.kept;
    },
  };
}

/** Build the bulleted advisory block (capped) shown in both the email + in-app report. */
function renderAdvisoryBlock(advisories: AdvisorySummary[], cap = 8): string {
  if (!advisories.length) return '';
  const shown = advisories.slice(0, cap);
  const lines = shown.map((a) => {
    const sev = a.severity ? ` (${a.severity})` : '';
    const kind = a.kind ? ` [${a.kind}]` : '';
    return `  ${severityGlyph(a.severity)} ${a.title}${sev}${kind}`;
  });
  const more = advisories.length > cap ? `\n  …and ${advisories.length - cap} more` : '';
  const noun = advisories.length === 1 ? 'advisory' : 'advisories';
  return `${advisories.length} ${noun}:\n${lines.join('\n')}${more}`;
}

/**
 * Notify the owner that an automation-recipe task completed. Best-effort + isolated: any failure is
 * logged and swallowed so it can never break the task-completion path that calls it. Does nothing
 * (returns early) for tasks not produced by an automation recipe, or whose recipe had email:false.
 */
export async function notifyAutomationTaskComplete(
  storage: Storage,
  config: AimeatConfig,
  task: AgentTaskRecord,
  completionMessage?: string,
): Promise<void> {
  try {
    const auto = task.automation;
    // Only act on automation-materialised tasks whose recipe asked for the report.
    if (!auto || auto.email !== true) return;

    const ownerGhii = task.ownerGaii; // owner GHII (owner@node), set by materialiseAgentTask
    const ownerName = localAccountName(ownerGhii);
    const agentName = task.agentGaii.split('#')[0];

    const report = reportEgress(systemReader({ storage, config }, ownerGhii), `email:${ownerGhii}`);

    // Pull the deliverable excerpt if the agent published one (best-effort).
    let deliverableExcerpt = '';
    if (task.deliverableKey) {
      try {
        const rec = await storage.getMemory(task.agentGaii, task.deliverableKey);
        const [quotable] = rec ? await report.pass([rec]) : [];
        if (quotable) deliverableExcerpt = excerpt(quotable.value);
      } catch (err) { logger.warn('notifyAutomationTaskComplete: best-effort — the link still works', { error: String(err) }); }
    }

    // What the agent actually produced: its `support-advisory@1` payloads in the owner's outbox.
    // Read BEFORE the sibling advisory-drain empties it (B6 is fired first in the completion route).
    const advisories = await readAdvisorySummaries(storage, report, ownerGhii, auto.app);
    const advisoryBlock = renderAdvisoryBlock(advisories);
    if (report.left.length) {
      logger.info('automation report: classified content left out', { owner: ownerName, recipe: auto.recipeId, left: report.left.slice(0, 20) });
    }
    const leftLine = report.left.length
      ? `Left out: ${report.left.length} classified ${report.left.length === 1 ? 'item' : 'items'} that may not leave their organism (${report.left.slice(0, 3).map(l => l.key).join(', ')}${report.left.length > 3 ? ', …' : ''}).\n\n`
      : '';

    const subject = advisories.length
      ? `AIMEAT: ${auto.app} — ${advisories.length} ${advisories.length === 1 ? 'advisory' : 'advisories'} from ${agentName}`
      : `AIMEAT: ${auto.app} report from ${agentName}`;
    const portalBase = (config.baseUrl ?? '').replace(/\/$/, '');
    const taskLink = portalBase ? `${portalBase}/v1/profile#agents` : '';
    const organismLine = auto.organism
      ? `\nOrganism: ${auto.organism}`
      : '';
    const deliverableLine = task.deliverableKey
      ? `\nDeliverable key: ${task.deliverableKey} (under ${task.agentGaii})`
      : '';
    const seeItLine = auto.organism
      ? `View it: ${taskLink || '(open your AIMEAT profile → Agents)'}  ·  Routed to organism "${auto.organism}".`
      : `View it: ${taskLink || '(open your AIMEAT profile → Agents)'}`;
    const bodyText =
      `Your automation for the connected app "${auto.app}" finished.\n\n` +
      `Agent: ${agentName}\nTask: ${task.title}` +
      organismLine + deliverableLine + `\n\n` +
      (advisoryBlock ? `What was produced — ${advisoryBlock}\n\n` : '') +
      (completionMessage ? `Summary: ${completionMessage}\n\n` : '') +
      (deliverableExcerpt ? `Report excerpt:\n${deliverableExcerpt}\n\n` : '') +
      leftLine +
      seeItLine;

    // ── Channel 1: in-app report record (always, SMTP-free) ──
    // Visible in the portal regardless of email. Stored under the owner's namespace.
    const now = new Date().toISOString();
    // The task id ends the key: two completions of one recipe in the same millisecond would
    // otherwise write one key, and the second record would replace the first.
    const reportKey = `automation.reports.${auto.recipeId}.${Date.now()}.${task.id}`;
    const reportRecord: MemoryRecord = {
      key: reportKey,
      ownerGaii: ownerGhii,
      value: {
        type: 'automation-report',
        app: auto.app,
        recipeId: auto.recipeId,
        agent: agentName,
        agentGaii: task.agentGaii,
        taskId: task.id,
        title: task.title,
        organism: auto.organism ?? null,
        deliverableKey: task.deliverableKey ?? null,
        excerpt: deliverableExcerpt || null,
        message: completionMessage ?? null,
        // What the agent produced: the advisory count + the normalised title/severity/kind lines,
        // so the in-app report carries the same task-relevant content as the email body.
        advisoryCount: advisories.length,
        advisories: advisories.slice(0, 8),
        // What the classification check kept out of the report, and why (TARGET-082).
        ...(report.left.length ? { classifiedLeftOut: report.left.slice(0, 20) } : {}),
        body: bodyText,
        emailed: false, // updated below if the email actually sent
        createdAt: now,
      },
      visibility: 'owner',
      tags: ['automation-report', auto.app],
      ttlHours: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await storage.setMemory(reportRecord);
      logger.info('automation report stored in-app', { owner: ownerName, recipe: auto.recipeId, key: reportKey });
    } catch (err) {
      logger.error('automation report in-app store failed', { owner: ownerName, recipe: auto.recipeId, error: String(err) });
    }

    // ── Channel 2: email (only if SMTP configured + owner opted in with an email) ──
    const emailSvc = nodeContext().email;
    if (!emailSvc || !emailSvc.enabled) {
      logger.info('automation report email skipped (not configured)', { owner: ownerName, recipe: auto.recipeId });
      return;
    }
    let ownerEmail: string | null = null;
    let unverified = false;
    let ghii: GHIIRecord | null = null;
    try {
      // Only an address the owner proved (owner-mail-address.ts): any principal of the owner holding
      // memory:write-reserved may set notification_email, and a new one arrives unverified.
      ghii = await storage.getGHII(ownerGhii);
      ownerEmail = provenOwnerAddress(ghii);
      unverified = notificationEmailUnverified(ghii);
    } catch (err) {
      logger.warn('automation report: owner GHII lookup failed', { owner: ownerName, error: String(err) });
    }
    if (!ownerEmail) {
      logger.info(`automation report email skipped (${unverified ? 'the owner has not confirmed the notification email' : 'owner has no notification email'})`, { owner: ownerName, recipe: auto.recipeId });
      // The in-app record says why it was not mailed, and what to do: confirm the address on the Email page.
      if (unverified) {
        try {
          await storage.setMemory({ ...reportRecord, value: { ...(reportRecord.value as object), emailSkipped: 'address_not_verified' }, version: 2, updatedAt: new Date().toISOString() });
        } catch (err) { logger.warn('automation report: the not-mailed note was not stored', { error: String(err) }); }
      }
      return;
    }
    // The report is the outside app's: its sender key is the app's GEAI, so the owner's mute of that
    // app on the Notifications page stops the mail, and mailOwnerFrom counts it against the app's
    // daily limit (email.reports_per_sender_day) and writes the Email page's mail log
    // (secaudit2026nov08 round 14, automation-report-mail-uncounted-unmuted).
    const geai = buildGEAI(auto.app, ownerName, config.nodeId);
    const source: NotifSource = { kind: 'ecosystem', name: auto.app, id: geai };
    const muted = prefsFor(await readNotificationSettings(storage, ownerGhii), source, 'ecosystem').muted;
    const outcome = muted ? 'muted'
      : await mailOwnerFrom(storage, config, ownerGhii, senderKey(source), subject, bodyText, { email: emailSvc, logKind: 'notification' });
    if (outcome === 'sent') {
      logger.info('automation report email sent', { owner: ownerName, recipe: auto.recipeId });
    } else {
      logger.warn('automation report email not sent', { owner: ownerName, recipe: auto.recipeId, outcome });
    }
    // Reflect on the in-app record whether the email went out, and why not when muted or over the limit (best-effort).
    const note = outcome === 'sent' ? { emailed: true } : outcome === 'muted' || outcome === 'limit' ? { emailSkipped: outcome } : null;
    if (note) {
      try {
        await storage.setMemory({ ...reportRecord, value: { ...(reportRecord.value as object), ...note }, version: 2, updatedAt: new Date().toISOString() });
      } catch (err) { logger.warn('automation report: the mail note was not stored', { error: String(err) }); }
    }
  } catch (err) {
    // Absolute isolation: B6 must never break task completion.
    logger.error('notifyAutomationTaskComplete failed (ignored)', { taskId: task.id, error: String(err) });
  }
}
