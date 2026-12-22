/**
 * @file src/services/app/organism-binding/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's app: binding an app to an organism, its answer, unbinding, and who builds
 *   it (app space spec §19; plan Development doc-mxf3xy0rqvhc; decision
 *   `decision-app-space-phase-3b-either-side-asks-to-bind-oldest-organism-`). REST
 *   (routes/apps/organism.ts), the MCP tool and the CLI (through REST) call these functions.
 *
 *   EITHER SIDE ASKS, NEITHER BINDS ALONE (rule 3). The app's owner asks and an owner or admin of the
 *   organism accepts, or an owner or admin of the organism asks and the app's owner accepts. A person
 *   who is both the app's owner and an owner or admin of the organism is both sides, and the ask binds.
 *   The app's owner must be an active member (rule 4).
 *
 *   THE ORGANISM DECIDES AFTERWARDS (rule 2). Unbinding and changing who builds the app are acts of
 *   the organism's owners and admins; the responsible person alone is refused unless they are one.
 *
 *   CUSTODY 'organism'. While the responsible person is gone (left the organism, or erased the account
 *   and the app went to the organism's oldest owner), the app's paid calls, sales and AI stop, as in
 *   operator custody. It ends when the organism gives the app to a member (the transfer, keeping the
 *   organism), or when the holder, an owner or admin of the organism, keeps it (`keep`).
 * @structure bindingStatus · organismApps · requestBinding · acceptBinding · declineBinding ·
 *   cancelBinding · unbindApp · setOrganismBuilders · keepApp · notifyManagers · bindApp
 * @usage const out = await requestBinding({ storage, config }, { caller, appId, organismId });
 * @version-history
 *   2026-12-22 — The app's push devices go with its revoked grants (security review portion 32).
 *   2026-12-17 — Security review portion 24: a repeat of an open binding request tells the other side
 *     nothing again (F-0b2946162c); unbinding an app whose organism is gone is its owner's or an
 *     operator's act (F-10c3f96dde); an unbind reads the one app's grants (F-09ff51d90a); the owner's
 *     list of binding requests asks the organism lists' caller test (remark 16).
 *   2026-12-16 — The caller test moved to gate.ts mayActOnAppHolding, which the transfer service asks
 *     too (security review portion 23, remark 5).
 *   v1.1.0 — 2026-12-08 — App space phase 4: the status says what the caller may do (`you`), the
 *     organism's list carries names, `you_manage` and the use of the ceiling, myOrganismApps lists every
 *     organism of the caller's. An organism's list is read only by the person in person or their agent
 *     holding memory:read (readsOrganismLists); an app's own token was answered before.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { isAppId } from '../../../utils/app-id.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { recordAppAudit } from '../audit.js';
import { organismOwners } from '../../organism/ownership.js';
import { storedGroupIds } from '../../organism/groups.js';
import { isActiveMember, managesOrganism, mayActOnAppHolding } from './gate.js';
import {
  readRequest, writeRequest, removeRequest, listRequestsOf, listRequestsFor,
  readSettings, writeSettings, setBuildersOn, removeSettings,
  type BindingRequest, type BindingSettings,
} from './records.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type BindingRefusal = { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): BindingRefusal => ({ ok: false, status, code, message });
const NOTE_MAX = 500;
const BUILDER_LEVELS = ['drafter', 'publisher', 'full'] as const;

async function appOf(storage: Storage, appId: string): Promise<AppIdentityRow | BindingRefusal> {
  if (!isAppId(appId)) return refuse(404, 'APP_NOT_FOUND', `"${String(appId).slice(0, 80)}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  return (await storage.getAppIdentity(appId)) ?? refuse(404, 'APP_NOT_FOUND', `No app has the id ${appId} on this node.`);
}

/** A person or their agent holding app:write; never an app's own token, a visitor or the anonymous caller. */
const mayAct = mayActOnAppHolding;

/** The app's owner, in person or through an agent holding app:write. */
const actsAsOwner = (caller: CallerContext, app: AppIdentityRow) => mayAct(caller) && caller.ownerGhii === app.ownerGhii;

/** An owner or admin of the organism, in person or through an agent holding app:write. */
async function actsAsManager(deps: Deps, caller: CallerContext, organism: OrganismRecord): Promise<boolean> {
  return mayAct(caller) && managesOrganism(deps.storage, organism, caller.principal, deps.config.nodeId);
}

const orgName = (o: OrganismRecord) => o.name || o.id;

/** Tell every owner and admin of the organism; a failed notice is logged, never a failure. */
export async function notifyManagers(deps: Deps, organism: OrganismRecord, msg: { type: string; title: string; body: string }): Promise<void> {
  const names = [...new Set([...organismOwners(organism), ...(organism.admins ?? [])])];
  for (const n of names) {
    await notify(deps.storage, `${n}@${deps.config.nodeId}`, { ...msg, link: '/v1/profile#organisms' })
      .catch((err: unknown) => logger.warn('organism app: a manager was not told', { organism: organism.id, error: String(err) }));
  }
}

const requestView = (r: BindingRequest) => ({
  app_id: r.appId, filename: r.filename, organism_id: r.organismId, asked_by: r.askedBy,
  ...(r.note ? { note: r.note } : {}), asked_at: r.askedAt, expires_at: r.expiresAt,
});

const buildersView = (s: BindingSettings | null) => (s?.builders ? { group: s.builders.group, level: s.builders.level } : null);

/** Bind: the column, the settings record, the audit line. The request, when there was one, is removed by the caller. */
export async function bindApp(deps: Deps, app: AppIdentityRow, organism: OrganismRecord, by: string): Promise<void> {
  const now = new Date().toISOString();
  await deps.storage.setAppOrganism(app.appId, organism.id);
  await writeSettings(deps.storage, { appId: app.appId, organismId: organism.id, builders: null, boundAt: now, boundBy: by, updatedAt: now });
  await recordAppAudit(deps.storage, { ownerGhii: app.ownerGhii, filename: app.filename, by, action: 'app.organism_bound', detail: { organism: organism.id } });
}

/** Where an app stands: its organism, its responsible person, its custody, its builders and an open request. */
export async function bindingStatus(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  const organism = app.organismId ? await storage.getOrganism(app.organismId) : null;
  const request = await readRequest(storage, app.appId);
  const reqOrg = request && request.organismId !== organism?.id ? await storage.getOrganism(request.organismId) : null;
  const caller = ask.caller;
  const reads = actsAsOwner(caller, app)
    || (!!organism && !caller.visitor && !caller.anonymous && await isActiveMember(storage, organism, caller.owner))
    || (!!reqOrg && await actsAsManager(deps, caller, reqOrg));
  if (!reads) return refuse(404, 'NOT_FOUND', 'No such app among yours or your organisms\'.');
  // What the caller may do here, for a page that shows only the buttons that answer.
  const manages = !!organism && await actsAsManager(deps, caller, organism);
  const answers = !!request && (request.askedBy === 'app'
    ? !!reqOrg && await actsAsManager(deps, caller, reqOrg) || (!!organism && request.organismId === organism.id && manages)
    : actsAsOwner(caller, app));
  return {
    ok: true as const, app_id: app.appId, app: `${app.ownerName}/${app.filename}`,
    organism: organism ? { id: organism.id, name: orgName(organism) } : null,
    responsible: app.ownerName, custody: app.custody ?? null,
    builders: organism ? buildersView(await readSettings(storage, app.appId)) : null,
    request: request ? { ...requestView(request), organism_name: reqOrg ? orgName(reqOrg) : organism ? orgName(organism) : null } : null,
    you: { owner: actsAsOwner(caller, app), manages, answers_request: answers },
  };
}

/** The apps bound to one organism and its open requests, for its members. */
/**
 * Who reads an organism's list of apps: the person in person, or their agent holding memory:read. An
 * app's own token, an ecosystem app, a visitor and the anonymous caller read none, whatever the person
 * granted them: the list tells which organisations the person is in and what they hold.
 */
const readsOrganismLists = (c: CallerContext) =>
  !c.anonymous && !c.visitor && (c.inPerson || (c.kind === 'agent' && c.has('memory:read')));

export async function organismApps(deps: Deps, ask: { caller: CallerContext; organismId: string; limit?: number; after?: string }) {
  const { storage } = deps;
  const organism = await storage.getOrganism(ask.organismId);
  if (!organism || !readsOrganismLists(ask.caller) || !(await isActiveMember(storage, organism, ask.caller.owner))) {
    return refuse(404, 'NOT_FOUND', 'No such organism among yours.');
  }
  const rows = await storage.listAppsOfOrganism(organism.id, { limit: ask.limit ?? 100, ...(ask.after ? { after: ask.after } : {}) });
  const apps = [];
  for (const r of rows) {
    const manifest = ((await storage.getApp(r.ownerGhii, r.filename))?.manifest ?? {}) as { name?: string; icon?: string };
    apps.push({
      app_id: r.appId, app: `${r.ownerName}/${r.filename}`, owner: r.ownerName, filename: r.filename,
      name: manifest.name || r.filename, icon: typeof manifest.icon === 'string' ? manifest.icon : null,
      responsible: r.ownerName, custody: r.custody ?? null,
      builders: buildersView(await readSettings(storage, r.appId)),
    });
  }
  const requests = [];
  for (const q of await listRequestsOf(storage, organism.id)) {
    const app = await storage.getAppIdentity(q.appId);
    requests.push({ ...requestView(q), owner: app?.ownerName ?? null });
  }
  const usage = await storage.sumAppSpaceUsageOfOrganism(organism.id);
  return {
    ok: true as const, organism: { id: organism.id, name: orgName(organism) }, apps, requests,
    you_manage: await actsAsManager(deps, ask.caller, organism),
    usage: { bytes: usage.bytes, quota_bytes: deps.config.appSpaceOrganismQuotaMb * 1024 * 1024 },
  };
}

/**
 * The apps of every organism the caller is a member of that has apps or open requests, one entry per
 * organism: App Catalog's Organisation apps view and the tool's list without an organism.
 */
export async function myOrganismApps(deps: Deps, ask: { caller: CallerContext }) {
  if (ask.caller.anonymous || ask.caller.visitor) return refuse(401, 'AUTH_REQUIRED', 'The organisations\' apps are read signed in.');
  if (!readsOrganismLists(ask.caller)) return refuse(403, 'ACCESS_DENIED', 'The organisations\' apps are read by the person and the agents of that person holding memory:read.');
  const organisms = await deps.storage.listOrganisms({ member: ask.caller.owner });
  const out = [];
  for (const o of organisms.slice(0, 100)) {
    const one = await organismApps(deps, { caller: ask.caller, organismId: o.id, limit: 200 });
    if (one.ok && (one.apps.length || one.requests.length)) {
      const { ok: _ok, ...rest } = one;
      void _ok;
      out.push(rest);
    }
  }
  return { ok: true as const, organisms: out };
}

/**
 * The open requests about the caller's own apps, for the owner's list of what waits for them
 * (transfer/service.ts listTransfers). Read by whoever reads the organisms' lists (readsOrganismLists):
 * the list tells which organisations the person deals with, and it answered an app's own token too
 * (security review portion 24, remark 16).
 */
export async function bindingRequestsForOwner(deps: Deps, caller: CallerContext) {
  if (!readsOrganismLists(caller)) return [];
  return (await listRequestsFor(deps.storage, caller.ownerGhii)).map(requestView);
}

/** Ask to bind an app to an organism, from either side. */
export async function requestBinding(deps: Deps, ask: { caller: CallerContext; appId: string; organismId: unknown; note?: unknown }) {
  const { storage, config } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  const organismId = typeof ask.organismId === 'string' ? ask.organismId.trim() : '';
  if (!organismId) return refuse(400, 'INVALID_INPUT', 'organism_id names the organism the app is bound to.');
  const organism = await storage.getOrganism(organismId);
  if (!organism) return refuse(404, 'ORGANISM_NOT_FOUND', `No organism ${organismId.slice(0, 80)} on this node.`);
  if (app.organismId) return refuse(409, 'ALREADY_BOUND', app.organismId === organism.id ? 'The app is already the organism\'s.' : 'The app belongs to another organism. It is unbound there first.');
  if (app.custody) return refuse(409, 'APP_IN_CUSTODY', 'The app is in custody; it is given to someone first.');
  const isOwner = actsAsOwner(ask.caller, app);
  const isManager = await actsAsManager(deps, ask.caller, organism);
  if (!isOwner && !isManager) {
    return refuse(ask.caller.anonymous ? 401 : 403, ask.caller.anonymous ? 'AUTH_REQUIRED' : 'FORBIDDEN',
      'The app\'s owner asks to bind it, or an owner or admin of the organism asks for it.');
  }
  // Rule 4: the responsible person is a member.
  if (!(await isActiveMember(storage, organism, app.ownerName))) {
    return refuse(409, 'NOT_A_MEMBER', `${app.ownerName} is not a member of ${orgName(organism)}. The app's owner joins the organism first.`);
  }
  const by = ask.caller.principal;
  // Both sides in one person: the ask is also the answer.
  if (isOwner && isManager) {
    await bindApp(deps, app, organism, by);
    await removeRequest(storage, app.appId);
    return { ok: true as const, bound: true, app_id: app.appId, organism: { id: organism.id, name: orgName(organism) } };
  }
  const open = await readRequest(storage, app.appId);
  if (open && open.organismId !== organism.id) return refuse(409, 'REQUEST_OPEN', 'The app has an open request to another organism. It is answered or withdrawn first.');
  // A repeat of the open request (same organism, same side) renews it and tells nobody again: each
  // repeat told every owner and admin once more (security review portion 24, F-0b2946162c).
  const repeat = !!open && open.askedBy === (isOwner ? 'app' : 'organism');
  const note = typeof ask.note === 'string' ? ask.note.trim().slice(0, NOTE_MAX) : '';
  const now = new Date();
  const req: BindingRequest = {
    appId: app.appId, filename: app.filename, organismId: organism.id, askedBy: isOwner ? 'app' : 'organism',
    principal: by, ownerGhii: app.ownerGhii, ...(note ? { note } : {}),
    askedAt: now.toISOString(), expiresAt: new Date(now.getTime() + config.appTransferOfferDays * 86_400_000).toISOString(),
  };
  await writeRequest(storage, req);
  if (repeat) return { ok: true as const, bound: false, request: requestView(req) };
  if (req.askedBy === 'app') {
    await notifyManagers(deps, organism, {
      type: 'app_organism_request', title: `${app.ownerName} asks to make ${app.filename} an app of ${orgName(organism)}`,
      body: `Accept it and the app belongs to the organism: its owners and admins decide who builds it and whether it moves. ${app.ownerName} stays its responsible person. Answer before ${req.expiresAt.slice(0, 10)}.`,
    });
  } else {
    await notify(storage, app.ownerGhii, {
      type: 'app_organism_request', title: `${orgName(organism)} asks to make ${app.filename} its app`,
      body: `Accept it and the app belongs to the organism: you stay its responsible person, and the organism's owners and admins decide who builds it and whether it moves. Answer before ${req.expiresAt.slice(0, 10)}.`,
    }).catch((err: unknown) => logger.warn('organism app: the owner was not told of a request', { appId: app.appId, error: String(err) }));
  }
  return { ok: true as const, bound: false, request: requestView(req) };
}

/** The open request and its app and organism, when the caller is the side that answers it. */
async function answerable(deps: Deps, caller: CallerContext, appId: string) {
  const req = await readRequest(deps.storage, appId);
  if (!req) return refuse(404, 'NOT_FOUND', 'This app has no open request.');
  const [app, organism] = await Promise.all([deps.storage.getAppIdentity(req.appId), deps.storage.getOrganism(req.organismId)]);
  if (!app || !organism || app.ownerGhii !== req.ownerGhii || app.organismId) {
    await removeRequest(deps.storage, req.appId);
    return refuse(409, 'REQUEST_STALE', 'The app or the organism changed after the request, so the request is withdrawn.');
  }
  const answers = req.askedBy === 'app' ? await actsAsManager(deps, caller, organism) : actsAsOwner(caller, app);
  return { req, app, organism, answers };
}

export async function acceptBinding(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const a = await answerable(deps, ask.caller, ask.appId);
  if ('ok' in a) return a;
  if (!a.answers) return refuse(403, 'FORBIDDEN', a.req.askedBy === 'app' ? 'An owner or admin of the organism accepts.' : 'The app\'s owner accepts.');
  if (!(await isActiveMember(deps.storage, a.organism, a.app.ownerName))) {
    await removeRequest(deps.storage, a.app.appId);
    return refuse(409, 'NOT_A_MEMBER', `${a.app.ownerName} is no longer a member of ${orgName(a.organism)}, so the request is withdrawn.`);
  }
  await bindApp(deps, a.app, a.organism, ask.caller.principal);
  await removeRequest(deps.storage, a.app.appId);
  const title = `${a.app.filename} is now an app of ${orgName(a.organism)}`;
  const body = `${a.app.ownerName} is its responsible person. The organism's owners and admins decide who builds it and whether it moves.`;
  if (a.req.askedBy === 'app') {
    await notify(deps.storage, a.app.ownerGhii, { type: 'app_organism_bound', title, body })
      .catch((err: unknown) => logger.warn('organism app: the owner was not told of the binding', { appId: a.app.appId, error: String(err) }));
  } else {
    await notifyManagers(deps, a.organism, { type: 'app_organism_bound', title, body });
  }
  return { ok: true as const, bound: true, app_id: a.app.appId, organism: { id: a.organism.id, name: orgName(a.organism) } };
}

export async function declineBinding(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const a = await answerable(deps, ask.caller, ask.appId);
  if ('ok' in a) return a;
  if (!a.answers) return refuse(404, 'NOT_FOUND', 'You have no open request to answer for this app.');
  await removeRequest(deps.storage, a.app.appId);
  const title = `The request to make ${a.app.filename} an app of ${orgName(a.organism)} was declined`;
  const body = 'Nothing changed: the app stays as it was.';
  if (a.req.askedBy === 'app') {
    await notify(deps.storage, a.app.ownerGhii, { type: 'app_organism_declined', title, body })
      .catch((err: unknown) => logger.warn('organism app: the owner was not told of the decline', { appId: a.app.appId, error: String(err) }));
  } else {
    await notifyManagers(deps, a.organism, { type: 'app_organism_declined', title, body });
  }
  return { ok: true as const, declined: true };
}

export async function cancelBinding(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const req = await readRequest(storage, ask.appId);
  if (!req) return refuse(404, 'NOT_FOUND', 'This app has no open request.');
  const [app, organism] = await Promise.all([storage.getAppIdentity(req.appId), storage.getOrganism(req.organismId)]);
  const asker = req.askedBy === 'app'
    ? !!app && actsAsOwner(ask.caller, app)
    : !!organism && await actsAsManager(deps, ask.caller, organism);
  if (!asker) return refuse(403, 'FORBIDDEN', 'The side that asked withdraws its request.');
  await removeRequest(storage, req.appId);
  return { ok: true as const, cancelled: true };
}

/** Revoke every live grant of the app and tell each person why. The number revoked. */
export async function revokeGrantsWithNotice(deps: Deps, app: AppIdentityRow, why: string): Promise<number> {
  const ref = `${app.ownerName}/${app.filename}`;
  // The one app's live grants, compared as the revoke compares; every grant of the node was read once
  // per app, so an organism's archive read the whole table once per bound app (F-09ff51d90a).
  const live = await deps.storage.listAppGrantsForApp(ref);
  await deps.storage.revokeAppGrantsForApp(ref);
  await deps.storage.deletePushSubscriptionsForApp(ref); // an app's devices go with its grant (services/app/grant-end.ts)
  for (const p of [...new Set(live.map(g => g.gaii).filter(p => p && p !== app.ownerGhii))]) {
    await notify(deps.storage, p, {
      type: 'app_organism_unbound', title: `${app.filename} changed hands`,
      body: `${why} The access you gave it has ended, and the app asks you again the next time you open it.`,
    }).catch((err: unknown) => logger.warn('organism app: a grantee was not told', { app: ref, error: String(err) }));
  }
  return live.length;
}

/**
 * Unbind without asking who: the app stays with its responsible person as a personal app, its builders
 * record goes, and the grants people gave it are revoked with notice (rule 5). The organism delete and
 * archive (hooks.ts) and the managers' unbind call it.
 */
export async function releaseApp(deps: Deps, app: AppIdentityRow, organism: OrganismRecord | null, by: string, why: string): Promise<void> {
  await deps.storage.setAppOrganism(app.appId, null);
  await removeSettings(deps.storage, app.appId);
  await revokeGrantsWithNotice(deps, app, why);
  await recordAppAudit(deps.storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by, action: 'app.organism_unbound', detail: { organism: organism?.id ?? app.organismId ?? null },
  });
  await notify(deps.storage, app.ownerGhii, {
    type: 'app_organism_unbound', title: `${app.filename} is your own app again`,
    body: `${why} It is no longer an app of ${organism ? orgName(organism) : 'the organism'}; you hold it as before it was bound.`,
  }).catch((err: unknown) => logger.warn('organism app: the owner was not told of the unbinding', { appId: app.appId, error: String(err) }));
}

/** Unbind an app, by an owner or admin of its organism (rule 2). */
export async function unbindApp(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  if (!app.organismId) return refuse(409, 'NOT_BOUND', 'The app belongs to no organism.');
  const organism = await storage.getOrganism(app.organismId);
  if (organism && !(await actsAsManager(deps, ask.caller, organism))) {
    return refuse(403, 'ORGANISM_APP', `${app.filename} belongs to the organism ${orgName(organism)}. Only its owners and admins unbind it.`);
  }
  // With the organism gone nobody manages it, and the act is the app's: its owner's, or an operator's.
  // It was asked of nobody, so any signed-in caller released the app and revoked the grants people gave
  // it (security review portion 24, F-10c3f96dde).
  if (!organism && !(mayAct(ask.caller) && (actsAsOwner(ask.caller, app) || await ask.caller.operator()))) {
    return refuse(ask.caller.anonymous ? 401 : 403, ask.caller.anonymous ? 'AUTH_REQUIRED' : 'FORBIDDEN',
      `The organism of ${app.filename} is gone. The app's owner unbinds it, or an operator.`);
  }
  if (app.custody === 'organism') return refuse(409, 'APP_IN_CUSTODY', 'The app waits for a new responsible person. Give it to a member or keep it first; then unbind it.');
  await releaseApp(deps, app, organism, ask.caller.principal, `${organism ? orgName(organism) : 'The organism'} released the app ${app.filename}.`);
  if (organism) {
    await notifyManagers(deps, organism, {
      type: 'app_organism_unbound', title: `${app.filename} is no longer an app of ${orgName(organism)}`,
      body: `It stays with ${app.ownerName} as their own app.`,
    });
  }
  return { ok: true as const, unbound: true, app_id: app.appId, responsible: app.ownerName };
}

/** Name the one group that builds the app and its level, or none (null), by an owner or admin of its organism. */
export async function setOrganismBuilders(deps: Deps, ask: { caller: CallerContext; appId: string; group: unknown; level?: unknown }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  if (!app.organismId) return refuse(409, 'NOT_BOUND', 'The app belongs to no organism; its owner says who builds it.');
  const organism = await storage.getOrganism(app.organismId);
  if (!organism) return refuse(409, 'NOT_BOUND', 'The app\'s organism is gone.');
  if (!(await actsAsManager(deps, ask.caller, organism))) {
    return refuse(403, 'ORGANISM_APP', `${app.filename} belongs to the organism ${orgName(organism)}. Only its owners and admins say who builds it.`);
  }
  let builders: BindingSettings['builders'] = null;
  if (ask.group !== null && ask.group !== undefined && ask.group !== '') {
    if (typeof ask.group !== 'string' || !(await storedGroupIds(storage, organism.id)).has(ask.group)) {
      return refuse(400, 'INVALID_INPUT', `group is the id of one of ${orgName(organism)}'s groups (aimeat_organism_groups lists them), or null for none.`);
    }
    const level = ask.level ?? 'drafter';
    if (!(BUILDER_LEVELS as readonly unknown[]).includes(level)) return refuse(400, 'INVALID_INPUT', `level is one of ${BUILDER_LEVELS.join(', ')}.`);
    builders = { group: ask.group, level: level as typeof BUILDER_LEVELS[number] };
  }
  if (!(await setBuildersOn(storage, app.appId, builders))) {
    // A binding made before its settings record existed: write it now.
    const now = new Date().toISOString();
    await writeSettings(storage, { appId: app.appId, organismId: organism.id, builders, boundAt: now, boundBy: ask.caller.principal, updatedAt: now });
  }
  await recordAppAudit(storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by: ask.caller.principal, action: 'app.organism_builders',
    detail: { organism: organism.id, group: builders?.group ?? null, level: builders?.level ?? null },
  });
  return { ok: true as const, app_id: app.appId, builders };
}

/** End custody 'organism' by keeping the app: its holder, an owner or admin of the organism, becomes its responsible person. */
export async function keepApp(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  if (app.custody !== 'organism' || !app.organismId) return refuse(409, 'NOT_IN_CUSTODY', 'The app has a responsible person already.');
  const organism = await storage.getOrganism(app.organismId);
  if (!organism || !actsAsOwner(ask.caller, app) || !(await actsAsManager(deps, ask.caller, organism))) {
    return refuse(403, 'FORBIDDEN', 'The app\'s holder keeps it when they are an owner or admin of its organism. Otherwise the organism gives it to a member (aimeat_app_transfer).');
  }
  await storage.setAppCustody(app.appId, null);
  await notifyManagers(deps, organism, {
    type: 'app_organism_responsible', title: `${app.ownerName} is the responsible person of ${app.filename}`,
    body: 'The app\'s paid calls, sales and AI work again.',
  });
  return { ok: true as const, app_id: app.appId, responsible: app.ownerName };
}
