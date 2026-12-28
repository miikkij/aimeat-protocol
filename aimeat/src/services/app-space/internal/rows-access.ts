/**
 * @file src/services/app-space/internal/rows-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read, append and remove the rows of one row space of an app's own space: the
 *   one decision the row routes, the MCP tools and the CLI (through REST) ask. The row space is
 *   declared in the app's data map (data-map-record/app-space-rows.ts); a space the map does not declare
 *   takes no rows and shows none.
 *
 *   READERS. The live side: the audience the declaration names (public, signed-in, members, builders),
 *   as for a key or a file (access.ts readerAudiences). The draft side: its writers only. An agent
 *   reads past the public rows with `memory:read`. The operator reads any row space for moderation;
 *   the read goes in the app's audit log.
 *
 *   APPENDERS. Only a person signed in to this node appends, in their own name: in person, through the
 *   app's own token, or through their agent with `memory:write`. Who of them, the declaration says:
 *   `users` anyone signed in, `members` the app's roster (and its builders), `builders` the owner and
 *   the co-developers who write that side. The draft side takes rows from its writers only. A token of
 *   another app, an ecosystem app, a visitor from another node and the anonymous caller never append.
 *
 *   REMOVERS. The author removes their own row when the space allows it (`own` edit or delete). The
 *   builders who write the side remove any row, which is how an app moderates; the operator removes
 *   any row too, and the removal goes in the app's audit log. rows.ts reads the row's author and
 *   applies this answer.
 * @structure decideAppRows(deps, ask) · AppRowsAct · AppRowsDecision
 * @usage const d = await decideAppRows({ storage }, { caller, appClaim, appId, space: 'scores', act: 'append' });
 * @version-history
 *   2026-12-28 — `kept`: the rows of an app of a closed account that an organism's members keep (security
 *     review portion 85, C-4).
 *   2026-12-26 — A refusal tells a stranger of an app kept from strangers nothing (access.ts spaceRefusalFor);
 *     the refusal of an undeclared space names the declared ones.
 *   v1.2.0 — 2026-12-22 — The app and whose token it is come from access.ts spaceCaller, which refuses
 *     the rows of an app the operator hid (security review portion 30, F-55b22dea49).
 *   v1.1.0 — 2026-12-08 — A reader's read and an allowed append record the space's day (touch.ts;
 *     app space phase 4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { builderRung, readerAudiences, spaceCaller, spaceRefusalFor, writesSide, type AppSpaceSide, type SpaceCaller } from '../access.js';
import { getMember } from '../../app-members/members.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import type { AppSpaceAudience } from '../../data-map-record/app-space-parts.js';
import { rowSpaceNames, rowSpaceOf, type AppRowSpaceDecl } from '../../data-map-record/app-space-rows.js';
import { touchSpace } from './touch.js';

export type AppRowsAct = 'read' | 'append' | 'delete';

export interface AppRowsAsk {
  caller: CallerContext;
  /** The `app` claim of an app token (`owner/filename`), when the caller is one. */
  appClaim?: string | null;
  /** The token's draft marker: an app token minted on the draft origin works on the draft side. */
  draftClaim?: boolean;
  appId: string;
  space: string;
  act: AppRowsAct;
  /** The side a caller that is not an app token asks for. Default live. */
  side?: AppSpaceSide;
}

export type AppRowsDecision =
  | {
    ok: true; app: AppIdentityRow; side: AppSpaceSide; decl: AppRowSpaceDecl;
    /** The caller is this app's own token. */
    ownApp: boolean;
    /** The person in whose name the caller acts (a GHII), or null for a reader who is nobody's. */
    person: string | null;
    /** The caller writes this side as a builder: removes any row, appends past the per-minute limit. */
    builder: boolean;
    /** The app is closed: only its owner and the operator are here, and nobody else hears a change, unless `kept`. */
    closed: boolean;
    /** SpaceCaller.kept: the members of one organism are here too, and hear it. */
    kept?: true;
    /** The caller is the operator acting for moderation; the act goes in the app's audit log. */
    operator?: true;
  }
  | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): AppRowsDecision => ({ ok: false, status, code, message });

const audienceWords: Record<AppSpaceAudience, string> = {
  public: 'everyone', 'signed-in': 'people signed in to this node', members: 'the app\'s members', builders: 'the app\'s builders',
};

/** Decide one act on one row space. A refusal names the status, the code and the reason in words a person reads. */
export async function decideAppRows(deps: { storage: Storage }, ask: AppRowsAsk): Promise<AppRowsDecision> {
  const at = await spaceCaller(deps.storage, ask);
  if (!at.ok) return at;
  const decided = await decideFor(deps.storage, ask, at);
  return decided.ok ? { ...decided, ...(at.kept ? { kept: true as const } : {}) } : spaceRefusalFor(deps.storage, at, ask, decided);
}

async function decideFor(storage: Storage, ask: AppRowsAsk, at: SpaceCaller): Promise<AppRowsDecision> {
  const { caller } = ask;
  const { app, side, ownApp, outsider, closed } = at;

  const map = await readAppDataMap(storage, app.ownerGhii, appDataMapId(app.filename)) as { space?: { rows?: unknown } } | null;
  const decl = rowSpaceOf(map?.space, ask.space);
  if (!decl) {
    const names = rowSpaceNames(map?.space);
    return refuse(404, 'ROW_SPACE_NOT_FOUND', names.length
      ? `This app declares no row space "${ask.space}". Its row spaces are: ${names.join(', ')}.`
      : `This app declares no row spaces. A row space is declared in the app's data map, in space.rows (aimeat_datamap_set).`);
  }

  const rung = outsider ? null : await builderRung(storage, caller, app);
  const builder = writesSide(rung, side);
  const isAgent = caller.kind === 'agent' && !caller.anonymous;
  // The person in whose name the caller acts. Never a visitor from another node (their rows wait for
  // the federation, app space spec §20), an ecosystem app or a token of another app.
  const person = (caller.anonymous || caller.visitor || outsider) ? null : caller.ownerGhii;

  if (ask.act === 'read') {
    let reads = await readerAudiences({ storage, caller, app, side, rung, outsider });
    if (isAgent && !ownApp && !caller.has('memory:read')) {
      if (reads.includes(decl.audience) && decl.audience !== 'public') {
        return refuse(403, 'SCOPE_DENIED', 'Reading the rows of this row space needs the memory:read permission.');
      }
      reads = reads.filter(r => r === 'public');
    }
    if (reads.includes(decl.audience) && !at.moderating) {
      await touchSpace(storage, app, 'read');
      return { ok: true, app, side, decl, ownApp, person, builder, closed };
    }
    if (!caller.anonymous && !caller.visitor && await caller.operator()) return { ok: true, app, side, decl, ownApp, person, builder: false, closed, operator: true };
    if (caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'The rows of this row space are not public. Sign in to read them.');
    return refuse(403, 'FORBIDDEN', side === 'draft'
      ? 'The draft side of an app space is read by the app\'s owner, the owner\'s agents and its collaborators.'
      : `The rows of "${decl.name}" are for ${audienceWords[decl.audience]}.`);
  }

  if (caller.anonymous) return refuse(401, 'AUTH_REQUIRED', ask.act === 'append' ? 'Appending a row needs a sign-in.' : 'Removing a row needs a sign-in.');
  if (!person) {
    if (ask.act === 'delete' && !caller.visitor && await caller.operator()) return { ok: true, app, side, decl, ownApp, person: null, builder: false, closed, operator: true };
    return refuse(403, 'FORBIDDEN', 'Only a person signed in to this node writes rows here, in their own name. A token of another app, an ecosystem app and a visitor from another node do not.');
  }
  if (isAgent && !ownApp && !caller.has('memory:write')) {
    return refuse(403, 'SCOPE_DENIED', 'Writing a row in an app space needs the memory:write permission: the row is written in the name of the agent\'s owner. The owner adds it to this agent on the Agents page.');
  }

  if (ask.act === 'delete') {
    const operator = !builder && !caller.visitor && await caller.operator();
    return { ok: true, app, side, decl, ownApp, person, builder, closed, ...(operator ? { operator: true as const } : {}) };
  }

  // Append.
  if (side === 'draft') {
    return builder ? { ok: true, app, side, decl, ownApp, person, builder, closed }
      : refuse(403, 'FORBIDDEN', 'The draft side of an app space takes rows from the app\'s owner, the owner\'s agents and its collaborators only.');
  }
  if (decl.append === 'builders' && !builder) {
    return refuse(403, 'FORBIDDEN', `"${decl.name}" takes rows from the app's builders only.`);
  }
  if (decl.append === 'members' && rung === null && (await getMember(storage, `${app.ownerName}/${app.filename}`, caller.principal)) === null) {
    return refuse(403, 'FORBIDDEN', `"${decl.name}" takes rows from the app's members only.`);
  }
  await touchSpace(storage, app, 'write');
  return { ok: true, app, side, decl, ownApp, person, builder, closed };
}
