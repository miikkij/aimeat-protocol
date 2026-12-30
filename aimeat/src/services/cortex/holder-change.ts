/**
 * @file src/services/cortex/holder-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a bare cortex name changes holder, the apps that loaded the old holder's library
 *   at that address load the new holder's only after their owner allows it once, with one press.
 *
 *   WHY. Account erasure and the operator's held-name settlement delete a cortex in storage, and its
 *   bare name is free for the next install (test/e2e-account-doors.ts case 60: the name registered
 *   again reinstalls the cortex at the bare address). Every other owner's app that loads
 *   `/v1/cortex/<name>/libs/<file>` then ran the next installer's code (secaudit2026oct26,
 *   component-address.ts:releaseBareName:erasure-and-package-uninstall-skip-release). The developer's
 *   decision (2026-10-29, round 8c): the name is released the way the other release paths release it
 *   and stays free for a new holder; callers that used the old holder's code at that address see that
 *   the holder changed, and the new holder's code runs for them only after they approve it once.
 *
 *   HOW.
 *   - The erasure and the settlement write a released-name row whose holder starts with
 *     FREED_RELEASE_PREFIX (storage/types/component-versions.ts). Unlike an uninstall's row it does not
 *     retire the name (component-address.ts installNameFor): it records that the holder changed.
 *   - One record per address under the node's own namespace (HOLDER_CHANGE_KEY) says for each app whose
 *     library it loads there with no question (`trusted`): the account's that answered when the app loaded
 *     it, and each account's its owner allowed. The apps are those of the dependency map: the apps that
 *     load the cortex, and the apps that load a cortex that loads it.
 *   - Whoever answers next, each app that does not have that account in `trusted` waits, and its owner is
 *     asked once in the request store under the approval standard (services/permission/approval-standard.ts):
 *     a notice with Allow and Don't allow, the new holder hears the answer either way and reads the
 *     question as pending. An account that comes back asks nobody whose app had its library, whatever
 *     happened between (advance).
 *   - The record is written at three moments: an install that takes the address (noteCortexHolderChange),
 *     the uninstall of the `<account>/<name>` that answered the plain one (noteCortexHolderLeft), and the
 *     first request from a page after the address moved with no install, to an account that had installed
 *     `<account>/<name>` before (noteReachedUnderFreedName). An uninstall of a plain record retires the
 *     name, so nobody else's library answers it.
 *   - The exact address `<account>/<name>` changes holder when an erased account's name is registered
 *     again. Its install asks the owners of the apps that are older than the account.
 *   - The erasure of an account takes its name out of these records (forgetAccountInHolderChanges).
 *   - The library route asks heldForRequest(): a lib request whose page is one of those apps
 *     (its Origin or Referer, matched to this node's app addresses) answers 404 until the app's owner
 *     allowed it (publish-decisions/internal/apply-cortex-holder.ts). Every other request is served as before.
 *
 *   NO DEAD END (rule 1: the owner always has a way to release the hold).
 *   - While an app is held and no question waits for its owner (none could be filed, the question
 *     expired or went out of date, or a declined one reached the end of its 30-day record), the next
 *     library request from that app files the question again (askAgainIfDue). A filed question is asked
 *     at most once a day per app owner and holder, so a busy page does not fill the bell; a filing the
 *     owner's full queue refused is tried again on a later load, at most once a minute, so it is filed
 *     as soon as there is room.
 *   - Don't allow holds the apps back until the owner changes it: no question is filed while the
 *     declined one exists, and the owner allows later by approving that same request (POST
 *     /v1/publish-requests/:id/decision, aimeat_publish_requests and its CLI twin; decide.ts
 *     REVERSIBLE_KINDS).
 *
 *   LIMITS. The app is recognised by the address its page sends. A page on the bare app host sends
 *   only that origin on its library request, so there the library is held while an owner in the change
 *   who has an app with no label has not allowed it (heldOnBareAppHost). A page that sends no Origin and
 *   no Referer (its own `no-referrer` policy) is served as any other request, on purpose. An app
 *   published after the holder changed is the new holder's caller from its start and is not asked. An
 *   uninstall from before 2026-12-28 left no record, so the account that answered then is not known.
 * @structure HOLDER_CHANGE_KEY · CortexHolderChange · advance · noteCortexHolderLeft · noteCortexHolderChange ·
 *   heldForRequest · heldOnBareAppHost · askAgainIfDue · allowHolderChange · moveAppInHolderChanges ·
 *   forgetAccountInHolderChanges
 * @usage
 *   await noteCortexHolderChange({ storage, config }, record, caller.gaii);   // before settleReclaimed
 *   if (await heldForRequest({ storage, config }, found.name, headers, askedName)) return 404;
 * @version-history
 *   2026-12-30 — The wait an app owner is asked about has an id of its own (`AppOwnerAsk.ask`), written before
 *     the question is filed and named in it. An approval that arrives before the request id is on the record is
 *     accepted: it was refused, and the owner was not asked again for a day. A question no longer covers another
 *     app that came to the owner later under the same file name.
 *   2026-12-28 — The question also comes when the account that answers a freed plain name installed its
 *     library before the erasure, for `<account>/<name>` when the account name was registered again, and
 *     when the account that answered a plain name uninstalls (security review portions 85 and 86, F-3 and F-4).
 *     The record says per app whose library it loads, so only that account's return asks nobody, and an
 *     account's erasure takes its name out of the records.
 *   2026-12-26 — A library request from the bare app host, whose Referer carries no path, is held while an
 *     owner with an unlabelled app has not allowed the new holder (F-4fc0d8ebc9); a new holder's record is
 *     written on its version (coherence C4). Security review portion 71, decision 12.
 *   2026-12-26 — An owner's answer no longer waits for this module's queue, which files into the owner's
 *     publish queue: the two could wait for each other for good (security review portion 76).
 *   2026-12-26 — moveAppInHolderChanges: a held app that moves to another owner stays held, and the new
 *     owner is asked. An answer is written into the record as it stands (security review portion 76).
 *   2026-12-25 — appRefOfRequest moved to services/app-address/request-app.ts, which the component names read too.
 *   v1.1.0 — 2026-10-30 — No dead end: a held app with no waiting question files it again on its next
 *     library request (once a day per owner and holder; a full queue is tried again once a minute), and
 *     a Don't allow is released by approving the same request later (coordinator, round 8c).
 *   v1.0.0 — 2026-10-29 — Initial (secaudit2026oct26 round 8c, memory-b-08).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord, MemoryRecord } from '../../storage/interface.js';
import { isFreedRelease } from '../../storage/types/component-versions.js';
import { cortexAnsweringPlain, findCortex, isNamespacedName, namespacedName, shortNameOf } from '../component-address/address.js';
import { dependentsOf } from '../dependency-map.js';
import { appRefOfRequest } from '../app-address/request-app.js';
import { fileAsk, accountGhii } from '../publish-requests/ask.js';
import { readPublishRequest, effectiveState } from '../publish-requests/store.js';
import { askerKind } from '../permission/approval-standard.js';
import { emitChange } from '../event-bus.js';
import { equalAppId } from '../../utils/app-name-match.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { logger } from '../../utils/logger.js';

/** The node's record of one cortex name's holder change, under `system@<nodeId>`. */
export const HOLDER_CHANGE_KEY = (name: string): string => `cortex.holder-change.${name}`;

/** A filed question is asked again at most this often per app owner and holder. */
export const ASK_AGAIN_AFTER_MS = 24 * 60 * 60 * 1000;
/** A filing the owner's full queue refused is tried again at most this often. */
export const RETRY_FULL_QUEUE_AFTER_MS = 60 * 1000;

/** One app owner's answer: waiting (or not allowed), or allowed. */
interface AppOwnerAsk {
    apps: string[];
    /**
     * The id of this wait, named in every question filed for it. A move of an app to the owner and a new
     * holder start a new wait with none, so a question filed before that does not answer it.
     */
    ask?: string;
    request_id: string | null;
    allowed: boolean;
    /** When a question was last filed, and when a filing was last tried and refused. */
    asked_at?: string;
    tried_at?: string;
    /** Earlier questions for the same apps and holder, so approving one of them still releases them. */
    earlier?: string[];
}

export interface CortexHolderChange {
    name: string;
    /** The account that holds the name now; empty while the one that held it is gone and no other was noted. */
    holder: string;
    /** When the name was freed, and when the new holder installed it. */
    freedAt: string;
    since: string;
    /** Who installed it (an agent's GAII or the account's GHII): the one a question names as asking. */
    asker?: string;
    /** By app owner: the apps (`owner/filename`) that loaded the earlier holder's library. */
    owners: Record<string, AppOwnerAsk>;
    /**
     * By app: the accounts whose library it loads at this address with no question, because it loaded that
     * account's before or its owner allowed it. Empty for an app whose holder was erased. A record from
     * before 2026-12-28 has none, and only its `owners` are read (trustedOf).
     */
    trusted?: Record<string, string[]>;
}

type Deps = { storage: Storage; config: AimeatConfig };
const nodeOwner = (config: AimeatConfig) => `system@${config.nodeId}`;
/** App label mappings read in one page by heldOnBareAppHost. */
const SITES_PAGE = 200;

async function readChange(storage: Storage, config: AimeatConfig, name: string): Promise<{ row: MemoryRecord | null; change: CortexHolderChange | null }> {
    const row = await storage.getMemory(nodeOwner(config), HOLDER_CHANGE_KEY(name));
    return { row: row ?? null, change: changeOf(row) };
}

function changeOf(row: MemoryRecord | null | undefined): CortexHolderChange | null {
    const v = row?.value as CortexHolderChange | undefined;
    return v && typeof v.holder === 'string' && v.owners && typeof v.owners === 'object' ? v : null;
}

/**
 * Write one app owner's answer into the record as it stands now: a move of an app changes the same record
 * and does not wait for this module's queue. `change` answers null when the record no longer fits.
 */
async function writeAsk(
    deps: Deps, name: string, owner: string, change: (cur: CortexHolderChange, ask: AppOwnerAsk) => { ask: AppOwnerAsk; since?: string } | null,
): Promise<boolean> {
    return !!await updateMemoryRecord(deps.storage, nodeOwner(deps.config), HOLDER_CHANGE_KEY(name), stored => {
        const cur = changeOf(stored);
        const next = cur?.owners[owner] ? change(cur, cur.owners[owner]) : null;
        if (!cur || !next) return UNCHANGED;
        return { value: { ...cur, since: next.since ?? cur.since, owners: { ...cur.owners, [owner]: next.ask } } };
    });
}

/** The apps that load `address`, directly or through a cortex that loads it, with the time of each: ref → createdAt. */
async function callersOf(storage: Storage, address: string): Promise<Map<string, string>> {
    const direct = await dependentsOf(storage, 'cortex', address);
    const apps = [...direct.apps];
    for (const c of direct.cortexes) apps.push(...(await dependentsOf(storage, 'cortex', c.name)).apps);
    const out = new Map<string, string>();
    for (const a of apps) {
        const ref = `${a.owner}/${a.filename}`;
        const app = out.has(ref) ? null : await storage.getAppByOwnerName(a.owner, a.filename);
        if (app) out.set(ref, app.createdAt);
    }
    return out;
}

const ownerOfApp = (ref: string): string => ref.slice(0, ref.indexOf('/'));
const isLater = (a: string, b: string): boolean => !b || Date.parse(a) > Date.parse(b);

/** What happened at an address, in the order it is read: a freed row, the end of one account's time, the holder now. */
interface AddressEvent {
    /** callersOf the address. */
    apps: ReadonlyMap<string, string>;
    /** The time in the freed row an erasure or the settlement wrote: a holder nobody can be again. */
    freed?: string;
    /** The account that stopped answering the address, and when. */
    ended?: { by: string; at: string };
    /** Who answers it now. `madeAt`: when that account was made. */
    live?: { holder: string; since: string; asker: string; madeAt?: string };
    /** Write the record also when no app is concerned, so the next request does not look for the apps again. */
    always?: boolean;
}

/**
 * For each app, whose library it loads with no question: `cur.trusted`, and an owner's Allow, which holds
 * for the holder it was given for. An app that waited for an answer is there with nobody added.
 */
function trustedOf(cur: CortexHolderChange | null): Record<string, string[]> {
    const trusted: Record<string, string[]> = { ...cur?.trusted };
    for (const ask of Object.values(cur?.owners ?? {})) {
        for (const ref of ask.apps) {
            const known = trusted[ref] ?? [];
            trusted[ref] = ask.allowed && cur?.holder ? [...new Set([...known, cur.holder])] : known;
        }
    }
    return trusted;
}

/**
 * The record after `event`, or null when nothing changes. When an account stops answering the address,
 * every app from before that moment which the record does not know yet is written down as one that loads
 * that account's library. The next holder is asked about for each app that does not load theirs already, so
 * an account that comes back is a return only for the apps that had its library, whoever answered between.
 */
function advance(cur: CortexHolderChange | null, name: string, event: AddressEvent): CortexHolderChange | null {
    const { live } = event;
    const freed = event.freed && isLater(event.freed, cur?.freedAt ?? '') ? event.freed : null;
    if (!freed && !event.ended && live && cur?.holder === live.holder) return null;
    const trusted = trustedOf(cur);
    let at = cur?.freedAt ?? '';
    const close = (by: string | null, until: string): void => {
        for (const [ref, made] of event.apps) if (!(ref in trusted) && Date.parse(made) < Date.parse(until)) trusted[ref] = by ? [by] : [];
        if (isLater(until, at)) at = until;
    };
    if (freed) close(null, freed);
    // An account made after the last event is not the one the record names, whatever its name is.
    const another = !!live?.madeAt && !!at && !isLater(at, live.madeAt);
    if (event.ended) close(event.ended.by, event.ended.at);
    else if (live && cur?.holder && !freed) close(cur.holder, new Date().toISOString());
    if (!cur && !event.always && Object.keys(trusted).length === 0) return null;
    const owners: Record<string, AppOwnerAsk> = {};
    for (const [ref, known] of live ? Object.entries(trusted) : []) {
        if (another) trusted[ref] = known.filter(h => h !== live!.holder);
        const owner = ownerOfApp(ref);
        if (owner === live!.holder || trusted[ref].includes(live!.holder)) continue;
        (owners[owner] ??= { apps: [], request_id: null, allowed: false }).apps.push(ref);
    }
    return {
        name, holder: live?.holder ?? '', freedAt: at, since: live?.since ?? cur?.since ?? '', ...(live ? { asker: live.asker } : {}), owners, trusted,
    };
}

/**
 * Write the record of `address` after `event`. Written on the version it is read at (updateMemoryRecord),
 * so a write of the record by another process is not overwritten by a version number guessed from an
 * earlier read (coherence C4). Answers the record it wrote, or null when nothing changed.
 */
async function writeEvent(storage: Storage, nodeId: string, address: string, event: AddressEvent): Promise<CortexHolderChange | null> {
    return changeOf(await updateMemoryRecord(storage, `system@${nodeId}`, HOLDER_CHANGE_KEY(address), stored => {
        const next = advance(changeOf(stored), address, event);
        return next ? { value: next, visibility: 'private', tags: ['cortex-holder-change'], ttlHours: null } : UNCHANGED;
    }));
}

/**
 * File one app owner's question, and write on `ask` what came of it: the request id and when it was
 * asked, or when a filing was tried and refused (the owner's queue is full). Never throws.
 */
async function fileOwnerAsk(deps: Deps, change: CortexHolderChange, owner: string, ask: AppOwnerAsk): Promise<void> {
    const { storage, config } = deps;
    const principal = change.asker ?? accountGhii(change.holder, config.nodeId);
    const apps = ask.apps;
    const now = new Date().toISOString();
    try {
        const filed = await fileAsk({ storage, config }, owner, { principal, kind: askerKind(principal), sub: principal }, {
            kind: 'cortex-holder',
            target: { cortex: change.name, holder: change.holder, since: change.since, apps: apps.join(','), ask: ask.ask ?? '' },
            title: `the library ${change.name} from its new holder ${change.holder}`,
            name: change.name,
            change: { field: 'holder', from: 'an earlier account', to: change.holder },
            approval: {
                approver: 'owner',
                asks: `let your apps ${apps.join(', ')} load the library ${change.name}, which now belongs to ${change.holder}`,
                why: `The account that had the library ${change.name} removed it, or the account itself was removed. The same name now gives the library of ${change.holder}, which is another account even if its name is the same. `
                    + `Your apps load it by that name, so they would run code by ${change.holder}. Until you allow it, they do not load it.`,
                approve_scope: 'app:write',
                i18n: { key: 'approval_cortex_holder', vars: { cortex: change.name, holder: change.holder, apps: apps.join(', ') } },
            },
        });
        if (filed.ok) {
            if (ask.request_id && ask.request_id !== filed.request.id) ask.earlier = [...(ask.earlier ?? []), ask.request_id].slice(-10);
            ask.request_id = filed.request.id;
            ask.asked_at = now;
            delete ask.tried_at;
            return;
        }
        ask.tried_at = now;
        logger.warn('cortex holder change: an app owner could not be asked yet; the next load from the app tries again', { cortex: change.name, owner, error: filed.message });
    } catch (err) {
        ask.tried_at = now;
        logger.warn('cortex holder change: an app owner could not be asked yet', { cortex: change.name, owner, error: String(err) });
    }
}

/** When an erasure or the settlement freed the plain name, while its row stands. */
async function freedTime(storage: Storage, plain: string): Promise<string | undefined> {
    if (typeof storage.getReleasedComponentName !== 'function') return undefined;
    const row = await storage.getReleasedComponentName('cortex', plain);
    return row && isFreedRelease(row) ? row.releasedAt : undefined;
}

/**
 * The account `holder` uninstalls the cortex the plain address `plain` reaches (lifecycle.ts removeCortex):
 * its apps are written down as ones that load that account's library, before the record is deleted. A
 * failure is the uninstall's failure, because the next account's library would answer with nobody asked.
 */
export async function noteCortexHolderLeft(storage: Storage, nodeId: string, plain: string, holder: string): Promise<void> {
    await writeEvent(storage, nodeId, plain, {
        apps: await callersOf(storage, plain), freed: await freedTime(storage, plain), ended: { by: holder, at: new Date().toISOString() },
    });
}

/** A new record answers `address`. With `file`, each owner whose apps wait is asked now, not at the next load. */
async function noteAnswered(deps: Deps, address: string, event: Omit<AddressEvent, 'apps'>, file: boolean): Promise<void> {
    const { storage, config } = deps;
    if (!event.freed && !event.ended && !(await readChange(storage, config, address)).change) return;
    const apps = await callersOf(storage, address);
    const written = await writeEvent(storage, config.nodeId, address, { ...event, apps });
    for (const [owner, ask] of Object.entries(file ? written?.owners ?? {} : {})) {
        if (ask.apps.some(a => apps.has(a))) await askAgainIfDue(deps, address, owner);
    }
}

/**
 * A new cortex record answers an address another account's library had:
 *   - the plain name, when the address reaches this record now: an erasure or the settlement freed it, its
 *     holder left, or another account's `<account>/<name>` answered it until this install;
 *   - `<account>/<name>`, for the apps from before the account itself was made. An erased account's name can
 *     be registered again, and a library such an app loads there was the earlier account's. The account's
 *     own uninstall leaves a released row for its holder, so its reinstall asks nobody.
 * Noted before the install settles the released row. Never throws: a failure is logged and the install goes on.
 */
export async function noteCortexHolderChange(deps: Deps, record: Pick<CortexExtensionRecord, 'name' | 'installedBy' | 'installedAt'>, asker: string): Promise<void> {
    const { storage, config } = deps;
    if (typeof storage.getReleasedComponentName !== 'function') return;
    try {
        const { name, installedBy: holder } = record;
        const account = await storage.getOwner(holder);
        const live = {
            holder, since: record.installedAt, madeAt: account?.createdAt,
            // The acting principal: an agent's GAII, or the account holder, whom the request store keeps as a GHII.
            asker: asker.includes('@') ? asker : accountGhii(asker, config.nodeId),
        };
        const plain = shortNameOf(name);
        if ((await findCortex(storage, plain))?.name === name) {
            const prior = await cortexAnsweringPlain(storage, plain, name);
            const ended = prior && prior.installedBy !== holder ? { by: prior.installedBy, at: record.installedAt } : undefined;
            await noteAnswered(deps, plain, { freed: await freedTime(storage, plain), ended, live }, plain === name);
        }
        const full = isNamespacedName(name) ? name : namespacedName(holder, name);
        if (!account || !isNamespacedName(full)) return;
        // The account's own released row, for this address or for the plain name it takes back.
        const own = await storage.getReleasedComponentName('cortex', full) ?? (plain === name ? await storage.getReleasedComponentName('cortex', name) : null);
        if (!own || isFreedRelease(own)) await noteAnswered(deps, full, { freed: account.createdAt, live }, true);
    } catch (err) {
        logger.warn('cortex holder change: not recorded', { cortex: record.name, error: String(err) });
    }
}

/**
 * The app owner's apps are held and no question of theirs waits: file it again. Waiting means a
 * question still awaiting the owner, or a declined one (Don't allow holds until the owner approves that
 * same request). A question expired, gone out of date, never filed, or a record gone at the end of its
 * lifetime is filed again, at most once a day; a refused filing is tried again at most once a minute.
 * Never throws.
 */
export async function askAgainIfDue(deps: Deps, name: string, owner: string, now = Date.now()): Promise<void> {
    const { storage, config } = deps;
    try {
        await serialByKey(`cortex-holder:${name}`, async () => {
            const { change } = await readChange(storage, config, name);
            const ask = change?.owners[owner];
            if (!change || !ask || ask.allowed) return;
            if (ask.request_id) {
                const r = await readPublishRequest(storage, accountGhii(owner, config.nodeId), ask.request_id);
                const state = r ? effectiveState(r, now) : null;
                if (state === 'awaiting_owner' || state === 'declined' || state === 'approved') return;
            }
            const since = (t: string | undefined) => (t ? now - Date.parse(t) : Infinity);
            if (since(ask.asked_at) < ASK_AGAIN_AFTER_MS || since(ask.tried_at) < RETRY_FULL_QUEUE_AFTER_MS) return;
            // The holder may have installed the name again since; the question names the install that runs.
            // A plain name may be answered by the holder's `<account>/<name>` (noteReachedUnderFreedName).
            const live = await findCortex(storage, name);
            if (!live || live.installedBy !== change.holder) return;
            change.since = live.installedAt;
            // On the record before the question is filed: the owner can answer it at once (allowHolderChange).
            ask.ask ??= randomUUID();
            const id = ask.ask;
            const same = (cur: CortexHolderChange, now: AppOwnerAsk) => cur.holder === change.holder && !now.allowed && now.apps.join(',') === ask.apps.join(',');
            if (!await writeAsk(deps, name, owner, (cur, now) => (same(cur, now) && (now.ask ?? id) === id ? { ask: { ...now, ask: id } } : null))) return;
            await fileOwnerAsk(deps, change, owner, ask);
            // An app that moved while the question was filed changed the list it names: the next load asks again.
            // An owner who allowed it meanwhile has answered: that answer stays.
            await writeAsk(deps, name, owner, (cur, now) => (same(cur, now) && now.ask === id ? { ask, since: change.since } : null));
        });
    } catch (err) {
        logger.warn('cortex holder change: the question could not be asked again', { cortex: name, owner, error: String(err) });
    }
}

/**
 * The owner allowed it: their apps load the new holder's library. False when the request no longer fits.
 * It runs inside the owner's publish queue, and a question is filed into that queue from inside this
 * module's: waiting for this module's queue here would leave both waiting for each other for good. The
 * write is a conditional one, so it needs no queue.
 *
 * The owner can answer a question before askAgainIfDue has written its request id here, so the question is
 * also known by `request.ask`, the id of the wait it was filed for. Names are not compared: another app can
 * come to the owner under the same file name, and another person can register the holder's name.
 */
export async function allowHolderChange(
    deps: Deps, name: string, holder: string, owner: string, request: { id: string; ask: string },
): Promise<boolean> {
    const allowed = await writeAsk(deps, name, owner, (cur, ask) => {
        if (cur.holder !== holder) return null;
        const known = ask.request_id === request.id || (ask.earlier ?? []).includes(request.id) || (!!request.ask && request.ask === ask.ask);
        return known ? { ask: { ...ask, request_id: ask.request_id ?? request.id, allowed: true } } : null;
    });
    if (allowed) emitChange('cortex');
    return allowed;
}

/**
 * An app moved to another owner (services/app/transfer/internal/steps.ts), with or without the grants people gave
 * it: where it is held, it is held under its new name, and its new owner is asked at its next load. The
 * new owner's question that waits, or that they declined, does not name this app, so one question about
 * all of their apps takes its place. An app its former owner had allowed goes on loading the library, and
 * so does an app whose new owner holds the library or has allowed this holder. The accounts whose library
 * the app loads with no question stay the same ones under its new name.
 */
export async function moveAppInHolderChanges(storage: Storage, config: AimeatConfig, fromRef: string, toRef: string): Promise<void> {
    const to = toRef.slice(0, toRef.indexOf('/'));
    for (const { key } of await storage.listMemory(nodeOwner(config), { prefix: HOLDER_CHANGE_KEY('') })) {
        await updateMemoryRecord(storage, nodeOwner(config), key, stored => {
            const change = changeOf(stored);
            const from = Object.keys(change?.owners ?? {}).find(o => change!.owners[o].apps.some(a => equalAppId(a, fromRef)));
            const known = Object.keys(change?.trusted ?? {}).find(a => equalAppId(a, fromRef));
            if (!change || (!from && !known)) return UNCHANGED;
            const trusted = { ...change.trusted };
            const loads = known ? trusted[known] : [];
            if (known) delete trusted[known];
            const owners = { ...change.owners };
            const former = from ? owners[from] : null;
            const allowed = !!former && (former.allowed || !!owners[to]?.allowed);
            trusted[toRef] = allowed && change.holder ? [...new Set([...loads, change.holder])] : loads;
            if (!from || !former) return { value: { ...change, trusted } };
            delete owners[from];
            const left = former.apps.filter(a => !equalAppId(a, fromRef));
            if (left.length) owners[from] = { ...former, apps: left };
            if (!former.allowed && to !== change.holder && !owners[to]?.allowed) {
                owners[to] = { apps: [...new Set([...(owners[to]?.apps ?? []), toRef])], request_id: null, allowed: false };
            }
            return { value: { ...change, owners, trusted } };
        });
    }
}

/**
 * The erased account's name leaves the node's holder records (services/owner/internal/erasure-shared-records.ts).
 * The records of its own `<account>/<name>` addresses go: another person who registers the name is noted
 * by their install. In the others its apps and its name as a holder go; an app that waited or that loaded
 * its library stays there with no name, so its owner is still asked about the next holder. Answers how
 * many records named the account.
 */
export async function forgetAccountInHolderChanges(storage: Storage, nodeId: string, account: string): Promise<number> {
    const system = `system@${nodeId}`;
    const ofAccount = (ref: string): boolean => ownerOfApp(ref) === account;
    let n = 0;
    for (const { key } of await storage.listMemory(system, { prefix: HOLDER_CHANGE_KEY('') })) {
        if (key.startsWith(HOLDER_CHANGE_KEY(`${account}/`))) {
            if (await storage.deleteMemory(system, key)) n++;
            continue;
        }
        const written = await updateMemoryRecord(storage, system, key, stored => {
            const cur = changeOf(stored);
            if (!cur) return UNCHANGED;
            const left = cur.holder === account;
            const names = left || account in cur.owners
                || Object.entries(cur.trusted ?? {}).some(([ref, loads]) => ofAccount(ref) || loads.includes(account));
            if (!names) return UNCHANGED;
            // The questions about this account end with it: the apps they were about are kept as `trusted`.
            const all = Object.entries(left ? trustedOf(cur) : cur.trusted ?? {}).filter(([ref]) => !ofAccount(ref));
            const trusted = Object.fromEntries(all.map(([ref, loads]) => [ref, loads.filter(h => h !== account)]));
            const owners = Object.fromEntries(Object.entries(cur.owners).filter(([o]) => o !== account));
            const { asker, ...rest } = cur;
            return { value: left ? { ...rest, holder: '', owners: {}, trusted } : { ...rest, asker, owners, trusted } };
        });
        if (written) n++;
    }
    return n;
}

/**
 * A request from a page on the bare app host that names no app. Every app with no label of its own runs
 * there in the path form and loads the library from the apex, and the node's Referrer-Policy
 * (strict-origin-when-cross-origin) cuts that cross-origin request's Referer to the origin, so the
 * page's path is never seen: the hold answered "no app" and served the new holder's code to the very
 * apps it held (security review portion 71, F-4fc0d8ebc9). Such a request is held while an owner in the
 * change has not allowed it and has an app with no label, which is an app that runs there; every such
 * owner is asked again (askAgainIfDue). An app with a label runs on its own origin, which names it.
 * The cost the developer accepted (2026-12-26): until each such owner answers, every path-form app on
 * the bare host gets 404 for this library, the new holder's own included.
 */
async function heldOnBareAppHost(
    deps: Deps, name: string, change: CortexHolderChange, headers: { origin?: string; referer?: string },
): Promise<boolean> {
    const appHost = deps.config.appHost?.toLowerCase();
    const from = headers.origin && headers.origin !== 'null' ? headers.origin : headers.referer;
    if (!appHost || !from || !URL.canParse(from) || new URL(from).hostname.toLowerCase() !== appHost) return false;
    const waiting = Object.keys(change.owners).filter(o => !change.owners[o].allowed);
    if (waiting.length === 0) return false;
    // The labels are read a page at a time, and only until every app of the waiting owners has one.
    const unlabelled = new Set(waiting.flatMap(o => change.owners[o].apps));
    for (let after: string | undefined; unlabelled.size > 0;) {
      const page = await deps.storage.listSubdomainSitesPage({ ...(after ? { after } : {}), limit: SITES_PAGE });
      for (const s of page) if (s.enabled && s.kind === 'app') unlabelled.delete(s.target);
      if (page.length < SITES_PAGE) break;
      after = page[page.length - 1].subdomain;
    }
    const onHost = waiting.filter(o => change.owners[o].apps.some(a => unlabelled.has(a)));
    for (const o of onHost) void askAgainIfDue(deps, name, o);
    return onHost.length > 0;
}

/**
 * The plain name was freed or its holder left, no plain record has it, and `stored`, another account's
 * `<account>/<name>`, answers it. That account may have installed it before, so no install noted the
 * change: it is written down here, once for each holder. Each owner is asked at the next load from an app
 * of theirs (askAgainIfDue). Nothing is written for a page the address gives its own owner's copy, which
 * is not whom the address reaches for everybody. Never throws.
 */
async function noteReachedUnderFreedName(deps: Deps, plain: string, stored: string): Promise<void> {
    const { storage, config } = deps;
    try {
        const freed = await freedTime(storage, plain);
        const { change } = await readChange(storage, config, plain);
        const live = freed || change ? await storage.getCortexExtension(stored) : null;
        if (!live) return;
        if (change?.holder === live.installedBy && !(freed && isLater(freed, change.freedAt))) return;
        if ((await findCortex(storage, plain))?.name !== stored) return;
        const holder = live.installedBy;
        await writeEvent(storage, config.nodeId, plain, {
            apps: await callersOf(storage, plain), freed, always: true,
            live: { holder, since: live.installedAt, asker: accountGhii(holder, config.nodeId), madeAt: (await storage.getOwner(holder))?.createdAt },
        });
    } catch (err) {
        logger.warn('cortex holder change: not recorded for a freed plain name', { cortex: plain, error: String(err) });
    }
}

/**
 * Is this lib request from an app whose owner has not allowed the cortex's new holder? `name` is the
 * record that answers and `asked` the name in the address. A request from a page costs one record read,
 * and two or three more when a plain address is answered by an account's `<account>/<name>`.
 */
export async function heldForRequest(
    deps: Deps, name: string, headers: { origin?: string; referer?: string }, asked: string = name,
): Promise<boolean> {
    // A request with no page behind it is no app's: nothing to read.
    if (!headers.origin && !headers.referer) return false;
    if (await heldUnder(deps, name, name, headers)) return true;
    if (asked === name) return false;
    if (!asked.includes('/')) await noteReachedUnderFreedName(deps, asked, name);
    return heldUnder(deps, asked, name, headers);
}

/**
 * The same question for the change noted under `name`, while `stored` is the record that answers. The app
 * is resolved only when the node holds a change for the name. A held app with no waiting question files it
 * again (askAgainIfDue), without delaying the answer. A request from the bare app host that names no app
 * is decided by heldOnBareAppHost.
 */
async function heldUnder(
    deps: Deps, name: string, stored: string, headers: { origin?: string; referer?: string },
): Promise<boolean> {
    const { change } = await readChange(deps.storage, deps.config, name);
    if (!change) return false;
    // The change is about the holder that installed after it; a later holder is asked anew.
    if ((await deps.storage.getCortexExtension(stored))?.installedBy !== change.holder) return false;
    const ref = await appRefOfRequest(deps.config, deps.storage, headers);
    if (!ref) return heldOnBareAppHost(deps, name, change, headers);
    const owner = Object.keys(change.owners).find(o => change.owners[o].apps.includes(ref));
    if (!owner || change.owners[owner].allowed) return false;
    void askAgainIfDue(deps, name, owner);
    return true;
}
