/**
 * @file src/services/workflow-authority/starter-now.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the agent or the app that started background work may go on with it, asked before
 *   every item. One answer for the work that takes item after item for minutes: a decision run
 *   (decide/internal/run-starter.ts) and a refinery batch (refinery/pipeline.ts). An AI job, which has words of its
 *   own for a stop, asks starterAuthority (ai-jobs/internal/run-gate.ts).
 *
 *   Such work keeps the caller with the permissions of the start. An agent the owner removed, or took a
 *   permission from, went on to the last item of a decision run (security review portion 42,
 *   F-b9de6a9a78) and of a refinery batch (coherence review of portion 42, C3). The answer comes from the
 *   record the owner edits (trigger-authority.ts saverAuthority).
 *
 *   A NAME IS NOT THE STARTER. An agent, or an ecosystem app, that was removed and connected again under
 *   the same name has the same identity and did not start this work: a record made after the start is
 *   another one, as for a token (auth/credential-age.ts madeAfter). A hosted app that is approved again is
 *   the same app, so its new grant goes on.
 *
 *   The owner in person and a visitor are asked only whether the account is deactivated. A read that fails
 *   lets the item run as before.
 * @structure WorkStarter · StarterTerms · StarterNow · starterAuthority(storage, starter) · starterNow(storage, starter, terms)
 * @usage
 *   const now = await starterNow(storage, { ownerGhii, principal, inPerson, startedAt }, TERMS);
 *   if ('stop' in now) { … now.stop … }
 * @version-history
 *   2026-12-27 — The work waits while its account is read only, as while it is deactivated (account/paused.ts)
 *     (consumer accounts phase 7).
 *   v1.1.0 — 2026-12-24 — `held`: an app's present permissions beside `scopes`, for work that may go on
 *     without one of them (a content scan without the AI model).
 *   v1.0.0 — 2026-12-23 — Initial: moved from decide/internal/run-starter.ts for the refinery batch too, with the
 *     check for a new agent of the same name (coherence review of portion 42, C3).
 */
import type { Storage } from '../../storage/interface.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { isGEAI, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { accountPauseOf } from '../account/paused.js';
import { saverAuthority, type SaverNow } from './trigger-authority.js';

/** Who started the work, and when. */
export interface WorkStarter {
  ownerGhii: string;
  /** The identity it acts as. An app under its owner's own GHII is known by `appRef`. */
  principal: string;
  inPerson: boolean;
  /** `owner/file.html` when an app grant started it. */
  appRef?: string;
  startedAt: string;
}

/** What one kind of work asks of its starter, and what its owner can do after a stop. */
export interface StarterTerms {
  /** The permissions every item needs, and what each one is for, as a person reads it after "your permission". */
  needs: ReadonlyArray<{ scope: string; to: string }>;
  after: { reactivated: string; gone: string; lost: string };
}

/**
 * `scopes`: what an agent or an ecosystem app holds now, or null for a starter that keeps what it has.
 * `held`: what an agent or any app holds now; absent for the owner in person and when the read failed.
 * `stop`: nothing more is done, and this is what the record of the work says. `gone`: the starter does not
 * exist any more.
 */
export type StarterNow = { scopes: string[] | null; held?: string[] } | { stop: string; gone: boolean };

/** The starter as the node holds it now. `replaced`: another one has its name. */
export async function starterAuthority(storage: Storage, s: Omit<WorkStarter, 'inPerson'>): Promise<SaverNow & { replaced: boolean }> {
  if (s.appRef) {
    // The credential names the app and not the grant: a revoked grant is no live grant.
    const grant = await storage.getAppGrantByOwnerAndApp(localAccountName(s.ownerGhii), s.appRef);
    if (!grant) return { name: s.appRef, gone: true, scopes: [], approveLink: '', replaced: false };
    return { ...await saverAuthority(storage, { kind: 'app', id: grant.grantId }), replaced: false };
  }
  const kind = isGEAI(s.principal) ? 'ecosystem' : 'agent';
  const now = await saverAuthority(storage, { kind, id: s.principal });
  if (now.gone) return { ...now, replaced: false };
  const record = kind === 'agent' ? await storage.getAgent(s.principal) : await storage.getEcosystemApp(s.principal);
  return { ...now, replaced: madeAfter(record?.createdAt, recordIssuedAt(s.startedAt)) };
}

export async function starterNow(storage: Storage, starter: WorkStarter, terms: StarterTerms): Promise<StarterNow> {
  try {
    const pause = await accountPauseOf(storage, starter.ownerGhii);
    if (pause) {
      return { stop: `The account ${pause.state === 'deactivated' ? 'was deactivated' : 'is read only'}, so nothing more was sent. ${terms.after.reactivated}`, gone: false };
    }
    if (starter.inPerson || (!starter.appRef && starter.principal === starter.ownerGhii)) return { scopes: null };
    const now = await starterAuthority(storage, starter);
    if (now.gone || now.replaced) {
      const why = now.replaced
        ? 'which was removed. The one connected under that name now did not start it, so nothing more was sent.'
        : 'which is no longer connected to this account, so nothing more was sent.';
      return { stop: `This run was started by ${now.name}, ${why} ${terms.after.gone}`, gone: true };
    }
    const lost = terms.needs.filter(n => !scopeIsCovered(now.scopes, n.scope));
    if (lost.length) {
      const what = lost.map(n => `${n.to} ("${n.scope}")`).join(', ');
      return { stop: `This run was started by ${now.name}, which no longer has your permission ${what}, so nothing more was sent. ${terms.after.lost}`, gone: false };
    }
    return { scopes: starter.appRef ? null : now.scopes, held: now.scopes };
  } catch (err) {
    logger.warn('whether the starter of background work may go on could not be read; the item runs', { owner: starter.ownerGhii, starter: starter.appRef ?? starter.principal, error: String(err) });
    return { scopes: null };
  }
}
