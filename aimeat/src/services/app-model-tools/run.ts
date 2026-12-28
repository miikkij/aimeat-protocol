/**
 * @file src/services/app-model-tools/run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs one app tool of a data model: list, save, move, remove or propose the records of a
 *   kind, for the caller, on the caller's own rights.
 *
 *   WHOSE DATA. The records are those of the account behind the caller, or of a workspace that account is
 *   a member of; never the app owner's because the app is theirs. Every read and write is a request to
 *   this node's REST routes with the caller's own token (calls.ts), so nothing is allowed here that the
 *   routes refuse.
 *
 *   ANOTHER ACCOUNT'S APP. Its owner chose the keys and the spaces the tool touches, so a caller of
 *   another account needs what the app itself needs on the screen: a live grant from their person to this
 *   app, with the permission words of every kind the call reads or writes.
 *
 *   WHO WRITES. A kind that declares `writers` without an AI or an agent is a person's to write, and the
 *   tool refuses an agent. The author on the record is the caller's identity, never a value from the input.
 *
 *   WHAT IS MARKED. A record whose words the node marked for an AI reader carries the mark in the answer
 *   (`content_risk`, internal/marks.ts), as the route that gave the record says it.
 *
 *   WHAT IT DOES NOT KNOW. A rule or a condition the page states in its own code (rule(), condition()).
 * @structure runModelTool(deps, call) → the tool's answer, or a thrown ToolCallError
 * @usage result = await runModelTool({ storage, config }, { capability, input, caller, jwt, person: false });
 * @version-history
 *   v1.5.0 — 2026-12-28 — A step only a person takes is refused (PERSON_TAKES_THE_STEP), in `move` and in `save`, and
 *     so is a state that comes after it (TAKE_THE_STEP).
 *   v1.4.0 — 2026-12-28 — STEP_TAKEN is 409, and "me" is the caller of the tool.
 *   v1.3.0 — 2026-12-26 — `shared_id` of a public kind: an AI gives its person's one answer under an id the app gives
 *     to everybody, such as a poll (security review portion 82; Jouni, 2026-12-26).
 *   v1.2.0 — 2026-12-26 — A record's content risk mark is on the record (F-48be549d0d). The reads of one call
 *     have one total, and an account runs two calls at a time (F-bb6d90d2f6). The picture of a changed record is
 *     deleted for another account's app only when its grant covers storage:write (F-1fc3be10d8). Security
 *     review portion 72.
 *   v1.1.0 — 2026-12-26 — Kinds in another workspace than the app's main one, kinds with a memory record per record, and
 *     fields with parts: a long text inside one is cut in a list as any other.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord, AppGrantRecord, AppRecord } from '../../storage/interface.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { uncoveredScopes } from '../../utils/scope-coverage.js';
import { logger } from '../../utils/logger.js';
import { withInProcessFetch, type InProcessFetch } from '../request/injector.js';
import { liveAppGrantFor } from '../app-access/grant-author.js';
import { modelBlock, parseAppModel, type AppModel, type ModelKind, type ModelTool } from '../app-model/data-model.js';
import { modelCalls, readMaxOf, ToolCallError, type ModelIo } from './internal/calls.js';
import { modelLib, type ModelBy, type ModelCollection, type ModelRecord } from './internal/lib.js';
import { shortMark } from './internal/marks.js';
import { inTurn } from './internal/turns.js';
import { parseBinding } from './binding.js';
import { LIST_DEFAULT, LIST_MAX, SHARED_ID_MAX, inMany, takesSharedId } from './internal/tools.js';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (status: number, code: string, message: string, details?: unknown) => new ToolCallError(status, code, message, details);

/** A long text is cut to this in a list, so that fifty documents do not fill the reader's context. */
const LIST_TEXT = 400;

export interface ModelToolCall {
  capability: CapabilityRecord;
  input: Json;
  /** The caller's resolved identity: a GHII for a person or an app they use, else the agent's own. */
  caller: string;
  jwt: string;
}

interface Run {
  io: ModelIo;
  model: Record<string, ModelCollection>;
  col: ModelCollection;
  kind: ModelKind;
  app: AppModel;
  by: ModelBy;
  input: Json;
  dropped: Set<string>;
}

/** The permission words a kind's records need, for reading and for the write a verb makes. */
function wordsFor(kind: ModelKind, write: ModelTool | null): string[] {
  if (kind.store !== 'team') return ['memory:read', ...(write ? ['memory:write'] : []), ...(write === 'remove' && kind.key ? ['memory:delete'] : [])];
  if (kind.rows) return ['organism:rows'];
  return ['organism:read', ...(write ? ['organism:write'] : []), ...(write === 'remove' ? ['memory:delete'] : [])];
}

/** The kinds a call reads beside its own: those it points at, and for a deletion those that may point at it. */
function besides(app: AppModel, kind: string, verb: ModelTool): string[] {
  const to = Object.values(app.kinds[kind]!.fields).flatMap((f) => (f.to ? [f.to] : []));
  const from = verb === 'remove' ? Object.keys(app.kinds).filter((k) => Object.values(app.kinds[k]!.fields).some((f) => f.to === kind)) : [];
  return [...new Set([...to, ...from])].filter((k) => k !== kind && app.kinds[k]!.store !== 'app');
}

/**
 * Refuses a caller of another account whose person has not given this app what the call needs. Answers the
 * live grant, or null for the app's own account, which needs none.
 */
async function askGrant(storage: Storage, record: AppRecord, app: AppModel, kind: string, verb: ModelTool, callerOwner: string | null): Promise<AppGrantRecord | null> {
  if (callerOwner && callerOwner === localAccountOf(record.ownerGaii)) return null;
  const name = `${record.ownerName}/${record.filename}`;
  const grant = callerOwner ? await liveAppGrantFor(storage, callerOwner, name) : null;
  if (!grant || grant.revoked) {
    throw refuse(403, 'APP_NOT_APPROVED', `The person you act for has not opened "${name}" and allowed it to use their data, so its tools do not touch that data. They open the app and sign in there once, and then this works.`);
  }
  const writes = verb === 'list' ? null : verb;
  const wanted = new Set([...wordsFor(app.kinds[kind]!, writes), ...besides(app, kind, verb).flatMap((k) => wordsFor(app.kinds[k]!, null))]);
  // The app reads the workspace the person chose from their own memory.
  if (app.kinds[kind]!.store === 'team') wanted.add('memory:read');
  const missing = uncoveredScopes(grant.scopes, [...wanted]);
  if (missing.length) {
    throw refuse(403, 'APP_NOT_APPROVED', `The person you act for allowed "${name}" less than this tool needs. Missing: ${missing.join(', ')}. The app asks for them when the person opens it.`, { missing });
  }
  return grant;
}

/** Who the record names as its author. */
function authorOf(kind: ModelKind, caller: string, verb: ModelTool): ModelBy {
  const agent = caller.includes('#') || caller.startsWith('eco:');
  const writers = kind.writers ?? [];
  if (!agent && verb !== 'propose') return { by: 'person', who: caller };
  if (verb !== 'list' && kind.writers && !writers.includes('agent') && !writers.includes('ai')) {
    throw refuse(403, 'WRITER_NOT_ALLOWED', 'The app says that only a person writes these records, so an agent does not change them. Tell the person what to change, and they do it in the app.');
  }
  return { by: writers.length && !writers.includes('agent') ? 'ai' : 'agent', who: caller };
}

/** Why the records of a kind in another place than the main workspace cannot be read, by the state of the place. */
const PLACE_SAYS: Record<string, string> = {
  unset: 'The workspace these records are kept in has not been chosen yet. The person chooses it in the app; for a place found by its kind, name the app\'s main workspace in `workspace`: { organism_id, ws }.',
  missing: 'The organism has no workspace of the kind these records are kept in, so there is nothing to read and nowhere to save. The person makes it in the app.',
  closed: 'The workspace these records are kept in is not open to the person you act for. Somebody who manages it gives them access.',
};

/** The collection with its records read, or the reason why it could not be. */
async function ready(col: ModelCollection): Promise<ModelCollection> {
  if (col.state !== 'ready') await col.load();
  if (col.state === 'unset' && col.place) throw refuse(409, 'PLACE_NOT_READY', PLACE_SAYS[col.place.state] ?? PLACE_SAYS.missing!);
  if (col.state === 'unset') {
    throw refuse(409, 'WORKSPACE_NOT_CHOSEN', 'No workspace has been chosen for the app yet. The person chooses it in the app, or you name one in `workspace`: { organism_id, ws }.');
  }
  if (col.state !== 'ready') throw col.error ?? refuse(502, 'TOOL_INVOKE_FAILED', `The records of "${col.name}" could not be read.`);
  return col;
}

/** The kinds that this one's fields point at, read, so that a name can be given for an id. */
const readRefs = (r: Run): Promise<unknown> => Promise.all([...new Set(Object.values(r.kind.fields).flatMap((f) => (f.to ? [f.to] : [])))]
  .filter((k) => r.model[k]).map((k) => ready(r.model[k]!)));

const plainName = (v: unknown): string => String(v ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** The id a caller meant by an id or a name; one name for several records is refused with their ids. */
function refId(r: Run, field: string, value: string): string {
  const to = r.model[r.kind.fields[field]!.to!];
  // The app's own server code keeps that kind: its ids are not known here, so the value is taken as one.
  if (!to) return value;
  if (to.get(value)) return value;
  const found = to.items().filter((x) => plainName(x[to.title]) === plainName(value));
  if (found.length === 1) return found[0]!.id;
  const label = r.col.fields[field]!.label;
  if (!found.length) throw refuse(422, 'INVALID_RECORD', `${field} (${label}): there is no record "${value}". Give the id or the exact name of one that is there.`, { field });
  throw refuse(422, 'INVALID_RECORD', `${field} (${label}): ${found.length} records are called "${value}". Give the id of the one you mean: ${found.slice(0, 10).map((x) => x.id).join(', ')}.`, { field });
}

/** The values of the input as the model takes them, only fields a caller may give. */
function given(r: Run, values: Json, allowed: (field: string) => boolean): Json {
  const out: Json = {};
  for (const [name, v] of Object.entries(values)) {
    if (name === 'id' || name === 'workspace') continue;
    if (name === 'shared_id' && takesSharedId(r.kind)) continue;
    if (name === 'into' && inMany(r.kind, r.app)) { out.workspace = v; continue; }
    const field = Object.hasOwn(r.kind.fields, name) ? r.kind.fields[name] : undefined;
    if (!field || !allowed(name)) throw refuse(422, 'INVALID_RECORD', `"${name}" is not a field you can give here.`, { field: name });
    out[name] = field.type === 'ref' && typeof v === 'string' && v ? refId(r, name, v) : v;
  }
  return out;
}

const settable = (kind: ModelKind) => (f: string): boolean => !kind.fields[f]!.readonly && kind.fields[f]!.type !== 'picture';

/** A value of a list as it is shown there: every long text in it cut. `cut` is told when one was. */
function shortened(v: unknown, cut: () => void): unknown {
  if (typeof v === 'string') { if (v.length <= LIST_TEXT) return v; cut(); return `${v.slice(0, LIST_TEXT)}…`; }
  if (Array.isArray(v)) return v.map((x) => shortened(x, cut));
  return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shortened(x, cut)])) : v;
}

/** A record as the caller reads it: the model's fields, who wrote it, the names behind the ids, and its risk mark. */
function shown(r: Run, rec: ModelRecord, cut: boolean): Json {
  const out: Json = { id: rec.id };
  // Every person's record under one id of the app names that id, however it is listed.
  if (takesSharedId(r.kind) && typeof rec._givenId === 'string') out.shared_id = rec._givenId;
  const names: Json = {};
  const cuts: string[] = [];
  for (const [name, field] of Object.entries(r.kind.fields)) {
    const v = rec[name];
    if (v === undefined || v === null || v === '') continue;
    out[name] = v;
    if (cut && (field.type === 'longtext' || field.type === 'markdown' || field.fields || field.languages)) out[name] = shortened(v, () => { if (!cuts.includes(name)) cuts.push(name); });
    if (field.type === 'ref') {
      const text = r.col.text(rec, name);
      if (text) names[name] = text;
    }
  }
  if (inMany(r.kind, r.app)) { out.workspace = rec.workspace; names.workspace = r.col.text(rec, 'workspace'); }
  if (Object.keys(names).length) out.names = names;
  if (rec.origin) out.origin = rec.origin;
  if (cuts.length) out.cut = cuts;
  const mark = r.io.marks.of(r.kind, r.col.name, r.app, rec, r.kind.store !== 'public' || r.col.owns(rec));
  if (mark) out.content_risk = cut ? shortMark(mark) : mark;
  return out;
}

/** The record of an id, or a refusal; one whose words are held from the caller is refused as such. */
function recordOf(r: Run, id: unknown): ModelRecord {
  const rec = r.col.get(String(id));
  if (rec && r.io.held.has(rec.id)) throw refuse(409, 'CONTENT_HELD', 'The words of this record are held from an AI reader until a person has looked at them.');
  if (!rec || (isObject(rec.origin) && rec.origin.proposed)) throw refuse(404, 'RECORD_NOT_FOUND', `There is no record with the id "${String(id)}". It may have been deleted.`);
  return rec;
}

async function list(r: Run): Promise<Json> {
  await Promise.all([ready(r.col), readRefs(r)]);
  const { input } = r;
  if (input.id !== undefined) return { total: r.col.items().length, count: 1, offset: 0, more: false, records: [shown(r, recordOf(r, input.id), false)] };
  const from = input.waiting === true ? r.col.proposals : r.col;
  const where: unknown[] = [];
  if (typeof input.condition === 'string') where.push(input.condition);
  if (typeof input.in_workspace === 'string') where.push({ workspace: input.in_workspace });
  if (typeof input.shared_id === 'string' && takesSharedId(r.kind)) where.push({ _givenId: input.shared_id });
  if (isObject(input.where)) {
    where.push(Object.fromEntries(Object.entries(input.where).map(([name, v]) => {
      const field = Object.hasOwn(r.kind.fields, name) ? r.kind.fields[name] : undefined;
      if (!field) throw refuse(422, 'INVALID_FILTER', `"${name}" is not a field of these records. Fields: ${Object.keys(r.kind.fields).join(', ')}.`, { field: name });
      const one = (x: unknown) => (field.type === 'ref' && typeof x === 'string' && x ? refId(r, name, x) : x);
      return [name, Array.isArray(v) ? v.map(one) : one(v)];
    })));
  }
  const all = from.items().filter((x) => !r.io.held.has(x.id));
  let found = from.items({ where, ...(typeof input.sort === 'string' ? { sort: input.sort } : {}) }).filter((x) => !r.io.held.has(x.id));
  if (typeof input.q === 'string' && input.q.trim()) {
    const wanted = plainName(input.q).split(' ');
    found = found.filter((rec) => {
      const text = plainName(Object.entries(r.kind.fields).map(([f, d]) => `${r.col.text(rec, f)} ${typeof rec[f] === 'string' ? rec[f] : d.fields || d.languages ? JSON.stringify(rec[f] ?? '') : ''}`).join(' '));
      return wanted.every((w) => text.includes(w));
    });
  }
  const offset = Number(input.offset ?? 0);
  const limit = Math.min(Number(input.limit ?? LIST_DEFAULT), LIST_MAX);
  const page = found.slice(offset, offset + limit);
  return {
    total: all.length, count: found.length, offset, more: offset + page.length < found.length, records: page.map((x) => shown(r, x, true)),
    ...(r.io.held.size ? { held: r.io.held.size } : {}),
  };
}

/**
 * The id the app gives to everybody, when the call names one: the person has one record of their own under
 * it, so the call makes theirs, or changes it. `mine` is the record listed under the id, which may be the
 * only one there and somebody else's; the caller asks owns().
 */
function sharedIdOf(r: Run): { id: string; mine: ModelRecord | null } | null {
  if (!takesSharedId(r.kind) || r.input.shared_id === undefined) return null;
  if (r.input.id !== undefined) throw refuse(422, 'INVALID_RECORD', 'Give either `id`, for a record that is there, or `shared_id`, for the person\'s own answer under an id the app gives to everybody.');
  const id = typeof r.input.shared_id === 'string' ? r.input.shared_id.trim() : '';
  if (!id || id.length > SHARED_ID_MAX) throw refuse(422, 'INVALID_RECORD', `shared_id is a text of 1 to ${SHARED_ID_MAX} characters, such as poll1.`);
  return { id, mine: r.col.get(id) };
}

/** A choice as text: one with "numbers" is stored as a number, and its steps may name it as a text. */
const asText = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/**
 * A choice with a step that a person takes (`"by": "person"`) is changed for an agent only to the value it starts with
 * and to one that a step open to the agent leads to now. So the agent stores neither the person's own step nor a state
 * that comes after it.
 */
function keepForPersons(r: Run, values: Json, old: ModelRecord | null): void {
  for (const [field, value] of Object.entries(values)) {
    const steps = r.col.moves().filter((m) => m.field === field);
    const persons = steps.filter((m) => m.by === 'person');
    const now = old ? asText(old[field]) : '';
    if (!persons.length || (old && asText(value) === now)) continue;
    const leads = (m: { to: string }): boolean => asText(m.to) === asText(value);
    if (old && r.col.moves(old).some((m) => m.field === field && m.by !== 'person' && leads(m))) continue;
    const first = asText(r.kind.fields[field]!.default);
    if (!now && (first ? asText(value) === first : !steps.some(leads))) continue;
    const own = persons.find(leads);
    if (own) throw refuse(403, 'PERSON_TAKES_THE_STEP', `"${own.label}" (${field}: ${asText(value)}) is a step that a person takes in the app. Tell the person that the record waits for it.`, { field });
    throw refuse(422, 'TAKE_THE_STEP', `A record gets ${field}: ${asText(value)} by its steps, and a person takes one of them ("${persons[0]!.label}"). Save the record without "${field}", then take the steps that are open to you.`, { field });
  }
}

async function save(r: Run): Promise<Json> {
  await Promise.all([ready(r.col), readRefs(r)]);
  const values = given(r, r.input, settable(r.kind));
  const at = sharedIdOf(r);
  // The library decides whose record the id is (sdk-libs/data/model-claim.js), as for the app's own page.
  if (at && !(at.mine && r.col.owns(at.mine))) {
    keepForPersons(r, values, null);
    return { record: shown(r, await r.col.save({ ...values, id: at.id }, r.by), false), added: true };
  }
  if (!at && r.input.id === undefined) {
    keepForPersons(r, values, null);
    return { record: shown(r, await r.col.save(values, r.by), false), added: true };
  }
  const old = recordOf(r, at ? at.mine!.id : r.input.id);
  if (!r.col.owns(old)) throw refuse(403, 'NOT_YOUR_RECORD', 'Somebody else wrote this record, so only they change it.');
  keepForPersons(r, values, old);
  if (r.kind.tools?.includes('move')) {
    const stepped = Object.keys(values).find((f) => r.kind.fields[f]!.moves && values[f] !== old[f]);
    if (stepped) throw refuse(422, 'TAKE_THE_STEP', `"${stepped}" of a record that is there is changed by a step, which also stores what belongs to it: call ${r.col.name}_move with one of ${steps(r, old)}.`, { field: stepped });
  }
  return { record: shown(r, await r.col.save({ ...values, id: old.id }, r.by), false), added: false };
}

/** The steps a record can take now, as text. */
const steps = (r: Run, rec: ModelRecord): string => r.col.moves(rec).filter((m) => m.by !== 'person').map((m) => m.id).join(', ') || 'none (it can take no step now)';

async function move(r: Run): Promise<Json> {
  await Promise.all([ready(r.col), readRefs(r)]);
  const rec = recordOf(r, r.input.id);
  if (!r.col.owns(rec)) throw refuse(403, 'NOT_YOUR_RECORD', 'Somebody else wrote this record, so only they change it.');
  const step = r.col.moves(rec).find((m) => m.id === r.input.step);
  if (!step) throw refuse(422, 'STEP_NOT_OPEN', `The record cannot take the step "${String(r.input.step)}" now. Open steps: ${steps(r, rec)}.`);
  if (step.by === 'person') throw refuse(403, 'PERSON_TAKES_THE_STEP', `"${step.label}" is a step that a person takes in the app. Tell the person that the record waits for it.`);
  const asks = (step.ask ?? []).map((a) => (typeof a === 'string' ? a : a.name));
  const asked = given(r, isObject(r.input.with) ? r.input.with : {}, (f) => asks.includes(f) && r.kind.fields[f]!.type !== 'picture');
  // What the step asks may be a choice with steps of its own.
  keepForPersons(r, asked, rec);
  const saved = await r.col.step(step.id, rec, asked, r.by);
  return { record: shown(r, saved, false) };
}

async function remove(r: Run): Promise<Json> {
  await ready(r.col);
  const rec = recordOf(r, r.input.id);
  if (!r.col.owns(rec)) throw refuse(403, 'NOT_YOUR_RECORD', 'Somebody else wrote this record, so only they delete it.');
  const title = r.col.text(rec, r.col.title);
  await r.col.removeUnused(rec.id);
  return { removed: rec.id, title };
}

async function propose(r: Run): Promise<Json> {
  await Promise.all([ready(r.col), readRefs(r)]);
  const records = (Array.isArray(r.input.records) ? r.input.records.filter(isObject) : []).map((rec) => {
    const values = given(r, rec, settable(r.kind));
    return rec.id === undefined ? values : { ...values, id: recordOf(r, rec.id).id };
  });
  const made = await r.col.propose(records, { ...r.by, ...(typeof r.input.source === 'string' ? { source: r.input.source } : {}) } as ModelBy);
  return { proposed: made.length, records: made.map((x) => shown(r, x, false)) };
}

const VERBS: Record<ModelTool, (r: Run) => Promise<Json>> = { list, save, move, remove, propose };

/**
 * The caller's own stored pictures that the change took from their record, deleted when no other record
 * shows them, as the page does it (sdk-libs/data/model-pictures.js). A file left behind harms nothing, so
 * a failure is logged and the tool's answer stands.
 */
async function deletePictures(r: Run, fetchIn: InProcessFetch, call: ModelToolCall, me: string): Promise<void> {
  const own = [...r.dropped].flatMap((value) => {
    const cut = value.lastIndexOf('/');
    if (cut >= 0 && value.slice(0, cut) !== me) return [];
    const key = value.slice(cut + 1);
    return key.startsWith(`${r.app.app}-${r.col.name}-`) ? [{ value, key }] : [];
  });
  // Only the person's own session holds the files under their name; an agent's files are the agent's.
  if (!own.length || call.caller !== me) return;
  // Any kind of the app may show the picture; one that cannot be read leaves the file where it is.
  const showing = Object.keys(r.model).filter((k) => Object.values(r.app.kinds[k]!.fields).some((f) => f.type === 'picture')).map((k) => r.model[k]!);
  try { await Promise.all(showing.map(ready)); } catch (err) {
    logger.warn('app-model-tools: a picture was kept, because the records that may show it could not be read', { app: r.app.app, error: String(err) });
    return;
  }
  const still = new Set(showing.flatMap((c) => c.items().flatMap((x) => Object.values(x))));
  for (const { value, key } of own) {
    if (still.has(value)) continue;
    const res = await fetchIn(`/v1/storage/${encodeURIComponent(key)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${call.jwt}` } });
    if (!res.ok) logger.warn('app-model-tools: a picture no record shows was not deleted', { app: r.app.app, status: res.status });
  }
}

/** The library's own refusals carry a code and no status. */
const STATUS_OF: Record<string, number> = { NOT_YOURS: 403, STEP_TAKEN: 409, INVALID_RECORD: 422, RECORD_GONE: 404, RECORD_CHANGED: 409, VERSION_CONFLICT: 409, PLACE_NOT_READY: 409, READ_FAILED: 502 };

function asRefusal(err: unknown): Error {
  if (err instanceof ToolCallError) return err;
  const e = err as { code?: unknown; message?: string; field?: unknown };
  const status = typeof e?.code === 'string' ? STATUS_OF[e.code] : undefined;
  if (!status) return err instanceof Error ? err : new Error(String(err));
  return refuse(status, e.code as string, `${typeof e.field === 'string' ? `${e.field}: ` : ''}${e.message ?? 'The record was not saved.'}`, typeof e.field === 'string' ? { field: e.field } : undefined);
}

export async function runModelTool(deps: { storage: Storage; config: AimeatConfig }, call: ModelToolCall): Promise<Json> {
  const { storage, config } = deps;
  const binding = parseBinding(call.capability.source.ref);
  const record = binding ? await storage.getAppByOwnerName(localAccountName(call.capability.ownerGhii), binding.filename) : null;
  const html = record ? record.data.toString('utf8') : '';
  const parsed = parseAppModel(html);
  const block = modelBlock(html);
  const app = parsed && 'model' in parsed ? parsed.model : null;
  const kind = binding && app && Object.hasOwn(app.kinds, binding.kind) ? app.kinds[binding.kind]! : null;
  // The manifest may be older than the app: what the app offers now decides.
  if (!binding || !record || !app || !block || !kind?.tools?.includes(binding.verb)) {
    throw refuse(404, 'TOOL_NOT_FOUND', 'The app does not offer this tool any more. Read its tools again.');
  }
  if (!call.jwt) throw refuse(401, 'CALLER_TOKEN_MISSING', 'No caller token was supplied. This tool reads and writes as the caller, so it needs the caller\'s current bearer token.');
  const account = localAccountOf(call.caller);
  const grant = await askGrant(storage, record, app, binding.kind, binding.verb, account);

  const by = authorOf(kind, call.caller, binding.verb);
  const me = ownerGhiiOf(call.caller);
  const at = isObject(call.input.workspace) ? { orgId: String(call.input.workspace.organism_id), wsId: String(call.input.workspace.ws) } : null;
  const { nodeModel } = await modelLib();
  return inTurn(account ?? call.caller, () => withInProcessFetch(config, { forBearer: call.jwt }, async (fetchIn) => {
    const io = modelCalls(fetchIn, { token: call.jwt, me, actor: call.caller, agent: call.caller !== me, readMax: readMaxOf(config) });
    const dropped = new Set<string>();
    const model = nodeModel(block, io.calls, at, dropped);
    const run: Run = { io, model, col: model[binding.kind]!, kind, app, by, input: call.input, dropped };
    try {
      const answer = await VERBS[binding.verb](run);
      // The caller's own token deletes the file, so another account's app deletes one only where its grant covers that.
      const mayDelete = !grant || uncoveredScopes(grant.scopes, ['storage:write']).length === 0;
      if (dropped.size && mayDelete) await deletePictures(run, fetchIn, call, me);
      return { ...(io.warnings.size ? { content_risk_warning: [...io.warnings].join(' ') } : {}), ...answer };
    } catch (err) { throw asRefusal(err); }
  }));
}
