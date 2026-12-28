/**
 * @file src/services/app-model-tools/internal/calls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls of AIMEAT.data, AIMEAT.organism and AIMEAT.rows that the stores of a data model
 *   make (sdk-libs/data/model-stores.js, model-rows.js), answered for an app tool: each one is a request
 *   to this node's own REST route with the CALLER'S OWN token. So membership, workspace access, the
 *   permission words, the agent policy, the classification and the version check are the route's, and a
 *   refusal keeps the route's status, code and message.
 *
 *   WHOSE RECORDS. The account behind the caller. An agent asks its person's copy with `owner_scope`, and
 *   the route says when it may not. An answer that came from one of the agents' own copies of the key is
 *   not the person's record, so it counts as absent.
 *
 *   HELD WORDS. The node leaves out the words of an item it holds from an AI reader. Such an item reads as
 *   a record without its fields, and saving it whole would erase them, so its id is remembered and every
 *   write to it is refused here.
 *
 *   ONE TOTAL. The reads of one tool call together hold at most readMaxOf(config), because the library keeps
 *   every record of every table a kind points at while the call runs.
 * @structure ToolCallError · readMaxOf(config) · modelCalls(fetchIn, who) → { calls, held, marks, warnings }
 * @usage const io = modelCalls(fetchIn, { token, me: 'alice@node', agent: true, readMax: readMaxOf(config) }); nodeModel(block, io.calls, null);
 * @version-history
 *   v1.3.0 — 2026-12-28 — `actor`: who makes the call, for "me" in a person field.
 *   v1.2.0 — 2026-12-26 — `readMax`, the most the reads of one call hold together, and `marks`, the content
 *     risk marks of the records read (security review portion 72, F-bb6d90d2f6, F-48be549d0d).
 *   v1.1.0 — 2026-12-26 — What the kinds in other places and the kinds with a memory record per record ask: an organism's
 *     workspaces, one workspace's manifest, a deletion of a key, and the tags of a new record.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { InProcessFetch } from '../../request/injector.js';
import type { AimeatConfig } from '../../../config.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import type { ModelCalls } from './lib.js';
import { RecordMarks } from './marks.js';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** A refusal with the status and the code the caller of the tool gets. */
export class ToolCallError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

export interface ModelCallsFor {
  token: string;
  /** The person's GHII: whose own and public records are read and written. */
  me: string;
  /** Who makes the call, the agent when one does: "me" in a person field (sdk-libs/data/model-me.js). */
  actor?: string;
  /** The caller is an agent or an ecosystem app of that person, not the person or an app they use. */
  agent: boolean;
  /** The most bytes the reads of this call hold together (readMaxOf); what one answer may hold when it is not said. */
  readMax?: number;
}

export interface ModelIo {
  calls: ModelCalls;
  /** Ids of the records whose words are held from this caller. */
  held: Set<string>;
  /** The content risk marks of the records read. */
  marks: RecordMarks;
  /** What the node said about the content the caller is about to read. */
  warnings: Set<string>;
}

const HELD_MESSAGE = 'The words of this record are held from an AI reader until a person has looked at them, so it cannot be read or changed here. The person can release it in the workspace or in their memory.';
const heldError = () => new ToolCallError(409, 'CONTENT_HELD', HELD_MESSAGE);
const isHeld = (risk: unknown): boolean => isObject(risk) && !!risk.held;

/** How many values are read at the same time where a list answers keys alone. */
const READS_AT_ONCE = 6;
const DISCOVER_MAX = 200;

/** The most one answer of a route may hold: a whole workspace is read at once, and it must not fill the process. */
const ANSWER_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The most the reads of one call hold together: what the row tables of one organism may hold
 * (quota.ws_rows_quota_mb), and half of that again for what stands around each row (its ids, times and risk
 * mark, about 600 bytes a row). So a table the node lets a team fill is read whole, and a model that points
 * at one table from many kinds does not hold it as many times.
 */
export const readMaxOf = (config: Pick<AimeatConfig, 'wsRowsQuotaMb'>): number => Math.max(ANSWER_MAX_BYTES, config.wsRowsQuotaMb * 1.5 * 1024 * 1024);

const tooLarge = () => new ToolCallError(413, 'RESULT_TOO_LARGE', 'The app holds more records here than one tool call can read. Open the app itself to see them.');

/** A workspace read as AIMEAT.organism.read() gives it: the published and the draft copy of each record, per space. */
function spacesOf(data: Json): Array<{ name: string; namespace: string; items: Array<{ id: string; draft: Json | null; latest: Json | null }> }> {
  const manifest = isObject(data.manifest) ? data.manifest : {};
  const types = Array.isArray(manifest.objectTypes) ? manifest.objectTypes.filter(isObject) : [];
  const objects = isObject(data.objects) ? data.objects : {};
  const drafts = isObject(data.drafts) ? data.drafts : {};
  const names = new Set([...types.map((t) => String(t.name)), ...Object.keys(objects), ...Object.keys(drafts)]);
  return [...names].map((name) => {
    const items = new Map<string, { id: string; draft: Json | null; latest: Json | null }>();
    const add = (list: unknown, slot: 'draft' | 'latest') => {
      for (const v of Array.isArray(list) ? list : []) {
        // A record without an id of its own cannot be named in a write.
        if (!isObject(v) || typeof v.id !== 'string' || !v.id) continue;
        const item = items.get(v.id) ?? { id: v.id, draft: null, latest: null };
        item[slot] ??= v;
        items.set(v.id, item);
      }
    };
    add(objects[name], 'latest');
    add(drafts[name], 'draft');
    const type = types.find((t) => t.name === name);
    return { name, namespace: typeof type?.namespace === 'string' ? type.namespace : name, items: [...items.values()] };
  });
}

export function modelCalls(fetchIn: InProcessFetch, who: ModelCallsFor): ModelIo {
  const held = new Set<string>();
  const warnings = new Set<string>();
  const marks = new RecordMarks(who.me);
  const enc = encodeURIComponent;
  const readMax = who.readMax ?? ANSWER_MAX_BYTES;
  let readBytes = 0;

  /** One request as the caller. The `data` of the answer, or the route's refusal thrown. */
  const ask = async (path: string, method = 'GET', body?: Json): Promise<Json> => {
    // The total was passed: the other tables of this call are not read on.
    if (method === 'GET' && readBytes > readMax) throw tooLarge();
    const res = await fetchIn(path, {
      method,
      headers: { Authorization: `Bearer ${who.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const bytes = await readBodyCapped(res, ANSWER_MAX_BYTES);
    if (bytes === null) throw tooLarge();
    if (method === 'GET') {
      // A write's answer counts for nothing: what it says was stored must not be answered as a refusal.
      readBytes += bytes.length;
      if (readBytes > readMax) throw tooLarge();
    }
    let answer: { ok?: boolean; data?: unknown; error?: { code?: string; message?: string; details?: unknown } };
    try { answer = JSON.parse(bytes.toString('utf8')) as typeof answer; } catch {
      throw new ToolCallError(502, 'TOOL_INVOKE_FAILED', 'The node did not answer the request.');
    }
    if (answer.ok === false || !res.ok) {
      const e = answer.error ?? {};
      throw new ToolCallError(res.status, e.code ?? 'TOOL_INVOKE_FAILED', e.message ?? 'The node did not answer the request.', e.details);
    }
    const data = isObject(answer.data) ? answer.data : {};
    // Accepted and not done: what was asked waits for a person, so the caller must not read it as stored.
    if (res.status === 202) {
      throw new ToolCallError(202, 'WAITS_FOR_APPROVAL', typeof data.next_step === 'string' ? data.next_step : 'Nothing was stored yet: a person has to approve this first.', data);
    }
    if (typeof data.content_risk_warning === 'string') warnings.add(data.content_risk_warning);
    return data;
  };
  /** A read that answers null for what is not there. */
  const orNull = async (path: string): Promise<Json | null> => {
    try { return await ask(path); } catch (e) {
      if (e instanceof ToolCallError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  };
  const scoped = who.agent ? 'owner_scope=true' : '';

  /** The person's own records under a prefix, and for a person's session those of their agents, with values. */
  const listMine = async (prefix: string, more = ''): Promise<Json[]> => {
    const data = await ask(`/v1/memory?prefix=${enc(prefix)}${scoped ? `&${scoped}` : ''}${more}`);
    return (Array.isArray(data.items) ? data.items : []).filter(isObject);
  };

  const data = {
    me: who.me,
    actor: who.actor,
    async getEntry(key: string): Promise<Json | null> {
      const entry = await orNull(`/v1/memory/${enc(key)}${scoped ? `?${scoped}` : ''}`);
      if (!entry) return null;
      if (isHeld(entry.content_risk)) throw heldError();
      // The read by owner scope falls back to an agent's own copy of the key, and the answer does not say whose it is.
      if (who.agent && !(await listMine(key, '&include=meta')).some((r) => r.key === key && r.owner_gaii === who.me)) return null;
      marks.own(key, who.me, entry.content_risk);
      return entry;
    },
    patch: (key: string, patch: Json, opts: { ifVersion?: number; visibility?: string; tags?: string[] } = {}) => ask(`/v1/memory/${enc(key)}`, 'PATCH', {
      patch,
      ...(typeof opts.ifVersion === 'number' ? { if_version: opts.ifVersion } : {}),
      ...(opts.visibility ? { visibility: opts.visibility } : {}),
      ...(opts.tags ? { tags: opts.tags } : {}),
      ...(who.agent ? { owner_scope: true } : {}),
    }),
    // A record whose words are held is left out: it cannot be read here, and a save of it is refused as taken.
    list: async (opts: { prefix: string }) => {
      const items = (await listMine(opts.prefix)).filter((r) => !isHeld(r.content_risk));
      for (const r of items) marks.own(String(r.key), String(r.owner_gaii), r.content_risk);
      return { items };
    },
    delete: (key: string, opts: { ownerScope?: boolean } = {}) => ask(`/v1/memory/${enc(key)}${opts.ownerScope ? '?owner_scope=true' : ''}`, 'DELETE'),
    /** Other people's public records of one key, with values. */
    async discover(key: string): Promise<Json[]> {
      const found = await ask(`/v1/memory/discover?prefix=${enc(key)}&limit=${DISCOVER_MAX}`);
      const rows = (Array.isArray(found.items) ? found.items : []).filter(isObject).filter((r) => r.key === key && r.owner_gaii !== who.me);
      const out: Json[] = [];
      for (let i = 0; i < rows.length; i += READS_AT_ONCE) {
        const read = await Promise.all(rows.slice(i, i + READS_AT_ONCE).map(async (r) => {
          const entry = await orNull(`/v1/memory/${enc(String(r.owner_gaii))}/${enc(key)}?soft=1`);
          if (!entry || !isObject(entry.value) || isHeld(entry.content_risk)) return null;
          marks.ofMaker(key, String(r.owner_gaii), entry.value, entry.content_risk);
          return { ...r, value: entry.value };
        }));
        out.push(...read.filter((r): r is NonNullable<typeof r> => r !== null));
      }
      return out;
    },
  };

  const workspace = (orgId: string) => `/v1/organisms/${enc(orgId)}/workspace`;
  const organism = {
    /** The workspace the person chose in the app. A choice they lost their access to is refused by the read. */
    async recall(app: string): Promise<{ orgId: string; wsId: string } | null> {
      const value = (await data.getEntry(`${app}.workspace`).catch((e: unknown) => {
        // The choice is the person's private record. An agent that works in the workspace needs no right to
        // read everything private for it: it names the workspace itself.
        if (!(e instanceof ToolCallError) || e.code !== 'READ_AS_OWNER_REQUIRED') throw e;
        throw new ToolCallError(409, 'WORKSPACE_NEEDED', 'Say which workspace you mean in `workspace`: { organism_id, ws }. The one the person chose in the app is their private setting, which you may not read. aimeat_organism_list and aimeat_workspace_list give the ids.');
      }))?.value;
      return isObject(value) && typeof value.orgId === 'string' && value.orgId && typeof value.wsId === 'string' && value.wsId
        ? { orgId: value.orgId, wsId: value.wsId } : null;
    },
    /** The organism's workspaces with the caller's access to each. */
    async workspaces(orgId: string): Promise<Json[]> {
      const data = await ask(`/v1/organisms/${enc(orgId)}/workspaces?include=enrichment`);
      return (Array.isArray(data.workspaces) ? data.workspaces : []).filter(isObject);
    },
    /** One workspace; `spaces` narrows the answer to the records of the named ones, and the manifest always comes. */
    async read(orgId: string, wsId: string, opts: { spaces?: string[] } = {}) {
      const data = await ask(`${workspace(orgId)}?ws=${enc(wsId)}${opts.spaces?.length ? `&space=${enc(opts.spaces.join(','))}` : ''}`);
      const spaces = spacesOf(data);
      for (const space of spaces) {
        for (const item of space.items) {
          const risk = (item.latest ?? item.draft)?._contentRisk;
          if (isHeld(risk)) held.add(item.id);
          marks.inSpace([space.name, space.namespace], wsId, item.id, risk);
        }
      }
      return { manifest: isObject(data.manifest) ? data.manifest : null, spaces };
    },
    publishRecords(orgId: string, wsId: string, namespace: string, records: Array<{ id: string; value: Json }>, expected: Json) {
      if (records.some((r) => held.has(r.id))) throw heldError();
      return ask(`${workspace(orgId)}/records/publish`, 'POST', { ws: wsId, namespace, records, expected_versions: expected });
    },
    deleteRecords(orgId: string, wsId: string, namespace: string, ids: string[]) {
      if (ids.some((id) => held.has(id))) throw heldError();
      return ask(`${workspace(orgId)}/records/delete`, 'POST', { ws: wsId, namespace, ids });
    },
  };

  const table = (orgId: string, wsId: string, space: string, part = '') => `${workspace(orgId)}/rows/${enc(space)}${part}?ws=${enc(wsId)}`;
  const rows = {
    async read(orgId: string, wsId: string, space: string, opts: { limit?: number; cursor?: string | null; since?: string; changedSince?: string } = {}) {
      const asked = Object.entries({ limit: opts.limit, cursor: opts.cursor, since: opts.since, changed_since: opts.changedSince })
        .filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `&${k}=${enc(String(v))}`).join('');
      const page = await ask(table(orgId, wsId, space) + asked);
      for (const r of Array.isArray(page.rows) ? page.rows.filter(isObject) : []) {
        if (isHeld(r.content_risk)) held.add(String(r.rowId));
        marks.inSpace([space], wsId, String(r.rowId), r.content_risk);
      }
      return page;
    },
    async append(orgId: string, wsId: string, space: string, body: Json, opts: { rowId: string; occurredAt?: string; expectedUpdatedAt?: string | null }) {
      if (held.has(opts.rowId)) throw heldError();
      return ask(table(orgId, wsId, space), 'POST', {
        body, row_id: opts.rowId, ...(opts.occurredAt ? { occurred_at: opts.occurredAt } : {}),
        ...(opts.expectedUpdatedAt !== undefined ? { expected_updated_at: opts.expectedUpdatedAt } : {}),
      });
    },
    async stats(orgId: string, wsId: string, space: string) {
      const answer = await ask(table(orgId, wsId, space, '/stats'));
      return isObject(answer.stats) ? answer.stats : answer;
    },
  };
  return { calls: { data, organism, rows }, held, marks, warnings };
}
