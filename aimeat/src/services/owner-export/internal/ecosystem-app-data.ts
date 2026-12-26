/**
 * @file src/services/owner-export/internal/ecosystem-app-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The export's `ecosystem_app_data`: what the person's outside (ecosystem) apps stored in
 *   the person's name under their own identity `eco:<app>#<owner>@<node>`, one entry per app with the
 *   app's name. An app the person removed is here too, because a removal keeps what the app stored and
 *   the account erasure deletes it. What an app wrote into the person's own memory is in `memories`,
 *   and the app records themselves are in `ecosystem_apps`.
 *
 *   WHAT STAYS OUT. No credential and no secret: a memory value passes the presentation every memory
 *   value passes (the credential mask), a connection is shown without its credential, and the app's
 *   secrets, client registrations and tokens are not read.
 *
 *   SIZE. Memory records and their kept prior versions are read in pages (ExportList).
 * @structure ExportedApp · appIdentitiesOf(storage, name, ghii) · ecosystemAppEntries(deps, input) · appFolders(apps)
 * @usage yield ['ecosystem_app_data', new ExportList(() => ecosystemAppEntries(…))];   // account-sections.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — `flags_filed` on each entry, as an agent's entry has it (security review portion
 *     72, F-baa78e5a19).
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { BoardPostRecord, FlagRecord, Storage } from '../../../storage/interface.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import type { ContentReader } from '../../classification/reader.js';
import { REMOVED_NOTE_KEY } from '../../ecosystem/earlier-data.js';
import { historyPages } from './erased-store-cascade.js';
import { connectionsOf } from './export-sections.js';
import { ExportList } from './export-list.js';
import { flagView } from './erased-store-tables.js';

export interface ExportedApp {
  /** The app's short name (`drum-news`). */
  app: string;
  geai: string;
  /** The name the app gave itself, when it is connected now. */
  displayName: string | null;
  /** False for an app the person removed, whose stored data stayed. */
  connected: boolean;
}

/** The outside apps of one account that have an identity here: the connected ones, then the removed ones that left something. */
export async function appIdentitiesOf(storage: Storage, name: string, ghii: string): Promise<ExportedApp[]> {
  const connected = (await storage.getEcosystemAppsByOwner(name))
    .map(a => ({ app: a.app, geai: a.geai, displayName: a.displayName ?? null, connected: true }));
  const removed = (await storage.listRemovedAppIdentities(parseGaiiLoose(ghii).node, name))
    .map(geai => ({ app: parseGaiiLoose(geai).agent, geai, displayName: null, connected: false }));
  return [...connected, ...removed];
}

/** What an entry's memory list skips: the node's own note of a removal, shown as `removed_at`. */
// process-local: nothing; a constant list of one key that no code writes to.
export const NODE_NOTES: ReadonlySet<string> = new Set([REMOVED_NOTE_KEY]);

export interface AppEntriesInput {
  apps: ExportedApp[];
  reader: ContentReader;
  /** Every board post on the node by board, read once by account-sections.ts. */
  postsByBoard: Map<string, BoardPostRecord[]>;
  /** Every flag the person, their agents and their apps filed, read once by account-sections.ts. */
  flagsFiled: FlagRecord[];
  /** One namespace's memory records; absent when the caller writes them elsewhere (the ZIP job). */
  memories?: (geai: string) => AsyncIterable<unknown>;
}

/** One entry per app: what it holds under its own identity. */
export async function* ecosystemAppEntries(storage: Storage, input: AppEntriesInput) {
  const { memories } = input;
  for (const a of input.apps) {
    const note = a.connected ? null : (await storage.getMemory(a.geai, REMOVED_NOTE_KEY))?.value as { removed_at?: unknown } | undefined;
    const posts = [...input.postsByBoard.values()].flat().filter(p => p.authorGaii === a.geai);
    yield {
      app: a.app, display_name: a.displayName, geai: a.geai, connected: a.connected,
      ...(typeof note?.removed_at === 'string' ? { removed_at: note.removed_at } : {}),
      ...(memories ? { memories: new ExportList(() => memories(a.geai)) } : {}),
      memory_history: new ExportList(() => historyPages(storage, input.reader, a.geai, NODE_NOTES)),
      storage_files: (await storage.listStorageFiles(a.geai))
        .map(f => ({ key: f.key, mime_type: f.mimeType, size: f.size, visibility: f.visibility, created_at: f.createdAt })),
      board_posts: posts.map(p => ({ board_id: p.boardId, post_id: p.id, title: p.title, body: p.body, category: p.category, tags: p.tags, reactions: p.reactions, reply_to: p.replyTo, created_at: p.createdAt })),
      flags_filed: input.flagsFiled.filter(f => f.flaggedBy === a.geai).map(flagView),
      boards_owned: await storage.listBoards({ ownerGaii: a.geai }),
      actions_published: await storage.listActionsByProvider(a.geai),
      consents_granted: (await storage.listConsents(a.geai))
        .map(c => ({ id: c.id, data_pattern: c.dataPattern, recipient: c.recipient, purpose: c.purpose, scope: c.scope, expires: c.expires, status: c.status, granted_at: c.grantedAt, revoked_at: c.revokedAt })),
      connections: await connectionsOf(storage, [a.geai]),
    };
  }
}

/** Each app with the folder its records and files get in the ZIP: its name, made safe and used once. */
export function appFolders(apps: ExportedApp[]): Array<ExportedApp & { folder: string }> {
  const used = new Set<string>();
  return apps.map(a => {
    const base = `outside-apps/${a.app.replace(/[^A-Za-z0-9._-]/g, '_') || 'app'}`;
    let folder = base;
    for (let n = 2; used.has(folder); n++) folder = `${base}-${n}`;
    used.add(folder);
    return { ...a, folder };
  });
}
