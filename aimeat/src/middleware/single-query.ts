/**
 * @file src/middleware/single-query.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a request that gives a query parameter more than once where the route reads one
 *   value. Express parses `?keyword=a&keyword=b` into an array; a handler that reads the parameter as
 *   text then threw on it and the caller read 500 INTERNAL_ERROR for an error in the request.
 *
 *   ONLY THE NAMED PARAMETERS. A route names the parameters it reads as one text. A parameter that a
 *   route takes as a list, or reads safely when it is repeated, is not named and keeps its behaviour.
 *   The object form (`?keyword[a]=b`) reaches a route as a parameter called `keyword[a]`, which no
 *   route reads, so it is ignored like every other unknown parameter.
 * @structure repeatedParameter(query, names) · wholeQuery(raw, fallback) · singleQuery(nodeId, ...names)
 * @usage router.get('/v1/catalogue', singleQuery(config.nodeId, 'search', 'category'), handler);
 * @version-history
 *   2026-12-24 — repeatedParameter walks the query the request gives, so it reads no parameter by name.
 *   v1.0.0 — 2026-12-24 — Initial: GET /v1/federation/cross-catalogue and the public catalogue routes
 *     answer 400 where they answered 500 (Jouni, 2026-12-24).
 */
import type { Request, Response, NextFunction } from 'express';
import { error } from './envelope.js';

/** The first parameter in the query that is one of `names` and is given as anything but one text, or undefined. */
export function repeatedParameter(query: Record<string, unknown>, names: readonly string[]): string | undefined {
    return Object.entries(query).find(([name, value]) => names.includes(name) && value !== undefined && typeof value !== 'string')?.[0];
}

/** A paging parameter as a whole number; `fallback` when it is absent or no number, which reached the
 *  database as NaN and answered 500. */
export function wholeQuery(raw: unknown, fallback: number): number {
    const n = parseInt(String(raw ?? ''), 10);
    return Number.isNaN(n) ? fallback : n;
}

/** 400 INVALID_INPUT, naming the parameter, when one of `names` is given more than once. */
export function singleQuery(nodeId: string, ...names: string[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
        const several = repeatedParameter(req.query as Record<string, unknown>, names);
        if (several === undefined) {
            next();
            return;
        }
        res.status(400).json(error(nodeId, 'INVALID_INPUT',
            `The parameter "${several}" is given more than once. Give it once; to search for several values, make one request for each.`));
    };
}
