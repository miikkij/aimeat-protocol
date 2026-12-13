/**
 * @file src/services/visibility/visibility-settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's visibility settings, one record (`signals.visibility.settings`): whether
 *   the place counts at all (layer A), and the analytics tags the owner already uses that the place
 *   adds to its pages (layer B: a Microsoft Clarity project id, a Google Analytics 4 measurement id).
 *
 *   READ ON EVERY PAGE SERVE, SO IT IS CACHED. A change made on this process is seen at once; one
 *   made on another process within SETTINGS_TTL_MS.
 *
 *   THE IDS ARE CHECKED AGAINST THEIR SHAPE before they are stored, because they are written into
 *   every page the owner serves as part of a script. Only letters and digits reach the page.
 * @structure CLARITY_ID_RE · GA4_ID_RE · getVisibilitySettings · setVisibilitySettings ·
 *   cachedVisibilitySettings · refreshTagsInUse · tagsInUseOnNode · VisibilitySettingsError ·
 *   resetVisibilitySettingsCache (tests)
 * @usage const s = await cachedVisibilitySettings(storage, ownerGhii); if (s.enabled) …
 * @version-history
 *   2026-12-13 — A settings write no longer starts a node-wide scan of every owner's settings each
 *     time. A service the write turns on counts as in use at once; a removal asks for one scan at most
 *     every second, and every caller shares the scan in progress (finding F-b36ee8255d). The privacy
 *     page still drops its paragraph within a few seconds of the last removal (e2e-ai-visibility 18d).
 *   2026-11-04 — listMemoryKeysByPrefix called without optional chaining: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   v1.1.1 — 2026-10-19 — setVisibilitySettings changes the record on its version (updateRecord)
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.1.0 — 2026-10-11 — tagsInUseOnNode: which analytics services any account holder uses, so the
 *     privacy page shows its paragraph about them only when one does.
 *   v1.0.0 — 2026-10-08 — Moved out of visibility-counter.ts, with the tag ids of layer B.
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord } from '../record-cas.js';
import { VISIBILITY_SETTINGS_KEY, type VisibilitySettings } from '../../models/visibility-schemas.js';
import { logger } from '../../utils/logger.js';

/** How long settings are trusted from memory. */
const SETTINGS_TTL_MS = 60_000;

/** A Clarity project id: ten or so lower-case letters and digits (`k7x2m9qp1a`). */
export const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/;
/** A GA4 measurement id: `G-` and letters and digits (`G-ABC123XYZ9`). */
export const GA4_ID_RE = /^G-[A-Z0-9]{4,20}$/;
/** A company's address label, as the company service makes them. */
const COMPANY_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export class VisibilitySettingsError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'VisibilitySettingsError';
  }
}

interface Cached { settings: VisibilitySettings; until: number }
const cache = new Map<string, Cached>();

const nowIso = (): string => new Date().toISOString();

function normalize(value: Partial<VisibilitySettings> | undefined): VisibilitySettings {
  return {
    enabled: value?.enabled !== false,
    clarityProjectId: typeof value?.clarityProjectId === 'string' && CLARITY_ID_RE.test(value.clarityProjectId) ? value.clarityProjectId : null,
    ga4MeasurementId: typeof value?.ga4MeasurementId === 'string' && GA4_ID_RE.test(value.ga4MeasurementId) ? value.ga4MeasurementId : null,
    // Off unless the stored value is exactly true: the test spends the owner's AI balance.
    answerTest: value?.answerTest === true,
    answerTestCompany: typeof value?.answerTestCompany === 'string' && COMPANY_SLUG_RE.test(value.answerTestCompany) ? value.answerTestCompany : null,
    updatedAt: value?.updatedAt ?? '',
  };
}

/** The owner's settings, read from storage. Absent means on, with no tags. */
export async function getVisibilitySettings(storage: Storage, ownerGhii: string): Promise<VisibilitySettings> {
  const row = await storage.getMemory(ownerGhii, VISIBILITY_SETTINGS_KEY);
  return normalize(row?.value as Partial<VisibilitySettings> | undefined);
}

export interface VisibilitySettingsInput {
  enabled?: boolean;
  /** A string sets the id, null removes it, absent keeps it. */
  clarityProjectId?: string | null;
  ga4MeasurementId?: string | null;
  /** The monthly answer test on or off. */
  answerTest?: boolean;
  /** The company the answer test asks about (its address label); null goes back to the first company with public facts. */
  answerTestCompany?: string | null;
}

/**
 * Change the owner's settings. Only the fields given change. An id of the wrong shape is refused
 * before anything is written.
 */
export async function setVisibilitySettings(
  storage: Storage, ownerGhii: string, input: VisibilitySettingsInput,
): Promise<VisibilitySettings> {
  const clarity = typeof input.clarityProjectId === 'string' ? input.clarityProjectId.trim().toLowerCase() : input.clarityProjectId;
  const ga4 = typeof input.ga4MeasurementId === 'string' ? input.ga4MeasurementId.trim().toUpperCase() : input.ga4MeasurementId;
  if (typeof clarity === 'string' && clarity !== '' && !CLARITY_ID_RE.test(clarity)) {
    throw new VisibilitySettingsError('INVALID_INPUT', 'clarity_project_id is the project id from Clarity\'s Settings > Overview: 6 to 20 letters and digits.');
  }
  if (typeof ga4 === 'string' && ga4 !== '' && !GA4_ID_RE.test(ga4)) {
    throw new VisibilitySettingsError('INVALID_INPUT', 'ga4_measurement_id is the Measurement ID of a GA4 web data stream, such as G-ABC123XYZ9.');
  }
  const company = typeof input.answerTestCompany === 'string' ? input.answerTestCompany.trim().toLowerCase() : input.answerTestCompany;
  if (typeof company === 'string' && company !== '' && !COMPANY_SLUG_RE.test(company)) {
    throw new VisibilitySettingsError('INVALID_INPUT', 'answer_test_company is the address label of one of your companies, such as harbour-salon.');
  }
  // Changed on the record's version (updateRecord): a change the web page or an agent tool wrote
  // meanwhile is read again and kept.
  const settings = await updateRecord(storage, ownerGhii, VISIBILITY_SETTINGS_KEY,
    (v) => normalize(v as Partial<VisibilitySettings> | undefined),
    (existing): VisibilitySettings => ({
      enabled: input.enabled ?? existing.enabled,
      clarityProjectId: clarity === undefined ? existing.clarityProjectId : (clarity || null),
      ga4MeasurementId: ga4 === undefined ? existing.ga4MeasurementId : (ga4 || null),
      answerTest: input.answerTest ?? existing.answerTest,
      answerTestCompany: company === undefined ? existing.answerTestCompany : (company || null),
      updatedAt: nowIso(),
    }),
    { tag: 'signal-visibility', visibility: 'owner' });
  cache.set(ownerGhii, { settings, until: Date.now() + SETTINGS_TTL_MS });
  // The privacy page says whether any account holder uses analytics tags. A service this write turns
  // on shows there at once, from the written settings; a removal is read by one node-wide scan at most
  // every TAGS_REFRESH_MIN_MS, however many writes ask (finding F-b36ee8255d).
  noteTagsWritten(storage, settings, clarity === null || clarity === '' || ga4 === null || ga4 === '');
  return settings;
}

// ── Whether any account holder on this node uses analytics tags ───────────────────────────────

/** Which analytics services at least one account holder has added to their pages. */
export interface TagsInUse { clarity: boolean; ga4: boolean }

const TAGS_IN_USE_TTL_MS = 10 * 60_000;
/** The shortest time between two node-wide scans a settings write asks for. */
const TAGS_REFRESH_MIN_MS = 1_000;
let tagsInUse: TagsInUse = { clarity: false, ga4: false };
let tagsInUseAt = 0;
let tagsInUseStorage: Storage | null = null;
/** The one scan in progress, which every caller in the meantime shares. */
// process-local: each process runs its own scans; a second process scans on its own, at most one at a time.
let tagsScan: Promise<TagsInUse> | null = null;
/** The one scan a settings write asked for, waiting for TAGS_REFRESH_MIN_MS since the last answer. */
// process-local: a removal written on another process is read here at the next TTL scan, within TAGS_IN_USE_TTL_MS.
let tagsScanTimer: NodeJS.Timeout | null = null;

async function scanTagsInUse(storage: Storage): Promise<TagsInUse> {
  try {
    const found: TagsInUse = { clarity: false, ga4: false };
    for (const { ownerGaii, key } of await storage.listMemoryKeysByPrefix(VISIBILITY_SETTINGS_KEY)) {
      if (key !== VISIBILITY_SETTINGS_KEY) continue;
      const s = await getVisibilitySettings(storage, ownerGaii);
      if (s.clarityProjectId) found.clarity = true;
      if (s.ga4MeasurementId) found.ga4 = true;
      if (found.clarity && found.ga4) break;
    }
    tagsInUse = found;
    tagsInUseAt = Date.now();
  } catch (e) {
    logger.warn('visibility: could not read which analytics tags are in use', { error: String(e) });
  }
  return tagsInUse;
}

/** The scan in progress, or a new one. One at a time on this process. */
function sharedTagsScan(storage: Storage): Promise<TagsInUse> {
  tagsInUseStorage = storage;
  if (!tagsScan) {
    tagsScan =scanTagsInUse(storage).finally(() => { tagsScan = null; });
  }
  return tagsScan;
}

/**
 * Read every owner's settings record and note which services are in use. One key listing and one
 * read per owner who changed a visibility setting; called at start and when the answer is older than
 * TAGS_IN_USE_TTL_MS. The answer is from a scan that started after this call: a scan already in
 * progress is waited for, and the next one is shared by every caller that waited. Never throws.
 */
export async function refreshTagsInUse(storage: Storage): Promise<TagsInUse> {
  if (tagsScan) await tagsScan;
  return sharedTagsScan(storage);
}

/**
 * After a settings write: a service the written settings use is in use from now on, and when the
 * write removed an id, one scan reads whether any other owner still uses it. That scan waits until
 * TAGS_REFRESH_MIN_MS has passed since the last one, and every write meanwhile shares it, so a run
 * of settings writes costs one node-wide scan (finding F-b36ee8255d).
 */
function noteTagsWritten(storage: Storage, settings: VisibilitySettings, removed: boolean): void {
  tagsInUseStorage = storage;
  tagsInUse = {
    clarity: tagsInUse.clarity || !!settings.clarityProjectId,
    ga4: tagsInUse.ga4 || !!settings.ga4MeasurementId,
  };
  if (removed) scheduleTagsScan(storage);
}

/** One scan, TAGS_REFRESH_MIN_MS after the last answer was read; a scan already waiting covers this call. */
function scheduleTagsScan(storage: Storage): void {
  if (tagsScanTimer) return;
  const wait = Math.max(0, tagsInUseAt + TAGS_REFRESH_MIN_MS - Date.now());
  tagsScanTimer = setTimeout(() => {
    tagsScanTimer = null;
    // A scan in progress may have read the written record before the write: one more after it.
    if (tagsScan) void tagsScan.then(() => scheduleTagsScan(storage));
    else void sharedTagsScan(storage);
  }, wait);
  tagsScanTimer.unref?.();
}

/**
 * Which analytics services account holders use on this node, as last read. Synchronous, for a page
 * that is rendered without waiting (the privacy page); an old answer starts a fresh read.
 */
export function tagsInUseOnNode(): TagsInUse {
  if (tagsInUseStorage && Date.now() - tagsInUseAt > TAGS_IN_USE_TTL_MS) {
    tagsInUseAt = Date.now();
    void sharedTagsScan(tagsInUseStorage);
  }
  return tagsInUse;
}

/** The owner's settings from memory when fresh, from storage otherwise. For the serve paths. */
export async function cachedVisibilitySettings(storage: Storage, ownerGhii: string): Promise<VisibilitySettings> {
  const hit = cache.get(ownerGhii);
  if (hit && hit.until > Date.now()) return hit.settings;
  const settings = await getVisibilitySettings(storage, ownerGhii);
  if (cache.size > 10_000) cache.clear();
  cache.set(ownerGhii, { settings, until: Date.now() + SETTINGS_TTL_MS });
  return settings;
}

/** Test seam. */
export function resetVisibilitySettingsCache(): void {
  cache.clear();
  tagsInUse = { clarity: false, ga4: false };
  tagsInUseAt = 0;
  tagsInUseStorage = null;
  if (tagsScanTimer) clearTimeout(tagsScanTimer);
  tagsScanTimer = null;
  tagsScan = null;
}
