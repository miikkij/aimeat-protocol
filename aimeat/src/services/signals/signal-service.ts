/**
 * @file src/services/signals/signal-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signals engine: define what is measured, count a hit, read the report back.
 *   One implementation behind every door — the tracking image, the JSON hit, the page-serve
 *   counter and any future channel all land here, so the caps, the vocabulary check and the
 *   record shape are written once (CLAUDE.md: one capability, one implementation).
 *
 *   COUNTING IS A COMPARE-AND-SWAP, NOT A READ-THEN-WRITE. Hits arrive in parallel by nature: one
 *   send goes to two hundred people who open it in the same minute. Read-modify-write would lose
 *   whichever increments landed inside another's gap, and the loss would be invisible, which is
 *   the worst property a counter can have. The month record is swapped on its version, and a lost
 *   swap re-reads and re-applies instead of clobbering.
 *
 *   THE PUBLIC DOOR WRITES INTO AN OWNER'S NAMESPACE WITH NO AUTHENTICATION, which is unusual here
 *   and is the reason for every cap in signal-schemas.ts. What a stranger can do at worst: add
 *   counts to a stream whose id they know, up to the daily ceiling, in a record whose size is
 *   bounded and whose key count does not grow with traffic. What they cannot do: create a stream,
 *   read a report, learn who else was counted, reach another key, or make the record grow without
 *   bound. Refusals come BEFORE any write (security DNA invariant 14).
 *
 *   NO IP ADDRESS IS STORED, anywhere, ever. The request's address is used by the rate limiter and
 *   then forgotten. A per-visitor identity exists only when the SENDER minted an opaque subject
 *   token, which only the sender can map back to a person.
 *
 * @structure SignalError · createStream/listStreams/getStream/deleteStream · recordHit · readReport ·
 *   readReports (several streams of one owner in batched reads)
 * @usage await recordHit(storage, { ownerGhii, streamId, event: 'open', userAgent });
 * @version-history
 *   2026-12-24 — readReports: the reports of many streams of one owner in batched reads, for the
 *     statistics of all the owner's apps. Both readers sum through sumMonths.
 *   2026-12-22 — Security review portion 37. Every list read names the owner in the query, so another
 *     account's streams cannot hide a person's streams or months (F-c939f64d76). saveStream counts and
 *     writes in one queue per owner and on the version (F-edd83ba4f1). deleteStream removes the stream
 *     first, and a hit creates a month only while its stream exists (F-c3fb28bb88). A refused hit of a
 *     full day costs one write a minute (F-e428e3fea3, full-days.ts). A subject this node put into the
 *     address keeps its place in the record (F-80ac8a1145, subject-code.ts). A visitor who asked not to
 *     be followed counts in the total only, a mail's recipient included (C9; Jouni, 2026-12-22).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.1.1 — 2026-10-08 — withKeyLock is exported: the AI visibility counter
 *     (services/visibility/visibility-counter.ts) merges into its month record through the same
 *     per-key queue.
 *   v1.1.0 — 2026-09-18 — A stream may keep WHERE a person came from, at the precision its owner
 *     set (`geo`). The place arrives as plain fields the route read from the reverse proxy's
 *     headers; this file still never sees an address. People only: an AI fetcher's place is a data
 *     centre. readReport takes a day window as well as a month one, and answers countries and places.
 *   v1.0.0 — 2026-08-24 — Initial: the generic hit collector.
 *   v1.0.1 — 2026-08-24 — SECURITY (CodeQL js/prototype-polluting-assignment): `subject` is the one
 *     map key a stranger supplies, so a prototype key (`__proto__`) let a public hit reach
 *     Object.prototype through rec.subjects. Rejected at source and read back with Object.hasOwn.
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import {
  SIGNAL_EVENTS, SIGNAL_CHANNELS, MAX_STREAMS_PER_OWNER, MAX_SUBJECTS_PER_MONTH,
  MAX_HITS_PER_STREAM_PER_DAY, RETAIN_MONTHS, MAX_REF_LEN, STREAM_ID_RE,
  streamKey, STREAM_KEY_PREFIX, monthKey, monthKeyPrefix, monthOf, dayOf, emptyDay, emptyMonth,
  SIGNAL_GEO_LEVELS, MAX_PLACES_PER_MONTH, MAX_PLACE_NAME_LEN, UNKNOWN_COUNTRY,
  type SignalStreamConfig, type SignalMonthRecord, type SignalEvent, type SignalChannel,
  type SignalGeoLevel, type SignalGeoInput, type SignalPlace, type SignalDayCounts,
  type SignalSubjectRoll,
} from '../../models/signal-schemas.js';
import { forgetFull, markFull, noteRefused, waitingFor, written } from './full-days.js';
import { isSubjectCode, normalSubject } from './subject-code.js';
import { classifyVisitor } from './visitor-class.js';
import { logger } from '../../utils/logger.js';

export class SignalError extends Error {
  constructor(public code: string, public statusCode: number, message: string) {
    super(message);
    this.name = 'SignalError';
  }
}

const nowIso = (): string => new Date().toISOString();

/**
 * Bumped whenever any stream is created, changed or deleted.
 *
 * The page-view counter keeps a short negative cache so serving an app that nobody measures costs
 * no database read, and this is what stops that cache from outliving the owner's decision: turning
 * measurement on took effect a minute later without it, which the first page-view test caught by
 * counting zero. A version number rather than a callback, so nothing has to import backwards.
 */
let streamsVersion = 0;
export const streamsRevision = (): number => streamsVersion;

/** Bump `obj[key]` by one, treating an absent key as zero. */
function bump<K extends string>(obj: Partial<Record<K, number>>, key: K): void {
  obj[key] = (obj[key] ?? 0) + 1;
}

/**
 * Keys that are not data: assigning to one reaches an object's prototype rather than adding an entry.
 * `subject` is the one map key here a stranger controls (it rides in on the public hit), so it is
 * checked against this set before it is ever used to index rec.subjects. The other dynamic keys are
 * an allowlisted event/channel, a fixed visitor class, or an aiAgent name from a closed table.
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// ── Streams ───────────────────────────────────────────────────────────────────────────────────

export interface StreamInput {
  streamId: string;
  label?: string;
  channel?: string;
  perSubject?: boolean;
  group?: string | null;
  enabled?: boolean;
  /** One of SIGNAL_GEO_LEVELS. Absent keeps what the stream had, and a new stream starts `off`. */
  geo?: string;
}

async function readStreamRecord(
  storage: Storage, ownerGhii: string, streamId: string,
): Promise<{ cfg: SignalStreamConfig; version: number } | null> {
  const row = await storage.getMemory(ownerGhii, streamKey(streamId));
  if (!row) return null;
  return { cfg: row.value as unknown as SignalStreamConfig, version: row.version ?? 1 };
}

export async function getStream(
  storage: Storage, ownerGhii: string, streamId: string,
): Promise<SignalStreamConfig | null> {
  return (await readStreamRecord(storage, ownerGhii, streamId))?.cfg ?? null;
}

export async function listStreams(storage: Storage, ownerGhii: string): Promise<SignalStreamConfig[]> {
  const rows = await storage.listMemory(ownerGhii, { prefix: STREAM_KEY_PREFIX });
  return rows
    .map((r) => r.value as unknown as SignalStreamConfig)
    .filter((c): c is SignalStreamConfig => !!c && typeof c.streamId === 'string')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The addresses of one owner's rows under a prefix, without their values. */
async function ownKeys(storage: Storage, ownerGhii: string, prefix: string): Promise<string[]> {
  return (await storage.listMemoryMeta(ownerGhii, { prefix })).map((r) => r.key);
}

const tooManyStreams = (): SignalError => new SignalError('TOO_MANY_STREAMS', 409,
  `This account already holds ${MAX_STREAMS_PER_OWNER} signal streams. Delete one before adding another.`);

/** How often a stream write is repeated after another process changed the same stream first. */
const SAVE_ATTEMPTS = 5;

/**
 * Define or update a stream. The ceiling is checked before the write, in one queue per owner, so
 * requests that arrive together are counted one after the other. A second process has its own queue:
 * a stream created past the ceiling beside it is seen by the count after the write and removed again.
 */
export async function saveStream(
  storage: Storage, ownerGhii: string, input: StreamInput,
): Promise<SignalStreamConfig> {
  const streamId = (input.streamId ?? '').trim().toLowerCase();
  if (!STREAM_ID_RE.test(streamId)) {
    throw new SignalError('INVALID_STREAM', 400, 'stream_id must be a slug of [a-z0-9-], 2-64 characters');
  }
  const channel = (input.channel ?? 'other') as SignalChannel;
  if (!SIGNAL_CHANNELS.includes(channel)) {
    throw new SignalError('INVALID_STREAM', 400, `channel must be one of: ${SIGNAL_CHANNELS.join(', ')}`);
  }
  const label = (input.label ?? '').trim().slice(0, 200);
  const group = input.group ? String(input.group).trim().slice(0, 80) : null;
  if (input.geo !== undefined && !(SIGNAL_GEO_LEVELS as readonly string[]).includes(input.geo)) {
    throw new SignalError('INVALID_STREAM', 400, `geo must be one of: ${SIGNAL_GEO_LEVELS.join(', ')}`);
  }

  return withKeyLock(`${ownerGhii}|${STREAM_KEY_PREFIX}`, async () => {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const existing = await readStreamRecord(storage, ownerGhii, streamId);
      if (!existing && (await ownKeys(storage, ownerGhii, STREAM_KEY_PREFIX)).length >= MAX_STREAMS_PER_OWNER) {
        throw tooManyStreams();
      }

      const now = nowIso();
      const cfg: SignalStreamConfig = {
        streamId,
        ownerGhii,
        label: label || existing?.cfg.label || streamId,
        channel,
        perSubject: input.perSubject ?? existing?.cfg.perSubject ?? true,
        enabled: input.enabled ?? existing?.cfg.enabled ?? true,
        group: group ?? existing?.cfg.group ?? null,
        geo: (input.geo as SignalGeoLevel | undefined) ?? existing?.cfg.geo ?? 'off',
        createdAt: existing?.cfg.createdAt ?? now,
        updatedAt: now,
      };
      const record = {
        key: streamKey(streamId), ownerGaii: ownerGhii,
        value: cfg as unknown as Record<string, unknown>,
        visibility: 'owner', tags: ['signal-stream'], ttlHours: null,
        version: (existing?.version ?? 0) + 1, createdAt: cfg.createdAt, updatedAt: now,
      } as MemoryRecord;
      const saved = existing
        ? await storage.setMemoryIfVersion(record, existing.version)
        : await storage.createMemoryIfAbsent(record);
      if (!saved) continue; // another process changed this stream first: read it and apply again

      if (!existing && (await ownKeys(storage, ownerGhii, STREAM_KEY_PREFIX)).length > MAX_STREAMS_PER_OWNER) {
        await storage.deleteMemory(ownerGhii, record.key);
        throw tooManyStreams();
      }
      streamsVersion++;
      return cfg;
    }
    throw new SignalError('CONFLICT', 409, 'This signal stream is being changed by another request. Send the change again.');
  });
}

/**
 * Remove a stream and every month it collected. The public link stops counting immediately.
 *
 * The stream goes first: a hit creates a month record only while its stream exists (recordHit), so
 * after this step no new month can appear, and each month is removed in the queue its hits use. Months
 * whose stream is already gone are removed too, so a call that was cut short can be repeated.
 */
export async function deleteStream(
  storage: Storage, ownerGhii: string, streamId: string,
): Promise<{ deleted: boolean; monthsRemoved: number }> {
  const deleted = await storage.deleteMemory(ownerGhii, streamKey(streamId));
  streamsVersion++;
  let monthsRemoved = 0;
  for (const key of await ownKeys(storage, ownerGhii, monthKeyPrefix(streamId))) {
    const id = `${ownerGhii}|${key}`;
    if (await withKeyLock(id, () => storage.deleteMemory(ownerGhii, key))) monthsRemoved++;
    forgetFull(id);
  }
  return { deleted, monthsRemoved };
}

// ── Counting ──────────────────────────────────────────────────────────────────────────────────

export interface HitInput {
  ownerGhii: string;
  streamId: string;
  event?: string;
  channel?: string;
  /** Opaque sender-minted token. The node never learns who it stands for. */
  subject?: string | null;
  /** The keyed code this node wrote beside the subject into an address it made (subject-code.ts). */
  subjectCode?: string | null;
  /** Which link, page or item inside the stream. */
  ref?: string | null;
  userAgent?: string | null;
  /** Where the request came from, as the reverse proxy reported it. Null when the node is not told. */
  geo?: SignalGeoInput | null;
  /** The visitor asked not to be followed (utils/visit-signals.ts). The hit then counts in the day's
   *  total and nowhere else, also when it names a subject. */
  optedOut?: boolean;
}

/**
 * Give a subject of this hit its roll in the month record.
 *
 * Past MAX_SUBJECTS_PER_MONTH a new subject has no place, except one this node put into the address
 * itself: it takes the place of the roll that has been quiet longest among those without a code.
 * Subjects are text a request carries, so without this a request that makes them up could keep the
 * recipients of a real message out of the owner's report for the rest of the month.
 */
function takeSubjectPlace(rec: SignalMonthRecord, subject: string, proven: boolean, fresh: SignalSubjectRoll): void {
  if (Object.keys(rec.subjects).length >= MAX_SUBJECTS_PER_MONTH) {
    rec.subjectsTruncated = true;
    if (!proven) return;
    let quietest: string | null = null;
    for (const [token, roll] of Object.entries(rec.subjects)) {
      if (roll.proven) continue;
      if (quietest === null || roll.lastAt < rec.subjects[quietest].lastAt) quietest = token;
    }
    if (quietest === null) return;
    delete rec.subjects[quietest];
  }
  rec.subjects[subject] = proven ? { ...fresh, proven: true } : fresh;
}

/** A name from a header, made safe to be part of a map key: no separator, no control character. */
function placeName(raw: string | null | undefined): string {
  let out = '';
  for (const ch of raw ?? '') out += (ch === '|' || ch.charCodeAt(0) < 32) ? ' ' : ch;
  return out.trim().slice(0, MAX_PLACE_NAME_LEN);
}

/**
 * Count one person's place into a day, at the stream's precision.
 *
 * The country is validated to two capital letters before it is used as a key, and every place key
 * starts with it, so neither map can be handed a prototype name. A place the proxy could not tell
 * is counted under UNKNOWN_COUNTRY rather than dropped: a map that leaves out what it does not
 * know looks more complete than it is.
 */
function countPlace(
  rec: SignalMonthRecord, dayCounts: SignalDayCounts, level: SignalGeoLevel, geo: SignalGeoInput | null | undefined,
): void {
  const raw = (geo?.country ?? '').trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(raw) ? raw : UNKNOWN_COUNTRY;
  dayCounts.countries = dayCounts.countries ?? {};
  dayCounts.countries[country] = (dayCounts.countries[country] ?? 0) + 1;
  if (level === 'country' || country === UNKNOWN_COUNTRY) return;

  const region = placeName(geo?.region);
  const city = level === 'city' ? placeName(geo?.city) : '';
  if (!region && !city) return;

  const key = `${country}|${region}|${city}`;
  rec.places = rec.places ?? {};
  if (!Object.hasOwn(rec.places, key)) {
    if (Object.keys(rec.places).length >= MAX_PLACES_PER_MONTH) {
      rec.placesTruncated = true;
      return;
    }
    const coord = (n: number | null | undefined, max: number): number | null =>
      typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max ? Math.round(n * 10) / 10 : null;
    const place: SignalPlace = {
      country, region, city: city || null,
      lat: city ? coord(geo?.lat, 90) : null,
      lon: city ? coord(geo?.lon, 180) : null,
    };
    rec.places[key] = place;
  }
  dayCounts.places = dayCounts.places ?? {};
  dayCounts.places[key] = (dayCounts.places[key] ?? 0) + 1;
}

export interface HitOutcome {
  counted: boolean;
  /** Why not, when `counted` is false: `unknown-stream`, `disabled`, `daily-cap`. */
  reason?: string;
  klass?: string;
  aiAgent?: string | null;
}

/**
 * How many times a writer re-reads and re-applies after losing a swap.
 *
 * The number is for CROSS-PROCESS contention only, because same-process hits are queued by
 * `withKeyLock` below and never fight each other. It still has to be generous: a second node
 * instance counting the same campaign contends per round, and a dropped hit is invisible.
 */
const CAS_ATTEMPTS = 25;

/**
 * One writer at a time per key, within this process.
 *
 * Measured rather than assumed, and it is why this exists at all: twenty simultaneous opens against
 * a compare-and-swap alone landed SIX. Every writer reads the same version, one wins the round and
 * the other nineteen retry, so the last one in needs twenty rounds and gave up long before. A
 * campaign to two hundred people is exactly that shape. Queueing here turns the contention into a
 * line, and the swap stays as the guard for the case a queue cannot see: a second process.
 *
 * The tail is deleted when the chain drains, so this map holds only keys being written right now.
 */
const keyLocks = new Map<string, Promise<unknown>>();

export async function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve();
  // `.then(fn, fn)` rather than `.then(fn)`: a failed predecessor must not cancel the whole line.
  const run = previous.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  keyLocks.set(key, tail);
  try {
    return await run;
  } finally {
    // Clear only if nobody queued behind this one, so a line still forming is never dropped.
    if (keyLocks.get(key) === tail) keyLocks.delete(key);
  }
}

/**
 * Count one hit.
 *
 * NEVER THROWS ON A COLLECTION FAILURE. Every caller is a public door whose real job is to serve
 * the image or the redirect the visitor is waiting for; a person must not see a broken page because
 * a counter lost a race. Failures return `counted: false` and are logged.
 */
export async function recordHit(storage: Storage, input: HitInput): Promise<HitOutcome> {
  const { ownerGhii, streamId } = input;
  const now = nowIso();
  const month = monthOf(now);
  const day = dayOf(now);
  const key = monthKey(streamId, month);
  const id = `${ownerGhii}|${key}`;

  // A day already known to be full is answered without a read (full-days.ts). `write`: this hit is in
  // the waiting count, and it is the one that writes the count this minute.
  const full = noteRefused(id, day);
  if (full === 'waits') return { counted: false, reason: 'daily-cap' };
  let waitsAlready = full === 'write';

  // Refuse before writing: does this stream exist, and is it on?
  const stream = await getStream(storage, ownerGhii, streamId);
  if (!stream || !stream.enabled) {
    forgetFull(id);
    return { counted: false, reason: stream ? 'disabled' : 'unknown-stream' };
  }

  const event = (SIGNAL_EVENTS as readonly string[]).includes(input.event ?? '')
    ? (input.event as SignalEvent) : 'view';
  const channel = (SIGNAL_CHANNELS as readonly string[]).includes(input.channel ?? '')
    ? (input.channel as SignalChannel) : stream.channel;
  const rawSubject = stream.perSubject && input.subject ? normalSubject(String(input.subject)) : null;
  // A stranger picks this value and it becomes a map key below, so a prototype key would let them
  // reach Object.prototype through rec.subjects. Reject it: the hit still counts in the totals, it
  // simply is not tracked under that subject.
  const subject = rawSubject && !FORBIDDEN_KEYS.has(rawSubject) ? rawSubject : null;
  const ref = input.ref ? String(input.ref).trim().slice(0, MAX_REF_LEN) : null;
  const proven = !!subject && !!input.subjectCode
    && await isSubjectCode(ownerGhii, streamId, subject, input.subjectCode);
  const visitor = classifyVisitor(input.userAgent);
  // The visitor asked not to be followed: the total only, as the AI visibility counter does. The
  // image and the links of a mail name their recipient, and that recipient's request is no exception.
  const totalOnly = !!input.optedOut;

  return withKeyLock(id, async () => {
    if (!waitsAlready) {
      // The hits queued behind the one that found the day full need no read of the record either.
      const now2 = noteRefused(id, day);
      if (now2 === 'waits') return { counted: false, reason: 'daily-cap' };
      waitsAlready = now2 === 'write';
    }
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const row = await storage.getMemory(ownerGhii, key);
      const version = row?.version ?? 0;
      // A new month is written only while the stream exists, read again here in the queue: without it
      // a hit that read the stream before its deletion would leave a record behind that nothing lists.
      if (!row && !(await getStream(storage, ownerGhii, streamId))) return { counted: false, reason: 'unknown-stream' };
      const rec: SignalMonthRecord = row
        ? (row.value as unknown as SignalMonthRecord)
        : emptyMonth(streamId, month, now);

      const dayCounts = rec.days[day] ?? emptyDay();
      if (dayCounts.total >= MAX_HITS_PER_STREAM_PER_DAY) {
        // The ceiling is reached: record that it happened, count nothing more. A suppressed flood
        // has to be visible in the record, or a quiet day and a blocked day look identical.
        const waiting = waitingFor(id);
        rec.dropped = (rec.dropped ?? 0) + waiting + (waitsAlready ? 0 : 1);
        rec.updatedAt = now;
        rec.days[day] = dayCounts;
        if (await writeMonth(storage, ownerGhii, key, rec, version, row?.createdAt ?? now)) {
          written(id, waiting);
          markFull(id, day);
          return { counted: false, reason: 'daily-cap' };
        }
        continue;
      }
      if (waitsAlready) {
        // The record says the day has room after all: this hit is counted, and leaves the waiting sum.
        written(id, 1);
        waitsAlready = false;
      }
      const waiting = waitingFor(id);
      if (waiting) rec.dropped = (rec.dropped ?? 0) + waiting;

      dayCounts.total += 1;
      if (totalOnly) {
        rec.days[day] = dayCounts;
        rec.updatedAt = now;
        if (await writeMonth(storage, ownerGhii, key, rec, version, row?.createdAt ?? now)) {
          if (version === 0) await afterNewMonth(storage, ownerGhii, streamId, month);
          if (waiting) forgetFull(id);
          return { counted: true };
        }
        continue;
      }
      bump(dayCounts.events, event);
      bump(dayCounts.channels, channel);
      bump(dayCounts.classes, visitor.klass);
      if (visitor.aiAgent) {
        const agentKey = visitor.aiKind === 'assistant' ? `${visitor.aiAgent}:asked` : visitor.aiAgent;
        dayCounts.aiAgents[agentKey] = (dayCounts.aiAgents[agentKey] ?? 0) + 1;
      }
      const geoLevel = stream.geo ?? 'off';
      // `input.geo` is null on a node that is not told where requests come from. Counting those
      // as "unknown place" would paint every visit grey on a map that can never fill in.
      if (geoLevel !== 'off' && visitor.klass === 'human' && input.geo) countPlace(rec, dayCounts, geoLevel, input.geo);
      rec.days[day] = dayCounts;

      if (subject) {
        // Own-property read only: an inherited name (`toString` and the like) must never masquerade
        // as an existing subject and hand back a builtin off the prototype chain.
        const known = Object.hasOwn(rec.subjects, subject) ? rec.subjects[subject] : undefined;
        if (known) {
          known.lastAt = now;
          bump(known.events, event);
          if (ref) known.lastRef = ref;
          if (visitor.klass !== 'human') known.machine = true;
          if (proven) known.proven = true;
        } else {
          takeSubjectPlace(rec, subject, proven, {
            firstAt: now, lastAt: now, events: { [event]: 1 }, lastRef: ref,
            machine: visitor.klass !== 'human',
          });
        }
      }
      rec.updatedAt = now;

      if (await writeMonth(storage, ownerGhii, key, rec, version, row?.createdAt ?? now)) {
        if (version === 0) await afterNewMonth(storage, ownerGhii, streamId, month);
        if (waiting) forgetFull(id);
        return { counted: true, klass: visitor.klass, aiAgent: visitor.aiAgent };
      }
      // Lost the swap: another process counted between the read and the write. Read and re-apply.
    }
    logger.warn('signals: gave up counting a hit after repeated write conflicts', { streamId });
    return { counted: false, reason: 'conflict' };
  });
}

/** One swap attempt. True when this writer won. */
async function writeMonth(
  storage: Storage, ownerGhii: string, key: string, rec: SignalMonthRecord,
  version: number, createdAt: string,
): Promise<boolean> {
  const record = {
    key, ownerGaii: ownerGhii, value: rec as unknown as Record<string, unknown>,
    visibility: 'owner' as const, tags: ['signal-hits'], ttlHours: null,
    version: version + 1, createdAt, updatedAt: rec.updatedAt,
  } as MemoryRecord;
  try {
    if (version === 0) return !!(await storage.createMemoryIfAbsent(record));
    return !!(await storage.setMemoryIfVersion(record, version));
  } catch (e) {
    logger.warn('signals: month record write failed', { key, error: String(e) });
    return false;
  }
}

/**
 * After a new month record: drop the months past the window, and look at the stream once more. In a
 * second process a deletion can finish between the check before the write and the write itself; the
 * month is then removed again, so nothing the owner deleted stays stored.
 */
async function afterNewMonth(
  storage: Storage, ownerGhii: string, streamId: string, month: string,
): Promise<void> {
  if (!(await getStream(storage, ownerGhii, streamId))) {
    await storage.deleteMemory(ownerGhii, monthKey(streamId, month));
    return;
  }
  await pruneOldMonths(storage, ownerGhii, streamId, month);
}

/**
 * Drop month records past the retention window. Runs only when a NEW month record was created,
 * which is once per stream per month — cheap, self-cleaning, and no scheduled job to forget.
 */
async function pruneOldMonths(
  storage: Storage, ownerGhii: string, streamId: string, currentMonth: string,
): Promise<void> {
  try {
    const months = (await ownKeys(storage, ownerGhii, monthKeyPrefix(streamId)))
      .map((k) => k.slice(monthKeyPrefix(streamId).length))
      .filter((m) => m < currentMonth)
      .sort()
      .reverse();
    for (const stale of months.slice(RETAIN_MONTHS - 1)) {
      await storage.deleteMemory(ownerGhii, monthKey(streamId, stale));
    }
  } catch (e) {
    logger.warn('signals: pruning old months failed', { streamId, error: String(e) });
  }
}

// ── Reading it back ───────────────────────────────────────────────────────────────────────────

export interface ReportOptions {
  /** `YYYY-MM` bounds, inclusive. Defaults to the current month only. */
  from?: string;
  to?: string;
  /** `YYYY-MM-DD` bounds, inclusive. When given they win over the month bounds, and the months
   *  that hold those days are read. For a trailing window ("the last 30 days"). */
  fromDay?: string;
  toDay?: string;
  /** Include the per-subject roll-up. Off by default: a report is usually read as totals. */
  includeSubjects?: boolean;
  /** Count the people whose place this names a second time, apart: `markedPeople` in the totals and
   *  in each day. They stay in the class `human` as well. */
  markPlace?: (place: SignalPlace) => boolean;
}

export interface SignalReport {
  streamId: string;
  label: string;
  months: string[];
  totals: {
    hits: number;
    events: Record<string, number>;
    channels: Record<string, number>;
    classes: Record<string, number>;
    aiAgents: Record<string, number>;
    /** People by country, and by finer place (keys into `places`). Empty when `geo` is `off`. */
    countries: Record<string, number>;
    places: Record<string, number>;
    dropped: number;
    /** Only when the caller gave `markPlace`. */
    markedPeople?: number;
  };
  /** The precision this stream keeps a place at NOW. Earlier days may hold less. */
  geo: SignalGeoLevel;
  /** The regions and cities `totals.places` refers to. */
  places: Record<string, SignalPlace>;
  placesTruncated: boolean;
  days: Record<string, { total: number; events: Record<string, number>; classes: Record<string, number>; markedPeople?: number }>;
  subjects?: Record<string, { firstAt: string; lastAt: string; events: Record<string, number>; lastRef: string | null; machine: boolean }>;
  subjectsTruncated: boolean;
  /**
   * What each number is worth, carried WITH the numbers rather than left to whoever renders them.
   * An open count that travels without this line gets read as "people who read it", which it is
   * not, and the person who repeats it to their own customer is the one who pays for the gap.
   */
  reading: { opens: string; clicks: string; ai: string; geo: string };
}

interface ReportWindow { from: string; to: string; fromDay: string | null; toDay: string | null }

/** The months to read, and the days inside them when the caller named days. */
function reportWindow(opts: ReportOptions): ReportWindow {
  const thisMonth = monthOf(nowIso());
  const isDay = (d?: string): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const fromDay = isDay(opts.fromDay) ? opts.fromDay : null;
  const toDay = isDay(opts.toDay) ? opts.toDay : null;
  const from = fromDay ? monthOf(fromDay) : (opts.from && /^\d{4}-\d{2}$/.test(opts.from) ? opts.from : thisMonth);
  const to = toDay ? monthOf(toDay) : (opts.to && /^\d{4}-\d{2}$/.test(opts.to) ? opts.to : thisMonth);
  return { from, to, fromDay, toDay };
}

export async function readReport(
  storage: Storage, ownerGhii: string, streamId: string, opts: ReportOptions = {},
): Promise<SignalReport> {
  const stream = await getStream(storage, ownerGhii, streamId);
  if (!stream) throw new SignalError('NOT_FOUND', 404, 'No such signal stream');

  // The months of this owner's stream by their keys, then only the asked ones with their values.
  const window = reportWindow(opts);
  const prefix = monthKeyPrefix(streamId);
  const inRange = (await ownKeys(storage, ownerGhii, prefix))
    .filter((k) => k.slice(prefix.length) >= window.from && k.slice(prefix.length) <= window.to);
  const rows = await Promise.all(inRange.map((k) => storage.getMemory(ownerGhii, k)));
  return sumMonths(ownerGhii, stream, rows, window, opts);
}

/** How many streams' months readReports holds in memory at one time. */
const REPORT_BATCH = 25;

/**
 * The report of each of several streams of one owner, over the same window, by stream id. The month
 * keys follow from the window, so a batch of streams is one read; a month nobody visited has no
 * record and adds nothing. The months are summed exactly as readReport sums them.
 */
export async function readReports(
  storage: Storage, ownerGhii: string, streams: SignalStreamConfig[], opts: ReportOptions = {},
): Promise<Map<string, SignalReport>> {
  const window = reportWindow(opts);
  const months: string[] = [];
  for (let m = window.from; m <= window.to && months.length < RETAIN_MONTHS; m = nextMonth(m)) months.push(m);
  const out = new Map<string, SignalReport>();
  for (let i = 0; i < streams.length; i += REPORT_BATCH) {
    const batch = streams.slice(i, i + REPORT_BATCH);
    const rows = await storage.getMemoryByKeys(ownerGhii, batch.flatMap((s) => months.map((m) => monthKey(s.streamId, m))));
    const byKey = new Map(rows.map((r) => [r.key, r]));
    for (const stream of batch) {
      const own = months.map((m) => byKey.get(monthKey(stream.streamId, m)) ?? null);
      out.set(stream.streamId, sumMonths(ownerGhii, stream, own, window, opts));
    }
  }
  return out;
}

/** The month after `YYYY-MM`. */
function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return monthOf(new Date(Date.UTC(y, m, 1)).toISOString());
}

/** The month records of one stream, summed over the window. */
function sumMonths(
  ownerGhii: string, stream: SignalStreamConfig, rows: Array<MemoryRecord | null>,
  { fromDay, toDay }: ReportWindow, { includeSubjects, markPlace }: ReportOptions,
): SignalReport {
  const streamId = stream.streamId;
  const prefix = monthKeyPrefix(streamId);
  const records = rows
    .map((r) => r?.value as unknown as SignalMonthRecord | undefined)
    .filter((m): m is SignalMonthRecord => !!m && typeof m.month === 'string')
    .sort((a, b) => a.month.localeCompare(b.month));

  const totals: SignalReport['totals'] = {
    hits: 0, events: {}, channels: {}, classes: {}, aiAgents: {}, countries: {}, places: {}, dropped: 0,
  };
  const days: SignalReport['days'] = {};
  const places: SignalReport['places'] = {};
  let placesTruncated = false;
  const subjects: NonNullable<SignalReport['subjects']> = {};
  let truncated = false;

  const add = (into: Record<string, number>, from2: Record<string, number | undefined>): void => {
    for (const [k, v] of Object.entries(from2)) into[k] = (into[k] ?? 0) + (v ?? 0);
  };

  for (const rec of records) {
    // The refusals of the last minute of a full day wait in memory before one write (full-days.ts).
    totals.dropped += (rec.dropped ?? 0) + waitingFor(`${ownerGhii}|${prefix}${rec.month}`);
    truncated = truncated || !!rec.subjectsTruncated;
    placesTruncated = placesTruncated || !!rec.placesTruncated;
    for (const [day, counts] of Object.entries(rec.days ?? {})) {
      if ((fromDay && day < fromDay) || (toDay && day > toDay)) continue;
      totals.hits += counts.total;
      add(totals.events, counts.events);
      add(totals.channels, counts.channels);
      add(totals.classes, counts.classes);
      add(totals.aiAgents, counts.aiAgents ?? {});
      add(totals.countries, counts.countries ?? {});
      add(totals.places, counts.places ?? {});
      // Only the places this window actually counted: the month's table may hold more.
      let marked = 0;
      for (const [key, n] of Object.entries(counts.places ?? {})) {
        const place = rec.places && Object.hasOwn(rec.places, key) ? rec.places[key] : undefined;
        if (!place) continue;
        places[key] = place;
        if (markPlace?.(place)) marked += n;
      }
      days[day] = {
        total: counts.total,
        events: { ...counts.events } as Record<string, number>,
        classes: { ...counts.classes } as Record<string, number>,
        ...(markPlace ? { markedPeople: marked } : {}),
      };
      if (markPlace) totals.markedPeople = (totals.markedPeople ?? 0) + marked;
    }
    if (includeSubjects) {
      for (const [token, roll] of Object.entries(rec.subjects ?? {})) {
        const prev = subjects[token];
        subjects[token] = prev
          ? {
            firstAt: prev.firstAt < roll.firstAt ? prev.firstAt : roll.firstAt,
            lastAt: prev.lastAt > roll.lastAt ? prev.lastAt : roll.lastAt,
            events: (() => { const e = { ...prev.events }; add(e, roll.events); return e; })(),
            lastRef: roll.lastRef ?? prev.lastRef,
            machine: prev.machine || roll.machine,
          }
          : {
            firstAt: roll.firstAt, lastAt: roll.lastAt,
            events: { ...roll.events } as Record<string, number>,
            lastRef: roll.lastRef, machine: roll.machine,
          };
      }
    }
  }

  return {
    streamId, label: stream.label,
    months: records.map((r) => r.month),
    totals, days,
    geo: stream.geo ?? 'off',
    places, placesTruncated,
    subjects: includeSubjects ? subjects : undefined,
    subjectsTruncated: truncated,
    reading: {
      opens: 'An estimate. Mail apps fetch images on the reader\'s behalf (Apple Mail always, and it cannot be told apart from a person), so treat opens as a minimum with machine noise in it. A reader whose browser or mail app asks not to be followed is in the total only, never in opens.',
      clicks: 'An act. Somebody chose the link, and known scanners are counted as machines instead.',
      ai: 'Named AI fetchers, split by why they came: a name ending in :asked means a person asked an AI something and it fetched this to answer.',
      geo: 'People only, and where their network is, which is not always where they are: a VPN or a mobile carrier moves a person to another city or country. ZZ is a visit whose place could not be told. No address is kept.',
    },
  };
}
