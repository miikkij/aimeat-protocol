/**
 * @file src/services/public-activity/open-now.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public activity feed as a reader with no sign-in gets it: the stored events
 *   (services/activity/public-activity.ts) whose thing anyone may still open. An event is written while its thing
 *   is public and stays for a month, and in that time the operator hides an app, an owner makes an
 *   organism private, closes a share or deletes the thing.
 *
 *   WHAT AN EVENT NAMES IS ITS LINK, and each kind of link asks the rule its event was written under:
 *   - an app: isAnnounceable (services/app/announce.ts);
 *   - an organism: its visibility is public (services/organism/lifecycle.ts announces no other);
 *   - a workspace: its share opens something to anyone (services/workspace/share.ts);
 *   - a record: its visibility is public;
 *   - a knowledge package: the first copy on this node is public (services/knowledge-record/package-copy.ts).
 *   A link to anything else is shown as it is. The event itself stays stored, so a thing that opens again
 *   is in the feed again and is not announced a second time.
 *
 *   A file of its own because services/app/announce.ts and services/workspace/share.ts write events and so
 *   import activity/public-activity.ts, which therefore cannot import them.
 * @structure openPublicActivity(storage, config, opts)
 * @usage items = await openPublicActivity(storage, config, { category, limit: 200 });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64, CB2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PublicActivityEvent } from '../event-bus.js';
import { memoryOfLink, readPublicActivity, type PublicActivityCategory } from '../activity/public-activity.js';
import { isAnnounceable } from '../app/announce.js';
import { readShareMetaOf, shareOpensSomething } from '../workspace/share.js';
import { firstPackageCopies } from '../knowledge-record/package-copy.js';
import { decodeUriSegment } from '../../utils/uri-decode.js';

/** How many apps one read of an owner's list asks for; the storage's listing default is a page. */
const OWNER_APPS = 1000;

/** The path of a feed link as decoded segments, and its query; null when it is not an encoded address. */
function partsOf(link: string): { path: string[]; query: URLSearchParams } | null {
  const [path, query = ''] = link.split('?');
  const parts: string[] = [];
  for (const raw of path.split('/').filter(Boolean)) {
    const part = decodeUriSegment(raw);
    if (part === null) return null;
    parts.push(part);
  }
  return { path: parts, query: new URLSearchParams(query) };
}

/** The recent events whose thing anyone may open now, newest first. */
export async function openPublicActivity(
  storage: Storage, config: AimeatConfig, opts: { category?: PublicActivityCategory; limit?: number } = {},
): Promise<PublicActivityEvent[]> {
  const events = await readPublicActivity(storage, config, opts);

  // One read per thing (and one per owner for the apps), however many events name it.
  const answers = new Map<string, Promise<boolean>>();
  const once = (key: string, ask: () => Promise<boolean>): Promise<boolean> => {
    let answer = answers.get(key);
    if (!answer) { answer = ask(); answers.set(key, answer); }
    return answer;
  };
  const openApps = new Map<string, Promise<Set<string>>>();
  const openAppsOf = (owner: string): Promise<Set<string>> => {
    let apps = openApps.get(owner);
    if (!apps) {
      apps = storage.listApps({ ownerGaii: `${owner}@${config.nodeId}`, limit: OWNER_APPS })
        .then(r => new Set(r.apps.filter(isAnnounceable).map(a => a.filename)));
      openApps.set(owner, apps);
    }
    return apps;
  };

  const isOpen = async (link: string): Promise<boolean> => {
    const record = memoryOfLink(link);
    if (record) return once(link, async () => (await storage.getMemoryMeta(record.gaii, record.key))?.visibility === 'public');
    const parts = partsOf(link);
    if (!parts || parts.path[0] !== 'v1') return true;
    const [, kind, id, file] = parts.path;
    if (kind === 'apps' && id && file) return (await openAppsOf(id)).has(file);
    if (kind === 'organisms' && id) return once(`organism ${id}`, async () => (await storage.getOrganism(id))?.visibility === 'public');
    if (kind === 'knowledge' && id) {
      const key = `packages/${id}/manifest`;
      return once(key, async () => (await firstPackageCopies(storage, config.nodeId, [key])).get(key)?.visibility === 'public');
    }
    const org = parts.query.get('org'), ws = parts.query.get('ws');
    if (kind === 'publicworkspaceviewer' && org && ws) {
      return once(`workspace ${org} ${ws}`, async () => shareOpensSomething(await readShareMetaOf(storage, config, org, ws)));
    }
    return true;
  };

  const shown: PublicActivityEvent[] = [];
  for (const evt of events) if (typeof evt.link !== 'string' || await isOpen(evt.link)) shown.push(evt);
  return shown;
}
