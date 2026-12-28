/**
 * @file src/services/app-model/data-model-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of an app's data model that data-model.ts checks beside the plain field types: a
 *   text in several languages, several choices, times and months, local times with their zone, the places
 *   beside the app's main workspace, a memory key per record, and a tool bound to an action of the app's
 *   own server extension.
 *
 *   The browser reads the same words in sdk-libs/data/model-types.js, model-places.js and model-keys.js. A
 *   word that is refused here is one the browser could not follow.
 * @structure isObject · oneOf · textOf · NAME_RE · optionsOf(v, numbers) · moreOf(at, raw, out) ·
 *   timeProblem(at, name, fields) · valueProblem(field, value) · placesOf(raw) · keyProblem(at, raw) ·
 *   keysClash(kinds, app) · actionOf(at, raw, taken)
 * @usage const problem = moreOf('kinds.plan.fields.name', raw, field);
 * @version-history
 *   v1.2.0 — 2026-12-28 — `FROM_NOW_RE`: a moment counted from now.
 *   v1.1.0 — 2026-12-28 — A tool of the app's own extension may have a `label`, `given` and `when`, which make it a
 *     button on the page.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
export const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** One text, or one per language. */
export type ModelText = string | Record<string, string>;

/** The name of a kind, a field, a condition, a place or a tool of the app's own. */
export const NAME_RE = /^[a-z][A-Za-z0-9_]{0,39}$/;

/** One non-empty text, or one per language; trimmed, each at most `max` characters. */
export function textOf(v: unknown, max = 200): ModelText | null {
    if (typeof v === 'string') return v.trim() && v.length <= max ? v.trim() : null;
    if (!isObject(v)) return null;
    const rows = Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1].trim() && e[1].length <= max);
    return rows.length ? Object.fromEntries(rows.map(([l, t]) => [l, t.trim()])) : null;
}

/** A workspace the app uses beside its main one. */
export interface ModelPlace {
    label: ModelText;
    /** The kind the workspace's manifest names; it is looked for in the organism of the main workspace. */
    kind?: string;
    /** The person picks the workspace in the app. */
    choose?: boolean;
    /** Every workspace of the kind is read, together. */
    many?: boolean;
    /** The name a new workspace gets; a workspace whose manifest names no kind is found by it. */
    name?: ModelText;
    purpose?: ModelText;
}

/** A tool of the app bound to an action of its own server extension. */
export interface ModelAction {
    name: string;
    /** The action's address, `ext:<extension>:<action>`. */
    action: string;
    description: string;
    input?: Json;
    output?: Json;
    /** The word on its button; absent, the page has none and the tool is for agents alone. */
    label?: ModelText;
    /** What the page fills in by itself: input name → "id", "organism", "workspace" or a field of the record. */
    given?: Record<string, string>;
}

/** What `given` may say beside the fields of the kind. */
const GIVEN_WORDS = ['id', 'organism', 'workspace'];

/** What a field says beside its type, for the types this file checks. */
export interface FieldMore {
    /** The languages a text is kept in, one text for each; a plain text is in the first. */
    languages?: string[];
    /** Several of a `choice`'s values. */
    many?: boolean;
    /** The values of a `choice` are stored as numbers. */
    numbers?: boolean;
    /** The field that holds the time zone of a `localtime`, and the one that makes it a whole day. */
    zone?: string;
    allDay?: string;
    /** The end of a whole-day event is stored as the day after its last day. */
    dayAfter?: boolean;
}

interface FieldRead extends FieldMore { type: string; options?: string[]; fields?: object; of?: string[] }

const MAX_LANGUAGES = 12;
const MAX_PLACES = 12;
const MAX_TAGS = 10;
const MAX_ACTION = 200;
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const LOCAL_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
const WORKSPACE_KIND_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
/** `ext:weather:run` for the owner's own extension, or with the owner in the name: `ext:alice/weather:run`. */
const ACTION_RE = /^ext:[A-Za-z0-9][A-Za-z0-9._/@-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/;

const TEXTS = ['text', 'longtext', 'markdown'];

/** The values of a choice: a list of values, a list of `{ value, label }`, or an object of value: label. */
export function optionsOf(v: unknown, numbers: boolean): string[] | null {
    const list = Array.isArray(v) ? v.map((o) => (isObject(o) ? o.value : o)) : isObject(v) ? Object.keys(v) : null;
    if (!list || !list.length || list.length > 200) return null;
    const right = (o: unknown): boolean => (numbers
        ? (typeof o === 'number' && Number.isFinite(o)) || (typeof o === 'string' && !Array.isArray(v) && /^-?\d+(\.\d+)?$/.test(o))
        : typeof o === 'string' && !!o);
    return list.every(right) ? list.map(String) : null;
}

/** Reads what a field says for these types into `out`; the problem as a text, or null. */
export function moreOf(at: string, raw: Json, out: FieldRead): string | null {
    if (raw.languages !== undefined) {
        const said = raw.languages;
        if (!TEXTS.includes(out.type)) return `${at}.languages is for a text: "type" is ${TEXTS.join(', ')}`;
        if (!Array.isArray(said) || !said.length || said.length > MAX_LANGUAGES || said.some((l) => typeof l !== 'string' || !LANGUAGE_RE.test(l)) || new Set(said).size !== said.length) {
            return `${at}.languages lists the languages the text is kept in, such as ["fi", "en"]; a plain text stored before is read in the first`;
        }
        out.languages = said as string[];
    }
    for (const word of ['many', 'numbers'] as const) {
        if (raw[word] === undefined || raw[word] === false) continue;
        if (out.type !== 'choice' || raw[word] !== true) return `${at}.${word} is true on a choice ${word === 'many' ? 'that takes several values' : 'whose values are stored as numbers'}, and is left out otherwise`;
        out[word] = true;
    }
    if (out.many && raw.moves !== undefined) return `${at}.moves is for a choice of one value; a choice with "many" has no steps`;
    for (const word of ['zone', 'allDay', 'dayAfter'] as const) {
        if (raw[word] === undefined || raw[word] === false) continue;
        if (out.type !== 'localtime') return `${at}.${word} is for "type": "localtime"`;
        if (word === 'dayAfter') {
            if (raw.dayAfter !== true || raw.allDay === undefined) return `${at}.dayAfter is true on the end of an event that names "allDay": its whole-day end is stored as the day after the last day`;
            out.dayAfter = true;
        } else if (typeof raw[word] !== 'string') return `${at}.${word} names the field that ${word === 'zone' ? 'holds the time zone' : 'makes it a whole day'}`;
        else out[word] = raw[word];
    }
    return null;
}

/** What is wrong with the fields a local time names, or null. */
export function timeProblem(at: string, name: string, fields: Record<string, FieldRead>): string | null {
    const f = fields[name]!;
    const type = (n: string): string | undefined => (Object.hasOwn(fields, n) ? fields[n]!.type : undefined);
    if (f.zone !== undefined && type(f.zone) !== 'zone') return `${at}.fields.${name}.zone names a field of "type": "zone", and "${f.zone}" is not one`;
    if (f.allDay !== undefined && type(f.allDay) !== 'yesno') return `${at}.fields.${name}.allDay names a field of "type": "yesno", and "${f.allDay}" is not one`;
    return null;
}

/** Whether a field holds more than one plain value, so that no other text is put together from it. */
export const hasParts = (f: FieldRead): boolean => !!(f.fields || f.languages || f.many);

/** Whether the runtime knows the time zone. */
function isZone(name: string): boolean {
    if (!name) return false;
    // eslint-disable-next-line aimeat/no-raw-locale-format -- asks whether the zone exists; an unknown name throws RangeError
    try { return !!new Intl.DateTimeFormat('en', { timeZone: name }); } catch (e) {
        if (e instanceof RangeError) return false;
        throw e;
    }
}

/** A moment said from now, as sdk-libs/_core/condition.js reads it: "now", "now-4h", "now+30m", "now+1d". */
export const FROM_NOW_RE = /^now([+-]\d{1,5}[mhd])?$/;

/** What is wrong with a value that a field of these types starts with: null when nothing is, undefined for another type. */
export function valueProblem(field: FieldRead, value: unknown): string | null | undefined {
    const text = typeof value === 'string' ? value : '';
    if (field.languages) {
        if (text) return null;
        const all = field.languages;
        return isObject(value) && Object.entries(value).every(([l, t]) => all.includes(l) && typeof t === 'string') ? null : `is a text, or one per language of ${all.join(', ')}`;
    }
    if (field.type === 'choice' && (field.many || field.numbers)) {
        const list: unknown[] = field.many ? (Array.isArray(value) ? value : ['']) : [value];
        const right = (v: unknown): boolean => typeof v === (field.numbers ? 'number' : 'string') && v !== '' && (field.options?.includes(String(v)) ?? true);
        return list.every(right) ? null : `is ${field.many ? 'a list of' : 'one of'} ${(field.options ?? []).join(', ') || 'the values the app gives'}`;
    }
    switch (field.type) {
        case 'time': return TIME_RE.test(text) ? null : 'is a time such as "09:30"';
        case 'month': return text === 'today' || MONTH_RE.test(text) ? null : 'is "today" for this month, or a month such as "2027-01"';
        case 'monthday': return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 31 ? null : 'is a day of the month, from 1 to 31';
        case 'zone': return text === 'here' || isZone(text) ? null : 'is "here" for the zone of the device, or a zone such as "Europe/Helsinki"';
        case 'localtime': return text === 'today' || DAY_RE.test(text) || LOCAL_RE.test(text) ? null : 'is "today", a day such as "2027-01-03" or a local time such as "2027-01-03T10:00"';
        case 'lines': case 'object': return 'is not for a field that holds fields: give its own fields their defaults';
        default: return undefined;
    }
}

/** What is wrong with the day or the time a field is compared with; undefined for a type compared elsewhere. */
export function beforeProblem(type: string, to: unknown): string | null | undefined {
    const text = typeof to === 'string' ? to : '';
    const today = /^today([+-]\d{1,5})?$/.test(text);
    switch (type) {
        case 'time': return TIME_RE.test(text) ? null : 'is a time such as "09:30"';
        case 'month': return today || MONTH_RE.test(text) ? null : 'is a month: "today" for this one, or "2027-01"';
        case 'localtime': return today || DAY_RE.test(text) || LOCAL_RE.test(text) ? null : 'is a day or a local time: "today", "today+7", "2027-01-03" or "2027-01-03T10:00"';
        default: return undefined;
    }
}

/** The places of the block, checked; or the problem as a text. */
export function placesOf(raw: unknown): Record<string, ModelPlace> | string {
    if (!isObject(raw) || !Object.keys(raw).length || Object.keys(raw).length > MAX_PLACES) return `places names at most ${MAX_PLACES} workspaces beside the app's main one: { "adults": { "label": "The adults' space", "kind": "family-adults" } }`;
    const out: Record<string, ModelPlace> = {};
    for (const [name, p] of Object.entries(raw)) {
        const at = `places.${name}`;
        if (!NAME_RE.test(name) || name === 'on') return `places."${name}" is not a usable name: a small letter first, then letters, digits or _`;
        if (!isObject(p)) return `${at} is an object with label, and kind or choose`;
        const label = textOf(p.label);
        if (!label) return `${at}.label is what a person calls the place`;
        if ((p.kind === undefined) === (p.choose === undefined)) return `${at} says how the workspace is found: "kind", which its manifest names, or "choose": true, when the person picks it; one of the two`;
        if (p.choose !== undefined && p.choose !== true) return `${at}.choose is true, or is left out`;
        if (p.kind !== undefined && (typeof p.kind !== 'string' || !WORKSPACE_KIND_RE.test(p.kind))) return `${at}.kind is the kind a workspace's manifest names, such as "family-adults"`;
        if (p.many !== undefined && (typeof p.many !== 'boolean' || (p.many && !p.kind))) return `${at}.many is true when every workspace of the "kind" is read`;
        const given: Pick<ModelPlace, 'name' | 'purpose'> = {};
        for (const word of ['name', 'purpose'] as const) {
            if (p[word] === undefined) continue;
            const said = textOf(p[word], 500);
            if (!said) return `${at}.${word} is a text, or one per language`;
            given[word] = said;
        }
        out[name] = { label, ...(p.kind ? { kind: p.kind as string } : { choose: true }), ...(p.many ? { many: true } : {}), ...given };
    }
    return out;
}

/** The memory key of a kind and its tags, checked; the problem as a text, or null. */
export function keyProblem(at: string, raw: Json): string | null {
    if (raw.tags !== undefined && (raw.key === undefined || !Array.isArray(raw.tags) || !raw.tags.length || raw.tags.length > MAX_TAGS || raw.tags.some((t) => typeof t !== 'string' || !TAG_RE.test(t)))) return `${at}.tags lists at most ${MAX_TAGS} tags of the records a "key" names, such as ["budget"]`;
    if (raw.key === undefined) return null;
    if (raw.store !== 'mine') return `${at}.key is for "store": "mine", whose records are in the person's own memory`;
    const parts = typeof raw.key === 'string' && raw.key.length <= 160 ? raw.key.split('.') : [];
    const ids = parts.filter((p) => p === '<id>').length;
    if (parts.length < 2 || ids > 1 || parts[0] === '<id>' || parts.some((p) => p !== '<id>' && !SEGMENT_RE.test(p))) return `${at}.key is the memory key of one record, such as "budget.plans.<id>", or "budget.settings" for a kind with one record`;
    if (parts[0] === 'apps') return `${at}.key begins with "apps.", where the node keeps its own records of the apps`;
    return null;
}

/** Two kinds of the person's own memory whose records would be under one key; the problem as a text, or null. */
export function keysClash(kinds: Record<string, { store: string; key?: string }>, app: string): string | null {
    const own = Object.entries(kinds).filter(([, k]) => k.store === 'mine').map(([name, k]) => ({ name, said: !!k.key, parts: (k.key ?? `${app}.${name}`).split('.') }));
    for (const [i, a] of own.entries()) {
        const b = own.slice(i + 1).find((x) => (a.said || x.said) && x.parts.length === a.parts.length && x.parts.every((p, n) => p === a.parts[n] || p === '<id>' || a.parts[n] === '<id>'));
        if (b) return `kinds.${a.name} and kinds.${b.name} would keep records under the same memory key (${a.parts.join('.')} and ${b.parts.join('.')}); give one of them another "key"`;
    }
    return null;
}

/** A tool bound to an action of the app's own server extension, checked; or the problem as a text. */
export function actionOf(at: string, kind: string, raw: Json, taken: readonly string[], fields: readonly string[]): ModelAction | string {
    if (typeof raw.name !== 'string' || !NAME_RE.test(raw.name)) return `${at}.name is the tool's name, a small letter first, then letters, digits or _`;
    // The tool is called <kind>_<name>, so a name that says its kind already is not given it twice.
    const name = raw.name.startsWith(`${kind}_`) && NAME_RE.test(raw.name.slice(kind.length + 1)) ? raw.name.slice(kind.length + 1) : raw.name;
    if (taken.includes(name)) return `${at}.name is "${name}", which another tool of the kind has or may have; give this one another name`;
    if (typeof raw.action !== 'string' || raw.action.length > MAX_ACTION || !ACTION_RE.test(raw.action)) return `${at}.action is the address of an action of the app's own extension, such as "ext:calendar-booking:book"`;
    if (typeof raw.description !== 'string' || raw.description.trim().length < 10 || raw.description.length > 4000) return `${at}.description says in a sentence or more what the tool does and when to use it`;
    for (const word of ['input', 'output'] as const) {
        if (word === 'output' && raw.output === undefined) continue;
        const said = raw[word];
        if (!isObject(said) || said.type !== 'object') return `${at}.${word} is a JSON Schema of an object: { "type": "object", "properties": { … } }`;
    }
    const label = raw.label === undefined ? undefined : textOf(raw.label);
    if (label === null) return `${at}.label is the word on its button`;
    if (raw.tone !== undefined && raw.tone !== 'main' && raw.tone !== 'quiet' && raw.tone !== 'danger') return `${at}.tone is main, quiet or danger`;
    const given = raw.given;
    if (given !== undefined) {
        const props = Object.keys(((raw.input as Json).properties ?? {}) as Json);
        if (!isObject(given)) return `${at}.given says which inputs the page fills in: { "task": "id", "organism_id": "organism", "ws": "workspace" }`;
        for (const [input, from] of Object.entries(given)) {
            if (!props.includes(input)) return `${at}.given names "${input}", which is not a property of its input`;
            if (typeof from !== 'string' || (!GIVEN_WORDS.includes(from) && !fields.includes(from))) return `${at}.given.${input} is ${GIVEN_WORDS.join(', ')} or a field of the kind`;
        }
    }
    return {
        name, action: raw.action, description: raw.description.trim(), input: raw.input as Json, ...(raw.output ? { output: raw.output as Json } : {}),
        ...(label ? { label } : {}), ...(given ? { given: given as Record<string, string> } : {}),
    };
}
