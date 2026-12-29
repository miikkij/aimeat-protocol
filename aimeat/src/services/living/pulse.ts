/**
 * @file src/services/living/pulse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Living Documents — SERVER-SIDE unattended pulse (Phase 3). The client "Pulse now"
 *   (living.js) handles the full pulse incl. agent delegation while the page is open; this runs the
 *   self-fulfilled path UNATTENDED on a schedule: for each due instance, per non-agent section it
 *   gathers from the owner's own material (librarian) and AI re-derives via the owner's key
 *   (completeForOwner), writing a versioned derivation + change ledger + cost/last_pulse. Agent-backed
 *   sections are left to the client/manual pulse for now (cross-owner async agent fills + billing are a
 *   later phase). Guards: paused, retired, and the charter cadence. See
 *   docs/plans/2026-06-21-living-documents-plan.md.
 * @structure
 *   - scanAllDue(storage, config) — scheduler entrypoint: pulse every due instance across all owners
 *   - scanOwnerDue(storage, config, ownerGaii) — pulse the owner's own due instances (manual trigger)
 *   - pulseInstanceServer(storage, config, ownerGaii, loc, cfg) — one instance, self-fulfilled
 *
 *   CLASSIFICATION OF SOURCE COPIES (TARGET-082 V4): a `living-src` copy written here inherits the
 *   strictest label of the items it was copied from (living-source-labels.ts). A source whose label
 *   rises later does not raise its copies yet: a background pass raises copies when a source rises (V4, later).
 *
 *   WHOSE READ AUTHORITY. The pulse gathers with the authority of the principal that holds the config
 *   (holderReadsAsOwner): the owner's GHII, or an agent whose stored scopes cover memory:read-as-owner,
 *   reads the owner's whole identity set; any other holder reads its own records plus the owner-,
 *   members- and public-visibility ones (services/owner-scope/scope-read.ts ownerScopeView). The same rule
 *   decides which agent deliverable an agent section folds in.
 * @version-history
 *   2026-12-29 — A due document of a read-only or deactivated account waits (services/account/paused.ts).
 *   2026-12-29 — A document stopped by the holder's limits does not pay the model again before there is room,
 *     and retires on its end date; one value that is too large fails its own section and not the document
 *     (security review portion 92, H-2, H-3).
 *   2026-12-28 — A section's sources are read for the models of its call, and the calls are held to them
 *     (ai-record/models-of-call.ts; security review portion 89).
 *   2026-12-26 — A pulse asks the holder's memory limits before it writes: refused, it stops with QUOTA_EXCEEDED
 *     on its status (`quota_exceeded`) and one ledger line, and writes nothing else. The document's keys and
 *     writers moved to ./internal/pulse-store.ts; the status write is writeStatus, the sections pulseSections
 *     (security review U5, decision 17).
 *   2026-12-26 — pulseReader decides by the last writer only when every write before it is stored; the pulse
 *     stops when one cannot be (settleWriteTally; security review portion 72, F-fb1a8841ab).
 *   2026-12-26 — Security review portion 71. A section's sources are the holder's own copies (listMemory
 *     of the holder), never another member's at the same workspace key (F-33a4da11f8). An agent section
 *     folds a task only of the holder's own account and agents; any other task clears the section's state
 *     (F-8d2bc38bf3). The status is written on the config as stored now, on its version, so a pause or an
 *     edit made while the pulse ran stays, and a config deleted meanwhile is not made again (F-3d0a615899).
 *     A document's ledger keeps its newest LEDGER_KEEP lines (F-17b46664c9). The due-scan pages through
 *     every organism key, and reads a workspace's keys only for a charter whose trigger or guard counts
 *     workspace activity (F-5c5e9d84f6).
 *   2026-12-23 — An agent's config is read with the permissions the agent holds now (agentScopesNow), not
 *     with its stored list (security review portion 49).
 *   2026-12-23 — The status a pulse writes into the config changes none of its words, so what was decided on
 *     their content risk marks stays (content/risk-node-write.ts; security review portion 41).
 *   2026-12-23 — A record held from the holder's AIs for its content risk marks is not gathered: the hits
 *     go to a model (security review portion 41).
 *   2026-12-22 — A pulse's calls are held against what is really spent today, so the owner's calls in
 *     flight neither refuse them nor stop the loop of the owners (ai/budget-hold.ts; portion 31, round 5).
 *   2026-12-22 — A pulse whose account is erased meanwhile stops: no further section, no ledger line and
 *     no config is written (ai/account-watch.ts; security review portion 31).
 *   2026-12-23 — The retirement mail and the reason of the push are written in the owner's language.
 *   2026-11-10 — The retire push names the document ('Your living document "<title>" stopped updating')
 *     in the owner's language, with the reason as its body; it read 'Living document retired'.
 *   2026-11-09 — CONFIG_RE takes dot-free organism and workspace ids (code scanning alert 1784).
 *   2026-11-08 — livingSpendHold takes the config the pulse runs, so the owner's allowance for a writer
 *     of another account is matched against exactly that content (secaudit2026nov08 round 14).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The retirement notice goes through mail-gate.ts sendMail as an owner mail (codebase analysis 2026-11-03, item B3).
 *   2026-11-04 — The retirement notice's address is asked of provenOwnerAddress, which also compares
 *     it with the proven hash (codebase analysis 2026-11-03, item A9).
 *   2026-11-02 — SECURITY: the retirement notice is mailed only to an address the owner confirmed
 *     (owner-mail-address.ts; secaudit2026nov02d round 13).
 *   2026-11-02 — SECURITY: a config whose latest writer is a member of another account (a workspace
 *     publish over it, which now records the publisher) gathers nothing, asks no agent and calls no
 *     model until the owner allows it with one press or saves it again; each section's ledger says
 *     `derive-waiting` (secaudit2026nov02d round 13, publishDraft:cross-account-living-config-outside-pulse-spend-tally).
 *   2026-10-31 — SECURITY: the model is called for a config only when its holder or latest writer may
 *     use the owner's AI (ai:use), or the owner allowed it with one press; otherwise the section waits
 *     (`derive-waiting`, status.ai_spend_request) and the owner is asked once (living-pulse-spend.ts).
 *     An app without ai:use wrote a config and the pulse spent the owner's AI for it (secaudit2026oct31w2
 *     round 10, f-2026aug-ai-paths-3). pulseReader reads an app grant's tally row, now named as the
 *     app, as the holder's, as before.
 *   2026-10-27 — SECURITY: a config held under the owner's own identity and written last by an agent
 *     that does not read as the owner is gathered and folded with that agent's reach (pulseReader, from
 *     the memory write tally). An agent with Full access wrote one there and the pulse read the owner's
 *     private records for it (secaudit2026oct26, living-pulse.holderReadsAsOwner.authority-from-namespace-not-writer).
 *   2026-10-20 — SECURITY: the gather passes the config's holder to the organism read rule
 *     (holderCaller, librarianSearch's organismCaller). An agent-held config gathered records of an
 *     organism that admits only listed agents and does not list that agent (secaudit 2026-10, the
 *     v57 shape).
 *   2026-10-20 — SECURITY: the gather and the agent-section fold read with the authority of the config's
 *     holder. They read the owner's whole identity set for every holder, so an agent without
 *     memory:read-as-owner wrote a living config and the next unattended pulse copied the owner's and
 *     its siblings' private records into that agent's namespace (secaudit 2026-10, v51).
 *   2026-10-18 — A section's history is prepended with updateRecord, and an agent section's task state
 *     changes only on the version the pulse read (swapTaskState): the dispatch is claimed before the
 *     task is made, and a finished task is taken off the state before it is folded.
 *   v1.5.1 — 2026-10-04 — A declined agent task frees the section as a failed one does.
 *   v1.5.0 — 2026-09-29 — A source copy inherits the strictest classification of its sources, set as a
 *     rule label after the copy is written; a labelling failure logs a warning (TARGET-082 V4).
 *     readDeliverable names the key it read, so the folded copy knows its source.
 *   v1.4.0 — 2026-09-29 — The gather step searches with a system classification reader, and the derive
 *     step asks useForAi for the sources it sends to the model (TARGET-082).
 *   v1.3.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-08 — A section's dispatched task emits task_assigned. "The running crew picks
 *     it up" was the assumption, and being picked up without polling is what a wake is for.
 *     → pitfalls §58
 *   v1.2.0 — 2026-08-17 — The due-scan runs on the value-free meta projection and fetches only the
 *     matched config records (was: 10,000 full organism.* values per tick, +151..230 MB/run measured
 *     on production).
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 4: a derived section carries the provenance record the
 *     completion already minted. A living document derives itself on a cadence with nobody present,
 *     which is exactly the case where the origin has to be recorded rather than remembered.
 *   v1.0.0 — 2026-06-21 — Phase 3: unattended self-fulfilled pulse + cadence/guards.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, MemoryRecord, AgentTaskRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { Locale } from '../../i18n.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { recipientLocale } from '../notifications/recipient-words.js';
import { logger } from '../../utils/logger.js';
import { pausedAccountSkip } from '../account/paused.js';
import { localAccountName, isGEAI, ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { agentScopesNow } from '../../auth/effective-scopes.js';
import { readsAsOwner, ownerScopeView } from '../owner-scope/scope-read.js';
import { callerFromAuth, agentSessionCaller, type CallerContext } from '../caller-context.js';
import { watchAccount } from '../ai/account-watch.js';
import { completeForOwner, AiCompletionError } from '../ai/completion.js';
import { modelsOfAiCall } from '../ai/call-models.js';
import { modelsOfCall, type ModelsOfCall } from '../ai-record/models-of-call.js';
import { librarianSearch } from '../discovery/librarian.js';
import { systemReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { keepDecisionOverNodeWrite } from '../content/risk-node-write.js';
import { inheritSourceLabels, type SourceCopy } from './internal/source-labels.js';
import type { PushService } from '../notifications/push.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { sendMail } from '../mail-gate.js';
import type { EmailService } from '../email.js';
import { emitDelivery } from '../event-bus.js';
import { OWNER_CALLER } from '../ai/caller-context.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { settleWriteTally } from '../value/write-tally-buffer.js';
import { livingSpendHold, pulseSpender, spenderOfOtherAccount } from './pulse-spend.js';
import {
  addLedger, addRefusalNote, addSrc, appendHistory, checkFit, configKey, pendingKey, plannedPulseWrites, PulseQuotaStop, quotaStopRecord,
  refusedBefore, slotKey, swapTaskState, taskStateKey, upsert, wsRoot, type Loc, type PulseDeps, type QuotaStopRecord,
} from './internal/pulse-store.js';

/** Optional notify services for stop/retire alerts (web-push + email). The in-UI retired badge + ledger
 *  are written regardless; these are the extra out-of-app nudges. */
export interface LivingNotify { push?: PushService; email?: EmailService }

// Organism and workspace ids hold no dot (services/place/write-guards.ts KEY_RE); `[^.]+` keeps the match
// linear where two lazy `.+?` around `.w.` backtracked polynomially (code scanning 1784).
const CONFIG_RE = /^organism\.([^.]+)\.w\.([^.]+)\.living\.([^.]+)\.latest$/;
const MAX_PER_SCAN = 25;           // safety cap per scheduler tick
/** What chooses the model of the pulse's calls: the owner's own AI, with nobody else asking. */
const LIVING_CALL = { appId: 'living', caller: OWNER_CALLER.caller };
const DERIVE_SYSTEM =
  'You maintain ONE section of a living document. Rewrite the section so it is current, concise and well-organized, using ONLY the sources provided. Keep strictly to the section scope. Output clean markdown only — no preamble. Cite sources inline as 〔origin〕 where useful. Do not invent facts beyond the sources.';

/** How long a dispatch claim on an agent section stands before a later pulse may take it over. */
const DISPATCH_CLAIM_MS = 10 * 60 * 1000;

/** How many ledger lines a document keeps. The page reads the newest 20 (living.js listLedger). */
export const LEDGER_KEEP = 200;

/**
 * Remove all but the newest LEDGER_KEEP ledger lines of one document. Each pulse writes a line per
 * section, the cadence is the config's own, and a held spend still writes them, so a document with no
 * bound filled its holder's namespace past the key ceiling (F-17b46664c9). A line's key carries the time
 * it was written in milliseconds, so key order is time order. Best-effort.
 */
async function trimLedger(storage: Storage, ownerGaii: string, loc: Loc): Promise<void> {
  try {
    const lines = await storage.listMemoryMeta(ownerGaii, { prefix: `${wsRoot(loc)}.living-ledger.${loc.docId}__` });
    if (lines.length <= LEDGER_KEEP) return;
    const old = lines.map(l => l.key).sort().slice(0, lines.length - LEDGER_KEEP);
    await storage.bulkDeleteMemory(old.map(key => ({ ownerGaii, key })));
  } catch (err) { logger.warn('living-pulse: the ledger was not trimmed', { error: String(err) }); }
}

/**
 * What the owner is told when a document stops, in their language. evaluateStop writes the reason in
 * English; its three forms are read here as the page reads them (views/profile/living-tab.js
 * stopSentence), and a reason written another way is said as it stands.
 */
export function stopWords(lang: Locale, title: string, reason: string): { subject: string; body: string; reason: string } {
  const say = (en: string, fi: string, es: string): string => ({ en, fi, es })[lang];
  const max = /^reached max pulses \((\d+)\)$/.exec(reason);
  const until = /^reached end date \((.+)\)$/.exec(reason);
  const met = /^condition met: ([\s\S]*)$/.exec(reason);
  const why = max ? say(`It has been updated ${max[1]} times, the most you set.`, `Dokumentti on päivitetty ${max[1]} kertaa, joka on asettamasi enimmäismäärä.`, `Se actualizó ${max[1]} veces, el máximo que fijaste.`)
    : until ? say(`It reached its end date, ${calendarDayText(until[1], 'en')}.`, `Dokumentin päättymispäivä oli ${calendarDayText(until[1], 'fi')}.`, `Llegó a su fecha de fin, el ${calendarDayText(until[1], 'es')}.`)
      : met ? say(`The condition you set was met: ${met[1]}`, `Asettamasi ehto täyttyi: ${met[1]}`, `Se cumplió la condición que fijaste: ${met[1]}`)
        : reason;
  return {
    subject: say(`Your living document "${title}" stopped updating`, `Elävä dokumenttisi "${title}" lakkasi päivittymästä`, `Tu documento vivo "${title}" dejó de actualizarse`),
    body: `${say(`Your living document "${title}" is no longer updated.`, `Elävää dokumenttiasi "${title}" ei enää päivitetä.`, `Tu documento vivo "${title}" ya no se actualiza.`)} ${why}`,
    reason: why,
  };
}

/** Web-push + email when a living document retires (best-effort; in addition to the UI retired badge). */
async function notifyStop(services: LivingNotify | undefined, storage: Storage, ownerGaii: string, title: string, reason: string): Promise<void> {
  if (!services) return;
  const words = stopWords(await recipientLocale(storage, ownerGaii), title, reason);
  try {
    if (services.push?.enabled) {
      // Named by the document's own title and said in the owner's language, the reason too.
      await services.push.sendNotification(localAccountName(ownerGaii), {
        title: `Your living document "${title}" stopped updating`, body: words.reason, url: '/v1/profile?tab=living', tag: 'living:retired',
        i18n: { title: { key: 'living_retired.title', vars: { title } } },
      });
    }
  } catch (err) { logger.warn('notifyStop: push best-effort', { error: String(err) }); }
  try {
    if (services.email?.enabled) {
      // Only an address the owner proved (owner-mail-address.ts); the reason can quote the charter's text.
      const account = await storage.getGHII(ownerGaii);
      if (provenOwnerAddress(account)) await sendMail(services.email, { kind: 'owner', account }, { form: 'notification', subject: words.subject, body: words.body });
    }
  } catch (err) { logger.warn('to: email best-effort', { error: String(err) }); }
}

function cadenceMs(charter: Record<string, unknown> | undefined): number {
  const mins = Number((charter as { cadence_minutes?: unknown })?.cadence_minutes);
  if (Number.isFinite(mins) && mins > 0) return mins * 60_000;
  const named = String((charter as { cadence?: unknown })?.cadence || 'daily');
  return ({ hourly: 60, daily: 1440, weekly: 10080 }[named] ?? 1440) * 60_000;
}

/** The slice of a memory row the due-evaluation reads — satisfied by full records AND meta rows,
 *  so the scheduler scan can run on the value-free projection. */
type WsItem = Pick<MemoryRecord, 'key' | 'updatedAt'>;

/** Count workspace activity (user content changed) since `lastMs`, ignoring living-doc machinery. */
function workspaceActivity(wsItems: WsItem[], lastMs: number): { changedSince: number; lastActivityMs: number } {
  let changedSince = 0, lastActivityMs = 0;
  for (const r of wsItems) {
    if (/\.living(-src|-slot|-ledger)?\./.test(r.key) || /\.meta\./.test(r.key)) continue;
    const u = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
    if (u > lastActivityMs) lastActivityMs = u;
    if (u > lastMs) changedSince++;
  }
  return { changedSince, lastActivityMs };
}

/**
 * Is this instance due for an unattended pulse right now? Honours the charter's triggers + guards:
 *   triggers: { kind:'schedule'|'cadence' } | { kind:'activity', changed_gte, since_last_pulse_h_gte? }
 *   guards:   { cadence_floor_h } | { no_workspace_activity_for_h }
 * With no `triggers` declared it falls back to the cadence. `wsItems` = the instance's workspace memory.
 */
function evaluateDue(cfg: Record<string, unknown>, wsItems: WsItem[], now = Date.now()): boolean {
  const status = (cfg.status as Record<string, unknown>) || {};
  if (status.paused === true || status.health === 'retired') return false;
  const charter = (cfg.charter as Record<string, unknown>) || {};
  const lastMs = status.last_pulse ? new Date(status.last_pulse as string).getTime() : 0;
  const hoursSince = lastMs ? (now - lastMs) / 3.6e6 : Infinity;
  const { changedSince, lastActivityMs } = workspaceActivity(wsItems, lastMs);
  const hoursSinceActivity = lastActivityMs ? (now - lastActivityMs) / 3.6e6 : Infinity;

  // Guards suppress even when a trigger matches.
  const guards = Array.isArray(charter.guards) ? charter.guards as Array<Record<string, unknown>> : [];
  for (const g of guards) {
    if (typeof g.cadence_floor_h === 'number' && hoursSince < g.cadence_floor_h) return false;
    if (typeof g.no_workspace_activity_for_h === 'number' && hoursSinceActivity > g.no_workspace_activity_for_h) return false;
  }

  const triggers = Array.isArray(charter.triggers) ? charter.triggers as Array<Record<string, unknown>> : null;
  if (!triggers || !triggers.length) return (now - lastMs) >= cadenceMs(charter);   // cadence fallback
  for (const tr of triggers) {
    if (tr.kind === 'schedule' || tr.kind === 'cadence') {
      if ((now - lastMs) >= cadenceMs(charter)) return true;
    } else if (tr.kind === 'activity') {
      const n = Number(tr.changed_gte) || 1;
      const ageH = Number(tr.since_last_pulse_h_gte) || 0;
      if (changedSince >= n && hoursSince >= ageH) return true;
    }
  }
  return false;
}

/**
 * Does the principal holding this config read the owner's identity set as the owner does? The
 * owner's own GHII does; an agent does when it holds memory:read-as-owner now (the rule readsAsOwner
 * states, asked of the agent's grant as every request of it reads that grant, because an unattended
 * pulse has no session: a private read an operator service lost is not read with here either);
 * an ecosystem app and any other holder do not. The config is found under whichever namespace holds
 * it, and an agent of the owner may write one there.
 */
async function holderReadsAsOwner(storage: Storage, holder: string): Promise<boolean> {
  if (isGEAI(holder)) return false;
  // A GHII names no agent; anything naming one is an agent, or not a principal at all.
  if (!holder.includes('#')) return true;
  if (parseGAII(holder) === null) return false;
  const scopes = await agentScopesNow(storage, holder);
  return readsAsOwner({ kind: 'agent', has: (word: string) => scopeIsCovered(scopes, word) });
}

/**
 * Whose reach the pulse reads with for this config: its holder, except that a config held under the
 * owner's own identity and written last by an agent of that owner that does not read as the owner is
 * read with that agent's reach. An agent holding memory:write-as-owner (Full access covers it) writes
 * there, and memory:read-as-owner is outside every wildcard, so the holder's namespace alone handed the
 * agent the owner's whole material (secaudit2026oct26, living-pulse.holderReadsAsOwner.authority-from-
 * namespace-not-writer). The record carries no writer; the memory write tally does (services/data-map/
 * write-tally-buffer.ts: every write door records its writer per key), and its pending counts are
 * flushed first so the latest writer is current. The owner's own write after the agent's is the
 * owner's own act and gives the reach back; an agent holding the tick, an app (its writes are the
 * owner's identity) and a config with no tally row read as before.
 */
async function pulseReader(storage: Storage, config: AimeatConfig, holder: string, key: string): Promise<string> {
  if (isGEAI(holder) || holder.includes('#')) return holder;
  await settleWriteTally({ ownerGaii: holder, key });
  const owner = localAccountName(holder);
  const rows = (await storage.listMemoryWriteTally({ ownerGaii: holder, key })).filter((r) => {
    if (r.writerPrincipal === holder) return true;
    // An app grant of this owner, recorded as the app since 2026-10-31 (value/tally-writer.ts): its
    // writes are the owner's identity, so it reads as the holder, as it did when it was recorded so.
    if (isGEAI(r.writerPrincipal)) return localAccountName(r.writerPrincipal) === owner;
    const agent = parseGAII(r.writerPrincipal);
    return !!agent && agent.owner === owner && agent.node === config.nodeId;
  });
  const latest = rows.reduce<typeof rows[number] | null>((a, r) => (!a || r.lastAt > a.lastAt ? r : a), null);
  if (!latest || latest.writerPrincipal === holder || isGEAI(latest.writerPrincipal)) return holder;
  return (await holderReadsAsOwner(storage, latest.writerPrincipal)) ? holder : latest.writerPrincipal;
}

/**
 * The config's holder as the caller the organism read rule asks (organismReadableRecords, through
 * librarianSearch): the owner's GHII as the owner in person, an agent with the scopes it holds now, an
 * ecosystem app with none. An unattended pulse has no session, so the holder's grant stands in for
 * one, as holderReadsAsOwner reads it. Without this the gather copied records of an organism that
 * does not admit the holding agent into its namespace (secaudit 2026-10, the v57 shape).
 */
async function holderCaller(storage: Storage, config: AimeatConfig, holder: string): Promise<CallerContext> {
  const owner = localAccountName(holder);
  if (isGEAI(holder)) return callerFromAuth({ sub: holder, owner, roles: ['ecosystem'], scopes: [] }, config.nodeId, storage);
  if (!holder.includes('#')) return callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, config.nodeId, storage);
  const scopes = parseGAII(holder) === null ? [] : await agentScopesNow(storage, holder);
  return agentSessionCaller(holder, owner, scopes, config.nodeId, storage);
}

/**
 * The source copies of a document: the holder's own, as the pulse writes them (addSrc) and the page
 * lists them. Read across every owner, they took another member's copies at the same workspace key, so
 * a member's document of the same id was derived from the other member's private material, and a
 * member could plant sources into the holder's document (F-33a4da11f8).
 */
async function sourcesOf(storage: Storage, holder: string, loc: Loc): Promise<MemoryRecord[]> {
  return storage.listMemory(holder, { prefix: `${wsRoot(loc)}.living-src.${loc.docId}__`, limit: 500 });
}

/** Create a queued offer task for a section's agent (fire-and-forget; the running crew picks it up). */
async function dispatchAgentTask(storage: Storage, config: AimeatConfig, ownerGaii: string, agentName: string, offerId: string, query: string): Promise<string> {
  const ownerName = localAccountName(ownerGaii);
  const agentGaii = `${agentName}#${ownerName}@${config.nodeId}`;
  const now = new Date().toISOString();
  const record: AgentTaskRecord = {
    id: randomUUID(), agentGaii, ownerGaii,
    title: query.length > 80 ? query.slice(0, 80) + '…' : query,
    description: query,
    scope: [{ name: 'kind', value: 'offer', type: 'text' }, { name: 'offer_id', value: offerId, type: 'text' }],
    rules: [], verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [],
    status: 'queued', createdAt: now, updatedAt: now,
  };
  await storage.createAgentTask(record);
  // "The running crew picks it up" was the assumption, and picking up is exactly what a wake saves
  // an agent from having to do. Without this the section's task waits for the next poll. → pitfalls §58
  emitDelivery({ target: agentGaii, kind: 'task_assigned', id: record.id, payload: record });
  return record.id;
}

/** Read a completed task's deliverable from the agent's memory (deliverableKey, then task tag, then
 *  longest *output value) — mirrors the client getDeliverableContent. Answers the text and the agent
 *  memory key it came from (the copy's source for classification). `shown` says which of the agent's
 *  records the config's holder may read (holderReadsAsOwner); a record it may not read is skipped. */
async function readDeliverable(
  storage: Storage, task: AgentTaskRecord, shown: (m: MemoryRecord) => boolean,
): Promise<{ text: string; key: string } | null> {
  if (task.deliverableKey) {
    const m = await storage.getMemory(task.agentGaii, task.deliverableKey);
    if (m?.value != null && shown(m)) return { text: typeof m.value === 'string' ? m.value : JSON.stringify(m.value, null, 2), key: m.key };
  }
  const items = (await storage.listMemory(task.agentGaii)).filter(shown);
  const tag = `task:${task.id}`;
  const cand = items.filter(i => (i.tags || []).includes(tag) || /latest_output$/.test(i.key));
  const pick = cand.sort((a, b) => (typeof b.value === 'string' ? b.value.length : 0) - (typeof a.value === 'string' ? a.value.length : 0))[0];
  if (!pick?.value) return null;
  return { text: typeof pick.value === 'string' ? pick.value : JSON.stringify(pick.value, null, 2), key: pick.key };
}

/** A task of the holder's account, done by an agent of that account on this node. */
function ownTask(config: AimeatConfig, holder: string, task: AgentTaskRecord): boolean {
  const account = localAccountName(holder);
  const agent = parseGAII(task.agentGaii);
  return localAccountName(task.ownerGaii) === account && !!agent && agent.owner === account && agent.node === config.nodeId;
}

/** Handle an agent-backed section across pulses: dispatch a task, wait, then fold its deliverable.
 *  Returns 'folded' when a deliverable was just added (so the caller re-derives), else dispatched/
 *  waiting/failed (caller skips derive this pulse). */
async function handleAgentSection(
  storage: Storage, config: AimeatConfig, ownerGaii: string, loc: Loc,
  sec: Record<string, unknown>, slot: string, charter: { scope?: string }, readsAll: boolean,
  /** Whose reach the fold reads with (pulseReader): the holder, or the agent that wrote the config. */
  reader: string = ownerGaii,
): Promise<'dispatched' | 'waiting' | 'failed' | 'folded'> {
  const deps: PulseDeps = { storage, config };
  const [agentName, offerId] = String(sec.agent).split('/');
  const stateKey = taskStateKey(loc, slot);
  const stateRec = await storage.getMemory(ownerGaii, stateKey);
  const state = stateRec?.value as { taskId?: string; claimedAt?: string } | undefined;
  const taskId = state?.taskId;
  // Every change of the task state is written on the version this pulse read (swapTaskState), so of
  // two pulses at once one takes the step (fold, end or dispatch) and the other answers 'waiting'.
  const written = { version: (stateRec?.version ?? 0) + 1, createdAt: stateRec?.createdAt };
  const clear = () => swapTaskState(deps, ownerGaii, stateKey, stateRec, { taskId: null });

  if (taskId) {
    const task = await storage.getAgentTask(taskId);
    // The state is a record of the holder's workspace that a writer can set, so it may name any task id.
    // The pulse dispatches only for the holder's own agents (dispatchAgentTask), so a task of another
    // account, or done by an agent of another account, ends the section as a missing one (F-8d2bc38bf3).
    if (!task || !ownTask(config, ownerGaii, task)) { await clear(); return 'failed'; }
    if (task.status === 'done') {
      if (!await clear()) return 'waiting';
      try {
        const content = await readDeliverable(storage, task, m => ownerScopeView([m], reader, readsAll).length > 0);
        if (content) {
          const key = await addSrc(deps, ownerGaii, loc, slot, { text: content.text, origin: task.deliverableKey || `task:${task.id}`, producer: task.agentGaii });
          await inheritSourceLabels({ storage, config }, ownerGaii, [{ key, sources: [memoryTarget(task.agentGaii, content.key)] }]);
        }
        await addLedger(deps, ownerGaii, loc, { event: 'agent-folded', slot });
        return content ? 'folded' : 'failed';
      } catch (err) {
        // The fold did not finish: the task goes back on the state, so a later pulse folds it.
        await swapTaskState(deps, ownerGaii, stateKey, written, state as Record<string, unknown>);
        throw err;
      }
    }
    // A declined task wrote nothing, so for this section it ends like a failed one.
    if (task.status === 'failed' || task.status === 'declined' || task.status === 'stalled') {
      if (!await clear()) return 'waiting';
      await addLedger(deps, ownerGaii, loc, { event: 'agent-failed', slot });
      return 'failed';
    }
    return 'waiting';   // queued / active
  }

  // The dispatch is claimed before the task is made. A claim younger than DISPATCH_CLAIM_MS is
  // another pulse dispatching; an older one is left from a dispatch that stopped, and is taken over.
  if (state?.claimedAt && Date.now() - Date.parse(state.claimedAt) < DISPATCH_CLAIM_MS) return 'waiting';
  if (!await swapTaskState(deps, ownerGaii, stateKey, stateRec, { taskId: null, claimedAt: new Date().toISOString() })) return 'waiting';
  const query = `${sec.section}. ${sec.desc || ''} Context: ${charter.scope || ''}`.trim();
  let newId: string;
  try {
    newId = await dispatchAgentTask(storage, config, ownerGaii, agentName, offerId, query);
  } catch (err) {
    await swapTaskState(deps, ownerGaii, stateKey, written, { taskId: null });
    throw err;
  }
  if (!await swapTaskState(deps, ownerGaii, stateKey, written, { taskId: newId, agent: agentName, offerId, createdAt: new Date().toISOString() })) {
    logger.warn('living-pulse: the dispatch claim was taken over before the task id was written', { slot, taskId: newId });
  }
  await addLedger(deps, ownerGaii, loc, { event: 'agent-dispatched', slot, agent: agentName });
  return 'dispatched';
}

/** What a pulse has done so far, and the section it is at: read by the stop on the holder's limits, which may come part way. */
interface PulseProgress { derived: number; costUsd: number; slot?: string }

/** How long a section whose text was larger than one value may hold waits before the model writes it again. */
const TOO_LARGE_RETRY_MS = 24 * 3_600_000;

/**
 * Write the config's status on the config as it is stored now, on its version: the owner may have paused
 * it, edited its sections or published over it while the sections were derived, and the pulse changes only
 * its status. Written from the copy read at scan time, the config took back the pause, so the document
 * went on pulsing and spending the owner's AI (F-3d0a615899). A config deleted meanwhile stays deleted.
 */
async function writeStatus(
  deps: PulseDeps, ownerGaii: string, loc: Loc, cfg: Record<string, unknown>, nextStatusOf: (status: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const { storage } = deps;
  let before: unknown = cfg;
  let nextCfg = null as Record<string, unknown> | null;
  await updateMemoryRecord(storage, ownerGaii, configKey(loc), (rec) => {
    const cur = rec?.value;
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return UNCHANGED;
    const stored = cur as Record<string, unknown>;
    before = stored;
    nextCfg = { ...stored, status: nextStatusOf((stored.status as Record<string, unknown>) || {}) };
    return { value: nextCfg };
  });
  if (nextCfg) await keepDecisionOverNodeWrite(deps, [{ subject: { kind: 'memory', owner: ownerGaii, key: configKey(loc) }, before, after: nextCfg, own: ['status'] }]);
}

/**
 * Pulse one instance: self-fulfilled sections + agent sections (dispatch → fold next pulse).
 *
 * The holder's memory limits are asked before the pulse reads, asks an agent or calls the model, over the
 * keys it writes at least, and each write asks again with its own value (./internal/pulse-store.ts). A
 * pulse that does not fit stops: its status gets `quota_exceeded` and its ledger one line, and nothing else
 * is written. It wrote past the limits, which every other write of the holder answers to (security review
 * U5, decision 17). The status's `last_pulse` is the time of the try, so the cadence holds until the next
 * one, and the try is not counted in `pulses`. A pulse that fits takes `quota_exceeded` off.
 *
 * `quota_exceeded` names the write that had no room, and the next pulse asks for that room before it calls
 * the model, so a full account does not pay for a text on every cadence. The end date of the document
 * retires it also when it is stopped. A value that is too large by itself fails its own section and the
 * others are written; when no section was written, the pulse stops on it.
 */
export async function pulseInstanceServer(
  storage: Storage, config: AimeatConfig, ownerGaii: string, loc: Loc, cfg: Record<string, unknown>,
  services?: LivingNotify,
): Promise<{ derived: number; costUsd: number; retired: boolean }> {
  const deps: PulseDeps = { storage, config };
  // Erased while a section is derived: no further section is asked for and the document is not written back.
  const account = watchAccount(storage, ownerGaii);
  const progress: PulseProgress = { derived: 0, costUsd: 0 };
  try {
    return await pulseSections(deps, ownerGaii, loc, cfg, account, progress, services);
  } catch (e) {
    if (!(e instanceof PulseQuotaStop)) throw e;
    await account.mustBeThere();
    const { refusal } = e;
    const sections = Array.isArray(cfg.template) ? cfg.template as Array<Record<string, unknown>> : [];
    const ended = endDateReached((cfg.charter as Record<string, unknown>) || {});
    await writeStatus(deps, ownerGaii, loc, cfg, status => ({
      ...status,
      version: (Number(status.version) || 1) + 1,
      last_pulse: new Date().toISOString(),
      cost: Number(((Number(status.cost) || 0) + progress.costUsd).toFixed(4)),
      // Refused before the first section: the write an earlier pulse had no room for stays named.
      quota_exceeded: progress.slot === undefined
        ? { ...refusedBefore(status, sections), code: refusal.code, message: refusal.message, at: new Date().toISOString() }
        : e instanceof TooLargeStop ? e.record : quotaStopRecord(e, progress.slot),
      ...(ended ? { health: 'retired', retired_reason: ended } : {}),
    }));
    await addRefusalNote(storage, ownerGaii, loc, refusal);
    await trimLedger(storage, ownerGaii, loc);
    if (ended) await notifyStop(services, storage, ownerGaii, String(cfg.title || 'Living document'), ended);
    return { derived: progress.derived, costUsd: progress.costUsd, retired: !!ended };
  }
}

/** A pulse in which no section was written, because one of them is larger than one value may hold. */
class TooLargeStop extends PulseQuotaStop {
  constructor(readonly record: QuotaStopRecord) { super({ status: 413, code: 'QUOTA_EXCEEDED', message: record.message, index: 0 }); }
}

/** The sections and the status of one pulse; throws PulseQuotaStop when a write does not fit the holder's limits. */
async function pulseSections(
  deps: PulseDeps, ownerGaii: string, loc: Loc, cfg: Record<string, unknown>, account: ReturnType<typeof watchAccount>,
  progress: PulseProgress, services?: LivingNotify,
): Promise<{ derived: number; costUsd: number; retired: boolean }> {
  const { storage, config } = deps;
  const ownerName = localAccountName(ownerGaii);
  const charter = (cfg.charter as { scope?: string; trust?: { derive?: string } }) || {};
  const gated = charter.trust?.derive === 'gated';
  const sections = Array.isArray(cfg.template) ? cfg.template as Array<Record<string, unknown>> : [];
  const rendered: string[] = [];
  // The stop question sends the sections written now, so it may use only the models that wrote each of them.
  const stopModels = modelsOfCall();
  const before = refusedBefore(cfg.status, sections);
  const maxValueBytes = config.memoryMaxValueSizeKb * 1024;
  await checkFit(deps, ownerGaii, plannedPulseWrites(loc, sections, gated,
    before && !before.too_large ? { key: before.key, bytes: Math.min(before.bytes, maxValueBytes) } : undefined));
  // The sections that failed on the size of one value, and the last of those refusals for the status.
  const notWritten: Array<{ event: string; slot: string; error: string }> = [];
  let tooLarge = undefined as QuotaStopRecord | undefined;
  const failSection = (event: string, slot: string, record: QuotaStopRecord): void => {
    notWritten.push({ event, slot, error: record.message });
    tooLarge = record;
  };
  // Read with the authority of whoever holds the config, never more (secaudit 2026-10, v51), and of
  // the agent that wrote it last when that agent may read less (pulseReader; secaudit2026oct26).
  const reader = await pulseReader(storage, config, ownerGaii, configKey(loc));
  const readsAll = await holderReadsAsOwner(storage, reader);
  // ...and with the organism rule the reader meets on GET /v1/memory/:key (secaudit 2026-10, v57 shape).
  const organismCaller = await holderCaller(storage, config, reader);
  // Decided when the first section reaches the model, so a pulse with nothing to derive reads nothing.
  let spendHold: Awaited<ReturnType<typeof livingSpendHold>> | undefined;
  // A config a member of another account published over last is not read for, dispatched for or
  // derived for until the owner allows it with one press or saves it again (living-pulse-spend.ts):
  // the gather would copy the owner's material into the shared workspace for that member's sections.
  const latestSpender = await pulseSpender({ storage, config }, ownerGaii, configKey(loc));
  const foreignWriter = !!latestSpender && spenderOfOtherAccount({ storage, config }, ownerGaii, latestSpender);
  if (foreignWriter) spendHold = await livingSpendHold({ storage, config }, ownerGaii, configKey(loc), String(cfg.title || 'Living document'), cfg);

  for (const sec of sections) {
    await account.mustBeThere();
    const slot = String(sec.slot);
    progress.slot = slot;
    if (foreignWriter && spendHold) {
      await addLedger(deps, ownerGaii, loc, { event: 'derive-waiting', slot, request_id: spendHold.requestId, declined: spendHold.declined });
      continue;
    }
    if (sec.agent) {
      // Agent-backed section: dispatch a task, then fold its deliverable on a later pulse.
      let r: Awaited<ReturnType<typeof handleAgentSection>>;
      try {
        r = await handleAgentSection(storage, config, ownerGaii, loc, sec, slot, charter, readsAll, reader);
      } catch (e) {
        // The deliverable is larger than one value may hold. Its task stays on the state for a later pulse.
        if (!(e instanceof PulseQuotaStop) || !e.ofOneValue) throw e;
        failSection('agent-failed', slot, quotaStopRecord(e, slot));
        continue;
      }
      if (r !== 'folded') continue;   // dispatched / waiting / failed → nothing new to derive this pulse
    } else {
      // 1. Gather from the owner's own material.
      const copies: SourceCopy[] = [];
      try {
        const { hits } = await librarianSearch(storage, config, {
          // The pulse is the node's own work for the config's holder, so it reads the owner's
          // identity set as that holder may (holderReadsAsOwner; services/owner-scope/scope-read.ts): all of
          // it for the owner, the visible part for an agent without memory:read-as-owner.
          ownerName, fanOutOwner: true, readsAll, viewerGaii: reader,
          query: `${sec.section} ${charter.scope || ''}`.trim(), limit: 5, scope: 'own',
          // The pulse runs with no caller; what it hands the model passes useForAi at the model.
          reader: systemReader({ storage, config }, ownerGaii),
          // The model is an AI of the holder's: what is held from those is held from it.
          riskReader: { principal: reader, ownerGhii: ownerGhiiOf(reader), inPerson: false },
          organismCaller,
        });
        const items = await sourcesOf(storage, ownerGaii, loc);
        const seen = new Set(items.map(i => (i.value as { origin?: string })?.origin).filter(Boolean));
        for (const h of hits) {
          if (h.held || h.key === configKey(loc) || seen.has(h.key)) continue;
          const key = await addSrc(deps, ownerGaii, loc, slot, { text: h.snippet || h.title || h.key, origin: h.key, producer: h.producer || null });
          copies.push({ key, sources: [memoryTarget(h.ownerGaii, h.key)] });
        }
      } catch (err) {
        // A copy past the holder's limits stops the pulse; the copies written before it are labelled first.
        if (err instanceof PulseQuotaStop && !err.ofOneValue) { await inheritSourceLabels({ storage, config }, ownerGaii, copies); throw err; }
        logger.warn('charter: gather best-effort', { error: String(err) });
      }
      // Every copy written above, also when a later write failed, takes the strictest label of what
      // it was copied from (V4). inheritSourceLabels never throws.
      await inheritSourceLabels({ storage, config }, ownerGaii, copies);
    }

    // 2. Re-derive from active sources.
    const items = await sourcesOf(storage, ownerGaii, loc);
    type Src = { slot?: string; text?: string; origin?: string; active?: boolean; id?: string };
    const activeRecs = items.filter(i => (i.value as Src)?.slot === slot && (i.value as Src).active !== false);
    const active = activeRecs.map(i => i.value as Src);
    if (!active.length) continue;
    // The owner's AI is called for the owner's own config or a writer that may use it (ai:use);
    // otherwise the owner is asked once and the section waits (living-pulse-spend.ts).
    if (spendHold === undefined) spendHold = await livingSpendHold({ storage, config }, ownerGaii, configKey(loc), String(cfg.title || 'Living document'), cfg);
    if (spendHold) {
      await addLedger(deps, ownerGaii, loc, { event: 'derive-waiting', slot, request_id: spendHold.requestId, declined: spendHold.declined });
      continue;
    }
    const target = gated ? pendingKey(loc, slot) : slotKey(loc, slot);
    // The last text of this section was larger than one value may hold: the model is not paid for the next one yet.
    if (before?.too_large && before.key === target && before.bytes > maxValueBytes && Date.now() - Date.parse(before.at) < TOO_LARGE_RETRY_MS) {
      failSection('derive-failed', slot, { ...before, too_large: true });
      continue;
    }
    try {
      // The sources go to a model: the classification component decides first (TARGET-082). A
      // refusal fails this derive the way any other failure does, into the ledger.
      const models = modelsOfAiCall(storage, config, ownerGaii, LIVING_CALL);
      await systemReader({ storage, config }, ownerGaii).useForAi(activeRecs.map(i => memoryTarget(i.ownerGaii, i.key)), { capability: 'text', models });
      const srcList = active.map(s => `- ${s.text}${s.origin ? ` 〔${s.origin}〕` : ''}`).join('\n');
      const prompt = `Section: ${sec.section}\nScope: ${sec.desc || ''}\nDocument scope: ${charter.scope || ''}\n\nSources:\n${srcList}\n\nWrite the section.`;
      // The node's pulse writes the owner's living document with nobody else asking.
      const r = await completeForOwner(storage, config, ownerGaii, { prompt, systemPrompt: DERIVE_SYSTEM, ...LIVING_CALL, models, besideRunning: true });
      stopModels.hold(models.allows);
      await account.mustBeThere();
      progress.costUsd += r.usage.costUsd || 0;
      const md = (r.content || '').trim();
      const der = { slot, markdown: md, derivedFrom: active.map(s => s.id), producedAt: new Date().toISOString(), producedBy: 'pulse', pending: gated };
      // The completion above already minted an observed record (the node watched the model
      // produce these bytes), so it is CARRIED rather than re-derived. `gated` parks the text for
      // a human to approve — and approving is not yet reading the substance, so the record keeps
      // humanInvolvement 'none' until somebody actually reviews it.
      await upsert(deps, ownerGaii, target, der, r.provenance?.id);
      if (!gated) await appendHistory(deps, ownerGaii, loc, slot, { markdown: md, producedAt: der.producedAt, producedBy: 'pulse', derivedFrom: der.derivedFrom });
      await addLedger(deps, ownerGaii, loc, { event: gated ? 'pending' : 'slot-derived', slot, sources: active.length });
      rendered.push(`## ${sec.section}\n\n${md}`);
      progress.derived++;
    } catch (e) {
      if (e instanceof PulseQuotaStop) {
        if (!e.ofOneValue) throw e;
        failSection('derive-failed', slot, quotaStopRecord(e, slot));
        continue;
      }
      await account.mustBeThere();
      await addLedger(deps, ownerGaii, loc, { event: 'derive-failed', slot, error: String((e as Error).message || e) });
      if (e instanceof AiCompletionError && (e.code === 'NO_OPENROUTER_KEY' || e.code === 'NO_API_KEY')) break;  // no key → stop this instance
    }
  }

  if (tooLarge && !progress.derived) throw new TooLargeStop(tooLarge);
  for (const line of notWritten) await addLedger(deps, ownerGaii, loc, line);

  // 3. Update status (+ evaluate stop conditions → retire).
  const pulses = (Number(((cfg.status as Record<string, unknown>) || {}).pulses) || 0) + 1;
  const stopReason = await evaluateStop(storage, config, ownerGaii, charter as Record<string, unknown>, rendered.join('\n\n'), pulses, stopModels);
  await account.mustBeThere();
  const nextStatusOf = (status: Record<string, unknown>): Record<string, unknown> => {
    const next: Record<string, unknown> = {
      ...status,
      version: (Number(status.version) || 1) + 1,
      pulses: (Number(status.pulses) || 0) + 1,
      last_pulse: new Date().toISOString(),
      health: stopReason || status.health === 'retired' ? 'retired' : 'green',
      cost: Number(((Number(status.cost) || 0) + progress.costUsd).toFixed(4)),
    };
    if (stopReason) next.retired_reason = stopReason;
    // The question the sections wait on, for the writer and the page to read; gone once the AI may run.
    if (spendHold?.requestId) next.ai_spend_request = spendHold.requestId;
    else if (spendHold === null) delete next.ai_spend_request;
    // A pulse that fit ends an earlier stop on the holder's limits.
    if (tooLarge) next.quota_exceeded = tooLarge;
    else delete next.quota_exceeded;
    return next;
  };
  await writeStatus(deps, ownerGaii, loc, cfg, nextStatusOf);
  await addLedger(deps, ownerGaii, loc, { event: 'pulse', slots: progress.derived, costUsd: Number(progress.costUsd.toFixed(4)) });
  await trimLedger(storage, ownerGaii, loc);
  if (stopReason) {
    await addLedger(deps, ownerGaii, loc, { event: 'retired', reason: stopReason });
    await notifyStop(services, storage, ownerGaii, String(cfg.title || 'Living document'), stopReason);
  }
  return { derived: progress.derived, costUsd: progress.costUsd, retired: !!stopReason };
}

/** The reason to retire when one stop condition's end date is past, else null. */
const pastEndDate = (s: Record<string, unknown>): string | null =>
  (typeof s.until === 'string' && Date.now() > new Date(s.until).getTime() ? `reached end date (${s.until})` : null);

/** The end date of the charter that is past, as a reason to retire. Needs no model and no text. */
function endDateReached(charter: Record<string, unknown>): string | null {
  const stop = Array.isArray(charter.stop) ? charter.stop as Array<Record<string, unknown>> : [];
  return stop.map(pastEndDate).find(r => r !== null) ?? null;
}

/** Evaluate the charter's stop conditions after a pulse. Returns a reason string if the document
 *  should retire, else null. Supports deterministic stops (max_pulses, until) + an optional
 *  natural-language `stop_when` judged by the owner's AI ("good enough"). */
async function evaluateStop(
  storage: Storage, config: AimeatConfig, ownerGaii: string,
  charter: Record<string, unknown>, renderedDoc: string, pulses: number, models: ModelsOfCall,
): Promise<string | null> {
  const stop = Array.isArray(charter.stop) ? charter.stop as Array<Record<string, unknown>> : [];
  for (const s of stop) {
    if (typeof s.max_pulses === 'number' && pulses >= s.max_pulses) return `reached max pulses (${s.max_pulses})`;
    const ended = pastEndDate(s);
    if (ended) return ended;
  }
  const stopWhen = typeof charter.stop_when === 'string' ? charter.stop_when.trim() : '';
  if (stopWhen && renderedDoc.trim()) {
    try {
      const r = await completeForOwner(storage, config, ownerGaii, {
        prompt: `Stop condition: ${stopWhen}\n\nCurrent document:\n${renderedDoc.slice(0, 12000)}\n\nIs the stop condition met? Answer only YES or NO.`,
        systemPrompt: 'You judge whether a living document has met its stop condition. Answer with only YES or NO.',
        ...LIVING_CALL, models, besideRunning: true,
      });
      if (/^\s*yes\b/i.test(r.content || '')) return `condition met: ${stopWhen}`;
    } catch (err) { logger.warn('evaluateStop: judge best-effort; do not retire on error', { error: String(err) }); }
  }
  return null;
}

function pulseRecord(rec: { key: string }): Loc | null {
  const m = CONFIG_RE.exec(rec.key);
  return m ? { orgId: m[1], wsId: m[2], docId: m[3] } : null;
}

/** Scan ALL owners' living instances and pulse the due ones (scheduler entrypoint).
 *  Memory trace 2026-08-17: this used to load 10,000 full `organism.*` VALUES per tick just to find
 *  a handful of living-configs — +151..230 MB of native churn per run. The meta projection carries
 *  everything the due-evaluation reads (key + updatedAt); only the matched config records are fetched. */
export async function scanAllDue(storage: Storage, config: AimeatConfig, services?: LivingNotify): Promise<void> {
  // Every organism key, page after page: one window of 10,000 left every document past it unpulsed
  // once the node held more (F-5c5e9d84f6). Each page begins after the last row of the one before.
  let pulsed = 0;
  for (let after: { key: string; ownerGaii: string } | undefined; pulsed < MAX_PER_SCAN;) {
    const { items } = await storage.listAllMemoryMeta({ prefix: 'organism.', limit: SCAN_PAGE, ...(after ? { after } : {}) });
    for (const meta of items) {
      if (pulsed >= MAX_PER_SCAN) break;
      const loc = pulseRecord(meta);
      if (!loc) continue;
      const rec = await storage.getMemory(meta.ownerGaii, meta.key);
      const cfg = rec?.value as Record<string, unknown> | null | undefined;
      if (!cfg || cfg.type !== 'living-config') continue;
      const wsItems = countsActivity(cfg) ? await workspaceItems(storage, loc) : [];
      if (!evaluateDue(cfg, wsItems) || await pausedAccountSkip(storage, meta.ownerGaii)) continue;
      try { await pulseInstanceServer(storage, config, meta.ownerGaii, loc, cfg, services); pulsed++; }
      catch (e) { logger.warn(`living pulse failed for ${meta.key}: ${String((e as Error).message || e)}`); }
    }
    const last = items.at(-1);
    if (!last || items.length < SCAN_PAGE) break;
    after = { key: last.key, ownerGaii: last.ownerGaii };
  }
  if (pulsed > 0) logger.info(`Living-document pulse: refreshed ${pulsed} due instance(s)`);
}

/** Rows per page of the due-scan. */
const SCAN_PAGE = 5_000;
/** The most workspace rows one due-evaluation reads for its activity count. */
const WORKSPACE_ITEMS_MAX = 10_000;

/** Whether the charter's due-evaluation counts workspace activity: an activity trigger, or a quiet-workspace guard. */
function countsActivity(cfg: Record<string, unknown>): boolean {
  const charter = (cfg.charter as Record<string, unknown>) || {};
  const triggers = Array.isArray(charter.triggers) ? charter.triggers as Array<Record<string, unknown>> : [];
  const guards = Array.isArray(charter.guards) ? charter.guards as Array<Record<string, unknown>> : [];
  return triggers.some(t => t.kind === 'activity') || guards.some(g => typeof g.no_workspace_activity_for_h === 'number');
}

/** The workspace's rows of every member (key and time only), as the activity count reads them. */
async function workspaceItems(storage: Storage, loc: Loc): Promise<WsItem[]> {
  const out: WsItem[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; out.length < WORKSPACE_ITEMS_MAX;) {
    const { items } = await storage.listAllMemoryMeta({ prefix: `${wsRoot(loc)}.`, limit: SCAN_PAGE, ...(after ? { after } : {}) });
    out.push(...items);
    const last = items.at(-1);
    if (!last || items.length < SCAN_PAGE) break;
    after = { key: last.key, ownerGaii: last.ownerGaii };
  }
  return out;
}

/** Pulse the owner's OWN due instances now (manual trigger via POST /v1/living/pulse-due). */
export async function scanOwnerDue(storage: Storage, config: AimeatConfig, ownerGaii: string, services?: LivingNotify): Promise<{ pulsed: number }> {
  const metas = await storage.listMemoryMeta(ownerGaii);
  let pulsed = 0;
  for (const meta of metas) {
    const loc = pulseRecord(meta);
    if (!loc) continue;
    const rec = await storage.getMemory(ownerGaii, meta.key);
    const cfg = rec?.value as Record<string, unknown> | null | undefined;
    if (!cfg || cfg.type !== 'living-config') continue;
    const wsItems = metas.filter(i => i.key.startsWith(`${wsRoot(loc)}.`));
    if (!evaluateDue(cfg, wsItems)) continue;
    await pulseInstanceServer(storage, config, ownerGaii, loc, cfg, services);
    pulsed++;
  }
  return { pulsed };
}
