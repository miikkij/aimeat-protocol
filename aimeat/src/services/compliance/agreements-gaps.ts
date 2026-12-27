/**
 * @file src/services/compliance/agreements-gaps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node's data processing agreements leave open, and the hourly sweep that keeps
 *   their clocks (plan doc-mvmr4i2wdk0p, D4.1, D4.2, D4.3).
 *
 *   GAPS. An agreement that waits for its counterparty over a week, a copy that waits for the operator,
 *   a sub-processor taken into use and not announced to the agreements whose Annex IV it changes, an
 *   objection nobody answered, a deletion past its day, measures signed more than a year ago, an open
 *   breach the agreed hours have passed without a notice, and an Annex III area nothing describes.
 *
 *   THE SWEEP. Once an hour: the counterparty's reminders on the 2nd and the 7th day, the reminder a
 *   week before an announced change takes effect, a lapsed notice turned into the version in force,
 *   and the AIMEAT signing requests read, so a version signed in the signing app comes into force and
 *   is told without anyone opening the page.
 * @structure AgreementGap · agreementGaps() · sweepAgreements() · scheduleAgreementSweep()
 * @usage const gaps = await agreementGaps(deps);
 * @version-history
 *   v1.2.0 — 2026-12-24 — Security review portion 52: a breach stays open for each agreement whose
 *     counterparty was not told of that breach (F-d54dd6f725); a change notice that reached nobody is a gap
 *     (F-375cfdc746); the sweep tells a step only when it wrote it, the version in force with its PDF
 *     (F-c0ad584a9a); the gap of an undelivered notice names the call that corrects the address.
 *   v1.1.1 -- 2026-11-05 -- Moved unchanged from src/services/compliance-agreements-gaps.ts to src/services/compliance/agreements-gaps.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.1.0 -- 2026-11-04 -- The hourly sweep runs in one node process per round (process-lease.ts
 *     claimedSweep; codebase analysis 2026-11-03, item HA 2.7).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimedSweep } from '../process-lease.js';
import { UNCHANGED } from '../record-cas.js';
import { readDoc } from '../compliance-record/docs.js';
import { derivedProcessors, processorsView } from './derived.js';
import { MEASURE_AREAS, type Agreement } from './internal/agreements-schemas.js';
import { finalizeNotices, historyEntry, inForce, listAgreements, listStoredAgreements, newest, updateAgreement, withHistory } from './agreements.js';
import { subprocessorsFor } from './internal/agreements-generate.js';
import { tellAgreement } from './internal/agreements-notify.js';
import { syncDocsign, tellLapsed } from './agreements-sign.js';

type Deps = { storage: Storage; config: AimeatConfig };
const DAY = 86_400_000;

const HOUR = 3_600_000;

/** `agreements` and `breach`: a breach the counterparties of several agreements have not been told of. */
export interface AgreementGap { kind: string; agreement?: string; counterparty?: string; agreements?: string[]; breach?: string; detail: string }

export async function agreementGaps(deps: Deps, now = Date.now()): Promise<AgreementGap[]> {
  const all = await listAgreements(deps.storage, deps.config.nodeId);
  const stored = (await readDoc(deps.storage, deps.config.nodeId, 'processors', { kind: 'node' })).items;
  const processors = processorsView(derivedProcessors(deps.config), stored);
  const out: AgreementGap[] = [];
  for (const a0 of all) {
    const a = finalizeNotices(a0, now);
    const v = newest(a);
    const f = inForce(a);
    const who = { agreement: a.id, counterparty: a.counterparty.name };
    if (a.endedAt) {
      if (a.deletion && !a.deletion.doneAt && Date.parse(a.deletion.dueAt) < now) out.push({ kind: 'agreement-deletion-overdue', ...who, detail: `The data was to be ${a.deletion.choice === 'return' ? 'returned' : 'deleted'} by ${a.deletion.dueAt}.` });
      continue;
    }
    if (v.status === 'sent' && !v.notice && v.sentAt && now - Date.parse(v.sentAt) > 7 * DAY) out.push({ kind: 'agreement-awaiting-counterparty', ...who, detail: `Version ${v.n} was sent on ${v.sentAt} and is not signed.` });
    if (v.status === 'review') out.push({ kind: 'agreement-review-waiting', ...who, detail: `A ${v.review?.kind === 'pdf' ? 'signed PDF' : 'scanned copy'} waits for your decision (check: ${v.review?.verdict}).` });
    if (v.status === 'sent' && v.notice?.delivered === false && !v.notice.objectedAt) out.push({ kind: 'agreement-notice-undelivered', ...who, detail: `The notice of version ${v.n} reached nobody, so its objection period has not started. Correct the contact e-mail (action update with input { counterparty: { name, contactEmail } }, the same name; the signed text stays) or tell them another way, and announce it again (action notice; delivered_by says how you delivered it).` });
    if (v.notice?.objectedAt) out.push({ kind: 'agreement-objection-open', ...who, detail: `The counterparty objected on ${v.notice.objectedAt}: ${v.notice.objection ?? ''}`.slice(0, 600) });
    if (f && f.signedAt && now - Date.parse(f.signedAt) > 365 * DAY) out.push({ kind: 'agreement-measures-stale', ...who, detail: `Annex III was signed on ${f.signedAt}, over a year ago. Make a new version.` });
    const empty = MEASURE_AREAS.filter(area => !v.annexes.III.measures.some(m => m.area === area && m.text.trim()));
    if (empty.length && v.status === 'draft') out.push({ kind: 'agreement-measures-incomplete', ...who, detail: `Annex III says nothing about: ${empty.join(', ')}.` });
    if (f && a.ourRole === 'processor' && f.n === v.n) {
      const now4 = new Set(subprocessorsFor(a.product, processors, a.language).map(s => s.processorId));
      const signed4 = new Set(f.annexes.IV.subprocessors.filter(s => s.processorId).map(s => s.processorId));
      const added = [...now4].filter(x => !signed4.has(x));
      const removed = [...signed4].filter(x => !now4.has(x));
      if (added.length || removed.length) out.push({ kind: 'subprocessor-change-unannounced', ...who, detail: `The processor list ${added.length ? `adds ${added.join(', ')}` : ''}${added.length && removed.length ? ' and ' : ''}${removed.length ? `drops ${removed.join(', ')}` : ''} against Annex IV in force. Make a new version and announce it.` });
    }
  }
  // An open breach, and each agreement in force whose own agreed hours have passed with its counterparty
  // neither told of this breach nor marked as not affected by it.
  const breaches = (await readDoc(deps.storage, deps.config.nodeId, 'breaches', { kind: 'node' })).items.filter(b => b.status === 'open');
  const live = all.filter(a => !a.endedAt && inForce(a));
  for (const b of breaches) {
    if (b.riskToPeople === 'none') continue;
    const waiting = live.filter(a => Date.parse(b.discoveredAt) + inForce(a)!.options.breachNoticeHours * HOUR < now && !answersBreach(a, b));
    if (!waiting.length) continue;
    const names = waiting.slice(0, NAMES_SHOWN).map(a => `${a.counterparty.name} (${a.id})`).join(', ');
    const more = waiting.length > NAMES_SHOWN ? ` and ${waiting.length - NAMES_SHOWN} more` : '';
    out.push({
      kind: 'breach-notice-overdue', agreements: waiting.map(a => a.id), breach: b.id,
      detail: `Breach "${b.title}" (discovered ${b.discoveredAt}): the agreed hours have passed and these counterparties have not been told: ${names}${more}. Send them the breach notice, or record that their data was not affected (not_affected).`,
    });
  }
  return out;
}

/** Counterparties one gap names; its `agreements` hold every id. */
const NAMES_SHOWN = 20;

/**
 * Has the agreement an answer to this breach: a notice that reached the counterparty, or the
 * operator's word that its data was not affected? A line names its breach (`ref`; an older one says
 * "(breach <id>)"). A notice that names none was sent before breaches were told apart, and counts for
 * every breach known at the time, as it did.
 */
function answersBreach(a: Agreement, b: { id: string; discoveredAt: string }): boolean {
  return a.history.some(h => {
    if (h.event !== 'breach-notice' && h.event !== 'breach-not-affecting') return false;
    const ref = h.ref ?? /\(breach ([^)]+)\)/.exec(h.detail ?? '')?.[1];
    return ref ? ref === b.id : Date.parse(h.at) >= Date.parse(b.discoveredAt);
  });
}

/** One pass of the clocks. Never throws: one agreement failing does not stop the others. */
export async function sweepAgreements(deps: Deps, now = Date.now()): Promise<{ reminded: number; finalized: number; synced: number }> {
  const res = { reminded: 0, finalized: 0, synced: 0 };
  let all: Agreement[];
  try { all = await listStoredAgreements(deps.storage, deps.config.nodeId); } catch (err) { logger.warn('agreements sweep: list failed', { error: String(err) }); return res; }
  for (const a of all) {
    try {
      if (a.endedAt) continue;
      const v = newest(a);
      // A lapsed notice: write the version in force, and tell it when this call is the one that wrote it.
      if (finalizeNotices(a, now) !== a) {
        const w = await updateAgreement(deps.storage, deps.config.nodeId, a.id, cur => (newest(cur).status === 'signed' ? cur : UNCHANGED));
        if (w?.changed && w.lapsed) { res.finalized++; await tellLapsed(deps, w); }
        continue;
      }
      if (v.status === 'sent' && v.docsignId) { const s = await syncDocsign(deps, a); if (s !== a) res.synced++; }
      // Reminders: day 2 and day 7 for a signature, a week before an announced change takes effect.
      const due: Array<{ at: number; mark: string; ev: 'reminder' | 'notice-reminder'; days?: number }> = [];
      if (v.status === 'sent' && !v.notice && v.sentAt) {
        due.push({ at: Date.parse(v.sentAt) + 2 * DAY, mark: 'd2', ev: 'reminder', days: 2 }, { at: Date.parse(v.sentAt) + 7 * DAY, mark: 'd7', ev: 'reminder', days: 7 });
      }
      if (v.status === 'sent' && v.notice && !v.notice.objectedAt && v.notice.delivered !== false) due.push({ at: Date.parse(v.notice.objectionUntil) - 7 * DAY, mark: 'n7', ev: 'notice-reminder' });
      for (const d of due) {
        const stamp = `${new Date(d.at).toISOString().slice(0, 10)}T00:00:00.000Z`;
        if (d.at > now || v.remindersSent.includes(stamp)) continue;
        const w = await updateAgreement(deps.storage, deps.config.nodeId, a.id, cur => {
          const n = newest(cur);
          // Signed, objected to or ended since the list was read: there is nothing to remind of.
          if (cur.endedAt || n.n !== v.n || n.status !== 'sent' || n.notice?.objectedAt || n.remindersSent.includes(stamp)) return UNCHANGED;
          return { ...cur, versions: [...cur.versions.slice(0, -1), { ...n, remindersSent: [...n.remindersSent, stamp].slice(-10) }], history: withHistory(cur, historyEntry('system', d.ev, `Reminder ${d.mark}.`)) };
        }, { afterEnd: true });
        if (w?.changed) { res.reminded++; await tellAgreement(deps, w.agreement, d.ev, d.days ? { days: d.days } : {}); }
      }
    } catch (err) {
      logger.warn('agreements sweep: one agreement failed', { agreement: a.id, error: String(err) });
    }
  }
  return res;
}

/**
 * Run sweepAgreements hourly, the first time 150 s after boot (server-bootstrap/service-init.ts
 * calls this once). Hourly because the shortest clock is a day.
 */
export function scheduleAgreementSweep(deps: Deps): void {
  // One node process per round (process-lease.ts); each reminder is also marked on its version.
  const run = claimedSweep(deps.storage, deps.config, 'agreements', 3_600_000, () => {
    sweepAgreements(deps).catch(err => logger.warn('agreements sweep failed', { error: String(err) }));
  });
  setTimeout(run, 150_000);
  setInterval(run, 3_600_000);
}
