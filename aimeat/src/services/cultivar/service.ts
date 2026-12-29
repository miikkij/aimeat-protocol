/**
 * @file src/services/cultivar/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cultivar: the registry of parts harvested from apps that settled in real use. A part
 *   is offered with its card, its versions and its promises; a builder finds it by the situation it
 *   is for, reads its card and takes one version, which it copies into the app between two marks.
 *
 *   THE RULES THIS FILE HOLDS:
 *   - A part is COPIED, never loaded. Nothing here serves a part as a script from an address; a
 *     version leaves this service only as text in a JSON answer, to be pasted into an app's source.
 *   - A version is named by its text and never changes (marks.ts). Offering the same text again
 *     offers nothing new.
 *   - What a version keeps is COMPUTED: the node runs the part's promises on every version
 *     (promise-run.ts), and the card says how many held. A version whose own promises failed is
 *     never the one handed to a builder who asked for no particular version.
 *   - A part's name belongs to the account that offered it first. Reach is the offerer's choice:
 *     own, one organism, or the whole node. Inside one organism a part is offered once its newest
 *     version's promises held on this node; for the whole node the operator offers it.
 *
 *   ONE CAPABILITY, ONE IMPLEMENTATION: the REST routes (routes/cultivar/) and the node MCP tools
 *   (mcp/cultivar.ts) call these functions with the caller object; the connector and the CLI call
 *   the routes.
 * @structure offerPart · getPart · searchParts · takePart · setPartStatus · removePart · tryText ·
 *   actorOf · canRead · recommendedVersion · versionStanding · Outcome · Refusal
 * @usage
 *   const out = await offerPart({ storage, config }, caller, body);
 *   if (!out.ok) return res.status(out.status).json(error(config.nodeId, out.code, out.message));
 * @version-history
 *   2026-12-29 — A part offered or withdrawn while the promises of its new version run keeps that status
 *     when the results are written (security review part H).
 *   2026-12-28 — An offer to a private organism the caller has no relation to answers as one to a missing
 *     organism (security review portion 87).
 *   2026-12-26 — Security review U5. Decision 10 (F-12e6e2e242): the operator's offer of a part to the whole
 *     node approves its newest version (CultivarPart.approved), and another account gets no newer one by
 *     default (take, card, list) until the operator offers it again; a part offered before this is bound
 *     to the newest version it had when its next one is added. Decision 17: the first offer of a new name
 *     answers 409 PART_LIMIT over MAX_PARTS_PER_ACCOUNT, counted under the account's offer lease.
 *     Decision 18 (C1): an agent an organism does not admit meets its parts as missing and offers none
 *     there (403 AGENT_NOT_ADMITTED).
 *   2026-12-27 — A closed account's node-wide part answers as a missing one (consumer accounts phase 5).
 *   2026-12-26 — A first offer whose account is erased between its text and its card takes the text back,
 *     because no card names it for the erasure (change proof of portion 71).
 *   2026-12-26 — Security review portion 71. A write of a part runs while the caller's account is the
 *     one read when the request started (accountsNow), so a request of an erased account stores nothing
 *     (F-4d7b20a80d). The first offer of a name claims it on the version read and answers NAME_TAKEN to
 *     the later of two accounts, whose text and promises are then not kept (F-bce7bc238e). One promise
 *     run at a time per account (run-lease.ts; F-34313d6537). A removal deletes the card only on the
 *     version it read, and puts it back when an app took a copy meanwhile (coherence Q3).
 *   v1.3.1 — 2026-12-25 — The runs give the storage, so the operator is told when the browser runs without
 *     its sandbox (security review, decisions of portions 53 and 54).
 *   v1.3.0 — 2026-12-04 — The card names the apps that use the part, for its maker and the operator.
 *   v1.2.0 — 2026-12-04 — The search answers parts only: `written_by_hand` is gone with the pair
 *     mechanism, and the sentences about a run no longer name unjudged promises.
 *   v1.1.0 — 2026-12-04 — The sentences about a run name the promises this node's machine could not
 *     judge, and count them neither as kept nor as broken (promise-run.ts summarise).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { accountsNow, AccountGoneError } from '../account/late-write.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { takeOfferLease, takeRunLease, RUN_BUSY_MESSAGE } from './internal/run-lease.js';
import { agentBarredMessage, barredAgentFor } from '../place/agent-access.js';
import { barredKnownAgent } from '../place/known-to.js';
import { appFilenameCandidates, splitAppRef } from '../app-record/app-ref.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { hashOf, normalise, wrapInMarks, HASH_RE, PART_NAME_RE } from './marks.js';
import { LIB_PATH_RE } from './internal/promise-page.js';
import { runPromises, summarise, type PromiseCount, type PromiseRun } from './internal/promise-run.js';
import { scoreCard, situationWords } from './search.js';
import { usersOf } from './internal/users.js';
import { OfferSchema, StatusSchema, TrySchema, firstIssue } from './input.js';
import {
  cultivarOwner, currentRun, isTried, listParts, newestOf, partOf, partRecordKey, promisesRecordKey, readPart, readPromises, readText,
  stageOf, textRecordKey, writeTextOnce, LIMITS, MAX_PARTS_PER_ACCOUNT, USE_KINDS,
  type CultivarDeps, type CultivarPart, type PartStatus, type PartVersion, type StoredPromises,
} from './internal/store.js';

export interface Refusal { ok: false; status: number; code: string; message: string }
export type Outcome = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;

export const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** Who is asking, as the reach and ownership rules need it. */
export interface Actor { principal: string; ownerGhii: string; operator: boolean }

/** The account a caller acts for, or the refusal for a caller that acts for no account here. */
export async function actorOf(c: CallerContext): Promise<Actor | Refusal> {
  if (c.visitor || c.kind === 'app' || c.kind === 'ecosystem' || c.anonymous || !c.ownerGhii) {
    return refuse(403, 'FORBIDDEN', 'Cultivar parts are read and offered by an account on this node: its owner or one of its agents.');
  }
  return { principal: c.principal, ownerGhii: c.ownerGhii, operator: await c.operator() };
}

const isRefusal = (v: unknown): v is Refusal => !!v && typeof v === 'object' && (v as Refusal).ok === false;
const missing = (name: string): Refusal => refuse(404, 'NOT_FOUND', `No Cultivar part "${name}". aimeat_cultivar_search lists the parts you can read.`);

async function isActiveMember(deps: CultivarDeps, organism: string, ownerGhii: string): Promise<boolean> {
  const m = await deps.storage.getMembership(organism, localAccountName(ownerGhii));
  return !!m && m.status === 'active';
}

/**
 * Whether this actor may read this part's card. Its offerer and the operator always; anyone else
 * only once it is offered or retired, and inside its reach. A reader outside the reach meets a
 * missing part, never a refusal that confirms the name.
 */
export async function canRead(deps: CultivarDeps, part: CultivarPart, actor: Actor): Promise<boolean> {
  if (actor.operator) return true;
  // An organism that admits only the agents it lists: any other agent meets its parts as missing, its
  // own owner's parts too, as it meets the organism's style kits and workspaces (security review U5, decision 18).
  if (part.reach === 'organism' && part.organism && await barredAgentFor(deps.storage, part.organism, actor.principal)) return false;
  if (part.offered_by_owner === actor.ownerGhii) return true;
  if (part.status === 'proposed') return false;
  // A part for the whole node is gone while its offerer's account is closed; the copies apps took stay theirs.
  if (part.reach === 'node') return !ownerWithheld(part.offered_by_owner);
  if (part.reach === 'organism') return !!part.organism && isActiveMember(deps, part.organism, actor.ownerGhii);
  return false;
}

/** How a version stands by its own promises: they held, one failed, or they did not run on this node. */
export function versionStanding(part: CultivarPart, v: PartVersion): 'held' | 'failed' | 'not-run' {
  const own = summarise(currentRun(part, v.hash), v.label);
  if (!own || own.of === 0) return 'not-run';
  return own.passed === own.of ? 'held' : 'failed';
}

/**
 * The newest version number `reader` gets by default from a part offered to the whole node: the one
 * the operator approved (CultivarPart.approved). Undefined when there is no such bound: for the
 * offerer, the operator, a part of another reach, and a part offered before approvals were recorded,
 * which offerPart binds when its next version is added (security review U5, decision 10).
 */
function approvedBound(part: CultivarPart, reader?: Pick<Actor, 'ownerGhii' | 'operator'>): number | undefined {
  if (!reader || part.reach !== 'node' || reader.operator || part.offered_by_owner === reader.ownerGhii || !part.approved) return undefined;
  // A hash no version has binds to none: versions are never removed, so this is a damaged record.
  return part.versions.find((v) => v.hash === part.approved)?.label ?? 0;
}

/**
 * The version a builder gets when it asks for none by name: the newest whose own promises did not
 * fail. With `reader`, a part offered to the whole node gives another account no version newer than
 * the one the operator approved; without one (the offerer's own lists, the operator's), every version counts.
 */
export function recommendedVersion(part: CultivarPart, reader?: Pick<Actor, 'ownerGhii' | 'operator'>): PartVersion | undefined {
  const bound = approvedBound(part, reader);
  for (let i = part.versions.length - 1; i >= 0; i--) {
    const v = part.versions[i]!;
    if (bound !== undefined && v.label > bound) continue;
    if (versionStanding(part, v) !== 'failed') return v;
  }
  return undefined;
}

/** Find a version by its 12-character name or its number. */
function findVersion(part: CultivarPart, which: string | number): PartVersion | undefined {
  const s = String(which).trim();
  return part.versions.find((v) => v.hash === s) ?? part.versions.find((v) => String(v.label) === s);
}

const count = (c: PromiseCount | null): { passed: number; of: number } | null => (c ? { passed: c.passed, of: c.of } : null);

/** What the node computed about one version, for a card. */
function versionView(part: CultivarPart, v: PartVersion, heldBy: number): Record<string, unknown> {
  const run = currentRun(part, v.hash);
  const newest = newestOf(part)!;
  const own = summarise(run, v.label);
  const all = summarise(run, newest.label);
  return {
    hash: v.hash, version: v.label, what: v.what, bytes: v.bytes, offered_at: v.offered_at,
    ...(v.urgent ? { urgent: v.urgent } : {}),
    held_by_apps: heldBy,
    promises: {
      standing: versionStanding(part, v),
      ...(own ? { own: count(own), failed: own.failed } : {}),
      // Every promise the part has now, held to this version: what an app on it does not have.
      ...(all && v.label < newest.label ? { held_to_newest: count(all) } : {}),
      ...(run && !run.ran ? { not_run: run.reason } : {}),
      ...(run ? { at: run.at } : {}),
    },
  };
}

/** What the runs say, in sentences a person can read. */
export function promiseSentences(part: CultivarPart): string[] {
  const out: string[] = [];
  const newest = newestOf(part);
  if (!newest) return out;
  if (!part.promises_hash) return [`"${part.name}" has no promises yet, so nothing about it is computed.`];
  const run = currentRun(part, newest.hash);
  if (!run || !run.ran) {
    return [`The promises have not run on version ${newest.label} on this node${run?.reason ? `: ${run.reason}` : '.'}`];
  }
  const own = summarise(run, newest.label)!;
  out.push(own.passed === own.of
    ? `Version ${newest.label} keeps all ${own.of} of its promises.`
    : `Version ${newest.label} fails ${own.of - own.passed} of its ${own.of} promises: ${own.failed.join('; ')}.`);
  const prev = part.versions[part.versions.length - 2];
  if (prev) {
    const kept = summarise(run, prev.label)!;
    out.push(kept.passed === kept.of
      ? `Version ${newest.label} keeps all ${kept.of} promises of version ${prev.label}.`
      : `Version ${newest.label} breaks ${kept.of - kept.passed} of the ${kept.of} promises of version ${prev.label}: ${kept.failed.join('; ')}.`);
    const back = summarise(currentRun(part, prev.hash), newest.label);
    if (back && back.of > 0) {
      out.push(back.passed === back.of
        ? `Version ${prev.label} also keeps all ${back.of} promises of version ${newest.label}.`
        : `Version ${prev.label} fails ${back.of - back.passed} of the ${back.of} promises version ${newest.label} keeps, which is what an app on version ${prev.label} gains by taking it.`);
    }
  }
  return out;
}

interface Holders { apps: number; changed: number; unexplained: number; byVersion: Map<string, number> }

/** How many apps hold a copy of a part, from the dependency map. */
export async function holdersOf(deps: CultivarDeps, name: string): Promise<Holders> {
  const edges = await deps.storage.listDependencyEdges({ toKind: 'part', toName: name });
  const byVersion = new Map<string, number>();
  let changed = 0;
  let unexplained = 0;
  for (const e of edges) {
    if (e.toVersion) byVersion.set(e.toVersion, (byVersion.get(e.toVersion) ?? 0) + 1);
    if (e.via === 'copy-changed') changed++;
    if (e.via === 'copy-unexplained') unexplained++;
  }
  return { apps: edges.length, changed, unexplained, byVersion };
}

/** The card as a reader gets it: every field, every version and what the node computed. */
async function cardView(deps: CultivarDeps, part: CultivarPart, reader: Actor): Promise<Record<string, unknown>> {
  const holders = await holdersOf(deps, part.name);
  const newest = newestOf(part);
  const run = newest ? currentRun(part, newest.hash) : undefined;
  const recommended = recommendedVersion(part, reader);
  return {
    name: part.name, job: part.job, use: part.use, ...(part.domain ? { domain: part.domain } : {}),
    use_when: part.use_when, not_when: part.not_when, entry_points: part.entry_points, needs: part.needs,
    ...(part.libs.length ? { libs: part.libs } : {}),
    travels_with: part.travels_with, cut: part.cut, evidence: part.evidence, origin: part.origin,
    reach: part.reach, ...(part.organism ? { organism: part.organism } : {}),
    status: part.status, stage: stageOf(part), offered_by: part.offered_by,
    ...(recommended ? { take: { hash: recommended.hash, version: recommended.label } } : {}),
    versions: part.versions.map((v) => versionView(part, v, holders.byVersion.get(v.hash) ?? 0)),
    promises: run?.ran && run.results
      ? { count: run.results.length, list: run.results.map((r) => ({ name: r.name, since: r.since, held: r.ok, ...(r.ok || !r.note ? {} : { note: r.note }) })) }
      : { count: null, list: [] },
    computed: promiseSentences(part),
    held_by: { apps: holders.apps, changed_with_a_reason: holders.changed, changed_without_a_reason: holders.unexplained },
    updated_at: part.updated_at,
  };
}

/** One row of a list: enough to choose a part, with the line that says when not to. */
function rowView(part: CultivarPart, reader: Actor, heldBy: number, matched?: string[]): Record<string, unknown> {
  const recommended = recommendedVersion(part, reader);
  const own = recommended ? summarise(currentRun(part, recommended.hash), recommended.label) : null;
  return {
    name: part.name, job: part.job, use: part.use, ...(part.domain ? { domain: part.domain } : {}),
    use_when: part.use_when, not_when: part.not_when, entry_points: part.entry_points,
    ...(recommended ? { take: { hash: recommended.hash, version: recommended.label } } : {}),
    versions: part.versions.length,
    promises: own ? { passed: own.passed, of: own.of } : null,
    held_by_apps: heldBy,
    reach: part.reach, status: part.status, stage: stageOf(part),
    ...(matched ? { matched } : {}),
  };
}

/** The status a part has after an offer, from its reach and what the runs said. */
function statusAfterOffer(next: CultivarPart, prev: CultivarPart | null): PartStatus {
  if (next.reach === 'own') return 'offered';
  const carried = prev && prev.reach === next.reach && prev.organism === next.organism && prev.status === 'offered';
  if (carried) return 'offered';
  // Inside one organism the promises decide; for the whole node the operator does.
  return next.reach === 'organism' && isTried(next) ? 'offered' : 'proposed';
}

/** Write the part record on the version that was read (record-cas.ts). */
async function writePart(deps: CultivarDeps, name: string, change: (cur: CultivarPart | null) => CultivarPart | null): Promise<CultivarPart | null> {
  let written: CultivarPart | null = null;
  await updateMemoryRecord(deps.storage, cultivarOwner(deps.config), partRecordKey(name), (rec) => {
    let cur: CultivarPart | null = null;
    if (rec) cur = (typeof rec.value === 'string' ? JSON.parse(rec.value) : rec.value) as CultivarPart;
    const next = change(cur);
    if (!next) return UNCHANGED;
    written = next;
    return { value: JSON.stringify(next), visibility: 'private', tags: ['cultivar', `use:${next.use}`, `status:${next.status}`, `reach:${next.reach}`], ttlHours: null };
  });
  return written;
}

/**
 * Run the promises on the versions that have no run with the current script, the newest first, at
 * most LIMITS.runsPerCall of them. A run that could not start (no browser, a busy node) ends the
 * round: the next version would get the same answer.
 */
async function runMissing(deps: CultivarDeps, part: CultivarPart, promises: StoredPromises, account: string): Promise<Record<string, PromiseRun>> {
  const runs: Record<string, PromiseRun> = {};
  const todo = [...part.versions].reverse().filter((v) => !currentRun(part, v.hash)?.ran).slice(0, LIMITS.runsPerCall);
  if (!todo.length) return runs;
  // The run is named by the script it ran, read here: a script another offer writes meanwhile is not named by it.
  const promisesHash = hashOf(promises.script);
  const lease = await takeRunLease(deps, account);
  if (!lease) {
    const busy: PromiseRun = { ran: false, reason: RUN_BUSY_MESSAGE, at: new Date().toISOString(), promises_hash: promisesHash };
    for (const v of todo) runs[v.hash] = { ...busy };
    return runs;
  }
  try {
    for (const v of todo) {
      const text = await readText(deps, part.name, v.hash);
      if (text === null) continue;
      const run = await runPromises(deps.config, {
        text, script: promises.script, fixtures: promises.fixtures, libs: part.libs, label: v.label, promisesHash,
      }, { storage: deps.storage });
      runs[v.hash] = run;
      if (!run.ran && !run.results) {
        // Not this version's fault: say the same for the others, so the card does not show an old script's result.
        for (const rest of todo) if (!runs[rest.hash]) runs[rest.hash] = { ...run };
        break;
      }
    }
  } finally {
    await lease.release();
  }
  return runs;
}

/** The caller's own app an origin names, as "owner/filename", or a refusal. */
async function ownAppRef(deps: CultivarDeps, actor: Actor, app: string): Promise<string | Refusal> {
  const ref = splitAppRef(app);
  const account = localAccountName(actor.ownerGhii);
  if (ref.owner && localAccountName(ref.owner) !== account) {
    return refuse(422, 'ORIGIN_NOT_YOURS', `origin.app names an app of your own account ("${account}/<app>"). For a part that came from somewhere else, say where in origin.note and leave origin.app out.`);
  }
  for (const filename of appFilenameCandidates(ref.name)) {
    if (await deps.storage.getAppByOwnerName(account, filename)) return `${account}/${filename}`;
  }
  return refuse(422, 'ORIGIN_NOT_FOUND', `origin.app "${app}" is not a published app of "${account}". Leave it out, or name the app the part was harvested from.`);
}

/**
 * Offer a part, a new version of one, or new promises for one. The first offer of a name needs the
 * whole card and a text; later offers send what changed. The promises run before the answer, and
 * the answer says what they computed.
 */
export async function offerPart(deps: CultivarDeps, c: CallerContext, raw: unknown): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  // Read before every check: a part written for an account erased meanwhile would pass to the next holder of the name.
  const accounts = await accountsNow(deps.storage, actor.ownerGhii);
  const parsed = OfferSchema.safeParse(raw);
  if (!parsed.success) return refuse(400, 'VALIDATION_ERROR', firstIssue(parsed.error));
  const input = parsed.data;
  const card = input.part;
  const name = card.name;

  const prev = await readPart(deps, name);
  if (prev && prev.offered_by_owner !== actor.ownerGhii) {
    return refuse(409, 'NAME_TAKEN', `The name "${name}" is already a part. A part's name is its address on this node: pick another.`);
  }
  if (prev?.status === 'retired') {
    return refuse(409, 'PART_RETIRED', `"${name}" is retired, and a retired name stays retired. Offer the part under a new name.`);
  }
  if (prev?.reach === 'organism' && prev.organism) {
    const barred = await barredAgentFor(deps.storage, prev.organism, actor.principal);
    if (barred) return refuse(403, 'AGENT_NOT_ADMITTED', agentBarredMessage(barred, actor.principal));
  }
  if (!prev) {
    const owed = (['job', 'use', 'use_when', 'not_when', 'entry_points', 'origin'] as const).filter((k) => card[k] === undefined);
    if (owed.length || input.text === undefined) {
      return refuse(422, 'CARD_INCOMPLETE', `A new part needs its whole card and a text: ${[...owed.map((k) => `part.${k}`), ...(input.text === undefined ? ['text'] : [])].join(', ')} ${owed.length + (input.text === undefined ? 1 : 0) === 1 ? 'is' : 'are'} missing. `
        + `use is one of ${USE_KINDS.join(', ')}; not_when says when the part must not be used.`);
    }
  }
  const use = card.use ?? prev!.use;
  const domain = card.domain ?? prev?.domain;
  if (use === 'domain' && !domain?.trim()) {
    return refuse(422, 'DOMAIN_MISSING', 'A part of use "domain" names its field in part.domain, e.g. "tender documents".');
  }
  const libs = card.libs ?? prev?.libs ?? [];
  const badLib = libs.find((l) => !LIB_PATH_RE.test(l));
  if (badLib !== undefined) {
    return refuse(422, 'LIB_NOT_SERVED', `part.libs lists libraries this node serves, as their paths, e.g. "/lib/three.min.js". "${badLib}" is not one.`);
  }
  const reach = card.reach ?? prev?.reach ?? 'own';
  const organism = reach === 'organism' ? (card.organism ?? prev?.organism) : undefined;
  if (reach === 'organism') {
    if (!organism || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/.test(organism)) {
      return refuse(422, 'ORGANISM_MISSING', 'A part for one organism names it in part.organism.');
    }
    // An agent the organism does not admit hears why, as on the organism's other routes (decision 18). One
    // whose owner has no relation to a private organism goes on to the refusal of a missing id below.
    const barred = await barredKnownAgent(deps.storage, organism, { principal: actor.principal, owner: localAccountName(actor.ownerGhii) });
    if (barred) return refuse(403, 'AGENT_NOT_ADMITTED', agentBarredMessage(barred, actor.principal));
    if (!(await isActiveMember(deps, organism, actor.ownerGhii))) {
      return refuse(403, 'NOT_A_MEMBER', 'You offer a part to an organism you are an active member of.');
    }
  } else if (card.organism !== undefined) {
    return refuse(422, 'ORGANISM_WITHOUT_REACH', `part.organism goes with reach "organism" only. This part's reach is "${reach}".`);
  }
  let origin = prev?.origin ?? { note: '' };
  if (card.origin) {
    origin = { note: card.origin.note };
    if (card.origin.app) {
      const ref = await ownAppRef(deps, actor, card.origin.app);
      if (isRefusal(ref)) return ref;
      origin.app = ref;
    }
  }

  // Every refusal stands above this line: nothing below it is written before all of them passed.
  let offered: { hash: string; isNew: boolean } | null = null;
  if (input.text !== undefined) {
    if (!normalise(input.text)) return refuse(422, 'TEXT_EMPTY', 'text is the code of the version, and it is empty.');
    const hash = hashOf(input.text);
    const isNew = !prev?.versions.some((v) => v.hash === hash);
    if (isNew && (prev?.versions.length ?? 0) >= LIMITS.versions) {
      return refuse(409, 'TOO_MANY_VERSIONS', `A part holds at most ${LIMITS.versions} versions. Offer this one as a part of its own.`);
    }
    offered = { hash, isNew };
  }
  const fixtures = input.promises?.fixtures ?? {};
  const fixtureNames = Object.keys(fixtures);
  if (fixtureNames.length > LIMITS.fixtures || fixtureNames.reduce((n, k) => n + fixtures[k]!.length, 0) > LIMITS.fixtureChars) {
    return refuse(413, 'FIXTURES_TOO_LARGE', `The promises read at most ${LIMITS.fixtures} files of ${Math.round(LIMITS.fixtureChars / 1024)} kB together, as base64.`);
  }

  // A first offer of a new name counts the account's parts while it holds the account's offer lease,
  // until its card is written, so two first offers at once do not both pass the limit (security review U5, decision 17).
  const offerLease = prev ? null : await takeOfferLease(deps, localAccountName(actor.ownerGhii));
  if (!prev && !offerLease) {
    return refuse(409, 'OFFER_BUSY', 'Your account offers another new part at this moment. Try again when that offer has ended.');
  }
  if (!prev && (await listParts(deps)).filter((p) => p.offered_by_owner === actor.ownerGhii).length >= MAX_PARTS_PER_ACCOUNT) {
    await offerLease!.release();
    return refuse(409, 'PART_LIMIT', `An account holds at most ${MAX_PARTS_PER_ACCOUNT} parts, retired ones included, and yours holds that many. `
      + 'Remove a part no app holds (aimeat_cultivar_status with remove true, or DELETE /v1/cultivar/parts/:name), or offer this one as a new version of a part you have.');
  }
  let storedText = false;

  const promisesHash = input.promises ? hashOf(input.promises.script) : prev?.promises_hash ?? null;
  const now = new Date().toISOString();
  // Why the card was not written: another account claimed the name, or retired it, after the read above.
  let lost = null as Refusal | null;
  const build = (cur: CultivarPart | null): CultivarPart | null => {
    lost = null;
    if (cur && cur.offered_by_owner !== actor.ownerGhii) {
      lost = refuse(409, 'NAME_TAKEN', `The name "${name}" is already a part. A part's name is its address on this node: pick another.`);
      return null;
    }
    if (cur?.status === 'retired') {
      lost = refuse(409, 'PART_RETIRED', `"${name}" is retired, and a retired name stays retired. Offer the part under a new name.`);
      return null;
    }
    const versions = [...(cur?.versions ?? [])];
    let approved = cur?.approved;
    if (offered) {
      const at = versions.findIndex((v) => v.hash === offered!.hash);
      if (at < 0) {
        // A part the operator offered to the node before approvals were recorded is bound to the newest
        // version it had then, before this one joins it (security review U5, decision 10).
        if (!approved && cur?.reach === 'node' && cur.status === 'offered') approved = newestOf(cur)?.hash;
        versions.push({
          hash: offered.hash, label: versions.length + 1, what: input.what ?? '', bytes: Buffer.byteLength(normalise(input.text!), 'utf8'),
          offered_at: now, ...(input.urgent ? { urgent: input.urgent } : {}),
        });
      } else {
        versions[at] = { ...versions[at]!, ...(input.what !== undefined ? { what: input.what } : {}), ...(input.urgent ? { urgent: input.urgent } : {}) };
      }
    }
    const next: CultivarPart = {
      spec: 'aimeat.cultivar.part/v1', name,
      job: card.job ?? cur!.job, use, ...(domain ? { domain } : {}),
      use_when: card.use_when ?? cur!.use_when, not_when: card.not_when ?? cur!.not_when,
      entry_points: card.entry_points ?? cur!.entry_points, needs: card.needs ?? cur?.needs ?? [], libs,
      travels_with: card.travels_with ?? cur?.travels_with ?? '', cut: card.cut ?? cur?.cut ?? '', evidence: card.evidence ?? cur?.evidence ?? '',
      origin, reach, ...(organism ? { organism } : {}),
      status: cur?.status ?? 'proposed',
      offered_by: cur?.offered_by ?? actor.principal, offered_by_owner: actor.ownerGhii,
      versions, promises_hash: promisesHash, runs: cur?.runs ?? {}, ...(approved ? { approved } : {}),
      created_at: cur?.created_at ?? now, updated_at: now,
    };
    next.status = statusAfterOffer(next, cur);
    return next;
  };
  // The text this call stored belongs to no part of this account: taken back, unless the part that won lists it too.
  const takeBackText = async (): Promise<void> => {
    const winner = await readPart(deps, name);
    if (storedText && !winner?.versions.some((v) => v.hash === offered!.hash)) {
      await deps.storage.bulkDeleteMemory([{ ownerGaii: cultivarOwner(deps.config), key: textRecordKey(name, offered!.hash) }]);
    }
  };
  let claimed: CultivarPart | null;
  try {
    // The version: named by its text, stored once under that name, before the card names it.
    storedText = offered?.isNew ? await accounts.write(() => writeTextOnce(deps, name, offered!.hash, normalise(input.text!))) : false;
    claimed = await accounts.write(() => writePart(deps, name, build));
  } catch (err) {
    // The account was erased between the text and the card: no card names the text, so the erasure
    // cannot find it, and it is taken back here (change proof of portion 71).
    if (err instanceof AccountGoneError) await takeBackText();
    throw err;
  } finally {
    await offerLease?.release();
  }
  if (!claimed) {
    await takeBackText();
    return lost ?? refuse(409, 'NAME_TAKEN', `The name "${name}" is already a part. A part's name is its address on this node: pick another.`);
  }
  let part: CultivarPart = claimed;

  // The promises: one script for the part, each promise saying the version it holds from. Written once
  // the name is this account's, so a losing first offer never replaces the winner's script.
  if (input.promises) {
    const value: StoredPromises = { spec: 'aimeat.cultivar.promises/v1', name, script: input.promises.script, fixtures };
    await accounts.write(() => updateMemoryRecord(deps.storage, cultivarOwner(deps.config), promisesRecordKey(name),
      () => ({ value: JSON.stringify(value), visibility: 'private', tags: ['cultivar', 'promises'], ttlHours: null })));
  }

  const promises = input.run === false ? null : await readPromises(deps, name);
  if (promises && part.promises_hash) {
    const runs = await runMissing(deps, part, promises, localAccountName(actor.ownerGhii));
    if (Object.keys(runs).length) {
      part = (await accounts.write(() => writePart(deps, name, (cur) => {
        // A part retired or passed out of this account while the promises ran keeps its status and account.
        if (!cur || cur.offered_by_owner !== actor.ownerGhii) return null;
        // So does one offered or withdrawn meanwhile: the status is decided from the card as it is now.
        const next = { ...cur, runs: { ...cur.runs, ...runs } };
        const withdrawn = claimed.status === 'offered' && cur.status === 'proposed';
        if (cur.status !== 'retired' && !withdrawn) next.status = statusAfterOffer(next, cur);
        return next;
      }))) ?? part;
    }
  }

  const version = offered ? part.versions.find((v) => v.hash === offered!.hash) : newestOf(part);
  const waiting = part.status === 'proposed'
    ? (part.reach === 'node'
      ? 'It is stored as proposed: the node\'s operator offers a part to everyone on the node (aimeat_cultivar_status, status "offered"). Until then you alone take it.'
      : 'It is stored as proposed: a part is offered to an organism once the promises of its newest version have run on this node and all held. Until then you alone take it.')
    : part.reach === 'own' ? 'It is yours alone. Offer it with reach "organism" or "node" when others should take it.' : `It is offered to ${part.reach === 'node' ? 'everyone on this node' : 'the members of the organism'}.`;
  return {
    ok: true, status: prev ? 200 : 201,
    data: {
      part: name,
      ...(version ? { version: { hash: version.hash, version: version.label }, new_version: !!offered?.isNew } : {}),
      status: part.status, stage: stageOf(part), reach: part.reach,
      computed: promiseSentences(part),
      next: `${waiting}${part.promises_hash ? '' : ' It has no promises yet: send promises { script, fixtures? } with the next offer, because a part without tests is only a card.'}`,
    },
  };
}

/** One part's card, whole. */
export async function getPart(deps: CultivarDeps, c: CallerContext, name: string): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  if (!PART_NAME_RE.test(name)) return missing(name);
  const part = await readPart(deps, name);
  if (!part || !(await canRead(deps, part, actor))) return missing(name);
  const card = await cardView(deps, part, actor);
  // Its maker and the operator also read which apps use it (users.ts: names only for apps they may see).
  if (actor.operator || part.offered_by_owner === actor.ownerGhii) card.used_by = await usersOf(deps, part, actor);
  return { ok: true, data: { part: card } };
}

export interface SearchQuery { use?: string; situation?: string; status?: string; limit?: number }

/**
 * Find parts by kind of use and by the situation, said in plain words. With no situation it lists
 * every part the caller can read. A retired part is listed only when asked for by its status.
 */
export async function searchParts(deps: CultivarDeps, c: CallerContext, query: SearchQuery): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  if (query.use && !(USE_KINDS as readonly string[]).includes(query.use)) {
    return refuse(400, 'UNKNOWN_USE', `use is one of ${USE_KINDS.join(', ')}.`);
  }
  const limit = Math.min(Math.max(Math.floor(query.limit ?? 50), 1), 200);
  const words = query.situation ? situationWords(query.situation.slice(0, 2000)) : [];
  const found: Array<{ part: CultivarPart; score: number; matched?: string[] }> = [];
  for (const part of await listParts(deps)) {
    if (query.use && part.use !== query.use) continue;
    if (query.status ? part.status !== query.status : part.status === 'retired') continue;
    if (!(await canRead(deps, part, actor))) continue;
    if (!words.length) { found.push({ part, score: 0 }); continue; }
    const s = scoreCard(part, words);
    if (s.fits) found.push({ part, score: s.score, matched: s.matched });
  }
  found.sort((a, b) => b.score - a.score || a.part.name.localeCompare(b.part.name));
  const parts: Record<string, unknown>[] = [];
  for (const f of found.slice(0, limit)) parts.push(rowView(f.part, actor, (await holdersOf(deps, f.part.name)).apps, f.matched));
  return {
    ok: true,
    data: {
      parts, count: parts.length,
      ...(words.length ? { situation_words: words } : {}),
      note: parts.length
        ? 'Read not_when before you take a part: it says where the part does not belong. aimeat_cultivar_get reads one card whole; aimeat_cultivar_take answers the text to copy.'
        : (words.length
          ? 'No part\'s card says it is for this. Say the situation in other words, list everything by leaving situation out, or build it in the app: a part is harvested later, from an app that settled in use.'
          : 'No parts yet. A part is harvested from an app that settled in real use, with the harvest reading (skill aimeat-cultivar).'),
    },
  };
}

/** How to copy a part, said once for every take. */
const HOW_TO_COPY = 'Paste `copy` into the app\'s script as the app\'s own code, with both marks. The app then runs exactly this text until it takes another version: '
  + 'never load a part from an address. An app that changes its copy adds one line under the first mark, /* cultivar:changed <why this copy differs> */, '
  + 'and the next publish records the reason. In the app\'s build notes, say the part was taken and what it is for here.';

/**
 * Take one version: the answer is the text to copy between the marks. With no version it is the
 * newest whose own promises did not fail. `from` names the version the app holds now, and the
 * answer then says what the newer one keeps of it.
 */
export async function takePart(deps: CultivarDeps, c: CallerContext, name: string, opts: { version?: string; from?: string }): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  if (!PART_NAME_RE.test(name)) return missing(name);
  const part = await readPart(deps, name);
  if (!part || !(await canRead(deps, part, actor))) return missing(name);
  const mine = part.offered_by_owner === actor.ownerGhii;
  if (part.status !== 'offered' && !mine) {
    return refuse(409, 'NOT_OFFERED', part.status === 'retired'
      ? `"${name}" is retired: nobody takes it into a new app. An app that holds a copy keeps running it.`
      : `"${name}" is not offered yet, and only its offerer takes it before that.`);
  }
  const version = opts.version ? findVersion(part, opts.version) : (recommendedVersion(part, actor) ?? (mine ? newestOf(part) : undefined));
  if (!version) {
    return opts.version
      ? refuse(404, 'VERSION_NOT_FOUND', `"${name}" has no version "${opts.version}". Its versions: ${part.versions.map((v) => `${v.label} (${v.hash})`).join(', ')}.`)
      : refuse(409, 'NO_VERSION_HOLDS', `Every version of "${name}" fails its own promises on this node, so none is handed out. Its card says which promises failed.`);
  }
  const text = await readText(deps, name, version.hash);
  if (text === null) return refuse(404, 'VERSION_NOT_FOUND', `This node does not hold the text of version ${version.label} of "${name}".`);
  const standing = versionStanding(part, version);
  const own = summarise(currentRun(part, version.hash), version.label);
  const newest = newestOf(part)!;

  let update: Record<string, unknown> | undefined;
  if (opts.from) {
    const held = HASH_RE.test(opts.from) ? part.versions.find((v) => v.hash === opts.from) : findVersion(part, opts.from);
    if (!held) {
      update = { from: opts.from, known: false, note: 'This node does not hold the version the app took, so it cannot say what the newer one keeps of it. Run the part\'s promises on your copy with aimeat_cultivar_try.' };
    } else if (held.label >= version.label) {
      update = { from: { hash: held.hash, version: held.label }, known: true, note: 'The app already holds this version or a newer one.' };
    } else {
      const kept = summarise(currentRun(part, version.hash), held.label);
      const urgent = part.versions.filter((v) => v.label > held.label && v.label <= version.label && v.urgent);
      update = {
        from: { hash: held.hash, version: held.label }, known: true,
        ...(kept ? { keeps: { passed: kept.passed, of: kept.of }, ...(kept.failed.length ? { breaks: kept.failed } : {}) } : {}),
        ...(urgent.length ? { urgent: urgent.map((v) => ({ version: v.label, why: v.urgent })) } : {}),
        what_changed: part.versions.filter((v) => v.label > held.label && v.label <= version.label).map((v) => ({ version: v.label, what: v.what })),
        next: 'Put the new text between the marks in a draft of the app. Then run the part\'s promises on the copy (aimeat_cultivar_try with the text between the marks, when the app changed its copy) '
          + 'and the app\'s own promises on the app. A failure is fixed before the app uses the new version: publish only when both hold.',
      };
    }
  }
  return {
    ok: true,
    data: {
      part: name, version: { hash: version.hash, version: version.label, what: version.what },
      newest: version.hash === newest.hash,
      copy: wrapInMarks(name, version.hash, text),
      bytes: version.bytes,
      how: HOW_TO_COPY,
      job: part.job, not_when: part.not_when, entry_points: part.entry_points, needs: part.needs,
      ...(part.libs.length ? { libs: part.libs } : {}),
      promises: own ? { standing, passed: own.passed, of: own.of } : { standing },
      ...(update ? { update } : {}),
    },
  };
}

/**
 * Move a part through its life, or mark one of its versions urgent. The operator moves a part to
 * any status. Its offerer retires it, and offers or withdraws one whose reach is narrower than the
 * node. Marking a version urgent is the offerer's and the operator's.
 */
export async function setPartStatus(deps: CultivarDeps, c: CallerContext, name: string, raw: unknown): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  const accounts = await accountsNow(deps.storage, actor.ownerGhii);
  const parsed = StatusSchema.safeParse(raw);
  if (!parsed.success) return refuse(400, 'VALIDATION_ERROR', firstIssue(parsed.error));
  const input = parsed.data;
  if (input.status === undefined && input.urgent === undefined) {
    return refuse(400, 'NOTHING_TO_CHANGE', 'Send status ("proposed", "offered" or "retired"), or urgent { version, why }.');
  }
  if (!PART_NAME_RE.test(name)) return missing(name);
  const part = await readPart(deps, name);
  if (!part || !(await canRead(deps, part, actor))) return missing(name);
  const mine = part.offered_by_owner === actor.ownerGhii;
  if (!mine && !actor.operator) {
    return refuse(403, 'NOT_ALLOWED', 'A part is changed by the account that offered it, or by the node\'s operator.');
  }
  if (input.status && input.status !== 'retired' && !actor.operator && part.reach === 'node') {
    return refuse(403, 'OPERATOR_OFFERS', 'A part is offered to everyone on the node, or withdrawn from them, by the node\'s operator. Its offerer may retire it.');
  }
  if (input.status === 'offered' && !actor.operator && part.reach === 'organism' && !isTried(part)) {
    return refuse(409, 'NOT_TRIED', 'A part is offered to an organism once the promises of its newest version have run on this node and all held. Its card says where they stand.');
  }
  let target: PartVersion | undefined;
  if (input.urgent) {
    target = findVersion(part, input.urgent.version);
    if (!target) return refuse(404, 'VERSION_NOT_FOUND', `"${name}" has no version "${input.urgent.version}".`);
  }
  const previous = part.status;
  let passedOn = false as boolean;
  const written = await accounts.write(() => writePart(deps, name, (cur) => {
    // Decided on the account the part had when it was read: one erased meanwhile is nobody's to change.
    passedOn = !!cur && cur.offered_by_owner !== part.offered_by_owner;
    if (!cur || passedOn) return null;
    // The operator's offer to the whole node approves the newest version, and only that one: a later
    // version reaches another account by default once the operator offers the part again (decision 10).
    const approves = actor.operator && input.status === 'offered' && cur.reach === 'node' ? newestOf(cur)?.hash : undefined;
    return {
      ...cur,
      ...(input.status ? { status: input.status } : {}),
      ...(approves ? { approved: approves } : {}),
      versions: cur.versions.map((v) => {
        if (!target || v.hash !== target.hash) return v;
        const next: PartVersion = { ...v };
        if (input.urgent!.why.trim()) next.urgent = input.urgent!.why.trim(); else delete next.urgent;
        return next;
      }),
      updated_at: new Date().toISOString(),
    };
  }));
  if (passedOn) return missing(name);
  const approvedNow = written && actor.operator && input.status === 'offered' && written.reach === 'node'
    ? written.versions.find((v) => v.hash === written.approved) : undefined;
  return {
    ok: true,
    data: {
      part: name, status: written?.status ?? previous, previous,
      ...(approvedNow ? { approved: { hash: approvedNow.hash, version: approvedNow.label } } : {}),
      ...(target ? { urgent: { version: target.label, why: input.urgent!.why.trim() || null } } : {}),
    },
  };
}

/**
 * Remove a part no app holds: its card, every version's text and its promises. A part some app
 * holds a copy of is retired instead, because that app's page still says which part it holds.
 */
export async function removePart(deps: CultivarDeps, c: CallerContext, name: string): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  const accounts = await accountsNow(deps.storage, actor.ownerGhii);
  if (!PART_NAME_RE.test(name)) return missing(name);
  const owner = cultivarOwner(deps.config);
  // The record and its version together: the card is deleted only as it was read here.
  const rec = await deps.storage.getMemory(owner, partRecordKey(name));
  const part = partOf(rec);
  if (!rec || !part || !(await canRead(deps, part, actor))) return missing(name);
  if (part.offered_by_owner !== actor.ownerGhii && !actor.operator) {
    return refuse(403, 'NOT_ALLOWED', 'A part is removed by the account that offered it, or by the node\'s operator.');
  }
  const inUse = (apps: number): Refusal => refuse(409, 'PART_IN_USE', `${apps} app${apps === 1 ? ' holds' : 's hold'} a copy of "${name}". Retire it (status "retired"): the apps keep their copies, and nobody new takes it.`);
  const holders = await holdersOf(deps, name);
  if (holders.apps > 0) return inUse(holders.apps);
  if (!await accounts.write(() => deps.storage.deleteMemoryIfVersion(owner, partRecordKey(name), rec.version))) {
    return refuse(409, 'PART_CHANGED', `"${name}" changed while it was being removed (a new version, its card or its status). Read its card again and remove it then.`);
  }
  // An app that took a copy meanwhile keeps its part: the card comes back out of the bin.
  const after = await holdersOf(deps, name);
  if (after.apps > 0) {
    await deps.storage.restoreMemory(owner, partRecordKey(name));
    return inUse(after.apps);
  }
  for (const v of part.versions) await deps.storage.deleteMemory(owner, textRecordKey(name, v.hash));
  await deps.storage.deleteMemory(owner, promisesRecordKey(name));
  return { ok: true, data: { part: name, removed: true, versions: part.versions.length } };
}

/**
 * Hold a text to a part's promises and store nothing: an app's changed copy before it takes an
 * update, or a version before it is offered. The answer names every promise that failed.
 */
export async function tryText(deps: CultivarDeps, c: CallerContext, name: string, raw: unknown): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  const parsed = TrySchema.safeParse(raw);
  if (!parsed.success) return refuse(400, 'VALIDATION_ERROR', firstIssue(parsed.error));
  if (!PART_NAME_RE.test(name)) return missing(name);
  const part = await readPart(deps, name);
  if (!part || !(await canRead(deps, part, actor))) return missing(name);
  const promises = await readPromises(deps, name);
  if (!promises || !part.promises_hash) {
    return refuse(409, 'NO_PROMISES', `"${name}" has no promises, so there is nothing to hold a text to.`);
  }
  const text = normalise(parsed.data.text);
  if (!text) return refuse(422, 'TEXT_EMPTY', 'text is the code to try, and it is empty.');
  const hash = hashOf(text);
  const known = part.versions.find((v) => v.hash === hash);
  // One run of an account at a time (run-lease.ts): it holds one of the node's headless slots.
  const lease = await takeRunLease(deps, localAccountName(actor.ownerGhii));
  if (!lease) return { ok: true, data: { part: name, ran: false, reason: RUN_BUSY_MESSAGE } };
  let run: PromiseRun;
  try {
    run = await runPromises(deps.config, {
      text, script: promises.script, fixtures: promises.fixtures, libs: part.libs, label: known?.label ?? 0, promisesHash: part.promises_hash,
    }, { storage: deps.storage });
  } finally {
    await lease.release();
  }
  if (!run.ran || !run.results) {
    return { ok: true, data: { part: name, ran: false, reason: run.reason ?? 'The promises did not run.' } };
  }
  // A copy is held to the promises of the version it was taken from. The promises added after that
  // version are what the copy does not have yet, which is no fault of the copy.
  const taken = parsed.data.taken !== undefined ? findVersion(part, parsed.data.taken) : undefined;
  if (parsed.data.taken !== undefined && !taken) {
    return refuse(404, 'VERSION_NOT_FOUND', `"${name}" has no version "${parsed.data.taken}". Its versions: ${part.versions.map((v) => `${v.label} (${v.hash})`).join(', ')}.`);
  }
  const held = taken ? run.results.filter((r) => r.since <= taken.label) : run.results;
  const later = taken ? run.results.filter((r) => r.since > taken.label) : [];
  const failed = held.filter((r) => !r.ok);
  return {
    ok: true,
    data: {
      part: name, ran: true, text: { hash, ...(known ? { version: known.label } : { version: null }) },
      ...(taken ? { held_to: { hash: taken.hash, version: taken.label } } : {}),
      promises: { passed: held.length - failed.length, of: held.length },
      failed: failed.map((r) => ({ name: r.name, since: r.since, note: r.note })),
      ...(later.length ? { added_later: { passed: later.filter((r) => r.ok).length, of: later.length, note: `Promises the part gained after version ${taken!.label}. The text was not taken from a version that keeps them.` } } : {}),
      ...(run.page_errors ? { page_errors: run.page_errors } : {}),
      next: failed.length
        ? 'A promise the copy breaks on purpose is named in its reason line (cultivar:changed). Any other failure is fixed before the app uses this text.'
        : `Every promise ${taken ? `of version ${taken.label}` : 'of the part'} holds on this text.`,
    },
  };
}
