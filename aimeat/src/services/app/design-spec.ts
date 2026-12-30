/**
 * @file src/services/app/design-spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The design spec of an app: one markdown document kept beside the app, written and
 *   read by the people who build it.
 *
 *   WHY IT EXISTS (Jouni, 2026-10-02). A developer shared the right to build an app with him, and
 *   nothing anywhere said what the app was for, how it was put together or what had been decided.
 *   The roadmap says what changed, one line per version; the audit log says which settings were
 *   touched; the source says what the code does today. None of them says what the app IS, so a
 *   second builder reads the whole source to find out, and an AI asked to change the app starts
 *   from nothing every time. The spec is that missing document, and it lives beside the app so
 *   every builder and every builder's AI finds it in the same place.
 *
 *   BESIDE THE APP, LIKE THE ROADMAP. The same storage shape as services/app/roadmap.ts: a record
 *   in a platform namespace, keyed by the app id, written with a compare-and-swap so two builders'
 *   AIs cannot overwrite each other unseen, and a stamp on the manifest so a listing can say when
 *   the spec was last written without loading the prose.
 *
 *   STALE BY APP VERSION. The record carries the app version that was live when it was written.
 *   A publish that moves the app past that version makes the spec stale, and the publish response
 *   says so (designSpecHint); writing the same text again marks it current for the new version
 *   without a new revision, so confirming a spec costs one call. It is a hint, never a refusal: a
 *   publish refused over a document is a publish worked around, and the app then ships with less
 *   care rather than more (the same reasoning as services/app/internal/spec-gate.ts).
 *
 *   WHO READS IT. The owner and everybody holding a development right (services/app-rights/dev-grant.ts,
 *   any rung). It is a builder's document: it names data keys, decisions and open questions, which
 *   are not a shop window. Opening it to readers outside the build is a later decision.
 *
 *   EARLIER REVISIONS ARE KEPT. A write replaces the whole text, so a builder who sends an old copy
 *   removes what another builder wrote since. The record is trackable: storage keeps the version
 *   each write replaces (memory_history), the newest SPEC_HISTORY_KEEP of them, and
 *   readAppDesignSpecHistory gives them back, so removed text can be found and written back. Only
 *   the rows of the spec that is there now are answered (same createdAt), never an earlier holder's
 *   or a removed spec's. The erasure deletes them with the record (record-keys.ts), and the export
 *   carries them (appDesignSpecHistoryOf).
 * @structure
 *   - AppDesignSpec / AppDesignSpecStamp / APP_DESIGN_SPEC_SPEC / APP_DESIGN_SPEC_MAX_BYTES — the record
 *   - APP_DESIGN_SPEC_TEMPLATE — the outline a first spec starts from
 *   - appDesignSpecKey / readAppDesignSpec / writeAppDesignSpec / deleteAppDesignSpec — storage
 *   - SPEC_HISTORY_KEEP / readAppDesignSpecHistory / appDesignSpecHistoryOf — earlier revisions
 *   - checkDesignSpecMarkdown / removedSpecLines — what a write accepts, and what it removes
 *   - designSpecStamp / isDesignSpecStale / designSpecHint / designSpecMeaning — what a reader is told
 * @usage
 *   const spec = await readAppDesignSpec(storage, 'alice/paja.html');
 *   const out = await writeAppDesignSpec(storage, { appId, markdown, by, principal, appVersion });
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   2026-12-20 — The record is trackable and keeps its newest SPEC_HISTORY_KEEP replaced versions;
 *     readAppDesignSpecHistory, appDesignSpecHistoryOf and removedSpecLines. writeAppDesignSpec
 *     answers the text it replaced (wish-spec-set-kirjoitus-olemassa-olevan-specin-p-lle-vaatii-expec).
 *   2026-12-13 — appDesignSpecRecordsOf: what eraseAppDesignSpecsOf deletes, for the account's data export.
 *   2026-11-28 — `scenarios` and `scenarioRun` are gone with the node's playtest (Jouni, 2026-11-28,
 *     after secaudit2026nov26); a record that still holds them is read and written without them.
 *   2026-11-27 — The record carries `scenarioRun`, the node's note of its latest scenario run,
 *     written by writeAppScenarioRun without moving the revision (services/app/scenario-run.ts).
 *   2026-11-26 — The record carries `criteria` (services/app/acceptance-criteria.ts) and `scenarios`
 *     (services/app/scenarios.ts), each written alone by writeAppSpecParts; a write of the prose keeps them.
 *   2026-11-19 — eraseAppDesignSpecsOf deletes for good, not to the bin (record-keys.ts eraseAppRecordsOfAuthor).
 *   2026-11-04 — No guard for a storage without the CAS methods: both are required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   v1.1.0 — 2026-10-27 — A spec older than the account that now holds the author name is an earlier
 *     holder's and reads as none; eraseAppDesignSpecsOf for the account erasure (secaudit2026oct26).
 *   v1.0.0 — 2026-10-02 — Initial (wish-sovelluksen-design-speksi-sovelluksen-l-helle-settings-contr).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { appKeySegment, readAuthorAppRecord, eraseAppRecordsOfAuthor, appRecordsOfAuthor, equalAppId } from '../app-record/record-keys.js';
import type { AppCriterion } from './acceptance-criteria.js';
import { trimLineEnds } from '../../utils/trim-end.js';

export const APP_DESIGN_SPEC_SPEC = 'aimeat.appdesignspec/1' as const;

/** The most bytes one spec may hold, UTF-8. Sixty-four kilobytes is twenty pages of prose. */
export const APP_DESIGN_SPEC_MAX_BYTES = 65536;

/** The platform's own namespace, so the record is not writable through the memory API. */
const NS_SPEC = 'app-design-spec';

/** Replaced versions of one spec that storage keeps; older ones are pruned after each write. */
export const SPEC_HISTORY_KEEP = 50;

export interface AppDesignSpec {
  spec: typeof APP_DESIGN_SPEC_SPEC;
  appId: string;
  /** The document. Markdown, LF line ends, at most APP_DESIGN_SPEC_MAX_BYTES. */
  markdown: string;
  /** The account that last wrote it. */
  updatedBy: string;
  /** The principal that last wrote it (GHII, GAII or GEAI): whether a person or an agent did. */
  updatedByPrincipal: string;
  updatedAt: string;
  /** The app version that was live when it was last written or confirmed. */
  version: number;
  /** This document's own counter, from 1. A write may name the revision it expects to replace. */
  revision: number;
  createdAt: string;
  /** What "correct" means for the app, one line each (services/app/acceptance-criteria.ts). */
  criteria?: AppCriterion[];
}

/** What the manifest carries, so a listing never has to load the prose. */
export interface AppDesignSpecStamp {
  at: string;
  by: string;
  version: number;
  revision: number;
  bytes: number;
}

/**
 * The outline a first spec starts from. The headings are the questions a second builder asks in
 * the order they ask them; the line under each says what goes there. English, because the spec is
 * read by every builder's AI and the builders choose the language of what they write under it.
 */
export const APP_DESIGN_SPEC_TEMPLATE = `# Design spec

## Purpose
Who this app is for, and the one job it does for them.

## Screens
Each screen or view: what it shows, and what a person can do there.

## Data
Where the app keeps its records (memory keys, workspaces and their contracts), what each record holds, and who may read and write it.

## Rules and decisions
What was decided and why. A decision written here is settled: change it here before changing the code.

## AI and agents
What the app asks a model to do, the agents it ships, and what they may touch.

## Open questions
What is not settled yet, and what is waiting on whom.

## Traps
What bit a builder of this app, so the next one does not meet it again.
`;

export const appDesignSpecKey = (appId: string) => `appdesignspec.${appKeySegment(appId)}`;

/** This app's design spec, or null when nobody has written one. Null is a real answer. */
export async function readAppDesignSpec(storage: Storage, appId: string): Promise<AppDesignSpec | null> {
  const rec = await readAuthorAppRecord(storage, NS_SPEC, appDesignSpecKey(appId), appId);
  const v = rec?.value as AppDesignSpec | undefined;
  if (!v || v.spec !== APP_DESIGN_SPEC_SPEC || !equalAppId(v.appId, appId)) return null;
  return withoutRetiredParts(v);
}

/**
 * What a write accepts: a string, line ends normalised to LF, trailing whitespace off, at least a
 * few characters, and under the byte ceiling. The refusal is the sentence the caller sees.
 */
export function checkDesignSpecMarkdown(input: unknown): { ok: true; markdown: string } | { ok: false; message: string } {
  if (typeof input !== 'string') return { ok: false, message: 'markdown is required: the whole design spec as one markdown document.' };
  const markdown = trimLineEnds(input.replace(/\r\n?/g, '\n')).trim() + '\n';
  if (markdown.trim().length < 3) return { ok: false, message: 'markdown is required: the whole design spec as one markdown document.' };
  const bytes = Buffer.byteLength(markdown, 'utf8');
  if (bytes > APP_DESIGN_SPEC_MAX_BYTES) {
    return { ok: false, message: `The design spec is ${bytes} bytes; the most it may hold is ${APP_DESIGN_SPEC_MAX_BYTES}. Shorten it, or move the long part into a workspace document and link it.` };
  }
  return { ok: true, markdown };
}

/**
 * Write the whole document. Returns the record as written, or the record that is there when the
 * caller named a revision it expected to replace and that is not the one stored.
 *
 * THE SAME TEXT AGAIN IS A CONFIRMATION: the revision stays, the version becomes the app's live
 * version, and the writer and time are recorded. That is how a builder says "still true at v13"
 * for the price of one call, which is what the publish hint asks for.
 */
export async function writeAppDesignSpec(
  storage: Storage,
  input: { appId: string; markdown: string; by: string; principal: string; appVersion: number; expectedRevision?: number },
): Promise<{ spec: AppDesignSpec; replacedRevision: number | null; replacedMarkdown: string | null; unchanged: boolean } | { conflict: AppDesignSpec }> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const existing = await readAuthorAppRecord(storage, NS_SPEC, appDesignSpecKey(input.appId), input.appId);
    const current = existing?.value as AppDesignSpec | undefined;
    const live = current && current.spec === APP_DESIGN_SPEC_SPEC ? current : null;
    if (typeof input.expectedRevision === 'number' && (live?.revision ?? 0) !== input.expectedRevision) {
      return { conflict: live ?? emptySpec(input.appId) };
    }
    const now = new Date().toISOString();
    const unchanged = !!live && live.markdown === input.markdown;
    const spec: AppDesignSpec = {
      spec: APP_DESIGN_SPEC_SPEC,
      appId: input.appId,
      markdown: input.markdown,
      updatedBy: input.by,
      updatedByPrincipal: input.principal,
      updatedAt: now,
      version: input.appVersion,
      revision: unchanged ? live.revision : (live?.revision ?? 0) + 1,
      createdAt: live?.createdAt ?? now,
      // The criteria are written on their own (writeAppSpecParts); a write of the prose keeps them.
      ...(live?.criteria ? { criteria: live.criteria } : {}),
    };
    const record = {
      key: appDesignSpecKey(input.appId), ownerGaii: NS_SPEC, value: spec,
      visibility: 'private' as const, tags: ['app-design-spec'], ttlHours: null,
      version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
      trackable: true,
    };
    const saved = existing
      ? await storage.setMemoryIfVersion(record, existing.version)
      : await storage.createMemoryIfAbsent(record);
    if (saved) {
      if (existing) await storage.pruneMemoryHistory(NS_SPEC, record.key, SPEC_HISTORY_KEEP);
      return { spec, replacedRevision: live?.revision ?? null, replacedMarkdown: live?.markdown ?? null, unchanged };
    }
  }
  throw new Error('The design spec changed repeatedly. Retry this write.');
}

/**
 * Write the acceptance criteria and nothing else: the prose and its version stay, the revision
 * moves on. Null when there is no spec yet (they live inside it), or the record that is there when
 * the caller named a revision it expected to replace and that is not the one stored.
 */
export async function writeAppSpecParts(
  storage: Storage,
  input: { appId: string; parts: { criteria?: AppCriterion[] }; by: string; principal: string; expectedRevision?: number },
): Promise<{ spec: AppDesignSpec } | { conflict: AppDesignSpec } | null> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const existing = await readAuthorAppRecord(storage, NS_SPEC, appDesignSpecKey(input.appId), input.appId);
    const current = existing?.value as AppDesignSpec | undefined;
    if (!existing || !current || current.spec !== APP_DESIGN_SPEC_SPEC) return null;
    if (typeof input.expectedRevision === 'number' && current.revision !== input.expectedRevision) return { conflict: current };
    const now = new Date().toISOString();
    const spec: AppDesignSpec = {
      ...withoutRetiredParts(current), ...input.parts, updatedBy: input.by, updatedByPrincipal: input.principal,
      updatedAt: now, revision: current.revision + 1,
    };
    const saved = await storage.setMemoryIfVersion({ ...existing, value: spec, version: existing.version + 1, updatedAt: now, trackable: true }, existing.version);
    if (saved) {
      await storage.pruneMemoryHistory(NS_SPEC, existing.key, SPEC_HISTORY_KEEP);
      return { spec };
    }
  }
  throw new Error('The design spec changed repeatedly. Retry this write.');
}

/**
 * A stored record without the two fields the node's playtest wrote from 2026-11-26 to 2026-11-28
 * (`scenarios`, `scenarioRun`): the playtest is gone (Jouni, 2026-11-28), and a record written in
 * those days still holds them. Every read and every write of the parts goes through this, so the
 * fields are never answered and the next write of the record drops them.
 */
function withoutRetiredParts(value: AppDesignSpec): AppDesignSpec {
  const kept = { ...value } as AppDesignSpec & { scenarios?: unknown; scenarioRun?: unknown };
  delete kept.scenarios;
  delete kept.scenarioRun;
  return kept;
}

/** Take the document away. Returns whether there was one. */
export async function deleteAppDesignSpec(storage: Storage, appId: string): Promise<boolean> {
  const existing = await readAuthorAppRecord(storage, NS_SPEC, appDesignSpecKey(appId), appId);
  if (!existing) return false;
  await storage.deleteMemory(NS_SPEC, appDesignSpecKey(appId));
  return true;
}

/**
 * Erase the design specs of every app `account` authored, for the account erasure: the record is keyed
 * by the app id `<name>/<filename>`, which the next holder of the name reuses (secaudit2026oct26).
 * Returns how many went.
 */
export async function eraseAppDesignSpecsOf(storage: Storage, account: string): Promise<number> {
  return eraseAppRecordsOfAuthor(storage, NS_SPEC, 'appdesignspec.', account);
}

/** The records eraseAppDesignSpecsOf deletes, read by the same rule, for the account's data export. */
export async function appDesignSpecRecordsOf(storage: Storage, account: string): Promise<MemoryRecord[]> {
  return appRecordsOfAuthor(storage, NS_SPEC, 'appdesignspec.', account);
}

/** One earlier revision of a spec, as readAppDesignSpecHistory lists it. */
export interface AppDesignSpecRevision {
  revision: number;
  version: number;
  updatedAt: string;
  updatedBy: string;
  updatedByPrincipal: string;
  bytes: number;
  markdown?: string;
}

/** The kept versions of one spec record that belong to `live` (same app, same createdAt), newest first. */
async function revisionsOf(storage: Storage, key: string, live: AppDesignSpec): Promise<AppDesignSpec[]> {
  const rows = await storage.listMemoryHistory(NS_SPEC, key, { limit: SPEC_HISTORY_KEEP + 1 });
  const seen = new Set<number>([live.revision]);
  const out: AppDesignSpec[] = [];
  for (const row of rows) {
    const v = row.value as AppDesignSpec | undefined;
    // An earlier holder's or a removed spec's rows have another createdAt: never answered.
    if (!v || v.spec !== APP_DESIGN_SPEC_SPEC || !equalAppId(v.appId, live.appId) || v.createdAt !== live.createdAt) continue;
    // A confirmation keeps the revision; the newest row of each revision stands for it.
    if (seen.has(v.revision)) continue;
    seen.add(v.revision);
    out.push(v);
  }
  return out;
}

/**
 * The earlier revisions of this app's spec, newest first, without their text; with `revision`, that
 * one revision with its text. Null when the app has no spec. The revision that is there now is the
 * spec itself (readAppDesignSpec), not part of this list.
 */
export async function readAppDesignSpecHistory(
  storage: Storage, appId: string, opts: { revision?: number } = {},
): Promise<{ current: number; kept: number; revisions: AppDesignSpecRevision[] } | null> {
  const live = await readAppDesignSpec(storage, appId);
  if (!live) return null;
  const all = await revisionsOf(storage, appDesignSpecKey(appId), live);
  const shown = typeof opts.revision === 'number' ? all.filter(v => v.revision === opts.revision) : all;
  return {
    current: live.revision,
    kept: all.length,
    revisions: shown.map(v => ({
      revision: v.revision, version: v.version, updatedAt: v.updatedAt, updatedBy: v.updatedBy,
      updatedByPrincipal: v.updatedByPrincipal, bytes: Buffer.byteLength(v.markdown, 'utf8'),
      ...(typeof opts.revision === 'number' ? { markdown: v.markdown } : {}),
    })),
  };
}

/** The kept earlier revisions of every spec `account` authored, with their text, for the data export. */
export async function appDesignSpecHistoryOf(storage: Storage, account: string): Promise<AppDesignSpec[]> {
  const out: AppDesignSpec[] = [];
  for (const rec of await appDesignSpecRecordsOf(storage, account)) {
    const live = rec.value as AppDesignSpec | undefined;
    if (!live || live.spec !== APP_DESIGN_SPEC_SPEC) continue;
    out.push(...(await revisionsOf(storage, rec.key, live)).map(withoutRetiredParts));
  }
  return out;
}

/** Lines of `previous` a write of `next` would remove, at most this many answered. */
const REMOVED_LINES_SHOWN = 20;

/**
 * The lines of the text being replaced that the new text no longer holds. A line counts as kept when
 * the new text holds its first 60 characters, so a line made longer is not reported, while a line
 * reworded at its start is: the writer then sees what reads differently.
 */
export function removedSpecLines(previous: string | null, next: string): { count: number; lines: string[] } {
  if (!previous) return { count: 0, lines: [] };
  const removed = previous.split('\n').map(l => l.trim())
    .filter(l => l.length > 0 && !next.includes(l.slice(0, 60)));
  return { count: removed.length, lines: removed.slice(0, REMOVED_LINES_SHOWN).map(l => (l.length > 200 ? `${l.slice(0, 200)}…` : l)) };
}

function emptySpec(appId: string): AppDesignSpec {
  const now = new Date().toISOString();
  return {
    spec: APP_DESIGN_SPEC_SPEC, appId, markdown: '', updatedBy: '', updatedByPrincipal: '',
    updatedAt: now, version: 0, revision: 0, createdAt: now,
  };
}

/** The manifest's copy: enough for a listing and for the publish hint, never the prose. */
export function designSpecStamp(spec: AppDesignSpec | null): AppDesignSpecStamp | undefined {
  if (!spec) return undefined;
  return {
    at: spec.updatedAt, by: spec.updatedBy, version: spec.version, revision: spec.revision,
    bytes: Buffer.byteLength(spec.markdown, 'utf8'),
  };
}

/** Was the app published past the version the spec was written or confirmed against? */
export function isDesignSpecStale(spec: { version: number } | null | undefined, appVersion: number): boolean {
  return !!spec && spec.version < appVersion;
}

/**
 * What a publish response says about the spec. Undefined when there is nothing to say: an app one
 * person builds alone, with no spec, gets no separate hint here, because next_steps says it
 * (`design_spec`, app-publish-next-steps.ts, since 2026-10-10; until then this comment claimed
 * next_steps listed it and it did not). A shared app without a spec is told once per publish, because the people who
 * lose by its absence are the other builders. A stale spec is told on every app, because the
 * question "did this change alter what the spec describes?" has to be asked of whoever published.
 */
export function designSpecHint(input: { stamp: AppDesignSpecStamp | undefined; newVersion: number; shared: boolean }): string | undefined {
  if (!input.stamp) {
    if (!input.shared) return undefined;
    return 'This app is built by more than one person and has no design spec yet. Write one with '
      + 'aimeat_app_manage { action: "spec_set", owner, filename, markdown }: what the app is for, its screens, '
      + 'where its data is stored, the decisions made and what is open. The people building it with you read it '
      + 'before they change anything; the action "spec" answers an outline to start from.';
  }
  if (!isDesignSpecStale(input.stamp, input.newVersion)) return undefined;
  return `The design spec was written against version ${input.stamp.version}; this publish made version ${input.newVersion}. `
    + 'Read it with aimeat_app_manage { action: "spec" } and, when this change altered what it describes, update it with '
    + '{ action: "spec_set" }. When it still describes the app, { action: "spec_set", confirm: true } marks it current for this version without the text.';
}

/** The sentence a reader of the spec gets with it. */
export function designSpecMeaning(spec: AppDesignSpec | null, appVersion: number): string {
  if (!spec) {
    return 'Nobody has written one yet. A write with `markdown` starts it; `template` is the outline to start from. '
      + 'Say what the app is for, its screens, where its data is stored, what was decided and what is open.';
  }
  if (isDesignSpecStale(spec, appVersion)) {
    return `Written against version ${spec.version}; the app is at version ${appVersion}. Read it, then confirm it `
      + '(spec_set with confirm: true) or update it, so the next builder reads a document that describes the app as it is.';
  }
  return `Describes the app as it is at version ${spec.version}. Read it before you change the app, and write it back `
    + 'with what changed after you publish.';
}
