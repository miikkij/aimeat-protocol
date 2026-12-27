/**
 * @file src/services/reuse/watches.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A saved search: the person says once what they need, and is told when somebody shares it.
 *
 *   A WATCH IS PRIVATE, unlike a request (action want), which makers read. What is published or shared
 *   on this node is matched as it lands (./notices.ts), so nothing is polled here. The open data
 *   catalogues send no events: a daily round asks them, once per watch.
 *
 *   ONLY WHAT THE PERSON COULD FIND THEMSELVES is told: the same audience is asked as by a search.
 *
 *   IT ENDS BY ITSELF after half a year. Saving the same words again starts the time again, so a need
 *   that has passed stops asking on its own.
 *
 *   OTHER SERVERS of the person keep a watch of their own, which this one sets there; its notice comes
 *   on that server.
 *
 *   A SHARED FOLDER IS TOLD ONCE A DAY for one search (./internal/watch-pace.ts): the first match at once,
 *   the rest together in the next notice, which comes with the daily round at the latest.
 * @structure Watch · addWatch · listWatches · endWatch · tellWatchers · runReuseDaily
 * @usage await addWatch(deps, caller, { q: 'cycling counts, pyörälaskenta' });
 * @version-history
 *   2026-12-29 — The matching is in ./internal/match-news.ts, for folders of a hundred thousand files, and one
 *     folder is told once a day (security review portion 90).
 *   2026-12-28 — A search that another server sent here is saved on this server only (security review portion 89).
 *   2026-12-27 — A watch waits while its account is read only, as while it is deactivated (account/paused.ts)
 *     (consumer accounts phase 7).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.1 — 2026-12-25 — The searches of a deactivated account wait.
 *   v1.0.0 — 2026-12-24 — Initial (tell me when it is found).
 */
import { randomUUID } from 'node:crypto';
import { ownerOfServiceNamespace } from '../../utils/service-namespace.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { pausedAccountSkip } from '../account/paused.js';
import type { CallerContext } from '../caller-context.js';
import { termsOfLicence, usesNotGiven, type ReuseUse } from '../datapackage/reuse-terms.js';
import { purposeQuery } from '../text-match/purpose-match.js';
import { emitChange } from '../event-bus.js';
import { forwardCallerOf, forwardingDeps, forwardToolCall, sentHereRefusal } from '../federation-acts/forward.js';
import { memberNodes } from '../federation/member-act/memberships.js';
import { dropStaleFolders, sharedFolders, type FolderRow } from '../folder-share/lists.js';
import { folderFor } from '../folder-share/transfer.js';
import { notify } from '../notify.js';
import { serviceRecords } from '../service-records.js';
import { cataloguesOf, searchCatalogue } from './internal/catalogues.js';
import { cut, refuse, REUSE_LIMITS, type ReuseDeps, type ReuseItem, type ReuseResult } from './contract.js';
import { bestFirst } from './internal/find.js';
import { folderMaterial, markOf, matchNews, type Hit, type News } from './internal/match-news.js';
import { heldIn, paced, released, type Paces } from './internal/watch-pace.js';

const WATCHES_MAX = 30;
const DAYS = 180;
/** What one watch remembers it has told or seen; the oldest go first. */
const MARKS_MAX = 300;
/** Of the matches of one folder that wait, the ones it remembers one by one. */
const HELD_MARKS = 10;
/** Datasets of one catalogue one round looks at for one watch. */
const LOOKED_AT = 20;
/** Watches the daily round asks the catalogues for, so a node with many people stays a polite caller. */
const ROUND_MAX = 1000;

export interface Watch {
    id: string;
    q: string;
    uses: ReuseUse[];
    free: boolean;
    country: string | null;
    created_at: string;
    until: string;
    /** Marks of what was told, and of the catalogue datasets that were there before. */
    seen: string[];
    /** The catalogues were asked once, so what they answer from now on is news. */
    asked_at: string | null;
    told: number;
    /** The watches set for this one on the person's other servers. */
    elsewhere: Array<{ node: string; id: string }>;
    /** How often it told of one person's shared folders, and the matches that wait for the next notice. */
    paces?: Paces;
}
export type WatchView = Omit<Watch, 'seen' | 'elsewhere' | 'paces'> & { elsewhere: string[] };

interface Kept { watches: Watch[] }
const PREFIX = 'reuse.watch.';
const KEY = 'mine';
type Store = Pick<ReuseDeps, 'storage'>;
const books = (deps: Store) => serviceRecords<Kept>(deps.storage, PREFIX);
const live = (k: Kept | null, now = Date.now()): Watch[] => (k?.watches ?? []).filter(w => Date.parse(w.until) > now);
const viewOf = ({ seen: _seen, paces: _paces, elsewhere, ...w }: Watch): WatchView => ({ ...w, elsewhere: elsewhere.map(e => e.node) });
const wordsKey = (q: string): string => q.toLowerCase().replace(/\s+/g, ' ').trim();

export interface WatchInput { q: string; uses?: ReuseUse[]; free?: boolean; country?: string; where?: string[] }

export async function addWatch(deps: ReuseDeps, caller: CallerContext, input: WatchInput): Promise<ReuseResult<{ watch: WatchView; unreached: string[]; note: string }>> {
    const q = cut((input.q ?? '').trim(), REUSE_LIMITS.query);
    if (!q.split(/[,;\n]/).some(p => purposeQuery(p))) return refuse(400, 'INVALID_INPUT', 'Say in q what is needed, in words that tell it apart from other things.');
    const now = new Date();
    const until = new Date(now.getTime() + DAYS * 86_400_000).toISOString();
    const state: { full: boolean; watch: Watch | null } = { full: false, watch: null };
    await books(deps).update(caller.ownerGhii, KEY, (kept) => {
        state.full = false;
        const mine = live(kept);
        const same = mine.find(w => wordsKey(w.q) === wordsKey(q));
        if (!same && mine.length >= WATCHES_MAX) { state.full = true; return { watches: mine }; }
        state.watch = {
            ...(same ?? { id: `watch-${randomUUID().slice(0, 8)}`, created_at: now.toISOString(), seen: [], asked_at: null, told: 0, elsewhere: [] }),
            q, uses: [...new Set(input.uses ?? [])], free: input.free === true, country: input.country ?? null, until,
        };
        return { watches: [...mine.filter(w => w !== same), state.watch] };
    });
    if (state.full || !state.watch) return refuse(409, 'TOO_MANY_WATCHES', `The account has ${WATCHES_MAX} saved searches. End one first (action unwatch).`);
    const spread = input.where && !input.where.includes('nodes') ? { set: [], unreached: [] } : await setElsewhere(deps, caller, state.watch);
    const watch = spread.set.length ? await change(deps, caller.ownerGhii, state.watch.id, w => ({ ...w, elsewhere: [...w.elsewhere.filter(e => !spread.set.some(s => s.node === e.node)), ...spread.set] })) ?? state.watch : state.watch;
    emitChange('memory', caller.ownerGhii);
    return { ok: true, data: {
        watch: viewOf(watch), unreached: spread.unreached,
        note: 'The person gets a notification when something that meets the words is shared here, and once a day about new datasets of the open data catalogues. Nobody else sees the search.'
            + (sentHereRefusal(caller) && (!input.where || input.where.includes('nodes')) ? ' This call came from another server, so the person\'s other servers were not asked to keep it.' : ''),
    } };
}

/** Change one watch as it is now. Null when it has ended meanwhile. */
async function change(deps: Store, ownerGhii: string, id: string, how: (w: Watch) => Watch): Promise<Watch | null> {
    const state: { now: Watch | null } = { now: null };
    await books(deps).update(ownerGhii, KEY, (kept) => {
        state.now = null;
        return { watches: live(kept).map(w => (w.id === id ? state.now = how(w) : w)) };
    });
    return state.now;
}

async function setElsewhere(deps: ReuseDeps, caller: CallerContext, watch: Watch): Promise<{ set: Watch['elsewhere']; unreached: string[] }> {
    const fd = forwardingDeps(deps.config.nodeId);
    if (!fd || sentHereRefusal(caller) || (caller.kind !== 'owner' && caller.kind !== 'agent')) return { set: [], unreached: [] };
    const nodes = (await memberNodes(deps.storage, caller.ownerGhii)).filter(n => n !== deps.config.nodeId);
    const who = forwardCallerOf(caller);
    const out = await Promise.all(nodes.map(async (node) => {
        const said = await forwardToolCall(fd, who, { node, tool: 'aimeat_reuse', input: {
            action: 'watch', q: watch.q, where: ['here'], ...(watch.uses.length ? { uses: watch.uses } : {}), ...(watch.free ? { free: true } : {}),
        } });
        const id = said.ok ? (said.result as { watch?: { id?: unknown } } | null)?.watch?.id : null;
        return { node, id: typeof id === 'string' && /^watch-[0-9a-f]{8}$/.test(id) ? id : null };
    }));
    return { set: out.flatMap(o => (o.id ? [{ node: o.node, id: o.id }] : [])), unreached: out.filter(o => !o.id).map(o => o.node) };
}

export async function listWatches(deps: ReuseDeps, caller: CallerContext): Promise<{ watches: WatchView[] }> {
    return { watches: live(await books(deps).get(caller.ownerGhii, KEY)).map(viewOf).reverse() };
}

export async function endWatch(deps: ReuseDeps, caller: CallerContext, id: string): Promise<ReuseResult<{ ended: string; still_on: string[] }>> {
    const state: { gone: Watch | null } = { gone: null };
    await books(deps).update(caller.ownerGhii, KEY, (kept) => {
        const mine = live(kept);
        state.gone = mine.find(w => w.id === id) ?? null;
        return { watches: mine.filter(w => w.id !== id) };
    });
    if (!state.gone) return refuse(404, 'NOT_FOUND', 'The account has no saved search with this id. Action watches lists them.');
    const fd = state.gone.elsewhere.length ? forwardingDeps(deps.config.nodeId) : null;
    const who = forwardCallerOf(caller);
    const ended = fd ? await Promise.all(state.gone.elsewhere.map(async (e) => {
        const said = await forwardToolCall(fd, who, { node: e.node, tool: 'aimeat_reuse', input: { action: 'unwatch', watch: e.id } });
        return { node: e.node, ok: said.ok || said.code === 'NOT_FOUND' };
    })) : [];
    emitChange('memory', caller.ownerGhii);
    return { ok: true, data: { ended: id, still_on: ended.filter(e => !e.ok).map(e => e.node) } };
}

async function everyWatch(deps: Store): Promise<Array<{ ownerGhii: string; watches: Watch[] }>> {
    const { items } = await listAllMemoryPages(deps.storage, { prefix: PREFIX });
    const all = items.flatMap((r) => {
        const ownerGhii = ownerOfServiceNamespace(r.ownerGaii);
        const watches = ownerGhii ? live(r.value as unknown as Kept) : [];
        return ownerGhii && watches.length ? [{ ownerGhii, watches }] : [];
    });
    // A deactivated or read-only account's searches wait, and go on when it is active again.
    const off = await Promise.all(all.map(a => pausedAccountSkip(deps.storage, a.ownerGhii)));
    return all.filter((_, i) => !off[i]);
}

/** Tell the people whose saved search the new material answers, each match once and one folder once a day. */
export async function tellWatchers(deps: Store, news: News): Promise<number> {
    const asking = (await everyWatch(deps)).filter(a => localAccountName(a.ownerGhii) !== news.owner)
        .flatMap(a => a.watches.filter(w => !usesNotGiven(news.terms, w.uses).length).map(w => ({ ownerGhii: a.ownerGhii, w })));
    const hits = await matchNews(asking.map(a => a.w.q.split(/[,;\n]/)), news);
    const may = new Map<string, boolean>();
    let told = 0;
    for (const [i, hit] of hits.entries()) {
        const { ownerGhii, w } = asking[i]!;
        if (!hit || w.seen.includes(hit.mark)) continue;
        if (!may.has(ownerGhii)) may.set(ownerGhii, await news.mayHave(localAccountName(ownerGhii)));
        if (!may.get(ownerGhii)) continue;
        const n = news.fresh ? await noteHit(deps, ownerGhii, w.id, news, hit) : Number(await noteTold(deps, ownerGhii, w.id, [hit.mark]));
        if (!n) continue;
        await tellFound(deps, ownerGhii, w, { title: hit.title, maker: news.owner }, n > Math.max(1, hit.files) ? n : null);
        told++;
    }
    return told;
}

/** The notice of a match. With `more`, of that many since the last one, the newest of them named. */
async function tellFound(deps: Store, ownerGhii: string, w: Watch, what: { title: string; maker: string }, more: number | null): Promise<void> {
    const vars = { title: cut(what.title, 120), maker: what.maker, asked: cut(w.q, 160) };
    const link = findPage(w.q);
    await notify(deps.storage, ownerGhii, more === null ? {
        type: 'reuse_watch', wordsBy: what.maker, title: `Found: ${vars.title}`,
        body: `You asked to be told about: ${vars.asked}. ${what.maker} shares "${vars.title}". Look at its licence and take it into use on the Discover page.`,
        link, i18n: { key: 'reuse_watch', vars },
    } : {
        type: 'reuse_watch', wordsBy: what.maker, title: `More found: ${vars.title}`,
        body: `You asked to be told about: ${vars.asked}. New matches since the last notice, shared by ${what.maker}: ${more}. A renamed file counts as new.`,
        link, i18n: { key: 'reuse_watch_more', vars: { ...vars, n: more } },
    });
}

/** A match in a shared folder: how many to tell now, or 0 when it is told already or waits for the next notice. */
async function noteHit(deps: Store, ownerGhii: string, id: string, news: News, hit: Hit): Promise<number> {
    const state = { tell: 0 };
    const [maker, material] = [markOf(news.owner), markOf(news.material)];
    await change(deps, ownerGhii, id, (w) => {
        state.tell = 0;
        if (w.seen.includes(hit.mark)) return w;
        const { paces, tell } = paced(w.paces, maker, material, Math.max(1, hit.files), Date.now());
        state.tell = tell;
        // A name that comes and goes is counted once, and many names do not push out what the search has told.
        const marked = tell > 0 || (paces[maker]?.held[material] ?? Infinity) <= HELD_MARKS;
        return { ...w, paces, ...(marked ? { seen: [...w.seen, hit.mark].slice(-MARKS_MAX) } : {}), told: w.told + (tell ? 1 : 0) };
    });
    return state.tell;
}

/** The daily round: what waited since the last notice of a person's folders is told together, when it can be had still. */
async function tellHeld(deps: ReuseDeps): Promise<void> {
    const waiting = (await everyWatch(deps)).flatMap(a => a.watches.flatMap(w => heldIn(w.paces).map(h => ({ ownerGhii: a.ownerGhii, w, ...h }))));
    if (!waiting.length) return;
    const folders = new Map((await sharedFolders(deps)).map(r => [markOf(folderMaterial(r)), r]));
    for (const { ownerGhii, w, maker, held } of waiting) {
        const who = localAccountName(ownerGhii);
        const now: string[] = [];
        let newest: FolderRow | null = null;
        for (const [material] of held) {
            const row = folders.get(material);
            if (!row || usesNotGiven(termsOfLicence(row.card.licence), w.uses).length || !await folderFor(deps, row, { sub: who, owner: who })) continue;
            now.push(material);
            newest = row;
        }
        const state = { n: 0 };
        await change(deps, ownerGhii, w.id, (x) => {
            // As it is at this moment: another process may have told it.
            state.n = now.reduce((n, m) => n + (x.paces?.[maker]?.held[m] ?? 0), 0);
            return { ...x, paces: released(x.paces, maker, held.map(([m]) => m), state.n ? now : [], Date.now()), told: x.told + (state.n ? 1 : 0) };
        });
        if (state.n && newest) await tellFound(deps, ownerGhii, w, { title: newest.card.title, maker: localAccountName(newest.ownerGhii) }, state.n);
    }
}

const findPage = (q: string): string => `/v1/profile?tab=discover&reuse=find&q=${encodeURIComponent(cut(q, 200))}`;

/** Write the marks before the notice. False when another process told it first, or the watch ended. */
async function noteTold(deps: Store, ownerGhii: string, id: string, marks: string[]): Promise<boolean> {
    const state = { fresh: false };
    await change(deps, ownerGhii, id, (w) => {
        const add = marks.filter(m => !w.seen.includes(m));
        state.fresh = add.length > 0;
        return state.fresh ? { ...w, seen: [...w.seen, ...add].slice(-MARKS_MAX), told: w.told + 1 } : w;
    });
    return state.fresh;
}

/** The catalogues' datasets that meet one watch, the best first. */
async function fromCatalogues(deps: ReuseDeps, w: Watch): Promise<{ items: ReuseItem[]; whole: boolean }> {
    const words = purposeQuery(w.q)?.words ?? [];
    const found: ReuseItem[] = [];
    let whole = true;
    for (const name of cataloguesOf(deps.config)) {
        try {
            found.push(...await searchCatalogue(name, words, w.country ?? undefined));
        } catch (err) {
            whole = false;
            logger.info('reuse: a catalogue did not answer the daily round', { catalogue: name, error: String(err) });
        }
    }
    return { items: bestFirst(found.filter(i => !usesNotGiven(i.terms, w.uses).length), w.q, w.country ?? undefined).slice(0, LOOKED_AT), whole };
}

async function askCatalogues(deps: ReuseDeps, ownerGhii: string, w: Watch): Promise<void> {
    const { items, whole } = await fromCatalogues(deps, w);
    const marks = items.map(i => markOf(i.id));
    if (!w.asked_at) {
        // What was there when the watch was saved is not news: the person had just searched. A round a
        // catalogue did not answer is not the first one, or its old datasets would be told as new.
        if (whole) await change(deps, ownerGhii, w.id, x => ({ ...x, asked_at: new Date().toISOString(), seen: [...new Set([...x.seen, ...marks])].slice(-MARKS_MAX) }));
        return;
    }
    // A dataset may rise into the first ones with nothing new in it, so its own date has to be newer too.
    const fresh = items.filter(i => !w.seen.includes(markOf(i.id)) && !!i.updated && i.updated > w.created_at);
    if (!fresh.length || !await noteTold(deps, ownerGhii, w.id, fresh.map(i => markOf(i.id)))) return;
    const vars = { title: cut(fresh[0]!.title, 120), n: fresh.length, asked: cut(w.q, 160), where: [...new Set(fresh.map(i => i.where))].join(', ') };
    await notify(deps.storage, ownerGhii, {
        type: 'reuse_watch_open', title: `New open data: ${vars.title}`,
        body: `You asked to be told about: ${vars.asked}. New datasets: ${vars.n}, from ${vars.where}.`,
        link: findPage(w.q), i18n: { key: 'reuse_watch_open', vars },
    });
}

/** The daily round: folders of computers away for a month go, matches that waited are told, and the catalogues are asked for the saved searches. */
export async function runReuseDaily(deps: ReuseDeps): Promise<{ folders_dropped: number; watches: number }> {
    const folders_dropped = await dropStaleFolders(deps);
    await tellHeld(deps).catch((err: unknown) => logger.warn('reuse: the matches that waited were not told', { error: String(err) }));
    let n = 0;
    if (cataloguesOf(deps.config).length) {
        for (const { ownerGhii, watches } of await everyWatch(deps)) {
            for (const w of watches) {
                if (n >= ROUND_MAX) { logger.warn('reuse: more saved searches than one round asks the catalogues for', { asked: ROUND_MAX }); return { folders_dropped, watches: n }; }
                n++;
                await askCatalogues(deps, ownerGhii, w).catch((err: unknown) => logger.warn('reuse: a saved search was not asked of the catalogues', { error: String(err) }));
            }
        }
    }
    return { folders_dropped, watches: n };
}
