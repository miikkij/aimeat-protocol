/**
 * @file src/services/organism/operations/app-join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app brings its signed-in person into an organism, and takes them out again: the
 *   two-hand rule behind POST /v1/organisms/:id/join and /leave for an app session.
 *
 *   The organism's hand: its owners and admins name the apps that may do it (`OrganismRecord.joinApps`,
 *   set with PUT /v1/organisms/:id or aimeat_organism_update `join_apps`). The person's hand: the app's
 *   grant holds organism:join, which the person approved on the consent screen. Only both together let
 *   the app act, and only for the person of its own session: the session's `sub` is that person, so no
 *   app can join or remove anybody else. The organism's joinPolicy still decides what a join does.
 *
 *   Which app is calling is read from the session the node signed (`app`, written at the grant from
 *   the app's own origin, routes/app-grants.ts) and looked up again in the app records, so the page's
 *   own code cannot name another app or another owner. An organism that did not name the app answers
 *   NOT_APPS_ORGANISM, a private one 404, as for anybody outside it.
 *
 *   Before 2026-11-29 the routes asked for the agent role, so no app could join its person at all, and a
 *   group app's join button sent a new person to an AI they did not have.
 *   The door's gate for an app session is auth/app-or-agent.ts appOrAgent.
 * @structure APP_JOIN_SCOPE · appSessionRef() · appJoinTarget() · joinAppsUpdate()
 * @usage const target = await appJoinTarget(storage, config, req.auth!, appSessionRef(req.auth)!, id);
 * @version-history
 *   2026-12-27 — An organism kept from the public answers as missing to a person outside it (consumer accounts phase 5).
 *   v1.0.0 — 2026-11-29 — Initial (wish-sovellus-liitt-k-ytt-j-ns-omistajansa-ryhm-n).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import type { JoinRequestVia } from '../../../storage/types/organisms-federation.js';
import { appAccessTarget } from '../../organism-join-requests/access-targets.js';
import { resolveOwnerAppRef } from '../../app-record/app-ref.js';
import { organismForPublicRead } from '../../place/withheld.js';

/** The word an app grant holds to join and remove its person (services/app-record/grant-vocabulary.ts). */
export const APP_JOIN_SCOPE = 'organism:join';

/** How many apps one organism may name. */
export const JOIN_APPS_MAX = 20;

type SessionLike = { roles?: readonly string[]; app_grant?: string; app?: unknown; scopes?: readonly string[] } | null | undefined;

/**
 * The app a session belongs to, "owner/filename" as the node signed it into the session, or null when
 * the session is not an app grant's. Only a role-'app' session with a grant id counts: an agent, a
 * person, an ecosystem app or a federated visitor is never an app here.
 */
export function appSessionRef(auth: SessionLike): string | null {
  if (!auth || !auth.roles?.includes('app') || !auth.app_grant) return null;
  const app = typeof auth.app === 'string' ? auth.app : '';
  const slash = app.indexOf('/');
  return slash > 0 && slash < app.length - 1 ? app : null;
}

export type AppJoinRefusal = { ok: false; status: number; code: string; message: string };

/**
 * The organism an app session may act on for its person, with the `via` a join request names: the
 * app must still exist, and the organism must name it in joinApps. A private organism that did not
 * name the app answers as missing, as it does to anybody outside it.
 */
export async function appJoinTarget(
  storage: Storage, config: AimeatConfig, auth: NonNullable<SessionLike> & { owner?: string }, appRef: string, organismId: string,
): Promise<{ ok: true; organism: OrganismRecord; via: JoinRequestVia } | AppJoinRefusal> {
  const app = await appAccessTarget(storage, config, auth as Parameters<typeof appAccessTarget>[2], appRef);
  if (!app || !app.via) return { ok: false, status: 403, code: 'APP_NOT_FOUND', message: 'The app this session belongs to is no longer published.' };
  const organism = await organismForPublicRead(storage, organismId, auth.owner);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  const named = (organism.joinApps ?? []).includes(app.via.ref);
  if (!named) {
    if (organism.visibility === 'private') return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
    return {
      ok: false, status: 403, code: 'NOT_APPS_ORGANISM',
      message: 'This organism has not named this app, so the app cannot add you to it or take you out of it. Join it on AIMEAT or with your own AI, or ask its owner to name the app.',
    };
  }
  return { ok: true, organism, via: app.via };
}

/**
 * A new joinApps list from an update: each entry an app the node knows, written "owner/filename" as
 * the node keeps it, no repeats, at most JOIN_APPS_MAX. An empty list names no app.
 */
export async function joinAppsUpdate(storage: Storage, input: unknown): Promise<{ ok: true; joinApps: string[] } | AppJoinRefusal> {
  if (!Array.isArray(input) || input.some(a => typeof a !== 'string')) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'join_apps must be a list of apps, each "owner/filename"' };
  }
  if (input.length > JOIN_APPS_MAX) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: `join_apps names at most ${JOIN_APPS_MAX} apps` };
  }
  const out: string[] = [];
  for (const raw of input as string[]) {
    const ref = await resolveOwnerAppRef(storage, raw.trim());
    const slash = ref.indexOf('/');
    const app = slash > 0 ? await storage.getAppByOwnerName(ref.slice(0, slash), ref.slice(slash + 1)) : null;
    if (!app) return { ok: false, status: 400, code: 'APP_NOT_FOUND', message: `join_apps: no published app "${raw}" (write it "owner/filename")` };
    const canonical = `${app.ownerName}/${app.filename}`;
    if (!out.includes(canonical)) out.push(canonical);
  }
  return { ok: true, joinApps: out };
}
