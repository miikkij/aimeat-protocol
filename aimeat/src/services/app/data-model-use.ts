/**
 * @file src/services/app/data-model-use.ts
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
 *   pattern has bounded repeats, and the number of calls read and their length have ceilings.
 * @structure scanScript(code) · modelUse(html, model) → ModelUse · lineCounter(html)
 * @usage const use = modelUse(html, model);
 *        use.components[0]; // { component: 'records', line: 812, kind: 'loan', places: { title: ['thing'] } }
 * @version-history
 *   v1.1.0 — 2026-12-25 — In a form's list of fields, what `when` names and what a function there reads.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { scriptElements } from '../../utils/html-blocks.js';
import type { AppModel } from './data-model.js';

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
}

const MAX_CALLS = 400;
const MAX_CALL_CHARS = 20_000;
const MAX_LINES = 200;
/** The options that carry a kind's records into a component. */
const SOURCE_OPTIONS = ['from', 'items', 'rows'];
/** Options of a bound call that never read a field. */
const NOT_PLACES = new Set(['from', 'items', 'rows', 'with', 'target', 'label', 'look', 'variant', 'layout', 'feel', 'id', 'data', 'submitLabel', 'submitId', 'empty', 'today', 'undoMs', 'sort']);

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

/** The names that stand for a kind's collection in one script: `model.loan`, and variables made of it. */
function aliasesOf(bare: string, model: AppModel): (expr: string) => string | null {
    const kinds = new Set(Object.keys(model.kinds));
    const models = new Set<string>();
    const names = new Map<string, string>();
    for (const m of bare.matchAll(/(?<![\w$])([\w$]{1,60})\s{0,8}=\s{0,8}(?:await\s{1,8})?[\w$.]{0,60}\.data\.model\(/g)) models.add(m[1]!);
    for (const m of bare.matchAll(/\{([^{}]{1,600})\}\s{0,8}=\s{0,8}(?:await\s{1,8})?([\w$.]{1,60})/g)) {
        if (!models.has(m[2]!) && !m[2]!.endsWith('.data.model')) continue;
        for (const part of m[1]!.split(',')) {
            const [kind, name] = part.split(':').map((s) => s.trim());
            if (kind && kinds.has(kind)) names.set(name || kind, kind);
        }
    }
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
        const kind = models.has(m[1]!) ? null : direct(m[2]!);
        // `model.loan` itself is the collection; `model.loan.items()`, `find(model.loan, id)` and the like are not.
        if (/[&|?+]/.test(m[2]!) || (m[2]!.includes('(') && !m[2]!.includes('.data.model('))) continue;
        if (kind && /\.[\w$]{1,60}\s{0,8}$/.test(m[2]!) && m[2]!.trimEnd().endsWith(`.${kind}`)) names.set(m[1]!, kind);
    }
    return (expr) => {
        const own = direct(expr);
        if (own) return own;
        for (const m of expr.matchAll(/(?<![\w$.])([\w$]{1,60})/g)) { const kind = names.get(m[1]!); if (kind) return kind; }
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
    const kindIn = aliasesOf(scripts.map((x) => x.bare).join('\n'), model);
    for (const { s, bare, closeOf } of scripts) {
        const base = html.indexOf(s.body, s.start + 7 + s.attrs.length);
        const taken: [number, number][] = [];
        for (const m of bare.matchAll(/\.([a-zA-Z][\w$]{0,40})\(\s{0,40}\{/g)) {
            if (calls >= MAX_CALLS) break;
            const open = m.index + m[0].length - 1;
            const close = closeOf.get(open);
            if (close === undefined || close - open > MAX_CALL_CHARS) continue;
            const opts = optionsAt(bare, closeOf, open, close);
            const source = opts.find((o) => SOURCE_OPTIONS.includes(o.name));
            const kind = source ? kindIn(bare.slice(source.from, source.to)) : null;
            if (!kind) continue;
            calls++;
            taken.push([open, close]);
            const line = lineOf(base + m.index);
            components.push({ component: m[1]!, line, kind, ...placesOf(s.body, bare, closeOf, opts, model, kind) });
            components.push(...openedBy(s.body, opts, model, kind, line));
        }
        // What every form of a kind asks: model.loan.form(['item', { name: 'start', to: 'due' }]).
        for (const m of bare.matchAll(/(?<![\w$.])([\w$.]{1,120})\.form\(\s{0,40}\[/g)) {
            const open = m.index + m[0].length - 1;
            const close = closeOf.get(open);
            const kind = calls < MAX_CALLS && close !== undefined && close - open <= MAX_CALL_CHARS ? kindIn(m[1]!) : null;
            if (!kind) continue;
            calls++;
            components.push({ component: 'form', stated: true, line: lineOf(base + m.index), kind, ...listed(s.body, bare, closeOf, open, close!, model.kinds[kind]!.fields) });
        }
        // The same two called by the app: editRecord(loans, rec), openRecord(loans, rec).
        for (const m of bare.matchAll(/\.(editRecord|openRecord)\(\s{0,40}([\w$.]{1,120})/g)) {
            const kind = calls < MAX_CALLS ? kindIn(m[2]!) : null;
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
    for (const c of components) { if (c.component === 'editRecord' && asked.has(c.kind)) c.places = { '*': asked.get(c.kind)! }; delete c.stated; }
    return { components, readsOf: (field) => readsOf(rest, field, lineOf) };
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

/**
 * What a list of a form's fields names: a bare name is a field of the kind, an object names one with
 * `name`, the second date of a choice of days with `to` and the fields it depends on with `when`; a
 * function in it reads the kind's fields too. An object whose `name` the kind does not
 * have may be a control of the app's own, so only its `to` can be wrong.
 */
function listed(code: string, bare: string, closeOf: Map<number, number>, open: number, close: number, known: Record<string, unknown>, place = 'fields'): Pick<ComponentUse, 'places' | 'unknown'> {
    const names = new Set<string>();
    const unknown: { place: string; field: string }[] = [];
    for (const [a, b] of partsAt(bare, closeOf, open, close)) {
        const part = code.slice(a, b);
        const own = /^\s{0,400}\{/.test(bare.slice(a, Math.min(b, a + 410)));
        const said = (word: string) => new RegExp(`(?<![\\w$])${word}\\s{0,8}:\\s{0,8}(['"])([\\w$]{1,60})\\1`).exec(part)?.[2];
        const name = own ? said('name') : /^\s{0,400}(['"])([\w$]{1,60})\1\s{0,40}$/.exec(part)?.[2];
        const to = own ? said('to') : undefined;
        for (const n of [name, to]) if (n && Object.hasOwn(known, n)) names.add(n);
        if (own) {
            for (const m of bare.slice(a, b).matchAll(/\.([\w$]{1,60})(?![\w$(])/g)) if (Object.hasOwn(known, m[1]!)) names.add(m[1]!);
            const when = /(?<![\w$])when\s{0,8}:\s{0,40}\{/.exec(bare.slice(a, b));
            const at = when ? a + when.index + when[0].length - 1 : -1;
            const end = closeOf.get(at);
            // A name the kind does not have may be a control the form alone asks, so it is not a problem.
            if (end !== undefined) for (const o of optionsAt(bare, closeOf, at, end)) if (Object.hasOwn(known, o.name)) names.add(o.name);
        }
        const wrong = own ? to : name;
        if (wrong && wrong !== 'id' && !Object.hasOwn(known, wrong)) unknown.push({ place, field: wrong });
    }
    return { places: names.size ? { [place]: [...names] } : {}, unknown };
}

function placesOf(
    code: string, bare: string, closeOf: Map<number, number>, opts: { name: string; from: number; to: number }[], model: AppModel, kind: string,
): Pick<ComponentUse, 'places' | 'unknown'> {
    const known = model.kinds[kind]!.fields;
    const places: Record<string, string[]> = {};
    const unknown: { place: string; field: string }[] = [];
    const read = (place: string, from: number, to: number, strict: boolean, names = true) => {
        const got = fieldsRead(code.slice(from, to), bare.slice(from, to), known, names);
        if (got.known.length) places[place] = [...new Set([...(places[place] ?? []), ...got.known])];
        if (strict && got.plain && got.plain !== 'id' && !Object.hasOwn(known, got.plain)) unknown.push({ place, field: got.plain });
    };
    const list = (place: string, open: number, end: number) => {
        const got = listed(code, bare, closeOf, open, end, known, place);
        if (got.places[place]) places[place] = [...new Set([...(places[place] ?? []), ...got.places[place]])];
        unknown.push(...got.unknown);
    };
    const fields = opts.find((o) => o.name === 'fields');
    for (const o of opts) {
        if (NOT_PLACES.has(o.name)) continue;
        if (o !== fields) {
            read(o.name, o.from, o.to, false, false);
            // The form an action opens first, and the one `add` opens, name fields of the kind too.
            if (o.name === 'actions' || o.name === 'add') {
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
    if (!fields) places['*'] = Object.keys(known);
    return { places, unknown };
}

function readsOf(rest: { code: string; bare: string; at: number }[], field: string, lineOf: (i: number) => number): { line: number; code: string }[] {
    const out: { line: number; code: string }[] = [];
    const seen = new Set<number>();
    for (const s of rest) {
        const needle = `.${field}`;
        for (let i = s.bare.indexOf(needle); i !== -1; i = s.bare.indexOf(needle, i + needle.length)) {
            if (/[\w$]/.test(s.bare[i + needle.length] ?? '')) continue;
            const line = lineOf(s.at + i);
            if (seen.has(line)) continue;
            seen.add(line);
            const from = s.code.lastIndexOf('\n', i) + 1;
            const to = s.code.indexOf('\n', i);
            out.push({ line, code: s.code.slice(from, to === -1 ? undefined : to).trim().slice(0, 140) });
            if (out.length >= MAX_LINES) return out;
        }
    }
    return out;
}
