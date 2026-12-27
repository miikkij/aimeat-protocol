/**
 * @file src/services/component-address/app-name-context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose name a plain extension or cortex name is in a published app: the app owner's
 *   (Jouni, 2026-12-25). An app session used to read a plain name for the visitor alone, so an app reached
 *   its owner's `<owner>/<name>` only by the exact address, or a visitor's extension of the same name in
 *   its place.
 *
 *   THE APP comes from the app grant behind a signed-in app session, else from the page the browser says
 *   the request came from (Origin or Referer, services/app-address/request-app.ts appRefOfRequest). A header is
 *   the client's word, so it only chooses which record the name means: every record it can choose has an
 *   exact address the same caller may use, and what the caller may do there is decided from the session.
 *
 *   WHEN THE APP WAS WRITTEN is its stable id's date, which a republish does not change. An app another
 *   account wrote (a transfer, a fork) has no such date, so its plain names never move to an extension its
 *   new owner has. A transferred app states its author and the author's date (`origin.author`), so a name
 *   that meant the author's own there goes on meaning it (Jouni, 2026-12-26). A fork states none. A fork of the owner's own app keeps the original's
 *   date (`manifest.forkedFrom.namesSince`, services/app/lifecycle.ts forkApp).
 *
 *   A NAME A LIBRARY WRITES is its installer's, and a call from the page does not say which file it came
 *   from. The installers of the cortexes the page loads are asked last, where nothing else answers.
 * @structure appOfGrant · appNameContext · nameReaderOfRequest · appOfNamingRequest · appNamesSince ·
 *   forgetForkSources
 * @usage
 *   const who = await nameReaderOfRequest({ storage, config }, req, req.params.name);
 *   const ext = await findExtension(storage, req.params.name, who);
 * @version-history
 *   v1.2.0 — 2026-12-26 — What an app was copied from is kept for five minutes and dropped when an account is
 *     erased: the erasure renames the source's owner in the copy, and the name may get a new holder.
 *   v1.1.0 — 2026-12-26 — A transferred app states its author and the date the author's names are judged by.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppManifest } from '../../storage/types/apps.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { allowanceAppId } from '../app-record/scope-allowance-store.js';
import { appRefOfRequest } from '../app-address/request-app.js';
import { findCortex, splitComponentAddress } from './address.js';
import type { CodeOrigin, NameContext, NameReader } from './name-context.js';

/** Without a config, an app that was never published has no date: only its draft would say one. */
interface Deps { storage: Storage; config?: Pick<AimeatConfig, 'nodeId'> }
interface RequestDeps { storage: Storage; config: AimeatConfig }

/**
 * The hosted app a verified app session belongs to, as `owner/file.html`, read from the grant's record.
 * Null for a grant that is gone, revoked, another account's or unreadable.
 */
export async function appOfGrant(storage: Storage, grantId: string, owner: string): Promise<string | null> {
  const grant = await storage.getAppGrant(grantId).catch((err: unknown) => {
    logger.warn('app names: the app grant could not be read, so the call names no app', { grant: grantId, error: String(err) });
    return null;
  });
  if (!grant || grant.revoked || grant.owner.toLowerCase() !== owner.toLowerCase()) return null;
  return allowanceAppId(grant.app);
}

/** What decides a plain name in one app, beside its owner. */
interface AppFacts {
  writtenAt: string | null;
  origin: CodeOrigin;
}

/** How many copies of copies are followed to the accounts an app came from. */
const MAX_FORK_STEPS = 5;

/**
 * The context of a plain name written in the app `owner/file.html`, run by `visitor` (null for nobody).
 * The app's own record is read only when a name needs it. Null when `app` names no owner and file.
 */
export function appNameContext(deps: Deps, app: string, visitor: string | null): NameContext | null {
  const slash = app.indexOf('/');
  if (slash <= 0 || slash === app.length - 1) return null;
  const owner = app.slice(0, slash);
  let facts: Promise<AppFacts> | null = null;
  const read = (): Promise<AppFacts> => (facts ??= readAppFacts(deps, owner, app.slice(slash + 1)));
  return {
    owner, visitor,
    writtenAt: async () => (await read()).writtenAt,
    origin: async () => (await read()).origin,
    libraries: () => libraryInstallers(deps.storage, app),
  };
}

/** How many of a page's libraries are asked for their installer. */
const MAX_LIBRARIES = 20;

/** The accounts that installed the cortexes a published app's page names, from its dependency edges. */
async function libraryInstallers(storage: Storage, app: string): Promise<string[]> {
  const edges = (await storage.listDependencyEdges({ fromKind: 'app', fromRef: app })).filter(e => e.toKind === 'cortex');
  const accounts = new Set<string>();
  for (const e of edges.slice(0, MAX_LIBRARIES)) {
    const holder = splitComponentAddress(e.toName)?.owner ?? (await findCortex(storage, e.toName))?.installedBy;
    if (holder) accounts.add(localAccountName(holder));
  }
  return [...accounts];
}

/** The date a plain name in this app is judged by, for a copy its owner makes of it. */
export async function appNamesSince(deps: Deps, owner: string, filename: string): Promise<string | null> {
  return (await readAppFacts(deps, owner, filename)).writtenAt;
}

async function readAppFacts(deps: Deps, owner: string, filename: string): Promise<AppFacts> {
  const { storage, config } = deps;
  const id = await storage.getAppIdentityByName(owner, filename);
  if (!id) {
    // Never published: the draft's code is the owner's, written when it was last saved.
    const saved = config ? (await storage.getAppDraft(`${owner}@${config.nodeId}`, filename))?.updatedAt ?? null : null;
    return { writtenAt: saved, origin: { accounts: [], createdAt: saved } };
  }
  const former = (await storage.listAppFormerNames(id.appId)).map(n => n.ownerName).reverse();
  const author = former.at(-1) ?? owner;
  const fork = await forkSourceOf(storage, id);
  const accounts = [...former];
  let next = fork;
  for (let step = 0; next && step < MAX_FORK_STEPS; step++) {
    accounts.push(next.owner);
    const source = await storage.getAppIdentityByName(next.owner, next.filename);
    next = source ? await forkSourceOf(storage, source) : null;
  }
  // The code is its first owner's own only when they made the app and did not copy it from somebody else.
  const authored = !fork || fork.owner === author;
  const since = fork?.namesSince !== undefined ? fork.namesSince : id.createdAt;
  return {
    writtenAt: authored && author === owner ? since : null,
    origin: {
      accounts: [...new Set(accounts)].filter(a => a !== owner), createdAt: id.createdAt,
      ...(authored && author !== owner ? { author: { owner: author, writtenAt: () => Promise.resolve(since) } } : {}),
    },
  };
}

type ForkSource = NonNullable<AppManifest['forkedFrom']>;

/** How many apps' fork sources are kept in memory. */
const FORK_SOURCES_KEPT = 1000;
/** How long one is kept: an erasure in another process changes it, and this process is not told. */
const FORK_SOURCE_MS = 5 * 60_000;
// Kept because reading it reads the app's whole page.
// process-local: another process keeps the source's old owner name for at most FORK_SOURCE_MS after an
// erasure; the process that erases drops its own at once (forgetForkSources).
const forkSources = new Map<string, { source: ForkSource | null; until: number }>();

async function forkSourceOf(storage: Storage, id: AppIdentityRow): Promise<ForkSource | null> {
  const kept = forkSources.get(id.appId);
  if (kept && kept.until > Date.now()) return kept.source;
  const app = await storage.getAppByOwnerName(id.ownerName, id.filename);
  if (!app) return null;
  const source = app.manifest.forkedFrom ?? null;
  forkSources.delete(id.appId);
  const oldest = forkSources.size >= FORK_SOURCES_KEPT ? forkSources.keys().next().value : undefined;
  if (oldest !== undefined) forkSources.delete(oldest);
  forkSources.set(id.appId, { source, until: Date.now() + FORK_SOURCE_MS });
  return source;
}

/** Drops the kept sources: an erasure renames the owner of the source in every copy (services/owner/erasure.ts). */
export function forgetForkSources(): void {
  forkSources.clear();
}

/** What nameReaderOfRequest reads of a request; an Express request fits. */
interface NamingRequest {
  auth?: { owner?: string; app_grant?: string; anonymous?: boolean };
  headers: { origin?: string; referer?: string };
}

/**
 * Who a plain name in this request is read for: the app it came from, with the caller as its visitor, or
 * the caller. An exact address (`<owner>/<name>`) needs neither, and nothing is read for one.
 */
export async function nameReaderOfRequest(deps: RequestDeps, req: NamingRequest, address: string): Promise<NameReader> {
  const caller = req.auth?.owner ?? null;
  if (address.includes('/')) return caller;
  const app = await appOfNamingRequest(deps, req);
  return (app ? appNameContext(deps, app, caller) : null) ?? caller;
}

/** The published app a request came from, `owner/file.html`: its session's grant, else the page's address. */
export async function appOfNamingRequest(deps: RequestDeps, req: NamingRequest): Promise<string | null> {
  if (req.auth?.app_grant && req.auth.owner) {
    const granted = await appOfGrant(deps.storage, req.auth.app_grant, req.auth.owner);
    if (granted) return granted;
  }
  return appRefOfRequest(deps.config, deps.storage, { origin: req.headers.origin, referer: req.headers.referer });
}
