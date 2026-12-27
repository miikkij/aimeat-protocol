/**
 * @file src/services/reuse/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Content reuse, one function per action, called by /v1/reuse and by the MCP tool
 *   aimeat_reuse: find material anywhere, take it into use with a receipt, read who used what, ask for
 *   material nobody offers, share works of one's own, and the permission a person gives in advance.
 *
 *   The permission word of each action is asked here, from the one table the tool catalog states
 *   (tool-catalog/action-scopes.ts), so REST and MCP answer a missing word alike.
 *
 *   WHO. The account and its agents and apps. The shared anonymous principal and a visitor from another
 *   node have no account here to keep a receipt in, and are refused.
 * @structure reuseFind · reuseTake · reuseUpdate · reuseUses · reuseUsers · reuseWant · reuseShare · reuseRuleRead · reuseRuleAsk · reuseRuleSet · reuseRuleClear
 * @usage const out = await reuseFind({ storage, config }, callerOf(req, config.nodeId, storage), { q: 'weather forecast, sääennuste' });
 * @version-history
 *   2026-12-27 — A used offer that EXCHANGE does not show any more reads as gone (consumer accounts phase 5).
 *   v1.4.0 — 2026-12-24 — A new version of material in use (updates.ts).
 *   v1.3.0 — 2026-12-24 — Saved searches (watches.ts) and the person's own folders.
 *   v1.2.0 — 2026-12-24 — look and untake.
 *   v1.1.0 — 2026-12-24 — importMaterial (import.ts).
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../../auth/anonymous-principal.js';
import { requiredScopeForAction } from '../../tool-catalog/action-scopes.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { findFolder } from '../folder-share/transfer.js';
import { getOffering } from '../exchange/market.js';
import { postNeed } from '../exchange/need-bid.js';
import { offeringShown } from '../exchange/shown.js';
import { visiblePackages, viewerOf } from '../datapackage/visible.js';
import { termsOfLicence, type ReuseUse } from '../datapackage/reuse-terms.js';
import { changeFolder, endFolder, folderFiles, folderShares, type FolderChange } from '../folder-share/home.js';
import { countedAs, parseItemId, refuse, type Receipt, type ReuseDeps, type ReuseResult } from './contract.js';
import { findMaterial, type FindAnswer, type FindInput } from './internal/find.js';
import { lookAtMaterial, type Looked, type LookInput } from './internal/look.js';
import { listReceipts, removeReceipt, uncountUse, usesOfMine, type MaterialUsesView } from './receipts.js';
import { askRule, clearRule, readRule, ruleView, RULE_PAGE, setRule } from './internal/rule.js';
import { importMaterial, type Imported, type ImportInput, type ImportOptions } from './import.js';
import { shareWorks, type Shared, type ShareInput } from './share.js';
import { takeMaterial, type Taken, type TakeInput } from './take.js';
import { setAutomatic, updateMaterial, type Updated } from './updates.js';
import { addWatch, endWatch, listWatches, type WatchInput, type WatchView } from './watches.js';
import './internal/notices.js';

/** Null when this caller may do the action. */
function refusal(caller: CallerContext, action: string): ReuseResult<never> | null {
    if (caller.anonymous || isAnonymousPrincipal({ sub: caller.principal })) return refuse(401, 'AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
    if (caller.visitor) return refuse(403, 'NO_ACCOUNT_HERE', 'You are signed in with an account of another server. Ask your own server; it searches here for you.');
    const word = requiredScopeForAction('aimeat_reuse', action);
    return word && !caller.has(word) ? refuse(403, 'SCOPE_DENIED', `action "${action}" needs "${word}".`) : null;
}

export async function reuseFind(deps: ReuseDeps, caller: CallerContext, input: FindInput): Promise<ReuseResult<FindAnswer>> {
    const no = refusal(caller, 'find');
    if (no) return no;
    const wrong = (input.where ?? []).filter(w => !['here', 'nodes', 'catalogues'].includes(w));
    if (wrong.length) return refuse(400, 'INVALID_INPUT', `where: ${wrong.join(', ')} is not a place. The places are here, nodes and catalogues.`);
    return { ok: true, data: await findMaterial(deps, caller, input) };
}

export async function reuseTake(deps: ReuseDeps, caller: CallerContext, input: TakeInput): Promise<ReuseResult<Taken>> {
    const no = refusal(caller, 'take');
    if (no) return no;
    const out = await takeMaterial(deps, caller, input);
    if (out.ok) emitChange('memory');
    return out;
}

/** Take one item into use and bring it into a workspace: the table, its source and its licence. */
export async function reuseImport(deps: ReuseDeps, caller: CallerContext, input: ImportInput, opts: ImportOptions = {}): Promise<ReuseResult<Imported>> {
    const no = refusal(caller, 'import');
    if (no) return no;
    // It publishes in the workspace and may add a space to it, which their own endpoints ask this word for.
    const missing = ['organism:write', 'memory:write'].filter(word => !caller.has(word));
    if (missing.length) return refuse(403, 'SCOPE_DENIED', `action "import" needs ${missing.map(m => `"${m}"`).join(' and ')}: it files a document in the workspace and publishes it.`);
    const out = await importMaterial(deps, caller, input, opts);
    if (out.ok) emitChange('memory');
    return out;
}

export interface UpdateInput { receipt: string; auto?: boolean; accept_licence?: string }

/** Fetch the newest version for one use, or with `auto` say whether its projects fetch new versions by themselves. */
export async function reuseUpdate(deps: ReuseDeps, caller: CallerContext, input: UpdateInput, opts: ImportOptions = {}): Promise<ReuseResult<Updated | { receipt: Receipt; auto: boolean }>> {
    const no = refusal(caller, 'update');
    if (no) return no;
    if (input.auto !== undefined && input.accept_licence !== undefined) return refuse(400, 'INVALID_INPUT', 'auto says whether new versions are fetched later, and accept_licence belongs to fetching one now. Send them in two calls.');
    const out = input.auto === undefined
        ? await updateMaterial(deps, caller, { receipt: input.receipt, accept_licence: input.accept_licence }, opts)
        : await setAutomatic(deps, caller, { receipt: input.receipt, auto: input.auto }, opts.appGrant);
    if (out.ok) emitChange('memory');
    return out;
}

/** The files of a dataset and what a table holds, before anything is taken. */
export async function reuseLook(deps: ReuseDeps, caller: CallerContext, input: LookInput): Promise<ReuseResult<Looked>> {
    return refusal(caller, 'look') ?? lookAtMaterial(deps, caller, input);
}

/** A free material was not used after all: its receipt goes, and the maker's count with it. */
export async function reuseUntake(deps: ReuseDeps, caller: CallerContext, input: { receipt: string }): Promise<ReuseResult<{ removed: string; title: string; maker_count: 'lowered' | 'kept' | 'none' }>> {
    const no = refusal(caller, 'untake');
    if (no) return no;
    const receipt = (await listReceipts(deps.storage, caller.ownerGhii)).find(r => r.id === input.receipt);
    if (!receipt) return refuse(404, 'NOT_FOUND', 'The account has no receipt with this id. Action uses lists them.');
    if (receipt.paid) return refuse(409, 'PAID_RECEIPT', 'This material was bought, and the receipt of a purchase stays.');
    if (!await removeReceipt(deps.storage, caller.ownerGhii, receipt.id)) return refuse(404, 'NOT_FOUND', 'The receipt is gone already.');
    // A maker on another server counted the use there, and this server cannot change that count.
    const here = receipt.maker_told && receipt.material.where === deps.config.nodeId;
    if (here) await uncountUse(deps, { owner: receipt.material.maker, material: countedAs(receipt.material.id) }, receipt.id);
    emitChange('memory');
    return { ok: true, data: { removed: receipt.id, title: receipt.material.title, maker_count: here ? 'lowered' : receipt.maker_told ? 'kept' : 'none' } };
}

/** What became of a material since the receipt: null when its place is not asked here. */
export type NowState = 'available' | 'gone' | 'licence_changed' | null;
export interface MyUses {
    uses: Array<Receipt & { now: NowState }>;
    total: number;
    /** The lines that credit the makers, each once: the source list of a finished work. */
    credits: string[];
}

/** The account's receipts, newest first, with the state of the material now. `work` keeps one work's. */
export async function reuseUses(deps: ReuseDeps, caller: CallerContext, input: { work?: string; limit?: number }): Promise<ReuseResult<MyUses>> {
    const no = refusal(caller, 'uses');
    if (no) return no;
    const work = input.work?.trim().toLowerCase();
    const all = (await listReceipts(deps.storage, caller.ownerGhii)).filter(r => !work || (r.work ?? '').toLowerCase() === work);
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 50)), 500);
    const shown = all.slice(0, limit);
    // As the person sees it: an agent's narrower reach would call a package gone that the person still opens.
    const person = { sub: caller.owner, owner: caller.owner, roles: ['owner'], scopes: ['*'] };
    const viewer = viewerOf(deps.config, person);
    const mine = shown.some(r => r.material.id.startsWith('pkg:'))
        ? new Map((await Promise.all((['own', 'shared', 'public'] as const).map(r => visiblePackages(deps, viewer, r)))).flat()
            .map(v => [`pkg:${v.facts.owner}/${v.facts.name}`, termsOfLicence(v.facts.license).licence])) : new Map<string, string | null>();
    const now = async (r: Receipt): Promise<NowState> => {
        const id = parseItemId(r.material.id, deps.config.nodeId);
        if (!id || id.kind === 'catalogue' || id.node) return null;
        if (id.kind === 'offer') {
            const offer = await getOffering(deps.storage, id.offeringId);
            return offer?.state === 'listed' && await offeringShown(deps.storage, offer, caller.principal) ? 'available' : 'gone';
        }
        if (id.kind === 'folder') {
            const row = await findFolder(deps, id.owner, id.folder, person);
            return !row ? 'gone' : termsOfLicence(row.card.licence).licence !== r.terms.licence ? 'licence_changed' : 'available';
        }
        // A bought package is not among the ones the person reads for free, so its listing is what stands.
        if (r.paid) return null;
        const key = `pkg:${id.owner}/${id.name}`;
        return !mine.has(key) ? 'gone' : mine.get(key) !== r.terms.licence ? 'licence_changed' : 'available';
    };
    return { ok: true, data: {
        uses: await Promise.all(shown.map(async r => ({ ...r, now: await now(r) }))), total: all.length,
        credits: [...new Set(all.map(r => r.credit))],
    } };
}

/** Who uses the caller's own material: counts and purposes, a name only where it may be shown. */
export async function reuseUsers(deps: ReuseDeps, caller: CallerContext, input: { material?: string; limit?: number }): Promise<ReuseResult<{ materials: MaterialUsesView[] }>> {
    const no = refusal(caller, 'users');
    if (no) return no;
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 20)), 200);
    return { ok: true, data: { materials: await usesOfMine(deps, caller.owner, { limit, ...(input.material ? { material: input.material } : {}) }) } };
}

/** Ask for material nobody offers: an open need, public under the account's name. */
export async function reuseWant(
    deps: ReuseDeps, caller: CallerContext, input: { q: string; purpose?: string; uses?: ReuseUse[]; max_month?: number },
): Promise<ReuseResult<Record<string, unknown>>> {
    const no = refusal(caller, 'want');
    if (no) return no;
    const q = input.q?.trim();
    if (!q) return refuse(400, 'INVALID_INPUT', 'Say in q what is needed.');
    const out = await postNeed(deps, {
        requesterGaii: caller.principal, requesterOwner: caller.owner, description: q, usageIntent: input.purpose?.trim() || null,
        ...(input.uses?.length ? { spec: { notes: `The licence has to allow: ${input.uses.join(', ')}.` } } : {}),
        ...(input.max_month ? { budgetUnit: 'money', budgetCap: input.max_month } : {}),
    });
    if (!out.ok) return refuse(out.status, out.code, out.message, out.details);
    emitChange('memory');
    return { ok: true, data: { need: out.need, matches: out.matches, note: 'The request is public under the account\'s name. The person is told when somebody publishes data that answers it here. Close it with POST /v1/exchange/needs/{id}/close.' } };
}

/** Tell the person when something that meets the words is shared. Private, unlike a request. */
export async function reuseWatch(deps: ReuseDeps, caller: CallerContext, input: WatchInput): Promise<ReuseResult<{ watch: WatchView; unreached: string[]; note: string }>> {
    return refusal(caller, 'watch') ?? addWatch(deps, caller, input);
}

export async function reuseWatches(deps: ReuseDeps, caller: CallerContext): Promise<ReuseResult<{ watches: WatchView[] }>> {
    return refusal(caller, 'watches') ?? { ok: true, data: await listWatches(deps, caller) };
}

export async function reuseUnwatch(deps: ReuseDeps, caller: CallerContext, input: { watch: string }): Promise<ReuseResult<{ ended: string; still_on: string[] }>> {
    return refusal(caller, 'unwatch') ?? endWatch(deps, caller, input.watch);
}

/** The folders of this computer, or the files of one. Only on the person's own computer. */
export async function reuseFolders(deps: ReuseDeps, caller: CallerContext, input: { folder?: string; q?: string; from?: number }): Promise<ReuseResult<Record<string, unknown>>> {
    return refusal(caller, 'folders') ?? (input.folder ? folderFiles(deps, caller, input.folder, { q: input.q, from: input.from }) : folderShares(deps, caller));
}

/** Say or change the terms of one folder of this computer, share it, or with `stop` end the share. */
export async function reuseFolder(deps: ReuseDeps, caller: CallerContext, input: FolderChange & { folder: string; stop?: boolean }): Promise<ReuseResult<Record<string, unknown>>> {
    const { folder, stop, ...change } = input;
    return refusal(caller, 'folder') ?? (stop ? endFolder(deps, caller, folder) : changeFolder(deps, caller, folder, change));
}

export async function reuseShare(deps: ReuseDeps, caller: CallerContext, input: ShareInput, app?: string): Promise<ReuseResult<Shared>> {
    return refusal(caller, 'share') ?? shareWorks(deps, caller, input, app);
}

export async function reuseRuleRead(deps: ReuseDeps, caller: CallerContext): Promise<ReuseResult<Record<string, unknown>>> {
    return refusal(caller, 'rule') ?? { ok: true, data: ruleView(await readRule(deps.storage, caller.ownerGhii)) };
}

export interface RuleInput { uses: ReuseUse[]; max_month?: number | null; currency?: string }
const maxOf = (i: RuleInput) => (i.max_month ? { amount: i.max_month, currency: i.currency ?? 'EUR' } : null);

/** An agent asks the person for a permission; nothing is allowed by asking. */
export async function reuseRuleAsk(deps: ReuseDeps, caller: CallerContext, input: RuleInput & { why: string }): Promise<ReuseResult<Record<string, unknown>>> {
    const no = refusal(caller, 'rule');
    if (no) return no;
    if (!caller.has('memory:write')) return refuse(403, 'SCOPE_DENIED', 'Asking for a permission needs "memory:write".');
    if (!input.why?.trim()) return refuse(400, 'INVALID_INPUT', 'Say in why what the permission is for. The person reads it.');
    const rec = await askRule(deps.storage, caller.ownerGhii, { uses: input.uses, max: maxOf(input), why: input.why.trim().slice(0, 500), by: caller.principal });
    emitChange('memory');
    return { ok: true, data: { ...ruleView(rec), next: `The person decides it at ${RULE_PAGE}. Give them the address.` } };
}

const inPersonOnly = (caller: CallerContext): ReuseResult<never> | null =>
    (caller.inPerson ? null : refuse(403, 'PERSON_ONLY', `Only the person gives or changes this permission, signed in at ${RULE_PAGE}.`, { page: RULE_PAGE }));

export async function reuseRuleSet(deps: ReuseDeps, caller: CallerContext, input: RuleInput): Promise<ReuseResult<Record<string, unknown>>> {
    const no = refusal(caller, 'rule') ?? inPersonOnly(caller);
    if (no) return no;
    const rec = await setRule(deps.storage, caller.ownerGhii, input.uses, maxOf(input));
    emitChange('memory');
    return { ok: true, data: ruleView(rec) };
}

export async function reuseRuleClear(deps: ReuseDeps, caller: CallerContext): Promise<ReuseResult<Record<string, unknown>>> {
    const no = refusal(caller, 'rule') ?? inPersonOnly(caller);
    if (no) return no;
    await clearRule(deps.storage, caller.ownerGhii);
    emitChange('memory');
    return { ok: true, data: ruleView(null) };
}
