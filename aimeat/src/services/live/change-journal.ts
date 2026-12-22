/**
 * @file src/services/live/change-journal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The recent change events of this process, numbered, so a page whose live stream was
 *   cut reloads only what changed while it was away (performance work 2026-11, architecture item 6).
 *   Before it, a reopened stream told every page "everything changed" and each part of it read its
 *   data again; on the Memory page that was the whole summary, on the Home some twenty requests.
 *
 *   The stream (routes/sse.ts) gives each frame the position after it (`<boot>.<seq>`), and a page
 *   reopening its stream sends the last one it heard. The changes after it are read back here, and the
 *   stream sends their domains in one `catchup` frame, through the same owner, scope and membership
 *   tests a live frame passes. A position this journal cannot answer for (another process, a restart,
 *   older than what is kept) answers null, and the page reloads everything, as before.
 *
 *   One instance per process, created by the stream router. It keeps the newest MAX_ENTRIES events;
 *   a busy node writes tens a second, so that is several minutes, which covers a laptop lid or a
 *   network change.
 * @structure createChangeJournal({ max, boot }) → { record(evt), position(), since(pos) }
 * @usage const journal = createChangeJournal(); onChangeEvent(journal.record);
 * @version-history
 *   2026-12-22 — since() gives equal changes once, and null past MAX_CATCH_UP different ones, so a
 *     reopened stream asks its owner, scope and membership tests a bounded number of times (security
 *     review portion 32, F-739c1ec2f9). The stream seals the position it sends (./position-seal.ts).
 *   2026-12-11 — An entry keeps the event's `publishedKey`, so a catch-up tells a stream that follows a
 *     public workspace what a live frame would (services/live/public-workspace-hearing.ts).
 *   2026-12-08 — An entry keeps the event's `appSpace`, so a catch-up tells an app space's row change
 *     only to a stream that reads it, as a live frame does (services/app-space/live.ts).
 *   2026-11-10 — Initial.
 */
import { randomUUID } from 'node:crypto';

export interface JournalEntry {
  seq: number;
  domain: string;
  ownerGaii?: string;
  organismId?: string;
  /** The row space of an app space the change is in (event-bus.ts ChangeEvent.appSpace). */
  appSpace?: { appId: string; side: 'live' | 'draft'; audience: string };
  /** The published copy the change wrote or deleted (event-bus.ts ChangeEvent.publishedKey). */
  publishedKey?: string;
}

export interface ChangeJournal {
  /** Keep one change event. */
  record(evt: { domain: string; ownerGaii?: string; organismId?: string; appSpace?: JournalEntry['appSpace']; publishedKey?: string }): void;
  /** Where the journal stands now, as `<boot>.<seq>`. */
  position(): string;
  /**
   * The changes after `pos`, oldest first, one entry for changes that name the same thing; null when
   * this journal cannot answer for `pos`, or the gap holds more different changes than MAX_CATCH_UP.
   */
  since(pos: string): JournalEntry[] | null;
}

const MAX_ENTRIES = 10_000;

/** The most different changes one catch-up is told. Past it the page reloads everything. */
export const MAX_CATCH_UP = 1_000;

/** What a stream's tests read of an entry: two entries of one key get one answer. */
function sameChangeKey(e: JournalEntry): string {
  const space = e.appSpace;
  return JSON.stringify([e.domain, e.ownerGaii ?? '', e.organismId ?? '', e.publishedKey ?? '', space ? [space.appId, space.side, space.audience] : 0]);
}

export function createChangeJournal(opts: { max?: number; boot?: string } = {}): ChangeJournal {
  const max = opts.max ?? MAX_ENTRIES;
  const boot = opts.boot ?? randomUUID().slice(0, 8);
  const entries: JournalEntry[] = [];
  const keys: string[] = [];   // sameChangeKey of each entry, made once at the write
  let seq = 0;
  return {
    record(evt) {
      const entry: JournalEntry = {
        seq: ++seq, domain: evt.domain, ownerGaii: evt.ownerGaii, organismId: evt.organismId,
        ...(evt.appSpace ? { appSpace: evt.appSpace } : {}), ...(evt.publishedKey ? { publishedKey: evt.publishedKey } : {}),
      };
      entries.push(entry);
      keys.push(sameChangeKey(entry));
      if (entries.length > max) { keys.splice(0, entries.length - max); entries.splice(0, entries.length - max); }
    },
    position: () => `${boot}.${seq}`,
    since(pos) {
      const dot = String(pos || '').lastIndexOf('.');
      if (dot <= 0 || pos.slice(0, dot) !== boot) return null;
      const from = Number(pos.slice(dot + 1));
      if (!Number.isInteger(from) || from < 0 || from > seq) return null;
      // Entries before the oldest kept one are gone: the gap cannot be told, so null.
      const oldest = entries.length ? entries[0].seq : seq + 1;
      if (from < oldest - 1) return null;
      const told = new Map<string, JournalEntry>();
      // The entries are numbered without a gap, so the first one after `from` is found by its number.
      for (let i = Math.max(0, from + 1 - oldest); i < entries.length; i++) {
        if (told.has(keys[i])) continue;
        if (told.size >= MAX_CATCH_UP) return null;
        told.set(keys[i], entries[i]);
      }
      return [...told.values()];
    },
  };
}
