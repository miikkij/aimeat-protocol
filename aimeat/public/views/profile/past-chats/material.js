/**
 * @file public/views/profile/past-chats/material.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Past conversations page keeps for the person's AI, and what it takes back.
 *
 *   KEPT: the conversations the person chose, a few lines of each, as memory records
 *   `past-chats.material.01` and on in the person's own memory, visible to the person and their own
 *   AIs. Each record is small enough for an AI to read in one call, and each one stops existing after
 *   MATERIAL_DAYS days, because its use is over once the open matters have been picked out of it.
 *
 *   TAKEN BACK: the answer of an AI that cannot connect, pasted by the person (parseFindings). Every
 *   thing in it becomes an open item (services/open-items/open-items.ts) once the person has ticked it.
 * @structure MATERIAL_PREFIX · MATERIAL_DAYS · ORIGIN · since(conversations, days) ·
 *   materialParts({ app, conversations, days, at }) · parseFindings(raw)
 * @usage const { parts, kept, leftOut } = materialParts({ app, conversations, days: 90, at });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { swallowed } from '/js/swallowed.js';

/** Where the chosen conversations are kept; the skill aimeat-past-conversations reads this prefix. */
export const MATERIAL_PREFIX = 'past-chats.material.';
export const MATERIAL_DAYS = 7;
/** The origin of an open item found in a past conversation. */
export const ORIGIN = 'past-chats';

/** One record holds at most this many bytes, so an AI reads it in one call. */
const PART_BYTES = 40_000;
/** At most this many records: more than an AI reads through in one conversation is no help to it. */
const MAX_PARTS = 12;
const DAY_MS = 86_400_000;

const bytesOf = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/** The conversations whose last message is at most `days` days old; all of them when days is 0. */
export function since(conversations, days, now = Date.now()) {
  if (!days) return conversations;
  const from = new Date(now - days * DAY_MS).toISOString();
  return conversations.filter((c) => c.last >= from);
}

/**
 * The records to write, newest conversations first. What does not fit into MAX_PARTS records is left
 * out, and `leftOut` says how many conversations that is.
 */
export function materialParts({ app, conversations, at }) {
  const groups = [];
  let group = [];
  let bytes = 0;
  let kept = 0;
  for (const c of conversations) {
    const size = bytesOf(c) + 1;
    if (group.length && bytes + size > PART_BYTES) {
      groups.push(group);
      group = [];
      bytes = 0;
      if (groups.length === MAX_PARTS) break;
    }
    group.push(c);
    bytes += size;
  }
  if (group.length) groups.push(group);
  for (const g of groups) kept += g.length;
  const newest = conversations[0]?.last ?? null;
  const oldest = groups.length ? groups[groups.length - 1].at(-1).last : null;
  const parts = groups.map((g, i) => ({
    key: MATERIAL_PREFIX + String(i + 1).padStart(2, '0'),
    value: {
      type: 'aimeat.past-chats/v1', app, at, part: i + 1, parts: groups.length, total: kept, oldest, newest,
      conversations: g,
    },
  }));
  return { parts, kept, leftOut: conversations.length - kept };
}

const line = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * The open matters and repeating jobs of a pasted answer, as open items; null when the text holds no
 * list this page can read. The answer may have words or a code fence around the JSON.
 * @returns {{ title: string, detail: string | null, kind: 'workflow' | null }[] | null}
 */
export function parseFindings(raw) {
  const text = String(raw || '');
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) return null;
  let data;
  try { data = JSON.parse(text.slice(from, to + 1)); }
  catch (err) { swallowed('past-chats: an answer that is not JSON', err); return null; }
  const list = (v) => (Array.isArray(v) ? v : []);
  const open = list(data?.open).map((o) => ({
    title: line(o?.title, 200),
    detail: [line(o?.left, 280), line(o?.next, 280)].filter(Boolean).join(' → ') || null, kind: null,
  }));
  const repeats = list(data?.repeats).map((r) => ({
    title: line(r?.title, 200),
    detail: [line(r?.how_often, 100), line(r?.next, 280)].filter(Boolean).join(' → ') || null, kind: 'workflow',
  }));
  const found = [...open, ...repeats].filter((f) => f.title);
  return found.length ? found.slice(0, 20) : null;
}
