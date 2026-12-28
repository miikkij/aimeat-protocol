/**
 * @file src/services/refinery/pipeline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE REFINERY, on the node: read a batch of mail from the owner's connection, classify
 *   each message (a learned rule first, then the decision model), extract the class's fields from
 *   the text and its attachments (a PDF's text layer, or the PDF itself to the model when it has
 *   none), put it in a queue by how sure both steps were, and write it as a workspace row with a
 *   log row beside it. The browser (aimeat-refinery), the scheduler and an agent all run THIS: one
 *   implementation, so a batch reads the same whoever started it (wish aimeat-refinery, 2026-09-29).
 *
 *   THE DEFINITION IS THE OWNER'S MEMORY RECORD `<prefix>.config` (private), with `<prefix>.cursor`
 *   (where the last batch stopped) and `<prefix>.runs` (the last fifty batches) beside it. The prefix
 *   is the app's own word (for example `mail`), so an app keeps the data it already wrote.
 *
 *   IT NEVER SENDS. Approving a record and sending it onward is a person's act in the app, through
 *   their own allowlist; a batch that runs at night only reads, decides and files.
 * @structure RefineryDefinition · RefineryCaller · RunState · Ctx · loadDefinition · readAttachments · runBatch
 * @usage const run = await runBatch(deps, caller, 'mail', { onProgress });
 * @version-history
 *   2026-12-28 — The attachments are read for the models of the extraction, and the extraction is held to them
 *     (ai-record/models-of-call.ts; security review portion 89).
 *   2026-12-25 — An attachment is stored with the batch's caller named (security review portion 54).
 *   2026-12-23 — Before each message the batch asks whether the agent or app that started it may go on
 *     (workflow-authority/starter-now.ts), as a decision run does. One that may not stops the batch: the rows filed
 *     stay, the page is given back, and the run and its history say why (coherence review of portion 42,
 *     C3). The decisions of an app's batch count under that app (C1).
 *   2026-12-23 — A message that always fails (too large, or gone from the mailbox) is filed as Unclear
 *     also when it is the only one of its page, so it cannot hold the batch there; a row carries the
 *     sender's own address (`sender`) and what was left out of the extraction (`extractor.redacted`); the
 *     subject and the attachments' text are redacted before a model reads them; two attachments of one
 *     name are two stored files (security review portion 42, F-e2a4c3f1fc, F-bcca26fa8b, F-37ba145c83,
 *     F-14a6c72204).
 *   2026-12-23 — A filed message's row is marked at the intake point only: appendRows marks rows too since
 *     then (security review portion 41).
 *   v1.2.4 — 2026-12-22 — A message's call is held against what is really spent today, so the owner's
 *     calls in flight do not fail the message (ai/budget-hold.ts; security review portion 31, round 5).
 *   v1.2.3 — 2026-12-22 — A batch whose account is erased while it runs stops with ACCOUNT_GONE: no row,
 *     no cursor and no run history in the freed name (ai/account-watch.ts; security review portion 31).
 *   v1.1.0 — 2026-11-21 — A filed message's row gets its content risk marks at the intake point.
 *   v1.0.1 — 2026-11-20 — The default app's file name comes from htmlFilenameOf (services/app-record/app-ref.ts).
 *   v1.0.0 — 2026-09-29 — Initial.
 *   v1.0.1 — 2026-09-29 — The "already filed?" row read uses a system classification reader (TARGET-082).
 *   v1.0.2 — 2026-09-29 — TARGET-082 review: an attachment whose text goes to the model is read
 *     through readAiFile (useForAi first); a refused one is named on the row and left out.
 *   v1.0.3 — 2026-10-05 — The extraction runs as whoever runs the batch, an app or an agent included
 *     (services/ai/caller-context.ts; secaudit 2026-10, AI-3).
 *   v1.0.4 — 2026-10-08 — The extraction is tried again only on the code RATE_LIMITED, not on the
 *     words rate, limit, 429 or busy in any message (aiprov plan, A9).
 *   v1.0.4 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     The batch's decisions pass `limit: 'exempt'`: one batch is many calls, not one request each.
 *   v1.0.5 — 2026-10-08 — The row's extractor block names the provenance record the extraction call
 *     minted (provenanceId); a workspace row has no column for it.
 *   v1.1.0 — 2026-10-13 — `keepText: true` in the definition: a row keeps the message's text
 *     (`text`, with `textKept`) and each attachment's text layer (`attachments[i].text`), at most
 *     20 000 characters each. A row held a 280-character snippet and a count of the attachment
 *     characters, so an agent's tool could not check the read fields against what the mail said
 *     (the October agents plan, brief 08; found by the aimeat-apps session).
 *   v1.1.1 — 2026-10-13 — The row caller carries the caller's scopes, which the fenced-space rule
 *     reads through the row service's access rule (services/place/fenced-space.ts, ruled 2026-10-13).
 *   v1.2.0 — 2026-10-18 — runBatch moves the cursor on the version it read before processing the page
 *     (409 BATCH_BUSY to a second batch on the same cursor), puts it back when every message failed or
 *     the batch threw, and prepends to the runs list on its version (writeMemoryRecord expectedVersion).
 *   v1.2.1 — 2026-10-29 — A PDF attachment is read under the node's PDF read limits; one whose text
 *     was not read says so on its row (text_not_read) (secaudit2026oct26 round 8c, memory-b-09).
 *   v1.2.2 — 2026-11-08 — An attachment's read asks the labels a data package version keeps of a package
 *     file (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { CLASS_PACKS, DEFAULT_CLASS_IDS, type RefineryClass } from '../../data/refinery-classes.js';
import { buildOutboundProviders } from '../connections/providers.js';
import { requireEncryptionKey } from '../connections/credential.js';
import { readResource } from '../connections/read.js';
import { requireOwnConnection } from '../connections/access.js';
import { storeMailAttachment } from '../connections/attachment-store.js';
import { decideForOwner } from '../decide/service.js';
import { ACCOUNT_GONE, watchAccount } from '../ai/account-watch.js';
import { completeForOwner } from '../ai/completion.js';
import { planOfAiCall } from '../ai/call-models.js';
import { modelsOfCall, type ModelsOfCall } from '../ai-record/models-of-call.js';
import { readCallFiles } from '../ai-inputs/call-files.js';
import { extractFileText } from '../file-text/index.js';
import { pdfReadLimits } from '../file-text/pdf-bounded.js';
import { appendRows, readRow, type RowCaller } from '../workspace-rows/row-service.js';
import { WorkspaceRowError } from '../place/row-space.js';
import { logger } from '../../utils/logger.js';
import { writeMemoryRecord } from '../memory/write.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { systemReader, readerForCaller } from '../classification/reader.js';
import { ClassificationError } from '../classification/labels.js';
import { readAiFile } from '../ai-inputs/inputs.js';
import { aiCallerFromCredential } from '../ai/caller-context.js';
import { callerFromAuth } from '../caller-context.js';
import {
  parseMessage, listPage, isGraph, redact, senderOf, ruleFor, extractionPrompt, promptRedactions, parseJsonAnswer, queueFor,
  type MailMessage, type RefineryRule, type Queue,
} from '../refinery-record/message.js';
import { htmlFilenameOf } from '../app-record/app-ref.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../content/risk-intake.js';
import { intersectScopes } from '../../auth/effective-scopes.js';
import { starterNow, type StarterTerms } from '../workflow-authority/starter-now.js';
import { REFINERY_RUN_NEEDS } from '../refinery-record/schedule-input.js';

export interface RefineryDeps { storage: Storage; config: AimeatConfig }

/** Who runs the batch: the owner whose mailbox, rows and model budget it spends, and who asked. */
export interface RefineryCaller {
  ownerGhii: string;
  owner: string;
  /** resolveIdentity's answer: the owner's GHII for the owner and their apps, an agent's own GAII. */
  principal: string;
  roles: string[];
  scopes: string[];
  isOwner: boolean;
  /** `owner/filename` when an app asked. */
  appRef?: string;
}

export interface RefineryDefinition {
  connectionId: string;
  provider: string;
  since: string;
  batchSize: number;
  query: string;
  organismId: string;
  workspaceId: string;
  thresholds: { clear: number; unclear: number };
  models: { text: string; vision: string };
  classes: RefineryClass[];
  rules: RefineryRule[];
  spaces: { items: string; events: string };
  /**
   * Who the rows say processed them. The batch's AI calls count under it only when no app started the
   * batch: an app's batch counts under that app (decide/asking-app.ts, ai/completion.ts).
   */
  app: string;
  /**
   * Whether a row keeps the text the batch read: the message's own text, and each attachment's
   * text layer. Off unless the definition says `keepText: true`: it puts the mail's content into
   * the owner's workspace, which is the owner's decision, and a row then carries `textKept`.
   */
  keepText: boolean;
}

/** The most characters of a message's text, and of one attachment's text layer, that a row keeps. */
export const KEPT_TEXT_MAX = 20_000;

export type RunStep = 'list' | 'read' | 'classify' | 'attach' | 'extract' | 'save';

export interface RunState {
  id: string;
  prefix: string;
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt?: string;
  /** Messages in this batch, and which one is being worked on (1-based). */
  n: number;
  i: number;
  step: RunStep | '';
  subject: string;
  counts: { seen: number; clear: number; unclear: number; bad: number; skip: number; skipped_seen: number };
  /** The rows written so far, newest first: queue, subject, class. */
  rows: Array<{ rowId: string; queue: Queue; subject: string; klass: string }>;
  error?: string;
  by: string;
}

type Json = Record<string, unknown>;
const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);

export class RefineryError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); }
}

/** The definition from the owner's `<prefix>.config`, class packs resolved, defaults filled. */
export async function loadDefinition(storage: Storage, ownerGhii: string, prefix: string): Promise<RefineryDefinition> {
  const rec = await storage.getMemory(ownerGhii, `${prefix}.config`);
  const c = (rec?.value && typeof rec.value === 'object' ? rec.value : null) as Json | null;
  if (!c) throw new RefineryError('NO_DEFINITION', 404, `No refinery definition at ${prefix}.config. Save one first (the app's setup, or aimeat_memory_write).`);
  const rawClasses: unknown[] = Array.isArray(c.classes) ? c.classes : [...DEFAULT_CLASS_IDS];
  const classes = rawClasses.map((x) => (typeof x === 'string' ? CLASS_PACKS.find((p) => p.id === x) : x as RefineryClass))
    .filter((x): x is RefineryClass => !!x && typeof x.id === 'string');
  const th = (c.thresholds && typeof c.thresholds === 'object' ? c.thresholds : {}) as Json;
  const models = (c.models && typeof c.models === 'object' ? c.models : {}) as Json;
  const spaces = (c.spaces && typeof c.spaces === 'object' ? c.spaces : {}) as Json;
  const def: RefineryDefinition = {
    connectionId: String(c.connectionId ?? ''),
    provider: String(c.provider ?? ''),
    since: String(c.since ?? ''),
    batchSize: Math.max(1, Math.min(50, num(c.batchSize, 10))),
    query: String(c.query ?? ''),
    organismId: String(c.organismId ?? ''),
    workspaceId: String(c.workspaceId ?? ''),
    thresholds: { clear: num(th.clear, 0.8), unclear: num(th.unclear, 0.5) },
    models: { text: String(models.text ?? ''), vision: String(models.vision ?? '') },
    classes,
    rules: Array.isArray(c.rules) ? c.rules as RefineryRule[] : [],
    spaces: { items: String(spaces.items ?? 'viesti'), events: String(spaces.events ?? 'tapahtuma') },
    app: String(c.app ?? htmlFilenameOf(prefix)),
    keepText: c.keepText === true,
  };
  const missing = [
    !def.connectionId && 'connectionId (the mailbox)', !def.organismId && 'organismId', !def.workspaceId && 'workspaceId',
    !def.since && 'since (the start date)', !def.classes.length && 'classes',
  ].filter(Boolean);
  if (missing.length) throw new RefineryError('INCOMPLETE_DEFINITION', 400, `The definition at ${prefix}.config is missing ${missing.join(', ')}.`);
  return def;
}

/**
 * Write one of the definition's own records. With `expectedVersion` (0: the record must not exist
 * yet) the write lands only on that version, and a conflict answers null; otherwise the stored
 * version is answered.
 */
async function writeOwn(deps: RefineryDeps, caller: RefineryCaller, key: string, value: unknown, expectedVersion?: number): Promise<number | null> {
  const r = await writeMemoryRecord({ storage: deps.storage, config: deps.config },
    { principal: caller.principal, targetGaii: caller.ownerGhii, scopes: caller.scopes, roles: caller.roles },
    { key, value, visibility: 'private', pipeline: 'refinery.run', ...(expectedVersion !== undefined ? { expectedVersion } : {}) });
  if (!r.ok && r.code === 'VERSION_CONFLICT' && expectedVersion !== undefined) return null;
  if (!r.ok) throw new RefineryError(r.code, r.status, r.message);
  return r.record.version;
}

/** The row's id: the provider and the mailbox's own message id, so the same mail is one row. */
export function rowIdOf(def: RefineryDefinition, messageId: string): string { return `${def.provider || 'mail'}:${messageId}`; }

function rowCaller(caller: RefineryCaller): RowCaller {
  return { principal: caller.principal, identity: caller.ownerGhii, owner: caller.owner, roles: caller.roles, scopes: caller.scopes, app: caller.appRef };
}

export interface Ctx { deps: RefineryDeps; caller: RefineryCaller; def: RefineryDefinition; conn: { config: AimeatConfig; storage: Storage; providers: ReturnType<typeof buildOutboundProviders>; key: Buffer } }
/** The batch itself: `mustBeThere` throws ACCOUNT_GONE when the account was erased since the batch started. */
interface BatchCtx extends Ctx { mustBeThere: () => Promise<void> }

async function read(ctx: Ctx, resource: string, params: Json): Promise<unknown> {
  const r = await readResource(ctx.conn as never, ctx.def.connectionId, resource, params);
  if (!r.ok) throw new RefineryError(r.code, r.status ?? 502, r.message ?? `The mailbox did not answer (${resource}).`);
  return (r as unknown as { data: unknown }).data;
}

async function classify(ctx: Ctx, msg: MailMessage): Promise<Json> {
  const rule = ruleFor(ctx.def.rules, msg);
  if (rule) return { klass: rule.klass, confidence: 1, by: 'rule', rule: `${rule.match} = ${rule.value}` };
  const criteria: Record<string, string> = {};
  for (const c of ctx.def.classes) criteria[c.id] = c.describe;
  criteria.NONE = 'None of the above, or nothing useful can be told from it.';
  // The addresses go before the text is cut, so the cut leaves no half of one.
  const body = redact(msg.text);
  const subj = redact(msg.subject);
  const r = await decideForOwner(ctx.deps.storage, ctx.deps.config,
    { gaii: ctx.caller.ownerGhii, principal: ctx.caller.principal, appRef: ctx.caller.appRef, appId: ctx.def.app, isOwner: ctx.caller.isOwner, limit: 'exempt' },
    {
      state: { from_domain: senderOf(msg).domain, subject: subj.text, text: body.text.slice(0, 6000), attachments: msg.attachments.map((a) => a.filename).join(', ').slice(0, 2000) },
      questions: { kind: { type: 'choice', instructions: 'Which kind of email message is this?', criteria } } as never,
      thresholds: { kind: ctx.def.thresholds.clear },
      subject: `${ctx.def.app}:${msg.id}`,
      gates: 'which queue an email message goes to',
    });
  const ans = (r.answers?.kind ?? {}) as unknown as Json;
  return {
    klass: ans.value, confidence: num(ans.confidence, 0), by: 'jev', decisionId: r.decision_id, model: r.model,
    keySource: r.key_source, probabilities: ans.probabilities ?? {}, scrubbed: r.scrub?.total ?? 0, redacted: body.n + subj.n,
    costUsd: r.usage?.cost_usd ?? null, cached: !!r.cached,
  };
}

/**
 * What chooses the model of an extraction, with files (`vision`) or without: as whoever runs the batch, the
 * app or agent that started it, under the owner's rules for it (services/ai/caller-context.ts; secaudit
 * 2026-10, AI-3).
 */
function extractionCall(ctx: Ctx, files: boolean) {
  const who = aiCallerFromCredential({ roles: ctx.caller.roles, app: ctx.caller.appRef }, ctx.caller.principal);
  return {
    model: (files ? ctx.def.models.vision : ctx.def.models.text) || undefined, appId: ctx.def.app,
    caller: who.caller, ...(who.agent ? { agent: who.agent } : {}), ...(who.verifiedApp ? { verifiedApp: who.verifiedApp } : {}),
  };
}

/** The models a message's attachments may reach: a text layer goes to the text call, a file to the one with files. */
function extractionModels(ctx: Ctx): ModelsOfCall {
  const { storage, config } = ctx.deps;
  return modelsOfCall(
    planOfAiCall(storage, config, ctx.caller.ownerGhii, extractionCall(ctx, false)),
    planOfAiCall(storage, config, ctx.caller.ownerGhii, { ...extractionCall(ctx, true), capability: 'files' }),
  );
}

/** Store the PDFs and pictures; a PDF's text layer is read here, a PDF with none goes to the model whole.
 *  Exported for the unit test of its classification check; runBatch is the caller. */
export async function readAttachments(ctx: Ctx, msg: MailMessage, models?: ModelsOfCall): Promise<{ text: string; fileKeys: string[]; stored: Json[] }> {
  const wanted = msg.attachments.filter((a) => /pdf|image\//i.test(a.mime) || /\.pdf$/i.test(a.filename)).slice(0, 4);
  const out = { text: '', fileKeys: [] as string[], stored: [] as Json[] };
  const taken = new Set<string>();
  const who = ctx.caller;
  const writer = {
    caller: callerFromAuth({ sub: who.principal, owner: who.owner, roles: who.roles, scopes: who.scopes }, ctx.deps.config.nodeId, ctx.deps.storage),
    ...(who.appRef ? { app: who.appRef } : {}),
  };
  for (const att of wanted) {
    // Stored as the connection's holder, the way aimeat_mail_read and the REST read store it. `taken`:
    // two files of one name in a message are two stored files.
    const s = await storeMailAttachment(ctx.conn as never, ctx.deps, ctx.caller.principal, ctx.def.connectionId,
      { message_id: msg.id, attachment_id: att.id, filename: att.filename, mime_type: att.mime }, writer, taken);
    if (!s.ok) { out.stored.push({ filename: att.filename, error: s.message }); continue; }
    const stored = s;
    // Its text goes to a model, so the file is read through readAiFile: useForAi refuses a file a
    // model may not read before a byte of it is extracted (TARGET-082 review). A refused attachment
    // is named on the row and left out of the extraction; the message is still filed.
    let file;
    try {
      file = await readAiFile(ctx.deps, callerReader(ctx), ctx.caller.principal, stored.key, { capability: 'refinery.extract', models });
    } catch (err) {
      if (!(err instanceof ClassificationError)) throw err;
      out.stored.push({ filename: att.filename, key: stored.key, mime: stored.mime_type, size: stored.size, error: `${err.code}: ${err.message}` });
      continue;
    }
    const kept: Json = { filename: att.filename, key: stored.key, mime: stored.mime_type, size: stored.size };
    out.stored.push(kept);
    if (!file) continue;
    const isPdf = /pdf/i.test(stored.mime_type) || /\.pdf$/i.test(att.filename);
    const text = isPdf ? await extractFileText(file.data, stored.mime_type, att.filename, { pdfLimits: pdfReadLimits(ctx.deps.config) }) : null;
    if (text && text.text.trim().length >= 40) {
      out.text += `\n--- ${att.filename} ---\n${text.text}`;
      // The text layer that went to the extraction, kept on the row when the definition asks for it.
      if (ctx.def.keepText) kept.text = text.text.slice(0, KEPT_TEXT_MAX);
    } else {
      // A PDF whose text read reached the node's limit: the row says so, and the file goes to the
      // model whole like a scan (file-text/pdf-bounded.ts).
      if (text?.limit && text.note) kept.text_not_read = text.note;
      out.fileKeys.push(stored.key);
    }
  }
  return out;
}

/** The classification reader of whoever runs the batch: what reaches a model is decided per file. */
function callerReader(ctx: Ctx) {
  return readerForCaller(ctx.deps, { gaii: ctx.caller.principal, owner: ctx.caller.owner, roles: ctx.caller.roles, scopes: ctx.caller.scopes });
}

async function extract(ctx: BatchCtx, cls: RefineryClass, msg: MailMessage, att: { text: string; fileKeys: string[] }, models: ModelsOfCall): Promise<Json> {
  const files = att.fileKeys.length
    ? await readCallFiles(ctx.deps, callerReader(ctx), ctx.caller.principal, att.fileKeys.map((k) => ({ storage_key: k })), undefined, models)
    : undefined;
  const ask = async () => {
    await ctx.mustBeThere();
    return completeForOwner(ctx.deps.storage, ctx.deps.config, ctx.caller.ownerGhii, {
      prompt: extractionPrompt(cls, msg, att.text, att.fileKeys.length), temperature: 0, files, besideRunning: true,
      ...extractionCall(ctx, !!files), models,
    });
  };
  let tries = 1;
  let r;
  try { r = await ask(); } catch (err) {
    // A provider's rate limit is a wait, not a verdict: one more try after a pause. Read from the code
    // every AI path answers it with (services/ai-record/errors.ts), not from the message's words, which
    // matched "limit" in any refusal that mentioned one (aiprov plan, A9).
    if ((err as { code?: unknown })?.code !== 'RATE_LIMITED') throw err;
    await new Promise((ok) => setTimeout(ok, 8000));
    tries = 2;
    r = await ask();
  }
  let fields = parseJsonAnswer(r.content);
  if (!fields) { tries += 1; r = await ask(); fields = parseJsonAnswer(r.content); }
  if (!fields) throw new RefineryError('NO_JSON', 502, 'The model did not answer with the fields as JSON.');
  // The record the extraction call minted. A workspace row has no provenance column, so the row's
  // extractor block names it, and a reader resolves it at /v1/provenance/{id} like any other.
  return { fields, model: r.model, tries, files: att.fileKeys.length, attachmentChars: att.text.length, redacted: promptRedactions(msg, att.text),
    ...(r.provenance ? { provenanceId: r.provenance.id } : {}) };
}

async function processOne(ctx: BatchCtx, run: RunState, id: string, tick: () => void): Promise<Json> {
  run.step = 'read'; tick();
  const msg = parseMessage(ctx.def.provider, await read(ctx, 'message', { id }));
  run.subject = msg.subject; run.step = 'classify'; tick();
  const cl = await classify(ctx, msg);
  const cls = cl.klass && cl.klass !== 'NONE' ? ctx.def.classes.find((c) => c.id === cl.klass) ?? null : null;
  const confidence = num(cl.confidence, 0);
  let att = { text: '', fileKeys: [] as string[], stored: [] as Json[] };
  let ex: Json | null = null;
  let error = '';
  if (cls && cls.process && confidence >= ctx.def.thresholds.unclear) {
    try {
      run.step = 'attach'; tick();
      const models = extractionModels(ctx);
      att = await readAttachments(ctx, msg, models);
      run.step = 'extract'; tick();
      ex = await extract(ctx, cls, msg, att, models);
    } catch (err) { error = (err as Error).message; }
  }
  // Erased while the models worked: no row is filed in the name.
  await ctx.mustBeThere();
  run.step = 'save'; tick();
  const fields = ex ? ex.fields as Json : null;
  const queue = queueFor(cls, confidence, fields, ctx.def.thresholds);
  const row: Json = {
    app: ctx.def.app, provider: ctx.def.provider, messageId: msg.id, date: msg.date, from: msg.from, sender: senderOf(msg).address, subject: msg.subject,
    snippet: msg.text.slice(0, 280), klass: cls ? cls.id : 'NONE', confidence, decisionId: cl.decisionId ?? '',
    queue, status: queue, type: cls ? cls.type : '', fields, error, attachments: att.stored, runId: run.id,
    processedAt: new Date().toISOString(), automated: true, by: run.by,
    classifier: { by: cl.by, rule: cl.rule ?? '', model: cl.model ?? '', keySource: cl.keySource ?? '', probabilities: cl.probabilities ?? {},
      scrubbed: cl.scrubbed ?? 0, redacted: cl.redacted ?? 0, costUsd: cl.costUsd ?? null, cached: !!cl.cached },
    extractor: ex ? { model: ex.model, tries: ex.tries, files: ex.files, attachmentChars: ex.attachmentChars, redacted: ex.redacted,
      ...(ex.provenanceId ? { provenanceId: ex.provenanceId } : {}) } : null,
    // The message's own text as the batch read it, when the owner's definition keeps it. A reader
    // tells a row with the text from an older one by `textKept`, not by the field being empty.
    ...(ctx.def.keepText ? { text: msg.text.slice(0, KEPT_TEXT_MAX), textKept: true } : {}),
  };
  const rc = rowCaller(ctx.caller);
  const filed = await appendRows(ctx.deps, rc, { organismId: ctx.def.organismId, wsId: ctx.def.workspaceId, space: ctx.def.spaces.items,
    // The date is the sender's text on some providers: one that is no date leaves the row the time it was filed.
    rows: [{ rowId: rowIdOf(ctx.def, msg.id), occurredAt: Number.isNaN(Date.parse(msg.date)) ? undefined : msg.date, body: row }], marksAsIntake: true });
  // A message from outside: the row's risk marks are written beside it, off this batch (content/risk-intake.ts).
  contentRiskAfterWrite(ctx.deps, { kind: 'row', org: ctx.def.organismId, ws: ctx.def.workspaceId, space: filed.namespace, id: rowIdOf(ctx.def, msg.id) },
    { point: 'intake', text: contentRiskTextOf(row) });
  await appendRows(ctx.deps, rc, { organismId: ctx.def.organismId, wsId: ctx.def.workspaceId, space: ctx.def.spaces.events,
    rows: [{ body: { app: ctx.def.app, kind: 'processed', message: rowIdOf(ctx.def, msg.id), subject: msg.subject, actor: 'automatic',
      at: new Date().toISOString(), detail: { queue, runId: run.id, classifier: row.classifier, extractor: row.extractor, error } } }] })
    // The row itself is the record; a log line that could not be written is said, not fatal.
    .catch((err: unknown) => logger.warn('refinery: the log row was not written', { message: rowIdOf(ctx.def, msg.id), error: String(err) }));
  return row;
}

/** Whether an earlier batch filed this message. Only "no such row" is a no; any other failure stops the batch. */
async function alreadyDone(ctx: Ctx, id: string): Promise<boolean> {
  try {
    // Bookkeeping, not a read for anyone: a system reader, so a labelled row still counts as filed.
    await readRow(ctx.deps, rowCaller(ctx.caller), ctx.def.organismId, ctx.def.workspaceId, ctx.def.spaces.items, rowIdOf(ctx.def, id),
      systemReader(ctx.deps, ctx.caller.principal));
    return true;
  } catch (err) {
    if (err instanceof WorkspaceRowError && err.code === 'NOT_FOUND') return false;
    throw err;
  }
}

/**
 * A failure that is this message's own and comes back at every try: it is larger than the node reads
 * or than one row holds, or the mailbox has it no more. Anything else (no model key, the mailbox or
 * the model refusing, a workspace that is gone) can be the batch's, and is over once it is fixed.
 */
function isMessagesOwnFault(err: unknown): boolean {
  if (err instanceof RefineryError) return err.code === 'TOO_LARGE' || (err.code === 'PROVIDER_ERROR' && err.status === 404);
  return err instanceof WorkspaceRowError && err.code === 'ROW_TOO_LARGE';
}

/** What a batch asks of the agent or app that started it, and what is said when it stops for one. */
const STARTER_TERMS: StarterTerms = {
  needs: REFINERY_RUN_NEEDS,
  after: {
    reactivated: 'What was filed stays. Start a batch again after the operator reactivates it.',
    gone: 'What was filed stays, and the rest is not read yet: a new batch takes it.',
    lost: 'What was filed stays. Give the permission again and start a batch for the rest.',
  },
};

/**
 * Run one batch: the next page from where the last one stopped, or exactly `messageIds` (a rerun,
 * which processes them again even when they have rows). `onProgress` is called at every step.
 */
export async function runBatch(
  deps: RefineryDeps, caller: RefineryCaller, prefix: string,
  opts: { run: RunState; messageIds?: string[]; onProgress?: (run: RunState) => void },
): Promise<RunState> {
  const run = opts.run;
  const tick = () => { if (opts.onProgress) opts.onProgress(run); };
  const key = requireEncryptionKey(deps.config);
  if (!key) throw new RefineryError('NO_ENCRYPTION_KEY', 503, 'This node has no encryption key, so it cannot use a connection.');
  const def = await loadDefinition(deps.storage, caller.ownerGhii, prefix);
  // A CONNECTION BELONGS TO THE EXACT PRINCIPAL (mcp/connections.ts): the owner and their apps read
  // the owner's mailbox, and an agent reads only a mailbox it connected itself.
  const owns = await requireOwnConnection(deps.storage, caller.principal, def.connectionId);
  if (!owns) throw new RefineryError('NOT_FOUND', 404, 'The mailbox the definition names is not one of your connections. An agent runs a definition that names a mailbox the agent connected itself.');
  // A batch works for minutes, and the account can be erased meanwhile (ai/account-watch.ts). One watch
  // for the batch: each call watches only itself, so the next message would start with no account and
  // be recorded under the freed name.
  const account = watchAccount(deps.storage, caller.ownerGhii);
  const mustBeThere = async (): Promise<void> => {
    if (await account.gone()) throw new RefineryError(ACCOUNT_GONE, 410, 'The account was removed while the batch ran, so the batch stopped and filed nothing more.');
  };
  const ctx: BatchCtx = { deps, caller, def, mustBeThere, conn: { config: deps.config, storage: deps.storage, providers: buildOutboundProviders(deps.config), key } };

  let ids: string[];
  let cursorClaim: { prior: Json; version: number } | null = null;
  run.step = 'list'; tick();
  if (opts.messageIds?.length) {
    ids = opts.messageIds.slice(0, 50);
  } else {
    const rec = await deps.storage.getMemory(caller.ownerGhii, `${prefix}.cursor`);
    const c = (rec?.value && typeof rec.value === 'object' ? rec.value : {}) as Json;
    const cursor: Json = c.since === def.since && c.query === def.query ? c : { since: def.since, query: def.query, page: '' };
    const p: Json = { limit: def.batchSize };
    if (cursor.page) p.page_token = cursor.page;
    if (isGraph(def.provider)) { if (def.query) p.query = def.query; else p.filter = `receivedDateTime ge ${def.since}T00:00:00Z`; }
    else p.query = `after:${def.since.replace(/-/g, '/')} ${def.query}`.trim();
    const page = listPage(def.provider, await read(ctx, 'messages', p));
    ids = page.ids;
    // THE PAGE IS CLAIMED before any of its messages is processed: the cursor moves on the version
    // that was read, so of two batches that read the same cursor one goes on and the other stops here.
    const claimed = await writeOwn(deps, caller, `${prefix}.cursor`, { ...cursor, page: page.next }, rec?.version ?? 0);
    if (claimed === null) {
      throw new RefineryError('BATCH_BUSY', 409, 'Another batch of this definition took the same page of mail at the same moment and is working through it. Run the next batch when it has finished.');
    }
    cursorClaim = { prior: cursor, version: claimed };
  }
  // Puts the cursor back where it was, on the claim's version, so the same page is read again.
  const giveBackPage = async (): Promise<void> => {
    if (cursorClaim) await writeOwn(deps, caller, `${prefix}.cursor`, cursorClaim.prior, cursorClaim.version);
  };
  run.n = ids.length; tick();
  const failed: Array<{ id: string; message: string }> = [];
  let ownFaults = 0;
  /** Why the batch ends before its last message, when its starter may not go on. */
  let stopped = '';
  try {
    for (const id of ids) {
      // WHO STARTED IT IS ASKED AGAIN before each message, as before each item of a decision run. What the
      // owner took from an agent since the start is taken here too; the batch's own records (the cursor, the
      // history) are written with `caller`, as the start was.
      const now = await starterNow(deps.storage, {
        ownerGhii: caller.ownerGhii, principal: caller.principal, inPerson: caller.isOwner, startedAt: run.startedAt, ...(caller.appRef ? { appRef: caller.appRef } : {}),
      }, STARTER_TERMS);
      if ('stop' in now) { stopped = now.stop; break; }
      ctx.caller = now.scopes ? { ...caller, scopes: intersectScopes(caller.scopes, now.scopes) } : caller;
      run.i += 1; run.subject = ''; tick();
      if (!opts.messageIds?.length && await alreadyDone(ctx, id)) { run.counts.skipped_seen += 1; continue; }
      try {
        const row = await processOne(ctx, run, id, tick);
        run.counts.seen += 1;
        const k = ({ selkea: 'clear', epaselva: 'unclear', kelvoton: 'bad', ohitettu: 'skip' } as Record<string, keyof RunState['counts']>)[String(row.queue)];
        if (k) run.counts[k] += 1;
        run.rows.unshift({ rowId: rowIdOf(def, String(row.messageId)), queue: row.queue as Queue, subject: String(row.subject), klass: String(row.klass) });
      } catch (err) {
        await mustBeThere();
        const message = err instanceof RefineryError ? `${err.code}: ${err.message}` : String((err as Error)?.message ?? err);
        // A MESSAGE THAT ALWAYS FAILS IS FILED, ALSO WHEN IT IS THE ONLY ONE: given back, its page would
        // be read and fail again at every batch, and no later mail would be reached. One that cannot be
        // filed either counts as the batch's failure.
        if (cursorClaim && isMessagesOwnFault(err) && await fileFailure(ctx, run, id, message)) ownFaults += 1;
        else failed.push({ id, message });
      }
      tick();
    }
  } catch (err) {
    if (!(await account.gone())) await giveBackPage();
    throw err;
  }
  await mustBeThere();
  // EVERY OTHER MESSAGE FAILED: the cause is the batch's (no model key, the mailbox refusing), not the
  // mail's. Nothing more is filed and the cursor goes back, so the same page is read again once it is fixed.
  const allFailed = !stopped && failed.length > 0 && run.counts.seen === 0;
  if (stopped) {
    // The rows filed so far stay, and the page is read again: the next batch skips them and takes the
    // rest, the messages that failed here among them.
    await giveBackPage();
  } else if (!allFailed) {
    // Some failed among ones that worked: each is filed as Unclear with its error, so a person sees
    // it and can run it again, and the cursor stays past it.
    for (const f of failed) await fileFailure(ctx, run, f.id, f.message);
  } else {
    await giveBackPage();
  }
  const entry = { id: run.id, at: run.startedAt, count: run.counts.seen, counts: run.counts, failed: failed.length + ownFaults,
    ...(stopped ? { error: stopped } : allFailed ? { error: failed[0].message } : {}), textModel: def.models.text || 'default', by: run.by };
  // Prepended to the runs list as stored, on its version; read again when another batch wrote first.
  for (let attempt = 0; ; attempt++) {
    const runsRec = await deps.storage.getMemory(caller.ownerGhii, `${prefix}.runs`);
    const runs = Array.isArray(runsRec?.value) ? runsRec!.value as Json[] : [];
    runs.unshift(entry);
    if (await writeOwn(deps, caller, `${prefix}.runs`, runs.slice(0, 50), runsRec?.version ?? 0) !== null) break;
    if (attempt >= CAS_ATTEMPTS - 1) throw new RefineryError('VERSION_CONFLICT', 409, 'The run history changed under every attempt to add this run to it.');
  }
  if (stopped) throw new RefineryError('BATCH_STOPPED', 409, stopped);
  if (allFailed) throw new RefineryError('BATCH_FAILED', 502, `${ownFaults ? `${ownFaults} filed as Unclear, and all the other ${failed.length} messages failed, so the` : `All ${failed.length} messages failed, so nothing was filed and the`} next batch starts from the same place. The first error: ${failed[0].message}`);
  return run;
}

/** A message that failed and is not read again by itself: an Unclear row saying why, so it can be run again. False when the row could not be written. */
async function fileFailure(ctx: Ctx, run: RunState, id: string, message: string): Promise<boolean> {
  const rowId = rowIdOf(ctx.def, id);
  try {
    await appendRows(ctx.deps, rowCaller(ctx.caller), { organismId: ctx.def.organismId, wsId: ctx.def.workspaceId, space: ctx.def.spaces.items,
      rows: [{ rowId, body: {
        app: ctx.def.app, provider: ctx.def.provider, messageId: id, date: '', from: '', subject: '', snippet: '', klass: 'ERROR', confidence: 0,
        decisionId: '', queue: 'epaselva', status: 'epaselva', type: '', fields: null, error: message, attachments: [], runId: run.id,
        processedAt: new Date().toISOString(), automated: true, by: run.by, classifier: null, extractor: null,
      } }] });
    run.counts.unclear += 1;
    run.rows.unshift({ rowId, queue: 'epaselva', subject: `(${message})`, klass: 'ERROR' });
    return true;
  } catch (err) {
    logger.warn('refinery: the row of a failed message was not written', { message: rowId, error: String(err) });
    run.rows.unshift({ rowId, queue: 'epaselva', subject: `(${message}; not filed: ${(err as Error).message})`, klass: 'ERROR' });
    return false;
  }
}
