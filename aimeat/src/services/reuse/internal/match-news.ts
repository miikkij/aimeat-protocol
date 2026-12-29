/**
 * @file src/services/reuse/internal/match-news.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What of new material meets what people asked for: the saved searches (../watches.ts) and the
 *   open requests (./notices.ts), all of them at once.
 *
 *   THE RULE: a text meets a line of words when a third of its telling ones are in it, and at least two
 *   when it has two. The material itself is asked first; then each new file of a folder, by its path
 *   together with the title, the description and the keywords of the folder.
 *
 *   THE WORK GROWS WITH THE TEXT, not with files times searches: a folder may bring a hundred thousand
 *   paths and a node may hold many searches of many alternatives. Every word of a path is looked up once
 *   among the asked words (text-match/asked-words.ts), and files with the same asked words are judged
 *   together. The event loop gets its turn after a counted amount of work, and one run goes at a time.
 * @structure MaterialText · News · Hit · markOf(what) · folderMaterial(row) · matchNews(asks, news)
 * @usage const hits = await matchNews(watches.map(w => w.q.split(/[,;\n]/)), news); // one per ask, null when not met
 * @version-history
 *   v1.0.0 — 2026-12-29 — Extracted from ../watches.ts (meets, metBy), where each file was matched with
 *     each part of each search by itself, and rewritten for large folders (security review, portion 90).
 */
import { createHash } from 'node:crypto';
import { localAccountName } from '../../../utils/gaii.js';
import { loopTurns, type LoopTurns } from '../../../utils/loop-turns.js';
import { serialByKey } from '../../../utils/serial-by-key.js';
import type { ReuseTerms } from '../../datapackage/reuse-terms.js';
import type { FolderRow } from '../../folder-share/lists.js';
import { AskedWords } from '../../text-match/asked-words.js';
import { prepareText, purposeQuery, wordsOf, type PreparedText } from '../../text-match/purpose-match.js';

export interface MaterialText { title: string; description: string; keywords: string[]; body: string }

export interface News {
    owner: string;
    material: string;
    text: MaterialText;
    terms: ReuseTerms;
    /** New files of a folder; a search the folder itself does not meet may be met by one of them. */
    fresh?: readonly string[];
    /** May this account have the material? */
    mayHave(owner: string): Promise<boolean>;
}

/** What met an ask: the material itself (`files` 0), or the first of the new files that do. */
export interface Hit { mark: string; title: string; files: number }

export const markOf = (what: string): string => createHash('sha256').update(what).digest('hex').slice(0, 12);

/** What a shared folder is called in the marks of what was told. */
export const folderMaterial = (row: Pick<FolderRow, 'ownerGhii' | 'card'>): string => `folder:${localAccountName(row.ownerGhii)}/${row.card.id}`;

/** Characters read, or their like in comparisons, before the event loop has its turn. */
const TURN = 64 * 1024;
/** Words of paths whose answer is kept, and the answers in them together. */
const KEPT = 200_000;
/** Characters of the groups of files that wait to be judged. */
const WAITING = 2 * 1024 * 1024;

/** One line of words of an ask, and how many of them a text has to have. */
interface Part { ask: number; needed: number; words: number[] }
/** Files with the same asked words in their paths. */
interface Group { ids: number[]; first: number; files: number }

/** For each ask what of the news meets one of its lines, or null. */
export function matchNews(asks: ReadonlyArray<readonly string[]>, news: News): Promise<Array<Hit | null>> {
    if (!asks.length) return Promise.resolve([]);
    return serialByKey('reuse match news', () => match(asks, news));
}

async function match(asks: ReadonlyArray<readonly string[]>, news: News): Promise<Array<Hit | null>> {
    const turn = loopTurns(TURN);
    const asked = new AskedWords();
    const parts: Part[] = [];
    for (const [ask, lines] of asks.entries()) {
        for (const line of lines) {
            const query = purposeQuery(line);
            if (query) {
                const n = query.words.length;
                parts.push({ ask, needed: Math.max(Math.min(2, n), Math.ceil(n * 0.3)), words: query.words.map(w => asked.add(w)) });
            }
            if (turn.due(line.length + 1)) await turn.take();
        }
    }
    const hits: Array<Hit | null> = asks.map(() => null);
    const whole = await idsIn(asked, prepareText(textOf(news.text)), turn);
    for (const p of parts) if (hits[p.ask] === null && count(p, whole) >= p.needed) hits[p.ask] = { mark: markOf(news.material), title: news.text.title, files: 0 };
    if (!news.fresh?.length) return hits;

    // A path stands in the place of the body, so the body's own words do not count with it.
    const around = news.text.body ? await idsIn(asked, prepareText(textOf({ ...news.text, body: '' })), turn) : whole;
    const open = parts.filter(p => hits[p.ask] === null);
    const met = await filesMeeting(news.fresh, open, asked, around, turn);
    for (const [ask, { first, files }] of met) {
        const file = news.fresh[first]!;
        hits[ask] = { mark: markOf(`${news.material}\n${file}`), title: `${news.text.title}: ${file}`, files };
    }
    return hits;
}

const textOf = (t: MaterialText) => ({ name: t.title, tags: t.keywords, lead: t.description, body: t.body });
const count = (p: Part, ids: ReadonlySet<number>): number => p.words.reduce((n, id) => n + (ids.has(id) ? 1 : 0), 0);

/** The asked words that a text meets. */
async function idsIn(asked: AskedWords, text: PreparedText, turn: LoopTurns): Promise<Set<number>> {
    const ids = new Set<number>();
    for (const { words } of text.fields) {
        for (const word of words) {
            const before = asked.work;
            for (const id of asked.like(word)) ids.add(id);
            if (turn.due(asked.work - before)) await turn.take();
        }
    }
    return ids;
}

/** For each ask that a path meets with the words `around` it, the first such file and how many there are. */
async function filesMeeting(
    fresh: readonly string[], open: Part[], asked: AskedWords, around: ReadonlySet<number>, turn: LoopTurns,
): Promise<Map<number, { first: number; files: number }>> {
    const met = new Map<number, { first: number; files: number }>();
    // Per asked word the lines it still counts in: a word that is around every file is counted already.
    const linesOf = new Map<number, number[]>();
    const missing = open.map((p, i) => {
        for (const id of p.words) {
            if (around.has(id)) continue;
            const at = linesOf.get(id);
            if (at) at.push(i); else linesOf.set(id, [i]);
        }
        return p.needed - count(p, around);
    });
    if (!linesOf.size) return met;

    let groups = new Map<string, Group>();
    let waiting = 0;
    const had = new Int32Array(open.length);
    const judge = async (): Promise<void> => {
        for (const g of groups.values()) {
            const touched: number[] = [];
            const asks = new Set<number>();
            let done = 1;
            for (const id of g.ids) {
                const lines = linesOf.get(id)!;
                done += lines.length;
                for (const i of lines) {
                    if (had[i]!++ === 0) touched.push(i);
                    if (had[i] === missing[i]) asks.add(open[i]!.ask);
                }
            }
            for (const i of touched) had[i] = 0;
            for (const ask of asks) {
                const m = met.get(ask);
                met.set(ask, { first: Math.min(m?.first ?? g.first, g.first), files: (m?.files ?? 0) + g.files });
            }
            if (turn.due(done * 4)) await turn.take();
        }
        groups = new Map();
        waiting = 0;
    };

    const known = new Map<string, number[]>();
    let kept = 0;
    for (const [i, path] of fresh.entries()) {
        const before = asked.work;
        const ids = new Set<number>();
        for (const word of wordsOf(path)) {
            let of = known.get(word);
            if (!of) {
                of = asked.like(word).filter(id => linesOf.has(id));
                if (kept > KEPT) { known.clear(); kept = 0; }
                known.set(word, of);
                kept += 1 + of.length;
            }
            for (const id of of) ids.add(id);
        }
        if (ids.size) {
            const sorted = [...ids].sort((a, b) => a - b);
            const key = sorted.join(' ');
            const g = groups.get(key);
            if (g) g.files++;
            else { groups.set(key, { ids: sorted, first: i, files: 1 }); waiting += key.length + 40; }
            if (waiting > WAITING) await judge();
        }
        if (turn.due(path.length + 1 + (asked.work - before) + ids.size * 8)) await turn.take();
    }
    await judge();
    return met;
}
