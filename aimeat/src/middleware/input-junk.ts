/**
 * @file src/middleware/input-junk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a request that carries text no storage behind this node keeps as sent: a NUL
 *   character, or a lone UTF-16 surrogate, anywhere in the parsed body (values and keys, at any
 *   depth), in the query string, or as %00 in the path. One check for every route, before any
 *   handler runs, because most write routes check their body by hand or not at all.
 *
 *   WHY THESE TWO. PostgreSQL cannot store U+0000 in text or JSONB: a NUL in a workspace draft write
 *   ended in a 500 with half of a batch written (incident
 *   a-nul-byte-makes-the-workspace-draft-write-answer-500…, 2026-10-24). A lone surrogate is valid
 *   JSON (`"\ud800"`) but not a character; on the way to UTF-8 it becomes U+FFFD, so what was stored
 *   differs from what was sent, with no error. Neither is ever typed by a person.
 *
 *   A BODY NESTED DEEPER THAN JSON_MAX_DEPTH is refused here too: every reader behind this check that
 *   walks a value recursively answered it with a 500 (utils/json-depth.ts).
 *
 *   WHAT IT DOES NOT DO. It sets no length limit and refuses no other control character: a memory
 *   value or a file may hold any text, and the schemas decide the limits per field
 *   (models/input-limits.ts). A raw body (a signed webhook) is a Buffer and is not read here.
 *
 *   The answer is the shared 400 VALIDATION_ERROR (models/validation-issues.ts) with the path of each
 *   bad field; on /v1/mcp it is a JSON-RPC error with the same details, because an MCP client reads
 *   nothing else.
 * @structure inputJunkGuard(nodeId) · findJunk(value, max)
 * @usage app.use(inputJunkGuard(config.nodeId));
 * @version-history
 *   v1.1.0 — 2026-12-30 — A body nested too deeply is refused; findJunk keeps only the lists and
 *     objects it has yet to read and builds a path only for what it reports (security review portion 98).
 *   v1.0.0 — 2026-10-27 — Initial (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 */
import type { Request, Response, NextFunction } from 'express';
import { createT } from '../i18n.js';
import { TEXT_REASON, hasLoneSurrogate } from '../models/input-limits.js';
import { requestLocale, validationFailure, type ValidationDetail } from '../models/validation-issues.js';
import { JSON_MAX_DEPTH, deeperThan } from '../utils/json-depth.js';

interface Junk { path: string; reason: string }

/** A list or an object still to be read, and where it stands. */
interface Held { v: object; parent: Held | undefined; key: string | number }

function junkIn(s: string): string | undefined {
    if (s.includes('\u0000')) return TEXT_REASON.nulByte;
    if (hasLoneSurrogate(s)) return TEXT_REASON.invalidUnicode;
    return undefined;
}

function pathOf(at: Held | undefined, key: string | number): string {
    const parts: Array<string | number> = [key];
    for (let h = at; h?.parent; h = h.parent) parts.push(h.key);
    return parts.reverse().join('.');
}

/**
 * Every string value and key in `value` that holds junk, at most `max` of them. Iterative, so a body
 * nested deeper than the call stack is read and not answered with a 500.
 */
export function findJunk(value: unknown, max = 20): Junk[] {
    if (typeof value === 'string') {
        const reason = junkIn(value);
        return reason ? [{ path: '', reason }] : [];
    }
    if (value === null || typeof value !== 'object' || Buffer.isBuffer(value)) return [];
    const found: Junk[] = [];
    const stack: Held[] = [{ v: value, parent: undefined, key: '' }];
    const read = (child: unknown, at: Held, key: string | number): void => {
        if (typeof child === 'string') {
            const reason = junkIn(child);
            if (reason && found.length < max) found.push({ path: pathOf(at, key), reason });
        } else if (child !== null && typeof child === 'object' && !Buffer.isBuffer(child)) {
            stack.push({ v: child, parent: at, key });
        }
    };
    while (stack.length > 0 && found.length < max) {
        const at = stack.pop()!;
        if (Array.isArray(at.v)) {
            for (let i = 0; i < at.v.length; i++) read(at.v[i], at, i);
        } else {
            for (const key of Object.keys(at.v)) {
                const reason = junkIn(key);
                if (reason && found.length < max) found.push({ path: pathOf(at, key), reason });
                read((at.v as Record<string, unknown>)[key], at, key);
            }
        }
    }
    return found;
}

const TOO_DEEP = 'too_deep';

const KEY: Record<string, string> = {
    [TEXT_REASON.nulByte]: 'validation.nulByte',
    [TEXT_REASON.invalidUnicode]: 'validation.invalidUnicode',
    [TOO_DEEP]: 'validation.tooDeep',
};

export function inputJunkGuard(nodeId: string) {
    return (req: Request, res: Response, next: NextFunction): void => {
        const found: Junk[] = [];
        // %00 in the path decodes to NUL in a route parameter, which then reaches storage as a key.
        if (/%00/i.test(req.path)) found.push({ path: '', reason: TEXT_REASON.nulByte });
        for (const j of findJunk(req.query)) found.push({ path: `query.${j.path}`, reason: j.reason });
        if (typeof req.body === 'string' || (req.body !== null && typeof req.body === 'object')) {
            if (deeperThan(req.body)) found.push({ path: '', reason: TOO_DEEP });
            else found.push(...findJunk(req.body));
        }
        if (found.length === 0) { next(); return; }

        const locale = requestLocale(req);
        const t = createT(locale);
        const details: ValidationDetail[] = found.map(j => ({
            path: j.path, code: j.reason, message: t(KEY[j.reason], { n: JSON_MAX_DEPTH }),
            ...(j.reason === TOO_DEEP ? { max: JSON_MAX_DEPTH } : {}),
        }));
        const envelope = validationFailure(nodeId, details, locale);
        const rpc = req.path.startsWith('/v1/mcp') && req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            && (req.body as { jsonrpc?: unknown }).jsonrpc === '2.0';
        if (rpc) {
            const id = (req.body as { id?: unknown }).id;
            const safeId = typeof id === 'string' || typeof id === 'number' ? id : null;
            res.status(400).json({ jsonrpc: '2.0', id: safeId, error: { code: -32602, message: envelope.error?.message, data: { code: 'VALIDATION_ERROR', details } } });
            return;
        }
        res.status(400).json(envelope);
    };
}
