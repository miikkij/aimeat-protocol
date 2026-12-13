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
 *   (storage:read for a file, memory:read for a memory record). Running a stage that calls a model
 *   needs ai:use as well, because it spends the owner's AI allowance. Changing the settings, a class
 *   or a proposal needs memory:write-reserved, as the AI policy does (routes/ai-policy.ts): the
 *   settings decide what spends the owner's key. The account holder in person holds every word.
 *   A visitor from another node is refused: the facts are a local account's own.
 * @structure parseSource · factsFor · factsViewFor · textFor · inspectFor · correctFor · scanFor · scanStatusFor · settingsFor ·
 *   updateSettingsFor · classesFor · setClassFor · removeClassFor · proposalsFor · decideProposalFor ·
 *   ontologyFor · overviewFor · listFactsFor · riskItemsFor · acceptFor · unacceptFor · releaseFor · RESERVED_WORD
 * @usage const out = await inspectFor(deps, caller, { source: { kind: 'file', key: 'a.pdf' } });
 * @version-history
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
import { ownerGhiiOf } from '../../utils/gaii.js';
import { readsAsOwner, visibleToSameOwnerReader } from '../owner/scope-read.js';
import { allowAddressFor, heldNotOnToken, renewTokenText } from '../permission-ask.js';
import { noteAgentRefusal } from '../agent/refusals.js';
import { inspectSource, stagesToRun, ContentError, type InspectResult } from './pipeline.js';
import { startScan, getScan, runningScanOf, type ScanOptions, type ScanState } from './scan.js';
import { correctFacts } from './correct.js';
import { getFacts, getText, getProfileDetail, listFacts, coverage, sourceIdOf, isStale, type FactsFilter } from './facts-store.js';
import { readSettings, writeSettings } from './settings.js';
import { fingerprintTag } from './profile.js';
import {
  isWorkspaceDocKey, sharedViewFor, makeSharedProfile, correctSharedProfile, listSharedProfiles,
  type SharedMeta, type SharedListItem,
} from './shared-profile.js';
import { sharedSettingsFor, updateSharedSettingsFor, type SharedProfileSettings } from './shared-profile-settings.js';
import { resolveForHome } from './risk-core.js';
import { homeOf } from './risk-store.js';
import {
  listRiskItemsFor, acceptRiskFor, unacceptRiskFor, releaseHeldFor, DECIDE_WORD, type RiskItem, type RiskItemStatus,
} from './risk-hold.js';
import type { ResolvedRisk } from './risk-types.js';
import {
  listClasses, setOwnerClass, removeOwnerClass, listProposals, decideProposal, owlOntology, ContentClassError,
} from './classes.js';
import {
  AI_STAGES, STAGE_NAMES, type ContentFacts, type ContentSource, type ContentSettings, type ContentClass, type ClassProposal,
  type StageName, type ContentKind, type ProfileSection, type ContentProfile,
} from './types.js';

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
  if (owner !== caller.principal && !agentOfOwner && !(caller.inPerson && ownerGhiiOf(owner) === caller.ownerGhii)) {
    refuse('NOT_FOUND', 404, `Nothing of yours is stored as ${kind} "${key}".`);
  }
  return { kind, owner, key };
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
  if (!rec || !(readsAsOwner(caller) || visibleToSameOwnerReader(rec, caller.principal))) {
    refuse('NOT_FOUND', 404, `Nothing of yours is stored as memory "${source.key}".`);
  }
  return target;
}

function readWord(source: ContentSource): string { return source.kind === 'file' ? 'storage:read' : 'memory:read'; }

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
  const text = f.textKey ? await getText(deps.storage, caller.ownerGhii, f.textKey) : null;
  if (text === null) refuse('NOT_FOUND', 404, 'No text was kept for this item: it has no words a reader or a model could take out of it.');
  return { text, from: f.technical.text?.from ?? 'file' };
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
    return inspectSource(deps, caller, source, { ...(stages ? { stages } : {}), force, ...(appRef ? { appRef } : {}) });
  }
  // A workspace document: the profile step makes its one shared fingerprint, and any other step
  // reads the caller's own copy as before, when they have one.
  const shared = await makeSharedProfile(deps, caller, source.key, { force, ...(appRef ? { appRef } : {}) });
  const rest = effective.filter((s) => s !== 'profile');
  if (!rest.length) return shared;
  let own: InspectResult;
  try {
    own = await inspectSource(deps, caller, source, { stages: rest, force, ...(appRef ? { appRef } : {}) });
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
): Promise<{ facts: ContentFacts; review: unknown; fingerprint?: ReturnType<typeof fingerprintTag>; profile_sections?: ProfileSection[] | null; shared?: SharedMeta }> {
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
  let shared: Awaited<ReturnType<typeof correctSharedProfile>> | null = null;
  if (wsProfile) {
    const p = (input.profile && typeof input.profile === 'object' ? input.profile : {}) as { sections?: unknown };
    shared = await correctSharedProfile(deps, caller, source.key, p.sections);
    if (input.classes === undefined && input.fields === undefined && input.extract !== true) return { ...shared, review: null };
  }
  const out = await correctFacts(deps, caller, source, { ...asked, ...(!wsProfile && input.profile !== undefined ? { profile: input.profile } : {}) });
  const facts = input.extract === true
    ? (await inspectSource(deps, caller, source, { stages: ['extract'], force: true, ...(appRef ? { appRef } : {}) })).facts
    : out.facts;
  if (shared) return { ...shared, facts: { ...facts, ...(shared.facts.profile ? { profile: shared.facts.profile } : {}) }, review: out.review };
  return { facts, review: out.review, ...(facts.profile ? { fingerprint: fingerprintTag(facts.profile) } : {}) };
}

/** Start a scan of the caller's account. */
export async function scanFor(deps: Deps, caller: CallerContext, input: Record<string, unknown>): Promise<{ scan: ScanState; already: boolean }> {
  assertOn(deps); assertLocal(caller);
  const memoryPrefix = typeof input.memory_prefix === 'string' ? input.memory_prefix.trim() : '';
  requireWord(deps, caller,memoryPrefix ? 'memory:read' : 'storage:read', 'A scan');
  const stages = parseStages(input.stages);
  const effective = stagesToRun(await readSettings(deps.storage, caller.ownerGhii), stages, false);
  if (effective.some((s) => (AI_STAGES as readonly string[]).includes(s))) requireWord(deps, caller,'ai:use', 'A scan with a stage that calls an AI model');
  const keys = Array.isArray(input.keys) ? (input.keys as unknown[]).filter((k): k is string => typeof k === 'string' && !!k && k.length <= KEY_MAX) : undefined;
  const kinds = Array.isArray(input.kinds) ? (input.kinds as unknown[]).filter((k): k is ContentKind => (KINDS as readonly unknown[]).includes(k)) : undefined;
  const limit = Number.isInteger(input.limit) ? Number(input.limit) : undefined;
  const opts: ScanOptions = {
    ...(keys?.length ? { keys } : {}), ...(kinds?.length ? { kinds } : {}), ...(memoryPrefix ? { memoryPrefix } : {}),
    ...(stages ? { stages } : {}), ...(limit ? { limit } : {}),
    missingOnly: input.missing_only !== false, force: input.force === true, prune: input.prune === true,
  };
  return startScan(deps, caller, opts);
}

export function scanStatusFor(deps: Deps, caller: CallerContext, id: string): ScanState {
  assertOn(deps); assertLocal(caller);
  const s = getScan(id, caller.ownerGhii);
  if (!s) refuse('NOT_FOUND', 404, 'No such scan. A finished scan is kept for an hour; the facts it wrote stay.');
  return s;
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

/** The marked items the caller decides (risk-hold.ts); with `status` (held, open, accepted), only those. */
export async function riskItemsFor(deps: Deps, caller: CallerContext, status?: unknown): Promise<RiskItem[]> {
  assertRiskOn(deps); assertLocal(caller);
  if (status !== undefined && status !== null && status !== '' && !RISK_STATUSES.includes(status as RiskItemStatus)) {
    refuse('INVALID_INPUT', 400, `status must be one of ${RISK_STATUSES.join(', ')}.`);
  }
  return listRiskItemsFor(deps, caller, (status || undefined) as RiskItemStatus | undefined);
}

/**
 * The decisions on a marked item need memory:write-reserved, because an AI that read the marked text
 * must not decide on that text's say; the account holder in person holds every word. An agent's
 * refusal carries the address where its person allows the word with one press.
 */
export async function acceptFor(deps: Deps, caller: CallerContext, ref: unknown): Promise<{ ref: string; accepted: true; marks: number; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Accepting marked content, so an AI uses it normally,');
  return acceptRiskFor(deps, caller, ref);
}

/** Take an acceptance back: the item's marks warn again. */
export async function unacceptFor(deps: Deps, caller: CallerContext, ref: unknown): Promise<{ ref: string; accepted: false; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Taking back an acceptance of marked content');
  return unacceptRiskFor(deps, caller, ref);
}

/** Release one held item to other people's AIs. */
export async function releaseFor(deps: Deps, caller: CallerContext, ref: unknown): Promise<{ ref: string; released: true; at: string }> {
  assertRiskOn(deps); assertLocal(caller);
  requireWord(deps, caller, DECIDE_WORD, 'Releasing held content to other people\'s AIs');
  return releaseHeldFor(deps, caller, ref);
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

export async function proposalsFor(deps: Deps, caller: CallerContext, status?: string): Promise<ClassProposal[]> {
  assertOn(deps); assertLocal(caller);
  const s = status === 'pending' || status === 'approved' || status === 'rejected' ? status : undefined;
  return listProposals(deps.storage, caller.ownerGhii, s);
}

export async function decideProposalFor(deps: Deps, caller: CallerContext, id: string, decision: unknown): Promise<ClassProposal> {
  assertOn(deps); assertLocal(caller);
  requireWord(deps, caller,RESERVED_WORD, 'Approving or rejecting a proposed class');
  if (decision !== 'approve' && decision !== 'reject') refuse('INVALID_INPUT', 400, 'decision is "approve" or "reject".');
  return decideProposal(deps, { ...writerOf(caller), principal: caller.ownerGhii, roles: ['owner'] }, id, decision, caller.principal);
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
  return { coverage: cov, settings, pending_proposals: pending.length, scan: runningScanOf(caller.ownerGhii) };
}

/** One item of a listing by key prefix: the compact fingerprint, without its sections. */
export interface CompactFactsItem {
  key: string;
  kind: ContentKind | null;
  profile: ContentProfile | null;
  stale: boolean | null;
}

const boolOf = (v: unknown): boolean | undefined => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined);

/**
 * A page of facts, newest first, filtered. Facts only of items the caller may read. With `prefix`
 * the page is compact (the key, the fingerprint without its sections, and whether it is stale), and
 * a workspace's prefix (`organism.<org>.w.<ws>.`) lists that workspace's documents with their
 * shared fingerprints, read with the workspace's read rule (shared-profile.ts).
 */
export async function listFactsFor(
  deps: Deps, caller: CallerContext, q: Record<string, unknown>,
): Promise<{ items: ContentFacts[]; total: number; next?: string } | { items: Array<CompactFactsItem | SharedListItem>; total: number; next?: string }> {
  assertOn(deps); assertLocal(caller);
  const prefix = typeof q.prefix === 'string' ? q.prefix.trim() : '';
  if (prefix.length > KEY_MAX) refuse('INVALID_INPUT', 400, `prefix is at most ${KEY_MAX} characters.`);
  const hasProfile = boolOf(q.has_profile);
  const limit = Number.isInteger(Number(q.limit)) && Number(q.limit) > 0 ? Math.min(1000, Number(q.limit)) : undefined;
  const after = typeof q.after === 'string' && q.after ? q.after : undefined;
  if (prefix.startsWith('organism.')) {
    requireWord(deps, caller,'memory:read', 'Listing the fingerprints of a workspace');
    return listSharedProfiles(deps, caller, prefix, { ...(hasProfile !== undefined ? { hasProfile } : {}), ...(limit ? { limit } : {}), ...(after ? { after } : {}) });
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
  const page = await listFacts(deps.storage, caller.ownerGhii, filter);
  // An agent sees the facts of its own items; the account holder sees all of theirs.
  const items = caller.inPerson ? page.items : page.items.filter((f) => f.source.owner === caller.principal);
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
