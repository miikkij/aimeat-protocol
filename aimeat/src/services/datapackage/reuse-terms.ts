/**
 * @file src/services/datapackage/reuse-terms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person may do with a piece of content, in five plain questions that are the same
 *   for every source: may I change it, publish it, use it commercially, sell it on, and train an AI
 *   with it; and must I credit the maker. The master directory states them on every dataset, a search
 *   filters on them, and a use receipt (services/reuse/) keeps them as they were on that day.
 *
 *   THREE ANSWERS, NOT TWO. 'yes' and 'no' are what the licence or the seller says. 'unstated' is
 *   nobody said, which is not a permission: content with no licence belongs to its maker, and a search
 *   for content that may be used commercially leaves it out.
 *
 *   WHERE THE ANSWERS COME FROM. A licence this file knows by its id, its address or its EU vocabulary
 *   IRI: the Creative Commons family, Open Data Commons and the German open data licences, which are
 *   what the Finnish and the European open data catalogues name. For content on sale, the seller's own
 *   usage terms answer first, because a buyer signs under those, and the licence answers the rest.
 *   A licence it does not know answers 'unstated' to all five and keeps its id and address.
 * @structure REUSE_USES · ReuseUse · ReuseTerms · readUses(csv or list) · termsOfLicence(id, url?) ·
 *   termsWithSale(terms, saleTerms) · usesNotGiven(terms, uses) · creditLine(...)
 * @usage
 *   const terms = termsOfLicence('CC-BY-NC-4.0');       // terms.uses.commercial === 'no'
 *   const missing = usesNotGiven(terms, ['commercial']);  // [{ use: 'commercial', answer: 'no' }]
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: the licence in the search result and as a filter).
 */
import { licenceFacts, licenceUrlOf } from './licences.js';

/** What somebody wants to do with content, in the order a person asks. */
export const REUSE_USES = ['modify', 'publish', 'commercial', 'resell', 'ai_training'] as const;
export type ReuseUse = typeof REUSE_USES[number];
export type ReuseAnswer = 'yes' | 'no' | 'unstated';

export interface ReuseTerms {
    /** The licence as this node names it, or as the source wrote it when it is not a known one; null for none. */
    licence: string | null;
    /** The text a person reads. */
    url?: string;
    name?: string;
    uses: Record<ReuseUse, ReuseAnswer>;
    /** Must the maker be credited. Null when nobody says. */
    attribution: boolean | null;
    /** A changed version is shared under the same licence. */
    share_alike?: true;
    /** The seller's own words. */
    note?: string;
}

/** The seller's usage terms, as every EXCHANGE source states them. */
export interface SaleUsageTerms {
    derivatives?: boolean; resale?: boolean; attribution?: boolean; note?: string;
    publish?: boolean; commercial?: boolean; ai_training?: boolean;
}

interface Family { modify: boolean; commercial: boolean; attribution: boolean; shareAlike?: true }

const CC: Record<string, Family> = {
    'by': { modify: true, commercial: true, attribution: true },
    'by-sa': { modify: true, commercial: true, attribution: true, shareAlike: true },
    'by-nc': { modify: true, commercial: false, attribution: true },
    'by-nd': { modify: false, commercial: true, attribution: true },
    'by-nc-sa': { modify: true, commercial: false, attribution: true, shareAlike: true },
    'by-nc-nd': { modify: false, commercial: false, attribution: true },
};
const NO_CONDITIONS: Family = { modify: true, commercial: true, attribution: false };

interface Known { id: string; url: string; name: string; family: Family }

const CC0: Known = { id: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', name: 'CC0 1.0 Universal', family: NO_CONDITIONS };
const cc = (kind: string, version: string): Known => ({
    id: `CC-${kind.toUpperCase()}-${version}`, url: `https://creativecommons.org/licenses/${kind}/${version}/`,
    name: `Creative Commons ${kind.toUpperCase()} ${version}`, family: CC[kind]!,
});

/** Licences named by one fixed word, in the spelling left after `plain`. */
const NAMED: Record<string, Known> = {
    'odc-by': { id: 'ODC-By-1.0', url: 'https://opendatacommons.org/licenses/by/1-0/', name: 'Open Data Commons Attribution License 1.0', family: CC['by']! },
    'odbl': { id: 'ODbL-1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/', name: 'Open Database License 1.0', family: CC['by-sa']! },
    'pddl': { id: 'PDDL-1.0', url: 'https://opendatacommons.org/licenses/pddl/1-0/', name: 'Open Data Commons Public Domain Dedication and License 1.0', family: NO_CONDITIONS },
    'dl-by-de': { id: 'DL-DE-BY-2.0', url: 'https://www.govdata.de/dl-de/by-2-0', name: 'Data licence Germany, attribution, version 2.0', family: CC['by']! },
    'dl-zero-de': { id: 'DL-DE-ZERO-2.0', url: 'https://www.govdata.de/dl-de/zero-2-0', name: 'Data licence Germany, zero, version 2.0', family: NO_CONDITIONS },
};

/** `CC_BYNC_4_0` (EU vocabulary), `cc-by-nc-4.0`, a deed address: one spelling, lower case with dashes. */
const plain = (s: string): string => s.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/_/g, '-').replace(/\s+/g, '-');

/** A licence this file knows, from its id, its address or its EU vocabulary IRI. */
function known(raw: string): Known | null {
    const s = plain(raw);
    if (/(^|[^a-z])(cc-?0|cc-zero)([^a-z]|$)|publicdomain\/zero/.test(s)) return CC0;
    // creativecommons.org/licenses/by-nc/4.0/deed.fi
    const deed = /creativecommons\.org\/licenses\/([a-z-]+)\/(\d\.\d)/.exec(s);
    if (deed && CC[deed[1]!]) return cc(deed[1]!, deed[2]!);
    // cc-by-nc-4.0, .../licence/CC_BYNC_4_0, dcat-ap.de/def/licenses/cc-by, .../cc-by/4.0
    const id = /(?:^|\/)cc-by((?:-?(?:nc|nd|sa))*)(?:[-/](\d)[.-](\d))?(?:[-/][a-z.]*)?\/?$/.exec(s);
    if (id) {
        const parts: string[] = id[1]!.match(/nc|nd|sa/g) ?? [];
        const kind = ['by', ...['nc', 'nd', 'sa'].filter(p => parts.includes(p))].join('-');
        if (CC[kind]) return cc(kind, id[2] ? `${id[2]}.${id[3]}` : '4.0');
    }
    if (/odbl|odc-bl(-|$)/.test(s)) return NAMED['odbl']!;
    if (/pddl/.test(s)) return NAMED['pddl']!;
    if (/odc-by|opendatacommons\.org\/licenses\/by/.test(s)) return NAMED['odc-by']!;
    if (/dl-(de-)?zero|dl-de\/zero/.test(s)) return NAMED['dl-zero-de']!;
    if (/dl-(de-)?by|dl-de\/by/.test(s)) return NAMED['dl-by-de']!;
    return null;
}

const allUnstated = (): Record<ReuseUse, ReuseAnswer> => ({ modify: 'unstated', publish: 'unstated', commercial: 'unstated', resell: 'unstated', ai_training: 'unstated' });
const yes = (b: boolean): ReuseAnswer => (b ? 'yes' : 'no');

/** What a licence allows, from its id or its address (`url` when the source gives both). */
export function termsOfLicence(id: string | null | undefined, url?: string | null): ReuseTerms {
    const said = id?.trim() || url?.trim() || '';
    const k = (id && known(id)) || (url && known(url)) || null;
    if (!k) {
        const facts = licenceFacts(said);
        const address = licenceUrlOf(said) ?? (url && /^https?:\/\/\S+$/.test(url) ? url : undefined);
        return {
            licence: said || null, ...(address ? { url: address } : {}), ...(facts ? { name: facts.names.en } : {}),
            uses: allUnstated(), attribution: null,
        };
    }
    const { modify, commercial, attribution, shareAlike } = k.family;
    return {
        licence: k.id, url: k.url, name: k.name,
        // Every licence here lets anybody pass the work on, and selling it on is a commercial use of it.
        // Training is given where the licence sets no limit on purpose or on changed versions. Under NC
        // or ND it depends on who trains and for what, which the licence does not say in one word.
        uses: {
            modify: yes(modify), publish: 'yes', commercial: yes(commercial), resell: yes(commercial),
            ai_training: commercial && modify ? 'yes' : 'unstated',
        },
        attribution, ...(shareAlike ? { share_alike: true as const } : {}),
    };
}

/** The terms of content on sale: the seller's usage terms answer first, then the licence. */
export function termsWithSale(terms: ReuseTerms, sale: SaleUsageTerms | null | undefined): ReuseTerms {
    if (!sale) return terms;
    const say = (v: boolean | undefined, from: ReuseAnswer): ReuseAnswer => (typeof v === 'boolean' ? yes(v) : from);
    return {
        ...terms,
        uses: {
            modify: say(sale.derivatives, terms.uses.modify), publish: say(sale.publish, terms.uses.publish),
            commercial: say(sale.commercial, terms.uses.commercial), resell: say(sale.resale, terms.uses.resell),
            ai_training: say(sale.ai_training, terms.uses.ai_training),
        },
        attribution: typeof sale.attribution === 'boolean' ? sale.attribution : terms.attribution,
        ...(sale.note ? { note: sale.note } : {}),
    };
}

/** The uses a caller names, as a list or a CSV; a word that is not one of the five is answered in `unknown`. */
export function readUses(v: unknown): { uses: ReuseUse[]; unknown: string[] } {
    const words = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(w => String(w).trim().toLowerCase()).filter(Boolean);
    const isUse = (w: string): w is ReuseUse => (REUSE_USES as readonly string[]).includes(w);
    return { uses: [...new Set(words.filter(isUse))], unknown: [...new Set(words.filter(w => !isUse(w)))] };
}

/** The refusal for a use word this node does not know. */
export const unknownUsesText = (words: readonly string[]): string =>
    `uses: ${words.join(', ')} is not a use. The uses are ${REUSE_USES.join(', ')}.`;

/** The named uses these terms do not give, each with what they answer. Empty when all are given. */
export function usesNotGiven(terms: ReuseTerms | null | undefined, uses: readonly ReuseUse[]): Array<{ use: ReuseUse; answer: ReuseAnswer }> {
    return uses.map(use => ({ use, answer: terms?.uses[use] ?? 'unstated' as ReuseAnswer })).filter(x => x.answer !== 'yes');
}

/** The line that credits the maker: the maker's own words when there are any, else title, maker, licence and address. */
export function creditLine(m: { title: string; maker: string; terms: ReuseTerms; address?: string; words?: string }): string {
    if (m.words?.trim()) return m.words.trim();
    return [`"${m.title}"`, m.maker, m.terms.licence ?? '', m.address ?? ''].filter(Boolean).join(', ');
}
