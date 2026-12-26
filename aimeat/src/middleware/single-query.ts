/**
 * @file src/middleware/single-query.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a request that gives a query parameter more than once where the route reads one
 *   value, and one that gives a number parameter (a page, a limit, a version) a value that is no number.
 *   Express parses `?keyword=a&keyword=b` into an array; a handler that reads the parameter as text then
 *   threw on it, and a NaN reached the database: the caller read 500 INTERNAL_ERROR for an error in the
 *   request.
 *
 *   ONLY THE NAMED PARAMETERS. A route names the parameters it reads as one text. A parameter that a
 *   route takes as a list, or reads safely when it is repeated, is not named and keeps its behaviour.
 *   The object form (`?keyword[a]=b`) reaches a route as a parameter called `keyword[a]`, which no
 *   route reads, so it is ignored like every other unknown parameter.
 *   A NUMBER IS READ THE WAY THE HANDLER READS IT. `20abc` is 20, a number given twice is its first
 *   value and an empty value is an absent one, as parseInt read them before the check was here.
 * @structure repeatedParameter(query, names) · notANumber(query, names) · wholeQuery(raw, fallback) ·
 *   singleQuery(nodeId, ...names) · numberQuery(nodeId, ...names)
 * @usage router.get('/v1/catalogue', singleQuery(config.nodeId, 'search', 'category'), handler);
 *   router.get('/v1/messages/inbox', numberQuery(config.nodeId, 'page', 'per_page'), handler);
 * @version-history
 *   2026-12-26 — numberQuery and notANumber: 400 with the parameter's name for a number that is none;
 *     wholeQuery stays inside what an integer column holds (security review, decision U3-9).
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

/** The first parameter in the query that is one of `names` and is given a value that is no number, or undefined. */
export function notANumber(query: Record<string, unknown>, names: readonly string[]): string | undefined {
    return Object.entries(query).find(([name, value]) => names.includes(name) && value !== undefined
        && String(value) !== '' && Number.isNaN(parseInt(String(value), 10)))?.[0];
}

/** The largest value an integer column holds; a larger one makes the database refuse the query. */
const INT_MAX = 2_147_483_647;

/** A number parameter as a whole number; `fallback` when it is absent or no number, which reached the
 *  database as NaN and answered 500. */
export function wholeQuery(raw: unknown, fallback: number): number {
    const n = parseInt(String(raw ?? ''), 10);
    return Number.isNaN(n) ? fallback : Math.min(INT_MAX, Math.max(-INT_MAX, n));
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

/** 400 INVALID_INPUT, naming the parameter, when one of `names` is given a value that is no number. */
export function numberQuery(nodeId: string, ...names: string[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
        const wrong = notANumber(req.query as Record<string, unknown>, names);
        if (wrong === undefined) {
            next();
            return;
        }
        res.status(400).json(error(nodeId, 'INVALID_INPUT',
            `The parameter "${wrong}" is not a number. Give a whole number, such as 1, or leave it out.`));
    };
}
