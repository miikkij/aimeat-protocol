/**
 * @file src/services/receivers/receive.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a program's call to a receiver does, after acceptCredential('receiver') has
 *   matched its key (./verify.ts). The route (routes/receive.ts) hands the request here and answers
 *   what comes back; nothing here reads Express.
 *
 *   REFUSE BEFORE YOU WRITE, in this order: the verb the owner allowed, the media type, the size, the
 *   minute and day limits, the address naming the receiver's own target and nothing else, the CSM
 *   shape the receiver was made with, and only then the write. A dry run stops after the shape.
 *
 *   ONE WRITE PATH. A memory record is written with writeMemoryRecord (services/memory/write.ts) under
 *   the owner's identity with the receiver as the principal, so the archive guard, the value and key
 *   ceilings, the byte quota, the schema lock on the key, the organism and visibility rules, the
 *   provenance record (level `machine`, services/ai-provenance/provenance.ts) and every event a write sets off
 *   happen exactly as for any other writer. A record is removed with deleteMemoryRecord
 *   (services/memory-bin/bin.ts), so it goes to the bin for the grace period. A row goes through
 *   appendRows, readRows and deleteRow (services/workspace-rows/row-service.ts), whose gate admits a
 *   receiver as its owner's membership and never more, and whose space schema binds it as every writer.
 *
 *   IDEMPOTENCY. A retried call writes the same thing again, never a second thing: a memory write
 *   replaces the record with the same value, and for a row the Idempotency-Key header names the row
 *   (its id is derived from the key), so a retry replaces that row instead of appending another.
 * @structure ReceiveRequest · ReceiveAnswer · receive · describeReceiver · mergePatch
 * @usage const out = await receive(fanout, ctx, { method, sub, body, contentType, bytes, idempotencyKey, ifMatch, dryRun });
 * @version-history
 *   2026-12-25 — A test merge by a program that may not read answers what it sent and whether it fits; a new
 *     key under a prefix is counted and written by one call at a time; a named record id cannot reach
 *     another space of the workspace (security review portion 54, F-aa58cb5287, F-4891b9c607, F-008bba2da2).
 *   2026-12-23 — A message that replaces a record another member holds gets its content risk marks on that
 *     record (publishRecordsBatchOp `fromOutside`): they were made for the webhook's owner, who holds no
 *     record there, and the message was not held (security review portion 41).
 *   2026-12-13 — A row dry run (a write or a delete) answers 409 PLACE_AGENTS_STOPPED as the real write would
 *     (refuseIfPlaceStopped), and a row refusal carries the row service's details (the stop's organism_id,
 *     stopped_at and until; a schema's violations) as the record path does (round 2 of F-2bbf6fb531).
 *   2026-12-13 — A write into a record space or a row space is refused with 409 PLACE_AGENTS_STOPPED while a
 *     lead has stopped the agents' work in the organism (placeStopRefusal, services/place/namespace-access.ts;
 *     the row space asks it in row-service.ts authorizeReceiver). Both decided as the owner in person and
 *     passed the stop (F-2bbf6fb531, decided 2026-12-13).
 *   v1.2.2 — 2026-12-12 — A record space that names extensions refuses the webhook (403, the fence's own refusal),
 *     asked on every send with the webhook's own principal: it published as the owner in person.
 *   v1.2.1 — 2026-12-12 — A PATCH into a record space is refused (405): the record is published whole,
 *     so the partial body would have replaced it.
 *   v1.2.0 — 2026-12-12 — A record space target: one message is one published record, through the
 *     workspace's batch publish, so an agent that watches the space wakes on it
 *     (decision-verkkokoukku-her-tt-agentin-ja-agentti-voi-ostaa-ilman-aimea).
 *   v1.1.0 — 2026-11-21 — What a receiver writes (a memory record, rows) gets its content risk marks at
 *     the intake point, off the request (content/risk-intake.ts).
 *   v1.0.1 — 2026-11-08 — The refusal messages say incoming webhook where they said receiver; every
 *     code stays (secaudit2026nov08b round 15b).
 *   v1.0.0 — 2026-11-07 — Initial (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 */
import { createHash, randomUUID } from 'node:crypto';
import { publishRecordsBatchOp } from '../workspace/operations/records-publish-op.js';
import type { WorkspaceOpsCaller } from '../workspace/ops-caller.js';
import type { MemoryWriteFanout } from '../memory/write-types.js';
import { writeMemoryRecord } from '../memory/write.js';
import { deleteMemoryRecord } from '../memory-bin/bin.js';
import { validateValueAgainstSchema } from '../schema-validator.js';
import { appendRows, readRows, deleteRow, WorkspaceRowError, type RowCaller } from '../workspace-rows/row-service.js';
import { readerForCaller } from '../classification/reader.js';
import { fencedSpaceRefusal } from '../place/fenced-space.js';
import { placeStopRefusal } from '../place/namespace-access.js';
import { RECEIVER_SUB_RE, verbOfMethod, receiverAddress, type ReceiverVerb } from './contract.js';
import { ReceiverError, oneAtATime } from './store.js';
import { readWorkspaceManifest } from '../place/meta-read.js';
import { logDelivery, takeMinuteSlot, takeDaySlot } from './deliveries.js';
import type { ReceiverContext } from './verify.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../content/risk-intake.js';

export interface ReceiveRequest {
    method: string;
    /** The address's third segment: a key's last part for a prefix target, a row id for a row space, or `_self`. */
    sub: string | null;
    body: unknown;
    contentType: string;
    /** The message's size in bytes, unpacked when it arrived packed (Content-Encoding). */
    bytes: number;
    idempotencyKey: string | null;
    /** A version from If-Match, for PUT and PATCH on a memory record. */
    ifMatch: number | null;
    dryRun: boolean;
}

export interface ReceiveAnswer { status: number; data: Record<string, unknown> }

/** RFC 7396 JSON Merge Patch: objects merge, null removes, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
    const out: Record<string, unknown> = target && typeof target === 'object' && !Array.isArray(target) ? { ...(target as Record<string, unknown>) } : {};
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
        if (v === null) delete out[k]; else out[k] = mergePatch(out[k], v);
    }
    return out;
}

/** What a program or an AI reads first: what this receiver takes. */
export function describeReceiver(ctx: ReceiverContext, baseUrl: string): Record<string, unknown> {
    const r = ctx.receiver;
    const t = r.target;
    return {
        receiver: `${ctx.owner}/${ctx.name}`,
        address: receiverAddress(baseUrl, ctx.owner, ctx.name),
        target: t.kind === 'key' ? { kind: 'key', key: t.key, address: 'POST to the address itself' }
            : t.kind === 'prefix' ? { kind: 'prefix', prefix: t.prefix, max_keys: t.maxKeys, address: 'POST to <address>/<last part>; the key is <prefix>.<last part>' }
                : t.kind === 'records' ? { kind: 'records', space: t.space, address: 'POST one record (a JSON object) to the address, or to <address>/<record id> to name or replace it; it is published, and an agent that watches the space gets it as work' }
                    : { kind: 'space', space: t.space, address: 'POST one row or { "rows": [...] } to the address' },
        verbs: r.verbs,
        limits: { per_minute: r.limits.perMinute, per_day: r.limits.perDay, max_bytes: r.limits.maxBytes },
        schema: r.schema ? { csm: r.schema.csm, version: r.schema.version, json_schema: r.schema.jsonSchema } : null,
        expires_at: r.expiresAt,
        idempotency: 'Send Idempotency-Key on a retry: a row then replaces itself instead of being added twice.',
    };
}

function schemaRefusal(violations: Array<{ path: string; message: string; schema_rule?: string }> | undefined, errors: string[] | undefined, csm: string, index?: number): ReceiverError {
    const fields = (violations ?? []).map(v => ({ path: v.path || '/', rule: v.schema_rule ?? 'schema', message: v.message }));
    const where = index === undefined ? '' : ` in row ${index}`;
    // The code the records path and the row spaces answer a schema refusal with, so one kind of refusal
    // has one code whichever writer meets it.
    return new ReceiverError(422, 'SCHEMA_VALIDATION_FAILED',
        `The message does not match ${csm}${where}: ${fields.length ? fields.map(f => `${f.path} ${f.message}`).join('; ') : (errors ?? []).join('; ')}. Nothing was written.`,
        { fields, ...(index !== undefined ? { row: index } : {}) });
}

function checkShape(ctx: ReceiverContext, value: unknown, index?: number): void {
    const s = ctx.receiver.schema;
    if (!s) return;
    const v = validateValueAgainstSchema(value, s.jsonSchema);
    if (!v.ok) throw schemaRefusal(v.violations, v.errors, `${s.csm} v${s.version}`, index);
}

/**
 * The shape of a merged value, for a program that may not read: a violation in a field it sent, or a
 * field that is missing, is named as always. One in a field it did not send says only that there is one,
 * because its path and name are the stored record's.
 */
function checkMergedShape(ctx: ReceiverContext, value: unknown, patch: unknown): void {
    const s = ctx.receiver.schema;
    if (!s) return;
    const v = validateValueAgainstSchema(value, s.jsonSchema);
    if (v.ok) return;
    const sent = new Set(sentFields(patch));
    const all = v.violations ?? [];
    const told = all.filter(x => x.schema_rule === 'required' || sent.has(String(x.params?.additionalProperty ?? x.path.split('/')[1] ?? '')));
    if (told.length < all.length || !all.length) told.push({ path: '/', schema_rule: 'stored', message: 'a field of the stored record, which you did not send, does not match' });
    throw schemaRefusal(told, undefined, `${s.csm} v${s.version}`);
}

/** The names of the top-level fields a message holds. */
function sentFields(body: unknown): string[] {
    return body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
}

/** A row id from an Idempotency-Key: the same key always names the same row. */
function rowIdOf(idempotencyKey: string): string {
    return `idem-${createHash('sha256').update(idempotencyKey, 'utf8').digest('hex').slice(0, 32)}`;
}

function rowCallerOf(ctx: ReceiverContext): RowCaller {
    return { principal: ctx.principal, identity: ctx.principal, owner: ctx.owner, roles: ['receiver'], scopes: [], receiver: true };
}

/**
 * A write into a row or record space while a lead has stopped the agents' work in the organism: the
 * place stop's own answer and its details (placeStopRefusal). The record path asks it before its
 * publish, and a row dry run asks it because the write it checks would meet it in the row service.
 */
async function refuseIfPlaceStopped(deps: MemoryWriteFanout, organismId: string): Promise<void> {
    const stopped = await placeStopRefusal(deps.storage, organismId);
    if (stopped) throw new ReceiverError(stopped.status, stopped.code, stopped.message, stopped.details);
}

/** A row service refusal as the webhook's answer: its status, code, message and details (a schema's violations, a stop's time). */
function rowError(err: unknown): never {
    if (err instanceof WorkspaceRowError) throw new ReceiverError(err.statusCode, err.code, err.message, err.details);
    throw err;
}

/** Carry out one call. Every outcome, served or refused, is logged for the owner (without the body). */
export async function receive(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest): Promise<ReceiveAnswer> {
    const verb = verbOfMethod(rq.method);
    const at = new Date().toISOString();
    try {
        const out = await run(deps, ctx, rq, verb);
        if (rq.sub !== '_self') {
            logDelivery(deps.storage, ctx.ownerGhii, ctx.name, {
                at, verb: verb ?? rq.method, status: out.status, bytes: rq.bytes,
                ...(typeof out.data.key === 'string' ? { key: out.data.key } : {}),
                ...(Array.isArray(out.data.row_ids) ? { rowIds: (out.data.row_ids as string[]).slice(0, 20) } : {}),
                ...(rq.dryRun ? { dryRun: true } : {}),
            });
        }
        return out;
    } catch (err) {
        if (err instanceof ReceiverError) {
            logDelivery(deps.storage, ctx.ownerGhii, ctx.name, { at, verb: verb ?? rq.method, status: err.status, code: err.code, reason: err.message, bytes: rq.bytes, ...(rq.dryRun ? { dryRun: true } : {}) });
        }
        throw err;
    }
}

async function run(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest, verb: ReceiverVerb | null): Promise<ReceiveAnswer> {
    const r = ctx.receiver;
    if (rq.sub === '_self') {
        if (verb !== 'read') throw new ReceiverError(405, 'METHOD_NOT_ALLOWED', 'The _self address answers GET only.');
        return { status: 200, data: describeReceiver(ctx, deps.config.baseUrl ?? '') };
    }
    if (!verb) throw new ReceiverError(405, 'METHOD_NOT_ALLOWED', 'An incoming webhook takes POST, PUT, PATCH, GET and DELETE.');
    if (!r.verbs.includes(verb)) {
        throw new ReceiverError(403, 'VERB_NOT_ALLOWED', `The owner has not let this incoming webhook ${verb === 'merge' ? 'merge fields (PATCH)' : verb === 'read' ? 'read back (GET)' : verb === 'delete' ? 'delete (DELETE)' : verb}. Nothing was done.`);
    }
    const sends = verb === 'write' || verb === 'merge';
    if (sends && !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(rq.contentType)) {
        throw new ReceiverError(415, 'UNSUPPORTED_MEDIA_TYPE', 'An incoming webhook takes JSON: send Content-Type: application/json.');
    }
    if (sends && rq.bytes > r.limits.maxBytes) {
        throw new ReceiverError(413, 'TOO_LARGE', `The message is ${rq.bytes} bytes and this incoming webhook takes at most ${r.limits.maxBytes}. Nothing was written.`);
    }
    if (!takeMinuteSlot(r.uid, r.limits.perMinute)) {
        throw new ReceiverError(429, 'RATE_LIMITED', `This incoming webhook takes at most ${r.limits.perMinute} calls a minute. Try again in a minute.`, { retryAfter: 60 });
    }
    if (!rq.dryRun && sends && !takeDaySlot(r.uid, r.limits.perDay)) {
        throw new ReceiverError(429, 'DAILY_LIMIT', `This incoming webhook takes at most ${r.limits.perDay} messages a day (UTC). Try again tomorrow, or ask the owner for a higher limit.`, { retryAfter: 3600 });
    }
    if (r.target.kind === 'space') return runSpace(deps, ctx, rq, verb);
    if (r.target.kind === 'records') return runRecords(deps, ctx, rq, verb);
    return runMemory(deps, ctx, rq, verb);
}

/** The memory key this call names, or the refusal. A prefix target lists its keys on a bare GET. */
function memoryKeyOf(ctx: ReceiverContext, rq: ReceiveRequest, verb: ReceiverVerb): string | null {
    const t = ctx.receiver.target;
    if (t.kind === 'key') {
        if (rq.sub) throw new ReceiverError(404, 'NOT_FOUND', 'This incoming webhook writes one memory key: its address takes no last part.');
        return t.key;
    }
    if (t.kind !== 'prefix') return null;
    if (!rq.sub) {
        if (verb === 'read') return null;
        throw new ReceiverError(400, 'SUB_REQUIRED', `This incoming webhook writes memory keys under ${t.prefix}.: add the last part to the address, such as /olohuone.`);
    }
    if (!RECEIVER_SUB_RE.test(rq.sub)) {
        throw new ReceiverError(400, 'INVALID_SUB', 'The last part of the address is lowercase letters, digits, dashes and underscores, starting with a letter or a digit, at most 64 characters.');
    }
    return `${t.prefix}.${rq.sub}`;
}

async function runMemory(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest, verb: ReceiverVerb): Promise<ReceiveAnswer> {
    const r = ctx.receiver;
    const key = memoryKeyOf(ctx, rq, verb);
    const { storage } = deps;

    if (verb === 'read') {
        if (key === null) {
            const t = r.target as { prefix: string };
            const rows = await storage.listMemory(ctx.ownerGhii, { prefix: `${t.prefix}.` });
            return { status: 200, data: { prefix: t.prefix, keys: rows.map(x => ({ key: x.key, version: x.version, updated_at: x.updatedAt })) } };
        }
        const rec = await storage.getMemory(ctx.ownerGhii, key);
        if (!rec) throw new ReceiverError(404, 'NOT_FOUND', `Nothing is stored at ${key} yet.`);
        return { status: 200, data: { key, value: rec.value, version: rec.version, updated_at: rec.updatedAt } };
    }

    if (verb === 'delete') {
        if (rq.dryRun) return { status: 200, data: { dry_run: true, would_delete: key } };
        // The record lands under the owner's identity, so it is removed there. The receiver may reach
        // only its own key, decided above, and the removal goes to the bin like the owner's own.
        const out = await deleteMemoryRecord({ storage, config: deps.config }, {
            caller: ctx.ownerGhii, ownerName: ctx.owner, key: key!, roles: ['owner'], scopes: [],
        });
        if (!out.ok) throw new ReceiverError(out.status ?? 404, out.code, out.message);
        return { status: 200, data: { key, deleted: true, restorable_until: out.restorableUntil } };
    }

    // A new key under a prefix is counted and written by one call at a time, or parallel calls all count
    // before any of them has written and pass the number the owner allowed.
    if (r.target.kind === 'prefix' && !rq.dryRun && !(await storage.getMemory(ctx.ownerGhii, key!))) {
        return oneAtATime('receiver-new-key', `${ctx.ownerGhii}\n${r.target.prefix}`, () => writeMemory(deps, ctx, rq, verb, key!));
    }
    return writeMemory(deps, ctx, rq, verb, key!);
}

/** A write or a merge at one memory key, from the record as it is now. */
async function writeMemory(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest, verb: 'write' | 'merge', key: string): Promise<ReceiveAnswer> {
    const r = ctx.receiver;
    const { storage } = deps;
    const current = await storage.getMemory(ctx.ownerGhii, key);
    if (r.target.kind === 'prefix' && !current) {
        const existing = await storage.listMemory(ctx.ownerGhii, { prefix: `${r.target.prefix}.` });
        if (existing.length >= r.target.maxKeys) {
            throw new ReceiverError(409, 'PREFIX_FULL', `${r.target.prefix}. already holds ${existing.length} keys, the most this incoming webhook may make. Write to an existing one, or ask the owner to raise the limit. Nothing was written.`);
        }
    }
    if (rq.ifMatch !== null && (!current || current.version !== rq.ifMatch)) {
        throw new ReceiverError(409, 'VERSION_CONFLICT', `${key} is at version ${current?.version ?? 0}, not ${rq.ifMatch}. Read it again and resend. Nothing was written.`);
    }
    const value = verb === 'merge' ? mergePatch(current?.value ?? {}, rq.body) : rq.body;
    // A merge meets the stored record. A program the owner has not let read learns what it sent and
    // whether it fits, never what is stored (the verb is refused on GET in run()).
    const blind = verb === 'merge' && !r.verbs.includes('read');
    if (blind) checkMergedShape(ctx, value, rq.body); else checkShape(ctx, value);
    if (rq.dryRun) {
        return { status: 200, data: blind
            ? { dry_run: true, key, fits: true, would_merge: rq.body, fields: sentFields(rq.body) }
            : { dry_run: true, key, would_write: value } };
    }

    const out = await writeMemoryRecord(deps, {
        principal: ctx.principal, targetGaii: ctx.ownerGhii, scopes: ['memory:write'], roles: ['receiver'],
    }, {
        key, value, visibility: r.visibility, tags: ['receiver'],
        // PATCH and If-Match write on the version read, so a change made in between is never lost.
        ...(current && (verb === 'merge' || rq.ifMatch !== null) ? { expectedVersion: current.version } : {}),
        pipeline: `receiver:${ctx.owner}/${ctx.name}`, ownerScoped: true,
    });
    if (!out.ok) throw new ReceiverError(out.status, out.code, out.message);
    // Content from outside: the risk marks are written beside it, off this request (content/risk-intake.ts).
    contentRiskAfterWrite({ storage, config: deps.config }, { kind: 'memory', owner: ctx.ownerGhii, key }, { point: 'intake' });
    return { status: current ? 200 : 201, data: { key, version: out.record.version, receiver: `${ctx.owner}/${ctx.name}` } };
}

/**
 * Refuse a record id that names a record of another space: `private.x` in the space `tasks` is stored at
 * tasks.private.x, which is the record `x` of the space `tasks.private` when the workspace has one
 * (services/place/record-key.ts spaceRowAt reads it so). Any other id with a dot is one name.
 */
async function refuseAnotherSpacesRecord(deps: MemoryWriteFanout, t: { organismId: string; ws: string; space: string }, id: string): Promise<void> {
    const manifest = await readWorkspaceManifest(deps.storage, t.organismId, t.ws, deps.config.nodeId);
    const at = `${t.space}.${id}`;
    const other = ((manifest?.objectTypes ?? []) as Array<{ namespace?: unknown }>)
        .some(o => typeof o.namespace === 'string' && o.namespace.length > t.space.length && (at === o.namespace || at.startsWith(`${o.namespace}.`)));
    if (other) {
        throw new ReceiverError(400, 'INVALID_SUB', `"${id}" is the address of a record in another space of the workspace. This incoming webhook writes to ${t.space} only: use a record id that does not begin with another space's name. Nothing was written.`);
    }
}

/**
 * A record space: one message is one record, published through the workspace's own batch publish
 * (publishRecordsBatchOp), so the space's schema lock, the archive check, the publish review gate
 * and every event a publish sets off happen as for any writer, and an agent that watches the space
 * wakes on it as on any new record. The receiver writes as its owner's membership, as on a row space;
 * the record says it was written by the program (the node's stamp, pipeline `receiver:<owner>/<name>`,
 * level `machine`). A retry with the same Idempotency-Key, or a call that names the record's id in
 * the address, replaces that record instead of adding another. Reading and removing are not offered:
 * the record is the workspace's, and its members manage it there.
 */
async function runRecords(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest, verb: ReceiverVerb): Promise<ReceiveAnswer> {
    if (verb !== 'write' && verb !== 'merge') {
        throw new ReceiverError(405, 'NOT_OFFERED', 'An incoming webhook into a record space only writes records. Read and remove them in the workspace.');
    }
    // A record is published whole; a PATCH body would replace the record with its few fields.
    if (verb === 'merge') throw new ReceiverError(405, 'METHOD_NOT_ALLOWED', 'A record is written whole: use POST or PUT.');
    const t = ctx.receiver.target as { organismId: string; ws: string; space: string };
    const body = rq.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReceiverError(400, 'INVALID_INPUT', 'Send one record as a JSON object.');
    checkShape(ctx, body);
    // A program is not a person: a record space that names extensions takes its write only through
    // the app's own tool, as for every caller that is not the account holder in person
    // (services/place/fenced-space.ts). Asked on every send, because the fence may be set after the webhook.
    const fenced = await fencedSpaceRefusal({ storage: deps.storage, config: deps.config },
        { principal: ctx.principal, owner: ctx.owner, roles: ['receiver'], scopes: [] },
        t.organismId, t.ws, { subtree: `organism.${t.organismId}.w.${t.ws}.${t.space}` });
    if (fenced) throw new ReceiverError(fenced.status, fenced.code, fenced.message, 'details' in fenced ? fenced.details : undefined);
    // Nor is it a person signed in: while a lead has stopped the agents' work in the organism, the
    // publish below, which runs as the owner in person, is not reached (placeStopRefusal, the same
    // answer as on a row space; F-2bbf6fb531, decided 2026-12-13).
    await refuseIfPlaceStopped(deps, t.organismId);
    const named = rq.sub && rq.sub !== '_self' ? rq.sub : null;
    if (named) await refuseAnotherSpacesRecord(deps, t, named);
    if (rq.dryRun) return { status: 200, data: { dry_run: true, records: 1 } };
    const id = named
        ?? (rq.idempotencyKey ? `rcv-${createHash('sha256').update(`${ctx.name}\u0000${rq.idempotencyKey}`).digest('hex').slice(0, 24)}` : `rcv-${randomUUID().replace(/-/g, '').slice(0, 24)}`);
    const caller: WorkspaceOpsCaller = {
        principal: ctx.ownerGhii, ownerName: ctx.owner, ownerGhii: ctx.ownerGhii, writerGaii: ctx.ownerGhii,
        roles: ['owner'], scopes: [],
    };
    const out = await publishRecordsBatchOp({ storage: deps.storage, config: deps.config }, caller, {
        organismId: t.organismId, ws: t.ws, namespace: t.space, records: [{ id, value: body }],
        nodeStamp: { pipeline: `receiver:${ctx.owner}/${ctx.name}`, level: 'machine' },
        // The publish marks the message as content from outside, under whoever holds the record it replaces.
        fromOutside: true,
    });
    if (!out.ok) throw new ReceiverError(out.status, out.code, out.message);
    const item = out.data.results[0];
    if (item && !item.ok) {
        throw new ReceiverError(item.code === 'INVALID' ? 422 : 409, item.code ?? 'NOT_PUBLISHED', `The record was not published (${item.code ?? 'refused'}).`, item.violations ? { violations: item.violations } : undefined);
    }
    return { status: 201, data: { space: t.space, id, version: item?.version ?? null, published: out.data.published === 1, receiver: `${ctx.owner}/${ctx.name}` } };
}

async function runSpace(deps: MemoryWriteFanout, ctx: ReceiverContext, rq: ReceiveRequest, verb: ReceiverVerb): Promise<ReceiveAnswer> {
    const t = ctx.receiver.target as { organismId: string; ws: string; space: string };
    const rowDeps = { storage: deps.storage, config: deps.config };
    const caller = rowCallerOf(ctx);
    try {
        // A program reading back what it wrote is not a person: the classification check reads it as
        // the node reads an extension's caller, which is the strictest non-anonymous reader.
        const reader = readerForCaller(rowDeps, { gaii: ctx.principal, owner: ctx.owner, roles: ['receiver'], scopes: [] });
        if (verb === 'read') {
            const res = await readRows(rowDeps, caller, { organismId: t.organismId, wsId: t.ws, space: t.space, reader, limit: 200, order: 'desc' });
            const own = res.rows.filter(row => (row as { createdBy?: string }).createdBy === ctx.principal);
            const one = rq.sub ? own.filter(row => (row as { rowId?: string }).rowId === rq.sub) : own;
            if (rq.sub && !one.length) throw new ReceiverError(404, 'NOT_FOUND', 'This incoming webhook wrote no row with that id.');
            return { status: 200, data: { space: t.space, rows: one } };
        }
        if (verb === 'delete') {
            if (!rq.sub) throw new ReceiverError(400, 'SUB_REQUIRED', 'Name the row to delete: <address>/<row id>.');
            const res = await readRows(rowDeps, caller, { organismId: t.organismId, wsId: t.ws, space: t.space, reader, limit: 200, order: 'desc' });
            const mine = res.rows.some(row => (row as { rowId?: string; createdBy?: string }).rowId === rq.sub && (row as { createdBy?: string }).createdBy === ctx.principal);
            if (!mine) throw new ReceiverError(404, 'NOT_FOUND', 'This incoming webhook wrote no row with that id.');
            if (rq.dryRun) {
                // A dry run answers as the delete would: the row service refuses it during a place stop.
                await refuseIfPlaceStopped(deps, t.organismId);
                return { status: 200, data: { dry_run: true, would_delete: rq.sub } };
            }
            await deleteRow(rowDeps, caller, t.organismId, t.ws, t.space, rq.sub);
            return { status: 200, data: { row_id: rq.sub, deleted: true } };
        }
        if (verb === 'merge') throw new ReceiverError(405, 'METHOD_NOT_ALLOWED', 'A row is written whole: use POST or PUT.');

        const body = rq.body as Record<string, unknown> | null;
        const many = !!body && typeof body === 'object' && !Array.isArray(body) && Array.isArray((body as { rows?: unknown }).rows);
        const rows = many
            ? ((body as { rows: Array<Record<string, unknown>> }).rows).map(x => ({ rowId: x.row_id ?? x.rowId, occurredAt: x.occurred_at ?? x.occurredAt, body: x.body }))
            : [{ rowId: rq.sub ?? (rq.idempotencyKey ? rowIdOf(rq.idempotencyKey) : undefined), occurredAt: undefined, body: rq.body }];
        if (!rows.length || rows.length > 500) throw new ReceiverError(400, 'INVALID_INPUT', 'Send one row, or { "rows": [...] } with 1 to 500 rows.');
        rows.forEach((row, i) => checkShape(ctx, row.body, many ? i : undefined));
        if (rq.dryRun) {
            // A dry run answers as the append would: the row service refuses it during a place stop.
            await refuseIfPlaceStopped(deps, t.organismId);
            return { status: 200, data: { dry_run: true, rows: rows.length } };
        }
        const out = await appendRows(rowDeps, caller, { organismId: t.organismId, wsId: t.ws, space: t.space, rows });
        // Content from outside: each row's risk marks are written beside it, off this request.
        const byId = new Map(rows.filter(x => x.rowId !== undefined).map(x => [String(x.rowId), x]));
        out.rowIds.forEach((id, i) => {
            const row = byId.get(id) ?? (out.rowIds.length === rows.length ? rows[i] : undefined);
            if (row) contentRiskAfterWrite(rowDeps, { kind: 'row', org: t.organismId, ws: t.ws, space: out.namespace, id }, { point: 'intake', text: contentRiskTextOf(row.body) });
        });
        return { status: 201, data: { space: t.space, written: out.written, row_ids: out.rowIds, receiver: `${ctx.owner}/${ctx.name}` } };
    } catch (err) {
        if (err instanceof ReceiverError) throw err;
        return rowError(err);
    }
}
