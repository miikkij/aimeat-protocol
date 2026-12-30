/**
 * @file scripts/check-openapi-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every field a JSON request body can carry has a type and a size in openapi.yaml.
 *
 *   WHY. The node checks a signed-in caller's body against the contract (middleware/openapi-body-guard.ts),
 *   and for more than half of its writing routes that is the only check there is. On 2026-12-30 about
 *   3,100 fields had no size there, so a name could be as long as the request body allows (Jouni,
 *   2026-12-30: every input has a type and a size of its own). They were given one the same day, so
 *   there is no baseline.
 *
 *   WHAT COUNTS. In the schema of every `application/json` request body, shared schemas included:
 *     - a string has maxLength, enum, const, or a format of a fixed shape (date, date-time, time, uuid,
 *       ipv4, ipv6);
 *     - a list has maxItems;
 *     - a number has a highest and a lowest value (or enum, const);
 *     - an object whose field names are the caller's own (additionalProperties, or no named field) has
 *       maxProperties.
 *   A whole document (an app's page, a file as base64, free JSON) is as large as the request body limit
 *   allows, and says so with `x-aimeat-length: body`.
 * @structure unboundedIn(doc) · main()
 * @usage cd aimeat && pnpm check:openapi-limits
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial, at zero (security review portion 98).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

const METHODS = ['post', 'put', 'patch', 'delete'] as const;
const FIXED_FORMATS = new Set(['date', 'date-time', 'time', 'uuid', 'ipv4', 'ipv6']);
const COMBINING = ['allOf', 'oneOf', 'anyOf'] as const;

export interface Unbounded { where: string; needs: string }

/** The fields of the request bodies that have no size, each named by its place in the document. */
export function unboundedIn(doc: Json): Unbounded[] {
    const found = new Map<string, string>();
    const seen = new Set<unknown>();

    const resolve = (ref: string): unknown => ref.replace(/^#\//, '').split('/')
        .reduce<unknown>((n, p) => (isObject(n) ? n[p.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), doc);

    /** `inherited`: the size the schema around a combination already gives. */
    const walk = (raw: unknown, where: string, inherited: Json = {}): void => {
        if (!isObject(raw)) return;
        if (typeof raw.$ref === 'string') { walk(resolve(raw.$ref), raw.$ref, inherited); return; }
        if (seen.has(raw)) return;
        seen.add(raw);
        const s: Json = { ...inherited, ...raw };
        const types = ([] as unknown[]).concat(s.type ?? []);
        const settled = s['x-aimeat-length'] === 'body' || Array.isArray(s.enum) || s.const !== undefined;
        if (!settled) {
            if (types.includes('string') && s.maxLength === undefined && !FIXED_FORMATS.has(String(s.format))) found.set(where, 'maxLength');
            if (types.includes('array') && s.maxItems === undefined) found.set(where, 'maxItems');
            if (types.includes('number') || types.includes('integer')) {
                if (s.maximum === undefined && s.exclusiveMaximum === undefined) found.set(where, 'maximum');
                else if (s.minimum === undefined && s.exclusiveMinimum === undefined) found.set(where, 'minimum');
            }
            const named = isObject(s.properties) || COMBINING.some(k => Array.isArray(s[k]));
            const open = isObject(s.additionalProperties) || (types.includes('object') && !named && s.additionalProperties !== false);
            if (open && s.maxProperties === undefined) found.set(where, 'maxProperties');
        }
        for (const [name, p] of Object.entries(isObject(s.properties) ? s.properties : {})) walk(p, `${where}/properties/${name}`);
        walk(s.items, `${where}/items`);
        for (const [i, p] of (Array.isArray(s.prefixItems) ? s.prefixItems : []).entries()) walk(p, `${where}/prefixItems/${i}`);
        walk(s.additionalProperties, `${where}/additionalProperties`);
        const size: Json = {};
        for (const k of ['maxLength', 'maxItems', 'maximum', 'minimum', 'maxProperties', 'x-aimeat-length']) if (s[k] !== undefined) size[k] = s[k];
        for (const k of COMBINING) for (const [i, p] of (Array.isArray(s[k]) ? s[k] as unknown[] : []).entries()) walk(p, `${where}/${k}/${i}`, size);
    };

    for (const [route, item] of Object.entries(isObject(doc.paths) ? doc.paths : {})) {
        for (const method of METHODS) {
            const op = isObject(item) ? item[method] : undefined;
            let body = isObject(op) ? op.requestBody : undefined;
            if (isObject(body) && typeof body.$ref === 'string') body = resolve(body.$ref);
            const content = isObject(body) && isObject(body.content) ? body.content['application/json'] : undefined;
            if (isObject(content)) walk(content.schema, `${method.toUpperCase()} ${route}`);
        }
    }
    return [...found].map(([where, needs]) => ({ where, needs }));
}

function main(): void {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'openapi.yaml');
    const missing = unboundedIn(parse(readFileSync(file, 'utf8')) as Json);
    if (!missing.length) {
        console.log('✓ every field of every JSON request body in openapi.yaml has a type and a size');
        return;
    }
    for (const m of missing) console.log(`✗ ${m.where}: no ${m.needs}`);
    console.log(`\n${missing.length} field(s) of a request body have no size in openapi.yaml.`);
    console.log('Give each one the limit its route has, or the one of its kind in src/models/input-limits.ts.');
    console.log('A whole document, which the request body limit bounds, says `x-aimeat-length: body`.');
    process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
