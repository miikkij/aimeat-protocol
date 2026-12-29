/**
 * @file src/services/workspace-follow/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the people who follow a workspace document that it changed: one notice in the bell of
 *   each, and a push on their devices, by their own notification settings (services/notify.ts).
 *
 *   WHAT COUNTS AS A CHANGE. A write of the published copy (`.latest`, or the bare key an older record is
 *   published under). A write path emits the memory-write event, and the answer of a workflow step or an AI
 *   job, which starts no trigger, emits the quiet one (services/event-bus.ts). A draft is not published yet
 *   and a history copy is not new, so neither tells anyone.
 *
 *   WHO HEARS. Everyone who follows it and may read it NOW: membership, workspace role and classification
 *   are asked for each person when the notice is written, not when the follow was set. The person who made
 *   the change does not hear of it, in person or through an app they use. They do hear of what their own
 *   agent changed, because an agent works while its person is away. A change a visitor made on somebody's
 *   public form, or a program through their webhook, names nobody, and that person hears of it too.
 *
 *   ONE NOTICE PER DOCUMENT IN THE BELL. While the last notice about a document is unread and younger than
 *   MIN_GAP_MS, a further change adds nothing: the person has not opened it yet and will see the newest
 *   version. A later change replaces the unread notice with a new one. Once the person has read the notice,
 *   the next change tells them at once, so no change after their last look goes untold.
 *
 *   ONCE PER CHANGE. The process that made the change writes the notices; the other processes of the node
 *   hear the same event and leave it (services/event-bus.ts, the origin rule). Changes are gathered for
 *   GATHER_MS, so a batch of a hundred records reads its followers once. While notices are being written the
 *   next changes wait, one entry per document, so a document published again and again is one piece of work.
 * @structure MIN_GAP_MS · GATHER_MS · installFollowNotices · flushFollowNotices
 * @usage installFollowNotices({ storage, config });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, ownerGhiiOf, parseGaiiLoose, runAsNode } from '../../utils/gaii.js';
import { emitChange, isRemoteEvent, onMemoryWrittenEvent, onMemoryWrittenQuietly, type MemoryWriteEvent } from '../event-bus.js';
import { notify, NOTIF_PREFIX, type NotifAction } from '../notify.js';
import { FOLLOW_NOTICE_TYPE } from '../notifications/withheld.js';
import { canReadWorkspace } from '../place/access.js';
import { findWorkspaceRecord } from '../place/find-record.js';
import { findWorkspaceRegistration } from '../place/meta-read.js';
import { workspaceDocCopyOfKey } from '../place/shared-profile-key.js';
import { memoryTarget } from '../classification/labels.js';
import { titleOf } from '../discovery/librarian.js';
import { changeFollows, followersOf, followKeyOf, followsOf, type Follow } from './store.js';
import { followLink, readerOfPerson } from './follow.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How long an unread notice covers the changes that follow it. */
export const MIN_GAP_MS = 10 * 60_000;
/** How long changes are gathered before their followers are read. */
export const GATHER_MS = 300;

/** One changed document: its published key, and who changed it since the last look (undefined: not known). */
interface Change { organismId: string; ws: string; rest: string; key: string; by: Set<string | undefined> }

interface NodeState { deps: Deps; waiting: Map<string, Change>; timer: NodeJS.Timeout | null; running: Promise<void> | null }

/** One listener per node of this process. */
// process-local: each process tells of the changes it made itself (the origin rule), so a second process misses none
// and doubles none; a normal stop writes what waits (process-buffers.ts), an abrupt one does not tell of it.
const nodes = new Map<string, NodeState>();

/** Whether the person made this change themselves: in person, or through an app acting in their name. */
function madeByPerson(by: string, personGhii: string): boolean {
  return by === personGhii || (by.startsWith('eco:') && ownerGhiiOf(by) === personGhii);
}

/** Who made the change, as a person reads it: the account's name, and the agent's name before it. */
function nameOfWriter(by: string): string {
  const owner = localAccountName(by);
  const agent = by.startsWith('eco:') ? null : parseGaiiLoose(by).agent;
  return agent ? `${agent} (${owner})` : owner;
}

function onWritten(state: NodeState, evt: MemoryWriteEvent): void {
  if (isRemoteEvent(evt)) return;
  const doc = workspaceDocCopyOfKey(evt.key);
  if (!doc || doc.copy === 'draft') return;
  const seen = state.waiting.get(evt.key);
  if (seen) seen.by.add(evt.by);
  else state.waiting.set(evt.key, { organismId: doc.organismId, ws: doc.ws, rest: doc.rest, key: evt.key, by: new Set([evt.by]) });
  arm(state);
}

/** Write what waits after GATHER_MS, unless a run that takes it is under way. */
function arm(state: NodeState): void {
  if (state.timer || state.running) return;
  state.timer = setTimeout(() => { void flush(state); }, GATHER_MS);
  state.timer.unref?.();
}

/** Write the notices of what is gathered, and of what is gathered meanwhile: one run at a time, because a document's last notice is read back. */
function flush(state: NodeState): Promise<void> {
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  state.running ??= writeWaiting(state).finally(() => {
    state.running = null;
    // A change that came after the run's last look and before this line.
    if (state.waiting.size) arm(state);
  });
  return state.running;
}

async function writeWaiting(state: NodeState): Promise<void> {
  while (state.waiting.size) {
    const changes = [...state.waiting.values()];
    state.waiting.clear();
    try {
      await runAsNode(state.deps.config.nodeId, () => tellFollowers(state.deps, changes));
    } catch (err) {
      logger.warn('workspace follow: the notices of a change were not written', { error: String((err as Error)?.message ?? err) });
    }
  }
}

async function tellFollowers(deps: Deps, changes: readonly Change[]): Promise<void> {
  const { storage, config } = deps;
  const followers = await followersOf(storage, [...new Set(changes.map((c) => followKeyOf(c.organismId, c.ws)))]);
  if (!followers.length) return;
  for (const c of changes) {
    const key = followKeyOf(c.organismId, c.ws);
    let known: { rec: MemoryRecord; wsName: string } | null | undefined;
    for (const { person, key: followKey, items } of followers) {
      if (followKey !== key || person !== `${localAccountName(person)}@${config.nodeId}`) continue;
      // Its own entry only: a document may be called `constructor`, which every object answers to.
      if (!Object.hasOwn(items, c.rest)) continue;
      const follow = items[c.rest]!;
      const others = [...c.by].filter((by) => by === undefined || !madeByPerson(by, person));
      if (!others.length) continue;
      try {
        if (known === undefined) known = await readChanged(deps, c);
        if (!known) break;
        await tellOne(deps, c, person, follow, known, others.at(-1));
      } catch (err) {
        logger.warn('workspace follow: one follower was not told', { person, key: c.key, error: String((err as Error)?.message ?? err) });
      }
    }
  }
}

/** The changed document as it is now and its workspace's name, or null when it is gone already. */
async function readChanged({ storage }: Deps, c: Change): Promise<{ rec: MemoryRecord; wsName: string } | null> {
  const rec = await findWorkspaceRecord(storage, c.key);
  if (!rec) return null;
  return { rec, wsName: (await findWorkspaceRegistration(storage, c.organismId, c.ws))?.entry.name || c.ws };
}

/**
 * Whether the record under `key` is an unread notice of a followed document. The caller removes what this
 * admits, so any other record, another kind of notice included, is answered false.
 */
async function unreadNoticeAt(storage: Storage, person: string, key: string): Promise<boolean> {
  if (!key.startsWith(NOTIF_PREFIX)) return false;
  const n = (await storage.getMemory(person, key))?.value as { type?: unknown; read?: boolean; answered?: unknown } | null | undefined;
  return !!n && n.type === FOLLOW_NOTICE_TYPE && !n.read && !n.answered;
}

async function tellOne(
  deps: Deps, c: Change, person: string, follow: Follow, known: { rec: MemoryRecord; wsName: string }, by: string | undefined,
): Promise<void> {
  const { storage, config } = deps;
  const owner = localAccountName(person);
  // The follow as it is stored now: notices of this node are written one after another. The unread notice
  // is asked first, because it answers most changes of a document that is written often.
  const followKey = followKeyOf(c.organismId, c.ws);
  const items = await followsOf(storage, person, followKey);
  if (!Object.hasOwn(items, c.rest)) return;
  const now = items[c.rest]!;
  const last = now.last_notice;
  const unread = last ? await unreadNoticeAt(storage, person, last.key) : false;
  if (last && unread && Date.now() - Date.parse(last.at) < MIN_GAP_MS) return;

  // The rights as they are now. A person who may not read it hears nothing of it, not even its name.
  const organism = await storage.getOrganism(c.organismId);
  if (!organism || !await canReadWorkspace(storage, config, organism, person, owner, person, c.ws)) return;
  const shown = (await readerOfPerson(deps, person, owner).show([known.rec], (r) => memoryTarget(r.ownerGaii, r.key))).at(0);
  if (!shown) return;

  const title = titleOf(shown.value, known.rec.key);
  const who = by ? nameOfWriter(by) : null;
  const key = who ? 'workspace_follow_changed' : 'workspace_follow_changed_unnamed';
  const where = new URLSearchParams({ organism_id: c.organismId, ws: c.ws, space: follow.namespace, instance_id: follow.id });
  const stop: NotifAction = {
    id: 'stop_following', label: 'Stop following', kind: 'api', method: 'DELETE',
    endpoint: `/v1/workspace-follows?${where.toString()}`, style: 'default', i18n: { key: 'workspace_follow_changed.stop' },
  };
  const sent = await notify(storage, person, {
    type: FOLLOW_NOTICE_TYPE,
    title: who ? `${who} changed "${title}"` : `"${title}" has changed`,
    body: `You follow it in the workspace "${known.wsName}".`,
    link: followLink(c.organismId, c.ws, follow),
    actions: [stop],
    i18n: { key, vars: { ...(who ? { who } : {}), title, ws: known.wsName } },
    // The title is whatever the document's writers called it.
    wordsBy: null,
    accountSince: now.followed_at,
  });
  if (!sent.stored || !sent.key) return;
  const noticed = { key: sent.key, at: new Date().toISOString() };
  await changeFollows(storage, person, followKey, (live) =>
    (Object.hasOwn(live, c.rest) ? { ...live, [c.rest]: { ...live[c.rest]!, last_notice: noticed } } : null));
  // The new notice stands, so the unread one it replaces goes.
  if (last && unread) await storage.deleteMemory(person, last.key);
  emitChange('notifications', person);
}

/** Write what is gathered now: of one node, for a test, or of every node of this process, at a normal stop. */
export async function flushFollowNotices(nodeId?: string): Promise<void> {
  for (const [id, state] of nodes) if (nodeId === undefined || id === nodeId) await flush(state);
}

/** Listen for changed documents on this node. Called once per node at boot; a second call replaces the storage. */
export function installFollowNotices(deps: Deps): void {
  const existing = nodes.get(deps.config.nodeId);
  if (existing) { existing.deps = deps; return; }
  const state: NodeState = { deps, waiting: new Map(), timer: null, running: null };
  nodes.set(deps.config.nodeId, state);
  onMemoryWrittenEvent((evt) => onWritten(state, evt));
  onMemoryWrittenQuietly((evt) => onWritten(state, evt));
}
