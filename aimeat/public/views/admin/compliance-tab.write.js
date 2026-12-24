/**
 * @file compliance-tab.write.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the compliance page writes a record that somebody else may have written meanwhile
 *   (an agent over MCP, another administrator, a second window). Every write names the version it was
 *   made from (`record_version`), and the server refuses one made from an older record (409
 *   VERSION_CONFLICT), so no other writer's change is lost.
 *
 *   No imports, so the unit tests read it as it is: a caller passes its own GET and PUT.
 * @structure isConflict(err) · rebaseEdits(base, mine, now) · writeDocItem(doc, item, { get, put })
 * @usage import { isConflict, rebaseEdits, writeDocItem } from './compliance-tab.write.js';
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-83690b617c and F-48c9ec2d49).
 */

/** Did the server refuse this write because the record is newer than the one it was made from? */
export const isConflict = (err) => err?.code === 'VERSION_CONFLICT';

/** An entry as text with its keys in order, without the verdict (`risk`), which the server derives on every read. */
const text = (e) => JSON.stringify(e, (key, v) => (key === 'risk' ? undefined
  : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const same = (a, b) => text(a) === text(b);

/**
 * A person's unsaved edits of a list, put on the list as somebody else stored it meanwhile: what the
 * person changed, added or removed stays, and every other entry is the stored one.
 *
 * @param {Array<{id: string, title?: string}>} base   the list the edits started from
 * @param {Array<{id: string, title?: string}>} mine   the list as edited
 * @param {Array<{id: string, title?: string}>} now    the list as it is stored now
 * @returns {{ list: Array<{id: string, title?: string}>, both: string[] }} `both`: the entries both sides changed, where the edit is kept
 */
export function rebaseEdits(base, mine, now) {
  const was = new Map((base || []).map(e => [e.id, e]));
  const stored = new Map((now || []).map(e => [e.id, e]));
  const kept = new Map((mine || []).map(e => [e.id, e]));
  const both = [];
  const changedThere = (id) => !same(was.get(id), stored.get(id));
  const list = [];
  for (const e of now || []) {
    const own = kept.get(e.id);
    // Removed by the person: it stays out, unless the other writer changed it.
    if (!own && was.has(e.id)) { if (changedThere(e.id)) { both.push(e.id); list.push(e); } continue; }
    if (!own || same(own, was.get(e.id))) { list.push(e); continue; }
    if (changedThere(e.id)) both.push(e.id);
    list.push(own);
  }
  for (const e of mine || []) {
    if (stored.has(e.id)) continue;
    // Removed by the other writer: it stays out, unless the person changed it.
    if (was.has(e.id)) { if (same(e, was.get(e.id))) continue; both.push(e.id); }
    list.push(e);
  }
  return { list, both };
}

/**
 * Replace (or add) one item of a compliance document by its id, on the version that was read. When
 * another writer was in between, the document is read again and the same item put into it.
 */
export async function writeDocItem(doc, item, { get, put }) {
  for (let attempt = 1; ; attempt++) {
    const cur = await get(doc);
    const items = (cur?.data?.items || []).filter(i => i.id !== item.id);
    const version = cur?.data?.record_version;
    try {
      return await put(doc, { items: [...items, item], ...(version === undefined ? {} : { record_version: version }) });
    } catch (err) {
      if (!isConflict(err) || attempt >= 3) throw err;
    }
  }
}
