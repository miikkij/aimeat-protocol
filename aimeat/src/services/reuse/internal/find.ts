/**
 * @file src/services/reuse/internal/find.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Is there material like this?", asked of every place at once: this node's data packages
 *   and what is on sale here, the other nodes where the person has an account, and the open data
 *   catalogues. One list comes back, best answer first, each item with its licence, what it allows and
 *   its price, and an id that `take` accepts.
 *
 *   THE ANSWER NAMES EVERY PLACE that was asked and how many it found, and every place that did not
 *   answer with its reason, so nobody reads "nothing found" where the truth is "not reached".
 *
 *   WHO SEES WHAT. A package is listed when visiblePackages lists it for this caller (the audience rule
 *   the read asks), so a private package never shows to another account. Something on sale is public, as
 *   its offering is. Another node answers for the person's member account there, under its own rules.
 *
 *   ANOTHER NODE is asked with this same search, limited to what it holds itself (`where: "here"`). A
 *   node that does not have the search yet is asked with aimeat_discover, which finds its data packages.
 *   What it answers is read by field and type, and the use filter is applied here again.
 * @structure FindInput · FindAnswer · findMaterial(deps, caller, input)
 * @usage const out = await findMaterial({ storage, config }, caller, { q: 'city prices, kaupunkien hinnat', uses: ['commercial'] });
 * @version-history
 *   2026-12-28 — A search that another server sent here asks no third one and says so (security review portion 89).
 *   2026-12-26 — bestFirst ranks at most REUSE_FIND_PARTS_MAX distinct parts and reads each item's words
 *     once (security review portion 70, F-ff406441fb).
 *   v1.3.0 — 2026-12-24 — Folders shared from home computers, and `maker`: what one person shares.
 *   v1.2.0 — 2026-12-24 — `country`, and tables over Europe's cities for a question that names one; `importable` keeps the tables, and a catalogue's dataset that meets few of the
 *     words is left out when others meet more.
 *   v1.1.0 — 2026-12-24 — A project's own imported copy is not a search result.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import type { CallerContext } from '../../caller-context.js';
import { REUSE_USES, termsOfLicence, usesNotGiven, type ReuseAnswer, type ReuseTerms, type ReuseUse } from '../../datapackage/reuse-terms.js';
import { allDatasetFacts, datasetLinks } from '../../datapackage/catalogue-facts.js';
import { visiblePackages, viewerOf, type VisiblePackage } from '../../datapackage/visible.js';
import { prepareText, purposeQuery, rankByPurpose } from '../../text-match/purpose-match.js';
import { DISCOVER_NODE_MS } from '../../federation-acts/discover.js';
import { forwardCallerOf, forwardingDeps, forwardToolCall, sentHereRefusal, type ForwardCaller, type ForwardDeps } from '../../federation-acts/forward.js';
import { memberNodes } from '../../federation/member-act/memberships.js';
import { CATALOGUE_LABELS, cataloguesOf, coversPlaces, searchCatalogue } from './catalogues.js';
import { COPY_KEYWORD, cut, itemIdOn, REUSE_LIMITS, type ReuseDeps, type ReuseItem, type ReusePrice } from '../contract.js';
import { foldersFor } from './folders.js';
import { offerItem, offersForData } from './offers.js';

/** The one resource of a package that `share` made: its rows are works, not measurements. */
export const WORKS_RESOURCE = 'works';

export interface FindInput {
    q?: string;
    uses?: ReuseUse[];
    /** Only what costs nothing. */
    free?: boolean;
    /** Places to ask: `here`, `nodes`, `catalogues`. Empty: all three. */
    where?: string[];
    limit?: number;
    /** The country the material is about (two letters): its datasets come first. */
    country?: string;
    /** Only what action import can bring into a project: a table. */
    importable?: boolean;
    /** Only what this person shares, by account name. */
    maker?: string;
}

export interface FindAnswer {
    items: ReuseItem[];
    total: number;
    asked: Array<{ where: string; found: number }>;
    unreached: Array<{ where: string; code: string; message: string; allow_url?: string }>;
    /** Present when nothing was found: what to do then. */
    next?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** One data package of this node as an item. */
export function packageItem(config: ReuseDeps['config'], v: VisiblePackage, ownerGhii: string): ReuseItem {
    const f = v.facts;
    const works = f.resources.length === 1 && f.resources[0]!.name === WORKS_RESOURCE;
    const links = datasetLinks(config.baseUrl, f);
    return {
        id: `pkg:${f.owner}/${f.name}`, title: cut(f.title, 300),
        description: cut(f.description ?? `${f.resources.map(r => `${r.name}: ${r.rowCount}`).join(', ')}.`, REUSE_LIMITS.description),
        kind: works ? 'content' : 'data', where: config.nodeId, maker: f.owner, terms: termsOfLicence(f.license), price: null,
        updated: f.modified, address: links.landing ?? links.api, ...(v.audience === 'private' ? {} : { importable: 'yes' as const }), ...(f.ownerGhii === ownerGhii ? { own: true as const } : {}),
    };
}

/** What this node holds: the packages the caller may read, and what is on sale and not theirs to read. */
async function here(deps: ReuseDeps, caller: CallerContext, input: FindInput): Promise<ReuseItem[]> {
    const viewer = viewerOf(deps.config, caller.auth);
    const reaches = ['own', ...(caller.has('organism:read') ? ['shared' as const] : []), 'public'] as const;
    const [packages, offers, facts, folders] = await Promise.all([
        Promise.all(reaches.map(r => visiblePackages(deps, viewer, r))).then(x => x.flat()),
        offersForData(deps.storage),
        allDatasetFacts(deps.storage),
        foldersFor(deps, caller, input.q, input.maker),
    ]);
    const licences = new Map(facts.map(f => [`pkg:${f.owner}/${f.name}`, f.license]));
    // A project's copy of an open dataset is in its workspace already, and the catalogue has the original.
    const offered = packages.filter(v => !(v.facts.keywords.includes(COPY_KEYWORD) && v.facts.audience !== 'public'));
    const seen = new Map(offered.map(v => [`pkg:${v.facts.owner}/${v.facts.name}`, packageItem(deps.config, v, caller.ownerGhii)]));
    const sold = offers.filter(o => {
        const s = o.surface as { kind?: string; ownerName?: string; packageName?: string } | null;
        // A package the caller already reads costs them nothing (services/datapackage/contract-read.ts).
        return !(s?.kind === 'datapackage' && seen.has(`pkg:${s.ownerName}/${s.packageName}`)) && localAccountName(o.providerGhii) !== caller.owner;
    });
    return [...seen.values(), ...folders, ...sold.map(o => {
        const s = o.surface as { ownerName?: string; packageName?: string } | null;
        return offerItem(deps.config, o, licences.get(`pkg:${s?.ownerName}/${s?.packageName}`));
    })];
}

const answers: readonly ReuseAnswer[] = ['yes', 'no', 'unstated'];

/** The terms another node states, read by field: an answer that is not one of the three is 'unstated'. */
export function cleanTerms(raw: unknown): ReuseTerms {
    const t = obj(raw);
    const uses = obj(t.uses);
    const url = /^https?:\/\/\S+$/.test(str(t.url)) ? cut(str(t.url), 500) : '';
    return {
        licence: str(t.licence) ? cut(str(t.licence), 200) : null, ...(url ? { url } : {}), ...(str(t.name) ? { name: cut(str(t.name), 200) } : {}),
        uses: Object.fromEntries(REUSE_USES.map(u => [u, answers.includes(uses[u] as ReuseAnswer) ? uses[u] : 'unstated'])) as ReuseTerms['uses'],
        attribution: typeof t.attribution === 'boolean' ? t.attribution : null,
        ...(t.share_alike === true ? { share_alike: true as const } : {}), ...(str(t.note) ? { note: cut(str(t.note), 500) } : {}),
    };
}

function cleanPrice(raw: unknown): ReusePrice | null {
    const p = obj(raw);
    if (typeof p.amount !== 'number' || !Number.isFinite(p.amount) || p.amount <= 0) return null;
    return { amount: p.amount, currency: cut(str(p.currency) || 'EUR', 8), per: cut(str(p.per) || 'call', 60), ...(str(p.plan_id) ? { plan_id: cut(str(p.plan_id), 100) } : {}) };
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
function folderFrom(e: Record<string, unknown>): Pick<ReuseItem, 'folder' | 'connected'> {
    if (!e.folder) return {};
    const f = obj(e.folder);
    return {
        folder: { files: count(f.files), bytes: count(f.bytes), matching: count(f.matching), names: (Array.isArray(f.names) ? f.names : []).slice(0, 5).map(n => cut(str(n), 200)).filter(Boolean) },
        connected: e.connected === true,
    };
}

/** One item another node answered, under the id this node takes it by. Null when it names nothing there. */
function itemFrom(node: string, raw: unknown): ReuseItem | null {
    const e = obj(raw);
    const id = itemIdOn(node, str(e.id));
    if (!id) return null;
    const kind = e.kind === 'content' || e.kind === 'service' ? e.kind : 'data';
    const dataset = obj(e.dataset);
    const address = str(e.address) || str(obj(dataset.links).landing);
    return {
        id, title: cut(str(e.title) || id, 300), description: cut(str(e.description), REUSE_LIMITS.description), kind, where: node,
        maker: cut(localAccountName(str(e.maker) || str(e.owner)), 200), terms: cleanTerms(e.terms ?? dataset.terms), price: cleanPrice(e.price),
        updated: str(e.updated) || str(e.updatedAt) || null, ...(/^https?:\/\/\S+$/.test(address) ? { address: cut(address, 1000) } : {}),
        ...(e.own === true ? { own: true as const } : {}), ...folderFrom(e),
    };
}

type Place = { where: string; items: ReuseItem[] } | { where: string; code: string; message: string; allow_url?: string };

async function onNode(fd: ForwardDeps, who: ForwardCaller, node: string, input: FindInput): Promise<Place> {
    const ask = { node, timeoutMs: DISCOVER_NODE_MS };
    let out = await forwardToolCall(fd, who, {
        ...ask, tool: 'aimeat_reuse',
        input: { action: 'find', where: ['here'], limit: REUSE_LIMITS.itemsMax, ...(input.q ? { q: input.q } : {}), ...(input.uses?.length ? { uses: input.uses } : {}), ...(input.free ? { free: true } : {}), ...(input.maker ? { maker: input.maker } : {}) },
    });
    // A node from before this search existed refuses the tool by name; its packages are still found.
    if (!out.ok && out.code === 'NOT_FORWARDED') {
        out = await forwardToolCall(fd, who, { ...ask, tool: 'aimeat_discover', input: { type: 'dataset', scope: 'all', limit: 20, ...(input.q ? { q: input.q } : {}) } });
    }
    if (!out.ok) {
        const allow = out.code === 'CONSENT_REQUIRED' ? obj(out.details).allow_url : undefined;
        return { where: node, code: cut(out.code, 80), message: cut(out.message, 500), ...(typeof allow === 'string' ? { allow_url: allow } : {}) };
    }
    const result = obj(out.result);
    const rows = Array.isArray(result.items) ? result.items : Array.isArray(result.entries) ? result.entries : [];
    return { where: node, items: rows.slice(0, REUSE_LIMITS.itemsMax).map(r => itemFrom(node, r)).filter((x): x is ReuseItem => !!x) };
}

/** The alternatives of one query that are ranked: an AI asks in two or three languages, rarely more. */
export const REUSE_FIND_PARTS_MAX = 8;

/** On a near tie, what a person shares comes before the public catalogues, which hold millions of datasets. */
const SHARED_FIRST = 1.25;
const inCatalogue = (i: ReuseItem): boolean => Object.values<string>(CATALOGUE_LABELS).includes(i.where);

/** Of the words the best answer meets, the share a catalogue's dataset has to meet too. */
const SHARE_OF_BEST = 0.6;
/** With a country named, what a dataset of another country is worth beside one of that country or of all Europe. */
const ELSEWHERE = 0.4;
/** A table over Europe's cities holds the asked place without naming it, so it is one word short of its worth. */
const BY_PLACE = 1.5;

/**
 * The items that match, best first. The parts of a query between commas are alternatives, because an
 * AI asks in two languages at once ("weather forecast, sääennuste"): an item counts by the part it
 * answers best, so one described in a single language is not ranked under those described in both.
 *
 * A catalogue answers any dataset that has one of the words. When another dataset meets more of them,
 * the ones that share a single word ("Turku" of "Turku cycling counter") are left out. What a person
 * shares is never left out for that reason: there is little of it. A table by city or region may miss
 * one word more, which is the name of the place.
 */
export function bestFirst(found: readonly ReuseItem[], q: string, country?: string): ReuseItem[] {
    // Each part ranks every found item again, so the parts are bounded: the query's 500 characters held
    // about a hundred and fifty short parts, and one such search kept the event loop for seconds
    // (security review portion 70, F-ff406441fb). A repeated part is asked once.
    const parts = [...new Set(q.split(/[,;\n]/).map(p => p.trim().toLowerCase()).filter(p => purposeQuery(p)))].slice(0, REUSE_FIND_PARTS_MAX);
    const best = new Map<ReuseItem, number>();
    const worth = (i: ReuseItem): number => (!inCatalogue(i) ? SHARED_FIRST
        : (coversPlaces(i) ? BY_PLACE : 1) * (country && i.country && i.country !== country && i.country !== 'eu' ? ELSEWHERE : 1));
    // An item's words are read once for every part.
    const texts = new Map(found.map(i => [i, prepareText({ name: `${i.title} ${i.id}`, lead: i.description, ...(inCatalogue(i) ? {} : { body: [i.maker, ...(i.folder?.names ?? [])].join(' ') }) })] as const));
    for (const part of parts) {
        const query = purposeQuery(part)!;
        const hits = rankByPurpose(found, query, i => texts.get(i)!);
        const least = query.words.length >= 4 ? 2 : 1;
        const share = Math.max(least, Math.ceil(Math.max(0, ...hits.map(h => h.met)) * SHARE_OF_BEST));
        for (const { item, score, met } of hits) if (met >= (!inCatalogue(item) ? least : coversPlaces(item) ? Math.max(1, share - 1) : share)) best.set(item, Math.max(best.get(item) ?? 0, score));
    }
    return [...best].filter(([, score]) => score > 0)
        .map(([item, score]) => ({ ...item, score: Math.round(score * worth(item) * 1000) / 1000 }))
        // Equal by the words: what can be brought in first, then the newest.
        .sort((a, b) => b.score - a.score || Number(!!b.importable) - Number(!!a.importable) || ((a.updated ?? '') < (b.updated ?? '') ? 1 : -1));
}

/** data.europa.eu holds copies of avoindata.suomi.fi's datasets, some of them twice: the original stays, or the first copy. */
function withoutCopies(items: ReuseItem[]): ReuseItem[] {
    const seen = new Set(items.filter(i => i.where === CATALOGUE_LABELS.avoindata).map(i => i.title.toLowerCase()));
    return items.filter(i => {
        if (i.where !== CATALOGUE_LABELS.europa || i.country !== 'fi') return true;
        const title = i.title.toLowerCase();
        return !seen.has(title) && !!seen.add(title);
    });
}

/** Search every place the caller asked for. */
export async function findMaterial(deps: ReuseDeps, caller: CallerContext, input: FindInput): Promise<FindAnswer> {
    const q = input.q?.trim() ? cut(input.q.trim(), REUSE_LIMITS.query) : undefined;
    const where = new Set(input.where?.length ? input.where : ['here', 'nodes', 'catalogues']);
    const query = purposeQuery(q);
    const places: Promise<Place>[] = [];
    if (where.has('here')) places.push(here(deps, caller, input).then(items => ({ where: deps.config.nodeId, items })));

    // The person and their own agents only, as aimeat_discover. A search that another server sent here asks no
    // further, and its answer says so without the names of the person's other servers.
    const fd = forwardingDeps(deps.config.nodeId);
    const sentHere = sentHereRefusal(caller);
    if (where.has('nodes') && sentHere) {
        places.push(Promise.resolve({ where: 'nodes', code: sentHere.code, message: `The other servers were not asked. ${sentHere.message}` }));
    } else if (where.has('nodes') && fd && !caller.visitor && (caller.kind === 'owner' || caller.kind === 'agent')) {
        const nodes = (await memberNodes(deps.storage, caller.ownerGhii)).filter(n => n !== deps.config.nodeId);
        const who = forwardCallerOf(caller);
        for (const node of nodes) places.push(onNode(fd, who, node, { ...input, ...(q ? { q } : {}) }));
    }
    // A catalogue has publishers and no accounts.
    if (where.has('catalogues') && query && !input.maker) {
        for (const name of cataloguesOf(deps.config)) {
            places.push(searchCatalogue(name, query.words, input.country).then(
                items => ({ where: CATALOGUE_LABELS[name], items }),
                (err: unknown) => {
                    logger.warn('reuse: an open data catalogue did not answer', { catalogue: name, error: String(err) });
                    return { where: CATALOGUE_LABELS[name], code: 'CATALOGUE_UNREACHABLE', message: `${CATALOGUE_LABELS[name]} did not answer in time.` };
                },
            ));
        }
    }

    const uses = input.uses ?? [];
    const maker = input.maker?.trim().toLowerCase();
    const allowed = (i: ReuseItem): boolean => (!maker || i.maker.toLowerCase() === maker) && !usesNotGiven(i.terms, uses).length && (!input.free || !i.price) && (!input.importable || !!i.importable);
    const done = await Promise.all(places);
    const found = withoutCopies(done.flatMap(p => ('items' in p ? p.items.filter(allowed) : [])));
    const ranked = query
        ? bestFirst(found, q!, input.country)
        : [...found].sort((a, b) => ((a.updated ?? '') < (b.updated ?? '') ? 1 : -1));
    const left = new Set(ranked.map(i => i.id));
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? REUSE_LIMITS.items)), REUSE_LIMITS.itemsMax);
    return {
        items: ranked.slice(0, limit), total: ranked.length,
        asked: done.flatMap(p => ('items' in p ? [{ where: p.where, found: p.items.filter(i => left.has(i.id)).length }] : [])),
        unreached: done.flatMap(p => ('items' in p ? [] : [p])),
        ...(ranked.length ? {} : { next: 'Nothing was found. Ask for it with action "want": makers see the request, and the person is told when somebody publishes it here. Or make it and offer it with action "share".' }),
    };
}
