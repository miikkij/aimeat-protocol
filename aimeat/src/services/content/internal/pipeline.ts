/**
 * @file src/services/content/internal/pipeline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content class pipeline for one item (wish-sis-ll-n-purku-luokittelu-ja-owl):
 *   read what the item says about itself (technical.ts, no model), then the stages that call a
 *   model (ai-stages.ts) when the owner turned them on, and keep the result as the item's facts
 *   (facts-store.ts). Every surface runs THIS: the arrival hook (intake.ts), a scan over many items
 *   (scan.ts), POST /v1/content/inspect and the MCP tool, so an item reads the same whoever asked.
 *
 *   WHO MAY ASK ABOUT WHICH ITEM. The rule GET /v1/storage/{key} has: an item in the caller's own
 *   namespace, and for the account holder also an item of one of their own agents (the owner sees
 *   everything their agents hold; never the other way round). Anything else answers NOT_FOUND, the
 *   same answer as an item that does not exist. The classification reader then decides whether the
 *   caller may see the item at all, and separately whether a model may read it (useForAi): refused,
 *   the technical facts are kept and every model stage is skipped with the reason.
 *
 *   NOTHING IS READ TWICE. Facts read from the same bytes (the same hash) are reused; a stage that
 *   already ran is not run again unless `force` says so. A changed item (another hash) is read
 *   afresh, which is how stale facts are replaced.
 *
 *   SIZE. A file over MAX_READ_BYTES is not loaded: its facts are what the stored record says (size,
 *   type, provenance record), with the reason. Loading a whole large file is what ends the process
 *   on postgres-kysely today (incident a-large-stored-file-ends-the-node-process, 2026-10).
 *
 *   OTHERS WRITE MEANWHILE. An inspection takes seconds to minutes. What it stores is merged with what
 *   is stored then (facts-merge.ts): a correction, a hold or an acceptance made meanwhile stays. When
 *   the item is gone by then, nothing of it is kept.
 * @structure ContentError · InspectOptions · InspectResult · inspectSource · stagesToRun ·
 *   memoryValueText · isTextValue · loadItem
 * @usage const out = await inspectSource(deps, caller, { kind: 'file', owner, key }, { automatic: true });
 * @version-history
 *   2026-12-28 — The read of an item asks about the models its stages will really use, and each stage is held to
 *     the ones the item allows (stage-models.ts; security review portion 89).
 *   v1.10.2 — 2026-12-23 — An inspection of a text at a deleted record's key showed the deleted one's risk
 *     marks: the entry is settled before it is read (risk-bin.ts; security review portion 41).
 *   v1.10.1 — 2026-12-23 — The owner's approval rule is asked under the app that started the inspection, as
 *     its other decisions are (services/decide/asking-app.ts; coherence review of portion 42, C1).
 *   v1.10.0 — 2026-12-23 — Security review portion 41: the facts are merged into what is stored at the
 *     write (F-f930c0e47f); the kept text is read only when it is the one written, else the file is read
 *     again (F-fe9e7db167); an item removed meanwhile keeps nothing (F-82abdb6879); a credential record
 *     is read as the memory reads show it (F-778be2a3b9); a proposal from an item with open risk marks
 *     waits for the owner (F-567a44d8d7); a file is loaded when its account's turn comes, and a request
 *     past the waiting ones is answered 429 (F-d1257f001b). The risk stage is in marks-stage.ts.
 *   v1.9.1 — 2026-12-22 — An inspection whose account is erased while a stage works ends there with
 *     ACCOUNT_GONE and keeps no facts, and the calls inside a stage, the approval rule and the risk stage
 *     ask the same (ai/account-watch.ts; security review portion 31).
 *   v1.9.0 — 2026-11-21 — The `risk` stage (risk-core.ts) runs when asked, after the facts are kept; an
 *     entry the risk marks wrote alone is read as fresh and keeps its marks of the same hash (wish
 *     wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 *   v1.8.0 — 2026-11-15 — The unread-PDF notice links `?tab=dataWallet`, the tab's id; `datawallet` opened an empty page (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.7.0 — 2026-11-13 — mayAsk admits an agent on its owner's memory record, which service.ts
 *     sourceFor has checked against the owner-scope read rule.
 *   v1.6.0 — 2026-11-09 — memoryValueText reads a person's context (aimeat.context/v1) as its name,
 *     summary, core and material, so its fingerprint sees the text's own parts instead of JSON.
 *   v1.5.0 — 2026-11-06 — The profile stage runs only when the caller names it (stagesToRun). With
 *     stages.profile on, every text an owner's agents wrote was fingerprinted on arrival, on the
 *     owner's key, when the owner had meant to try it on two records.
 *   v1.4.1 — 2026-11-03 — ContentError carries `details` for the error envelope.
 *   v1.4.0 — 2026-11-03 — A published workspace document's profile stage is not run here: its
 *     fingerprint is one and shared (shared-profile.ts).
 *   v1.3.0 — 2026-11-02 — The profile stage (profile.ts): the item's fingerprint into its facts, its
 *     sections into a private file.
 *   v1.2.0 — 2026-10-29 — An automatic read of a PDF whose text reached the node's PDF read limit
 *     tells the account (secaudit2026oct26 round 8c, memory-b-09).
 *   v1.1.0 — 2026-10-21 — Extracting a class again keeps the values a person corrected (correct.ts).
 *   v1.0.0 — 2026-10-20 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { readerFor, systemReader, type ContentReader } from '../../classification/reader.js';
import { fileTarget, memoryTarget, ClassificationError } from '../../classification/labels.js';
import { ACCOUNT_GONE, watchAccount } from '../../ai/account-watch.js';
import { aiCallerFromCredential, OWNER_CALLER } from '../../ai/caller-context.js';
import { decideForOwner } from '../../decide/service.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { takeReadTurn, READ_TURN_RETRY_SECONDS } from './read-turns.js';
import { readTechnicalFacts } from './technical.js';
import { videoFrames, videoAudio } from './extract-video.js';
import { measureText } from './extract-text.js';
import { aiMarksOf } from '../../content-record/provenance-read.js';
import {
  getFacts, putFacts, putText, keptTextOf, textHashOf, getProfileDetail, putProfileDetail, removeFactsOf, sourceStored, sourceIdOf,
} from '../../content-record/facts-store.js';
import { profileItem, keepCorrections, MIN_PROFILE_CHARS } from './profile.js';
import { workspaceDocOfKey, workspaceItemOfKey } from '../../place/shared-profile-key.js';
import { readSettings } from './settings.js';
import { listClasses, addProposal, decideProposal, entityFor } from '../../content-record/classes.js';
import { fieldsOf } from './correct-fields.js';
import { decideCallerOf, describeItem, classifyItem, extractClass, proposeClass, type StageCtx, type StageItem } from './ai-stages.js';
import { modelsOfStages } from './stage-models.js';
import {
  AI_STAGES, type ContentFacts, type ContentSource, type ContentSettings, type StageName, type SettingStage, type ClassProposal,
  type ProfileSection,
} from '../../content-record/types.js';
import { runRiskStage, openMarksNow } from './marks-stage.js';
import { riskBackFromBin } from '../risk-bin.js';
import { riskTextOf } from '../../content-risk/risk-text.js';
import type { RiskPoint } from '../../content-risk/risk-types.js';
import { shownMemoryValue } from '../../secret/records.js';
import { createHash } from 'node:crypto';
import { notify } from '../../notify.js';

/** The largest file the pipeline loads to read. Above it only the stored record is used. */
export const MAX_READ_BYTES = 64 * 1024 * 1024;
/** The largest picture or PDF sent to a model whole. */
const MAX_MODEL_BYTES = 15 * 1024 * 1024;
/** How many still frames a video is described from, and how much of its sound is transcribed. */
const VIDEO_FRAMES = 4;
const VIDEO_AUDIO_SECONDS = 600;

export class ContentError extends Error {
  /** `details` rides into the error envelope: a SCOPE_DENIED to an agent carries `allow_url` there. */
  constructor(public code: string, public status: number, message: string, public details?: Record<string, unknown>) { super(message); }
}

export interface InspectOptions {
  /** The stages asked for. Absent: the owner's settings. A model stage the settings leave off runs only when named here. */
  stages?: StageName[];
  /** Run the asked stages again even when they ran on the same bytes. */
  force?: boolean;
  /** The arrival hook or a scan: no person asked, so the owner's settings alone decide. */
  automatic?: boolean;
  /** `owner/filename` of the app grant that asked, so its model calls run under the owner's rules for that app. */
  appRef?: string;
  /** The point the `risk` stage runs for (risk-intake.ts); absent: a request, which marks. */
  riskPoint?: RiskPoint;
  /** false: the caller may not spend on an AI model, so the risk stage does not ask one (scan.ts). */
  mayUseAi?: boolean;
}

export interface InspectResult {
  facts: ContentFacts;
  /** The stages that ran now. */
  ran: StageName[];
  /** Stages that were asked for and did not run, with the reason. */
  skipped: Partial<Record<StageName, string>>;
  /** Proposals written by this run, for the caller to tell the owner about. */
  proposals: ClassProposal[];
}

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * The stages to run: asked ones, or the settings'; model stages only when the settings or the ask turn
 * them on. The profile stage (the fingerprint) runs only when the caller names it: never on arrival,
 * and never from the settings on an inspect or a scan that named no stages.
 */
export function stagesToRun(settings: ContentSettings, asked: StageName[] | undefined, automatic: boolean): StageName[] {
  if (automatic || !asked) return (Object.keys(settings.stages) as SettingStage[]).filter((s) => settings.stages[s] && s !== 'profile');
  return [...new Set(asked)];
}

interface LoadedItem {
  owner: string;
  key: string;
  mimeType: string;
  filename: string;
  size: number;
  bytes: Buffer | null;
  /** A memory record's text; null for a file. */
  memoryText: string | null;
  /** A memory record's value as shown to the reader, for the risk stage's words (risk-text.ts). */
  memoryValue?: unknown;
  aiProvenanceId: string | null;
  target: ReturnType<typeof fileTarget>;
  tooLarge: boolean;
}

/** May this caller ask about an item stored under `owner`: its own, or the account holder's agent's. */
function mayAsk(caller: CallerContext, source: ContentSource): boolean {
  if (source.owner === caller.principal) return true;
  // An agent on its owner's memory record: service.ts sourceFor has applied the owner-scope read rule.
  if (caller.kind === 'agent' && source.kind === 'memory' && source.owner === caller.ownerGhii) return true;
  return caller.inPerson && ownerGhiiOf(source.owner) === caller.ownerGhii;
}

/**
 * A memory value as the words it holds: a string; a document's title and markdown; a person's context
 * (aimeat.context/v1) as its name, summary, core and material; else JSON. A context read as JSON was
 * profiled as one section of "fact" resting on nothing (measured 2026-11-09 on a context holding facts,
 * a decision, an opinion and a story), because the model saw field names, not the text's own parts.
 */
export function memoryValueText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.markdown === 'string') return [typeof v.title === 'string' ? v.title : '', v.markdown].filter(Boolean).join('\n\n');
    if (v.type === 'aimeat.context/v1' && typeof v.core === 'string') {
      const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string).trim() : '');
      return [s('name') ? `# ${s('name')}` : '', s('summary'), s('core'), s('material')].filter(Boolean).join('\n\n');
    }
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch (err) {
    // A value JSON cannot hold (a cycle) has no text to read; said in the log, read as empty.
    logger.debug('contentclass: a memory value has no JSON form', { error: String(err) });
    return '';
  }
}

/** Whether a memory value is words a person or an agent wrote: a string, or a document with markdown. */
export const isTextValue = (value: unknown): boolean => typeof value === 'string'
  || (!!value && typeof value === 'object' && typeof (value as { markdown?: unknown }).markdown === 'string');

async function loadItem(deps: Deps, reader: ContentReader, source: ContentSource): Promise<LoadedItem> {
  const notFound = () => new ContentError('NOT_FOUND', 404, `Nothing of yours is stored as ${source.kind} "${source.key}".`);
  if (source.kind === 'file') {
    const meta = await deps.storage.getStorageFileMeta(source.owner, source.key);
    const target = meta ? fileTarget(source.owner, source.key, meta.workspaceRef) : null;
    const [shown] = meta && target ? await reader.show([meta], () => target) : [];
    if (!shown || !target) throw notFound();
    const tooLarge = shown.size > MAX_READ_BYTES;
    const whole = tooLarge ? null : await deps.storage.getStorageFile(source.owner, source.key);
    if (!tooLarge && !whole) throw notFound();
    return {
      owner: source.owner, key: source.key, mimeType: shown.mimeType || 'application/octet-stream',
      filename: source.key.split('/').pop() ?? source.key, size: shown.size, bytes: whole?.data ?? null,
      memoryText: null, aiProvenanceId: shown.aiProvenanceId ?? null, target, tooLarge,
    };
  }
  const rec = await deps.storage.getMemory(source.owner, source.key);
  const target = memoryTarget(source.owner, source.key);
  const [shown] = rec ? await reader.show([rec], () => target) : [];
  if (!shown) throw notFound();
  // A credential record is read as every memory read shows it: that it is set, never its value.
  const value = shownMemoryValue(source.key, shown.value);
  const text = memoryValueText(value);
  return {
    owner: source.owner, key: source.key, mimeType: typeof value === 'string' ? 'text/plain' : 'application/json',
    filename: source.key, size: Buffer.byteLength(text, 'utf8'), bytes: null, memoryText: text, memoryValue: value,
    aiProvenanceId: (shown as { aiProvenanceId?: string | null }).aiProvenanceId ?? null, target, tooLarge: false,
  };
}

/** The account hears that a stored PDF's text was not read at a limit. Never throws. */
async function tellTextNotRead(deps: Deps, ownerGhii: string, source: ContentSource, why: { reason: 'time' | 'memory'; limit: number }): Promise<void> {
  const limit = why.reason === 'time' ? `${why.limit} s` : `${why.limit} MB`;
  const vars = { key: source.key, limit };
  await notify(deps.storage, ownerGhii, {
    type: 'content_pdf_text_not_read',
    title: `The text of your PDF ${source.key} was not read`,
    body: `The file is stored as it was. Reading its text reached this node's ${why.reason === 'time' ? 'time' : 'memory'} limit of ${limit}, `
      + 'which applies to a PDF whose size the node cannot check before it reads it. Its details on your Data Wallet page say the same.',
    link: '/v1/profile?tab=dataWallet',
    i18n: { key: why.reason === 'time' ? 'content_pdf_text_not_read_time' : 'content_pdf_text_not_read_memory', vars },
  }).catch((err: unknown) => logger.warn('contentclass: the notice about an unread PDF text was not sent', { key: source.key, error: String(err) }));
}

function hashOf(item: LoadedItem): string {
  const h = createHash('sha256');
  if (item.bytes) h.update(item.bytes);
  else if (item.memoryText !== null) h.update(item.memoryText, 'utf8');
  else h.update(`${item.owner}\u0000${item.key}\u0000${item.size}`);
  return `sha256:${h.digest('hex')}`;
}

/** The facts of an item too large to load, or a memory record: only what needs no reading of bytes. */
async function shallowTechnical(deps: Deps, item: LoadedItem, hash: string): Promise<ContentFacts['technical']> {
  const row = item.aiProvenanceId ? await deps.storage.getAiProvenance(item.aiProvenanceId) : null;
  const ai = aiMarksOf({ nodeRecord: row ? { id: row.id, level: row.record.level } : null });
  if (item.memoryText !== null) {
    return { kind: 'text', mimeType: item.mimeType, size: item.size, contentHash: hash, text: measureText(item.memoryText, 'memory'), ai };
  }
  return { kind: 'other', mimeType: item.mimeType, size: item.size, contentHash: hash, ai,
    errors: { read: `The file is ${item.size} bytes; files over ${MAX_READ_BYTES} bytes are not read.` } };
}

/**
 * Inspect one item: read its technical facts when they are missing or stale, then the asked model
 * stages, and keep the facts. The caller is whoever asked; `automatic` runs come from the arrival
 * hook and the scan, with the owner as the caller.
 */
export async function inspectSource(
  deps: Deps, caller: CallerContext, source: ContentSource, opts: InspectOptions = {},
): Promise<InspectResult> {
  if (deps.config.contentClassMode === 'off') throw new ContentError('NOT_FOUND', 404, 'Content classes are off on this node.');
  if (!mayAsk(caller, source)) throw new ContentError('NOT_FOUND', 404, `Nothing of yours is stored as ${source.kind} "${source.key}".`);
  if (source.kind !== 'file') return inspectItem(deps, caller, source, opts, () => undefined);
  // A file is held in memory whole while it is read: the turn is taken before it is loaded (read-turns.ts).
  const readDone = await takeReadTurn(caller.ownerGhii, { automatic: opts.automatic === true });
  if (!readDone) {
    throw new ContentError('RATE_LIMITED', 429, `Too many files of yours wait to be read. Ask again in ${READ_TURN_RETRY_SECONDS} seconds, or use a scan, which reads many items one after another.`, { retry_after_sec: READ_TURN_RETRY_SECONDS });
  }
  try { return await inspectItem(deps, caller, source, opts, readDone); } finally { readDone(); }
}

/** inspectSource, with `readDone` called when the item's bytes have been read for the technical facts. */
async function inspectItem(
  deps: Deps, caller: CallerContext, source: ContentSource, opts: InspectOptions, readDone: () => void,
): Promise<InspectResult> {
  const ownerGhii = caller.ownerGhii;
  // Reading a file and asking a model take a while, and the account can be erased meanwhile: asked
  // before each model stage and before anything read is stored under the name.
  const account = watchAccount(deps.storage, ownerGhii);
  const mustBeThere = async (): Promise<void> => {
    if (await account.gone()) throw new ContentError(ACCOUNT_GONE, 410, 'The account was removed while this was read, so nothing of it is stored.');
  };
  const automatic = opts.automatic === true;
  const reader = automatic ? systemReader(deps, ownerGhii) : readerFor(deps, caller.auth);
  const settings = await readSettings(deps.storage, ownerGhii);
  // A published workspace document has one fingerprint, shared by everyone who reads it
  // (shared-profile.ts); it is never kept in one reader's own facts.
  const wsDoc = source.kind === 'memory' && !!workspaceDocOfKey(source.key);
  const stages = stagesToRun(settings, opts.stages, automatic).filter((s) => !(wsDoc && s === 'profile'));
  const item = await loadItem(deps, reader, source);
  const hash = hashOf(item);
  const sourceId = sourceIdOf(source);
  const now = new Date().toISOString();
  const writer = { principal: ownerGhii, ownerGhii, scopes: [] as string[], roles: ['owner'] };
  // The risk marks of a deleted record can stand at this key: they are this record's when it came back, and
  // go when it is another one. Decided by the words, before the entry is read: the merge below has no words.
  if (source.kind === 'memory' && !workspaceItemOfKey(source.key)) await riskBackFromBin(deps, source.owner, source.key);
  const existing = await getFacts(deps.storage, ownerGhii, sourceId);
  // An entry the risk marks wrote alone (risk-store.ts) has no technical stage: read it as fresh. The
  // marks themselves are kept by the write below, which takes them from what is stored then.
  const fresh = !existing || existing.readFrom !== hash || !existing.stages.technical;
  const facts: ContentFacts = fresh
    ? { source, sourceId, technical: await shallowTechnical(deps, item, hash), stages: {}, readFrom: hash, updatedAt: now }
    : structuredClone(existing);
  const ran: StageName[] = [];
  const skipped: Partial<Record<StageName, string>> = {};
  const proposals: ClassProposal[] = [];
  if (wsDoc && !automatic && opts.stages?.includes('profile')) {
    skipped.profile = 'A workspace document has one fingerprint, shared by its readers; it is made by inspecting its key with the profile step alone.';
  }

  // The words kept of a file read before. They are the owner's own file, which can be deleted or
  // replaced: when they are not the ones written, the words are taken from the item again.
  const kept = !fresh && facts.textKey && item.memoryText === null ? await keptTextOf(deps.storage, ownerGhii, facts) : null;
  const lost = !fresh && !!facts.textKey && item.memoryText === null && kept === null;
  // Words a model read from the item (a picture, a recording) come from the description step.
  const byModel = facts.technical.text?.from === 'model' ? facts.technical.text : null;
  if (lost && item.bytes) {
    delete facts.textKey; delete facts.textHash;
    if (byModel) { delete facts.technical.text; delete facts.stages.describe; }
  }

  // ── technical ── always for fresh facts; again when asked with force, or when the kept words are lost.
  let text: string | null = item.memoryText;
  if (fresh || (opts.force && stages.includes('technical')) || (lost && !byModel)) {
    if (item.bytes) {
      const t = await readTechnicalFacts(deps, {
        bytes: item.bytes, mimeType: item.mimeType, filename: item.filename, aiProvenanceId: item.aiProvenanceId,
        onlineSignatures: settings.onlineSignatureChecks, ffprobePath: deps.config.ffprobePath,
      });
      await mustBeThere();
      facts.technical = t.technical;
      text = t.text;
      // Nobody asked for an automatic read, so the account hears when a PDF's text was not read at a
      // limit; a caller who asked gets the facts back (file-text/pdf-bounded.ts).
      if (automatic && t.technical.pdf?.textNotRead) await tellTextNotRead(deps, ownerGhii, source, t.technical.pdf.textNotRead);
    }
    if (text && text.trim() && item.memoryText === null) {
      facts.textKey = await putText(deps, writer, sourceId, text);
      facts.textHash = textHashOf(text);
    } else if (kept !== null && byModel) {
      // The file has no words of its own: the ones a model read from it stay.
      text = kept;
      facts.technical.text = byModel;
    }
    facts.stages.technical = { at: now, ok: true, ...(item.tooLarge ? { note: 'too large to read' } : {}) };
    ran.push('technical');
  } else if (item.memoryText === null) {
    text = kept;
  }
  readDone();

  // ── the model stages ──
  const wanted = stages.filter((s) => (AI_STAGES as readonly string[]).includes(s))
    .filter((s) => opts.force || fresh || !facts.stages[s]?.ok);
  let sections: ProfileSection[] | null = null;
  if (wanted.length) {
    let allowed = true;
    const ctx: StageCtx = {
      deps, ownerGhii, principal: automatic ? ownerGhii : caller.principal, isOwner: automatic || caller.inPerson,
      ai: automatic ? OWNER_CALLER : aiCallerFromCredential({ roles: caller.roles, app: opts.appRef ?? null }, caller.principal),
      ...(opts.appRef ? { appRef: opts.appRef } : {}),
      settings, mustBeThere,
    };
    ctx.models = modelsOfStages(ctx);
    try {
      await reader.useForAi([item.target], { capability: 'contentclass', models: ctx.models });
    } catch (err) {
      if (!(err instanceof ClassificationError)) throw err;
      allowed = false;
      for (const s of wanted) skipped[s] = `${err.code}: ${err.message}`;
    }
    if (allowed) {
      const run: StageRun = { facts, source, item, text, wanted, writer, ran, skipped, proposals, now, sourceId, mustBeThere, sections };
      await runModelStages(deps, ctx, run);
      sections = run.sections;
      if (wanted.includes('describe')) text = run.text;
    }
  }

  await mustBeThere();
  if (sections && facts.profile) await keepSections(deps, writer, facts, sections);
  facts.updatedAt = new Date().toISOString();
  const stored = await putFacts(deps, writer, facts, { base: existing });
  await mustStillBeStored(deps, ownerGhii, source, sourceId);

  // ── risk ── marks beside the item, kept in these same facts after them (marks-stage.ts).
  if (stages.includes('risk') && stored.readFrom !== hash) {
    skipped.risk = 'The item changed while it was read; its present words are read on their own.';
  } else if (stages.includes('risk')) {
    try {
      const why = item.tooLarge ? 'The file is too large to read.'
        : facts.technical.pdf?.textNotRead ? 'The text of the PDF was not read at this node\'s limit.' : undefined;
      const r = await runRiskStage(deps, {
        ownerGhii, source, hash, text, memoryValue: item.memoryValue, measure: { mimeType: item.mimeType, size: item.size },
        facts: stored, point: opts.riskPoint ?? 'request', now, force: opts.force === true,
        ...(why ? { notRead: why } : {}), ...(opts.mayUseAi === undefined ? {} : { mayUseAi: opts.mayUseAi }),
      });
      if (r.marks) stored.risk = r.marks; else delete stored.risk;
      stored.stages.risk = r.state;
      if (r.skipped) skipped.risk = r.skipped; else ran.push('risk');
      await mustStillBeStored(deps, ownerGhii, source, sourceId);
    } catch (err) {
      await mustBeThere();
      if (err instanceof ContentError) throw err;
      const why = String((err as Error)?.message ?? err).slice(0, 500);
      stored.stages.risk = { at: now, ok: false, note: why };
      skipped.risk = why;
    }
  }
  emitChange('contentclass', ownerGhii);
  return { facts: stored, ran, skipped, proposals };
}

/** The item was removed while it was read: what the inspection just stored of it goes the way its removal
 *  takes (facts-store.ts removeFactsOf), and the caller hears that there is nothing. */
async function mustStillBeStored(deps: Deps, ownerGhii: string, source: ContentSource, sourceId: string): Promise<void> {
  if (await sourceStored(deps.storage, source)) return;
  await removeFactsOf(deps, ownerGhii, sourceId);
  throw new ContentError('NOT_FOUND', 404, `${source.kind} "${source.key}" was removed while it was read, so nothing of it is kept.`);
}

/** Store the new fingerprint's sections, with what a person corrected of the same words' last one. */
async function keepSections(deps: Deps, writer: StageRun['writer'], facts: ContentFacts, made: ProfileSection[]): Promise<void> {
  const now = await getFacts(deps.storage, writer.ownerGhii, facts.sourceId);
  const prev = now?.readFrom === facts.readFrom ? now.profile : undefined;
  const was = prev?.corrected && prev.detailKey ? await getProfileDetail(deps.storage, writer.ownerGhii, prev.detailKey) : null;
  const next = prev && was
    ? keepCorrections({ profile: prev, sections: was }, { profile: facts.profile!, sections: made }) : { profile: facts.profile!, sections: made };
  facts.profile = { ...next.profile, detailKey: await putProfileDetail(deps, writer, facts.sourceId, next.sections) };
}

interface StageRun {
  facts: ContentFacts;
  source: ContentSource;
  item: LoadedItem;
  /** The item's words; the describe step sets it when a model read words from an item that has none. */
  text: string | null;
  /** The sections of the fingerprint this run made, stored with the facts. */
  sections: ProfileSection[] | null;
  wanted: StageName[];
  writer: { principal: string; ownerGhii: string; scopes: string[]; roles: string[] };
  ran: StageName[];
  skipped: Partial<Record<StageName, string>>;
  proposals: ClassProposal[];
  now: string;
  sourceId: string;
  /** Throws ACCOUNT_GONE when the account was erased since the inspection started. */
  mustBeThere: () => Promise<void>;
}

/** One stage, with its failure kept on the facts rather than thrown: the other stages still run. The
 *  account being erased is no failure of one stage: it ends the inspection. */
async function stage(r: StageRun, name: StageName, fn: () => Promise<string | void>): Promise<void> {
  await r.mustBeThere();
  try {
    const note = await fn();
    r.facts.stages[name] = { at: r.now, ok: true, ...(note ? { note } : {}) };
    r.ran.push(name);
  } catch (err) {
    await r.mustBeThere();
    const e = err as { code?: unknown; message?: unknown };
    const why = `${e.code ? `${String(e.code)}: ` : ''}${String(e.message ?? err)}`.slice(0, 500);
    r.facts.stages[name] = { at: r.now, ok: false, note: why };
    r.skipped[name] = why;
    logger.info('contentclass: a stage failed; the others still run', { source: r.sourceId, stage: name, error: why });
  }
}

async function runModelStages(deps: Deps, ctx: StageCtx, r: StageRun): Promise<void> {
  const { facts, item } = r;
  const kind = facts.technical.kind;
  const modelBytes = item.bytes && item.bytes.length <= MAX_MODEL_BYTES ? item.bytes : undefined;
  const si: StageItem = {
    sourceId: r.sourceId, kind, mimeType: item.mimeType, text: r.text, filename: item.filename, technical: facts.technical,
    ...(modelBytes && (kind === 'image' || kind === 'pdf') ? { bytes: modelBytes } : {}),
    ...(facts.description?.text ? { description: facts.description.text } : {}),
  };

  if (r.wanted.includes('describe')) {
    await stage(r, 'describe', async () => {
      if (kind === 'video' && item.bytes) {
        const ext = (item.filename.split('.').pop() ?? 'mp4').toLowerCase();
        const opts = { ffmpegPath: deps.config.ffmpegPath };
        si.frames = await videoFrames(opts, item.bytes, ext, VIDEO_FRAMES, facts.technical.video?.durationSeconds);
        si.audio = await videoAudio(opts, item.bytes, ext, VIDEO_AUDIO_SECONDS);
      }
      const d = await describeItem(ctx, si);
      if (!d) return 'nothing a model could read';
      facts.description = { text: d.text, ...(d.altText ? { altText: d.altText } : {}), model: d.model,
        ...(d.provenanceId ? { provenanceId: d.provenanceId } : {}), at: r.now };
      si.description = d.text;
      // Words a model read from the item become its text, when the item had none of its own.
      const words = d.seenText || d.transcript;
      if (words && !(si.text && si.text.trim())) {
        si.text = words;
        r.text = words;
        facts.textKey = await putText(deps, r.writer, r.sourceId, words);
        facts.textHash = textHashOf(words);
        facts.technical.text = measureText(words, 'model');
      }
    });
  }

  if (r.wanted.includes('profile')) {
    await stage(r, 'profile', async () => {
      if (!si.text || si.text.trim().length < MIN_PROFILE_CHARS) return 'too few words to profile';
      const p = await profileItem(ctx, si, item.filename, r.sourceId);
      facts.profile = p.profile;
      r.sections = p.sections;
      return p.profile.truncatedAt ? `profiled from the first ${p.profile.truncatedAt} characters` : undefined;
    });
  }

  const classes = (r.wanted.includes('classify') || r.wanted.includes('extract')) ? await listClasses(deps.storage, ctx.ownerGhii) : [];
  // What a proposal of this item adds becomes part of the prompts for every later item, so an item whose
  // words try to steer an AI does not get it approved by itself.
  let waits: Promise<{ waits?: string }> | null = null;
  const waiting = (): Promise<{ waits?: string }> => (waits ??= openMarksNow(deps, r.source, item.memoryValue === undefined ? si.text : riskTextOf(item.memoryValue))
    .then((open): { waits?: string } => (open ? { waits: 'The item it was made from has risk marks nobody has accepted, so you decide it yourself.' } : {})));

  if (r.wanted.includes('classify')) {
    await stage(r, 'classify', async () => {
      const m = await classifyItem(ctx, si, classes);
      // A class the owner set by hand stays; the model's answer replaces only the model's.
      const kept = (facts.classes ?? []).filter((c) => c.by !== 'model');
      facts.classes = [...kept, ...m.classes.filter((c) => !kept.some((k) => k.id === c.id))];
      if (!m.classes.length && r.wanted.includes('propose')) {
        const p = await proposeClass(ctx, si, classes);
        if (p) r.proposals.push(await settle(deps, ctx, r, await addProposal(deps, r.writer, { kind: 'class', class: p.cls, sourceId: r.sourceId, why: p.why, ...(await waiting()) })));
      }
      return m.classes.length ? undefined : 'no content class fits';
    });
  }

  if (r.wanted.includes('extract')) {
    await stage(r, 'extract', async () => {
      const members = (facts.classes ?? []).map((m) => classes.find((c) => c.id === m.id)).filter((c) => !!c && c.process && c.properties.length);
      if (!members.length) return 'no class of this item extracts anything';
      facts.entities = { ...(facts.entities ?? {}) };
      for (const cls of members) {
        const ex = await extractClass(ctx, si, cls!, r.wanted.includes('propose'));
        // A value a person corrected (correct.ts) wins over what the model reads now.
        const prev = facts.entities[cls!.id];
        const kept = prev?.corrected ? fieldsOf(prev.entity, cls!.id) : {};
        const fields = { ...ex.fields, ...Object.fromEntries((prev?.corrected?.properties ?? []).map((n) => [n, kept[n] ?? null])) };
        facts.entities[cls!.id] = {
          entity: entityFor(cls!, fields, { sourceId: r.sourceId, baseUrl: deps.config.baseUrl }),
          model: ex.model, confidence: ex.confidence, ...(ex.provenanceId ? { provenanceId: ex.provenanceId } : {}), at: r.now,
          ...(prev?.corrected ? { corrected: prev.corrected } : {}),
        };
        if (ex.newProperties.length) {
          r.proposals.push(await settle(deps, ctx, r, await addProposal(deps, r.writer, {
            kind: 'properties', classId: cls!.id, properties: ex.newProperties, sourceId: r.sourceId,
            why: `An extraction found facts the class ${cls!.id} has no property for.`, ...(await waiting()),
          })));
        }
      }
    });
  }
  if (r.wanted.includes('propose') && !r.ran.includes('propose')) {
    r.facts.stages.propose = { at: r.now, ok: true, note: r.proposals.length ? `${r.proposals.length} proposed` : 'nothing to propose' };
    r.ran.push('propose');
  }
}

/**
 * A new proposal under the owner's approval setting: 'auto' approves it at once, 'rule' asks the
 * owner's decision rule and approves on the outcome `act`, 'ask' leaves it pending for the owner. One
 * that says why it `waits` is the owner's to decide under every setting.
 */
async function settle(deps: Deps, ctx: StageCtx, r: StageRun, p: ClassProposal): Promise<ClassProposal> {
  if (p.status !== 'pending' || p.waits) return p;
  const s = ctx.settings;
  if (s.approval === 'auto') return decideProposal(deps, r.writer, p.id, 'approve', 'auto');
  if (s.approval === 'rule' && s.approvalRule) {
    try {
      const d = await decideForOwner(deps.storage, deps.config, decideCallerOf(ctx),
        { rule: s.approvalRule, state: { proposal: { kind: p.kind, class: p.class, classId: p.classId, properties: p.properties, why: p.why } },
          subject: `contentclass:proposal:${p.id}` });
      if (d.outcome === 'act') return decideProposal(deps, r.writer, p.id, 'approve', `rule:${s.approvalRule}`);
    } catch (err) {
      await r.mustBeThere();
      // The rule could not be asked: the proposal waits for the owner, which is what 'ask' does.
      logger.info('contentclass: the approval rule was not asked; the proposal waits', { proposal: p.id, error: String((err as Error)?.message ?? err) });
    }
  }
  return p;
}
