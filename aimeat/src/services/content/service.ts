/**
 * @file src/services/content/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content class capability as every surface calls it: the REST routes
 *   (routes/content.ts) and the MCP tools (mcp/content.ts) parse their own input and render their own
 *   answer, and everything between (the permission words, the input checks, which call does the
 *   work) is here once (CLAUDE.md, Backend: one capability, one implementation).
 *
 *   PERMISSION WORDS. Reading an item's facts or text needs the word that reads the item itself
 *   (storage:read for a file, memory:read for a memory record), and is answered only for an item the
 *   caller may see at that moment (item-access.ts). Running a stage that calls a model
 *   needs ai:use as well, because it spends the owner's AI allowance. Changing the settings, a class
 *   or a proposal needs memory:write-reserved, as the AI policy does (routes/ai-policy.ts): the
 *   settings decide what spends the owner's key. The account holder in person holds every word.
 *   A visitor from another node is refused: the facts are a local account's own.
 * @structure parseSource · factsFor · factsViewFor · textFor · inspectFor · correctFor · scanFor · scanStatusFor · settingsFor ·
 *   updateSettingsFor · classesFor · setClassFor · removeClassFor · proposalsFor · decideProposalFor ·
 *   ontologyFor · overviewFor · listFactsFor · riskItemsFor · acceptFor · unacceptFor · releaseFor · RESERVED_WORD
 * @usage const out = await inspectFor(deps, caller, { source: { kind: 'file', key: 'a.pdf' } });
 * @version-history
 *   2026-12-29 — inspectFor answers the facts only to a caller the facts read answers (inspectedAsSeen);
 *     the inspection itself is made and kept as before (f-file-reference-read-regulated-whole).
 *   2026-12-27 — listFactsFor takes the workspace loader from its caller (folder boundaries).
 *   2026-12-24 — scanFor takes the app that asks: its scan ends with its permission, and its start of a scan
 *     that calls a model counts one AI call.
 *   2026-12-23 — unacceptFor takes the content hash, as accept and release do.
 *   2026-12-23 — correctFor hands the app that asks to the correction, which names it as the reviewer of the
 *     model's decision (coherence review of portion 42, C2).
 *   2026-12-23 — The facts, the kept text, a correction, the list, the marked items, the proposals and a
 *     scan's state are answered under the item's own read rule, asked at the read (item-access.ts,
 *     marked-item-access.ts); a scan with keys beside memory_prefix asks storage:read too (security
 *     review portion 41, F-833d3bb048, F-9240ab0ad0, F-311bc316f7, F-c559e30b7b, F-d52d69b5cf). A scan
 *     whose risk rules ask a model needs ai:use (F-b9768ed797), a correction answers what was `kept`
 *     (F-2db910aeb6), and accept and release take the content hash they were decided on.
 *   2026-12-14 — requireWord tells an agent whose person already allowed the word, and whose token
 *     predates it, to renew the token, with no allow address (services/permission-ask.ts heldNotOnToken).
 *   v1.6.0 — 2026-11-21 — heldFor became riskItemsFor (every marked item the caller decides, by status);
 *     acceptFor and unacceptFor, on memory:write-reserved like releaseFor
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.5.0 — 2026-11-21 — The content risk marks: the settings answer risk_in_force; the risk step asks
 *     ai:use when the rules in force say rules+ai; heldFor and releaseFor (memory:write-reserved) for the
 *     hold (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 *   v1.4.0 — 2026-11-13 — sourceFor: an agent's facts, inspect and correct requests reach its owner's
 *     memory record (named by the owner's account, or by key alone when the agent holds no record of
 *     its own under it), read under the owner-scope memory rule. The Contexts page's "make a
 *     fingerprint of my context" was refused to every AI connected over MCP, even one holding
 *     memory:read-as-owner, because only the caller's own records could be named.
 *   v1.3.1 — 2026-11-03 — A permission refusal to an agent carries `details.allow_url`, the address
 *     where its person allows the word, and is noted on the agent's card, as a route's refusal is.
 *   v1.3.0 — 2026-11-03 — A published workspace document's fingerprint is its one shared fingerprint
 *     (shared-profile.ts) in factsViewFor, inspectFor and correctFor (`profile`); listFactsFor takes
 *     `prefix` and `has_profile` and answers compact items; the settings calls take a workspace or an
 *     organism for its fingerprint on publication (shared-profile-settings.ts).
 *   v1.2.0 — 2026-11-02 — factsViewFor: one item's facts with its fingerprint tag, and on request
 *     the profile's sections; the stage list is types.ts STAGE_NAMES.
 *   v1.1.0 — 2026-10-21 — correctFor: a person or their AI corrects an item's classes and extracted
 *     values (memory:write; extract again: ai:use).
 *   v1.0.0 — 2026-10-20 — Initial (wish-sis-ll-n-purku-luokittelu-ja-owl).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { itemsSeen, keptBackWhole, ownsPlace, readsRecord, readWord, seesItem, seesWholeAccount } from './internal/item-access.js';
import { openRef, riskItemsAsSeen, type RiskItemView } from './internal/marked-item-access.js';
import { allowAddressFor, heldNotOnToken, renewTokenText } from '../permission-ask.js';
import { noteAgentRefusal } from '../agent-record/refusals.js';
import { requireAiCallTurnOnNode } from '../account/limits.js';
import { inspectSource, stagesToRun, ContentError, type InspectResult } from './internal/pipeline.js';
import { startScan, getScan, runningScanOf, startedBy, type ScanOptions, type ScanState } from './internal/scan.js';
import { correctFacts, type KeptCorrections } from './internal/correct.js';
import { getFacts, keptTextOf, getProfileDetail, listFacts, coverage, sourceIdOf, isStale, type FactsFilter } from '../content-record/facts-store.js';
import { aiMarksOf } from '../content-record/provenance-read.js';
import { readSettings, writeSettings } from './internal/settings.js';
import { fingerprintTag } from './internal/profile.js';
import {
  isWorkspaceDocKey, sharedViewFor, makeSharedProfile, correctSharedProfile, listSharedProfiles, type WorkspaceLoader,
  type SharedMeta, type SharedListItem,
} from './internal/shared-profile.js';
import { sharedSettingsFor, updateSharedSettingsFor, type SharedProfileSettings } from './internal/shared-profile-settings.js';
import { resolveForHome } from './internal/risk-core.js';
import { homeOf, type RiskHome } from '../content-record/risk-store.js';
import {
  listRiskItemsFor, acceptRiskFor, unacceptRiskFor, releaseHeldFor, DECIDE_WORD, type RiskItemStatus,
} from './internal/risk-hold.js';
import type { ResolvedRisk } from '../content-risk/risk-types.js';
import {
  listClasses, setOwnerClass, removeOwnerClass, listProposals, decideProposal, owlOntology, ContentClassError,
} from '../content-record/classes.js';
import {
  AI_STAGES, STAGE_NAMES, type ContentFacts, type ContentSource, type ContentSettings, type ContentClass, type ClassProposal,
  type StageName, type ContentKind, type ProfileSection, type ContentProfile,
} from '../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The word that changes what spends the owner's AI key: the settings, the classes, the proposals. */
export const RESERVED_WORD = 'memory:write-reserved';

const STAGES: readonly StageName[] = STAGE_NAMES;
const KINDS: readonly ContentKind[] = ['pdf', 'image', 'video', 'text', 'other'];
const KEY_MAX = 1024;

export { ContentError, ContentClassError };

function refuse(code: string, status: number, message: string): never { throw new ContentError(code, status, message); }

function assertOn(deps: Deps): void {
  if (deps.config.contentClassMode === 'off') refuse('NOT_FOUND', 404, 'Content classes are off on this node.');
}

function assertLocal(caller: CallerContext): void {
  if (caller.visitor) refuse('LOCAL_ACCOUNT_REQUIRED', 403, 'Content facts belong to a local account; a visitor from another node has none here.');
}

/**
 * The permission check this service asks beyond the route's own. An agent refused here gets what
 * auth/deny.ts gives a route's refusal: `details.allow_url`, the address where its person allows the
 * word (services/permission-ask.ts), and the note on its card and open tasks (agent-refusals.ts).
 */
function requireWord(deps: Deps, caller: CallerContext, word: string, why: string): void {
  if (caller.has(word)) return;
  const message = `${why} needs the permission ${word}.`;
  if (caller.kind !== 'agent') refuse('SCOPE_DENIED', 403, message);
  noteAgentRefusal(caller.auth, [word], false, `content: ${why}`);
  // Already allowed, and only the token predates it: renew the token, no address (permission-ask.ts).
  const held = heldNotOnToken(caller.principal, [word]);
  if (held) {
    throw new ContentError('SCOPE_DENIED', 403, `${message} ${renewTokenText({ renewable: held.renewable })}`,
      { needed: [word], token_predates_permission: true, renewable: held.renewable });
  }
  const ask = allowAddressFor(deps.config.baseUrl, caller.principal, [word]);
  throw new ContentError('SCOPE_DENIED', 403, message, ask ? { needed: [word], ...ask } : undefined);
}

/**
 * The item a request names. `owner` defaults to the caller; the account holder may name one of
 * their own agents, and an agent may name its owner's account for a memory record (sourceFor then
 * applies the memory read rule). Anything else is refused as absent, the answer an item that does
 * not exist gets.
 */
export function parseSource(caller: CallerContext, input: unknown): ContentSource {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const kind = o.kind === 'memory' ? 'memory' : o.kind === 'file' || o.kind === undefined ? 'file' : null;
  if (!kind) refuse('INVALID_INPUT', 400, 'source.kind is "file" (a stored file) or "memory" (a memory record or a workspace document\'s key).');
  const key = typeof o.key === 'string' ? o.key.trim() : '';
  if (!key || key.length > KEY_MAX) refuse('INVALID_INPUT', 400, 'source.key names the stored file or the memory record.');
  const owner = typeof o.owner === 'string' && o.owner.trim() ? o.owner.trim() : caller.principal;
  const agentOfOwner = caller.kind === 'agent' && kind === 'memory' && owner === caller.ownerGhii;
  if (!agentOfOwner && !ownsPlace(caller, { owner })) refuseAbsent({ kind, key });
  return { kind, owner, key };
}

/** The answer an item that is not stored gets, and one this caller may not see. */
function refuseAbsent(source: Pick<ContentSource, 'kind' | 'key'>): never {
  refuse('NOT_FOUND', 404, `Nothing of yours is stored as ${source.kind} "${source.key}".`);
}

/** Refused as absent unless the caller may see what is known of the item now (item-access.ts). */
async function assertSeen(deps: Deps, caller: CallerContext, source: ContentSource): Promise<void> {
  if (!(await seesItem(deps, caller, source))) refuseAbsent(source);
}

/**
 * The item, for an agent that works on its owner's memory. The person's AI is an agent, and what it
 * is asked to fingerprint or read the facts of is usually the person's own record (a context, a
 * note), not one of its own: the Contexts page hands the person the sentence "make a fingerprint of my
 * context" to give their AI. So for a memory record an agent's request reaches its owner's record
 * when it names the owner's account, or names no owner and holds no record of its own under the key.
 * The owner's record is then read under the rule an owner-scope memory read applies
 * (owner-scope-read.ts): every record with memory:read-as-owner, otherwise only one kept at owner,
 * members or public visibility. A record it may not read answers as absent.
 */
async function sourceFor(deps: Deps, caller: CallerContext, input: unknown): Promise<ContentSource> {
  const source = parseSource(caller, input);
  if (source.kind !== 'memory' || caller.kind !== 'agent' || isWorkspaceDocKey(source.key)) return source;
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const named = typeof o.owner === 'string' && o.owner.trim() !== '';
  let target = source;
  if (!named && !(await deps.storage.getMemory(caller.principal, source.key))) target = { ...source, owner: caller.ownerGhii };
  if (target.owner === caller.principal) return target;
  const rec = await deps.storage.getMemory(target.owner, target.key);
  if (!rec || !readsRecord(caller, rec)) refuseAbsent(source);
  return target;
}

/**
 * A published workspace document named as a source, checked: its fingerprint is the shared one
 * (shared-profile.ts), read with the document's own read rule. Null for any other source.
 */
function workspaceSourceOf(deps: Deps, caller: CallerContext, sourceInput: unknown, why: string): ContentSource | null {
  assertOn(deps); assertLocal(caller);
  const source = parseSource(caller, sourceInput);
  if (source.kind !== 'memory' || !isWorkspaceDocKey(source.key)) return null;
  requireWord(deps, caller,readWord(source), why);
  return source;
}

/** The stages a request asks for, checked. Absent: undefined (the owner's settings). */
function parseStages(v: unknown): StageName[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string' && (STAGES as readonly string[]).includes(s))) {
    refuse('INVALID_INPUT', 400, `stages lists any of ${STAGES.join(', ')}.`);
  }
  return [...new Set(v as StageName[])];
}

/** The facts kept about one item, or NOT_FOUND when none were read yet. */
export async function factsFor(deps: Deps, caller: CallerContext, sourceInput: unknown): Promise<ContentFacts> {
  assertOn(deps); assertLocal(caller);
  const source = await sourceFor(deps, caller, sourceInput);
  requireWord(deps, caller,readWord(source), 'Reading what is known about an item');
  await assertSeen(deps, caller, source);
  const f = await getFacts(deps.storage, caller.ownerGhii, sourceIdOf(source));
  if (!f) refuse('NOT_FOUND', 404, `Nothing has been read from ${source.kind} "${source.key}" yet. Inspect it first.`);
  return f;
}

/**
 * One item's facts as the facts tool and GET /v1/content/facts answer them: with the fingerprint tag
 * when the item has a profile, and with `withProfile` also the profile's sections (headings and
 * claims), read from their own file.
 */
export async function factsViewFor(
  deps: Deps, caller: CallerContext, sourceInput: unknown, opts: { withProfile?: boolean } = {},
): Promise<{ facts: ContentFacts; fingerprint?: ReturnType<typeof fingerprintTag>; profile_sections?: ProfileSection[] | null; shared?: SharedMeta }> {
  const ws = workspaceSourceOf(deps, caller, sourceInput, 'Reading what is known about an item');
  if (ws) return sharedViewFor(deps, caller, ws.key, opts.withProfile === true);
  const facts = await factsFor(deps, caller, sourceInput);
  if (!facts.profile) return { facts };
  const out: { facts: ContentFacts; fingerprint: ReturnType<typeof fingerprintTag>; profile_sections?: ProfileSection[] | null } = {
    facts, fingerprint: fingerprintTag(facts.profile),
  };
  if (opts.withProfile) {
    out.profile_sections = facts.profile.detailKey ? await getProfileDetail(deps.storage, caller.ownerGhii, facts.profile.detailKey) : null;
  }
  return out;
}

/** The text kept for one item (a PDF's text layer, the words a model read from a picture, a transcript). */
export async function textFor(deps: Deps, caller: CallerContext, sourceInput: unknown): Promise<{ text: string; from: string }> {
  const f = await factsFor(deps, caller, sourceInput);
  const text = await keptTextOf(deps.storage, caller.ownerGhii, f);
  if (text === null && f.textKey) refuse('NOT_FOUND', 404, 'The text kept for this item is gone or was changed. Inspect the item again and its text is taken out of it again.');
  if (text === null) refuse('NOT_FOUND', 404, 'No text was kept for this item: it has no words a reader or a model could take out of it.');
  return { text, from: f.technical.text?.from ?? 'file' };
}

/**
 * An inspection's answer as this caller may read it. The inspection is the account's: it runs on this
 * server, its model stages asked their own permission, and its facts are kept for the person. The answer
 * goes to whoever asked, so a caller the classification reader keeps the item from (an AI model outside
 * this server and an item its regulated data domain keeps from it whole) gets what a file list says of the
 * item, the steps that ran, and why the rest is left out. The right to the item was decided before this.
 */
async function inspectedAsSeen(deps: Deps, caller: CallerContext, source: ContentSource, out: InspectResult): Promise<InspectResult> {
  if (!(await keptBackWhole(deps, caller, source))) return out;
  const { kind, mimeType, size } = out.facts.technical;
  return {
    facts: {
      source: out.facts.source, sourceId: out.facts.sourceId, readFrom: '', updatedAt: out.facts.updatedAt,
      stages: Object.fromEntries(Object.entries(out.facts.stages).map(([name, s]) => [name, { at: s.at, ok: s.ok }])),
      technical: {
        kind, mimeType, size, contentHash: '', ai: aiMarksOf({ nodeRecord: null }),
        errors: { read: 'The item was read and its facts are kept for the person who owns it. They are left out of this answer: the setting of its regulated data domain keeps the item from an AI model outside this server. The person reads them on their Data Wallet page, and can let you have the item with an exception there.' },
      },
    },
    ran: out.ran, skipped: out.skipped, proposals: [],
  };
}

/** Inspect one item now, as the caller. A stage that calls a model needs ai:use. */
export async function inspectFor(
  deps: Deps, caller: CallerContext, input: { source?: unknown; stages?: unknown; force?: unknown }, appRef?: string,
): Promise<InspectResult & { shared?: SharedMeta }> {
  assertOn(deps); assertLocal(caller);
  const source = await sourceFor(deps, caller, input.source);
  requireWord(deps, caller,readWord(source), 'Inspecting an item');
  const stages = parseStages(input.stages);
  const effective = stagesToRun(await readSettings(deps.storage, caller.ownerGhii), stages, false);
  if (effective.some((s) => (AI_STAGES as readonly string[]).includes(s))) requireWord(deps, caller,'ai:use', 'A stage that calls an AI model');
  // The risk step calls a model when the rules in force for the item say rules+ai.
  if (effective.includes('risk') && (await resolveForHome(deps, homeOf({ kind: source.kind, owner: source.owner, key: source.key }))).detect === 'rules+ai') {
    requireWord(deps, caller, 'ai:use', 'The risk step with an AI model');
  }
  const force = input.force === true;
  if (!(source.kind === 'memory' && isWorkspaceDocKey(source.key) && effective.includes('profile'))) {
    return inspectedAsSeen(deps, caller, source,
      await inspectSource(deps, caller, source, { ...(stages ? { stages } : {}), force, ...(appRef ? { appRef } : {}) }));
  }
  // A workspace document: the profile step makes its one shared fingerprint, and any other step
  // reads the caller's own copy as before, when they have one.
  const shared = await makeSharedProfile(deps, caller, source.key, { force, ...(appRef ? { appRef } : {}) });
  const rest = effective.filter((s) => s !== 'profile');
  if (!rest.length) return shared;
  let own: InspectResult;
  try {
    own = await inspectedAsSeen(deps, caller, source,
      await inspectSource(deps, caller, source, { stages: rest, force, ...(appRef ? { appRef } : {}) }));
  } catch (err) {
    if (err instanceof ContentError && err.code === 'NOT_FOUND') return shared;
    throw err;
  }
  return {
    facts: { ...own.facts, ...(shared.facts.profile ? { profile: shared.facts.profile } : {}) },
    ran: [...own.ran, ...shared.ran], skipped: { ...own.skipped, ...shared.skipped }, proposals: own.proposals,
    ...(shared.shared ? { shared: shared.shared } : {}),
  };
}

/**
 * Correct what was concluded about one item: its content classes, an extracted class's property
 * values, or both (correct.ts). Writing the item's facts needs memory:write; `extract: true` then
 * extracts the classes again (a model step, ai:use), keeping the corrected values.
 */
export async function correctFor(
  deps: Deps, caller: CallerContext,
  input: { source?: unknown; classes?: unknown; fields?: unknown; extract?: unknown; profile?: unknown }, appRef?: string,
): Promise<{ facts: ContentFacts; review: unknown; kept?: KeptCorrections; fingerprint?: ReturnType<typeof fingerprintTag>; profile_sections?: ProfileSection[] | null; shared?: SharedMeta }> {
  assertOn(deps); assertLocal(caller);
  const source = await sourceFor(deps, caller, input.source);
  requireWord(deps, caller,readWord(source), 'Correcting what is known about an item');
  requireWord(deps, caller,'memory:write', 'Correcting what is known about an item');
  if (input.extract === true) requireWord(deps, caller,'ai:use', 'Extracting the fields again');
  const asked = {
    ...(input.classes !== undefined ? { classes: input.classes as string[] } : {}),
    ...(input.fields !== undefined ? { fields: input.fields as Record<string, Record<string, string | number | boolean | null>> } : {}),
  };
  // A workspace document's fingerprint is the shared one; the rest of the call corrects the
  // caller's own facts, as it always has.
  const wsProfile = input.profile !== undefined && source.kind === 'memory' && isWorkspaceDocKey(source.key);
  const own = input.classes !== undefined || input.fields !== undefined || input.extract === true;
  if (!wsProfile || own) await assertSeen(deps, caller, source);
  let shared: Awaited<ReturnType<typeof correctSharedProfile>> | null = null;
  if (wsProfile) {
    const p = (input.profile && typeof input.profile === 'object' ? input.profile : {}) as { sections?: unknown };
    shared = await correctSharedProfile(deps, caller, source.key, p.sections);
    if (!own) return { ...shared, review: null };
  }
  const out = await correctFacts(deps, caller, source, { ...asked, ...(!wsProfile && input.profile !== undefined ? { profile: input.profile } : {}) }, appRef);
  const facts = input.extract === true
    ? (await inspectSource(deps, caller, source, { stages: ['extract'], force: true, ...(appRef ? { appRef } : {}) })).facts
    : out.facts;
  // What stayed as the person set it, when an agent's correction named it (correct.ts).
  const kept = out.kept ? { kept: out.kept } : {};
  if (shared) return { ...shared, facts: { ...facts, ...(shared.facts.profile ? { profile: shared.facts.profile } : {}) }, review: out.review, ...kept };
  return { facts, review: out.review, ...kept, ...(facts.profile ? { fingerprint: fingerprintTag(facts.profile) } : {}) };
}

/**
 * Whether the risk step of a scan under this prefix asks a model for one of its records. A prefix can reach
 * several workspaces, each with its own rules, so the records say which rules decide.
 */
async function prefixAsksModel(deps: Deps, caller: CallerContext, prefix: string): Promise<boolean> {
  const homes = new Map<string, RiskHome>();
  for (const r of await deps.storage.listMemory(caller.principal, { prefix })) {
    const home = homeOf({ kind: 'memory', owner: caller.principal, key: r.key });
    homes.set(JSON.stringify(home), home);
  }
  for (const home of homes.values()) if ((await resolveForHome(deps, home)).detect === 'rules+ai') return true;
  return false;
}

/**
 * Start a scan of the caller's account. `appRef` (`owner/file.html`) names the app that asks: its scan
 * ends when the owner takes its permission back. An app's start of a scan that calls a model counts one
 * call against the AI call limit, as the start of a decision run and of a refinery batch does: over it,
 * RATE_LIMITED (429) and nothing starts. The person's own start and an agent's count nothing.
 */
export async function scanFor(
  deps: Deps, caller: CallerContext, input: Record<string, unknown>, appRef?: string,
): Promise<{ scan: ScanState; already: boolean }> {
  assertOn(deps); assertLocal(caller);
  const memoryPrefix = typeof input.memory_prefix === 'string' ? input.memory_prefix.trim() : '';
  const keys = Array.isArray(input.keys) ? (input.keys as unknown[]).filter((k): k is string => typeof k === 'string' && !!k && k.length <= KEY_MAX) : undefined;
  // Each kind of item the scan reads asks its own word: keys name stored files, memory_prefix memory records.
  if (memoryPrefix) requireWord(deps, caller, 'memory:read', 'A scan of memory records');
  if (!memoryPrefix || keys?.length) requireWord(deps, caller, 'storage:read', 'A scan of stored files');
  const stages = parseStages(input.stages);
  const effective = stagesToRun(await readSettings(deps.storage, caller.ownerGhii), stages, false);
  let usesAi = effective.some((s) => (AI_STAGES as readonly string[]).includes(s));
  if (usesAi) requireWord(deps, caller,'ai:use', 'A scan with a stage that calls an AI model');
  // The risk step calls a model where the rules in force say rules+ai: the caller's own content, or the
  // workspace the prefix names. An item with other rules is asked when its turn comes (marks-stage.ts).
  if (!usesAi && effective.includes('risk')) {
    const at = /^organism\.([^.]+)\.w\.([^.]+)\./.exec(memoryPrefix);
    const homes: RiskHome[] = [
      ...(!memoryPrefix || keys?.length || !at ? [{ kind: 'person' as const, owner: caller.ownerGhii }] : []),
      ...(at ? [{ kind: 'workspace' as const, org: at[1], ws: at[2] }] : []),
    ];
    for (const home of homes) usesAi ||= (await resolveForHome(deps, home)).detect === 'rules+ai';
    if (usesAi) requireWord(deps, caller, 'ai:use', 'A scan with the risk step and an AI model');
  }
  const kinds = Array.isArray(input.kinds) ? (input.kinds as unknown[]).filter((k): k is ContentKind => (KINDS as readonly unknown[]).includes(k)) : undefined;
  const limit = Number.isInteger(input.limit) ? Number(input.limit) : undefined;
  const opts: ScanOptions = {
    ...(keys?.length ? { keys } : {}), ...(kinds?.length ? { kinds } : {}), ...(memoryPrefix ? { memoryPrefix } : {}),
    ...(stages ? { stages } : {}), ...(limit ? { limit } : {}),
    missingOnly: input.missing_only !== false, force: input.force === true, prune: input.prune === true,
    needs: [
      ...(memoryPrefix ? ['memory:read' as const] : []), ...(!memoryPrefix || keys?.length ? ['storage:read' as const] : []),
      ...(usesAi ? ['ai:use' as const] : []),
    ],
    mayUseAi: caller.has('ai:use'), ...(appRef ? { appRef } : {}),
  };
  // Meeting a scan that is already working starts nothing, so it counts nothing.
  const isApp = caller.kind === 'app' || caller.kind === 'ecosystem';
  if (isApp && !runningScanOf(caller.ownerGhii)) {
    const calls = usesAi || (caller.has('ai:use') && !!memoryPrefix && effective.includes('risk') && await prefixAsksModel(deps, caller, memoryPrefix));
    if (calls) await requireAiCallTurnOnNode(deps.config, caller.ownerGhii, undefined);
  }
  const { scan, already } = startScan(deps, caller, opts);
  return { scan: scanAsSeen(caller, scan), already };
}

/** A scan's state as this caller may read it: the keys of its items only for the caller that started
 *  it and for one that reads the whole account; its progress and its counts for everyone. */
function scanAsSeen(caller: CallerContext, s: ScanState): ScanState {
  if (startedBy(caller, s) || seesWholeAccount(caller)) return s;
  return { ...s, current: '', failures: [], ...(s.error ? { error: 'failed' } : {}) };
}

export function scanStatusFor(deps: Deps, caller: CallerContext, id: string): ScanState {
  assertOn(deps); assertLocal(caller);
  const s = getScan(id, caller.ownerGhii);
  if (!s) refuse('NOT_FOUND', 404, 'No such scan. A finished scan is kept for an hour; the facts it wrote stay.');
  return scanAsSeen(caller, s);
}

/** A workspace or an organism named for its shared fingerprint settings; null for the owner's own. */
type SettingsTarget = { organismId?: unknown; ws?: unknown } | null | undefined;

/** The owner's settings as a reader gets them: with the content risk rules in force for their own content. */
export type ContentSettingsView = ContentSettings & { risk_in_force: ResolvedRisk };

async function withRiskInForce(deps: Deps, ownerGhii: string, s: ContentSettings): Promise<ContentSettingsView> {
  return { ...s, risk_in_force: await resolveForHome(deps, { kind: 'person', owner: ownerGhii }) };
}

export async function settingsFor(deps: Deps, caller: CallerContext): Promise<ContentSettingsView>;
export async function settingsFor(deps: Deps, caller: CallerContext, target: SettingsTarget): Promise<ContentSettingsView | SharedProfileSettings>;
export async function settingsFor(deps: Deps, caller: CallerContext, target?: SettingsTarget): Promise<ContentSettingsView | SharedProfileSettings> {
  assertOn(deps); assertLocal(caller);
  if (target?.organismId !== undefined) return sharedSettingsFor(deps, caller, target);
  return withRiskInForce(deps, caller.ownerGhii, await readSettings(deps.storage, caller.ownerGhii));
}

export async function updateSettingsFor(deps: Deps, caller: CallerContext, patch: unknown): Promise<ContentSettingsView>;
export async function updateSettingsFor(deps: Deps, caller: CallerContext, patch: unknown, target: SettingsTarget): Promise<ContentSettingsView | SharedProfileSettings>;
export async function updateSettingsFor(deps: Deps, caller: CallerContext, patch: unknown, target?: SettingsTarget): Promise<ContentSettingsView | SharedProfileSettings> {
  assertOn(deps); assertLocal(caller);
  requireWord(deps, caller,RESERVED_WORD, 'Changing what runs, and what spends your AI key,');
  if (target?.organismId !== undefined) return updateSharedSettingsFor(deps, caller, target, patch);
  return withRiskInForce(deps, caller.ownerGhii, await writeSettings(deps, writerOf(caller), patch));
}

function assertRiskOn(deps: Deps): void {
  if (deps.config.contentRiskMode === 'off') refuse('NOT_FOUND', 404, 'Content risk marks are off on this node.');
}

const RISK_STATUSES: readonly RiskItemStatus[] = ['held', 'open', 'accepted'];

/**
 * The marked items the caller decides (risk-hold.ts); with `status` (held, open, accepted), only those.
 * An item the caller may not read by its own kind's rule is listed without its words, place and key
 * (marked-item-access.ts).
 */
export async function riskItemsFor(deps: Deps, caller: CallerContext, status?: unknown): Promise<RiskItemView[]> {
  assertRiskOn(deps); assertLocal(caller);
  if (status !== undefined && status !== null && status !== '' && !RISK_STATUSES.includes(status as RiskItemStatus)) {
    refuse('INVALID_INPUT', 400, `status must be one of ${RISK_STATUSES.join(', ')}.`);
  }
  return riskItemsAsSeen(deps, caller, await listRiskItemsFor(deps, caller, (status || undefined) as RiskItemStatus | undefined));
}

/** One decision on the item a ref names; the answer names the ref the caller gave. */
async function decideOn<T extends { ref: string }>(
  deps: Deps, caller: CallerContext, ref: unknown,
  decide: (deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown) => Promise<T>, contentHash?: unknown,
): Promise<T> {
  return { ...(await decide(deps, caller, await openRef(ref, () => listRiskItemsFor(deps, caller)), contentHash)), ref: String(ref) };
}

/**
 * The decisions on a marked item need memory:write-reserved, because an AI that read the marked text
 * must not decide on that text's say; the account holder in person holds every word. An agent's
 * refusal carries the address where its person allows the word with one press.
 */
export async function acceptFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; accepted: true; marks: number; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Accepting marked content, so an AI uses it normally,');
  return decideOn(deps, caller, ref, acceptRiskFor, contentHash);
}

/** Take an acceptance back: the item's marks warn again. */
export async function unacceptFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; accepted: false; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Taking back an acceptance of marked content');
  return decideOn(deps, caller, ref, unacceptRiskFor, contentHash);
}

/** Release one held item to other people's AIs. */
export async function releaseFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; released: true; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Releasing held content to other people\'s AIs');
  return decideOn(deps, caller, ref, releaseHeldFor, contentHash);
}

function writerOf(caller: CallerContext) {
  return { principal: caller.principal, ownerGhii: caller.ownerGhii, scopes: [...caller.scopes], roles: [...caller.roles] };
}

export async function classesFor(deps: Deps, caller: CallerContext): Promise<ContentClass[]> {
  assertOn(deps); assertLocal(caller);
  return listClasses(deps.storage, caller.ownerGhii);
}

export async function setClassFor(deps: Deps, caller: CallerContext, cls: unknown): Promise<ContentClass> {
  assertOn(deps); assertLocal(caller);
  requireWord(deps, caller,RESERVED_WORD, 'Changing a content class');
  return setOwnerClass(deps, { ...writerOf(caller), principal: caller.ownerGhii, roles: ['owner'] }, cls);
}

export async function removeClassFor(deps: Deps, caller: CallerContext, id: string): Promise<void> {
  assertOn(deps); assertLocal(caller);
  requireWord(deps, caller,RESERVED_WORD, 'Removing a content class');
  await removeOwnerClass(deps, { ...writerOf(caller), principal: caller.ownerGhii, roles: ['owner'] }, id);
}

/** A proposal as this caller may read it: `sourceId` and `why` say what one item holds, so they are
 *  absent for a caller that may not see that item. */
export type ProposalView = Omit<ClassProposal, 'sourceId' | 'why'> & Partial<Pick<ClassProposal, 'sourceId' | 'why'>>;

/** The caller's own item a proposal came from, or null when it is another identity's. */
function ownItemOf(caller: CallerContext, sourceId: string): ContentSource | null {
  for (const kind of ['file', 'memory'] as const) {
    const prefix = `${kind}:${caller.principal}:`;
    if (sourceId.startsWith(prefix)) return { kind, owner: caller.principal, key: sourceId.slice(prefix.length) };
  }
  return null;
}

/** Each proposal with whether the caller may see the item it came from. */
async function proposalsAsSeen(deps: Deps, caller: CallerContext, list: readonly ClassProposal[]): Promise<Array<{ p: ClassProposal; seen: boolean }>> {
  if (seesWholeAccount(caller)) return list.map((p) => ({ p, seen: true }));
  const own = list.flatMap((p, i) => { const s = ownItemOf(caller, p.sourceId); return s ? [{ s, i }] : []; });
  const shown = await itemsSeen(deps, caller, own.map((o) => o.s));
  const seen = new Set(own.filter((_, n) => shown[n]).map((o) => o.i));
  return list.map((p, i) => ({ p, seen: seen.has(i) }));
}

function withoutItem(p: ClassProposal): ProposalView {
  const out: ProposalView = { ...p };
  delete out.sourceId;
  delete out.why;
  return out;
}

/**
 * The classes and properties a model proposed. A proposal that came from an item the caller may not
 * see is left out; a caller that decides proposals (RESERVED_WORD) gets it without its item's name
 * and the reason, which is written from the item's words.
 */
export async function proposalsFor(deps: Deps, caller: CallerContext, status?: string): Promise<ProposalView[]> {
  assertOn(deps); assertLocal(caller);
  const s = status === 'pending' || status === 'approved' || status === 'rejected' ? status : undefined;
  const list = await proposalsAsSeen(deps, caller, await listProposals(deps.storage, caller.ownerGhii, s));
  return list.flatMap(({ p, seen }) => (seen ? [p] : caller.has(RESERVED_WORD) ? [withoutItem(p)] : []));
}

export async function decideProposalFor(deps: Deps, caller: CallerContext, id: string, decision: unknown): Promise<ProposalView> {
  assertOn(deps); assertLocal(caller);
  requireWord(deps, caller,RESERVED_WORD, 'Approving or rejecting a proposed class');
  if (decision !== 'approve' && decision !== 'reject') refuse('INVALID_INPUT', 400, 'decision is "approve" or "reject".');
  const done = await decideProposal(deps, { ...writerOf(caller), principal: caller.ownerGhii, roles: ['owner'] }, id, decision, caller.principal);
  const [{ seen }] = await proposalsAsSeen(deps, caller, [done]);
  return seen ? done : withoutItem(done);
}

/** The owner's content classes as an OWL ontology in JSON-LD. */
export async function ontologyFor(deps: Deps, caller: CallerContext): Promise<object> {
  const classes = await classesFor(deps, caller);
  return owlOntology(classes, { ownerGhii: caller.ownerGhii, baseUrl: deps.config.baseUrl });
}

/** How far the owner's content is read, the running scan, the settings and what waits for them. */
export async function overviewFor(deps: Deps, caller: CallerContext): Promise<Record<string, unknown>> {
  assertOn(deps); assertLocal(caller);
  const [cov, settings, pending] = await Promise.all([
    coverage(deps.storage, caller.ownerGhii), readSettings(deps.storage, caller.ownerGhii),
    listProposals(deps.storage, caller.ownerGhii, 'pending'),
  ]);
  const scan = runningScanOf(caller.ownerGhii);
  return { coverage: cov, settings, pending_proposals: pending.length, scan: scan ? scanAsSeen(caller, scan) : null };
}

/** One item of a listing by key prefix: the compact fingerprint, without its sections. */
export interface CompactFactsItem {
  key: string;
  kind: ContentKind | null;
  profile: ContentProfile | null;
  stale: boolean | null;
}

/** Entries a list left out because the caller lacks the word that reads their kind. */
export interface LeftOut { count: number; needs: string; allow_url?: string; one_press?: boolean }

const boolOf = (v: unknown): boolean | undefined => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined);

/**
 * A page of facts, newest first, filtered. Facts only of items the caller may see now (item-access.ts):
 * the account holder's own and their agents', anyone else's own; a memory record only for a caller with
 * memory:read, and `left_out` says how many the missing word keeps back. `total` counts the entries of
 * the caller's own places, before the classification of each is asked. With `prefix`
 * the page is compact (the key, the fingerprint without its sections, and whether it is stale), and
 * a workspace's prefix (`organism.<org>.w.<ws>.`) lists that workspace's documents with their
 * shared fingerprints, read with the workspace's read rule by `loadWorkspace`, which every caller gives
 * as services/workspace-read/content.ts loadWorkspaceContent (shared-profile.ts WorkspaceLoader).
 */
export async function listFactsFor(
  deps: Deps, caller: CallerContext, q: Record<string, unknown>, loadWorkspace: WorkspaceLoader,
): Promise<({ items: ContentFacts[] } | { items: Array<CompactFactsItem | SharedListItem> }) & { total: number; next?: string; left_out?: LeftOut }> {
  assertOn(deps); assertLocal(caller);
  const prefix = typeof q.prefix === 'string' ? q.prefix.trim() : '';
  if (prefix.length > KEY_MAX) refuse('INVALID_INPUT', 400, `prefix is at most ${KEY_MAX} characters.`);
  const hasProfile = boolOf(q.has_profile);
  const limit = Number.isInteger(Number(q.limit)) && Number(q.limit) > 0 ? Math.min(1000, Number(q.limit)) : undefined;
  const after = typeof q.after === 'string' && q.after ? q.after : undefined;
  if (prefix.startsWith('organism.')) {
    requireWord(deps, caller,'memory:read', 'Listing the fingerprints of a workspace');
    return listSharedProfiles(deps, caller, prefix, loadWorkspace, { ...(hasProfile !== undefined ? { hasProfile } : {}), ...(limit ? { limit } : {}), ...(after ? { after } : {}) });
  }
  requireWord(deps, caller,'storage:read', 'Listing what is known about your items');
  const filter: FactsFilter = {
    ...((KINDS as readonly unknown[]).includes(q.kind) ? { kind: q.kind as ContentKind } : {}),
    ...(typeof q.class === 'string' && q.class ? { classId: q.class } : {}),
    ...(q.stale === true || q.stale === 'true' ? { stale: true } : {}),
    ...(prefix ? { keyPrefix: prefix } : {}),
    ...(hasProfile !== undefined ? { hasProfile } : {}),
    ...(limit ? { limit } : {}),
    ...(after ? { after } : {}),
  };
  let count = 0;
  const all = await listFacts(deps.storage, caller.ownerGhii, {
    ...filter,
    only: (f) => {
      if (!f.source || !ownsPlace(caller, f.source)) return false;
      if (caller.has(readWord(f.source))) return true;
      count += 1;
      return false;
    },
  });
  const seen = await itemsSeen(deps, caller, all.items.map((f) => f.source));
  const items = all.items.filter((_, i) => seen[i]);
  const ask = count && caller.kind === 'agent' ? allowAddressFor(deps.config.baseUrl, caller.principal, ['memory:read']) : null;
  const page = { ...all, ...(count ? { left_out: { count, needs: 'memory:read', ...(ask ?? {}) } } : {}) };
  if (!prefix) return { ...page, items };
  return {
    ...page,
    items: items.map((f): CompactFactsItem => {
      const profile: ContentProfile | null = f.profile ? { ...f.profile } : null;
      if (profile) delete profile.detailKey;
      return { key: f.source.key, kind: f.technical?.kind ?? null, profile, stale: f.profile ? isStale(f) : null };
    }),
  };
}
