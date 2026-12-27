/**
 * @file src/services/extension/listed-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which installed extensions the list of extensions shows one reader. An extension nobody
 *   has ever activated is a draft: it runs for no one, so it is listed only to the account that
 *   installed it (the person, their agents and their apps) and to an operator. One that has been active
 *   stays in everyone's list after it is switched off, with its status, because an app or a cortex can
 *   still name it. The page of an extension (GET /v1/extensions/:name) is public by its name and does
 *   not ask here. An extension of a closed account, or one decided against, is listed to nobody else
 *   (./withheld.ts).
 * @structure ExtensionReader · extensionsListedTo(extensions, reader)
 * @usage
 *   const shown = extensionsListedTo(await storage.listExtensions({ lean: true }), { auth: req.auth, operator });
 * @version-history
 *   2026-12-27 — A closed account's extensions and one decided against are left out (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts, open item 3; Jouni, 2026-12-26).
 */
import type { ExtensionRecord } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { contentWithheld } from '../../storage/withheld.js';

export interface ExtensionReader {
  auth?: AudienceAuth | null;
  operator: boolean;
}

export function extensionsListedTo<E extends Pick<ExtensionRecord, 'name' | 'status' | 'activatedAt' | 'installedBy'>>(
  extensions: readonly E[], reader: ExtensionReader,
): E[] {
  // A session of another node is not the account of the same name here.
  const account = isNodeAccount(reader.auth) ? reader.auth!.owner : null;
  return extensions.filter(ext => reader.operator
    || (account !== null && localAccountOf(ext.installedBy) === account)
    || ((ext.status === 'active' || !!ext.activatedAt) && !contentWithheld(ext.installedBy, 'extension', ext.name)));
}
