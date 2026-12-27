/**
 * @file src/services/app-model-tools/internal/marks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the records one app tool call reads (services/content-risk/risk-types.ts
 *   ContentRisk). The routes give an AI reader the mark beside each item; the stores of the data library
 *   take the item's own fields only. So the mark is kept here as the answer comes, and found again for a
 *   record by where its kind keeps it.
 *
 *   WHAT ONE MARK IS ABOUT. A record of a workspace and a row of a table have a mark each. The person's own
 *   records of a kind are one memory record, unless the kind has a key per record, and so are one person's
 *   public records of a kind: its mark is then about all of them, and each says so.
 *
 *   Only a mark that tells the reader something is kept: the item is marked, is for a preparation only, or
 *   its check is not complete.
 * @structure RecordMarks { own, ofMaker, inSpace, of } · shortMark(mark)
 * @usage marks.inSpace(['crm.memos'], wsId, item.id, item._contentRisk); const mark = marks.of(kind, 'memo', app, rec, owns);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-48be549d0d).
 */
import type { AppModel, ModelKind } from '../../app-model/data-model.js';
import type { ModelRecord } from './lib.js';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** The mark when it tells the reader something, else null. */
const telling = (risk: unknown): Json | null => (isObject(risk) && (risk.marked === true || risk.use === 'prepare-only' || !!risk.unchecked) ? risk : null);

/** The mark as a list of many records says it; the whole one is in the answer of one record read by its id. */
export function shortMark(mark: Json): Json {
  const unchecked = isObject(mark.unchecked) ? { unchecked: { reason: mark.unchecked.reason } } : {};
  return { marked: mark.marked, use: mark.use, kinds: mark.kinds, ...(mark.ref ? { ref: mark.ref } : {}), ...unchecked };
}

export class RecordMarks {
  /** Memory key → whose copy of it → its mark, null for a copy that was read and has none. */
  private readonly mine = new Map<string, Map<string, Json | null>>();
  /** Memory key and record id → the mark of its maker's public record. */
  private readonly theirs = new Map<string, Json>();
  /** Space and record id → workspace → the mark. */
  private readonly spaces = new Map<string, Map<string, Json>>();

  constructor(private readonly me: string) {}

  /** A memory record of the person's own, or of one of their agents. */
  own(key: string, owner: string, risk: unknown): void {
    const copies = this.mine.get(key) ?? new Map<string, Json | null>();
    copies.set(owner, telling(risk));
    this.mine.set(key, copies);
  }

  /** Another person's public record of a key: its mark is about each record in it, under both ids the library may list it by. */
  ofMaker(key: string, owner: string, value: unknown, risk: unknown): void {
    const mark = telling(risk);
    const items = isObject(value) && isObject(value.items) ? value.items : {};
    if (mark) for (const id of Object.keys(items)) for (const shown of [id, `${owner}@@${id}`]) this.theirs.set(`${key}\n${shown}`, mark);
  }

  /** A record or a row of a workspace; `names` are the words a kind may call the space by. A later read replaces the mark. */
  inSpace(names: Iterable<string>, ws: string, id: string, risk: unknown): void {
    const mark = telling(risk);
    for (const name of new Set(names)) {
      const at = `${name}\n${id}`;
      const places = this.spaces.get(at);
      if (mark) this.spaces.set(at, (places ?? new Map<string, Json>()).set(ws, mark));
      else places?.delete(ws);
    }
  }

  /** The mark of a record as the library lists it, or null. `owns`: the record is the person's own. */
  of(kind: ModelKind, name: string, app: AppModel, rec: ModelRecord, owns: boolean): Json | null {
    if (kind.store === 'team') {
      // In a kind of several workspaces the record names its own, and its id may carry it too.
      const ws = kind.place && app.places?.[kind.place]?.many ? String(rec.workspace) : null;
      const id = ws && rec.id.endsWith(`@${ws}`) ? rec.id.slice(0, -ws.length - 1) : rec.id;
      const found = this.spaces.get(`${kind.space ?? name}\n${id}`);
      return (ws ? found?.get(ws) : found?.values().next().value) ?? null;
    }
    const key = kind.key ? kind.key.replace('<id>', () => rec.id) : `${app.app}.${name}`;
    if (kind.store === 'public' && !owns) return this.theirs.get(`${key}\n${rec.id}`) ?? null;
    const copies = this.mine.get(key);
    // The library shows the person's own copy where there is one.
    const own = kind.store === 'mine' ? copies?.get(this.me) : undefined;
    return own !== undefined ? own : [...copies?.values() ?? []].find((m) => m !== null) ?? null;
  }
}
