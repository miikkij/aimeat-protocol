/**
 * @file src/services/extension/asking-extensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which installed extensions run code that services/extension/internal/caller-scope-ask.ts asks the
 *   calling credential a permission word for, and which principals called them, read once by the
 *   once-only step services/scope-keep/caller-scope-keep.ts.
 *
 *   WHAT A SCRIPT ASKS is read from its text without its comments: ctx.files.read, ctx.datapackage.open / rows and
 *   ctx.datapackage.publish / fail, also when `ctx.files` or `ctx.datapackage` is held in a variable first.
 *   A call pinned to a kept version (`name@1.2.0`) is read from that version's scripts.
 *
 *   A NAME IS RESOLVED AS THE CALL RESOLVES IT (services/component-address/address.ts): `<owner>/<name>` or the
 *   bare record its holder holds; a bare name is the bare record, then the caller's own. Where neither
 *   exists the call takes the one account that holds the name, or refuses two; here every holder is taken,
 *   because which one a caller meant is not recorded.
 *
 *   WHO CALLED WHAT comes from the usage records (storage/types/usage.ts), successful calls only:
 *     `extension`  every call of another account's extension, by its stored name;
 *     `http`       every REST call since the node records them (middleware/trail-recorder.ts), by the name
 *                  as called; a hosted app's is recorded under the person and does not name the app;
 *     `mcp`        aimeat_extension_invoke, without the name of the extension.
 *   THE ACTION COUNTS, NOT THE EXTENSION (Jouni, 2026-12-28): a row that names an action asks what that
 *   action's script asks now, and nothing when it asks nothing. A row whose action this version does not
 *   have, and a use without a name (below), are read as the whole extension.
 *   THE `extension` ROW IS THE CONTRACT DECISION (services/metered/access.ts). `ok` is a call a contract
 *   settled. A free call has no contract, so its row says refused / no_right, as does a call the paywall then
 *   answered with 402. Such a row counts when the call it belongs to succeeded: an `http` or `mcp` row of the
 *   same caller that was running at that moment. From before REST was recorded there is no such row; then it
 *   counts when the action is not sold for money, because nothing else refused a call after that decision
 *   but a caller short of morsels.
 *   Two uses have no name: the MCP call, and a REST call from before the node recorded them. For those the
 *   extensions of the principal's own account are taken, and another account's whose app is free to
 *   everybody, because a call of any other extension has its own `extension` row.
 * @structure ScriptAsks · AskingExtension · AskingExtensions · readAskingExtensions(storage) ·
 *   PrincipalCalls · eachUsageCall(storage, ghii, wants, cutoff, visit, takes?) ·
 *   addAsking(found, key, e) · extensionCallsOf(storage, account, asking, cutoff, recordedSince) · restCallsRecordedSince(storage)
 * @usage
 *   const asking = await readAskingExtensions(storage, config.nodeId);
 *   const calls = await extensionCallsOf(storage, { name: 'alice', ghii: 'alice@node' }, asking, cutoff, since);
 * @version-history
 *   v1.3.0 — 2026-12-28 — A recorded call asks what its own action asks, and a comment asks for nothing
 *     (security review portion 86, G-3).
 *   v1.2.0 — 2026-12-26 — A free call of another account's extension is found: its row says refused / no_right,
 *     and only rows that said ok were read, so its caller lost the use.
 *   v1.1.0 — 2026-12-25 — What each action asks by itself (asksOf), and eachUsageCall, for the AI functions
 *     whose body is one action (services/ai-functions/caller-words-keep.ts).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { ExtensionRecord, Storage } from '../../storage/interface.js';
import type { UsageCallRecord } from '../../storage/types/usage.js';
import { heldBy, namespacedName, shortNameOf, splitComponentAddress } from '../component-address/address.js';
import { splitPinnedName } from '../component-address/versions.js';
import { pricedAppToolsFor } from '../extension-access/priced-binding.js';
import { localAccountName } from '../../utils/gaii.js';
import { withoutJsComments } from '../../utils/js-comments.js';
import { resolveGatedAppRef } from '../extension-access/members-only.js';
import { getCarryPlan } from '../app-members/members.js';
import { readUsageRollup } from '../usage/usage-read.js';

/** What the scripts of an extension ask the caller for. */
export interface ScriptAsks {
    /** ctx.files.read: storage:read. */
    file: boolean;
    /** ctx.datapackage.open or rows: storage:read, or the word for the one package. */
    packageRead: boolean;
    /** ctx.datapackage.publish or fail: storage:write and memory:write. */
    publish: boolean;
}

/** One extension a call reaches, at the version the call names. */
export interface AskingExtension {
    name: string; installedBy: string; asks: ScriptAsks; actionIds: string[];
    /** What each action that asks something asks by itself, by action id. */
    asksOf: ReadonlyMap<string, ScriptAsks>;
}

export interface AskingExtensions {
    /** The short names of every installed extension, for a cheap first look at an app's text. */
    shortNames: ReadonlySet<string>;
    /** The extensions a call to `address` by `callerOwner` can mean, and whose scripts ask something. */
    resolve(address: string, callerOwner: string): Promise<AskingExtension[]>;
    /** The extensions a call without a recorded name can have reached, for this account. */
    unnamed(callerOwner: string): Promise<AskingExtension[]>;
    /** Does this action of the extension stored as `name` ask a caller without a contract for money? */
    soldForMoney(name: string, actionId: string): Promise<boolean>;
}

/** Does the script use one of `methods` of ctx.<api>, directly or through a variable that holds ctx.<api>? */
function uses(script: string, api: string, methods: string): boolean {
    const member = String.raw`(?:['"\x60]\s*\])?\s*\??\.\s*`;
    if (new RegExp(String.raw`\b${api}${member}(?:${methods})\b`).test(script)) return true;
    return new RegExp(String.raw`\bctx\s*\??\.\s*${api}\b(?!${member}\w)`).test(script) && new RegExp(String.raw`\b(?:${methods})\b`).test(script);
}

function scriptAsks(actions: ReadonlyArray<{ scriptContent?: string }>): ScriptAsks {
    const scripts = actions.map(a => withoutJsComments(a.scriptContent ?? ''));
    return {
        file: scripts.some(s => uses(s, 'files', 'read')),
        packageRead: scripts.some(s => uses(s, 'datapackage', 'open|rows')),
        publish: scripts.some(s => uses(s, 'datapackage', 'publish|fail')),
    };
}
const asksAnything = (a: ScriptAsks): boolean => a.file || a.packageRead || a.publish;

/** Read the installed extensions once; scripts are read per extension when a call names it, and kept. */
export async function readAskingExtensions(storage: Storage, nodeId: string): Promise<AskingExtensions> {
    // The lean list leaves the scripts out, so a node with many extensions does not hold them all at once.
    const lean = await storage.listExtensions({ lean: true });
    const byName = new Map(lean.map(e => [e.name, e]));
    const byShort = new Map<string, ExtensionRecord[]>();
    for (const e of lean) byShort.set(shortNameOf(e.name), [...(byShort.get(shortNameOf(e.name)) ?? []), e]);

    const read = new Map<string, Promise<AskingExtension | null>>();
    const load = async (e: ExtensionRecord, version: string | null): Promise<AskingExtension | null> => {
        const kept = version ? await storage.getComponentVersion('extension', e.name, version) : null;
        if (version && !kept && version !== e.version) return null;
        const actions = (kept?.snapshot as Partial<ExtensionRecord> | undefined)?.actions ?? (await storage.getExtension(e.name))?.actions ?? [];
        const asks = scriptAsks(actions);
        if (!asksAnything(asks)) return null;
        const asksOf = new Map(actions.map(a => [a.id, scriptAsks([a])] as const).filter(([, one]) => asksAnything(one)));
        return { name: e.name, installedBy: e.installedBy, asks, actionIds: actions.map(a => a.id), asksOf };
    };
    const at = (e: ExtensionRecord, version: string | null): Promise<AskingExtension | null> => {
        const key = `${e.name}@${version ?? ''}`;
        const known = read.get(key);
        if (known) return known;
        const reading = load(e, version);
        read.set(key, reading);
        return reading;
    };

    const named = (address: string, callerOwner: string): ExtensionRecord[] => {
        const stored = byName.get(address);
        const parts = splitComponentAddress(address);
        if (parts) {
            if (stored) return [stored];
            const bare = byName.get(parts.name);
            return bare && heldBy(bare.installedBy, parts.owner) ? [bare] : [];
        }
        const one = stored ?? byName.get(namespacedName(callerOwner, address));
        return one ? [one] : byShort.get(address) ?? [];
    };

    let askingNow: Promise<AskingExtension[]> | null = null;
    const asking = (): Promise<AskingExtension[]> => askingNow ??= (async () => {
        const out: AskingExtension[] = [];
        for (const e of lean) { const a = await at(e, null); if (a) out.push(a); }
        return out;
    })();
    // An extension of an app that is free to everybody: its calls leave no `extension` row
    // (services/extension-access/paywall.ts step 2.5).
    let freeNow: Promise<Set<string>> | null = null;
    const free = (): Promise<Set<string>> => freeNow ??= (async () => {
        const out = new Set<string>();
        for (const e of await asking()) {
            const app = await resolveGatedAppRef(storage, { installedBy: e.installedBy, config: byName.get(e.name)?.config });
            if (app && (await getCarryPlan(storage, app))?.access === 'free') out.add(e.name);
        }
        return out;
    })();

    return {
        shortNames: new Set(byShort.keys()),
        async resolve(raw, callerOwner) {
            const { name, version } = splitPinnedName(raw);
            const found = await Promise.all(named(name, callerOwner).map(e => at(e, version)));
            return found.filter((e): e is AskingExtension => e !== null);
        },
        async unnamed(callerOwner) {
            const open = await free();
            return (await asking()).filter(e => e.installedBy === callerOwner || open.has(e.name));
        },
        async soldForMoney(name, actionId) {
            const e = byName.get(name);
            if (e?.actions.find(a => a.id === actionId)?.commercial?.payMoney) return true;
            return !!e && (await pricedAppToolsFor(storage, `${localAccountName(e.installedBy)}@${nodeId}`, name, actionId)).some(b => b.money);
        },
    };
}

/** What one principal called: the extensions by stored name, each with what the called actions ask, and whether a call without a name was among them. */
export interface PrincipalCalls { named: Map<string, AskingExtension>; unnamed: boolean }

const MCP_INVOKE = 'aimeat_extension_invoke';
const REST_INVOKE = /^[A-Z]+ \/v1\/ext\/:extName\//;
const PAGE = 2000;

function isExtensionCall(r: { surface: string; coordinate: string }): boolean {
    return r.surface === 'extension'
        || (r.surface === 'http' && REST_INVOKE.test(r.coordinate))
        || (r.surface === 'mcp' && r.coordinate === MCP_INVOKE);
}

/** What a row names: `<ext>/<action>`, `<ext>/<instance>/<action>`, with `<ext>` possibly `<owner>/<name>`; every extension it can mean. */
function namedIn(row: UsageCallRecord): { addresses: string[]; action: string } {
    if (row.surface === 'extension') {
        const slash = row.coordinate.lastIndexOf('/');
        return { addresses: [row.coordinate.slice(0, Math.max(0, slash))], action: row.coordinate.slice(slash + 1) };
    }
    const target = (row.meta as { target?: unknown } | undefined)?.target;
    const parts = typeof target === 'string' ? target.split('/') : [];
    const addresses = parts.length >= 3 ? [`${parts[0]}/${parts[1]}`, parts[0]!] : parts.length === 2 ? [parts[0]!] : [];
    return { addresses, action: parts.at(-1) ?? '' };
}

/**
 * The extension with what this one action of it asks, or null when that is nothing. An action this version
 * does not have says nothing about what the call used, so the whole extension stays.
 */
function askingAction(e: AskingExtension, action: string): AskingExtension | null {
    if (!e.actionIds.includes(action)) return e;
    const asks = e.asksOf.get(action);
    return asks ? { ...e, asks } : null;
}

/** Add one used extension to those already found, with what every use of it asks together. */
export function addAsking(found: Map<string, AskingExtension>, key: string, e: AskingExtension): void {
    const { file, packageRead, publish } = found.get(key)?.asks ?? e.asks;
    found.set(key, { ...e, asks: { file: file || e.asks.file, packageRead: packageRead || e.asks.packageRead, publish: publish || e.asks.publish } });
}

/**
 * Visit the successful calls of one account before `cutoff` that `wants` names, oldest first, from the archived
 * rows and the recent ones; `takes` lets other outcomes in. The account's day totals (kept for good) say from which day such a call exists, so
 * an account that never made one costs one read.
 */
export async function eachUsageCall(
    storage: Storage, ghii: string, wants: (row: { surface: string; coordinate: string }) => boolean, cutoff: number,
    visit: (row: UsageCallRecord) => void | Promise<void>,
    takes: (row: UsageCallRecord) => boolean = row => row.outcome === 'ok',
): Promise<void> {
    const totals = await readUsageRollup(storage, { cut: 'call.owner.tool', grain: 'day', ownerGhii: ghii }, 'call');
    const days = totals.rows.filter(wants).map(r => r.bucket.slice(0, 10)).sort();
    if (!days.length && !totals.rowsLeftOut) return;
    // Totals that did not fit in one read can hide an earlier day, so the rows are then read from the start.
    const from = totals.rowsLeftOut ? undefined : { ts: `${days[0]}T00:00:00.000Z`, id: '' };
    for (const archive of [true, false]) {
        for (let after = from; ;) {
            const rows = await storage.listOwnerUsageCalls({ ownerGhii: ghii, archive, after, limit: PAGE });
            for (const row of rows) {
                if (takes(row) && wants(row) && Date.parse(row.ts) < cutoff) await visit(row);
            }
            const last = rows.at(-1);
            if (rows.length < PAGE || !last) break;
            after = { ts: last.ts, id: last.id };
        }
    }
}

/** The paywall's decision on a call no contract covers: a free call, or one it then refused. */
const withoutContract = (r: UsageCallRecord): boolean => r.surface === 'extension' && r.outcome === 'refused' && r.reason === 'no_right';

/** A call's row is written when it ends and holds how long it ran; both ends are whole milliseconds. */
const ROUNDING_MS = 50;
/** How long a decision waits for the row of its call: longer than any extension run. */
const LONGEST_CALL_MS = 15 * 60_000;

/** Is `decision` the paywall's row of the successful call `call`? */
function decidedIn(call: UsageCallRecord, decision: UsageCallRecord): boolean {
    const at = Date.parse(decision.ts);
    const end = Date.parse(call.ts);
    if (at > end || at < end - call.durationMs - ROUNDING_MS) return false;
    if (call.surface === 'mcp') return call.actorGaii === decision.actorGaii;
    // A hosted app's REST call is recorded under the person, its decision under the app.
    if (call.actorGaii !== decision.actorGaii && !(call.actorKind === 'app' && decision.actorKind === 'app')) return false;
    const target = (call.meta as { target?: unknown } | undefined)?.target;
    return typeof target === 'string' && target.split('/').at(-1) === decision.coordinate.split('/').at(-1);
}

/**
 * The successful extension calls of the principals of one account before `cutoff`, by principal.
 * `recordedSince` is the first day the node recorded a REST call (restCallsRecordedSince).
 */
export async function extensionCallsOf(
    storage: Storage, account: { name: string; ghii: string }, asking: AskingExtensions, cutoff: number, recordedSince: string,
): Promise<Map<string, PrincipalCalls>> {
    const out = new Map<string, PrincipalCalls>();
    const take = async (row: UsageCallRecord): Promise<void> => {
        const calls = out.get(row.actorGaii) ?? { named: new Map<string, AskingExtension>(), unnamed: false };
        out.set(row.actorGaii, calls);
        const { addresses, action } = namedIn(row);
        if (!addresses.length) { calls.unnamed = true; return; }
        for (const address of addresses) {
            for (const e of await asking.resolve(address, account.name)) {
                const used = askingAction(e, action);
                if (used) addAsking(calls.named, `${e.name}|${splitPinnedName(address).version ?? ''}`, used);
            }
        }
    };
    let waiting: UsageCallRecord[] = [];
    // Rows of one millisecond come in no order, so a decision also looks at the calls that ended in its own.
    let justEnded: UsageCallRecord[] = [];
    await eachUsageCall(storage, account.ghii, isExtensionCall, cutoff, async row => {
        justEnded = justEnded.filter(c => c.ts === row.ts);
        if (withoutContract(row)) {
            const slash = row.coordinate.lastIndexOf('/');
            const succeeded = justEnded.some(c => decidedIn(c, row))
                || (row.ts.slice(0, 10) < recordedSince && !await asking.soldForMoney(row.coordinate.slice(0, slash), row.coordinate.slice(slash + 1)));
            if (succeeded) await take(row); else waiting.push(row);
            return;
        }
        if (row.surface !== 'extension') {
            justEnded.push(row);
            for (const decision of waiting) if (decidedIn(row, decision)) await take(decision);
            waiting = waiting.filter(w => !decidedIn(row, w) && Date.parse(w.ts) > Date.parse(row.ts) - LONGEST_CALL_MS);
        }
        await take(row);
    }, row => row.outcome === 'ok' || withoutContract(row));
    return out;
}

/** The first day (YYYY-MM-DD) this node recorded a REST call, or null when it never has. */
export async function restCallsRecordedSince(storage: Storage): Promise<string | null> {
    const { rows } = await readUsageRollup(storage, { cut: 'call.surface', grain: 'day' }, 'call');
    return rows.filter(r => r.surface === 'http').map(r => r.bucket.slice(0, 10)).sort()[0] ?? null;
}
