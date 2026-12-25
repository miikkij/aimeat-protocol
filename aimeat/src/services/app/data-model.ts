/**
 * @file src/services/app/data-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data model an app declares in its own page: which kinds of record it keeps, the
 *   fields of each, where they are stored and why.
 *
 *   THE DECLARATION LIVES IN THE APP'S HTML, as `<script type="application/json" id="aimeat-model">`,
 *   beside `aimeat-config` and `aimeat-workspace` and for the same reason: every publish endpoint, the
 *   backup, the fork and the package ZIP carry the HTML unchanged, and the model versions with the
 *   code that reads it.
 *
 *   ONE STATEMENT, FOUR READERS. In the browser AIMEAT.data.model() (sdk-libs/data/model.js) makes a
 *   collection of each kind, and the Atelier components draw and edit it. On the node this file reads
 *   the block, data-model-use.ts says which component shows which field, every draft write answers
 *   what a change of the model reaches (data-model-report.ts), and a publish writes the data map from
 *   it when the app has none (data-map/data-map-from-model.ts).
 *
 *   A change is reported, never refused: `was` on a field names what it was called before, and the
 *   browser reads a stored record's old name through it.
 * @structure
 *   - MODEL_BLOCK_ID · MODEL_STORES · FIELD_TYPES — the vocabulary
 *   - MODEL_TOOLS — what an agent may be offered to do with a kind's records
 *   - parseAppModel(html) — the declaration, checked for shape; null when the page has none
 *   - modelBlock(html) — the same block as declared, with the words of its choices and steps
 *   - diffModels(before, after) — what changed, field by field
 * @usage
 *   const out = parseAppModel(html);
 *   if (out && 'error' in out) refuse(out.error);
 * @version-history
 *   v1.6.0 — 2026-12-25 — `"options": "app"` of a choice: the app gives the values while it runs, from its own
 *     settings. `in` of a field: the object of the record that holds it. `of` of a text: the fields it is put together from.
 *   v1.5.0 — 2026-12-25 — `rows` of a team kind (its records are the rows of a workspace row table) and
 *     `space` (the name of a space the workspace already has). `documents`: its records are the workspace's
 *     documents, with the field type `markdown`. `minor` of a money field: its records hold cents and a currency.
 *     `default` of a field: what a new record holds when nobody said otherwise. `tools` of a kind: what an agent
 *     may do with its records through the app's own tools, which a publish makes from the model.
 *   v1.4.0 — 2026-12-25 — `writers` of a kind: a person, an AI, an agent. A kind that names them keeps who wrote
 *     each record under `origin`, so no field of it has that name.
 *   v1.3.0 — 2026-12-25 — `conditions` of a kind (a name for the records that meet something, with its
 *     words and tone) and `moves` of a choice (which value follows which, and what is asked on the way);
 *     `when` compares days and numbers too.
 *   v1.2.0 — 2026-12-25 — `when` of a field: the values of other fields it applies with.
 *   v1.1.0 — 2026-12-24 — `why` of a kind takes one text per language, as the labels do.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { scriptBlockById } from '../../utils/html-blocks.js';
import { DATA_MAP_FORMS, type DataMapForm } from '../data-map/data-map-types.js';

/** The id of the declaring script element. */
export const MODEL_BLOCK_ID = 'aimeat-model';

/** Where a kind's records are kept: the person's own memory, a shared workspace, public, or the app's own code. */
export const MODEL_STORES = ['mine', 'team', 'public', 'app'] as const;
export type ModelStore = typeof MODEL_STORES[number];

export const FIELD_TYPES = [
    'text', 'longtext', 'markdown', 'number', 'money', 'date', 'datetime', 'yesno', 'choice',
    'person', 'picture', 'email', 'url', 'phone', 'list', 'ref',
] as const;
export type ModelFieldType = typeof FIELD_TYPES[number];

/** One text, or one per language. */
export type ModelText = string | Record<string, string>;

export interface ModelField {
    type: ModelFieldType;
    label: ModelText;
    required?: boolean;
    /** Set by the app's own code: shown, never asked in a form. */
    readonly?: boolean;
    /** The values of a `choice`, in order; absent when the app gives them while it runs (`"options": "app"`). */
    options?: string[];
    /** The object of the record that holds the field, such as "custom". */
    in?: string;
    /** The fields a text is put together from, and the one shown when they are all empty. */
    of?: string[];
    or?: string;
    /** The kind a `ref` points at. */
    to?: string;
    /** The currency of a `money` field, ISO 4217; the browser takes EUR when it is left out. */
    currency?: string;
    /** A `money` field the record keeps as `{ minor, currency }`, `minor` in the currency's smallest unit. */
    minor?: boolean;
    /** The field's earlier name, so a stored record still reads. */
    was?: string;
    /** What a new record holds in this field when nobody gave it a value; "today" and "now" are read as such. */
    default?: string | number | boolean | string[];
    /** The field applies only while these fields of the kind hold these values: a value, a list of them, true for filled in. */
    when?: Record<string, ModelWhen>;
    /** The steps between the values of a `choice`. */
    moves?: ModelMove[];
}

/** A comparison: a day `before` or `after`, a number `under`, `over`, `min` or `max`, or anything but `not`. */
export type ModelRange = Partial<Record<typeof RANGE_WORDS[number], string | number | (string | number)[] | { field: string }>>;
export type ModelWhen = string | number | boolean | (string | number)[] | ModelRange;

/** Who may write a kind's records. */
export const MODEL_WRITERS = ['person', 'ai', 'agent'] as const;
export type ModelWriter = typeof MODEL_WRITERS[number];

/** What an agent may be offered to do with a kind's records, as a tool of the app (services/app-model-tools/). */
export const MODEL_TOOLS = ['list', 'save', 'move', 'remove', 'propose'] as const;
export type ModelTool = typeof MODEL_TOOLS[number];

export const RANGE_WORDS = ['before', 'after', 'under', 'over', 'min', 'max', 'not'] as const;
export const MODEL_TONES = ['ok', 'warn', 'err', 'accent', 'quiet'] as const;

/** A name for the records that meet something: "late", "waits for an answer". */
export interface ModelCondition {
    label: ModelText;
    tone?: typeof MODEL_TONES[number];
    when: Record<string, ModelWhen>;
}

/** One step of a `choice`: a button that sets this value, offered while the record holds one of `from`. */
export interface ModelMove {
    label: ModelText;
    from?: string[];
    to: string;
    /** Fields asked before the step is taken, and other fields it stores. */
    ask?: string[];
    set?: string[];
    when?: string | Record<string, ModelWhen>;
}

/** How a row table is read and searched. */
export interface ModelRows {
    /** The fields the table is indexed on, for reads outside the app. */
    by?: string[];
    /** The date field that says when a record happened; absent, the moment it was first saved. */
    at?: string;
    /** Only the records of this many last days are read. */
    days?: number;
    /** The field another app of the same table fills in a deleted row, instead of emptying the row. */
    gone?: string;
}

export interface ModelKind {
    label: ModelText;
    store: ModelStore;
    /** One sentence: why the records are kept there. */
    why: ModelText;
    /** Whether the records are about people; absent when the builder has not said. */
    personal?: boolean;
    /** The regulated data domains of the personal data (data/compliance-domains.ts); [] says none. */
    domains?: string[];
    /** Who writes the records. Named, each record keeps who wrote it, from what and who checked it; absent, a person does and nothing is kept. */
    writers?: ModelWriter[];
    /** What an agent may do with the records through the app's tools; absent, the app offers none for this kind. */
    tools?: ModelTool[];
    /** The name or namespace of the workspace space that holds a `team` kind; absent, the kind's own name. */
    space?: string;
    /** The `team` kind's records are the rows of a row table: the shape for thousands that a group gathers. */
    rows?: ModelRows;
    /** The `team` kind's records are the documents of the workspace, which people also read and write in Pages. */
    documents?: boolean;
    /** The field that names a record. */
    title: string;
    conditions?: Record<string, ModelCondition>;
    fields: Record<string, ModelField>;
}

export interface AppModel {
    /** The app's short name; the prefix of its memory keys. */
    app: string;
    /** What the app is, and what it is used for: the two sentences of the data map nothing derives. */
    what: string;
    usedFor: string;
    /** Who the app is for, in the data map's words, when its stores do not say it. */
    form?: DataMapForm;
    kinds: Record<string, ModelKind>;
}

const MAX_BLOCK_BYTES = 64 * 1024;
const MAX_KINDS = 30;
const MAX_FIELDS = 80;
const MAX_CONDITIONS = 40;
const MAX_MOVES = 60;
const MAX_ROW_INDEXES = 3;
const MAX_ROW_DAYS = 3650;
const SPACE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const APP_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const NAME_RE = /^[a-z][A-Za-z0-9_]{0,39}$/;
/** Words a collection or a record already uses for itself, so no kind or field may take them. */
const RESERVED_KINDS = new Set(['kinds', 'app', 'problems', 'then', 'workspace', 'today', 'reload', 'loaded', 'pictures', 'follow', 'followStore', 'inOwnWords', 'signedIn']);
const RESERVED_FIELDS = new Set(['id']);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** One non-empty text, or one per language; trimmed, each at most `max` characters. */
function textOf(v: unknown, max = 200): ModelText | null {
    if (typeof v === 'string') return v.trim() && v.length <= max ? v.trim() : null;
    if (!isObject(v)) return null;
    const rows = Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1].trim() && e[1].length <= max);
    return rows.length ? Object.fromEntries(rows.map(([l, t]) => [l, t.trim()])) : null;
}

/** The values of a choice: a list of values, or an object of value: label. */
function optionsOf(v: unknown): string[] | null {
    const list = Array.isArray(v) ? v : isObject(v) ? Object.keys(v) : null;
    if (!list || !list.length || list.length > 200 || list.some((o) => typeof o !== 'string' || !o)) return null;
    return list as string[];
}

function fieldOf(at: string, raw: unknown, kinds: Set<string>): ModelField | string {
    if (!isObject(raw)) return `${at} is an object such as { "type": "text", "label": "Name" }`;
    if (!oneOf(FIELD_TYPES, raw.type)) return `${at}.type is one of ${FIELD_TYPES.join(', ')}`;
    const label = textOf(raw.label);
    if (!label) return `${at}.label is the words a person sees: a text, or one per language ({ "en": "Due", "fi": "Palautus" })`;
    const out: ModelField = { type: raw.type, label };
    if (raw.required === true) out.required = true;
    if (raw.readonly === true) out.readonly = true;
    if (raw.type === 'choice') {
        const options = raw.options === 'app' ? undefined : optionsOf(raw.options);
        if (options === null) return `${at}.options lists the choices: { "out": "Lent", "back": "Returned" }, or is "app" when the app gives them with model.<kind>.extend()`;
        if (options) out.options = options;
    }
    if (raw.type === 'ref') {
        if (typeof raw.to !== 'string' || !kinds.has(raw.to)) return `${at}.to names the kind it points at, one of ${[...kinds].join(', ')}`;
        out.to = raw.to;
    }
    if (raw.currency !== undefined) {
        if (raw.type !== 'money' || typeof raw.currency !== 'string' || !/^[A-Z]{3}$/.test(raw.currency)) return `${at}.currency is a money field's three-letter code, such as "EUR"`;
        out.currency = raw.currency;
    }
    if (raw.minor !== undefined) {
        if (raw.type !== 'money' || raw.minor !== true) return `${at}.minor is true on a money field whose records hold { "minor": 2400000, "currency": "EUR" }, and is left out otherwise`;
        out.minor = true;
    }
    if (raw.in !== undefined) {
        if (typeof raw.in !== 'string' || !NAME_RE.test(raw.in) || RESERVED_FIELDS.has(raw.in)) return `${at}.in is the name of the object that holds the field in the record, such as "custom"`;
        out.in = raw.in;
    }
    if (raw.was !== undefined) {
        if (typeof raw.was !== 'string' || !NAME_RE.test(raw.was)) return `${at}.was is the field's earlier name`;
        out.was = raw.was;
    }
    if (raw.default !== undefined) {
        const problem = defaultProblem(out, raw.default);
        if (problem) return `${at}.default ${problem}`;
        out.default = raw.default as ModelField['default'];
    }
    return out;
}

/** What is wrong with the value a new record starts with, or null. */
function defaultProblem(field: ModelField, value: unknown): string | null {
    switch (field.type) {
        case 'choice': return typeof value === 'string' && (field.options?.includes(value) ?? true) ? null : `is one of ${(field.options ?? []).join(', ') || 'the values the app gives'}`;
        case 'yesno': return typeof value === 'boolean' ? null : 'is true or false';
        case 'number': case 'money': return typeof value === 'number' && Number.isFinite(value) ? null : 'is a number';
        case 'date': return typeof value === 'string' && /^(today|\d{4}-\d{2}-\d{2})$/.test(value) ? null : 'is "today" or a day such as "2026-12-31"';
        case 'datetime': return typeof value === 'string' && /^(now|\d{4}-\d{2}-\d{2}T.{5,24})$/.test(value) ? null : 'is "now" or a time such as "2026-12-31T12:00:00Z"';
        case 'list': return Array.isArray(value) && value.every((v) => typeof v === 'string') ? null : 'is a list of texts';
        case 'ref': case 'picture': return 'is not for a field of this type: a new record cannot know another record or a picture in advance';
        default: return typeof value === 'string' ? null : 'is a text';
    }
}

/** One comparison of a condition; its problem as a text, or null. */
function rangeProblem(at: string, raw: Json, field: ModelField, fields: Record<string, ModelField>): string | null {
    const words = Object.keys(raw);
    const wrong = words.find((w) => !oneOf(RANGE_WORDS, w));
    if (!words.length || wrong) return `${at} compares with ${RANGE_WORDS.join(', ')}${wrong ? `, not "${wrong}"` : ''}`;
    for (const word of words) {
        const to = raw[word];
        if (isObject(to)) {
            if (typeof to.field !== 'string' || !Object.hasOwn(fields, to.field)) return `${at}.${word}.field names another field of the kind`;
        } else if (word === 'before' || word === 'after') {
            if (field.type !== 'date' && field.type !== 'datetime') return `${at}.${word} is for a date field`;
            if (typeof to !== 'string' || !/^(now|today([+-]\d{1,5})?|\d{4}-\d{2}-\d{2}.{0,20})$/.test(to)) return `${at}.${word} is a day: "today", "today+7", "now" or "2026-12-31"`;
        } else if (word === 'not') {
            const list: unknown[] = Array.isArray(to) ? to : [to];
            if (!list.length || list.some((v) => typeof v !== 'string' && typeof v !== 'number')) return `${at}.not is a value or a list of them`;
            const other = field.options && list.find((v) => !field.options!.includes(String(v)));
            if (other !== undefined) return `${at}.not says "${String(other)}", which is not one of ${field.options!.join(', ')}`;
        } else if (typeof to !== 'number' || (field.type !== 'number' && field.type !== 'money')) {
            return `${at}.${word} is a number, for a number or money field`;
        }
    }
    return null;
}

/** The condition of a field, or with no `own` one of the kind's, checked against the fields; its problem as a text, or null. */
function whenProblem(at: string, own: string | null, raw: unknown, fields: Record<string, ModelField>): string | null {
    if (!isObject(raw) || !Object.keys(raw).length) return `${at}.when names another field and its value, such as { "state": "back" }`;
    for (const [name, want] of Object.entries(raw)) {
        const other = Object.hasOwn(fields, name) && name !== own ? fields[name] : undefined;
        if (!other) return `${at}.when names "${name}", which is not ${own === null ? 'a' : 'another'} field of the kind`;
        if (isObject(want)) {
            const problem = rangeProblem(`${at}.when.${name}`, want, other, fields);
            if (problem) return problem;
            continue;
        }
        const list: unknown[] = Array.isArray(want) ? want : [want];
        if (typeof want === 'boolean') continue;
        if (!list.length || list.some((v) => typeof v !== 'string' && typeof v !== 'number') || other.type === 'yesno') {
            return `${at}.when.${name} is ${other.type === 'yesno' ? 'true or false' : 'a value, a list of values, or true for filled in'}`;
        }
        const wrong = other.options ? list.find((v) => !other.options!.includes(String(v))) : undefined;
        if (wrong !== undefined) return `${at}.when.${name} says "${String(wrong)}", which is not one of ${other.options!.join(', ')}`;
    }
    return null;
}

/** The named conditions of a kind, checked; or the problem as a text. */
function conditionsOf(at: string, raw: unknown, fields: Record<string, ModelField>): Record<string, ModelCondition> | string {
    if (!isObject(raw) || Object.keys(raw).length > MAX_CONDITIONS) return `${at}.conditions names at most ${MAX_CONDITIONS} conditions: { "late": { "label": "Late", "tone": "err", "when": { "due": { "before": "today" } } } }`;
    const out: Record<string, ModelCondition> = {};
    for (const [id, c] of Object.entries(raw)) {
        const here = `${at}.conditions.${id}`;
        if (!NAME_RE.test(id)) return `${at}.conditions."${id}" is not a usable name: a small letter first, then letters, digits or _`;
        if (Object.hasOwn(fields, id)) return `${here} has the name of a field; give one of them another`;
        if (!isObject(c)) return `${here} is an object with label and when`;
        const label = textOf(c.label);
        if (!label) return `${here}.label is what a person reads when it holds, such as "Late"`;
        if (c.tone !== undefined && !oneOf(MODEL_TONES, c.tone)) return `${here}.tone is one of ${MODEL_TONES.join(', ')}`;
        const problem = whenProblem(here, null, c.when, fields);
        if (problem) return problem;
        out[id] = { label, ...(c.tone ? { tone: c.tone } : {}), when: c.when as Record<string, ModelWhen> };
    }
    return out;
}

/** The steps of a choice, checked; or the problem as a text. */
function movesOf(at: string, raw: unknown, field: ModelField, fields: Record<string, ModelField>, conditions: Record<string, ModelCondition>): ModelMove[] | string {
    if (field.type !== 'choice' || !Array.isArray(raw) || !raw.length || raw.length > MAX_MOVES) return `${at}.moves lists the steps of a choice: [{ "label": "Return", "from": "out", "to": "back" }]`;
    const options = field.options;
    const stray = (v: unknown): boolean => typeof v !== 'string' || !v || (!!options && !options.includes(v));
    const known = options?.join(', ') ?? 'the values the app gives';
    const out: ModelMove[] = [];
    for (const [i, m] of raw.entries()) {
        const here = `${at}.moves[${i}]`;
        if (!isObject(m)) return `${here} is an object with label and to`;
        const label = textOf(m.label);
        if (!label) return `${here}.label is the word on its button`;
        if (typeof m.to !== 'string' || stray(m.to)) return `${here}.to is one of ${known}`;
        const from = m.from === undefined ? undefined : Array.isArray(m.from) ? m.from : [m.from];
        if (from && (!from.length || from.some(stray))) return `${here}.from is one of ${known}, or a list of them`;
        const ask = m.ask === undefined ? undefined : Array.isArray(m.ask) ? m.ask.map((a) => (isObject(a) ? a.name : a)) : [null];
        const lost = ask?.find((a) => typeof a !== 'string' || !Object.hasOwn(fields, a));
        if (lost !== undefined) return `${here}.ask lists fields of the kind${typeof lost === 'string' ? `, and "${lost}" is not one` : ''}`;
        const set = m.set === undefined ? undefined : isObject(m.set) ? Object.keys(m.set) : [''];
        const unset = set?.find((s) => !Object.hasOwn(fields, s));
        if (unset !== undefined) return `${here}.set gives values to fields of the kind${unset ? `, and "${unset}" is not one` : ''}`;
        if (typeof m.when === 'string' && !Object.hasOwn(conditions, m.when.replace(/^!/, ''))) return `${here}.when names "${m.when}", which is not a condition of the kind`;
        if (m.when !== undefined && typeof m.when !== 'string') {
            const problem = whenProblem(here, null, m.when, fields);
            if (problem) return problem;
        }
        out.push({
            label, to: m.to, ...(from ? { from: from as string[] } : {}), ...(ask ? { ask: ask as string[] } : {}), ...(set ? { set } : {}),
            ...(m.when !== undefined ? { when: m.when as ModelMove['when'] } : {}),
        });
    }
    return out;
}

/** The row table of a kind, checked against its fields; or the problem as a text. */
function rowsOf(at: string, raw: unknown, fields: Record<string, ModelField>): ModelRows | string {
    if (raw === true) return {};
    const wrong = isObject(raw) ? Object.keys(raw).find((k) => !['by', 'at', 'days', 'gone'].includes(k)) : '';
    if (!isObject(raw) || wrong !== undefined) return `${at}.rows is true, or { "by": ["state"], "at": "day", "days": 90 }${wrong ? `, and "${wrong}" is not one of them` : ''}`;
    const { by, at: when, days, gone } = raw;
    if (gone !== undefined && (typeof gone !== 'string' || !NAME_RE.test(gone) || Object.hasOwn(fields, gone))) return `${at}.rows.gone names the field that is filled in a deleted row, and the kind does not declare it`;
    if (by !== undefined) {
        if (!Array.isArray(by) || !by.length || by.length > MAX_ROW_INDEXES || by.some((f) => typeof f !== 'string' || !Object.hasOwn(fields, f))) return `${at}.rows.by lists at most ${MAX_ROW_INDEXES} fields of the kind`;
    }
    if (when !== undefined) {
        const type = typeof when === 'string' && Object.hasOwn(fields, when) ? fields[when]!.type : undefined;
        if (type !== 'date' && type !== 'datetime') return `${at}.rows.at names the date or datetime field that says when a record happened`;
    }
    if (days !== undefined && (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_ROW_DAYS)) return `${at}.rows.days is how many last days are read, from 1 to ${MAX_ROW_DAYS}`;
    return { ...(by ? { by: by as string[] } : {}), ...(when ? { at: when as string } : {}), ...(days ? { days: days as number } : {}), ...(gone ? { gone: gone as string } : {}) };
}

/** Where in the workspace a kind's records are, checked; or the problem as a text. */
function placeOf(at: string, raw: Json, fields: Record<string, ModelField>): Pick<ModelKind, 'space' | 'rows' | 'documents'> | string {
    const said = raw.space !== undefined ? 'space' : raw.rows ? 'rows' : raw.documents ? 'documents' : null;
    if (!said) return {};
    if (raw.store !== 'team') return `${at}.${said} is for "store": "team", whose records are in a workspace`;
    if (raw.space !== undefined && (typeof raw.space !== 'string' || !SPACE_RE.test(raw.space))) return `${at}.space is the name of a space of the workspace, such as "crm.rows.contact"`;
    const rows = raw.rows === undefined || raw.rows === false ? undefined : rowsOf(at, raw.rows, fields);
    if (typeof rows === 'string') return rows;
    if (raw.documents) {
        if (rows) return `${at} is kept in rows or as documents, not both`;
        if (raw.documents !== true || fields.title?.type !== 'text' || fields.markdown?.type !== 'markdown') return `${at}.documents is true, and a document has the fields "title" (text) and "markdown" (markdown), beside those of your own`;
    }
    return { ...(raw.space ? { space: raw.space } : {}), ...(rows ? { rows } : {}), ...(raw.documents ? { documents: true } : {}) };
}

/** The tools of a kind, checked against what the kind can do; or the problem as a text. */
function toolsOf(at: string, raw: Json, fields: Record<string, ModelField>): ModelTool[] | string | undefined {
    const tools: unknown = raw.tools;
    if (tools === undefined) return undefined;
    if (!Array.isArray(tools) || !tools.length || tools.some((t) => !oneOf(MODEL_TOOLS, t))) return `${at}.tools lists what an agent may do with the records: ${MODEL_TOOLS.join(', ')}`;
    if (raw.store === 'app') return `${at}.tools is not for "store": "app": the app's own server code keeps these records, so its extension actions are bound as tools with aimeat_app_tools_publish`;
    if (tools.includes('move') && !Object.values(fields).some((f) => f.moves)) return `${at}.tools has "move", and no choice of the kind has "moves"`;
    const writers: unknown[] = Array.isArray(raw.writers) ? raw.writers : [];
    if (tools.includes('propose') && !writers.includes('agent') && !writers.includes('ai')) return `${at}.tools has "propose", which needs "writers" with "agent" or "ai"`;
    return MODEL_TOOLS.filter((t) => tools.includes(t));
}

function kindOf(name: string, raw: unknown, kinds: Set<string>): ModelKind | string {
    const at = `kinds.${name}`;
    if (!isObject(raw)) return `${at} is an object with label, store, why and fields`;
    const label = textOf(raw.label);
    if (!label) return `${at}.label is what one record is called`;
    if (!oneOf(MODEL_STORES, raw.store)) return `${at}.store is one of ${MODEL_STORES.join(', ')}`;
    const why = textOf(raw.why, 500);
    if (!why) return `${at}.why is one sentence saying why the records are kept there: a text, or one per language`;
    if (!isObject(raw.fields) || !Object.keys(raw.fields).length) return `${at}.fields names at least one field`;
    const names = Object.keys(raw.fields);
    if (names.length > MAX_FIELDS) return `${at} has over ${MAX_FIELDS} fields`;
    const fields: Record<string, ModelField> = {};
    for (const f of names) {
        if (!NAME_RE.test(f) || RESERVED_FIELDS.has(f)) return `${at}.fields."${f}" is not a usable name: a small letter first, then letters, digits or _, and not "id", which every record has`;
        const field = fieldOf(`${at}.fields.${f}`, raw.fields[f], kinds);
        if (typeof field === 'string') return field;
        fields[f] = field;
    }
    for (const f of names) {
        const when = (raw.fields[f] as Json).when;
        if (when === undefined) continue;
        const problem = whenProblem(`${at}.fields.${f}`, f, when, fields);
        if (problem) return problem;
        fields[f]!.when = when as Record<string, ModelWhen>;
    }
    for (const f of names) {
        const { of: parts, or } = raw.fields[f] as Json;
        if (parts === undefined && or === undefined) continue;
        const other = (v: unknown): v is string => typeof v === 'string' && v !== f && !!fields[v];
        if (fields[f]!.type !== 'text' || !Array.isArray(parts) || !parts.length || !parts.every(other)) return `${at}.fields.${f}.of lists the other fields a text is put together from, such as ["first", "last"]`;
        if (or !== undefined && !other(or)) return `${at}.fields.${f}.or names the field that is shown when those are empty`;
        Object.assign(fields[f]!, { of: parts, readonly: true }, or ? { or } : {});
    }
    for (const [f, d] of Object.entries(fields)) if (d.was && fields[d.was]) return `${at}.fields.${f}.was names "${d.was}", which is still a field`;
    const conditions = raw.conditions === undefined ? undefined : conditionsOf(at, raw.conditions, fields);
    if (typeof conditions === 'string') return conditions;
    for (const f of names) {
        const steps = (raw.fields[f] as Json).moves;
        if (steps === undefined) continue;
        const moves = movesOf(`${at}.fields.${f}`, steps, fields[f]!, fields, conditions ?? {});
        if (typeof moves === 'string') return moves;
        fields[f]!.moves = moves;
    }
    const title = raw.title === undefined ? names[0]! : raw.title;
    if (typeof title !== 'string' || !fields[title]) return `${at}.title names the field that names a record, one of ${names.join(', ')}`;
    const writers = raw.writers;
    if (writers !== undefined) {
        if (!Array.isArray(writers) || !writers.length || writers.some((w) => !oneOf(MODEL_WRITERS, w))) return `${at}.writers lists who writes the records: ${MODEL_WRITERS.join(', ')}`;
        if (fields.origin) return `${at}.fields.origin takes the name under which a kind with writers keeps who wrote a record; give the field another name and put "was": "origin" on it`;
    }
    if (raw.personal !== undefined && typeof raw.personal !== 'boolean') return `${at}.personal is true when the records are about people, else false`;
    if (raw.domains !== undefined && !(Array.isArray(raw.domains) && raw.domains.every((d) => typeof d === 'string'))) return `${at}.domains is a list, [] when none applies`;
    const place = placeOf(at, raw, fields);
    if (typeof place === 'string') return place;
    const tools = toolsOf(at, raw, fields);
    if (typeof tools === 'string') return tools;
    return {
        label, store: raw.store, why, ...place, title, fields, ...(conditions ? { conditions } : {}),
        ...(writers ? { writers: MODEL_WRITERS.filter((w) => (writers as unknown[]).includes(w)) } : {}),
        ...(tools ? { tools } : {}),
        ...(raw.personal !== undefined ? { personal: raw.personal } : {}), ...(raw.domains ? { domains: raw.domains as string[] } : {}),
    };
}

/**
 * The model a page declares, checked for shape. Null when the page has none; `{ error }` names what
 * is wrong in words the builder can act on.
 */
export function parseAppModel(html: string): { model: AppModel } | { error: string } | null {
    const block = scriptBlockById(html, MODEL_BLOCK_ID, { json: true });
    if (block === undefined) return null;
    const text = block.trim();
    if (Buffer.byteLength(text, 'utf8') > MAX_BLOCK_BYTES) return { error: `the ${MODEL_BLOCK_ID} block is over ${MAX_BLOCK_BYTES / 1024} kB` };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (err) {
        return { error: `the ${MODEL_BLOCK_ID} block is not JSON: ${(err as Error).message}` };
    }
    if (!isObject(raw)) return { error: `the ${MODEL_BLOCK_ID} block is one JSON object` };
    if (typeof raw.app !== 'string' || !APP_RE.test(raw.app)) return { error: 'app is the app\'s short name, small letters, digits and dashes, such as "lent-items"' };
    for (const key of ['what', 'usedFor'] as const) {
        const v = raw[key];
        if (typeof v !== 'string' || !v.trim() || v.length > 1000) return { error: `${key} is ${key === 'what' ? 'what the app is' : 'what a person gets done with it'}, in one or two sentences` };
    }
    if (raw.form !== undefined && !oneOf(DATA_MAP_FORMS, raw.form)) return { error: `form is one of ${DATA_MAP_FORMS.join(', ')}` };
    if (!isObject(raw.kinds) || !Object.keys(raw.kinds).length) return { error: 'kinds names at least one kind of record the app keeps' };
    const names = Object.keys(raw.kinds);
    if (names.length > MAX_KINDS) return { error: `a model has at most ${MAX_KINDS} kinds` };
    const known = new Set(names);
    const kinds: Record<string, ModelKind> = {};
    for (const name of names) {
        if (!NAME_RE.test(name) || RESERVED_KINDS.has(name)) return { error: `kinds."${name}" is not a usable name: a small letter first, then letters, digits or _` };
        const kind = kindOf(name, raw.kinds[name], known);
        if (typeof kind === 'string') return { error: kind };
        kinds[name] = kind;
    }
    return { model: { app: raw.app, what: (raw.what as string).trim(), usedFor: (raw.usedFor as string).trim(), ...(raw.form ? { form: raw.form as DataMapForm } : {}), kinds } };
}

/**
 * The block as the page declares it, for a caller that needs what parseAppModel leaves out: the words of
 * a choice's values, and what a step stores. Null when there is no model or it cannot be used.
 */
export function modelBlock(html: string): Record<string, unknown> | null {
    const parsed = parseAppModel(html);
    if (!parsed || 'error' in parsed) return null;
    return JSON.parse(scriptBlockById(html, MODEL_BLOCK_ID, { json: true })!.trim()) as Record<string, unknown>;
}

export interface ModelChange {
    /** `loan.due`, `loan.?late` for a named condition, or `loan` for a whole kind. */
    what: string;
    change: 'added' | 'removed' | 'renamed' | 'type' | 'required' | 'options' | 'when' | 'moves' | 'condition' | 'label' | 'store' | 'space' | 'rows' | 'in' | 'writers' | 'tools';
    /** The old and the new value where the change has one. */
    from?: string;
    to?: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function diffField(what: string, a: ModelField, b: ModelField, out: ModelChange[]): void {
    if (a.type !== b.type || a.to !== b.to) out.push({ what, change: 'type', from: a.to ? `${a.type} ${a.to}` : a.type, to: b.to ? `${b.type} ${b.to}` : b.type });
    if (a.in !== b.in) out.push({ what, change: 'in', from: a.in ?? 'the record', to: b.in ?? 'the record' });
    if (!!a.required !== !!b.required) out.push({ what, change: 'required', from: String(!!a.required), to: String(!!b.required) });
    if (!same(a.options, b.options) && a.type === b.type) out.push({ what, change: 'options', from: (a.options ?? []).join(', '), to: (b.options ?? []).join(', ') });
    if (!same(a.when, b.when)) out.push({ what, change: 'when', from: JSON.stringify(a.when ?? null), to: JSON.stringify(b.when ?? null) });
    if (!same(a.moves, b.moves)) out.push({ what, change: 'moves', from: stepsText(a.moves), to: stepsText(b.moves) });
    if (!same(a.label, b.label)) out.push({ what, change: 'label' });
}

const stepsText = (moves: ModelMove[] | undefined): string => (moves ?? []).map((m) => `${m.from?.join('|') ?? '*'} → ${m.to}`).join(', ');

/** The named conditions, each as `kind.?name`, so that it is not taken for a field. */
function diffConditions(kind: string, a: ModelKind, b: ModelKind, out: ModelChange[]): void {
    const was = a.conditions ?? {};
    const now = b.conditions ?? {};
    for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
        if (same(was[id], now[id])) continue;
        out.push({ what: `${kind}.?${id}`, change: 'condition', ...(was[id] ? { from: JSON.stringify(was[id].when) } : {}), ...(now[id] ? { to: JSON.stringify(now[id].when) } : {}) });
    }
}

/** What the new model changes, in the order a builder deals with it: what went away first. */
export function diffModels(before: AppModel | null, after: AppModel | null): ModelChange[] {
    const out: ModelChange[] = [];
    const a = before?.kinds ?? {};
    const b = after?.kinds ?? {};
    for (const kind of Object.keys(a)) if (!b[kind]) out.push({ what: kind, change: 'removed' });
    for (const [kind, now] of Object.entries(b)) {
        const old = a[kind];
        if (!old) { out.push({ what: kind, change: 'added' }); continue; }
        if (old.store !== now.store) out.push({ what: kind, change: 'store', from: old.store, to: now.store });
        else if (!same(old.space, now.space)) out.push({ what: kind, change: 'space', from: old.space ?? kind, to: now.space ?? kind });
        if (!same(old.rows, now.rows)) out.push({ what: kind, change: 'rows', from: JSON.stringify(old.rows ?? null), to: JSON.stringify(now.rows ?? null) });
        if (!same(old.writers, now.writers)) out.push({ what: kind, change: 'writers', from: (old.writers ?? []).join(', '), to: (now.writers ?? []).join(', ') });
        if (!same(old.tools, now.tools)) out.push({ what: kind, change: 'tools', from: (old.tools ?? []).join(', '), to: (now.tools ?? []).join(', ') });
        const moved = new Set<string>();
        for (const [name, f] of Object.entries(now.fields)) {
            const was = f.was;
            if (!old.fields[name] && was && old.fields[was]) {
                moved.add(was);
                out.push({ what: `${kind}.${was}`, change: 'renamed', from: was, to: name });
                diffField(`${kind}.${name}`, old.fields[was]!, f, out);
            }
        }
        for (const name of Object.keys(old.fields)) if (!now.fields[name] && !moved.has(name)) out.push({ what: `${kind}.${name}`, change: 'removed' });
        for (const [name, f] of Object.entries(now.fields)) {
            if (old.fields[name]) diffField(`${kind}.${name}`, old.fields[name]!, f, out);
            else if (!f.was || !moved.has(f.was)) out.push({ what: `${kind}.${name}`, change: 'added' });
        }
        diffConditions(kind, old, now, out);
    }
    return out;
}
