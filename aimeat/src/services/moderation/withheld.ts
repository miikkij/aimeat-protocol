/**
 * @file src/services/moderation/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a piece of content kept from everyone but its owner and an operator? The one answer
 *   every public read asks, on a node with moderation.hide_closed_content on (a consumer node's default;
 *   off, a closed account's published pages stay, as an organisation wants of someone who left):
 *     - its owner's account is closed: everything the person and their agents made public is gone from
 *       every list and every address, and is back when the account opens again;
 *     - a moderator decided against it (a flag with the status actioned): that one target is gone, and
 *       is back when the decision is turned over.
 *
 *   The public memory of an extension (`ext:<name>`) goes with the extension: it names no account, so the
 *   refresh reads which extensions are behind either of the two.
 *
 *   Nothing is written on the content, so opening an account restores exactly what was there. What the
 *   members of one organism shared among themselves is not taken from them: only what is open to
 *   anyone, or to every account of the node, asks this. So an app opened to one organism and a file of
 *   one of its workspaces stay for its members, an organism is hidden only when all its owners are
 *   closed, and an account that wrote on a closed account's public board goes on reading it
 *   (Jouni, 2026-12-28).
 *
 *   THE COPY. A public list asks for hundreds of records, so the answer comes from memory
 *   (storage/withheld-state.ts). A process that closes an account or decides a flag reads it again at
 *   once; another process of the node does so within five seconds.
 *   The questions a read asks of it are in storage/withheld.ts.
 * @structure startWithheldSync · stopWithheldSync · refreshWithheld
 * @usage
 *   await startWithheldSync(storage, config); // at boot
 *   await refreshWithheld();                  // after an account closed or a flag was decided
 * @version-history
 *   2026-12-28 — The header says what stays for an organism's members and for a board's writers
 *     (security review portion 85, B-2, B-3, B-4, C-4).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { setWithheldState } from '../../storage/withheld-state.js';
import { localAccountOf } from '../../utils/gaii.js';
import { catalogueKeyRoot } from '../../utils/package-catalogue-key.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { canonicalTargetId } from './target.js';

const SYNC_MS = 5000;
/** The most of either kind one process holds; past it the log says so and the rest is not withheld. */
const HOLD_LIMIT = 200_000;

// process-local: every process binds its own storage at boot.
let bound: { storage: Storage; config: Pick<AimeatConfig, 'hideClosedContent' | 'nodeId'> } | null = null;
// process-local: nothing; each process runs its own refresh.
let timer: ReturnType<typeof setInterval> | null = null;

/** What this process held last, to hear of a change: the lists built from public content are cached by these domains. */
let held = '';
const CACHED_DOMAINS = ['apps', 'memory', 'files', 'boards', 'agents', 'actions', 'capabilities', 'catalogue', 'datapackages', 'organisms', 'skills', 'ghii'];

function hold(owners: string[], targets: Array<{ targetType: string; targetId: string }>, extMemory: string[]): void {
  setWithheldState(owners, targets, extMemory);
  const now = JSON.stringify([[...owners].sort(), targets.map(t => `${t.targetType}|${t.targetId}`).sort(), extMemory]);
  if (now === held) return;
  held = now;
  for (const domain of CACHED_DOMAINS) emitChange(domain);
}

/** How long the extensions of the same closed accounts and decisions are taken as read. */
const EXT_MEMORY_MS = 60_000;
// process-local: what extensionMemoryOf answered last, and for which accounts and decisions.
let extRead: { of: string; at: number; owners: string[] } = { of: '', at: 0, owners: [] };

/**
 * The memory owners (`ext:<name>`, `ext:<name>.<instance>`) of every extension a closed account installed
 * and of every one decided against. The extensions are listed when either changes, and once a minute
 * after that, for one that was installed or moved since. With neither, nothing is read.
 */
async function extensionMemoryOf(storage: Storage, owners: string[], targets: Array<{ targetType: string; targetId: string }>): Promise<string[]> {
  const decided = new Set(targets.filter(t => t.targetType === 'extension').map(t => t.targetId));
  if (!owners.length && !decided.size) return [];
  const of = JSON.stringify([[...owners].sort(), [...decided].sort()]);
  if (extRead.of === of && Date.now() - extRead.at < EXT_MEMORY_MS) return extRead.owners;
  try {
    const closed = new Set(owners);
    const names: string[] = [];
    for (const ext of await storage.listExtensions({ lean: true })) {
      if (!decided.has(ext.name) && !closed.has(localAccountOf(ext.installedBy) ?? '')) continue;
      names.push(`ext:${ext.name}`, ...(await storage.listExtensionInstances(ext.name)).map(i => `ext:${ext.name}.${i.id}`));
    }
    extRead = { of, at: Date.now(), owners: names.sort() };
  } catch (err) {
    // The accounts and the decisions still hold, and the next read, five seconds later, tries again.
    logger.warn('withheld: the extensions could not be read; the last known list of their memory holds', { error: String(err) });
  }
  return extRead.owners;
}

/**
 * The catalogue record of each data package decided against. It is a memory record of its own, read as a
 * knowledge package (`packages/<id>/manifest`), and the id says nothing of the package it describes.
 */
function catalogueTargets(targets: Array<{ targetType: string; targetId: string }>): Array<{ targetType: string; targetId: string }> {
  return targets.filter(t => t.targetType === 'data_package').flatMap(({ targetId }) => {
    const at = targetId.indexOf('::');
    const account = at > 0 ? localAccountOf(targetId.slice(0, at)) : null;
    if (!account) return [];
    const root = catalogueKeyRoot(`pkg:${account}/${targetId.slice(at + 2)}`);
    return [{ targetType: 'knowledge', targetId: `${targetId.slice(0, at)}::${root.slice('packages/'.length)}` }];
  });
}

/**
 * The decided targets by the id a read asks with (./target.ts). A report stored before ids had one form may
 * hold another: an action without its provider is the one public action of that id, and when several
 * providers have one it names none of them.
 */
async function inOneForm(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, stored: Array<{ targetType: string; targetId: string }>,
): Promise<Array<{ targetType: string; targetId: string }>> {
  const targets = stored.map(t => ({ targetType: t.targetType, targetId: canonicalTargetId(t.targetType, t.targetId, config) }));
  const bare = (t: { targetType: string; targetId: string }): boolean => t.targetType === 'action' && !t.targetId.includes('::');
  if (!targets.some(bare)) return targets;
  const actions = await storage.listActions();
  return targets.map(t => {
    const named = bare(t) ? actions.filter(a => a.id === t.targetId) : [];
    return named.length === 1 ? { targetType: 'action', targetId: `${named[0]!.providerGaii}::${t.targetId}` } : t;
  });
}

/** Read the closed accounts and the decided targets again. The last known answer holds when the read fails. */
export async function refreshWithheld(): Promise<void> {
  if (!bound) return;
  const { storage, config } = bound;
  if (!config.hideClosedContent) {
    setWithheldState([], [], [], false);
    if (held) { held = ''; for (const domain of CACHED_DOMAINS) emitChange(domain); }
    return;
  }
  try {
    const [owners, stored] = await Promise.all([
      storage.listDisabledOwnerNames({ limit: HOLD_LIMIT }), storage.listActionedTargets({ limit: HOLD_LIMIT }),
    ]);
    if (owners.length === HOLD_LIMIT || stored.length === HOLD_LIMIT) {
      logger.error('withheld: more closed accounts or decided reports than one process holds; the rest is still shown', { limit: HOLD_LIMIT });
    }
    const targets = await inOneForm(storage, config, stored);
    // A decision against an account hides everything the account made public, as closing it does.
    const decided = targets.filter(t => t.targetType === 'account').map(t => localAccountOf(t.targetId)).filter((n): n is string => !!n);
    const closed = decided.length ? [...new Set([...owners, ...decided])] : owners;
    hold(closed, [...targets, ...catalogueTargets(targets)], await extensionMemoryOf(storage, closed, targets));
  } catch (err) {
    logger.warn('withheld: the closed accounts could not be read; the last known list holds', { error: String(err) });
  }
}

/** Read now, and again every five seconds. Answers when the first read is done, so no request comes before it. */
export async function startWithheldSync(storage: Storage, config: Pick<AimeatConfig, 'hideClosedContent' | 'nodeId'>): Promise<void> {
  bound = { storage, config };
  extRead = { of: '', at: 0, owners: [] };
  await refreshWithheld();
  if (timer) return;
  // process-local: each process reads again every five seconds, so an account closed in another is closed here too.
  timer = setInterval(() => { void refreshWithheld(); }, SYNC_MS);
  timer.unref?.();
}

export function stopWithheldSync(): void {
  if (timer) { clearInterval(timer); timer = null; }
}
