/**
 * @file src/services/content/pipeline.ts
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
 * @structure ContentError · InspectOptions · InspectResult · inspectSource · stagesToRun · loadItem
 * @usage const out = await inspectSource(deps, caller, { kind: 'file', owner, key }, { automatic: true });
 * @version-history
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
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { readerFor, systemReader, type ContentReader } from '../classification/reader.js';
import { fileTarget, memoryTarget, ClassificationError } from '../classification/labels.js';
import { ACCOUNT_GONE, watchAccount } from '../ai/account-watch.js';
import { aiCallerFromCredential, OWNER_CALLER } from '../ai/caller-context.js';
import { decideForOwner } from '../decide/service.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { readTechnicalFacts } from './technical.js';
import { videoFrames, videoAudio } from './extract-video.js';
import { measureText } from './extract-text.js';
import { aiMarksOf } from './provenance-read.js';
import { getFacts, putFacts, putText, getText, putProfileDetail, sourceIdOf } from './facts-store.js';
import { profileItem, MIN_PROFILE_CHARS } from './profile.js';
import { workspaceDocOfKey } from './shared-profile-key.js';
import { readSettings } from './settings.js';
import { listClasses, addProposal, decideProposal, entityFor } from './classes.js';
import { fieldsOf } from './correct-fields.js';
import { describeItem, classifyItem, extractClass, proposeClass, type StageCtx, type StageItem } from './ai-stages.js';
import {
  AI_STAGES, type ContentFacts, type ContentSource, type ContentSettings, type StageName, type SettingStage, type ClassProposal,
} from './types.js';
import { markText } from './risk-core.js';
import { riskTextOf } from './risk-text.js';
import type { RiskPoint } from './risk-types.js';
import { createHash } from 'node:crypto';
import { notify } from '../notify.js';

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
  const text = memoryValueText(shown.value);
  return {
    owner: source.owner, key: source.key, mimeType: typeof shown.value === 'string' ? 'text/plain' : 'application/json',
    filename: source.key, size: Buffer.byteLength(text, 'utf8'), bytes: null, memoryText: text, memoryValue: shown.value,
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
  const existing = await getFacts(deps.storage, ownerGhii, sourceId);
  // An entry the risk marks wrote alone (risk-store.ts) has no technical stage: read it as fresh, and
  // keep marks read from the same bytes.
  const fresh = !existing || existing.readFrom !== hash || !existing.stages.technical;
  const keptRisk = existing?.risk?.contentHash === hash ? existing.risk : undefined;
  const facts: ContentFacts = fresh
    ? { source, sourceId, technical: await shallowTechnical(deps, item, hash), stages: {}, readFrom: hash, updatedAt: now,
      ...(keptRisk ? { risk: keptRisk } : {}), ...(keptRisk && existing?.stages.risk ? { stages: { risk: existing.stages.risk } } : {}) }
    : structuredClone(existing);
  const ran: StageName[] = [];
  const skipped: Partial<Record<StageName, string>> = {};
  const proposals: ClassProposal[] = [];
  if (wsDoc && !automatic && opts.stages?.includes('profile')) {
    skipped.profile = 'A workspace document has one fingerprint, shared by its readers; it is made by inspecting its key with the profile step alone.';
  }

  // ── technical ── always for fresh facts; again only when asked with force.
  let text: string | null = item.memoryText;
  if (fresh || (opts.force && stages.includes('technical'))) {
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
    if (text && text.trim() && item.memoryText === null) facts.textKey = await putText(deps, writer, sourceId, text);
    facts.stages.technical = { at: now, ok: true, ...(item.tooLarge ? { note: 'too large to read' } : {}) };
    ran.push('technical');
  } else if (facts.textKey) {
    text = await getText(deps.storage, ownerGhii, facts.textKey);
  }

  // ── the model stages ──
  const wanted = stages.filter((s) => (AI_STAGES as readonly string[]).includes(s))
    .filter((s) => opts.force || fresh || !facts.stages[s]?.ok);
  if (wanted.length) {
    let allowed = true;
    try {
      await reader.useForAi([item.target], { capability: 'contentclass' });
    } catch (err) {
      if (!(err instanceof ClassificationError)) throw err;
      allowed = false;
      for (const s of wanted) skipped[s] = `${err.code}: ${err.message}`;
    }
    if (allowed) {
      const ctx: StageCtx = {
        deps, ownerGhii, principal: automatic ? ownerGhii : caller.principal, isOwner: automatic || caller.inPerson,
        ai: automatic ? OWNER_CALLER : aiCallerFromCredential({ roles: caller.roles, app: opts.appRef ?? null }, caller.principal),
        ...(opts.appRef ? { appRef: opts.appRef } : {}),
        settings, mustBeThere,
      };
      await runModelStages(deps, ctx, { facts, item, text, wanted, writer, ran, skipped, proposals, now, sourceId, mustBeThere });
    }
  }

  await mustBeThere();
  facts.updatedAt = new Date().toISOString();
  await putFacts(deps, writer, facts);

  // ── risk ── marks beside the item, written by risk-core.ts into these same facts after them.
  if (stages.includes('risk')) {
    try {
      // A memory record is marked on its words as every point reads them (risk-text.ts), hashed the
      // same way; a file on the text its technical read took out, bound to its bytes.
      const memory = item.memoryValue !== undefined;
      const marks = await markText(deps, {
        subject: { kind: source.kind, owner: source.owner, key: source.key },
        text: memory ? riskTextOf(item.memoryValue) : text ?? '', ...(memory ? {} : { hash }),
        point: opts.riskPoint ?? 'request', measure: { mimeType: item.mimeType, size: item.size },
      });
      if (marks) facts.risk = marks; else delete facts.risk;
      facts.stages.risk = { at: now, ok: true, ...(marks ? {} : { note: text ? 'nothing marked, or the point is off' : 'no words to read' }) };
      ran.push('risk');
    } catch (err) {
      await mustBeThere();
      const why = String((err as Error)?.message ?? err).slice(0, 500);
      facts.stages.risk = { at: now, ok: false, note: why };
      skipped.risk = why;
    }
  }
  emitChange('contentclass', ownerGhii);
  return { facts, ran, skipped, proposals };
}

interface StageRun {
  facts: ContentFacts;
  item: LoadedItem;
  text: string | null;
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
        facts.textKey = await putText(deps, r.writer, r.sourceId, words);
        facts.technical.text = measureText(words, 'model');
      }
    });
  }

  if (r.wanted.includes('profile')) {
    await stage(r, 'profile', async () => {
      if (!si.text || si.text.trim().length < MIN_PROFILE_CHARS) return 'too few words to profile';
      const p = await profileItem(ctx, si, item.filename, r.sourceId);
      facts.profile = { ...p.profile, detailKey: await putProfileDetail(deps, r.writer, r.sourceId, p.sections) };
      return p.profile.truncatedAt ? `profiled from the first ${p.profile.truncatedAt} characters` : undefined;
    });
  }

  const classes = (r.wanted.includes('classify') || r.wanted.includes('extract')) ? await listClasses(deps.storage, ctx.ownerGhii) : [];

  if (r.wanted.includes('classify')) {
    await stage(r, 'classify', async () => {
      const m = await classifyItem(ctx, si, classes);
      // A class the owner set by hand stays; the model's answer replaces only the model's.
      const kept = (facts.classes ?? []).filter((c) => c.by !== 'model');
      facts.classes = [...kept, ...m.classes.filter((c) => !kept.some((k) => k.id === c.id))];
      if (!m.classes.length && r.wanted.includes('propose')) {
        const p = await proposeClass(ctx, si, classes);
        if (p) r.proposals.push(await settle(deps, ctx, r, await addProposal(deps, r.writer, { kind: 'class', class: p.cls, sourceId: r.sourceId, why: p.why })));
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
            why: `An extraction found facts the class ${cls!.id} has no property for.`,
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
 * owner's decision rule and approves on the outcome `act`, 'ask' leaves it pending for the owner.
 */
async function settle(deps: Deps, ctx: StageCtx, r: StageRun, p: ClassProposal): Promise<ClassProposal> {
  if (p.status !== 'pending') return p;
  const s = ctx.settings;
  if (s.approval === 'auto') return decideProposal(deps, r.writer, p.id, 'approve', 'auto');
  if (s.approval === 'rule' && s.approvalRule) {
    try {
      const d = await decideForOwner(deps.storage, deps.config,
        { gaii: ctx.ownerGhii, principal: ctx.principal, appId: 'contentclass', isOwner: ctx.isOwner, limit: 'exempt' },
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
