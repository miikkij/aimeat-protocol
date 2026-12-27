/**
 * @file src/services/app/removed-app-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed app offered to others: its tool list, its EXCHANGE listings and the public
 *   records of their sale. When the app goes, the list is no longer public and the listings end at the same
 *   moment (Jouni, 2026-12-27).
 *
 *   TWO REMOVALS. A whole-app delete deletes the tool list (./delete-sweep.ts). Removing an installed
 *   package keeps it, because the person may have priced the tools: it becomes readable by the owner's side
 *   only and is tagged with who read it before (utils/memory-tags.ts APP_REMOVED_TAG, which a request
 *   can neither widen nor take off). While it has the tag, the projection lists none of its tools
 *   (services/exchange/projection.ts).
 *
 *   THE APP COMES BACK. The first version of an app under the same name (a restore from a backup, a publish, a
 *   copy) gives the list its reader back, and with it the listings and the sale records, as an app that opens
 *   again for more people does. A new install of the package takes a new name, so it starts with no list, as
 *   it always did. A tool list the owner made public again meanwhile stays public. A list shared with a
 *   sharing group comes back to the owner's side, because the group it named is not kept
 *   (storage/memory-sharing.ts).
 *
 *   WHERE THE NODE ASKS THE OWNER before something becomes public (setting publishGate), the return asks too.
 *   A caller the owner is asked about brings the app back with its list closed, and the list opens when the
 *   app becomes public with the owner's approval or the owner publishes it. What opens is the content others
 *   read before: a list that was changed while it was closed stays closed until it is made public itself,
 *   which the memory write asks about and shows.
 *
 *   Nothing is taken from a buyer: a contract is held to its own interface version, and the market reads its
 *   records by key (./owner-only-records.ts).
 * @structure closeToolsOfRemovedApps(storage, config, ownerGhii, filenames) · mayOpenTools(ask) ·
 *   reopenToolsOfReturnedApp(storage, config, ownerGhii, filename) · openWaitingTools(storage, config, ownerGhii, filename)
 * @usage
 *   await closeToolsOfRemovedApps(storage, config, ownerGhii, ['shop.html']);  // after their rows are gone
 *   if (mayOpenTools(ask)) await reopenToolsOfReturnedApp(storage, config, ownerGhii, 'shop.html');   // after its first version is stored
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review follow-up).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { appToolsKey, toolsOfRemovedApp } from '../../models/app-tool-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { APP_REMOVED_TAG, removedAppMark } from '../../utils/memory-tags.js';
import { appIsOwnerOnly } from '../app-access/access.js';
import type { PublishAsk } from '../publish-requests/ask.js';
import { memoryValueDigest } from '../publish-requests/store.js';
import { UNCHANGED, updateMemoryRecord } from '../record-cas.js';
import { settleOwnerOnlyRecords } from './owner-only-records.js';
import { appIsPublic } from './publish-gate.js';

/** The part of a content digest that the mark holds. */
const contentOf = (value: unknown): string => memoryValueDigest(value).slice(0, 16);

const gateIsOn = (config: AimeatConfig): boolean => (config.publishGate ?? 'off') !== 'off';

/** The tool lists and sale records of these apps leave public reach and their listings end. Never throws, because the apps are gone already. */
export async function closeToolsOfRemovedApps(storage: Storage, config: AimeatConfig, ownerGhii: string, filenames: readonly string[]): Promise<void> {
  for (const filename of filenames) {
    await closeToolsOf(storage, config, ownerGhii, filename).catch(err =>
      logger.warn('removed-app-tools: the tool list of a removed app may still be public', { owner: ownerGhii, filename, error: String(err) }));
  }
}

/** One app of those above. An app that is still there keeps its list. */
async function closeToolsOf(storage: Storage, config: AimeatConfig, ownerGhii: string, filename: string): Promise<void> {
  const ownerName = localAccountName(ownerGhii);
  if (await storage.getAppByOwnerName(ownerName, filename)) return;
  await updateMemoryRecord(storage, ownerGhii, appToolsKey(filename), rec => {
    if (!rec || toolsOfRemovedApp(rec)) return UNCHANGED;
    const reader = rec.visibility === 'group' ? 'owner' : rec.visibility;
    return {
      visibility: rec.visibility === 'private' ? 'private' : 'owner',
      tags: [...(rec.tags ?? []).filter(t => !t.startsWith(APP_REMOVED_TAG)), `${APP_REMOVED_TAG}${reader}:${contentOf(rec.value)}`],
    };
  });
  await settleOwnerOnlyRecords(storage, ownerGhii, { ownerName, filename }, true);
  // An app published under the name while this ran found no closed list to open, so it is opened here. Who
  // published it is not known here: where the owner is asked, only an app that is public already opens it.
  const back = await storage.getAppByOwnerName(ownerName, filename);
  if (back && (!gateIsOn(config) || appIsPublic(back))) await reopenToolsOfReturnedApp(storage, config, ownerGhii, filename);
}

/** Whether this caller may make the list public: nobody is asked about it, or the owner allowed it. */
export const mayOpenTools = (ask: PublishAsk | null): boolean => !ask || ask.kind === 'allowed';

/** The app is back: what its removal closed opens again. Never throws, because the version is already stored. */
export async function reopenToolsOfReturnedApp(storage: Storage, config: AimeatConfig, ownerGhii: string, filename: string): Promise<void> {
  try {
    const app = await storage.getAppByOwnerName(localAccountName(ownerGhii), filename);
    if (!app) return;
    let staysClosed = false;
    await updateMemoryRecord(storage, ownerGhii, appToolsKey(filename), rec => {
      const mark = removedAppMark(rec?.tags);
      staysClosed = false;
      if (!rec || !mark) return UNCHANGED;
      const [reader, content] = mark.slice(APP_REMOVED_TAG.length).split(':');
      const tags = rec.tags.filter(t => !t.startsWith(APP_REMOVED_TAG));
      if (!toolsOfRemovedApp(rec)) return { tags };
      staysClosed = gateIsOn(config) && !!content && content !== contentOf(rec.value);
      return staysClosed ? UNCHANGED : { visibility: reader as MemoryRecord['visibility'], tags };
    });
    // An app that only its owner opens keeps its sale records closed, as the access setting closes them.
    if (!staysClosed && !appIsOwnerOnly(app)) await settleOwnerOnlyRecords(storage, ownerGhii, app, false);
  } catch (err) {
    logger.warn('removed-app-tools: the tool list of an app that came back stays closed; publishing the list opens it',
      { owner: ownerGhii, filename, error: String(err) });
  }
}

/** The same for an app that is there already, when its list still waits: a later version, or the owner's yes to making it public. */
export async function openWaitingTools(storage: Storage, config: AimeatConfig, ownerGhii: string, filename: string): Promise<void> {
  const rec = await storage.getMemory(ownerGhii, appToolsKey(filename)).catch(err => {
    logger.warn('removed-app-tools: the tool list could not be read, so one that waits stays closed', { owner: ownerGhii, filename, error: String(err) });
    return null;
  });
  if (removedAppMark(rec?.tags)) await reopenToolsOfReturnedApp(storage, config, ownerGhii, filename);
}
