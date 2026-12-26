/**
 * @file test/helpers/stranger-pairs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asks the node the same question twice, once with the id of a thing that exists and is
 *   closed to the caller and once with an id nobody has, and says where the two answers differ after
 *   the ids are masked. The questions are not written by hand: the REST ones are every operation of
 *   openapi.yaml under the kind's paths, with a body made from its own request schema, and the MCP
 *   ones are every tool the session lists whose input names the kind. A route or a tool added later
 *   is asked too.
 *
 *   What is compared is what the caller reads: the status, the content type and the whole body. The
 *   request id, the times and the sizes of a header are not part of it.
 * @structure Operation · Difference · operationsUnder · restPairs · mcpPairs · resourcePair · answerOf · sampleOf
 * @usage const ops = operationsUnder(await contract(), (p) => p.startsWith('/v1/boards/{boardId}'));
 *   const diffs = await restPairs(ops, { params: (id) => ({ boardId: id }), real, made, token });
 * @version-history
 *   2026-12-26 -- masked() masks expires_in: it counts the seconds, so two reads of one waiting request differed.
 *   2026-12-26 -- masked() and Tool are exported: the suites of phase 3 share one runner (test/helpers/stranger/kind.ts).
 *   2026-12-25 -- Initial (consumer accounts phase 1, row 7).
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { BASE } from './harness.js';
import { callTool, mcpRpc, type McpSession } from './mcp-session.js';

/** One operation of the contract, with the names of its query parameters and of its body's top fields, and with the body its schema requires. */
export interface Operation { method: string; path: string; body: unknown; query: string[]; fields: string[] }

/** One question whose two answers are not the same. */
export interface Difference { what: string; real: string; made: string }

type Json = Record<string, any>;

let loaded: Json | null = null;
/** The contract, read once per suite. */
export function contract(): Json {
    loaded ??= parse(readFileSync(new URL('../../../openapi.yaml', import.meta.url), 'utf8')) as Json;
    return loaded;
}

function resolved(doc: Json, node: any): any {
    let at = node;
    for (let i = 0; at?.$ref && i < 10; i++) at = (at.$ref as string).slice(2).split('/').reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], doc as any);
    return at;
}

/** A value the schema accepts, the required fields only. `known` gives the value of a field by its name. */
export function sampleOf(doc: Json, raw: any, known: Record<string, unknown> = {}, name = '', depth = 0): unknown {
    const s = resolved(doc, raw);
    if (name in known) return known[name];
    if (!s || depth > 6) return 'x';
    if (s.const !== undefined) return s.const;
    if (Array.isArray(s.enum)) return s.enum[0];
    const one = s.oneOf ?? s.anyOf;
    if (Array.isArray(one)) return sampleOf(doc, one[0], known, name, depth + 1);
    if (Array.isArray(s.allOf)) return Object.assign({}, ...s.allOf.map((p: any) => sampleOf(doc, p, known, '', depth + 1)));
    const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') : s.type;
    if (type === 'object' || s.properties) {
        const out: Json = {};
        const required = new Set<string>(s.required ?? []);
        for (const [k, v] of Object.entries(s.properties ?? {})) if (required.has(k) || k in known) out[k] = sampleOf(doc, v, known, k, depth + 1);
        return out;
    }
    if (type === 'array') return s.minItems ? [sampleOf(doc, s.items, known, '', depth + 1)] : [];
    if (type === 'integer' || type === 'number') return s.minimum ?? 1;
    if (type === 'boolean') return true;
    if (s.format === 'date-time') return '2026-12-25T10:00:00.000Z';
    if (s.format === 'email') return 'someone@example.com';
    return 'x'.padEnd(s.minLength ?? 1, 'x');
}

/** Every operation whose path `under` accepts. `known` fills body fields by name (a workspace id, for one). */
export function operationsUnder(doc: Json, under: (path: string, method: string) => boolean, known: Record<string, unknown> = {}): Operation[] {
    const out: Operation[] = [];
    for (const [path, item] of Object.entries(doc.paths as Json)) {
        for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
            const op = (item as Json)[method];
            if (!op || !under(path, method)) continue;
            const schema = resolved(doc, op.requestBody)?.content?.['application/json']?.schema;
            const query = [...((item as Json).parameters ?? []), ...(op.parameters ?? [])].map((p: any) => resolved(doc, p))
                .filter((p: any) => p?.in === 'query').map((p: any) => p.name as string);
            out.push({ method: method.toUpperCase(), path, body: schema ? sampleOf(doc, schema, known) : undefined, query, fields: Object.keys(resolved(doc, schema)?.properties ?? {}) });
        }
    }
    return out;
}

/** What a caller reads, with the asked id and the parts that change on every answer masked. */
export function masked(text: string, ids: string[]): string {
    let out = text;
    for (const id of [...ids].sort((a, b) => b.length - a.length)) {
        for (const form of new Set([id, encodeURIComponent(id)])) out = out.split(form).join('<id>');
    }
    return out
        .replace(/"(request_id|requestId|timestamp|generated_at|as_of|now|checked_at)":\s*"[^"]*"/g, '"$1":"-"')
        // The seconds that are left count down between two reads of one thing.
        .replace(/"expires_in":\s*\d+/g, '"expires_in":0')
        .replace(/req-[\w-]{8,}/g, 'req')
        .replace(/nonce[-="]+[\w+/=-]+/g, 'nonce')
        .replace(/\/v1\/upload\/[\w.-]+/g, '/v1/upload/<ticket>')
        .replace(/"(tracking_code|trackingCode|consent_id|upload_id|etag)":\s*"[^"]*"/g, '"$1":"-"')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
}

/** What answerOf gives when a limiter of a long window refused: such an answer says nothing about the thing. */
export const LIMITED = '429 limited';

/** One request, and what it answered. A 429 of the node's own rate limit is asked again, unless its window is minutes long. */
export async function answerOf(method: string, path: string, ids: string[], opts: { token?: string; body?: unknown; accept?: string } = {}): Promise<string> {
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            method, redirect: 'manual',
            headers: {
                ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
                ...(opts.accept ? { Accept: opts.accept } : {}),
            },
            ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });
        const text = await res.text();
        if (res.status === 429 && Number(/per (\d+)s\./.exec(text)?.[1] ?? 0) > 60) return LIMITED;
        if (res.status === 429 && attempt < 8) { await new Promise((r) => setTimeout(r, 1200)); continue; }
        return masked(`${res.status} ${(res.headers.get('content-type') ?? '').split(';')[0]} ${res.headers.get('location') ?? ''} ${text}`, ids);
    }
}

export interface PairAsk {
    /** The closed thing's id, and an id of the same form that nobody has. */
    real: string; made: string;
    /** Every other form either id is written in, masked as well. */
    also?: string[];
    /** The path parameters for one of the two ids. */
    params: (id: string) => Record<string, string>;
    /** The query for one of the two ids. */
    query?: (id: string) => Record<string, string>;
    /** Body fields for one of the two ids, over the schema's own. */
    body?: (id: string) => Record<string, unknown>;
    /** What one operation (`POST /v1/x/{id}`) is asked with, over the three above: a body its handler accepts, a part's id. */
    fill?: (id: string) => Record<string, Fill>;
    token?: string;
}

/** The parameters, query and body of one operation. A body here replaces the one made from the schema. */
export interface Fill { params?: Record<string, string>; query?: Record<string, string>; body?: unknown }

/** Ask every operation twice and return the ones that tell the two ids apart. */
export async function restPairs(ops: Operation[], ask: PairAsk): Promise<Difference[]> {
    const out: Difference[] = [];
    const ids = [ask.real, ask.made, ...(ask.also ?? [])];
    for (const op of ops) {
        const answers: string[] = [];
        for (const id of [ask.real, ask.made]) {
            const own = ask.fill?.(id)[`${op.method} ${op.path}`];
            const params = { ...ask.params(id), ...own?.params };
            const path = op.path.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(params[k] ?? 'x'));
            const query = new URLSearchParams({ ...ask.query?.(id), ...own?.query });
            const body = own?.body !== undefined ? own.body : op.body === undefined ? undefined
                : ask.body && op.body && typeof op.body === 'object' && !Array.isArray(op.body) ? { ...(op.body as Json), ...ask.body(id) } : op.body;
            answers.push(await answerOf(op.method, `${path}${query.size ? `?${query}` : ''}`, ids, { ...(ask.token ? { token: ask.token } : {}), ...(body !== undefined ? { body } : {}) }));
        }
        if (answers.includes(LIMITED)) { console.log(`    not compared, a rate limit answered: ${op.method} ${op.path}`); continue; }
        if (answers[0] !== answers[1]) out.push({ what: `${op.method} ${op.path}`, real: answers[0]!, made: answers[1]! });
    }
    return out;
}

export interface Tool { name: string; inputSchema: Json }

/** Every tool the session lists, with its input schema. */
export async function toolsOf(session: McpSession): Promise<Tool[]> {
    const out: Tool[] = [];
    let cursor: string | undefined;
    do {
        const body = await mcpRpc(session, 'tools/list', cursor ? { cursor } : {});
        out.push(...(body?.result?.tools ?? []));
        cursor = body?.result?.nextCursor;
    } while (cursor);
    return out;
}

/**
 * Call every tool of `tools` that takes the kind twice, once per action when it has one, and return the
 * questions that tell the two ids apart. `args` answers the arguments that name the kind for one id, or null when the tool does not
 * take the kind; the tool's other required arguments come from its own schema.
 */
export async function mcpPairs(
    session: McpSession, tools: Tool[],
    ask: { real: string; made: string; also?: string[]; args: (tool: Tool, id: string) => Json | null; skip?: (name: string) => boolean },
): Promise<{ asked: number; differences: Difference[] }> {
    const out: Difference[] = [];
    let asked = 0;
    const ids = [ask.real, ask.made, ...(ask.also ?? [])];
    for (const tool of tools) {
        if (ask.skip?.(tool.name)) continue;
        // A tool with an `action` is one question per action: each has its own path through the code.
        const actions: Array<string | undefined> = tool.inputSchema.properties?.action?.enum ?? [undefined];
        for (const action of actions) {
            const answers: string[] = [];
            for (const id of [ask.real, ask.made]) {
                const args = ask.args(tool, id);
                if (!args) break;
                const given = { ...args, ...(action !== undefined ? { action } : {}) };
                const base = sampleOf(tool.inputSchema, tool.inputSchema, given) as Json;
                const r = await callTool(session, tool.name, { ...base, ...given });
                answers.push(masked(`${r.isError ? 'refused' : 'answered'} ${r.text}`, ids));
            }
            if (answers.length < 2) break;
            asked++;
            if (answers[0] !== answers[1]) out.push({ what: `${tool.name}${action === undefined ? '' : ` ${action}`}`, real: answers[0]!, made: answers[1]! });
        }
    }
    return { asked, differences: out };
}

/** Read an MCP resource twice, and say where the two answers differ. */
export async function resourcePair(session: McpSession, uri: (id: string) => string, ask: { real: string; made: string; also?: string[] }): Promise<Difference[]> {
    const ids = [ask.real, ask.made, ...(ask.also ?? [])];
    const read = async (id: string): Promise<string> => {
        const body = await mcpRpc(session, 'resources/read', { uri: uri(id) });
        return masked(JSON.stringify(body?.result ?? body?.error), ids);
    };
    const [real, made] = [await read(ask.real), await read(ask.made)];
    return real === made ? [] : [{ what: `resource ${uri('<id>')}`, real, made }];
}

/** The differences as lines a failing test prints. */
export function told(diffs: Difference[]): string {
    return diffs.map((d) => `\n      ${d.what}\n        real: ${d.real.slice(0, 260)}\n        made: ${d.made.slice(0, 260)}`).join('');
}
