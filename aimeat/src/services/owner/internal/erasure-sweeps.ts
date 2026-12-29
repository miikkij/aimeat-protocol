/**
 * @file src/services/owner/internal/erasure-sweeps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The deletes an account erasure runs once more after its transaction has committed: the
 *   counters, the shared matters, the memory, the publications and follows, the mandate book, the workflow
 *   runs, the places in group threads, the invitations it sent and the home log. A write that was in
 *   flight beside the storage cascade can land after it and before the commit, and would then stay under
 *   a GHII the next holder of the name receives. Moved out of services/owner/erasure.ts, which calls it
 *   right after the commit, when that file passed the 800-line limit (code-files.md); the move changed
 *   nothing. The history of the sweeps before the move is in that file.
 * @structure ErasedAccount · SweepOutcome · lineAfterCommit(storage, name) · sweepAfterCommit(storage, account, outcome, config?)
 * @usage await sweepAfterCommit(storage, { nodeId, name, ghii, agents, heldNotices }, { failed, deletionLog }, config);
 * @version-history
 *   2026-12-29 — The shared matters are swept on a node whose id is one word too (security review portion 90).
 *   2026-12-26 — This process forgets the time zone and language the person's browser sent (security
 *     review portion 79, lead 4).
 *   2026-12-26 — A turn of the event loop before each sweep (Jouni, 2026-12-26).
 *   2026-12-26 — The service namespace stays for the retry when the bookings of the person's companies could
 *     not be settled (security review portion 79, change prover).
 *   2026-12-25 — The marks, contact links, labels and approvals of other people that a write beside the
 *     cascade put the name into (security review portion 59, F-e8f33f27eb, F-29bd08f5de, F-1b581e15b8, C3).
 *   2026-12-25 — The counters' sweep covers the record of sources per app (visibility/app-sources.ts).
 *   2026-12-24 — What a team's record took in the person's name beside the cascade (team/erasure.ts).
 *   2026-12-24 — lineAfterCommit is exported, for the erasure's late steps outside the sweeps (security
 *     review, item 51.4b).
 *   2026-12-24 — The service namespace of an account on a node whose id is a single word is swept too.
 *   2026-12-25 — The ecosystem subscriptions added beside the cascade (security review portion 54,
 *     change-prover).
 *   2026-12-25 — The stored files written beside the cascade (security review portion 53, change-prover).
 *   2026-12-24 — The contacts, the send log and the AI provenance written beside the cascade (security
 *     review portion 51, change-prover).
 *   2026-12-23 — The signing requests and the wallet's PDFs written beside the cascade, and the person's open
 *     wallet sessions (security review portion 51, change-prover).
 *   2026-12-23 — The usage watch's steps and findings written beside the cascade, and the counts this process
 *     holds (security review portion 49, F-7f5bf55523).
 *   2026-12-23 — The name is taken out of the waiting questions of other members' open workflow runs
 *     (security review portion 39, change prover round 1).
 *   2026-12-23 — The open child runs others hold of the account's runs are cancelled (security review
 *     portion 39, F-3af283db3b).
 *   2026-12-23 — The incidents and the operator's notices written beside the cascade, and the incident of a
 *     reserved name once every step succeeded (security review portion 45, F-d3eeebaa40, F-e1226b940b).
 *   2026-12-23 — The shared matters another person started while the erasure ran (change-prover).
 *   2026-12-23 — The invitations the account sent, and the full days of its signal streams this process
 *     remembers (security review portion 37, change-prover).
 *   2026-12-22 — The places in group threads and the acceptances of the account (security review portion 32).
 *   2026-12-23 — The publications and follows too: a partner's feedback or notice address, or the person's own
 *     request, may be written beside the cascade (change-prover run on security review portion 47). The
 *     messages about them are released here, after the commit (run 2).
 *   2026-12-22 — Moved from erasure.ts.
 */
import { setImmediate as breathe } from 'node:timers/promises';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { sweepSigningAfterErasure } from '../../docsign/erasure.js';
import { logger } from '../../../utils/logger.js';
import { hasServiceNamespace, SERVICE_NAMESPACE_PREFIX } from '../../../utils/service-namespace.js';
import { eraseBook as eraseMandateBook } from '../../mandate/book.js';
import { keepErasureNotices, releaseErasureNotices } from '../../federation/publications/erased.js';
import { erasePublicationsOf } from '../../federation/publications/store.js';
import { eraseSubscriptionsOf } from '../../ecosystem/events.js';
import { forgetEarlierHomeLog } from '../../identity-record/person-store.js';
import { endInvitationsSentBy } from '../../invitation/erasure.js';
import { forgetFullDaysOf } from '../../signals/full-days.js';
import { forgetPersonZone } from '../../account-facts/person-zone.js';
import { APP_SOURCES_BASE } from '../../../models/app-source-schemas.js';
import { forgetPersonInIncidents } from '../../incident/erasure.js';
import { forgetNoticesTo } from '../../operator/notify-owner.js';
import { forgetPersonInTeams } from '../../team/erasure.js';
import { forgetPersonInWatch } from '../../usage-watch/erasure.js';
import { eraseFromMatters } from '../../matters/store.js';
import { emitChange } from '../../event-bus.js';
import { cancelRunsWithoutParent, forgetAskedInOpenRuns } from '../../workflow/erased-holder.js';
import { isErasureReservation } from '../../account/erasure-reservation.js';

/** The account that was erased: its freed name, the GHII the name gives, and its agents. */
export interface ErasedAccount {
  nodeId: string;
  name: string;
  ghii: string;
  agents: ReadonlyArray<{ gaii: string }>;
  /** The messages about the account's publications that wait for the commit (federation/publications/erased.ts). */
  heldNotices: string[];
  /** The erasure's pseudonym; without it the sweep of the incidents, which rewrites and does not delete, does not run. */
  pseudonym?: string;
}

/** The erasure's own lists, which a sweep adds to: the steps that failed, and what was deleted. */
export interface SweepOutcome {
  failed: string[];
  deletionLog: string[];
}

/** Delete the files stored under `owner` up to `line`. Answers how many went. */
async function sweepFiles(storage: Storage, owner: string, line: string): Promise<number> {
  const PAGE = 200;
  let gone = 0;
  let after: string | undefined;
  for (;;) {
    const page = await storage.listStorageFilesPage(owner, { limit: PAGE, ...(after ? { after } : {}) });
    for (const f of page) if (Date.parse(f.createdAt) <= Date.parse(line) && await storage.deleteStorageFile(owner, f.key)) gone++;
    if (page.length < PAGE) return gone;
    after = page[page.length - 1]!.key;
  }
}

/**
 * The line of a step that runs after the erasure's commit: it takes what was written up to this time and
 * nothing later. While someone holds the name, the line is the time their account was made: everything
 * after it is theirs, a replaced record included. While nobody holds it, the line is the moment of the
 * read: a write of the erased account that was in flight across the commit and landed before the step
 * goes, and a holder who registers after the read writes after the line. The commit's time is no line: a
 * request signed in before the commit can stamp its write after it (change-prover run on this sweep).
 * Read it just before the step. Null when the holder was not read: the step then takes nothing, since it
 * cannot tell the next holder's rows from the erased person's.
 */
export async function lineAfterCommit(storage: Storage, name: string): Promise<string | null> {
  // Other requests run between two sweeps; on SQLite a storage call gives them no turn (erasure-step.ts).
  await breathe();
  const at = new Date().toISOString();
  const holder = await storage.getOwner(name)
    .catch(err => { logger.warn('owner-erasure: the name\'s holder was not read; no sweep after the commit', { name, error: String(err) }); return 'unknown' as const; });
  if (holder === 'unknown') return null;
  return !holder || isErasureReservation(holder) ? at : holder.createdAt;
}

/**
 * Run every sweep. A sweep that fails is named in `failed` and never throws; the caller reserves the
 * name. Without `config` the sweep of the signing requests, which removes stored files, does not run.
 */
export async function sweepAfterCommit(storage: Storage, account: ErasedAccount, outcome: SweepOutcome, config?: AimeatConfig): Promise<void> {
  const { nodeId, name, ghii, agents, heldNotices } = account;
  const { failed, deletionLog } = outcome;
  // Each sweep below deletes only the rows last written up to a line it reads just before it runs, so a
  // person who registers the freed name meanwhile keeps what they write. A line that could not be read
  // counts as a failed sweep.
  const sweepLine = (): Promise<string | null> => lineAfterCommit(storage, name);

  //    The visit and behaviour counters of ANOTHER process on the same database: its holds are its own,
  //    so a merge there can write the person's month or app record after the cascade deleted the rows
  //    and before the transaction commits, and read the owner (still there for it) once more before
  //    the commit too. Deleted again here, after the commit; a merge that writes later reads the owner
  //    gone and takes its own record back (visibility-counter.ts, behaviour-counter.ts; F-6ead598f33).
  // An app's error record is written by a public report the same way (services/app/error-reports.ts).
  //    The streams whose day this process knows to be full are named by the GHII too: kept, they refused
  //    the first hits of the next holder's stream (signals/full-days.ts).
  forgetFullDaysOf(ghii);
  //    The clock the person's browser sent is kept by the account name (services/account-facts/person-zone.ts).
  forgetPersonZone(name);
  for (const base of ['signals.visibility.month', APP_SOURCES_BASE, 'signals.behaviour.app', 'signals.errors.app']) {
    const line = await sweepLine();
    if (!line) { failed.push('counters_after_commit'); continue; }
    await storage.deleteMemorySubtree(ghii, base, line)
      .catch(err => { failed.push('counters_after_commit'); logger.warn('owner-erasure: the counters were not swept after the commit', { name, base, error: String(err) }); });
  }
  //    The shared matters, before the memory below goes with the records that lead to them: another
  //    person who starts a matter or a draft with this account during the erasure still finds it until
  //    the commit. When the step in the transaction failed, this is its second run. When this fails too,
  //    the service namespace is left for the erasure the operator runs again: without those records it
  //    could not find the matters any more.
  let mattersLeft = false;
  if (hasServiceNamespace(ghii)) {
    const mattersLine = await sweepLine();
    const people = mattersLine ? await eraseFromMatters(storage, ghii, mattersLine)
      .catch(err => { logger.warn('owner-erasure: the shared matters were not swept after the commit', { name, error: String(err) }); return null; }) : null;
    if (!people) { mattersLeft = true; failed.push('matters_after_commit'); }
    if (people?.length) deletionLog.push(`matters_after_commit:${people.length}`);
    for (const person of new Set(people ?? [])) emitChange('matters', person);
  }
  //    The same race for every memory write of the account's own live credentials. On PostgreSQL the
  //    owner row stays visible, and its sessions and agents authenticate, to the other connections
  //    until the commit, so a memory write there could commit after the cascade deleted the account's
  //    memory and before the commit: the record then stayed under a GHII the next holder of the name
  //    receives (F-1d2631d8c2). After the commit the account no longer authenticates, so the
  //    account's, its service namespace's and its agents' memory are deleted once more here, up to the
  //    line of each sweep: the next holder's own records are never touched. The service namespace stays for
  //    the retry while its records are the only way to something that is left: a shared matter, or a
  //    booker's name in a booking row (step company_bookings).
  const namespaces = [ghii, ...(mattersLeft || failed.includes('company_bookings') ? [] : [`${SERVICE_NAMESPACE_PREFIX}${ghii}`]), ...agents.map(a => a.gaii)];
  for (const ns of namespaces) {
    const line = await sweepLine();
    if (!line) { failed.push('memory_after_commit'); continue; }
    const n = await storage.deleteAllMemory(ns, line)
      .catch(err => { failed.push('memory_after_commit'); logger.warn('owner-erasure: the account\'s memory was not swept after the commit', { name, error: String(err) }); return 0; });
    if (n) deletionLog.push(`memory_after_commit:${n}`);
  }
  // The publications and the follows the same way: they are kept under the node's own namespace, by the
  // account name. Until the commit a partner's request still finds the publication there, and the person's
  // own request finds the account; one that writes after the commit finds neither and removes its own
  // record (federation/publications/store.ts changeRecordOf, erasedMeanwhile).
  const publicationsLine = await sweepLine();
  if (!publicationsLine) failed.push('publications_after_commit');
  else {
    try {
      await keepErasureNotices(storage, name, { held: heldNotices, madeUpTo: publicationsLine });
      const n = await erasePublicationsOf(storage, name, publicationsLine);
      if (n) deletionLog.push(`publications_after_commit:${n}`);
    } catch (err) {
      failed.push('publications_after_commit');
      logger.warn('owner-erasure: the publications were not swept after the commit', { name, error: String(err) });
    }
  }
  // The erasure stands and its follows are gone, so the outbox job may tell the other servers.
  await releaseErasureNotices(storage, heldNotices)
    .catch(err => logger.warn('owner-erasure: the messages about the publications wait longer than they need to', { name, error: String(err) }));
  // The mandate book too: another account's agent that showed a mandate to this account during the
  // erasure wrote it there (mandate/present.ts receive), and it is keyed by the GHII the name gives.
  const bookLine = await sweepLine();
  if (!bookLine) failed.push('memory_after_commit');
  const book = bookLine ? await eraseMandateBook(storage, ghii, bookLine)
    .catch(err => { failed.push('memory_after_commit'); logger.warn('owner-erasure: the mandate book was not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
  if (book) deletionLog.push('mandate_book_after_commit');
  // What the person's ecosystem apps are told about: a subscription another session of theirs added
  // beside the cascade is kept by the account name too. Only the ones made up to the line go.
  const subscriptionsLine = await sweepLine();
  if (!subscriptionsLine) failed.push('ecosystem_subscriptions_after_commit');
  const subscriptions = subscriptionsLine ? await eraseSubscriptionsOf(storage, nodeId, name, subscriptionsLine)
    .catch(err => { failed.push('ecosystem_subscriptions_after_commit'); logger.warn('owner-erasure: the ecosystem subscriptions were not swept after the commit', { name, error: String(err) }); return false; }) : false;
  if (subscriptions) deletionLog.push('ecosystem_subscriptions_after_commit');
  //    The workflow runs and their logs the same way: the engine reads a run, checks a step's output (a
  //    model call can take long) and saves it. A save that read the run before step workflow_runs is no
  //    longer written (run-store.ts runIsGone), and a run or a log line that landed beside the cascade
  //    goes here, up to the line: the next holder's own runs are never touched.
  const runsLine = await sweepLine();
  if (!runsLine) failed.push('workflow_runs_after_commit');
  const runs = runsLine ? await storage.deleteWorkflowRunsByOwner(ghii, runsLine)
    .catch(err => { failed.push('workflow_runs_after_commit'); logger.warn('owner-erasure: the workflow runs were not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
  if (runs) deletionLog.push(`workflow_runs_after_commit:${runs}`);
  //    The questions other members' open runs put to this person: the name goes out of the run, or the
  //    run's next save puts it back into the node's list of open runs, for the next holder of the name.
  const askedLine = await sweepLine();
  if (!askedLine) failed.push('workflow_questions_after_commit');
  const asked = askedLine ? await forgetAskedInOpenRuns(storage, nodeId, ghii, askedLine)
    .catch(err => { failed.push('workflow_questions_after_commit'); logger.warn('owner-erasure: the name was not taken out of the open workflow questions', { name, error: String(err) }); return 0; }) : 0;
  if (asked) deletionLog.push(`workflow_questions_after_commit:${asked}`);
  //    A run another person holds as a child of one of these runs is cancelled: the limit on what its
  //    tree may spend was on the run that is gone. Nothing of the erased account is in it, so a failure
  //    is logged and does not keep the name reserved.
  const children = await cancelRunsWithoutParent(storage, nodeId, ghii)
    .catch(err => { logger.warn('owner-erasure: the open child runs of the account\'s runs were not cancelled', { name, error: String(err) }); return 0; });
  if (children) deletionLog.push(`workflow_child_runs_cancelled:${children}`);
  //    The members of group threads and the accepted contacts the same way: another person who adds,
  //    invites or accepts this account during the erasure still finds it until the commit. One who
  //    writes after this sweep asks for the account once more after the write, and takes it out again
  //    (conversation/group-manage.ts withoutErasedSince, message/alias.ts refreshSupportParticipants).
  //    No line is read before it: a message in a thread changes the thread's time, so a line made the
  //    sweep pass over a thread in use. The storage asks for the holder while it holds the rows.
  //    The marks, contact links, labels and approvals in other people's records are in the same call.
  await breathe();
  const places = await storage.eraseNamedPlaces(name, ghii, async () => {
    const holder = await storage.getOwner(name);
    return holder && !isErasureReservation(holder) ? holder.createdAt : null;
  }, account.pseudonym).catch(err => { failed.push('named_places_after_commit'); logger.warn('owner-erasure: the group threads, the acceptances and the names in other people\'s records were not swept after the commit', { name, error: String(err) }); return 0; });
  if (places) deletionLog.push(`named_places_after_commit:${places}`);
  //    The invitations it sent: a request of the account that was writing one beside the cascade. The next
  //    holder's own invitations are sent after the line and stay.
  const sentLine = await sweepLine();
  if (!sentLine) failed.push('sent_invitations_after_commit');
  const sent = sentLine ? await endInvitationsSentBy(storage, nodeId, name, sentLine)
    .catch(err => { failed.push('sent_invitations_after_commit'); logger.warn('owner-erasure: the sent invitations were not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
  if (sent) deletionLog.push(`sent_invitations_after_commit:${sent}`);
  //    The outbound mail's address book and send log the same way. A contact saved, or a mail on its way,
  //    beside the cascade waits for the commit and then finds the account gone (account/late-write.ts);
  //    this takes a row that was written without that condition.
  const outboundLine = await sweepLine();
  if (!outboundLine) failed.push('outbound_after_commit');
  const outbound = outboundLine ? await storage.deleteOutboundRecordsOf(ghii, outboundLine)
    .catch(err => { failed.push('outbound_after_commit'); logger.warn('owner-erasure: the contacts and the send log were not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
  if (outbound) deletionLog.push(`outbound_after_commit:${outbound}`);
  //    The signing requests the same way: a request made, or a wallet's PDF stored, beside the cascade.
  //    The person's open wallet sessions close here, since a rolled back erasure must keep them.
  if (config) {
    const signingLine = await sweepLine();
    if (!signingLine) failed.push('signing_after_commit');
    const signing = signingLine ? await sweepSigningAfterErasure({ storage, config }, ghii, [ghii, ...agents.map(a => a.gaii)], signingLine)
      .catch(err => { failed.push('signing_after_commit'); logger.warn('owner-erasure: the signing requests were not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
    if (signing) deletionLog.push(`signing_after_commit:${signing}`);
  }
  //    The other stored files the same way: an upload, or the copy of a home move, that landed beside the
  //    cascade. After the signing sweep, which removes its own files with their labels and counts them.
  for (const ns of [ghii, ...agents.map(a => a.gaii)]) {
    const line = await sweepLine();
    if (!line) { failed.push('files_after_commit'); continue; }
    const n = await sweepFiles(storage, ns, line)
      .catch(err => { failed.push('files_after_commit'); logger.warn('owner-erasure: the account\'s files were not swept after the commit', { name, error: String(err) }); return 0; });
    if (n) deletionLog.push(`files_after_commit:${n}`);
  }
  //    The home log the same way: a first homeLogOf that read "no log" before step person_log writes it
  //    after, and still finds the account until the commit, so it keeps the log. It is forgotten here
  //    unless it belongs to the account that holds the name now (made here after that account was
  //    created), so a new holder's own log is never touched; a homeLogOf that writes after this finds
  //    the account gone or newer than its request, and forgets its own log (identity-record/person-store.ts).
  const homeLog = await forgetEarlierHomeLog(storage, nodeId, ghii)
    .catch(err => { failed.push('memory_after_commit'); logger.warn('owner-erasure: the home log was not swept after the commit', { name, error: String(err) }); return false; });
  if (homeLog) deletionLog.push('person_log_after_commit');
  //    The record of the operator's notices, the usage watch, and the incidents of the Security page: what was written
  //    beside the cascade, up to the line, takes the pseudonym. The incidents last, because
  //    the incident of a name this erasure freed loses the name only when no step and no sweep failed.
  if (account.pseudonym) {
    // The AI provenance stored beside the cascade keeps its statement and loses the name, as the rest did.
    const statedLine = await sweepLine();
    if (!statedLine) failed.push('provenance_after_commit');
    const stated = statedLine ? await storage.pseudonymiseAiProvenance(name, [ghii], account.pseudonym, { storedUpTo: statedLine })
      .catch(err => { failed.push('provenance_after_commit'); logger.warn('owner-erasure: the AI provenance was not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
    if (stated) deletionLog.push(`provenance_after_commit:${stated}`);
    const incidentLine = await sweepLine();
    if (!incidentLine) failed.push('incidents_after_commit');
    else {
      await forgetNoticesTo(storage, nodeId, name, account.pseudonym, incidentLine)
        .catch(err => { failed.push('operator_notices_after_commit'); logger.warn('owner-erasure: the operator\'s notices were not swept after the commit', { name, error: String(err) }); });
      // The usage watch: a step or a finding written beside the cascade, up to the same line.
      const watched = await forgetPersonInWatch(storage, nodeId, { name, ghii }, account.pseudonym, { line: incidentLine })
        .catch(err => { failed.push('usage_watch_after_commit'); logger.warn('owner-erasure: the usage watch was not swept after the commit', { name, error: String(err) }); return 0; });
      if (watched) deletionLog.push(`usage_watch_after_commit:${watched}`);
    }
    if (incidentLine) {
      const teams = await forgetPersonInTeams(storage, { nodeId }, { name, ghii }, account.pseudonym, { line: incidentLine, config })
        .catch(err => { failed.push('team_records_after_commit'); logger.warn('owner-erasure: the teams\' records were not swept after the commit', { name, error: String(err) }); return 0; });
      if (teams) deletionLog.push(`team_records_after_commit:${teams}`);
    }
    const incidents = incidentLine
      ? await forgetPersonInIncidents(storage, { nodeId }, { name, ghii }, account.pseudonym, { line: incidentLine, includeReserved: failed.length === 0 })
        .catch(err => { failed.push('incidents_after_commit'); logger.warn('owner-erasure: the incidents were not swept after the commit', { name, error: String(err) }); return 0; }) : 0;
    if (incidents) deletionLog.push(`incidents_after_commit:${incidents}`);
  }
}
