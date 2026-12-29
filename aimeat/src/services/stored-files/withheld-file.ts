/**
 * @file src/services/stored-files/withheld-file.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visibility a stored file is read at, on a node that keeps a closed account's content
 *   from the public (moderation.hide_closed_content, services/moderation/withheld.ts).
 *
 *   A public or members file of a closed account is read as a PRIVATE one by everybody else. So is one a
 *   moderator decided against, and an app's own icon and screenshot, or a file of a data package, while a
 *   decision hides the app or the package. The read decision then goes on
 *   as for any private file: a share, a consent, a message or a contract still opens it, and a stranger
 *   gets the answer of a missing file. The account itself reads at the stored visibility.
 *
 *   What an organism shows stays with its members while the account is closed (Jouni, 2026-12-28): the
 *   shared guard decides that (services/access-guard.ts keptByPlace), so it is asked with guardTierOf. A
 *   decision against the file, its app or its package closes the file to the members too.
 *
 *   On every node, a picture of an app that does not open for the reader is read as a private file
 *   (visibilityNow).
 * @structure packageWithheld · FileReader · visibilityNow · targetsOfFile · readTierOf · guardTierOf
 * @usage const now = await visibilityNow({ storage, config }, ownerGaii, key, file.visibility, req.auth ?? null);
 *   const tier = readTierOf(ownerGaii, key, now.visibility, callerAccount);
 * @version-history
 *   v1.2.1 — 2026-12-29 — targetsOfFile, which the restore of one account asks too.
 *   v1.2.0 — 2026-12-28 — visibilityNow (security review portion 87).
 *   v1.1.0 — 2026-12-28 — guardTierOf: a closed account's file goes to the guard at its stored visibility,
 *     and a decided one as private (security review portion 85, B-4).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { contentWithheld } from '../../storage/withheld.js';
import type { ContentAccess } from '../../config/visibility.js';
import { appAudience, appIsOwnerOnly, mayOpenApp, screenshotFollowsAccess } from '../app-access/access.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';

/** An app's own picture: only the app's icon and screenshot endpoints write these keys (./write.ts). */
const APP_PICTURE = /^apps\/(icons|screenshots)\/(.+)$/;
/** A file of a data package (services/datapackage/file-read.ts PACKAGE_FILE_RE). */
const PACKAGE_FILE = /^datapkg\/([^/]+)\//;

/**
 * Is a data package kept from the public: its owner's account is closed, or a moderator decided against
 * this one package? `name` left out asks about the account alone. It lies here because the files of the
 * package ask it too, and services/datapackage already imports this folder.
 */
export function packageWithheld(ownerGhii: string, name?: string): boolean {
  return contentWithheld(ownerGhii, 'data_package', name ? `${ownerGhii}::${name}` : undefined);
}

/**
 * Who reads a file: the session (null for none), or the frame a workspace page is shown in to the people of
 * one organism, which holds no session and names that organism.
 */
export type FileReader = AudienceAuth | null | { pageOf: string };

/**
 * The visibility this file has now for the reader: the stored one, and `private` for a picture of an app that
 * does not open for this reader. Both pictures are stored as public; the app's own settings decide who sees
 * them, by the rule of the app's icon and screenshot endpoints: an app the operator hid, or only its owner
 * opens, keeps both to its owner, and the screenshot of an app that needs a sign-in goes to whom the app opens
 * for, unless its owner shows it to everybody (app-access/access.ts screenshotFollowsAccess). An operator reads
 * another person's picture at the app's own endpoints, which write the operator trail.
 *
 * `limited` says that the picture is not everybody's and this reader is let in: the answer goes into no shared
 * cache, and a download address made from it is not one anybody could have asked for. Hand `visibility` to
 * readTierOf or guardTierOf in place of the stored one. One read of the app for the two pictures, and none for
 * any other file.
 */
export async function visibilityNow(
  deps: { storage: Storage; config: { contentAccess?: ContentAccess } }, ownerGaii: string, key: string, visibility: string, reader: FileReader,
): Promise<{ visibility: string; limited: boolean }> {
  const [, folder, filename] = (visibility === 'public' || visibility === 'members' ? APP_PICTURE.exec(key) : null) ?? [];
  const ownerName = filename ? localAccountOf(ownerGaii) : null;
  const app = filename && ownerName ? await deps.storage.getAppByOwnerName(ownerName, filename) : null;
  const closed = !!app && (!!app.operatorHidden || appIsOwnerOnly(app));
  if (!app || !(closed || (folder === 'screenshots' && screenshotFollowsAccess(deps.config, app)))) return { visibility, limited: false };
  let admitted: boolean;
  if (reader && 'pageOf' in reader) {
    // The page's readers are signed in, and an app opened to the page's own organism opens for its members.
    const audience = appAudience(deps.config, app);
    admitted = !closed && (audience?.level === 'members' || audience?.organismId === reader.pageOf);
  } else {
    admitted = (isNodeAccount(reader) && reader?.owner === ownerName) || (!closed && await mayOpenApp(deps.storage, deps.config, app, reader));
  }
  return { visibility: admitted ? visibility : 'private', limited: admitted };
}

/** Did a moderator decide against this one file, and does somebody other than its account read it? */
export function fileDecided(ownerGaii: string, key: string, visibility: string, readerAccount: string | null): boolean {
  return (visibility === 'public' || visibility === 'members')
    && localAccountOf(ownerGaii) !== readerAccount && contentWithheld(null, 'file', `${ownerGaii}::${key}`);
}

/**
 * The visibility this file is read at. `readerAccount` is the bare account name the reader acts for on
 * this node; null for a reader with no sign-in and for a session of another node.
 */
export function readTierOf(ownerGaii: string, key: string, visibility: string, readerAccount: string | null): string {
  if (visibility !== 'public' && visibility !== 'members') return visibility;
  const account = localAccountOf(ownerGaii);
  if (!account || account === readerAccount) return visibility;
  return contentWithheld(ownerGaii) || decided(account, ownerGaii, key) ? 'private' : visibility;
}

/**
 * The visibility the shared guard is asked with (services/access-guard.ts authorizeRead). The guard knows
 * a closed account itself and keeps its file for the members of the organism that shows it, so such a
 * file goes to it as it is stored. It does not know a decision, so a decided file goes to it as private.
 */
export function guardTierOf(ownerGaii: string, key: string, visibility: string, readerAccount: string | null): string {
  if (visibility !== 'public' && visibility !== 'members') return visibility;
  const account = localAccountOf(ownerGaii);
  if (!account || account === readerAccount) return visibility;
  return decided(account, ownerGaii, key) ? 'private' : visibility;
}

/** The file itself, the app it pictures and the data package it belongs to, as a moderator's decision names them. */
export function targetsOfFile(account: string, ownerGaii: string, key: string): Array<{ type: 'file' | 'app' | 'data_package'; id: string }> {
  const app = APP_PICTURE.exec(key)?.[2];
  const pkg = PACKAGE_FILE.exec(key)?.[1];
  return [
    { type: 'file', id: `${ownerGaii}::${key}` },
    ...(app ? [{ type: 'app' as const, id: `${account}/${app}` }] : []),
    ...(pkg ? [{ type: 'data_package' as const, id: `${ownerGaii}::${pkg}` }] : []),
  ];
}

/** Did a moderator decide against the file, the app it pictures or the data package it belongs to? */
const decided = (account: string, ownerGaii: string, key: string): boolean =>
  targetsOfFile(account, ownerGaii, key).some(t => contentWithheld(null, t.type, t.id));
