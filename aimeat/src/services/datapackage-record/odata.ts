/**
 * @file src/services/datapackage-record/odata.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The OData v4 projection of a data package: CSDL metadata from the Table Schema, and
 *   the readable subset of the query language applied to rows. Pure — no HTTP, no storage.
 *
 *   WHY OData AT ALL, when the CSV already sits at a permanent address. Excel, Power BI and Tableau
 *   have a native "OData feed" connector: a person pastes one URL and the workbook REFRESHES ITSELF
 *   afterwards. A CSV link is a download, and a download is a copy that starts going stale the moment
 *   it lands. This is the difference between a dataset somebody uses once and one they keep.
 *
 *   AN UNSUPPORTED QUERY OPTION IS AN ERROR, NEVER AN IGNORED ONE. This is the rule the whole file
 *   is shaped around. If a client sends `$filter=weird(x)` and the server ignores it, the client
 *   receives MORE ROWS THAN IT ASKED FOR and treats them as the answer — a silent wrong result that
 *   looks exactly like a right one. So anything this implementation does not understand answers 501
 *   naming what it does understand. A visibly missing feature is cheap; a filter that quietly did
 *   nothing is a wrong number in somebody's report.
 *
 *   ONE SCHEMA, MANY PROJECTIONS. The Table Schema in the descriptor is the only place columns and
 *   types are declared. The CSDL here, the CSV header, the ODPS product sheet and an agent's view of
 *   the package are all derived from it, so none of them can drift from the data.
 *   ONE SEARCH. The rows endpoint, the MCP export tool, the extension capability and the browser
 *   library search with the same clauses and the same comparisons (./search.ts), so a condition gives
 *   the same rows on every surface.
 * @structure toCsdl · parseQuery · parseFilter · parseOrderby · parseSelect · columnsByName · searchRows ·
 *   applyQuery · applyQueryPaged · nextLinkFor · ODATA_SUPPORTED · ODATA_PAGE_SIZE
 * @usage
 *   const xml = toCsdl(descriptor, 'https://…/v1/odata/alice/pkg');
 *   const q = parseQuery(searchParams, resource.schema);
 *   if (!q.ok) return 501;
 *   const page = applyQueryPaged(rows, q.value, schema);
 *   if (page.next) body['@odata.nextLink'] = nextLinkFor(entitySetUrl, searchParams, page.next, contentHash);
 * @version-history
 *   2026-12-24 — rowMatcher: the same comparison for a file while it is read (table-file/survey.ts).
 *   2026-12-23 — The search is shared with the rows endpoint (./search.ts): parseFilter, parseOrderby,
 *     parseSelect and searchRows. A value is read as its column's type and one that does not fit is
 *     refused; a date needs no quotes; tolower(column) compares without letter case; a quoted value may
 *     contain " and "; an empty cell is neither greater nor smaller than a value; two times compare as
 *     moments, whatever offset they carry.
 *   2026-12-14 -- $orderby takes at most 32 sort keys (more is 400), a key named twice counts once,
 *     and all keys sort in one pass. One URL with thousands of keys used to run one full sort of the
 *     table per key (security audit 2026-12, F-e30217dd02).
 *   2026-10-15 — Server-driven paging: applyQueryPaged caps a response at ODATA_PAGE_SIZE rows and says where the rest is, and nextLinkFor builds the @odata.nextLink ($skip, the remaining $top, the pinned version) (feature-list audit #151, #193).
 *   v1.0.0 -- 2026-08-15 -- Initial (TARGET-063 vaihe 1, the OData surface).
 */
import type { Descriptor, DescriptorResource, FieldType, TableSchema } from './contract.js';

/** Every system query option this implementation honours. Anything else is refused by name. */
export const ODATA_SUPPORTED = ['$select', '$top', '$skip', '$filter', '$orderby', '$count', '$format'] as const;

/** The most sort keys one `$orderby` takes. A report sorts by a few columns; more is refused with 400. */
export const ODATA_MAX_ORDERBY = 32;

/** Frictionless type → EDM primitive. The one mapping; nothing else decides an OData type. */
const EDM: Record<FieldType, string> = {
    string: 'Edm.String',
    integer: 'Edm.Int64',
    number: 'Edm.Double',
    boolean: 'Edm.Boolean',
    date: 'Edm.Date',
    datetime: 'Edm.DateTimeOffset',
    any: 'Edm.String',
};

/** The synthetic key. A CSV row has no identity of its own, and OData requires an entity key — so
 *  one is supplied rather than a natural column being promoted to a role it cannot fill. It is the
 *  row's ordinal WITHIN THIS IMMUTABLE VERSION, which is stable precisely because the version is. */
export const ROW_KEY = 'RowId';

/** XML text, escaped. A field name comes from the producer's data, so it is not trusted markup. */
function xml(s: string): string {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** A CSDL identifier: letters, digits and underscore, not starting with a digit. A column called
 *  `first name` or `2026` is legal in a CSV and illegal here, so it is mapped rather than rejected —
 *  and the mapping is recorded in the descriptor's own field name, which does not change. */
export function edmName(raw: string): string {
    const cleaned = String(raw).replace(/[^A-Za-z0-9_]/g, '_');
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : (cleaned || '_');
}

/**
 * The CSDL v4 document (`$metadata`) for one package version.
 *
 * `Nullable="true"` on every property except the key, deliberately: a Table Schema's `primaryKey` is
 * the only statement anybody made about required-ness, and claiming a column is non-nullable because
 * it happened to be full in this version would be a promise the next version breaks.
 */
export function toCsdl(descriptor: Descriptor, namespace: string): string {
    // A CSDL namespace is a DOTTED identifier ("AIMEAT.shortages"), so each segment is sanitised and
    // the dots survive. Running edmName over the whole string turned the separator into an
    // underscore, and the EntitySet then named a type in a namespace nobody had declared.
    const ns = String(namespace).split('.').map(edmName).join('.');
    const types = descriptor.resources.map(r => entityType(r, ns)).join('\n');
    const sets = descriptor.resources
        .map(r => `        <EntitySet Name="${xml(edmName(r.name))}" EntityType="${xml(ns)}.${xml(edmName(r.name))}"/>`)
        .join('\n');
    return `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="${xml(ns)}" xmlns="http://docs.oasis-open.org/odata/ns/edm">
${types}
      <EntityContainer Name="Container">
${sets}
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>
`;
}

function entityType(resource: DescriptorResource, _ns: string): string {
    const props = resource.schema.fields
        .map(f => `        <Property Name="${xml(edmName(f.name))}" Type="${EDM[f.type] ?? 'Edm.String'}" Nullable="true"/>`)
        .join('\n');
    return `      <EntityType Name="${xml(edmName(resource.name))}">
        <Key><PropertyRef Name="${ROW_KEY}"/></Key>
        <Property Name="${ROW_KEY}" Type="Edm.Int64" Nullable="false"/>
${props}
      </EntityType>`;
}

// ── The query language, the readable subset of it ────────────────────────────────────────────────

export interface FilterNode {
    field: string;
    op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'contains' | 'startswith' | 'endswith';
    value: string | number | boolean | null;
    /** tolower(field): the cell is compared in lowercase. */
    lower?: boolean;
    /** Compare the day the cell names (its first ten characters), so a period includes its whole last day. */
    day?: boolean;
}

export interface ParsedQuery {
    select?: string[];
    top?: number;
    skip: number;
    /** ANDed together. `or` is not supported, and saying so is the point — see the file header. */
    filters: FilterNode[];
    orderby: Array<{ field: string; desc: boolean }>;
    count: boolean;
}

export type ParseResult =
    | { ok: true; value: ParsedQuery }
    | { ok: false; code: 'NOT_IMPLEMENTED' | 'BAD_REQUEST'; message: string };

const COMPARISON = /^\s*(.+?)\s+(eq|ne|gt|ge|lt|le)\s+(.+?)\s*$/;
const FUNCTION = /^\s*(contains|startswith|endswith)\s*\(\s*(.+?)\s*,\s*('(?:[^']|'')*'|[^,]+?)\s*\)\s*$/;
const LOWER = /^tolower\s*\(\s*(.+?)\s*\)$/;
/** A date or a time as OData writes it, without quotes. */
const DATE_LITERAL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** An OData literal: a quoted string (with '' for an embedded quote), a number, a date, true/false, null. */
function literal(raw: string): string | number | boolean | null | undefined {
    const s = raw.trim();
    if (/^'.*'$/s.test(s)) return s.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
    if (/^-?\d*\.\d+([eE][+-]?\d+)?$/.test(s)) return parseFloat(s);
    if (DATE_LITERAL.test(s)) return s;
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null') return null;
    return undefined;   // not a literal this implementation reads
}

/** Every column of a table under the name its schema gives it and the name the OData metadata publishes. */
export function columnsByName(schema: TableSchema): Map<string, string> {
    const names = new Map(schema.fields.map(f => [edmName(f.name), f.name]));
    for (const f of schema.fields) names.set(f.name, f.name);
    names.set(ROW_KEY, ROW_KEY);
    return names;
}

const typesOf = (schema: TableSchema): Map<string, FieldType> =>
    new Map([...schema.fields.map(f => [f.name, f.type] as const), [ROW_KEY, 'integer' as const]]);

type Refused = { ok: false; code: 'NOT_IMPLEMENTED' | 'BAD_REQUEST'; message: string };
const bad = (message: string): Refused => ({ ok: false, code: 'BAD_REQUEST', message });

/**
 * A compared value as its column's type, or undefined when it is none. A number column compared with
 * '10' as text would put 9 after it, so a quoted number is read as the number, and a word is refused.
 */
function asColumnType(value: string | number | boolean | null, raw: string, type: FieldType | undefined): string | number | boolean | null | undefined {
    if (value === null) return null;
    switch (type) {
        case 'integer':
        case 'number': {
            const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
            return Number.isFinite(n) ? n : undefined;
        }
        case 'boolean':
            if (typeof value === 'boolean') return value;
            return value === 'true' ? true : value === 'false' ? false : undefined;
        case 'date':
        case 'datetime': {
            const t = String(value).trim().replace(' ', 'T');
            if (!DATE_LITERAL.test(t) || !Number.isFinite(momentOf(t))) return undefined;
            return type === 'date' ? t.slice(0, 10) : t;
        }
        // Text: the characters as they were written, so 001000 stays 001000.
        case 'string': return typeof value === 'string' ? value : raw.trim();
        default: return value;
    }
}

/** `$select`, as the real column names. */
export function parseSelect(columns: string[], names: Map<string, string>, option = '$select'): { ok: true; value: string[] } | Refused {
    const out: string[] = [];
    for (const one of columns.map(s => String(s).trim()).filter(Boolean)) {
        const real = names.get(one);
        if (!real) return bad(`${option} names no such property: ${one}`);
        out.push(real);
    }
    return { ok: true, value: out };
}

/** `$orderby`: comma-separated columns, each with an optional asc or desc. */
export function parseOrderby(raw: string, names: Map<string, string>, option = '$orderby'): { ok: true; value: ParsedQuery['orderby'] } | Refused {
    const clauses = raw.split(',').map(s => s.trim()).filter(Boolean);
    // The number of sort keys is bounded, because the feed is open to a caller with no credential
    // on a public package and every key is work over the whole table (security audit 2026-12,
    // F-e30217dd02: thousands of repeated keys in one URL held the event loop).
    if (clauses.length > ODATA_MAX_ORDERBY) return bad(`${option} takes at most ${ODATA_MAX_ORDERBY} sort keys, got ${clauses.length}.`);
    const seen = new Set<string>();
    const out: ParsedQuery['orderby'] = [];
    for (const clause of clauses) {
        const cut = clause.search(/\s\S*$/);
        const last = cut < 0 ? '' : clause.slice(cut).trim();
        const dir = last === 'asc' || last === 'desc' ? last : '';
        const field = dir ? clause.slice(0, cut).trim() : clause;
        const real = names.get(field);
        if (!real) {
            return last && names.has(clause.slice(0, cut).trim())
                ? bad(`${option} direction must be asc or desc, got "${last}"`)
                : bad(`${option} names no such property: ${field}`);
        }
        // A field named a second time changes no order: the first key already decided every
        // pair the second one could, so it is dropped.
        if (seen.has(real)) continue;
        seen.add(real);
        out.push({ field: real, desc: dir === 'desc' });
    }
    return { ok: true, value: out };
}

/** `$filter`: clauses joined by `and`. */
export function parseFilter(
    filter: string, schema: TableSchema, option = '$filter', names: Map<string, string> = columnsByName(schema),
): { ok: true; value: FilterNode[] } | Refused {
    // The filter is untrusted URL input, and the clause regexes above (COMPARISON/FUNCTION, with
    // `\s+…\s+` and `.+?…\s*$`) plus the `\s+and\s+` split can backtrack polynomially on a value
    // padded with whitespace (CodeQL js/polynomial-redos, AI-triage 2026-08-23). A real OData
    // filter is short; cap the length so the backtracking is bounded to a trivial constant.
    if (filter.length > 2048) return bad(`${option} is too long (max 2048 characters).`);
    // Every quoted value is taken out first and put back per clause, so `name eq 'salt and pepper'` is
    // one clause and `name eq 'or'` is data rather than an operator.
    const quoted: string[] = [];
    // Outside the quotes a run of whitespace is one space, so no clause regex has a run to backtrack over.
    const bare = filter.replace(/'(?:[^']|'')*'/g, m => `'${quoted.push(m) - 1}'`).replace(/\s+/g, ' ').trim();
    const restore = (s: string): string => s.replace(/'(\d+)'/g, (_m, i: string) => quoted[Number(i)] ?? '');
    // `or` and `not` get their OWN refusal, ahead of everything else, because the split below is
    // on `and`: an `or` left in would be silently torn into two ANDed clauses and match FEWER
    // rows than asked for, with no symptom at all.
    if (/\bor\b/i.test(bare) || /\bnot\b/i.test(bare)) {
        return {
            ok: false, code: 'NOT_IMPLEMENTED',
            message: `${option} supports \`field op value\` clauses joined by \`and\`, plus contains(), `
                + 'startswith() and endswith(). `or` and `not` are not implemented. Refused rather '
                + 'than partly applied: a filter this server half-understood would return the wrong '
                + 'rows and look like an answer.',
        };
    }
    const types = typesOf(schema);
    const out: FilterNode[] = [];
    // Anything else fails per CLAUSE, which is where the message can name the offending text.
    for (const clause of bare.split(/ and /i)) {
        const node = parseClause(restore(clause), names, types, option);
        if ('message' in node) return node;
        out.push(node);
    }
    return { ok: true, value: out };
}

/**
 * Read the system query options, refusing everything not understood.
 *
 * The `edmName` mapping runs in both directions here: a client saw `first_name` in the metadata and
 * sends `$filter=first_name eq 'x'`, while the row still holds `first name`. Resolving through the
 * schema means the client only ever has to know the names the metadata gave it.
 */
export function parseQuery(params: URLSearchParams, schema: TableSchema): ParseResult {
    // Every field, addressable by the name the metadata published and by its own.
    const names = columnsByName(schema);

    for (const key of params.keys()) {
        if (!key.startsWith('$')) continue;   // a custom parameter is the caller's business
        if (!(ODATA_SUPPORTED as readonly string[]).includes(key)) {
            return {
                ok: false, code: 'NOT_IMPLEMENTED',
                message: `${key} is not implemented on this feed. Supported: ${ODATA_SUPPORTED.join(', ')}. `
                    + 'It is refused rather than ignored, because an ignored query option returns more rows '
                    + 'than you asked for and looks like an answer.',
            };
        }
    }

    const out: ParsedQuery = { skip: 0, filters: [], orderby: [], count: false };

    const select = params.get('$select');
    if (select) {
        const got = parseSelect(select.split(','), names);
        if (!got.ok) return got;
        out.select = got.value;
    }

    for (const [name, target] of [['$top', 'top'], ['$skip', 'skip']] as const) {
        const raw = params.get(name);
        if (raw === null) continue;
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) {
            return { ok: false, code: 'BAD_REQUEST', message: `${name} must be a non-negative integer, got "${raw}"` };
        }
        if (target === 'top') out.top = n; else out.skip = n;
    }

    const count = params.get('$count');
    if (count !== null) {
        if (count !== 'true' && count !== 'false') {
            return { ok: false, code: 'BAD_REQUEST', message: `$count must be true or false, got "${count}"` };
        }
        out.count = count === 'true';
    }

    const orderby = params.get('$orderby');
    if (orderby) {
        const got = parseOrderby(orderby, names);
        if (!got.ok) return got;
        out.orderby = got.value;
    }

    const filter = params.get('$filter');
    if (filter) {
        const got = parseFilter(filter, schema);
        if (!got.ok) return got;
        out.filters = got.value;
    }

    return { ok: true, value: out };
}

function parseClause(clause: string, names: Map<string, string>, types: Map<string, FieldType>, option: string): FilterNode | Refused {
    const fn = FUNCTION.exec(clause);
    const cmp = fn ? null : COMPARISON.exec(clause);
    if (!fn && !cmp) {
        return {
            ok: false, code: 'NOT_IMPLEMENTED',
            message: `${option} clause not understood: "${clause.trim()}". This feed reads `
                + '`field eq|ne|gt|ge|lt|le value` and contains/startswith/endswith(field, \'value\'), joined by `and`. '
                + 'tolower(field) compares in lowercase.',
        };
    }
    const [given, op, raw] = fn ? [fn[2], fn[1], fn[3]] : [cmp![1], cmp![2], cmp![3]];
    const lowered = names.has(given) ? null : LOWER.exec(given);
    const real = names.get(lowered ? lowered[1] : given);
    if (!real) {
        // year(reported) eq 2026: a function this feed does not have, which is not a missing column.
        return /\(/.test(given) && !lowered
            ? { ok: false, code: 'NOT_IMPLEMENTED', message: `${option} clause not understood: "${clause.trim()}". The one function on a column is tolower().` }
            : bad(`${option} names no such property: ${lowered ? lowered[1] : given}`);
    }
    const value = literal(raw);
    if (value === undefined) return bad(`${option} value not understood: ${raw}. Text goes in single quotes.`);
    const lower = lowered ? { lower: true } : {};
    if (fn || lowered) return { field: real, op: op as FilterNode['op'], value: value === null ? null : typeof value === 'string' ? value : raw.trim(), ...lower };
    const type = types.get(real);
    const typed = asColumnType(value, raw, type);
    if (typed === undefined) return bad(`${option}: "${real}" holds ${type === 'integer' || type === 'number' ? 'numbers' : type === 'boolean' ? 'true or false' : 'dates (YYYY-MM-DD)'}, and ${raw} is none.`);
    return { field: real, op: op as FilterNode['op'], value: typed };
}

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '';

/** A date or a time as a moment. A time with no offset is read as UTC, so every node answers the same. */
function momentOf(v: unknown): number {
    const t = String(v).trim().replace(' ', 'T');
    return Date.parse(t.length > 10 && !/(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? `${t}Z` : t);
}

/** Comparable form: a date string sorts and compares correctly as a string because it is ISO 8601. */
function cmpValue(a: unknown, b: unknown, type?: FieldType): number {
    if (isEmpty(a)) return isEmpty(b) ? 0 : -1;
    if (isEmpty(b)) return 1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a); const y = String(b);
    // Two times in the same form (…Z, equally long) compare as text; any other pair as moments.
    if (type === 'datetime' && !(x.length === y.length && x.endsWith('Z') && y.endsWith('Z'))) {
        const m = momentOf(x) - momentOf(y);
        if (Number.isFinite(m)) return m;
    }
    return x < y ? -1 : x > y ? 1 : 0;
}

function matches(row: Record<string, unknown>, f: FilterNode, type: FieldType | undefined): boolean {
    const cell = row[f.field];
    const v = f.day && !isEmpty(cell) ? String(cell).slice(0, 10) : f.lower && !isEmpty(cell) ? String(cell).toLowerCase() : cell;
    const as = f.day ? undefined : type;
    switch (f.op) {
        case 'eq': return cmpValue(v, f.value, as) === 0;
        case 'ne': return cmpValue(v, f.value, as) !== 0;
        case 'contains': return String(v ?? '').includes(String(f.value));
        case 'startswith': return String(v ?? '').startsWith(String(f.value));
        case 'endswith': return String(v ?? '').endsWith(String(f.value));
        default:
    }
    // An empty cell is neither greater nor smaller than a value (OData v4 Part 2, 5.1.1.1).
    if (isEmpty(v) || isEmpty(f.value)) return false;
    const c = cmpValue(v, f.value, as);
    return f.op === 'gt' ? c > 0 : f.op === 'ge' ? c >= 0 : f.op === 'lt' ? c < 0 : c <= 0;
}

/** Whether one row passes every condition. Its cells are typed as the schema says. */
export function rowMatcher(filters: readonly FilterNode[], schema: TableSchema): (row: Record<string, unknown>) => boolean {
    const types = typesOf(schema);
    return row => filters.every(f => matches(row, f, types.get(f.field)));
}

export interface QueryPage {
    rows: Array<Record<string, unknown>>;
    /** Rows matching the filter, BEFORE $top/$skip — what `$count=true` reports. */
    matched: number;
}

/**
 * The rows that pass every condition, in the asked order, one window of them, under the table's own
 * column names. The one place a condition is applied: the OData feed and ./search.ts both end here.
 */
export function searchRows(rows: Array<Record<string, unknown>>, q: ParsedQuery, schema: TableSchema): QueryPage {
    const types = typesOf(schema);
    let out = rows;
    for (const f of q.filters) { const type = types.get(f.field); out = out.filter(r => matches(r, f, type)); }
    const matched = out.length;
    // One sort with every key in turn: the first key that tells two rows apart decides their order.
    // It used to be one full sort per key, last key first, which gave the same order at one sort's
    // cost per key.
    if (q.orderby.length > 0) {
        const keys = q.orderby.map(o => ({ ...o, type: types.get(o.field) }));
        out = [...out].sort((a, b) => {
            for (const o of keys) {
                const c = cmpValue(a[o.field], b[o.field], o.type);
                if (c !== 0) return o.desc ? -c : c;
            }
            return 0;
        });
    }
    return { rows: out.slice(q.skip, q.top === undefined ? undefined : q.skip + q.top), matched };
}

/**
 * Apply the parsed query. `RowId` is assigned before filtering, so a row keeps the same key whatever
 * a client asks for — a key that shifted with the query would make the entity identity meaningless.
 */
export function applyQuery(rows: Array<Record<string, unknown>>, q: ParsedQuery, schema: TableSchema): QueryPage {
    const page = searchRows(rows.map((r, i) => ({ [ROW_KEY]: i, ...r })), q, schema);
    const { matched } = page;
    let out = page.rows;

    if (q.select) {
        const keep = new Set([ROW_KEY, ...q.select]);
        out = out.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))));
    }
    // Property names go back out as the metadata published them, which is what the client asked with.
    const rename = new Map(schema.fields.map(f => [f.name, edmName(f.name)]));
    return {
        rows: out.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [rename.get(k) ?? k, v]))),
        matched,
    };
}

/** The most rows one feed response carries. A larger answer is split into pages, each pointing at
 *  the next with `@odata.nextLink`, which Excel, Power BI and Tableau follow by themselves. */
export const ODATA_PAGE_SIZE = 5000;

/** Where the rest of the answer starts: the `$skip` and the `$top` still owed, if one was asked. */
export interface NextPage { skip: number; top?: number }

export interface PagedQueryPage extends QueryPage {
    /** Null when this page ends the answer the client asked for. */
    next: NextPage | null;
}

/**
 * applyQuery with server-driven paging (OData v4 Part 1, 11.2.6.7). A response never carries more
 * than `pageSize` rows; when the client's answer is longer, `next` says where the following page
 * starts. Without it a client got the first window of a large table and nothing to say the table
 * went on, and put part of the table in a report as if it were the whole.
 */
export function applyQueryPaged(
    rows: Array<Record<string, unknown>>, q: ParsedQuery, schema: TableSchema, pageSize: number = ODATA_PAGE_SIZE,
): PagedQueryPage {
    const take = q.top === undefined ? pageSize : Math.min(q.top, pageSize);
    const page = applyQuery(rows, { ...q, top: take }, schema);
    const end = q.skip + take;
    const owedMore = q.top === undefined || q.top > take;
    const next = owedMore && end < page.matched
        ? { skip: end, ...(q.top !== undefined ? { top: q.top - take } : {}) }
        : null;
    return { ...page, next };
}

/**
 * The `@odata.nextLink` for the following page: the same request with `$skip` moved on, `$top`
 * reduced by what this page carried, and `version` pinned to the content hash this page was read
 * from, so every page of one answer comes from the same rows even if a new version is published
 * while the client is still paging.
 */
export function nextLinkFor(entitySetUrl: string, params: URLSearchParams, next: NextPage, contentHash: string): string {
    const p = new URLSearchParams(params);
    p.set('$skip', String(next.skip));
    if (next.top !== undefined) p.set('$top', String(next.top)); else p.delete('$top');
    p.set('version', contentHash);
    return `${entitySetUrl}?${p.toString()}`;
}
