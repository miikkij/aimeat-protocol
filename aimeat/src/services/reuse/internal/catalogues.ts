/**
 * @file src/services/reuse/internal/catalogues.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The open data catalogues a reuse search asks beside the AIMEAT nodes: avoindata.suomi.fi
 *   (the Finnish one, a CKAN) and data.europa.eu (the European one, which harvests the national ones).
 *
 *   WHAT LEAVES THIS NODE. The telling words of the query, the country asked for and nothing else: no account, no agent, no
 *   node name. The operator chooses the catalogues (`reuse.catalogues`; empty asks none), and a caller
 *   leaves them out of one search with `where`.
 *
 *   BOTH ARE ASKED FOR ANY OF THE WORDS. A query is a sentence in the person's language and in English,
 *   so a catalogue that wants every word finds nothing. What comes back is ranked here with the rest
 *   (services/text-match/purpose-match.ts), because data.europa.eu answers hundreds of thousands of loose
 *   matches for two common words.
 *
 *   A CATALOGUE'S ANSWER IS SOMEBODY ELSE'S TEXT. Each field is read by type, cut to length, and an
 *   address is kept only when it is http or https. The licence is read by reuse-terms.ts, and a dataset
 *   whose files name several licences gets the strictest answer of them.
 *
 *   Answers are kept ten minutes in memory, 50 MB of them at most; one that takes over three seconds is
 *   named as not reached.
 * @structure CATALOGUE_LABELS · cataloguesOf(config) · searchCatalogue(name, words, country) · coversPlaces(item) · readCatalogueItem(name, id) ·
 *   openCatalogueItem(deps, id) · tableFormat(file) · fileNamed(files, wanted)
 * @usage const items = await searchCatalogue('avoindata', ['weather', 'forecast']);
 * @version-history
 *   2026-12-30 — A description with many opening marks and no closing one is read once (security review portion 98).
 *   2026-12-29 — The kept answers are held to 50 MB together, and one too old to use goes when a new one is
 *     kept (security review portion 90).
 *   v1.2.0 — 2026-12-24 — openCatalogueItem, shared by take, import and look; a file's datastore address;
 *     the country of a dataset, Eurostat's tables by place, and its files with the names of their codes.
 *   v1.1.0 — 2026-12-24 — `importable`: whether a dataset has a file the node reads as a table.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse; the external catalogues in the search).
 */
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { REUSE_USES, termsOfLicence, type ReuseTerms } from '../../datapackage/reuse-terms.js';
import { namedTableAddress } from '../../dataproduct/eurostat.js';
import { CATALOGUES, cut, refuse, REUSE_LIMITS, type CatalogueName, type ItemId, type ReuseDeps, type ReuseItem, type ReuseResult } from '../contract.js';

export const CATALOGUE_LABELS: Record<CatalogueName, string> = { avoindata: 'avoindata.suomi.fi', europa: 'data.europa.eu' };

const SEARCH_MS = 3_000;
const READ_MS = 10_000;
const ROWS = 25;
const KEEP_MS = 10 * 60_000;
const KEEP_MOST = 500;
/** The most bytes all the kept answers hold together. A usual answer is a few hundred kilobytes. */
const KEEP_BYTES = 50 * 1024 * 1024;
/** The most bytes read of one answer: 25 datasets are a few hundred kilobytes. */
const MAX_BYTES = 6 * 1024 * 1024;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const web = (v: unknown): string => (/^https?:\/\/\S+$/.test(str(v)) && str(v).length <= 2000 ? str(v) : '');

/** The catalogues the operator lets this node ask. */
export function cataloguesOf(config: Pick<AimeatConfig, 'reuseCatalogues'>): CatalogueName[] {
    return CATALOGUES.filter(c => (config.reuseCatalogues ?? []).includes(c));
}

// process-local: a second process asks the catalogue once more for the same words.
// The bytes are kept and not the parsed value, whose size in memory nobody can tell.
const kept = new Map<string, { at: number; body: Buffer }>();
// process-local: it bounds the memory of this process, and each process counts its own.
let keptBytes = 0;
/** What a kept answer holds in memory: its whole block, which may be larger than the answer. */
const weight = (body: Buffer): number => body.buffer.byteLength;

/** Drop what is kept, for a test. */
export function forgetCatalogueAnswers(): void { kept.clear(); keptBytes = 0; }

/** How many answers are kept and their size together, for a test. */
export const catalogueAnswersHeld = (): { answers: number; bytes: number } => ({ answers: kept.size, bytes: keptBytes });

function drop(url: string): void {
    const answer = kept.get(url);
    if (answer && kept.delete(url)) keptBytes -= weight(answer.body);
}

/** Keep one answer. The ones too old to use go first, and then the oldest until all of them fit. */
function keep(url: string, body: Buffer): void {
    drop(url);
    const now = Date.now();
    const usableFrom = now - KEEP_MS;
    kept.set(url, { at: now, body });
    keptBytes += weight(body);
    // A Map keeps the order of the writes, so its first answer is the oldest.
    for (const [first, { at }] of kept) {
        if (at > usableFrom && kept.size <= KEEP_MOST && keptBytes <= KEEP_BYTES) break;
        drop(first);
    }
}

async function getJson(url: string, host: string, timeoutMs: number): Promise<Json | null> {
    const hit = kept.get(url);
    if (hit && Date.now() - hit.at < KEEP_MS) return parsed(hit.body);
    const res = await safeFetch(url, {
        allowHosts: [host], maxRedirects: 2, signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${host} answered ${res.status}`);
    const body = await readBodyCapped(res, MAX_BYTES);
    if (!body) throw new Error(`${host} answered with more than ${MAX_BYTES} bytes`);
    const value = parsed(body);
    keep(url, body);
    return value;
}

const parsed = (body: Buffer): Json => obj(JSON.parse(body.toString('utf8')));

/** One text of a value written per language: Finnish and English side by side, else the first there is. */
function words(v: unknown): string {
    // avoindata.suomi.fi answers an organisation's translated name as JSON text inside the JSON.
    if (typeof v === 'string' && v.trim().startsWith('{')) {
        try {
            return words(obj(JSON.parse(v)));
        } catch (err) {
            logger.debug('reuse: a catalogue name begins like JSON and is none, kept as it is', { error: String(err) });
            return v.trim();
        }
    }
    if (typeof v === 'string') return v.trim();
    const o = obj(v);
    const both = [str(o.fi), str(o.en)].filter(Boolean);
    if (both.length) return [...new Set(both)].join(' / ');
    return Object.values(o).map(str).find(Boolean) ?? '';
}

/** Several files, several licences: a use is given only when every one of them gives it. */
function strictest(all: ReuseTerms[]): ReuseTerms {
    const first = all[0] ?? termsOfLicence(null);
    if (all.every(t => t.licence === first.licence)) return first;
    const uses = { ...first.uses };
    for (const use of REUSE_USES) {
        const said = all.map(t => t.uses[use]);
        uses[use] = said.includes('no') ? 'no' : said.includes('unstated') ? 'unstated' : 'yes';
    }
    const names = [...new Set(all.map(t => t.licence ?? 'none'))];
    return {
        licence: cut(names.join(' + '), 200), uses,
        attribution: all.some(t => t.attribution) ? true : all.some(t => t.attribution === null) ? null : false,
        ...(all.some(t => t.share_alike) ? { share_alike: true as const } : {}),
        note: 'Its files have different licences. Read the licence of the file you use.',
    };
}

const day = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}/.test(str(v)) ? str(v) : null);
/** Text without its tags. After the last `>` no tag closes, so that part is not searched for one. */
const plainText = (s: string): string => {
    const tagged = s.lastIndexOf('>') + 1;
    return cut(`${s.slice(0, tagged).replace(/<[^>]+>/g, ' ')}${s.slice(tagged)}`.replace(/\s+/g, ' ').trim(), REUSE_LIMITS.description);
};

const CKAN = 'https://avoindata.suomi.fi/data/api/3/action/';
/** Which table reader a catalogue's file is for, by its stated format and its address; null when it is no table. */
export function tableFormat(f: { format: string; url?: string }): 'csv' | 'xlsx' | 'json' | null {
    const end = /\.(csv|tsv|xlsx|json|geojson)(?:\.gz)?(?:$|[?#])/i.exec(f.url ?? '')?.[1]?.toLowerCase();
    if (end) return end === 'xlsx' ? 'xlsx' : end.endsWith('json') ? 'json' : 'csv';
    const said = f.format.toUpperCase();
    return /^(CSV|TSV|TEXT\/CSV)\b/.test(said) ? 'csv' : /^(XLSX|EXCEL)\b/.test(said) ? 'xlsx' : /^(JSON|GEOJSON|APPLICATION\/JSON)$/.test(said) ? 'json' : null;
}

export interface CatalogueFile {
    title: string; format: string; url: string; licence: string | null;
    /** The address where the publisher's server answers this file's rows by a query (dataproduct/datastore.ts). */
    datastore?: string;
}

/** The file a caller names, by its address, its title, or its format when one file has it. */
export function fileNamed(files: CatalogueFile[], wanted: string): CatalogueFile | undefined {
    const w = wanted.trim().toLowerCase();
    const ofFormat = files.filter(f => f.format.toLowerCase() === w);
    return files.find(f => f.url.toLowerCase() === w) ?? files.find(f => f.title.toLowerCase() === w) ?? (ofFormat.length === 1 ? ofFormat[0] : undefined);
}

function fromCkan(raw: unknown): ReuseItem | null {
    const d = obj(raw);
    const name = str(d.name);
    if (!/^[A-Za-z0-9._~-]{1,200}$/.test(name)) return null;
    const files = list(d.resources).map(obj);
    return {
        country: 'fi', id: `avoindata:${name}`, title: cut(words(d.title_translated) || str(d.title) || name, 300),
        description: plainText(words(d.notes_translated) || str(d.notes)), kind: 'data', where: CATALOGUE_LABELS.avoindata,
        maker: cut(words(obj(d.organization).title_translated) || str(obj(d.organization).title) || CATALOGUE_LABELS.avoindata, 200),
        terms: termsOfLicence(cut(str(d.license_id), 200), web(d.license_url)), price: null, updated: day(d.metadata_modified),
        address: `https://avoindata.suomi.fi/data/fi/dataset/${encodeURIComponent(name)}`,
        formats: [...new Set(files.map(f => cut(str(f.format).toUpperCase(), 20)).filter(Boolean))].slice(0, 8),
        ...(files.some(f => web(f.url) && tableFormat({ format: str(f.format), url: str(f.url) })) ? { importable: 'probably' as const } : {}),
    };
}

const EUROPA = 'https://data.europa.eu/api/hub/search/';
const EUROPE = 'eu';
/** The country a dataset is about, as two letters; `eu` for the whole of Europe. */
const countryOf = (v: unknown): string | null => { const id = str(obj(v).id).toLowerCase(); return id === 'europe' ? EUROPE : /^[a-z]{2}$/.test(id) ? id : null; };
function fromEuropa(raw: unknown): ReuseItem | null {
    const d = obj(raw);
    const id = str(d.id);
    if (!/^[A-Za-z0-9._~%-]{1,400}$/.test(id)) return null;
    const files = list(d.distributions).map(obj);
    const terms = files.map(f => { const l = obj(f.license); return termsOfLicence(cut(str(l.id) || str(l.label), 200), web(l.resource) || web(l.la_url)); });
    const title = words(d.title);
    const about = words(d.description);
    const maker = str(obj(d.publisher).name) || words(obj(d.catalog).title) || CATALOGUE_LABELS.europa;
    return {
        ...(countryOf(d.country) ? { country: countryOf(d.country)! } : {}),
        id: `europa:${id}`, title: cut(title || id, 300), description: about === title ? '' : plainText(about), kind: 'data',
        where: CATALOGUE_LABELS.europa, maker: cut(maker, 200), terms: strictest(terms), price: null, updated: day(d.modified),
        address: `https://data.europa.eu/data/datasets/${encodeURIComponent(id)}`,
        formats: [...new Set(files.map(f => cut((str(obj(f.format).label) || str(obj(f.format).id)).toUpperCase(), 20)).filter(Boolean))].slice(0, 8),
        ...(files.some(f => tableFormat({ format: str(obj(f.format).label) || str(obj(f.format).id) })) ? { importable: 'probably' as const } : {}),
    };
}

/** What Eurostat calls its tables by place: they hold the figures of a city without naming it, so its name finds none of them. */
const BY_PLACE = 'cities kaupungit';
const BY_PLACE_ROWS = 50;
const PLACE_TABLE = /\bcit(?:y|ies)\b|\bNUTS [23]\b|\bmetropolitan\b/i;

/** Whether the item is a table over Europe's cities or regions. */
export const coversPlaces = (i: ReuseItem): boolean => i.country === EUROPE && PLACE_TABLE.test(i.title);

/**
 * The datasets one catalogue finds for any of the words. Throws when it does not answer in time.
 *
 * data.europa.eu answers 25 of up to hundreds of thousands, in translations a machine made, so its first
 * answers rarely hold the asker's own country. It is asked two or three times at once: for everything,
 * for Eurostat's tables by city and region, and for the datasets of `country` when one is named.
 */
export async function searchCatalogue(name: CatalogueName, query: readonly string[], country?: string): Promise<ReuseItem[]> {
    const q = encodeURIComponent(query.join(' '));
    if (name === 'avoindata') {
        const out = await getJson(`${CKAN}package_search?q=${q}&mm=1&rows=${ROWS}`, 'avoindata.suomi.fi', SEARCH_MS);
        return list(obj(out?.result).results).map(fromCkan).filter((x): x is ReuseItem => !!x);
    }
    const ask = async (words: string, facets?: Record<string, string[]>, rows = ROWS): Promise<ReuseItem[]> => {
        const out = await getJson(`${EUROPA}search?q=${words}&filter=dataset&limit=${rows}${facets ? `&facets=${encodeURIComponent(JSON.stringify(facets))}` : ''}&includes=id,title,description,country,distributions.license,distributions.format,publisher,modified,catalog.title,catalog.id`, 'data.europa.eu', SEARCH_MS);
        return list(obj(out?.result).results).map(fromEuropa).filter((x): x is ReuseItem => !!x);
    };
    const [all, ...more] = await Promise.allSettled([
        ask(q), ask(`${q}${encodeURIComponent(` ${BY_PLACE}`)}`, { catalog: ['estat'] }, BY_PLACE_ROWS),
        ...(country ? [ask(q, { country: [country] })] : []),
    ]);
    if (all.status === 'rejected') throw all.reason;
    const found = [...all.value, ...more.flatMap(p => (p.status === 'fulfilled' ? p.value : []))];
    return [...new Map(found.map(i => [i.id, i])).values()];
}

/**
 * One dataset read from its catalogue, with the addresses of its files. The terms a receipt keeps come
 * from here, never from what the caller says the search answered.
 */
export async function readCatalogueItem(name: CatalogueName, id: string): Promise<{ item: ReuseItem; files: CatalogueFile[] } | null> {
    const raw = name === 'avoindata'
        ? obj((await getJson(`${CKAN}package_show?id=${encodeURIComponent(id)}`, 'avoindata.suomi.fi', READ_MS))?.result)
        : obj((await getJson(`${EUROPA}datasets/${encodeURIComponent(id)}`, 'data.europa.eu', READ_MS))?.result);
    const item = name === 'avoindata' ? fromCkan(raw) : fromEuropa(raw);
    if (!item) return null;
    const files = list(name === 'avoindata' ? raw.resources : raw.distributions).map(obj).map(f => ({
        title: cut(words(f.name_translated) || str(f.name) || words(f.title), 200),
        format: cut((str(f.format) || str(obj(f.format).label) || str(obj(f.format).id)).toUpperCase(), 20),
        url: web(f.url) || list(f.download_url).map(web).find(Boolean) || list(f.access_url).map(web).find(Boolean) || '',
        licence: name === 'europa' ? termsOfLicence(str(obj(f.license).id), web(obj(f.license).resource)).licence : item.terms.licence,
        ...(name === 'avoindata' && f.datastore_active === true && /^[A-Za-z0-9-]{1,100}$/.test(str(f.id)) ? { datastore: `${CKAN}datastore_search?resource_id=${str(f.id)}` } : {}),
    })).filter(f => f.url).slice(0, 30);
    return { item, files: withNames(files) };
}

/** Eurostat's CSV with the names of its codes, in place of its CSV and TSV without them: the same table in a form that is read and filtered. */
function withNames(files: CatalogueFile[]): CatalogueFile[] {
    const seen = new Set<string>();
    return files.flatMap(f => {
        const url = namedTableAddress(f.url);
        if (!url) return [f];
        if (seen.has(url)) return [];
        seen.add(url);
        return [{ ...f, format: 'CSV', url, datastore: url }];
    });
}

/** The same for a caller: refused when the operator has turned the catalogue off, when it does not answer, and when it has no such dataset. */
export async function openCatalogueItem(deps: ReuseDeps, id: ItemId & { kind: 'catalogue' }): Promise<ReuseResult<{ item: ReuseItem; files: CatalogueFile[] }>> {
    const label = CATALOGUE_LABELS[id.catalogue];
    if (!cataloguesOf(deps.config).includes(id.catalogue)) return refuse(403, 'CATALOGUE_OFF', `The operator of this server does not let it ask ${label}.`);
    try {
        const read = await readCatalogueItem(id.catalogue, id.id);
        return read ? { ok: true, data: read } : refuse(404, 'NOT_FOUND', `${label} has no dataset "${id.id}".`);
    } catch (err) {
        logger.warn('reuse: a catalogue item could not be read', { catalogue: id.catalogue, error: String(err) });
        return refuse(502, 'CATALOGUE_UNREACHABLE', `${label} did not answer. Try again in a moment.`);
    }
}
