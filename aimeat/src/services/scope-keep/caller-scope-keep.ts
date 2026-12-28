/**
 * @file src/services/scope-keep/caller-scope-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that keeps the callers of an extension working when
 *   services/extension/internal/caller-scope-ask.ts starts to ask the calling credential for a permission word:
 *   storage:read for ctx.files.read and ctx.datapackage.open / rows, storage:write and memory:write for
 *   ctx.datapackage.publish / fail.
 *
 *   WHY. Until 2026-12-25 an extension read files and published packages for its caller whatever the
 *   caller's own permissions were. An app, an agent, an ecosystem app or a personal access token whose
 *   working use goes through such an extension would be refused after the update without anybody having
 *   changed it. Nothing that works on an existing node stops working (Jouni, 2026-12-25).
 *
 *   APPS (services/app/scope-allowance.ts keepWorkingAppsOnce). An app published before the step whose
 *   code, or a cortex library it loads, calls an extension and names it, or that is recorded as having
 *   called it, gets the words that extension's scripts ask for and its sign-in does not ask for: on its
 *   scope allowance and its live grants. The record names the app by its file name, so the person's sign-in
 *   says which app it is; of two apps of one file name the person is signed in to, the one whose publisher
 *   installed the extension is taken, and none when that does not tell them apart. A word its owner removed is not given back, and a grant its
 *   holder narrowed by hand stays as it is. A name counts when it stands as a whole path part or string
 *   in code that calls extensions and one of the extension's action ids is in that code too. Only a grant
 *   that holds ext:invoke gets a word, and only an app that asks for it, kept it, or has such a grant gets
 *   an allowance: without that word the call was refused before the step too, so there was no use to keep.
 *   A node that ran the step before 2026-12-28 did not ask this; caller-scope-repair.ts repairs it.
 *
 *   AGENTS, ECOSYSTEM APPS AND PERSONAL ACCESS TOKENS that existed before the step, hold ext:invoke and
 *   are recorded as having called such an extension (services/extension/asking-extensions.ts) get the
 *   words it asks of them. An agent or a token calling its owner's own extension is not asked for the
 *   read word, so it is not given one there. A principal made before the day the node began to record REST
 *   calls can have called an extension with no record of it: it is taken to have called those of its own
 *   account, as services/app/rest-scope-keep-working-migration.ts takes every principal from before its
 *   gates. Anonymous mode's shared agent gets nothing.
 *
 *   ONLY WHAT THE USE NEEDED (Jouni, 2026-12-28). A recorded call that names its action, of a principal or of
 *   an app, gives the words that action's script asks for; a call that names none, and an app found by its
 *   code alone, are read as the whole extension. Comments ask for nothing. A word the account's history says
 *   the principal was given before, and that is not on its list now, was taken away and is not given again
 *   (./words-had.ts says which history tells it).
 *
 *   AI FUNCTIONS whose body is an extension action (services/ai-functions/caller-words-keep.ts). A stored
 *   version that runs in its owner's name gets the words beside its definition. A principal recorded as
 *   having run a function that runs as its caller gets them as above, without ext:invoke, which running a
 *   function does not ask.
 *
 *   A TOKEN IS A CEILING. The words take effect from the principal's next session token, as in the
 *   earlier steps; an app grant has them from its next refresh.
 *
 *   WHO IS TOLD. The owner of each app, principal and function by one line in the account feed per kind,
 *   and the operator by one incident on the Security page. Each change is noted in a record of the step as it
 *   is made, so a run that stops halfway is told about by the run that finishes it. The step runs once per
 *   node: a new install, a new app, a new principal and a new function get nothing.
 * @structure EXTENSION_CALLER_KEEP_KEY · CALL_SCOPE · CallerKeepResult · keepExtensionCallersOnce(storage, config, opts?)
 * @usage
 *   await keepExtensionCallersOnce(storage, config, { existedBefore: before });   // once-only-keep-steps.ts
 * @version-history
 *   v1.4.0 — 2026-12-28 — A recorded call gives the words of the action it used, and a word taken away earlier
 *     stays off (security review portion 86, G-3).
 *   v1.3.0 — 2026-12-28 — An app and a grant without ext:invoke get no word, and a word taken off a principal
 *     after an unfinished run is not given again (security review portion 86).
 *   v1.2.0 — 2026-12-26 — A recorded app is the one the person signed in to, not every app of its file name; what
 *     a run changed before it stopped is told by the next run; a free call over MCP counts (asking-extensions.ts).
 *   v1.1.0 — 2026-12-25 — AI functions with an extension body, and the principals that ran one as themselves.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appSlug } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { packageOfReadScope } from '../../utils/package-read-scope.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { functionCallsOf, keepFunctionWords, type KeptFunction } from '../ai-functions/caller-words-keep.js';
import { keepWorkingAppsOnce, type KeptApp } from '../app/scope-allowance.js';
import { EXTENSION_CALLER_RULE, EXTENSION_PACKAGE_READ_RULE, type ScopeNeed } from '../app/scope-needs.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { claimOnceOnlyStep, keptBefore, madeBefore } from '../once-only-step.js';
import { keptAccounts, tellAppOwners, tellOwners, type KeptPrincipal } from '../app/rest-scope-keep-working-migration.js';
import { updateRecord } from '../record-cas.js';
import { changeScopeList, type ScopeListTarget } from '../scope/list-swap.js';
import { recordSecurityIncident } from '../security-incident.js';
import {
    addAsking, extensionCallsOf, readAskingExtensions, restCallsRecordedSince,
    type AskingExtension, type AskingExtensions, type PrincipalCalls,
} from '../extension/asking-extensions.js';
import { wordsHadBefore, type WordsHad } from './words-had.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const EXTENSION_CALLER_KEEP_KEY = 'migrations.extension-caller-scopes.keep';

/** Beside it while the step is unfinished: what its runs changed so far. */
const PROGRESS_KEY = `${EXTENSION_CALLER_KEEP_KEY}.changed`;

/**
 * What POST /v1/ext asks of every caller: an app or a grant without it had no use to keep. The step's record
 * says `holding` when every run of it asked for the word, so caller-scope-repair.ts leaves that node alone.
 */
export const CALL_SCOPE = 'ext:invoke';

const READ = 'storage:read';
const PUBLISH = ['storage:write', 'memory:write'] as const;

export interface CallerKeepResult {
    /** False on a node that ran it before: nothing was read or written. */
    ran: boolean;
    apps: KeptApp[];
    agents: KeptPrincipal[];
    ecosystemApps: KeptPrincipal[];
    tokens: KeptPrincipal[];
    /** AI functions that run in their owner's name and got words on a stored version. */
    functions: KeptFunction[];
}

type KeptList = Exclude<keyof CallerKeepResult, 'ran'>;
type Kept = CallerKeepResult[KeptList][number];
interface Progress {
    /** Notes one change in the record of the step and in the result. */
    note(list: KeptList, kept: Kept): Promise<void>;
    /** The words an earlier, unfinished run gave this one. */
    givenBefore(list: KeptList, id: string): readonly string[];
    /** Did every run so far give a word only to a holder of CALL_SCOPE? */
    allHolding: boolean;
}

const LISTS: readonly KeptList[] = ['apps', 'agents', 'ecosystemApps', 'tokens', 'functions'];
const idOf = (k: Kept): string => ('appId' in k ? k.appId : k.id);

/** What the runs of the step changed so far, an unfinished one's included. */
async function openProgress(storage: Storage, holder: string, result: CallerKeepResult): Promise<Progress> {
    const before = (await storage.getMemory(holder, PROGRESS_KEY))?.value as Partial<CallerKeepResult & { holding: string }> | undefined;
    for (const list of LISTS) result[list] = [...(before?.[list] ?? [])] as never;
    const allHolding = !before || before.holding === CALL_SCOPE;
    const given = new Map(LISTS.map(list => [list, new Map((result[list] as Kept[]).map(k => [idOf(k), k.words]))]));
    return {
        allHolding,
        givenBefore: (list, id) => given.get(list)?.get(id) ?? [],
        async note(list, kept) {
            const all = result[list] as Kept[];
            const same = all.findIndex(k => idOf(k) === idOf(kept));
            const words = [...new Set([...(all[same]?.words ?? []), ...kept.words])];
            if (same < 0) all.push(kept); else all[same] = { ...kept, words };
            const changed = { ...Object.fromEntries(LISTS.map(l => [l, result[l]])), ...(allHolding ? { holding: CALL_SCOPE } : {}) };
            await updateRecord<unknown>(storage, holder, PROGRESS_KEY, v => v, () => changed, { tag: 'migration' });
        },
    };
}

/**
 * Give every app, agent, ecosystem app, personal access token and AI function from before
 * `existedBefore` the words the extensions it calls now ask of it, tell the owners and the operator, and record the run. Throws
 * when a read or a write fails, and then leaves no record, so the next start tries again.
 */
export async function keepExtensionCallersOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>, opts: { existedBefore?: string } = {},
): Promise<CallerKeepResult> {
    const result: CallerKeepResult = { ran: false, apps: [], agents: [], ecosystemApps: [], tokens: [], functions: [] };
    const holder = `system@${config.nodeId}`;
    const claim = await claimOnceOnlyStep(storage, holder, EXTENSION_CALLER_KEEP_KEY);
    if (!claim) return result;
    try {
        const progress = await openProgress(storage, holder, result);
        const asking = await readAskingExtensions(storage, config.nodeId);
        const cutoff = keptBefore(claim, opts.existedBefore);
        const appCalls: AppCalls = new Map();
        await keepPrincipals(storage, config.nodeId, asking, cutoff, progress, appCalls);
        if (asking.shortNames.size) await keepFunctionWords(storage, config.nodeId, await keptAccounts(storage), asking, cutoff, kept => progress.note('functions', kept));
        await keepWorkingAppsOnce(storage, config, cutoff, {
            only: [READ, ...PUBLISH], rules: [EXTENSION_CALLER_RULE, EXTENSION_PACKAGE_READ_RULE], holding: CALL_SCOPE,
            find: (app, sources) => extensionNeeds(asking, appCalls, app, sources), onKept: kept => progress.note('apps', kept),
            reason: 'kept working: it calls an extension that reads files or publishes data packages, which asks the permission of the calling app since 2026-12-25',
        });
        await tellAppOwners(storage, config, result.apps, EXTENSION_CALLER_KEEP_KEY);
        await tellOwners(storage, config, [...result.agents, ...result.ecosystemApps], { subject: EXTENSION_CALLER_KEEP_KEY });
        await tellOwners(storage, config, result.tokens, { subject: EXTENSION_CALLER_KEEP_KEY, what: 'token' });
        await tellOwners(storage, config, result.functions, { subject: EXTENSION_CALLER_KEEP_KEY, what: 'function' });
        const changed = [...result.agents, ...result.ecosystemApps, ...result.tokens, ...result.functions];
        if (changed.length + result.apps.length > 0) await tellOperator(storage, config, result);
        const listed = (ps: KeptPrincipal[]) => ps.map(p => ({ id: p.id, words: p.words }));
        await claim.finish({
            at: new Date().toISOString(), apps: result.apps.map(a => ({ id: a.appId, words: a.words, grants: a.grants })),
            agents: listed(result.agents), ecosystemApps: listed(result.ecosystemApps), tokens: listed(result.tokens),
            functions: listed(result.functions), ...(progress.allHolding ? { holding: CALL_SCOPE } : {}),
        });
        await storage.deleteMemory(holder, PROGRESS_KEY, holder);
        if (changed.length + result.apps.length > 0) {
            logger.info(`Extension callers: ${result.apps.length} published app(s), ${result.agents.length} agent(s), ${result.ecosystemApps.length} ecosystem app(s), `
                + `${result.tokens.length} access token(s) and ${result.functions.length} AI function(s) kept the permissions the extensions they call now ask for`,
            { apps: result.apps.map(a => `${a.appId}: ${a.words.join(', ')}`), principals: changed.map(p => `${p.id}: ${p.words.join(', ')}`) });
        }
    } catch (err) {
        await claim.release();
        throw err;
    }
    result.ran = true;
    return result;
}

/** The extensions each hosted app is recorded as having called, by the app (`owner/filename`). */
type AppCalls = Map<string, Map<string, AskingExtension>>;

// ── agents, ecosystem apps and personal access tokens ──

interface Candidate {
    target: ScopeListTarget; principal: string; owner: string; name: string; kind: 'agent' | 'ecosystem';
    scopes: readonly string[] | undefined; createdAt: string | undefined; into: 'agents' | 'ecosystemApps' | 'tokens';
}

/** The principals of one account that existed before the step. */
async function candidatesOf(storage: Storage, owner: string, cutoff: number): Promise<Candidate[]> {
    const out: Candidate[] = (await loadOwnerAgents(storage, owner)).map(a => ({
        target: { kind: 'agent', id: a.gaii }, principal: a.gaii, owner, name: a.name, kind: 'agent',
        scopes: a.defaultScopes, createdAt: a.createdAt, into: 'agents',
    }));
    for (const app of await storage.getEcosystemAppsByOwner(owner)) {
        if (app.status !== 'approved' && app.status !== 'active') continue;
        out.push({
            target: { kind: 'ecosystem-app', id: app.geai }, principal: app.geai, owner, name: app.displayName || app.app, kind: 'ecosystem',
            scopes: app.scopes, createdAt: app.createdAt, into: 'ecosystemApps',
        });
    }
    for (const pat of await storage.listPats(owner)) {
        // A token that acts as the person holds every word; only a scoped one is asked.
        if (pat.grantOwner || pat.grantOperator) continue;
        out.push({
            target: { kind: 'access-token', id: pat.id }, principal: pat.gaii, owner, name: pat.label, kind: 'agent',
            scopes: pat.scopes, createdAt: pat.createdAt, into: 'tokens',
        });
    }
    return out.filter(c => madeBefore(c.createdAt, cutoff));
}

/**
 * The hosted app that a usage row names as `eco:<slug>#<person>` and that called `e`: the app of that slug the
 * person signed in to. The row does not say whose app it was, so of several it is the one whose publisher
 * installed the extension, and null when that does not leave one.
 */
function appThatCalled(signedInTo: ReadonlySet<string>, slug: string, e: AskingExtension): string | null {
    const apps = [...signedInTo].filter(app => appSlug(app) === slug);
    const meant = apps.length > 1 ? apps.filter(app => app.slice(0, app.lastIndexOf('/')) === e.installedBy) : apps;
    return meant.length === 1 ? meant[0]! : null;
}

async function keepPrincipals(
    storage: Storage, nodeId: string, asking: AskingExtensions, cutoff: number, progress: Progress, appCalls: AppCalls,
): Promise<void> {
    // A call pinned to an older version can ask something the live scripts do not, so the calls are read
    // whenever an extension is installed at all.
    if (!asking.shortNames.size) return;
    const recordedSince = (await restCallsRecordedSince(storage)) ?? '9999';
    for (const owner of await keptAccounts(storage)) {
        const candidates = await candidatesOf(storage, owner, cutoff);
        const account = { name: owner, ghii: `${owner}@${nodeId}` };
        const calls = await extensionCallsOf(storage, account, asking, cutoff, recordedSince);
        const functionCalls = await functionCallsOf(storage, account, asking, cutoff);
        const known = new Set(candidates.map(c => c.principal));
        let signedInTo: Set<string> | undefined;
        for (const [actor, called] of calls) {
            const slug = known.has(actor) ? undefined : /^eco:([^#]+)#/.exec(actor)?.[1];
            if (!slug || !called.named.size) continue;
            signedInTo ??= new Set((await storage.listAppGrantsByOwner(owner)).map(g => g.app));
            for (const [key, e] of called.named) {
                const app = appThatCalled(signedInTo, slug, e);
                if (!app) continue;
                const byApp = appCalls.get(app) ?? new Map<string, AskingExtension>();
                addAsking(byApp, key, e);
                appCalls.set(app, byApp);
            }
        }
        let had: WordsHad | undefined;
        for (const c of candidates) {
            const unrecorded = (c.createdAt ?? '').slice(0, 10) < recordedSince;
            const reached = await reachedBy(asking, calls.get(c.principal), owner, unrecorded);
            const byFunction = functionCalls.get(c.principal) ?? [];
            if (!reached.length && !byFunction.length) continue;
            // Calling an extension asks ext:invoke; running an AI function does not.
            const lacks = (held: readonly string[]): string[] =>
                wordsAskedOf(c, held, scopeIsCovered(held, CALL_SCOPE) ? [...reached, ...byFunction] : byFunction);
            if (!lacks(c.scopes ?? []).length) continue;
            // A word it was given before, by an unfinished run or as the account's history says, and lacks now
            // was taken away since: it is not given twice.
            had ??= await wordsHadBefore(storage, nodeId, account.ghii);
            const given = [...progress.givenBefore(c.into, c.target.id), ...had(c.target.id, c.createdAt)];
            const changed = await changeScopeList(storage, c.target, c.scopes, held => {
                const missing = lacks(held).filter(w => !scopeIsCovered(given, w));
                return missing.length ? [...held, ...missing] : null;
            });
            if (changed) await progress.note(c.into, { id: c.target.id, owner, name: c.name, words: changed.after.slice(changed.before.length) });
        }
    }
}

/** The extensions one principal called: those its calls name, and those a call without a name can have reached. */
async function reachedBy(asking: AskingExtensions, calls: PrincipalCalls | undefined, owner: string, unrecorded: boolean): Promise<AskingExtension[]> {
    const named = [...(calls?.named.values() ?? [])];
    return calls?.unnamed || unrecorded ? [...named, ...await asking.unnamed(owner)] : named;
}

/** The words these extensions ask of the principal and it does not hold. */
function wordsAskedOf(c: Candidate, held: readonly string[], reached: readonly AskingExtension[]): string[] {
    const list = [...held];
    const asked = new Set<string>();
    for (const e of reached) {
        const own = c.kind === 'agent' && e.installedBy === c.owner;
        // A word for one data package is its owner's choice of how much the principal reads.
        const onePackage = held.some(w => packageOfReadScope(w) !== null);
        if (!own && (e.asks.file || (e.asks.packageRead && !onePackage))) asked.add(READ);
        if (e.asks.publish) for (const w of PUBLISH) asked.add(w);
    }
    return [...asked].filter(w => !scopeIsCovered(list, w));
}

// ── published apps ──

/** Code that calls an extension: the REST path, AIMEAT.data.action, a wrapper around either, or the IAM library. */
const CALLS_EXTENSION = /\/v1\/ext\b|\baction\s*\(|\bcallExt|\biam\s*\.\s*init\b/;
/** One path part or whole string that has the shape of an extension name, with a pinned version if it has one. */
const NAME_IN_CODE = /(?<=['"`/}])([a-z0-9][a-z0-9-]{1,126}[a-z0-9])(@[0-9][A-Za-z0-9.+-]{0,63})?(?=['"`/$?])/g;
const OWNER_BEFORE = /(?:^|['"`/}])([a-z0-9][a-z0-9-]{0,62}[a-z0-9])\/$/;

/** The addresses in `text` that name an installed extension, the full `<owner>/<name>` beside the bare one. */
function extensionNamesIn(text: string, shortNames: ReadonlySet<string>): string[] {
    const out = new Set<string>();
    const plain = text.replace(/%2F/gi, '/');
    for (const m of plain.matchAll(NAME_IN_CODE)) {
        const name = m[1] as string;
        if (!shortNames.has(name)) continue;
        const pin = m[2] ?? '';
        const owner = OWNER_BEFORE.exec(plain.slice(Math.max(0, m.index - 66), m.index))?.[1];
        out.add(name + pin);
        if (owner) out.add(`${owner}/${name}${pin}`);
    }
    return [...out];
}

/** The words the extensions this app calls ask of it, each with the extension that asks. */
async function extensionNeeds(
    asking: AskingExtensions, appCalls: AppCalls, app: { ownerName: string; filename: string },
    sources: ReadonlyArray<{ source: string; text: string }>,
): Promise<ScopeNeed[]> {
    const needs: ScopeNeed[] = [];
    const add = (e: AskingExtension, source: string, how: string): void => {
        const need = (word: string, rule: string, what: string): number => needs.push({ word, rule, source, evidence: `${how} the extension ${e.name}, whose code ${what}` });
        if (e.asks.file) need(READ, EXTENSION_CALLER_RULE, 'reads files (ctx.files.read)');
        if (e.asks.packageRead) need(READ, EXTENSION_PACKAGE_READ_RULE, 'opens data packages (ctx.datapackage.open)');
        if (e.asks.publish) for (const w of PUBLISH) need(w, EXTENSION_CALLER_RULE, 'publishes data packages (ctx.datapackage.publish)');
    };
    for (const e of appCalls.get(`${app.ownerName}/${app.filename}`)?.values() ?? []) add(e, 'app', 'called');
    if (!sources.some(s => CALLS_EXTENSION.test(s.text))) return needs;
    for (const { source, text } of sources) {
        for (const address of extensionNamesIn(text, asking.shortNames)) {
            // `<owner>/<name>` where the part before is no account of an extension (`ext/weather`) resolves to none.
            for (const e of await asking.resolve(address, app.ownerName)) {
                const named = e.actionIds.some(id => sources.some(s => hasWord(s.text, id)));
                if (named) add(e, source, 'calls');
            }
        }
    }
    return needs;
}

/** Does `word` stand in the text as a whole word (an action id beside a quote, a slash or a dot)? */
function hasWord(text: string, word: string): boolean {
    for (let at = text.indexOf(word); word && at >= 0; at = text.indexOf(word, at + 1)) {
        if (!/[\w-]/.test(text[at - 1] ?? '') && !/[\w-]/.test(text[at + word.length] ?? '')) return true;
    }
    return false;
}

// ── the operator ──

/** One incident on the Security page with the counts and the names, so the operator sees the whole node at once. */
async function tellOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, r: CallerKeepResult): Promise<void> {
    const principals = [...r.agents, ...r.ecosystemApps, ...r.tokens];
    const owners = new Set([...r.apps, ...principals, ...r.functions].map(p => p.owner)).size;
    const grants = r.apps.reduce((n, a) => n + a.grants, 0);
    const names = [
        ...r.apps.map(a => `${a.appId} (${a.words.join(', ')})`), ...principals.map(p => `${p.name} of ${p.owner} (${p.words.join(', ')})`),
        ...r.functions.map(f => `${f.id} (${f.words.join(', ')})`),
    ];
    await recordSecurityIncident(storage, config, {
        type: 'scope_words_kept',
        code: 'SCOPE_WORDS_KEPT',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        detail: `The node gave storage permissions to ${r.apps.length} published app(s), ${r.agents.length} agent(s), ${r.ecosystemApps.length} ecosystem app(s), `
            + `${r.tokens.length} access token(s) and ${r.functions.length} AI function(s) of ${owners} owner(s): ${names.join(', ')}. `
            + 'Since 2026-12-25 an extension reads a file that is not public only for a caller that holds storage:read, and publishes a data package only for one that holds storage:write and memory:write. '
            + 'These callers, made before it, use such extensions without holding the permission. '
            + `${grants} live app grant(s) got the permissions. An app's owner removes one with aimeat_app_manage scope_allowance_remove, an agent is narrowed in its settings `
            + 'or with aimeat_agent_scope_narrow, an access token is revoked on its owner\'s Access page, and an AI function holds only the words its runAs.ownerScopes names from its next version.',
    });
}
