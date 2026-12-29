/**
 * @file src/services/app/internal/data-model-use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an app's page uses its data model: which component call shows or asks which
 *   field, in which of its places, and which other code lines read a field by name.
 *
 *   HOW IT READS THE CODE. One pass over each inline script pairs the brackets and marks strings,
 *   comments and regular expressions, so a bracket or a field name inside a comment counts for
 *   nothing. A component call belongs to a kind when its `from`, `items` or `rows` option names the
 *   kind's collection (`model.loan`, or a variable it was put in, in any script of the page). It is a reading of names and not of
 *   program flow. The form and the record view a list opens ('edit', 'add', 'open') show the kind's
 *   fields too, so each counts as a component on the list's line. A field reached
 *   through a computed name is not found, and the report says lines, never "all places".
 *
 *   EVERY COST IS BOUNDED, because the page is bytes a stranger uploaded: the pass is linear, a
 *   pattern has bounded repeats, a name is looked up without going through its assignments
 *   (names-in-blocks.ts), the lines that read a field are found in one pass for all fields, and the
 *   calls counted, their length and the text read for their sources have ceilings. What a ceiling
 *   leaves out is in `unread`, and the report says it (data-model-report.ts).
 * @structure scanScript(code) · modelUse(html, model) → ModelUse · lineCounter(html)
 * @usage const use = modelUse(html, model);
 *        use.components[0]; // { component: 'records', line: 812, kind: 'loan', places: { title: ['thing'] } }
 * @version-history
 *   v1.6.0 — 2026-12-29 — A page of any content is read in time that grows with its length alone, and what a
 *     ceiling leaves out is named (security review portion 90, E-1).
 *   v1.5.0 — 2026-12-28 — modelApp() shows every kind with all its fields, except a page set to false, and the
 *     `model` it gives to a page's own drawing is the model.
 *   v1.4.0 — 2026-12-26 — A list of fields may name a field inside another ('cash.date'), and the workspace of a
 *     record is a name every kind with a place has.
 *   v1.3.1 — 2026-12-25 — A constant this reading cannot follow is not counted to a kind another variable
 *     of the same name stands for.
 *   v1.3.0 — 2026-12-25 — `origin` and `bulk` are switches of a component and name no field.
 *     A list of sources counts the ones that are a bare name (`from: [model.spot, model.trip]`).
 *   v1.2.0 — 2026-12-25 — The places of the components that count, group, filter and draw (`by`, `sum`,
 *     `x`, a list of tiles or sources with a `from` each), a collection's view, and the fields that a
 *     named condition and a declared step read, where a component names one. Two variables of one name
 *     in two functions are two variables.
 *   v1.1.0 — 2026-12-25 — In a form's list of fields, what `when` names and what a function there reads.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { scriptElements } from '../../../utils/html-blocks.js';
import type { AppModel, ModelField, ModelKind } from '../../app-model/data-model.js';
import { NamesInBlocks } from './names-in-blocks.js';

export interface ComponentUse {
    component: string;
    line: number;
    kind: string;
    /** Place → the fields it reads. The place `*` is a component left to show the kind's own fields. */
    places: Record<string, string[]>;
    /** Names a place asks for that the kind does not have. */
    unknown: { place: string; field: string }[];
    /** Set while the page is read: this is `model.<kind>.form([…])`, not a form drawn at this line. */
    stated?: boolean;
}

export interface ModelUse {
    components: ComponentUse[];
    /** The lines of the app's own code that read `.field`, outside the component calls above. */
    readsOf: (field: string) => { line: number; code: string }[];
    /** What the ceilings left out: the line from which no more calls were counted, and the lines of calls too long to read. */
    unread: { from: number | null; long: number[] };
}

const MAX_CALLS = 400;
const MAX_CALL_CHARS = 20_000;
/** The text read for the sources of all calls together. Calls inside calls share their text, so it can pass the page's length. */
const MAX_SOURCE_CHARS = 20_000_000;
/** The scripts in which modelApp() is counted, each for every kind of the model. */
const MAX_WHOLE = 40;
const MAX_LONG = 20;
const MAX_LINES = 200;
/** The options that carry a kind's records into a component. */
const SOURCE_OPTIONS = ['from', 'items', 'rows'];
/** Options of a bound call that never read a field. */
const NOT_PLACES = new Set(['from', 'items', 'rows', 'with', 'target', 'label', 'look', 'variant', 'layout', 'feel', 'id', 'data', 'submitLabel', 'submitId', 'empty', 'today', 'undoMs', 'origin', 'bulk']);
/** Options that name fields outright, one or a list of them, so a wrong name there is a mistake. */
const FIELD_OPTIONS = new Set(['by', 'split', 'sum', 'avg', 'least', 'most', 'over', 'x', 'y', 'between', 'links', 'field']);
/** Options that name a field or a named condition, or hold an object of fields and values. */
const NAMED_OPTIONS = new Set(['where', 'show', 'tone', 'conditions', 'sort', 'search', 'of', 'mark']);
/** Options that hold one more object, or a list of them, each read like the call itself. */
const NESTED_OPTIONS = new Set(['tiles', 'series', 'detail', 'progress']);
/** Components that show named places or figures and not the whole record when no `fields` are given. */
const NOT_WHOLE = new Set(['statRow', 'chart', 'statusBand', 'callout', 'filters', 'meter', 'badge', 'queue', 'notices', 'actionBar', 'related']);
/** Components that draw the title, and by a choice, when nothing else is said. */
const BY_TITLE = new Set(['kanban', 'schedule', 'map', 'graph', 'steps', 'checklist']);

/** The line number of an index, from the positions of the line breaks. */
export function lineCounter(text: string): (index: number) => number {
    const breaks: number[] = [];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) breaks.push(i);
    return (index) => {
        let lo = 0;
        let hi = breaks.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (breaks[mid]! < index) lo = mid + 1; else hi = mid;
        }
        return lo + 1;
    };
}

/** The end of a quoted text or a regular expression that starts at `at`. */
function endOfQuoted(code: string, at: number, quote: string): number {
    let inClass = false;
    for (let i = at + 1; i < code.length; i++) {
        const ch = code[i];
        if (ch === '\\') { i++; continue; }
        if (ch === '\n' && quote !== '`') return i;
        if (quote === '/' && ch === '[') inClass = true;
        else if (quote === '/' && ch === ']') inClass = false;
        else if (ch === quote && !inClass) return i;
    }
    return code.length;
}

/**
 * The code with every comment, string body and regular expression blanked, the same length as the
 * code, and each bracket's partner. A template's `${…}` stays code.
 */
export function scanScript(code: string): { bare: string; closeOf: Map<number, number> } {
    const out = code.split('');
    const closeOf = new Map<number, number>();
    const stack: { ch: string; at: number }[] = [];
    const blank = (from: number, to: number) => { for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n') out[i] = ' '; };
    let last = '';
    /** The rest of a template literal from `at`, up to its end or its next `${`. */
    const template = (at: number): number => {
        for (let i = at; i < code.length; i++) {
            if (code[i] === '\\') { i++; continue; }
            if (code[i] === '`') { blank(at, i); return i; }
            if (code[i] === '$' && code[i + 1] === '{') { blank(at, i); stack.push({ ch: '`', at: i + 1 }); return i + 1; }
        }
        blank(at, code.length);
        return code.length;
    };
    for (let i = 0; i < code.length; i++) {
        const ch = code[i]!;
        if (ch === '/' && code[i + 1] === '/') { const nl = code.indexOf('\n', i); const end = nl === -1 ? code.length : nl; blank(i, end); i = end - 1; continue; }
        if (ch === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); const end = e === -1 ? code.length : e + 2; blank(i, end); i = end - 1; continue; }
        if (ch === '"' || ch === "'") { const end = endOfQuoted(code, i, ch); blank(i + 1, end); i = end; last = ch; continue; }
        if (ch === '`') { i = template(i + 1); last = '`'; continue; }
        // A slash starts a regular expression where a value may start, and divides elsewhere.
        if (ch === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last))) { const end = endOfQuoted(code, i, '/'); blank(i, end + 1); i = end; last = '/'; continue; }
        if (ch === '(' || ch === '[' || ch === '{') stack.push({ ch, at: i });
        else if (ch === ')' || ch === ']' || ch === '}') {
            const open = stack.pop();
            if (open) closeOf.set(open.at, i);
            if (open?.ch === '`') { i = template(i + 1); last = '`'; continue; }
        }
        if (ch > ' ') last = ch;
    }
    return { bare: out.join(''), closeOf };
}

/** The comma-separated parts between two brackets, each as its first and last index. */
function partsAt(bare: string, closeOf: Map<number, number>, open: number, close: number): [number, number][] {
    const out: [number, number][] = [];
    let start = open + 1;
    for (let i = open + 1; i < close; i++) {
        const partner = closeOf.get(i);
        if (partner !== undefined) { i = Math.min(partner, close); continue; }
        if (bare[i] === ',') { out.push([start, i]); start = i + 1; }
    }
    out.push([start, close]);
    return out;
}

/** The top-level `name: value` options of the object literal between `open` and `close`. */
function optionsAt(bare: string, closeOf: Map<number, number>, open: number, close: number): { name: string; from: number; to: number }[] {
    return partsAt(bare, closeOf, open, close).flatMap(([start, end]) => {
        const m = /^\s{0,400}([\w$]{1,60})\s{0,40}(:|\(|$)/.exec(bare.slice(start, Math.min(end, start + 520)));
        return m ? [{ name: m[1]!, from: m[2] === ':' ? start + m[0].length : start, to: end }] : [];
    });
}

/** The end of the block each position stands in; the text's end for one outside every block. */
function blockEnds(bare: string, positions: number[]): Map<number, number> {
    const out = new Map<number, number>();
    const stack: number[][] = [[]];
    let next = 0;
    const sorted = [...positions].sort((a, b) => a - b);
    for (let i = 0; i < bare.length; i++) {
        while (next < sorted.length && sorted[next]! <= i) stack.at(-1)!.push(sorted[next++]!);
        if (bare[i] === '{') stack.push([]);
        else if (bare[i] === '}' && stack.length > 1) for (const at of stack.pop()!) out.set(at, i);
    }
    for (const at of [...stack.flat(), ...sorted.slice(next)]) out.set(at, bare.length);
    return out;
}

/**
 * The names that stand for a kind's collection in the page's scripts: `model.loan`, and variables made
 * of it. `at` is where the name is used: the variable of the nearest block round it is meant.
 */
function aliasesOf(bare: string, model: AppModel): (expr: string, at: number) => string | null {
    const kinds = new Set(Object.keys(model.kinds));
    const models = new Set<string>();
    // Every place a value is given to a name, with the end of its block.
    const ends = blockEnds(bare, [...bare.matchAll(/(?<![\w$.])[\w$]{1,60}\s{0,8}=(?!=)|\{[^{}]{1,600}\}\s{0,8}=(?!=)/g)].map((m) => m.index));
    const names = new NamesInBlocks((at) => ends.get(at));
    for (const m of bare.matchAll(/(?<![\w$])([\w$]{1,60})\s{0,8}=\s{0,8}(?:await\s{1,8})?[\w$.]{0,60}\.data\.model\(/g)) models.add(m[1]!);
    // `const { loan } = window.model = AIMEAT.data.model()` gives the kinds too.
    for (const m of bare.matchAll(/\{([^{}]{1,600})\}\s{0,8}=\s{0,8}(?:[\w$.]{1,60}\s{0,8}=\s{0,8}(?!=)){0,2}(?:await\s{1,8})?([\w$.]{1,60})/g)) {
        if (!models.has(m[2]!) && !m[2]!.endsWith('.data.model')) continue;
        for (const part of m[1]!.split(',')) {
            const [kind, name] = part.split(':').map((s) => s.trim());
            if (kind && kinds.has(kind)) names.set(name || kind, kind, m.index);
        }
    }
    // modelApp() makes the model itself and hands it on as `model` (ctx.model.loan, made.model.loan).
    if (/\.modelApp\(/.test(bare)) models.add('model');
    // `var mine = AIMEAT.data.model(); model = mine;`: a variable given the model is the model too.
    const copies = [...bare.matchAll(/(?<![\w$.])([\w$]{1,60})\s{0,8}=\s{0,8}([\w$]{1,60})\s{0,8}(?=[;,\n)}]|$)/g)];
    for (let pass = 0; pass < 3; pass++) for (const m of copies) if (models.has(m[2]!)) models.add(m[1]!);
    const direct = (expr: string): string | null => {
        for (const m of expr.matchAll(/(?<![\w$])([\w$]{1,60})(?:\.kinds)?\.([\w$]{1,60})/g)) if (models.has(m[1]!) && kinds.has(m[2]!)) return m[2]!;
        const call = /\.data\.model\(/.exec(expr);
        const after = call ? /\)\.([\w$]{1,60})/.exec(expr.slice(call.index)) : null;
        return after && kinds.has(after[1]!) ? after[1]! : null;
    };
    for (const m of bare.matchAll(/(?<![\w$.])([\w$]{1,60})\s{0,8}=\s{0,8}([^;,\n]{1,160})/g)) {
        // A view of a collection (model.loan.view()) holds the same kind.
        const viewed = /^([\w$.]{1,120})\.view\(\s{0,8}\)/.exec(m[2]!);
        const under = viewed ? direct(viewed[1]!) ?? names.get(viewed[1]!, m.index) : null;
        if (under) { names.set(m[1]!, under, m.index); continue; }
        const kind = models.has(m[1]!) ? null : direct(m[2]!);
        // `model.loan` itself is the collection; `model.loan.items()`, `find(model.loan, id)` and the like are not.
        if (/[&|?+]/.test(m[2]!) || (m[2]!.includes('(') && !m[2]!.includes('.data.model('))) continue;
        if (kind && /\.[\w$]{1,60}\s{0,8}$/.test(m[2]!) && m[2]!.trimEnd().endsWith(`.${kind}`)) names.set(m[1]!, kind, m.index);
    }
    // A constant made of something this reading cannot follow is a variable of its own: its uses are not
    // counted to another kind whose variable has the same name elsewhere on the page.
    for (const m of bare.matchAll(/(?<![\w$.])(?:const\s{1,8}|,\s{0,8})([\w$]{1,60})\s{0,8}=(?!=)\s{0,8}[\w$]{1,60}(?:\.[\w$]{1,60}){0,3}\[/g)) {
        const at = m.index + m[0].indexOf(m[1]!);
        if (!names.has(m[1]!, at)) names.set(m[1]!, '', at);
    }
    // So does what filters({ from: model.loan, … }) answers, whose `.view` the other components take.
    for (const m of bare.matchAll(/(?<![\w$.])([\w$]{1,60})\s{0,8}=\s{0,8}[\w$.]{0,60}\.filters\(\s{0,40}\{/g)) {
        const from = /(?<![\w$])from\s{0,8}:\s{0,8}([\w$.]{1,120})/.exec(bare.slice(m.index + m[0].length, m.index + m[0].length + 600));
        const kind = from ? direct(from[1]!) ?? names.get(from[1]!, m.index) : null;
        if (kind) names.set(m[1]!, kind, m.index);
    }
    return (expr, at) => {
        const own = direct(expr);
        if (own) return own;
        for (const m of expr.matchAll(/(?<![\w$.])([\w$]{1,60})/g)) { const kind = names.get(m[1]!, at); if (kind) return kind; }
        return null;
    };
}

/**
 * The fields one part of a call reads: `.name` of a record, and in a `place` (a part whose value names
 * fields) the quoted names too. Elsewhere a quoted word is an id or a text that only looks like one.
 */
function fieldsRead(code: string, bare: string, known: Record<string, unknown>, place: boolean): { known: string[]; plain: string | null } {
    const out = new Set<string>();
    const quoted = place ? /()(['"])([\w$.]{1,80})\2/g : /(?<![\w$])(from)\s{0,8}:\s{0,8}(['"])([\w$.]{1,80})\2/g;
    for (const m of code.matchAll(quoted)) { const name = m[3]!.split('.')[0]!; if (Object.hasOwn(known, name)) out.add(name); }
    for (const m of bare.matchAll(/\.([\w$]{1,60})(?![\w$(])/g)) if (Object.hasOwn(known, m[1]!)) out.add(m[1]!);
    // A place that is one quoted name, or `from: '<name>'`, says a field outright, so a wrong one is an error.
    const plain = /^\s{0,40}(['"])([\w$]{1,60})\1\s{0,40}$/.exec(code) ?? /(?:^|[{,\s])from\s{0,8}:\s{0,8}(['"])([\w$]{1,60})\1/.exec(code);
    return { known: [...out], plain: plain ? plain[2]! : null };
}

/** How the page uses the model. Runs only for a page that declares one. */
export function modelUse(html: string, model: AppModel): ModelUse {
    const lineOf = lineCounter(html);
    const components: ComponentUse[] = [];
    const rest: { code: string; bare: string; at: number }[] = [];
    let calls = 0;
    const scripts = scriptElements(html)
        .filter((s) => !/\bsrc\s*=/i.test(s.attrs) && !/\btype\s*=\s*["']application\//i.test(s.attrs) && s.body.trim())
        .map((s) => ({ s, ...scanScript(s.body) }));
    // The scripts of a page share their variables, so the model made in one is the model in them all.
    const kindOf = aliasesOf(scripts.map((x) => x.bare).join('\n'), model);
    const unread: ModelUse['unread'] = { from: null, long: [] };
    let sourceChars = MAX_SOURCE_CHARS;
    let wholes = 0;
    let before = 0;
    for (const { s, bare, closeOf } of scripts) {
        const first = before;
        before += bare.length + 1;
        const base = html.indexOf(s.body, s.start + 7 + s.attrs.length);
        /** No more is counted from this place of the script on. The first line said is the earliest one. */
        const stopAt = (at: number) => { const line = lineOf(base + at); if (unread.from === null || line < unread.from) unread.from = line; };
        const kindIn = (expr: string, at: number) => {
            if (expr.length > sourceChars) { stopAt(at); return null; }
            sourceChars -= expr.length;
            return kindOf(expr, first + at);
        };
        const page: Script = { code: s.body, bare, closeOf, model, kindIn, line: (i) => lineOf(base + i) };
        const taken: [number, number][] = [];
        for (const m of bare.matchAll(/\.([a-zA-Z][\w$]{0,40})\(\s{0,40}\{/g)) {
            if (calls >= MAX_CALLS || sourceChars <= 0) { stopAt(m.index); break; }
            const open = m.index + m[0].length - 1;
            const close = closeOf.get(open);
            if (close === undefined) continue;
            if (close - open > MAX_CALL_CHARS) {
                if (unread.long.length < MAX_LONG && hasSource(page, open, close, SOURCE_OPTIONS)) unread.long.push(lineOf(base + m.index));
                continue;
            }
            const found = usesOf(page, m[1]!, m.index, open, close, 0);
            if (!found.length) continue;
            if (found.length > MAX_CALLS - calls) { stopAt(m.index); found.length = MAX_CALLS - calls; }
            calls += found.length;
            taken.push([open, close]);
            components.push(...found);
        }
        // The whole app from the model: every kind has its page, its form and its opened record.
        const whole = /\.modelApp\(/.exec(bare);
        if (whole && wholes >= MAX_WHOLE) stopAt(whole.index);
        else if (whole) {
            wholes++;
            const end = closeOf.get(whole.index + whole[0].length - 1) ?? bare.length;
            const said = bare.slice(whole.index, Math.min(end, whole.index + MAX_CALL_CHARS));
            for (const [kind, k] of Object.entries(model.kinds)) {
                if (new RegExp(`(?<![\\w$.])${kind}\\s{0,8}:\\s{0,8}false\\b`).test(said)) continue;
                components.push({ component: 'modelApp', line: lineOf(base + whole.index), kind, places: { '*': Object.keys(k.fields) }, unknown: [] });
            }
        }
        // What every form of a kind asks: model.loan.form(['item', { name: 'start', to: 'due' }]).
        for (const m of bare.matchAll(/(?<![\w$.])([\w$.]{1,120})\.form\(\s{0,40}\[/g)) {
            if (calls >= MAX_CALLS || sourceChars <= 0) { stopAt(m.index); break; }
            const open = m.index + m[0].length - 1;
            const close = closeOf.get(open);
            const kind = close !== undefined ? kindIn(m[1]!, m.index) : null;
            if (!kind) continue;
            if (close! - open > MAX_CALL_CHARS) {
                if (unread.long.length < MAX_LONG) unread.long.push(lineOf(base + m.index));
                continue;
            }
            calls++;
            components.push({ component: 'form', stated: true, line: lineOf(base + m.index), kind, ...listed(s.body, bare, closeOf, open, close!, model.kinds[kind]!.fields) });
        }
        // The same two called by the app: editRecord(loans, rec), openRecord(loans, rec).
        for (const m of bare.matchAll(/\.(editRecord|openRecord)\(\s{0,40}([\w$.]{1,120})/g)) {
            if (calls >= MAX_CALLS || sourceChars <= 0) { stopAt(m.index); break; }
            const kind = kindIn(m[2]!, m.index);
            if (!kind) continue;
            calls++;
            components.push(shownWhole(m[1] as OpenedView, model, kind, lineOf(base + m.index)));
        }
        // The component calls are blanked in one pass; a call inside another is already covered.
        const parts: string[] = [];
        let done = 0;
        for (const [a, b] of taken) {
            if (a < done) continue;
            parts.push(bare.slice(done, a), bare.slice(a, b).replace(/[^\n]/g, ' '));
            done = b;
        }
        rest.push({ code: s.body, bare: parts.join('') + bare.slice(done), at: base });
    }
    // A form a list opens asks what `model.<kind>.form([…])` says, where the page says it.
    const asked = new Map(components.filter((c) => c.component === 'form' && c.stated).map((c) => [c.kind, c.places.fields ?? []]));
    for (const c of components) {
        if (c.component === 'editRecord' && asked.has(c.kind)) c.places = { '*': asked.get(c.kind)! };
        // A kind that lives in a place says on each record which workspace it is in, and declares no field for it.
        if (model.kinds[c.kind]!.place) c.unknown = c.unknown.filter((u) => u.field !== 'workspace');
        delete c.stated;
    }
    return { components, readsOf: readsIn(rest, lineOf), unread };
}

/** One script while it is read, with what its names stand for. */
interface Script {
    code: string;
    bare: string;
    closeOf: Map<number, number>;
    model: AppModel;
    kindIn: (expr: string, at: number) => string | null;
    line: (index: number) => number;
}

/** The objects a value holds: itself, or each object of its list. Null when it is something else. */
function objectsAt(p: Script, from: number, to: number): [number, number][] | null {
    let at = from;
    while (at < to && /\s/.test(p.bare[at]!)) at++;
    const end = p.closeOf.get(at);
    if (end === undefined) return null;
    if (p.bare[at] === '{') return [[at, end]];
    if (p.bare[at] !== '[') return null;
    return partsAt(p.bare, p.closeOf, at, end).flatMap(([a, b]) => objectsAt(p, a, b)?.slice(0, 1) ?? []);
}

/**
 * The uses one component call makes. A call has one source, or a list of sources with their own
 * fields (`queue({ from: [{ from: model.task, … }, …] })`), and a tile, a series or a record's own list
 * may name another kind than the call: each is a use of its own, on its own line.
 */
function usesOf(p: Script, component: string, at: number, open: number, close: number, depth: number): ComponentUse[] {
    const opts = optionsAt(p.bare, p.closeOf, open, close);
    const line = p.line(at);
    const source = opts.find((o) => SOURCE_OPTIONS.includes(o.name));
    const listed = !!source && depth === 0 && /^\s{0,400}\[/.test(p.bare.slice(source.from, Math.min(source.to, source.from + 410)));
    const inner = (list: [number, number][] | null | undefined, name: string): ComponentUse[] =>
        (list ?? []).flatMap(([a, b]) => (hasSource(p, a, b) ? usesOf(p, name, a, a, b, depth + 1) : []));
    if (source && listed) {
        const several = [...inner(objectsAt(p, source.from, source.to), component), ...namedAt(p, component, line, source.from, source.to)];
        if (several.length) return several;
    }
    const kind = source ? p.kindIn(p.bare.slice(source.from, source.to), source.from) : null;
    const nested = depth > 1 ? [] : opts.flatMap((o) => (NESTED_OPTIONS.has(o.name) || o.name === 'related'
        ? inner(objectsAt(p, o.from, o.to), o.name === 'related' ? 'related' : component) : []));
    if (!kind) return nested;
    return [
        { component, line, kind, ...placesOf(p, component, opts, kind) },
        ...openedBy(p.code, opts, p.model, kind, line), ...nested,
    ];
}

/** The sources of a list that are a collection's bare name: `from: [model.spot, model.trip]`. */
function namedAt(p: Script, component: string, line: number, from: number, to: number): ComponentUse[] {
    const at = from + /^\s*/.exec(p.bare.slice(from, Math.min(to, from + 410)))![0].length;
    const end = p.closeOf.get(at);
    if (end === undefined) return [];
    return partsAt(p.bare, p.closeOf, at, end).flatMap(([a, b]) => {
        const kind = /^\s{0,400}[{[]/.test(p.bare.slice(a, Math.min(b, a + 410))) ? null : p.kindIn(p.bare.slice(a, b), a);
        return kind ? [{ component, line, kind, ...placesOf(p, component, [], kind) }] : [];
    });
}

const hasSource = (p: Script, open: number, close: number, names: readonly string[] = ['from']): boolean => {
    const from = optionsAt(p.bare, p.closeOf, open, close).find((o) => names.includes(o.name));
    return !!from && !!p.kindIn(p.bare.slice(from.from, from.to), from.from);
};

/**
 * The fields behind a name that is a condition ('late', '!late'), with the condition itself as `?late`,
 * so that a change of it says what it reaches. Null when the kind has no such condition.
 */
function conditionFields(kind: ModelKind, name: string): string[] | null {
    const id = name.replace(/^!/, '');
    const c = kind.conditions && Object.hasOwn(kind.conditions, id) ? kind.conditions[id] : undefined;
    return c ? [`?${id}`, ...Object.keys(c.when)] : null;
}

/** The fields the declared steps of a kind read and set. */
function moveFields(kind: ModelKind): string[] {
    return Object.entries(kind.fields).flatMap(([name, f]) => (f.moves?.length ? [name, ...f.moves.flatMap((m) => [
        ...(m.ask ?? []), ...(m.set ?? []), ...(typeof m.when === 'string' ? conditionFields(kind, m.when) ?? [] : Object.keys(m.when ?? {})),
    ])] : []));
}

type OpenedView = 'editRecord' | 'openRecord';

/** A view of one record with every field of its kind; the form leaves out what only the app's code sets. */
function shownWhole(component: OpenedView, model: AppModel, kind: string, line: number): ComponentUse {
    const all = Object.entries(model.kinds[kind]!.fields).filter(([, f]) => component === 'openRecord' || !f.readonly).map(([name]) => name);
    return { component, line, kind, places: { '*': all }, unknown: [] };
}

/** The form and the record view that a list's own options open. */
function openedBy(code: string, opts: { name: string; from: number; to: number }[], model: AppModel, kind: string, line: number): ComponentUse[] {
    const text = (name: string): string => { const o = opts.find((x) => x.name === name); return o ? code.slice(o.from, o.to) : ''; };
    const says = (word: string): boolean => new RegExp(`(['"])${word}\\1`).test(`${text('actions')} ${text('onPick')}`);
    const add = text('add').trim();
    return [
        ...(says('edit') || (add && add !== 'false') ? [shownWhole('editRecord', model, kind, line)] : []),
        ...(says('open') ? [shownWhole('openRecord', model, kind, line)] : []),
    ];
}

/** The field of the kind a name begins with: 'cash.date' is in "cash". Null when the kind, or the object, has no such field. */
function rootOf(known: Record<string, ModelField>, name: string): string | null {
    const [root, ...inner] = name.split('.');
    let f = Object.hasOwn(known, root!) ? known[root!] : undefined;
    for (const step of inner) f = f?.type === 'object' && f.fields && Object.hasOwn(f.fields, step) ? f.fields[step] : undefined;
    return f ? root! : null;
}

/**
 * What a list of a form's fields names: a bare name is a field of the kind, an object names one with
 * `name`, the second date of a choice of days with `to` and the fields it depends on with `when`; a
 * function in it reads the kind's fields too. An object whose `name` the kind does not
 * have may be a control of the app's own, so only its `to` can be wrong.
 */
function listed(code: string, bare: string, closeOf: Map<number, number>, open: number, close: number, known: Record<string, ModelField>, place = 'fields'): Pick<ComponentUse, 'places' | 'unknown'> {
    const names = new Set<string>();
    const unknown: { place: string; field: string }[] = [];
    for (const [a, b] of partsAt(bare, closeOf, open, close)) {
        const part = code.slice(a, b);
        const own = /^\s{0,400}\{/.test(bare.slice(a, Math.min(b, a + 410)));
        const said = (word: string) => new RegExp(`(?<![\\w$])${word}\\s{0,8}:\\s{0,8}(['"])([\\w$.]{1,120})\\1`).exec(part)?.[2];
        const name = own ? said('name') ?? said('field') : /^\s{0,400}(['"])([\w$.]{1,120})\1\s{0,40}$/.exec(part)?.[2];
        const to = own ? said('to') : undefined;
        for (const n of [name, to]) { const root = n ? rootOf(known, n) : null; if (root) names.add(root); }
        if (own) {
            for (const m of bare.slice(a, b).matchAll(/\.([\w$]{1,60})(?![\w$(])/g)) if (Object.hasOwn(known, m[1]!)) names.add(m[1]!);
            const when = /(?<![\w$])when\s{0,8}:\s{0,40}\{/.exec(bare.slice(a, b));
            const at = when ? a + when.index + when[0].length - 1 : -1;
            const end = closeOf.get(at);
            // A name the kind does not have may be a control the form alone asks, so it is not a problem.
            if (end !== undefined) for (const o of optionsAt(bare, closeOf, at, end)) if (Object.hasOwn(known, o.name)) names.add(o.name);
        }
        const wrong = own ? to ?? said('field') : name;
        if (wrong && wrong !== 'id' && !rootOf(known, wrong)) unknown.push({ place, field: wrong });
    }
    return { places: names.size ? { [place]: [...names] } : {}, unknown };
}

function placesOf(p: Script, component: string, opts: { name: string; from: number; to: number }[], name: string, part = false): Pick<ComponentUse, 'places' | 'unknown'> {
    const { code, bare, closeOf } = p;
    const kind = p.model.kinds[name]!;
    const known = kind.fields;
    const places: Record<string, string[]> = {};
    const unknown: { place: string; field: string }[] = [];
    const put = (place: string, names: string[]) => { if (names.length) places[place] = [...new Set([...(places[place] ?? []), ...names])]; };
    const read = (place: string, from: number, to: number, strict: boolean, names = true) => {
        const got = fieldsRead(code.slice(from, to), bare.slice(from, to), known, names);
        put(place, got.known);
        if (names) for (const m of code.slice(from, to).matchAll(/(['"])!?([\w$]{1,60})\1/g)) put(place, conditionFields(kind, m[2]!) ?? []);
        if (strict && got.plain && got.plain !== 'id' && !Object.hasOwn(known, got.plain) && !conditionFields(kind, got.plain)) unknown.push({ place, field: got.plain });
    };
    /** An option that names fields or conditions: 'due', '-due', ['late', 'state'], { state: 'out' }, { by: '-due' } or a function. */
    const named = (place: string, from: number, to: number) => {
        read(place, from, to, false);
        for (const m of code.slice(from, to).matchAll(/(['"])-([\w$]{1,60})\1/g)) if (Object.hasOwn(known, m[2]!)) put(place, [m[2]!]);
        for (const [a, b] of objectsAt(p, from, to) ?? []) put(place, optionsAt(bare, closeOf, a, b).map((o) => o.name).filter((n) => Object.hasOwn(known, n)));
    };
    const list = (place: string, open: number, end: number) => {
        const got = listed(code, bare, closeOf, open, end, known, place);
        put(place, got.places[place] ?? []);
        unknown.push(...got.unknown);
    };
    const fields = opts.find((o) => o.name === 'fields');
    for (const o of opts) {
        if (NOT_PLACES.has(o.name)) continue;
        if (o !== fields) {
            if (FIELD_OPTIONS.has(o.name)) { read(o.name, o.from, o.to, true); continue; }
            if (NAMED_OPTIONS.has(o.name)) {
                named(o.name, o.from, o.to);
                if (o.name === 'conditions') for (const m of code.slice(o.from, o.to).matchAll(/(['"])([\w$]{1,60})\1/g)) if (!conditionFields(kind, m[2]!)) unknown.push({ place: o.name, field: m[2]! });
                continue;
            }
            if (NESTED_OPTIONS.has(o.name) && !part) {
                for (const [a, b] of objectsAt(p, o.from, o.to) ?? []) {
                    if (hasSource(p, a, b)) continue;
                    const got = placesOf(p, component, optionsAt(bare, closeOf, a, b), name, true);
                    put(o.name, Object.values(got.places).flat());
                    unknown.push(...got.unknown.map((u) => ({ place: o.name, field: u.field })));
                }
                continue;
            }
            // Another kind's list of a record; it is a use of its own.
            if (o.name === 'related') continue;
            read(o.name, o.from, o.to, false, false);
            if (/^(actions|bulk)$/.test(o.name) && /(['"])moves\1/.test(code.slice(o.from, o.to))) put(o.name, moveFields(kind));
            // The form an action opens first, and the one `add` opens, name fields of the kind too.
            if (o.name === 'actions' || o.name === 'add' || o.name === 'bulk') {
                for (const m of bare.slice(o.from, o.to).matchAll(/(?<![\w$])fields\s{0,8}:\s{0,40}\[/g)) {
                    const open = o.from + m.index + m[0].length - 1;
                    const end = closeOf.get(open);
                    if (end !== undefined) list(o.name, open, end);
                }
            }
            continue;
        }
        let at = o.from;
        while (at < o.to && /\s/.test(bare[at]!)) at++;
        const end = closeOf.get(at);
        if (bare[at] === '{' && end !== undefined) {
            for (const p of optionsAt(bare, closeOf, at, end)) read(p.name, p.from, p.to, p.name !== 'more');
        } else if (bare[at] === '[' && end !== undefined) {
            list('fields', at, end);
        } else read('fields', o.from, o.to, false);
    }
    if (fields || part || NOT_WHOLE.has(component)) return { places, unknown };
    if (!BY_TITLE.has(component)) { places['*'] = Object.keys(known); return { places, unknown }; }
    put('title', [kind.title]);
    const choice = Object.keys(known).find((f) => known[f]!.type === (component === 'checklist' ? 'yesno' : 'choice'));
    if (choice && /^(kanban|steps|checklist)$/.test(component) && !places.by && !places.field) put('by', [choice]);
    return { places, unknown };
}

/**
 * The lines that read a field, the first MAX_LINES of each. A changed model asks this for every changed
 * field, so the code is read once for all names, at the first question, and each line is cut out once.
 */
function readsIn(rest: { code: string; bare: string; at: number }[], lineOf: (i: number) => number): ModelUse['readsOf'] {
    let byName: Map<string, { line: number; code: string }[]> | null = null;
    const read = (): Map<string, { line: number; code: string }[]> => {
        const out = new Map<string, { line: number; code: string }[]>();
        for (const s of rest) {
            let end = -1;
            let here = { line: 0, code: '' };
            for (const m of s.bare.matchAll(/\.([\w$]+)/g)) {
                if (m.index > end) {
                    const from = s.code.lastIndexOf('\n', m.index) + 1;
                    const to = s.code.indexOf('\n', m.index);
                    end = to === -1 ? s.code.length : to;
                    here = { line: lineOf(s.at + m.index), code: s.code.slice(from, end).trim().slice(0, 140) };
                }
                const lines = out.get(m[1]!);
                if (!lines) out.set(m[1]!, [here]);
                else if (lines.at(-1)!.line !== here.line && lines.length < MAX_LINES) lines.push(here);
            }
        }
        return out;
    };
    return (field) => (byName ??= read()).get(field) ?? [];
}
