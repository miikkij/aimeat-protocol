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
 *   needsRecheck · pitfallTokens · sourcePaths · similarityTo · similarityScore · SIMILARITY_THRESHOLD · namesOneApp ·
 *   NodeNames · namesThisNode · aboutOneApp · platformDefectWish · APP_NOTES_POINTER · SHARED_NAMES_NO_APP ·
 *   WAY_OUT_KINDS · PitfallWayOut · readWayOut · WAY_OUT_ASK
 * @usage import { similarityScore, needsRecheck, PITFALL_CATEGORIES } from './kb-quality.js';
 * @version-history
 *   v1.3.1 — 2026-12-30 — sourcePaths reads a text in a time that grows with its length and finds the
 *     same paths; the score reads the first 8,000 characters of each text (security review portion 98).
 *   v1.3.0 — 2026-12-29 — The similarity score also reads the resolution and the evidence when both
 *     entries have them, and a file path both name adds 0.1; the old score is the floor, so no pair
 *     scores lower. In that deeper score a word also drops a final e, so "space" meets "spaces" and
 *     "schedule" meets "scheduled"; the title-and-symptom score is unchanged. aboutOneApp reads the evidence, and with NodeNames finds an account address of this
 *     node and an app of this node named in plain words. The way out of an entry (WAY_OUT_KINDS,
 *     readWayOut): the review of 2026-12-29 found 25 of 30 new entries still active five weeks on,
 *     because nothing said what would retire them.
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

/**
 * The words of the deeper score: pitfallTokens, and a final e dropped, because "spaces" loses its
 * "es" in stem() and "space" keeps its "e", so the two never met. Only the deeper score reads these:
 * the title-and-symptom score of every pair stays as it was, which the curated registry and every
 * earlier refusal were measured on.
 */
function deepTokens(text: string): Set<string> {
    const out = new Set<string>();
    for (const w of pitfallTokens(text)) out.add(w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w);
    return out;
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

/**
 * What the similarity score reads of an entry. `resolution` and `evidence` are read only when both
 * entries have one of them: a curated entry has neither, so its score against anything is the one it
 * had before 2026-12-29.
 */
type Comparable = { title?: string | null; symptom?: string | null; resolution?: string | null; evidence?: string | null };

/**
 * The characters of each text the score reads. A learned entry on the production node had about 1,300
 * characters in all on 2026-09-03; a text past this length is compared by its beginning.
 */
const COMPARED_CHARS = 8_000;
const compared = (text: string | null | undefined): string => (text ?? '').slice(0, COMPARED_CHARS);

const SOURCE_EXTENSION = /\.(?:ts|js|mjs|cjs|css|html|json|md|py|yaml|yml)\b/gi;

/**
 * The source files a text names (`services/app/x.ts:12` names `services/app/x.ts`), without the
 * repository's leading folders. The text is split into runs of path characters first, and each run is
 * read once from its slash to its last extension: one expression for the whole path tried every
 * letter of a long run as a start and read the rest of the run each time.
 */
export function sourcePaths(text: string): Set<string> {
    const out = new Set<string>();
    for (const piece of text.toLowerCase().split(/[^a-z0-9_./-]+/)) {
        for (const run of piece.split('//')) {
            const path = run.startsWith('/') ? run.slice(1) : run;
            const slash = path.indexOf('/');
            if (slash < 1) continue;
            let end = 0;
            for (const m of path.matchAll(SOURCE_EXTENSION)) {
                if (m.index > slash + 1 && path[m.index - 1] !== '/') end = m.index + m[0].length;
            }
            if (end > 0) out.add(path.slice(0, end).replace(/^(?:aimeat\/)?(?:src\/)?/, ''));
        }
    }
    return out;
}

/**
 * What a shared source path adds to the deeper score. Two entries that name the same file are about
 * the same code; on the 92 learned entries read on 2026-12-29 one pair named a shared file, and the
 * bonus turned its score into a question to the reporter, never a verdict.
 */
const SHARED_PATH_BONUS = 0.1;

const wordSets = (e: Comparable) => {
    const title = compared(e.title);
    const symptom = compared(e.symptom);
    const deep = `${compared(e.resolution)} ${compared(e.evidence)}`.trim();
    return {
        title: pitfallTokens(title),
        all: pitfallTokens(`${title} ${symptom}`),
        deepTitle: deep ? deepTokens(title) : null,
        deep: deep ? deepTokens(`${title} ${symptom} ${deep}`) : null,
        paths: deep ? sourcePaths(`${symptom} ${deep}`) : null,
    };
};

/**
 * The score of one entry against each it is given: a report is compared with every entry there is, so its own words are split once.
 * The score is the average of the title overlap and the title-and-symptom overlap. When both entries
 * carry a resolution or evidence, the same average over every text they have, plus SHARED_PATH_BONUS
 * when they name one source file, is also taken, and the higher of the two is the score: reading more
 * of an entry never makes a pair less alike. The same trap told in other words scored 0.17 to 0.31
 * against the 0.35 threshold in the review of 2026-12-29 (kb-report.ts asked nothing).
 */
export function similarityTo(a: Comparable): (b: Comparable) => number {
    const mine = wordSets(a);
    return (b) => {
        const theirs = wordSets(b);
        const titles = dice(mine.title, theirs.title);
        let score = (titles + dice(mine.all, theirs.all)) / 2;
        if (mine.deep && theirs.deep) {
            let shared = false;
            for (const p of mine.paths!) if (theirs.paths!.has(p)) { shared = true; break; }
            const deepScore = (dice(mine.deepTitle!, theirs.deepTitle!) + dice(mine.deep, theirs.deep)) / 2;
            score = Math.max(score, Math.min(1, deepScore + (shared ? SHARED_PATH_BONUS : 0)));
        }
        return Math.round(score * 1000) / 1000;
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

/**
 * What this node calls its own: its id, for an account address (`alice@<nodeId>`), and the apps
 * published on it, for an app named in plain words. kb-report.ts reads them when a report or a share
 * would make an entry public (nodeNamesFor); a listing passes none and reads the file names only.
 */
export interface NodeNames {
    nodeId: string;
    /** Each app's file name without `.html`, lower case (`budget-loop`). */
    appFiles: readonly string[];
    /** Each app's display name. */
    appNames: readonly string[];
}

/** Names the platform gives its own parts: a stem that starts with one is the platform's, not an app's. */
const PLATFORM_STEM = /^(?:aimeat|genre|shell|atelier|sdk|lib|app|test|demo|example|my)-/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when a text names an account of this node or an app published on it, in words a person
 * reads. Only what cannot be an ordinary word is matched, so the check refuses nothing by chance:
 * an address `name@<nodeId>`; an app's file name that holds a dash or a digit (`budget-loop`,
 * `lab2`), as a whole word, unless it starts like a platform part (PLATFORM_STEM); and a display
 * name written in capitals (`NOVA DESK`, `ORBITA`), case for case. A display name in ordinary case
 * ("Sales Pipeline") is not matched, because the same words are ordinary English.
 */
export function namesThisNode(text: string, names: NodeNames): boolean {
    if (names.nodeId && new RegExp(`[a-z0-9_.-]@${escapeRe(names.nodeId)}(?![a-z0-9-])`, 'i').test(text)) return true;
    const lower = text.toLowerCase();
    for (const stem of names.appFiles) {
        if (stem.length < 4 || !/[-0-9]/.test(stem) || PLATFORM_STEM.test(stem)) continue;
        let at = lower.indexOf(stem);
        while (at >= 0) {
            const before = at === 0 ? '' : lower[at - 1];
            const after = lower[at + stem.length] ?? '';
            if (!/[a-z0-9_-]/.test(before) && !/[a-z0-9_-]/.test(after)) return true;
            at = lower.indexOf(stem, at + 1);
        }
    }
    for (const name of names.appNames) {
        const n = name.trim();
        if (n.replace(/[^A-Z]/g, '').length < 4 || n !== n.toUpperCase()) continue;
        if (new RegExp(`(?<![A-Za-z0-9])${escapeRe(n)}(?![A-Za-z0-9])`).test(text)) return true;
    }
    return false;
}

/**
 * True when an entry is about one app: it says which one, or a text of it names an app's file. The
 * evidence is read too: three shared entries named an app's file only there (review of 2026-12-29).
 * With `names`, an account address of this node and an app of this node in plain words count as well.
 */
export function aboutOneApp(
    entry: { title?: unknown; symptom?: unknown; resolution?: unknown; evidence?: unknown; app_ref?: unknown },
    names?: NodeNames,
): boolean {
    if (typeof entry.app_ref === 'string' && entry.app_ref.trim() !== '') return true;
    // A path in this repository (aimeat/public/spa.html) is evidence about the platform, not an app.
    const evidence = typeof entry.evidence === 'string' ? entry.evidence.replace(REPO_PATH, ' ') : undefined;
    const text = [entry.title, entry.symptom, entry.resolution, evidence].filter(v => typeof v === 'string').join('\n');
    return namesOneApp(text) || (!!names && namesThisNode(text, names));
}

/** A path under one of this repository's top folders, with or without the leading `aimeat/`. */
const REPO_PATH = /(?<![a-z0-9_.-])(?:aimeat\/)?(?:src|public|docs|test|tools|scripts|skills|python)\/[a-z0-9_./-]+/gi;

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

/* ── The way out ─────────────────────────────────────────────────────────────────────────────
 * What will retire an entry, said when it is reported. Of the 30 learned entries reported after the
 * cleanup of 2026-11-22, 25 were still active on 2026-12-29: 28 SKILL rows and 6 CHECK rows of that
 * review were already covered by shipped text or a shipped answer, and nothing had said so. */

/**
 * fix or kit: a change to the platform or to the kit, `ref` the wish id; check: a check will carry the
 * entry, `ref` the finding id it carries; skill: a skill or a section says it, `ref` the skill and the
 * section; keep: no mechanism can prevent it, `ref` one sentence saying why.
 */
export const WAY_OUT_KINDS = ['fix', 'kit', 'check', 'skill', 'keep'] as const;
export type WayOutKind = (typeof WAY_OUT_KINDS)[number];

/** An entry's way out. `pending` is set when the way out is a fix or a kit with no wish yet, or not given at all. */
export interface PitfallWayOut {
    kind?: WayOutKind;
    ref?: string;
    pending?: true;
}

/** What the answer says to a report that names no way out. */
export const WAY_OUT_ASK = 'Name the way out of this entry, what will take it off the list: way_out { kind, ref } with kind fix or kit '
    + '(ref: the wish id), check (ref: the finding id the check carries), skill (ref: the skill and its section, for example '
    + 'node:aimeat-extension-builder#7) or keep (ref: one sentence on why no check, skill or fix can prevent it). '
    + 'The entry was stored with its way out pending.';

const WISH_ID = /^wish-[a-z0-9][a-z0-9-]*$/;
const FINDING_ID = /^[a-z0-9][a-z0-9_/-]*$/;

/**
 * The way out a caller sent, checked: absent is fine (the caller stores it pending and warns), a
 * wrong shape is refused with what each kind takes. A fix or a kit without its wish id is pending; a
 * check, a skill and a keep need their ref.
 */
export function readWayOut(raw: unknown): { ok: true; value?: PitfallWayOut } | { ok: false; message: string } {
    if (raw === undefined || raw === null) return { ok: true };
    const kinds = WAY_OUT_KINDS.join(', ');
    if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: `way_out is an object { kind, ref } with kind one of ${kinds}` };
    const { kind, ref } = raw as { kind?: unknown; ref?: unknown };
    if (typeof kind !== 'string' || !(WAY_OUT_KINDS as readonly string[]).includes(kind)) {
        return { ok: false, message: `way_out.kind is one of ${kinds}` };
    }
    if (ref !== undefined && (typeof ref !== 'string' || ref.length > 300)) return { ok: false, message: 'way_out.ref is a string of at most 300 characters' };
    const r = typeof ref === 'string' ? ref.trim() : '';
    const k = kind as WayOutKind;
    if (k === 'fix' || k === 'kit') {
        if (!r) return { ok: true, value: { kind: k, pending: true } };
        if (!WISH_ID.test(r)) return { ok: false, message: `way_out.ref of a ${k} is the wish id (wish-...), or leave it out while the wish is not written` };
        return { ok: true, value: { kind: k, ref: r } };
    }
    if (!r) {
        const what = { check: 'the finding id the check carries (its pitfall)', skill: 'the skill and its section', keep: 'one sentence on why nothing can prevent the trap' }[k];
        return { ok: false, message: `way_out.ref of a ${k} is ${what}` };
    }
    if (k === 'check' && !FINDING_ID.test(r)) return { ok: false, message: 'way_out.ref of a check is the finding id it carries: a curated id or category/slug' };
    if (k === 'keep' && r.length < 20) return { ok: false, message: 'way_out.ref of a keep is one sentence on why nothing can prevent the trap' };
    return { ok: true, value: { kind: k, ref: r } };
}
