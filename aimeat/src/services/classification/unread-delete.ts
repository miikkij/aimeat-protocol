/**
 * @file src/services/classification/unread-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner hears when an agent deletes content it may not read (Jouni, 2026-12-29).
 *
 *   A label, a clearance or a rule on AI hides content from an agent, and the agent's right to delete is a
 *   permission of its own, so an agent can remove what it never saw. The delete goes on exactly as before and
 *   answers the agent exactly as before. What is new is one notice to the owner per delete: which agent,
 *   which address, and the last day the content can be restored, or that it cannot be.
 *
 *   ONE RULE FOR EVERY DELETE. A delete asks unreadBy() before it removes anything, because the label's
 *   address of a file or a row is read from what is about to go, and tells tellOwnerOfUnreadDelete() after
 *   it succeeded. Neither ever throws: a delete does not fail for its notice. A delete of several records tells
 *   only of those it removed itself (removedOf): another request may have removed one in between.
 *
 *   A REPLACED FILE. An agent that stores a file under its owner's name (owner_scope) removes the bytes that
 *   were there, so the write asks and tells the same way, with words of its own (`opts.replaced`).
 *
 *   WHO IS ASKED ABOUT. An agent or an ecosystem app of an account on this node. A person, an app in the
 *   person's name, an extension, a receiver and the node's own work read nothing and tell nothing.
 *
 *   WHO IS TOLD. The person whose content it was: the holder of the record, or the person behind the agent
 *   that held it. For what an organism or a workspace holds itself, the owner of the agent that deleted it.
 *
 *   WHAT IT SAYS. The address as the agent named it, never content, a title or a count: an agent that holds
 *   memory:read-as-owner reads its owner's notices. A prefix is said as the prefix. The notice counts in the
 *   per-sender limit (notifications/retention.ts), so an agent cannot fill the inbox with them; what the limit
 *   leaves out is logged.
 * @structure UnreadItem · UnreadDeleteDeps · recordItem() · unreadBy() · removedOf() · tellOwnerOfUnreadDelete()
 * @usage
 *   const unread = await unreadBy(reader, [{ holder, name: key, target: memoryTarget(holder, key) }]);
 *   // … the delete …
 *   await tellOwnerOfUnreadDelete(deps, reader, unread);
 * @version-history
 *   v1.1.0 — 2026-12-30 — `opts.replaced`: the notice of an agent that replaced its owner's file, which it may
 *     not read, with new bytes (stored-files/write.ts, owner_scope).
 *   v1.0.0 — 2026-12-29 — Initial (wish-the-owner-hears-when-an-agent-deletes-content-it-may-not-rea).
 */
import type { ContentLabelTarget, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { ContentReader } from './reader.js';
import { memoryTarget } from './label-rows.js';
import { notify } from '../notify.js';
import { isGEAI, localAccountOf, ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

/** One thing a delete is about to remove. */
export interface UnreadItem {
  /** Whose it is: the identity the record or file is stored under. Null for what a workspace holds (a row). */
  holder: string | null;
  /** The address as the agent named it. */
  name: string;
  target: ContentLabelTarget;
  /** A memory record's own key, by which removedOf() finds it. */
  key?: string;
}

/** The item of a memory record, named by its key unless the agent named it otherwise. */
export const recordItem = (r: { ownerGaii: string; key: string }, name: string = r.key): UnreadItem =>
  ({ holder: r.ownerGaii, name, target: memoryTarget(r.ownerGaii, r.key), key: r.key });

/** Of these items, the memory records that are among the ones this delete removed. */
export function removedOf(unread: readonly UnreadItem[], removed: ReadonlyArray<{ ownerGaii: string; key: string }>): UnreadItem[] {
  if (!unread.length) return [];
  const gone = new Set(removed.map(r => `${r.ownerGaii}\u0000${r.key}`));
  return unread.filter(u => gone.has(`${u.holder}\u0000${u.key}`));
}

export interface UnreadDeleteDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'memoryDeleteGraceDays'> }

/** At most this many addresses are named in one notice. */
const NAMED = 3;

/** An agent or an ecosystem app of an account on this node. */
const isAgentHere = (reader: ContentReader): boolean =>
  reader.kind === 'ai' && reader.principal.includes('#') && !!localAccountOf(reader.principal);

/**
 * The items this reader may not see, asked before they are deleted. Empty for every reader the rule does
 * not ask about, with no read. Writes no audit row (ShowPath.asking). A failed read is logged and answers
 * empty, so the delete goes on. `opts.whole` for content that a read serves as it is, a file's bytes: what a
 * regulated domain protects is then held back from the agent, as the read holds it back.
 */
export async function unreadBy(
  reader: ContentReader | null | undefined, items: readonly UnreadItem[], opts: { whole?: boolean } = {},
): Promise<UnreadItem[]> {
  if (!reader || !items.length || !isAgentHere(reader)) return [];
  try {
    const seen = new Set((await reader.show(items.map((_, i) => ({ i })), x => items[x.i]!.target, { ...opts, asking: true })).map(x => x.i));
    return items.filter((_, i) => !seen.has(i));
  } catch (err) {
    logger.warn('unread delete: could not tell what the agent may read, so the owner is not told', { agent: reader.principal, error: String(err) });
    return [];
  }
}

/** The person behind a holder, or null when no person of this node holds it (an organism, an extension). */
function personBehind(holder: string | null, nodeId: string): string | null {
  if (!holder) return null;
  const account = localAccountOf(holder);
  return account && ownerGhiiOf(holder) === `${account}@${nodeId}` ? `${account}@${nodeId}` : null;
}

/**
 * Tell each owner once of what was deleted unread. `opts.what` says the address when the agent named one
 * for all of it (a prefix, a project); `opts.final` that this kind of content has no bin; `opts.replaced`
 * that a stored file was replaced with new bytes instead of deleted, which has no bin either. Never throws.
 */
export async function tellOwnerOfUnreadDelete(
  deps: UnreadDeleteDeps, reader: ContentReader | null | undefined, unread: readonly UnreadItem[], opts: { what?: string; final?: boolean; replaced?: boolean } = {},
): Promise<void> {
  if (!reader || !unread.length) return;
  try {
    const own = ownerGhiiOf(reader.principal);
    const groups = new Map<string, { to: string; held: boolean; names: Set<string> }>();
    for (const item of unread) {
      const person = personBehind(item.holder, deps.config.nodeId);
      const id = `${person ?? own}\u0000${person ? 'p' : 'h'}`;
      const group = groups.get(id) ?? { to: person ?? own, held: !person, names: new Set<string>() };
      group.names.add(item.name);
      groups.set(id, group);
    }
    const graceDays = deps.config.memoryDeleteGraceDays;
    const until = !opts.final && !opts.replaced && graceDays > 0 ? new Date(Date.now() + graceDays * 86_400_000).toISOString().slice(0, 10) : null;
    const name = `${isGEAI(reader.principal) ? 'eco:' : ''}${parseGaiiLoose(reader.principal).agent}`;
    for (const { to, held, names } of groups.values()) {
      const mine = to === own;
      const what = opts.what ?? [...names].slice(0, NAMED).join(', ') + (names.size > NAMED ? ', …' : '');
      // Another member's own copy, which a manager's agent may remove: the full name says whose agent it is.
      const agent = mine ? name : reader.principal;
      const after = !until ? 'It cannot be restored.'
        : held ? `The operator of this server can restore it until ${until}, unless the bin fills up before that.`
          : `You can restore it until ${until}, unless the bin fills up before that: ask your AI to restore it.`;
      const sent = await notify(deps.storage, to, {
        type: opts.replaced ? 'unread_replace' : 'unread_delete',
        title: `${agent} ${opts.replaced ? 'replaced a file' : 'deleted something'} it may not read`,
        body: opts.replaced
          ? `Replaced: ${what}. This agent has the right to store files under your name, but the classification or an AI rule keeps this file from it. The earlier file cannot be restored.`
          : `Deleted: ${what}. This agent has the right to delete, but the classification or an AI rule keeps this content from it. ${after}`,
        ...(mine ? { link: `/v1/profile?tab=agents&agent=${encodeURIComponent(name)}` } : { wordsBy: reader.principal }),
        i18n: {
          key: opts.replaced ? 'unread_replace' : !until ? 'unread_delete_final' : held ? 'unread_delete_held' : 'unread_delete',
          vars: { agent, what, ...(until ? { until } : {}) },
        },
        existingAccountOnly: true,
        sentFor: reader.principal,
      });
      if (sent.limited) logger.warn('unread delete: past the notices one sender may write in a minute, so this one is only logged', { agent: reader.principal, owner: to, what });
    }
  } catch (err) {
    logger.warn('unread delete: the delete stands, its owner was not told', { agent: reader.principal, error: String(err) });
  }
}
