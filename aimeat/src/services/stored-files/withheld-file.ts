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
 * @structure packageWithheld · fileDecided · readTierOf
 * @usage const tier = readTierOf(ownerGaii, key, file.visibility, callerAccount);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { localAccountOf } from '../../utils/gaii.js';
import { contentWithheld } from '../../storage/withheld.js';

/** An app's own picture: only the app's icon and screenshot endpoints write these keys (./write.ts). */
const APP_PICTURE = /^apps\/(?:icons|screenshots)\/(.+)$/;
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
  const app = APP_PICTURE.exec(key)?.[1];
  const withheld = contentWithheld(ownerGaii, 'file', `${ownerGaii}::${key}`)
    || (!!app && contentWithheld(null, 'app', `${account}/${app}`))
    || packageWithheld(ownerGaii, PACKAGE_FILE.exec(key)?.[1]);
  return withheld ? 'private' : visibility;
}
