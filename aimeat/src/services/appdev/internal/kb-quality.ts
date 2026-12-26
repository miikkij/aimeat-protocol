/**
 * @file src/services/appdev/internal/kb-quality.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules that keep the learned AppDev knowledge base from only growing: the fixed
 *   category list, the similarity score a new report is compared with, the staleness window, the
 *   check that a shared entry names no app, and the wish text a platform defect report hands back.
 *   Pure functions, no storage: services/appdev/kb.ts (the report) and services/appdev/overview.ts
 *   (the research list) call them.
 *
 *   WHY. An analysis of the production knowledge base on 2026-11-21 (195 active entries) found ten
 *   near-duplicate pairs and at least seven re-reports of entries already marked outdated, because a
 *   report was matched to an existing entry only by its exact {category, slug}; 31 free-text
 *   categories beside nine fixed areas; entries no one had re-checked for months still listed first;
 *   and 32 entries about one app in a list every builder reads.
 * @structure PITFALL_CATEGORIES · isPitfallCategory · nearestPitfallCategory · STALE_MINOR_WINDOW · STAMPS_BEGAN ·
 *   needsRecheck · pitfallTokens · similarityTo · similarityScore · SIMILARITY_THRESHOLD · namesOneApp ·
 *   aboutOneApp · platformDefectWish · APP_NOTES_POINTER · SHARED_NAMES_NO_APP
 * @usage import { similarityScore, needsRecheck, PITFALL_CATEGORIES } from './kb-quality.js';
 * @version-history
 *   v1.2.0 — 2026-12-26 — namesOneApp finds the page first and reads the owner's name back from it, in
 *     a time that grows with the text (40,000 characters took half a second); the answer is the same.
 *     nearestPitfallCategory reads an alias by its own name only: the category `constructor` answered
 *     500. similarityTo splits a report's words once for every entry it is compared with. aboutOneApp
 *     and SHARED_NAMES_NO_APP: the rule and the reason of the report, for the share setting too
 *     (security review portion 84).
 *   v1.1.0 — 2026-11-21 — nearestPitfallCategory: a category outside the fixed list files under the
 *     nearest fixed one instead of being refused, so a report from an earlier client still lands.
 *   v1.0.0 — 2026-11-21 — initial: fixed categories, similarity score, staleness window, app-name
 *     check and the platform-defect wish text.
 */

/**
 * The categories a learned entry is filed under. The nine curated areas (data/appdev-pitfall-types.ts
 * AppdevPitfallScope) and the four free-text categories the learned entries used most on 2026-11-21
 * (data 13, ui 8, atelier 8; games stands for the three-world, phaser, rendering and games entries).
 * A topic word that is not one of these goes to `tags`.
 */
export const PITFALL_CATEGORIES = [
    'app', 'publish', 'auth', 'data', 'ext', 'cortex', 'ai', 'ui', 'mobile', 'atelier', 'realtime', 'iam', 'games',
] as const;
export type PitfallCategory = (typeof PITFALL_CATEGORIES)[number];

export function isPitfallCategory(value: string): value is PitfallCategory {
    return (PITFALL_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Words reporters used as a category that name one of the fixed ones. Read after the fixed names, so
 * a word here never shadows a category of the same spelling.
 */
const CATEGORY_ALIASES: Readonly<Record<string, PitfallCategory>> = {
    build: 'app', building: 'app', general: 'app', sdk: 'app', lib: 'app', library: 'app', libraries: 'app',
    deploy: 'publish', publishing: 'publish', release: 'publish', lint: 'publish', serve: 'publish', serving: 'publish',
    login: 'auth', signin: 'auth', oauth: 'auth', session: 'auth', sso: 'auth', scope: 'auth', scopes: 'auth',
    memory: 'data', storage: 'data', records: 'data', rows: 'data', workspace: 'data', datamap: 'data',
    extension: 'ext', extensions: 'ext', wasm: 'ext', manifest: 'ext',
    llm: 'ai', model: 'ai', models: 'ai', prompt: 'ai',
    css: 'ui', layout: 'ui', design: 'ui', theme: 'ui', i18n: 'ui', a11y: 'ui', accessibility: 'ui',
    phone: 'mobile', ios: 'mobile', android: 'mobile', pwa: 'mobile',
    sse: 'realtime', live: 'realtime', websocket: 'realtime', events: 'realtime',
    game: 'games', phaser: 'games', three: 'games', 'three-world': 'games', webgl: 'games', rendering: 'games', canvas: 'games',
};

/**
 * The fixed category a reported word files under: the word itself when it is one; else the first of
 * its dash-separated parts that is one or names one (`ui-layout` → ui, `phaser-physics` → games);
 * else `app`, the category for anything about building an app. An earlier client sent free-text
 * categories, and its reports keep working: the caller stores the word in tags and warns.
 */
export function nearestPitfallCategory(word: string): PitfallCategory {
    for (const part of [word, ...word.split('-')]) {
        if (isPitfallCategory(part)) return part;
        // Own names only: `constructor` is a property of every object and no alias.
        if (Object.hasOwn(CATEGORY_ALIASES, part)) return CATEGORY_ALIASES[part];
    }
    return 'app';
}

/**
 * How many minor versions an entry may trail the node's own version before the research list leaves
 * it out as "needs re-check". 2: an entry checked on 4.1 is still listed on 4.3 and not on 4.4.
 */
export const STALE_MINOR_WINDOW = 2;

/**
 * The day the verification stamp began (kb.ts v1.3.0). An entry without a stamp that was created
 * before it has never been checked against the platform; one created after it was written as a raw
 * memory record, which says nothing either way, so it is kept.
 */
export const STAMPS_BEGAN = '2026-09-13';

function majorMinor(version: string | null | undefined): [number, number] | null {
    const m = /^(\d+)\.(\d+)/.exec(String(version ?? '').trim());
    return m ? [Number(m[1]), Number(m[2])] : null;
}

/** True when an entry is too old to list in the research overview without a re-check. */
export function needsRecheck(
    entry: { verified_version?: string | null; created?: string | null; updated?: string | null },
    nodeVersion: string,
): boolean {
    const node = majorMinor(nodeVersion);
    const seen = majorMinor(entry.verified_version);
    if (!seen) {
        const since = String(entry.created ?? entry.updated ?? '');
        return since !== '' && since < STAMPS_BEGAN;
    }
    if (!node) return false;
    if (seen[0] !== node[0]) return seen[0] < node[0];
    return node[1] - seen[1] > STALE_MINOR_WINDOW;
}

/* ── Similarity ──────────────────────────────────────────────────────────────────────────────
 * A token-overlap score, no model call: the Dice coefficient of the word sets of the titles, and
 * of the titles and symptoms together, averaged. Words that every entry here uses (app, page,
 * node, aimeat) and English function words carry no signal and are left out; a light suffix strip
 * lets "publishes", "published" and "publish" meet. */

const STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'then', 'than', 'are', 'was',
    'were', 'not', 'but', 'its', 'your', 'you', 'has', 'have', 'had', 'can', 'cannot', 'does', 'did',
    'one', 'all', 'any', 'only', 'also', 'own', 'they', 'them', 'their', 'there', 'which', 'what', 'why',
    'how', 'after', 'before', 'without', 'instead', 'still', 'just', 'more', 'most', 'other', 'same',
    'each', 'every', 'never', 'always', 'should', 'must', 'will', 'would', 'could', 'been', 'being',
    'over', 'under', 'out', 'off', 'about', 'again', 'once', 'here', 'where', 'while', 'because', 'both',
    'either', 'nothing', 'something', 'thing', 'things', 'way', 'gets', 'get', 'set', 'sets', 'use',
    'uses', 'used', 'using', 'make', 'makes', 'made', 'app', 'apps', 'aimeat', 'node', 'page', 'pages',
    'builder', 'build', 'built', 'works', 'work', 'shows', 'show', 'does', 'doesn', 'isn', 'don',
]);

function stem(word: string): string {
    if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
    if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
    if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    return word;
}

/** The comparable words of a text: lower case, letters and digits, three characters or more. */
export function pitfallTokens(text: string | null | undefined): Set<string> {
    const out = new Set<string>();
    for (const raw of String(text ?? '').toLowerCase().split(/[^a-z0-9äöå]+/)) {
        if (raw.length < 3 || STOPWORDS.has(raw)) continue;
        const w = stem(raw);
        if (w.length >= 3 && !STOPWORDS.has(w)) out.add(w);
    }
    return out;
}

function dice(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let shared = 0;
    for (const w of a) if (b.has(w)) shared++;
    return (2 * shared) / (a.size + b.size);
}

/** What the similarity score reads of an entry. */
type Comparable = { title?: string | null; symptom?: string | null };

const wordSets = (e: Comparable) => ({ title: pitfallTokens(e.title), all: pitfallTokens(`${e.title ?? ''} ${e.symptom ?? ''}`) });

/** The score of one entry against each it is given: a report is compared with every entry there is, so its own words are split once. */
export function similarityTo(a: Comparable): (b: Comparable) => number {
    const mine = wordSets(a);
    return (b) => {
        const theirs = wordSets(b);
        return Math.round(((dice(mine.title, theirs.title) + dice(mine.all, theirs.all)) / 2) * 1000) / 1000;
    };
}

/** 0..1: how close two entries are, read from their titles and symptoms. */
export function similarityScore(a: Comparable, b: Comparable): number {
    return similarityTo(a)(b);
}

/**
 * At or above this score a report is close enough to an existing entry that it is refused until the
 * reporter says which it is: `supersedes` the existing one, or `confirm_new`. Set from real pairs of
 * the production knowledge base (test/unit/appdev-kb-similarity.test.ts holds them): two reports of
 * the same Atelier dialog trap score 0.39; the closest two distinct curated entries score up to 0.40
 * and the next 0.37, so a refusal is a question to the reporter, never a verdict. Below 0.35 the
 * score stops separating: an older suite's report that only resembles a curated entry scores 0.34.
 */
export const SIMILARITY_THRESHOLD = 0.35;

/**
 * A file name of one app in the text (owner/file.html), which a shared entry does not carry. The page
 * is found first and the owner's name is then read back from its slash: one expression for both,
 * `\b[a-z0-9][a-z0-9_-]*\/…`, tried every letter of a long hyphenated run as a start and read the
 * rest of the run each time. The answer is that expression's.
 */
export function namesOneApp(text: string): boolean {
    for (const page of text.matchAll(/\/[a-z0-9][a-z0-9_.-]*\.html\b/gi)) {
        for (let i = page.index - 1; i >= 0 && /[a-z0-9_-]/i.test(text[i]); i--) {
            // A name starts at a letter or digit that no word character stands before.
            if (/[a-z0-9]/i.test(text[i]) && (i === 0 || !/\w/.test(text[i - 1]))) return true;
        }
    }
    return false;
}

const APP_NOTES_PLACE = 'A lesson about one app belongs in that app\'s own document in App Development Notes '
    + '(the developer\'s document space with one document per app, in the organism where app development is recorded), '
    + 'not in the shared knowledge base.';

/** Where a lesson about one app goes, said as an instruction because the place is a document space, not a key. */
export const APP_NOTES_POINTER = `${APP_NOTES_PLACE} This entry was kept private to your owner scope.`;

/** Why an entry about one app is not shared: said by the report and by the share setting alike. */
export const SHARED_NAMES_NO_APP = 'A shared entry names no app: leave out app_ref and the app\'s file name, and write the trap as it bites any app, or keep it private (share false). '
    + APP_NOTES_PLACE;

/** True when an entry is about one app: it says which one, or a text of it names an app's file. */
export function aboutOneApp(entry: { title?: unknown; symptom?: unknown; resolution?: unknown; app_ref?: unknown }): boolean {
    return (typeof entry.app_ref === 'string' && entry.app_ref.trim() !== '')
        || namesOneApp(`${entry.title}\n${entry.symptom}\n${entry.resolution}`);
}

/** The ready text of a wish for a platform defect, which the reporter hands to the platform owner. */
export function platformDefectWish(input: {
    title: string; symptom: string; resolution: string; evidence?: string; seen_version?: string; key: string;
}): string {
    return [
        `Platform defect: ${input.title}`,
        '',
        `What a builder sees: ${input.symptom}`,
        `Workaround today: ${input.resolution}`,
        ...(input.evidence ? [`Evidence: ${input.evidence}`] : []),
        ...(input.seen_version ? [`Seen on node version: ${input.seen_version}`] : []),
        `Knowledge base entry: ${input.key}`,
        '',
        'Wanted: the platform prevents this (a check, a default or a refusal with its reason), so the entry can be retired.',
    ].join('\n');
}
