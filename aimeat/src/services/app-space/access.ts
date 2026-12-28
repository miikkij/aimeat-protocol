/**
 * @file src/services/app-space/access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may do what in an app's own space: the ONE decision every surface asks (REST,
 *   the MCP tools, the CLI dispatch through REST). An app space is owned by the app's owner and is
 *   never a principal; every right in it comes from a person.
 *
 *   WRITERS. The owner and the owner's agents write both sides. A co-developer writes by build level
 *   (services/app-rights/dev-grant.ts): a drafter the draft side only, a publisher or full both sides. The
 *   app's own token writes only when the person signed in to it is a writer for that side. A token of
 *   another app, an ecosystem app, a visitor from another node and the anonymous caller never write.
 *   An agent writes with `app:write`; the person in person needs no word.
 *
 *   READERS. The draft side: its writers only. The live side: the audience the app's data map gives
 *   the part (data-map-record/app-space-parts.ts): public, signed-in (an account of this node), members (the
 *   app's roster) or builders, the default. A token of another app reads public parts only. An agent
 *   reads a part that is not public with `memory:read`.
 *
 *   THE OPERATOR reads any part for moderation; the answer carries `operatorRead` and the route
 *   writes the entry in the app's audit log before it answers. The operator does not write.
 *
 *   AN APP THE OPERATOR HID (services/app-access/access.ts appClosureOf) keeps its space for its owner and
 *   the operator, as it keeps its page; everybody else gets the answer of an app that does not exist,
 *   public parts included. The operator's read is a moderation read, whatever the part's audience.
 *   An app only its owner opens (access 'owner') keeps its space the same way, with one difference: a
 *   caller without a session gets 401 SIGN_IN_REQUIRED, because the owner's own page sends its first
 *   read without one (sdk-libs/_core/public-fetch.js).
 *   An app opened to one organism that only its owner's closed account closes keeps its space for that
 *   organism's active members as well, each part for the audience it had, and asks a caller without a
 *   session to sign in (Jouni, 2026-12-28).
 *
 *   AN APP KEPT FROM STRANGERS (services/app-rights/stranger-gate.ts keptFromStranger: behind a code and in no
 *   list). Its declared parts answer as declared. Every refusal for a caller with no relation to it is
 *   that of an app that does not exist, except that a caller without a session gets 401 AUTH_REQUIRED:
 *   the app's own page reads its space without one for a visitor who gave the code.
 *
 *   NEVER compare two space owners with isSameOwner: `app:A` and `app:B` parse to the same empty owner.
 * @structure spaceCaller(storage, ask) · spaceRefusalFor(storage, at, ask, refusal) · decideAppSpace(deps, ask) · AppSpaceAct · AppSpaceSide ·
 *   AppSpaceDecision · builderRung · principalWritesSpace
 * @usage const d = await decideAppSpace({ storage, config }, { caller, appClaim: req.auth?.app, appId, act: 'read', part });
 * @version-history
 *   2026-12-28 — The members of the organism an app is opened to keep its space when its owner's account closes
 *     (security review portion 85, C-4).
 *   2026-12-26 — spaceRefusalFor: a refusal tells a stranger of an app kept from strangers nothing.
 *   v1.5.0 — 2026-12-26 — The space of an app only its owner opens is its owner's and the operator's.
 *   v1.4.0 — 2026-12-22 — spaceCaller: the app and whose token it is, once for the space, its rows and
 *     adopt; it refuses the space of an app the operator hid (security review portion 30, F-55b22dea49).
 *   v1.3.0 — 2026-12-13 — principalWritesSpace: the write right asked again from a principal alone,
 *     for the upload address's PUT (services/upload/principal.ts).
 *   v1.2.0 — 2026-12-08 — An allowed write and a reader's read record the space's day (touch.ts; app
 *     space phase 4); an operator's read for moderation does not.
 *   v1.1.0 — 2026-12-08 — writesSide and readerAudiences exported for the row spaces (rows-access.ts).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { CallerContext } from '../caller-context.js';
import { effectiveDevLevel, mayAct } from '../app-rights/dev-grant.js';
import { equalAppId } from '../app-record/record-keys.js';
import { getMember } from '../app-members/members.js';
import { appClosureOf, keptForCaller } from '../app-access/access.js';
import { appKnownToCaller } from '../app-rights/stranger-gate.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { audienceOfPart, type AppSpaceAudience, type AppSpaceParts } from '../data-map-record/app-space-parts.js';
import { isAppId } from '../../utils/app-id.js';
import { isGEAI, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { touchSpace } from './internal/touch.js';

export type AppSpaceAct = 'read' | 'write' | 'delete' | 'promote' | 'usage';
export type AppSpaceSide = 'live' | 'draft';

export interface AppSpaceAsk {
  caller: CallerContext;
  /** The `app` claim of an app token (`owner/filename`), when the caller is one. */
  appClaim?: string | null;
  /** The token's draft marker: an app token minted on the draft origin works on the draft side. */
  draftClaim?: boolean;
  appId: string;
  act: AppSpaceAct;
  /** The key or file path the act is on. A list names the prefix it lists. */
  part?: { kind: 'keys' | 'files'; path: string };
  /** The side a caller that is not an app token asks for. Default live. */
  side?: AppSpaceSide;
}

export type AppSpaceDecision =
  | {
    ok: true; app: AppIdentityRow; side: AppSpaceSide; audience: AppSpaceAudience | null; builder: boolean; operatorRead?: true;
    /** The audiences this caller reads on this side: a list filters each entry by them. */
    reads: readonly AppSpaceAudience[];
    /** The parts the data map declares, for a list to find each entry's audience. */
    space: AppSpaceParts | null;
    /** The app is closed (SpaceCaller.closed): the answer is for the one caller, and no cache may share it. */
    closed: boolean;
  }
  | { ok: false; status: number; code: string; message: string };

const ALL_AUDIENCES: readonly AppSpaceAudience[] = ['public', 'signed-in', 'members', 'builders'];

type SpaceRefusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): SpaceRefusal => ({ ok: false, status, code, message });
const noSuchApp = (appId: string): SpaceRefusal => refuse(404, 'APP_NOT_FOUND', `No app has the id ${appId} on this node.`);

/** The app a call names, and what the caller's credential is to it. */
export interface SpaceCaller {
  ok: true;
  app: AppIdentityRow;
  /** The side the call works on: an app token's own, else the one asked for (live by default). */
  side: AppSpaceSide;
  /** The caller is this app's own token. */
  ownApp: boolean;
  /** A token of another app, or an ecosystem app: a reader of public parts and nothing else. */
  outsider: boolean;
  /** The app is closed (services/app-access/access.ts appClosureOf), and the caller is one of those it still lets in. */
  closed: boolean;
  /** Only the owner's closed account closes the app, and the members of the organism it is opened to keep it. */
  kept: boolean;
  /** The caller is let into a closed app as the operator, not as its owner. */
  moderating: boolean;
}

/**
 * The start of every decision about an app's space: the app of a stable id, whose token the caller
 * holds, and whether the operator hid the app. What the caller may then do is each decision's own.
 */
export async function spaceCaller(
  storage: Storage, ask: Pick<AppSpaceAsk, 'caller' | 'appClaim' | 'draftClaim' | 'appId' | 'side'>,
): Promise<SpaceCaller | SpaceRefusal> {
  const { caller } = ask;
  if (!isAppId(ask.appId)) return refuse(404, 'APP_NOT_FOUND', `"${ask.appId}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  const missing = noSuchApp(ask.appId);
  const app = await storage.getAppIdentity(ask.appId);
  if (!app) return missing;

  const isAppToken = caller.roles.includes('app');
  const ownApp = isAppToken && typeof ask.appClaim === 'string' && equalAppId(ask.appClaim, `${app.ownerName}/${app.filename}`);
  // An app token works on the side its origin gave it; nobody else's choice of side reaches it.
  const side: AppSpaceSide = isAppToken ? (ask.draftClaim ? 'draft' : 'live') : (ask.side ?? 'live');
  const outsider = (isAppToken && !ownApp) || caller.kind === 'ecosystem';

  const closure = await appClosureOf(storage, app);
  let moderating = false;
  if (closure) {
    const known = !caller.anonymous && !caller.visitor;
    if (!known || (caller.ownerGhii !== app.ownerGhii && !(await keptForCaller(storage, closure, caller.auth)))) {
      moderating = known && await caller.operator();
      if (!moderating) {
        return (!closure.operatorHidden || closure.keptFor) && caller.anonymous
          ? refuse(401, 'SIGN_IN_REQUIRED', 'Sign in to use this app.')
          : missing;
      }
    }
  }
  return { ok: true, app, side, ownApp, outsider, closed: closure !== null, kept: !!closure?.keptFor, moderating };
}

/** The rung of a co-developer, or 'owner', or null for anyone who does not build this app. */
export async function builderRung(
  storage: Storage, caller: CallerContext, app: AppIdentityRow,
): Promise<'owner' | number | null> {
  // A session from another node and the shared anonymous principal never build here: a visitor's
  // account name may equal a local account's, and the roster is read by account name.
  if (caller.visitor || caller.anonymous) return null;
  if (caller.kind === 'ecosystem') return null;
  if (caller.ownerGhii === app.ownerGhii) return 'owner';
  const dev = await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: caller.principal });
  return dev ? dev.level : null;
}

/** Whether a builder of this rung writes this side. */
export const writesSide = (rung: 'owner' | number | null, side: AppSpaceSide): boolean =>
  rung === 'owner' || (typeof rung === 'number' && mayAct(rung, side === 'draft' ? 'draft' : 'publish'));

/**
 * Whether `principal` still writes `side` of this app's space, asked again when the bytes of an
 * upload address minted for the space arrive (services/upload/principal.ts): a collaborator whose level
 * the owner lowered inside the address's hour stores nothing. The rungs are builderRung's, read from
 * the principal the token names; an ecosystem app and a principal of another node never write, and a
 * collaborator does not write the space of a closed app, except one who is a member of the organism that
 * keeps the app of a closed account. The permission word an agent needs
 * is asked by the upload check itself.
 */
export async function principalWritesSpace(
  storage: Storage, app: AppIdentityRow, principal: string, side: AppSpaceSide,
): Promise<boolean> {
  const owner = localAccountOf(principal);
  if (isGEAI(principal) || owner === null) return false;
  if (ownerGhiiOf(principal) === app.ownerGhii) return true;
  const closure = await appClosureOf(storage, app);
  if (closure && !(await keptForCaller(storage, closure, { sub: principal, owner }))) return false;
  const dev = await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal });
  return writesSide(dev ? dev.level : null, side);
}

/**
 * What a refusal says to this caller: itself, or, for a caller with no relation to an app that is kept
 * from strangers, the answer of an app that does not exist (the header). The app's own token is held by
 * somebody who opened the app.
 */
export async function spaceRefusalFor(
  storage: Storage, at: Pick<SpaceCaller, 'app' | 'ownApp'>, ask: Pick<AppSpaceAsk, 'caller' | 'appId'>, refusal: SpaceRefusal,
): Promise<SpaceRefusal> {
  if (at.ownApp || await appKnownToCaller(storage, ask.caller, at.app)) return refusal;
  return ask.caller.anonymous
    ? refuse(401, 'AUTH_REQUIRED', 'This part of the app space is not public. Sign in to read it.')
    : noSuchApp(ask.appId);
}

/** Decide one act. A refusal names the status, the code and the reason in words a person reads. */
export async function decideAppSpace(
  deps: { storage: Storage; config?: AimeatConfig }, ask: AppSpaceAsk,
): Promise<AppSpaceDecision> {
  const at = await spaceCaller(deps.storage, ask);
  if (!at.ok) return at;
  const decided = await decideFor(deps.storage, ask, at);
  return decided.ok ? decided : spaceRefusalFor(deps.storage, at, ask, decided);
}

async function decideFor(storage: Storage, ask: AppSpaceAsk, at: SpaceCaller): Promise<AppSpaceDecision> {
  const { caller } = ask;
  const { app, side, ownApp, outsider, closed } = at;
  const rung = outsider ? null : await builderRung(storage, caller, app);
  const isAgent = caller.kind === 'agent' && !caller.anonymous;

  if (ask.act === 'write' || ask.act === 'delete' || ask.act === 'promote') {
    const wantedSide: AppSpaceSide = ask.act === 'promote' ? 'live' : side;
    if (!writesSide(rung, wantedSide)) {
      if (typeof rung === 'number' && writesSide(rung, 'draft')) {
        return refuse(403, 'DRAFT_ONLY', ask.act === 'promote'
          ? 'Your build level writes the draft side of this app space; promoting the draft to live needs the publisher or full level, or the owner.'
          : 'Your build level writes the draft side of this app space only. Write with side "draft", or ask the owner for the publisher level.');
      }
      if (caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'Writing in an app space needs a sign-in.');
      return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, the owner\'s agents and the app\'s collaborators write in its app space.');
    }
    // The person in person needs no word; the app's own token acts for a person who is a writer.
    if (isAgent && !ownApp && !caller.has('app:write')) {
      return refuse(403, 'SCOPE_DENIED', 'Writing in an app space needs the app:write permission. The owner adds it to this agent on the Agents page.');
    }
    await touchSpace(storage, app, 'write');
    return { ok: true, app, side: wantedSide, audience: null, builder: true, reads: ALL_AUDIENCES, space: null, closed };
  }

  if (ask.act === 'usage') {
    if (rung !== null && !at.moderating) return { ok: true, app, side, audience: null, builder: true, reads: ALL_AUDIENCES, space: null, closed };
    if (!caller.anonymous && await caller.operator()) return { ok: true, app, side, audience: null, builder: false, operatorRead: true, reads: ALL_AUDIENCES, space: null, closed };
    return refuse(caller.anonymous ? 401 : 403, caller.anonymous ? 'AUTH_REQUIRED' : 'FORBIDDEN', 'The use of an app space is shown to its owner, its collaborators and the operator.');
  }

  // Reads. The draft side has no audiences: its writers read all of it and nobody else reads any.
  const space = side === 'live'
    ? ((await readAppDataMap(storage, app.ownerGhii, appDataMapId(app.filename))) as { space?: AppSpaceParts } | null)?.space ?? null
    : null;
  const audience: AppSpaceAudience = side === 'live' && ask.part ? audienceOfPart(space, ask.part) : 'builders';
  let reads = await readerAudiences({ storage, caller, app, side, rung, outsider });
  // An agent reads past the public parts with memory:read; the app's own token reads for its person.
  if (isAgent && !ownApp && !caller.has('memory:read')) {
    if (reads.includes(audience) && audience !== 'public') {
      return refuse(403, 'SCOPE_DENIED', 'Reading this part of the app space needs the memory:read permission.');
    }
    reads = reads.filter(r => r === 'public');
  }
  if (reads.includes(audience) && !at.moderating) {
    await touchSpace(storage, app, 'read');
    return { ok: true, app, side, audience, builder: rung !== null, reads, space, closed };
  }
  if (!caller.anonymous && !caller.visitor && await caller.operator()) {
    return { ok: true, app, side, audience, builder: false, operatorRead: true, reads: ALL_AUDIENCES, space, closed };
  }
  if (caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'This part of the app space is not public. Sign in to read it.');
  return refuse(403, 'FORBIDDEN', side === 'draft'
    ? 'The draft side of an app space is read by the app\'s owner, the owner\'s agents and its collaborators.'
    : `This part of the app space is for ${audience === 'members' ? 'the app\'s members' : audience === 'signed-in' ? 'people signed in to this node' : 'the app\'s builders'}.`);
}

/** The audiences one caller reads on one side, before the agent's memory:read word. */
export async function readerAudiences(a: {
  storage: Storage; caller: CallerContext; app: AppIdentityRow; side: AppSpaceSide;
  rung: 'owner' | number | null; outsider: boolean;
}): Promise<readonly AppSpaceAudience[]> {
  if (a.side === 'draft') return writesSide(a.rung, 'draft') ? ALL_AUDIENCES : [];
  if (a.outsider || a.caller.anonymous || a.caller.visitor) return ['public'];
  if (a.rung !== null) return ALL_AUDIENCES;
  const member = (await getMember(a.storage, `${a.app.ownerName}/${a.app.filename}`, a.caller.principal)) !== null;
  return member ? ['public', 'signed-in', 'members'] : ['public', 'signed-in'];
}
