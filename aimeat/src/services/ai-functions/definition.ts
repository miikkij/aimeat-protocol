/**
 * @file src/services/ai-functions/definition.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI function IS: the definition a caller writes, the record the node keeps,
 *   and the one check that turns a request body into a definition or a refusal.
 *
 *   An AI function is a named, versioned unit of AI work that a person, an agent or an app calls by
 *   name. It is a contract (input shape, output shape, who runs it, who pays, what it may show) around
 *   a body the node already runs. Design spec: Development workspace doc-mxjp18xajruw (APPROVED
 *   2026-12-12); the six decision records on Lifecycle Central under area ai-functions.
 *
 *   A FIELD IS TAKEN ONLY WHEN THE NODE ENFORCES IT. A field the node would store and not enforce is
 *   a promise nobody keeps, so a field of a later phase is refused with the phase it arrives in
 *   (outside content, phase 4; a buyer as payer, phase 5). Who pays, in whose name it runs, the
 *   openness level, the floor, grants, bindings and the quota are phase 3's (contract.ts).
 *
 *   THE BODY (phase 2) is one of three things the node already runs: a prompt (one model call through
 *   the same completion path as the workflow `ai` step), a workflow of the owner's (a run of one saved
 *   version, whose output key the function reads when the run ends), or an extension action. `calls`
 *   is the lock: every function the body calls, at the version it was tested with. A body calls no
 *   function its definition does not name, so the dependencies a card shows are the ones that run.
 *
 *   Pure: it reads no storage, so the doors, the store and the unit tests share it.
 * @structure AiFunctionDefinition · AiFunctionVersion · KeptWord · AiFunctionRecord · FUNCTION_NAME_RE ·
 *   LIMITS · checkDefinition(raw) · compareSemver(a, b) · functionRef(owner, name) · parseFunctionRef(ref)
 * @usage
 *   const checked = checkDefinition(body.function, { name: body.name, summary: body.summary, ... });
 *   if (!checked.ok) return refuse(400, checked.code, checked.message);
 * @version-history
 *   2026-12-25 — A version keeps the words its action began to ask after it was published (`keptWords`).
 *   2026-12-22 — A version keeps when its grants were given (`grantedAt`, grantedAtOf), for one an update plan published (security review portion 33, F-9036d5c202).
 *   v1.4.0 — 2026-12-13 — Phase 5: `sale`, the price of a sold function (payers buyer; contract.ts).
 *   v1.3.0 — 2026-12-12 — Phase 4: dataMap, aiAct and externalContent (compliance.ts); no field waits for a later phase but a buyer payer.
 *   v1.2.0 — 2026-12-12 — Phase 3: payers, runAs, openness levels, floor, grants, bindings and quota
 *     (contract.ts), and a pinned provider and model in `ai`.
 *   v1.1.0 — 2026-12-12 — Phase 2: body kinds workflow and extension, `calls` (the lock of the
 *     functions the body calls) and `limits` (depth, time, the chain's cost ceiling); withDefaults
 *     reads a phase-1 version as one with no calls and the default limits.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1, wish-teko-lyfunktiot-nimetty-sopimus-kehotteen-ty-nkulun-tai-laaj).
 */
import { validateSchemaItself, exceedsMaxDepth } from '../schema-validator.js';
import { logger } from '../../utils/logger.js';
import {
  checkContract, contractDefaults,
  type FunctionFloor, type FunctionOpenness, type FunctionPayers, type FunctionQuota, type FunctionRunAs, type FunctionSale, type FunctionVisibility,
} from './internal/contract.js';
import { checkCompliance, type FunctionAiAct, type FunctionDataMap } from './internal/compliance.js';

/** A function's own name: what its id and its record key are made of. */
export const FUNCTION_NAME_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const SEMVER_RE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The bounds every definition is held to. Exported for the unit tests and the tool descriptions. */
export const LIMITS = Object.freeze({
  titleChars: 120,
  summaryChars: 1000,
  situationChars: 500,
  licenseChars: 80,
  promptChars: 20_000,
  schemaBytes: 32 * 1024,
  schemaDepth: 12,
  /** The longest TTL a cached result may have: 30 days. */
  cacheTtlMaxSeconds: 30 * 24 * 3600,
  outputTokensMax: 16_000,
  /** How many versions a record keeps for callers who pinned one. */
  versionsKept: 20,
  tagsMax: 20,
  /** How many functions one definition may call. */
  callsMax: 20,
  /** How deep a chain of functions may go: the default, and the most a definition may ask. */
  depthDefault: 4,
  depthMax: 8,
  /** How long one run may take, the internal calls included, in milliseconds. */
  timeoutDefaultMs: 120_000,
  timeoutMinMs: 1_000,
  timeoutMaxMs: 300_000,
  /** The highest cost ceiling a definition may name for its whole chain, in USD. */
  costCeilingMaxUsd: 100,
});

/** A workflow id, as the workflow store takes it (models/workflow-schemas.ts WORKFLOW_ID_RE). */
const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]$/;
/** An extension name, `name` or `<owner>/<name>`, as an AI provider record takes it (ai/providers.ts). */
const EXTENSION_NAME_RE = /^(?:[a-z0-9][a-z0-9-]{0,62}[a-z0-9]\/)?[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/;
const ACTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
/** An output key template: a memory key with `{var}` placeholders. */
const OUTPUT_KEY_RE = /^[A-Za-z0-9{}][A-Za-z0-9._{}:-]{0,299}$/;

export type { OpennessLevel } from './internal/contract.js';

/**
 * What runs. `prompt`: one model call. `workflow`: one run of the owner's workflow at a saved
 * version, started with the input's fields as its variables; when the run ends green, the record at
 * `outputKey` (templated with the run's variables, `{run}` included) is the output. `extension`: one
 * action of an extension installed in the owner's account, with the input as its input.
 */
export type FunctionBody =
  | { kind: 'prompt'; prompt: string }
  | { kind: 'workflow'; workflow: string; version: number; outputKey: string }
  | { kind: 'extension'; extension: string; action: string };

/** One function the body calls, at the version its tests passed with: the lock. */
export interface FunctionCall { function: string; version: string }

export interface FunctionLimits {
  /** How many functions deep the chain below this one may go. */
  maxDepth: number;
  /** How long the whole run may take. */
  timeoutMs: number;
  /** The most the whole chain may cost in one run, in USD. Left out: no ceiling of its own. */
  maxCostUsdPerRun?: number;
}

/** One version of a function: everything a run needs. */
export interface AiFunctionDefinition {
  /** The function's own name; with the owner it makes the id `aifn:<owner>/<name>`. */
  name: string;
  /** What a person sees as the action: "Pisteytä tarjous". */
  title: string;
  /** One paragraph: what it does. */
  summary: string;
  /** The situation it is for, which search and a builder read. */
  situation?: string;
  version: string;
  license?: string;
  /** JSON Schema of the input object. */
  input: Record<string, unknown>;
  /** JSON Schema of the output object the run must return. */
  output: Record<string, unknown>;
  body: FunctionBody;
  /** The functions the body calls, each at its locked version. Empty for a prompt. */
  calls: FunctionCall[];
  limits: FunctionLimits;
  /**
   * `role` left out runs on the payer's default model; a named role is one of the payer's AI roles.
   * `provider` and `model` pin the model (a closed function's mode): only that provider is tried.
   */
  ai: { role?: string; maxOutputTokens?: number; provider?: string; model?: string };
  /** 0 is no cache. A cached result is per caller (decision-ai-functions-a-per-caller-cache-...). */
  cache: { ttlSeconds: number };
  /** Who pays, in whose name it runs, how open it is, its floor, who may use it, its quota (contract.ts). */
  payers: FunctionPayers;
  runAs: FunctionRunAs;
  openness: FunctionOpenness;
  floor?: FunctionFloor;
  visibility: FunctionVisibility;
  quota?: FunctionQuota;
  /** A sold function's price per run (payers buyer; sale.ts and the exchange listing). */
  sale?: FunctionSale;
  /** What it says about its data and purpose, and whether it reads outside content (compliance.ts, phase 4). */
  dataMap?: FunctionDataMap;
  aiAct?: FunctionAiAct;
  externalContent: boolean;
  tags: string[];
}

/** A version as the record keeps it. */
export interface AiFunctionVersion {
  version: string;
  def: AiFunctionDefinition;
  publishedAt: string;
  /** The principal that wrote this version. An update plan's version keeps the writer of the one it copies. */
  publishedBy: string;
  /** An update plan's version: when its grants were given, which is when the version it copies was published. */
  grantedAt?: string;
  /**
   * Words this version holds in its owner's name beside its runAs.ownerScopes: what its extension action
   * asks since 2026-12-25 and did not ask when the version was published. Written once, by the step
   * caller-words-keep.ts; an update plan's version keeps those of the one it copies.
   */
  keptWords?: KeptWord[];
}

/** A word a version kept, and whether the agent that wrote the version held it then: that one ends with the agent's own (run.ts ownerWordsNow). */
export interface KeptWord { word: string; writerHeld: boolean }

/** When a version's grants were given: a name in them holds only for the account that held it then. */
export const grantedAtOf = (v: Pick<AiFunctionVersion, 'publishedAt' | 'grantedAt'>): string => v.grantedAt ?? v.publishedAt;

/** The one record per function, in the owner's service namespace under `aifn.<name>`. */
export interface AiFunctionRecord {
  spec: 'aimeat.ai-function/v1';
  name: string;
  /** The owner account (GHII) the function belongs to. */
  ownerGhii: string;
  /** The version a caller gets when it pins none. */
  current: string;
  /** Newest first, at most LIMITS.versionsKept. */
  versions: AiFunctionVersion[];
  createdAt: string;
  updatedAt: string;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };

const bad = (message: string, code = 'INVALID_INPUT'): Checked<never> => ({ ok: false, status: 400, code, message });

/** The id of a function, which is also its capability id and its source ref. */
export function functionRef(ownerName: string, name: string): string {
  return `aifn:${ownerName}/${name}`;
}

/** The owner name and function name an id names, or null when it is not a function id. */
export function parseFunctionRef(ref: string): { ownerName: string; name: string } | null {
  const m = /^aifn:([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{1,59})$/.exec(ref);
  return m ? { ownerName: m[1]!, name: m[2]! } : null;
}

/** -1, 0 or 1 as `a` is lower, equal or higher than `b`; both are checked semver strings. */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]! ? -1 : 1;
  }
  return 0;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function str(v: unknown, field: string, max: number, required: boolean): Checked<string | undefined> {
  if (v === undefined || v === null || v === '') {
    return required ? bad(`${field} is required.`) : { ok: true, value: undefined };
  }
  if (typeof v !== 'string') return bad(`${field} is a string.`);
  const t = v.trim();
  if (!t && required) return bad(`${field} is required.`);
  if (t.length > max) return bad(`${field} is at most ${max} characters.`);
  return { ok: true, value: t || undefined };
}

/** A JSON Schema of an object that the shared validator can compile, inside the size bounds. */
function objectSchema(v: unknown, field: string): Checked<Record<string, unknown>> {
  if (!isObj(v)) return bad(`${field} is a JSON Schema object.`);
  let size: number;
  try {
    size = JSON.stringify(v).length;
  } catch (err) {
    logger.debug('ai-function definition: a schema that does not serialise is refused', { field, error: String(err) });
    return bad(`${field} does not serialise as JSON.`);
  }
  if (size > LIMITS.schemaBytes) return bad(`${field} is at most ${LIMITS.schemaBytes / 1024} kB.`);
  if (exceedsMaxDepth(v, LIMITS.schemaDepth)) return bad(`${field} is nested at most ${LIMITS.schemaDepth} levels.`);
  if (v.type !== 'object') return bad(`${field}.type is "object": a function takes one input object and returns one output object.`);
  const why = validateSchemaItself(v);
  if (why) return bad(`${field} is not a JSON Schema the node can compile: ${why}`);
  return { ok: true, value: v };
}

/**
 * Fields of the spec that later phases enforce. A body that sets one to anything but its phase-1
 * default is refused with the phase that brings it, so nothing is stored that the node does not do.
 */
function laterPhaseRefusal(raw: Record<string, unknown>): Checked<never> | null {
  const later: Array<[string, (v: unknown) => boolean, string]> = [];
  for (const [field, set, phase] of later) {
    if (raw[field] !== undefined && set(raw[field])) {
      return bad(`function.${field} arrives in ${phase}. Leave it out for now.`, 'NOT_YET_SUPPORTED');
    }
  }
  return null;
}

/** The body a request names: a prompt (`prompt` beside the body, or `body.prompt`), a workflow or an extension action. */
function checkBody(raw: Record<string, unknown>): Checked<FunctionBody> {
  const b = isObj(raw.body) ? raw.body : { kind: 'prompt', prompt: raw.prompt };
  const kind = b.kind ?? 'prompt';
  if (kind === 'prompt') {
    const prompt = str(b.prompt ?? raw.prompt, 'function.prompt', LIMITS.promptChars, true);
    if (!prompt.ok) return prompt;
    return { ok: true, value: { kind: 'prompt', prompt: prompt.value! } };
  }
  if (kind === 'workflow') {
    if (typeof b.workflow !== 'string' || !WORKFLOW_ID_RE.test(b.workflow)) return bad('function.body.workflow is the id of one of your workflows.');
    const version = b.version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      return bad('function.body.version is the saved version of the workflow the function runs (a whole number from 1): a function runs the version its tests passed with.');
    }
    const outputKey = b.output_key ?? b.outputKey;
    if (typeof outputKey !== 'string' || !OUTPUT_KEY_RE.test(outputKey)) {
      return bad('function.body.output_key is the memory key the workflow writes its result to, with {run} in it, for example fn.rate-offer.{run}.result.');
    }
    // Every run of the body is its own run, so its result is its own key: two calls at once never read each other's answer.
    if (!outputKey.includes('{run}')) return bad('function.body.output_key holds {run}, so two runs of the function never read each other\'s result.');
    return { ok: true, value: { kind: 'workflow', workflow: b.workflow, version, outputKey } };
  }
  if (kind === 'extension') {
    if (typeof b.extension !== 'string' || !EXTENSION_NAME_RE.test(b.extension)) return bad('function.body.extension is the name of an extension installed in your account.');
    if (typeof b.action !== 'string' || !ACTION_ID_RE.test(b.action)) return bad('function.body.action is the id of one of the extension\'s actions.');
    return { ok: true, value: { kind: 'extension', extension: b.extension, action: b.action } };
  }
  return bad('function.body.kind is prompt, workflow or extension.');
}

/** The lock: every function the body calls, at the version it was tested with. */
function checkCalls(v: unknown): Checked<FunctionCall[]> {
  if (v === undefined || v === null) return { ok: true, value: [] };
  if (!Array.isArray(v) || v.length > LIMITS.callsMax) return bad(`function.calls is a list of at most ${LIMITS.callsMax} { function, version }.`);
  const out: FunctionCall[] = [];
  for (const [i, c] of v.entries()) {
    if (!isObj(c) || typeof c.function !== 'string' || !parseFunctionRef(c.function)) {
      return bad(`function.calls[${i}].function is a function id, aifn:<owner>/<name>.`);
    }
    if (typeof c.version !== 'string' || !SEMVER_RE.test(c.version)) return bad(`function.calls[${i}].version is the version the call is locked to, MAJOR.MINOR.PATCH.`);
    if (out.some(o => o.function === c.function)) return bad(`function.calls names ${c.function} twice. One function is locked to one version.`);
    out.push({ function: c.function, version: c.version });
  }
  return { ok: true, value: out };
}

function checkLimits(v: unknown): Checked<FunctionLimits> {
  const l = isObj(v) ? v : {};
  const depth = l.maxDepth ?? LIMITS.depthDefault;
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1 || depth > LIMITS.depthMax) {
    return bad(`function.limits.maxDepth is a whole number from 1 to ${LIMITS.depthMax}: how many functions deep the chain below this one may go.`);
  }
  const timeout = l.timeoutMs ?? LIMITS.timeoutDefaultMs;
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < LIMITS.timeoutMinMs || timeout > LIMITS.timeoutMaxMs) {
    return bad(`function.limits.timeoutMs is a whole number from ${LIMITS.timeoutMinMs} to ${LIMITS.timeoutMaxMs}.`);
  }
  const cost = l.maxCostUsdPerRun;
  if (cost !== undefined && (typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0 || cost > LIMITS.costCeilingMaxUsd)) {
    return bad(`function.limits.maxCostUsdPerRun is a number above 0 and at most ${LIMITS.costCeilingMaxUsd}: the most the whole chain may cost in one run, in USD.`);
  }
  return { ok: true, value: { maxDepth: depth, timeoutMs: timeout, ...(cost !== undefined ? { maxCostUsdPerRun: cost } : {}) } };
}

/** A stored version as phase 2 reads it: a phase-1 version has no calls and the default limits. */
export function withDefaults(def: AiFunctionDefinition): AiFunctionDefinition {
  const d = def as Partial<AiFunctionDefinition> & AiFunctionDefinition;
  const base = contractDefaults();
  return {
    ...d,
    calls: Array.isArray(d.calls) ? d.calls : [],
    limits: d.limits ?? { maxDepth: LIMITS.depthDefault, timeoutMs: LIMITS.timeoutDefaultMs },
    payers: d.payers ?? base.payers,
    runAs: d.runAs ?? base.runAs,
    openness: { ...base.openness, ...(d.openness ?? {}) },
    visibility: d.visibility ?? base.visibility,
    externalContent: d.externalContent === true,
  };
}

/**
 * The definition a request asks for, or the reason it cannot be one. `head` carries the capability
 * fields a door takes beside `function` (name, summary, schemas, tags), so a caller may write the
 * contract in the capability's own words and only the body in `function`.
 */
export function checkDefinition(
  raw: unknown,
  head: { name?: unknown; title?: unknown; summary?: unknown; inputSchema?: unknown; outputSchema?: unknown; tags?: unknown } = {},
): Checked<AiFunctionDefinition> {
  if (!isObj(raw)) return bad('function is an object: { name, version, prompt, input, output, ... }.');
  const later = laterPhaseRefusal(raw);
  if (later) return later;

  const name = str(raw.name ?? head.name, 'function.name', 60, true);
  if (!name.ok) return name;
  if (!FUNCTION_NAME_RE.test(name.value!)) {
    return bad('function.name is 2 to 60 lowercase letters, digits and hyphens, starting with a letter or a digit (rate-offer).');
  }
  const title = str(raw.title ?? head.title ?? name.value, 'function.title', LIMITS.titleChars, true);
  if (!title.ok) return title;
  const summary = str(raw.summary ?? head.summary, 'function.summary', LIMITS.summaryChars, true);
  if (!summary.ok) return summary;
  const situation = str(raw.situation, 'function.situation', LIMITS.situationChars, false);
  if (!situation.ok) return situation;
  const license = str(raw.license, 'function.license', LIMITS.licenseChars, false);
  if (!license.ok) return license;

  const version = str(raw.version, 'function.version', 20, true);
  if (!version.ok) return version;
  if (!SEMVER_RE.test(version.value!)) return bad('function.version is a semantic version: MAJOR.MINOR.PATCH, for example 1.0.0.');

  const input = objectSchema(raw.input ?? head.inputSchema, 'function.input');
  if (!input.ok) return input;
  const output = objectSchema(raw.output ?? head.outputSchema, 'function.output');
  if (!output.ok) return output;

  const body = checkBody(raw);
  if (!body.ok) return body;
  const calls = checkCalls(raw.calls);
  if (!calls.ok) return calls;
  if (calls.value.length > 0 && body.value.kind === 'prompt') {
    return bad('function.calls is for a workflow or an extension body: a prompt makes one model call and calls no function.');
  }
  const limits = checkLimits(raw.limits);
  if (!limits.ok) return limits;

  const aiRaw = isObj(raw.ai) ? raw.ai : {};
  // No role is the caller's default model, as a plain AI call has it. A named role must be one the
  // caller has: a role nobody configured is refused by the planner at run time with its fix.
  const role = aiRaw.role;
  if (role !== undefined && (typeof role !== 'string' || !ROLE_RE.test(role))) return bad('function.ai.role is the id of one of your AI roles (execution, reasoning or one you made). Leave it out to run on the caller\'s default model.');
  let maxOutputTokens: number | undefined;
  if (aiRaw.maxOutputTokens !== undefined) {
    const n = aiRaw.maxOutputTokens;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 16 || n > LIMITS.outputTokensMax) {
      return bad(`function.ai.maxOutputTokens is a whole number from 16 to ${LIMITS.outputTokensMax}.`);
    }
    maxOutputTokens = n;
  }
  // A pinned model: the provider (one of the payer's provider ids or types) and the model it names.
  const provider = aiRaw.provider;
  const model = aiRaw.model;
  if (provider !== undefined && (typeof provider !== 'string' || !ROLE_RE.test(provider))) return bad('function.ai.provider is a provider id or type of the payer (openrouter, or one of their own).');
  if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(model))) return bad('function.ai.model is the model id as its provider names it.');
  if ((provider === undefined) !== (model === undefined)) return bad('function.ai.provider and function.ai.model go together: a pinned model names both.');

  const contract = checkContract(raw);
  if (!contract.ok) return contract;
  const compliance = checkCompliance(raw);
  if (!compliance.ok) return compliance;

  const cacheRaw = isObj(raw.cache) ? raw.cache : {};
  const ttl = cacheRaw.ttlSeconds === undefined ? 0 : cacheRaw.ttlSeconds;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 0 || ttl > LIMITS.cacheTtlMaxSeconds) {
    return bad(`function.cache.ttlSeconds is a whole number from 0 (no cache) to ${LIMITS.cacheTtlMaxSeconds} (30 days).`);
  }

  const tagsRaw = raw.tags ?? head.tags ?? [];
  if (!Array.isArray(tagsRaw) || tagsRaw.length > LIMITS.tagsMax || tagsRaw.some(t => typeof t !== 'string' || !t || t.length > 60)) {
    return bad(`function.tags is a list of at most ${LIMITS.tagsMax} words of at most 60 characters.`);
  }

  return {
    ok: true,
    value: {
      name: name.value!, title: title.value!, summary: summary.value!,
      ...(situation.value ? { situation: situation.value } : {}),
      version: version.value!,
      ...(license.value ? { license: license.value } : {}),
      input: input.value, output: output.value,
      body: body.value, calls: calls.value, limits: limits.value,
      ai: {
        ...(typeof role === 'string' ? { role } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(typeof provider === 'string' && typeof model === 'string' ? { provider, model } : {}),
      },
      cache: { ttlSeconds: ttl },
      ...contract.value,
      ...compliance.value,
      tags: [...new Set(tagsRaw as string[])],
    },
  };
}
