/**
 * @file src/services/app/read-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may see a published app at all: the operator-hidden gate and the sign-in gate of
 *   GET /v1/apps/:owner/:filename, written once, so the version list (REST and the MCP action) answers
 *   what the app's own read answers for the same caller (codebase analysis 2026-11-03, item A1).
 *
 *   The two gates are the read route's own decisions, moved here unchanged: routes/apps/read.ts asks
 *   hiddenFromReader() where it asked the operator-hidden question inline, and routes/apps/open.ts
 *   signInGateRefused() asks signInGateOf(). The access code and the pacing licence stay in the read
 *   route: they guard the app's content, and a version list carries none.
 *
 *   mayPassAppCode() is the owner's pass past the app's access code and its raw-download protection,
 *   written once for the app read, the raw download, the catalogue's code column and the config read
 *   (REST and MCP).
 * @structure AppReader · hiddenFromReader() · signInGateOf() · callerAppReader() · readerOfCaller() · boundAppRefusal() · accountAppReader() · appReadRefusal() · codedFromStranger() · SIGN_IN_REFUSAL · mayPassAppCode()
 * @usage
 *   const refusal = await appReadRefusal(storage, config, app, current, reader, notFoundMessage);
 *   if (refusal) return refuse(refusal.status, refusal.code, refusal.message);
 *   const exempt = mayPassAppCode(callerOf(req, nodeId, storage), viewerOwner, app, req.auth?.app) || await operatorReads();
 * @version-history
 *   2026-12-25 — codedFromStranger(): an unlisted app behind a code answers a stranger's API read as a
 *     missing app does, in the versions, forks and lineage and in the JSON answer of the app read
 *     (consumer accounts phase 1, row 7).
 *   2026-12-16 — readerOfCaller(): the AppReader of a REST request that may be signed out, for the app's
 *     skills list and the WebMCP listing; boundAppRefusal(): the app read's gates for the app a skill
 *     binding names, which the skills lists ask on REST and MCP (security review portion 23).
 *   2026-12-16 — mayPassAppCode(): the owner's pass past the access code and the raw-download
 *     protection was written five times with three tests; the raw download and the config read let any
 *     token in the owner's name past them (security review portion 22, C5, F-b0e022052a, F-8ab61269ac).
 *   2026-11-28 — callerAppReader marks the reader anonymous from caller.anonymous, so the minted anonymous token reads an app's versions as nobody (secaudit2026nov26).
 *   2026-11-19 — accountAppReader(): the fork gate and the grown-genre offer ask signInGateOf() too, so
 *     an app opened to one organism gives its source only to the people the read gate admits (feature
 *     audit 2026-11-19, 1.1 and 1.2).
 *   2026-11-04 — Initial: the operator-hidden and sign-in gates of the app read, extracted for the
 *     version list (codebase analysis 2026-11-03, item A1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { appListingOf } from '../../storage/types/apps.js';
import { getMember } from './members.js';
import { effectiveDevLevel } from './dev-grant.js';
import { hasLicenseUnderAnyName } from './transfer/former-names.js';
import { isSameAccount } from '../../utils/same-account.js';
import { appNeedsSignIn, mayOpenApp } from './access.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { operatorOverride } from '../operator/override.js';
import type { CallerContext } from '../caller-context.js';
import { tokenOfThisApp } from './record-keys.js';
import { resolveBindingRef } from './app-ref.js';
import { localAccountName } from '../../utils/gaii.js';

/** The caller of an app read, in the form both the REST routes and the MCP tool can give. */
export interface AppReader {
  /** The caller's credential: `req.auth` on REST, the session's caller on MCP; undefined signed out. */
  auth: AudienceAuth | undefined;
  /**
   * The caller's own account name (canonicalOwner on REST, the session's owner on MCP). Asked only
   * when `auth` is present, and at most where the read route asked it.
   */
  viewerOwner: () => Promise<string>;
  /** The operator's pass to another person's app (operatorOverride: writes the operator trail). */
  operatorReads: () => Promise<boolean>;
  /** A grant from POST /v1/apps/:owner/:filename/open for this app (REST `?access=`). */
  accessGranted?: () => Promise<boolean>;
}

/**
 * The operator-hidden gate: true when `current` (the row whose settings decide) is hidden from this
 * caller. Only the app's owner and an operator see a hidden app; anybody else gets the answer a
 * missing app gets, so moderation is not revealed.
 */
export async function hiddenFromReader(current: Pick<AppRecord, 'operatorHidden'>, appOwnerName: string, reader: AppReader): Promise<boolean> {
  if (!current.operatorHidden) return false;
  const isOwner = reader.auth ? isSameAccount(await reader.viewerOwner(), appOwnerName) : false;
  return !isOwner && !(await reader.operatorReads());
}

/**
 * The sign-in gate: null when the caller may open the app (it needs no sign-in, the caller holds an
 * opening grant, is the owner, is an account the app's setting admits, or an operator), else whether
 * the caller is an account of this node (403) or not (401).
 */
export async function signInGateOf(
  storage: Storage, config: AimeatConfig, app: Pick<AppRecord, 'ownerName'>, current: AppRecord, reader: AppReader,
): Promise<{ account: boolean } | null> {
  if (!appNeedsSignIn(config, current)) return null;
  if (reader.accessGranted && await reader.accessGranted()) return null;
  const account = isNodeAccount(reader.auth);
  if (account) {
    if (isSameAccount(await reader.viewerOwner(), app.ownerName) || await mayOpenApp(storage, config, current, reader.auth) || await reader.operatorReads()) return null;
  }
  return { account };
}

/**
 * The caller of an MCP session as an AppReader for one app: its account is the session's owner, and
 * an operator's pass writes the operator trail as the REST read's does. A session holds no opening
 * grant.
 */
export function callerAppReader(
  storage: Storage, config: AimeatConfig, caller: CallerContext, filename: string,
): (appOwnerName: string) => AppReader {
  // caller.anonymous covers the minted anonymous token, which reads as kind 'agent' (secaudit2026nov26).
  const auth = { ...caller.auth, ...(caller.anonymous ? { anonymous: true } : {}) };
  return (appOwnerName) => {
    let operatorRead: boolean | undefined;
    return {
      auth,
      viewerOwner: async () => caller.owner,
      operatorReads: async () => (operatorRead ??= await operatorOverride(
        storage, config, auth, { ownerOf: appOwnerName, area: 'app', action: 'read', subject: filename })),
    };
  };
}

/**
 * The app read's refusal for the app a skill binding names (`app:<owner>/<filename>`, or the name
 * without `.html`), so an app's skills list follows the app's own gates as its listing does
 * (decision-the-app-listing-follows-the-app-s-audience): a hidden app's 404, and the sign-in gate's
 * 401 or 403. Null when the caller may see the app, and when the binding names no published app (the
 * list of a name with no app stays the empty list). `readerFor` builds the caller's AppReader for
 * the app's owner and filename.
 */
export async function boundAppRefusal(
  storage: Storage, config: AimeatConfig, binding: string, readerFor: (ownerName: string, filename: string) => AppReader,
): Promise<{ status: number; code: string; message: string } | null> {
  if (typeof binding !== 'string' || !binding.startsWith('app:')) return null;
  const ref = (await resolveBindingRef(storage, binding)).slice('app:'.length);
  const slash = ref.indexOf('/');
  if (slash <= 0 || slash === ref.length - 1) return null;
  const owner = localAccountName(ref.slice(0, slash));
  const filename = ref.slice(slash + 1);
  const app = await storage.getAppByOwnerName(owner, filename);
  if (!app) return null;
  // The two gates only: a public skill names the app it is bound to, so its list tells nothing more,
  // and the page of an app behind a code reads its own skills with no opening grant.
  return gatesRefusal(storage, config, app, app, readerFor(app.ownerName, app.filename), `No published app "${filename}" under "${owner}".`);
}

/**
 * callerAppReader for a request that may carry no account (a REST route behind optionalAuth): null,
 * for a caller signed out or holding the anonymous identity, reads as nobody, with no operator pass.
 * The operator's pass writes the operator trail, as the app read's does (security review portion 23).
 */
export function readerOfCaller(
  storage: Storage, config: AimeatConfig, caller: CallerContext | null, filename: string,
): (appOwnerName: string) => AppReader {
  if (caller) return callerAppReader(storage, config, caller, filename);
  return () => ({ auth: undefined, viewerOwner: async () => '', operatorReads: async () => false });
}

/**
 * A caller named by its credential and its account name, as an AppReader with no operator pass and no
 * opening grant. For a code path that asks the sign-in gate and then decides the operator's pass on its
 * own (the fork gate, services/app/fork-gate.ts), or that offers an app's source in a listing where an
 * operator's look is not a read (a grown genre, services/design-book/grown-genre.ts).
 */
export function accountAppReader(auth: AudienceAuth | null | undefined, owner: string): AppReader {
  return { auth: auth ?? undefined, viewerOwner: async () => owner, operatorReads: async () => false };
}

/** The two refusals of the sign-in gate, as the app read sends them to an API caller. */
export const SIGN_IN_REFUSAL = {
  account: { status: 403, code: 'ACCESS_DENIED', message: 'This app opens for the people its owner chose, and you are not among them.' },
  none: { status: 401, code: 'SIGN_IN_REQUIRED', message: 'This app opens for signed-in people only. Sign in and open it again.' },
} as const;

/**
 * Both gates in the read route's order: the 404 a missing app gets (with `notFoundMessage`) for a
 * hidden app, then the sign-in gate's 401 or 403. Null when the caller may see the app.
 */
async function gatesRefusal(
  storage: Storage, config: AimeatConfig, app: AppRecord, current: AppRecord, reader: AppReader, notFoundMessage: string,
): Promise<{ status: number; code: string; message: string } | null> {
  if (await hiddenFromReader(current, app.ownerName, reader)) return { status: 404, code: 'NOT_FOUND', message: notFoundMessage };
  const gate = await signInGateOf(storage, config, app, current, reader);
  if (gate) return gate.account ? SIGN_IN_REFUSAL.account : SIGN_IN_REFUSAL.none;
  return null;
}

/**
 * gatesRefusal() for the reads that describe an app (its versions, forks and lineage): an app behind
 * a code that its owner keeps out of every listing is the missing app's 404 as well for a caller who
 * does not know it (codedFromStranger).
 */
export async function appReadRefusal(
  storage: Storage, config: AimeatConfig, app: AppRecord, current: AppRecord, reader: AppReader, notFoundMessage: string,
): Promise<{ status: number; code: string; message: string } | null> {
  const refusal = await gatesRefusal(storage, config, app, current, reader, notFoundMessage);
  if (refusal) return refusal;
  return await codedFromStranger(storage, app, current, reader) ? { status: 404, code: 'NOT_FOUND', message: notFoundMessage } : null;
}

/**
 * Whether an API answer keeps silent about an app: it has an access code, it is in no listing, and
 * the caller has no relation to it. A relation is the owner's account, an opening grant (minted after
 * the code was given), a place on the app's member list, a right to develop it, a licence, or the
 * operator's pass. A listed app is named by its owner's own choice, so it answers as before; so does
 * the page a browser gets at the address, which asks for the code. Ask it after the gates above.
 */
export async function codedFromStranger(
  storage: Storage, app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename'>, current: AppRecord, reader: AppReader,
): Promise<boolean> {
  if (!current.accessCode || appListingOf(current) !== 'unlisted') return false;
  if (reader.accessGranted && await reader.accessGranted()) return false;
  if (isNodeAccount(reader.auth)) {
    const viewer = await reader.viewerOwner();
    if (isSameAccount(viewer, app.ownerName)) return false;
    if (await getMember(storage, `${app.ownerName}/${app.filename}`, viewer)) return false;
    if (await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: viewer })) return false;
    if (await hasLicenseUnderAnyName(storage, ownerCoordinateOf(viewer, app.ownerGaii), app.ownerGaii, app.filename)) return false;
  }
  return !(await reader.operatorReads());
}

/** The bare account name in the coordinate form a licence is kept under: on the node of the app's own owner. */
function ownerCoordinateOf(account: string, appOwnerGaii: string): string {
  return account.includes('@') ? account : `${account}@${appOwnerGaii.slice(appOwnerGaii.lastIndexOf('@') + 1)}`;
}

/**
 * The owner's pass past the app's access code and its raw-download protection: a caller who could set
 * them. That is the owner in person, or a token in the owner's name holding app:write (publishing with
 * an access code or a protection asks it), never the anonymous identity. The app's own token passes on
 * its own app too: it runs that app's bytes already, and it is how the app reads its own config in the
 * browser of the owner who opened it (AIMEAT.data.appWorkspace()). Every other token that only acts in
 * the owner's name, such as another author's app the owner signed into, brings the code like anybody
 * else (secrets audit 2026-10-09, finding 1.5). The operator's pass is the caller's own question
 * (operatorOverride writes the operator trail), asked after this one.
 *
 * `viewerOwner` is the caller's account name as the asking surface resolves it (canonicalOwner on
 * REST, the session's owner on MCP); `tokenApp` is a role-'app' token's own app (`req.auth.app`).
 */
export function mayPassAppCode(
  caller: Pick<CallerContext, 'anonymous' | 'roles' | 'has'>, viewerOwner: string,
  app: Pick<AppRecord, 'ownerName' | 'filename'>, tokenApp?: string,
): boolean {
  if (caller.anonymous || !isSameAccount(viewerOwner, app.ownerName)) return false;
  if (caller.has('app:write')) return true;
  return tokenOfThisApp({ roles: [...caller.roles], ...(tokenApp ? { app: tokenApp } : {}) }, `${app.ownerName}/${app.filename}`);
}
