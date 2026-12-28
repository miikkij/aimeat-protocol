/**
 * @file src/services/scope-keep/caller-scope-repair.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only repair of a node that ran caller-scope-keep.ts before 2026-12-28. Until then the
 *   step gave storage:read, storage:write or memory:write to a published app, and to the sign-ins of everybody
 *   who used it, when the app's code named an extension that asks for them. It did not ask whether the app or
 *   the sign-in held ext:invoke, which POST /v1/ext asks of every caller, so some got a word they had no use for
 *   and nobody approved.
 *
 *   THE EVIDENCE. The record of the step names each app and the words it gave. Only those words, on those
 *   apps, are looked at. A record that says `holding` was made under the rule, and nothing is done.
 *
 *   A SIGN-IN (a live app grant from before the step) loses the words when it does not hold ext:invoke, and
 *   nothing shows that its person approved them. It keeps them when it holds ext:invoke, when its person added
 *   them by hand (ownerAddedScopes), when it was made after the step, because its consent screen then listed
 *   them, or when it was narrowed by hand before the step, which gave such a grant nothing. Between the two
 *   lies a grant that was renewed after the step while its person approved some app
 *   (POST /v1/app-grants/authorize-consent in the usage records, which do not say which app), or was changed
 *   by hand after it: that one is NOT DECIDED. It stays as it is and becomes an entry of one incident on the
 *   Security page, where the operator takes the words off with one press or keeps them.
 *
 *   THE APP'S OWN LIST (services/app/scope-allowance.ts) loses the words when every version the app ever had
 *   is stored and none asks for ext:invoke, the list never held it, no live grant holds it, and no grant keeps
 *   the words. Otherwise the list stays: it only makes the consent screen ask, and gives nobody a word.
 *
 *   A token already issued keeps its words until it expires (accessTtlSeconds); the next one has them no more.
 * @structure CALLER_SCOPE_REPAIR_KEY · CALLER_SCOPE_REPAIR_INCIDENT_TYPE · CallerScopeRepair ·
 *   repairExtensionCallerScopesOnce(storage, config) · takeWordsOffGrant(storage, config, entry)
 * @usage
 *   await repairExtensionCallerScopesOnce(storage, config);   // once-only-keep-steps.ts, after the step itself
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppGrantRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { heldOwnerAdded } from '../app-record/grant-scopes.js';
import { equalAppId } from '../app-record/record-keys.js';
import {
    APP_SCOPE_ALLOWANCE_NS, allowanceAppId, appScopeAllowanceKey, readAppScopeAllowance, type AppScopeAllowance,
} from '../app-record/scope-allowance-store.js';
import { emitChange } from '../event-bus.js';
import { eachUsageCall, restCallsRecordedSince } from '../extension/asking-extensions.js';
import { claimOnceOnlyStep, onceOnlyStepState } from '../once-only-step.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { changeScopeList } from '../scope/list-swap.js';
import { recordRequiredIncident, type IncidentEntry } from '../security-incident.js';
import { parseAppScopes } from '../subdomain/protected-resource.js';
import { CALL_SCOPE, EXTENSION_CALLER_KEEP_KEY } from './caller-scope-keep.js';

/** The record under `system@<nodeId>` that says this node has run the repair. */
export const CALLER_SCOPE_REPAIR_KEY = 'migrations.extension-caller-scopes.repair';

/** The incident's type, which services/incident-acts/decisions.ts dispatches on. */
export const CALLER_SCOPE_REPAIR_INCIDENT_TYPE = 'app_grant_words_repaired';

const ENTRY_KIND = 'app_grant_words';
const APPROVAL = 'POST /v1/app-grants/authorize-consent';

/** What the repair did with one app of the step's record. */
export interface RepairedApp {
    id: string; words: string[];
    /** The live grants that lost the words. */
    grants: number;
    /** The words left the app's own list too. */
    list: boolean;
}

export interface CallerScopeRepair {
    /** False when the node ran it before, or never finished the step it repairs. */
    ran: boolean;
    apps: RepairedApp[];
    /** The grants the evidence does not decide, unchanged. */
    undecided: Array<{ grantId: string; app: string; holder: string; words: string[] }>;
    /** Apps the record names that are not on the node under that name now. */
    gone: string[];
}

/** The part of the step's own record the repair reads. */
interface StepRecord { at?: unknown; holding?: unknown; apps?: Array<{ id?: unknown; words?: unknown }> }

type Verdict = 'take' | 'keep' | 'undecided';

/**
 * Take back what the step gave without a use, name on the Security page what it cannot decide, and record the
 * run. Throws when a read or a write fails, and then leaves no record, so the next start tries again; what a
 * stopped run took is not given back, and a person's approval since then is seen by the next run.
 */
export async function repairExtensionCallerScopesOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<CallerScopeRepair> {
    const result: CallerScopeRepair = { ran: false, apps: [], undecided: [], gone: [] };
    const holder = `system@${config.nodeId}`;
    if (await onceOnlyStepState(storage, holder, EXTENSION_CALLER_KEEP_KEY) !== 'done') return result;
    const claim = await claimOnceOnlyStep(storage, holder, CALLER_SCOPE_REPAIR_KEY);
    if (!claim) return result;
    try {
        const step = (await storage.getMemory(holder, EXTENSION_CALLER_KEEP_KEY))?.value as StepRecord | undefined;
        const ranAt = Date.parse(String(step?.at ?? ''));
        const given = step?.holding === CALL_SCOPE || Number.isNaN(ranAt) ? [] : givenApps(step);
        const approvedSince = approvalsSince(storage, config.nodeId, ranAt);
        for (const app of given) await repairApp(storage, config, app, await grantsOf(storage, config.nodeId, app.id), ranAt, approvedSince, result);
        if (result.apps.length || result.undecided.length) await tellOperator(storage, config, result);
        await claim.finish({
            at: new Date().toISOString(), apps: result.apps, gone: result.gone,
            undecided: result.undecided.map(u => ({ grant: u.grantId, app: u.app, words: u.words })),
        });
    } catch (err) {
        await claim.release();
        throw err;
    }
    result.ran = true;
    if (result.apps.length) emitChange('apps');
    if (result.apps.length || result.undecided.length) {
        logger.warn(`Extension callers: took back permissions of ${result.apps.length} published app(s) that could not call an extension; `
            + `${result.undecided.length} sign-in(s) wait for the operator on the Security page`, { apps: result.apps.map(a => a.id) });
    }
    return result;
}

/** The live grants of one app. A grant may name the app's owner with the node (`alice@node/app.html`), so both forms are read. */
async function grantsOf(storage: Storage, nodeId: string, appId: string): Promise<AppGrantRecord[]> {
    const slash = appId.indexOf('/');
    const lists = await Promise.all([
        storage.listAppGrantsForApp(appId),
        storage.listAppGrantsForApp(`${appId.slice(0, slash)}@${nodeId}${appId.slice(slash)}`),
    ]);
    return lists.flat();
}

function givenApps(step: StepRecord | undefined): Array<{ id: string; words: string[] }> {
    return (Array.isArray(step?.apps) ? step.apps : [])
        .filter((a): a is { id: string; words: string[] } => typeof a?.id === 'string' && Array.isArray(a.words) && a.words.length > 0);
}

/**
 * Did this person approve any app at a consent screen since `ranAt`? The usage records name the act and not
 * the app. A node that recorded no REST calls by then cannot say, so the answer is yes.
 */
function approvalsSince(storage: Storage, nodeId: string, ranAt: number): (owner: string) => Promise<boolean> {
    const known = new Map<string, Promise<boolean>>();
    let recorded: Promise<boolean> | undefined;
    const read = async (owner: string): Promise<boolean> => {
        recorded ??= restCallsRecordedSince(storage).then(day => day !== null && Date.parse(day) <= ranAt);
        if (!await recorded) return true;
        let approved = false;
        await eachUsageCall(storage, owner.includes('@') ? owner : `${owner}@${nodeId}`,
            r => r.surface === 'http' && r.coordinate === APPROVAL, Infinity, r => { if (Date.parse(r.ts) >= ranAt) approved = true; });
        return approved;
    };
    return owner => {
        const asked = known.get(owner) ?? read(owner);
        known.set(owner, asked);
        return asked;
    };
}

/** The words of `words` this grant has from the step: held, and not added by its person by hand. */
const fromStep = (grant: Pick<AppGrantRecord, 'scopes' | 'ownerAddedScopes'>, words: readonly string[]): string[] => {
    const own = heldOwnerAdded(grant);
    return words.filter(w => grant.scopes.includes(w) && !own.includes(w));
};

async function judge(grant: AppGrantRecord, words: readonly string[], ranAt: number, approvedSince: (owner: string) => Promise<boolean>): Promise<Verdict> {
    if (!fromStep(grant, words).length || scopeIsCovered(grant.scopes, CALL_SCOPE)) return 'keep';
    const after = (at: string | null | undefined) => !!at && Date.parse(at) >= ranAt;
    if (after(grant.createdAt)) return 'keep';
    if (grant.scopesFixedAt) return after(grant.scopesFixedAt) ? 'undecided' : 'keep';
    return after(grant.lastUsedAt) && await approvedSince(grant.owner) ? 'undecided' : 'take';
}

async function repairApp(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, app: { id: string; words: string[] }, grants: readonly AppGrantRecord[],
    ranAt: number, approvedSince: (owner: string) => Promise<boolean>, result: CallerScopeRepair,
): Promise<void> {
    const mine = grants.filter(g => equalAppId(allowanceAppId(g.app), app.id));
    let taken = 0;
    let keepsWords = false;
    for (const grant of mine) {
        const verdict = await judge(grant, app.words, ranAt, approvedSince);
        if (verdict === 'take') {
            if (await takeWords(storage, grant, app.words)) taken++;
            continue;
        }
        const held = app.words.filter(w => grant.scopes.includes(w));
        if (held.length) keepsWords = true;
        if (verdict === 'undecided') result.undecided.push({ grantId: grant.grantId, app: app.id, holder: grant.owner, words: fromStep(grant, app.words) });
    }
    const slash = app.id.indexOf('/');
    const live = await storage.getAppByOwnerName(app.id.slice(0, slash), app.id.slice(slash + 1));
    if (!live) result.gone.push(app.id);
    const list = !!live && !keepsWords && !mine.some(g => scopeIsCovered(g.scopes, CALL_SCOPE))
        && await neverAskedToCall(storage, app.id, live) && await takeOffList(storage, app);
    if (!taken && !list) return;
    result.apps.push({ id: app.id, words: app.words, grants: taken, list });
    if (live) {
        await recordAppAudit(storage, {
            ownerGhii: live.ownerGaii, filename: live.filename, by: `system@${config.nodeId}`, action: 'scope_allowance.removed',
            detail: { words: app.words.join(', '), grants: taken, reason: 'the update of 2026-12-25 gave these for calls to extensions, and without ext:invoke no such call was possible' },
        });
    }
}

/** Take the words off a grant as it is stored now; a grant that holds ext:invoke by then keeps them. */
async function takeWords(storage: Storage, grant: AppGrantRecord, words: readonly string[]): Promise<boolean> {
    const own = heldOwnerAdded(grant);
    const changed = await changeScopeList(storage, { kind: 'app-grant', id: grant.grantId }, grant.scopes, held => {
        if (scopeIsCovered(held, CALL_SCOPE)) return null;
        const next = held.filter(w => !words.includes(w) || own.includes(w));
        return next.length === held.length ? null : next;
    });
    return changed !== null;
}

/** True only when every version the app ever had is stored, none asks for ext:invoke, and its list never held it. */
async function neverAskedToCall(storage: Storage, appId: string, live: { ownerGaii: string; filename: string }): Promise<boolean> {
    const had = await readAppScopeAllowance(storage, appId);
    if (scopeIsCovered([...(had?.words ?? []), ...(had?.removed ?? []), ...(had?.evidence ?? []).map(e => e.word)], CALL_SCOPE)) return false;
    const numbers = (await storage.listAppVersionSizes(live.ownerGaii, live.filename)).map(v => v.versionNumber);
    // Older versions are removed after a time (services/app/version-retention.ts), so a gap hides what one asked.
    if (Math.max(...numbers) !== numbers.length) return false;
    // One at a time: a version can be megabytes, and an app can have many.
    for (const n of numbers) {
        const version = await storage.getApp(live.ownerGaii, live.filename, n);
        const html = Buffer.isBuffer(version?.data) ? version.data.toString('utf8') : String(version?.data ?? '');
        if (!version || scopeIsCovered(parseAppScopes(html), CALL_SCOPE)) return false;
    }
    return true;
}

/** Take the words off the app's own list, with the evidence written for them. They are not marked as removed by the owner. */
async function takeOffList(storage: Storage, app: { id: string; words: string[] }): Promise<boolean> {
    let changed = false;
    await updateRecord<AppScopeAllowance | undefined>(storage, APP_SCOPE_ALLOWANCE_NS, appScopeAllowanceKey(app.id), v => v as AppScopeAllowance | undefined, cur => {
        changed = !!cur?.words.some(w => app.words.includes(w));
        if (!cur || !changed) return UNCHANGED;
        return { ...cur, words: cur.words.filter(w => !app.words.includes(w)), evidence: cur.evidence.filter(e => !app.words.includes(e.word)) };
    }, { tag: 'app-scope-allowance' });
    return changed;
}

/** One incident: what was taken back, and one entry per sign-in the operator decides. */
async function tellOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, r: CallerScopeRepair): Promise<void> {
    const grants = r.apps.reduce((n, a) => n + a.grants, 0);
    const entries: IncidentEntry[] = r.undecided.map(u => ({
        id: u.grantId, kind: ENTRY_KIND, where: u.grantId, action: 'clear', status: 'open',
        what: `the permissions ${u.words.join(', ')} on the sign-in of ${u.holder} to the app ${u.app}`,
        params: { account: u.holder, app: u.app, words: u.words.join(', ') },
    }));
    await recordRequiredIncident(storage, config, {
        type: CALLER_SCOPE_REPAIR_INCIDENT_TYPE,
        code: 'APP_GRANT_WORDS_REPAIRED',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        detail: 'An earlier start of this node gave storage permissions to published apps whose code names an extension, also when the app could not call one because it never held ext:invoke. '
            + (r.apps.length ? `Taken back from ${r.apps.length} app(s) and ${grants} sign-in(s): ${r.apps.map(a => `${a.id} (${a.words.join(', ')})`).join(', ')}. ` : 'Nothing was taken back. ')
            + (r.undecided.length ? `Not changed: ${r.undecided.length} sign-in(s) whose person approved an app since then, so they may have approved these permissions: `
                + `${r.undecided.map(u => `${u.holder} to ${u.app} (${u.words.join(', ')})`).join('; ')}. Decide each on the Security page, with POST /v1/admin/security/incidents/{id}/resolve `
                + '{ "name": "<entry id>", "resolution": "clear" | "keep" } or with the MCP tool aimeat_admin_incident_resolve. "clear" takes the permissions off that sign-in, and the app asks the person for them at the next one.'
                : 'Nothing waits for a decision.')
            + (r.gone.length ? ` Not found under the name the step recorded: ${r.gone.join(', ')}.` : ''),
        ...(entries.length ? { entries } : { status: 'resolved' as const }),
    });
}

/**
 * The offered action of one entry of the incident (services/incident/incident-entries.ts EntryActor): take
 * the words off that sign-in as it is now, except one its person added by hand. Says what it did.
 */
export async function takeWordsOffGrant(storage: Storage, _config: AimeatConfig, entry: IncidentEntry): Promise<string> {
    if (entry.kind !== ENTRY_KIND) throw new Error(`An entry of kind "${entry.kind}" has no action here.`);
    const words = String(entry.params?.words ?? '').split(', ').filter(Boolean);
    const grant = await storage.getAppGrant(entry.id);
    if (!grant || grant.revoked) return 'the sign-in has ended, so nothing was left to take off';
    const own = heldOwnerAdded(grant);
    const changed = await changeScopeList(storage, { kind: 'app-grant', id: grant.grantId }, grant.scopes, held => {
        const next = held.filter(w => !words.includes(w) || own.includes(w));
        return next.length === held.length ? null : next;
    });
    if (changed) emitChange('apps');
    return changed ? `${words.join(', ')} left the sign-in` : 'the sign-in does not hold these permissions any more';
}
