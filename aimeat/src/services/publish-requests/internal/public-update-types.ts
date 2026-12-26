/**
 * @file src/services/publish-requests/internal/public-update-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes and words of a grouped request for new content of public items (kind
 *   `public-update`, public-update.ts): one item per record or file, where its held content is, and the
 *   sentences a person and an AI read. A leaf module: store.ts, the notice and the applier import it,
 *   and it imports none of them, so no import cycle forms.
 *
 *   WHERE THE HELD CONTENT IS. Under the node's own identity `system@<node>`, never in the owner's
 *   namespace, whose key budget (1000 keys by default) a long list would spend: a memory value as the
 *   record `publish.pending.<request>.<item>`, a file's bytes as the stored file
 *   `publish-pending/<request>/<item>`. Both carry the request id in the key, so the request's content
 *   is found and removed by its prefix.
 * @structure PublicUpdateItem · PUBLIC_UPDATE_MAX_ITEMS · systemNamespace · publicUpdateItemId ·
 *   heldMemoryKey · heldFilePrefix · heldFileKey · heldKeyOf · HELD_FILE_ROOT · HELD_MEMORY_ROOT · publicUpdateRevision ·
 *   publicUpdateTitle · publicUpdateName · publicUpdateListVar · publicUpdateSentence · publicUpdateItemView
 * @usage const key = heldMemoryKey(request.id, publicUpdateItemId('memory', ns, k));
 * @version-history
 *   2026-12-14 — publicUpdateRevision: the revision of a request's item list, which the notice's Approve
 *     carries so the approval applies only the list the owner was shown (F-d78d3d2e8f).
 *   v1.1.0 — 2026-12-13 — An item carries `preview` (the start of a record's new value, or a text
 *     file's) and a file's `mime_type`; the request summary and the notice's list show them, so the
 *     owner sees what they approve.
 *   v1.0.1 — 2026-12-13 — PublicUpdateItem.rev: the token a merge patch holds against.
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import { createHash } from 'node:crypto';

/** One public record or file whose new content waits for the owner. */
export interface PublicUpdateItem {
  /** Stable for (kind, namespace, key): the same key again replaces this item, the latest wins. */
  id: string;
  kind: 'memory' | 'file';
  /** The record's namespace, or the file's owner. */
  namespace: string;
  key: string;
  /** The new content's size in bytes. */
  size: number;
  /** What the owner reads of the new content before approving: the start of a record's value as
   *  one line of JSON, or a file's type. Absent on items held before it existed. */
  preview?: string;
  /** A file's media type, for the owner's view. */
  mime_type?: string;
  /** When this content was held. */
  at: string;
  /** A new random token for each content held under this item; a merge patch holds only while the
   *  item it merged onto still has it (public-update.ts heldMemoryChangeFor). Absent on items held
   *  before it existed, which compare by `at`. */
  rev?: string;
  /** The public item as the change was made against: applied only while it is still this version. */
  base: { version?: number; digest?: string; created_at?: string; row_version?: string };
}

/** At most this many items wait in one request; past it the writer is told to wait for the owner. */
export const PUBLIC_UPDATE_MAX_ITEMS = 500;

/** The node's own identity, where the held content lives. */
export const systemNamespace = (nodeId: string): string => `system@${nodeId}`;

/** The prefix of every held memory value, and of one request's. */
export const HELD_MEMORY_ROOT = 'publish.pending.';
/** The prefix of every held file, and of one request's. */
export const HELD_FILE_ROOT = 'publish-pending/';

export function publicUpdateItemId(kind: PublicUpdateItem['kind'], namespace: string, key: string): string {
  return createHash('sha256').update(`${kind}\n${namespace}\n${key}`).digest('hex').slice(0, 24);
}
export const heldMemoryPrefix = (requestId: string): string => `${HELD_MEMORY_ROOT}${requestId}.`;
export const heldMemoryKey = (requestId: string, itemId: string): string => `${heldMemoryPrefix(requestId)}${itemId}`;
export const heldFilePrefix = (requestId: string): string => `${HELD_FILE_ROOT}${requestId}/`;
export const heldFileKey = (requestId: string, itemId: string): string => `${heldFilePrefix(requestId)}${itemId}`;
/** Where one item's held content is under the node's own identity. */
export const heldKeyOf = (requestId: string, item: Pick<PublicUpdateItem, 'kind' | 'id'>): string =>
  item.kind === 'memory' ? heldMemoryKey(requestId, item.id) : heldFileKey(requestId, item.id);

/**
 * The revision of a request's item list: changes when an item joins, leaves or gets new content (its
 * `rev`, or `at` on an item held before `rev` existed). The notice's Approve carries it, and the
 * decision refuses an approval whose revision is not the list's now, so an approval applies only the
 * list the owner was shown (F-d78d3d2e8f).
 */
export function publicUpdateRevision(items: readonly Pick<PublicUpdateItem, 'id' | 'rev' | 'at'>[]): string {
  const h = createHash('sha256');
  for (const i of [...items].sort((a, b) => a.id.localeCompare(b.id))) h.update(`${i.id}\n${i.rev ?? i.at}\n`);
  return h.digest('hex').slice(0, 24);
}

/** The English phrase for the target of a request with `n` items: "3 public items". */
export function publicUpdateName(n: number): string {
  return n === 1 ? '1 public item' : `${n} public items`;
}

/** The English title a request reads with: "updates to 3 public items". */
export function publicUpdateTitle(n: number): string {
  return `updates to ${publicUpdateName(n)}`;
}

/** How many characters of a record's new value the owner reads before approving. */
export const PREVIEW_CHARS = 300;
/** How many of them one item takes in the notice's list, where ten items share the text. */
const LIST_PREVIEW_CHARS = 80;

/** The start of a value as one line of JSON, cut at `max` characters with "…". */
export function previewOf(value: unknown, max = PREVIEW_CHARS): string {
  // A value the write path took is JSON; a string is shown as it is. String() covers anything else.
  const text = typeof value === 'string' ? value : (JSON.stringify(value ?? null) ?? String(value));
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** One item as the notice lists it: the key and, when there is one, the start of the new content. */
function listLine(i: PublicUpdateItem): string {
  if (i.kind === 'file') return `${i.key} (${i.mime_type ?? 'file'}, ${i.size} bytes)`;
  return i.preview ? `${i.key}: ${previewOf(i.preview, LIST_PREVIEW_CHARS)}` : i.key;
}

/** The items as one short list for a notice: the first ten with what each changes to, and "…" when there are more. */
export function publicUpdateListVar(items: readonly PublicUpdateItem[]): string {
  const shown = items.slice(0, 10).map(listLine);
  return `${shown.join('; ')}${items.length > shown.length ? '; …' : ''}`;
}

/**
 * What a request summary lists of one item: the key, its kind, size and when, and the preview the
 * owner reads before approving (the start of a record's new value, a file's type). The summary is
 * read by the owner and the owner's agents, whose own content this is (the owner sees everything
 * their agents hold), and by the requester, who wrote it.
 */
export function publicUpdateItemView(i: PublicUpdateItem) {
  return {
    key: i.key, kind: i.kind, namespace: i.namespace, size: i.size, at: i.at,
    ...(i.preview !== undefined ? { preview: i.preview } : {}),
    ...(i.mime_type ? { mime_type: i.mime_type } : {}),
  };
}

/**
 * The sentence the agent or app that asked reads when the request ends. `skipped` names the items
 * left out on approval because the public item changed after the change was made.
 */
export function publicUpdateSentence(
  n: number, state: 'awaiting_owner' | 'approved' | 'declined' | 'expired' | 'outdated', by: string | null,
  skipped: readonly string[] = [],
): string {
  const what = `your request to update ${publicUpdateName(n)}`;
  const cap = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  switch (state) {
    case 'approved': {
      const who = by && by.includes('#') ? `${by.split('#')[0]} approved ${what} in the owner's name` : `The owner approved ${what}`;
      const left = skipped.length
        ? ` ${skipped.length} of them changed after you made your change and were left as they are: ${skipped.slice(0, 10).join(', ')}${skipped.length > 10 ? ', …' : ''}. Write them again if they still need it.`
        : '';
      return `${who}, and the new versions are public now.${left}`;
    }
    case 'declined': return `${cap} was declined. The public versions stay as they were, and your changes were dropped.`;
    case 'expired': return `${cap} expired before anyone decided it. The public versions stay as they were, and your changes were dropped. Write them again if they are still needed.`;
    case 'outdated': return `${cap} can no longer be carried out as asked. The public versions stay as they were. Write them again.`;
    default: return `${cap} is waiting for the owner.`;
  }
}
