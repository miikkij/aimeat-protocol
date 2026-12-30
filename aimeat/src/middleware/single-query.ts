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
 *   countsInRange(query) · parseQuery(text) · singleQuery(nodeId, ...names) ·
 *   numberQuery(nodeId, ...names)
 * @usage router.get('/v1/catalogue', singleQuery(config.nodeId, 'search', 'category'), handler);
 *   router.get('/v1/messages/inbox', numberQuery(config.nodeId, 'page', 'per_page'), handler);
 *   app.set('query parser', parseQuery);
 * @version-history
 *   2026-12-30 — parseQuery, the parser of the address: on every route, a limit, an offset, a page or a number of days past
 *     what a database or a date holds is read as the largest value it may have, as wholeQuery reads it
 *     (security review portion 98).
 *   2026-12-26 — numberQuery and notANumber: 400 with the parameter's name for a number that is none;
 *     wholeQuery stays inside what an integer column holds (security review, decision U3-9).
 *   2026-12-24 — repeatedParameter walks the query the request gives, so it reads no parameter by name.
 *   v1.0.0 — 2026-12-24 — Initial: GET /v1/federation/cross-catalogue and the public catalogue routes
 *     answer 400 where they answered 500 (Jouni, 2026-12-24).
 */
import { parse } from 'node:querystring';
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

/**
 * The parameters every list route reads as a count, with the largest value each may have. A count past
 * an integer column makes the database refuse the query, and a number of days past 100 000 gives a
 * date JavaScript cannot write; both answered 500 on the routes that hold no limit of their own. A page
 * past the last one is an empty page, so such a number is brought to the largest value and not refused.
 */
const COUNTS: Readonly<Record<string, number>> = {
    limit: INT_MAX, offset: INT_MAX, page: INT_MAX, per_page: INT_MAX, page_size: INT_MAX,
    entry_limit: INT_MAX, group_limit: INT_MAX, files_limit: INT_MAX, runs_limit: INT_MAX, max_flags: INT_MAX,
    days: 100_000, since_days: 100_000, olderThanDays: 100_000,
};

/** The query with every count past its largest value brought to it, or undefined when there is none. A word is the route's to answer. */
export function countsInRange(query: Record<string, unknown>): Record<string, unknown> | undefined {
    let changed: Record<string, unknown> | undefined;
    for (const [name, max] of Object.entries(COUNTS)) {
        if (!Object.hasOwn(query, name)) continue;
        const inRange = (value: unknown): unknown => {
            const n = typeof value === 'string' ? parseFloat(value) : NaN;
            return Math.abs(n) > max ? String(n > 0 ? max : -max) : value;
        };
        const raw = query[name];
        const read = Array.isArray(raw) ? raw.map(inRange) : inRange(raw);
        if (String(read) !== String(raw)) changed = { ...(changed ?? query), [name]: read };
    }
    return changed;
}

/** The app's query parser: Express's own ("simple"), and a count larger than any list is read as the largest one. */
export function parseQuery(text: string): Record<string, unknown> {
    const query = parse(text);
    return countsInRange(query) ?? query;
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
