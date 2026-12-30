/**
 * @file src/services/signals/stored-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers of the two records the signals engine keeps: a stream and one month of it.
 *
 *   Both are in the account's own memory, where the person and their agents write too, so a stored value
 *   can hold anything. A field of another type reads as a missing one, an amount that is no number counts
 *   as nothing, and a day, a subject or a place that is no object is left out. Fields these readers do not
 *   know stay on the record. The cost is one pass over the record, which every hit reads and writes whole.
 * @structure FORBIDDEN_KEYS · streamOf() · monthRecordOf()
 * @usage const rec = monthRecordOf(row.value, emptyMonth(streamId, month, now));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-11).
 */
import {
  emptyDay, SIGNAL_CHANNELS, SIGNAL_GEO_LEVELS,
  type SignalDayCounts, type SignalMonthRecord, type SignalPlace, type SignalStreamConfig, type SignalSubjectRoll,
} from '../../models/signal-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText, dateValue, numberValue, objectValue, oneOfValue, textValue } from '../../utils/stored-value.js';

/**
 * Keys that are not data: assigning to one reaches an object's prototype rather than adding an entry.
 * `subject` is the one map key here a stranger controls (it rides in on the public hit), so it is
 * checked against this set before it is ever used to index rec.subjects. The other dynamic keys are
 * an allowlisted event/channel, a fixed visitor class, or an aiAgent name from a closed table.
 */
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The entries of a stored map that `read` takes; one it answers undefined for is left out. */
function mapOf<T>(raw: unknown, read: (value: unknown) => T | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(objectValue(raw) ?? {})) {
    const entry = FORBIDDEN_KEYS.has(key) ? undefined : read(value);
    if (entry !== undefined) out[key] = entry;
  }
  return out;
}

const amount = (raw: unknown): number | undefined => numberValue(raw, 0);
const countsOf = (raw: unknown): Record<string, number> => mapOf(raw, amount);

/** A stored stream, or null when the value names none. A stream that does not say it is on is off. */
export function streamOf(raw: unknown): SignalStreamConfig | null {
  const s = objectValue(raw);
  const streamId = textValue(s?.streamId, INPUT_LIMITS.id);
  if (!s || !streamId) return null;
  return {
    ...s,
    streamId,
    ownerGhii: cutText(s.ownerGhii, INPUT_LIMITS.id) ?? '',
    label: cutText(s.label, INPUT_LIMITS.name) || streamId,
    channel: oneOfValue(s.channel, SIGNAL_CHANNELS) ?? 'other',
    perSubject: s.perSubject === true,
    enabled: s.enabled === true,
    group: cutText(s.group, INPUT_LIMITS.name) ?? null,
    geo: oneOfValue(s.geo, SIGNAL_GEO_LEVELS),
    createdAt: dateValue(s.createdAt) ?? '',
    updatedAt: dateValue(s.updatedAt) ?? '',
  };
}

function dayCountsOf(raw: unknown): SignalDayCounts | undefined {
  const d = objectValue(raw);
  if (!d) return undefined;
  return {
    ...emptyDay(),
    ...d,
    total: amount(d.total) ?? 0,
    events: countsOf(d.events),
    channels: countsOf(d.channels),
    classes: countsOf(d.classes),
    aiAgents: countsOf(d.aiAgents),
    ...(d.countries === undefined ? {} : { countries: countsOf(d.countries) }),
    ...(d.places === undefined ? {} : { places: countsOf(d.places) }),
  };
}

function subjectRollOf(raw: unknown): SignalSubjectRoll | undefined {
  const r = objectValue(raw);
  if (!r) return undefined;
  const { proven, ...rest } = r;
  return {
    ...rest,
    firstAt: dateValue(r.firstAt) ?? '',
    lastAt: dateValue(r.lastAt) ?? '',
    events: countsOf(r.events),
    lastRef: cutText(r.lastRef, INPUT_LIMITS.line) ?? null,
    machine: r.machine === true,
    ...(proven === true ? { proven } : {}),
  };
}

function placeOf(raw: unknown): SignalPlace | undefined {
  const p = objectValue(raw);
  const country = textValue(p?.country, INPUT_LIMITS.name);
  if (!p || !country) return undefined;
  return {
    ...p,
    country,
    region: cutText(p.region, INPUT_LIMITS.name) ?? '',
    city: cutText(p.city, INPUT_LIMITS.name) ?? null,
    lat: numberValue(p.lat, -90, 90) ?? null,
    lon: numberValue(p.lon, -180, 180) ?? null,
  };
}

/** A stored month over `empty`, the record of a month without a hit: what cannot be read stays as `empty` has it. */
export function monthRecordOf(raw: unknown, empty: SignalMonthRecord): SignalMonthRecord {
  const m = objectValue(raw);
  if (!m) return empty;
  return {
    ...empty,
    ...m,
    type: empty.type,
    spec: textValue(m.spec, INPUT_LIMITS.url) ?? empty.spec,
    streamId: empty.streamId,
    month: empty.month,
    days: mapOf(m.days, dayCountsOf),
    subjects: mapOf(m.subjects, subjectRollOf),
    subjectsTruncated: m.subjectsTruncated === true,
    ...(m.places === undefined ? {} : { places: mapOf(m.places, placeOf) }),
    ...(m.placesTruncated === undefined ? {} : { placesTruncated: m.placesTruncated === true }),
    dropped: amount(m.dropped) ?? 0,
    updatedAt: dateValue(m.updatedAt) ?? empty.updatedAt,
  };
}
